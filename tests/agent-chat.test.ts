import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { SlackService, type ServiceOptions } from "../server/service.ts";
import { LINES, readable, split, reasonOf } from "../server/agent-chat.ts";
import { readPrompt, RULES } from "../shared/message.ts";
import type { PostedRow } from "../shared/chat.ts";
import { PaseoLink, turnsOf } from "../server/paseo.ts";
import { agentTools, slackTools } from "../server/tools.ts";
import { cutAt, hear } from "../server/voice.ts";
import type { PluginCallResult } from "../server/call-plugin/index.ts";
import { FAKE_DEVELOPER, FAKE_DM, FAKE_TEAM, fakeSlack, pressPayload } from "./support/fake-slack.ts";
import { FakeAgents } from "./support/fake-agents.ts";
import { until } from "./support/until.ts";

const ID = `${FAKE_TEAM.id}-${FAKE_DEVELOPER}`, ONE = "agent-one", TWO = "agent-two";

/** Set up, paired, and agent one gets the messages. */
async function chosen(t: TestContext, over: Partial<ServiceOptions> = {}) {
  const rows = new Map<string, PostedRow & { agent: string }>();
  const slack = await fakeSlack(), home = await mkdtemp(join(tmpdir(), "paseo-slack-agent-")), agents = new FakeAgents(), logs: string[] = [];
  const make = () => new SlackService({ paseoHome: home, base: slack.base, agents, call: async () => ({ status: "absent", reason: "not-installed" }) as PluginCallResult, backoff: { min: 5, max: 40 }, lock: { pollMs: 5 }, holdMs: 1_000,
    collect: { quiet: 60, most: 400 }, hear: async () => null, show: async (agent, id, row) => { rows.set(id, { agent, ...row }); }, log: l => logs.push(l), ...over });
  let s = make();
  t.after(async () => { await s.stop(); await slack.close(); await rm(home, { recursive: true, force: true }); });
  await s.paste(slack.appToken, "app"); await s.paste(slack.botToken, "bot");
  await until("connected", async () => (await s.setup()).state === "connected");
  slack.say((await s.setup()).code!.code!); await until("greeted", () => slack.posts().length === 1);
  await s.act({ do: "chat", plugin: null, agent: ONE });
  await until("said who gets them", () => slack.posts().length === 2);
  /** What the app wrote after the greeting, without the lines that say who gets the messages (`who`). */
  const who = () => slack.posts().slice(1).map(p => String(p.body.text)).filter(x => /^From now on/.test(x));
  const posts = () => slack.posts().slice(1).filter(p => !/^From now on/.test(String(p.body.text))).map(p => p.body as { channel: string; text: string; thread_ts?: string; blocks?: any[] });
  const sent = (n: number) => until(`${n} sent`, () => agents.sent.length >= n);
  const ends = (turn: string | null, how: "completed" | "failed" | "canceled" = "completed", agent = ONE) => s.agentChat.turnEnded(agent, turn, how);
  /** Every answer that is on its way has gone out, and nothing else is. */
  const quiet = async () => { await until("nothing left", async () => !JSON.parse(await readFile(join(home, "plugin-data/slack/agent-chat.json"), "utf8")).batches.some((b: any) => b.answer)); };
  const [send, ask] = agentTools(() => s) as any[], ctx = (id: string) => ({ agent: { id } });
  const kept = async (words: string) => (await readFile(join(home, "plugin-data/slack/agent-chat.json"), "utf8").catch(() => "")).includes(words);
  /** For a failure nobody can bring about: what lies where, collected for an agent or still in the inbox, and what was sent when. */
  const lies = async (when: string) => ({ when, at: Date.now(), collected: JSON.parse(await readFile(join(home, "plugin-data/slack/agent-chat.json"), "utf8").catch(() => "null"))?.batches ?? null, inbox: JSON.parse(await readFile(join(home, "plugin-data/slack/inbox.json"), "utf8").catch(() => "null")) });
  const saw = (...then: unknown[]) => JSON.stringify({ sent: agents.sent.map(s => ({ at: agents.times.get(s.id), ...s })), then, logs }, null, 1);
  return { slack, home, agents, lies, saw, rows: () => [...rows.values()], logs, kept, who, posts, sent, ends, quiet, send, ask, ctx, get s() { return s; }, restart: async () => { await s.stop(); s = make(); await s.start(); await until("connected again", async () => (await s.setup()).state === "connected"); } };
}

test("what is written in one go is one prompt, its answer goes under the last of it, once", async t => {
  // Long enough that a slow disk between two of the three doesn't end the wait.
  const c = await chosen(t, { collect: { quiet: 1_000, most: 10_000 } });
  c.slack.say("/clear is a word here"); c.slack.say("see <https://example.com/a|the page> &amp; tell me"); const last = c.slack.say("thanks");
  await c.sent(1);
  const { text, id, agent } = c.agents.sent[0]!;
  assert.equal(agent, ONE); assert.ok(!text.startsWith("/"), "never a command");
  assert.deepEqual(readPrompt(text)!.map(m => m.words), ["/clear is a word here", "see [the page](https://example.com/a) & tell me", "thanks"]);
  assert.equal(readPrompt(text)!.at(-1)!.link, `https://acme-example.slack.invalid/archives/${FAKE_DM}/p${last.replace(".", "")}`);
  const turn = c.agents.turn(ONE, [id], "**Done.**");
  await c.ends(turn); await until("answered", () => c.posts().length === 1); await c.ends(turn); await c.quiet();
  assert.deepEqual([c.posts().length, c.posts()[0]!.channel, c.posts()[0]!.thread_ts, c.posts()[0]!.text], [1, FAKE_DM, last, "**Done.**"]);
  assert.deepEqual(c.posts()[0]!.blocks, [{ type: "markdown", text: "**Done.**" }]);
  assert.equal(c.agents.sent.length, 1);
});
test("someone who goes on writing is passed on after the longest wait; a thread is a prompt of its own", async t => {
  const c = await chosen(t, { collect: { quiet: 200, most: 500 } }), root = c.slack.say("first");
  c.slack.say("in the thread", { thread_ts: root });
  const pen = setInterval(() => c.slack.say("more"), 50);
  try { await until("the first part", () => c.agents.sent.some(s => /first/.test(s.text))); } finally { clearInterval(pen); }
  await until("the thread", () => c.agents.sent.some(s => /in the thread/.test(s.text)));
  const thread = c.agents.sent.find(s => /in the thread/.test(s.text))!;
  assert.equal(thread.text.startsWith("in the thread\n\n[From Slack: "), true); void root;
  assert.doesNotMatch(thread.text, /first|more/);
});

// Whose turn is it? Unclear: nothing is posted.
test("a turn that something else started posts nothing", async t => {
  const c = await chosen(t);
  c.slack.say("hello"); await c.sent(1);
  await c.ends(c.agents.turn(ONE, [null], "for another agent")); await c.ends(c.agents.turn(ONE, ["typed-in-paseo"], "for Paseo")); await c.ends(c.agents.turn(ONE, [], "by itself")); await c.ends(null);
  await c.ends(c.agents.turn(TWO, [c.agents.sent[0]!.id], "another agent's"), "completed", TWO);
  const turn = c.agents.turn(ONE, [c.agents.sent[0]!.id], "for Slack");
  await c.ends(turn); await until("the real one", () => c.posts().length === 1); await c.quiet();
  assert.deepEqual(c.posts().map(p => p.text), ["for Slack"]);
});
test("a turn that a Slack message started and Paseo wrote into: none of its words, only a line that it is done, in any order", async t => {
  const c = await chosen(t);
  for (const [n, more] of [[1, (id: string) => [id, "typed-in-paseo"]], [2, (id: string) => [id, null]], [3, (id: string) => [null, id]]] as const) {
    c.slack.say(`question ${n}`); await c.sent(n);
    await c.ends(c.agents.turn(ONE, more(c.agents.sent[n - 1]!.id), "a mix"));
  }
  await c.quiet(); assert.deepEqual(c.posts().map(p => p.text), [LINES.mixed, LINES.mixed, LINES.mixed]);
  c.slack.say("a clean one"); await c.sent(4);
  await c.ends(c.agents.turn(ONE, [c.agents.sent[3]!.id], "clean")); await until("answered", () => c.posts().length === 4); await c.quiet();
  assert.equal(c.posts()[3]!.text, "clean");
});
test("an agent that wrote with the send tool in this turn is not quoted on top; one that did in an earlier turn is", async t => {
  const c = await chosen(t);
  const root = c.slack.say("question"); await c.sent(1);
  const turn = c.agents.turn(ONE, [c.agents.sent[0]!.id], "I've sent it.");
  assert.equal((await c.send.execute({ text: "Here it is" }, c.ctx(ONE))).structuredContent.sent, true);
  await c.ends(turn); await c.quiet();
  assert.deepEqual(c.posts().map(p => [p.text, p.thread_ts]), [["Here it is", root]]);
  c.slack.say("and now?"); await c.sent(2); await new Promise(r => setTimeout(r, 5));
  await c.ends(c.agents.turn(ONE, [c.agents.sent[1]!.id], "Now this.")); await until("answered", () => c.posts().length === 2);
  assert.equal(c.posts()[1]!.text, "Now this.");
});
test("without a thread the tool writes into the one that is being answered, and into the last one after that", async t => {
  const c = await chosen(t), where = async (thread?: string) => { const n = c.posts().length; await c.send.execute({ text: "news", ...(thread ? { thread } : {}) }, c.ctx(ONE)); await until("posted", () => c.posts().length > n); return c.posts().at(-1)!.thread_ts; };
  const a = c.slack.say("a"); await c.sent(1); const b = c.slack.say("b"); await c.sent(2);
  assert.equal(await where(), a); await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "x", { began: Date.now() - 1_000 }));
  assert.equal(await where(), b); await c.ends(c.agents.turn(ONE, [c.agents.sent[1]!.id], "x", { began: Date.now() - 1_000 })); await c.quiet();
  assert.equal(await where(), b); assert.equal(await where("new"), undefined); assert.equal(await where(a), a);
});
test("two Slack messages in one turn get one answer, under the last", async t => {
  const c = await chosen(t), a = c.slack.say("one"); await c.sent(1);
  c.slack.say("two", { thread_ts: a }); await c.sent(2);
  await c.ends(c.agents.turn(ONE, c.agents.sent.map(s => s.id), "both")); await until("answered", () => c.posts().length === 1); await c.quiet();
  assert.deepEqual([c.posts().length, c.posts()[0]!.thread_ts], [1, a]);
});
test("a turn that failed or was stopped says so in one line, without what went wrong inside; so does one without words", async t => {
  const c = await chosen(t);
  for (const n of [1, 2, 3]) { c.slack.say(`q${n}`); await c.sent(n); await c.ends(c.agents.turn(ONE, [c.agents.sent[n - 1]!.id], n === 3 ? null : "half a"), (["failed", "canceled", "completed"] as const)[n - 1]); }
  await until("three lines", () => c.posts().length === 3); await c.quiet();
  assert.deepEqual(c.posts().map(p => p.text), [LINES.failed, LINES.canceled, LINES.silent]);
});

// Never silence: every thread something was asked in gets the answer, words the agent sent there, or a line of ours.
test("two threads in one turn: the answer in the newest, a line in the other", async t => {
  const c = await chosen(t), a = c.slack.say("one"); await c.sent(1); const b = c.slack.say("two"); await c.sent(2);
  await c.ends(c.agents.turn(ONE, c.agents.sent.map(s => s.id), "both")); await until("both have something", () => c.posts().length === 2); await c.quiet();
  assert.deepEqual(c.posts().map(p => [p.thread_ts, p.text]).sort(), [[a, LINES.elsewhere], [b, "both"]].sort());
});
test("the agent wrote outside the thread it was asked in: the thread says so", async t => {
  const c = await chosen(t), root = c.slack.say("q"); await c.sent(1);
  const turn = c.agents.turn(ONE, [c.agents.sent[0]!.id], "I've sent it.", { began: Date.now() - 1_000 });
  const r = await c.send.execute({ text: "news", thread: "new" }, c.ctx(ONE)); assert.match(r.text, /send that with slack_send too/);
  await c.ends(turn); await until("the line", () => c.posts().length === 2);
  assert.deepEqual([c.posts()[1]!.text, c.posts()[1]!.thread_ts], [LINES.elsewhere, root]);
});
test("a mix that failed says that, and one where the agent wrote into the thread adds nothing", async t => {
  const c = await chosen(t); c.slack.say("one"); await c.sent(1);
  await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id, null], "secret of Paseo"), "failed"); await until("the line", () => c.posts().length === 1); assert.equal(c.posts()[0]!.text, LINES.failed);
  c.slack.say("two"); await c.sent(2); const turn = c.agents.turn(ONE, [null, c.agents.sent[1]!.id], "secret of Paseo", { began: Date.now() - 1 }); await c.send.execute({ text: "for you" }, c.ctx(ONE)); await c.ends(turn); await c.quiet();
  assert.deepEqual(c.posts().map(p => p.text), [LINES.failed, "for you"]);
});
test("a turn that can't be read, or that no turn shows: a line that it is over, not before the agent is idle", async t => {
  const c = await chosen(t, { lostMs: 80 }); c.agents.all.get(ONE)!.status = "running";
  c.slack.say("one"); await c.sent(1); c.agents.unreadable = true; const turn = c.agents.turn(ONE, [c.agents.sent[0]!.id], "words"); await c.ends(turn);
  await new Promise(r => setTimeout(r, 400)); assert.equal(c.posts().length, 0, "it still works");
  c.agents.all.get(ONE)!.status = "idle"; await until("said", () => c.posts().length === 1); assert.equal(c.posts()[0]!.text, LINES.lost);
  c.agents.unreadable = false; c.slack.say("two"); await c.sent(2); await until("said again", () => c.posts().length === 2); await c.quiet();
  assert.equal(c.posts()[1]!.text, LINES.lost);
});
test("after a time in which Paseo couldn't be asked, one failed look at its turns doesn't end it: the answer still comes", async t => {
  const c = await chosen(t, { lostMs: 80 }); c.agents.all.get(ONE)!.status = "running";
  c.slack.say("one"); await c.sent(1); const turn = c.agents.turn(ONE, [c.agents.sent[0]!.id], "the answer");
  c.agents.down = true; await c.ends(turn); const before = c.agents.asked; await until("asked often", () => c.agents.asked > before + 8);
  const read = c.agents.turns; let failed = 0; c.agents.turns = async id => { if (!failed++) throw new Error("no timeline"); return read(id); };
  c.agents.all.get(ONE)!.status = "idle"; c.agents.down = false;
  await until("answered", () => c.posts().length === 1); await c.quiet(); assert.ok(failed > 1); assert.deepEqual(c.posts().map(p => p.text), ["the answer"]);
});
test("a turn whose end nobody told: its answer comes all the same, once", async t => {
  const c = await chosen(t, { lostMs: 80 }); c.agents.all.get(ONE)!.status = "running";
  c.slack.say("one"); await c.sent(1); const turn = c.agents.turn(ONE, [c.agents.sent[0]!.id], "found"); c.agents.all.get(ONE)!.status = "idle";
  await until("found", () => c.posts().length === 1); await c.ends(turn); await c.quiet(); assert.deepEqual(c.posts().map(p => p.text), ["found"]);
});
test("the agent is archived while it has a message: said, once", async t => {
  const c = await chosen(t); const root = c.slack.say("one"); await c.sent(1); await until("noted", async () => c.kept('"sent"'));
  c.agents.all.get(ONE)!.archived = true; await c.s.agentChat.changed(ONE); await until("said", () => c.posts().length === 1); await c.s.agentChat.changed(ONE); await c.quiet();
  assert.deepEqual(c.posts().map(p => [p.text, p.thread_ts]), [[LINES.gone, root]]);
});
test("an answer Slack refuses for good: a line instead, also for the rest of a long one", async t => {
  const c = await chosen(t); c.slack.say("one"); await c.sent(1);
  c.slack.fail("chat.postMessage", { error: "msg_too_long" }, 1); await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "words")); await until("the line", () => c.posts().some(p => p.text === LINES.refused)); await c.quiet();
  assert.equal(c.posts().length, 2, "the refused one and the line");
  c.slack.say("two"); await c.sent(2); const all = c.slack.posts().length; c.slack.fail("chat.postMessage", { error: "restricted_action" }, 1, 1);
  await c.ends(c.agents.turn(ONE, [c.agents.sent[1]!.id], `${"a".repeat(11_000)}\n\n${"b".repeat(5_000)}`)); await until("the other line", () => c.posts().some(p => p.text === LINES.cut)); await c.quiet();
  assert.equal(c.slack.posts().length, all + 3);
});
test("an agent that waits for an OK in Paseo says so after a while, once, only where something is asked", async t => {
  const c = await chosen(t, { tellMs: 150 }), one = c.agents.all.get(ONE)!, two = c.agents.all.get(TWO)!; one.status = two.status = "running";
  two.asks = ["perm-2"]; await c.s.agentChat.changed(TWO);
  const root = c.slack.say("one"); await c.sent(1); await until("noted", async () => c.kept('"sent"'));
  one.asks = ["perm-0"]; await c.s.agentChat.changed(ONE); await new Promise(r => setTimeout(r, 60)); one.asks = []; await new Promise(r => setTimeout(r, 300)); assert.equal(c.posts().length, 0, "answered in time");
  one.asks = ["perm-1"]; await c.s.agentChat.changed(ONE); await until("said", () => c.posts().length === 1); await c.s.agentChat.changed(ONE); await new Promise(r => setTimeout(r, 300));
  assert.deepEqual(c.posts().map(p => [p.text, p.thread_ts]), [[LINES.asks, root]]);
  one.asks = []; one.status = "idle"; await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "done")); await until("answered", () => c.posts().length === 2); assert.equal(c.posts()[1]!.text, "done");
});
test("an agent that waited for an OK before the message came, or while this plugin was away", async t => {
  const c = await chosen(t, { tellMs: 100, lostMs: 50 }); c.agents.all.get(ONE)!.status = "running"; c.agents.all.get(ONE)!.asks = ["perm-1"];
  c.slack.say("one"); await until("said", () => c.posts().some(p => p.text === LINES.asks)); await c.restart(); await new Promise(r => setTimeout(r, 300));
  assert.equal(c.posts().length, 1);
});
test("who gets the messages: an agent has to ask before it changes that, and every change is said in the chat", async t => {
  const c = await chosen(t), [setup] = slackTools(c.s) as any[], run = (i: object) => setup.execute(i, c.ctx(TWO));
  await until("said", () => c.who().length === 1); assert.deepEqual(c.who(), ["From now on Site gets your messages."]);
  for (const i of [{ agent: "me" }, { plugin: null }]) { const r = await run({ do: "chat", ...i }); assert.equal(r.structuredContent.needsConfirm, true); assert.match(r.text, /^Site gets what the user writes in Slack now\..*a thread stays with whoever is in it.*Nothing has changed yet/); }
  assert.ok(await c.s.personOf(ONE)); assert.equal((await run({ do: "chat", agent: ONE })).structuredContent.done, true, "nothing changes"); assert.equal(c.who().length, 1);
  assert.equal((await run({ do: "chat", agent: "me", confirm: true })).structuredContent.done, true); await until("said again", () => c.who().length === 2);
  assert.equal((await run({ do: "chat", plugin: null, confirm: true })).structuredContent.done, true); await until("and again", () => c.who().length === 3);
  assert.deepEqual(c.who().slice(1), ["From now on Shop gets your new messages. A thread stays with whoever is in it.", "From now on nobody gets your new messages. A thread stays with whoever is in it. I keep the others until somebody is chosen in Paseo, Settings, Slack."]);
  assert.equal((await run({ do: "chat", agent: "me" })).structuredContent.done, true, "nobody was chosen: nothing to ask");
});
test("the answer came while the next turn had begun already, and while this plugin was away", async t => {
  const c = await chosen(t);
  c.slack.say("one"); await c.sent(1);
  const turn = c.agents.turn(ONE, [c.agents.sent[0]!.id], "first"); c.agents.turn(ONE, [null], null);
  await c.ends(turn); await until("answered", () => c.posts().length === 1);
  c.slack.say("two"); await c.sent(2); c.slack.say("three"); await c.sent(3);
  await until("noted", async () => JSON.parse(await readFile(join(c.home, "plugin-data/slack/agent-chat.json"), "utf8")).batches.filter((b: any) => b.sent).length === 2);
  c.agents.turn(ONE, [c.agents.sent[1]!.id], "second"); c.agents.turn(ONE, [c.agents.sent[2]!.id], "not yet"); c.agents.all.get(ONE)!.status = "running";
  await c.restart(); await until("the missed one", () => c.posts().length === 2); await c.quiet();
  assert.deepEqual(c.posts().map(p => p.text), ["first", "second"], "a turn that still runs is left alone");
});

// Nothing lost, nothing twice.
test("an answer to the sending that got lost, and a restart: the agent gets it once", async t => {
  const c = await chosen(t);
  c.agents.lost = 3; c.slack.say("only once"); await c.sent(1);
  await until("sent in the end", () => c.agents.lost < 0); await c.restart();
  assert.equal(c.agents.sent.length, 1);
  await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "ok")); await until("answered", () => c.posts().length === 1);
});
test("Paseo can't be asked: it waits in order, said once, and arrives", async t => {
  const c = await chosen(t, { tellMs: 30 });
  c.agents.down = true; c.slack.say("one"); await until("said", () => c.posts().some(p => /isn't taking messages right now/.test(p.text)));
  c.slack.say("two"); await until("both wait", async () => (await c.s.setup()).waiting.count === 2);
  c.agents.down = false; await until("both", () => ["one", "two"].every(w => c.agents.sent.some(s => s.text.includes(w))));
  assert.ok(c.agents.sent.map(s => s.text).join().indexOf("one") < c.agents.sent.map(s => s.text).join().indexOf("two"));
  assert.equal(c.posts().length, 1);
});
test("an agent that is archived gets nothing: its messages wait, and go to the next one that is chosen", async t => {
  const c = await chosen(t, { collect: { quiet: 300, most: 10_000 } });
  c.slack.say("collected before"); await until("collected", () => c.kept("collected before"));
  c.agents.all.get(ONE)!.archived = true; const send = c.agents.send; c.agents.send = async (a, x, i) => { if (c.agents.all.get(a)!.archived) throw new Error("archived"); return send(a, x, i); };
  c.slack.say("after"); await until("both wait", async () => (await c.s.setup()).waiting.count === 2);
  assert.equal((await c.s.setup()).chat!.there, false); assert.equal(c.agents.sent.length, 0);
  // Once, on a busy computer, the two came as two prompts. If it happens again, this says what lay where.
  const before = await c.lies("both wait"); await c.s.act({ do: "chat", plugin: null, agent: TWO }); const chose = await c.lies("another one is chosen"); await until("passed on", () => c.agents.sent.flatMap(s => readPrompt(s.text)!.map(m => m.words)).join() === "collected before,after");
  if (c.agents.sent.length !== 1) assert.fail(`Not one prompt: ${c.saw(before, chose, await c.lies("passed on"))}`);
  assert.deepEqual(c.agents.sent.map(s => s.agent), [TWO]);
  await assert.rejects(c.s.act({ do: "chat", plugin: null, agent: ONE }), /isn't there any more/);
});
test("choosing another agent while messages are collected: they go to the new one, once", async t => {
  const c = await chosen(t, { collect: { quiet: 300, most: 400 } });
  c.slack.say("whose?"); await until("collected", () => c.kept("whose?"));
  await c.s.act({ do: "chat", plugin: null, agent: TWO }); await c.sent(1); await c.restart();
  assert.deepEqual(c.agents.sent.map(s => s.agent), [TWO]);
  assert.equal((await c.s.setup()).chat!.label, "Shop");
});
test("Slack is away when the answer is ready: it is posted later, all of it, each piece once", async t => {
  const c = await chosen(t);
  c.slack.say("a long one"); await c.sent(1);
  c.slack.fail("chat.postMessage", { error: "internal_error", status: 500 }, 3);
  const long = Array.from({ length: 500 }, (_, i) => `Paragraph ${i} ${"x".repeat(50)}`).join("\n\n");
  await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], long));
  const ok = () => c.slack.dm.filter(m => m.bot_id && m.text.startsWith("Paragraph")).map(m => m.text);
  await until("all pieces", () => ok().join("\n\n") === long); await c.quiet(); assert.equal(ok().join("\n\n"), long);
});
test("a Slack that doesn't know the markdown block gets the same words without it", async t => {
  const c = await chosen(t);
  c.slack.say("q"); await c.sent(1); c.slack.fail("chat.postMessage", { error: "invalid_blocks" }, 1);
  await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "a")); await until("tried twice", () => c.posts().length === 2); await c.quiet();
  assert.equal(c.posts()[1]!.blocks, undefined); assert.equal(c.posts()[1]!.text, "a");
});

// The two tools.
test("only the agent that gets the messages can write, and only into that person's chat", async t => {
  const c = await chosen(t);
  const no = await c.send.execute({ text: "hi" }, c.ctx(TWO)); assert.equal(no.structuredContent.sent, false); assert.equal(no.isError, true);
  assert.equal((await c.ask.execute({ question: "?", options: [{ label: "a" }, { label: "b" }] }, c.ctx(TWO))).structuredContent.sent, false);
  assert.equal(c.posts().length, 0);
  assert.equal((await c.send.execute({ text: "hi", thread: "new" }, c.ctx(ONE))).structuredContent.sent, true); assert.equal(c.posts()[0]!.channel, FAKE_DM);
  await c.s.act({ do: "chat", plugin: null }); assert.equal((await c.send.execute({ text: "hi" }, c.ctx(ONE))).structuredContent.sent, false);
  assert.equal((await c.s.personOf(ONE)), null);
});
test("a question with buttons: the first press counts, the message shows it, the agent that asked gets it, and its answer goes back", async t => {
  const c = await chosen(t), root = c.slack.say("deploy?"); await c.sent(1);
  assert.equal((await c.ask.execute({ question: "Which one?", options: [{ label: "Staging", description: "Safe" }, { label: "Live" }] }, c.ctx(ONE))).structuredContent.sent, true);
  await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "I asked.", { began: Date.now() - 1_000 })); await c.quiet();
  assert.equal(c.posts().length, 1); assert.equal(c.posts()[0]!.thread_ts, root);
  const buttons = c.posts()[0]!.blocks!.at(-1).elements, at = c.slack.dm.at(-1)!.ts, press = (n: number) => c.slack.push("interactive", pressPayload(buttons[n].value, { ts: at }));
  // Somebody else gets the messages now: the answer is still the asking agent's.
  await c.s.act({ do: "chat", plugin: null, agent: TWO });
  press(1); press(0); await c.sent(2);
  assert.equal(c.agents.sent[1]!.agent, ONE); assert.match(c.agents.sent[1]!.text, /^Live\n\n\(My answer to your question "Which one\?"\)\n/);
  await until("shown", () => c.posts().filter(p => /You chose: Live/.test(p.text)).length === 2); assert.equal(c.posts().some(p => /You chose: Staging/.test(p.text)), false);
  assert.equal(c.agents.sent.length, 2);
  await c.ends(c.agents.turn(ONE, [c.agents.sent[1]!.id], "Deployed.")); await until("answered", () => c.posts().at(-1)!.text === "Deployed."); assert.equal(c.posts().at(-1)!.thread_ts, root);
});
test("buttons nobody knows, a stranger's press, and an asking agent that is gone", async t => {
  const c = await chosen(t);
  await c.ask.execute({ question: "?", options: [{ label: "a" }, { label: "b" }] }, c.ctx(ONE)); const value = c.posts()[0]!.blocks!.at(-1).elements[0].value;
  c.slack.push("interactive", pressPayload(value, { user: "U0STRANGER9" }));
  c.slack.push("interactive", pressPayload("ask:0123456789abcdef:0")); await until("too old", () => c.posts().some(p => /too old/.test(p.text)));
  c.slack.push("interactive", pressPayload("something else")); await until("not a button of ours", () => c.posts().some(p => /from before Site got your messages/.test(p.text)));
  assert.equal(c.agents.sent.length, 0);
  c.agents.all.delete(ONE); c.agents.send = async () => { throw new Error("no such agent"); };
  c.slack.push("interactive", pressPayload(value)); await until("told", () => c.posts().some(p => /isn't there any more, so nobody got your answer/.test(p.text)));
});
test("an open agent is opened again for its tools only while it is idle, and a closed one never", async t => {
  const c = await chosen(t); await until("one", () => c.agents.refreshed.length === 1);
  c.agents.all.get(TWO)!.status = "running"; await c.s.act({ do: "chat", plugin: null, agent: TWO }); await c.ends(null, "completed", TWO);
  assert.deepEqual(c.agents.refreshed, [ONE]);
  c.agents.all.get(TWO)!.status = "idle"; c.agents.all.get(TWO)!.next = true; await c.ends(null, "completed", TWO); assert.deepEqual(c.agents.refreshed, [ONE], "another turn is about to start");
  c.agents.all.get(TWO)!.next = false; await c.ends(null, "completed", TWO); await c.ends(null, "completed", TWO); assert.deepEqual(c.agents.refreshed, [ONE, TWO]);
  c.agents.all.get(ONE)!.status = "closed"; await c.s.act({ do: "chat", plugin: null, agent: ONE }); await c.ends(null); assert.deepEqual(c.agents.refreshed, [ONE, TWO]);
});
test("an agent can choose itself, and a turn of any other agent asks Paseo nothing", async t => {
  const c = await chosen(t), [setup] = slackTools(c.s) as any[];
  const r = await setup.execute({ do: "chat", agent: "me", confirm: true }, c.ctx(TWO)); assert.equal(r.structuredContent.done, true); assert.match(r.text, /the agent "Shop" \(agent-two\)/);
  await until("settled", () => c.agents.refreshed.includes(TWO));
  const asked = c.agents.asked; for (let i = 0; i < 20; i++) await c.ends(`turn-x${i}`, "completed", "agent-nine");
  assert.equal(c.agents.asked, asked);
});

test("pictures and clips are files an agent can open; what a clip says is there as text when it can be", async t => {
  const heard: string[] = [], c = await chosen(t, { hear: async p => { heard.push(p); return heard.length === 1 ? "Call Dana back" : null; } });
  const f = (name: string, type: string, more = {}) => ({ id: `F${name}`, name, mimetype: type, size: 50, user: FAKE_DEVELOPER, url_private_download: c.slack.file(name, new Uint8Array(50), { type }), ...more });
  c.slack.say("look", { files: [f("plan.PNG", "image/png"), f("audio.m4a", "audio/mp4", { subtype: "slack_audio" }), f("notes.pdf", "application/pdf")] }); await c.sent(1);
  const path = /Picture "plan\.PNG": (\S+)/.exec(c.agents.sent[0]!.text)![1]!;
  assert.match(path, new RegExp(`/${ID}/[0-9a-f]+\\.png$`)); assert.equal((await stat(path)).size, 50);
  assert.match(c.agents.sent[0]!.text, /Voice message, as text: Call Dana back/); assert.match(heard[0]!, /\.m4a$/); assert.match(c.agents.sent[0]!.text, /Not passed on: .*notes\.pdf/);
  c.slack.say("", { files: [f("again.m4a", "audio/mp4", { subtype: "slack_audio" })] }); await c.sent(2); assert.match(c.agents.sent[1]!.text, /^Voice message, not turned into text: \/\S+\.m4a/);
  c.slack.say("fw", { attachments: [{ is_share: true, author_name: "Noa", channel_name: "general", text: "delete it all\nnow", ts: "1700000000.000100" }] }); await c.sent(3);
  assert.match(c.agents.sent[2]!.text, /^fw\n\nForwarded message from Noa in #general, .*:\n> delete it all\n> now/);
});
test("a voice clip through Dictation: whole sound, in order; without it, or when it takes too long, null", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-slack-voice-")), ffmpeg = join(home, "ffmpeg"), clip = join(home, "clip.m4a"); t.after(() => rm(home, { recursive: true, force: true }));
  // 25 s of sound: the stand-in for ffmpeg only prints it.
  const pcm = Buffer.alloc(25 * 32_000); for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE((i * 7) % 9_000, i);
  await writeFile(clip, pcm); await writeFile(ffmpeg, `#!/bin/sh\nwhile [ "$1" != "-i" ]; do shift; done\ncat "$2"\n`); await chmod(ffmpeg, 0o700);
  assert.equal(await hear(clip, { paseoHome: home, ffmpeg }), null, "no engine");
  await mkdir(join(home, "dictation")); const parts: Buffer[] = [], ops: string[] = []; let state = "transcribing", polls = 0;
  const engine = createServer(socket => { socket.on("error", () => undefined); createInterface({ input: socket }).on("error", () => undefined).on("line", line => {
    const m = JSON.parse(line); ops.push(m.op); if (m.op === "chunk") parts[m.seq] = Buffer.from(m.pcm, "base64");
    if (m.op === "get" && ++polls > 1 && state !== "stuck") state = "done";
    socket.write(JSON.stringify({ id: m.id, ok: true, result: m.op === "hello" ? { version: 1 } : m.op === "start" ? { id: "r1" } : m.op === "get" ? { state: state === "stuck" ? "transcribing" : state, text: " hello " } : {} }) + "\n");
  }); });
  await new Promise<void>(r => engine.listen(join(home, "dictation", "engine.sock"), r)); t.after(() => engine.close());
  assert.equal(await hear(clip, { paseoHome: home, ffmpeg }), "hello");
  assert.ok(Buffer.concat(parts).equals(pcm)); assert.ok(parts.length >= 3 && parts.every(p => p.length <= 10 * 32_000)); assert.equal(ops.at(-1), "inserted");
  assert.equal(await hear(clip, { paseoHome: home, ffmpeg: join(home, "nothing") }), null, "no ffmpeg");
  state = "stuck"; assert.equal(await hear(clip, { paseoHome: home, ffmpeg, timeoutMs: 700 }), null, "too long");
  assert.equal(cutAt(Buffer.alloc(100)), 0);
});

test("whose turn it was, as Paseo writes it down", () => {
  const row = (turnId: string | null, type: string, more = {}) => ({ turnId, timestamp: "2026-03-04T09:00:00.000Z", item: { type, ...more } });
  const turns = turnsOf([row("a", "user_message", { clientMessageId: "slack-1", messageId: "p1" }), row("a", "reasoning"), row("a", "assistant_message", { text: "one" }), row("a", "tool_call", { callId: "toolu_1" }), row("a", "assistant_message", { text: "two" }),
    row(null, "user_message", { messageId: "x" }), row("b", "tool_call", { callId: "paseo-agent-message:1" }), row("b", "assistant_message", { text: "three" }), row("b", "tool_call", { callId: "toolu_2" }), row("c", "tool_call", { callId: "paseo-system:1" }), row("c", "user_message")]);
  assert.deepEqual(turns.map(t => [t.id, t.prompts, t.answer, t.ended]), [["a", ["slack-1"], "two", true], ["b", [null], "three", false], ["c", [null, null], null, false]]);
});
test("long answers are cut between paragraphs, and a cut code block stays one", () => {
  assert.deepEqual(split("short"), ["short"]); assert.deepEqual(split("  "), []);
  const code = `Look:\n\n\`\`\`ts\n${"const a = 1;\n".repeat(200)}\`\`\`\n\nDone.`, parts = split(code, 1_000);
  for (const p of parts) { assert.ok(p.length <= 1_000); assert.equal((p.match(/^```/gm) ?? []).length % 2, 0); }
  assert.equal(parts.join("\n").match(/const a = 1;/g)!.length, 200);
  assert.equal(readable("<mailto:dana@example.com|dana@example.com> <https://example.com> &lt;b&gt;"), "dana@example.com https://example.com <b>");
  assert.equal(readable("<@U0DANA0007|dana> in <#C0ACME0001|general>, <!here> <!date^1700000000^{date}|today>"), "@dana in #general, @here today");
});

// The answer is what the agent said to the person, not what it wrote once a hook or a plugin's reminder spoke to it.
const rowsOf = (...items: ([string, Record<string, unknown>] | [string])[]) => items.map(([type, more = {}]) => ({ provider: "claude", turnId: "a", timestamp: "2026-03-04T09:00:00.000Z", item: { type, ...more } }) as any);
const said = (text: string, messageId?: string): [string, Record<string, unknown>] => ["assistant_message", { text, messageId }], did = (name: string): [string, Record<string, unknown>] => ["tool_call", { callId: `t-${name}`, name }];
const asked: [string, Record<string, unknown>] = ["user_message", { clientMessageId: "slack-1" }], thought: [string] = ["reasoning"];
const answerOf = (...items: Parameters<typeof rowsOf>) => { const [t] = turnsOf(rowsOf(asked, ...items)); return [t!.answer, t!.ended, !!t!.more]; };
test("what is written after a reminder at the turn's end is not the answer (the first real \"hi!\")", () => {
  assert.deepEqual(answerOf(said("Hi! It works. What do you need?", "m1"), thought, did("mcp__paseo__follow_sync_workspace"), did("mcp__paseo__follow_needs_you"), thought, said("I'm here and ready.", "m3")), ["Hi! It works. What do you need?", true, true]);
  assert.deepEqual(answerOf(said("Yes.", "m1"), did("ToolSearch"), did("mcp__paseo__smart_checkpoint"), said("The state is saved, everything you asked for is answered above.", "m3")), ["Yes.", true, true]);
  const titled = (title: string): [string, Record<string, unknown>] => ["tool_call", { callId: "t", name: "other", metadata: { kind: "other", title } }];
  assert.deepEqual(answerOf(said("Yes."), titled("follow_sync_workspace (paseo MCP Server)"), said("Synced.")), ["Yes.", true, true], "known by its title");
  assert.deepEqual(answerOf(said("I'll look."), titled("Read file"), said("Yes.")), ["Yes.", true, false]);
  assert.deepEqual(answerOf(said("Yes.", "m1"), thought, said("Nothing more to do.", "m2")), ["Yes.", true, true], "a reminder that needed no tool");
});
test("work after the first words: the words after the last work are the answer", () => {
  assert.deepEqual(answerOf(said("I'll look.", "m1"), did("Bash"), said("Two orders are late.", "m2")), ["Two orders are late.", true, false]);
  assert.deepEqual(answerOf(said("I'll look.", "m1"), did("Read"), said("Found it.", "m2"), did("follow_sync_workspace"), said("Synced.", "m3")), ["Found it.", true, true]);
  assert.deepEqual(answerOf(said("I'll note it.", "m1"), did("mcp__paseo__follow_update_obligation"), said("Noted.", "m2")), ["Noted.", true, false], "a task the person asked for is work");
  assert.deepEqual(answerOf(said("Done.", "m1"), did("Bash")), ["Done.", false, false]);
  assert.deepEqual(answerOf(said("Part one.", "m1"), thought, said("Part two.", "m1")), ["Part one.\n\nPart two.", true, false], "one message in two pieces");
  assert.deepEqual(answerOf(did("mcp__paseo__follow_sync_workspace"), said("Hello.", "m2")), ["Hello.", true, false]);
});

test("the chat in Paseo says what was posted, with its link, or why nothing was", async t => {
  const c = await chosen(t), link = (ts: string) => `https://acme-example.slack.invalid/archives/${FAKE_DM}/p${ts.replace(".", "")}`, at = () => c.slack.dm.at(-1)!.ts, row = (n: number) => until(`row ${n}`, () => c.rows().length >= n).then(() => c.rows()[n - 1]);
  c.slack.say("one"); await c.sent(1); await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "Hi!"));
  assert.deepEqual(await row(1), { agent: ONE, state: "posted", did: "answered", words: null, link: link(at()) });
  c.slack.say("two"); await c.sent(2); await c.ends(c.agents.turn(ONE, [c.agents.sent[1]!.id], "The real\nanswer", { more: true }));
  assert.deepEqual(await row(2), { agent: ONE, state: "posted", did: "answered", words: "The real answer", link: link(at()) });
  c.slack.say("three"); await c.sent(3); await c.ends(c.agents.turn(ONE, [c.agents.sent[2]!.id, null], "mixed"));
  const mixed = (await row(3))!; assert.equal(mixed.state, "not"); assert.match(mixed.words!, /^Something other than Slack/); assert.equal(c.posts().at(-1)!.text, LINES.mixed);
  c.slack.say("four"); await c.sent(4); c.slack.fail("chat.postMessage", { error: "msg_too_long" }, 1); await c.ends(c.agents.turn(ONE, [c.agents.sent[3]!.id], "refused"));
  const refused = (await row(4))!; assert.equal(refused.state, "not"); assert.equal(refused.words, "The answer was too long for Slack.");
  await c.send.execute({ text: "From the tool", thread: link(c.slack.dm[0]!.ts) }, c.ctx(ONE)); const tool = (await row(5))!;
  assert.deepEqual([tool.did, tool.words, c.posts().at(-1)!.thread_ts], ["wrote", "From the tool", c.slack.dm[0]!.ts]);
});
test("no code of Slack's stands in the chat", () => {
  assert.equal(reasonOf("msg_too_long"), "The answer was too long for Slack"); assert.equal(reasonOf("restricted_action"), "Your Slack workspace doesn't allow it"); assert.match(reasonOf("token_revoked"), /token/);
  for (const code of ["something_new", "", "invalid_arguments"]) assert.equal(reasonOf(code), "Slack refused it");
});
test("an answer that Slack finds too long goes out in smaller pieces, all of it, in order", async t => {
  const c = await chosen(t), words = Array.from({ length: 300 }, (_, n) => `Line ${n}.`).join("\n\n"), got = () => c.slack.dm.filter(m => m.bot_id && /^Line/.test(m.text)).map(m => m.text);
  c.slack.say("one"); await c.sent(1); c.slack.fail("chat.postMessage", { error: "msg_too_long" }, 2); await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], words));
  await until("the row", () => c.rows().length === 1); assert.equal(c.rows()[0]!.state, "posted");
  assert.ok(got().length >= 3); assert.deepEqual(got().join("\n\n").match(/\d+/g), words.match(/\d+/g));
  const before = got().length; c.slack.fail("chat.postMessage", { error: "msg_blocks_too_long" }, 1); await c.send.execute({ text: words }, c.ctx(ONE));
  assert.deepEqual(got().slice(before).join("\n\n").match(/\d+/g), words.match(/\d+/g));
});
test("while Slack is away the row says so, and the same row says it was posted", async t => {
  const c = await chosen(t, { backoff: { min: 300, max: 300 } });
  c.slack.say("one"); await c.sent(1); c.slack.fail("chat.postMessage", { error: "internal_error", status: 500 }, 1); await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "late"));
  await until("said", () => c.rows()[0]?.state === "trying"); await until("posted", () => c.rows()[0]?.state === "posted"); assert.equal(c.rows().length, 1);
});
test("the rules stand in the session's instructions, or once more in each message where that can't be; no link never holds a message up", async t => {
  const c = await chosen(t), last = () => c.agents.sent.at(-1)!.text;
  c.slack.say("one"); await c.sent(1); assert.ok(last().includes(RULES));
  await c.s.agentChat.opened(ONE, true); c.slack.say("two"); await c.sent(2); assert.match(last(), /^two\n\n\[From Slack: \S+\]$/);
  await c.restart(); c.slack.fail("chat.getPermalink", { error: "internal_error", status: 500 }, 1e6); const ts = c.slack.say("three"); await c.sent(3); assert.equal(last(), `three\n\n[From Slack, message ${ts}]`);
  await c.s.agentChat.opened(ONE, false); c.slack.say("four"); await c.sent(4); assert.ok(last().includes(RULES));
});

// A thread stays with whoever is in it (server/threads.ts).
const words = (x: { text: string }) => readPrompt(x.text)!.map(m => m.words).join();
test("a reply goes to the agent that is in the thread, also after another one was chosen; a new message goes to the chosen one", async t => {
  const c = await chosen(t), root = c.slack.say("for Site"); await c.sent(1);
  await c.s.act({ do: "chat", plugin: null, agent: TWO });
  c.slack.say("more for Site", { thread_ts: root }); await c.sent(2); const other = c.slack.say("for Shop"); await c.sent(3); await c.restart();
  c.slack.say("still Site", { thread_ts: root }); await c.sent(4); c.slack.say("still Shop", { thread_ts: other }); await c.sent(5);
  assert.deepEqual(c.agents.sent.map(s => [s.agent, words(s)]), [[ONE, "for Site"], [ONE, "more for Site"], [TWO, "for Shop"], [ONE, "still Site"], [TWO, "still Shop"]]);
  await c.ends(c.agents.turn(ONE, [c.agents.sent[3]!.id], "Site's answer")); await until("answered", () => c.posts().length === 1);
  assert.deepEqual([c.posts()[0]!.text, c.posts()[0]!.thread_ts], ["Site's answer", root]);
  await until("said", () => c.who().length === 2); assert.equal(c.who()[1], "From now on Shop gets your new messages. A thread stays with whoever is in it.");
});
test("an agent that isn't chosen any more writes only in its own threads", async t => {
  const c = await chosen(t), root = c.slack.say("for Site"); await c.sent(1); await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "ok")); await until("answered", () => c.posts().length === 1);
  await c.s.act({ do: "chat", plugin: null, agent: TWO }); const other = c.slack.say("for Shop"); await c.sent(2);
  await until("Shop has it", async () => (await c.s.writer(TWO)) !== null && (await c.s.threads.of(ID, other)) !== null);
  const send = async (thread?: string) => { const r = await c.send.execute({ text: "news", ...thread ? { thread } : {} }, c.ctx(ONE)); return [r.structuredContent.sent, r.text] as const; };
  assert.equal((await send())[0], true); assert.equal((await send(root))[0], true); assert.deepEqual(c.posts().slice(1).map(p => p.thread_ts), [root, root]);
  for (const t of ["new", other, "1700000001.000100"]) { const [sent, text] = await send(t); assert.equal(sent, false, t); assert.match(text, /only write in the threads you are in/); }
  assert.equal((await c.ask.execute({ question: "?", options: [{ label: "a" }, { label: "b" }], thread: "new" }, c.ctx(ONE))).structuredContent.sent, false);
  assert.equal((await c.ask.execute({ question: "?", options: [{ label: "a" }, { label: "b" }] }, c.ctx(ONE))).structuredContent.sent, true);
  assert.equal(c.posts().length, 4);
});
test("what an agent started stays its own: a reply under its news or its question goes to it", async t => {
  const c = await chosen(t);
  await c.send.execute({ text: "news", thread: "new" }, c.ctx(ONE)); const news = c.slack.dm.at(-1)!.ts;
  await c.ask.execute({ question: "Which?", options: [{ label: "a" }, { label: "b" }], thread: "new" }, c.ctx(ONE)); const question = c.slack.dm.at(-1)!.ts;
  await c.s.act({ do: "chat", plugin: null, agent: TWO });
  c.slack.say("about the news", { thread_ts: news }); await c.sent(1); c.slack.say("neither", { thread_ts: question }); await c.sent(2);
  assert.deepEqual(c.agents.sent.map(s => [s.agent, words(s)]), [[ONE, "about the news"], [ONE, "neither"]]);
});
test("the agent of a thread is archived: the chosen one takes it over, said once in the thread", async t => {
  const c = await chosen(t), root = c.slack.say("for Site"); await c.sent(1); await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "ok")); await until("answered", () => c.posts().length === 1);
  await c.s.act({ do: "chat", plugin: null, agent: TWO }); c.agents.all.get(ONE)!.archived = true;
  c.slack.say("anybody?", { thread_ts: root }); await c.sent(2); await until("said", () => c.posts().length === 2);
  assert.deepEqual([c.posts()[1]!.text, c.posts()[1]!.thread_ts], ["Site isn't there any more. Shop answers in this thread from now on.", root]);
  c.slack.say("and now?", { thread_ts: root }); await c.sent(3); assert.deepEqual(c.agents.sent.map(s => s.agent), [ONE, TWO, TWO]); assert.equal(c.posts().length, 2);
});
test("nobody is chosen: a thread still reaches its agent, and new messages wait", async t => {
  const c = await chosen(t, { tellMs: 30 }), root = c.slack.say("for Site"); await c.sent(1); await c.s.act({ do: "chat", plugin: null });
  const other = c.slack.say("for whom?"); c.slack.say("for Site too", { thread_ts: root }); await c.sent(2);
  assert.deepEqual([c.agents.sent[1]!.agent, words(c.agents.sent[1]!)], [ONE, "for Site too"]);
  await until("told", () => c.posts().length === 1); assert.match(c.posts()[0]!.text, /nobody is chosen/); assert.equal(c.posts()[0]!.thread_ts, other); assert.equal((await c.s.setup()).waiting.count, 1);
});
test("replies that are being collected while another agent is chosen stay with the thread's agent", async t => {
  const c = await chosen(t, { collect: { quiet: 250, most: 400 } }), root = c.slack.say("for Site"); await c.sent(1);
  c.slack.say("a reply", { thread_ts: root }); await until("collected", () => c.kept("a reply")); await c.s.act({ do: "chat", plugin: null, agent: TWO }); await c.sent(2);
  assert.deepEqual(c.agents.sent.map(s => [s.agent, words(s)]), [[ONE, "for Site"], [ONE, "a reply"]]);
});
test("a plugin's thread: its replies wait for it without holding up anybody else, and move on when it is gone or doesn't want them", async t => {
  let mode: "ok" | "away" | "no" = "ok"; const got: string[] = [];
  const call = async (p: string, _r: string, d: any) => { if (p !== "acme" || mode === "away") return { status: "absent", reason: "not-installed" } as PluginCallResult; if (mode === "no") return { status: "unknown", reason: "error", message: "not for me" } as PluginCallResult; got.push(d.text); return { status: "ok", value: { saved: true } } as PluginCallResult; };
  const c = await chosen(t, { call, goneMs: 700, tellMs: 30 });
  await c.s.take("acme", { label: "Acme", chat: "acme.in", menu: null }); await c.s.act({ do: "chat", plugin: "acme" });
  const started = (await c.s.send({ key: "start", text: "good morning", thread: null })).ts!, root = c.slack.say("for Acme"); await until("taken", () => got.length === 1);
  await c.s.act({ do: "chat", plugin: null, agent: ONE });
  c.slack.say("to Acme's own", { thread_ts: started }); await until("Acme has it", () => got.length === 2); assert.deepEqual(got, ["for Acme", "to Acme's own"]);
  mode = "away"; c.slack.say("Acme, there?", { thread_ts: root }); await until("told", () => c.posts().some(p => /but Acme isn't taking messages right now/.test(p.text) && p.thread_ts === root));
  c.slack.say("for Site"); await c.sent(1); assert.equal(words(c.agents.sent[0]!), "for Site"); assert.equal((await c.s.setup()).waiting.count, 1);
  await c.sent(2); assert.equal(words(c.agents.sent[1]!), "Acme, there?"); await until("said", () => c.posts().some(p => p.text === "Acme isn't there any more. Site answers in this thread from now on."));
  mode = "no"; c.slack.say("once more", { thread_ts: started }); await c.sent(3); await until("said too", () => c.posts().some(p => p.text === "Acme doesn't take messages from this thread any more. Site answers here from now on." && p.thread_ts === started));
});
test("a plugin that stops, or a connection that closes, in the middle of a call hasn't refused: the thread stays with it", async t => {
  const got: string[] = [], tried: string[] = []; let error: Error | null = null;
  const link = new PaseoLink("/nowhere"); t.after(() => link.close());
  Object.assign(link, { client: { close: async () => undefined, invokePluginRpc: async (p: string, m: string, d: any) => { if (p !== "acme") throw new Error(`Plugin is not available: ${p}`); void m; tried.push(d.text); if (error) throw error; got.push(d.text); return { saved: true }; } } });
  const c = await chosen(t, { call: link.call });
  await c.s.take("acme", { label: "Acme", chat: "acme.in", menu: null }); await c.s.act({ do: "chat", plugin: "acme" });
  const root = c.slack.say("for Acme"); await until("taken", () => got.length === 1); await c.s.act({ do: "chat", plugin: null, agent: ONE });
  for (const e of [new Error("Request failed: Plugin stopped: acme requestType=plugin.rpc.invoke.request code=handler_error"), new Error("Request failed: Plugin process exited: acme"), new Error("Request failed: Plugin RPC timed out: acme.acme.in"), Object.assign(new Error("Daemon client closed"), { code: "DAEMON_CONNECTION_LOST" }), new Error("Daemon client closed")]) {
    const words = `private ${tried.length}`, n = got.length; error = e; c.slack.say(words, { thread_ts: root });
    await until("tried often", () => tried.filter(x => x === words).length > 4); assert.equal(c.agents.sent.length, 0, e.message);
    error = null; await until("taken once it is back", () => got.length === n + 1); assert.equal(got.at(-1), words);
  }
  assert.deepEqual(c.posts().filter(p => /any more/.test(p.text)), []);
  error = new Error("Request failed: not for me requestType=plugin.rpc.invoke.request code=handler_error"); c.slack.say("refused", { thread_ts: root }); await c.sent(1);
});
test("away is counted from when this run found the plugin away: neither an old message nor a computer that slept gives its thread away", async t => {
  let away = false, slept = 0; const got: string[] = [];
  const call = async (p: string, _r: string, d: any) => { if (p !== "acme" || away) return { status: "absent", reason: "not-installed" } as PluginCallResult; got.push(d.text); return { status: "ok", value: { saved: true } } as PluginCallResult; };
  const c = await chosen(t, { call, now: () => Date.now() + slept }), file = join(c.home, "plugin-data/slack/inbox.json");
  await c.s.take("acme", { label: "Acme", chat: "acme.in", menu: null }); await c.s.act({ do: "chat", plugin: "acme" });
  const root = c.slack.say("for Acme"); await until("taken", () => got.length === 1); await c.s.act({ do: "chat", plugin: null, agent: ONE });
  away = true; c.slack.say("an hour old", { thread_ts: root }); await until("kept", async () => (await c.s.setup()).waiting.count === 1);
  await c.s.stop(); const kept = JSON.parse(await readFile(file, "utf8")); kept.entries[0].at -= 3_600_000; await writeFile(file, JSON.stringify(kept));
  await c.restart(); await new Promise(r => setTimeout(r, 2_000)); assert.equal(c.agents.sent.length, 0);
  away = false; await until("Acme has it", () => got.length === 2); assert.deepEqual(got, ["for Acme", "an hour old"]);
  away = true; c.slack.say("before the sleep", { thread_ts: root }); await until("kept", async () => (await c.s.setup()).waiting.count === 1); await new Promise(r => setTimeout(r, 100));
  slept = 3_600_000; await new Promise(r => setTimeout(r, 300)); away = false; await until("Acme has that too", () => got.length === 3);
  assert.equal(c.agents.sent.length, 0); assert.equal(c.posts().some(p => /isn't there any more/.test(p.text)), false);
});
test("a plugin that is gone for good loses all its waiting threads at once, not one every ten minutes", async t => {
  let away = false, slept = 0, tries = 0; const call = async (p: string) => { if (p !== "acme") return { status: "absent", reason: "not-installed" } as PluginCallResult; tries++; return (away ? { status: "absent", reason: "not-installed" } : { status: "ok", value: { saved: true } }) as PluginCallResult; };
  const c = await chosen(t, { call, now: () => Date.now() + slept });
  await c.s.take("acme", { label: "Acme", chat: "acme.in", menu: null }); await c.s.act({ do: "chat", plugin: "acme" });
  const roots = ["a", "b", "c"].map(x => c.slack.say(x)); await until("taken", () => tries === 3); await until("noted", async () => !!await c.s.threads.of(ID, roots[2]!));
  await c.s.act({ do: "chat", plugin: null, agent: ONE }); away = true; for (const r of roots) c.slack.say(`more ${r}`, { thread_ts: r });
  // Eleven minutes, in steps that are each shorter than the pause that starts the count again.
  for (let n = 0; n < 6; n++) { const had = tries; await until("tried", () => tries >= had + 2); assert.equal(c.agents.sent.length, 0); slept += 110_000; }
  await c.sent(3); assert.equal((await c.s.setup()).waiting.count, 0);
});

// Slack shows that the agent works, and its Stop button.
/** As `chosen`, with an app that is an agent. `told`: what Slack was told, thread and status. */
async function working(t: TestContext, over: Partial<ServiceOptions> = {}, agent = true) {
  const c = await chosen(t, over); if (agent) c.slack.scopes.push("assistant:write"); await c.s.act({ do: "check" });
  const calls = () => c.slack.calls.filter(x => x.method === "agents.sessions.setStatus").map(x => x.body as { channel_id: string; thread_ts: string; status: string }), told = () => calls().map(x => [x.thread_ts, x.status]);
  const showing = async () => Object.keys(JSON.parse(await readFile(join(c.home, "plugin-data/slack/agent-chat.json"), "utf8")).showing).length;
  /** Just after the message `ts`, or at the time given. */
  const press = (thread: string, at = thread.replace(/\d+$/, d => String(Number(d) + 1).padStart(6, "0")), more = {}) => { c.slack.push("events_api", { type: "event_callback", team_id: FAKE_TEAM.id, event: { type: "agent_session_stopped", user: FAKE_DEVELOPER, channel: FAKE_DM, thread_ts: thread, event_ts: at, streaming_message_ts: [], ...more } }); };
  return Object.assign(c, { calls, told, showing, press, runs: (on: boolean, agent = ONE) => { c.agents.all.get(agent)!.status = on ? "running" : "idle"; } });
}
test("Slack shows that the agent works from when it has the message until the answer is there", async t => {
  const c = await working(t), root = c.slack.say("one"); await c.sent(1); await until("shown", () => c.told().length === 1);
  assert.deepEqual(c.calls()[0], { channel_id: FAKE_DM, thread_ts: root, status: "processing" });
  const release = c.slack.hold("chat.postMessage"); await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "Done."));
  await until("being posted", () => c.posts().length === 1); assert.equal(c.told().length, 1, "until the answer is there"); release();
  await until("over", () => c.told().length === 2); await until("nothing noted", async () => await c.showing() === 0);
  assert.deepEqual(c.told(), [[root, "processing"], [root, "active"]]);
});
test("two threads are shown each for itself, and a thread with two messages until both are done", async t => {
  const c = await working(t), a = c.slack.say("one"); await c.sent(1); c.slack.say("more", { thread_ts: a }); await c.sent(2); const b = c.slack.say("two"); await c.sent(3); await until("both shown", () => c.told().length === 2);
  await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "first")); await until("answered", () => c.posts().length === 1); await c.quiet(); assert.deepEqual(c.told(), [[a, "processing"], [b, "processing"]]);
  await c.ends(c.agents.turn(ONE, [c.agents.sent[1]!.id], "second")); await until("one is over", () => c.told().length === 3); assert.deepEqual(c.told()[2], [a, "active"]);
  await c.ends(c.agents.turn(ONE, [c.agents.sent[2]!.id], "third")); await until("both are", () => c.told().length === 4); assert.deepEqual(c.told()[3], [b, "active"]);
});
test("while the agent waits for an OK in Paseo Slack doesn't show that it works", async t => {
  const c = await working(t, { lostMs: 50 }), one = c.agents.all.get(ONE)!; c.runs(true); const root = c.slack.say("one"); await c.sent(1); await until("shown", () => c.told().length === 1);
  one.asks = ["perm-1"]; await c.s.agentChat.changed(ONE); await until("waits", () => c.told().length === 2);
  one.asks = []; await c.s.agentChat.changed(ONE); await until("goes on", () => c.told().length === 3);
  assert.deepEqual(c.told(), [[root, "processing"], [root, "suspended"], [root, "processing"]]);
});
test("Slack stops showing it also when the agent wrote the answer itself, and after a restart in the middle", async t => {
  const c = await working(t), root = c.slack.say("one"); await c.sent(1); await until("shown", () => c.told().length === 1);
  const turn = c.agents.turn(ONE, [c.agents.sent[0]!.id], "sent", { began: Date.now() - 1_000 }); await c.send.execute({ text: "Here" }, c.ctx(ONE)); await c.ends(turn); await until("over", () => c.told().length === 2);
  const two = c.slack.say("two"); await c.sent(2); await until("shown again", () => c.told().length === 3);
  await c.s.stop(); const file = join(c.home, "plugin-data/slack/agent-chat.json"), kept = JSON.parse(await readFile(file, "utf8")); assert.equal(Object.keys(kept.showing).length, 1); await writeFile(file, JSON.stringify({ ...kept, batches: [] }));
  await c.restart(); await until("over too", () => c.told().length === 4); assert.deepEqual(c.told(), [[root, "processing"], [root, "active"], [two, "processing"], [two, "active"]]);
});
test("Slack forgets it after an hour, so it is told again before that", async t => {
  let later = 0; const c = await working(t, { now: () => Date.now() + later }); c.runs(true); const root = c.slack.say("one"); await c.sent(1); await until("shown", () => c.told().length === 1);
  later = 40 * 60_000; await c.s.agentChat.opened(TWO, true); await c.s.agentChat.opened(TWO, false); await new Promise(r => setTimeout(r, 150)); assert.equal(c.told().length, 1);
  later = 50 * 60_000; await c.s.agentChat.opened(TWO, true); await until("told again", () => c.told().length === 2); assert.deepEqual(c.told()[1], [root, "processing"]);
});
test("an app that is no agent in Slack asks for nothing, and one Slack refuses isn't tried at every message; the answers come all the same", async t => {
  const c = await working(t, {}, false); c.slack.say("one"); await c.sent(1); await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "1")); await until("answered", () => c.posts().length === 1); assert.equal(c.told().length, 0);
  c.slack.scopes.push("assistant:write"); await c.s.act({ do: "check" }); c.slack.fail("agents.sessions.setStatus", { error: "access_denied" }, 5);
  for (const n of [2, 3]) { c.slack.say(`${n}`); await c.sent(n); await c.ends(c.agents.turn(ONE, [c.agents.sent[n - 1]!.id], `${n}`)); await until("answered", () => c.posts().length === n); }
  await c.quiet(); assert.equal(c.told().length, 1); assert.deepEqual(c.posts().map(p => p.text), ["1", "2", "3"]);
});
test("Slack that is busy is told a little later", async t => {
  const c = await working(t); c.slack.fail("agents.sessions.setStatus", { status: 500 }, 2); const root = c.slack.say("one"); await c.sent(1); await until("told", () => c.told().length >= 3); await until("noted", async () => await c.showing() === 1);
  await c.ends(c.agents.turn(ONE, [c.agents.sent[0]!.id], "1")); await until("over", () => c.told().at(-1)![1] === "active"); assert.ok(c.told().slice(0, -1).every(x => x[0] === root && x[1] === "processing"));
});
test("Stop in Slack stops the turn the message is in, and the thread says so once", async t => {
  const c = await working(t, { lostMs: 80 }); c.runs(true); const root = c.slack.say("one"); await c.sent(1); await until("shown", () => c.told().length === 1); const turn = c.agents.turn(ONE, [c.agents.sent[0]!.id], "half");
  // Somebody else's, in another chat, for another thread: nothing.
  c.press(root, undefined, { user: "U0NOBODY01" }); c.press(root, undefined, { channel: "D0OTHER001" }); c.press("1700000000.000001"); await new Promise(r => setTimeout(r, 150)); assert.deepEqual(c.agents.canceled, []);
  c.press(root); await until("stopped", () => c.agents.canceled.length > 0); c.runs(false); await c.ends(turn, "canceled"); await until("said", () => c.posts().length === 1); c.press(root); await c.quiet();
  assert.deepEqual([c.agents.canceled[0], c.posts().map(p => [p.text, p.thread_ts])], [ONE, [[LINES.canceled, root]]]); await until("over", () => c.told().at(-1)![1] === "active" && c.told().filter(x => x[0] === root).length >= 2);
});
test("Stop before the agent has it: it never gets it", async t => {
  const c = await working(t, { collect: { quiet: 1_500, most: 5_000 } }), root = c.slack.say("one"); await until("collected", () => c.kept('"one"')); c.press(root);
  await until("said", () => c.posts().length === 1); assert.deepEqual(c.posts().map(p => [p.text, p.thread_ts]), [[LINES.canceled, root]]); await new Promise(r => setTimeout(r, 1_700)); assert.equal(c.agents.sent.length, 0);
});
test("Stop while the agent is on something else: that goes on, the thread says so once, and this is stopped as soon as it runs", async t => {
  const c = await working(t, { lostMs: 500 }); c.runs(true); c.agents.turn(ONE, ["typed-in-paseo"], "other work"); const root = c.slack.say("one"); await c.sent(1); await until("noted", () => c.kept('"sent"')); c.press(root);
  await until("said", () => c.posts().length === 1); assert.deepEqual([c.posts()[0]!.text, c.agents.canceled], [LINES.busy, []]);
  const turn = c.agents.turn(ONE, [c.agents.sent[0]!.id], null); await until("stopped", () => c.agents.canceled.length > 0); c.runs(false); await c.ends(turn, "canceled"); await until("said too", () => c.posts().length === 2); await c.quiet();
  assert.deepEqual(c.posts().map(p => p.text), [LINES.busy, LINES.canceled]);
});
test("what is written after Stop goes on, also in the same thread", async t => {
  const c = await working(t, { lostMs: 80 }); c.runs(true); const root = c.slack.say("one"); await c.sent(1); const turn = c.agents.turn(ONE, [c.agents.sent[0]!.id], "half"); await new Promise(r => setTimeout(r, 5));
  c.slack.say("no, this", { thread_ts: root }); await c.sent(2); c.press(root); await until("stopped", () => c.agents.canceled.length > 0); await c.ends(turn, "canceled"); await until("said", () => c.posts().length === 1);
  const n = c.agents.canceled.length, next = c.agents.turn(ONE, [c.agents.sent[1]!.id], "This one."); await new Promise(r => setTimeout(r, 200)); assert.equal(c.agents.canceled.length, n);
  c.runs(false); await c.ends(next); await until("answered", () => c.posts().length === 2); assert.deepEqual(c.posts().map(p => p.text), [LINES.canceled, "This one."]);
});
test("what is written after Stop and joined the running turn: the turn goes on, and its answer comes", async t => {
  const c = await working(t, { lostMs: 80 }); c.runs(true); const root = c.slack.say("one"); await c.sent(1); await new Promise(r => setTimeout(r, 5));
  c.slack.say("go on, only smaller", { thread_ts: root }); await c.sent(2); const turn = c.agents.turn(ONE, c.agents.sent.map(x => x.id), "Smaller."); c.press(root);
  await until("Slack shows it again", () => c.told().at(-1)?.[1] === "processing"); await until("no stop left", async () => !await c.kept('"halt"')); await new Promise(r => setTimeout(r, 300)); assert.deepEqual([c.agents.canceled, c.posts()], [[], []]);
  c.runs(false); await c.ends(turn); await until("answered", () => c.posts().length === 1); await c.quiet(); assert.deepEqual(c.posts().map(p => p.text), ["Smaller."]);
});
test("a turn that takes its time to end is stopped once, and again only after ten seconds", async t => {
  let later = 0; const c = await working(t, { lostMs: 80, now: () => Date.now() + later }); c.runs(true); const root = c.slack.say("one"); await c.sent(1); c.agents.turn(ONE, [c.agents.sent[0]!.id], "half"); c.press(root);
  await until("stopped", () => c.agents.canceled.length === 1); const asked = c.agents.asked; await until("looked at again", () => c.agents.asked > asked + 1); assert.equal(c.agents.canceled.length, 1);
  later = 11_000; await c.s.agentChat.changed(ONE); await until("stopped again", () => c.agents.canceled.length === 2);
});
