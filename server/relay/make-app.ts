import { homeOf, SLACK_API } from "../slack-api.ts";
import { APP_ID, BOT_TOKEN_SHAPE, MEMBER_ID, slackManifest, TEAM_ID } from "../../shared/slack.ts";

/**
 * Slack makes the app itself when it is given a key of the person's (docs/relay.md, "Set it up for me"). That key can change and
 * delete every app the person has in the workspace. So it is only in this object's memory: from the paste until the app is made,
 * ten minutes at most. It goes to Slack and nowhere else, and nothing Slack answers is logged or shown but its error's name.
 * Whenever it is dropped here, it is ended at Slack too, as far as Slack can be reached.
 */
export type Made = { id: string; client: string; clientSecret: string; secret: string; /** Whose key it was, when Slack said so, and how Slack calls that account. */ user: string | null; handle?: string | null; team: string | null; name: string | null; home: string | null; /** Slack took it as an agent. False: only without that. */ agent?: boolean };
export const KEEP_MS = 10 * 60_000;
const ANSWER_MS = 30_000;
const { AbortSignal: Signal } = globalThis as unknown as { AbortSignal: { timeout(ms: number): AbortSignal } };
/** In plain words. `again`: the key is still there for another try. */
export class MakeError extends Error { readonly again: boolean; constructor(words: string, again = false) { super(words); this.again = again; } }
type Key = { text: string; until: number; timer: ReturnType<typeof setTimeout>; /** It is being ended at Slack. */ end?: Promise<boolean> };
const DEAD = ["token_revoked", "invalid_auth", "token_expired", "not_authed", "account_inactive"];

/** The key a person pasted, or what they pasted instead. Exported for tests. */
export function strongKey(pasted: string): string {
  const s = pasted.trim();
  if (/^xoxe-/.test(s)) throw new MakeError("That is the Refresh Token. Copy the other one, the Access Token. It begins with xoxe.xoxp-");
  if (/^xox[a-z]|^xapp-/.test(s) && !s.startsWith("xoxe.xoxp-")) throw new MakeError("That is another kind of key. The one for this is at the bottom of Slack's page with your apps, and begins with xoxe.xoxp-");
  if (!/^xoxe\.xoxp-[A-Za-z0-9-]{20,500}$/.test(s)) throw new MakeError("That isn't the key. It begins with xoxe.xoxp- and is one long word.");
  return s;
}
type Said = Record<string, any> & { ok: boolean; error: string };
/** One call as a form, as Slack's docs have it. Never follows to another place. Throws nothing but that there was no answer. */
export async function formCall(base: string, method: string, args: Record<string, string>, key?: string): Promise<Said> {
  let r: Response;
  try { r = await fetch(`${base}/${method}`, { method: "POST", redirect: "manual", signal: Signal.timeout(ANSWER_MS), headers: { "content-type": "application/x-www-form-urlencoded", ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: new URLSearchParams(args).toString() }); } catch { return { ok: false, error: "network" }; }
  const a = await r.json().catch(() => null) as Record<string, unknown> | null;
  if (r.status === 200 && a?.ok === true) return a as Said;
  return { ok: false, error: r.status === 429 ? "ratelimited" : r.status >= 500 ? `http_${r.status}` : typeof a?.error === "string" && /^[\w-]{1,80}$/.test(a.error) ? a.error : `http_${r.status}`, ...(Array.isArray(a?.errors) ? { errors: a.errors } : {}) };
}
const text = (v: unknown, most: number): string | null => typeof v === "string" && v.length > 0 && v.length <= most ? v : null;
/** Slack looks at the address once, while it makes the app. */
const aboutAddress = (a: Said): boolean => {
  const said = a.error === "invalid_manifest" && Array.isArray(a.errors) ? a.errors.map((e: any) => `${e?.pointer} ${e?.message}`) : [];
  // What names the agent part is about that, whatever else it says ("needs a verified workspace").
  return !said.some(s => /agent_?view|agent_tasks|assistant/i.test(s)) && said.some(s => /request_url|url_verif|respond|verif/i.test(s));
};

export class AppMaker {
  private readonly base: string; private readonly now: () => number; private readonly keepMs: number;
  private key: Key | null = null; private readonly onEnded: (ended: boolean, /** Another key is here by now. */ another: boolean) => unknown; private readonly ending = new Set<Promise<unknown>>();
  private going = false;
  /** Slack refused the agent part: the next try begins without it. */ private plain = false;
  constructor(o: { base?: string; now?: () => number; keepMs?: number; onEnded?: (ended: boolean, another: boolean) => unknown } = {}) { this.base = o.base ?? SLACK_API; this.now = o.now ?? Date.now; this.keepMs = o.keepMs ?? KEEP_MS; this.onEnded = o.onEnded ?? (() => undefined); }
  /** Until when it is kept for another try. */
  until(): number | null { if (this.key && this.key.until <= this.now()) this.drop(); return this.key?.until ?? null; }
  /** Gone here at once, and ended at Slack. A call that is running sees it and goes no further. */
  drop(): void { const k = this.key; this.key = null; if (k) void this.end(k); }
  /** Until Slack has answered for every key that was dropped. */
  async idle(): Promise<void> { await Promise.allSettled([...this.ending]); }
  /** Only when Slack itself refuses it afterwards is it said to be ended. */
  private end(k: Key): Promise<boolean> {
    if (k.end) return k.end;
    clearTimeout(k.timer);
    const run = k.end = (async () => { await formCall(this.base, "auth.revoke", {}, k.text); const ended = DEAD.includes((await formCall(this.base, "auth.test", {}, k.text)).error); await this.onEnded(ended, !!this.key); return ended; })();
    this.ending.add(run); void run.catch(() => undefined).finally(() => this.ending.delete(run));
    return run;
  }
  take(pasted: string): void {
    const text = strongKey(pasted), same = this.key?.text === text ? this.key : null;
    // Pasted once more: the same one isn't ended.
    if (same) { clearTimeout(same.timer); this.key = null; } else { this.drop(); this.plain = false; }
    const timer = setTimeout(() => this.drop(), this.keepMs); (timer as { unref?: () => void }).unref?.();
    this.key = { text, until: this.now() + this.keepMs, timer };
  }
  /**
   * The app, for this address and this way back. `keep` writes it down before anything else can fail. `maybe`: from here on Slack
   * may have made one. However it goes, the key is gone here afterwards and ended at Slack, but for what is worth another try.
   */
  async make(o: { name: string | null; address: string; back: string; keep: (made: Made) => Promise<void>; maybe?: (there: boolean) => Promise<void> }): Promise<void> {
    if (this.going) throw new MakeError("The app is being made already.", true);
    const mine = this.until() === null ? null : this.key, key = mine?.text;
    if (!mine || !key) throw new MakeError("The key isn't kept any more. Paste it once more.");
    this.going = true;
    let again = false;
    try {
      const no = (words: string, retry = false): never => { again = retry; throw new MakeError(words, retry); };
      const stopped = (made = false) => { if (this.key !== mine) no(made ? "It was stopped, but Slack made the app already. Delete it at your Slack apps." : "It was stopped, so no app is made here."); };
      const who = await formCall(this.base, "auth.test", {}, key);
      stopped();
      if (DEAD.includes(who.error)) no("Slack doesn't know this key any more: each one lasts 12 hours. Press Generate Token there and copy the new Access Token.");
      if (who.error === "network") no("Slack can't be reached from this computer. Try again in a moment.", true);
      const create = (agent: boolean) => { const m = slackManifest(o.name, true, o.address, agent); return formCall(this.base, "apps.manifest.create", { manifest: JSON.stringify({ ...m, oauth_config: { ...m.oauth_config, redirect_urls: [o.back] } }) }, key); };
      await o.maybe?.(true); stopped();
      let a = await create(!this.plain);
      // Not every workspace may take an agent. Nobody is left without an app because of it.
      if (!this.plain && a.error === "invalid_manifest" && !aboutAddress(a)) { stopped(); this.plain = true; a = await create(false); }
      const agent = !this.plain, c = a.credentials ?? {};
      if (!a.ok) {
        const unsure = a.error === "network" || /^http_|^(internal|fatal)_error$|^service_unavailable$/.test(a.error);
        if (!unsure) await o.maybe?.(false);
        stopped();
        if (aboutAddress(a)) no("Slack didn't find the relay yet: its address is new, and Slack looks only once. Wait a minute, then try again.", true);
        if (a.error === "ratelimited") no("Slack makes only about one app a minute. Wait a minute, then try again.", true);
        if (unsure) no(`${a.error === "network" ? "Slack didn't answer." : "Slack has a problem right now."} Look at your Slack apps first: if the new app is there already, delete it. Then try again.`, true);
        if (/^(access_denied|no_permission|restricted_action|not_allowed|user_is_)/.test(a.error)) no("Your workspace doesn't let you make apps. Ask an admin to allow it for you. Don't use a key of theirs: the app answers whoever the key belongs to.");
        no(`Slack didn't make the app (${a.error}). You can do it by hand below.`);
      }
      const made = { id: text(a.app_id, 40), client: text(c.client_id, 100), clientSecret: text(c.client_secret, 200), secret: text(c.signing_secret, 200)?.toLowerCase() ?? null };
      if (!made.id || !APP_ID.test(made.id) || !made.client || !/^[\d.]+$/.test(made.client) || !made.clientSecret || !made.secret || !/^[0-9a-f]{32}$/.test(made.secret)) return no("Slack made the app, but its answer wasn't complete. Delete it at your Slack apps, and do it by hand below.");
      stopped(true);
      const known = who.ok && MEMBER_ID.test(String(who.user_id)) && TEAM_ID.test(String(who.team_id));
      await o.keep({ ...made as { id: string; client: string; clientSecret: string; secret: string }, user: known ? who.user_id : null, handle: known ? text(String(who.user ?? "").replace(/[^\p{L}\p{N}._ -]/gu, "").trim().slice(0, 40), 40) : null, team: known ? who.team_id : null, name: known ? text(who.team, 80) : null, home: known ? homeOf(who.url) : null, agent });
      this.plain = false;
      await o.maybe?.(false);
    } finally {
      this.going = false;
      // Its work is done, or there is none for it.
      if (!again) { if (this.key === mine) this.key = null; await this.end(mine); }
    }
  }
}

/** The person's Allow, traded for the key the app posts with. Only this app's own answer counts, and only the right person's. */
export async function tradeCode(o: { base?: string; client: string; clientSecret: string; code: string; back: string; app: string; user: string | null; team: string | null }): Promise<{ bot: string; team: string }> {
  const a = await formCall(o.base ?? SLACK_API, "oauth.v2.access", { client_id: o.client, client_secret: o.clientSecret, code: o.code, redirect_uri: o.back }), who = a.authed_user?.id;
  if (!a.ok) throw new MakeError(a.error === "network" ? "Slack can't be reached from this computer. Press Allow once more in a moment." : a.error === "code_expired" || a.error === "invalid_code" || a.error === "code_already_used" ? "That Allow is over. Press it once more." : `Slack refused it (${a.error}). Press Allow once more.`);
  if (a.app_id !== o.app || typeof a.access_token !== "string" || !BOT_TOKEN_SHAPE.test(a.access_token)) throw new MakeError("That answer from Slack was for another app, so it doesn't count. Press Allow once more.");
  if (a.is_enterprise_install || !TEAM_ID.test(String(a.team?.id)) || o.team && a.team.id !== o.team) throw new MakeError("The app was put into another workspace. Press Allow once more and choose the one you made the key in.");
  if (o.user && who !== o.user) throw new MakeError("Another Slack account pressed Allow, so it doesn't count. It has to be the one you made the key with. If that wasn't you, stop this setup and delete the relay: the row below says how.");
  return { bot: a.access_token, team: a.team.id };
}
