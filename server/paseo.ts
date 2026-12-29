import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { CLIENT_SPECIFIER, daemonAccess, describeConnectFailure, findWebSocket, resolveEndpoint } from "./daemon-endpoint/index.mjs";
import type { DaemonAccess } from "./daemon-endpoint/index.mjs";
import { pluginCaller, PluginUnreachableError, type CallPlugin } from "./call-plugin/index.ts";
import type { AgentInfo, Agents, Turn } from "./agent-chat.ts";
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
  fetchAgentTimeline(id: string, o: { direction: "tail"; limit: number; wholeTurns: true }): Promise<{ entries: Row[] }>;
  refreshAgent(id: string): Promise<unknown>;
};
type Project = { projectName?: string } | null;
type Snapshot = { id: string; title: string | null; status: string; archivedAt?: string | null; nextTurnPending?: boolean; pendingPermissions?: { id: string }[]; labels?: Record<string, string> };
export type Row = { turnId?: string | null; timestamp: string; item: { type: string; text?: string; callId?: string; clientMessageId?: string; messageId?: string } };
/** What Paseo shows as a line of its own, though it asked the agent something: another agent, a schedule, a pull request. */
const ASKED = /^paseo-(agent-message|system|change-request):/;
const TURN_ROWS = 30;
const IDLE_MS = 60_000, CONNECT_MS = 10_000;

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
    this.caller = pluginCaller(async (plugin, method, input) => (await this.get()).invokePluginRpc(plugin, method, input), { absentTtlMs: 0, isConnected: () => this.up() });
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
    turns: async id => turnsOf((await (await this.get()).fetchAgentTimeline(id, { direction: "tail", limit: TURN_ROWS, wholeTurns: true })).entries),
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
    const config = JSON.parse(await readFile(join(this.home, "config.json"), "utf8").catch(() => "{}")) as { daemon?: { listen?: string } };
    const endpoint = resolveEndpoint(config.daemon?.listen, process.env, homedir());
    // Paseo's own socket for this user, or the password or credential it wants (the kit's daemonAccess), asked again for every connect.
    let access: DaemonAccess;
    try { access = daemonAccess(ws, { home: this.home, endpoint }); } catch (error) { throw new PluginUnreachableError(describeConnectFailure(endpoint, error)); }
    const client = new DaemonClient({ ...access, clientId: "slack-plugin", clientType: "cli", reconnect: { enabled: false }, connectTimeoutMs: CONNECT_MS, suppressSendErrors: true });
    try { await client.connect(); } catch (error) { await client.close().catch(() => undefined); throw new PluginUnreachableError(describeConnectFailure(endpoint, error)); }
    if (this.closed) { await client.close().catch(() => undefined); throw new PluginUnreachableError("stopping"); }
    return this.client = client;
  }
}

const infoOf = (a: Snapshot, project: Project): AgentInfo => ({ id: a.id, title: a.title?.trim() || "An agent without a name", status: a.status, archived: !!a.archivedAt, project: project?.projectName ?? null, next: !!a.nextTurnPending, asks: (a.pendingPermissions ?? []).map(p => p.id) });
/** Rows without a turn belong to none, and are left out: whose they are isn't known. */
export function turnsOf(rows: Row[]): Turn[] {
  const turns = new Map<string, Turn>();
  for (const { turnId, timestamp, item } of rows) {
    if (!turnId) continue;
    let t = turns.get(turnId);
    if (!t) turns.set(turnId, t = { id: turnId, began: Date.parse(timestamp), prompts: [], answer: null, ended: false });
    if (item.type === "user_message") t.prompts.push(item.clientMessageId ?? item.messageId ?? null);
    else if (item.type === "tool_call" && ASKED.test(item.callId ?? "")) t.prompts.push(null);
    if (item.type === "assistant_message") t.answer = item.text ?? null;
    t.ended = item.type === "assistant_message";
  }
  return [...turns.values()];
}

/** The first word of this computer's git user name, as a name to suggest. Read only while the setup steps show. */
export const gitFirstName = (): Promise<string | null> => new Promise(resolve =>
  execFile("git", ["config", "--global", "user.name"], { timeout: 2_000, windowsHide: true }, (error, out) => resolve(error ? null : cleanName(out).split(" ")[0] || null)));
