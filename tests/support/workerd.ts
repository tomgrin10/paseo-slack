import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { arch, platform, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MAIN, relayModules } from "../../scripts/relay-modules.mjs";
import { until } from "./until.ts";

/** Cloudflare's own engine on this computer, with the relay's real files. Everything it asks the internet for goes to `slack`. */
const require = createRequire(import.meta.url);
const BINARY = join(dirname(createRequire(require.resolve("workerd")).resolve(`@cloudflare/workerd-${platform()}-${arch() === "x64" ? "64" : arch()}/package.json`)), "bin", platform() === "win32" ? "workerd.exe" : "workerd");
const text = (s: string) => JSON.stringify(s);

export type Said = { host: string; path: string; token: string | null; body: Record<string, unknown>; /** What Slack called the message that was posted. */ ts?: string };
/** Slack as the relay sees it: posts, changes and files. */
export async function slackHost() {
  const x = { /** The app was deleted at Slack: every key of it is dead. */ gone: false }, said: Said[] = [], files = new Map<string, Uint8Array>(), /** What files.info says of a file, by its id. */ records = new Map<string, Record<string, unknown>>(), answers: { status: number; headers?: Record<string, string>; body: unknown }[] = [], /** Somebody's own chat with the app: where a post to the person arrives. */ chats = new Map<string, string>(); let ts = 0;
  const read = async (r: IncomingMessage) => { const all: Buffer[] = []; for await (const b of r) all.push(b as Buffer); return Buffer.concat(all).toString(); };
  const server = createServer(async (r, s) => {
    const body = await read(r), host = String(r.headers.host), path = String(r.url), form = /^application\/x-www-form-urlencoded/.test(r.headers["content-type"] ?? "");
    const it: Said = { host, path, token: /^Bearer (.+)$/.exec(r.headers.authorization ?? "")?.[1] ?? null, body: !body ? {} : form ? Object.fromEntries(new URLSearchParams(body)) : JSON.parse(body) }; said.push(it);
    if (x.gone) { s.writeHead(200, { "content-type": "application/json" }); return s.end(JSON.stringify({ ok: false, error: "account_inactive" })); }
    const next = answers.shift();
    if (next) { s.writeHead(next.status, { "content-type": "application/json", ...next.headers }); return s.end(JSON.stringify(next.body)); }
    if (host === "files.slack.com") { const f = files.get(path); s.writeHead(f ? 200 : 404, { "content-type": f ? "image/png" : "text/plain" }); return s.end(f); }
    // Slack reads no JSON here.
    if (path === "/api/files.info") { const file = form ? records.get(new URLSearchParams(body).get("file") ?? "") : undefined; s.writeHead(200, { "content-type": "application/json" }); return s.end(JSON.stringify(file ? { ok: true, file } : { ok: false, error: form ? "file_not_found" : "invalid_arguments" })); }
    s.writeHead(200, { "content-type": "application/json" }); const at = `1800000000.${String(++ts).padStart(6, "0")}`; it.ts = at; s.end(JSON.stringify({ ok: true, ts: at, ...(path === "/api/chat.postMessage" && !form ? { channel: chats.get(JSON.parse(body).channel) ?? JSON.parse(body).channel } : {}) }));
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  return Object.assign(x, { said, files, records, answers, chats, port: (server.address() as AddressInfo).port, posts: () => said.filter(x => x.path === "/api/chat.postMessage").map(x => x.body), close: () => { server.closeAllConnections(); return new Promise(r => server.close(r)); } });
}
async function freePort() { const s = createServer(); await new Promise<void>(r => s.listen(0, "127.0.0.1", r)); const { port } = s.address() as AddressInfo; await new Promise(r => s.close(r)); return port; }

export async function workerd(o: { env: Record<string, string>; internet: number; /** The files as they were uploaded. */ modules?: { name: string; text: string }[]; /** Around the relay's object: a clock that runs ahead. */ entry?: string }) {
  const folder = await mkdtemp(join(tmpdir(), "slack-workerd-")), port = await freePort(), output: string[] = [];
  const entry = o.entry ? [{ name: "test-entry.js", text: o.entry }] : [];
  await mkdir(join(folder, "data"));
  const write = async (modules: { name: string; text: string }[], env: Record<string, string>) => {
  for (const m of [...entry, ...modules]) { await mkdir(dirname(join(folder, m.name)), { recursive: true }); await writeFile(join(folder, m.name), m.text); }
  const list = (o.entry ? [...entry, ...modules] : [modules.find(m => m.name === MAIN)!, ...modules.filter(m => m.name !== MAIN)]).map(m => `(name = ${text(m.name)}, esModule = embed ${text(m.name)})`).join(", ");
  await writeFile(join(folder, "config.capnp"), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = (
      modules = [${list}],
      compatibilityDate = "2026-12-01",
      bindings = [(name = "RELAY", durableObjectNamespace = "RelayObject"), ${Object.entries(env).map(([k, v]) => `(name = ${text(k)}, text = ${text(v)})`).join(", ")}],
      durableObjectNamespaces = [(className = "RelayObject", uniqueKey = "relay", enableSql = true)],
      durableObjectStorage = (localDisk = "data"), globalOutbound = "internet")),
    (name = "internet", external = (address = "127.0.0.1:${o.internet}", http = ())),
    (name = "data", disk = (path = ${text(join(folder, "data"))}, writable = true)),
  ],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "main")]
);
`);
  };
  await write([...o.modules ?? await relayModules()] as { name: string; text: string }[], o.env);
  let child: ChildProcess | null = null;
  const w = {
    port, folder, output,
    async start() {
      child = spawn(BINARY, ["serve", "config.capnp"], { cwd: folder, stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH } });
      for (const s of [child.stdout!, child.stderr!]) s.on("data", d => output.push(String(d)));
      await until("it answers", () => { if (child?.exitCode !== null) throw new Error(`workerd ended: ${output.join("").slice(0, 2_000)}`); return fetch(`http://127.0.0.1:${port}/`).then(r => r.status === 404, () => false); });
    },
    async kill() { const c = child; child = null; if (!c || c.exitCode !== null) return; const gone = new Promise(r => c.once("exit", r)); c.kill("SIGKILL"); await gone; },
    /** Another version in its place: what it keeps stays, every connection closes. */
    async replace(modules: { name: string; text: string }[], env: Record<string, string>) { await w.kill(); await write(modules, env); await w.start(); },
    async end() { await w.kill(); await rm(folder, { recursive: true, force: true }); },
  };
  if (!existsSync(BINARY)) throw new Error("workerd isn't installed: npm install");
  await w.start();
  return w;
}
