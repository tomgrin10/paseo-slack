import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { homedir, hostname } from "node:os";
import { readIfThere, readJson, writeFileAtomic } from "./files-atomic.ts";
import { readLine, type Back, type Heard, type Keys, type Working } from "../shared/relay/protocol.ts";
import { readInvite } from "../shared/relay/invite.ts";
import { backoffMs, settled, sleep } from "./backoff.ts";
import { LineOwner } from "./line-owner/index.ts";
import { WorkerLock } from "./worker-lock.ts";
import { SlackSocket, type Envelope, type SocketLike } from "./slack-socket.ts";
import { Line, isSetUp, type Person, type PluginTarget, type Target } from "./line.ts";
import { AgentChat, agentChatFile, type Agents } from "./agent-chat.ts";
import { hear } from "./voice.ts";
import { Inbox, inboxFile, Refused, type Entry } from "./inbox.ts";
import { Threads, threadsFile } from "./threads.ts";
import { Out, refusalOf, sentFile } from "./out.ts";
import { Files } from "./files.ts";
import { Move } from "./move.ts";
import { RelayLink } from "./relay/link.ts";
import type { Why } from "./relay/check.ts";
import { relayApi, throughRelay } from "./relay/api.ts";
import { Share, type OwnApp } from "./relay/share.ts";
import { Quick } from "./relay/quick.ts";
import { Door } from "./relay/door.ts";
import { Joiner } from "./relay/joiner.ts";
import { Home } from "./home.ts";
import { CLOUDFLARE_TOKEN, CloudflareError, relayNumber, relayOpener, TOKEN_LINK, TOKENS_PAGE } from "./relay/cloudflare-api.ts";
import { menu } from "./menu.ts";
import { readEnvelope, readHistory, type Known } from "./events.ts";
import { addressOf, homeOf, SlackError, type SlackAuth } from "./slack-api.ts";
import type { PluginCallResult } from "./call-plugin/index.ts";
import type { PostedRow } from "../shared/chat.ts";
import { adminWords, FORWARD, openButton, settingsLink, type Admin, type Answers } from "../shared/home.ts";
import { GIVERS, PLUGIN_ID, type ChatDelivery, type Refusal, savedSchema, stoppedSchema, type StopPress } from "../shared/contract.ts";
import type { SendInput } from "./out.ts";
import { relayPeople, type ActInput, type PasteAnswer, type RelayView, type SetupView } from "../shared/setup.ts";
import { AGENT_SCOPE, BOT_TOKEN_SHAPE, botDmUrl, createLink, dmUrl, manifestText, SLACK_BOT_TOKEN } from "../shared/slack.ts";
import { appPages, explainSlackError, readToken } from "../shared/slack-setup/index.mjs";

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
  /** What a new app is called. */ suggestName?: () => Promise<string | null>;
  /** How this computer's person is called, as far as it knows: only suggested. Without it, as `suggestName`. */ ownerName?: () => Promise<string | null>;
  log?: (line: string) => void;
  base?: string; now?: () => number; open?: (url: string) => SocketLike;
  /** How long Slack may take to say whether an app is still there. */ askMs?: number;
  trialMs?: number; asideMs?: { min: number; max: number }; backoff?: { min: number; max: number }; tellMs?: number; holdMs?: number; othersMs?: number; offersMs?: number;
  lock?: { beatMs?: number; staleMs?: number; pollMs?: number };
  /** How this computer is called at a team's relay. */
  computer?: string;
  /** Cloudflare's API (tests). */
  cloudflare?: string;
  /** A step was reached (tests stop the process there). */
  at?: (step: string) => void;
  /** Another app than the first one: the folder under it where everything of this one is (server/apps.ts). */
  folder?: string;
  /** Which plugins take messages, for every app here. */
  offers?: { all: Record<string, Offer> | null };
  /** This app is set up beside the one that runs: who gets the messages there, and what happens when its person is in. */
  beside?: { carry: () => Promise<{ chat: Target | null } | null>; ready: () => void };
};
export type Offer = { label: string; chat: string | null; /** Where it gets Slack's Stop button. */ stop?: string };
const FILE_MAX = 50 * 1024 * 1024, NO_AGENTS = async (): Promise<never> => { throw new Error("Paseo can't be asked."); };
/** Tries come once a minute at least: a longer pause between two means nobody was looking. */
const GONE_MS = 10 * 60_000, TRIED_MS = 3 * 60_000;
const OFFER_MS = 1_000, OFFERS_MS = 60_000, OTHERS_MS = 60_000, OTHERS_TRIES = 3, LINK_MS = 3_000, ASK_MS = 50;
/** A Stop is for now: a plugin that isn't there by then is never told. */
const STOP_TRIES = 3, STOP_MS = 5_000;
const WORK = { working: "processing", waiting: "suspended", done: "active" } as const;

/** A code that was sent is here in a second or two. After this the page says what is missing. */
const QUIET_MS = 20_000;
export class SlackService {
  private readonly o: ServiceOptions;
  readonly directory: string; private readonly root: string;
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
  /** In place of the socket and of Slack's Web API while the app is a team's. Never both. */
  readonly link: RelayLink;
  readonly share: Share;
  readonly quick: Quick;
  /** Inviting with a link, on the owner's computer; and joining with one, on the other. */
  readonly door: Door; readonly joiner: Joiner;
  readonly homeTab: Home;
  private locking: Promise<boolean> | null = null;
  private stopped = false;
  private readonly under = new Set<Promise<unknown>>();
  private caughtUp = false;
  private others = 0;
  private offersAsked = 0;
  /** Can't be asked for its offer. A newer one offers itself when it starts. */
  private readonly offerless = new Set<string>();
  private othersTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly offers: { all: Record<string, Offer> | null };
  private suggested: Promise<string | null> | null = null; private named: Promise<string | null> | null = null;

  constructor(options: ServiceOptions) {
    const o = this.o = { ...options, open: options.open ?? relayOpener() };
    const home = o.paseoHome ?? process.env.PASEO_HOME ?? join(homedir(), ".paseo"), data = join(home, "plugin-data");
    this.root = join(data, "slack"); this.directory = o.folder ? join(this.root, o.folder) : this.root; this.offers = o.offers ?? { all: null };
    this.owner = new LineOwner({ directory: join(data, "slack-line"), me: PLUGIN_ID, now: o.now });
    this.lock = new WorkerLock(join(this.directory, "worker.lock"), o.lock);
    this.line = new Line({ directory: this.directory, secrets: join(home, "secrets"), base: o.base, now: o.now, allowed: app => this.move.holds(app), relayed: () => relayApi(this.link) });
    this.link = new RelayLink({
      directory: this.directory, name: o.computer ?? hostname().split(".")[0]!, open: o.open, now: o.now, backoff: o.backoff, log: o.log,
      onEnvelope: (e, about) => this.fromRelay(e, about), onStop: e => this.stopFromRelay(e), onThrown: (why, press) => this.sayThrown(why, press), onBack: (state, back) => { void this.during(this.back(state, back)).catch(error => o.log?.(`who came back from Slack: ${(error as Error)?.name}`)); },
      onTold: (device, letter, from) => this.door.told(device, letter, from), onNote: letter => this.joiner.got(letter), onOpen: () => { void this.during(this.joiner.next()).catch(error => o.log?.(`joining: ${(error as Error)?.name}`)); },
      onJoined: greeted => { void this.during(this.joined(greeted)).catch(error => o.log?.(`after joining: ${String((error as Error)?.message ?? error).slice(0, 200)}`)); },
      onLive: e => this.menuFromRelay(e),
      onReady: () => { void this.during(this.door.ready()).catch(error => o.log?.(`letters to the team: ${(error as Error)?.name}`)); void this.during(this.homeTab.show()); void this.during(this.tellNewer()).catch(error => o.log?.(`a newer relay wasn't said: ${(error as Error)?.name}`)); },
    });
    this.share = new Share({ directory: this.directory, base: o.cloudflare, open: o.open, now: o.now, at: o.at });
    this.quick = new Quick({ keyFile: join(this.root, "key-left.json"), share: this.share, link: this.link, base: this.line.base, now: o.now, log: o.log, name: () => this.appName(), begin: () => this.goToTeam(), check: bot => this.line.checkBot(bot), sync: () => this.sync(),
      hello: async () => this.helloWords(await this.firstChat()) });
    this.door = new Door({ directory: this.directory, link: this.link, client: () => this.share.client(), base: this.line.base, now: o.now, log: o.log,
      tell: async m => {
        const p = await this.line.person(), to = m.open ? settingsLink(await server()) : null; if (!p) return null;
        const blocks = [{ type: "section", text: { type: "plain_text", text: m.text, emoji: false } }, ...(to ? [openButton(to)] : [])];
        if (m.ts) return (await this.out.edit({ person: p.id, ts: m.ts, text: m.text, blocks })).edited ? m.ts : null;
        return (await this.out.send({ key: m.key, person: p.id, thread: null, text: m.text, blocks, plain: true })).ts;
      } });
    this.joiner = new Joiner({ directory: this.directory, link: this.link, base: this.line.base, now: o.now, log: o.log, onSecret: () => { this.oldKey = false; void this.during(this.sync()).catch(error => o.log?.(`after the key came: ${(error as Error)?.name}`)); } });
    // As Paseo itself finds it.
    const server = async () => process.env.PASEO_SERVER_ID?.trim() || (await readIfThere(join(home, "server-id")))?.trim() || null;
    this.homeTab = new Home({
      file: join(this.directory, "home.json"), log: o.log, clock: o.now, now: () => this.whoAnswers(),
      server,
      publish: (user_id, view) => this.line.withApi(api => api.publishHome({ user_id, view })),
    });
    this.files = new Files({ directory: this.directory, token: () => this.line.botToken(), base: this.line.base,
      relay: async () => (await this.line.info()).relay ? async id => (await this.link.file(id)).bytes : null });
    this.out = new Out({ file: sentFile(this.directory), api: fn => this.line.withApi(fn), clean: async t => this.link.clean(await this.line.clean(t)),
      to: async id => { const p = await this.line.person(id); return p && { id: p.id, dm: await this.inbox.dm(p.id) }; } });
    this.threads = new Threads(threadsFile(this.directory));
    this.inbox = new Inbox({
      file: inboxFile(this.directory), now: o.now, backoff: o.backoff, tellMs: o.tellMs, holdMs: o.holdMs, at: o.at, log: o.log,
      api: async () => { const t = await this.line.botToken(); return t ? this.line.api(t) : null; },
      read: (m, person, dm) => this.reading ? readHistory(m, dm, { id: person, user: this.reading.users.get(person) ?? "" }, this.reading.known) : null,
      deliver: entry => this.deliver(entry), lane: async entry => laneOf((await this.whose(entry)).who), waiting: entry => this.sayWaiting(entry), refused: entry => this.sayRefused(entry), asideMs: o.asideMs,
    });
    this.agents = o.agents ?? { get: NO_AGENTS, list: NO_AGENTS, send: NO_AGENTS, turns: NO_AGENTS, cancel: NO_AGENTS, refresh: NO_AGENTS };
    this.agentChat = new AgentChat({
      file: agentChatFile(this.directory), agents: this.agents, now: o.now, collect: o.collect, backoff: o.backoff, tellMs: o.tellMs, lostMs: o.lostMs, log: o.log,
      path: (s, name, type) => this.files.named(s.at, FILE_MAX, name, type), hear: o.hear ?? (path => hear(path, { paseoHome: home, log: o.log })),
      send: i => this.out.send(i), working: i => this.working(i), shows: () => this.shows(), edit: i => this.out.edit(i), link: (dm, ts) => this.addressIn(dm, ts), show: o.show,
      began: async (agent, person, ts) => { await this.threads.set(person, ts, { kind: "agent", agent, label: (await this.agents.get(agent).catch(() => null))?.title ?? "The agent" }); }, back: d => this.inbox.back(d),
    });
    this.socket = new SlackSocket({
      token: () => this.line.appToken(), api: t => this.line.api(t), may: () => this.may(), open: o.open, now: o.now, backoff: o.backoff, log: o.log,
      onEnvelope: e => this.envelope(e), onHello: h => this.hello(h), onClosed: () => { this.caughtUp = false; this.inbox.closed(); },
    });
    this.move = new Move({
      directory: this.directory, pluginData: data, owner: this.owner, now: o.now, trialMs: o.trialMs, call: o.call, at: o.at, log: o.log,
      busy: async () => (await this.line.info()).relay || await this.line.connected(), ready: () => this.caughtUp && this.socket.status().state === "connected",
      connect: () => { void this.connect(); }, quiet: async () => { await this.socket.stop(); }, handled: async () => { const p = await this.line.person(); return p ? this.inbox.handled(p.id) : { mark: null, seen: [], threads: [] }; },
      leave: async () => { await this.homeTab.clear(); await this.line.clear(false); this.others = 0; },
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
    this.share.start();
    if (!await this.isSetUp() && !await this.move.underWay()) return;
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
    await this.quick.stop();
    await this.share.stop();
    await this.link.stop();
    await this.homeTab.stop();
    await this.inbox.stop();
    await this.agentChat.stop();
    // Written down later, it would go over what the next worker wrote, or be posted twice.
    await settled([...this.under, this.door.settled(), ...this.out.posting()]);
    await this.lock.release();
  }

  /** Keys of an app of one's own, or a line to a team's: the one thing read while nobody has set this up. */
  private async isSetUp(): Promise<boolean> { return await isSetUp(this.directory) || await hasTeam(this.directory); }
  private during<T>(p: Promise<T>): Promise<T> { const run = p.finally(() => { this.under.delete(run); }); this.under.add(run); return run; }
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
    if (await hasTeam(this.directory)) {
      await this.link.start();
      // Paseo may have stopped between the two when the owner joined: the address and the signing secret don't stay side by side.
      if (this.link.status().owner && this.link.joined()) await this.share.done();
      await this.sync(); this.link.wake(); return;
    }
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
    void this.during((async () => {
      await this.line.heardApp(h.app);
      const known = await this.line.known();
      this.reading = known && { known, users: new Map([...known.people].map(([user, id]) => [id, user])) };
      if (await this.inbox.catchUp()) this.caughtUp = true;
      if (!this.stopped) await this.line.refreshScopes().catch(() => undefined);
      await this.homeTab.show();
    })()).catch(error => this.o.log?.(`after connecting: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  }

  // A team's app, behind a relay (docs/relay.md).
  private team: Promise<void> = Promise.resolve();
  /**
   * A shared app has no move and no socket, so this record says to other plugins here that its messages come through this one.
   * Never over somebody else's, unless they say themselves that they have no such app any more, and not while another plugin is connected to the app or couldn't be asked: the next message tries again.
   */
  private async writeDown(app: string): Promise<void> {
    try {
      // The question to another plugin can take seconds, and this computer may have left meanwhile.
      const was = await this.owner.read(app), left = was.state === "settled" && was.owner !== PLUGIN_ID && await this.move.without(was.owner, app) ? was.owner : null;
      if (was.state !== "none" && !left || await this.move.holds(app) || this.link.info()?.app !== app) return;
      await (this.writing = left ? this.owner.claimFrom(app, left) : this.owner.claimFree(app));
    } catch (error) { this.o.log?.(`who has the app wasn't written down: ${(error as Error)?.name}`); }
  }
  private writing: Promise<unknown> = Promise.resolve();
  /** Not here any more. An app that another plugin gave stays written down: that is how it can have it back. */
  private async crossOut(app: string): Promise<void> {
    try { await this.writing.catch(() => undefined); if (!await this.move.brought(app)) await this.owner.release(app); }
    catch (error) { this.o.log?.(`the record of who has the app stays: ${(error as Error)?.name}`); }
  }
  /** Whose this computer is there, as the rest of the plugin knows its person. */
  private sync(): Promise<void> {
    const run = this.team.then(async () => {
      const t = this.link.info();
      // Without the Allow there is no app to write to yet, and maybe not even a workspace.
      if (!t || !t.team || this.link.noSecretYet() || (await this.share.view()).app?.allowed === undefined && await this.quickUnderWay()) return;
      const was = await this.line.info(); if (was.relay && was.app && was.app !== t.app) await this.crossOut(was.app);
      for (const id of await this.line.useTeam(t, await this.firstChat())) { await this.inbox.forget(id); await this.agentChat.forget(id); await this.threads.forget(id); }
      if (!t.app) return;
      if (t.user) await this.writeDown(t.app);
      await this.inbox.use(t.app); await this.threads.use(t.app);
      const p = t.user ? await this.line.person() : null;
      if (p && t.dm && await this.inbox.dm(p.id) !== t.dm) await this.inbox.adopt(p.id, t.dm, { mark: null, seen: [], threads: [] });
    });
    this.team = run.catch(() => undefined);
    return run;
  }
  /** The signature, the person and the number are checked already (server/relay/check.ts). */
  private async fromRelay(e: Envelope, { late, happened }: { late: boolean; happened: number }): Promise<void> {
    if (!await this.lock.held()) throw new Error("another worker has this now");
    await this.sync();
    const known = await this.line.known();
    if (!known) throw new Error("not set up");
    this.oldKey = false;
    if (!this.heard) { this.heard = true; await this.share.heardOne(); }
    const read = readEnvelope(e, known, true);
    if (read.is !== "delivery") return;
    if (this.link.hasKey(JSON.stringify(e.payload))) return this.sayKey();
    const d = read.delivery;
    // "Yes" to a question of yesterday may be the wrong answer today. The buttons are still there.
    if (d.kind === "press" && (this.o.now ?? Date.now)() - happened > PRESS_MS) return this.sayAbout(d.thread ?? d.ts, "This press only reached me now, so I didn't pass it on. If it is still your answer, press again.");
    await this.inbox.take(throughRelay(d, late));
  }
  private async stopFromRelay(e: Envelope): Promise<void> {
    const known = await this.lock.held() ? await this.line.known() : null, read = known && readEnvelope(e, known, true);
    if (read?.is === "stop") await this.stopThread(read);
  }
  /** Slack's Stop button. Only in this person's own chat with the app. */
  private async stopThread(s: { person: string; dm: string; thread: string; at: string }): Promise<void> {
    if (await this.inbox.dm(s.person) !== s.dm) return;
    // As in `works`: while the first message of a thread is still being taken, nobody is known for it yet.
    const who = await this.threads.of(s.person, s.thread) ?? (await this.line.person(s.person))?.chat, offer = who?.kind === "plugin" ? (await this.readOffers())[who.plugin] : null;
    if (who?.kind !== "plugin" || !offer?.stop) return this.agentChat.halt(s);
    // Slack waits for its answer only a moment, and the plugin may take longer.
    void this.during(this.stopPlugin(who.plugin, offer.stop, s)).catch(error => this.o.log?.(`Stop: ${(error as Error)?.name}`));
  }
  private async stopPlugin(plugin: string, rpc: string, s: { person: string; dm: string; thread: string; at: string }): Promise<void> {
    const { app } = await this.line.info(); if (!app) return;
    const press: StopPress = { v: 1, app, person: s.person, dm: s.dm, thread: s.thread, at: s.at };
    for (let n = 1; n <= STOP_TRIES && !this.stopped; n++) {
      const r = await this.o.call(plugin, rpc, press, STOP_MS), said = r.status === "ok" ? stoppedSchema.safeParse(r.value).data : null;
      // Slack goes on showing that somebody works until it is told.
      if (said) { if (!said.stopped) await this.working({ person: s.person, thread: s.thread, status: "active" }); return; }
      if (n < STOP_TRIES) await sleep(backoffMs(n, this.o.backoff ?? { min: 1_000, max: 4_000 }));
    }
    if (!this.stopped) await this.out.send({ key: `no-stop:${s.thread}:${s.at}`, person: s.person, thread: s.thread, text: `I couldn't stop this: ${await this.chatOf({ kind: "plugin", plugin })} didn't answer. Press Stop again in a moment, or stop it in Paseo.` });
  }
  /**
   * `slack.working`. Nothing of it is kept here: who works also says when it is over. Only in a thread that plugin has, so none
   * speaks for an agent, and only with a place for Stop, because Slack shows that button too.
   */
  async works(i: { plugin: string; person?: string; thread: string; status: keyof typeof WORK }): Promise<{ told: boolean; refused?: Refusal }> {
    const no = (code: string, words: string, retry = false) => ({ told: false, refused: { code, words, retry } });
    const p = await this.line.connected() ? await this.line.person(i.person) : null;
    if (!p) return no("off", "Slack isn't connected.");
    const who = await this.threads.of(p.id, i.thread) ?? p.chat;
    if (who?.kind !== "plugin" || who.plugin !== i.plugin) return no("not-yours", "Somebody else answers in this thread.");
    // What it said before an older version came back, it may still end.
    if (i.status !== "done" && !(await this.readOffers())[i.plugin]?.stop) return no("no-stop", "Say in slack.take where Slack's Stop button goes. Slack shows it together with this.");
    if (!await this.shows()) return no("no-agent", "The app isn't an agent in Slack, so Slack can't show this.");
    const r = await this.working({ person: p.id, thread: i.thread, status: WORK[i.status] });
    return r === "done" ? { told: true } : r === "later" ? no("later", "Slack can't be told right now.", true) : no("refused", "Slack doesn't take this.");
  }
  /** Of a team's app only the owner's computer knows whether it is an agent. The others ask, and a no is one. */
  private async shows(): Promise<boolean> { const i = await this.line.info(); return i.relay ? (await this.share.view()).agent !== false : i.scopes.includes(AGENT_SCOPE); }
  /** Whether the app works on something, for Slack to show. */
  private async working({ person, thread, status }: { person: string; thread: string; status: Working }): Promise<"done" | "later" | "no"> {
    const dm = await this.inbox.dm(person);
    if (!dm) return "no";
    try { return await this.line.withApi(async api => { await api.working({ channel_id: dm, thread_ts: thread, status }); return true; }) ? "done" : "later"; }
    catch (error) { const { code, retry } = refusalOf(error); if (!retry) this.o.log?.(`Slack doesn't show that the agent works: ${code}`); return retry ? "later" : "no"; }
  }
  /** Something came from Slack since the start. */
  private heard = false;
  /** One line about a message that goes no further. Nothing waits for it. */
  private sayAbout(thread: string | null, text: string): void { void this.during((async () => { const p = await this.line.person(); if (p) await this.says(p.id, text, thread); })()).catch(error => this.o.log?.(`a line wasn't posted: ${(error as Error)?.name}`)); }
  private sayKey(): void {
    this.sayAbout(null, `That message has your team's line or its key in it, so I didn't pass it on. The key must stay out of Slack. Delete the message, ${this.link.status().owner ? "then change the key in Paseo, Settings, Slack" : "and ask the admin of this app to change the key"}.`);
  }
  /** A message that didn't fit the key: said once, until the key here is another one or a message fits. */
  private oldKey = false;
  private sayThrown(why: Why, press: Envelope | null): void {
    const m = press?.payload?.message as { ts?: unknown; thread_ts?: unknown } | undefined, thread = [m?.thread_ts, m?.ts].find(t => typeof t === "string" && /^\d{1,12}\.\d{6}$/.test(t)) as string | undefined;
    if (why === "question" && thread) return this.sayAbout(thread, "That press doesn't count: the question above isn't as I sent it. Write your answer here in words instead.");
    if (why !== "signature" || this.oldKey) return;
    this.oldKey = true;
    this.sayAbout(null, this.link.status().owner ? "A message came that doesn't fit this app's signing secret, so I didn't pass it on. Did you change it in Slack? Then paste the new one in Paseo, Settings, Slack, Your team, under Change the key." : "A message came that doesn't fit your team's line, so I didn't pass it on. The key was probably changed. Ask the admin of this app for the new line, paste it in Paseo, Settings, Slack, and send your message again.");
  }
  /** A press in the message menu of an app from before. */
  private async menuFromRelay(e: Envelope): Promise<Record<string, unknown> | void> {
    const known = await this.lock.held() ? await this.line.known() : null, read = known && readEnvelope(e, known, true);
    if (read?.is !== "menu") throw new Error("no menu");
    if (this.link.hasKey(JSON.stringify(e.payload))) return this.sayKey();
    return this.pressedMenu(known!, read);
  }
  /** The one plugin that takes messages, when there is only one. */
  private async onlyChat(): Promise<PluginTarget | null> { const only = Object.entries(await this.readOffers()).filter(([, f]) => f.chat); return only.length === 1 ? { kind: "plugin", plugin: only[0]![0] } : null; }
  private async quickUnderWay(): Promise<boolean> { const v = await this.share.view(); return !!v.app && !v.app.allowed; }
  /** Who gets a new person's messages: whoever gets them in the app from before, else the only plugin that takes any. */
  private async firstChat(): Promise<Target | null> { return (await this.o.beside?.carry())?.chat ?? this.onlyChat(); }
  /** `greeted`: the app wrote to them already, to open the chat. */
  private async joined(greeted: boolean): Promise<void> {
    await this.sync();
    if (this.link.status().owner) await this.share.done(greeted);
    const p = await this.line.person();
    if (p && !greeted) await this.says(p.id, await this.helloWords(p.chat));
    this.o.beside?.ready();
  }
  private async helloWords(to: Target | null): Promise<string> {
    const chat = await this.chatOf(to), beside = !!this.o.beside;
    // Both apps have the same name in Slack.
    const admin = await this.admin();
    return `${admin && admin !== "you" ? `You're in. ${adminWords(admin)}` : "Connected."} ${beside ? "I'm your new Paseo app, and your old one isn't used now. " : ""}${chat ? `${beside ? "From now on write" : "Write"} to me here and ${chat} answers. ${FORWARD}` : "Now open Paseo, Settings, Slack, and choose who gets your messages."}`;
  }
  /** How many others are in this app, when it is run from here. Null: nobody could say. */
  async teammates(): Promise<number | null> { return this.link.status().owner ? (await this.mates())?.length ?? null : 0; }
  private async mates() { const said = relayPeople.safeParse(await inTime(this.link.people())); return said.success ? said.data.people.filter(p => !p.owner) : null; }
  /** Before this app is removed: the others are taken out, so nobody goes on using it. An error says who is still in. So does one when the relay can't be asked: then they stay in until it is deleted, and the person says that this is all right. */
  async takeOut(): Promise<void> {
    if (!this.link.status().owner || !await this.line.person()) return;
    if (this.link.status().state !== "connected") throw new Error("Paseo can't reach the relay now, so nobody was taken out and nothing was removed. Try again, or remove it anyway.");
    const all = await this.mates();
    if (!all) throw new Error("The relay didn't say who is in, so nobody was taken out and nothing was removed. Try again, or remove it anyway.");
    const names = new Map((await this.door.list()).map(x => [x.device, x.person])), out: string[] = [], still: string[] = [];
    await Promise.all(all.map(async p => { if (await inTime(this.link.remove(p.device).then(() => true))) out.push(p.device); else still.push(names.get(p.device) ?? p.name); }));
    if (!still.length) return;
    // It goes on being used, so the own list has only who is really in.
    for (const device of out) if (names.has(device)) await inTime(this.door.remove(device, true));
    this.asking.at = 0;
    throw new Error(`${still.join(", ")} ${still.length === 1 ? "is" : "are"} still in it: the relay stopped answering. Here nothing was removed. Try again, or remove it anyway.`);
  }
  /** What stays of this app elsewhere when it is removed here: only the person can delete that. Null: it is somebody else's. */
  async elsewhereToo(): Promise<{ app: string | null; relay: { account: string; script: string } | null } | null> {
    const i = await this.line.info(), at = await this.share.there();
    if (i.relay && !at || await this.joiner.underWay()) return null;
    return { app: i.app ?? at?.app ?? (this.link.info()?.app || null), relay: at && { account: at.account, script: at.script } };
  }
  /** Removed here, however far it is set up. Nobody else is asked. What may still be at Cloudflare. */
  async removeHere(): Promise<{ account: string; script: string } | null> {
    if (await this.move.underWay()) throw new Error("Wait until the move is over.");
    this.quick.forget();
    await this.homeTab.clear();
    if (!await this.share.begun()) { await this.disconnect(); return null; }
    const left = await this.share.drop();
    await this.clear();
    return left;
  }
  /** Back to the choice where the relay goes, before it is theirs and answers. What may still be at Cloudflare. */
  async goBack(): Promise<{ account: string; script: string } | null> { this.quick.forget(); this.own = false; return this.share.drop(); }
  /** Whether its person is in: from here on it can be the one that is used. */
  async ready(): Promise<boolean> { return this.link.joined() && !!await this.line.person(); }
  /** Whether Slack still has this app, asked while it runs. Null: nobody could say in time. */
  async atSlack(ms: number, over: () => boolean): Promise<boolean | null> {
    const end = Date.now() + ms;
    // Through a relay nothing can be asked by itself: its Home tab is written as soon as it is connected, and that tells.
    if (!(await this.line.info()).relay) void this.during(this.line.refreshScopes()).catch(() => undefined);
    while (this.line.atSlack() === null && Date.now() < end && !over()) await sleep(ASK_MS);
    return this.line.atSlack();
  }
  /** Another app takes over: said here, and the Home tab doesn't go on naming an agent. As far as Slack can be reached soon. */
  async goQuiet(words: string): Promise<void> {
    const p = await this.line.person();
    if (!p || !await this.line.connected()) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all([this.out.send({ key: `quiet:${randomUUID()}`, person: p.id, thread: null, text: words, plain: true }), this.homeTab.clear()]).catch(() => undefined), new Promise(done => { t = setTimeout(done, QUIET_MOST_MS); })]);
    clearTimeout(t);
  }
  /** Everything of this app that is here, while it isn't running. Nobody else hears of it. */
  async throwAway(): Promise<void> { await this.share.remove(null); await rm(join(this.directory, "home.json"), { force: true }); await this.clear(); }
  /** Somebody came back from Slack: the owner themself while the app is made, or later somebody who joins. */
  private async back(state: string, b: Back): Promise<void> { return await this.door.waits(state) ? this.door.came(state, b) : this.quick.came(state, b); }
  /** Whether this Paseo can go to a team's app now. */
  private async free(): Promise<void> {
    if (await this.move.underWay()) throw new Error("Wait until the move is over.");
    if (!(await this.line.info()).relay && await this.line.connected()) throw new Error("This Paseo is connected to an app of its own. Remove it first.");
    if (this.link.info()?.user && !this.link.out() && !await this.joiner.underWay()) throw new Error(`This computer is in a team's app already. ${this.link.status().owner ? "Remove" : "Leave"} it first.`);
  }
  /** Whether a line only brings another key for the app this computer is in. */
  private newKeyIn(line: string): boolean { const l = readLine(line); return !!l && !this.link.noSecretYet() && this.link.sameApp(l) === "new-key"; }
  private async join(line: string): Promise<void> {
    if (readInvite(line)) return this.joinWith(line);
    // Whoever asked with a link and has a line now begins anew: nobody let them in yet.
    const l = readLine(line), same = l && !this.link.noSecretYet() && this.link.sameApp(l);
    if (!l) throw new Error("That isn't a link or a line for a team. Copy the whole of it.");
    if (same && await this.share.there()) throw new Error("This is your own app. Change its key with Change the key.");
    if (same === "same") throw new Error("This computer has that line already. If the key was changed, ask for the new one.");
    if (same) { await this.link.newKey(l); this.oldKey = false; return; }
    await this.free();
    if (!await this.takeLock()) throw new Error("Paseo is restarting this plugin. Try again in a moment.");
    if (await this.share.there()) throw new Error(OWNERS);
    this.o.keepWarm?.(true);
    await this.agentChat.start(); this.inbox.start();
    await this.joiner.forget();
    await this.link.join(line);
    await this.sync();
  }
  /** The link holds no key and does nothing by itself: the person presses first, where it says who runs the app and what they can do. */
  async joinWith(link: string, /** An agent brought it: never in the place of one that is there. */ keep = false): Promise<void> {
    const i = readInvite(link);
    if (!i) throw new Error("That isn't an invitation. Copy the whole link.");
    if (await this.share.there()) throw new Error(this.link.info()?.url === i.url ? "This is your own app. The link is for the others in your team." : OWNERS);
    await this.free();
    await this.joiner.begin(link, true, keep);
  }
  private async goToTeam(): Promise<void> {
    if (!await this.takeLock()) throw new Error("Paseo is restarting this plugin. Try again in a moment.");
    this.o.keepWarm?.(true);
    await this.agentChat.start(); this.inbox.start();
  }
  /** The relay is there and the Slack app was made: its two keys. The one for posting goes on to the relay and isn't kept here. */
  private async shareApp(given: string | null, bot: string): Promise<void> {
    await this.free();
    const to = await this.share.there(), app = (await this.share.view()).app, secret = given ?? app?.secret ?? "";
    if (!to?.keys) throw new Error("Make the relay first.");
    // Also not for a relay that Cloudflare deletes in an hour, or that nobody has any more.
    if ((await this.share.view()).state !== "app") throw new Error("The relay isn't ready yet. Go on with it in Settings, Slack, until it says that Slack can find it.");
    if (!/^[0-9a-f]{32}$/i.test(secret.trim())) throw new Error(NO_SECRET);
    const token = readToken(bot).kind === "bot" ? readToken(bot).token : null;
    if (!token) throw new Error("That isn't the bot token. It begins with xoxb- and is on the app's page under Install App.");
    const auth = await this.line.checkBot(token).catch((error: unknown) => { const e = explainSlackError(error instanceof SlackError && error.status ? error.code : "network", "bot"); throw new Error(`${e.problem} ${e.fix}`); });
    if (app) return this.quick.byHand(() => this.bringApp(to, app, secret, token, auth));
    return this.bringApp(to, app, secret, token, auth);
  }
  private async bringApp(to: { url: string; relayKey: string; door: string; keys: Keys | null }, app: OwnApp | null, secret: string, token: string, auth: SlackAuth): Promise<void> {
    if (app?.team && auth.team_id !== app.team) throw new Error("That token is from another workspace. Copy the one of the app that Paseo just made.");
    await this.goToTeam();
    await this.link.own({ url: to.url, relayKey: to.relayKey, door: to.door, app: app?.id ?? "", team: auth.team_id, secret: secret.trim().toLowerCase(), name: String(auth.team ?? "").slice(0, 80) || auth.team_id, home: homeOf(auth.url) }, to.keys!, auth.user_id);
    try {
      for (const end = Date.now() + BRING_MS; this.link.status().state === "connecting" && Date.now() < end;) await sleep(50);
      await this.link.bringApp(token);
    } catch { await this.link.forget(); throw new Error("The relay didn't take the bot token. Try again in a moment."); }
    // Installed there by hand. Who they are, the code says.
    if (app) await this.share.setApp({ ...app, states: [], allowed: true });
    if (auth.scopes) await this.share.isAgent(auth.scopes.includes(AGENT_SCOPE));
    await this.sync();
  }
  /** Slack signs with another key from now on. The relay hears only that lines from before don't count any more. */
  private async shareKey(given: string): Promise<void> {
    const secret = given.trim().toLowerCase();
    if (!await this.share.there() || this.link.status().state !== "connected") throw new Error("The relay isn't connected. Try again when it is.");
    if (!/^[0-9a-f]{32}$/.test(secret)) throw new Error(NO_SECRET);
    if (this.link.isKey(secret)) throw new Error("That is the signing secret from before. Press Regenerate beside it in Slack, then copy the new one.");
    await this.link.changeKey(secret);
    await this.door.newKey();
    this.oldKey = false; this.asking.at = 0;
  }
  /** The new version takes the old one's place, with everything it keeps. */
  private async shareUpdate(token: string): Promise<void> {
    await this.share.renew(token).catch((error: unknown) => { throw error instanceof CloudflareError ? new Error(`${error.message} ${error.fix}`) : error; });
    this.asking.at = 0;
  }
  /** Nobody looks at Settings by themself, and a newer relay may be a safer one. */
  private async tellNewer(): Promise<void> {
    const p = this.link.status().owner ? await this.line.person() : null;
    if (p && await this.share.tell()) await this.says(p.id, "There is a newer version of the relay your team uses. You can update it in Paseo, Settings, Slack.");
  }
  private async shareStop(token: string | null): Promise<void> {
    const to = await this.share.there();
    if (!to) throw new Error("There is no relay from here.");
    // First of all: nothing is made for it from here on, and the key is ended.
    this.quick.forget();
    // So the others' Paseos say so, and don't look for it for ever.
    if (token && this.link.status().state === "connected") await Promise.race([(async () => { const { people } = relayPeople.parse(await this.link.people()); await Promise.all(people.filter(p => !p.owner).map(p => this.link.remove(p.device))); })().catch(() => undefined), sleep(LINK_MS)]);
    await this.homeTab.clear();
    await this.share.remove(token).catch((error: unknown) => { void this.during(this.homeTab.show()); throw error instanceof CloudflareError ? new Error(`${error.message} ${error.fix}`) : error; });
    await this.clear();
  }
  private asking: { at: number; team: RelayView["team"]; /** The relay's own. Null: it wasn't asked. */ version: string | null } = { at: 0, team: null, version: null };
  private async relayed(): Promise<RelayView | null> {
    const t = this.link.info(), s = this.link.status();
    if (!t) return null;
    if (!s.owner) this.asking = { at: 0, team: null, version: null };
    // Who was in it is still true while the relay is away, and whoever removes the app has to know. Nobody can be let in meanwhile.
    else if (s.state !== "connected") this.asking = { at: 0, team: this.asking.team && { people: this.asking.team.people.map(p => ({ ...p, connected: false })), asking: [] }, version: null };
    else if (Date.now() - this.asking.at > PEOPLE_MS) {
      const said = await inTime(this.link.people());
      const team = relayPeople.safeParse(said), asking = new Map((await this.door.asking()).map(({ device, ...x }) => [device, x])), own = await this.door.list(), names = new Map(own.map(x => [x.device, x.person])), page = <T extends { user: string }>(p: T) => ({ ...p, url: accountUrl(t.home, t.team, p.user) });
      this.asking = { at: Date.now(), team: team.success ? { people: team.data.people.map(p => ({ ...page(p), person: names.get(p.device) ?? null, unnamed: false })).concat(own.filter(x => ![...team.data.people, ...team.data.asking].some(p => p.device === x.device)).map(x => ({ ...page(x), owner: false, connected: false, unnamed: true }))), asking: team.data.asking.map(p => { const { replaces, ...link } = asking.get(p.device) ?? { replaces: null, none: true as const }, r = replaces ?? p.replaces; return { ...page(p), link: "none" in link ? null : link, ...(r ? { replaces: r } : {}) }; }) } : null, version: team.success ? team.data.version ?? "" : null };
    }
    return { state: s.state, host: new URL(t.url).host, owner: s.owner, invited: this.link.invited(), code: s.code, account: s.account, accountUrl: s.account && accountUrl(t.home, t.team, s.account), thrownAway: s.thrownAway, why: s.lastWhy, lastError: s.lastError, admin: s.owner ? null : await this.joiner.admin(), team: this.asking.team };
  }

  private pressedMenu(known: Known, read: { user: string | null; payload: Record<string, unknown> }) {
    return menu({ mine: user => !!user && !!known.people.get(user), api: fn => this.line.withApi(fn) }, read.user, read.payload);
  }
  private async envelope(e: Envelope): Promise<Record<string, unknown> | void> {
    const known = await this.line.known();
    if (!known) throw new Error("not set up");
    const read = readEnvelope(e, known);
    if (read.is === "delivery") return this.inbox.take(read.delivery);
    if (read.is === "menu") return this.pressedMenu(known, read);
    if (read.is === "stop") return this.stopThread(read);
    if (read.is !== "stranger") return;
    if (read.code && read.user) {
      const only = Object.entries(await this.readOffers()).filter(([, f]) => f.chat);
      const done = await this.line.tryCode(read.code, read.user, only.length === 1 ? { kind: "plugin", plugin: only[0]![0] } : null);
      if (done.said === "paired") {
        for (const id of done.left) { await this.inbox.forget(id); await this.agentChat.forget(id); await this.threads.forget(id); }
        await this.inbox.use(known.app); await this.threads.use(known.app);
        await this.inbox.consumed(done.person.id, read.dm, read.ts);
        void this.during(this.homeTab.show());
        void this.out.send({ key: `hello:${read.dm}:${read.ts}`, person: done.person.id, thread: null, text: await this.helloWords(done.person.chat) }).catch(() => undefined);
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
    const entry = { person, delivery: { ...d, source: "slack" as const, link: await this.addressIn(d.dm, d.ts) } };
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
  /** The app is run by somebody else, who could write in this person's name (docs/relay.md). */
  private theirs(relay: boolean): boolean { return relay && !this.link.status().owner; }
  private readonly away = new Map<string, { since: number; last: number }>();
  private async hand(d: ChatDelivery, to: Target): Promise<void> {
    if (to.kind === "agent") return this.toAgent(d, to.agent, to.label);
    const offer = (await this.readOffers())[to.plugin];
    if (!offer?.chat) throw new Away(`${to.plugin} doesn't take messages.`);
    // Looked at now, not when it came: what was switched off meanwhile doesn't count any more.
    const unproven = this.theirs((await this.line.info()).relay) && !(await this.line.person(d.person.id))?.counts;
    const r = await this.o.call(to.plugin, offer.chat, { ...await this.files.hide(d), ...(unproven ? { unproven: true } : {}) }, 25_000);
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
  /** `slack.send`. A message that begins a thread: its replies are for the plugin that is chosen now. Who called isn't known. */
  send(i: SendInput) { return this.during(this.sendIt(i)); }
  private async sendIt(i: SendInput) {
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
  /** `menu`: older plugins still ask for the message menu. Nobody gets it. */
  async take(plugin: string, offer: Offer): Promise<{ chat: boolean; menu: false }> {
    await this.offer(plugin, offer);
    this.away.delete(plugin);
    const p = await this.line.person();
    const chat = p?.chat?.kind === "plugin" && p.chat.plugin === plugin;
    if (await this.isSetUp()) { if (chat || await this.threads.has(plugin)) await this.inbox.retry(); else this.inbox.kick(); }
    return { chat, menu: false };
  }
  async view(input: { do: "permalink"; channel: string; ts: string }) {
    try {
      const done = await this.line.withApi<{ permalink: string | null }>(async api => {
        const { relay, home } = await this.line.info(); if (relay) return { permalink: addressOf(home, input.channel, input.ts, null) };
        return { permalink: await api.permalink({ channel: input.channel, message_ts: input.ts }) };
      });
      return done ? { ok: true, permalink: done.permalink } : { ok: false, refused: { code: "off", words: "Slack isn't connected.", retry: false } };
    } catch (error) { return { ok: false, refused: refusalOf(error) }; }
  }
  /** Where a message is, while Slack answers soon: nothing waits for a link. */
  private async addressIn(channel: string, ts: string): Promise<string | null> {
    const { relay, home } = await this.line.info();
    if (relay) return addressOf(home, channel, ts, null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>(r => { timer = setTimeout(() => r(null), LINK_MS); });
    return Promise.race([this.line.withApi(api => api.permalink({ channel, message_ts: ts })).catch(() => null), late]).finally(() => clearTimeout(timer));
  }
  /** The link's state in the words of the socket's. */
  private state(): SetupView["state"] { const { state } = this.link.status(); return state === "off" || state === "connected" ? state : this.link.out() ? "unauthorized" : "backoff"; }
  async status() {
    const [i, p, on] = [await this.line.info(), await this.line.person(), await this.line.connected()];
    return { v: 1 as const, shared: true as const, counts: !this.theirs(i.relay) || !!p?.counts, connected: on, state: i.relay ? this.state() : this.socket.status().state, app: on ? i.app : null, team: on ? i.team?.id ?? null : null, scopes: on ? i.scopes : [],
      person: p && { id: p.id, user: p.user, team: p.team, dm: await this.inbox.dm(p.id) }, chat: p?.chat?.kind === "plugin" ? p.chat.plugin : null, agent: p?.chat?.kind === "agent" ? p.chat.agent : null, working: on && await this.shows(), menu: null };
  }

  // What Settings and the tools do (shared/setup.ts).
  async setup(fresh = false): Promise<SetupView> {
    const i = await this.line.info(), relay = i.relay ? await this.relayed() : null;
    const on = await this.line.connected(), t = i.relay ? { state: this.state(), reason: null, lastError: this.link.status().lastError } : this.socket.status(), b = this.line.boxes(), p = await this.line.person();
    const running = await this.o.running?.().catch(() => null) ?? null;
    if (on) await this.askOffers(running);
    const offers = await this.readOffers(), waiting = await this.inbox.waitingCount();
    const there = (x: PluginTarget | null) => x && { plugin: x.plugin, label: offers[x.plugin]?.label ?? x.plugin, there: running ? running.has(x.plugin) : true };
    const c = p?.chat ?? null, a = c?.kind === "agent" ? await this.agents.get(c.agent).catch(() => undefined) : null;
    // Couldn't be asked: nothing is said about whether it is there.
    const chat = c?.kind === "agent" ? { plugin: null, agent: c.agent, label: a?.title ?? c.label, there: a === undefined || !!a && !a.archived, free: !!a?.free } : c && { ...there(c)!, agent: null, free: false };
    const name = i.name ?? (on ? "" : await this.appName() ?? "");
    const list = Object.entries(offers).filter(([id, f]) => f.chat && (!running || running.has(id))).map(([plugin, f]) => ({ plugin, label: f.label }));
    const appRefused = on && !i.relay && t.state === "unauthorized";
    this.homeTab.look();
    const join = await this.joining();
    if (join) void this.during(this.joiner.next()).catch(error => this.o.log?.(`joining: ${(error as Error)?.name}`));
    const invite = !!relay?.owner && await this.door.can() && (this.asking.version === null || relayNumber(this.asking.version) >= INVITES);
    const pages = appPages(b.appId ?? i.app), sh = await this.share.view(), quick = this.quick.view(sh, this.quickly);
    if (quick?.step === "allow") void this.during(this.quick.prepare());
    // An app that runs stays what it is until the person makes it an agent. A new one is one from the start.
    const mine = on && !!p && (!i.relay || !!relay?.owner), isAgent = i.relay ? sh.agent === true : i.scopes.includes(AGENT_SCOPE);
    return {
      connected: on, state: on ? t.state : "off", reason: t.reason, lastError: t.lastError, others: this.others >= 2,
      team: on || i.relay ? i.team?.name ?? null : null, app: on ? i.app : null, dmUrl: on || i.relay ? dmUrl(i.team?.id, i.app) ?? (i.relay ? botDmUrl(i.team?.id, this.link.bot()) : null) : null,
      pages: { app: manifestPage(b.appId ?? i.app), appLevelTokens: pages.appLevelTokens, oauth: pages.oauth, install: pages.install, appHome: pages.appHome },
      name, manifest: manifestText(name, null, !on || isAgent), agent: mine ? { is: isAgent, said: !!i.relay && sh.agentSaid, manifest: i.relay || isAgent ? null : manifestText(name) } : null, createLink: createLink(name),
      boxes: { app: b.app ? "checked" : appRefused ? "refused" : on ? "kept" : "empty", bot: b.bot ? "checked" : on && b.refused ? "refused" : on ? "kept" : "empty",
        why: appRefused ? explainSlackError(gone(t.reason), "app") : on && b.refused ? explainSlackError(gone(b.refused), "bot") : null },
      code: on ? await this.line.code() : null, person: p && { id: p.id, user: p.user }, chat, answersCount: this.theirs(i.relay) && c?.kind === "plugin" ? !!p?.counts : null, offers: list,
      join, relay, share: { quick, invite, from: invite ? await this.door.from(await this.ownerName()) : null, runBy: await this.door.who(), crowded: this.door.crowded(), keyLeft: await this.quick.keyLeft(), gone: sh.gone, claimUntil: sh.claimUntil, unheard: sh.unheard, install: sh.app && appPages(sh.app.id).install, state: sh.state, tokenLink: TOKEN_LINK, tokensPage: TOKENS_PAGE, host: sh.host, late: sh.late, answered: sh.answered, slack: this.fromSlack(sh.heard), quiet: sh.state === "app" && relay?.state === "joining" && !!this.link.codeAt() && (this.o.now ?? Date.now)() - this.link.codeAt()! > QUIET_MS, trouble: sh.trouble && { problem: sh.trouble.problem, fix: sh.trouble.fix }, accounts: sh.trouble?.accounts ?? [], naming: sh.trouble?.naming ?? null, own: this.own, runsIn: sh.runsIn, createLink: sh.address && createLink(name, sh.address), manifest: sh.address && manifestText(name, sh.address), update: await this.share.newer(this.asking.version) }, homeOff: on && !!p && this.homeTab.off() && (!i.relay || !!relay?.owner), waiting: { count: waiting.count, oldest: waiting.oldest, refused: waiting.refused, who: waiting.first && await this.elsewhere(waiting.first), refuser: waiting.firstRefused && await this.elsewhere(waiting.firstRefused) }, move: await this.move.view(fresh),
    };
  }
  private async joining(): Promise<SetupView["join"]> {
    const seen = await this.joiner.view(), s = this.link.status(), l = this.link.info(), j = seen && { ...seen, by: seen.by && { ...seen.by, url: accountUrl(l?.home ?? null, l?.team ?? "", seen.by.user) } };
    if (!j || j.step === "press" || j.wrong) return j && { ...j, trouble: null };
    // The relay takes only links with its present word, or the owner took this computer off its list.
    if (this.link.out()) return { ...j, link: null, trouble: null, again: false, wrong: s.lastError === "replaced" ? "Another Paseo is connected as this computer. Did you copy its files?" : "This link doesn't work any more. Ask for a new one." };
    return { ...j, trouble: this.link.isOpen() ? null : s.lastError };
  }
  private async appName(): Promise<string | null> { return (await this.line.info()).name ?? await (this.suggested ??= this.o.suggestName?.() ?? Promise.resolve(null)); }
  /** Who runs the team's app. Null: it is one's own, or nobody said a name. */
  private async admin(): Promise<Admin | null> { return !(await this.line.info()).relay ? null : this.link.status().owner ? "you" : this.joiner.admin(); }
  /** For the app's Home tab. Throws when Paseo can't be asked: then it stays as it is. */
  private async whoAnswers(): Promise<{ app: string; user: string; answers: Answers; admin: Admin | null } | null> {
    if (this.stopped || !await this.lock.held() || !await this.line.connected()) return null;
    const { app } = await this.line.info(), p = await this.line.person(), c = p?.chat ?? null;
    if (!app || !p) return null;
    const admin = await this.admin();
    if (c?.kind !== "agent") return { app, user: p.user, admin, answers: c && { name: await this.chatOf(c) ?? "", agent: null } };
    const a = await this.agents.get(c.agent);
    return { app, user: p.user, admin, answers: { name: a?.title ?? c.label, agent: c.agent, ...(!a ? { over: "gone" as const } : a.archived ? { over: "archived" as const } : {}) } };
  }
  /** Something happened with an agent: it may have another name now, or be archived. */
  async agentChanged(agent: string): Promise<void> { const c = (await this.line.person())?.chat; if (c?.kind === "agent" && c.agent === agent) await this.homeTab.show(); }
  /** What the relay had from Slack since this code is shown. */
  private fromSlack(h: Heard | null): SetupView["share"]["slack"] {
    const since = this.link.codeAt() ?? 0, message = h?.message ?? 0, code = h?.code ?? 0;
    return h && { asked: !!h.asked, came: Math.max(message, code) <= since ? "nothing" : code >= message ? "code" : "message" };
  }
  /** Who it waits for, when that is whoever is in its thread and not the chosen one. */
  private async elsewhere(e: Entry): Promise<string | null> { const { who, chosen } = await this.whose(e); return same(who, chosen) ? null : this.chatOf(who); }
  async paste(text: string | null, box: "app" | "bot"): Promise<PasteAnswer | null> {
    if (text !== null && (await this.line.info()).relay) return inTeam(box);
    if (text === null) { await this.line.unpaste(box); return null; }
    return this.pasted(await this.line.paste(text, box));
  }
  /** False: it would change the key this computer checks with, and nobody agreed to that yet. */
  async joinFile(path: string, confirm: boolean): Promise<boolean> {
    const line = await this.line.secret(path, /^paseo-slack-team:[\w-]{100,3000}$/, "The line for the team");
    if (!confirm && this.newKeyIn(line)) return false;
    await this.join(line);
    return true;
  }
  async shareKeyFile(secret: string): Promise<void> { return this.shareKey(await this.line.secret(secret, /^[0-9a-f]{32}$/i, "The signing secret")); }
  /** What to send somebody who joins: it holds no key. Null: this app was made by hand, and the line is the way. */
  /** An agent says what the owner is called. */
  nameForLink(name: string): Promise<void> { return this.door.called(name, true); }
  async inviteLink(): Promise<string | null> { return (await this.setup()).share.invite ? this.door.invite(await this.ownerName()) : null; }
  private async ownerName(): Promise<string> { return await (this.named ??= (this.o.ownerName ?? this.o.suggestName)?.() ?? Promise.resolve(null)) ?? ""; }
  /** For an agent: the same as in Settings, out of files with attached secrets. */
  async shareFile(token: string, account?: string, naming?: string): Promise<void> { await this.act({ do: "share", token: await this.line.secret(token, CLOUDFLARE_TOKEN, "The Cloudflare token"), ...(account ? { account } : {}), ...(naming ? { naming } : {}) }); await this.share.idle(); }
  async shareAppFiles(secret: string | null, bot: string): Promise<void> { return this.shareApp(secret && await this.line.secret(secret, /^[0-9a-f]{32}$/i, "The signing secret"), await this.line.secret(bot, BOT_TOKEN_SHAPE, SLACK_BOT_TOKEN)); }
  async shareUpdateFile(token: string): Promise<void> { return this.shareUpdate(await this.line.secret(token, CLOUDFLARE_TOKEN, "The Cloudflare token")); }
  async shareStopFile(token: string | null): Promise<void> { return this.shareStop(token && await this.line.secret(token, CLOUDFLARE_TOKEN, "The Cloudflare token")); }
  async connectFiles(app: string, bot: string): Promise<PasteAnswer> { return (await this.line.info()).relay ? inTeam("app") : this.pasted(await this.line.connect({ app, bot })); }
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
  private async offered(plugin: string | null): Promise<PluginTarget | null> {
    if (plugin !== null && !(await this.readOffers())[plugin]?.chat) throw new Error("That plugin doesn't take messages from Slack.");
    return plugin === null ? null : { kind: "plugin", plugin };
  }
  private async wanted(a: { plugin: string | null; agent?: string }): Promise<Target | null> {
    if (!a.agent) return this.offered(a.plugin);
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
    await this.says(person, [`From now on ${who ?? "nobody"} gets your ${before ? "new " : ""}messages.`, before && "A thread stays with whoever is in it.", !who && "I keep the others until somebody is chosen in Paseo, Settings, Slack."].filter(Boolean).join(" "));
  }
  /** One line of this plugin's own, tried again for a while. */
  private async says(person: string, text: string, thread: string | null = null): Promise<void> {
    const key = `who:${randomUUID()}`;
    for (let tries = 1; tries <= 8; tries++) {
      const r = await this.out.send({ key, person, thread, text, plain: true });
      if (r.sent || !r.refused?.retry) return;
      await sleep(backoffMs(tries, this.o.backoff));
    }
  }
  /** For an agent: a code only while nobody is connected. False: somebody is, and nothing changed. */
  async firstCode(): Promise<boolean> { return (await this.line.info()).relay ? this.link.again() : this.line.startCode(true); }
  async act(a: ActInput): Promise<void> {
    const person = async () => { const p = await this.line.person(); if (!p) throw new Error("Nobody is connected yet: send the code to your app in Slack first."); return p.id; };
    switch (a.do) {
      case "name": return this.line.setName(a.name);
      case "code":
        if ((await this.line.info()).relay) { if (!await this.link.again()) throw new Error("This computer has its person. For somebody else, leave the app and join again."); return; }
        await this.line.startCode(); return;
      case "chat": {
        const id = await person(), was = (await this.line.person(id))?.chat ?? null, chat = await this.wanted(a);
        await this.line.choose(id, { chat });
        if (!same(was, chat)) void this.saysWho(id, await this.chatOf(chat), was !== null);
        await this.agentChat.release(chat?.kind === "agent" ? chat.agent : null);
        await this.inbox.retry(true); this.inbox.kick();
        if (chat?.kind === "agent") void this.agentChat.giveTools(chat.agent);
        void this.during(this.homeTab.show());
        return;
      }
      case "answers-count": {
        const p = await this.line.person();
        if (!p || p.chat?.kind !== "plugin" || !this.theirs((await this.line.info()).relay)) throw new Error("There is nothing to decide here: this is for a plugin that gets your messages through somebody else's app.");
        return this.line.count(p.id, a.yes);
      }
      case "let-go": return this.inbox.letGo();
      case "move": return this.move.begin();
      case "move-back": return this.move.back();
      case "join": return this.join(a.line);
      case "that-is-me": await this.link.thatIsMe(a.yes); return this.sync();
      case "share": await this.free(); this.quickly = this.own = !!a.short; await this.share.make(a.token.trim(), a.account ?? null, { short: a.short, naming: a.naming }); void this.during(this.share.idle()); return;
      case "share-leave": this.share.leave(); return;
      case "quick-start": await this.free(); this.quickly = true; this.own = false; await this.share.makeQuick(); void this.during(this.share.idle()); return;
      case "quick-claimed": if (!a.yes) { this.quick.forget(); this.own = !!a.own; } return this.share.claimed(a.yes);
      case "quick-claim-sure": return this.share.sure();
      case "quick-app": return this.quick.makeApp(a.key);
      case "quick-again": return this.quick.makeApp(null);
      case "quick-key-gone": return this.quick.keyGone();
      case "quick-not-me": return this.quick.notMe();
      case "share-app": return this.shareApp(a.secret ?? null, a.bot);
      case "share-key": return this.shareKey(a.secret);
      case "share-update": return this.shareUpdate(a.token.trim());
      case "share-stop": return this.shareStop(a.token?.trim() ?? null);
      case "approve": await this.door.approve(a.device, a.user, a.code ?? null).catch((error: unknown) => { this.asking.at = 0; throw error; }); this.asking = { ...this.asking, at: 0, team: this.asking.team && { ...this.asking.team, asking: this.asking.team.asking.filter(p => p.device !== a.device) } }; return;
      case "remove": await this.door.remove(a.device, !this.asking.team?.asking.some(p => p.device === a.device)); this.asking.at = 0; return;
      case "invite-press": await this.joiner.sees(a.link); await this.free(); await this.goToTeam(); return this.joiner.press(a.link);
      case "invite-over": return this.joiner.over();
      case "invite-new": return this.door.fresh();
      case "invite-name": return this.door.called(a.name);
      case "thrown-seen": this.link.threwSeen(); return;
      case "check": if ((await this.line.info()).relay) { if (this.link.status().state !== "connected") await this.connect(); return; } if (await this.line.connected()) { await this.line.refreshScopes().catch(() => undefined); if (this.socket.status().state !== "connected") { await this.connect(); this.socket.wake(); } } return;
      case "agent-done": if (!await this.share.there()) throw new Error("Slack says it itself for this app: press Look again."); return (await this.share.view()).agent ? undefined : this.share.isAgent(true, true);
      case "agent-not-done": if (!(await this.share.view()).agentSaid) throw new Error("Nobody said that this app is an agent, so there is nothing to take back."); return this.share.isAgent(false);
      case "disconnect": return this.disconnect();
    }
  }
  /** Which of the two ways the relay is being made now. */
  /** How the relay is being made: with the short steps, and with a token of an account the person had. */ private quickly = false; private own = false;
  private async disconnect(): Promise<void> {
    if (await this.share.there()) throw new Error(OWNERS);
    await this.homeTab.clear();
    await this.link.leave();
    await this.clear();
  }
  /** Nothing of the app is here any more. */
  private async clear(): Promise<void> {
    this.quick.forget(); this.asking = { at: 0, team: null, version: null };
    await this.move.idle();
    const { app, relay } = await this.line.info();
    await this.link.forget(); if (relay && app) await this.crossOut(app);
    await this.door.forget(); await this.joiner.forget();
    await this.socket.stop();
    await this.line.clear(true);
    await this.inbox.stop(); await this.inbox.forget();
    await this.agentChat.stop(); await this.agentChat.forget(); await this.threads.forget();
    await this.files.forget();
    this.o.keepWarm?.(false);
    await this.lock.release(); this.locking = null;
  }

  private async readOffers(): Promise<Record<string, Offer>> {
    if (this.offers.all) return this.offers.all;
    const kept = await readJson<Record<string, Offer>>(join(this.root, "offers.json"));
    return this.offers.all ??= kept ?? {};
  }
  /** A plugin that started before this one was installed or updated offered itself to nobody: asked once a minute at most, while Settings is open. */
  private async askOffers(running: ReadonlySet<string> | null): Promise<void> {
    if (!running || Date.now() - this.offersAsked < (this.o.offersMs ?? OFFERS_MS)) return;
    const known = await this.readOffers(), may = (plugin: string) => running.has(plugin) && !this.offerless.has(plugin);
    // Follow-up takes the messages, and offers itself again when it is asked whether it has an app.
    const ask = GIVERS.filter(g => may(g.plugin) && !known[g.plugin]?.chat).map(g => ({ ...g, input: { v: 1, ask: "look" } }));
    if (!ask.length) return;
    this.offersAsked = Date.now();
    // Paseo writes a call that isn't there into its log as an error: once is enough.
    await Promise.all(ask.map(async t => { const r = await this.o.call(t.plugin, t.rpc, t.input, OFFER_MS); if (r.status === "absent" && r.reason === "no-method") this.offerless.add(t.plugin); }));
  }
  private async offer(plugin: string, f: Partial<Offer> & { label: string }): Promise<void> {
    const all = await this.readOffers(), next: Offer = { label: f.label, chat: f.chat ?? null, ...(f.stop ? { stop: f.stop } : {}) };
    if (!next.chat && !all[plugin]) return;
    if (JSON.stringify(all[plugin]) === JSON.stringify(next)) return;
    this.offers.all = { ...all, [plugin]: next };
    await writeFileAtomic(join(this.root, "offers.json"), JSON.stringify(this.offers.all));
  }
}

const QUIET_MOST_MS = 5_000, PRESS_MS = 10 * 60_000, NO_SECRET = "That isn't a signing secret. It is on the app's page under Basic Information, App Credentials: 32 letters and digits.";
/** The first relay that carries letters. */
const INVITES = 13;
const PEOPLE_MS = 3_000, BRING_MS = 20_000, OWNERS = "This computer runs the relay for your team. Remove the app first: then nobody of the team is connected any more.";
const inTeam = (box: "app" | "bot"): PasteAnswer => ({ box, moved: false, ok: false, retry: false, problem: "This Paseo uses your team's app.", fix: "Leave or remove it first. Then connect an app of your own." });
/** Whether there is a line to a team's relay here. */
const hasTeam = async (directory: string): Promise<boolean> => await readIfThere(join(directory, "relay.json")) !== null;
/** Somebody's page in Slack: in the browser where the workspace's address is known, else in the Slack app. */
const accountUrl = (home: string | null, team: string, user: string): string => home ? `${home}team/${encodeURIComponent(user)}` : `slack://user?team=${team}&id=${encodeURIComponent(user)}`;
/** The taker isn't running, or takes nothing: it may come back. */
class Away extends Error {}
const rootOf = (d: ChatDelivery): string => d.thread ?? d.ts;
const laneOf = (t: Target | null): string => !t ? "" : t.kind === "agent" ? `agent:${t.agent}` : `plugin:${t.plugin}`;

/** A kept key worked once: one Slack doesn't know any more was taken back, never "cut short". */
const gone = (code: string | null) => code === "invalid_auth" || code === "not_authed" ? "token_revoked" : code ?? "";
/** Slack's docs name the page (App Manifest, in the app's own settings) but no address for it: the app's first page, which has it in its list. */
const manifestPage = (app: string | null) => app ? `https://api.slack.com/apps/${app}` : "https://api.slack.com/apps";
const same = (a: Target | null, b: Target | null): boolean => a?.kind === "agent" ? b?.kind === "agent" && a.agent === b.agent : (a?.plugin ?? null) === (b?.kind === "plugin" ? b.plugin : null) && b?.kind !== "agent";
/** What a relay answers. Null: nothing in time. */
async function inTime<T>(asked: Promise<T>): Promise<T | null> { let t: ReturnType<typeof setTimeout> | undefined; const end = new Promise<null>(r => { t = setTimeout(() => r(null), LINK_MS); }); return Promise.race([asked.catch(() => null), end]).finally(() => clearTimeout(t)); }
