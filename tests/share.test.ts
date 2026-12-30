import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CODE, relayCode } from "../scripts/relay-modules.mjs";
import { runsFree } from "../server/paseo.ts";
import { cloudflareBase, CURRENT, isOlder, relayOpener, TOKEN_LINK } from "../server/relay/cloudflare-api.ts";
import { atTheirs, type Ask } from "../server/relay/names.ts";
import { whyNot } from "../server/relay/reach.ts";
import { Share } from "../server/relay/share.ts";
import { nameServer } from "./support/name-server.ts";
import { SlackService } from "../server/service.ts";
import { slackTools } from "../server/tools.ts";
import { readLine, slackSignature, utf8 } from "../shared/relay/protocol.ts";
import { FakeAgents } from "./support/fake-agents.ts";
import { ACCOUNT, fakeCloudflare, OTHER, TOKEN } from "./support/fake-cloudflare.ts";
import { dmEvent, FAKE_APP, FAKE_TEAM, fakeSlack } from "./support/fake-slack.ts";
import { DANA, OWNER, SECRET } from "./support/team.ts";
import { until } from "./support/until.ts";

async function owner(t: TestContext) {
  const cf = Object.assign(await fakeCloudflare(), { sub: "acme-example" }), slack = await fakeSlack(), logs: string[] = [], all: SlackService[] = [], homes: string[] = [];
  const paseo = async (computer: string, home?: string) => {
    if (!home) homes.push(home = await mkdtemp(join(tmpdir(), "paseo-slack-share-")));
    const s = new SlackService({ paseoHome: home, base: slack.base, cloudflare: cf.base, computer, agents: new FakeAgents(), open: u => new WebSocket(cf.here(u)) as never, call: async () => ({ status: "absent", reason: "not-installed" }) as never, backoff: { min: 5, max: 50 }, lock: { pollMs: 5 }, collect: { quiet: 0, most: 0 }, suggestName: async () => "Acme", log: l => logs.push(l) });
    all.push(s); return Object.assign(s, { home, folder: join(home, "plugin-data", "slack") });
  };
  t.after(async () => { for (const s of all) await s.stop(); await cf.close(); await slack.close(); for (const h of homes) await rm(h, { recursive: true, force: true }); });
  const x = {
    cf, slack, logs, paseo, s: await paseo("dev-box"),
    share: async () => (await x.s.setup()).share,
    async made(o: { account?: string } = {}) { await x.s.act({ do: "share", token: TOKEN, ...o }); await until("the app can be made", async () => { const v = await x.share(); if (v.trouble) throw new Error(v.trouble.problem); return v.state === "app"; }); },
    /** What Slack does with the address in the app's settings. */
    async post(words: string, who: { user: string; dm: string }, o: { secret?: string } = {}) {
      const body = JSON.stringify(dmEvent(words, { user: who.user, channel: who.dm, ts: `${Math.floor(Date.now() / 1000)}.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}` })), at = String(Math.floor(Date.now() / 1000));
      const r = await fetch(cf.here(x.address), { method: "POST", body, headers: { "x-slack-request-timestamp": at, "x-slack-signature": await slackSignature(o.secret ?? SECRET, at, utf8(body)) } });
      assert.equal(r.status, 200);
    },
    address: "",
    async app(secret = SECRET) { x.address = JSON.parse((await x.share()).manifest!).settings.event_subscriptions.request_url; await x.s.act({ do: "share-app", secret, bot: slack.botToken }); await until("a code", async () => (await x.s.setup()).relay?.state === "joining"); },
    async me() { await x.post((await x.s.setup()).relay!.code!, OWNER); await until("an account", async () => (await x.s.setup()).relay?.account === OWNER.user); await x.s.act({ do: "that-is-me", yes: true }); await until("in", async () => (await x.s.setup()).relay?.state === "connected"); await until("cleared", async () => (await x.share()).state === "done"); },
  };
  return x;
}
const kept = async (folder: string) => { let all = ""; for (const f of await readdir(folder).catch(() => [])) all += `${f}: ${await readFile(join(folder, f), "utf8").catch(() => "")}\n`; return all; };

test("the relay's code in the plugin is the code in this repository", async () => {
  assert.ok(await readFile(CODE, "utf8") === await relayCode(), "old: run node scripts/relay-modules.mjs");
});
test("Cloudflare's page opens with exactly two permissions, and only this computer can stand in for its API", () => {
  assert.deepEqual(JSON.parse(new URL(TOKEN_LINK).searchParams.get("permissionGroupKeys")!), [{ key: "workers_scripts", type: "edit" }, { key: "account_settings", type: "read" }]);
  for (const u of ["https://evil.example", "http://10.0.0.1:1", "nonsense"]) assert.match(cloudflareBase(u), /^https:\/\/api\.cloudflare\.com/);
  for (const u of [undefined, "https://evil.example", "http://10.0.0.1:1", "nonsense"]) assert.equal(relayOpener(u), undefined);
});
test("from a token to a teammate's first message: the relay is put there, the app is made, both join", async t => {
  const x = await owner(t);
  assert.deepEqual([(await x.share()).state, await readdir(x.s.home)], ["none", []]);
  await x.made();
  assert.deepEqual(x.cf.calls.map(c => c.replace(/slack-relay-\w+/, "R")), ["GET /accounts", "GET /workers/subdomain", "PUT /workers/scripts/R", "POST /workers/scripts/R/subdomain", "GET /workers/scripts/R/subdomain"]);
  assert.deepEqual(x.cf.metadata.bindings.map((b: any) => `${b.type} ${b.name}`), ["durable_object_namespace RELAY", "plain_text VERSION", "secret_text ADDRESS", "secret_text DOOR", "secret_text KEY", "secret_text OWNER"]);
  const v = await x.share(), m = JSON.parse(v.manifest!).settings, whole = JSON.parse(v.manifest!);
  assert.deepEqual([whole.features.shortcuts.length, whole.oauth_config.scopes.bot.includes("commands")], [1, true], "the menu from the start: adding it later means a new install for the whole team");
  assert.equal(m.socket_mode_enabled, false); assert.equal(m.interactivity.request_url, m.event_subscriptions.request_url); assert.match(m.event_subscriptions.request_url, /^https:\/\/slack-relay-\w+\.acme-example\.workers\.dev\/slack\/[0-9a-f]{64}$/);
  // The address is half of what somebody needs to write as anybody: no agent gets it.
  const told = JSON.stringify(await (slackTools(x.s)[0]! as any).execute({ do: "look" }, { agent: { id: "a" } }));
  assert.equal(told.includes(m.event_subscriptions.request_url.split("/").pop()), false);
  // Slack asks the address first whether it is one.
  x.address = m.event_subscriptions.request_url;
  assert.equal(await (await fetch(x.cf.here(x.address), { method: "POST", body: JSON.stringify({ type: "url_verification", challenge: "abc" }), headers: { "x-slack-request-timestamp": "1", "x-slack-signature": "v0=1" } })).text(), "abc");
  await x.app(); assert.equal(x.s.link.lineForTeam(), null, "not before the owner has joined");
  await x.me();
  const tool = slackTools(x.s)[0]! as any, look = await tool.execute({ do: "look" }, { agent: { id: "a" } });
  assert.equal(JSON.stringify(look).includes(x.s.link.lineForTeam()!), false); assert.match(look.text, /runs from here/);
  const w = await x.s.setup(); assert.deepEqual([w.relay!.owner, w.app, w.share.createLink, w.share.manifest], [true, FAKE_APP, null, null]);
  const line = x.s.link.lineForTeam()!, l = readLine(line)!; assert.deepEqual([l.app, l.team, l.secret], [FAKE_APP, FAKE_TEAM.id, SECRET]);
  const dana = await x.paseo("Dana's laptop");
  await dana.act({ do: "join", line }); await until("a code", async () => (await dana.setup()).relay?.state === "joining");
  await x.post((await dana.setup()).relay!.code!, DANA); await until("an account", async () => (await dana.setup()).relay?.account === DANA.user);
  await dana.act({ do: "that-is-me", yes: true }); await dana.act({ do: "chat", plugin: null, agent: "agent-one" });
  await until("asked", async () => (await x.s.setup()).relay!.team?.asking.length === 1);
  const a = (await x.s.setup()).relay!.team!.asking[0]!; assert.deepEqual([a.user, a.name], [DANA.user, "Dana's laptop"]); assert.match(a.url, new RegExp(`${DANA.user}$`), "whose account it is, to look at first");
  await x.s.act({ do: "approve", device: a.device, user: a.user }); await until("in", async () => (await dana.setup()).relay?.state === "connected");
  await x.post("Hello there", DANA);
  await until("the agent has it", () => (dana as any).agents.sent.length === 1);
  // What is kept and shown.
  const files = await kept(x.s.folder), shown = JSON.stringify([await x.s.setup(), x.logs]);
  for (const s of [TOKEN, x.slack.botToken, x.address.split("/").pop()!]) assert.equal((files + shown).includes(s), false);
  assert.equal(shown.includes(SECRET), false);
  // Stopping it: gone at Cloudflare and here, and Dana's Paseo says so.
  await assert.rejects(x.s.act({ do: "disconnect" }), /Remove the app first/);
  await x.s.act({ do: "share-stop", token: TOKEN });
  await until("she is told", async () => (await dana.setup()).relay?.state === "removed");
  assert.deepEqual([x.cf.script, x.s.link.info(), (await x.share()).state, (await x.s.setup()).person], [null, null, "none", null]);
  assert.doesNotMatch(await kept(x.s.folder), new RegExp(`relay|${SECRET}`));
});
test("an agent that runs commands without asking is known by Paseo's mark, and by its mode's name where the mark is missing", () => {
  const modes = (free?: boolean) => [{ id: "default" }, { id: "bypassPermissions", ...(free === undefined ? {} : { isUnattended: free }) }];
  assert.deepEqual([modes(true), modes(), modes(false)].map(m => runsFree({ currentModeId: "bypassPermissions", availableModes: m })), [true, true, false]);
  for (const id of ["default", null, undefined]) assert.equal(runsFree({ currentModeId: id, availableModes: modes(true) }), false);
  assert.equal(runsFree({ currentModeId: "full-access" }), true);
});
test("a restart in the middle: the address and this computer's keys are still there; a wrong signing secret can be put right", async t => {
  const x = await owner(t); await x.made();
  await x.s.stop(); x.s = await x.paseo("dev-box", x.s.home); await x.s.start();
  assert.equal((await x.share()).state, "app");
  await assert.rejects(x.s.act({ do: "share-app", secret: "short", bot: x.slack.botToken }), /signing secret/);
  await assert.rejects(x.s.act({ do: "share-app", secret: SECRET, bot: "xoxp-no" }), /bot token/);
  await x.app("ff".repeat(16));
  await x.post((await x.s.setup()).relay!.code!, OWNER);
  await until("thrown away", async () => (await x.s.setup()).relay!.why === "signature");
  await x.app(); await x.me();
  await x.s.stop(); x.s = await x.paseo("dev-box", x.s.home); await x.s.start();
  await until("connected again", async () => (await x.s.setup()).relay?.state === "connected"); assert.equal((await x.s.setup()).relay!.owner, true);
});
test("while the address doesn't answer: nothing is wrong at first, later the page says why, and the reason goes away", async t => {
  const x = await owner(t), asked: string[] = []; let ahead = 0, up = false;
  const s = new Share({ directory: x.s.folder, base: x.cf.base, now: () => Date.now() + ahead, open: u => new WebSocket(up ? x.cf.here(u) : "http://127.0.0.1:9/") as never, why: async u => { asked.push(u); return { problem: "Not found yet.", fix: "Wait." }; } });
  await s.make(TOKEN, null); await s.idle();
  assert.deepEqual([(await s.view()).state, (await s.view()).late, asked], ["starting", null, [`${x.cf.base}/`]]);
  await until("it is asked why", () => asked.length === 1); ahead = 3 * 60_000; assert.equal((await s.view()).late, null, "not late yet, and it isn't sure");
  ahead = 5 * 60_000; await s.view(); await until("a reason", async () => (await s.view()).late?.problem === "Not found yet.");
  assert.deepEqual(asked, [`${x.cf.base}/`], "asked once, not at every look");
  up = true; await until("it answers", async () => (await s.view()).state === "app", 15_000); assert.equal((await s.view()).late, null);
});
/** A relay in an account of theirs, with the servers of workers.dev and this computer's resolver beside it. The resolver remembers every no, as real ones do for up to 30 minutes. */
async function fresh(t: TestContext, how: { https?: Ask["https"]; steadyMs?: number } = {}) {
  const cf = await fakeCloudflare(), directory = await mkdtemp(join(tmpdir(), "slack-names-")), names = new Set<string>(), one = await nameServer(names), two = await nameServer(names), missing = new Set<string>(), s = { now: Date.now(), silent: false, why: 0 };
  cf.sub = "acme-example"; const resolve = (host: string) => { if (missing.has(host) || !names.has(host)) { missing.add(host); return false; } return true; };
  const by: Ask = { theirs: host => s.silent ? Promise.resolve("unknown") : atTheirs(host, async () => [one, two], 500), https: how.https ?? (async () => "unknown") };
  const share = new Share({ directory, base: cf.base, now: () => s.now, names: by, lookMs: 20, steadyMs: how.steadyMs ?? 0, open: u => new WebSocket(resolve(new URL(u).host) ? cf.here(u) : "http://127.0.0.1:9/") as never,
    why: async url => { s.why++; return whyNot(url, async () => { if (!resolve(share["file"]!.host)) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }); return { status: 404, headers: { get: () => null }, text: async () => "" }; }); } });
  t.after(async () => { await share.stop(); await cf.close(); await one.end(); await two.end(); await rm(directory, { recursive: true, force: true }); });
  await share.make(TOKEN, null); await share.idle(); const host = `${cf.script}.acme-example.workers.dev`, up = () => until("up with nobody looking", () => !!share["file"]?.up); return { share, cf, s, one, names, missing, host, directory, up };
}
test("a brand-new name is never asked for before the servers of workers.dev have it, and it goes on with nobody looking", async t => {
  const { share, s, one, names, missing, host, up } = await fresh(t); await until("they were asked some times", () => one.asked.length > 5);
  assert.equal(missing.size, 0, "this computer never asked, so nothing remembers it as missing"); assert.equal((await share.view()).state, "starting"); assert.equal(s.why, 0, "asking why would ask for the name too");
  names.add(host); await up(); assert.equal(missing.size, 0); assert.equal((await share.view()).state, "app");
  const n = one.asked.length; await new Promise(r => setTimeout(r, 100)); assert.equal(one.asked.length, n, "and then nobody is asked any more");
});
test("it goes on after Paseo was started again, too", async t => {
  const { share, cf, names, host, directory } = await fresh(t); await share.stop(); names.add(host);
  const later = new Share({ directory, base: cf.base, lookMs: 20, steadyMs: 0, open: u => new WebSocket(cf.here(u)) as never }); t.after(() => later.stop()); later.start(); await until("up", () => !!later["file"]?.up);
});
test("this computer remembers it as missing all the same: that is said at once, with how long, and it ends by itself", async t => {
  const { share, names, missing, host, up } = await fresh(t); missing.add(host); names.add(host); await until("it says why", async () => (await share.view()).late);
  const { late, state } = await share.view(); assert.equal(state, "starting"); assert.equal(late!.missing, true); assert.match(`${late!.problem} ${late!.fix}`, /can't find it yet.*up to 30 minutes.*by itself/); missing.clear(); await up(); assert.equal((await share.view()).late, null);
});
test("Cloudflare takes long to name it: only after some minutes the page says so", async t => {
  const { share, s, one } = await fresh(t); await until("asked", () => one.asked.length > 3); assert.equal((await share.view()).late, null); s.now += 5 * 60_000; assert.match((await share.view()).late!.problem, /hasn't given the address its name/);
});
test("a network where nobody can ask outside: not before a minute, then by HTTPS, and after three it is tried all the same", async t => {
  let https = 0; const x = await fresh(t, { https: async () => { https++; return "no"; } }); x.names.add(x.host); x.s.silent = true; await new Promise(r => setTimeout(r, 150)); assert.equal(https, 0); assert.equal(x.share["file"]!.up, false);
  x.s.now += 61_000; await until("by HTTPS", () => https > 1); assert.equal(x.share["file"]!.up, false); x.s.now += 2 * 60_000; await x.up();
  // Nobody said that it is there, so the page doesn't either.
  const y = await fresh(t); y.s.silent = true; y.s.now += 4 * 60_000; await until("it says why", async () => (await y.share.view()).late?.missing); const { late } = await y.share.view(); assert.doesNotMatch(late!.problem, /is there/); assert.match(late!.fix, /may still be setting it up.*30 minutes.*by itself/);
});
test("gone back or stopped while it waits: nobody asks any more", async t => {
  for (const end of ["drop", "stop"] as const) { const { share, one } = await fresh(t); await until("asked", () => one.asked.length > 1); await share[end](); await new Promise(r => setTimeout(r, 50)); const n = one.asked.length; await new Promise(r => setTimeout(r, 100)); assert.equal(one.asked.length, n, end); }
});
test("workers.dev is read back: switched off once is switched on again, and off for good is said and leaves nothing there", async t => {
  const { share, cf } = await fresh(t); await share.drop(); cf.off = 1; await share.make(TOKEN, null); await share.idle(); assert.equal(cf.on, true); assert.equal((await share.view()).state, "starting"); await share.remove(null);
  cf.off = 9; await share.make(TOKEN, null); await share.idle(); const v = await share.view(); assert.equal(v.state, "none"); assert.match(`${v.trouble!.problem} ${v.trouble!.fix}`, /workers\.dev.*company/); assert.equal(cf.script, null);
});
test("Slack is sent there only once the address has answered for a while, and a miss starts that anew", async t => {
  const x = await owner(t); let ahead = 0, up = true;
  const s = new Share({ directory: x.s.folder, base: x.cf.base, steadyMs: 60_000, now: () => Date.now() + ahead, open: u => new WebSocket(up ? x.cf.here(u) : "http://127.0.0.1:9/") as never });
  await s.make(TOKEN, null); await s.idle();
  const is = (state: string, answered: boolean) => until(`${state} ${answered}`, async () => { const v = await s.view(); return v.state === state && v.answered === answered; });
  assert.equal((await s.view()).address, null); await is("starting", true);
  up = false; await is("starting", false); ahead = 70_000; up = true; await is("starting", true); assert.equal((await s.view()).address, null, "the minute began anew");
  ahead = 140_000; await is("app", false); assert.match((await s.view()).address!, /workers\.dev\/slack\//);
});
test("while the code doesn't come, the page knows whether Slack found the relay and what came instead; nothing of it stays", async t => {
  const x = await owner(t); await x.made(); await until("the relay says so", async () => (await x.share()).slack?.asked === false);
  await x.app(); assert.deepEqual([(await x.share()).slack, (await x.share()).quiet], [{ asked: false, came: "nothing" }, false]);
  assert.match((await x.s.setup()).dmUrl!, /app_redirect\?channel=[UW]\w+&team=/);
  // As Slack's own page shows it: no word about a signature.
  const r = await fetch(x.cf.here(x.address), { method: "POST", body: JSON.stringify({ type: "url_verification", challenge: "abc" }) }); assert.equal(await r.text(), "abc");
  await until("found", async () => (await x.share()).slack?.asked === true);
  await x.post("Hi", OWNER); await until("a message", async () => (await x.share()).slack?.came === "message");
  await x.post("A2B3-C4D5", OWNER); await until("another code", async () => (await x.share()).slack?.came === "code");
  await x.s.act({ do: "code" }); await until("a new code", async () => (await x.s.setup()).relay?.state === "joining"); assert.equal((await x.share()).slack!.came, "nothing", "only what came since this code");
  await x.me(); await until("done", async () => (await x.share()).state === "done"); assert.equal((await x.share()).slack, null);
});
test("what Cloudflare refuses is said in words, never with the token, and leaves nothing behind", async t => {
  const x = await owner(t), trouble = async (token = TOKEN, account?: string) => { await x.s.act({ do: "share", token, ...(account ? { account } : {}) }); await x.s.share.idle(); return (await x.share()); };
  assert.match((await trouble("nope")).trouble!.problem, /isn't a Cloudflare token/); assert.equal(x.cf.calls.length, 0);
  assert.match((await trouble("w".repeat(40))).trouble!.problem, /doesn't accept/);
  x.cf.accounts.push({ id: OTHER, name: "Second" });
  const two = await trouble(); assert.deepEqual(two.accounts.map(a => a.name), ["Acme Example", "Second"]); assert.match(two.trouble!.fix, /more than the relay needs/);
  x.cf.fail = ["GET", 403]; assert.match((await trouble()).trouble!.problem, /may not/);
  // The upload went through, its address didn't: taken away again.
  x.cf.sub = "acme-example"; x.cf.fail = ["POST", 400];
  const v = await trouble(TOKEN, ACCOUNT); assert.match(v.trouble!.problem, /gave the relay no address: no <token>/); assert.equal(x.cf.script, null); assert.equal(v.state, "none");
  assert.equal((await kept(x.s.folder)).includes("relay-place"), false); assert.equal(JSON.stringify([v, x.logs]).includes(TOKEN), false);
  await x.made({ account: ACCOUNT });
  // Without the token it is only forgotten here.
  await x.s.act({ do: "share-stop", token: null }); assert.notEqual(x.cf.script, null); assert.equal((await x.share()).state, "none");
});

test("an account without a workers.dev name never gets one by itself: the person sees it, and says yes or stops", async t => {
  const x = await owner(t), share = async (more: object = {}) => { await x.s.act({ do: "share", token: TOKEN, ...more }); await x.s.share.idle(); return x.share(); }, puts = () => x.cf.calls.filter(c => c.startsWith("PUT")).length; x.cf.sub = null;
  const asked = await share(); assert.match(asked.trouble!.problem, /no workers\.dev name/); assert.deepEqual([asked.state, asked.naming!.account, puts(), x.cf.sub], ["none", { id: ACCOUNT, name: "Acme Example" }, 0, null]);
  const { name } = asked.naming!; assert.match(name, /^paseo-[0-9a-f]{8}$/);
  // Only the name that was just proposed, never one that somebody else puts there.
  for (const naming of ["paseo-deadbeef", "acme-example", "paseo-", `${name}.evil`, "PASEO-00000000", ""]) assert.ok((await share({ naming })).naming, naming); assert.equal(puts(), 0);
  await x.s.act({ do: "share-leave" }); const over = await x.share(); assert.deepEqual([over.naming, over.trouble, over.accounts, over.state], [null, null, [], "none"]);
  // An agent is told to ask, and has to bring the very name.
  const tool = (i: object) => (slackTools(x.s)[0]! as any).execute({ do: "share", ...i }, { agent: { id: "a" } }), tokenFile = join(x.s.home, "secrets", "cf"); await mkdir(join(x.s.home, "secrets"), { recursive: true }); await writeFile(tokenFile, TOKEN);
  const told = await tool({ tokenFile, confirm: true }), its = /paseo-[0-9a-f]{8}/.exec(told.text)![0]; assert.match(told.text, /whole account.*Ask the user/s); assert.deepEqual([told.structuredContent.done === true, puts()], [false, 0]);
  await tool({ tokenFile, confirm: true, account: ACCOUNT, workersName: its }); assert.equal(x.cf.sub, its); await until("made", async () => (await x.share()).state === "app"); assert.equal((await x.share()).host!.endsWith(`.${its}.workers.dev`), true);
});
test("only the proposed name for the proposed account, once: not another account's, not before the question, not after No, not after a restart", async t => {
  const x = await owner(t), share = async (s: SlackService, more: object = {}) => { await s.act({ do: "share", token: TOKEN, ...more }); await s.share.idle(); return (await s.setup()).share; }, puts = () => x.cf.calls.filter(c => c.startsWith("PUT")).length; x.cf.sub = null; x.cf.accounts.push({ id: OTHER, name: "Second" });
  assert.ok((await share(x.s, { account: ACCOUNT, naming: "paseo-deadbeef" })).naming);
  let { name } = (await x.share()).naming!; const before = x.cf.calls.length; await share(x.s, { account: OTHER, naming: name }); assert.ok(x.cf.calls.length > before); assert.equal(puts(), 0);
  name = (await share(x.s, { account: ACCOUNT })).naming!.name; await x.s.act({ do: "share-leave" }); const anew = (await share(x.s, { account: ACCOUNT, naming: name })).naming!; assert.notEqual(anew.name, name); assert.equal(puts(), 0);
  await x.s.stop(); x.s = await x.paseo("dev-box", x.s.home); const again = (await share(x.s, { account: ACCOUNT, naming: anew.name })).naming!; assert.notEqual(again.name, anew.name); assert.deepEqual([puts(), x.cf.sub], [0, null]);
  await share(x.s, { account: ACCOUNT, naming: again.name }); assert.equal(x.cf.sub, again.name);
});
for (const [what, status, body] of [["a refusal", 400, { success: false, result: null, errors: [{ code: 1, message: "odd" }] }], ["not found, for another reason", 404, { success: false, result: null, errors: [{ code: 7003, message: "no route" }] }], ["no success", 200, { success: false, result: null, errors: [{ code: 1, message: "odd" }] }], ["nothing", 200, { success: true, result: null, errors: [] }], ["no JSON", 200, null]] as const)
test(`an account whose name Cloudflare doesn't tell is not one without a name: ${what}`, async t => {
  const x = await owner(t), real = globalThis.fetch, share = async (more: object = {}) => { await x.s.act({ do: "share", token: TOKEN, ...more }); await x.s.share.idle(); return x.share(); }; let odd = true; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = (async (u: string, o?: RequestInit) => odd && (o?.method ?? "GET") === "GET" && String(u).endsWith("/workers/subdomain") ? new Response(body ? JSON.stringify(body) : "<html>", { status }) : real(u, o)) as never;
  const v = await share(); assert.deepEqual([v.naming, v.state], [null, "none"]); assert.match(v.trouble!.problem, /didn't say whether/); assert.match(v.trouble!.fix, /Nothing was changed\. Try again/);
  // The same after the yes: it was asked about while there was none.
  odd = false; x.cf.sub = null; const { name } = (await share()).naming!; odd = true; x.cf.sub = "acme-example"; const after = await share({ account: ACCOUNT, naming: name });
  assert.match(after.trouble!.problem, /didn't say whether/); assert.deepEqual([x.cf.sub, x.cf.calls.some(c => c.startsWith("PUT"))], ["acme-example", false]);
});
test("a name the account has already is never changed, whatever was said yes to", async t => {
  const x = await owner(t); await x.s.act({ do: "share", token: TOKEN, account: ACCOUNT, naming: "paseo-01234567" }); await x.s.share.idle(); assert.equal(x.cf.sub, "acme-example"); assert.equal(x.cf.calls.some(c => c === "PUT /workers/subdomain"), false);
});
test("which account the relay is in: known from a token, also after a restart and from an update; else only where to look", async t => {
  const x = await owner(t); assert.equal((await x.share()).runsIn, null); await x.made(); const page = `https://dash.cloudflare.com/${ACCOUNT}/workers-and-pages`; assert.deepEqual((await x.share()).runsIn, { name: "Acme Example", page });
  await x.s.stop(); x.s = await x.paseo("dev-box", x.s.home); assert.deepEqual((await x.share()).runsIn, { name: "Acme Example", page });
  const place = join(x.s.folder, "relay-place.json"), { name: _name, ...old } = JSON.parse(await readFile(place, "utf8")); await x.s.stop(); await writeFile(place, JSON.stringify(old)); x.s = await x.paseo("dev-box", x.s.home); assert.deepEqual((await x.share()).runsIn, { name: null, page });
  x.cf.accounts[0]!.name = "Acme Two"; await x.s.act({ do: "share-update", token: TOKEN }); assert.equal((await x.share()).runsIn!.name, "Acme Two");
});
test("the relay is taken down again when its place can't be written down here", async t => {
  const x = await owner(t), place = join(x.s.folder, "relay-place.json"); (x.s.share as any).o.at = (step: string) => { if (step === "placed") mkdirSync(join(place, "in the way"), { recursive: true }); };
  await x.s.act({ do: "share", token: TOKEN }); await x.s.share.idle(); assert.equal(x.cf.script, null); assert.ok(x.cf.calls.some(c => c.startsWith("DELETE")), x.cf.calls.join());
});
test("no logs at Cloudflare, and its own words never bring back what was uploaded", async t => {
  const x = await owner(t); await x.made(); assert.deepEqual([x.cf.metadata.observability, x.cf.metadata.logpush], [{ enabled: false }, false]);
  const { place } = await import("../server/relay/cloudflare-api.ts"), env = { ADDRESS: "ad".repeat(32), DOOR: "d0".repeat(16), KEY: JSON.stringify({ d: "private-part-of-the-key" }), OWNER: "o" }; x.cf.quote = `${env.ADDRESS} ${env.DOOR} ${env.KEY} private-part-of-the-key`; x.cf.fail = ["PUT", 400];
  await assert.rejects(place({ token: TOKEN, account: null, env, base: x.cf.base }), (e: Error) => /refused it/.test(e.message) && !/adad|d0d0|private-part/.test(e.message));
});
test("Change the key: the owner pastes the new signing secret; the one from before, or no secret, changes nothing", async t => {
  const x = await owner(t); await assert.rejects(x.s.act({ do: "share-key", secret: "ab".repeat(16) }), /isn't connected/); await x.made(); await x.app(); await x.me(); const before = x.s.link.lineForTeam()!;
  await assert.rejects(x.s.act({ do: "share-key", secret: "nope" }), /isn't a signing secret/); await assert.rejects(x.s.act({ do: "share-key", secret: ` ${SECRET.toUpperCase()} ` }), /the signing secret from before/); assert.equal(x.s.link.lineForTeam(), before);
  const tool = (i: object) => (slackTools(x.s)[0]! as any).execute({ do: "share-key", ...i }, { agent: { id: "a" } }), secretFile = join(x.s.home, "secrets", "new"); await mkdir(join(x.s.home, "secrets"), { recursive: true }); await writeFile(secretFile, "ab".repeat(16));
  assert.match((await tool({})).text, /Regenerate/); assert.equal((await tool({ secretFile })).structuredContent.needsConfirm, true); assert.equal(x.s.link.lineForTeam(), before);
  const done = await tool({ secretFile, confirm: true }); assert.equal(done.structuredContent.done, true); assert.doesNotMatch(JSON.stringify(done), /abab|paseo-slack-team:[\w-]{9}/);
  const a = readLine(before)!, b = readLine(x.s.link.lineForTeam()!)!; assert.deepEqual([b.secret, b.url, b.relayKey, b.app], ["ab".repeat(16), a.url, a.relayKey, a.app]); assert.notEqual(b.door, a.door);
  assert.equal((await x.s.setup()).relay!.state, "connected");
});

/** The owner and Dana are in, on a relay from an older plugin; then the owner's plugin is updated. */
async function older(t: TestContext) {
  const x = await owner(t); x.cf.version = "0.0ldc0de"; await x.made(); await x.app(); await x.me();
  const dana = await x.paseo("Dana's laptop"); await dana.act({ do: "join", line: x.s.link.lineForTeam()! }); await until("a code", async () => (await dana.setup()).relay?.state === "joining");
  await x.post((await dana.setup()).relay!.code!, DANA); await until("an account", async () => (await dana.setup()).relay?.account === DANA.user); await dana.act({ do: "that-is-me", yes: true }); await dana.act({ do: "chat", plugin: null, agent: "agent-one" });
  await until("asked", async () => (await x.s.setup()).relay!.team?.asking.length === 1); const a = (await x.s.setup()).relay!.team!.asking[0]!; await x.s.act({ do: "approve", device: a.device, user: a.user }); await until("in", async () => (await dana.setup()).relay?.state === "connected");
  await x.s.stop(); const place = join(x.s.folder, "relay-place.json"); await writeFile(place, JSON.stringify({ ...JSON.parse(await readFile(place, "utf8")), code: "0.0ldc0de" }));
  x.s = await x.paseo("dev-box", x.s.home); await x.s.start(); await until("connected again", async () => (await x.s.setup()).relay?.state === "connected"); x.cf.version = null; x.cf.calls.length = 0;
  return Object.assign(x, { dana, told: () => x.cf.slack.posts().filter(p => /newer version of the relay/.test(String(p.text))) });
}
test("which relay is newer: one with a higher number never is replaced, one without a version always is", () => {
  const [n] = CURRENT.split(".").map(Number) as [number];
  assert.deepEqual([CURRENT, "", "nonsense", `${n}.abc`, `${n - 1}.abc`, `${n + 1}.abc`].map(isOlder), [false, true, true, true, true, false]);
});
test("a newer relay takes the old one's place: the team, the address and what waits stay, and the owner is told once", async t => {
  const x = await older(t), { dana } = x, address = x.address;
  assert.equal((await x.share()).update, "old");
  await until("told in Slack", () => x.told().length === 1); assert.equal(x.told()[0]!.channel, OWNER.dm);
  await x.s.stop(); x.s = await x.paseo("dev-box", x.s.home); await x.s.start(); await until("connected again", async () => (await x.s.setup()).relay?.state === "connected");
  // Something waits while Dana's laptop is closed.
  await dana.stop(); await x.post("Written while it was closed", DANA);
  await x.s.act({ do: "share-update", token: TOKEN });
  // While it can't be asked, nobody says that it is up to date; also not after a restart.
  const link = x.s.link as any, people = link.people; link.people = async () => { throw new Error("away"); }; assert.equal((await x.share()).update, "settling"); link.people = people; (x.s as any).asking.at = 0;
  assert.deepEqual(x.cf.calls.map(c => c.replace(/slack-relay-\w+/, "R")), ["GET /workers/scripts/R/settings", "PUT /workers/scripts/R", "GET /accounts"], "the last one only for the account's name");
  assert.deepEqual(x.cf.metadata.bindings, [{ type: "durable_object_namespace", name: "RELAY", class_name: "RelayObject" }, { type: "plain_text", name: "VERSION", text: CURRENT }, ...["ADDRESS", "DOOR", "KEY", "OWNER"].map(name => ({ type: "inherit", name }))]);
  assert.deepEqual([x.cf.metadata.migrations, x.cf.metadata.code_update_strategy], [undefined, { mode: "immediate" }]);
  await until("up to date", async () => { const v = await x.s.setup(); return v.relay!.team && v.share.update === null; });
  assert.deepEqual((await x.s.setup()).relay!.team!.people.map(p => p.user).sort(), [OWNER.user, DANA.user].sort()); assert.equal(await x.s.teammates(), 1, "counted before another app takes over");
  const again = await x.paseo("Dana's laptop", dana.home); await again.start();
  await until("what waited arrives", () => (again as any).agents.sent.length === 1);
  x.address = address; await x.post("The same address", DANA); await until("so does a new one", () => (again as any).agents.sent.length === 2);
  assert.equal(x.told().length, 1);
  assert.equal((await kept(x.s.folder) + JSON.stringify([await x.s.setup(), x.logs])).includes(TOKEN), false);
});
test("an update that goes wrong changes nothing: the old relay goes on and is never deleted", async t => {
  const x = await older(t), works = async (words: string) => { const n = (x.dana as any).agents.sent.length; await x.post(words, DANA); await until("it arrives", () => (x.dana as any).agents.sent.length === n + 1); };
  await assert.rejects(x.s.act({ do: "share-update", token: "w".repeat(40) }), /doesn't accept this token/);
  x.cf.fail = ["PUT", 400]; await assert.rejects(x.s.act({ do: "share-update", token: TOKEN }), /Cloudflare refused it: no <token>/);
  x.cf.fail = ["GET", 403]; await assert.rejects(x.s.act({ do: "share-update", token: TOKEN }), /in the account that has the relay/);
  assert.equal((await x.share()).update, "old"); await works("Still there");
  // Taken, but Cloudflare goes on with the old one for a while.
  x.cf.slow = true; await x.s.act({ do: "share-update", token: TOKEN }); assert.equal((await x.share()).update, "settling");
  x.cf.slow = false; await works("Not switched yet"); assert.equal(x.cf.calls.some(c => c.startsWith("DELETE")), false);
  // Something it was given is missing: Cloudflare would leave it out without a word.
  const { ADDRESS: _gone, ...rest } = x.cf.env; x.cf.env = rest; await assert.rejects(x.s.act({ do: "share-update", token: TOKEN }), /nothing to inherit: ADDRESS/); await works("Not without its address");
  // The list of what it was given says so already: then nothing is sent.
  x.cf.metadata.bindings = x.cf.metadata.bindings.filter((b: any) => b.name !== "ADDRESS"); x.cf.calls.length = 0; await assert.rejects(x.s.act({ do: "share-update", token: TOKEN }), /changed by somebody else/); assert.deepEqual(x.cf.calls.map(c => c.split(" ")[0]), ["GET"]);
  // Deleted on Cloudflare's page: an upload would make an empty one in its place.
  const script = x.cf.script; x.cf.script = null; x.cf.calls.length = 0;
  await assert.rejects(x.s.act({ do: "share-update", token: TOKEN }), /isn't there any more/); assert.deepEqual(x.cf.calls.map(c => c.split(" ")[0]), ["GET"]); x.cf.script = script;
});
test("an agent can bring the newer relay with an attached token, after the user agreed", async t => {
  const x = await older(t), tool = slackTools(x.s)[0]! as any, run = (i: object) => tool.execute(i, { agent: { id: "a" } });
  assert.match((await run({ do: "look" })).text, /newer version of the relay/);
  assert.match((await run({ do: "share-update" })).text, /create the token/);
  const { mkdir } = await import("node:fs/promises"), folder = join(x.s.home, "secrets", "one"); await mkdir(folder, { recursive: true }); await writeFile(join(folder, "CLOUDFLARE"), TOKEN, { mode: 0o600 });
  const file = join(folder, "CLOUDFLARE"), asked = await run({ do: "share-update", tokenFile: file });
  assert.equal(asked.structuredContent.needsConfirm, true); assert.equal(x.cf.calls.length, 0);
  assert.equal((await run({ do: "share-update", tokenFile: file, confirm: true })).structuredContent.done, true);
  await until("up to date", async () => { const v = await x.s.setup(); return v.relay!.team && v.share.update === null; });
  assert.match((await run({ do: "share-update" })).text, /up to date/);
});
