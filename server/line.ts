import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { lstat, readFile, realpath, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { readIfThere, readJson, writeFileAtomic } from "./files-atomic.ts";
import { redactAll, SlackError, slackApi, SLACK_API, type SlackApi, type SlackAuth } from "./slack-api.ts";
import { CODE_ALPHABET, CODE_LENGTH, type Known } from "./events.ts";
import { APP_ID, APP_TOKEN_SHAPE, BOT_SCOPES, BOT_TOKEN_SHAPE, MEMBER_ID, SLACK_APP_TOKEN, SLACK_BOT_TOKEN, TEAM_ID } from "../shared/slack.ts";
import { cleanName, explainSlackError, readToken } from "../shared/slack-setup/index.mjs";
import type { PasteAnswer } from "../shared/setup.ts";

/**
 * The app's keys and its people. Only this module reads the two token files (0600); they are never returned, logged or
 * put in a report. Everything about a person sits under that person's id, though there is one person today, so that
 * sharing the app needs no other file.
 */
export type PluginTarget = { kind: "plugin"; plugin: string };
/** `label`: its title when it was chosen. */
export type Target = PluginTarget | { kind: "agent"; agent: string; label: string };
export type Person = { id: string; user: string; team: string; name: string | null; /** Whose app it is. */ owner: boolean; pairedAt: number; /** Who gets the messages, and the message menu; null: nobody chosen. */ chat: Target | null; menu: PluginTarget | null;
  /** On somebody else's app: what comes from there counts as theirs for the plugin that is chosen now (`unproven` in shared/contract.ts). Only a person says so, in Settings. */ counts?: true };
type LineFile = {
  version: 1; app: string | null; team: { id: string; name: string } | null; bot: string | null; scopes: string[];
  name: string | null; people: Record<string, Person>; dropped: number;
  code: { hash: string; expiresAt: number; tries: Record<string, number>; last: string | null } | null;
  used: { hash: string; at: number } | null;
  /** The app is a team's, behind a relay (server/relay): there are no keys of it here, and a person is one who said so there. */ relay?: true; /** The workspace's address, for links to its messages. */ home?: string | null;
};
const EMPTY: LineFile = { version: 1, app: null, team: null, bot: null, scopes: [], name: null, people: {}, dropped: 0, code: null, used: null };
export const CODE_TTL_MS = 10 * 60_000, CODE_TRIES = 5;
const USED_KEPT_MS = 60 * 60_000;
const APP_TOKEN_FILE = "app-token", BOT_TOKEN_FILE = "bot-token";
export const TOKEN_FILES = [APP_TOKEN_FILE, BOT_TOKEN_FILE] as const;
/** Slack's trouble, not the token's: worth pasting again. */
const SLACK_ITSELF = new Set(["network", "ratelimited", "rate_limited", "internal_error", "fatal_error", "service_unavailable", "request_timeout"]);
export const personId = (team: string, user: string) => `${team}-${user}`;
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export type LineOptions = { directory: string; secrets: string; base?: string; now?: () => number;
  /** Before a pair of keys is kept: whether this app may connect here. Words when it may not. */
  allowed: (app: string) => Promise<{ problem: string; fix: string } | null>;
  /** What stands in for Slack's Web API while the app is behind a relay. */
  relayed?: () => SlackApi };

/** The Web API's address. Only a test's own machine can stand in for Slack. */
export function apiBase(env = process.env.PASEO_SLACK_API): string {
  if (!env) return SLACK_API;
  try { return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(env).hostname) ? env.replace(/\/$/, "") : SLACK_API; } catch { return SLACK_API; }
}

export class Line {
  private readonly o: LineOptions;
  private readonly now: () => number;
  readonly base: string;
  private file: LineFile | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** Keys Slack accepted, waiting for their pair. Memory only. */
  private pasted: { app?: { token: string; appId: string }; bot?: { token: string; auth: SlackAuth } } = {};
  private disconnects = 0;
  private refused: string | null = null;
  /** What Slack last said about the app itself, also through a relay: it is there, or it is gone. Null: nothing yet. */
  private there: boolean | null = null;
  /** The code itself: the file keeps only its hash, so a restart needs a new one. */
  private shown: string | null = null;
  constructor(o: LineOptions) { this.o = o; this.now = o.now ?? Date.now; this.base = o.base ?? apiBase(); }

  /** Whether the app is still there at Slack. Null: nobody knows. */
  atSlack(): boolean | null { return this.there; }
  /** The calls that Slack itself answers, each one heard. */
  private heard(api: SlackApi): SlackApi {
    const h = <A extends unknown[], T>(call: (...a: A) => Promise<T>) => async (...a: A): Promise<T> => {
      try { const done = await call(...a); this.there = true; return done; } catch (error) {
        if (error instanceof SlackError) { if (error.gone) this.there = false; else if (error.code === "not_enabled") this.there = true; }
        throw error;
      }
    };
    return { ...api, authTest: h(api.authTest), postMessage: h(api.postMessage), update: h(api.update), publishHome: h(api.publishHome), openView: h(api.openView), updateView: h(api.updateView) };
  }
  api(token: string): SlackApi { return slackApi({ token, base: this.base }); }
  private async kept(name: string, shape: RegExp): Promise<string | null> {
    const t = (await readIfThere(join(this.o.directory, name)))?.trim() ?? "";
    return shape.test(t) ? t : null;
  }
  appToken(): Promise<string | null> { return this.kept(APP_TOKEN_FILE, APP_TOKEN_SHAPE); }
  botToken(): Promise<string | null> { return this.kept(BOT_TOKEN_FILE, BOT_TOKEN_SHAPE); }
  async connected(): Promise<boolean> { const l = await this.read(); return l.relay ? !!Object.keys(l.people).length : !!l.team && !!await this.appToken() && !!await this.botToken(); }

  /** `fn` with the bot token's API, or null when not connected. Errors come back with both keys cut out. */
  async withApi<T>(fn: (api: SlackApi) => Promise<T>): Promise<T | null> {
    if ((await this.read()).relay) return this.o.relayed ? fn(this.heard(this.o.relayed())) : null;
    const bot = await this.botToken();
    if (!bot) return null;
    try { const done = await fn(this.heard(this.api(bot))); return done; } catch (error) {
      if (error instanceof SlackError && error.unauthorized && error.code !== "missing_scope" && bot === await this.botToken()) this.refused = error.code;
      if (error instanceof Error) { const cut = [bot, await this.appToken()]; error.message = redactAll(error.message, cut); if (error.stack) error.stack = redactAll(error.stack, cut); }
      throw error;
    }
  }
  /** Every text on its way out: neither key ever goes. */
  async clean(text: string): Promise<string> { return redactAll(text, [await this.appToken(), await this.botToken()]); }

  async known(): Promise<Known | null> {
    const l = await this.read();
    return l.app && l.team && (l.bot || l.relay) ? { app: l.app, team: l.team.id, bot: l.bot ?? "", people: new Map(Object.values(l.people).map(p => [p.user, p.id])),
      isCode: t => [l.code?.hash, l.used?.hash].some(h => !!h && same(sha(t), h)) } : null;
  }
  async people(): Promise<Person[]> { return Object.values((await this.read()).people); }
  async person(id?: string): Promise<Person | null> { const all = await this.people(); return id === undefined ? all[0] ?? null : all.find(p => p.id === id) ?? null; }
  async info(): Promise<Pick<LineFile, "app" | "team" | "bot" | "scopes" | "name" | "dropped"> & { relay: boolean; home: string | null }> { const { app, team, bot, scopes, name, dropped, relay, home } = await this.read(); return { app, team, bot, scopes, name, dropped, relay: !!relay, home: home ?? null }; }
  /**
   * The app of a team, as its line names it, and whose this computer is there: null while nobody said so. The same app's
   * choices stay. Returns who isn't here any more.
   */
  async useTeam(t: { app: string; team: string; name: string; home: string | null; user: string | null }, chat: Target | null, menu: PluginTarget | null = null): Promise<string[]> {
    return this.locked(async l => {
      const known = l.relay && l.app === (t.app || null) && l.team?.id === t.team, before = known ? l.people : {}, id = t.user && personId(t.team, t.user);
      if (known && (!id || Object.hasOwn(before, id))) {
        // Joining anew: nobody knows yet that the same person runs it.
        if (!id && Object.values(before).some(p => p.counts)) await this.save({ ...l, people: Object.fromEntries(Object.entries(before).map(([k, p]) => [k, { ...p, counts: undefined }])) });
        return [];
      }
      const people: Record<string, Person> = id ? { [id]: { id, user: t.user!, team: t.team, name: null, owner: false, pairedAt: this.now(), chat, menu } } : {};
      await this.save({ ...EMPTY, name: l.name, app: t.app || null, team: { id: t.team, name: t.name }, home: t.home, relay: true, people });
      return Object.keys(before);
    });
  }
  boxes(): { app: boolean; appId: string | null; bot: boolean; refused: string | null } { return { app: !!this.pasted.app, appId: this.pasted.app?.appId ?? null, bot: !!this.pasted.bot, refused: this.refused }; }
  async code(): Promise<{ state: "open" | "expired"; code: string | null; expiresAt: number; left: number | null } | null> {
    const { code } = await this.read();
    if (!code) return null;
    const open = !!this.shown && code.expiresAt > this.now();
    return { state: open ? "open" : "expired", code: open ? this.shown : null, expiresAt: code.expiresAt, left: code.last ? Math.max(0, CODE_TRIES - (code.tries[code.last] ?? 0)) : null };
  }

  /** One key from a box: told apart by its start, checked with Slack, kept once both are there and belong together. */
  async paste(text: string, box: "app" | "bot"): Promise<PasteAnswer> {
    const since = this.disconnects, { kind, token, appId } = readToken(text);
    const to = kind === "app" || kind === "bot" ? kind : box;
    const no = (code: string, retry = false): PasteAnswer => ({ box: to, moved: to !== box, ok: false, retry, ...explainSlackError(code, to) });
    if (!token || (kind !== "app" && kind !== "bot")) return no(kind === "user" ? "user_token" : kind === "config" ? "config_token" : "not_a_token");
    if (!(kind === "app" ? APP_TOKEN_SHAPE : BOT_TOKEN_SHAPE).test(token) || (kind === "app" && !appId)) return no("invalid_auth");
    let auth: SlackAuth | null = null;
    try { if (kind === "app") await this.api(token).connectionsOpen(); else auth = await this.checkBot(token); } catch (error) {
      const e = error instanceof SlackError ? error : new SlackError(0, "network");
      const code = e.status === 0 ? "network" : e.status >= 500 ? "internal_error" : e.code;
      return no(code, SLACK_ITSELF.has(code));
    }
    const said = await this.locked(async (l): Promise<{ problem: string; fix: string } | null> => {
      if (since !== this.disconnects) return { problem: "Slack was disconnected while this was checked.", fix: "Paste it again to connect." };
      this.pasted = auth ? { ...this.pasted, bot: { token, auth } } : { ...this.pasted, app: { token, appId: appId! } };
      const keptApp = await this.appToken(), keptBot = await this.botToken(), next = this.pasted;
      // One key of the app that is connected now goes with the other one of it that is kept.
      const app = next.app ?? (keptApp && next.bot && next.bot.auth.user_id === l.bot && next.bot.auth.team_id === l.team?.id ? { token: keptApp, appId: l.app! } : null);
      const bot = next.bot ?? (keptBot && next.app && next.app.appId === l.app ? { token: keptBot, auth: { team: l.team!.name, team_id: l.team!.id, user_id: l.bot!, scopes: l.scopes } } : null);
      if (!app || !bot) return null;
      const refused = await this.o.allowed(app.appId);
      if (refused) { delete this.pasted[kind as "app" | "bot"]; return refused; }
      await this.keep(l, app.token, app.appId, bot.token, bot.auth);
      return null;
    });
    return said ? { box: to, moved: to !== box, ok: false, retry: false, ...said } : { box: to, moved: to !== box, ok: true, retry: false, problem: null, fix: null };
  }
  async unpaste(box: "app" | "bot"): Promise<void> { await this.locked(async () => { delete this.pasted[box]; }); }

  async checkBot(token: string): Promise<SlackAuth> {
    const auth = await this.api(token).authTest();
    if (!TEAM_ID.test(auth.team_id) || !auth.bot_id) throw new SlackError(200, "not_allowed_token_type");
    if (auth.scopes && BOT_SCOPES.some(s => !auth.scopes!.includes(s))) throw new SlackError(200, "missing_scope");
    return auth;
  }

  /** Both keys from two secret files an agent asked for: read once each, and only from Paseo's secrets folder. */
  async connect(files: { app: string; bot: string }): Promise<PasteAnswer> {
    const app = await this.secret(files.app, APP_TOKEN_SHAPE, SLACK_APP_TOKEN), bot = await this.secret(files.bot, BOT_TOKEN_SHAPE, SLACK_BOT_TOKEN);
    const first = await this.paste(app, "app");
    return first.ok ? this.paste(bot, "bot") : first;
  }

  /** The keys and the person as another plugin on this computer had them (server/move.ts). Checked with Slack again. */
  async adopt(from: { directory: string; app: string; team: { id: string; name: string }; bot: string; name: string | null; person: { user: string } | null; chat: Target }): Promise<string | null> {
    const read = async (name: string, shape: RegExp) => {
      const path = join(from.directory, name), info = await lstat(path);
      const t = info.isFile() && info.size <= 512 ? (await readFile(path, "utf8")).trim() : "";
      if (!shape.test(t)) throw new Error("Its keys can't be read.");
      return t;
    };
    const app = await read(APP_TOKEN_FILE, APP_TOKEN_SHAPE), bot = await read(BOT_TOKEN_FILE, BOT_TOKEN_SHAPE);
    if (readToken(app).appId !== from.app) throw new Error("Its keys are of another app.");
    const auth = await this.checkBot(bot);
    if (auth.team_id !== from.team.id || auth.user_id !== from.bot) throw new Error("Its two keys aren't of one app.");
    return this.locked(async l => {
      await this.keep(l, app, from.app, bot, { ...auth, team: from.team.name });
      if (!from.person) return null;
      const now = await this.read(), id = personId(auth.team_id, from.person.user), was = now.people[id];
      await this.save({ ...now, name: now.name, code: null, people: { [id]: { id, user: from.person.user, team: auth.team_id, name: was?.name ?? null, owner: true, pairedAt: was?.pairedAt ?? this.now(), menu: was?.menu ?? null, chat: from.chat } } });
      this.shown = null;
      return id;
    });
  }

  private async keep(l: LineFile, app: string, appId: string, bot: string, auth: SlackAuth): Promise<void> {
    const people = l.app === appId && l.team?.id === auth.team_id ? l.people : {};
    await writeFileAtomic(join(this.o.directory, APP_TOKEN_FILE), app + "\n");
    await writeFileAtomic(join(this.o.directory, BOT_TOKEN_FILE), bot + "\n");
    await this.save({ ...EMPTY, name: l.name, dropped: l.dropped, app: appId, team: { id: auth.team_id, name: String(auth.team ?? "").slice(0, 80) || auth.team_id }, bot: auth.user_id, scopes: auth.scopes ?? [], people });
    this.pasted = {}; this.refused = null; this.there = null; this.shown = null;
    if (!Object.keys(people).length) await this.newCode();
  }

  /** Slack's own words on what the app may do now: after a reinstall the kept key may do more. */
  async refreshScopes(): Promise<void> {
    const auth = await this.withApi(api => api.authTest());
    if (auth?.scopes) await this.locked(async l => { if (l.team && auth.scopes!.join() !== l.scopes.join()) await this.save({ ...l, scopes: auth.scopes! }); });
    this.refused = auth ? null : this.refused;
  }

  /** `first`: only while nobody is connected. Says whether there is a new code. */
  async startCode(first = false): Promise<boolean> {
    if (!await this.connected()) throw new Error("Connect Slack first: the code is sent to your app there.");
    return this.locked(async l => { if (first && Object.keys(l.people).length) return false; await this.newCode(); return true; });
  }
  private async newCode(): Promise<void> {
    const code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
    await this.save({ ...await this.read(), code: { hash: sha(code), expiresAt: this.now() + CODE_TTL_MS, tries: {}, last: null } });
    this.shown = code;
  }
  /**
   * A code somebody sent in a DM. Right: they are the person now, and whoever was before isn't (`left`: their id). Each
   * sender has five wrong tries of their own, so nobody can use up another's.
   */
  async tryCode(code: string, user: string, chat: Target | null): Promise<{ said: "paired"; person: Person; left: string[] } | { said: "again" | "wrong" | "none" }> {
    return this.locked(async l => {
      const hash = sha(code), live = l.code && l.code.expiresAt > this.now() ? l.code : null, mine = !!l.team && !!l.people[personId(l.team.id, user)];
      const tried = live && Object.hasOwn(live.tries, user) ? live.tries[user]! : 0;
      if (l.team && live && tried < CODE_TRIES && same(hash, live.hash)) {
        const id = personId(l.team.id, user), was = l.people[id];
        const person: Person = was ?? { id, user, team: l.team.id, name: null, owner: true, pairedAt: this.now(), chat, menu: null };
        await this.save({ ...l, people: { [id]: person }, code: null, used: { hash, at: this.now() } });
        this.shown = null;
        return { said: "paired", person, left: Object.keys(l.people).filter(p => p !== id) };
      }
      if (mine) return { said: l.used && this.now() - l.used.at < USED_KEPT_MS && same(hash, l.used.hash) ? "again" : "none" };
      if (live && tried < CODE_TRIES) await this.save({ ...l, code: { ...live, tries: { ...live.tries, [user]: tried + 1 }, last: user } });
      return { said: "wrong" };
    });
  }
  async choose(id: string, what: { chat?: Target | null; menu?: PluginTarget | null }): Promise<void> {
    await this.locked(async l => { const p = l.people[id]; if (!p) throw new Error("Nobody is connected yet: send the code to your app in Slack first."); await this.save({ ...l, people: { ...l.people, [id]: { ...p, ...what, ...(what.chat !== undefined && JSON.stringify(what.chat) !== JSON.stringify(p.chat) ? { counts: undefined } : {}) } } }); });
  }
  async count(id: string, yes: boolean): Promise<void> { await this.locked(async l => { const p = l.people[id]; if (p) await this.save({ ...l, people: { ...l.people, [id]: { ...p, counts: yes ? true : undefined } } }); }); }
  async setName(name: string): Promise<void> { await this.locked(async l => this.save({ ...l, name: cleanName(name) })); }
  async heardApp(app: string | null): Promise<void> { if (app && APP_ID.test(app)) await this.locked(async l => { if (l.team && l.app !== app) await this.save({ ...l, app }); }); }
  async drop(): Promise<void> { await this.locked(async l => this.save({ ...l, dropped: l.dropped + 1 })); }

  /** Deletes both keys. `people`: also who it answered (a disconnect); a move back keeps them. */
  async clear(people: boolean): Promise<void> {
    this.disconnects++;
    await this.locked(async l => {
      for (const f of TOKEN_FILES) await rm(join(this.o.directory, f), { force: true });
      await this.save(people ? { ...EMPTY, name: l.name } : { ...l, code: null });
      this.pasted = {}; this.refused = null; this.there = null; this.shown = null;
    });
  }

  /** A secret an agent named by its file: read once, and only from Paseo's secrets folder. */
  async secret(path: string, shape: RegExp, name: string): Promise<string> {
    const root = await realpath(this.o.secrets).catch(() => resolve(this.o.secrets)), full = await realpath(resolve(path)).catch(() => null);
    if (!full || !full.startsWith(root + sep)) throw new Error(`${name} has to be a file in Paseo's secrets folder. Ask the user to attach it as a secret.`);
    const info = await lstat(full), token = info.isFile() && info.size <= 4096 ? (await readFile(full, "utf8")).trim() : "";
    if (!shape.test(token)) throw new Error(name !== SLACK_APP_TOKEN && name !== SLACK_BOT_TOKEN ? `That file doesn't hold what it should: ${name.charAt(0).toLowerCase()}${name.slice(1)}.` : name === SLACK_APP_TOKEN ? "That file isn't an app-level token (xapp-...)." : "That file isn't a bot token (xoxb-...).");
    return token;
  }
  private locked<T>(fn: (l: LineFile) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => fn(await this.read()));
    this.queue = run.catch(() => undefined);
    return run;
  }
  private async read(): Promise<LineFile> {
    if (this.file) return this.file;
    const kept = await readJson<LineFile>(join(this.o.directory, "line.json"));
    return this.file ??= { ...EMPTY, ...kept };
  }
  private async save(l: LineFile): Promise<void> { await writeFileAtomic(join(this.o.directory, "line.json"), JSON.stringify(l)); this.file = l; }
}
/** Whether keys are kept here at all: the one thing read while nobody has set this up. */
export const isSetUp = async (directory: string): Promise<boolean> => await readIfThere(join(directory, APP_TOKEN_FILE)).catch(() => null) !== null;
export { MEMBER_ID };
