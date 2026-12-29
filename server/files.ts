import { createHash, randomUUID } from "node:crypto";
import { copyFile, link, mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { readJson, writeFileAtomic } from "./files-atomic.ts";
import { sleep } from "./backoff.ts";
import { redactAll, SlackError, worthRetry } from "./slack-api.ts";
import type { ChatDelivery, FileSource, Refusal } from "../shared/contract.ts";

/**
 * The files of delivered messages. A taker gets an id, never Slack's address or a key; `get` downloads it with the bot
 * token, only from Slack's own file host, and answers with a path on this computer. A copy is deleted a day after it was
 * fetched, when the next one is asked for.
 */
type Known = { person: string; at: number; url: string; bytes: number; type: string; /** A smaller copy Slack made of the same picture. */ small?: string };
export type FileAnswer = { state: "ready" | "loading" | "refused"; path: string | null; bytes: number; type: string; refused?: Refusal };
const KEPT = 2000, KEEP_MS = 24 * 60 * 60_000, ANSWER_WITHIN_MS = 20_000, HOPS = 3, NAMED_WITHIN_MS = 3 * 60_000;

const DRAWN_MAX = 6 * 1024 * 1024;
/** What a picture is, by its first bytes: only kinds every app draws, and nothing that can hold a script. */
const kindOf = (b: Buffer): string | null => b.subarray(0, 4).toString("hex") === "89504e47" ? "image/png" : b.subarray(0, 3).toString("hex") === "ffd8ff" ? "image/jpeg" : /^GIF8/.test(b.subarray(0, 4).toString("latin1")) ? "image/gif" : b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" ? "image/webp" : null;

/** A file's own id, from its address: `https://files.slack.com/files-pri/T0ACME-F0PLAN/plan.png`. */
export const fileIdIn = (url: string): string | null => /^https:\/\/files\.slack\.com\/files-pri\/[TE][A-Z0-9]+-(F[A-Z0-9]+)\//.exec(url)?.[1] ?? null;

class Refused extends Error { readonly code: string; readonly retry: boolean; constructor(code: string, words: string, retry = false) { super(words); this.code = code; this.retry = retry; } }

export class Files {
  private readonly directory: string;
  private readonly index: string;
  private readonly token: () => Promise<string | null>;
  private readonly base: string;
  private known: Record<string, Known> | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private readonly loading = new Map<string, Promise<FileAnswer>>();
  private readonly relay: () => Promise<((file: string) => Promise<Uint8Array>) | null>;
  /** `relay`: how a file comes while the app is behind one. The key is there, not here. */
  constructor(o: { directory: string; token: () => Promise<string | null>; base: string; relay?: () => Promise<((file: string) => Promise<Uint8Array>) | null> }) {
    this.relay = o.relay ?? (async () => null);
    this.directory = join(o.directory, "files"); this.index = join(o.directory, "files.json"); this.token = o.token; this.base = o.base;
  }

  /** The delivery with ids in place of Slack's addresses. */
  async hide(d: ChatDelivery): Promise<ChatDelivery> {
    if (d.kind !== "message" || (!d.pictures.length && !d.clip)) return d;
    const found: Record<string, Known> = {};
    const idOf = (s: FileSource) => createHash("sha256").update(`${d.person.id} ${s.at}`).digest("hex").slice(0, 32);
    const ids = (sources: FileSource[], bytes: number, type: string) => {
      const small = sources.findLast(s => s.smaller);
      return sources.map(s => { const id = idOf(s); found[id] = { person: d.person.id, at: Date.now(), url: s.at, bytes, type, ...(small && small !== s ? { small: idOf(small) } : {}) }; return { ...s, at: id }; });
    };
    const out = { ...d, pictures: d.pictures.map(p => ({ ...p, sources: ids(p.sources, p.bytes, p.type) })), clip: d.clip && { ...d.clip, sources: ids(d.clip.sources, d.clip.bytes, d.clip.type) } };
    const run = this.lock.then(async () => {
      const all = Object.entries({ ...await this.load(), ...found }).sort((a, b) => a[1].at - b[1].at).slice(-KEPT);
      const next = Object.fromEntries(all);
      await writeFileAtomic(this.index, JSON.stringify(next));
      this.known = next;
    });
    this.lock = run.catch(() => undefined);
    await run;
    return out;
  }

  /** Ready, still loading (ask again), or refused with why. */
  async get(id: string, max: number): Promise<FileAnswer> {
    const f = (await this.load())[id];
    if (!f) return { state: "refused", path: null, bytes: 0, type: "", refused: { code: "unknown_file", words: "That file isn't one of a delivered message.", retry: false } };
    const run = this.loading.get(id) ?? this.fetch(id, f, max).finally(() => this.loading.delete(id));
    this.loading.set(id, run);
    return Promise.race([run, sleep(ANSWER_WITHIN_MS).then((): FileAnswer => ({ state: "loading", path: null, bytes: f.bytes, type: f.type }))]);
  }

  /** The same, on this computer once it returns, under a name that ends as its kind does: programs go by that. */
  async named(id: string, max: number, name: string, type: string): Promise<{ path: string } | { why: string }> {
    let f = await this.get(id, max);
    for (const end = Date.now() + NAMED_WITHIN_MS; f.state === "loading" && Date.now() < end;) f = await this.get(id, max);
    if (f.state !== "ready" || !f.path) return { why: f.refused?.words ?? "It took too long to load." };
    const ending = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? /^(?:image|audio|video)\/([a-z0-9]{1,5})\b/.exec(type)?.[1];
    if (!ending) return { path: f.path };
    const path = `${f.path}.${ending}`;
    try { await link(f.path, path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") await copyFile(f.path, path); }
    return { path };
  }

  /** A picture to draw in the chat: Slack's smaller copy where there is one. Loaded again when it was deleted here meanwhile. */
  async picture(id: string): Promise<{ uri: string | null; why: string | null }> {
    const known = await this.load(), f = await this.get(known[id]?.small ?? id, DRAWN_MAX);
    if (f.state !== "ready" || !f.path) return { uri: null, why: f.refused?.words ?? "It is still loading." };
    const bytes = await readFile(f.path), type = kindOf(bytes);
    return type ? { uri: `data:${type};base64,${bytes.toString("base64")}`, why: null } : { uri: null, why: "This kind of picture can't be shown here." };
  }

  private async fetch(id: string, f: Known, max: number): Promise<FileAnswer> {
    const folder = join(this.directory, f.person), path = join(folder, id);
    await this.sweep();
    const there = await stat(path).catch(() => null);
    if (there) return { state: "ready", path, bytes: there.size, type: f.type };
    const temporary = `${path}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const bytes = await this.download(f, max, temporary);
      await rename(temporary, path);
      return { state: "ready", path, bytes, type: f.type };
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      const r = error instanceof Refused ? error : new Refused("failed", redactAll(String((error as Error)?.message ?? error), [await this.token(), f.url]).slice(0, 200), true);
      return { state: "refused", path: null, bytes: 0, type: f.type, refused: { code: r.code, words: r.message, retry: r.retry } };
    }
  }

  private async download(f: Known, max: number, to: string): Promise<number> {
    const tooLarge = () => new Refused("too_large", `The file is larger than ${Math.round(max / 1024 / 1024)} MB.`);
    if (f.bytes > max) throw tooLarge();
    const relay = await this.relay();
    if (relay) return this.byRelay(relay, f, max, to);
    const token = await this.token();
    if (!token) throw new Refused("off", "Slack isn't connected.");
    const own = new URL(this.base), local = ["127.0.0.1", "localhost", "[::1]"].includes(own.hostname);
    // The key goes only to Slack's file host over HTTPS, or to a test's stand-in on this computer. Each hop is checked before it is asked.
    const slacks = (u: URL) => u.protocol === "https:" ? u.host === "files.slack.com" : local && u.protocol === "http:" && u.host === own.host;
    const stop = (AbortSignal as unknown as { timeout(ms: number): AbortSignal }).timeout(120_000);
    let at = new URL(f.url), res: Response;
    for (let hop = 0; ; hop++) {
      if (!slacks(at)) throw at.protocol === "https:" && /(^|\.)slack\.com$/.test(at.hostname) ? new Refused("missing_scope", "The app may not read files. Add files:read, then reinstall it.") : new Refused("not_slack", "It isn't a file in Slack.");
      res = await fetch(at, { headers: { authorization: `Bearer ${token}` }, redirect: "manual", signal: stop });
      const next = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!next) break;
      await res.body?.cancel();
      if (hop >= HOPS) throw new Refused("redirects", "Slack sent the file on too often.");
      at = new URL(next, at);
    }
    // Slack answers with its sign-in page, not the file, when the app may not have it.
    if (res.status === 401 || res.status === 403 || (res.headers.get("content-type") ?? "").startsWith("text/html")) { await res.body?.cancel(); throw new Refused("no_access", "Slack doesn't let the app open that file."); }
    if (!res.ok || !res.body) { await res.body?.cancel(); throw new Refused("http", `Slack didn't send the file (HTTP ${res.status}).`, res.status >= 500 || res.status === 429); }
    const file = await open(to, "wx", 0o600);
    try {
      let total = 0;
      for await (const piece of res.body as unknown as AsyncIterable<Uint8Array>) { total += piece.length; if (total > max) throw tooLarge(); await file.writeFile(piece); }
      return total;
    } finally { await file.close(); }
  }

  private async byRelay(ask: (file: string) => Promise<Uint8Array>, f: Known, max: number, to: string): Promise<number> {
    const id = fileIdIn(f.url);
    if (!id) throw new Refused("not_slack", "It isn't a file in Slack.");
    let bytes: Uint8Array;
    try { bytes = await ask(id); } catch (error) {
      if (error instanceof SlackError && error.code === "file_too_big") throw new Refused("too_large", "The file is too large for your team's relay.");
      if (error instanceof SlackError && error.code === "file_not_found") throw new Refused("no_access", "Your team's relay doesn't have that file any more.");
      if (error instanceof SlackError && error.code === "not_their_file") throw new Refused("not_theirs", `${/^(audio|video)\//.test(f.type) ? "A recording" : /^image\//.test(f.type) ? "A picture" : "A file"} that somebody else sent isn't passed on.`);
      throw new Refused("relay", "Your team's relay didn't send the file.", worthRetry(error));
    }
    if (bytes.length > max) throw new Refused("too_large", `The file is larger than ${Math.round(max / 1024 / 1024)} MB.`);
    const file = await open(to, "wx", 0o600);
    try { await file.writeFile(bytes); return bytes.length; } finally { await file.close(); }
  }

  private async sweep(): Promise<void> {
    for (const person of await readdir(this.directory).catch(() => [] as string[])) for (const name of await readdir(join(this.directory, person)).catch(() => [] as string[])) {
      const path = join(this.directory, person, name), s = await stat(path).catch(() => null);
      if (s && Date.now() - s.mtimeMs > KEEP_MS) await rm(path, { force: true }).catch(() => undefined);
    }
  }
  async forget(): Promise<void> { await rm(this.directory, { recursive: true, force: true }); await rm(this.index, { force: true }); this.known = null; }
  private async load(): Promise<Record<string, Known>> {
    if (this.known) return this.known;
    const kept = await readJson<Record<string, Known>>(this.index);
    return this.known ??= kept ?? {};
  }
}
