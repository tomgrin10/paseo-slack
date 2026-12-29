import { rm } from "node:fs/promises";
import { join } from "node:path";
import { readJson, writeFileAtomic } from "../files-atomic.ts";
import type { SocketLike } from "../slack-socket.ts";
import { deviceId, makeKeys, publicKeys, random, type Keys } from "../../shared/relay/protocol.ts";
import { CloudflareError, CURRENT, isOlder, place, renew, takeDown, type Account, type Placed } from "./cloudflare-api.ts";

/**
 * The owner's side of setting a team's app up: the relay first, because the Slack app needs its address, then the app. The
 * address Slack posts to and this computer's keys are here only until the owner has joined; then the link has the keys, and
 * nobody needs the address any more.
 */
type File = Placed & { version: 1; door: string; relayKey: string; /** It answered. */ up: boolean; /** Until the owner has joined. */ setup: { address: string; keys: Keys } | null; /** The version that was put there, and when. */ code?: string; put?: number; /** Updated, and the relay itself hasn't said the new version yet. */ unsaid?: true; /** The owner was told in Slack that this one is newer. */ told?: string };
export type Trouble = { problem: string; fix: string; accounts: Account[] };
const LOOK_MS = 3_000, HELLO_MS = 8_000;
/** Cloudflare may let the old version go on for five minutes. */
const SETTLE_MS = 10 * 60_000;

export class Share {
  private readonly o: { directory: string; base?: string; open?: (url: string) => SocketLike; now?: () => number; at?: (step: string) => void };
  private readonly path: string;
  private file: File | null | undefined;
  private making: Promise<void> | null = null;
  private trouble: Trouble | null = null;
  private looked = 0; private renewing = false;
  private readonly now: () => number;
  constructor(o: Share["o"]) { this.o = o; this.now = o.now ?? Date.now; this.path = join(o.directory, "relay-place.json"); }

  private async read(): Promise<File | null> { return this.file === undefined ? this.file = await readJson<File>(this.path) : this.file; }
  private async save(f: File): Promise<void> { await writeFileAtomic(this.path, JSON.stringify(f)); this.file = f; }
  async there(): Promise<{ host: string; account: string; script: string; url: string; door: string; relayKey: string; keys: Keys | null } | null> {
    const f = await this.read();
    return f && { host: f.host, account: f.account, script: f.script, url: `wss://${f.host}/paseo/${f.door}`, door: f.door, relayKey: f.relayKey, keys: f.setup?.keys ?? null };
  }
  /** `address`: where Slack posts to, while the app still has to be made. */
  async view(): Promise<{ state: "none" | "making" | "starting" | "app" | "done"; host: string | null; address: string | null; trouble: Trouble | null }> {
    let f = await this.read();
    if (!f) return { state: this.making ? "making" : "none", host: null, address: null, trouble: this.trouble };
    // A new address takes a while until it answers. Looked at only while somebody looks here.
    if (!f.up && Date.now() - this.looked > LOOK_MS) { this.looked = Date.now(); if (await this.answers(`wss://${f.host}/paseo/${f.door}`)) await this.save(f = { ...f, up: true }); }
    return { state: !f.up ? "starting" : f.setup ? "app" : "done", host: f.host, address: f.up && f.setup ? `https://${f.host}/slack/${f.setup.address}` : null, trouble: this.trouble };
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
    this.file = null; this.trouble = null; this.looked = 0;
  }

  private answers(url: string): Promise<boolean> {
    return new Promise(resolve => {
      let s: SocketLike;
      const end = (yes: boolean) => { clearTimeout(timer); resolve(yes); try { s.close(1000); } catch { /* closed */ } };
      const timer = setTimeout(() => end(false), HELLO_MS);
      try { s = (this.o.open ?? (u => new WebSocket(u) as unknown as SocketLike))(url); } catch { clearTimeout(timer); resolve(false); return; }
      s.addEventListener("message", ev => { let hello = false; try { hello = (JSON.parse(String(ev.data)) as { t?: unknown }).t === "hello"; } catch { /* no relay */ } end(hello); });
      s.addEventListener("close", () => end(false)); s.addEventListener("error", () => end(false));
    });
  }
}
