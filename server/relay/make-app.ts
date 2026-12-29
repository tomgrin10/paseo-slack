import { homeOf, SLACK_API } from "../slack-api.ts";
import { APP_ID, BOT_TOKEN_SHAPE, MEMBER_ID, slackManifest, TEAM_ID } from "../../shared/slack.ts";

/**
 * Slack makes the app itself when it is given a key of the person's (docs/relay.md, "Set it up for me"). That key can change and
 * delete every app the person has in the workspace. So it is only in this object's memory: from the paste until the app is made,
 * ten minutes at most. It goes to Slack and nowhere else, and nothing Slack answers is logged or shown but its error's name.
 */
export type Made = { id: string; client: string; clientSecret: string; secret: string; /** Whose key it was, when Slack said so. */ user: string | null; team: string | null; name: string | null; home: string | null };
export const KEEP_MS = 10 * 60_000;
const ANSWER_MS = 30_000;
const { AbortSignal: Signal } = globalThis as unknown as { AbortSignal: { timeout(ms: number): AbortSignal } };
/** In plain words. `again`: the key is still there for another try. */
export class MakeError extends Error { readonly again: boolean; constructor(words: string, again = false) { super(words); this.again = again; } }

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
  return { ok: false, error: r.status === 429 ? "ratelimited" : typeof a?.error === "string" && /^[\w-]{1,80}$/.test(a.error) ? a.error : `http_${r.status}`, ...(Array.isArray(a?.errors) ? { errors: a.errors } : {}) };
}
const text = (v: unknown, most: number): string | null => typeof v === "string" && v.length > 0 && v.length <= most ? v : null;
/** Slack looks at the address once, while it makes the app. */
const aboutAddress = (a: Said): boolean => a.error === "invalid_manifest" && Array.isArray(a.errors) && a.errors.some((e: any) => /request_url|url_verif|respond|verif/i.test(`${e?.pointer} ${e?.message}`));

export class AppMaker {
  private readonly base: string; private readonly now: () => number; private readonly keepMs: number;
  private key: { text: string; until: number; timer: ReturnType<typeof setTimeout> } | null = null;
  private going = false;
  constructor(o: { base?: string; now?: () => number; keepMs?: number } = {}) { this.base = o.base ?? SLACK_API; this.now = o.now ?? Date.now; this.keepMs = o.keepMs ?? KEEP_MS; }
  /** Until when it is kept for another try. */
  until(): number | null { if (this.key && this.key.until <= this.now()) this.drop(); return this.key?.until ?? null; }
  drop(): void { if (this.key) clearTimeout(this.key.timer); this.key = null; }
  take(pasted: string): void {
    const text = strongKey(pasted);
    this.drop();
    const timer = setTimeout(() => this.drop(), this.keepMs); (timer as { unref?: () => void }).unref?.();
    this.key = { text, until: this.now() + this.keepMs, timer };
  }
  /**
   * The app, for this address and this way back. `keep` writes it down before anything else can fail. Returns whether the key is
   * ended at Slack for sure. However it goes, the key is gone here afterwards, but for the one case that is worth another try.
   */
  async make(o: { name: string | null; address: string; back: string; keep: (made: Made) => Promise<void> }): Promise<{ ended: boolean }> {
    if (this.going) throw new MakeError("The app is being made already.", true);
    const key = this.until() === null ? null : this.key!.text;
    if (!key) throw new MakeError("The key isn't kept any more. Paste it once more.");
    this.going = true;
    let again = false;
    try {
      const no = (words: string, retry = false): never => { again = retry; throw new MakeError(words, retry); };
      const who = await formCall(this.base, "auth.test", {}, key);
      if (["invalid_auth", "token_expired", "token_revoked", "not_authed", "account_inactive"].includes(who.error)) no("Slack doesn't know this key any more: each one lasts 12 hours. Press Generate Token there and copy the new Access Token.");
      if (who.error === "network") no("Slack can't be reached from this computer. Try again in a moment.", true);
      const manifest = slackManifest(o.name, true, o.address), asked = { ...manifest, oauth_config: { ...manifest.oauth_config, redirect_urls: [o.back] } };
      const a = await formCall(this.base, "apps.manifest.create", { manifest: JSON.stringify(asked) }, key), c = a.credentials ?? {};
      if (!a.ok) {
        if (aboutAddress(a)) no("Slack didn't find the relay yet: its address is new, and Slack looks only once. Wait a minute, then try again.", true);
        if (a.error === "ratelimited") no("Slack makes only about one app a minute. Wait a minute, then try again.", true);
        if (a.error === "network") no("Slack didn't answer. Look at your Slack apps first: if the new app is there already, delete it. Then try again.", true);
        if (/^http_5|^(internal|fatal)_error$|^service_unavailable$/.test(a.error)) no("Slack has a problem right now. Try again in a moment.", true);
        if (/^(access_denied|no_permission|restricted_action|not_allowed|user_is_)/.test(a.error)) no("Your workspace doesn't let you make apps. Ask an admin of it.");
        no(`Slack didn't make the app (${a.error}). You can do it by hand below.`);
      }
      const made = { id: text(a.app_id, 40), client: text(c.client_id, 100), clientSecret: text(c.client_secret, 200), secret: text(c.signing_secret, 200)?.toLowerCase() ?? null };
      if (!made.id || !APP_ID.test(made.id) || !made.client || !/^[\d.]+$/.test(made.client) || !made.clientSecret || !made.secret || !/^[0-9a-f]{32}$/.test(made.secret)) return no("Slack made the app, but its answer wasn't complete. Delete it at your Slack apps, and do it by hand below.");
      const known = who.ok && MEMBER_ID.test(String(who.user_id)) && TEAM_ID.test(String(who.team_id));
      await o.keep({ ...made as { id: string; client: string; clientSecret: string; secret: string }, user: known ? who.user_id : null, team: known ? who.team_id : null, name: known ? text(who.team, 80) : null, home: known ? homeOf(who.url) : null });
      // Its work is done. Only when Slack itself refuses it afterwards is it said to be ended.
      await formCall(this.base, "auth.revoke", {}, key);
      return { ended: ["token_revoked", "invalid_auth", "token_expired"].includes((await formCall(this.base, "auth.test", {}, key)).error) };
    } finally { this.going = false; if (!again) this.drop(); }
  }
}

/** The person's Allow, traded for the key the app posts with. Only this app's own answer counts, and only the right person's. */
export async function tradeCode(o: { base?: string; client: string; clientSecret: string; code: string; back: string; app: string; user: string | null; team: string | null }): Promise<{ bot: string; team: string }> {
  const a = await formCall(o.base ?? SLACK_API, "oauth.v2.access", { client_id: o.client, client_secret: o.clientSecret, code: o.code, redirect_uri: o.back }), who = a.authed_user?.id;
  if (!a.ok) throw new MakeError(a.error === "network" ? "Slack can't be reached from this computer. Press Allow once more in a moment." : a.error === "code_expired" || a.error === "invalid_code" || a.error === "code_already_used" ? "That Allow is over. Press it once more." : `Slack refused it (${a.error}). Press Allow once more.`);
  if (a.app_id !== o.app || typeof a.access_token !== "string" || !BOT_TOKEN_SHAPE.test(a.access_token)) throw new MakeError("That answer from Slack was for another app, so it doesn't count. Press Allow once more.");
  if (a.is_enterprise_install || !TEAM_ID.test(String(a.team?.id)) || o.team && a.team.id !== o.team) throw new MakeError("The app was put into another workspace. Press Allow once more and choose the one you made the key in.");
  if (o.user && who !== o.user) throw new MakeError("Another Slack account pressed Allow, so it doesn't count. It has to be the one you made the key with. If that wasn't you, stop and delete the relay below.");
  return { bot: a.access_token, team: a.team.id };
}
