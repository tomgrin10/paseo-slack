import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { SlackService, type ServiceOptions } from "../server/service.ts";
import { slackTools } from "../server/tools.ts";
import { dmEvent, FAKE_APP, FAKE_DEVELOPER, FAKE_DM, FAKE_TEAM, fakeSlack, pressPayload } from "./support/fake-slack.ts";
import { until } from "./support/until.ts";
import { apiBase } from "../server/line.ts";
import type { PluginCallResult } from "../server/call-plugin/index.ts";

const ID = `${FAKE_TEAM.id}-${FAKE_DEVELOPER}`;
type Rpcs = Record<string, (input: any) => unknown>;
async function computer(t: TestContext, over: Partial<ServiceOptions> = {}) {
  const slack = await fakeSlack(), home = await mkdtemp(join(tmpdir(), "paseo-slack-service-")), logs: string[] = [], calls: { rpc: string; input: any }[] = [];
  /** What other plugins answer. A name that isn't here: that plugin isn't installed. */
  const rpcs: Rpcs = {};
  const call = async (_plugin: string, rpc: string, input: unknown): Promise<PluginCallResult> => {
    calls.push({ rpc, input });
    if (!rpcs[rpc]) return { status: "absent", reason: "not-installed" } as PluginCallResult;
    try { return { status: "ok", value: await rpcs[rpc]!(input) }; } catch (error) { return ((error as { absent?: string }).absent ? { status: "absent", reason: (error as { absent?: string }).absent } : { status: "unknown", reason: "error", message: String(error) }) as PluginCallResult; }
  };
  const s = new SlackService({ paseoHome: home, base: slack.base, call, backoff: { min: 5, max: 50 }, lock: { pollMs: 5 }, holdMs: 1_000, suggestName: async () => "Dana", log: l => logs.push(l), ...over });
  t.after(async () => { await s.stop(); await slack.close(); await rm(home, { recursive: true, force: true }); });
  const folder = join(home, "plugin-data", "slack");
  const connect = async () => { assert.equal((await s.paste(slack.appToken, "app"))!.ok, true); assert.equal((await s.paste(slack.botToken, "bot"))!.ok, true); await until("connected", async () => (await s.setup()).state === "connected"); };
  const pair = async () => { await connect(); slack.say((await s.setup()).code!.code!); await until("paired", async () => !!(await s.setup()).person); };
  return { slack, home, s, rpcs, calls, logs, folder, connect, pair };
}

test("nothing set up: starting it makes no file, no call and no connection", async t => {
  const { s, slack, home, calls } = await computer(t);
  await s.start();
  assert.deepEqual(await readdir(home), []);
  assert.equal(slack.calls.length, 0); assert.equal(slack.sockets.length, 0); assert.equal(calls.length, 0);
  assert.equal((await s.status()).connected, false);
});
test("setting it up: two boxes, a code, one person", async t => {
  const { s, slack, folder } = await computer(t);
  const first = await s.setup();
  assert.equal(first.name, "Dana"); assert.match(decodeURIComponent(first.createLink), /Paseo \(Dana\)/); assert.doesNotMatch(first.manifest, /commands/);
  const wrong = (await s.paste(`xoxp-1111111111-${"b".repeat(24)}`, "bot"))!;
  assert.equal(wrong.ok, false); assert.match(wrong.problem!, /user token/);
  const swapped = (await s.paste(slack.botToken, "app"))!;
  assert.deepEqual([swapped.ok, swapped.box, swapped.moved], [true, "bot", true]);
  assert.equal((await readdir(folder).catch(() => [])).some(f => f.includes("token")), false, "one key alone isn't kept");
  await s.paste(slack.appToken, "app");
  await until("connected", async () => (await s.setup()).state === "connected");
  for (const f of ["app-token", "bot-token"]) assert.equal((await stat(join(folder, f))).mode & 0o777, 0o600);
  assert.match((await s.setup()).manifest, /Paseo \(Dana\)/, "the app keeps the name it was made with");
  const { code } = (await s.setup()).code!;
  slack.say(` ${code!.toLowerCase().slice(0, 3)}-${code!.slice(3)} `);
  await until("paired", async () => (await s.setup()).person?.user === FAKE_DEVELOPER);
  assert.equal((await s.setup()).person!.id, ID); assert.equal((await s.setup()).code, null);
  await until("answered", () => slack.posts().length === 1);
  assert.equal((await s.setup()).waiting.count, 0, "the code is no message");
  assert.equal(slack.most(), 1);
});
test("nothing that is shown, logged or kept beside the key files holds a key", async t => {
  const { s, slack, folder, pair, logs } = await computer(t);
  await pair();
  await s.out.send({ key: "k", text: `the key is ${slack.botToken}`, thread: null });
  const shown = JSON.stringify([await s.setup(), await s.status(), logs, slack.posts().map(p => p.body)]);
  for (const f of await readdir(folder)) if (!f.endsWith("-token")) { const x = await readFile(join(folder, f), "utf8").catch(() => ""); for (const key of [slack.appToken, slack.botToken]) assert.equal(x.includes(key), false, f); }
  for (const key of [slack.appToken, slack.botToken]) assert.equal(shown.includes(key), false);
});
test("a stranger's five wrong codes use up only their own tries, and their words are never read", async t => {
  const { s, slack, connect } = await computer(t);
  await connect();
  const { code } = (await s.setup()).code!, bad = code === "AAAAAA" ? "BBBBBB" : "AAAAAA";
  for (let i = 0; i < 5; i++) slack.push("events_api", dmEvent(bad, { user: "U0STRANGER9" }));
  await until("counted", async () => (await s.setup()).code!.left === 0);
  slack.push("events_api", dmEvent(code!, { user: "U0STRANGER9" }));
  slack.push("events_api", dmEvent(code!, { user: "U0STRANGER8", team: "T0OTHER001" }));
  slack.push("events_api", dmEvent("hello", { user: "U0STRANGER9" }));
  await until("all acked", () => slack.acks().length === 8);
  assert.equal((await s.setup()).person, null);
  slack.say(code!);
  await until("paired", async () => (await s.setup()).person?.user === FAKE_DEVELOPER);
  assert.equal((await s.setup()).waiting.count, 0);
});
test("with nobody chosen a message is kept, and goes to whoever is chosen, with its person", async t => {
  const { s, slack, pair, rpcs, calls } = await computer(t);
  await pair();
  slack.say("hello there");
  await until("kept", async () => (await s.setup()).waiting.count === 1);
  rpcs["demo.in"] = () => ({ saved: true });
  assert.deepEqual(await s.take("demo", { label: "Demo", chat: "demo.in" }), { chat: false, menu: false });
  assert.equal(calls.some(c => c.rpc === "demo.in"), false, "an offer alone gets nothing");
  await s.act({ do: "chat", plugin: "demo" });
  await until("passed on", async () => (await s.setup()).waiting.count === 0);
  const d = calls.find(c => c.rpc === "demo.in")!.input;
  assert.deepEqual([d.v, d.text, d.person.id, d.dm], [1, "hello there", ID, FAKE_DM]);
  await assert.rejects(s.act({ do: "chat", plugin: "other" }));
});
test("sending: only to the person's own DM, once per key; only its own messages can be changed", async t => {
  const { s, slack, connect } = await computer(t);
  await connect();
  assert.equal((await s.out.send({ key: "a", text: "x", thread: null })).refused?.code, "nobody");
  slack.say((await s.setup()).code!.code!); await until("greeted", () => slack.posts().length === 1);
  const [one, two] = await Promise.all([s.out.send({ key: "a", text: "x", thread: null }), s.out.send({ key: "a", text: "x", thread: null })]);
  const three = await s.out.send({ key: "a", text: "x", thread: null });
  assert.equal(slack.posts().length, 2); assert.equal(slack.posts()[1]!.body.channel, FAKE_DM);
  assert.ok(one.sent && two.sent && three.sent && three.duplicate && one.ts === three.ts);
  assert.equal((await s.out.send({ key: "b", person: "T0ACME0001-U0SOMEONE1", text: "x", thread: null })).refused?.code, "nobody");
  assert.equal((await s.out.edit({ ts: "1700000001.000100", text: "y" })).refused?.code, "not_ours");
  assert.equal((await s.out.edit({ ts: one.ts!, text: "y" })).edited, true);
  slack.fail("chat.postMessage", { error: "ratelimited", status: 429, retryAfter: 1 }, 9);
  const limited = await s.out.send({ key: "c", text: "x", thread: null });
  assert.deepEqual([limited.sent, limited.refused?.retry], [false, true]);
});
test("files: an id instead of Slack's address, a private copy, and no key for another host", async t => {
  const { s, slack, pair, rpcs, calls } = await computer(t);
  await pair();
  rpcs["demo.in"] = () => ({ saved: true });
  await s.take("demo", { label: "Demo", chat: "demo.in" }); await s.act({ do: "chat", plugin: "demo" });
  const at = slack.file("plan.png", new Uint8Array(500), { type: "image/png" });
  const pic = (url: string) => ({ id: `F${Math.random()}`, name: "plan.png", mimetype: "image/png", size: 500, url_private_download: url });
  slack.say("look", { files: [pic(at), pic("https://files.example.com/x.png"), pic("https://files.slack.com.example.com/x.png")] });
  await until("passed on", () => calls.some(c => c.rpc === "demo.in"));
  const sent = calls.find(c => c.rpc === "demo.in")!.input;
  assert.equal(JSON.stringify(sent.pictures).includes("http"), false);
  assert.equal(sent.source, "slack"); assert.equal(sent.link, `https://acme-example.slack.invalid/archives/${sent.dm}/p${sent.ts.replace(".", "")}`);
  const [mine, other, looks] = sent.pictures.map((p: any) => p.sources[0].at);
  const got = await s.files.get(mine, 1_000);
  assert.equal(got.state, "ready"); assert.equal((await stat(got.path!)).mode & 0o777, 0o600); assert.equal((await stat(got.path!)).size, 500);
  assert.ok(got.path!.includes(ID), "under its person");
  for (const f of [other, looks]) assert.equal((await s.files.get(f, 1_000)).refused?.code, "not_slack");
  assert.equal((await s.files.get(mine.replace(/./g, "0"), 1_000)).refused?.code, "unknown_file");
  slack.file("closed.png", new Uint8Array(5), { type: "image/png", scope: false });
});
test("too large a file is cut off and leaves nothing behind", async t => {
  const { s, slack, pair, rpcs, calls, folder } = await computer(t);
  await pair(); rpcs["demo.in"] = () => ({ saved: true });
  await s.take("demo", { label: "Demo", chat: "demo.in" }); await s.act({ do: "chat", plugin: "demo" });
  slack.say("", { files: [{ id: "F1", name: "a.png", mimetype: "image/png", size: 5, url_private_download: slack.file("a.png", new Uint8Array(5_000), { type: "image/png", lie: true }) }] });
  await until("passed on", () => calls.some(c => c.rpc === "demo.in"));
  const r = await s.files.get(calls.find(c => c.rpc === "demo.in")!.input.pictures[0].sources[0].at, 1_000);
  assert.equal(r.refused?.code, "too_large");
  assert.deepEqual(await readdir(join(folder, "files", ID)), []);
});
test("the message menu of an app from before: a press says to forward the message, and nothing else happens", async t => {
  const { s, slack, pair, rpcs, calls } = await computer(t);
  await pair();
  const press = (user = FAKE_DEVELOPER, more = {}) => slack.push("interactive", { type: "message_action", callback_id: "send_to_paseo", trigger_id: "1.2", user: { id: user, team_id: FAKE_TEAM.id }, team: { id: FAKE_TEAM.id }, ...more });
  const views = () => slack.calls.filter(c => c.method === "views.open").map(c => JSON.stringify(c.body.view)), answered = async (id: string) => { await until("answered", () => slack.answers.has(id)); return slack.answers.get(id) as any; };
  press(); await until("told", () => views().length === 1); assert.match(views()[0]!, /This entry is gone.*Forward the message to this app's chat instead/);
  // An older plugin still offers itself for it: it is told no, isn't listed and is never called.
  rpcs["demo.menu"] = () => ({ ack: { fine: true } }); assert.deepEqual(await s.take("demo", { label: "Demo", chat: null, menu: "demo.menu" } as any), { chat: false, menu: false });
  assert.deepEqual([(await s.setup()).offers, (await s.status()).menu], [[], null]); assert.doesNotMatch((await s.setup()).manifest + (await s.setup()).createLink, /commands|shortcuts/);
  press(); await until("told again", () => views().length === 2); press("U0STRANGER9"); await until("told that it isn't theirs", () => views().length === 3); assert.match(views()[2]!, /answers only the person/);
  // A pop-up that was open during the update keeps what was typed.
  const kept = await answered(press(FAKE_DEVELOPER, { type: "view_submission", view: { blocks: [{ type: "input", block_id: "words" }] } })); assert.equal(kept.response_action, "errors"); assert.match(kept.errors.words, /Nothing was sent.*Forward/);
  assert.deepEqual(await answered(press(FAKE_DEVELOPER, { type: "block_suggestion" })), { options: [] });
  assert.deepEqual([calls.some(c => c.rpc === "demo.menu"), (await s.setup()).waiting.count], [false, 0]);
  slack.push("interactive", pressPayload("yes")); await until("a press waits for the chat", async () => (await s.setup()).waiting.count === 1);
});
test("an app from before stays what it is until the person makes it an agent at Slack; what Slack says about agents is nobody's message", async t => {
  const { s, slack, pair } = await computer(t); assert.match((await s.setup()).manifest, /agent_view/, "a new one is an agent"); assert.equal((await s.setup()).agent, null);
  await pair(); slack.scopes.push("commands"); await s.act({ do: "check" }); const v = await s.setup(), look = async () => (await (slackTools(s)[0]! as any).execute({ do: "look" }, { agent: { id: "a" } }));
  assert.doesNotMatch(v.manifest, /agent_view/, "the text for something else doesn't make it one by the way"); assert.equal(v.agent!.is, false); assert.match(v.agent!.manifest!, /agent_view/); assert.doesNotMatch(v.agent!.manifest!, /send_to_paseo|commands/, "its old menu entry goes with the new text");
  assert.match((await look()).text, /Make it an agent/); assert.equal((await look()).structuredContent.agentInSlack, false); await assert.rejects(s.act({ do: "agent-done" }), /Look again/);
  slack.scopes.push("assistant:write"); await s.act({ do: "check" }); assert.deepEqual((await s.setup()).agent, { is: true, said: false, manifest: null }); assert.match((await s.setup()).manifest, /agent_view/); assert.doesNotMatch((await look()).text, /Make it an agent/);
  for (const event of [{ type: "app_home_opened", user: FAKE_DEVELOPER, channel: "D0ACME0001", tab: "messages" }, { type: "agent_session_stopped", user: FAKE_DEVELOPER, channel: "D0ACME0001", thread_ts: "1.000001", streaming_message_ts: [] }]) slack.push("events_api", { type: "event_callback", team_id: FAKE_TEAM.id, event });
  slack.say("after them"); await until("the message waits", async () => (await s.setup()).waiting.count > 0); assert.equal((await s.setup()).waiting.count, 1, "only the words of the person");
});
test("an app Follow-up has is never connected to: an older one, a newer one, and one that doesn't answer", async t => {
  const none = () => { throw Object.assign(new Error("no"), { absent: "no-method" }); };
  for (const [rpcs, words] of [
    [{ "follow.slack-handover": none, "follow.slack-status": () => ({ connected: true }) }, /Update Follow-up first/],
    [{ "follow.slack-handover": () => ({ has: true, app: FAKE_APP, team: FAKE_TEAM }) }, /Move it here/],
    [{ "follow.slack-handover": () => { throw new Error("busy"); } }, /Try again/],
  ] as [Rpcs, RegExp][]) {
    const c = await computer(t);
    Object.assign(c.rpcs, rpcs);
    await c.s.paste(c.slack.appToken, "app");
    const said = (await c.s.paste(c.slack.botToken, "bot"))!;
    assert.equal(said.ok, false); assert.match(said.fix!, words);
    assert.equal(c.slack.sockets.length, 0);
  }
});
test("disconnecting leaves no key, no person, no file and no connection, and a new start stays quiet", async t => {
  const { s, slack, folder, pair } = await computer(t);
  await pair(); slack.say("waits"); await until("kept", async () => (await s.setup()).waiting.count === 1);
  await s.act({ do: "disconnect" });
  const v = await s.setup();
  assert.deepEqual([v.connected, v.person, v.waiting.count, slack.open()], [false, null, 0, 0]);
  assert.deepEqual((await readdir(folder)).filter(f => /token|lock|^files/.test(f)), []);
  const asked = slack.calls.length;
  await s.start(); assert.equal(slack.calls.length, asked);
});
test("a stop while a start waits for the worker before it", async t => {
  const { s, home, slack, connect } = await computer(t);
  await connect();
  const next = new SlackService({ paseoHome: home, base: slack.base, call: async () => ({ status: "absent", reason: "not-installed" }) as PluginCallResult, lock: { pollMs: 5 } });
  const started = next.start();
  await new Promise(r => setTimeout(r, 30));
  await next.stop(); await started;
  assert.equal(slack.most(), 1);
});
test("keys from files: only from Paseo's secrets folder, no way out by a link", async t => {
  const { s, slack, home } = await computer(t), secrets = join(home, "secrets");
  await mkdir(secrets); await writeFile(join(home, "a"), slack.appToken); await writeFile(join(secrets, "a"), slack.appToken + "\n"); await writeFile(join(secrets, "b"), slack.botToken); await symlink(join(home, "a"), join(secrets, "link"));
  await assert.rejects(s.connectFiles(join(home, "a"), join(secrets, "b")), /secrets folder/);
  await assert.rejects(s.connectFiles(join(secrets, "link"), join(secrets, "b")), /secrets folder/);
  assert.equal((await s.connectFiles(join(secrets, "a"), join(secrets, "b"))).ok, true);
});
test("the agent tools: no key, and a second word before what can't simply be undone", async t => {
  const { s, slack, pair } = await computer(t);
  await pair();
  const [setup] = slackTools(s) as any[], ctx = {} as never;
  const seen = await setup.execute({ do: "look" }, ctx);
  assert.match(seen.text, /Connected to Acme Example/); assert.equal(JSON.stringify(seen).includes(slack.botToken), false);
  const first = await setup.execute({ do: "disconnect" }, ctx);
  assert.equal(first.structuredContent.needsConfirm, true); assert.equal((await s.setup()).connected, true);
  assert.equal((await setup.execute({ do: "chat", plugin: "nobody-here" }, ctx)).structuredContent.done, false);
  assert.equal((await setup.execute({ do: "disconnect", confirm: true }, ctx)).structuredContent.done, true);
  assert.equal((await s.setup()).connected, false);
});
test("an agent can set Slack up from nothing: the link, the keys, the code, who gets the messages", async t => {
  const { s, slack, home, rpcs } = await computer(t), secrets = join(home, "secrets"), [setup] = slackTools(s) as any[], ctx = {} as never;
  const run = (i: Record<string, unknown>) => setup.execute(setup.input.parse(i), ctx);
  const first = await run({});
  assert.match(first.text, /https:\/\/api\.slack\.com\/apps\?new_app/); assert.equal(first.structuredContent.done, undefined);
  assert.equal(slack.calls.length, 0, "looking alone does nothing");
  assert.doesNotMatch(first.text, /no name of its own/);
  for (const name of ["", "\u05e0\u05d5\u05e2\u05d4"]) {
    assert.match((await run({ do: "name", name })).text, /Ask the user for one, .*two apps called just "Paseo" look the same/, "a name Slack can't take is none");
    const m = JSON.parse((await s.setup()).manifest); assert.deepEqual([m.display_information.name, m.features.bot_user.display_name], ["Paseo", "Paseo"]);
  }
  await run({ do: "name", name: "Dana" });
  await mkdir(secrets); await writeFile(join(secrets, "a"), slack.appToken); await writeFile(join(secrets, "b"), slack.botToken);
  assert.equal((await run({ do: "keys", appKeyFile: join(secrets, "a"), botKeyFile: join(secrets, "b") })).structuredContent.done, true);
  await until("connected", async () => (await s.setup()).state === "connected");
  const seen = await run({}), { code } = (await s.setup()).code!;
  assert.match(seen.text, /Only the user sees it, in Settings, Slack/); assert.equal(seen.structuredContent.code.state, "open");
  slack.say(code!);
  await until("paired", async () => !!(await s.setup()).person);
  rpcs["demo.in"] = () => ({ saved: true }); await s.take("demo", { label: "Demo", chat: "demo.in" });
  assert.match((await run({ do: "chat", plugin: "demo" })).text, /Messages go to Demo/);
});
test("who the app answers is set only in Settings: no agent gets the code, or opens one while somebody is connected", async t => {
  const { s, slack, home } = await computer(t), secrets = join(home, "secrets"), [setup] = slackTools(s) as any[], answers: string[] = [];
  const run = async (i: Record<string, unknown>) => { const r = await setup.execute(setup.input.parse(i), {} as never); answers.push(JSON.stringify(r)); return r; };
  const code = async () => (await s.setup()).code?.code ?? null, hidden = async () => { const c = await code(); assert.ok(c); await run({}); assert.equal(answers.some(a => a.includes(c)), false); return c; };
  await mkdir(secrets); await writeFile(join(secrets, "a"), slack.appToken); await writeFile(join(secrets, "b"), slack.botToken);
  await run({ do: "keys", appKeyFile: join(secrets, "a"), botKeyFile: join(secrets, "b") });
  const first = await hidden(); assert.equal((await run({ do: "code" })).structuredContent.done, true, "nobody is connected: a new one is fine");
  const second = await hidden(); assert.notEqual(second, first);
  await until("connected", async () => (await s.setup()).state === "connected"); slack.say(second);
  await until("paired", async () => !!(await s.setup()).person);
  const refused = await run({ do: "code", confirm: true }); assert.equal(refused.structuredContent.done, false); assert.match(refused.text, /Only the user can change/);
  assert.equal(await code(), null); assert.equal((await s.setup()).person!.user, FAKE_DEVELOPER);
  await s.act({ do: "code" }); await hidden();
});
test("one message that is refused doesn't hold up the ones behind it: said once, tried again, never dropped by itself", async t => {
  const { s, slack, rpcs, pair } = await computer(t, { asideMs: { min: 40, max: 200 } }), got: string[] = [];
  let bad = 0, well = false;
  rpcs["acme.in"] = (d: any) => { if (d.text === "poison" && !well) { bad++; throw new Error("can't read this one"); } got.push(d.text); return { saved: true }; };
  await pair(); await s.take("acme", { label: "Acme", chat: "acme.in" }); await s.act({ do: "chat", plugin: "acme" });
  slack.say("first"); const poison = slack.say("poison"); slack.say("second"); slack.say("third");
  await until("the others", () => got.length === 3);
  assert.deepEqual(got, ["first", "second", "third"]);
  const said = () => slack.posts().filter(p => /couldn't pass this message on/.test(String(p.body.text)));
  await until("tried again", () => bad >= 8); await until("said", () => said().length === 1);
  assert.equal(said()[0]!.body.thread_ts, poison); assert.equal(said().length, 1);
  // It counts as waiting for the moment it is tried again.
  await until("only set aside", async () => { const { count, refused } = (await s.setup()).waiting; return count === 0 && refused === 1; });
  well = true; await until("taken in the end", () => got.length === 4);
  await until("nothing left", async () => (await s.setup()).waiting.refused === 0);
  well = false; slack.say("poison"); await until("set aside", async () => (await s.setup()).waiting.refused === 1);
  await s.act({ do: "let-go" }); assert.equal((await s.setup()).waiting.refused, 0);
});
test("a taker that is away gets everything in order once it is back, however long that took", async t => {
  const { s, slack, rpcs, pair, calls } = await computer(t), got: string[] = [];
  await pair(); await s.take("acme", { label: "Acme", chat: "acme.in" }); await s.act({ do: "chat", plugin: "acme" });
  slack.say("one"); slack.say("two"); slack.say("three");
  await until("asked often", () => calls.filter(c => c.rpc === "acme.in").length > 8);
  assert.ok(calls.filter(c => c.rpc === "acme.in").every(c => c.input.text === "one"), "nothing overtakes the first");
  assert.deepEqual([(await s.setup()).waiting.count, (await s.setup()).waiting.refused], [3, 0]);
  rpcs["acme.in"] = (d: any) => { got.push(d.text); return { saved: true }; };
  await until("all", () => got.length === 3); assert.deepEqual(got, ["one", "two", "three"]);
});
test("only this computer can stand in for Slack", () => {
  assert.equal(apiBase("http://127.0.0.1:9/api"), "http://127.0.0.1:9/api");
  for (const bad of ["https://slack.example.com/api", "http://127.0.0.1.example.com", "x"]) assert.equal(apiBase(bad), "https://slack.com/api");
});

test("it stops only when a post that is under way is written down and what it began has its owner, so the next worker doesn't post it again", async t => {
  const { s, slack, folder, pair } = await computer(t);
  await pair(); await until("answered", () => slack.posts().length === 1);
  const free = slack.hold("chat.postMessage"); let stopped = false;
  const sending = s.send({ key: "late", text: "Done.", thread: null });
  await until("it is being posted", () => slack.posts().length === 2);
  const stopping = s.stop().then(() => { stopped = true; });
  await new Promise(r => setTimeout(r, 60));
  assert.equal(stopped, false); assert.ok(await stat(join(folder, "worker.lock")), "the next worker still waits");
  free(); await stopping;
  assert.match(await readFile(join(folder, "sent.json"), "utf8"), /"late"/);
  assert.equal((await sending).sent, true);
});
test("nor does it write an old choice over a new one: the look at the app's rights is over first", async t => {
  const { s, slack, folder, pair } = await computer(t);
  await pair(); await until("answered", () => slack.posts().length === 1);
  const before = slack.calls.filter(c => c.method === "auth.test").length, free = slack.hold("auth.test"); let stopped = false;
  slack.disconnect(); await until("it asks", () => slack.calls.filter(c => c.method === "auth.test").length > before);
  const stopping = s.stop().then(() => { stopped = true; });
  await new Promise(r => setTimeout(r, 60));
  assert.equal(stopped, false); assert.ok(await stat(join(folder, "worker.lock")));
  free(); await stopping;
});
test("a post that never gets an answer doesn't keep it from stopping", async t => {
  const { s, slack, pair } = await computer(t);
  await pair(); await until("answered", () => slack.posts().length === 1);
  const free = slack.hold("chat.postMessage"); t.after(free);
  void s.send({ key: "stuck", text: "Done.", thread: null }); await until("it is being posted", () => slack.posts().length === 2);
  const at = Date.now(); await s.stop();
  assert.ok(Date.now() - at < 10_000);
});
test("a plugin that can't be asked for its offer is asked only once: Paseo writes every such call into its log as an error", async t => {
  let asked = 0, away = true;
  const { s, connect } = await computer(t, { running: async () => new Set(["follow-up"]), offersMs: 0,
    call: async (_p, rpc) => { if (rpc !== "follow.slack-handover") return { status: "absent", reason: "not-installed" } as PluginCallResult; asked++; return { status: "absent", reason: away ? "not-installed" : "no-method" } as PluginCallResult; } });
  await connect(); const before = asked; await s.setup(); await s.setup(); assert.ok(asked >= before + 2, "one that is being updated is asked again");
  away = false; await s.setup(); const once = asked; await s.setup(); await s.setup(); assert.equal(asked, once);
});
test("Follow-up that started before this version is asked again while Settings is open, and can then be chosen", async t => {
  const { s, connect, rpcs, calls } = await computer(t, { running: async () => new Set(["follow-up"]), offersMs: 0 });
  let offers = false; const NOTHING = { has: false, app: null, team: null, given: null };
  rpcs["follow.slack-handover"] = async () => { if (offers) await s.take("follow-up", { label: "Follow-up's Assistant", chat: "follow.slack-in" }); return NOTHING; };
  await connect(); assert.deepEqual((await s.setup()).offers, [], "an older one offers nothing");
  offers = true; await s.setup();
  assert.deepEqual((await s.setup()).offers, [{ plugin: "follow-up", label: "Follow-up's Assistant" }]);
  const asked = calls.length; await s.setup(); assert.equal(calls.length, asked, "and isn't asked any more");
});

// A plugin that answers says itself that it works, and gets Slack's Stop button (docs/contract.md).
/** Demo is chosen and has one message. `press`: Stop just after it. */
async function demoWorks(t: TestContext, offer: { stop?: string } = { stop: "demo.stop" }, over: Partial<ServiceOptions> = {}) {
  const c = await computer(t, over); await c.pair(); c.slack.scopes.push("assistant:write"); await c.s.act({ do: "check" });
  c.rpcs["demo.in"] = () => ({ saved: true }); await c.s.take("demo", { label: "Demo", chat: "demo.in", ...offer }); await c.s.act({ do: "chat", plugin: "demo" });
  const root = c.slack.say("one"); await until("taken", async () => c.calls.some(x => x.rpc === "demo.in") && (await c.s.setup()).waiting.count === 0);
  const told = () => c.slack.calls.filter(x => x.method === "agents.sessions.setStatus").map(x => [(x.body as any).thread_ts, (x.body as any).status]), at = root.replace(/\d+$/, d => String(Number(d) + 1).padStart(6, "0"));
  const press = (more = {}) => { c.slack.push("events_api", { type: "event_callback", team_id: FAKE_TEAM.id, event: { type: "agent_session_stopped", user: FAKE_DEVELOPER, channel: FAKE_DM, thread_ts: root, event_ts: at, streaming_message_ts: [], ...more } }); };
  return { ...c, root, at, told, press, stops: () => c.calls.filter(x => x.rpc === "demo.stop").map(x => x.input), says: (status: "working" | "waiting" | "done", thread = root, plugin = "demo") => c.s.works({ plugin, thread, status }) };
}
test("a plugin that answers says that it works, and Slack shows it in that thread", async t => {
  const c = await demoWorks(t); assert.equal((await c.s.status()).working, true); const hello = c.slack.posts().length;
  for (const status of ["working", "waiting", "done"] as const) assert.deepEqual(await c.says(status), { told: true });
  assert.deepEqual(c.told(), [[c.root, "processing"], [c.root, "suspended"], [c.root, "active"]]); assert.equal(c.slack.posts().length, hello, "nothing is written in the chat");
  c.slack.fail("agents.sessions.setStatus", { status: 500 }, 1); const busy = await c.says("working"); assert.deepEqual([busy.told, busy.refused!.retry], [false, true]);
  c.slack.fail("agents.sessions.setStatus", { error: "access_denied" }, 1); const no = await c.says("working"); assert.deepEqual([no.told, no.refused!.code, no.refused!.retry], [false, "refused", false]);
});
test("it can say so while it still takes the message, and never in somebody else's thread", async t => {
  const c = await demoWorks(t); let early: unknown;
  c.rpcs["demo.in"] = async d => { early = await c.says("working", d.ts); return { saved: true }; }; c.slack.say("two"); await until("said", () => !!early); assert.deepEqual(early, { told: true });
  const n = c.told().length; await c.s.take("other", { label: "Other", chat: "other.in", stop: "other.stop" }); assert.equal((await c.says("working", c.root, "other")).refused!.code, "not-yours");
  await c.s.act({ do: "chat", plugin: "other" }); assert.equal((await c.says("working", c.root, "other")).refused!.code, "not-yours", "the thread stays with who is in it"); assert.equal(c.told().length, n);
  assert.deepEqual(await c.says("done"), { told: true }, "also when somebody else was chosen since");
});
test("without a place for Stop, or with an app that is no agent, Slack is told nothing, and the plugin why", async t => {
  const c = await demoWorks(t, {}); assert.equal((await c.says("working")).refused!.code, "no-stop"); c.press(); await new Promise(r => setTimeout(r, 150)); assert.deepEqual([c.stops(), c.told().filter(x => x[1] !== "active")], [[], []]);
  await c.s.take("demo", { label: "Demo", chat: "demo.in", stop: "demo.stop" }); assert.deepEqual(await c.says("working"), { told: true });
  c.slack.scopes.splice(c.slack.scopes.indexOf("assistant:write"), 1); await c.s.act({ do: "check" }); assert.equal((await c.says("working")).refused!.code, "no-agent"); assert.equal((await c.s.status()).working, false);
  await c.s.act({ do: "disconnect" }); assert.equal((await c.says("working")).refused!.code, "off");
});
test("Stop in Slack goes to the plugin that has the thread, only from its person, and it says itself when it is over", async t => {
  const c = await demoWorks(t); await c.says("working"); c.rpcs["demo.stop"] = () => ({ stopped: true });
  c.press({ user: "U0NOBODY01" }); c.press({ channel: "D0OTHER001" }); await new Promise(r => setTimeout(r, 150)); assert.deepEqual(c.stops(), []);
  const posts = c.slack.posts().length; c.press(); await until("asked", () => c.stops().length === 1); assert.deepEqual(c.stops()[0], { v: 1, app: FAKE_APP, person: ID, dm: FAKE_DM, thread: c.root, at: c.at });
  await new Promise(r => setTimeout(r, 150)); assert.deepEqual(c.told(), [[c.root, "processing"]]); await c.says("done"); assert.deepEqual(c.told().at(-1), [c.root, "active"]); assert.equal(c.slack.posts().length, posts);
});
test("a plugin that has nothing of it: Slack is told here that it is over", async t => {
  const c = await demoWorks(t); await c.says("working"); c.rpcs["demo.stop"] = () => ({ stopped: false }); c.press(); await until("over", () => c.told().length === 2); assert.deepEqual([c.told()[1], c.stops().length], [[c.root, "active"], 1]);
});
test("Stop while the plugin is away for a moment reaches it; if it never answers the thread says so once, and Slack is acked at once", async t => {
  const c = await demoWorks(t); await c.says("working"); let n = 0;
  c.rpcs["demo.stop"] = () => { if (++n < 3) throw Object.assign(new Error("away"), { absent: "not-running" }); return { stopped: true }; }; c.press(); await until("reached", () => n === 3);
  const posts = () => c.slack.posts().map(p => p.body as any).filter(b => /couldn't stop/.test(b.text)); await new Promise(r => setTimeout(r, 150)); assert.deepEqual(posts(), []);
  const free: (() => void)[] = []; c.rpcs["demo.stop"] = async () => { await new Promise<void>(r => free.push(r)); return "what?"; }; const acks = c.slack.acks().length; c.press({ event_ts: `${c.at.slice(0, -1)}9` });
  await until("acked while it is asked", () => c.slack.acks().length === acks + 1 && free.length === 1); for (const k of [1, 2, 3]) { await until("asked", () => free.length === k); free[k - 1]!(); }
  await until("said", () => posts().length === 1); assert.equal(posts()[0].thread_ts, c.root); assert.match(posts()[0].text, /Demo didn't answer/); await new Promise(r => setTimeout(r, 150)); assert.deepEqual([posts().length, free.length, c.told().length], [1, 3, 1]);
});
test("Stop while the plugin still takes the first message of a thread reaches it too", async t => {
  const c = await demoWorks(t); let free!: () => void, ts = ""; c.rpcs["demo.stop"] = () => ({ stopped: true });
  c.rpcs["demo.in"] = async d => { ts = d.ts; await c.says("working", ts); await new Promise<void>(r => { free = r; }); return { saved: true }; };
  c.slack.say("two"); await until("being taken", () => !!free); c.press({ thread_ts: ts, event_ts: ts.replace(/\d+$/, d => String(Number(d) + 1).padStart(6, "0")) }); await until("asked", () => c.stops().length === 1);
  assert.equal(c.stops()[0].thread, ts); await new Promise(r => setTimeout(r, 150)); assert.deepEqual(c.told(), [[ts, "processing"]]); free();
});
test("a plugin whose older version came back can still end what it said", async t => {
  const c = await demoWorks(t); await c.says("working"); await c.s.take("demo", { label: "Demo", chat: "demo.in" });
  assert.equal((await c.says("working")).refused!.code, "no-stop"); assert.deepEqual(await c.says("done"), { told: true }); assert.deepEqual(c.told().at(-1), [c.root, "active"]);
});
