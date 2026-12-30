// Every state of the Settings page, and a move, in a real Paseo of its own against the fake Slack (tests/support).
//   node --experimental-strip-types scripts/shots.mjs --out <dir> [--only name,name] [--password]
// Each picture is taken in three sizes and some in six; with --all, all of them in six.
// With --guide it ends once the first setup and the app's picture are through.
// With --password this Paseo asks for one (daemon.auth.password). The plugin isn't told it, and no pictures are taken.
// With --chat it takes pictures of messages in a chat instead (scripts/shots-chat.mjs), with the plugins in --with <folder,folder> beside this one.
// With --team it takes pictures of one app for a team instead: sharing one and joining one (scripts/shots-team.mjs), with a stand-in for Cloudflare.
// With --where, of the relay in a Cloudflare account they have (scripts/shots-where.mjs).
// With --quick, of the same without a token: a press at Cloudflare and one key from Slack (scripts/shots-quick.mjs).
// With --invite, of joining with a link, on both sides (scripts/shots-invite.mjs).
// With --shared <folder> (a built Follow-up), of one shared app and Follow-up as the one who gets the messages (scripts/shots-shared.mjs). --slack <folder>: this plugin from there instead, such as an older one.
// With --keys, both setups and everything on the page with the keyboard alone (scripts/shots-keys.mjs).
// With --readme, of what the README shows (scripts/shots-readme.mjs). Then: node scripts/readme-scene.mjs <dir>.
// Needs PLAYWRIGHT_CORE (a playwright-core folder), CHROMIUM (a browser binary) and the Paseo CLI (0.21 or newer) on PATH.
// Its Paseo has a temporary home, a port of its own and one agent provider, which only repeats (tests/support/echo-agent.mjs). Follow-up is a stand-in built here from
// tests/support/fake-follow-up.ts: the real one has no handover yet. All names, ids and keys are invented.
import { execFile, spawn } from "node:child_process";
import { openSync, realpathSync } from "node:fs";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { promisify } from "node:util";
import { chatShots } from "./shots-chat.mjs";
import { teamShots } from "./shots-team.mjs";
import { quickShots, told } from "./shots-quick.mjs";
import { whereShots } from "./shots-where.mjs";
import { inviteShots } from "./shots-invite.mjs";
import { sharedShots } from "./shots-shared.mjs";
import { keysRun } from "./shots-keys.mjs";
import { readmeShots } from "./shots-readme.mjs";
import { fakeCloudflare } from "../tests/support/fake-cloudflare.ts";
import { FAKE_APP, FAKE_DEVELOPER, FAKE_DM, FAKE_TEAM, dmEvent, fakeSlack, pressPayload } from "../tests/support/fake-slack.ts";

const exec = promisify(execFile), sleep = ms => new Promise(r => setTimeout(r, ms));
const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
/** `--two-hosts`: a second computer, made up and away, is in the list too. Then Paseo puts the page into a card with the computer's name, and its own cards lose their frames. */
const twoHosts = process.argv.includes("--two-hosts");
/** `--sharp`: the desktop pictures at twice the size and less wide, for docs/media. */
const sharp = process.argv.includes("--sharp") ? 2 : 1;
const out = resolve(arg("--out") ?? "shots"), secret = process.argv.includes("--password") ? "an-invented-password" : null, only = secret ? [] : arg("--only")?.split(",") ?? null;
const readme = process.argv.includes("--readme"), chat = readme || process.argv.includes("--chat") || process.argv.includes("--shared"), guide = process.argv.includes("--guide"), quick = process.argv.includes("--quick"), invite = process.argv.includes("--invite"), where = process.argv.includes("--where"), shared = arg("--shared"), byKeys = process.argv.includes("--keys"), beside = [shared, ...arg("--with")?.split(",") ?? []].filter(Boolean).map(d => resolve(d));
const every = process.argv.includes("--all"), repo = resolve(import.meta.dirname, "..");
await fs.mkdir(out, { recursive: true });
const root = await fs.mkdtemp(join(tmpdir(), "paseo-slack-shots-")), home = join(root, "paseo"), user = join(root, "user");
await fs.mkdir(home, { recursive: true }); await fs.mkdir(user, { recursive: true });
const port = await new Promise(done => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => done(p)); }); });
const paseo = realpathSync(process.env.PATH.split(delimiter).map(d => join(d, "paseo")).find(p => { try { return realpathSync(p); } catch { return false; } }));
const slack = await fakeSlack(), team = process.argv.includes("--team") || quick || invite || byKeys || where || !!shared, cf = team ? await fakeCloudflare() : null;
const hashed = secret && (() => { const load = createRequire(paseo); return createRequire(load.resolve("@getpaseo/server"))("bcryptjs").hashSync(secret, 12); })();
await fs.writeFile(join(user, ".gitconfig"), "[user]\n\tname = Dana Example\n");
await fs.writeFile(join(root, "host.cjs"), 'const os = require("node:os"); os.hostname = () => "dev-box"; require("node:module").syncBuiltinESMExports();\n');
await fs.writeFile(join(home, "config.json"), JSON.stringify({ pluginsEnabled: true, daemon: { listen: `127.0.0.1:${port}`, ...(hashed ? { auth: { password: hashed } } : {}), relay: { enabled: false }, mcp: { enabled: true, injectIntoAgents: true }, browserTools: { enabled: false } }, features: { webUi: { enabled: true } }, agents: { providers: { claude: { enabled: false }, codex: { enabled: false }, echo: { extends: "acp", label: "Echo", command: [process.execPath, join(repo, "tests/support/echo-agent.mjs")], env: { ECHO_LOG: join(root, "echo.log"), ECHO_GO: join(root, "go"), ECHO_SCRIPT: join(root, "script.json"), ECHO_FREE: join(root, "free") } } } } }));
// Nothing of the caller's session but its PATH: no agent id, password, sign-in or home.
const env = { PATH: process.env.PATH, LANG: "C.UTF-8", TMPDIR: tmpdir(), HOME: user, XDG_CONFIG_HOME: join(user, ".config"), CLAUDE_CONFIG_DIR: join(user, ".claude"), CODEX_HOME: join(user, ".codex"), PASEO_HOME: home, PASEO_SERVER_ID: "srv_slackshots", ...(arg("--log") ? { PASEO_LOG_LEVEL: arg("--log") } : {}), PASEO_RELAY_ENABLED: "false", PASEO_WEB_UI_ENABLED: "true",
  PASEO_DICTATION_ENABLED: "false", PASEO_VOICE_MODE_ENABLED: "false", DBUS_SESSION_BUS_ADDRESS: "disabled:", PASEO_SLACK_API: slack.base, ...(shared ? { FOLLOW_UP_SLACK_API: slack.base } : {}), ...(cf ? { PASEO_SLACK_CLOUDFLARE: cf.base, PASEO_SLACK_STEADY_MS: "20000" } : {}), NODE_OPTIONS: `--require ${join(root, "host.cjs")}` };
const log = openSync(join(out, "daemon.log"), "w");
const daemon = spawn("paseo", ["daemon", "run", "--home", home], { env, stdio: ["ignore", log, log], detached: true });
const kill = signal => { try { process.kill(-daemon.pid, signal); } catch { /* gone */ } };
/** This Paseo and everything it started, each plugin too, stands still or goes on. */
const freeze = async signal => {
  const parent = new Map(); for (const p of (await fs.readdir("/proc")).filter(p => /^\d+$/.test(p))) { const s = await fs.readFile(`/proc/${p}/stat`, "utf8").catch(() => ""); if (s) parent.set(Number(p), Number(s.slice(s.lastIndexOf(")") + 2).split(" ")[1])); }
  const mine = [daemon.pid]; for (const p of mine) for (const [c, of] of parent) if (of === p) mine.push(c);
  for (const p of mine) try { process.kill(p, signal); } catch { /* gone */ }
};
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => process.exit(1));
process.on("exit", () => kill("SIGKILL"));
const cli = async (...a) => (await exec("paseo", ["--home", home, "--json", ...a], { env, timeout: 1_200_000 })).stdout;
const until = async (what, check, ms = 30_000) => { const end = Date.now() + ms; for (let last; ;) { try { const v = await check(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw new Error(`timed out: ${what}${last ? ` (${String(last).slice(0, 200)})` : ""}`); await sleep(100); } };

/** The stand-in: `mode` says which Follow-up it plays; `taking`: whether its Assistant takes messages now. */
async function standIn() {
  const at = join(root, "follow-up");
  await fs.cp(join(repo, "server"), join(at, "server"), { recursive: true }); await fs.cp(join(repo, "shared"), join(at, "shared"), { recursive: true });
  for (const f of ["fake-slack.ts", "fake-follow-up.ts"]) await fs.writeFile(join(at, "server", f), (await fs.readFile(join(repo, "tests/support", f), "utf8")).replaceAll("../../server/", "./").replaceAll("../../shared/", "../shared/"));
  await fs.copyFile(join(repo, "package.json"), join(at, "package.json"));
  await fs.writeFile(join(at, "paseo-plugin.json"), JSON.stringify({ id: "follow-up", name: "Follow-up", requirements: { paseo: ">=0.21.0" } }));
  await fs.writeFile(join(at, "index.server.ts"), `
import { existsSync } from "node:fs"; import { defineRpc } from "@getpaseo/plugin"; import { z } from "zod";
import { FakeFollowUp } from "./server/fake-follow-up.ts"; import { handoverAnswer, handoverInput, savedSchema } from "./shared/contract.ts";
export default function contribute(server) {
  let mode = "none", taking = true; const got = [];
  const it = new FakeFollowUp({ home: ${JSON.stringify(home)}, base: ${JSON.stringify(slack.base)}, onMessage: d => { got.push(d.ts); }, log: l => console.error(l) });
  server.handle(defineRpc({ name: "test.do", input: z.object({ mode: z.string().optional(), taking: z.boolean().optional(), keys: z.any().optional(), from: z.string().optional() }), output: z.any() }), async i => {
    mode = i.mode ?? mode; taking = i.taking ?? taking;
    if (i.keys) { await it.setUp(i.keys, i.from); it.start(); }
    return { got, state: it.state() };
  });
  server.handle(defineRpc({ name: "follow.slack-in", input: z.any(), output: savedSchema }), d => { if (!taking) throw new Error("busy"); if (mode === "none") { got.push(d.ts); return { saved: true }; } return it.chat(d); });
  server.handle(defineRpc({ name: "follow.slack-status", input: z.any(), output: z.any() }), () => { if (mode === "unasked") throw new Error("starting"); return { connected: mode !== "none" }; });
  if (!existsSync(${JSON.stringify(join(root, "older"))})) server.handle(defineRpc({ name: "follow.slack-handover", input: handoverInput, output: handoverAnswer }), i => { if (mode === "none") return { has: false, app: null, team: null, given: null }; if (mode === "unasked") throw new Error("starting"); return it.handover(i); });
  return () => it.stop();
}
`);
  return at;
}
/** A plugin with something for the message menu, and nothing else. */
async function menuStandIn() {
  const at = join(root, "send-to-paseo"); await fs.mkdir(at);
  await fs.writeFile(join(at, "package.json"), JSON.stringify({ name: "stand-in", version: "1.0.0", type: "module" }));
  await fs.writeFile(join(at, "paseo-plugin.json"), JSON.stringify({ id: "send-to-paseo", name: "Send to Paseo", requirements: { paseo: ">=0.21.0" } }));
  await fs.writeFile(join(at, "index.server.ts"), `import { defineRpc } from "@getpaseo/plugin"; import { z } from "zod";
export default server => { server.handle(defineRpc({ name: "stp.menu", input: z.any(), output: z.any() }), i => ({ ack: { response_action: "clear", heard: i.person.user } })); return () => {}; };\n`);
  return at;
}

const results = [];
let browser, client;
try {
  await until("the daemon", () => cli("plugin", "ls"), 90_000);
  const pack = join(root, "pack"); await fs.mkdir(pack);
  const [{ filename }] = JSON.parse((await exec("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", pack], { cwd: resolve(arg("--slack") ?? repo) })).stdout);
  await exec("tar", ["-xzf", join(pack, filename), "-C", pack]);
  // Six pictures of a relay that is being made take longer than Cloudflare gets for one answer, on a busy computer.
  if (!arg("--slack")) { const at = join(pack, "package/server/relay/cloudflare-api.ts"), code = await fs.readFile(at, "utf8"), longer = code.replace("TIMEOUT_MS = 30_000", "TIMEOUT_MS = 600_000"); if (longer === code) throw new Error("no TIMEOUT_MS to lengthen"); await fs.writeFile(at, longer); }
  for (const at of [join(pack, "package"), ...chat ? beside : [await standIn(), await menuStandIn()]]) await cli("plugin", "install", at);
  const load = createRequire(paseo), { DaemonClient } = load("@getpaseo/client/internal/daemon-client");
  const dial = o => new DaemonClient({ url: `ws://127.0.0.1:${port}/ws`, clientId: "slack-shots", clientType: "cli", reconnect: { enabled: false }, suppressSendErrors: true, ...o });
  if (secret) { const stranger = dial({ clientId: "nobody" }); const refused = await stranger.connect().then(() => null, e => String(e.message ?? e)); await stranger.close().catch(() => undefined); console.log("without the password:", refused); results.push({ check: "this Paseo refuses a client without the password", ok: !!refused }); }
  client = dial(secret ? { password: secret } : {});
  await client.connect();
  const call = (m, i = {}) => client.invokePluginRpc("slack", m, i), other = async (i = {}) => chat || client.invokePluginRpc("follow-up", "test.do", i);
  await until("the plugins", async () => await call("slack.setup") && await other(), 90_000);
  const setup = () => call("slack.setup", { fresh: true }), act = i => call("slack.act", i);
  const { chromium } = createRequire(join(process.env.PLAYWRIGHT_CORE, "package.json"))(process.env.PLAYWRIGHT_CORE);
  // A font with a bold of its own, whatever this computer takes for the system's.
  const fonts = join(root, "fonts.conf");
  await fs.writeFile(fonts, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><include ignore_missing="yes">/etc/fonts/fonts.conf</include><selectfont><rejectfont><pattern><patelt name="family"><string>WenQuanYi Zen Hei</string></patelt></pattern></rejectfont></selectfont></fontconfig>`);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--no-sandbox"], env: { ...process.env, FONTCONFIG_FILE: fonts } });
  const pages = [];
  for (const [name, viewport, colorScheme, scale] of [["1440-light", { width: sharp > 1 ? 1180 : 1440, height: 1000 }, "light", sharp], ["1440-dark", { width: sharp > 1 ? 1180 : 1440, height: 1000 }, "dark", sharp], ["phone-dark", { width: 390, height: 844 }, "dark", 2], ["2560-light", { width: 2560, height: 1300 }, "light", 1], ["2560-dark", { width: 2560, height: 1300 }, "dark", 1], ["phone-light", { width: 390, height: 844 }, "light", 2]]) {
    const context = await browser.newContext({ viewport, colorScheme, deviceScaleFactor: scale, reducedMotion: "reduce" });
    // Never a page outside this computer.
    await context.route(u => !["127.0.0.1", "localhost"].includes(u.hostname), r => r.abort());
    await context.addInitScript(theme => { try { localStorage.setItem("@paseo:onboarding", JSON.stringify({ completedAt: "2026-03-04T09:00:00.000Z" })); localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); localStorage.setItem("@paseo:app-settings", JSON.stringify({ theme })); } catch { /* none */ } }, colorScheme);
    if (quick) await context.routeWebSocket(/\/ws/, ws => { const there = ws.connectToServer(); ws.onMessage(m => there.send(m)); there.onMessage(m => ws.send(told.words && typeof m === "string" ? m.replaceAll(told.words[0], told.words[1]) : m)); });
    if (twoHosts) await context.addInitScript(all => { try { localStorage.setItem("@paseo:daemon-registry", all); } catch { /* none */ } }, JSON.stringify([["srv_slackshots", "dev-box", `127.0.0.1:${port}`], ["srv_madeup", "studio", "127.0.0.1:9"]].map(([serverId, label, endpoint]) => ({ serverId, label, connections: [{ id: `direct:${endpoint}`, type: "directTcp", endpoint }], preferredConnectionId: `direct:${endpoint}`, createdAt: "2026-03-04T09:00:00.000Z", updatedAt: "2026-03-04T09:00:00.000Z" }))));
    pages.push({ name, page: await context.newPage(), scale });
  }
  const url = `http://127.0.0.1:${port}/settings/hosts/srv_slackshots/plugins/slack/settings`;
  const keys = [slack.appToken, slack.botToken];
  /** Paseo's own Details, below the plugin's page, names the folder this copy is installed from. That is no part of it. */
  const plain = page => page.evaluate(() => { for (const e of document.querySelectorAll("*")) if (!e.children.length && e.textContent === "Details") { let at = e; while (at.parentElement && !at.textContent.includes("Source")) at = at.parentElement; if (at.textContent.length < 400) at.style.visibility = "hidden"; } });
  /** One state in several sizes at once, the setup's own in all six. `marks`: what to look at. `before`: what a person does on the page first. */
  const shot = async (name, wait, marks, before, all = false) => {
    // The short way goes on from the pages of the states before, so with --only they are opened too, in one size.
    const skip = !!only && !only.includes(name); if (skip && !quick && !invite && !where) return;
    await Promise.all(pages.slice(0, skip ? 1 : all || every ? 6 : 3).map(async ({ name: size, page, scale }) => {
      const id = i => page.getByTestId(i).filter({ visible: true }).first();
      try {
        // On a very busy computer Paseo gives up on a plugin's page now and then, and only opening it again helps.
        for (let tries = 1; wait; tries++) { try { await page.goto(url); await id(wait).waitFor({ timeout: 30_000 }); break; } catch (error) { if (tries === 3) throw error; } }
        if (before) await before(page, id);
        if (skip) return;
        await page.waitForTimeout(400); await plain(page);
        await id(marks[0]).evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(150);
        const boxes = [];
        for (const m of marks) { const b = await id(m).boundingBox(); if (b) boxes.push([b.x - 5, b.y - 5, b.width + 10, b.height + 10].map(v => Math.max(0, Math.round(v * scale))).join(",")); }
        const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        const leak = await page.evaluate(k => { const t = [document.body.innerText, ...[...document.querySelectorAll("input,textarea")].map(e => e.value)].join("\n"); return k.some(x => t.includes(x)); }, keys);
        await page.screenshot({ path: join(out, `${name}-${size}.png`) });
        results.push({ shot: `${name}-${size}`, ok: !wide && !leak, wide, leak, boxes });
      } catch (error) { await page.screenshot({ path: join(out, `${name}-${size}-FAILED.png`) }).catch(() => undefined); results.push({ shot: `${name}-${size}`, ok: false, why: String(error).slice(0, 300), boxes: [] }); }
    }));
    console.log("shot", name, results.filter(r => r.shot?.startsWith(`${name}-`)).map(r => r.ok ? "ok" : `NOT OK ${r.why ?? (r.leak ? "a key on the page" : "wider than the page")}`).join(", "));
  };
  /** What a person presses, one after the other, from the page as it opens. */
  const at = (...ids) => async (_page, id) => { for (const i of ids) await id(i).click(); };
  /** Opens the list of agents: the select's own menu, then "An agent" or "Another agent". */
  const pickAgent = async (page, id) => { await id("slack-go-who").click(); await id("slack-chat").getByRole("button").first().click(); await page.getByText(/^(An|Another) agent$/).filter({ visible: true }).last().click(); await id("slack-agents").waitFor(); await page.waitForTimeout(300); };
  const check = (what, ok) => { results.push({ check: what, ok: !!ok }); console.log(ok ? "ok  " : "FAIL", what); };

  states: {
  if (shared) { await sharedShots({ at, out, slack, cf, cli, call, act, setup, until, sleep, check, shot, keys, client, root, home, pages, port, results }); break states; }
  if (readme) { await readmeShots({ slack, call, act, setup, until, sleep, check, results, browser, pages, plain, url, client, cli, root, home, port, out, exec }); break states; }
  if (chat) { await chatShots({ slack, call, act, setup, until, sleep, check, results, pages, client, cli, root, home, port, out, exec }); break states; }
  if (quick) { await quickShots({ at, out, slack, cf, act, setup, until, check, shot, keys, call, home, pages, cli, root, exec }); break states; }
  if (where) { await whereShots({ at, slack, cf, act, setup, until, check, shot, keys, pages }); break states; }
  if (invite) { await inviteShots({ at, out, slack, cf, act, setup, until, check, shot, keys, call, home, pages, cli, root }); break states; }
  if (byKeys) { await keysRun({ slack, cf, act, setup, until, check, results, pages, url, out, cli, root, exec, plain }); break states; }
  if (team) { await teamShots({ at, out, slack, cf, act, setup, until, sleep, check, shot, keys, client, cli, root, home, exec, pages, still: freeze }); break states; }
  // A new app.
  { const p = await pages[0].page.context().newPage(); await p.setContent('<body style="margin:0;width:900px;height:640px;background:linear-gradient(120deg,#f4b860,#c83e4d)"><div style="position:absolute;left:290px;top:160px;width:320px;height:320px;border-radius:50%;background:#fff"></div></body>'); await fs.writeFile(join(root, "mine.png"), await p.screenshot({ clip: { x: 0, y: 0, width: 900, height: 640 } })); await p.close(); }
  check("nothing set up: no call to Slack, no connection, no files", slack.calls.length === 0 && !(await fs.readdir(join(home, "plugin-data", "slack")).catch(() => [])).some(f => /token|lock|inbox/.test(f)));
  const nameIt = async (page, id, name) => { await page.getByLabel("Name on the app").filter({ visible: true }).first().fill(name); await until("saved", async () => (await setup()).name === name); await page.waitForTimeout(500); };
  await shot("ways", "slack-ways", ["slack-ways"], undefined, true);
  const me = at("slack-me-open");
  await shot("step-1", "slack-ways", ["slack-step-1"], me, true);
  // Pressing Create opens Slack and the next step at once.
  await shot("step-2", "slack-ways", ["slack-step-2"], async (page, id) => {
    await me(page, id); await nameIt(page, id, "Dana"); const [opened] = await Promise.all([page.waitForEvent("popup"), id("slack-create").click()]); await opened.close(); await id("slack-box-app").waitFor();
    await id("slack-step-back").click(); await id("slack-made").click(); await id("slack-box-app").waitFor();
  }, true);
  await shot("new-text", "slack-ways", ["slack-manifest"], at("slack-me-open", "slack-manifest-fold"));
  await shot("no-agent-part", "slack-ways", ["slack-plain", "slack-manifest"], at("slack-me-open", "slack-plain-switch", "slack-manifest-fold"));
  // Without a name Slack takes, the button asks first; a name in other letters says what it becomes.
  await shot("no-name", "slack-ways", ["slack-no-name"], async (page, id) => {
    await me(page, id); await nameIt(page, id, ""); await id("slack-create").click(); await id("slack-no-name").waitFor();
    await id("slack-add-name").click(); await id("slack-no-name").waitFor({ state: "hidden" });
    if (await page.evaluate(() => document.activeElement?.getAttribute("aria-label")) !== "Name on the app") throw new Error("the name field isn't focused");
    await id("slack-create").click(); const [opened] = await Promise.all([page.waitForEvent("popup"), id("slack-create-nameless").click()]); await opened.close();
    await id("slack-step-back").click(); await id("slack-create").click(); await id("slack-no-name").waitFor();
  });
  await shot("name-in-other-letters", "slack-ways", ["slack-name-note"], async (page, id) => { await me(page, id); await nameIt(page, id, "\u05e0\u05d5\u05e2\u05d4"); });
  await shot("name-with-an-accent", "slack-ways", ["slack-name-note", "slack-create"], async (page, id) => { await me(page, id); await nameIt(page, id, "Jos\u00e9"); });
  await act({ do: "name", name: "Dana" });
  await shot("wrong-token", "slack-ways", ["slack-box-app"], async (page, id) => { await me(page, id); await id("slack-made").click(); await page.getByLabel("App-level token").filter({ visible: true }).first().fill(`xoxp-1111111111-${"b".repeat(24)}`); await id("slack-box-app").getByText("user token").waitFor(); });
  await call("slack.paste", { box: "app", text: slack.appToken });
  await shot("step-3", "slack-setup", ["slack-step-3"], async (page, id) => {
    const [opened] = await Promise.all([page.waitForEvent("popup"), id("slack-open-install").click()]); await opened.close();
  }, true);
  check("the button in step 3 opens this very app's Install App page", (await setup()).pages.install === `https://api.slack.com/apps/${FAKE_APP}/install-on-team`);
  await call("slack.paste", { box: "bot", text: slack.botToken });
  const open = async () => (await until("a code", async () => { const s = await setup(); return s.state === "connected" && s.code?.code && s; })).code.code;
  let code = await open();
  await shot("step-4", "slack-code", ["slack-step-4"], undefined, true);
  slack.push("events_api", dmEvent(code === "AAAAAA" ? "BBBBBB" : "AAAAAA", { user: "U0STRANGER9" }));
  await until("the wrong code counted", async () => (await setup()).code.left === 4);
  await shot("wrong-code", "slack-code", ["slack-code-wrong"]);
  await cli("plugin", "reload", "slack");
  await until("the code gone", async () => (await setup()).code?.state === "expired");
  await shot("code-over", "slack-new-code", ["slack-new-code"]);
  await act({ do: "code" }); code = await open();
  slack.say(code);
  await until("paired", async () => (await setup()).person?.user === FAKE_DEVELOPER);
  await until("the first answer", () => slack.posts().length === 1);
  await shot("nobody-takes", "slack-rows", ["slack-status", "slack-rows"], undefined, true);
  await shot("who-nobody", "slack-rows", ["slack-who"], at("slack-go-who"));
  // The app's picture: a ready-made one, their own, and one press that saves it and opens the app's page.
  const folded = async (page, id) => { await at("slack-go-look")(page, id); await id("slack-picture-save").waitFor(); };
  await shot("picture", "slack-rows", ["slack-picture"], folded, true);
  await shot("picture-own", "slack-rows", ["slack-picture"], async (page, id) => {
    await folded(page, id);
    const choose = async (name, mimeType, buffer) => { const [asked] = await Promise.all([page.waitForEvent("filechooser"), id("slack-picture-pick").click()]); await asked.setFiles({ name, mimeType, buffer }); };
    await choose("notes.png", "image/png", Buffer.from("no picture")); await page.getByText("couldn't be read as a picture").waitFor();
    await choose("mine.png", "image/png", await fs.readFile(join(root, "mine.png"))); await id("slack-picture-own").waitFor();
    const [file, opened] = await Promise.all([page.waitForEvent("download"), page.waitForEvent("popup"), id("slack-picture-save").click()]); await opened.close();
    const png = await fs.readFile(await file.path()), size = [png.readUInt32BE(16), png.readUInt32BE(20)];
    if (size.join() !== "1024,1024" || file.suggestedFilename() !== "paseo-slack-picture.png") throw new Error(`saved ${file.suggestedFilename()}, ${size}`);
  }, true);
  if (guide) break states;
  await call("slack.take", { v: 1, plugin: "follow-up", label: "Follow-up's Assistant", chat: "follow.slack-in" });
  const kept = slack.say("Is the deploy done?");
  await until("it waits", async () => (await setup()).waiting.count === 1);
  await shot("waiting", "slack-rows", ["slack-status"]);
  await act({ do: "chat", plugin: "follow-up" });
  await until("passed on through Paseo", async () => (await other()).got.includes(kept));
  check("a kept message reaches the chosen plugin once", (await other()).got.filter(t => t === kept).length === 1);
  await until("nothing waits", async () => (await setup()).waiting.count === 0);
  await shot("connected", "slack-rows", ["slack-status", "slack-rows"], undefined, true);
  // With two computers Paseo has no Details under the page.
  for (const { name, page } of pages.slice(0, 3)) {
    const gap = await page.evaluate(() => { const rows = [...document.querySelectorAll('[data-testid="slack-rows"]')].at(-1).getBoundingClientRect(), after = [...document.querySelectorAll("*")].filter(e => !e.children.length && e.textContent === "Details").map(e => e.getBoundingClientRect()).find(b => b.height && b.top >= rows.bottom - 1); return after ? Math.round(after.top - rows.bottom) : null; });
    check(`Paseo's own Details keeps its distance (${name}: ${gap ?? "none there"})`, twoHosts ? gap === null : gap !== null && gap >= 20);
  }
  await shot("who", "slack-rows", ["slack-who"], at("slack-go-who"), true);
  // An app from before is no agent in Slack yet: what to do, and what the page says once Slack has the permission.
  await shot("make-agent", "slack-rows", ["slack-agent", "slack-agent-once"], at("slack-go-agent"), true);
  // The row is gone once it is one, so the page has to be open in every size before Slack has the permission.
  let ready = 0; await shot("is-agent", "slack-rows", ["slack-agent-is"], async (page, id) => {
    await id("slack-go-agent").click(); await id("slack-agent-check").waitFor(); ready++; await until("every page is open", () => ready >= 3, 60_000);
    if (!slack.scopes.includes("assistant:write")) slack.scopes.push("assistant:write"); await id("slack-agent-check").click(); await id("slack-agent-is").waitFor();
  });
  if (!slack.scopes.includes("assistant:write")) slack.scopes.push("assistant:write"); await act({ do: "check" }); check("an agent has no row for it any more", (await setup()).agent?.is);
  await shot("help", "slack-rows", ["slack-help-now", "slack-help-steps", "slack-tokens"], at("slack-go-help"), true);
  await shot("drop", "slack-rows", ["slack-drop"], at("slack-go-drop"), true);
  await shot("drop-mine", "slack-rows", ["slack-drop-now"], at("slack-go-drop", "slack-drop-now-go"), true);
  await other({ taking: false });
  slack.say("one it can't read");
  await until("set aside", async () => (await setup()).waiting.refused === 1, 60_000);
  await shot("refused-message", "slack-refused", ["slack-refused", "slack-let-go"]);
  await other({ taking: true }); await act({ do: "let-go" });
  check("letting go of it leaves nothing", (await setup()).waiting.refused === 0);
  await call("slack.take", { v: 1, plugin: "send-to-paseo", label: "Send to Paseo", menu: "stp.menu" });
  await act({ do: "menu", plugin: "send-to-paseo" });
  await shot("menu-todo", "slack-once", ["slack-once"]);
  await shot("menu-permission", "slack-once", ["slack-menu-needs"], at("slack-go-who"));
  slack.scopes.push("commands"); await act({ do: "check" });
  await until("the permission seen", async () => !(await setup()).menuNeeds);
  await shot("menu", "slack-rows", ["slack-chat", "slack-menu"], at("slack-go-who"));
  const press = slack.push("interactive", { type: "message_action", callback_id: "send_to_paseo", trigger_id: "1.2.a", api_app_id: FAKE_APP, user: { id: FAKE_DEVELOPER, team_id: FAKE_TEAM.id }, team: { id: FAKE_TEAM.id }, channel: { id: "C0ACME0001" }, message: { ts: "1700000001.000100", text: "x" } });
  await until("the menu answered", () => slack.acks().includes(press), 5_000);
  check("the menu's answer comes from the chosen plugin", slack.answers.get(press)?.heard === FAKE_DEVELOPER);

  // An agent gets the messages: real turns of an agent that only repeats.
  const dir = join(root, "site"); await fs.mkdir(dir); await exec("git", ["init", "-q", dir]);
  await call("slack.agents").then(r => check("no agent yet: an empty list", r.agents.length === 0));
  await shot("no-agents", "slack-rows", ["slack-agents"], pickAgent);
  const run = async title => { const r = JSON.parse(await cli("run", "--provider", "echo", "--title", title, "--cwd", dir, "hello")); return r.agentId ?? r.id; };
  const one = await run("Site helper for the shop, the blog and everything around them"); const [two, three] = [await run("Release notes"), await run("Fix the login page")];
  await until("the list", async () => (await call("slack.agents")).agents.length === 3);
  await shot("agents", "slack-rows", ["slack-chat", "slack-agents"], pickAgent);
  await shot("agents-find", "slack-rows", ["slack-agents"], async (page, id) => { await pickAgent(page, id); await id("slack-agent-find").fill("login"); await id(`slack-agent-${one}`).waitFor({ state: "hidden" }); });
  // The Home tab: switched off in an app from before, then on.
  const homes = () => slack.calls.filter(c => c.method === "views.publish").map(c => JSON.stringify(c.body.view)), says = words => until(`Home: ${words}`, () => words.test(homes().at(-1) ?? ""), 60_000);
  slack.fail("views.publish", { error: "not_enabled" }, 1_000);
  await act({ do: "chat", plugin: null, agent: one });
  await until("seen to be off", async () => (await setup()).homeOff, 60_000); await shot("home-off", "slack-rows", ["slack-home-off"], at("slack-go-look"), true);
  slack.fail("views.publish", { error: "not_enabled" }, 0); await until("on again", async () => !(await setup()).homeOff, 60_000); await says(/answers your new messages here/);
  check("the Home tab opens the chosen agent on this computer", homes().at(-1).includes(`#h/srv_slackshots/agent/${one}`));

  const tools = async () => (await fs.readFile(join(root, "echo.log"), "utf8")).trim().split("\n").map(l => JSON.parse(l).tools);
  await until("its session opened again with the tools", async () => (await tools()).some(t => t.includes("slack_send") && t.includes("slack_ask")));
  // Sessions Paseo opens only to look at the provider have no tools at all.
  const real = (await tools()).filter(t => t.length);
  check(`only that agent got them (${real.map(t => t.length).join(" ")})`, real.filter(t => t.includes("slack_send")).length === 1 && real.every(t => t.includes("slack_setup")));
  await shot("agent", "slack-rows", ["slack-who"], at("slack-go-who"));
  const answers = () => slack.dm.filter(m => m.bot_id), answered = words => until(`"${words}"`, () => answers().find(m => m.text === words), 40_000);
  const q = slack.say("How is the site?"), a = await answered("Echo: How is the site?");
  check("the agent's answer is in the thread of the message", a.thread_ts === q);
  slack.say("/status of the site"); await answered("Echo: /status of the site"); check("a message that starts with a slash is words, not a command", true);
  const said = answers().length;
  await cli("send", one, "typed in Paseo"); await sleep(1_500);
  check("a turn that Paseo started posts nothing", answers().length === said);
  slack.say("please wait"); await until("it runs", async () => (await client.fetchAgent(one)).agent.status === "running");
  await client.sendAgentMessage(one, "from Paseo, in the middle", { activeTurnBehavior: "queue" });
  slack.say("behind it"); await sleep(4_000); await fs.writeFile(join(root, "go"), "");
  await until("all done", async () => { const x = (await client.fetchAgent(one)).agent; return x.status === "idle" && !x.nextTurnPending; }); await sleep(1_500);
  const rows = (await client.fetchAgentTimeline(one, { direction: "tail", limit: 200 })).entries, of = w => rows.find(r => r.item.type === "user_message" && r.item.text.includes(w))?.turnId;
  const mixed = of("behind it") === of("in the middle");
  console.log("turns:", { slack: of("please wait"), paseo: of("in the middle"), behind: of("behind it") });
  const done = "This is done, but the answer is only in Paseo.";
  check("a turn with Paseo's words in it gets the line instead of its answer", answers().some(m => m.text === done) === mixed);
  check("the turn Slack started is answered, the one with Paseo's words in it isn't", answers().some(m => m.text === "Echo: please wait") && answers().some(m => m.text === "Echo: behind it") === !mixed && !answers().some(m => /in the middle/.test(m.text)));
  await fs.rm(join(root, "go"));
  const t = slack.say("use the tool"); await answered("From the tool"); await sleep(2_000);
  check("what it wrote with the tool is there once, and nothing on top", answers().filter(m => m.thread_ts === t).length === 1);
  slack.say("say nothing"); await answered("This is done, but it ended without an answer in words. Paseo shows what was done."); check("a turn without a word gets a line", true);
  const ok = slack.say("this needs an OK"), began = Date.now();
  await until("the line about the OK", () => answers().find(m => m.text === "I need your OK in Paseo before I can go on." && m.thread_ts === ok), 100_000);
  check(`an agent that waits for an OK says so after a minute (${Math.round((Date.now() - began) / 1000)} s)`, Date.now() - began > 58_000);
  const pending = (await client.fetchAgent(one)).agent.pendingPermissions[0]; await client.respondToPermission(one, pending.id, { behavior: "allow" }); await answered("Echo: this needs an OK"); check("and answers once it has it", true);
  slack.say("ask me"); const asked = await answered("Which one?\nStaging / Live"), button = slack.posts().at(-1).body.blocks.at(-1).elements[1];
  await sleep(1_500); slack.push("interactive", pressPayload(button.value, { ts: asked.ts })); await answered("Echo: you chose Live");
  check("a pressed button reaches the agent, and its answer comes back", slack.posts().some(p => p.method === "chat.update" && /You chose: Live/.test(p.body.text)));
  // Somebody else is chosen: a thread stays with whoever is in it.
  const got = async (agent, w) => (await client.fetchAgentTimeline(agent, { direction: "tail", limit: 200 })).entries.some(r => r.item.type === "user_message" && r.item.text.startsWith(w));
  await act({ do: "chat", plugin: null, agent: three }); const third = slack.say("for the third"); await answered("Echo: for the third");
  await act({ do: "chat", plugin: null, agent: two }); await shot("threads-stay", "slack-rows", ["slack-who"], at("slack-go-who"));
  slack.say("still the first", { thread_ts: q }); const still = await answered("Echo: still the first"); slack.say("for the second"); await answered("Echo: for the second");
  check("a reply reaches the agent in the thread, a new message the chosen one", still.thread_ts === q && await got(one, "still the first") && !await got(two, "still the first") && await got(two, "for the second") && !await got(one, "for the second"));
  slack.say("use the tool", { thread_ts: q }); await until("the tool in the old thread", () => answers().some(m => m.text === "From the tool" && m.thread_ts === q)); check("an agent that isn't chosen any more writes in its own thread", true);
  await client.archiveAgent(three); slack.say("are you there", { thread_ts: third }); await answered("Echo: are you there"); await until("the line", () => answers().some(m => m.text === "Fix the login page isn't there any more. Release notes answers in this thread from now on." && m.thread_ts === third));
  check("the thread of an archived agent goes to the chosen one, and the thread says so", await got(two, "are you there"));
  await act({ do: "chat", plugin: null, agent: one });
  await cli("agent", "update", one, "--name", "Shop site");
  slack.say("please wait"); await until("it runs again", async () => (await client.fetchAgent(one)).agent.status === "running");
  await cli("plugin", "reload", "slack"); await fs.writeFile(join(root, "go"), "");
  await until("the answer after a reload", () => answers().filter(m => m.text === "Echo: please wait").length === 2, 40_000);
  check("an answer that ended while the plugin was reloaded comes once", true);
  await says(/"Shop site"/); check("the Home tab has the agent's new name", true);
  await client.archiveAgent(one); slack.say("anybody there?");
  await until("it waits", async () => { const s = await setup(); return s.waiting.count === 1 && !s.chat.there; });
  await says(/chat is archived/); check("the Home tab says that its chat is archived, without a button", !homes().at(-1).includes("button"));
  await shot("agent-gone", "slack-choose", ["slack-status"]);
  await until("connected still", async () => (await setup()).state === "connected");
  await act({ do: "chat", plugin: "follow-up" }); await until("the plugin has it", async () => (await setup()).waiting.count === 0);

  slack.connections = 2;
  for (const n of [1, 2]) { const had = slack.sockets.length; slack.disconnect(); await until(`hello ${n} with two connections`, () => slack.sockets.length > had && slack.open() === 1); await sleep(300); }
  await until("the other one noticed", async () => (await setup()).others);
  await shot("others", "slack-others", ["slack-others"]);
  slack.connections = null;
  slack.fail("apps.connections.open", { error: "ratelimited" }, 1e6); slack.disconnect();
  await until("reconnecting", async () => (await setup()).state === "backoff");
  await shot("reconnecting", "slack-status", ["slack-status"]);
  slack.fail("apps.connections.open", {}, 0);
  await act({ do: "disconnect" });
  await says(/No agent answers here yet/); check("after disconnecting the Home tab names nobody", true); await fs.writeFile(join(out, "home.json"), JSON.stringify([...new Set(homes())].map(v => JSON.parse(v)), null, 1));
  const left = (await fs.readdir(join(home, "plugin-data", "slack"))).filter(f => /token|lock/.test(f));
  check("disconnected: no keys, no lock, no connection", left.length === 0 && slack.open() === 0);

  // An app Follow-up has. The first part settled this app here; for the second it is Follow-up's from the start.
  await fs.rm(join(home, "plugin-data", "slack-line"), { recursive: true, force: true });
  slack.scopes.pop();
  // An older Follow-up has no handover at all: its status alone says that it is connected.
  await fs.writeFile(join(root, "older"), ""); await cli("plugin", "reload", "follow-up"); await until("the older one", () => other({ mode: "old" }));
  await until("seen as older", async () => (await setup()).move.state === "old");
  await shot("older-follow-up", "slack-ways", ["slack-move"], at("slack-move-open"));
  const refused = await (async () => { await call("slack.paste", { box: "app", text: slack.appToken }); return call("slack.paste", { box: "bot", text: slack.botToken }); })();
  check("an app an older Follow-up has is refused, with no connection", refused.answer.ok === false && slack.open() === 0);
  for (const box of ["app", "bot"]) await call("slack.paste", { box, text: null });
  await fs.rm(join(root, "older")); await cli("plugin", "reload", "follow-up"); await until("the newer one", () => other());
  await other({ mode: "new", keys: { appToken: slack.appToken, botToken: slack.botToken }, from: slack.say("before") });
  await until("Follow-up connected", async () => (await other()).state === "connected");
  await other({ mode: "unasked" }); await setup(); await shot("unasked", "slack-ways", ["slack-move"], at("slack-move-open"));
  await other({ mode: "new" }); await setup();
  await shot("move-ways", "slack-move-open", ["slack-ways"], undefined, true); await shot("move", "slack-move-open", ["slack-move"], at("slack-move-open"));
  slack.fail("auth.test", { error: "internal_error", status: 500 }, 1);
  await act({ do: "move" });
  await until("the move failed", async () => (await setup()).move.state === "failed");
  await until("Follow-up has it again", async () => (await other()).state === "connected");
  await shot("move-failed", "slack-move-failed", ["slack-move-failed", "slack-move-here"]);
  slack.holdHello(true);
  await act({ do: "move" });
  const during = slack.say("written during the move");
  await shot("moving", "slack-moving", ["slack-moving"]);
  slack.holdHello(false); for (const s of slack.sockets) s.close();
  await until("moved", async () => (await setup()).move.state === "moved" && (await setup()).state === "connected", 60_000);
  await until("what was written meanwhile", async () => (await other()).got.includes(during));
  check("after the move: one connection, the message written meanwhile came once", slack.open() === 1 && (await other()).got.filter(t => t === during).length === 1);
  await shot("moved", "slack-rows", ["slack-status"]);
  await shot("way-back", "slack-rows", ["slack-drop-back"], at("slack-go-drop"));
  await act({ do: "move-back" });
  await until("back in Follow-up", async () => (await setup()).move.state === "found" && (await other()).state === "connected", 60_000);
  const after = slack.say("after the way back");
  await until("heard there", async () => (await other()).got.includes(after));
  check("after the way back: one connection", slack.open() === 1);
  await act({ do: "move" });
  await until("moved again", async () => (await setup()).state === "connected" && (await setup()).move.state === "moved", 60_000);
  slack.revoke();
  await until("refused", async () => (await setup()).state === "unauthorized");
  await shot("refused", "slack-box-app", ["slack-status"]);
  check("never more than one connection at a moment", slack.most() === 1);
  void FAKE_DM;
  }
} catch (error) { results.push({ check: "the run", ok: false, why: String(error?.stack ?? error).slice(0, 600) }); console.log("FAILED", error); } finally {
  await fs.writeFile(join(out, "results.json"), JSON.stringify(results, null, 1));
  await browser?.close(); await client?.close?.(); await cf?.close(); await slack.close();
  kill("SIGTERM"); for (let i = 0; i < 50 && daemon.exitCode === null; i++) await sleep(100);
  await fs.rm(root, { recursive: true, force: true });
}
const bad = results.filter(r => !r.ok);
console.log(bad.length ? `${bad.length} not ok` : `all ${results.length} ok`);
process.exit(bad.length ? 1 : 0);
