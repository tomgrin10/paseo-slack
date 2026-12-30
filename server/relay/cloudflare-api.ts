import { random } from "../../shared/relay/protocol.ts";
import { redactAll } from "../slack-api.ts";
import type { SocketLike } from "../slack-socket.ts";
import { RELAY_MAIN, RELAY_MODULES, RELAY_NUMBER, RELAY_VERSION } from "./code.ts";

/**
 * Putting the relay on Cloudflare and taking it down (docs/relay.md, "On Cloudflare"). The token is used for these calls and
 * kept nowhere: not in a file, an error or the log.
 */
export const CLOUDFLARE_API = "https://api.cloudflare.com/client/v4";
/** The relay this plugin brings: a number that only goes up, and what the code is. */
export const CURRENT = `${RELAY_NUMBER}.${RELAY_VERSION}`;
/** Whether the plugin's relay is newer than that one. One that doesn't say its version is from before it had one. */
export const relayNumber = (version: string): number => Number(/^(\d{1,9})\.\w+$/.exec(version)?.[1] ?? 0);
export const isOlder = (version: string): boolean => version !== CURRENT && relayNumber(version) <= RELAY_NUMBER;
/** Newer engines keep to how things were on this day. */
const COMPATIBLE = "2026-12-01", TIMEOUT_MS = 30_000;
/** Cloudflare's page for a new token with the right permissions filled in: put a Worker there, and read which accounts there are. */
export const TOKEN_LINK = `https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=${encodeURIComponent(JSON.stringify([{ key: "workers_scripts", type: "edit" }, { key: "account_settings", type: "read" }]))}&accountId=*&zoneId=all&name=${encodeURIComponent("Slack relay for Paseo")}`;
/** Where a token is deleted again. */
export const TOKENS_PAGE = "https://dash.cloudflare.com/profile/api-tokens";
export const CLOUDFLARE_TOKEN = /^[\w-]{20,300}$/;
/** Of an account Cloudflare made for this plugin (temporary.ts): nobody copied it, so it is only kept from breaking a header. */
export const TEMPORARY_TOKEN = /^[\x21-\x7e]{20,1000}$/;

export type Account = { id: string; name: string };
export type Naming = { name: string; account: Account };
/** Cloudflare's own word for "this account has no workers.dev name". Its wrangler goes by the same number. */
const NO_NAME = 10007;
/** In plain words, for the page. */
export class CloudflareError extends Error {
  readonly fix: string; readonly accounts: Account[]; /** The account has no workers.dev name: this one, only if the person says so. */ readonly naming: Naming | null;
  constructor(problem: string, fix: string, accounts: Account[] = [], naming: Naming | null = null) { super(problem); this.fix = fix; this.accounts = accounts; this.naming = naming; }
}
/** Only a test's own machine can stand in for Cloudflare. */
export function cloudflareBase(env = process.env.PASEO_SLACK_CLOUDFLARE): string {
  try { return env && ["127.0.0.1", "localhost"].includes(new URL(env).hostname) ? env.replace(/\/$/, "") : CLOUDFLARE_API; } catch { return CLOUDFLARE_API; }
}

/** Beside such a stand-in the relay is on this computer too, instead of at its address. Else undefined: nothing is changed. */
export function relayOpener(env = process.env.PASEO_SLACK_CLOUDFLARE): ((url: string) => SocketLike) | undefined {
  const base = cloudflareBase(env);
  return base === CLOUDFLARE_API ? undefined : url => { const u = new URL(url); return new WebSocket(u.hostname.endsWith(".workers.dev") ? `${base.replace(/^http/, "ws")}${u.pathname}` : url) as unknown as SocketLike; };
}

/** The relay's own page, to see why it doesn't answer. Beside a stand-in: that one. */
export const relayFront = (host: string, base = cloudflareBase()): string => base === CLOUDFLARE_API ? `https://${host}/` : `${base}/`;

/** As Node has them: the types here are React Native's. */
type Form = { set(name: string, value: unknown, file?: string): void };
const { FormData: NewForm, Blob: NewBlob, AbortSignal: Signal } = globalThis as unknown as { FormData: new () => Form; Blob: new (parts: string[], o: { type: string }) => unknown; AbortSignal: { timeout(ms: number): AbortSignal } };
type Said = { status: number; ok: boolean; result: any; words: string; /** Cloudflare's number for what went wrong. */ code: unknown };
/** `secret`: what was uploaded, should Cloudflare's own words ever quote it. */
function api(token: string, base: string, where = "", secret: string[] = [], shape = CLOUDFLARE_TOKEN) {
  if (!shape.test(token)) throw new CloudflareError("That isn't a Cloudflare token.", "Copy the token Cloudflare shows after Create Token. It is shown only once.");
  return async (method: string, path: string, body?: unknown): Promise<Said> => {
    const form = body instanceof NewForm;
    let r: Response;
    try { r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, "user-agent": "paseo-slack", ...(body && !form ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : form ? body as never : JSON.stringify(body), signal: Signal.timeout(TIMEOUT_MS) }); } catch { throw new CloudflareError("Cloudflare can't be reached.", "Try again in a moment."); }
    const said = await r.json().catch(() => null) as { success?: boolean; result?: unknown; errors?: { message?: unknown; code?: unknown }[] } | null;
    const words = redactAll(String(said?.errors?.[0]?.message ?? `HTTP ${r.status}`), [token, ...secret]).replace(/\p{C}/gu, "").slice(0, 200);
    if (r.status === 401) throw new CloudflareError("Cloudflare doesn't accept this token.", "Create a new one with the link above and paste it.");
    if (r.status === 403) throw new CloudflareError("This token may not do that.", `Create it with the link above${where}, which has the right permissions filled in.`);
    if (r.status === 429 || r.status >= 500) throw new CloudflareError("Cloudflare is busy or has a problem.", "Try again in a moment.");
    return { status: r.status, ok: r.ok && said?.success !== false, result: said?.result ?? null, words, code: said?.errors?.[0]?.code };
  };
}
const must = (s: Said): any => { if (!s.ok) throw new CloudflareError(`Cloudflare refused it: ${s.words}`, "Try again. If it stays, check the account on Cloudflare's page."); return s.result; };
export const ID = /^[0-9a-f]{32}$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** What the relay is given. None of it is Slack's signing secret. */
export type RelayEnv = { ADDRESS: string; DOOR: string; KEY: string; OWNER: string };
const GIVEN = ["ADDRESS", "DOOR", "KEY", "OWNER"] as const satisfies (keyof RelayEnv)[];
const THERE = ", in the account that has the relay";
/** What is uploaded: the relay's files and what goes with them. No logs are kept: a request's address would be in them. */
function upload(bindings: Record<string, unknown>[], more: Record<string, unknown>): Form {
  const body = new NewForm();
  body.set("metadata", new NewBlob([JSON.stringify({ main_module: RELAY_MAIN, compatibility_date: COMPATIBLE, observability: { enabled: false }, logpush: false, annotations: { "workers/message": `Slack relay for Paseo ${CURRENT}` }, ...more,
    bindings: [{ type: "durable_object_namespace", name: "RELAY", class_name: "RelayObject" }, { type: "plain_text", name: "VERSION", text: CURRENT }, ...bindings] })], { type: "application/json" }));
  for (const m of RELAY_MODULES) body.set(m.name, new NewBlob([m.text], { type: "application/javascript+module" }), m.name);
  return body;
}
export type Placed = { account: string; script: string; host: string; /** What the account is called. Only a token can say it. */ name?: string };

/** `own`: the account was made for this and is `account`, so nothing is asked about others. `naming`: what was proposed here and the person agreed to: that account, if it has no workers.dev name, gets this one. */
export async function place(o: { token: string; account: string | null; own?: boolean; naming?: Naming | null; env: RelayEnv; base?: string }): Promise<Placed> {
  const call = api(o.token, o.base ?? cloudflareBase(), "", [o.env.ADDRESS, o.env.DOOR, o.env.KEY, (JSON.parse(o.env.KEY) as { d?: string }).d ?? ""], o.own ? TEMPORARY_TOKEN : CLOUDFLARE_TOKEN);
  const accounts = o.own ? [{ id: o.account!, name: "" }] : (must(await call("GET", "/accounts?per_page=50")) as unknown[] ?? []).flatMap(a => { const { id, name } = (a ?? {}) as Partial<Account>; return typeof id === "string" && ID.test(id) ? [{ id, name: String(name ?? id).slice(0, 100) }] : []; });
  const mine = o.account ? accounts.filter(a => a.id === o.account) : accounts;
  if (!accounts.length) throw new CloudflareError("This token sees no Cloudflare account.", "Create it with the link above, and choose the account it goes to.");
  if (mine.length !== 1) throw new CloudflareError("This token is for several accounts.", "Choose the one the relay goes to. The token can change every Worker in all of them, which is more than the relay needs. Better: delete it, and make one for only that account.", accounts);
  const at = `/accounts/${mine[0]!.id}/workers`;
  // The account's own part of every address there. One that was made for this has none yet. In any other it names everything there, now and later: only the person can say that.
  const has = await call("GET", `${at}/subdomain`); let sub = has.result?.subdomain as unknown;
  if (!sub) {
    // A new name in the place of one that is there breaks every address in the account. So only a clear answer says that there is none.
    if (!o.own && has.code !== NO_NAME && !(has.ok && has.result)) throw new CloudflareError("Cloudflare didn't say whether this account has a workers.dev name.", "Nothing was changed. Try again in a moment.");
    const agreed = o.own ? `paseo-${random(4)}` : o.naming?.account.id === mine[0]!.id ? o.naming.name : null;
    if (!agreed) throw new CloudflareError("This account has no workers.dev name yet.", "It is one name for the whole account: it will stand in the address of every program that is put there. Nothing was changed.", [], { name: `paseo-${random(4)}`, account: mine[0]! });
    sub = must(await call("PUT", `${at}/subdomain`, { subdomain: agreed }))?.subdomain;
  }
  if (typeof sub !== "string" || !LABEL.test(sub)) throw new CloudflareError("Cloudflare gave no address for the relay.", "Open Workers & Pages on Cloudflare's page once, then try again.");
  const script = `slack-relay-${random(4)}`, body = upload(Object.entries(o.env).map(([name, text]) => ({ type: "secret_text", name, text })), { migrations: { new_tag: "v1", new_sqlite_classes: ["RelayObject"] } });
  try {
    must(await call("PUT", `${at}/scripts/${script}`, body));
    // No preview addresses: each would be one more door.
    const door = `${at}/scripts/${script}/subdomain`, no = (words: string) => new CloudflareError(`Cloudflare gave the relay no address: ${words}`, o.own ? "Try again." : "Try again. If it is a company's account, it may not allow workers.dev addresses. Then use a new free account.");
    for (let n = 0; ; n++) {
      const on = await call("POST", door, { enabled: true, previews_enabled: false });
      if (!on.ok) throw no(on.words);
      // Taken isn't switched on. Only a clear "off" counts: the page waits for the address anyway.
      const is = await call("GET", door).catch(() => null);
      if (!is?.ok || is.result?.enabled !== false) break;
      if (n === 2) throw no("workers.dev stays off for it.");
      await new Promise(r => setTimeout(r, 1_000));
    }
  } catch (error) {
    // It may be there all the same. Half a relay helps nobody.
    await call("DELETE", `${at}/scripts/${script}?force=true`).catch(() => undefined);
    throw error;
  }
  return { account: mine[0]!.id, script, host: `${script}.${sub}.workers.dev`, ...(mine[0]!.name ? { name: mine[0]!.name } : {}) };
}
/** Where the person sees it, and can delete it. */
export const workerPage = (at: Pick<Placed, "account">): string => `https://dash.cloudflare.com/${at.account}/workers-and-pages`;
/** What the account is called now. Null: the token doesn't say, and nothing depends on it. */
export async function accountName(o: { token: string; account: string; base?: string }): Promise<string | null> {
  try { const a = ((await api(o.token, o.base ?? cloudflareBase())("GET", "/accounts?per_page=50")).result as Partial<Account>[] ?? []).find(a => a?.id === o.account); return typeof a?.name === "string" && a.name ? a.name.slice(0, 100) : null; } catch { return null; }
}
/**
 * This plugin's version of the relay in the place of the one that is there. What it keeps stays, and so does what it was given:
 * nobody here knows the address any more, so Cloudflare takes it over from the version before, or refuses the whole upload.
 * Whatever goes wrong, nothing is deleted: the version before goes on.
 */
export async function renew(o: { token: string; account: string; script: string; base?: string }): Promise<void> {
  const call = api(o.token, o.base ?? cloudflareBase(), THERE), at = `/accounts/${o.account}/workers/scripts/${o.script}`, s = await call("GET", `${at}/settings`);
  if (s.status === 404) throw new CloudflareError("The relay isn't there any more.", "Somebody deleted it on Cloudflare. Remove the app here, then set up a new one.");
  const has = new Set((must(s)?.bindings as { name?: unknown }[] | undefined ?? []).map(b => b?.name));
  if (GIVEN.some(name => !has.has(name))) throw new CloudflareError("The relay on Cloudflare was changed by somebody else.", "Remove the app here, then set up a new one.");
  // At once: else Cloudflare lets the old one go on for some minutes. Everybody's connection closes and comes back by itself.
  must(await call("PUT", `${at}?bindings_inherit=strict`, upload(GIVEN.map(name => ({ type: "inherit", name })), { code_update_strategy: { mode: "immediate" } })));
}
/** Gone with everything it kept. One that isn't there any more is fine. */
export async function takeDown(o: { token: string; account: string; script: string; own?: boolean; base?: string }): Promise<void> {
  const r = await api(o.token, o.base ?? cloudflareBase(), THERE, [], o.own ? TEMPORARY_TOKEN : CLOUDFLARE_TOKEN)("DELETE", `/accounts/${o.account}/workers/scripts/${o.script}?force=true`);
  if (r.status !== 404) must(r);
}
