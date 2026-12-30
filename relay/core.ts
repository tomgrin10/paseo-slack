import { aboutItem, aboutLive, deviceId, FILES_AT_ONCE, isHalf, PARTS_AT_ONCE, PARTS_MORE, proof, PROTOCOL, publicKeys, random, sameText, seal, sha256, sign, text, toBase64, verify, WORKING, type Ask, type Back, type Bytes, type FromPaseo, type FromRelay, type Heard, type Jwk, type PublicKeys, type Refused, type Request, type Sealed, type Working } from "../shared/relay/protocol.ts";
import { notSent, popup } from "../shared/relay/popup.ts";

/**
 * The relay (docs/relay.md): it holds the Slack app's bot token, knows who is who, keeps a message until it arrived, and
 * posts the answer. It runs wherever there is a store, a clock and a WebSocket: this file knows no host.
 *
 * It never has the app's signing secret, so it can't tell whether a request came from Slack: the address is the only thing
 * that says so, and each Paseo checks for itself. What needs trust here (who may join) comes from the owner's computer.
 */
export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  /** Puts and deletes: all of it or nothing. */
  write(put: Record<string, unknown>, gone?: string[]): Promise<void>;
  /** In the order of the keys. */
  list<T>(prefix: string): Promise<Map<string, T>>;
}
export type FileRecord = { id: string; user: string | null; ims: string[]; url: string | null };
export type Slack = {
  post(a: { channel: string; text: string; mrkdwn?: false; thread_ts?: string; blocks?: Record<string, unknown>[] }): Promise<{ ts: string; /** Where it is: a person's own chat with the app, when it was sent to the person. */ channel?: string }>;
  update(a: { channel: string; ts: string; text: string; blocks?: Record<string, unknown>[] }): Promise<void>;
  open(a: { trigger_id: string; view: Record<string, unknown> }): Promise<void>;
  view(a: { view_id: string; view: Record<string, unknown>; hash?: string }): Promise<void>;
  /** What Slack itself has on a file: who sent it, the direct chats it is in, where it lies. Null: the app may not see it. */
  info(file: string): Promise<FileRecord | null>;
  /** The app's Home tab, as this one person sees it. */
  home(a: { user_id: string; view: Record<string, unknown> }): Promise<void>;
  /** Whether the app works on something in this thread. Only for an app that is an agent. */
  status(a: { channel_id: string; thread_ts: string; status: Working }): Promise<void>;
  /** The bytes of a file, from Slack's file host only. */
  file(url: string): AsyncIterable<Uint8Array>;
};
export type RelayOptions = {
  store: Store;
  /** Slack's Web API with the app's key, which the owner's computer brings. */
  slack: (bot: string) => Slack;
  /** The long random end of the address Slack posts to. */
  address: string;
  /** The key the team's line names, and what a computer has to know to ask to join. */
  key: Jwk; door: string;
  /** The computer that made this relay, by its id. It joins with a code like everybody, and needs nobody's OK. */
  owner: string;
  /** Which version of this program it is, for the owner's computer: it knows whether there is a newer one. */
  version?: string;
  /** `tick` has something to do then. It may be asked earlier too. */
  wake?: (at: number) => void;
  now?: () => number; log?: (line: string) => void;
};
/** `keep`: where the program can sleep with its connections open, whose this one is. Null: nobody's any more. */
export type Wire = { send(m: FromRelay): void; close(): void; keep?(device: string | null): void };

type Device = { id: string; keys: PublicKeys; name: string; user: string; dm: string; owner: boolean; since: number };
/** `seen`: accounts that sent a code with its first half, with the chat they wrote it in. */
type Joining = { id: string; keys: PublicKeys; name: string; half: string; until: number; seen: Record<string, string>; claimed: string | null; /** Where it called from, as a hash. */ from?: string };
/** A message that waits. Its sealed bytes lie beside it (`body:`), so looking through them all takes little memory. */
type Kept = { n: number; size: number; at: number; dm: string; thread: string | null; told: boolean };
type Known = { at: number };
/** A letter of the owner's for one computer. */
type Note = { n: number; box: Sealed };
/** Somebody who is at Slack and comes back. `got`: what they came back with, once. */
type Expected = { until: number; got?: Back };

export const DAY = 24 * 60 * 60_000, HOUR = 60 * 60_000, JOIN_MS = 10 * 60_000, TELL_MS = 60_000;
export const MAX_BODY = 1024 * 1024, MAX_WAITING = 500, MAX_WAITING_BYTES = 16 * 1024 * 1024, MAX_JOINING = 50, MAX_HELLOS = 100, MAX_FROM = 20, MAX_SEEN = 5, HELLO_MS = 10_000, MAX_FILES = 50, MAX_BACK = 200, MAX_NOTES = 8, MAX_LETTER = 12_000, MAX_TELLS = 60;
/** Slack waits three seconds, and a trigger lives as long. */
export const LIVE_MS = 2_600, TRIGGER_MS = 10_000, MAX_LIVE = 50;
const MAX_VIEW = 250_000, MAX_HOME = 20_000;
const PART = 256 * 1024, MAX_FILE = 50 * 1024 * 1024, ROOM_MS = 30_000;
export const LINES = {
  waiting: "Your computer isn't connected right now. I'll pass this on when it is back.",
  expired: "Your computer wasn't connected for a day, so this wasn't passed on. Send it again when it is.",
  full: "Too many messages are waiting for your computer, so this wasn't passed on.",
  away: "Your computer isn't connected right now, so nothing was sent. Try again when it is.",
  code: (name: string) => `This code connects the computer "${name}" to your Slack account. Isn't it yours? Then stop there, and tell whoever runs this app.`,
  line: "That message has the line for a team in it, and that must stay out of Slack. Delete the message, and ask whoever runs this app to change the key.",
  out: "Your Paseo isn't connected to this app any more.",
  stranger: "This app doesn't know you yet. Ask whoever runs it for the line to join, and paste it in Paseo, Settings, Slack.",
} as const;

const num = (n: number) => String(n).padStart(12, "0");
const STATE = /^[0-9a-f]{32}\.[0-9a-f]{64}$/, CHAT = /^D[A-Z0-9]{6,20}$/, MEMBER = /^[UW][A-Z0-9]{6,20}$/, TS = /^\d{1,12}\.\d{1,8}$/;
/** An eight-letter code and nothing else: its first half. */
export const halfOf = (t: unknown): string | null => { const s = String(t ?? "").replace(/[\s`-]/g, "").toUpperCase(); return s.length === 8 && isHalf(s.slice(0, 4)) && isHalf(s.slice(4)) ? s.slice(0, 4) : null; };
class No extends Error { readonly code: string; constructor(code: string) { super(code); this.code = code; } }

type Raw = Record<string, any>;
/** Where a request goes. Only to route it: the computer reads the bytes again, and only what it reads counts. */
type Route = { user: string; dm: string | null; ts: string; thread: string | null; id: string; half: string | null; /** Somebody pasted the line for the team. */ line?: boolean; files: { id: string; url: string }[] };
export function routeOf(body: string, hash: string): Route | null {
  if (body.startsWith("{")) {
    const p = JSON.parse(body) as Raw, e: Raw = p.event ?? {};
    if (p.type !== "event_callback" || e.type !== "message" || e.channel_type !== "im" || typeof e.user !== "string" || typeof e.channel !== "string" || e.bot_id) return null;
    // A forwarded message has its pictures in itself.
    const list = (v: unknown): Raw[] => Array.isArray(v) ? v.filter(x => x && typeof x === "object") : [];
    const files = [...list(e.files), ...list(e.attachments).flatMap(a => [...list(a.files), ...list(a.message_blocks).flatMap(m => list(m.message?.files))])].slice(0, MAX_FILES).flatMap(f => { const url = f?.url_private_download ?? f?.url_private; return typeof f?.id === "string" && typeof url === "string" ? [{ id: f.id, url }] : []; });
    return { user: e.user, dm: e.channel, ts: String(e.ts), thread: typeof e.thread_ts === "string" ? e.thread_ts : null, id: `e:${String(p.event_id)}`, half: halfOf(e.text), line: /paseo-slack-team:[\w-]{40}/.test(body), files };
  }
  if (!body.startsWith("payload=")) return null;
  const p = JSON.parse(new URLSearchParams(body).get("payload") ?? "null") as Raw | null;
  if (p?.type !== "block_actions" || typeof p.user?.id !== "string" || p.container?.type !== "message") return null;
  return { user: p.user.id, dm: typeof p.channel?.id === "string" ? p.channel.id : null, ts: String(p.container.message_ts), thread: typeof p.container.thread_ts === "string" ? p.container.thread_ts : null, id: `b:${hash}`, half: null, files: [] };
}

/** The message menu and its pop-ups, or null. A button under a message is no such thing: that one waits like a message. */
const LIVE = new Set(["message_action", "view_submission", "view_closed", "block_suggestion"]);
/** A press in the Home tab only opens a link. Slack says so all the same. */
const ofHome = (p: Raw): boolean => p.view?.type === "home";
export function liveOf(body: string): Raw | null {
  if (!body.startsWith("payload=")) return null;
  const p = JSON.parse(new URLSearchParams(body).get("payload") ?? "null") as Raw | null;
  return p && typeof p.user?.id === "string" && (LIVE.has(p.type) || p.type === "block_actions" && p.container?.type === "view") && !ofHome(p) ? p : null;
}
/** Slack's Stop button, under an agent that works. */
export function stopOf(body: string): { user: string; dm: string } | null {
  if (!body.startsWith("{")) return null;
  const p = JSON.parse(body) as Raw, e: Raw = p.event ?? {};
  return p.type === "event_callback" && e.type === "agent_session_stopped" && typeof e.user === "string" && typeof e.channel === "string" ? { user: e.user, dm: e.channel } : null;
}
type Said = { status: number; body: string; /** What `body` is. */ json?: true };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const VIEW = /^V[A-Z0-9]{4,30}$/;

export class Relay {
  private readonly o: RelayOptions;
  private readonly now: () => number;
  private readonly live = new Map<string, Connection>();
  private readonly greeting = new Set<Connection>();
  private readonly files = new Map<string, number>();
  private readonly posting = new Map<string, Promise<unknown>>();
  /** What Slack waits for now, and the triggers that just came: both are over in seconds. */
  private readonly questions = new Map<string, { device: string; done: (ack: Record<string, unknown> | null | undefined) => void }>();
  private readonly triggers = new Map<string, { device: string; until: number }>();
  /** How many letters each connection sent the owner. */
  private readonly tells = new WeakMap<Connection, number>();
  private queue: Promise<unknown> = Promise.resolve();
  readonly key: string;
  constructor(o: RelayOptions) {
    if (!/^[0-9a-f]{40,}$/.test(o.address) || o.door.length < 16) throw new Error("the address or the door is too short");
    this.o = o; this.now = o.now ?? Date.now; this.key = publicKeys({ sign: o.key, box: o.key }).sign;
  }

  /** One change of the store at a time. Nothing slow in here: no Slack, no waiting for a computer. */
  private one<T>(fn: () => Promise<T>): Promise<T> { const run = this.queue.then(fn); this.queue = run.catch(() => undefined); return run; }
  private device(id: string): Promise<Device | undefined> { return this.o.store.get<Device>(`device:${id}`); }
  private say(line: string): void { this.o.log?.(line); }
  private soon(ms: number): void { this.o.wake?.(this.now() + ms); }
  private async slack(): Promise<Slack> { const bot = await this.o.store.get<string>("bot"); if (!bot) throw new No("no_app_yet"); return this.o.slack(bot); }

  /** A POST from Slack. 200 only once it is saved; anything that isn't for a computer here is 200 too, so Slack stops. */
  async intake(path: string, headers: { timestamp: string | null; signature: string | null }, body: Bytes): Promise<Said> {
    if (!sameText(path, this.o.address)) return { status: 404, body: "" };
    if (body.length > MAX_BODY) return { status: 413, body: "" };
    let words: string, route: Route | null, menu: Raw | null, stop: ReturnType<typeof stopOf>;
    try {
      words = text(body);
      // Before anything else is looked at: Slack doesn't say that this one is signed.
      if (words.startsWith("{")) { const p = JSON.parse(words) as Raw; if (p.type === "url_verification" && typeof p.challenge === "string") { void this.one(() => this.hears("asked")).catch(() => undefined); return { status: 200, body: p.challenge.slice(0, 200) }; } }
      if (!headers.timestamp || !headers.signature || headers.timestamp.length > 20 || headers.signature.length > 100) return { status: 400, body: "" };
      menu = liveOf(words); stop = stopOf(words);
      route = menu || stop ? null : routeOf(words, await sha256(body));
    } catch { return { status: 400, body: "" }; }
    const request: Request = { body: toBase64(body), timestamp: headers.timestamp, signature: headers.signature };
    if (menu) try { return await this.pass(menu, request); } catch (error) { this.say(`the menu wasn't passed on: ${(error as Error).name}`); return { status: 500, body: "" }; }
    if (stop) { await this.halt(stop, request).catch(error => this.say(`a stop wasn't passed on: ${(error as Error).name}`)); return { status: 200, body: "" }; }
    if (!route) return { status: 200, body: "" };
    const r = route;
    try {
      const said = await this.one(() => this.save(r, request));
      if (typeof said === "object") await this.post(r.dm!, null, LINES.code(said.code));
      if (said === "line") await this.post(r.dm!, null, LINES.line);
      if (said === "full" && r.dm) void this.post(r.dm, r.thread ?? r.ts, LINES.full);
      return { status: 200, body: "" };
    } catch (error) { this.say(`a message wasn't saved: ${(error as Error).name}`); return { status: 500, body: "" }; }
  }

  /** A browser that Slack sent back. Only what the owner's computer waits for counts, and only the first time. */
  async back(state: string, came: Back): Promise<void> {
    const got: Back = typeof came.code === "string" && /^[\w.-]{1,500}$/.test(came.code) ? { code: came.code } : typeof came.error === "string" && /^[\w-]{1,60}$/.test(came.error) ? { error: came.error } : {};
    if (!STATE.test(state) || !got.code && !got.error) return;
    const yes = await this.one(async () => {
      const key = `back:${state}`, e = await this.o.store.get<Expected>(key);
      if (!e || e.got || e.until <= this.now()) return false;
      await this.o.store.write({ [key]: { ...e, got } satisfies Expected });
      return true;
    });
    if (yes) this.live.get(this.o.owner)?.send({ t: "back", state, ...got });
  }

  /** Only until the owner has joined: afterwards nobody has to know, and it would be one more write for each stranger's message. */
  private async hears(what: keyof Heard): Promise<void> { const was = await this.heard(); if (was) await this.o.store.write({ heard: { ...was, [what]: this.now() } }); }
  async heard(): Promise<Heard | undefined> { return await this.device(this.o.owner) ? undefined : await this.o.store.get<Heard>("heard") ?? {}; }

  private async save(r: Route, request: Request): Promise<"saved" | "again" | "nobody" | "full" | "line" | { /** Whose code it is. */ code: string }> {
    if (await this.o.store.get(`seen:${r.id}`)) return "again";
    const now = this.now();
    const to: { id: string; keys: PublicKeys; dm: string }[] = []; let code: string | null = null;
    const more: Record<string, unknown> = {};
    if (r.half && r.dm && MEMBER.test(r.user)) for (const j of (await this.o.store.list<Joining>("joining:")).values()) {
      if (j.half !== r.half || j.until < now || Object.keys(j.seen).length >= MAX_SEEN && !Object.hasOwn(j.seen, r.user)) continue;
      more[`joining:${j.id}`] = { ...j, seen: { ...j.seen, [r.user]: r.dm } } satisfies Joining;
      to.push({ id: j.id, keys: j.keys, dm: r.dm }); code = j.name;
      break;
    }
    // Whatever somebody else waits for, a person's own computer always gets what they wrote. Only from their own chat with the app, also for a press.
    const id = await this.o.store.get<string>(`person:${r.user}`), d = id ? await this.device(id) : undefined;
    if (d && r.dm === d.dm) to.push(d);
    // A computer that is in says it itself.
    if (!to.length && r.line && r.dm) { await this.o.store.write({ [`seen:${r.id}`]: now }); this.soon(HOUR); return "line"; }
    if (!to.length) { if (r.dm && r.id.startsWith("e:")) await this.hears(r.half ? "code" : "message"); return "nobody"; }
    const size = request.body.length, came: [string, number][] = [];
    for (const c of to) {
      const waiting = await this.o.store.list<Kept>(`item:${c.id}:`);
      if (waiting.size >= MAX_WAITING || [...waiting.values()].reduce((sum, k) => sum + k.size, size) > MAX_WAITING_BYTES) { if (c === to.at(-1) && !came.length) return "full"; continue; }
      const n = (await this.o.store.get<number>(`count:${c.id}`) ?? 0) + 1;
      more[`item:${c.id}:${num(n)}`] = { n, size, at: now, dm: c.dm, thread: r.thread ?? (TS.test(r.ts) ? r.ts : null), told: false } satisfies Kept;
      more[`body:${c.id}:${num(n)}`] = await seal(c.keys.box, aboutItem(c.id, n), JSON.stringify(request)); more[`count:${c.id}`] = n;
      for (const f of r.files) if (fileHost(f.url)) more[`file:${c.id}:${f.id}`] = { at: now } satisfies Known;
      came.push([c.id, n]);
    }
    await this.o.store.write({ ...more, [`seen:${r.id}`]: now });
    this.soon(TELL_MS);
    for (const [to, n] of came) this.live.get(to)?.item(n);
    return code === null ? "saved" : { code };
  }

  /** To the person's computer at once, and its answer back to Slack. Nothing of it is kept. */
  private async pass(p: Raw, request: Request): Promise<Said> {
    const id = await this.o.store.get<string>(`person:${p.user.id}`), d = id ? await this.device(id) : undefined, c = d && this.live.get(d.id);
    const say = async (title: string, words: string): Promise<Said> => {
      if (p.type === "message_action" && typeof p.trigger_id === "string") await (await this.slack()).open({ trigger_id: p.trigger_id, view: popup(title, words) });
      const ack = p.type === "view_submission" ? notSent(p, words) : null;
      return ack ? { status: 200, body: JSON.stringify(ack), json: true } : { status: p.type === "view_submission" ? 500 : 200, body: "" };
    };
    if (!d) return say("Not joined yet", LINES.stranger);
    if (!c || this.questions.size >= MAX_LIVE) return say("Not connected", LINES.away);
    const now = this.now(), n = random(8), view: unknown = p.view?.id;
    for (const [t, x] of this.triggers) if (x.until < now) this.triggers.delete(t);
    if (typeof p.trigger_id === "string") this.triggers.set(p.trigger_id, { device: d.id, until: now + TRIGGER_MS });
    if (typeof view === "string" && VIEW.test(view) && p.type !== "view_closed") { await this.one(() => this.o.store.write({ [`view:${d.id}:${view}`]: { at: now } })); this.soon(DAY); }
    const sealed = await seal(d.keys.box, aboutLive(d.id, n), JSON.stringify(request));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ack = await new Promise<Record<string, unknown> | null | undefined>(done => { timer = setTimeout(() => done(null), LIVE_MS); this.questions.set(n, { device: d.id, done }); c.send({ t: "live", id: n, sealed }); }).finally(() => { clearTimeout(timer); this.questions.delete(n); });
    // Null: no answer. Then Slack says itself that it didn't work.
    return ack === null ? { status: 500, body: "" } : ack ? { status: 200, body: JSON.stringify(ack), json: true } : { status: 200, body: "" };
  }
  /** Later it would stop something else, so it isn't kept: a computer that isn't there works on nothing. */
  private async halt({ user, dm }: { user: string; dm: string }, request: Request): Promise<void> {
    const id = await this.o.store.get<string>(`person:${user}`), d = id ? await this.device(id) : undefined, c = d && d.dm === dm && this.live.get(d.id);
    if (!c) return;
    const n = random(8);
    c.send({ t: "stop", id: n, sealed: await seal(d.keys.box, aboutLive(d.id, n), JSON.stringify(request)) });
  }
  private said(device: string, m: Extract<FromPaseo, { t: "said" }>): void {
    const q = this.questions.get(m.id);
    if (q?.device === device) q.done(m.failed || m.ack !== undefined && (!object(m.ack) || JSON.stringify(m.ack).length > MAX_VIEW) ? null : m.ack);
  }

  private async post(dm: string, thread: string | null, words: string): Promise<void> {
    try { await (await this.slack()).post({ channel: dm, text: words, ...(thread ? { thread_ts: thread } : {}) }); } catch (error) { this.say(`a line wasn't posted: ${(error as Error).name}`); }
  }

  /** Says what waits, forgets what is over. Returns when it has something to do again, or null: nothing is kept that ends. */
  async tick(): Promise<number | null> {
    const now = this.now(), say: [string, string | null, string][] = [];
    let next: number | null = null;
    const at = (t: number) => { next = Math.min(next ?? t, t); };
    await this.one(async () => {
      const gone: string[] = [], put: Record<string, unknown> = {};
      for (const [key, k] of await this.o.store.list<Kept>("item:")) {
        const id = key.split(":")[1]!;
        if (now - k.at >= DAY) { gone.push(key, `body:${id}:${num(k.n)}`); say.push([k.dm, k.thread, LINES.expired]); continue; }
        // Also when it looks connected: a laptop that was closed doesn't say so, and a computer that is there has it at once.
        if (!k.told && now - k.at >= TELL_MS) { put[key] = { ...k, told: true }; say.push([k.dm, k.thread, LINES.waiting]); }
        at(k.told || put[key] ? k.at + DAY : k.at + TELL_MS);
      }
      const old = async <T>(kind: string, over: (v: T) => number) => { for (const [key, v] of await this.o.store.list<T>(kind)) if (now >= over(v)) gone.push(key); else at(Math.max(over(v), now + HOUR)); };
      await old<number>("seen:", at => at + 3 * DAY);
      await old<Known>("file:", f => f.at + 2 * DAY);
      await old<{ at: number }>("posted:", p => p.at + 30 * DAY);
      await old<{ at: number }>("key:", p => p.at + 3 * DAY);
      await old<{ at: number }>("view:", p => p.at + DAY);
      // At its time and not an hour later: a code in it is of no use to anybody then.
      for (const [key, e] of await this.o.store.list<Expected>("back:")) if (now >= e.until) gone.push(key); else at(e.until);
      for (const j of (await this.o.store.list<Joining>("joining:")).values()) {
        const over = j.claimed ? j.until + DAY : j.until;
        if (now < over) { at(over); continue; }
        gone.push(...await this.traces(j.id));
        this.live.get(j.id)?.bye("removed");
      }
      for (const key of gone) delete put[key];
      if (gone.length || Object.keys(put).length) await this.o.store.write(put, [...new Set(gone)]);
    });
    await Promise.all(say.map(s => this.post(...s)));
    return next;
  }

  /** Of those that didn't prove anything yet, the one to let go: the oldest from wherever most of them are. */
  private crowd<T extends { from: string | undefined }>(all: T[], most: number, from: string | undefined): T | undefined {
    const mine = all.filter(x => x.from === from);
    if (from !== undefined && mine.length >= MAX_FROM) return mine[0];
    if (all.length < most) return undefined;
    const by = new Map<string | undefined, T[]>(); for (const x of all) by.set(x.from, [...by.get(x.from) ?? [], x]);
    return [...by.values()].sort((a, b) => b.length - a.length)[0]![0];
  }
  /** Only a computer that is in, and once for each: the place it leaves is one more for the others. */
  private async here(c: Connection, device: string): Promise<void> {
    if (!this.greeting.has(c) || !await this.device(device) || !this.greeting.delete(c)) return;
    this.kept.get(device)?.bye("busy"); this.kept.set(device, c);
  }
  /** `was`: the computer that proved itself on this connection before the program slept. `address`: where it calls from. Only to tell apart who knocks how often: it stays in memory, and beside a code that waits there is only a hash of it. `heard`: said with the hello. */
  connect(wire: Wire, was?: string, address?: string, heard?: Heard): { receive(m: unknown): Promise<void>; closed(): void } {
    const from = address && placeOf(address);
    const c = new Connection(wire, from, {
      here: (c, device) => this.here(c, device),
      hello: (c, m) => this.hello(c, m), have: (id, n) => this.have(id, n), noted: (id, n) => this.one(() => this.o.store.write({}, [`note:${id}:${num(n)}`])), ask: (c, id, ask) => this.ask(c, id, ask), said: (id, m) => this.said(id, m),
      sealed: (id, n) => this.o.store.get<Sealed>(`body:${id}:${num(n)}`), greeted: c => this.gone(c),
      closed: c => { this.gone(c); if (c.device && this.live.get(c.device) === c) this.live.delete(c.device); },
    });
    const on = { receive: (m: unknown) => c.receive(m), closed: () => c.closed() };
    if (was) { c.resume(was); this.live.set(was, c); return on; }
    this.crowd([...this.greeting], MAX_HELLOS, from)?.bye("busy");
    this.greeting.add(c); c.greet(heard);
    return on;
  }
  private readonly kept = new Map<string, Connection>();
  private gone(c: Connection): void { this.greeting.delete(c); for (const [id, k] of this.kept) if (k === c) this.kept.delete(id); }

  /** Couldn't be deleted: it comes again with the next connection, and the computer knows its number. */
  private async have(id: string, n: number): Promise<void> {
    try { await this.one(() => this.o.store.write({}, [`item:${id}:${num(n)}`, `body:${id}:${num(n)}`])); } catch (error) { this.say(`a message that arrived wasn't deleted: ${(error as Error).name}`); }
  }

  private async hello(c: Connection, m: Extract<FromPaseo, { t: "hello" }>): Promise<void> {
    if (m.v !== PROTOCOL) return c.bye("old");
    const known = await this.device(m.device) ?? await this.o.store.get<Joining>(`joining:${m.device}`), keys = known?.keys ?? m.join?.keys;
    const words = { relayKey: this.key, device: m.device, relayNonce: c.nonce, deviceNonce: m.nonce };
    if (!keys || String(m.nonce).length < 32 || m.device !== await deviceId(keys) || !await verify(keys.sign, proof("computer", words), m.proof)) return c.bye("refused");
    const from = c.from && (await sha256(c.from)).slice(0, 16);
    const state = await this.one(async (): Promise<{ joined: boolean; owner: boolean; items: Kept[]; notes: Note[] } | null> => {
      const d = await this.device(m.device);
      if (!d && m.join) {
        const { door, name, half = "" } = m.join, all = await this.o.store.list<Joining>("joining:"), now = this.now(), before = all.get(`joining:${m.device}`);
        const busy = [...all.values()].some(j => half && j.half === half && j.id !== m.device && j.until > now);
        if (!sameText(door, await this.o.store.get<string>("door") ?? this.o.door) || half !== "" && !isHalf(half) || busy) return null;
        const out = before ? undefined : this.crowd([...all.values()].filter(j => j.until > now && !j.claimed).map(j => ({ id: j.id, from: j.from, until: j.until })).sort((a, b) => a.until - b.until), MAX_JOINING, from);
        if (out) { await this.o.store.write({}, await this.traces(out.id)); this.live.get(out.id)?.bye("refused"); }
        // The same code again is only a new connection; another one starts over.
        if (before?.half !== half || !half && !before.claimed && before.until <= now + JOIN_MS / 2) { await this.o.store.write({ [`joining:${m.device}`]: { id: m.device, keys, name: plainName(name), half, until: now + JOIN_MS, seen: half ? {} : before?.seen ?? {}, claimed: null, ...(from ? { from } : {}) } satisfies Joining }); this.soon(JOIN_MS); }
      } else if (!d) { const j = await this.o.store.get<Joining>(`joining:${m.device}`); if (!j || j.until < this.now() && !j.claimed) return null; }
      this.live.get(m.device)?.bye("replaced");
      c.device = m.device;
      this.live.set(m.device, c);
      return { joined: !!d, owner: m.device === this.o.owner, items: [...(await this.o.store.list<Kept>(`item:${m.device}:`)).values()], notes: [...(await this.o.store.list<Note>(`note:${m.device}:`)).values()] };
    });
    if (!state) return c.bye("refused");
    c.ready({ t: "ready", proof: await sign(this.o.key, proof("relay", words)), state: state.joined ? "joined" : "waiting", owner: state.owner }, state.items, state.notes);
  }

  private async ask(c: Connection, id: number, ask: Ask): Promise<void> {
    try { c.send({ t: "answer", id, value: await this.answer(c, id, ask) }); } catch (error) {
      const e = error as { code?: unknown; status?: unknown; retryAfterS?: unknown };
      const refused: Refused = { code: typeof e.code === "string" ? e.code : "relay_failed", status: typeof e.status === "number" ? e.status : error instanceof No ? 200 : 500, retryAfterS: typeof e.retryAfterS === "number" ? e.retryAfterS : null };
      c.send({ t: "answer", id, refused });
    }
  }

  private async answer(c: Connection, id: number, a: Ask): Promise<unknown> {
    const store = this.o.store, me = c.device!, d = await this.device(me);
    if (a.do === "claim") return this.one(async () => {
      // Said before, and the answer didn't arrive.
      if (d && d.user === a.user) return { joined: true, dm: d.dm };
      const j = await store.get<Joining>(`joining:${me}`);
      if (!j || typeof a.user !== "string" || !MEMBER.test(a.user) || !Object.hasOwn(j.seen, a.user)) throw new No("no_code_from_them");
      if (me === this.o.owner) { await this.letIn(j, a.user, true); await store.write({}, ["heard"]); return { joined: true }; }
      await store.write({ [`joining:${me}`]: { ...j, claimed: a.user } satisfies Joining });
      this.soon(j.until + DAY - this.now());
      return { joined: false };
    });
    // Before the owner has joined: the code comes from Slack, but the first answer already needs the key.
    if (a.do === "app") {
      if (me !== this.o.owner) throw new No("not_the_owner");
      if (typeof a.bot !== "string" || !/^xoxb-[\w-]{10,300}$/.test(a.bot)) throw new No("invalid_arguments");
      await this.one(() => store.write({ bot: a.bot }));
      return {};
    }
    // The owner's only: Slack's code is traded where the client secret is.
    if (a.do === "expect") {
      if (me !== this.o.owner) throw new No("not_the_owner");
      if (typeof a.state !== "string" || !STATE.test(a.state)) throw new No("invalid_arguments");
      return this.one(async () => {
        const key = `back:${a.state}`, all = [...await store.list<Expected>("back:")], was = all.find(([k]) => k === key)?.[1];
        if (was) return was.got ?? {};
        const out = all.length >= MAX_BACK ? all.sort((x, y) => x[1].until - y[1].until).slice(0, all.length - MAX_BACK + 1).map(([k]) => k) : [];
        await store.write({ [key]: { until: this.now() + JOIN_MS } satisfies Expected }, out);
        this.soon(JOIN_MS);
        return {};
      });
    }
    if (a.do === "own") {
      if (me !== this.o.owner) throw new No("not_the_owner");
      if (d && d.user === a.user) return { joined: true, dm: d.dm };
      if (typeof a.user !== "string" || !MEMBER.test(a.user) || typeof a.text !== "string" || !a.text || a.text.length > 500) throw new No("invalid_arguments");
      if (d || !await store.get<Joining>(`joining:${me}`)) throw new No("not_joining");
      const { channel } = await (await this.slack()).post({ channel: a.user, text: a.text });
      if (typeof channel !== "string" || !CHAT.test(channel)) throw new No("no_chat");
      return this.one(async () => {
        const j = await store.get<Joining>(`joining:${me}`);
        if (!j) throw new No("not_joining");
        await this.letIn({ ...j, seen: { [a.user]: channel } }, a.user, true); await store.write({}, ["heard"]);
        return { joined: true, dm: channel };
      });
    }
    if (a.do === "tell") {
      const to = this.live.get(this.o.owner), n = (this.tells.get(c) ?? 0) + 1;
      if (!isLetter(a.box) || n > MAX_TELLS) throw new No("invalid_arguments");
      if (!to || !await this.device(this.o.owner)) throw new No("owner_away");
      this.tells.set(c, n); const from = (await store.get<Joining>(`joining:${me}`))?.from; to.send({ t: "told", device: me, box: a.box, ...(from ? { from } : {}) });
      return {};
    }
    if (a.do === "leave") return this.one(async () => {
      const now = await this.device(me);
      if (now?.owner) throw new No("is_the_owner");
      await store.write({}, [...await this.traces(me), ...(now ? [`person:${now.user}`] : [])]);
      return {};
    });
    // Everything else only for a computer the owner let in.
    if (!d) throw new No("not_joined");
    switch (a.do) {
      case "post": {
        if (typeof a.key !== "string" || !a.key || a.key.length > 200 || a.thread !== undefined && !TS.test(a.thread)) throw new No("invalid_arguments");
        const key = `key:${me}:${await sha256(a.key)}`, going = this.posting.get(key);
        if (going) return going;
        const run = (async () => {
          const before = await store.get<{ ts: string }>(key);
          if (before) return { ts: before.ts, dm: d.dm };
          const { ts } = await (await this.slack()).post({ channel: d.dm, text: String(a.text), ...(a.mrkdwn === false ? { mrkdwn: false as const } : {}), ...(a.thread ? { thread_ts: a.thread } : {}), ...(a.blocks ? { blocks: a.blocks } : {}) });
          await this.one(() => store.write({ [key]: { ts, at: this.now() }, [`posted:${me}:${ts}`]: { at: this.now() } }));
          this.soon(HOUR);
          return { ts, dm: d.dm };
        })().finally(() => this.posting.delete(key));
        this.posting.set(key, run);
        return run;
      }
      case "update":
        if (typeof a.ts !== "string" || !TS.test(a.ts) || !await store.get(`posted:${me}:${a.ts}`)) throw new No("not_ours");
        await (await this.slack()).update({ channel: d.dm, ts: a.ts, text: String(a.text), ...(a.blocks ? { blocks: a.blocks } : {}) });
        return { ts: a.ts, dm: d.dm };
      case "open":
        if (this.triggers.get(String(a.trigger))?.device !== me || this.triggers.get(a.trigger)!.until < this.now()) throw new No("expired_trigger_id");
        if (!object(a.view) || JSON.stringify(a.view).length > MAX_VIEW) throw new No("invalid_arguments");
        await (await this.slack()).open({ trigger_id: a.trigger, view: a.view });
        return {};
      case "view":
        if (typeof a.id !== "string" || !VIEW.test(a.id) || !await store.get(`view:${me}:${a.id}`)) throw new No("not_ours");
        if (!object(a.view) || JSON.stringify(a.view).length > MAX_VIEW || a.hash !== undefined && (typeof a.hash !== "string" || a.hash.length > 200)) throw new No("invalid_arguments");
        await (await this.slack()).view({ view_id: a.id, view: a.view, ...(a.hash ? { hash: a.hash } : {}) });
        return {};
      case "home":
        if (!object(a.view) || a.view.type !== "home" || !Array.isArray(a.view.blocks) || JSON.stringify(a.view).length > MAX_HOME) throw new No("invalid_arguments");
        await (await this.slack()).home({ user_id: d.user, view: { type: "home", blocks: a.view.blocks } });
        return {};
      case "status":
        if (typeof a.thread !== "string" || !TS.test(a.thread) || !WORKING.includes(a.status)) throw new No("invalid_arguments");
        await (await this.slack()).status({ channel_id: d.dm, thread_ts: a.thread, status: a.status });
        return {};
      case "file": {
        if (typeof a.file !== "string" || !await store.get<Known>(`file:${me}:${a.file}`)) throw new No("file_not_found");
        const busy = this.files.get(me) ?? 0;
        if (busy >= FILES_AT_ONCE) throw new No("too_many_files");
        this.files.set(me, busy + 1);
        try {
        // Being named in a message isn't enough: what counts is Slack's own record, also for where the file lies.
        const slack = await this.slack(), f = await slack.info(a.file);
        if (!f || f.id !== a.file || !(f.user && f.user === d.user) && !(d.dm && f.ims.includes(d.dm))) throw new No("not_their_file");
        if (!f.url || !fileHost(f.url)) throw new No("file_not_found");
        let size = 0;
        for await (const bytes of slack.file(f.url)) {
          size += bytes.length;
          if (size > MAX_FILE) throw new No("file_too_big");
          for (let i = 0; i < bytes.length; i += PART) { await c.room(id); c.send({ t: "part", id, data: toBase64(bytes.subarray(i, i + PART)) }); }
        }
        return { size };
        } finally { const n = this.files.get(me)! - 1; if (n) this.files.set(me, n); else this.files.delete(me); }
      }
    }
    if (!d.owner) throw new No("not_the_owner");
    switch (a.do) {
      case "people": return {
        people: [...(await store.list<Device>("device:")).values()].map(p => ({ device: p.id, name: p.name, user: p.user, owner: p.owner, connected: this.live.has(p.id) })),
        asking: await Promise.all([...(await store.list<Joining>("joining:")).values()].filter(j => j.claimed).map(async j => {
          const id = await store.get<string>(`person:${j.claimed}`), was = id && id !== j.id ? await this.device(id) : undefined;
          return { device: j.id, name: j.name, user: j.claimed, ...(was ? { replaces: { name: was.name, since: was.since } } : {}) };
        })),
        version: this.o.version,
      };
      case "approve": return this.one(async () => {
        const j = await store.get<Joining>(`joining:${a.device}`);
        // The account the owner saw, not one that was claimed since.
        if (!j?.claimed || j.claimed !== a.user) throw new No("not_asking");
        await this.letIn(j, a.user, false);
        this.live.get(j.id)?.send({ t: "joined" });
        return {};
      });
      case "note": {
        if (typeof a.device !== "string" || !isLetter(a.box)) throw new No("invalid_arguments");
        const note = await this.one(async (): Promise<Note> => {
          if (!await this.device(a.device) && !await store.get<Joining>(`joining:${a.device}`)) throw new No("not_there");
          const all = [...await store.list<Note>(`note:${a.device}:`)], n = (await store.get<number>(`notes:${a.device}`) ?? 0) + 1;
          await store.write({ [`note:${a.device}:${num(n)}`]: { n, box: a.box } satisfies Note, [`notes:${a.device}`]: n }, all.slice(0, Math.max(0, all.length - MAX_NOTES + 1)).map(([k]) => k));
          return { n, box: a.box };
        });
        this.live.get(a.device)?.send({ t: "note", ...note });
        return {};
      }
      case "vouch": {
        if (typeof a.user !== "string" || !MEMBER.test(a.user) || typeof a.text !== "string" || !a.text || a.text.length > 500) throw new No("invalid_arguments");
        const j = await store.get<Joining>(`joining:${a.device}`);
        if (!j) throw new No("not_joining");
        if (j.claimed === a.user) return {};
        const { channel } = await (await this.slack()).post({ channel: a.user, text: a.text });
        if (typeof channel !== "string" || !CHAT.test(channel)) throw new No("no_chat");
        return this.one(async () => {
          const now = await store.get<Joining>(`joining:${a.device}`);
          if (!now) throw new No("not_joining");
          await store.write({ [`joining:${a.device}`]: { ...now, claimed: a.user, seen: { [a.user]: channel } } satisfies Joining });
          this.soon(now.until + DAY - this.now());
          return {};
        });
      }
      // Whoever waited with the line from before has to paste the new one.
      case "door": return this.one(async () => {
        if (typeof a.door !== "string" || !/^[0-9a-f]{32}$/.test(a.door)) throw new No("invalid_arguments");
        const all = [...(await store.list<Joining>("joining:")).values()];
        await store.write({ door: a.door }, (await Promise.all(all.map(j => this.traces(j.id)))).flat());
        for (const j of all) this.live.get(j.id)?.bye("refused");
        return {};
      });
      case "remove": return this.one(async () => {
        const p = await this.device(a.device) ?? await store.get<Joining>(`joining:${a.device}`);
        if (!p) return {};
        if ("owner" in p && p.owner) throw new No("is_the_owner");
        await store.write({}, [...await this.traces(p.id), ...("user" in p ? [`person:${p.user}`] : [])]);
        this.live.get(p.id)?.bye("removed");
        // Their Home tab would go on naming an agent that gets nothing any more.
        if ("user" in p) void this.slack().then(s => s.home({ user_id: p.user, view: { type: "home", blocks: [{ type: "section", text: { type: "plain_text", text: LINES.out } }] } })).catch(() => undefined);
        return {};
      });
      default: throw new No("unknown");
    }
  }
  /** One computer for one person: the one from before goes. */
  private async letIn(j: Joining, user: string, owner: boolean): Promise<void> {
    const old = await this.o.store.get<string>(`person:${user}`), was = old && old !== j.id ? await this.device(old) : undefined;
    if (was?.owner) throw new No("is_the_owner");
    await this.o.store.write({ [`device:${j.id}`]: { id: j.id, keys: j.keys, name: j.name, user, dm: j.seen[user]!, owner, since: this.now() } satisfies Device, [`person:${user}`]: j.id },
      [`joining:${j.id}`, ...(was ? await this.traces(was.id) : [])]);
    if (was) this.live.get(was.id)?.bye("removed");
  }
  /** All that is kept of one computer. */
  private async traces(id: string): Promise<string[]> {
    const lists = await Promise.all(["item", "body", "file", "posted", "key", "view", "note"].map(k => this.o.store.list(`${k}:${id}:`)));
    return [`device:${id}`, `joining:${id}`, `count:${id}`, `notes:${id}`, ...lists.flatMap(l => [...l.keys()])];
  }
}

/** The token goes along with a file's download, so nowhere else than Slack's own file host. */
export function fileHost(url: string): boolean { try { const u = new URL(url); return u.protocol === "https:" && u.hostname === "files.slack.com" && !u.username && !u.port; } catch { return false; } }
/** Sealed for somebody else: only its shape and size can be looked at. */
const isLetter = (b: unknown): b is Sealed => { const s = b as Sealed; return object(b) && [s.from, s.iv, s.data].every(x => typeof x === "string") && JSON.stringify(b).length <= MAX_LETTER; };
/** Shown to the owner: one short line without markup. */
const plainName = (n: unknown): string => String(n ?? "").replace(/[\p{C}<>&*_~`@]/gu, "").replace(/\s+/g, " ").trim().slice(0, 60) || "A computer";

/**
 * Where somebody calls from. With IPv6 one line at home has endless addresses that begin the same, so only their first four
 * groups count.
 */
export function placeOf(ip: string): string {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4 || !ip.includes(":")) return v4 ?? ip;
  const [head = "", tail] = ip.toLowerCase().split("::"), a = head ? head.split(":") : [], b = tail ? tail.split(":") : [];
  const all = tail === undefined ? a : [...a, ...Array<string>(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  return all.slice(0, 4).map(g => g.replace(/^0+(?=.)/, "")).join(":");
}

type Handlers = {
  here(c: Connection, device: string): Promise<void>;
  hello(c: Connection, m: Extract<FromPaseo, { t: "hello" }>): Promise<void>; have(device: string, n: number): Promise<void>; noted(device: string, n: number): Promise<void>; ask(c: Connection, id: number, a: Ask): Promise<void>; said(device: string, m: Extract<FromPaseo, { t: "said" }>): void;
  sealed(device: string, n: number): Promise<Sealed | undefined>; greeted(c: Connection): void; closed(c: Connection): void;
};
class Connection {
  readonly nonce = random(32);
  device: string | null = null;
  private readonly wire: Wire; private readonly h: Handlers;
  private asked = false; private open = true; private isReady = false; private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly todo: number[] = []; private going: Promise<void> | null = null;
  private readonly rooms = new Map<number, { left: number; more: (() => void) | null }>();
  readonly from: string | undefined;
  constructor(wire: Wire, from: string | undefined, h: Handlers) { this.wire = wire; this.from = from; this.h = h; }
  greet(heard?: Heard): void { this.timer = setTimeout(() => this.bye("refused"), HELLO_MS); (this.timer as { unref?: () => void }).unref?.(); this.send({ t: "hello", v: PROTOCOL, nonce: this.nonce, ...(heard ? { heard } : {}) }); }
  resume(device: string): void { this.device = device; this.asked = this.isReady = true; }
  send(m: FromRelay): void { if (this.open) try { this.wire.send(m); } catch { this.closed(); } }
  /** One after the other, each read from the store only when it is its turn. */
  item(n: number): void { this.todo.push(n); if (this.isReady) this.pump(); }
  private pump(): void {
    this.going ??= (async () => {
      for (let n = this.todo.shift(); n !== undefined && this.open; n = this.todo.shift()) { const sealed = await this.h.sealed(this.device!, n); if (sealed) this.send({ t: "item", n, sealed }); }
    // What couldn't be read comes with the next connection.
    })().catch(() => this.bye("busy")).finally(() => { this.going = null; if (this.todo.length && this.open) this.pump(); });
  }
  ready(m: Extract<FromRelay, { t: "ready" }>, items: Kept[], notes: Note[] = []): void {
    if (this.timer) clearTimeout(this.timer);
    this.h.greeted(this);
    if (!this.open) return;
    this.wire.keep?.(this.device);
    this.send(m); this.isReady = true;
    // Before the messages: the key they are checked with may be in one.
    for (const n of notes) this.send({ t: "note", ...n });
    const early = this.todo.splice(0);
    for (const n of new Set([...items.map(k => k.n), ...early])) this.todo.push(n);
    this.pump();
  }
  /** Until the computer has room for one more part of this file. */
  async room(id: number): Promise<void> {
    let r = this.rooms.get(id);
    if (!r) this.rooms.set(id, r = { left: PARTS_AT_ONCE, more: null });
    if (!r.left) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([new Promise<void>(resolve => { r.more = resolve; }), new Promise<void>(resolve => { timer = setTimeout(resolve, ROOM_MS); })]);
      clearTimeout(timer); r.more = null;
    }
    if (!this.open || !r.left) throw new No("closed");
    r.left--;
  }
  bye(why: Extract<FromRelay, { t: "bye" }>["why"]): void { this.send({ t: "bye", why }); const was = this.open; this.closed(); if (was) try { this.wire.keep?.(null); this.wire.close(); } catch { /* closed */ } }
  closed(): void { if (this.timer) clearTimeout(this.timer); this.open = false; for (const r of this.rooms.values()) r.more?.(); this.h.closed(this); }
  /** Nothing before the hello, and one hello only. */
  async receive(m: unknown): Promise<void> {
    const f = m as FromPaseo;
    if (!this.open || !f || typeof f !== "object") return;
    if (f.t === "here" && !this.asked) return this.h.here(this, String(f.device));
    if (f.t === "hello") { if (this.asked) return this.bye("refused"); this.asked = true; return this.h.hello(this, f).catch(() => this.bye("refused")); }
    if (!this.isReady || !this.device) return this.bye("refused");
    if (f.t === "have" && Number.isSafeInteger(f.n)) return this.h.have(this.device, f.n);
    if (f.t === "noted" && Number.isSafeInteger(f.n)) return this.h.noted(this.device, f.n);
    if (f.t === "said") return this.h.said(this.device, f);
    if (f.t === "more") { const r = this.rooms.get(f.id); if (r) { r.left = Math.min(r.left + PARTS_MORE, PARTS_AT_ONCE); r.more?.(); } return; }
    if (f.t === "ask" && Number.isSafeInteger(f.id) && f.ask && typeof f.ask === "object") return this.h.ask(this, f.id, f.ask).finally(() => { this.rooms.delete(f.id); });
  }
}

/** For tests and for a relay on a computer of one's own that may forget. */
export class MemoryStore implements Store {
  private readonly m = new Map<string, string>();
  async get<T>(key: string) { const v = this.m.get(key); return v === undefined ? undefined : JSON.parse(v) as T; }
  async write(put: Record<string, unknown>, gone: string[] = []) { for (const [k, v] of Object.entries(put)) this.m.set(k, JSON.stringify(v)); for (const k of gone) this.m.delete(k); }
  async list<T>(prefix: string) { return new Map([...this.m].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, JSON.parse(v) as T])); }
  /** Everything as one text, to look for what must not be there. */
  dump(): string { return JSON.stringify([...this.m]); }
}
