import { aboutItem, deviceId, proof, PROTOCOL, publicKeys, random, sameText, seal, sha256, sign, text, toBase64, verify, type Ask, type Bytes, type FromPaseo, type FromRelay, type Jwk, type PublicKeys, type Refused, type Request, type Sealed } from "../shared/relay/protocol.ts";

/**
 * The relay (docs/relay.md): it holds the Slack app's bot token, knows who is who, keeps a message until it arrived, and
 * posts the answer. It runs wherever there is a store, a clock and a WebSocket: this file knows no host.
 *
 * It never has the app's signing secret, so it can't tell whether a request came from Slack: the address is the only thing
 * that says so, and each Paseo checks for itself. What needs trust here (who may join) comes from the owner's computer.
 */
export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  /** All of them or none. */
  put(entries: Record<string, unknown>): Promise<void>;
  delete(keys: string[]): Promise<void>;
  /** In the order of the keys. */
  list<T>(prefix: string): Promise<Map<string, T>>;
}
export type Slack = {
  post(a: { channel: string; text: string; mrkdwn?: false; thread_ts?: string; blocks?: Record<string, unknown>[] }): Promise<{ ts: string }>;
  update(a: { channel: string; ts: string; text: string; blocks?: Record<string, unknown>[] }): Promise<void>;
  /** The bytes of a file, from Slack's file host only. */
  file(url: string): AsyncIterable<Uint8Array>;
};
export type RelayOptions = {
  store: Store; slack: Slack;
  /** The long random end of the address Slack posts to. */
  address: string;
  /** The key the team's line names, and what a computer has to know to ask to join. */
  key: Jwk; door: string;
  /** The keys of the computer that made this relay. */
  owner: { keys: PublicKeys; user: string; dm: string; name: string };
  now?: () => number; log?: (line: string) => void;
};
export type Wire = { send(m: FromRelay): void; close(): void };

type Device = { id: string; keys: PublicKeys; name: string; user: string; dm: string; owner: boolean; since: number };
/** `seen`: accounts that sent a code with its first half, with the chat they wrote it in. */
type Joining = { id: string; keys: PublicKeys; name: string; half: string; until: number; seen: Record<string, string>; claimed: string | null };
type Kept = { n: number; sealed: Sealed; at: number; dm: string; thread: string | null; told: boolean };
type Known = { url: string; at: number };

export const DAY = 24 * 60 * 60_000, JOIN_MS = 10 * 60_000, TELL_MS = 60_000;
export const MAX_BODY = 1024 * 1024, MAX_WAITING = 500, MAX_JOINING = 50, MAX_SEEN = 5, HELLO_MS = 10_000;
const PART = 256 * 1024, MAX_FILE = 50 * 1024 * 1024;
export const LINES = {
  waiting: "Your computer isn't connected right now. I'll pass this on when it is back.",
  expired: "Your computer wasn't connected for a day, so this wasn't passed on. Send it again when it is.",
  full: "Too many messages are waiting for your computer, so this wasn't passed on.",
} as const;

const num = (n: number) => String(n).padStart(12, "0");
const HALF = /^[2-9A-HJKMNP-Z]{4}$/, TS = /^\d{1,12}\.\d{1,8}$/;
/** An eight-letter code and nothing else: its first half. */
export const halfOf = (t: unknown): string | null => { const s = String(t ?? "").replace(/[\s`-]/g, "").toUpperCase(); return s.length === 8 && HALF.test(s.slice(0, 4)) && HALF.test(s.slice(4)) ? s.slice(0, 4) : null; };
class No extends Error { readonly code: string; constructor(code: string) { super(code); this.code = code; } }

type Raw = Record<string, any>;
/** Where a request goes. Only to route it: the computer reads the bytes again, and only what it reads counts. */
type Route = { user: string; dm: string | null; ts: string; thread: string | null; id: string; half: string | null; files: { id: string; url: string }[] };
export function routeOf(body: string, hash: string): Route | null {
  if (body.startsWith("{")) {
    const p = JSON.parse(body) as Raw, e: Raw = p.event ?? {};
    if (p.type !== "event_callback" || e.type !== "message" || e.channel_type !== "im" || typeof e.user !== "string" || typeof e.channel !== "string" || e.bot_id) return null;
    const files = (Array.isArray(e.files) ? e.files as Raw[] : []).flatMap(f => { const url = f?.url_private_download ?? f?.url_private; return typeof f?.id === "string" && typeof url === "string" ? [{ id: f.id, url }] : []; });
    return { user: e.user, dm: e.channel, ts: String(e.ts), thread: typeof e.thread_ts === "string" ? e.thread_ts : null, id: `e:${String(p.event_id)}`, half: halfOf(e.text), files };
  }
  if (!body.startsWith("payload=")) return null;
  const p = JSON.parse(new URLSearchParams(body).get("payload") ?? "null") as Raw | null;
  if (p?.type !== "block_actions" || typeof p.user?.id !== "string" || p.container?.type !== "message") return null;
  return { user: p.user.id, dm: typeof p.channel?.id === "string" ? p.channel.id : null, ts: String(p.container.message_ts), thread: typeof p.container.thread_ts === "string" ? p.container.thread_ts : null, id: `b:${hash}`, half: null, files: [] };
}

export class Relay {
  private readonly o: RelayOptions;
  private readonly now: () => number;
  private readonly live = new Map<string, Connection>();
  private readonly posting = new Map<string, Promise<unknown>>();
  private queue: Promise<unknown> = Promise.resolve();
  readonly key: string;
  constructor(o: RelayOptions) {
    if (!/^[0-9a-f]{40,}$/.test(o.address) || o.door.length < 16) throw new Error("the address or the door is too short");
    this.o = o; this.now = o.now ?? Date.now; this.key = publicKeys({ sign: o.key, box: o.key }).sign;
  }

  /** The owner's computer, once. */
  async start(): Promise<void> {
    const { keys, user, dm, name } = this.o.owner, id = await deviceId(keys);
    await this.one(async () => { if (!await this.device(id)) await this.o.store.put({ [`device:${id}`]: { id, keys, name, user, dm, owner: true, since: this.now() } satisfies Device, [`person:${user}`]: id }); });
  }

  /** One change of the store at a time. Nothing slow in here: no Slack, no waiting for a computer. */
  private one<T>(fn: () => Promise<T>): Promise<T> { const run = this.queue.then(fn); this.queue = run.catch(() => undefined); return run; }
  private device(id: string): Promise<Device | undefined> { return this.o.store.get<Device>(`device:${id}`); }
  private say(line: string): void { this.o.log?.(line); }

  /** A POST from Slack. 200 only once it is saved; anything that isn't for a computer here is 200 too, so Slack stops. */
  async intake(path: string, headers: { timestamp: string | null; signature: string | null }, body: Bytes): Promise<{ status: number; body: string }> {
    if (!sameText(path, this.o.address)) return { status: 404, body: "" };
    if (body.length > MAX_BODY) return { status: 413, body: "" };
    if (!headers.timestamp || !headers.signature || headers.timestamp.length > 20 || headers.signature.length > 100) return { status: 400, body: "" };
    let words: string, route: Route | null;
    try {
      words = text(body);
      if (words.startsWith("{")) { const p = JSON.parse(words) as Raw; if (p.type === "url_verification" && typeof p.challenge === "string") return { status: 200, body: p.challenge.slice(0, 200) }; }
      route = routeOf(words, await sha256(body));
    } catch { return { status: 400, body: "" }; }
    if (!route) return { status: 200, body: "" };
    const r = route, request: Request = { body: toBase64(body), timestamp: headers.timestamp, signature: headers.signature };
    try {
      const said = await this.one(() => this.save(r, request));
      if (said === "full" && r.dm) void this.post(r.dm, r.thread ?? r.ts, LINES.full);
      return { status: 200, body: "" };
    } catch (error) { this.say(`a message wasn't saved: ${(error as Error).name}`); return { status: 500, body: "" }; }
  }

  private async save(r: Route, request: Request): Promise<"saved" | "again" | "nobody" | "full"> {
    if (await this.o.store.get(`seen:${r.id}`)) return "again";
    const now = this.now();
    let to: { id: string; keys: PublicKeys; dm: string } | null = null;
    const more: Record<string, unknown> = {};
    if (r.half && r.dm) for (const j of (await this.o.store.list<Joining>("joining:")).values()) {
      if (j.half !== r.half || j.until < now || Object.keys(j.seen).length >= MAX_SEEN && !j.seen[r.user]) continue;
      more[`joining:${j.id}`] = { ...j, seen: { ...j.seen, [r.user]: r.dm } } satisfies Joining;
      to = { id: j.id, keys: j.keys, dm: r.dm };
      break;
    }
    if (!to) {
      const id = await this.o.store.get<string>(`person:${r.user}`), d = id ? await this.device(id) : undefined;
      // Only the person's own chat with the app, also for a press.
      if (!d || r.dm !== d.dm) return "nobody";
      to = d;
    }
    const waiting = await this.o.store.list<Kept>(`item:${to.id}:`);
    if (waiting.size >= MAX_WAITING) return "full";
    const n = (await this.o.store.get<number>(`count:${to.id}`) ?? 0) + 1;
    const kept: Kept = { n, sealed: await seal(to.keys.box, aboutItem(to.id, n), JSON.stringify(request)), at: now, dm: to.dm, thread: r.thread ?? (TS.test(r.ts) ? r.ts : null), told: false };
    for (const f of r.files) if (fileHost(f.url)) more[`file:${to.id}:${f.id}`] = { url: f.url, at: now } satisfies Known;
    await this.o.store.put({ ...more, [`item:${to.id}:${num(n)}`]: kept, [`count:${to.id}`]: n, [`seen:${r.id}`]: now });
    this.live.get(to.id)?.item(kept);
    return "saved";
  }

  private async post(dm: string, thread: string | null, words: string): Promise<void> {
    try { await this.o.slack.post({ channel: dm, text: words, ...(thread ? { thread_ts: thread } : {}) }); } catch (error) { this.say(`a line wasn't posted: ${(error as Error).name}`); }
  }

  /** Every half minute or so: says what waits, forgets what is over. */
  async tick(): Promise<void> {
    const now = this.now(), say: [string, string | null, string][] = [];
    await this.one(async () => {
      const gone: string[] = [], put: Record<string, unknown> = {};
      for (const [key, k] of await this.o.store.list<Kept>("item:")) {
        const id = key.split(":")[1]!;
        if (now - k.at > DAY) { gone.push(key); say.push([k.dm, k.thread, LINES.expired]); }
        else if (!k.told && now - k.at > TELL_MS && !this.live.has(id)) { put[key] = { ...k, told: true }; say.push([k.dm, k.thread, LINES.waiting]); }
      }
      for (const [key, at] of await this.o.store.list<number>("seen:")) if (now - at > 3 * DAY) gone.push(key);
      for (const [key, f] of await this.o.store.list<Known>("file:")) if (now - f.at > 2 * DAY) gone.push(key);
      for (const [key, p] of await this.o.store.list<{ at: number }>("posted:")) if (now - p.at > 30 * DAY) gone.push(key);
      for (const [key, p] of await this.o.store.list<{ at: number }>("key:")) if (now - p.at > 3 * DAY) gone.push(key);
      for (const [key, j] of await this.o.store.list<Joining>("joining:")) if (now > j.until && !j.claimed || now > j.until + DAY) { gone.push(key, `count:${j.id}`, ...(await this.o.store.list(`item:${j.id}:`)).keys()); this.live.get(j.id)?.bye("removed"); }
      if (Object.keys(put).length) await this.o.store.put(put);
      if (gone.length) await this.o.store.delete([...new Set(gone)]);
    });
    await Promise.all(say.map(s => this.post(...s)));
  }

  connect(wire: Wire): { receive(m: unknown): Promise<void>; closed(): void } {
    const c = new Connection(wire, { hello: (c, m) => this.hello(c, m), have: (id, n) => this.one(() => this.o.store.delete([`item:${id}:${num(n)}`])), ask: (c, id, ask) => this.ask(c, id, ask), closed: c => { if (c.device && this.live.get(c.device) === c) this.live.delete(c.device); } });
    wire.send({ t: "hello", v: PROTOCOL, nonce: c.nonce });
    return { receive: m => c.receive(m), closed: () => c.closed() };
  }

  private async hello(c: Connection, m: Extract<FromPaseo, { t: "hello" }>): Promise<void> {
    if (m.v !== PROTOCOL) return c.bye("old");
    const known = await this.device(m.device) ?? await this.o.store.get<Joining>(`joining:${m.device}`), keys = known?.keys ?? m.join?.keys;
    const words = { relayKey: this.key, device: m.device, relayNonce: c.nonce, deviceNonce: m.nonce };
    if (!keys || String(m.nonce).length < 32 || m.device !== await deviceId(keys) || !await verify(keys.sign, proof("computer", words), m.proof)) return c.bye("refused");
    const state = await this.one(async (): Promise<{ joined: boolean; owner: boolean; items: Kept[] } | null> => {
      const d = await this.device(m.device);
      if (!d && m.join) {
        const { door, name, half } = m.join, all = await this.o.store.list<Joining>("joining:"), now = this.now(), before = all.get(`joining:${m.device}`);
        const busy = [...all.values()].some(j => j.half === half && j.id !== m.device && j.until > now);
        if (!sameText(door, this.o.door) || !HALF.test(half) || busy || !before && [...all.values()].filter(j => j.until > now).length >= MAX_JOINING) return null;
        // The same code again is only a new connection; another one starts over.
        if (before?.half !== half) await this.o.store.put({ [`joining:${m.device}`]: { id: m.device, keys, name: plainName(name), half, until: now + JOIN_MS, seen: {}, claimed: null } satisfies Joining });
      } else if (!d) { const j = await this.o.store.get<Joining>(`joining:${m.device}`); if (!j || j.until < this.now() && !j.claimed) return null; }
      this.live.get(m.device)?.bye("replaced");
      c.device = m.device;
      this.live.set(m.device, c);
      return { joined: !!d, owner: !!d?.owner, items: [...(await this.o.store.list<Kept>(`item:${m.device}:`)).values()] };
    });
    if (!state) return c.bye("refused");
    c.ready({ t: "ready", proof: await sign(this.o.key, proof("relay", words)), state: state.joined ? "joined" : "waiting", owner: state.owner }, state.items);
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
      const j = await store.get<Joining>(`joining:${me}`);
      if (!j || !j.seen[a.user]) throw new No("no_code_from_them");
      await store.put({ [`joining:${me}`]: { ...j, claimed: a.user } satisfies Joining });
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
          const { ts } = await this.o.slack.post({ channel: d.dm, text: String(a.text), ...(a.mrkdwn === false ? { mrkdwn: false as const } : {}), ...(a.thread ? { thread_ts: a.thread } : {}), ...(a.blocks ? { blocks: a.blocks } : {}) });
          await this.one(() => store.put({ [key]: { ts, at: this.now() }, [`posted:${me}:${ts}`]: { at: this.now() } }));
          return { ts, dm: d.dm };
        })().finally(() => this.posting.delete(key));
        this.posting.set(key, run);
        return run;
      }
      case "update":
        if (typeof a.ts !== "string" || !TS.test(a.ts) || !await store.get(`posted:${me}:${a.ts}`)) throw new No("not_ours");
        await this.o.slack.update({ channel: d.dm, ts: a.ts, text: String(a.text), ...(a.blocks ? { blocks: a.blocks } : {}) });
        return { ts: a.ts, dm: d.dm };
      case "file": {
        const f = await store.get<Known>(`file:${me}:${String(a.file)}`);
        if (!f || !fileHost(f.url)) throw new No("file_not_found");
        let size = 0;
        for await (const bytes of this.o.slack.file(f.url)) {
          size += bytes.length;
          if (size > MAX_FILE) throw new No("file_too_big");
          for (let i = 0; i < bytes.length; i += PART) c.send({ t: "part", id, data: toBase64(bytes.subarray(i, i + PART)) });
        }
        return { size };
      }
    }
    if (!d.owner) throw new No("not_the_owner");
    switch (a.do) {
      case "people": return {
        people: [...(await store.list<Device>("device:")).values()].map(p => ({ device: p.id, name: p.name, user: p.user, owner: p.owner, connected: this.live.has(p.id) })),
        asking: [...(await store.list<Joining>("joining:")).values()].filter(j => j.claimed).map(j => ({ device: j.id, name: j.name, user: j.claimed })),
      };
      case "approve": return this.one(async () => {
        const j = await store.get<Joining>(`joining:${a.device}`);
        // The account the owner saw, not one that was claimed since.
        if (!j?.claimed || j.claimed !== a.user) throw new No("not_asking");
        const old = await store.get<string>(`person:${a.user}`), was = old && await this.device(old);
        if (was && was.owner) throw new No("is_the_owner");
        await store.put({ [`device:${j.id}`]: { id: j.id, keys: j.keys, name: j.name, user: j.claimed, dm: j.seen[j.claimed]!, owner: false, since: this.now() } satisfies Device, [`person:${j.claimed}`]: j.id });
        await store.delete([`joining:${j.id}`, ...(was ? await this.traces(was.id) : [])]);
        if (was) this.live.get(was.id)?.bye("removed");
        this.live.get(j.id)?.send({ t: "joined" });
        return {};
      });
      case "remove": return this.one(async () => {
        const p = await this.device(a.device) ?? await store.get<Joining>(`joining:${a.device}`);
        if (!p) return {};
        if ("owner" in p && p.owner) throw new No("is_the_owner");
        await store.delete([...await this.traces(p.id), ...("user" in p ? [`person:${p.user}`] : [])]);
        this.live.get(p.id)?.bye("removed");
        return {};
      });
      default: throw new No("unknown");
    }
  }
  /** All that is kept of one computer. */
  private async traces(id: string): Promise<string[]> {
    const lists = await Promise.all(["item", "file", "posted", "key"].map(k => this.o.store.list(`${k}:${id}:`)));
    return [`device:${id}`, `joining:${id}`, `count:${id}`, ...lists.flatMap(l => [...l.keys()])];
  }
}

/** The token goes along with a file's download, so nowhere else than Slack's own file host. */
export function fileHost(url: string): boolean { try { const u = new URL(url); return u.protocol === "https:" && u.hostname === "files.slack.com" && !u.username && !u.port; } catch { return false; } }
/** Shown to the owner: one short line without markup. */
const plainName = (n: unknown): string => String(n ?? "").replace(/[\p{C}<>&*_~`@]/gu, "").replace(/\s+/g, " ").trim().slice(0, 60) || "A computer";

type Handlers = { hello(c: Connection, m: Extract<FromPaseo, { t: "hello" }>): Promise<void>; have(device: string, n: number): Promise<void>; ask(c: Connection, id: number, a: Ask): Promise<void>; closed(c: Connection): void };
class Connection {
  readonly nonce = random(32);
  device: string | null = null;
  private readonly wire: Wire; private readonly h: Handlers;
  private asked = false; private open = true; private isReady = false; private readonly early: Kept[] = [];
  private readonly timer: ReturnType<typeof setTimeout>;
  constructor(wire: Wire, h: Handlers) { this.wire = wire; this.h = h; this.timer = setTimeout(() => this.bye("refused"), HELLO_MS); (this.timer as { unref?: () => void }).unref?.(); }
  send(m: FromRelay): void { if (this.open) try { this.wire.send(m); } catch { this.closed(); } }
  item(k: Kept): void { if (this.isReady) this.send({ t: "item", n: k.n, sealed: k.sealed }); else this.early.push(k); }
  ready(m: Extract<FromRelay, { t: "ready" }>, items: Kept[]): void { clearTimeout(this.timer); this.send(m); this.isReady = true; for (const k of [...items, ...this.early.splice(0)]) this.item(k); }
  bye(why: Extract<FromRelay, { t: "bye" }>["why"]): void { this.send({ t: "bye", why }); const was = this.open; this.closed(); if (was) try { this.wire.close(); } catch { /* closed */ } }
  closed(): void { clearTimeout(this.timer); this.open = false; this.h.closed(this); }
  /** Nothing before the hello, and one hello only. */
  async receive(m: unknown): Promise<void> {
    const f = m as FromPaseo;
    if (!this.open || !f || typeof f !== "object") return;
    if (f.t === "hello") { if (this.asked) return this.bye("refused"); this.asked = true; return this.h.hello(this, f).catch(() => this.bye("refused")); }
    if (!this.isReady || !this.device) return this.bye("refused");
    if (f.t === "have" && Number.isSafeInteger(f.n)) return this.h.have(this.device, f.n);
    if (f.t === "ask" && Number.isSafeInteger(f.id) && f.ask && typeof f.ask === "object") return this.h.ask(this, f.id, f.ask);
  }
}

/** For tests and for a relay on a computer of one's own that may forget. */
export class MemoryStore implements Store {
  private readonly m = new Map<string, string>();
  async get<T>(key: string) { const v = this.m.get(key); return v === undefined ? undefined : JSON.parse(v) as T; }
  async put(e: Record<string, unknown>) { for (const [k, v] of Object.entries(e)) this.m.set(k, JSON.stringify(v)); }
  async delete(keys: string[]) { for (const k of keys) this.m.delete(k); }
  async list<T>(prefix: string) { return new Map([...this.m].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, JSON.parse(v) as T])); }
  /** Everything as one text, to look for what must not be there. */
  dump(): string { return JSON.stringify([...this.m]); }
}
