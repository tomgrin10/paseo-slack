import { rm } from "node:fs/promises";
import { randomInt } from "node:crypto";
import { join } from "node:path";
import { CODE_ALPHABET } from "../events.ts";
import { readJson, writeFileAtomic } from "../files-atomic.ts";
import type { SocketLike } from "../slack-socket.ts";
import { deviceId, isHalf, makeKeys, proof, PROTOCOL, publicKeys, random, sign, verify, type FromPaseo, type FromRelay, type Heard, type Keys } from "../../shared/relay/protocol.ts";
import { accountName, CLOUDFLARE_API, CloudflareError, cloudflareBase, CURRENT, isOlder, place, relayFront, renew, takeDown, workerPage, type Account, type Naming, type Placed } from "./cloudflare-api.ts";
import { find, REAL, type Ask } from "./names.ts";
import { whyNot, type Why } from "./reach.ts";
import { temporaryAccount } from "./temporary.ts";
import type { Made } from "./make-app.ts";

/**
 * The owner's side of setting a team's app up: the relay first, because the Slack app needs its address, then the app. The
 * address Slack posts to and this computer's keys are here only until the owner has joined; then the link has the keys, and
 * nobody needs the address any more.
 */
/** The app that Slack made with the person's key. `states`: the ways back that are open. `allowed`: Slack took their Allow. */
export type OwnApp = Made & { states: { state: string; until: number }[]; allowed?: true };
type File = Placed & { /** Its name is there. Before that this computer doesn't ask for it. "maybe": nobody could say it, so it is only tried. */ found?: true | "maybe"; /** When it was put there. */ made?: number; /** Kept by the person's word: until this hour is over an answer proves nothing. */ unproven?: number; /** Made without a token: Cloudflare deletes it at `until` unless the person keeps it. `keep`: what only they and this computer may see, the token is gone with the hour or their yes, the link with the hour. */ temporary?: { until: number; keep: { claim: string; token: string } | null }; /** They said it is theirs. Whoever said so too early can go back to the claim link until the hour is over. */ later?: { until: number; claim: string }; app?: OwnApp; /** Kept once the owner has joined, for people who join later. */ client?: { app: string; id: string; secret: string }; version: 1; door: string; relayKey: string; /** It answered. */ up: boolean; /** Until the owner has joined. */ setup: { address: string; keys: Keys } | null; /** The app is made with the short steps: Slack makes it, then Allow. */ quick?: true; /** Nothing came from Slack yet: the owner got in without a code. */ unheard?: true; /** Whether the app is an agent in Slack: Slack said so, or the person. */ agent?: boolean; /** Only by the person's word. */ agentSaid?: true; /** The version that was put there, and when. */ code?: string; put?: number; /** Updated, and the relay itself hasn't said the new version yet. */ unsaid?: true; /** The owner was told in Slack that this one is newer. */ told?: string };
export type Trouble = { problem: string; fix: string; accounts: Account[]; /** What the person has to say yes to first. */ naming: Naming | null };
const LOOK_MS = 3_000, HELLO_MS = 8_000;
/** A new address took one to two minutes at the real Cloudflare. After this it is late, and the reason is asked for this often. */
/** It answers here first and at Slack a little later, and Slack looks only once, when the app is made. So it has to answer this long. */
const STEADY_MS = 60_000;
const LATE_MS = 4 * 60_000, WHY_MS = 30_000;
/** Not answering for so long after Cloudflare's hour: a moment without internet is no reason. */
const GONE_MS = 60_000;
type Late = { problem: string; fix: string; /** Only this computer or its network can't find it. */ missing?: true };
const UNNAMED = { problem: "Cloudflare hasn't given the address its name yet.", fix: "It is probably only slow. It goes on by itself, also when you close this page. If it stays like this for half an hour, go back and make it again." };
const UNSURE = { problem: "This computer can't find the address yet.", fix: "Cloudflare may still be setting it up, or your network remembers that it wasn't there, for up to 30 minutes. It goes on by itself, also when you close this page." };
/** How long until the next look while nobody looks at the page. */
const restMs = (age: number, first: number): number => age < 40 * 60_000 ? first : age < 6 * 60 * 60_000 ? first * 20 : first * 200;
/** Cloudflare may let the old version go on for five minutes. */
const SETTLE_MS = 10 * 60_000;

export class Share {
  private readonly o: { directory: string; base?: string; open?: (url: string) => SocketLike; now?: () => number; /** Why the address doesn't answer. */ why?: typeof whyNot; /** Who is asked whether the name is there. */ names?: Ask; lookMs?: number; /** How long it answers before Slack is sent there. */ steadyMs?: number; goneMs?: number; at?: (step: string) => void };
  private readonly path: string;
  private file: File | null | undefined;
  private making: Promise<void> | null = null;
  private trouble: Trouble | null = null;
  private looked = 0; /** Since when it answers, without a miss. */ private since: number | null = null; private heard: Heard | null = null; private looking = false; private asked = 0; private late: Why | null = null; private renewing = false;
  private readonly now: () => number;
  constructor(o: Share["o"]) { this.o = o; this.now = o.now ?? Date.now; this.path = join(o.directory, "relay-place.json"); }

  private async read(): Promise<File | null> { return this.file === undefined ? this.file = await readJson<File>(this.path) : this.file; }
  private line: Promise<unknown> = Promise.resolve();
  private one<T>(fn: () => Promise<T>): Promise<T> { const run = this.line.then(fn, fn); this.line = run.catch(() => undefined); return run; }
  /** Every change goes by what is in the file at that moment, one after the other: nobody writes an older state back. Null: there is none any more. */
  private change(part: (f: File) => File): Promise<File | null> { return this.one(async () => { const f = await this.read(); if (!f) return null; const next = part(f); if (next !== f) await this.save(next); return next; }); }
  private async save(f: File): Promise<void> { await writeFileAtomic(this.path, JSON.stringify(f)); this.file = f; }
  async there(): Promise<{ host: string; account: string; script: string; url: string; door: string; relayKey: string; keys: Keys | null; /** The app that Slack made for it here. */ app: string | null } | null> {
    const f = await this.read();
    return f && { host: f.host, account: f.account, script: f.script, url: `wss://${f.host}/paseo/${f.door}`, door: f.door, relayKey: f.relayKey, keys: f.setup?.keys ?? null, app: f.app?.id ?? null };
  }
  /** `address`: where Slack posts to, while the app still has to be made. */
  async view(): Promise<{ /** Which account it is in. Null: none yet, or it isn't kept yet. `name`: null when Cloudflare never said it. */ runsIn: { name: string | null; page: string } | null; /** Null: the app is made by hand. */ quick: { claimed: boolean; until: number; claim: boolean } | null; /** After their yes: until when the claim link is still there. */ claimUntil: number | null; app: OwnApp | null; unheard: boolean; /** Null: nobody knows whether the app is an agent. */ agent: boolean | null; /** Only the person says that it is one. */ agentSaid: boolean; /** Cloudflare's hour is over, and the relay doesn't answer since. */ gone: boolean; state: "none" | "making" | "starting" | "app" | "done"; host: string | null; address: string | null; trouble: Trouble | null; late: Late | null; /** It answers, and Slack gets a little longer to find it. */ answered: boolean; /** What came from Slack so far. Null: the relay doesn't say. */ heard: Heard | null }> {
    let f = await this.read();
    const now = this.now();
    if (f?.temporary?.keep && f.temporary.until <= now) f = await this.change(f => f.temporary?.keep && f.temporary.until <= now ? { ...f, temporary: { ...f.temporary, keep: null } } : f);
    if (f?.later && f.later.until <= now) f = await this.change(f => { const { later, ...rest } = f; return later && later.until <= now ? rest : f; });
    if (!f) return { runsIn: null, quick: null, claimUntil: null, app: null, unheard: false, agent: null, agentSaid: false, gone: false, state: this.making ? "making" : "none", host: null, address: null, trouble: this.trouble, late: null, answered: false, heard: null };
    // A new address takes a while until it answers. Its name first: whoever asks for it too early may not find it for half an hour.
    if (!this.found(f)) { if (!this.naming && Date.now() - this.looked > this.lookMs) { this.looked = Date.now(); this.naming = this.named(f, this.began).catch(() => undefined).finally(() => { this.naming = null; }); } }
    else if (!f.up && Date.now() - this.looked > this.lookMs) {
      this.looked = Date.now(); const at = this.began, yes = await this.look(f);
      // Began anew meanwhile: that look says nothing about now.
      if (at === this.began) { this.since = yes ? this.since ?? this.now() : null; if (!yes && !this.dead(f) && Date.now() - this.asked > WHY_MS) this.ask(f.host); }
      if (at === this.began && this.since !== null && this.now() - this.since >= (this.o.steadyMs ?? (cloudflareBase(this.o.base) === CLOUDFLARE_API ? STEADY_MS : Number(process.env.PASEO_SLACK_STEADY_MS) || 0))) {
        // Before Slack is sent there, it has to be this very relay: anybody can say hello.
        if (await this.isMine(f)) { const { host } = f; if (at === this.began) await this.change(f => at === this.began && f.host === host ? { ...f, up: true } : f); } else this.since = null;
      }
      f = await this.read(); if (!f) return this.view();
    }
    // What came from Slack, while the app is made. Nobody waits for it.
    else if (f.up && f.setup && !this.looking && Date.now() - this.looked > LOOK_MS) { this.looked = Date.now(); this.looking = true; void this.look(f).finally(() => { this.looking = false; }); }
    if (f.unproven && f.unproven <= now && this.found(f) && !this.proving && Date.now() - this.proved > LOOK_MS) this.prove(f);
    // Nobody makes an app for a relay that may be gone in an hour, or that somebody else could take.
    const kept = !f.temporary;
    return { runsIn: kept ? { name: f.name ?? null, page: workerPage(f) } : null, quick: f.quick ? { claimed: kept, until: f.temporary?.until ?? 0, claim: !!f.temporary?.keep } : null, claimUntil: f.later?.until ?? null, app: f.setup ? f.app ?? null : null, unheard: !!f.unheard, agent: f.agent ?? null, agentSaid: !!f.agent && !!f.agentSaid, gone: !!f.unproven && this.missing !== null && Date.now() - this.missing > (this.o.goneMs ?? GONE_MS), state: !f.up || !kept ? "starting" : f.setup ? "app" : "done", host: f.host, address: f.up && f.setup && kept ? `https://${f.host}/slack/${f.setup.address}` : null, trouble: this.trouble, late: f.up || this.since !== null ? null : this.why(f), answered: f.up ? !kept : this.since !== null, heard: f.up && f.setup ? this.heard : null };
  }
  private why(f: File): Late | null {
    const long = this.now() - (f.put ?? 0) > LATE_MS;
    if (!this.found(f)) return long ? UNNAMED : null;
    if (this.late?.missing && f.found === "maybe") return { ...UNSURE, missing: true };
    return this.late && (this.late.sure || long) ? { problem: this.late.problem, fix: this.late.fix, ...(this.late.missing ? { missing: true } : {}) } : null;
  }
  private dead(f: File): boolean { return !!f.temporary && f.temporary.until <= this.now(); }
  private get lookMs(): number { return this.o.lookMs ?? LOOK_MS; }
  private asks(): Ask | null { return this.o.names ?? (cloudflareBase(this.o.base) === CLOUDFLARE_API ? REAL : null); }
  /** Beside a stand-in for Cloudflare there are no names to wait for. */
  private found(f: File): boolean { return !!f.found || f.up || !this.asks(); }
  private naming: Promise<void> | null = null; /** How often in a row the name was there. */ private seen = 0;
  /** Twice, because the servers that have it are many. */
  private async named(f: File, at: number): Promise<void> {
    const is = await find(f.host, this.now() - (f.made ?? f.put ?? 0), this.asks()!);
    if (at !== this.began) return;
    this.seen = is === "yes" || is === "try" ? this.seen + 1 : 0;
    if (this.seen > 1) await this.change(now => at === this.began && now.host === f.host ? { ...now, found: is === "yes" || "maybe" } : now);
  }
  private timer: ReturnType<typeof setTimeout> | undefined; private stopped = false;
  /** Goes on waiting for an address that was made before. */
  start(): void { this.wait(); }
  /** Also with nobody at the page. Only while an address waits for its first answer there is a timer. */
  private wait(ms = this.lookMs): void {
    clearTimeout(this.timer); if (this.stopped) return;
    this.timer = setTimeout(() => { void this.view().catch(() => undefined).then(() => { const f = this.file; if (f && !f.up && !this.dead(f)) this.wait(restMs(this.now() - (f.put ?? 0), this.lookMs)); }); }, ms);
    this.timer.unref?.();
  }
  /** Nobody waits for it: the next look has it. */
  private ask(host: string): void {
    this.asked = Date.now(); const at = this.began;
    void (this.o.why ?? whyNot)(relayFront(host, this.o.base)).then(late => { if (this.file?.host === host && at === this.began) this.late = late; }, () => undefined);
  }
  /** One relay per computer. Answers at once; `view` shows how it goes on. */
  async make(token: string, account: string | null, o: { /** Then on with the short steps. */ short?: boolean; /** The workers.dev name the person agreed to. Only the one that was just proposed counts, and only for its account. */ naming?: string | null } = {}): Promise<void> { const asked = this.trouble?.naming, naming = asked && asked.name === o.naming ? asked : null; return this.begin(async () => ({ token, account, naming, ...(o.short ? { more: { quick: true as const } } : {}) })); }
  /** The person said no to a question. */
  leave(): void { if (!this.making) this.trouble = null; }
  /** The same without a token: an account Cloudflare makes for this, which the person then keeps. They accepted its terms. */
  async makeQuick(): Promise<void> {
    return this.begin(async stop => { const t = await temporaryAccount({ base: this.o.base, signal: stop, now: this.now }); return { token: t.token, account: t.account, own: true, more: { quick: true, temporary: { until: t.until, keep: { claim: t.claim, token: t.token } } } }; });
  }
  private stopping: AbortController | null = null;
  /** The plugin stops: nothing goes on counting. */
  async stop(): Promise<void> { this.stopped = true; clearTimeout(this.timer); this.stopping?.abort(); await this.making; await this.naming; }
  private dropped = false;
  /** It is there, or is being made. */
  async begun(): Promise<boolean> { return !!this.making || !!await this.read(); }
  /** Not after all, also while it is made: what is there already is taken down, as far as this computer may. What may still be there: only the person can delete that. */
  async drop(): Promise<Pick<Placed, "account" | "script"> | null> {
    let left: Pick<Placed, "account" | "script"> | null = null;
    if (this.making) { this.dropped = true; this.leftover = null; this.stopping?.abort(); try { await this.making; } finally { this.dropped = false; } left = this.leftover; }
    const f = await this.read();
    if (f) left = f.temporary?.keep && await this.down({ token: f.temporary.keep.token, ...f }) ? null : f;
    await this.remove(null);
    return left && { account: left.account, script: left.script };
  }
  private leftover: Placed | null = null;
  /** With the token of the account that Cloudflare made for it. */
  private down(f: { token: string; account: string; script: string }, own = true): Promise<boolean> { return takeDown({ token: f.token, account: f.account, script: f.script, own, base: this.o.base }).then(() => true, () => false); }
  /** Only for the person's own page: whoever opens it can take the relay. */
  async claimLink(): Promise<string | null> { const f = await this.read(), at = f?.temporary?.keep ? { until: f.temporary.until, claim: f.temporary.keep.claim } : f?.later; return at && at.until > this.now() ? at.claim : null; }
  /** They looked: Cloudflare shows it in their account. */
  async sure(): Promise<void> { await this.change(({ later: _over, ...rest }) => rest); }
  /** Yes: Cloudflare shows it in their account. No: it is thrown away. */
  async claimed(yes: boolean): Promise<void> {
    const f = await this.read();
    if (!f?.temporary) return;
    // It may be gone by now, or go when the hour is over: the address has to answer anew, and once more after the hour.
    if (yes) { this.began++; this.since = null; this.looked = this.asked = 0; this.late = null; await this.change(({ temporary, ...rest }) => temporary ? { ...rest, up: false, put: this.now(), unproven: temporary.until, ...(temporary.keep && temporary.until > this.now() ? { later: { until: temporary.until, claim: temporary.keep.claim } } : {}) } : rest); this.wait(); return; }
    if (f.temporary.keep) await this.down({ ...f, token: f.temporary.keep.token });
    await this.remove(null);
  }
  /** What changes of the app, while it is made. */
  async setApp(app: OwnApp): Promise<void> { if (!(await this.change(f => f.setup ? { ...f, app } : f))?.setup) throw new Error("There is no relay from here."); }
  async isAgent(yes: boolean, said = false): Promise<void> { await this.change(({ agentSaid: _said, ...f }) => ({ ...f, agent: yes, ...(yes && said ? { agentSaid: true as const } : {}) })); }
  /** Not that app after all: another one can be made for the same relay. */
  async noApp(): Promise<void> { await this.change(({ app: _app, agent: _agent, agentSaid: _said, ...rest }) => rest); }
  private async begin(where: (stop: AbortSignal) => Promise<{ token: string; account: string | null; own?: boolean; naming?: Naming | null; more?: Partial<File> }>): Promise<void> {
    if (this.making) return;
    if (await this.read()) throw new Error("There is a relay already.");
    this.trouble = null; this.late = null; this.seen = 0;
    const stop = this.stopping = new AbortController(), over = () => { if (this.dropped) throw new Error("Not after all."); };
    this.making = (async () => {
      const keys = await makeKeys(), key = (await makeKeys()).sign, address = random(32), door = random(16);
      const { token, account, own, naming, more } = await where(stop.signal); this.o.at?.("account"); over();
      const placed = await place({ token, account, own, naming, base: this.o.base, env: { ADDRESS: address, DOOR: door, KEY: JSON.stringify(key), OWNER: await deviceId(publicKeys(keys)) } });
      this.o.at?.("placed");
      if (this.dropped) { if (!await this.down({ token, ...placed }, !!own)) this.leftover = placed; over(); }
      try { await this.one(() => this.save({ version: 1, ...placed, ...more, door, relayKey: publicKeys({ sign: key, box: key }).sign, up: false, setup: { address, keys }, code: CURRENT, put: this.now(), made: this.now() })); this.wait(); } catch (error) { await takeDown({ token, ...placed, own, base: this.o.base }).catch(() => undefined); throw error; }
    })().catch((error: unknown) => {
      if (!this.dropped) this.trouble = error instanceof CloudflareError ? { problem: error.message, fix: error.fix, accounts: error.accounts, naming: error.naming } : { problem: "The relay couldn't be made.", fix: "Try again.", accounts: [], naming: null };
    }).finally(() => { this.making = null; });
  }
  /** This plugin's version in the place of the one that is there. */
  async renew(token: string): Promise<void> {
    const f = await this.read();
    if (!f || this.making) throw new Error("There is no relay from here.");
    if (this.renewing) throw new Error("It is being updated already.");
    this.renewing = true;
    try { await renew({ token, account: f.account, script: f.script, base: this.o.base }); const name = await accountName({ token, account: f.account, base: this.o.base }); await this.change(now => ({ ...now, ...(name ? { name } : {}), code: CURRENT, put: this.now(), ...(now.setup ? {} : { unsaid: true as const }) })); } finally { this.renewing = false; }
  }
  /** Whether this plugin has a newer relay than the one that is there. `running`: the version it says it is, "" when it has none to say; null when it wasn't asked. settling: the newer one is there, and Cloudflare hasn't switched to it yet. */
  async newer(running: string | null): Promise<"old" | "settling" | null> {
    const f = await this.read();
    if (!f) return null;
    if (running !== null && !isOlder(running)) { if (f.code !== running || f.unsaid) await this.change(({ unsaid: _said, ...rest }) => ({ ...rest, code: running })); return null; }
    // Not asked: what was put there counts, but after an update only the relay's own word.
    if (running === null && !f.unsaid) return isOlder(f.code ?? "") ? "old" : null;
    return f.code === CURRENT && this.now() - (f.put ?? 0) < SETTLE_MS ? "settling" : "old";
  }
  /** True once for each version that is newer than the one there. */
  async tell(): Promise<boolean> { const f = await this.read(); if (!f || f.told === CURRENT || await this.newer(null) !== "old") return false; await this.change(f => ({ ...f, told: CURRENT })); return true; }
  async idle(): Promise<void> { await this.making; }
  /** What asks Slack who somebody is. Null: the app was made by hand. */
  async client(): Promise<{ app: string; id: string; secret: string } | null> { return (await this.read())?.client ?? null; }
  /** Something came from Slack. */
  async heardOne(): Promise<void> { if ((await this.read())?.unheard) await this.change(({ unheard: _was, ...rest }) => rest); }
  /** The owner has joined. `unheard`: without a code, so nothing from Slack has shown yet that it arrives. */
  async done(unheard = false): Promise<void> { await this.change(f => { if (!f.setup) return f; const { app, ...rest } = f; return { ...rest, up: true, setup: null, ...(unheard ? { unheard: true as const } : {}), ...(app?.allowed ? { client: { app: app.id, id: app.client, secret: app.clientSecret } } : {}) }; }); }
  /** Null: only forgotten here. */
  async remove(token: string | null): Promise<void> {
    const f = await this.read();
    if (f && token) await takeDown({ token, account: f.account, script: f.script, base: this.o.base });
    // Counted when it is gone, not before: a look could begin in between.
    await this.one(async () => { await rm(this.path, { force: true }); this.file = null; this.began++; });
    clearTimeout(this.timer); this.missing = null; this.trouble = null; this.looked = this.asked = this.seen = 0; this.late = null; this.since = null; this.heard = null;
  }

  /** After the hour: one answer, and it was really kept. */
  private prove(f: File): void {
    this.proving = true; this.proved = Date.now(); const at = this.began;
    // Began anew meanwhile, maybe with another relay: that look says nothing about it.
    void this.look(f).then(async yes => { if (at !== this.began) return; this.missing = yes ? null : this.missing ?? Date.now(); if (yes) await this.change(({ unproven: _over, ...rest }) => rest); }).catch(() => undefined).finally(() => { this.proving = false; });
  }
  private proving = false; private proved = 0; /** Since when it hasn't answered after the hour. */ private missing: number | null = null; /** Counts how often the waiting began. */ private began = 0;
  private async look(f: File): Promise<boolean> {
    const h = await this.hello(`wss://${f.host}/paseo/${f.door}`), at = (n: unknown) => typeof n === "number" && Number.isFinite(n) ? n : undefined;
    if (h) this.heard = h.heard ? { asked: at(h.heard.asked), message: at(h.heard.message), code: at(h.heard.code) } : null;
    return !!h;
  }
  /** Whether the relay at the address has the key it was made with. This computer is its owner's, so it is let in to ask to join. */
  private isMine(f: File): Promise<boolean> {
    const keys = f.setup?.keys;
    if (!keys) return Promise.resolve(false);
    return new Promise(resolve => {
      let s: SocketLike, words: Parameters<typeof proof>[1] | null = null;
      const nonce = random(32), end = (yes: boolean) => { clearTimeout(timer); resolve(yes); try { s.close(1000); } catch { /* closed */ } }, timer = setTimeout(() => end(false), HELLO_MS);
      try { s = (this.o.open ?? (u => new WebSocket(u) as unknown as SocketLike))(`wss://${f.host}/paseo/${f.door}`); } catch { clearTimeout(timer); resolve(false); return; }
      const read = async (m: FromRelay) => {
        if (m.t === "hello" && !words && typeof m.nonce === "string" && m.nonce.length >= 32) {
          const device = await deviceId(publicKeys(keys)); let half = ""; while (!isHalf(half)) half = Array.from({ length: 4 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
          words = { relayKey: f.relayKey, device, relayNonce: m.nonce, deviceNonce: nonce };
          s.send(JSON.stringify({ t: "hello", v: PROTOCOL, nonce, device, proof: await sign(keys.sign, proof("computer", words)), join: { door: f.door, keys: publicKeys(keys), name: "This computer", half } } satisfies FromPaseo));
        } else if (m.t === "ready" && words) end(await verify(f.relayKey, proof("relay", words), m.proof)); else end(false);
      };
      s.addEventListener("message", ev => { void (async () => read(JSON.parse(String(ev.data)) as FromRelay))().catch(() => end(false)); });
      s.addEventListener("close", () => end(false)); s.addEventListener("error", () => end(false));
    });
  }
  private hello(url: string): Promise<{ heard?: Heard } | null> {
    return new Promise(resolve => {
      let s: SocketLike;
      const end = (said: { heard?: Heard } | null) => { clearTimeout(timer); resolve(said); try { s.close(1000); } catch { /* closed */ } };
      const timer = setTimeout(() => end(null), HELLO_MS);
      try { s = (this.o.open ?? (u => new WebSocket(u) as unknown as SocketLike))(url); } catch { clearTimeout(timer); resolve(null); return; }
      s.addEventListener("message", ev => { try { const said = JSON.parse(String(ev.data)) as { t?: unknown; heard?: Heard }; end(said.t === "hello" ? said : null); } catch { end(null); } });
      s.addEventListener("close", () => end(null)); s.addEventListener("error", () => end(null));
    });
  }
}
