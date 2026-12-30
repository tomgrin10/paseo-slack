type Words = { problem: string; fix: string };
type Get = (url: string, o: { redirect: "manual"; signal: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;
const { AbortSignal: Signal } = globalThis as unknown as { AbortSignal: { timeout(ms: number): AbortSignal } };
const AGAIN = "If it stays like this for half an hour, stop this setup below, delete the relay as it says there, and set it up again.";

/** Why a new relay's address still doesn't answer, asked once it takes longer than it should. The relay itself says an empty 404 at `/`. */
export async function whyNot(url: string, get: Get = fetch as unknown as Get): Promise<Words> {
  try {
    const r = await get(url, { redirect: "manual", signal: Signal.timeout(8_000) }), body = await r.text();
    if (r.status === 429) return { problem: "Cloudflare says there were too many requests.", fix: "Its free plan has a limit for each day. It works again the next day, or with a paid plan." };
    if (r.status === 404 && !body) return { problem: "The relay is there, but this computer can't stay connected to it.", fix: "A proxy or firewall in your network may be stopping WebSockets. Ask whoever runs it to allow workers.dev." };
    return { problem: "The address is there, but the relay doesn't answer behind it yet.", fix: `Cloudflare is probably only slow. ${AGAIN}` };
  } catch (error) {
    const e = error as { name?: unknown; code?: unknown; cause?: { code?: unknown } }, code = String(e.cause?.code ?? e.code ?? e.name ?? "");
    if (code === "ENOTFOUND") return { problem: "This computer can't find the relay's address yet.", fix: `Cloudflare may still be setting it up, or your network remembers that it wasn't there. ${AGAIN}` };
    if (/^(CERT_|SELF_SIGNED|DEPTH_ZERO|UNABLE_TO_|ERR_TLS_CERT)/.test(code)) return { problem: "This computer doesn't trust what answers at the relay's address.", fix: "Something in your network may be reading its traffic. Ask whoever runs it to leave workers.dev alone." };
    if (/^(EPROTO|ERR_SSL|ERR_TLS)/.test(code)) return { problem: "The relay's address has no certificate yet.", fix: `Cloudflare makes it by itself. ${AGAIN}` };
    return { problem: "This computer gets no answer from the relay's address.", fix: "Check its internet connection, and whether your network blocks workers.dev." };
  }
}
