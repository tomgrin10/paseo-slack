import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { SlackService, type ServiceOptions } from "../server/service.ts";
import { slackTools } from "../server/tools.ts";
import { readPrompt } from "../shared/message.ts";
import { writeLine } from "../shared/relay/protocol.ts";
import { FakeAgents } from "./support/fake-agents.ts";
import { DANA, SAM, SECRET, team } from "./support/team.ts";
import { until } from "./support/until.ts";

const HOME = "https://acme-example.slack.com/";
/** Dana's Paseo with the whole plugin, a relay, and the owner's computer beside it. */
async function dana(t: TestContext, over: Partial<ServiceOptions> = {}) {
  const r = await team(), owner = await r.owner(), home = await mkdtemp(join(tmpdir(), "paseo-slack-team-")), logs: string[] = [], agents = new FakeAgents(), got: any[] = [], line = writeLine({ ...r.line, name: "Acme Example", home: HOME });
  const all: SlackService[] = [];
  const make = () => { const s = new SlackService({ paseoHome: home, agents, computer: "Dana's laptop", open: r.open, now: () => r.clock.now, backoff: { min: 5, max: 20 }, lock: { pollMs: 5 }, collect: { quiet: 0, most: 0 }, base: "http://127.0.0.1:9",
    call: async (_p, rpc, input) => { if (rpc === "helper.take") { got.push(input); return { status: "ok", value: { saved: true } }; } return { status: "absent", reason: "not-installed" } as never; }, hear: async () => "Delete the old one", log: l => logs.push(l), ...over }); all.push(s); return s; };
  t.after(async () => { for (const s of all) await s.stop(); await r.end(); await rm(home, { recursive: true, force: true }); });
  const x = {
    r, owner, home, logs, agents, got, line, make, s: make(), folder: join(home, "plugin-data", "slack"),
    state: async () => (await x.s.setup()).relay?.state,
    async code(who = DANA) { await until("a code", async () => (await x.s.setup()).relay?.state === "joining"); await r.post(r.message((await x.s.setup()).relay!.code!, who)); await until("an account", async () => await x.state() === "is-this-you"); },
    async approve() { await until("asked", async () => (await owner.people() as { asking: unknown[] }).asking.length === 1); const a = (await owner.people() as { asking: { device: string; user: string }[] }).asking[0]!; await owner.approve(a.device, a.user); await until("in", async () => await x.state() === "connected"); },
    async join() { await x.s.act({ do: "join", line }); await x.code(); await x.s.act({ do: "that-is-me", yes: true }); await x.approve(); await until("told", () => r.slack.posts.some(p => /^Connected\./.test(p.text))); },
  };
  return x;
}

test("joining from Settings: a line, a code, Is this you?, an OK; then a message reaches the agent and its answer the thread", async t => {
  const x = await dana(t);
  await x.s.act({ do: "join", line: `  ${x.line}\n` });
  assert.equal((await x.s.setup()).connected, false);
  await x.code();
  const v = (await x.s.setup()).relay!;
  assert.deepEqual([v.account, v.accountUrl, v.owner, v.team, v.code !== null], [DANA.user, `${HOME}team/${DANA.user}`, false, null, true]);
  assert.equal((await x.s.setup()).person, null, "nobody before they said so"); assert.equal(x.s.link.info()!.user, null);
  await x.s.act({ do: "that-is-me", yes: true });
  assert.equal(await x.state(), "waiting-for-ok");
  await x.s.act({ do: "chat", plugin: null, agent: "agent-one" });
  await x.approve();
  await until("told", () => x.r.slack.posts.some(p => p.text === "Connected. Write to me here and Site answers." && p.channel === DANA.dm));
  const w = await x.s.setup();
  assert.deepEqual([w.connected, w.state, w.team, w.person?.user, w.menuNeeds, w.move.state], [true, "connected", "Acme Example", DANA.user, false, "none"]);
  await x.r.post(x.r.message("Is the deploy done?"));
  await until("the agent has it", () => x.agents.sent.length === 1);
  const [m] = readPrompt(x.agents.sent[0]!.text)!;
  assert.equal(m!.words, "Is the deploy done?"); assert.match(m!.link!, new RegExp(`^${HOME}archives/${DANA.dm}/p\\d+$`)); assert.equal(m!.unchecked, undefined);
  const turn = x.agents.turn("agent-one", [x.agents.sent[0]!.id], "Yes, an hour ago.");
  await x.s.agentChat.turnEnded("agent-one", turn, "completed");
  await until("answered", () => x.r.slack.posts.some(p => p.text === "Yes, an hour ago."));
  const a = x.r.slack.posts.filter(p => p.text === "Yes, an hour ago.");
  assert.deepEqual(a.map(p => [p.channel, p.thread_ts]), [[DANA.dm, m!.ts]]);
});
test("a question with buttons: only the press under the very question goes to the agent", async t => {
  const x = await dana(t); await x.join(); await x.s.act({ do: "chat", plugin: null, agent: "agent-one" });
  const person = (await x.s.setup()).person!.id;
  assert.equal((await x.s.agentChat.ask("agent-one", person, "Which colour?", [{ label: "Blue" }, { label: "Red" }], null)).sent, true);
  const q = x.r.slack.posts.find(p => /^Which colour/.test(p.text))!, value = (q.blocks as any[]).at(-1).elements[0].value;
  await x.r.post(x.r.press(value, q.ts, [{ type: "section", text: { type: "plain_text", text: "Is it sunny?" } }]));
  await until("thrown away", async () => (await x.s.setup()).relay!.thrownAway === 1);
  assert.equal(x.agents.sent.length, 0); assert.equal((await x.s.setup()).relay!.why, "question");
  await x.s.act({ do: "thrown-seen" }); assert.deepEqual([(await x.s.setup()).relay!.thrownAway, (await x.s.setup()).relay!.why], [0, null]);
  await x.r.post(x.r.press(value, q.ts, q.blocks));
  await until("pressed", () => x.agents.sent.length === 1);
  assert.equal(readPrompt(x.agents.sent[0]!.text)![0]!.words, "Blue");
  await until("shown", () => x.r.slack.updates.some(u => /You chose: Blue/.test(u.text)));
});
test("files and a voice clip come through the relay, the forwarded ones too, and say that nobody checked them", async t => {
  const x = await dana(t); await x.join(); await x.s.act({ do: "chat", plugin: null, agent: "agent-one" });
  const png = Buffer.from("89504e470d0a1a0a00", "hex"), at = (id: string, name: string) => `https://files.slack.com/files-pri/${x.r.line.team}-${id}/${name}`;
  for (const [id, name] of [["F0PLAN0001", "plan.png"], ["F0CLIP0001", "clip.m4a"], ["F0THEIRS01", "theirs.png"]] as const) x.r.slack.files.set(at(id, name), png);
  const file = (id: string, name: string, mimetype: string) => ({ id, name, mimetype, size: png.length, user: DANA.user, url_private: at(id, name), thumb_720: `https://files.slack.com/files-tmb/${id}/x_720.png` });
  const body = JSON.parse(x.r.message("Look")) as any;
  body.event.files = [file("F0PLAN0001", "plan.png", "image/png"), file("F0CLIP0001", "clip.m4a", "audio/mp4")];
  body.event.attachments = [{ is_share: true, text: "Old plan", author_name: "Noa Example", files: [file("F0THEIRS01", "theirs.png", "image/png")] }];
  await x.r.post(JSON.stringify(body));
  await until("the agent has it", () => x.agents.sent.length === 1);
  const text = x.agents.sent[0]!.text, [m] = readPrompt(text)!;
  assert.equal(m!.unchecked, true); assert.match(text, /Not checked: what the pictures show and what the voice message says/);
  assert.equal(m!.clip!.said, "Delete the old one"); assert.deepEqual([m!.pictures.length, m!.pictures[0]!.why, m!.forwards[0]!.pictures[0]!.why], [1, null, null]);
  assert.match((await x.s.files.picture(m!.pictures[0]!.file!)).uri!, /^data:image\/png/);
});
test("another plugin gets the same message as ever, its files marked", async t => {
  const x = await dana(t);
  await x.s.take("helper", { label: "Helper", chat: "helper.take", menu: null });
  await x.join();
  assert.equal((await x.s.setup()).chat?.plugin, "helper", "the only one there is chosen");
  const body = JSON.parse(x.r.message("See this")) as any;
  body.event.files = [{ id: "F0PLAN0001", name: "plan.png", mimetype: "image/png", size: 9, url_private: `https://files.slack.com/files-pri/${x.r.line.team}-F0PLAN0001/plan.png` }];
  await x.r.post(JSON.stringify(body));
  await until("taken", () => x.got.length === 1);
  const d = x.got[0]; assert.equal(d.text, "See this"); assert.equal(d.pictures[0].unchecked, true); assert.match(d.pictures[0].sources[0].at, /^[0-9a-f]{32}$/);
  const key = "k".repeat(300), one = await x.s.send({ key, text: "Seen", thread: null }), two = await x.s.send({ key, text: "Seen", thread: null });
  assert.deepEqual([one.sent, two.duplicate, x.r.slack.posts.filter(p => p.text === "Seen").length], [true, true, 1]);
  assert.equal((await x.s.view({ do: "open", trigger: "1", view: {} })).ok, false);
});
test("a restart goes on by itself, brings what waited, marked late, and says hello only once", async t => {
  const x = await dana(t); await x.join(); await x.s.act({ do: "chat", plugin: null, agent: "agent-one" });
  await x.s.stop();
  await x.r.post(x.r.message("Thanks")); x.r.clock.now += 5 * 60_000;
  x.s = x.make(); await x.s.start();
  await until("brought", () => x.agents.sent.length === 1);
  const [m] = readPrompt(x.agents.sent[0]!.text)!; assert.equal(m!.late, true); assert.equal(m!.words, "Thanks", "six letters that could be a code are only words");
  assert.equal(x.r.slack.posts.filter(p => /^Connected\./.test(p.text)).length, 1);
});
test("neither Slack's signing secret nor the line is in an answer, a post, a log or another file", async t => {
  const x = await dana(t); await x.join(); await x.s.act({ do: "chat", plugin: null, agent: "agent-one" });
  await x.s.send({ key: "a", text: `it is ${SECRET} and ${x.line}`, thread: null, blocks: [{ type: "markdown", text: x.line }] });
  const tool = await run(x.s, { do: "look" });
  const seen = JSON.stringify([await x.s.setup(), await x.s.status(), tool, x.logs, x.r.slack.posts, x.r.sent, x.r.store.dump()]);
  for (const s of [SECRET, x.line, x.line.slice(20, 90)]) assert.equal(seen.includes(s), false);
  assert.ok(x.r.slack.posts.some(p => p.text === "it is <token> and <token>"));
  for (const f of await readdir(x.folder)) if (f !== "relay.json") { const words = await readFile(join(x.folder, f), "utf8").catch(() => ""); assert.equal(words.includes(SECRET), false, f); }
});
const run = async (s: SlackService, input: Record<string, unknown>) => await (slackTools(s)[0]! as any).execute({ do: "look", ...input }, { agent: { id: "agent-two" } }) as { text: string; structuredContent: any };
test("an agent can join from an attached secret, but never sees the code, says who it is, or lets anybody in", async t => {
  const x = await dana(t), secrets = join(x.home, "secrets"); await mkdir(secrets, { recursive: true }); await writeFile(join(secrets, "LINE"), `${x.line}\n`);
  assert.match((await run(x.s, { do: "join" })).text, /attach the line/);
  const said = await run(x.s, { do: "join", lineFile: join(secrets, "LINE") }); assert.equal(said.structuredContent.done, true, said.text);
  await until("a code", async () => (await x.s.setup()).relay?.state === "joining");
  const code = (await x.s.setup()).relay!.code!, look = await run(x.s, {});
  assert.equal(JSON.stringify(look).includes(code), false); assert.match(look.text, /sends it to the app/);
  await x.code();
  assert.match((await run(x.s, {})).text, /asks the user whether/);
  const schema = (slackTools(x.s)[0]! as any).input;
  for (const what of ["that-is-me", "approve"]) assert.equal(schema.safeParse({ do: what }).success, false, what);
  await x.s.act({ do: "that-is-me", yes: true });
  assert.match((await run(x.s, {})).text, /has to let this computer in/);
  assert.equal((await run(x.s, { do: "code" })).structuredContent.done, false);
});
test("not me: a new code, and the account that sent the old one gets nothing", async t => {
  const x = await dana(t); await x.s.act({ do: "join", line: x.line }); await x.code(SAM);
  const old = (await x.s.setup()).relay!.code;
  await x.s.act({ do: "that-is-me", yes: false });
  await until("another code", async () => { const r = (await x.s.setup()).relay!; return r.state === "joining" && !!r.code && r.code !== old; });
  assert.equal((await x.s.setup()).person, null); assert.equal((await x.s.setup()).relay!.account, null);
});
test("leaving: the relay forgets the computer, nothing stays here, and it can join again", async t => {
  const x = await dana(t); await x.join();
  assert.equal((await run(x.s, { do: "disconnect" })).structuredContent.needsConfirm, true);
  await x.s.act({ do: "disconnect" });
  assert.equal((await x.owner.people() as { people: unknown[] }).people.length, 1);
  assert.deepEqual((await readdir(x.folder)).filter(f => /relay|lock|token/.test(f)), []);
  assert.equal((await x.s.setup()).relay, null); assert.equal((await x.s.status()).person, null);
  await x.join(); assert.equal(await x.state(), "connected");
});
test("put out by the owner: it says so, and a new code starts over", async t => {
  const x = await dana(t); await x.join();
  const me = (await x.owner.people() as { people: { device: string; owner: boolean }[] }).people.find(p => !p.owner)!;
  await x.owner.remove(me.device);
  await until("told", async () => await x.state() === "removed");
  assert.equal((await x.s.setup()).state, "unauthorized");
  await x.s.act({ do: "code" }); await x.code(); await x.s.act({ do: "that-is-me", yes: true }); await x.approve();
});
test("one app at a time, and a wrong line changes nothing", async t => {
  const x = await dana(t);
  await assert.rejects(x.s.act({ do: "join", line: "hello" }), /isn't a line for a team/);
  assert.deepEqual(await readdir(x.home), [], "nothing was written");
  await x.join();
  assert.match((await x.s.paste("not a key", "bot"))!.problem!, /team's app/);
  await assert.rejects(x.s.act({ do: "join", line: x.line }), /already/);
});
test("the message menu through a relay: the chosen plugin opens its pop-up, and its answer goes back to Slack", async t => {
  const asked: any[] = []; let x: Awaited<ReturnType<typeof dana>>;
  const view = { type: "modal", callback_id: "ask", private_metadata: "m1", title: { type: "plain_text", text: "Send to Paseo" }, submit: { type: "plain_text", text: "Send" }, blocks: [{ type: "input", block_id: "w", label: { type: "plain_text", text: "Message" }, element: { type: "plain_text_input", action_id: "t" } }] };
  x = await dana(t, { call: async (_p, rpc, input: any) => {
    if (rpc !== "demo.menu") return { status: "absent", reason: "not-installed" } as never;
    asked.push(input); if (input.payload.type === "message_action") assert.deepEqual(await x.s.view({ do: "open", trigger: input.payload.trigger_id, view }), { ok: true, permalink: null });
    return { status: "ok", value: input.payload.type === "view_submission" ? { ack: { response_action: "clear" } } : {} } as never;
  } });
  await x.join(); await x.r.post(x.r.menu("message_action")); await until("told to choose", () => /choose which plugin/.test(JSON.stringify(x.r.slack.views)));
  await x.s.take("demo", { label: "Demo", chat: null, menu: "demo.menu" }); assert.equal((await x.s.setup()).offers.some(o => o.plugin === "demo" && o.menu), true);
  await x.s.act({ do: "menu", plugin: "demo" }); assert.deepEqual([(await x.s.setup()).menu?.label, (await x.s.setup()).menuNeeds], ["Demo", false]);
  await x.r.post(x.r.menu("message_action")); assert.equal(x.r.slack.views.at(-1)!.view.callback_id, "ask"); assert.equal(asked[0].person.user, DANA.user);
  assert.equal((await x.r.post(x.r.menu("view_submission", { view: { id: "V0ACME0001", ...view } }))).body, '{"response_action":"clear"}');
  assert.match((await x.s.view({ do: "permalink", channel: "C0ACME0001", ts: "1800000000.000100" }) as any).permalink, /^https:\/\/acme-example\.slack\.com\/archives\/C0ACME0001\/p1800000000000100$/);
  await x.r.post(x.r.menu("message_action", {}, SAM)); assert.equal(asked.length, 2);
});
