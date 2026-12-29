import { createPublicKey, verify, type JsonWebKey } from "node:crypto";
import { sameText } from "../../shared/relay/protocol.ts";
import { MEMBER_ID, TEAM_ID } from "../../shared/slack.ts";
import { plain } from "../../shared/relay/invite.ts";
import { SLACK_API } from "../slack-api.ts";
import { formCall } from "./make-app.ts";

/**
 * Sign in with Slack (docs.slack.dev, "Sign in with Slack"): Slack says who pressed Allow, signed, with a number of ours in it.
 * Each Paseo checks it by itself, with Slack's keys from Slack.
 */
export type Signed = { user: string; name: string; number: string; at: number };
export const FRESH_MS = 10 * 60_000;
const AHEAD_MS = 60_000, ANSWER_MS = 20_000;
const { AbortSignal: Signal } = globalThis as unknown as { AbortSignal: { timeout(ms: number): AbortSignal } };
const site = (base: string) => base.replace(/\/api\/?$/, "");

export function signInLink(o: { client: string; team: string; state: string; number: string; back: string }): string {
  return `https://slack.com/openid/connect/authorize?${new URLSearchParams({ response_type: "code", scope: "openid profile", client_id: o.client, state: o.state, team: o.team, nonce: o.number, redirect_uri: o.back })}`;
}
/** Null: it isn't Slack's word for this app and this workspace. A throw: Slack couldn't be asked. `number`: what has to be in it. `old`: it may be from long ago. */
export async function readSigned(token: string, o: { client: string; team: string; number?: string; old?: boolean; base?: string; now: number }): Promise<Signed | null> {
  const part = token.split(".");
  if (token.length > 10_000 || part.length !== 3) return null;
  let head: { alg?: unknown; kid?: unknown }, says: Record<string, any>;
  try { [head, says] = part.slice(0, 2).map(p => JSON.parse(Buffer.from(p, "base64url").toString())) as [typeof head, typeof says]; } catch { return null; }
  if (head?.alg !== "RS256" || typeof head.kid !== "string" || !says || typeof says !== "object") return null;
  const r = await fetch(`${site(o.base ?? SLACK_API)}/openid/connect/keys`, { redirect: "error", signal: Signal.timeout(ANSWER_MS) }), { keys } = await r.json() as { keys?: (JsonWebKey & { kid?: string })[] };
  if (r.status !== 200 || !Array.isArray(keys)) throw new Error("Slack's keys can't be read.");
  const key = keys.find(k => k?.kid === head.kid && k.kty === "RSA");
  try { if (!key || !verify("RSA-SHA256", Buffer.from(`${part[0]}.${part[1]}`), createPublicKey({ key, format: "jwk" }), Buffer.from(part[2]!, "base64url"))) return null; } catch { return null; }
  const at = Number(says.iat) * 1000, user = String(says["https://slack.com/user_id"] ?? says.sub), team = says["https://slack.com/team_id"];
  if (says.iss !== "https://slack.com" || says.aud !== o.client || team !== o.team || !TEAM_ID.test(team) || !MEMBER_ID.test(user) || typeof says.nonce !== "string") return null;
  if (!(at <= o.now + AHEAD_MS) || !o.old && !(at > o.now - FRESH_MS && Number(says.exp) * 1000 > o.now)) return null;
  if (o.number !== undefined && !sameText(says.nonce, o.number)) return null;
  return { user, name: plain(says.name) || "Somebody", number: says.nonce, at };
}
/** Slack's code for its signed answer. The key that comes with it is ended at once: nothing here needs it. */
export async function tradeSignIn(o: { base?: string; client: string; clientSecret: string; code: string; back: string }): Promise<string | null> {
  const base = o.base ?? SLACK_API, a = await formCall(base, "openid.connect.token", { client_id: o.client, client_secret: o.clientSecret, code: o.code, redirect_uri: o.back, grant_type: "authorization_code" });
  if (a.ok && typeof a.access_token === "string") await formCall(base, "auth.revoke", {}, a.access_token);
  return a.ok && typeof a.id_token === "string" ? a.id_token : null;
}
