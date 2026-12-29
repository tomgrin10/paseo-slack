import { CloudflareError, cloudflareBase, ID, TEMPORARY_TOKEN } from "./cloudflare-api.ts";
import { isPuzzle, solve } from "./puzzle.ts";

/**
 * An account at Cloudflare that nobody has to sign in for (Cloudflare's docs, "Claim deployments"). Cloudflare deletes it with
 * everything in it after an hour, unless the person opens the claim link and keeps it. Whoever has that link can take the
 * account: it goes to the person's own page and nowhere else.
 */
export type Temporary = { account: string; token: string; claim: string; until: number };
export const TERMS = "https://www.cloudflare.com/terms/", PRIVACY = "https://www.cloudflare.com/privacypolicy/";
const AGAIN = "Try again in a moment. If it stays, put the relay there by hand.", ASK_MS = 60_000, MOST_MS = 2 * 60 * 60_000;
const { AbortSignal: Signal } = globalThis as unknown as { AbortSignal: { timeout(ms: number): AbortSignal } };

/** Only a page of Cloudflare's is opened for the person. */
export function isClaim(url: unknown): url is string { try { const u = new URL(url as string); return typeof url === "string" && url.length <= 2_000 && u.protocol === "https:" && u.hostname === "dash.cloudflare.com" && !u.username && !u.port; } catch { return false; } }

/** The person accepted Cloudflare's terms by the press that began this. */
export async function temporaryAccount(o: { base?: string; signal?: AbortSignal; now?: () => number }): Promise<Temporary> {
  const now = o.now ?? Date.now;
  const post = async (path: string, body: unknown): Promise<any> => {
    let r: Response;
    try { r = await fetch(`${o.base ?? cloudflareBase()}/provisioning/previews${path}`, { method: "POST", redirect: "manual", headers: { "content-type": "application/json", "user-agent": "paseo-slack" }, body: JSON.stringify(body), signal: Signal.timeout(ASK_MS) }); } catch { throw new CloudflareError("Cloudflare can't be reached.", "Try again in a moment."); }
    const said = await r.json().catch(() => null) as { success?: boolean; result?: unknown } | null;
    if (r.status === 429) throw new CloudflareError("Cloudflare doesn't make another account from here right now.", "Try again in an hour, or put the relay there by hand.");
    // Its own words aren't shown: what was sent and what came back could be in them.
    if (!r.ok || said?.success !== true) throw new CloudflareError(`Cloudflare didn't make an account (${r.status}).`, AGAIN);
    return said.result;
  };
  const p = await post("/challenge", {});
  if (!isPuzzle(p) || typeof (p as any).challengeToken !== "string") throw new CloudflareError("Cloudflare asked for something this version doesn't know.", "Update this plugin, or put the relay there by hand.");
  let checkpoints: string;
  try { checkpoints = await solve(p, o.signal); } catch { throw new CloudflareError("This computer couldn't solve Cloudflare's puzzle.", AGAIN); }
  const { account, claim } = (await post("", { termsOfService: TERMS, privacyPolicy: PRIVACY, acceptTermsOfService: "yes", challengeToken: (p as any).challengeToken, solution: { checkpoints } }) ?? {}) as { account?: any; claim?: any };
  const until = Math.min(...[account?.expiresAt, claim?.expiresAt].map(t => Date.parse(String(t))));
  if (typeof account?.id !== "string" || !ID.test(account.id) || typeof account.apiToken !== "string" || !TEMPORARY_TOKEN.test(account.apiToken) || !isClaim(claim?.url) || !(until > now())) throw new CloudflareError("Cloudflare's answer wasn't complete.", AGAIN);
  return { account: account.id, token: account.apiToken, claim: claim.url, until: Math.min(until, now() + MOST_MS) };
}
