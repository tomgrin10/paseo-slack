// That a guest gets no answer to the settings page's calls, tried in a real Paseo of its own with a one-time code open.
//   node --experimental-strip-types scripts/guest.mjs [--slack <folder>]      (--slack: this plugin from there, such as an older one)
// Paseo itself is to refuse them all: a call that names no permission is only for who may manage that Paseo. Ends with 1 if one is answered.
import { execFile, spawn } from "node:child_process";
import { promises as fs, openSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fakeSlack } from "../tests/support/fake-slack.ts";

const exec = promisify(execFile), at = process.argv.indexOf("--slack"), repo = resolve(at > 0 ? process.argv[at + 1] : join(import.meta.dirname, ".."));
const root = await fs.mkdtemp(join(tmpdir(), "paseo-slack-guest-")), home = join(root, "home"), user = join(root, "user"), pack = join(root, "pack");
for (const d of [home, user, pack]) await fs.mkdir(d, { recursive: true });
const port = await new Promise(done => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => done(p)); }); });
const paseo = realpathSync(process.env.PATH.split(delimiter).map(d => join(d, "paseo")).find(p => { try { return realpathSync(p); } catch { return false; } }));
const slack = await fakeSlack();
await fs.writeFile(join(home, "config.json"), JSON.stringify({ pluginsEnabled: true, daemon: { listen: `127.0.0.1:${port}`, relay: { enabled: false }, browserTools: { enabled: false } } }));
// Nothing of the caller's session but its PATH: no agent id, password, sign-in or home.
const env = { PATH: process.env.PATH, LANG: "C.UTF-8", TMPDIR: tmpdir(), HOME: user, XDG_CONFIG_HOME: join(user, ".config"), PASEO_HOME: home, PASEO_RELAY_ENABLED: "false", PASEO_DICTATION_ENABLED: "false", PASEO_VOICE_MODE_ENABLED: "false", DBUS_SESSION_BUS_ADDRESS: "disabled:", PASEO_SLACK_API: slack.base };
const log = openSync(join(root, "daemon.log"), "w"), daemon = spawn("paseo", ["daemon", "run", "--home", home], { env, stdio: ["ignore", log, log], detached: true });
process.on("exit", () => { try { process.kill(-daemon.pid, "SIGKILL"); } catch { /* gone */ } });
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => process.exit(1));
const cli = async (...a) => (await exec("paseo", ["--home", home, "--json", ...a], { env, timeout: 120_000 })).stdout;
const until = async (what, check, ms = 60_000) => { const end = Date.now() + ms; for (let last; ;) { try { const v = await check(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw new Error(`timed out: ${what} (${last?.message ?? "no"})`); await new Promise(r => setTimeout(r, 250)); } };
const clients = [];
let bad = 0;
try {
  await until("the daemon", () => cli("plugin", "ls"));
  const [{ filename }] = JSON.parse((await exec("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", pack], { cwd: repo })).stdout);
  await exec("tar", ["-xzf", join(pack, filename), "-C", pack]); await cli("plugin", "install", join(pack, "package"));
  const load = createRequire(paseo), { DaemonClient } = load("@getpaseo/client/internal/daemon-client");
  const dial = async (name, o = {}) => { const c = new DaemonClient({ url: `ws://127.0.0.1:${port}/ws`, clientId: name, clientType: "cli", reconnect: { enabled: false }, suppressSendErrors: true, ...o }); clients.push(c); await c.connect(); return c; };
  const { createMemoryDeviceKeyStore, generateDeviceKeypair } = load("@getpaseo/client");
  const owner = await dial("owner"), ask = (c, m, i = {}) => c.invokePluginRpc("slack", m, i);
  await until("the plugin", () => ask(owner, "slack.setup"));
  await ask(owner, "slack.paste", { box: "app", text: slack.appToken }); await ask(owner, "slack.paste", { box: "bot", text: slack.botToken });
  await until("a code", async () => (await ask(owner, "slack.setup")).code?.code);
  const invited = async (name, targetPermissions) => { const { token } = await owner.createAccessInvitation({ targetKind: "new_account", targetLabel: name, targetPermissions }); return dial(name, { invite: token, deviceKeyStore: createMemoryDeviceKeyStore(generateDeviceKeypair()) }); };
  const most = load("@getpaseo/protocol/access").ACCESS_PERMISSION_PRESETS.collaborator;
  const guest = await invited("guest", ["workspace.read", "daemon.read"]), works = await invited("works-here", [...most]);
  const reader = await dial("reader", { sessionPermissions: ["workspace.read", "daemon.read"] });
  const calls = [["slack.setup"], ["slack.paste", { box: "app", text: null }], ["slack.act", { do: "check" }], ["slack.act-next", { do: "check" }], ["slack.apps", { do: "drop" }], ["slack.say-who"], ["slack.claim-link"], ["slack.team-line"]];
  for (const [who, c] of [["may only read", guest], [`works here (${most.length} permissions, not daemon.manage)`, works], ["the owner, asked to only read", reader]]) for (const [m, i] of calls) {
    const answer = await ask(c, m, i).then(v => ({ got: m === "slack.setup" ? `an answer, the code ${v.code?.code ? "in it" : "not in it"}` : "an answer" }), e => ({ no: String(e.message).slice(0, 200) }));
    if (answer.got) bad++; console.log(`${who}  ${m}: ${answer.got ?? `refused (${answer.no})`}`);
  }
  console.log(`the owner still gets the code: ${!!(await ask(owner, "slack.setup")).code?.code}`);
  console.log(bad ? `${bad} calls answered` : "all refused"); process.exitCode = bad ? 1 : 0;
} catch (error) { console.error(error, (await fs.readFile(join(root, "daemon.log"), "utf8").catch(() => "")).slice(-1500)); process.exitCode = 2; }
finally { for (const c of clients) await c.close().catch(() => undefined); try { process.kill(-daemon.pid, "SIGTERM"); } catch { /* gone */ } await new Promise(r => { if (daemon.exitCode !== null) r(); daemon.once("exit", r); setTimeout(r, 8_000); }); await slack.stop?.(); await fs.rm(root, { recursive: true, force: true }); process.exit(); }
