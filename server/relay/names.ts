import { randomBytes, randomInt } from "node:crypto";
import { createSocket } from "node:dgram";
import { resolve4, resolveNs } from "node:dns/promises";
import { isIPv6 } from "node:net";

/**
 * Whether a brand-new address has its name yet, without this computer's own resolver: a name that is asked for too early is
 * remembered as missing for up to 30 minutes, by the computer, the router or the provider. So the servers that have the names of
 * workers.dev are asked themselves, and only what they say as their own counts. docs/relay.md, "On Cloudflare".
 */
export type Found = "yes" | "no" | /** Nobody could say it: some networks let nobody ask outside. */ "unknown";
export type NameServer = { address: string; port?: number };
type Get = (url: string, o: { headers: Record<string, string>; redirect: "error"; signal: AbortSignal }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
const { AbortSignal: Signal } = globalThis as unknown as { AbortSignal: { timeout(ms: number): AbortSignal } };
const ZONE = "workers.dev", ASK_MS = 2_000, A = 1, IN = 1;

/** One question. "Don't ask others for me" is on it: a server on the way that answers for the real one then has no reason to look it up and remember it. */
export function question(host: string, id: number): Buffer {
  const head = Buffer.alloc(12); head.writeUInt16BE(id, 0); head.writeUInt16BE(1, 4);
  const labels = host.split(".").map(l => { const b = Buffer.from(l, "ascii"); if (!b.length || b.length > 63) throw new Error("not a name"); return Buffer.concat([Buffer.of(b.length), b]); });
  return Buffer.concat([head, ...labels, Buffer.of(0, 0, A, 0, IN)]);
}
/** Null: not the answer to this question. Only a server's own word counts ("authoritative"), not what one remembers. */
export function answer(asked: Buffer, got: Buffer): Found | null {
  if (got.length < asked.length || got.readUInt16BE(0) !== asked.readUInt16BE(0) || !(got[2]! & 0x80)) return null;
  if (got.readUInt16BE(4) !== 1 || got.subarray(12, asked.length).toString("latin1").toLowerCase() !== asked.subarray(12).toString("latin1").toLowerCase()) return null;
  const code = got[3]! & 15;
  if (!(got[2]! & 0x04) || code !== 0 && code !== 3) return "unknown";
  return code === 0 && got.readUInt16BE(6) > 0 ? "yes" : "no";
}
function ask(host: string, { address, port = 53 }: NameServer, ms: number): Promise<Found> {
  return new Promise(resolve => {
    const s = createSocket(isIPv6(address) ? "udp6" : "udp4"), q = question(host, randomInt(65_536));
    const end = (f: Found) => { clearTimeout(timer); clearTimeout(again); resolve(f); try { s.close(); } catch { /* closed */ } }, timer = setTimeout(() => end("unknown"), ms);
    // One packet can get lost.
    const again = setTimeout(() => send(), ms / 2), send = () => { try { s.send(q, error => { if (error) end("unknown"); }); } catch { end("unknown"); } };
    s.on("error", () => end("unknown")); s.on("message", got => { const f = answer(q, got); if (f) end(f); });
    s.connect(port, address, send);
  });
}

/** Their addresses are old names that everybody has, so this computer's resolver may be asked for them. */
async function theirs(): Promise<NameServer[]> {
  const names = (await resolveNs(ZONE)).slice(0, 4);
  return (await Promise.all(names.map(n => resolve4(n).then(a => a.slice(0, 1), () => [] as string[])))).flat().map(address => ({ address }));
}
/** "yes" only when every one of them that answers has it: the next one to be asked could be any of them. */
export async function atTheirs(host: string, servers: () => Promise<NameServer[]> = theirs, ms = ASK_MS): Promise<Found> {
  const said = await servers().then(all => Promise.all(all.map(s => ask(host, s, ms))), () => [] as Found[]), known = said.filter(f => f !== "unknown");
  return !known.length ? "unknown" : known.every(f => f === "yes") ? "yes" : "no";
}
/** Where nobody can be asked directly: by HTTPS. It remembers a missing name too, so never early, and its no isn't for good. */
export async function byHttps(host: string, get: Get = fetch as unknown as Get): Promise<Found> {
  try {
    const r = await get(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A&random_padding=${randomBytes(8).toString("hex")}`, { headers: { accept: "application/dns-json" }, redirect: "error", signal: Signal.timeout(5_000) });
    const said = r.ok ? await r.json() as { Status?: unknown; Answer?: unknown } | null : null;
    return said?.Status === 0 && Array.isArray(said.Answer) && said.Answer.length ? "yes" : said?.Status === 0 || said?.Status === 3 ? "no" : "unknown";
  } catch { return "unknown"; }
}

/** When it is not known from the servers themselves: HTTPS after a minute, and after three it is simply tried. A no is believed longer, but not for good: something in the network could have said it in their name. */
export const HTTPS_MS = 60_000, ANYWAY_MS = 3 * 60_000, NO_HTTPS_MS = 4 * 60_000, NO_ANYWAY_MS = 30 * 60_000;
export type Ask = { theirs(host: string): Promise<Found>; https(host: string): Promise<Found> };
export const REAL: Ask = { theirs: host => atTheirs(host), https: host => byHttps(host) };
/** `since`: how long the address is there. "try": nobody could say it, and it has been long enough. */
export async function find(host: string, since: number, by: Ask = REAL): Promise<Found | "try"> {
  const own = await by.theirs(host);
  if (own === "yes" || since < (own === "no" ? NO_HTTPS_MS : HTTPS_MS)) return own;
  if (await by.https(host) === "yes") return "yes";
  return since < (own === "no" ? NO_ANYWAY_MS : ANYWAY_MS) ? own : "try";
}
