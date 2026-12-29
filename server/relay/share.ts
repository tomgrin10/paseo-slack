import { rm } from "node:fs/promises";
import { join } from "node:path";
import { readJson, writeFileAtomic } from "../files-atomic.ts";
import type { SocketLike } from "../slack-socket.ts";
import { deviceId, makeKeys, publicKeys, random, type Heard, type Keys } from "../../shared/relay/protocol.ts";
import { CLOUDFLARE_API, CloudflareError, cloudflareBase, CURRENT, isOlder, place, relayFront, renew, takeDown, type Account, type Placed } from "./cloudflare-api.ts";
import { whyNot } from "./reach.ts";

/**
 * The owner's side of setting a team's app up: the relay first, because the Slack app needs its address, then the app. The
 * address Slack posts to and this computer's keys are here only until the owner has joined; then the link has the keys, and
 * nobody needs the address any more.
 */
type File = Placed & { version: 1; door: string; relayKey: string; /** It answered. */ up: boolean; /** Until the owner has joined. */ setup: { address: string; keys: Keys } | null; /** The version that was put there, and when. */ code?: string; put?: number; /** Updated, and the relay itself hasn't said the new version yet. */ unsaid?: true; /** The owner was told in Slack that this one is newer. */ told?: string };
export type Trouble = { problem: string; fix: string; accounts: Account[] };
const LOOK_MS = 3_000, HELLO_MS = 8_000;
/** A new address took one to two minutes at the real Cloudflare. After this it is late, and the reason is asked for this often. */
/** It answers here first and at Slack a little later, and Slack looks only once, when the app is made. So it has to answer this long. */
const STEADY_MS = 60_000;
const LATE_MS = 4 * 60_000, WHY_MS = 30_000;
/** Cloudflare may let the old version go on for five minutes. */
const SETTLE_MS = 10 * 60_000;

export class Share {
  private readonly o: { directory: string; base?: string; open?: (url: string) => SocketLike; now?: () => number; /** Why the address doesn't answer. */ why?: typeof whyNot; /** How long it answers before Slack is sent there. */ steadyMs?: number; at?: (step: string) => void };
  private readonly path: string;
  private file: File | null | undefined;
  private making: Promise<void> | null = null;
  private trouble: Trouble | null = null;
  private looked = 0; /** Since when it answers, without a miss. */ private since: number | null = null; private heard: Heard | null = null; private looking = false; private asked = 0; private late: { problem: string; fix: string } | null = null; private renewing = false;
  private readonly now: () => number;
  constructor(o: Share["o"]) { this.o = o; this.now = o.now ?? Date.now; this.path = join(o.directory, "relay-place.json"); }

  private async read(): Promise<File | null> { return this.file === undefined ? this.file = await readJson<File>(this.path) : this.file; }
  private async save(f: File): Promise<void> { await writeFileAtomic(this.path, JSON.stringify(f)); this.file = f; }
  async there(): Promise<{ host: string; account: string; script: string; url: string; door: string; relayKey: string; keys: Keys | null } | null> {
    const f = await this.read();
    return f && { host: f.host, account: f.account, script: f.script, url: `wss://${f.host}/paseo/${f.door}`, door: f.door, relayKey: f.relayKey, keys: f.setup?.keys ?? null };
  }
  /** `address`: where Slack posts to, while the app still has to be made. */
  async view(): Promise<{ state: "none" | "making" | "starting" | "app" | "done"; host: string | null; address: string | null; trouble: Trouble | null; late: { problem: string; fix: string } | null; /** It answers, and Slack gets a little longer to find it. */ answered: boolean; /** What came from Slack so far. Null: the relay doesn't say. */ heard: Heard | null }> {
    let f = await this.read();
    if (!f) return { state: this.making ? "making" : "none", host: null, address: null, trouble: this.trouble, late: null, answered: false, heard: null };
    // A new address takes a while until it answers. Looked at only while somebody looks here.
    if (!f.up && Date.now() - this.looked > LOOK_MS) { this.looked = Date.now(); const yes = await this.look(f); this.since = yes ? this.since ?? this.now() : null;
      if (this.since !== null && this.now() - this.since >= (this.o.steadyMs ?? (cloudflareBase(this.o.base) === CLOUDFLARE_API ? STEADY_MS : Number(process.env.PASEO_SLACK_STEADY_MS) || 0))) await this.save(f = { ...f, up: true }); }
    // What came from Slack, while the app is made. Nobody waits for it.
    else if (f.up && f.setup && !this.looking && Date.now() - this.looked > LOOK_MS) { this.looked = Date.now(); this.looking = true; void this.look(f).finally(() => { this.looking = false; }); }
    if (!f.up && this.since === null && this.now() - (f.put ?? 0) > LATE_MS && Date.now() - this.asked > WHY_MS) this.ask(f.host);
    return { state: !f.up ? "starting" : f.setup ? "app" : "done", host: f.host, address: f.up && f.setup ? `https://${f.host}/slack/${f.setup.address}` : null, trouble: this.trouble, late: f.up || this.since !== null ? null : this.late, answered: !f.up && this.since !== null, heard: f.up && f.setup ? this.heard : null };
  }
  /** Nobody waits for it: the next look has it. */
  private ask(host: string): void {
    this.asked = Date.now();
    void (this.o.why ?? whyNot)(relayFront(host, this.o.base)).then(late => { if (this.file?.host === host) this.late = late; }, () => undefined);
  }
  /** One relay per computer. Answers at once; `view` shows how it goes on. */
  async make(token: string, account: string | null): Promise<void> {
    if (this.making) return;
    if (await this.read()) throw new Error("There is a relay already.");
    this.trouble = null;
    this.making = (async () => {
      const keys = await makeKeys(), key = (await makeKeys()).sign, address = random(32), door = random(16);
      const placed = await place({ token, account, base: this.o.base, env: { ADDRESS: address, DOOR: door, KEY: JSON.stringify(key), OWNER: await deviceId(publicKeys(keys)) } });
      this.o.at?.("placed");
      try { await this.save({ version: 1, ...placed, door, relayKey: publicKeys({ sign: key, box: key }).sign, up: false, setup: { address, keys }, code: CURRENT, put: this.now() }); } catch (error) { await takeDown({ token, ...placed, base: this.o.base }).catch(() => undefined); throw error; }
    })().catch((error: unknown) => {
      this.trouble = error instanceof CloudflareError ? { problem: error.message, fix: error.fix, accounts: error.accounts } : { problem: "The relay couldn't be made.", fix: "Try again.", accounts: [] };
    }).finally(() => { this.making = null; });
  }
  /** This plugin's version in the place of the one that is there. */
  async renew(token: string): Promise<void> {
    const f = await this.read();
    if (!f || this.making) throw new Error("There is no relay from here.");
    if (this.renewing) throw new Error("It is being updated already.");
    this.renewing = true;
    try { await renew({ token, account: f.account, script: f.script, base: this.o.base }); const now = await this.read(); if (now) await this.save({ ...now, code: CURRENT, put: this.now(), ...(now.setup ? {} : { unsaid: true as const }) }); } finally { this.renewing = false; }
  }
  /** Whether this plugin has a newer relay than the one that is there. `running`: the version it says it is, "" when it has none to say; null when it wasn't asked. settling: the newer one is there, and Cloudflare hasn't switched to it yet. */
  async newer(running: string | null): Promise<"old" | "settling" | null> {
    const f = await this.read();
    if (!f) return null;
    if (running !== null && !isOlder(running)) { if (f.code !== running || f.unsaid) { const { unsaid: _said, ...rest } = f; await this.save({ ...rest, code: running }); } return null; }
    // Not asked: what was put there counts, but after an update only the relay's own word.
    if (running === null && !f.unsaid) return isOlder(f.code ?? "") ? "old" : null;
    return f.code === CURRENT && this.now() - (f.put ?? 0) < SETTLE_MS ? "settling" : "old";
  }
  /** True once for each version that is newer than the one there. */
  async tell(): Promise<boolean> { const f = await this.read(); if (!f || f.told === CURRENT || await this.newer(null) !== "old") return false; await this.save({ ...f, told: CURRENT }); return true; }
  async idle(): Promise<void> { await this.making; }
  /** The owner has joined. */
  async done(): Promise<void> { const f = await this.read(); if (f?.setup) await this.save({ ...f, up: true, setup: null }); }
  /** Null: only forgotten here. */
  async remove(token: string | null): Promise<void> {
    const f = await this.read();
    if (f && token) await takeDown({ token, account: f.account, script: f.script, base: this.o.base });
    await rm(this.path, { force: true });
    this.file = null; this.trouble = null; this.looked = this.asked = 0; this.late = null; this.since = null; this.heard = null;
  }

  private async look(f: File): Promise<boolean> {
    const h = await this.hello(`wss://${f.host}/paseo/${f.door}`), at = (n: unknown) => typeof n === "number" && Number.isFinite(n) ? n : undefined;
    if (h) this.heard = h.heard ? { asked: at(h.heard.asked), message: at(h.heard.message), code: at(h.heard.code) } : null;
    return !!h;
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
