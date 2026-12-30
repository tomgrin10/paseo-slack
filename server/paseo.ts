import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLIENT_SPECIFIER, daemonAccess, describeConnectFailure, findWebSocket, resolveEndpoint } from "./daemon-endpoint/index.mjs";
import type { DaemonAccess } from "./daemon-endpoint/index.mjs";
import { pluginCaller, PluginUnreachableError, type CallPlugin } from "./call-plugin/index.ts";
import { readJson } from "./files-atomic.ts";
import type { AgentInfo, Agents, Turn } from "./agent-chat.ts";
import { wholeTurnRows, type TimelineAsk, type TimelinePage } from "./turn-rows.ts";
import { cleanName } from "../shared/slack-setup/index.mjs";

/**
 * This plugin's own connection to Paseo: a plugin gets no other way to call another one outside a request of its own.
 * Opened when it is needed. Kept while Slack is connected (the message menu has 3 s), else closed after a minute.
 */
type Client = {
  connect(): Promise<void>; close(): Promise<void>; invokePluginRpc(plugin: string, method: string, input: unknown): Promise<unknown>;
  getConnectionState?(): { status: string }; listPlugins?(): Promise<{ id: string; status?: string; enabled?: boolean }[]>;
  fetchAgent(id: string): Promise<{ agent: Snapshot; project: Project } | null>;
  fetchAgents(o: Record<string, unknown>): Promise<{ entries: { agent: Snapshot; project: Project }[] }>;
  sendAgentMessage(id: string, text: string, o: { messageId: string; activeTurnBehavior: "queue" }): Promise<unknown>;
  fetchAgentTimeline(id: string, o: TimelineAsk): Promise<TimelinePage>;
  refreshAgent(id: string): Promise<unknown>;
  cancelAgent(id: string): Promise<unknown>;
};
type Project = { projectName?: string } | null;
type Snapshot = { id: string; title: string | null; status: string; archivedAt?: string | null; nextTurnPending?: boolean; pendingPermissions?: { id: string }[]; labels?: Record<string, string>; currentModeId?: string | null; availableModes?: { id: string; isUnattended?: boolean }[] };
export type Row = { provider?: string; turnId?: string | null; timestamp: string; item: { type: string; text?: string; callId?: string; name?: string; metadata?: { title?: unknown } | null; clientMessageId?: string; messageId?: string } };
/** What Paseo shows as a line of its own, though it asked the agent something: another agent, a schedule, a pull request. */
const ASKED = /^paseo-(agent-message|system|change-request):/;
const IDLE_MS = 60_000, CONNECT_MS = 10_000;

/** The call ended before the plugin answered: Paseo's own words for it, or the connection closed. Never the plugin's "no". */
const cutOff = (error: unknown, plugin: string, method: string): boolean => {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  // "Request failed: Plugin stopped: acme", and in 0.22 " requestType=... code=..." after it.
  const said = String(message).replace(/^Request failed: /, "").replace(/ requestType=\S+(?: code=\S+)?$/, "");
  return code === "DAEMON_CONNECTION_LOST" || said === "Daemon client closed" || [`Plugin stopped: ${plugin}`, `Plugin process exited: ${plugin}`, `Plugin RPC timed out: ${plugin}.${method}`].includes(said);
};
/** Without it Paseo (0.22 and later) says that an agent whose workspace has no project doesn't exist. */
const CAN = { projectless_workspaces: true };

export class PaseoLink {
  private client: Client | null = null;
  private opening: Promise<Client> | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private warm = false;
  private closed = false;
  private readonly home: string;
  private readonly caller: CallPlugin;
  constructor(home = process.env.PASEO_HOME ?? join(homedir(), ".paseo")) {
    this.home = home;
    // Never remembered: a plugin that comes back gets what waits for it at once.
    this.caller = pluginCaller(async (plugin, method, input) => {
      const client = await this.get();
      try { return await client.invokePluginRpc(plugin, method, input); } catch (error) { throw cutOff(error, plugin, method) ? new PluginUnreachableError(String((error as Error).message)) : error; }
    }, { absentTtlMs: 0, isConnected: () => this.up() });
  }
  call = (plugin: string, rpc: string, input: unknown, timeoutMs: number) => this.caller(plugin, rpc, input, { timeoutMs });
  async running(): Promise<ReadonlySet<string> | null> {
    const client = await this.get();
    return client.listPlugins ? new Set((await client.listPlugins()).filter(p => p.status === "running").map(p => p.id)) : null;
  }
  readonly agents: Agents = {
    get: async id => { const r = await (await this.get()).fetchAgent(id); return r && infoOf(r.agent, r.project); },
    // Newest first, and only those a person started: helpers of other agents come and go.
    list: async () => (await (await this.get()).fetchAgents({ sort: [{ key: "updated_at", direction: "desc" }], filter: { excludeSubagents: true }, page: { limit: 200 } })).entries.filter(e => !e.agent.archivedAt && !e.agent.labels?.["paseo.parent-agent-id"]).map(e => infoOf(e.agent, e.project)),
    send: async (id, text, messageId) => { await (await this.get()).sendAgentMessage(id, text, { messageId, activeTurnBehavior: "queue" }); },
    turns: async id => { const client = await this.get(); return turnsOf(await wholeTurnRows(ask => client.fetchAgentTimeline(id, ask))); },
    cancel: async id => { await (await this.get()).cancelAgent(id); },
    refresh: async id => { await (await this.get()).refreshAgent(id); },
  };
  keepWarm = (on: boolean): void => { this.warm = on; if (on) void this.get().catch(() => undefined); else this.rest(); };
  async close(): Promise<void> {
    this.closed = true;
    if (this.idle) clearTimeout(this.idle);
    const client = this.client;
    this.client = null;
    await client?.close().catch(() => undefined);
  }

  private up(): boolean { return !!this.client && (this.client.getConnectionState?.().status ?? "connected") === "connected"; }
  private rest(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = this.warm ? null : setTimeout(() => { const c = this.client; this.client = null; void c?.close().catch(() => undefined); }, IDLE_MS);
    this.idle?.unref?.();
  }
  private async get(): Promise<Client> {
    if (this.closed) throw new PluginUnreachableError("stopping");
    this.rest();
    if (this.up()) return this.client!;
    const old = this.client;
    this.client = null;
    void old?.close().catch(() => undefined);
    return this.opening ??= this.open().finally(() => { this.opening = null; });
  }
  private async open(): Promise<Client> {
    // Paseo's own client, found beside Paseo at run time. Put together so the plugin compiler doesn't look for it.
    const load: NodeRequire = typeof require === "function" ? require : createRequire(join(process.cwd(), "noop.cjs"));
    const internal = ["@getpaseo", "client", "internal", "daemon-client"].join("/");
    const { DaemonClient } = load(internal) as { DaemonClient: new (o: Record<string, unknown>) => Client };
    const ws = findWebSocket([() => createRequire(process.argv[1] ?? join(process.cwd(), "noop.cjs")).resolve(CLIENT_SPECIFIER), () => load.resolve(internal)]);
    const config = await readJson<{ daemon?: { listen?: string } }>(join(this.home, "config.json")) ?? {};
    const endpoint = resolveEndpoint(config.daemon?.listen, process.env, homedir());
    // Paseo's own socket for this user, or the password or credential it wants (the kit's daemonAccess), asked again for every connect.
    let access: DaemonAccess;
    try { access = daemonAccess(ws, { home: this.home, endpoint }); } catch (error) { throw new PluginUnreachableError(describeConnectFailure(endpoint, error)); }
    const client = new DaemonClient({ ...access, clientId: "slack-plugin", clientType: "cli", capabilities: CAN, reconnect: { enabled: false }, connectTimeoutMs: CONNECT_MS, suppressSendErrors: true });
    try { await client.connect(); } catch (error) { await client.close().catch(() => undefined); throw new PluginUnreachableError(describeConnectFailure(endpoint, error)); }
    if (this.closed) { await client.close().catch(() => undefined); throw new PluginUnreachableError("stopping"); }
    return this.client = client;
  }
}

/** Modes that skip every question. Paseo marks them for some agents and not for others of the same kind, so they are known by name too. */
const FREE = new Set(["bypassPermissions", "full-access", "allow-all", "full"]);
export const runsFree = (a: Pick<Snapshot, "currentModeId" | "availableModes">): boolean => a.availableModes?.find(m => m.id === a.currentModeId)?.isUnattended ?? FREE.has(a.currentModeId ?? "");
const infoOf = (a: Snapshot, project: Project): AgentInfo => ({ id: a.id, title: a.title?.trim() || "An agent without a name", status: a.status, archived: !!a.archivedAt, project: project?.projectName ?? null, next: !!a.nextTurnPending, asks: (a.pendingPermissions ?? []).map(p => p.id), free: runsFree(a) });
/**
 * Calls that only keep a plugin's books, which a reminder at the end of a turn asks for (Follow-up, Smart Session), and
 * the search for a tool: no work of the person's. Paseo has no mark for such a reminder, so they are known by name. What a
 * person may ask for themselves, like changing a task, isn't here.
 */
const BOOKS = /(?:^|__|[./:])(?:follow_(?:sync_workspace|needs_you|workspace_status|declare_done|acknowledge_batch)|smart_(?:checkpoint|request_compaction|defer_compaction|context_status)|ToolSearch)$/;
/** Agents of some providers have the tool's name only in its title, "follow_sync_workspace (paseo MCP Server)". */
const isBooks = (item: Row["item"]): boolean => [item.name, item.metadata?.title].some(n => typeof n === "string" && BOOKS.test(n.trim().split(/[\s(]/)[0]!));
/**
 * The answer of a turn is what it says first after its last work. Whatever comes after that, with nothing done in between
 * but book-keeping, was written because a hook spoke to the agent: `more`, never posted.
 * Rows without a turn belong to none, and are left out: whose they are isn't known.
 */
export function turnsOf(rows: Row[]): Turn[] {
  const turns = new Map<string, Turn & { said?: string; /** Since the answer: work, or only book-keeping. */ since?: "work" | "books" }>();
  for (const { provider, turnId, timestamp, item } of rows) {
    if (!turnId || item.type === "plugin") continue;
    let t = turns.get(turnId);
    if (!t) turns.set(turnId, t = { id: turnId, began: Date.parse(timestamp), prompts: [], answer: null, ended: false, more: false });
    const asked = item.type === "user_message" || item.type === "tool_call" && ASKED.test(item.callId ?? "");
    if (asked) t.prompts.push(item.type === "user_message" ? item.clientMessageId ?? item.messageId ?? null : null);
    if (asked || item.type === "tool_call" && !isBooks(item)) t.since = "work";
    else if (item.type === "tool_call") t.since ??= "books";
    if (item.type === "assistant_message") {
      const text = item.text ?? "", same = !t.since && !!item.messageId && item.messageId === t.said;
      if (same) t.answer = `${t.answer}\n\n${text}`;
      // Claude ends a reply without a call only when it is done. Others say what they are about to do in one of its own.
      else if (t.answer === null || t.since === "work" || !t.since && provider !== "claude") { t.answer = text; t.more = false; t.said = item.messageId; delete t.since; }
      else t.more = true;
    }
    t.ended = item.type === "assistant_message";
  }
  return [...turns.values()].map(({ said: _s, since: _i, ...t }) => t);
}

/** The first word of this computer's git user name, as a name to suggest. Read only while the setup steps show. */
export const gitFirstName = (): Promise<string | null> => new Promise(resolve =>
  execFile("git", ["config", "--global", "user.name"], { timeout: 2_000, windowsHide: true }, (error, out) => resolve(error ? null : cleanName(out).split(" ")[0] || null)));
