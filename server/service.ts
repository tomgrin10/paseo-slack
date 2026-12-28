import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { homedir } from "node:os";
import { readIfThere, writeFileAtomic } from "./files-atomic.ts";
import { backoffMs, sleep } from "./backoff.ts";
import { LineOwner } from "./line-owner/index.ts";
import { WorkerLock } from "./worker-lock.ts";
import { SlackSocket, type Envelope, type SocketLike } from "./slack-socket.ts";
import { Line, isSetUp, type Person, type PluginTarget, type Target } from "./line.ts";
import { AgentChat, agentChatFile, type Agents, type For } from "./agent-chat.ts";
import { hear } from "./voice.ts";
import { Inbox, inboxFile, Refused, type Entry } from "./inbox.ts";
import { Threads, threadsFile } from "./threads.ts";
import { Out, refusalOf, sentFile } from "./out.ts";
import { Files } from "./files.ts";
import { Move } from "./move.ts";
import { menu, MENU_MS } from "./menu.ts";
import { readEnvelope, readHistory } from "./events.ts";
import type { PluginCallResult } from "./call-plugin/index.ts";
import type { PostedRow } from "../shared/chat.ts";
import { MENU_TAKERS, menuAnswerSchema, PLUGIN_ID, type ChatDelivery, savedSchema, type MenuCall } from "../shared/contract.ts";
import type { SendInput } from "./out.ts";
import type { ActInput, PasteAnswer, SetupView } from "../shared/setup.ts";
import { createLink, dmUrl, manifestText, MENU_SCOPE } from "../shared/slack.ts";
import { appPages, explainSlackError } from "../shared/slack-setup/index.mjs";

/**
 * Everything of this plugin that isn't Paseo: tests run it as it is, with a stand-in for Slack and for the other plugins.
 * Until somebody has set it up it holds no connection, no timer and no lock.
 */
export type ServiceOptions = {
  paseoHome?: string;
  call: (plugin: string, rpc: string, input: unknown, timeoutMs: number) => Promise<PluginCallResult>;
  agents?: Agents;
  /** A row in an agent's chat. */
  show?: (agent: string, id: string, row: PostedRow) => Promise<void>;
  /** How long an agent's messages are collected, and how a clip becomes text (tests). */
  lostMs?: number;
  /** How long a plugin that has a thread may be away before the chosen one takes the thread over (tests). */
  goneMs?: number;
  collect?: { quiet: number; most: number }; hear?: (path: string) => Promise<string | null>;
  /** Which plugins run now, or null when that couldn't be asked. */
  running?: () => Promise<ReadonlySet<string> | null>;
  /** The connection to Paseo is needed often from now on, or not any more. */
  keepWarm?: (on: boolean) => void;
  suggestName?: () => Promise<string | null>;
  log?: (line: string) => void;
  base?: string; now?: () => number; open?: (url: string) => SocketLike;
  trialMs?: number; asideMs?: { min: number; max: number }; backoff?: { min: number; max: number }; tellMs?: number; holdMs?: number; othersMs?: number;
  lock?: { beatMs?: number; staleMs?: number; pollMs?: number };
  /** A step was reached (tests stop the process there). */
  at?: (step: string) => void;
};
type Offer = { label: string; chat: string | null; menu: string | null };
const FILE_MAX = 50 * 1024 * 1024, NO_AGENTS = async (): Promise<never> => { throw new Error("Paseo can't be asked."); };
/** Tries come once a minute at least: a longer pause between two means nobody was looking. */
const GONE_MS = 10 * 60_000, TRIED_MS = 3 * 60_000;
const SCOPES_MS = 10_000, OFFER_MS = 1_000, OFFERS_MS = 60_000, OTHERS_MS = 60_000, OTHERS_TRIES = 3, LINK_MS = 3_000;

export class SlackService {
  private readonly o: ServiceOptions;
  readonly directory: string;
  readonly line: Line;
  readonly inbox: Inbox;
  readonly out: Out;
  readonly files: Files;
  readonly move: Move;
  readonly agentChat: AgentChat;
  readonly threads: Threads;
  private readonly agents: Agents;
  readonly owner: LineOwner;
  private readonly lock: WorkerLock;
  private readonly socket: SlackSocket;
  private locking: Promise<boolean> | null = null;
  private stopped = false;
  private caughtUp = false;
  private others = 0;
  private asked = 0;
  private offersAsked = 0;
  private othersTimer: ReturnType<typeof setTimeout> | null = null;
  private offers: Record<string, Offer> | null = null;
  private suggested: Promise<string | null> | null = null;

  constructor(o: ServiceOptions) {
    this.o = o;
    const home = o.paseoHome ?? process.env.PASEO_HOME ?? join(homedir(), ".paseo"), data = join(home, "plugin-data");
    this.directory = join(data, "slack");
    this.owner = new LineOwner({ directory: join(data, "slack-line"), me: PLUGIN_ID, now: o.now });
    this.lock = new WorkerLock(join(this.directory, "worker.lock"), o.lock);
    this.line = new Line({ directory: this.directory, secrets: join(home, "secrets"), base: o.base, now: o.now, allowed: app => this.move.holds(app) });
    this.files = new Files({ directory: this.directory, token: () => this.line.botToken(), base: this.line.base });
    this.out = new Out({ file: sentFile(this.directory), api: fn => this.line.withApi(fn), clean: t => this.line.clean(t),
      to: async id => { const p = await this.line.person(id); return p && { id: p.id, dm: await this.inbox.dm(p.id) }; } });
    this.threads = new Threads(threadsFile(this.directory));
    this.inbox = new Inbox({
      file: inboxFile(this.directory), now: o.now, backoff: o.backoff, tellMs: o.tellMs, holdMs: o.holdMs, at: o.at, log: o.log,
      api: async () => { const t = await this.line.botToken(); return t ? this.line.api(t) : null; },
      read: (m, person, dm) => this.reading ? readHistory(m, dm, { id: person, user: this.reading.users.get(person) ?? "" }, this.reading.known) : null,
      deliver: entry => this.deliver(entry), lane: async entry => laneOf((await this.whose(entry)).who), waiting: entry => this.sayWaiting(entry), refused: entry => this.sayRefused(entry), asideMs: o.asideMs,
    });
    this.agents = o.agents ?? { get: NO_AGENTS, list: NO_AGENTS, send: NO_AGENTS, turns: NO_AGENTS, refresh: NO_AGENTS };
    this.agentChat = new AgentChat({
      file: agentChatFile(this.directory), agents: this.agents, now: o.now, collect: o.collect, backoff: o.backoff, tellMs: o.tellMs, lostMs: o.lostMs, log: o.log,
      path: (s, name, type) => this.files.named(s.at, FILE_MAX, name, type), hear: o.hear ?? (path => hear(path, { paseoHome: home, log: o.log })),
      send: i => this.out.send(i), edit: i => this.out.edit(i), link: (dm, ts) => this.link(dm, ts), show: o.show,
      began: async (agent, person, ts, about) => { await this.threads.set(person, ts, { kind: "agent", agent, label: (await this.agents.get(agent).catch(() => null))?.title ?? "The agent" }, about); }, back: d => this.inbox.back(d),
    });
    this.socket = new SlackSocket({
      token: () => this.line.appToken(), api: t => this.line.api(t), may: () => this.may(), open: o.open, now: o.now, backoff: o.backoff, log: o.log,
      onEnvelope: e => this.envelope(e), onHello: h => this.hello(h), onClosed: () => { this.caughtUp = false; this.inbox.closed(); },
    });
    this.move = new Move({
      directory: this.directory, pluginData: data, owner: this.owner, now: o.now, trialMs: o.trialMs, call: o.call, at: o.at, log: o.log,
      busy: () => this.line.connected(), ready: () => this.caughtUp && this.socket.status().state === "connected",
      connect: () => { void this.connect(); }, quiet: async () => { await this.socket.stop(); }, handled: async () => { const p = await this.line.person(); return p ? this.inbox.handled(p.id) : { mark: null, seen: [], threads: [] }; },
      leave: async () => { await this.line.clear(false); this.others = 0; },
      adopt: async given => {
        if (!await this.takeLock()) throw new Error("Paseo is restarting this plugin.");
        const chat: Target = { kind: "plugin", plugin: given.plugin };
        await this.offer(given.plugin, { ...(await this.readOffers())[given.plugin], label: given.chat.label, chat: given.chat.rpc });
        const person = await this.line.adopt({ directory: given.directory, app: given.app, team: given.team, bot: given.bot, name: given.name, person: given.person, chat });
        await this.inbox.use(given.app); await this.threads.use(given.app);
        if (person) await this.inbox.adopt(person, given.person!.dm, given.handled);
        this.inbox.start();
      },
    });
  }

  /** Who the history is read for: set at each hello, so `read` needs no waiting. */
  private reading: { known: import("./events.ts").Known; users: Map<string, string> } | null = null;

  async start(): Promise<void> {
    if (!await isSetUp(this.directory) && !await this.move.underWay()) return;
    if (!await this.takeLock() || this.stopped) return;
    await this.agentChat.start();
    this.inbox.start();
    if (await this.move.underWay()) await this.move.resume(); else await this.connect();
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.move.stop();
    if (this.othersTimer) clearTimeout(this.othersTimer);
    await this.socket.stop();
    await this.inbox.stop();
    await this.agentChat.stop();
    await this.lock.release();
  }

  private takeLock(): Promise<boolean> { if (this.stopped) return Promise.resolve(false); return this.locking ??= this.lock.take().then(ok => { if (!ok) this.locking = null; return ok; }); }
  private async may(): Promise<{ may: boolean; again: number | null }> {
    if (!await this.lock.held()) return { may: false, again: (this.o.now ?? Date.now)() + 5_000 };
    const { app } = await this.line.info();
    return app ? this.owner.mayConnect(app, false) : { may: false, again: null };
  }
  private async connect(): Promise<void> {
    if (this.stopped || !await this.takeLock() || this.stopped) return;
    this.o.keepWarm?.(true);
    await this.agentChat.start();
    this.inbox.start();
    this.socket.start();
    if (this.socket.status().state === "held") this.socket.wake();
  }

  private hello(h: { app: string | null; connections: number }): void {
    this.caughtUp = false;
    this.inbox.hold();
    this.o.at?.("hello");
    if (this.othersTimer) clearTimeout(this.othersTimer);
    this.others = h.connections > 1 ? this.others + 1 : 0;
    // Somebody else is connected to this app, or an old connection isn't gone yet. Only the next hello tells, and what the
    // other one swallowed is read back then.
    if (this.others && this.others <= OTHERS_TRIES) { this.othersTimer = setTimeout(() => this.socket.wake(), this.o.othersMs ?? OTHERS_MS); this.othersTimer.unref?.(); }
    void (async () => {
      await this.line.heardApp(h.app);
      const known = await this.line.known();
      this.reading = known && { known, users: new Map([...known.people].map(([user, id]) => [id, user])) };
      if (await this.inbox.catchUp()) this.caughtUp = true;
      if (!this.stopped) await this.line.refreshScopes().catch(() => undefined);
    })().catch(error => this.o.log?.(`after connecting: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  }

  private async envelope(e: Envelope): Promise<Record<string, unknown> | void> {
    const known = await this.line.known();
    if (!known) throw new Error("not set up");
    const read = readEnvelope(e, known);
    if (read.is === "delivery") return this.inbox.take(read.delivery);
    if (read.is === "menu") return menu({
      mine: async user => !!user && !!known.people.get(user), chosen: async () => !!(await this.line.person())?.menu, api: fn => this.line.withApi(fn), log: this.o.log,
      ask: async (user, payload) => {
        const p = (await this.line.people()).find(p => p.user === user), offer = p?.menu ? (await this.readOffers())[p.menu.plugin] : null;
        if (!p?.menu || !offer?.menu) return null;
        const input: MenuCall = { v: 1, app: known.app, person: { id: p.id, user: p.user, team: p.team }, payload };
        const r = await this.o.call(p.menu.plugin, offer.menu, input, MENU_MS), answer = r.status === "ok" ? menuAnswerSchema.safeParse(r.value) : null;
        return answer?.success ? answer.data : null;
      },
    }, read.user, read.payload);
    if (read.is !== "stranger") return;
    if (read.code && read.user) {
      const only = Object.entries(await this.readOffers()).filter(([, f]) => f.chat);
      const done = await this.line.tryCode(read.code, read.user, only.length === 1 ? { kind: "plugin", plugin: only[0]![0] } : null);
      if (done.said === "paired") {
        for (const id of done.left) { await this.inbox.forget(id); await this.agentChat.forget(id); await this.threads.forget(id); }
        await this.inbox.use(known.app); await this.threads.use(known.app);
        await this.inbox.consumed(done.person.id, read.dm, read.ts);
        const chat = await this.chatOf(done.person.chat);
        void this.out.send({ key: `hello:${read.dm}:${read.ts}`, person: done.person.id, thread: null, text: chat ? `Connected. Write to me here and ${chat} answers.` : "Connected. Now open Paseo, Settings, Slack, and choose who gets your messages." }).catch(() => undefined);
        return;
      }
      if (done.said === "again") { const id = known.people.get(read.user); if (id) await this.inbox.consumed(id, read.dm, read.ts); return; }
      // Their own message, which only looks like a code.
      const own = done.said === "none" ? readEnvelope(e, known, true) : null;
      if (own?.is === "delivery") return this.inbox.take(own.delivery);
    }
    await this.line.drop();
  }

  private async chatOf(t: Target | null): Promise<string | null> { return t?.kind === "agent" ? t.label : t ? (await this.readOffers())[t.plugin]?.label ?? t.plugin : null; }
  private async deliver(whole: Entry): Promise<void> {
    const { person, delivery: d } = whole;
    const entry = { person, delivery: { ...d, source: "slack" as const, link: await this.link(d.dm, d.ts) } };
    const about = d.kind === "message" && d.thread ? await this.threads.about(person, d.thread) : null;
    if (about && entry.delivery.kind === "message") entry.delivery.about = about;
    if (entry.delivery.kind === "press" && await this.agentChat.press(entry.delivery)) return;
    const { who, chosen } = await this.whose(whole), root = rootOf(d);
    if (!who) throw new Error("Nobody is chosen to get the messages.");
    let taker = who, over: ((now: string) => string) | null = null;
    // Whoever is in the thread and isn't chosen can lose it to the chosen one. The chosen one is only waited for.
    if (same(who, chosen)) await this.hand(entry.delivery, who); else {
      over = await this.lost(entry.delivery, who);
      if (over) { if (!chosen) throw new Error("Nobody is chosen to get the messages."); taker = chosen; await this.hand(entry.delivery, chosen); }
    }
    if (over && d.kind === "message") void this.out.send({ key: `over-to:${root}:${laneOf(taker)}:${d.ts}`, person, thread: root, text: over(await this.chatOf(taker) ?? "") }).catch(() => undefined);
    // A press alone doesn't put anybody into a thread.
    if (d.kind === "message") await this.threads.set(person, root, taker);
  }
  /** Who a message is for: whoever is in its thread, else the chosen one. */
  private async whose({ person, delivery: d, anew }: Entry): Promise<{ who: Target | null; chosen: Target | null }> {
    const chosen = (await this.line.person(person))?.chat ?? null;
    return { who: anew || d.kind === "message" && !d.thread ? chosen : await this.threads.of(person, rootOf(d)) ?? chosen, chosen };
  }
  /** Hands it to whoever is in its thread. Returns what is said there when they aren't any more. */
  private async lost(d: ChatDelivery, who: Target): Promise<((now: string) => string) | null> {
    const label = await this.chatOf(who), gone = (now: string) => `${label} isn't there any more. ${now} answers in this thread from now on.`;
    if (who.kind === "agent") {
      const a = await this.agents.get(who.agent);
      if (!a || a.archived) return gone;
      await this.hand(d, who);
      return null;
    }
    try { await this.hand(d, who); return null; } catch (error) {
      if (error instanceof Refused) return now => `${label} doesn't take messages from this thread any more. ${now} answers here from now on.`;
      // A plugin that is updated is away for a moment too.
      if (error instanceof Away && this.awayFor(who.plugin) > (this.o.goneMs ?? GONE_MS)) return gone;
      throw error;
    }
  }
  /**
   * How long this run has found a plugin away at every try. Never from when the message was written: after a start, or after
   * the computer slept, a plugin that isn't loaded yet has been away for a moment only.
   */
  private awayFor(plugin: string): number {
    const now = (this.o.now ?? Date.now)(), was = this.away.get(plugin), since = was && now - was.last < TRIED_MS ? was.since : now;
    this.away.set(plugin, { since, last: now });
    return now - since;
  }
  private readonly away = new Map<string, { since: number; last: number }>();
  private async hand(d: ChatDelivery, to: Target): Promise<void> {
    if (to.kind === "agent") return this.toAgent(d, to.agent, to.label);
    const offer = (await this.readOffers())[to.plugin];
    if (!offer?.chat) throw new Away(`${to.plugin} doesn't take messages.`);
    const r = await this.o.call(to.plugin, offer.chat, await this.files.hide(d), 25_000);
    if (r.status !== "absent") this.away.delete(to.plugin);
    if (r.status === "absent") throw new Away(`${offer.label} isn't running.`);
    // It answered, with an error of its own or with something else than "saved": it is there, and it refuses this one.
    if (r.status === "unknown" && r.reason === "error") throw new Refused(`${offer.label} refused it: ${r.message}`);
    if (r.status === "unknown") throw new Error(`${offer.label} didn't answer (${r.reason}).`);
    if (!savedSchema.safeParse(r.value).success) throw new Refused(`${offer.label} didn't take it.`);
  }
  private async toAgent(d: ChatDelivery, agent: string, label: string): Promise<void> {
    if (d.kind === "press") { await this.out.send({ key: `over:${d.id}`, person: d.person.id, thread: d.ts, text: `This button is from before ${label} got your messages. Write what you want here instead.` }); return; }
    const a = await this.agents.get(agent);
    if (!a || a.archived) throw new Error(`${label} isn't there any more.`);
    const hidden = await this.files.hide(d);
    if (hidden.kind === "message") await this.agentChat.take(hidden, agent);
  }
  /** The person whose messages this agent gets: only for them, and only while it is chosen, may it write to Slack. */
  async personOf(agent: string): Promise<Person | null> { return (await this.line.people()).find(p => p.chat?.kind === "agent" && p.chat.agent === agent) ?? null; }
  /** Whether this agent may write to Slack, and where: everywhere while it is chosen, else in the threads it is in. */
  async writer(agent: string): Promise<{ person: string; everywhere: boolean } | null> {
    const p = await this.personOf(agent), person = p?.id ?? await this.threads.personOf(agent);
    return person ? { person, everywhere: !!p } : null;
  }
  /** Whether it may write under this message (null: a new one; undefined: where it was last), or why not. */
  async mayWrite(agent: string, thread: string | null | undefined): Promise<{ person: string } | { why: string }> {
    const w = await this.writer(agent);
    if (!w) return { why: "You don't get the messages from Slack any more, so you can't write there." };
    if (w.everywhere) return w;
    const at = thread === undefined ? await this.agentChat.lastThread(agent, w.person) : thread, who = at && await this.threads.of(w.person, at);
    return who && who.kind === "agent" && who.agent === agent ? w : { why: "New messages from Slack go to somebody else now, so you can only write in the threads you are in. Give the link of a message in one of them." };
  }
  /** The chosen agent writes for another one: who that is, or why it can't. */
  async forOther(agent: string, other: string, thread: string | null | undefined): Promise<{ person: string; to: For } | { why: string }> {
    const w = await this.writer(agent);
    if (!w?.everywhere) return { why: w ? "Only the one who gets new messages can write for another agent." : "You don't get the messages from Slack any more, so you can't write there." };
    if (thread) return { why: "What you write for another agent is a message of its own. Leave thread out." };
    const [it, me] = await Promise.all([this.agents.get(other), this.agents.get(agent)]);
    if (it && it.id === agent) return { why: "That is you. Leave agent out." };
    if (!it || it.archived) return { why: "That agent isn't there. Look for its id again." };
    return { person: w.person, to: { agent: it.id, title: cut(it.title), by: cut(me?.title ?? "Another agent") } };
  }
  /** It may have to write there itself. One that was in a thread before has its tools. */
  async equip(agent: string, had: boolean): Promise<void> { if (!had) await this.agentChat.giveTools(agent, false); }
  /** `slack.send`. A message that begins a thread: its replies are for the plugin that is chosen now. Who called isn't known. */
  async send(i: SendInput) {
    const r = await this.out.send(i), chat = i.thread === null && r.sent && !r.duplicate && r.ts ? (await this.line.person(i.person))?.chat : null;
    if (chat?.kind === "plugin") await this.threads.set((await this.line.person(i.person))!.id, r.ts!, chat).catch(error => this.o.log?.(`whose thread it is: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
    return r;
  }
  async listAgents(): Promise<{ id: string; title: string; project: string | null }[]> { return (await this.agents.list()).map(({ id, title, project }) => ({ id, title, project })); }
  private async sayRefused(entry: Entry): Promise<void> {
    const chat = await this.chatOf((await this.whose(entry)).who) ?? "whoever gets your messages", d = entry.delivery, press = d.kind === "press";
    await this.out.send({ key: `refused:${entry.id}`, person: entry.person, thread: d.kind === "message" ? d.thread ?? d.ts : d.ts,
      text: `I couldn't pass this ${press ? "answer" : "message"} on: ${chat} doesn't take it. I keep it and try again now and then. ${press ? "You can also write it here in words." : "You can also send it again in other words."}` });
  }
  private async sayWaiting(entry: Entry): Promise<void> {
    const chat = await this.chatOf((await this.whose(entry)).who), d = entry.delivery;
    await this.out.send({ key: `waiting:${entry.id}`, person: entry.person, thread: d.kind === "message" ? d.thread ?? d.ts : d.ts,
      text: chat ? `I have this, but ${chat} isn't taking messages right now. I'll pass it on as soon as it does.` : "I have this, but nobody is chosen to get your messages. Open Paseo, Settings, Slack, and choose." });
  }

  // What other plugins ask (shared/contract.ts).
  async take(plugin: string, offer: Offer): Promise<{ chat: boolean; menu: boolean }> {
    await this.offer(plugin, offer);
    this.away.delete(plugin);
    const p = await this.line.person();
    const chat = p?.chat?.kind === "plugin" && p.chat.plugin === plugin;
    if (await isSetUp(this.directory)) { if (chat || await this.threads.has(plugin)) await this.inbox.retry(); else this.inbox.kick(); }
    return { chat, menu: p?.menu?.plugin === plugin };
  }
  async view(input: { do: "open"; trigger: string; view: Record<string, unknown> } | { do: "update"; id: string; hash?: string; view: Record<string, unknown> } | { do: "permalink"; channel: string; ts: string }) {
    try {
      const done = await this.line.withApi<{ permalink: string | null }>(async api => {
        if (input.do === "open") { await api.openView({ trigger_id: input.trigger, view: input.view }); return { permalink: null }; }
        if (input.do === "update") { await api.updateView({ view_id: input.id, view: input.view, ...(input.hash ? { hash: input.hash } : {}) }); return { permalink: null }; }
        return { permalink: await api.permalink({ channel: input.channel, message_ts: input.ts }) };
      });
      return done ? { ok: true, permalink: done.permalink } : { ok: false, refused: { code: "off", words: "Slack isn't connected.", retry: false } };
    } catch (error) { return { ok: false, refused: refusalOf(error) }; }
  }
  /** Where a message is, while Slack answers soon: nothing waits for a link. */
  private link(channel: string, ts: string): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>(r => { timer = setTimeout(() => r(null), LINK_MS); });
    return Promise.race([this.line.withApi(api => api.permalink({ channel, message_ts: ts })).catch(() => null), late]).finally(() => clearTimeout(timer));
  }
  async status() {
    const [i, p, on] = [await this.line.info(), await this.line.person(), await this.line.connected()];
    return { v: 1 as const, connected: on, state: this.socket.status().state, app: on ? i.app : null, team: on ? i.team?.id ?? null : null, scopes: on ? i.scopes : [],
      person: p && { id: p.id, user: p.user, team: p.team, dm: await this.inbox.dm(p.id) }, chat: p?.chat?.kind === "plugin" ? p.chat.plugin : null, agent: p?.chat?.kind === "agent" ? p.chat.agent : null, menu: p?.menu?.plugin ?? null };
  }

  // What Settings and the tools do (shared/setup.ts).
  async setup(fresh = false): Promise<SetupView> {
    // The missing permission shows up in Slack's own answer, never in an event: asked again while somebody looks.
    if ((await this.line.person())?.menu && !(await this.line.info()).scopes.includes(MENU_SCOPE) && Date.now() - this.asked > SCOPES_MS) { this.asked = Date.now(); void this.line.refreshScopes().catch(() => undefined); }
    const i = await this.line.info(), on = await this.line.connected(), t = this.socket.status(), b = this.line.boxes(), p = await this.line.person();
    const running = await this.o.running?.().catch(() => null) ?? null;
    if (on) await this.askOffers(running);
    const offers = await this.readOffers(), waiting = await this.inbox.waitingCount();
    const there = (x: PluginTarget | null) => x && { plugin: x.plugin, label: offers[x.plugin]?.label ?? x.plugin, there: running ? running.has(x.plugin) : true };
    const c = p?.chat ?? null, a = c?.kind === "agent" ? await this.agents.get(c.agent).catch(() => undefined) : null;
    // Couldn't be asked: nothing is said about whether it is there.
    const chat = c?.kind === "agent" ? { plugin: null, agent: c.agent, label: a?.title ?? c.label, there: a === undefined || !!a && !a.archived } : c && { ...there(c)!, agent: null };
    const name = i.name ?? (on ? "" : await (this.suggested ??= this.o.suggestName?.() ?? Promise.resolve(null)) ?? "");
    const list = Object.entries(offers).filter(([id]) => !running || running.has(id)).map(([plugin, f]) => ({ plugin, label: f.label, chat: !!f.chat, menu: !!f.menu }));
    const wantsMenu = !!p?.menu || list.some(f => f.menu), appRefused = on && t.state === "unauthorized";
    const pages = appPages(b.appId ?? i.app);
    return {
      connected: on, state: on ? t.state : "off", reason: t.reason, lastError: t.lastError, others: this.others >= 2,
      team: on ? i.team?.name ?? null : null, app: on ? i.app : null, dmUrl: on ? dmUrl(i.team?.id, i.app) : null,
      pages: { app: manifestPage(b.appId ?? i.app), appLevelTokens: pages.appLevelTokens, oauth: pages.oauth, install: pages.install },
      name, manifest: manifestText(name, wantsMenu), createLink: createLink(name, wantsMenu),
      boxes: { app: b.app ? "checked" : appRefused ? "refused" : on ? "kept" : "empty", bot: b.bot ? "checked" : on && b.refused ? "refused" : on ? "kept" : "empty",
        why: appRefused ? explainSlackError(gone(t.reason), "app") : on && b.refused ? explainSlackError(gone(b.refused), "bot") : null },
      code: on ? await this.line.code() : null, person: p && { id: p.id, user: p.user }, chat, menu: there(p?.menu ?? null), offers: list,
      menuNeeds: on && !!p?.menu && !i.scopes.includes(MENU_SCOPE), waiting: { count: waiting.count, oldest: waiting.oldest, refused: waiting.refused, who: waiting.first && await this.elsewhere(waiting.first), refuser: waiting.firstRefused && await this.elsewhere(waiting.firstRefused) }, move: await this.move.view(fresh),
    };
  }
  /** Who it waits for, when that is whoever is in its thread and not the chosen one. */
  private async elsewhere(e: Entry): Promise<string | null> { const { who, chosen } = await this.whose(e); return same(who, chosen) ? null : this.chatOf(who); }
  async paste(text: string | null, box: "app" | "bot"): Promise<PasteAnswer | null> {
    if (text === null) { await this.line.unpaste(box); return null; }
    return this.pasted(await this.line.paste(text, box));
  }
  async connectFiles(app: string, bot: string): Promise<PasteAnswer> { return this.pasted(await this.line.connect({ app, bot })); }
  private async pasted(answer: PasteAnswer): Promise<PasteAnswer> {
    const { app } = await this.line.info(), b = this.line.boxes();
    if (!answer.ok || !app || b.app || b.bot || !await this.line.connected()) return answer;
    if (!await this.takeLock()) return answer;
    const o = await this.owner.read(app);
    if (o.state !== "settled" || o.owner !== PLUGIN_ID) await this.owner.claim(app);
    // The name that stood in the link the app was made from.
    if ((await this.line.info()).name === null) await this.line.setName(await this.suggested ?? "");
    await this.inbox.use(app); await this.threads.use(app);
    this.others = 0;
    await this.connect();
    this.socket.wake();
    return answer;
  }
  private async offered(plugin: string | null, what: "chat" | "menu"): Promise<PluginTarget | null> {
    if (plugin !== null && !(await this.readOffers())[plugin]?.[what]) throw new Error(what === "chat" ? "That plugin doesn't take messages from Slack." : "That plugin has nothing for the message menu.");
    return plugin === null ? null : { kind: "plugin", plugin };
  }
  private async wanted(a: { plugin: string | null; agent?: string }): Promise<Target | null> {
    if (!a.agent) return this.offered(a.plugin, "chat");
    const it = await this.agents.get(a.agent);
    if (!it || it.archived) throw new Error("That agent isn't there any more.");
    return { kind: "agent", agent: it.id, label: it.title };
  }
  /** Who gets the messages now, and who would, by name. The same name twice: nothing would change. */
  async change(a: { plugin: string | null; agent?: string }): Promise<{ from: string | null; to: string | null }> {
    const was = (await this.line.person())?.chat ?? null, chat = await this.wanted(a), from = await this.chatOf(was);
    const to = await this.chatOf(chat);
    return { from, to: same(was, chat) ? from : to === from ? `another agent called ${to}` : to };
  }
  /** Their messages are private: whoever gets them from now on is said where they write them. */
  private async saysWho(person: string, who: string | null, before: boolean): Promise<void> {
    const key = `who:${randomUUID()}`, text = [`From now on ${who ?? "nobody"} gets your ${before ? "new " : ""}messages.`, before && "A thread stays with whoever is in it.", !who && "I keep the others until somebody is chosen in Paseo, Settings, Slack."].filter(Boolean).join(" ");
    for (let tries = 1; tries <= 8; tries++) {
      const r = await this.out.send({ key, person, thread: null, text, plain: true });
      if (r.sent || !r.refused?.retry) return;
      await sleep(backoffMs(tries, this.o.backoff));
    }
  }
  /** For an agent: a code only while nobody is connected. False: somebody is, and nothing changed. */
  firstCode(): Promise<boolean> { return this.line.startCode(true); }
  async act(a: ActInput): Promise<void> {
    const person = async () => { const p = await this.line.person(); if (!p) throw new Error("Nobody is connected yet: send the code to your app in Slack first."); return p.id; };
    switch (a.do) {
      case "name": return this.line.setName(a.name);
      case "code": await this.line.startCode(); return;
      case "chat": {
        const id = await person(), was = (await this.line.person(id))?.chat ?? null, chat = await this.wanted(a);
        await this.line.choose(id, { chat });
        if (!same(was, chat)) void this.saysWho(id, await this.chatOf(chat), was !== null);
        await this.agentChat.release(chat?.kind === "agent" ? chat.agent : null);
        await this.inbox.retry(true); this.inbox.kick();
        if (chat?.kind === "agent") void this.agentChat.giveTools(chat.agent);
        return;
      }
      case "let-go": return this.inbox.letGo();
      case "menu": return this.line.choose(await person(), { menu: await this.offered(a.plugin, "menu") });
      case "move": return this.move.begin();
      case "move-back": return this.move.back();
      case "check": if (await this.line.connected()) { await this.line.refreshScopes().catch(() => undefined); if (this.socket.status().state !== "connected") { await this.connect(); this.socket.wake(); } } return;
      case "disconnect": return this.disconnect();
    }
  }
  private async disconnect(): Promise<void> {
    await this.move.idle();
    await this.socket.stop();
    await this.line.clear(true);
    await this.inbox.stop(); await this.inbox.forget();
    await this.agentChat.stop(); await this.agentChat.forget(); await this.threads.forget();
    await this.files.forget();
    this.o.keepWarm?.(false);
    await this.lock.release(); this.locking = null;
  }

  private async readOffers(): Promise<Record<string, Offer>> {
    if (this.offers) return this.offers;
    const text = await readIfThere(join(this.directory, "offers.json"));
    return this.offers ??= text === null ? {} : JSON.parse(text) as Record<string, Offer>;
  }
  /** A plugin that started before this one was installed offered its menu to nobody: asked once a minute at most, while Settings is open. */
  private async askOffers(running: ReadonlySet<string> | null): Promise<void> {
    if (!running || Date.now() - this.offersAsked < OFFERS_MS) return;
    const known = await this.readOffers(), ask = MENU_TAKERS.filter(t => running.has(t.plugin) && !known[t.plugin]?.menu);
    if (!ask.length) return;
    this.offersAsked = Date.now();
    await Promise.all(ask.map(t => this.o.call(t.plugin, t.rpc, { v: 1 }, OFFER_MS)));
  }
  private async offer(plugin: string, f: Partial<Offer> & { label: string }): Promise<void> {
    const all = await this.readOffers(), next = { label: f.label, chat: f.chat ?? null, menu: f.menu ?? null };
    if (JSON.stringify(all[plugin]) === JSON.stringify(next)) return;
    this.offers = { ...all, [plugin]: next };
    await writeFileAtomic(join(this.directory, "offers.json"), JSON.stringify(this.offers));
  }
}

const cut = (title: string): string => title.length > 80 ? `${title.slice(0, 79).trimEnd()}\u2026` : title;
/** The taker isn't running, or takes nothing: it may come back. */
class Away extends Error {}
const rootOf = (d: ChatDelivery): string => d.thread ?? d.ts;
const laneOf = (t: Target | null): string => !t ? "" : t.kind === "agent" ? `agent:${t.agent}` : `plugin:${t.plugin}`;

/** A kept key worked once: one Slack doesn't know any more was taken back, never "cut short". */
const gone = (code: string | null) => code === "invalid_auth" || code === "not_authed" ? "token_revoked" : code ?? "";
/** Slack's docs name the page (App Manifest, in the app's own settings) but no address for it: the app's first page, which has it in its list. */
const manifestPage = (app: string | null) => app ? `https://api.slack.com/apps/${app}` : "https://api.slack.com/apps";
const same = (a: Target | null, b: Target | null): boolean => a?.kind === "agent" ? b?.kind === "agent" && a.agent === b.agent : (a?.plugin ?? null) === (b?.kind === "plugin" ? b.plugin : null) && b?.kind !== "agent";
