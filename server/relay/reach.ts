export type Why = { problem: string; fix: string; /** Nothing to wait for before it is said. */ sure?: true; /** This computer or its network remembers the name as missing. */ missing?: true };
type Get = (url: string, o: { redirect: "manual"; signal: AbortSignal }) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;
const { AbortSignal: Signal } = globalThis as unknown as { AbortSignal: { timeout(ms: number): AbortSignal } };
const AGAIN = "If it stays like this for half an hour, go back and make it again.";

/** Why a new relay's address still doesn't answer. Asked only once its name is known to be there: asking earlier makes this computer remember it as missing. The relay itself says an empty 404 at `/`. */
export async function whyNot(url: string, get: Get = fetch as unknown as Get): Promise<Why> {
  try {
    const r = await get(url, { redirect: "manual", signal: Signal.timeout(8_000) }), body = await r.text();
    if (r.status === 429) return { problem: "Cloudflare says there were too many requests.", fix: "Its free plan has a limit for each day. It works again the next day, or with a paid plan.", sure: true };
    // Before the program ever runs. Cloudflare's docs: behind such a rule every WebSocket gets a 403. Only its own answers have this header; a proxy in the network has a page of its own.
    const no = r.status === 401 || r.status === 403, theirs = !!r.headers.get("cf-ray"), page = r.status >= 300 && r.status < 400 && /cloudflareaccess\.com|\/cdn-cgi\/access\//.test(r.headers.get("location") ?? "");
    if (page || no && theirs && !/error code: 1\d{3}/.test(body)) return { problem: page ? "Cloudflare shows a sign-in page in front of the relay." : "Something at Cloudflare lets nobody through to the relay.", fix: "On Cloudflare's page open this relay's Worker, then Access, and make it public. The relay itself lets in only Slack and your team's Paseos. If somebody else runs the account, ask them: a rule for all Workers covers new ones too. Then it goes on by itself.", sure: true };
    if (no && !theirs) return { problem: "Something in your network blocks the address.", fix: "Some networks block addresses that are new. Ask whoever runs yours to allow it. Then it goes on by itself.", sure: true };
    if (r.status === 404 && !body) return { problem: "The relay is there, but this computer can't stay connected to it.", fix: "A proxy or firewall in your network may be stopping WebSockets. Ask whoever runs it to allow workers.dev." };
    return { problem: "The address is there, but the relay doesn't answer behind it yet.", fix: `Cloudflare may only be slow. If it stays, look on Cloudflare's page whether workers.dev is on for this Worker, under Settings, Domains & Routes.` };
  } catch (error) {
    const e = error as { name?: unknown; code?: unknown; cause?: { code?: unknown } }, code = String(e.cause?.code ?? e.code ?? e.name ?? "");
    if (code === "ENOTFOUND") return { problem: "The address is there, but this computer can't find it yet.", fix: "Your network remembers that it wasn't there, for up to 30 minutes. It goes on by itself, also when you close this page.", sure: true, missing: true };
    if (/^(CERT_|SELF_SIGNED|DEPTH_ZERO|UNABLE_TO_|ERR_TLS_CERT)/.test(code)) return { problem: "This computer doesn't trust what answers at the relay's address.", fix: "Something in your network may be reading its traffic. Ask whoever runs it to leave workers.dev alone." };
    if (/^(EPROTO|ERR_SSL|ERR_TLS)/.test(code)) return { problem: "The relay's address has no certificate yet.", fix: `Cloudflare makes it by itself. ${AGAIN}` };
    return { problem: "This computer gets no answer from the relay's address.", fix: "Check its internet connection, and whether your network blocks workers.dev." };
  }
}
