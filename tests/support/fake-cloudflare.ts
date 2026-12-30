import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { slackHost, workerd } from "./workerd.ts";

const sha = (b: Buffer) => createHash("sha256").update(b).digest();
/** Cloudflare's API as far as the plugin uses it. What is uploaded really runs, in Cloudflare's own engine on this computer. */
export const ACCOUNT = "0123456789abcdef0123456789abcdef", OTHER = "fedcba9876543210fedcba9876543210", TOKEN = `cf_${"t".repeat(37)}`;
/** Of the account Cloudflare makes without a sign-in, and the link that keeps it. */
export const TEMPORARY = `cf.temporary~${"m".repeat(30)}`, CLAIM = "https://dash.cloudflare.com/claim-preview?claimToken=an-invented-claim-token";
export async function fakeCloudflare() {
  const slack = await slackHost(), x = {
    slack, calls: [] as string[], accounts: [{ id: ACCOUNT, name: "Acme Example" }], sub: null as string | null, on: false, /** The next call with this method is refused. */ fail: null as [string, number] | null,
    /** The same, once the account is there. */ failAfter: null as [string, number] | null,
    /** Uploads wait for it. */ hold: null as Promise<void> | null, /** The new address doesn't answer yet. */ quiet: false, /** What is uploaded says that it is this version: a relay from an older plugin. */ version: null as string | null, /** An upload is taken, and the one before goes on. */ slow: false, env: {} as Record<string, string>,
    /** What stands in front of the relay's own page answers with this status. */ front: 0,
    /** What a refusal quotes. */ quote: "", /** Takes the call that switches the address on, and leaves it off this many times. */ off: 0,
    script: null as string | null, metadata: null as any, relay: null as Awaited<ReturnType<typeof workerd>> | null,
    /** The puzzle, how long the account stays, and whether it can still be used. */ puzzle: { k: 4, g: 25 }, stays: 60 * 60_000, temporary: false, /** What the solution has to be. */ seed: "",
    base: "", /** Every relay that is there: the fields above are the newest one's. */ all: new Map<string, { relay: Awaited<ReturnType<typeof workerd>>; env: Record<string, string> }>(),
    /** The relay's public address, on this computer. */
    here(url: string): string { const u = new URL(url), it = u.host.endsWith(`.${x.sub}.workers.dev`) ? x.all.get(u.host.split(".")[0]!) : null; if (!it || !x.on || x.quiet && it.relay === x.relay) return "http://127.0.0.1:9/"; return `${u.protocol === "wss:" ? "ws" : "http"}://127.0.0.1:${it.relay.port}${u.pathname}${u.search}`; },
    async close() { for (const { relay } of x.all.values()) await relay.end(); await slack.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); },
  };
  const server = createServer(async (r, s) => {
    const all: Buffer[] = []; for await (const b of r) all.push(b as Buffer);
    const [path = "", query] = String(r.url).split("?"), body = Buffer.concat(all);
    const say = (status: number, result: unknown, message = "", code = 1) => { s.writeHead(status, { "content-type": "application/json" }); s.end(JSON.stringify({ success: status < 400, result, errors: message ? [{ code, message }] : [] })); };
    x.calls.push(`${r.method} ${path.replace(/^\/accounts\/[^/]+/, "")}`);
    if (path === "/" && x.front) { s.writeHead(x.front); return void s.end("no"); }
    if (path.startsWith("/provisioning/previews")) {
      if (x.fail?.[0] === r.method) { const [, status] = x.fail; x.fail = null; return say(status, null, "no"); }
      if (r.headers.authorization) return say(400, null, "nobody is signed in here");
      if (path.endsWith("/challenge")) { x.seed = randomBytes(32).toString("base64url"); return say(200, { challengeToken: "a-challenge", seed: x.seed, ...x.puzzle }); }
      const a = JSON.parse(String(body)), points = [sha(Buffer.from(x.seed, "base64url"))];
      for (let i = 0; i < x.puzzle.k; i++) { let h = points.at(-1)!; for (let n = 0; n < x.puzzle.g; n++) h = sha(h); points.push(h); }
      if (a.acceptTermsOfService !== "yes" || !a.termsOfService || !a.privacyPolicy || a.challengeToken !== "a-challenge" || a.solution?.checkpoints !== Buffer.concat(points).toString("base64")) return say(400, null, "not solved");
      x.temporary = true; const expiresAt = new Date(Date.now() + x.stays).toISOString();
      return say(200, { account: { id: ACCOUNT, name: "Temporary", type: "standard", apiToken: TEMPORARY, createdAt: new Date().toISOString(), expiresAt }, claim: { url: CLAIM, expiresAt } });
    }
    if (r.headers.authorization !== `Bearer ${TOKEN}` && !(x.temporary && r.headers.authorization === `Bearer ${TEMPORARY}`)) return say(401, null, `Invalid token ${r.headers.authorization}`);
    if (x.fail?.[0] === r.method) { const [, status] = x.fail; x.fail = null; return say(status, null, `no ${x.quote || TOKEN}`); }
    if (x.failAfter?.[0] === r.method) { const [, status] = x.failAfter; x.failAfter = null; return say(status, null, "no"); }
    if (path === "/accounts") return say(200, x.accounts);
    if (path === `/accounts/${ACCOUNT}/workers/subdomain`) { if (r.method === "PUT") x.sub = JSON.parse(String(body)).subdomain; return x.sub ? say(200, { subdomain: x.sub }) : say(404, null, "none yet", 10007); }
    const m = /^\/accounts\/([^/]+)\/workers\/scripts\/([^/]+)(\/subdomain|\/settings)?$/.exec(path);
    if (!m || m[1] !== ACCOUNT) return say(404, null, "not found");
    if (m[3] === "/settings") return m[2] === x.script ? say(200, { bindings: x.metadata.bindings.map((b: any) => ({ type: b.type === "inherit" ? "secret_text" : b.type, name: b.name })) }) : say(404, null, "not found");
    if (m[3] && r.method === "GET") return say(200, { enabled: x.on, previews_enabled: false });
    if (m[3]) { if (JSON.parse(String(body)).previews_enabled !== false) return say(400, null, "previews are one more door"); x.on = JSON.parse(String(body)).enabled && !(x.off > 0 && x.off--); return say(200, { enabled: x.on }); }
    if (r.method === "DELETE") { const it = x.all.get(m[2]!); if (!it) return say(404, null, "not found"); await it.relay.end(); x.all.delete(m[2]!); if (m[2] === x.script) { x.relay = null; x.script = null; } return say(200, null); }
    await x.hold;
    const form = await new Response(body, { headers: { "content-type": r.headers["content-type"]! } }).formData(), modules: { name: string; text: string }[] = [];
    const metadata = JSON.parse(await (form.get("metadata") as Blob).text()), again = m[2] === x.script, before = again ? x.env : {}, env: Record<string, string> = {};
    for (const b of metadata.bindings) {
      if (b.type === "inherit") { if (b.name in before) env[b.name] = before[b.name]!; else if (query?.includes("bindings_inherit=strict")) return say(400, null, `nothing to inherit: ${b.name}`); }
      else if (typeof b.text === "string") env[b.name] = b.name === "VERSION" && x.version || b.text;
    }
    // The class is there already: Cloudflare refuses to make it again.
    if (again && metadata.migrations) return say(412, null, "migration tag");
    x.metadata = metadata; x.env = env;
    for (const [name, f] of form) if (name !== "metadata") modules.push({ name, text: await (f as Blob).text() });
    modules.sort(a => a.name === x.metadata.main_module ? -1 : 1);
    x.script = m[2]!;
    if (!again) x.relay = await workerd({ modules, internet: slack.port, env }); else if (!x.slow) await x.relay!.replace(modules, env);
    x.all.set(x.script, { relay: x.relay!, env });
    say(200, { id: x.script });
  });
  // A Paseo that has this for Cloudflare looks for the relay here too (relayOpener).
  server.on("upgrade", (r, from, head) => {
    const it = [...x.all.values()].find(a => r.url === `/paseo/${a.env.DOOR}`) ?? (x.relay && { relay: x.relay });
    if (!it || x.quiet && it.relay === x.relay) return void from.destroy();
    const to = connect(it.relay.port, "127.0.0.1", () => { to.write(`${r.method} ${r.url} HTTP/1.1\r\n${Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`); to.write(head); from.pipe(to).pipe(from); });
    for (const s of [from, to]) s.on("error", () => { from.destroy(); to.destroy(); });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  x.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return x;
}
