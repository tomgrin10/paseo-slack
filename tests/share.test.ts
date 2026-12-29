import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CODE, relayCode } from "../scripts/relay-modules.mjs";
import { runsFree } from "../server/paseo.ts";
import { cloudflareBase, relayOpener, TOKEN_LINK } from "../server/relay/cloudflare-api.ts";
import { SlackService } from "../server/service.ts";
import { slackTools } from "../server/tools.ts";
import { readLine, slackSignature, utf8 } from "../shared/relay/protocol.ts";
import { FakeAgents } from "./support/fake-agents.ts";
import { ACCOUNT, fakeCloudflare, OTHER, TOKEN } from "./support/fake-cloudflare.ts";
import { dmEvent, FAKE_APP, FAKE_TEAM, fakeSlack } from "./support/fake-slack.ts";
import { DANA, OWNER, SECRET } from "./support/team.ts";
import { until } from "./support/until.ts";

async function owner(t: TestContext) {
  const cf = await fakeCloudflare(), slack = await fakeSlack(), logs: string[] = [], all: SlackService[] = [], homes: string[] = [];
  const paseo = async (computer: string, home?: string) => {
    if (!home) homes.push(home = await mkdtemp(join(tmpdir(), "paseo-slack-share-")));
    const s = new SlackService({ paseoHome: home, base: slack.base, cloudflare: cf.base, computer, agents: new FakeAgents(), open: u => new WebSocket(cf.here(u)) as never, call: async () => ({ status: "absent", reason: "not-installed" }) as never, backoff: { min: 5, max: 50 }, lock: { pollMs: 5 }, collect: { quiet: 0, most: 0 }, suggestName: async () => "Acme", log: l => logs.push(l) });
    all.push(s); return Object.assign(s, { home, folder: join(home, "plugin-data", "slack") });
  };
  t.after(async () => { for (const s of all) await s.stop(); await cf.close(); await slack.close(); for (const h of homes) await rm(h, { recursive: true, force: true }); });
  const x = {
    cf, slack, logs, paseo, s: await paseo("dev-box"),
    share: async () => (await x.s.setup()).share,
    async made(o: { account?: string } = {}) { await x.s.act({ do: "share", token: TOKEN, ...o }); await until("the app can be made", async () => { const v = await x.share(); if (v.trouble) throw new Error(v.trouble.problem); return v.state === "app"; }, 20_000); },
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
  assert.deepEqual(x.cf.calls.map(c => c.replace(/slack-relay-\w+/, "R")), ["GET /accounts", "GET /workers/subdomain", "PUT /workers/subdomain", "PUT /workers/scripts/R", "POST /workers/scripts/R/subdomain"]);
  assert.deepEqual(x.cf.metadata.bindings.map((b: any) => `${b.type} ${b.name}`), ["durable_object_namespace RELAY", "secret_text ADDRESS", "secret_text DOOR", "secret_text KEY", "secret_text OWNER"]);
  const v = await x.share(), m = JSON.parse(v.manifest!).settings;
  assert.equal(m.socket_mode_enabled, false); assert.equal(m.interactivity.request_url, m.event_subscriptions.request_url); assert.match(m.event_subscriptions.request_url, /^https:\/\/slack-relay-\w+\.paseo-\w+\.workers\.dev\/slack\/[0-9a-f]{64}$/);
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
  await until("asked", async () => (await x.s.setup()).relay!.team?.asking.length === 1, 10_000);
  const a = (await x.s.setup()).relay!.team!.asking[0]!; assert.deepEqual([a.user, a.name], [DANA.user, "Dana's laptop"]); assert.match(a.url, new RegExp(`${DANA.user}$`), "whose account it is, to look at first");
  await x.s.act({ do: "approve", device: a.device, user: a.user }); await until("in", async () => (await dana.setup()).relay?.state === "connected");
  await x.post("Hello there", DANA);
  await until("the agent has it", () => (dana as any).agents.sent.length === 1);
  // What is kept and shown.
  const files = await kept(x.s.folder), shown = JSON.stringify([await x.s.setup(), x.logs]);
  for (const s of [TOKEN, x.slack.botToken, x.address.split("/").pop()!]) assert.equal((files + shown).includes(s), false);
  assert.equal(shown.includes(SECRET), false);
  // Stopping it: gone at Cloudflare and here, and Dana's Paseo says so.
  await assert.rejects(x.s.act({ do: "disconnect" }), /Stop the relay first/);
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
test("what Cloudflare refuses is said in words, never with the token, and leaves nothing behind", async t => {
  const x = await owner(t), trouble = async (token = TOKEN, account?: string) => { await x.s.act({ do: "share", token, ...(account ? { account } : {}) }); await x.s.share.idle(); return (await x.share()); };
  assert.match((await trouble("nope")).trouble!.problem, /isn't a Cloudflare token/); assert.equal(x.cf.calls.length, 0);
  assert.match((await trouble("w".repeat(40))).trouble!.problem, /doesn't accept/);
  x.cf.accounts.push({ id: OTHER, name: "Second" });
  const two = await trouble(); assert.deepEqual(two.accounts.map(a => a.name), ["Acme Example", "Second"]);
  x.cf.fail = ["GET", 403]; assert.match((await trouble()).trouble!.problem, /may not/);
  // The upload went through, its address didn't: taken away again.
  x.cf.sub = "acme-example"; x.cf.fail = ["POST", 400];
  const v = await trouble(TOKEN, ACCOUNT); assert.match(v.trouble!.problem, /Cloudflare refused it: no <token>/); assert.equal(x.cf.script, null); assert.equal(v.state, "none");
  assert.equal((await kept(x.s.folder)).includes("relay-place"), false); assert.equal(JSON.stringify([v, x.logs]).includes(TOKEN), false);
  await x.made({ account: ACCOUNT });
  // Without the token it is only forgotten here.
  await x.s.act({ do: "share-stop", token: null }); assert.notEqual(x.cf.script, null); assert.equal((await x.share()).state, "none");
});
