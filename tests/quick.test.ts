// A team's app without a token and with one key from Slack (docs/relay.md, "Set it up for me"): the whole way, and each way it can go wrong.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { AppMaker, strongKey } from "../server/relay/make-app.ts";
import { isPuzzle, solve } from "../server/relay/puzzle.ts";
import { isClaim } from "../server/relay/temporary.ts";
import { SlackService } from "../server/service.ts";
import { slackTools } from "../server/tools.ts";
import { backState, isBack, readLine, slackSignature, utf8 } from "../shared/relay/protocol.ts";
import { FakeAgents } from "./support/fake-agents.ts";
import { ACCOUNT, OTHER, CLAIM, fakeCloudflare, TEMPORARY, TOKEN } from "./support/fake-cloudflare.ts";
import { CLIENT, CLIENT_SECRET, dmEvent, FAKE_APP, FAKE_TEAM, fakeSlack, SIGNING, STRONG } from "./support/fake-slack.ts";
import { DANA, OWNER } from "./support/team.ts";
import { HOUR, KEY_FOR, rig, type Rig } from "./support/quick.ts";
import { until } from "./support/until.ts";

test("the puzzle: every checkpoint is the hash of the one before, counted beside the plugin; what isn't one is refused", async () => {
  const seed = randomBytes(32), sha = (b: Buffer) => createHash("sha256").update(b).digest(); let h = sha(seed); const want = [h];
  for (let i = 0; i < 3; i++) { for (let n = 0; n < 700; n++) h = sha(h); want.push(h); }
  assert.equal(await solve({ seed: seed.toString("base64url"), k: 3, g: 700 }), Buffer.concat(want).toString("base64"));
  // Something else goes on here while it counts.
  let ticks = 0; const beat = setInterval(() => ticks++, 5); await solve({ seed: seed.toString("base64url"), k: 1, g: 400_000 }); clearInterval(beat); assert.ok(ticks > 5, `${ticks}`);
  const s = seed.toString("base64url");
  for (const p of [null, {}, { seed: "short", k: 1, g: 1 }, { seed: s, k: 0, g: 1 }, { seed: s, k: 1.5, g: 2 }, { seed: s, k: 64_000_001, g: 1 }, { seed: s, k: "3", g: 1 }]) { assert.equal(isPuzzle(p), false); await assert.rejects(solve(p as never)); }
  const stop = new AbortController(), going = solve({ seed: s, k: 1, g: 60_000_000 }, stop.signal); stop.abort(); await assert.rejects(going, /stopped/);
});
test("only the short-lived key is taken; the refresh key and every other one are refused with the words which to copy", () => {
  assert.equal(strongKey(`  ${STRONG}\n`), STRONG);
  assert.throws(() => strongKey(`xoxe-1-${"r".repeat(60)}`), /Refresh Token.*Access Token/);
  for (const k of [`xoxb-1111111111-${"a".repeat(30)}`, `xapp-1-${"a".repeat(40)}`, `xoxp-1-${"a".repeat(40)}`]) assert.throws(() => strongKey(k), /another kind of key/);
  for (const k of ["", "hello", "xoxe.xoxp-short", `${STRONG} and more`]) assert.throws(() => strongKey(k), /isn't the key/);
  for (const u of ["http://dash.cloudflare.com/x", "https://dash.cloudflare.com.evil.example/x", "https://evil.example/?dash.cloudflare.com", "https://a@dash.cloudflare.com/", "javascript:alert(1)", null, 7]) assert.equal(isClaim(u), false);
  assert.equal(isClaim(CLAIM), true);
});
test("from one press to a teammate's line: relay, kept at Cloudflare, the app, Allow, and the app writes first", async t => {
  const x = await rig(t);
  assert.deepEqual([(await x.view()).share.quick, await readdir(x.home)], [null, []]);
  await x.s.act({ do: "quick-start" }); await x.is("claim");
  assert.deepEqual(x.cf.calls.map(c => c.replace(/slack-relay-\w+/, "R")), ["POST /provisioning/previews/challenge", "POST /provisioning/previews", "GET /workers/subdomain", "PUT /workers/subdomain", "PUT /workers/scripts/R", "POST /workers/scripts/R/subdomain", "GET /workers/scripts/R/subdomain"], "nobody is asked for a list of accounts");
  // Not kept yet: nothing that an app could be made with, by hand neither.
  const v = await x.view(); assert.deepEqual([v.share.createLink, v.share.manifest, v.share.quick!.claim], [null, null, true]); assert.ok(v.share.quick!.until! > Date.now());
  await assert.rejects(x.s.act({ do: "quick-app", key: STRONG }), /relay has to be there first/); assert.equal(x.slack.calls.length, 0, "the key went nowhere");
  assert.equal(await x.s.share.claimLink(), CLAIM);
  if (process.platform !== "win32") assert.equal((await stat(join(x.folder, "relay-place.json"))).mode & 0o777, 0o600);
  await x.s.act({ do: "quick-claimed", yes: true }); assert.equal((await x.files()).includes(TEMPORARY), false, "gone with the yes"); assert.equal(await x.s.share.claimLink(), CLAIM, "for whoever said yes too early"); await x.s.act({ do: "quick-claim-sure" }); assert.equal(await x.s.share.claimLink(), null); const afterClaim = await x.files(); for (const s of [CLAIM, "claim-token"]) assert.equal(afterClaim.includes(s), false, "gone once they looked again");
  await x.is("key");
  await x.s.act({ do: "quick-app", key: STRONG }); await x.is("allow");
  const m = x.slack.strong.made[0]!, host = `${x.cf.script}.${x.cf.sub}.workers.dev`;
  assert.deepEqual([m.display_information.name, m.oauth_config.redirect_urls, m.settings.event_subscriptions.request_url, m.settings.socket_mode_enabled], ["Paseo (Acme)", [`https://${host}/back`], `https://${host}/slack/${x.cf.env.ADDRESS}`, false]);
  assert.deepEqual([x.slack.strong.ended, (await x.view()).share.keyLeft], [true, { ended: true, app: false }]);
  const url = await x.allow(); assert.equal(url.origin + url.pathname, "https://slack.com/oauth/v2/authorize");
  assert.deepEqual([url.searchParams.get("client_id"), url.searchParams.get("redirect_uri"), url.searchParams.get("team"), url.searchParams.get("scope")!.split(",").sort()], [CLIENT, `https://${host}/back`, FAKE_TEAM.id, [...m.oauth_config.scopes.bot].sort()]);
  assert.equal((await x.view()).relay, null, "no team yet, and no code to send");
  const page = await x.press(), html = await page.text(); assert.equal(page.status, 200); assert.match(html, /Go back to Paseo/); assert.doesNotMatch(html, /<script|code-/); assert.deepEqual([page.headers.get("cache-control"), page.headers.get("referrer-policy")], ["no-store", "no-referrer"]);
  await until("the owner is in", async () => (await x.view()).relay?.state === "connected"); await until("done", async () => (await x.view()).share.state === "done");
  const w = await x.view(); assert.deepEqual([w.share.quick, w.relay!.owner, w.app, w.team, w.person?.user], [null, true, FAKE_APP, FAKE_TEAM.name, OWNER.user]); assert.deepEqual(w.agent, { is: true, said: false, manifest: null }, "an agent from the start");
  const posts = x.cf.slack.posts(); assert.deepEqual(posts.map(p => p.channel), [OWNER.user], "one message, not two"); assert.match(String(posts[0]!.text), /^Connected\./);
  const l = readLine(x.s.link.lineForTeam()!)!; assert.deepEqual([l.app, l.team, l.secret, l.home], [FAKE_APP, FAKE_TEAM.id, SIGNING, null]);
  await x.s.act({ do: "chat", plugin: null, agent: "agent-one" }); await x.post("Hello there", OWNER); await until("the agent has it", () => (x.s as any).agents.sent.length === 1);
  // The key and everything else that opens something: not in a file, a page, an agent's answer or the log.
  const files = await x.files(), seen = x.shown + x.logs.join();
  assert.equal((files + seen).includes(STRONG), false);
  for (const s of [CLAIM, "an-invented-claim-token", TEMPORARY, x.slack.botToken, CLIENT_SECRET, SIGNING]) assert.equal(seen.includes(s), false, s.slice(0, 8));
  for (const s of [CLAIM, TEMPORARY, x.slack.botToken, x.cf.env.ADDRESS!]) assert.equal(files.includes(s), false, s.slice(0, 8));
  assert.ok(files.includes(CLIENT_SECRET), "kept for whoever joins later"); assert.equal(x.cf.env.KEY!.includes(SIGNING) || JSON.stringify(x.cf.slack.said).includes(SIGNING), false);
  await x.s.act({ do: "quick-key-gone" }); assert.equal((await x.view()).share.keyLeft, null);
});
test("in an account they have: a token instead of the claim, then the same key and the same Allow, and the token is nowhere", async t => {
  const x = await rig(t); x.cf.sub = "acme-example"; x.cf.accounts.push({ id: OTHER, name: "Second" });
  await x.s.act({ do: "share", token: TOKEN, short: true }); await x.s.share.idle(); const asked = (await x.view()).share; assert.deepEqual([asked.quick, asked.own, asked.accounts.length], [null, true, 2]);
  await x.s.act({ do: "share", token: TOKEN, short: true, account: ACCOUNT }); await x.is("key");
  assert.equal(x.cf.calls.some(c => c.includes("provisioning")), false, "no account is made"); assert.equal((await x.view()).share.runsIn!.name, "Acme Example"); assert.equal(await x.s.share.claimLink(), null);
  await x.restart(); await x.is("key"); await x.s.act({ do: "quick-app", key: STRONG }); await x.is("allow"); await x.press(); await until("done", async () => (await x.view()).share.state === "done");
  const w = await x.view(); assert.deepEqual([w.share.quick, w.relay!.owner, w.person?.user, w.share.runsIn!.name, w.share.gone], [null, true, OWNER.user, "Acme Example", false]);
  assert.equal(((await x.files()) + x.shown + x.logs.join()).includes(TOKEN), false);
});
test("no agent tool starts it, says it is kept, takes the key, or has the links", async t => {
  const x = await rig(t), tool = slackTools(x.s)[0]! as any, look = async () => JSON.stringify(await tool.execute({ do: "look" }, { agent: { id: "a" } }));
  assert.equal(/quick/.test(JSON.stringify(tool.input.shape.do.unwrap?.().options ?? tool.input.shape.do)), false);
  await x.s.act({ do: "quick-start" }); await x.is("claim"); assert.match(await look(), /has to keep it at Cloudflare/); assert.equal((await look()).includes("claim-preview"), false);
  await x.s.act({ do: "quick-claimed", yes: true }); await x.is("key"); assert.match(await look(), /never take it in a chat/);
  await x.s.act({ do: "quick-app", key: STRONG }); await x.allow(); assert.equal(/oauth\/v2\/authorize|state=/.test(await look()), false); assert.match(await look(), /presses Open Slack/);
});
test("somebody else's Allow, another app's or another workspace's answer changes nothing; the right one still works", async t => {
  const x = await rig(t); await x.claimed(); await x.s.act({ do: "quick-app", key: STRONG });
  const wrong = (re: RegExp) => until(String(re), async () => re.test((await x.view()).share.quick?.wrong ?? ""));
  await x.press({ user: DANA.user }); await wrong(/Another Slack account pressed Allow/);
  await x.press({ app: "A0OTHER001" }); await wrong(/for another app/);
  await x.press({ team: "T0OTHER001" }); await wrong(/another workspace/);
  await x.press({ error: "access_denied" }); await wrong(/wasn't pressed/);
  assert.deepEqual([x.cf.slack.posts(), (await x.view()).person, await x.step()], [[], null, "allow"]); assert.equal((await x.files()).includes(x.slack.botToken), false);
  await x.press(); await until("in", async () => (await x.view()).relay?.state === "connected"); assert.equal((await x.view()).person!.user, OWNER.user);
});
test("the way back takes only what this computer waits for, once, and a stranger's visit doesn't reach the relay", async t => {
  const x = await rig(t); await x.claimed(); await x.s.act({ do: "quick-app", key: STRONG });
  const state = (await x.allow()).searchParams.get("state")!, door = x.cf.env.DOOR!; assert.equal(await isBack(door, state), true);
  const flip = state.slice(0, -1) + (state.endsWith("0") ? "1" : "0");
  for (const s of ["", "x", flip, state.split(".")[0]!, await backState("another-door-of-somebody")]) assert.equal((await x.back(s, { code: "c" })).status, 404, s);
  // Somebody with the line knows the door: the relay is asked, and says nothing about it.
  assert.equal((await x.back(await backState(door), { code: "c" })).status, 200); assert.equal((await x.back(state, { nothing: "here" })).status, 200); assert.equal((await x.back(state, { code: "<b>" })).status, 200);
  assert.equal((await x.view()).share.quick!.wrong, null);
  assert.equal((await fetch(x.cf.here(`https://${x.cf.script}.${x.cf.sub}.workers.dev/back?state=${state}&code=c`), { method: "POST" })).status, 404);
  await x.press({ state }); await until("in", async () => (await x.view()).relay?.state === "connected");
  const n = x.slack.calls.filter(c => c.method === "oauth.v2.access").length; await x.back(state, { code: "again" }); await x.view(); assert.equal(x.slack.calls.filter(c => c.method === "oauth.v2.access").length, n);
});
test("Slack doesn't say whose key it is: then a code says who the owner is, as by hand", async t => {
  const x = await rig(t); x.slack.strong.user = null; await x.claimed(); await x.s.act({ do: "quick-app", key: STRONG });
  await x.press({ user: DANA.user }); await x.is("hello"); await x.code(); assert.equal((await x.view()).person, null, "whoever pressed Allow isn't believed");
  await x.post((await x.view()).relay!.code!, OWNER); await until("an account", async () => (await x.view()).relay?.account === OWNER.user); await x.s.act({ do: "that-is-me", yes: true });
  await until("in", async () => (await x.view()).relay?.state === "connected"); assert.equal((await x.view()).person!.user, OWNER.user);
});
test("the app can't write to the owner: then a code too", async t => {
  const x = await rig(t); await x.claimed(); await x.s.act({ do: "quick-app", key: STRONG }); await x.allow();
  x.cf.slack.answers.push({ status: 200, body: { ok: false, error: "messages_tab_disabled" } });
  await x.press(); await x.is("hello"); await x.code(); assert.equal((await x.view()).person, null);
});
test("Slack's first look at the new address fails: it is said, and the next try needs no pasting; the key is kept ten minutes at most", async t => {
  const x = await rig(t); await x.claimed(); const errors = [{ message: "URL didn't respond", pointer: "/settings/event_subscriptions/request_url" }];
  x.slack.fail("apps.manifest.create", { error: "invalid_manifest", errors });
  await assert.rejects(x.s.act({ do: "quick-app", key: STRONG }), /didn't find the relay yet/); assert.deepEqual([(await x.view()).share.quick!.again, x.slack.strong.ended, (await x.view()).share.keyLeft], [true, false, { ended: false, app: false }]);
  assert.equal((await x.files()).includes(STRONG), false);
  await x.s.act({ do: "quick-again" }); assert.equal(await x.step(), "allow"); await assert.rejects(x.s.act({ do: "quick-again" }), /made already/);
  const m = new AppMaker({ base: x.slack.base, now: () => Date.now() + x.ahead }); m.take(STRONG); assert.notEqual(m.until(), null); x.ahead = 11 * 60_000; assert.equal(m.until(), null); x.ahead = 0; assert.equal(m.until(), null, "it doesn't come back");
  const short = new AppMaker({ base: x.slack.base, keepMs: 20 }); short.take(STRONG); await until("dropped by itself", () => (short as any).key === null);
});
test("Slack takes no agent there: the app is made without that part, it is said, and the page still offers it later", async t => {
  const x = await rig(t); await x.claimed(); x.slack.fail("apps.manifest.create", { error: "invalid_manifest", errors: [{ message: "agent_view isn't available", pointer: "/features/agent_view" }] });
  await x.s.act({ do: "quick-app", key: STRONG }); assert.equal(await x.step(), "allow"); assert.equal((await x.view()).share.quick!.plain, true); assert.equal(x.slack.strong.made.length, 1, "one app");
  assert.equal(JSON.stringify(x.slack.strong.made[0]).includes("agent_view"), false); assert.equal(x.slack.strong.ended, true);
  assert.doesNotMatch((await x.allow()).searchParams.get("scope")!, /assistant/); await x.press(); await until("done", async () => (await x.view()).share.state === "done");
  const none = { is: false, said: false, manifest: null }, said = { is: true, said: true, manifest: null }; assert.deepEqual((await x.view()).agent, none); await assert.rejects(x.s.act({ do: "agent-not-done" }), /nothing to take back/);
  // The person's word, which can be taken back: it is never told as something Slack said.
  await x.s.act({ do: "agent-done" }); assert.deepEqual((await x.view()).agent, said); await x.restart(); assert.deepEqual((await x.view()).agent, said);
  await x.s.act({ do: "agent-not-done" }); assert.deepEqual((await x.view()).agent, none);
});
test("a no to the agent part is never taken for an address that Slack didn't find, however it is worded", async t => {
  const x = await rig(t); await x.claimed(); x.slack.fail("apps.manifest.create", { error: "invalid_manifest", errors: [{ message: "agent_view needs a verified workspace", pointer: "/features" }, { message: "URL didn't respond", pointer: "/settings/event_subscriptions/request_url" }] });
  await x.s.act({ do: "quick-app", key: STRONG }); assert.equal(await x.step(), "allow"); assert.equal((await x.view()).share.quick!.plain, true);
});
test("the workspace doesn't take the agent's permission at Allow: the next link asks without it, and what Slack gave is what counts", async t => {
  const x = await rig(t); await x.claimed(); await x.s.act({ do: "quick-app", key: STRONG }); const scope = async () => (await x.allow()).searchParams.get("scope")!;
  assert.match(await scope(), /assistant:write/); await x.press({ error: "unapproved_scope" }); await until("said", async () => (await x.view()).share.quick?.wrong);
  assert.match((await x.view()).share.quick!.wrong!, /asks for less now/); assert.doesNotMatch(await scope(), /assistant/); assert.equal((await x.view()).share.quick!.plain, true);
  x.slack.scopes.splice(x.slack.scopes.indexOf("assistant:write"), 1); await x.press(); await until("done", async () => (await x.view()).share.state === "done"); assert.equal((await x.view()).agent!.is, false);
});
test("Slack takes neither: the next try after a wait begins without the agent part, and another key with it again", async t => {
  const x = await rig(t); await x.claimed(); const made = () => x.slack.calls.filter(c => c.method === "apps.manifest.create").map(c => String(c.body.manifest).includes("agent_view"));
  const m = new AppMaker({ base: x.slack.base }), o = { name: "Dana", address: "https://relay.example/slack/a", back: "https://relay.example/back", keep: async () => undefined };
  m.take(STRONG); x.slack.fail("apps.manifest.create", { error: "invalid_manifest" }); const slow = (globalThis as any).fetch; let n = 0;
  (globalThis as any).fetch = async (url: string, init: unknown) => { const r = await slow(url, init); if (String(url).endsWith("apps.manifest.create") && ++n === 1) x.slack.fail("apps.manifest.create", { error: "ratelimited" }); return r; };
  try { await assert.rejects(m.make(o), /one app a minute/); } finally { (globalThis as any).fetch = slow; }
  await m.make(o); assert.deepEqual(made(), [true, false, false]);
  x.slack.strong.ended = false; m.take(STRONG); await m.make(o); assert.equal(made().at(-1), true); await m.idle();
});
test("every other no: the key is dropped at once, and the words say what to do", async t => {
  const x = await rig(t); await x.claimed(); const no = async (method: string, error: string, re: RegExp, again = false) => { x.slack.strong.ended = false; x.slack.fail(method, { error }); await assert.rejects(x.s.act({ do: "quick-app", key: STRONG }), (e: Error) => re.test(e.message) && !e.message.includes("xoxe")); assert.equal((await x.view()).share.quick!.again, again, error); assert.equal(x.slack.strong.ended, !again, "ended at Slack too, unless it is tried again"); };
  await no("auth.test", "token_expired", /12 hours/); await no("apps.manifest.create", "restricted_action", /doesn't let you make apps/); await no("apps.manifest.create", "something_new", /something_new.*by hand/); await no("apps.manifest.create", "ratelimited", /one app a minute/, true);
  await assert.rejects(x.s.act({ do: "quick-app", key: `xoxe-1-${"r".repeat(50)}` }), /Refresh Token/); assert.equal((await x.view()).share.quick!.again, true, "what was pasted wrong doesn't push the other out");
  x.slack.strong.ends = false; await x.s.act({ do: "quick-app", key: STRONG }); assert.deepEqual((await x.view()).share.keyLeft, { ended: false, app: false }, "Slack didn't end it, so it isn't said to be");
  assert.equal([x.logs.join(), await x.files(), x.shown].some(s => s.includes(STRONG)), false);
});
test("not kept: the relay is thrown away and made anew; after the hour nothing is left to take it with, and the page asks", async t => {
  const x = await rig(t); await x.s.act({ do: "quick-start" }); await x.is("claim"); const first = x.cf.script;
  await x.s.act({ do: "quick-claimed", yes: false }); assert.deepEqual([x.cf.script, (await x.view()).share.state, await x.s.share.claimLink()], [null, "none", null]);
  await x.s.act({ do: "quick-start" }); await x.is("claim"); assert.notEqual(x.cf.script, first);
  x.ahead = HOUR + 1_000; const v = await x.view(); assert.deepEqual([v.share.quick!.step, v.share.quick!.claim, await x.s.share.claimLink()], ["claim", false, null]); const files = await x.files(); for (const s of [CLAIM, TEMPORARY]) assert.equal(files.includes(s), false);
  assert.equal(v.share.createLink, null); await assert.rejects(x.s.act({ do: "quick-app", key: STRONG }), /relay has to be there/);
  // Kept in time, and back here only now.
  await x.s.act({ do: "quick-claimed", yes: true }); await x.is("key");
});
test("a yes too early: the claim link stays until the hour is over, only for the page, also after a restart and once everything works", async t => {
  const x = await rig(t); await x.claimed(); const v = await x.view(); assert.ok(v.share.claimUntil! > Date.now()); assert.equal(await x.s.share.claimLink(), CLAIM); assert.equal((await x.files()).includes(TEMPORARY), false, "the token isn't kept");
  assert.match(x.shown, /can still do it until/); await x.restart(); assert.equal(await x.s.share.claimLink(), CLAIM);
  await x.s.act({ do: "quick-app", key: STRONG }); await x.is("allow"); await x.press(); await until("done", async () => (await x.view()).share.state === "done"); assert.equal(await x.s.share.claimLink(), CLAIM); assert.ok((await x.view()).share.claimUntil);
  assert.equal((x.shown + x.logs.join()).includes("claim-token"), false, "never in a view, a log or an agent's answer");
  x.ahead = HOUR + 1_000; assert.equal(await x.s.share.claimLink(), null, "also before anybody looks"); assert.equal((await x.view()).share.claimUntil, null); assert.equal((await x.files()).includes("claim-token"), false);
});
test("a yes after the hour keeps no link; stopping takes it away; and no with an account they have leads to that one", async t => {
  const x = await rig(t); await x.claimed(); await x.s.act({ do: "share-stop", token: null }); assert.deepEqual([await x.s.share.claimLink(), (await x.files()).includes("claim-token")], [null, false]);
  await x.s.act({ do: "quick-start" }); await x.is("claim"); await x.s.act({ do: "quick-claimed", yes: false, own: true }); const v = (await x.view()).share; assert.deepEqual([v.state, v.own, x.cf.all.size, await x.s.share.claimLink()], ["none", true, 1, null], "the first one is theirs, so only they can delete it");
  await x.s.act({ do: "quick-start" }); await x.is("claim"); assert.equal((await x.view()).share.own, false); await x.s.act({ do: "quick-claimed", yes: false }); assert.equal((await x.view()).share.own, false);
  await x.s.act({ do: "quick-start" }); await x.is("claim"); x.ahead = HOUR + 1_000; await x.s.act({ do: "quick-claimed", yes: true }); assert.deepEqual([await x.s.share.claimLink(), (await x.view()).share.claimUntil, (await x.files()).includes("claim-token")], [null, null, false]);
});
test("Cloudflare says no, or its answer isn't one: said in words, with nothing left behind", async t => {
  const x = await rig(t), trouble = async () => { await x.s.act({ do: "quick-start" }); await x.s.share.idle(); return (await x.view()).share; };
  x.cf.fail = ["POST", 429]; assert.match((await trouble()).trouble!.problem, /doesn't make another account/);
  x.cf.puzzle = { k: 64_000_001, g: 1 }; assert.match((await trouble()).trouble!.problem, /doesn't know/); x.cf.puzzle = { k: 2, g: 5 };
  x.cf.stays = -1; assert.match((await trouble()).trouble!.problem, /wasn't complete/); x.cf.stays = HOUR;
  const v = await trouble(); assert.equal(v.trouble, null); assert.equal(v.quick!.step, "claim"); assert.equal(x.logs.join().includes(TEMPORARY), false);
});
test("Paseo restarts at every step, and it goes on where it was", async t => {
  const x = await rig(t); await x.s.act({ do: "quick-start" }); await x.is("claim"); await x.restart(); assert.equal(await x.step(), "claim"); assert.equal(await x.s.share.claimLink(), CLAIM);
  await x.s.act({ do: "quick-claimed", yes: true }); await x.restart(); await x.is("key"); await x.s.act({ do: "quick-app", key: STRONG }); await x.restart(); await x.is("allow");
  // Pressed while Paseo was away: the relay keeps the answer.
  const state = (await x.allow()).searchParams.get("state")!; await x.s.stop(); slackCode(x, "while-away"); assert.equal((await x.back(state, { code: "while-away" })).status, 200);
  x.s = await x.paseo(); await x.s.start(); assert.equal((await x.view()).relay, null);
  await until("in", async () => (await x.view()).relay?.state === "connected"); await until("done", async () => (await x.view()).share.state === "done");
  await x.restart(); await until("connected again", async () => (await x.view()).relay?.state === "connected"); assert.equal(x.cf.slack.posts().length, 1);
});
const slackCode = (x: Awaited<ReturnType<typeof rig>>, code: string) => x.slack.strong.codes.set(code, { user: OWNER.user });
test("the relay didn't hear who the owner is, because the connection closed: it is asked again", async t => {
  const x = await rig(t); await x.claimed(); await x.s.act({ do: "quick-app", key: STRONG }); await x.allow();
  const link = x.s.link as any, ask = link.ask.bind(link); let cut = 0; link.ask = (a: any) => { if (a.do === "own" && !cut++) { link.drop(); return ask(a).finally(() => undefined); } return ask(a); };
  await x.press(); await until("in", async () => (await x.view()).relay?.state === "connected"); assert.ok(cut >= 1); assert.equal((await x.view()).person!.user, OWNER.user);
});
test("a page left open for long: the link to Allow is made anew before it ends, and one from before still counts while it lives", async t => {
  const x = await rig(t); await x.claimed(); await x.s.act({ do: "quick-app", key: STRONG }); const first = (await x.allow()).searchParams.get("state")!;
  x.ahead = 9 * 60_000; let next = first; await until("another link", async () => (next = (await x.allow()).searchParams.get("state")!) !== first);
  slackCode(x, "late"); await x.back(first, { code: "late" }); await until("in", async () => (await x.view()).relay?.state === "connected");
});
test("by hand after it began: the app's own page and its two keys still work with this relay", async t => {
  const x = await rig(t); await x.claimed(); const v = await x.view(); assert.equal(v.share.state, "app"); assert.ok(v.share.createLink);
  await x.s.act({ do: "share-app", secret: SIGNING, bot: x.slack.botToken }); await x.code();
  await x.post((await x.view()).relay!.code!, OWNER); await until("an account", async () => (await x.view()).relay?.account === OWNER.user); await x.s.act({ do: "that-is-me", yes: true }); await until("done", async () => (await x.view()).share.state === "done");
});
test("stopping it forgets the key, the app and the way back", async t => {
  const x = await rig(t); await x.claimed(); await x.s.act({ do: "quick-app", key: STRONG }); await x.allow();
  await x.s.act({ do: "share-stop", token: null }); assert.deepEqual([(await x.view()).share.state, (await x.view()).share.quick, x.s.link.info(), x.s.quick.maker.until()], ["none", null, null, null]); assert.doesNotMatch(await x.files(), new RegExp(`${CLIENT_SECRET}|${SIGNING}`));
});

test("the key from Slack makes one app and nothing else: no call that lists, changes or deletes one is in the code", async () => {
  const server = new URL("../server/", import.meta.url), all = (await Promise.all((await readdir(server, { recursive: true })).filter(f => f.endsWith(".ts")).map(f => readFile(new URL(f, server), "utf8")))).join("\n");
  assert.deepEqual([...new Set(all.match(/\b(?:apps|tooling|admin)\.[a-z][\w.]*(?=["'`])/g))].filter(m => !/\.(json|lock|ts)$/.test(m)).sort(), ["apps.connections.open", "apps.manifest.create"]);
  const maker = await readFile(new URL("../server/relay/make-app.ts", import.meta.url), "utf8"), withKey = [...maker.matchAll(/formCall\(this\.base, "([\w.]+)"/g)].map(m => m[1]!);
  assert.deepEqual([...new Set(withKey)].sort(), [...KEY_FOR].sort()); assert.equal(maker.match(/formCall\(/g)!.length - 1, withKey.length + 1, "the one more is oauth.v2.access, which has no key");
  const x = await fakeSlack(); try { const m = new AppMaker({ base: x.base }), made: unknown[] = []; m.take(STRONG); await m.make({ name: null, address: "https://relay.example/slack/a", back: "https://relay.example/back", keep: async a => { made.push(a); } });
    assert.deepEqual(x.calls.map(c => c.method), ["auth.test", "apps.manifest.create", "auth.revoke", "auth.test"]); assert.equal(made.length, 1); await assert.rejects(m.make({ name: null, address: "a", back: "b", keep: async () => undefined }), /isn't kept any more/); assert.equal(x.calls.length, 4, "gone after one app"); } finally { await x.close(); }
});
test("Slack refuses at Allow, each way: the reason is said, and by hand from there needs only the bot token", async t => {
  for (const [what, no, words] of [
    ["the person or the workspace", async (x: Rig) => { await x.press({ error: "access_denied" }); }, /wasn't pressed/],
    ["the way back", async (x: Rig) => { await x.press({ error: "bad_redirect_uri" }); }, /without an answer \(bad_redirect_uri\)/],
    ["the code", async (x: Rig) => { x.slack.fail("oauth.v2.access", { error: "invalid_client_id" }); await x.press(); }, /refused it \(invalid_client_id\)/],
    ["the app's token", async (x: Rig) => { x.slack.fail("auth.test", { error: "account_inactive" }); await x.press(); }, /didn't work/],
  ] as const) await t.test(what, async t => {
    const x = await rig(t); await x.claimed(); await x.s.act({ do: "quick-app", key: STRONG }); await x.allow(); await no(x); await until("the reason", async () => words.test((await x.view()).share.quick?.wrong ?? ""));
    const v = await x.view(); assert.match(v.share.install!, new RegExp(`^https://api\\.slack\\.com/apps/${FAKE_APP}/`), "the page of this app, where it is installed by hand"); assert.equal(JSON.stringify(v).includes(SIGNING), false);
    await x.s.act({ do: "share-app", bot: x.slack.botToken }); await x.is("hello"); const code = await x.code(); await x.post(code, OWNER); await until("an account", async () => (await x.view()).relay?.account === OWNER.user);
    await x.s.act({ do: "that-is-me", yes: true }); await until("in", async () => (await x.view()).relay?.state === "connected"); const w = await x.view(); assert.deepEqual([w.person!.user, w.share.unheard], [OWNER.user, false], "the code came, so messages arrive"); assert.equal((await x.files()).includes(x.slack.botToken), false);
  });
});
test("by hand at Allow: another token, another workspace's, or a relay that doesn't take it changes nothing, and Allow still works", async t => {
  const x = await rig(t); await x.claimed(); await assert.rejects(x.s.act({ do: "share-app", bot: x.slack.botToken }), /isn't a signing secret/, "before Slack made the app both are needed");
  await x.s.act({ do: "quick-app", key: STRONG }); await x.allow();
  await assert.rejects(x.s.act({ do: "share-app", bot: STRONG }), /isn't the bot token/); x.slack.fail("auth.test", { error: "invalid_auth" }); await assert.rejects(x.s.act({ do: "share-app", bot: x.slack.botToken }));
  const link = x.s.link as any, bring = link.bringApp.bind(link); link.bringApp = async () => { throw new Error("no"); }; await assert.rejects(x.s.act({ do: "share-app", bot: x.slack.botToken }), /didn't take the bot token/); link.bringApp = bring;
  assert.equal(await x.step(), "allow"); await x.press(); await until("in", async () => (await x.view()).relay?.state === "connected"); assert.equal((await x.view()).person!.user, OWNER.user);
});
test("got in without a code: nothing has shown yet that messages arrive, so the page asks for one until the first came", async t => {
  const x = await rig(t); await x.claimed(); await x.s.act({ do: "quick-app", key: STRONG }); await x.press(); await until("done", async () => (await x.view()).share.state === "done");
  assert.equal((await x.view()).share.unheard, true); await x.restart(); await until("connected", async () => (await x.view()).relay?.state === "connected"); assert.equal((await x.view()).share.unheard, true);
  await x.post("Hello", OWNER); await until("it came", async () => !(await x.view()).share.unheard); await x.restart(); assert.equal((await x.view()).share.unheard, false);
});
test("Cloudflare refuses while the relay is put there: said, nothing is left, and the way with a token works", async t => {
  for (const method of ["GET", "PUT", "POST"]) await t.test(method, async t => {
    const x = await rig(t); x.cf.failAfter = [method, 403]; await x.s.act({ do: "quick-start" }); await x.s.share.idle(); const v = await x.view();
    assert.equal(v.share.state, "none"); assert.ok(v.share.trouble!.problem.length > 10 && v.share.trouble!.fix.length > 5, JSON.stringify(v.share.trouble)); assert.equal(JSON.stringify(v.share.trouble).includes(TEMPORARY), false); assert.equal(x.cf.script, null);
    x.cf.temporary = false; x.cf.sub = "acme-example"; await x.s.act({ do: "share", token: TOKEN }); await until("the address", async () => !!(await x.view()).share.createLink);
  });
});
