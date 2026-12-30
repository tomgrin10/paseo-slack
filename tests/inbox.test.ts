import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Inbox, inboxFile, type InboxOptions } from "../server/inbox.ts";
import { readEnvelope, readHistory } from "../server/events.ts";
import { slackApi } from "../server/slack-api.ts";
import { dmEvent, FAKE_APP, FAKE_BOT_USER, FAKE_DEVELOPER, FAKE_DM, FAKE_TEAM, fakeSlack, pressPayload, type Stored } from "./support/fake-slack.ts";
import { until } from "./support/until.ts";
import type { ChatDelivery, ChatMessage } from "../shared/contract.ts";

const ID = `${FAKE_TEAM.id}-${FAKE_DEVELOPER}`;
const known = { isCode: (t: string) => t === "K7M2QX", app: FAKE_APP, team: FAKE_TEAM.id, bot: FAKE_BOT_USER, people: new Map([[FAKE_DEVELOPER, ID]]) };
const text = (d: ChatDelivery) => d.kind === "message" ? d.text : d.value;

async function setup(t: TestContext, over: Partial<InboxOptions> = {}) {
  const slack = await fakeSlack(), directory = await mkdtemp(join(tmpdir(), "paseo-slack-inbox-")), got: ChatDelivery[] = [];
  const made: Inbox[] = [], make = (more: Partial<InboxOptions> = {}) => { const i = new Inbox({ file: inboxFile(directory), backoff: { min: 5, max: 20 }, holdMs: 2_000, api: async () => slackApi({ token: slack.botToken, base: slack.base }),
    read: (m, id, dm) => readHistory(m, dm, { id, user: FAKE_DEVELOPER }, known), deliver: async e => { got.push(e.delivery); }, ...over, ...more }); made.push(i); return i; };
  const inbox = make();
  await inbox.use(FAKE_APP);
  t.after(async () => { await Promise.all(made.map(i => i.stop())); await slack.close(); await rm(directory, { recursive: true, force: true }); });
  /** A message in the DM's history `ago` seconds old. */
  const old = (ago: number, words: string, more: Partial<Stored> = {}): string => {
    const ts = `${Math.floor(Date.now() / 1000) - ago}.000100`;
    slack.dm.push({ type: "message", user: FAKE_DEVELOPER, text: words, ts, ...more }); return ts;
  };
  const bot = { user: FAKE_BOT_USER, bot_id: "B0ACME0001" };
  const live = (words: string, ts: string) => { const r = readEnvelope({ type: "events_api", payload: dmEvent(words, { ts }) } as never, known); assert.equal(r.is, "delivery"); return (r as { delivery: ChatDelivery }).delivery; };
  const asked = () => slack.calls.filter(c => c.method === "conversations.history" && !c.body.cursor).map(c => Number(c.body.oldest));
  return { slack, inbox, make, got, old, bot, live, asked };
}

test("a gap is read back in order, over several pages, each message once", async t => {
  const { inbox, got, old, live } = await setup(t), mark = old(300, "handled");
  await inbox.adopt(ID, FAKE_DM, { mark, seen: [mark], threads: [] });
  for (let i = 0; i < 8; i++) old(100 - i, `m${i}`);
  inbox.start(); inbox.hold();
  await inbox.take(live("new", `${Math.floor(Date.now() / 1000)}.000100`)); // live, before the reading back is done
  assert.equal(await inbox.catchUp(), true);
  await until("all there", () => got.length >= 9);
  assert.equal(await inbox.catchUp(), true);
  assert.deepEqual(got.map(text), ["m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7", "new"]);
  assert.equal((got[0] as ChatMessage).late, true);
});
test("never more than a day back, and from the last handled message when that is newer", async t => {
  const { inbox, got, old, asked } = await setup(t), day = 24 * 3600;
  old(day + 600, "too old"); old(day - 600, "within the day");
  await inbox.adopt(ID, FAKE_DM, { mark: `${Math.floor(Date.now() / 1000) - 5 * day}.000100`, seen: [], threads: [] });
  inbox.start(); await inbox.catchUp();
  await until("read", () => got.length === 1);
  assert.deepEqual(got.map(text), ["within the day"]);
  assert.ok(Math.abs(asked()[0]! - (Date.now() / 1000 - day)) < 30);
  await inbox.catchUp();
  assert.ok(asked()[1]! > Date.now() / 1000 - day + 300, "the second time from what it handled");
});
test("nobody's history is read before there is a place to read on from", async t => {
  const { inbox, slack, old } = await setup(t);
  old(60, "before it was set up"); inbox.start();
  assert.equal(await inbox.catchUp(), true);
  assert.equal(slack.calls.length, 0);
});
test("older than the last handled one and unknown: with an answer it stays out, without one it comes", async t => {
  const { inbox, got, old, bot } = await setup(t);
  const answered = old(90, "answered"); old(85, "the answer", { ...bot, thread_ts: answered });
  old(80, "overtaken by another one");
  const mark = old(60, "handled last");
  await inbox.adopt(ID, FAKE_DM, { mark, seen: [mark], threads: [] });
  inbox.start(); await inbox.catchUp();
  await until("read", () => got.length === 1);
  assert.deepEqual(got.map(text), ["overtaken by another one"]);
});
test("after the last handled one an answer in the thread hides nothing", async t => {
  const { inbox, got, old, bot } = await setup(t), root = old(300, "first question");
  await inbox.adopt(ID, FAKE_DM, { mark: root, seen: [root], threads: [root] });
  old(100, "a second one", { thread_ts: root }); old(90, "the answer to the first", { ...bot, thread_ts: root });
  inbox.start(); await inbox.catchUp();
  await until("read", () => got.length === 1);
  assert.equal(text(got[0]!), "a second one");
  assert.equal((got[0] as ChatMessage).thread, root);
});
test("a reply under an old message is found, though the message is out of reach", async t => {
  const { inbox, got, old } = await setup(t), root = old(3 * 24 * 3600, "days ago"), mark = old(600, "handled");
  await inbox.adopt(ID, FAKE_DM, { mark, seen: [mark, root], threads: [] });
  await inbox.adopt(ID, FAKE_DM, { mark, seen: [], threads: [mark] });
  // Known from the thread it was seen in.
  await inbox.take({ v: 1, kind: "message", id: "x", app: FAKE_APP, person: { id: ID, user: FAKE_DEVELOPER, team: FAKE_TEAM.id }, dm: FAKE_DM, ts: old(500, "in the thread", { thread_ts: root }), at: 0, thread: root, text: "in the thread", forwards: [], undelivered: [], cut: 0, pictures: [], clip: null });
  old(50, "a late reply", { thread_ts: root });
  inbox.start(); await inbox.catchUp();
  await until("both", () => got.length === 2);
  assert.deepEqual(got.map(text), ["in the thread", "a late reply"]);
});
test("the one-time code, the app's own words and edits are never read back as messages", async t => {
  const { inbox, got, old, bot } = await setup(t), mark = old(300, "handled");
  await inbox.adopt(ID, FAKE_DM, { mark, seen: [mark], threads: [] });
  old(50, "K7M2QX"); old(49, "own", bot); old(48, "changed", { subtype: "message_changed" }); old(47, "someone", { user: "U0STRANGER9" }); old(46, "thanks"); old(45, "real");
  inbox.start(); await inbox.catchUp();
  await until("read", () => got.length > 1);
  assert.deepEqual(got.map(text), ["thanks", "real"], "a word of six letters is a message");
});
test("a limit while reading back: waits as Slack asks, then goes on, and loses nothing", async t => {
  const { inbox, got, old, slack } = await setup(t), mark = old(300, "handled");
  await inbox.adopt(ID, FAKE_DM, { mark, seen: [mark], threads: [] });
  old(50, "missed");
  slack.fail("conversations.history", { status: 429, retryAfter: 1 }, 1);
  const from = Date.now();
  inbox.start(); assert.equal(await inbox.catchUp(), true);
  assert.ok(Date.now() - from >= 950);
  await until("read", () => got.length === 1);
});
test("a connection that ends while reading back doesn't move the place on", async t => {
  const { inbox, got, old, slack } = await setup(t), mark = old(300, "handled");
  await inbox.adopt(ID, FAKE_DM, { mark, seen: [mark], threads: [] });
  old(50, "missed");
  const free = slack.hold("conversations.history");
  inbox.start();
  const first = inbox.catchUp();
  await until("asked", () => slack.calls.some(c => c.method === "conversations.history"));
  inbox.closed(); free();
  assert.equal(await first, false);
  assert.equal((await inbox.handled(ID)).mark, mark);
  await inbox.catchUp(); await until("read", () => got.length === 1);
});
test("kept until the taker says it saved it, over a restart, in order; told once", async t => {
  let ok = false; const got: string[] = [], told: string[] = [];
  const o = { deliver: async (e: { delivery: ChatDelivery }) => { if (!ok) throw new Error("away"); got.push(text(e.delivery)); }, waiting: async (e: { delivery: ChatDelivery }) => { told.push(text(e.delivery)); }, tellMs: 20 };
  const { inbox, make, live } = await setup(t, o), at = Math.floor(Date.now() / 1000);
  inbox.start(); await inbox.catchUp();
  await inbox.take(live("one", `${at}.000100`)); await inbox.take(live("two", `${at}.000200`)); await inbox.take(live("one", `${at}.000100`));
  await until("told", () => told.length === 1);
  assert.equal((await inbox.waitingCount()).count, 2);
  await inbox.stop();
  const again = make();
  ok = true; again.start();
  await until("passed on", () => got.length === 2);
  assert.deepEqual(got, ["one", "two"]); assert.deepEqual(told, ["one"]);
  assert.equal((await again.waitingCount()).count, 0);
});
test("told once, though other messages are being saved at that moment", async t => {
  const told: string[] = []; let tries = 0;
  const { inbox, live } = await setup(t, { backoff: { min: 0, max: 0 }, tellMs: 0, deliver: async () => { tries++; await new Promise(r => setImmediate(r)); throw new Error("away"); }, waiting: async e => { told.push(e.id); } });
  const at0 = Math.floor(Date.now() / 1000), say = (n: number) => inbox.take(live(`m${n}`, `${at0}.000${100 + n}`));
  inbox.start(); await inbox.catchUp();
  await say(0); await Promise.all(Array.from({ length: 30 }, (_, i) => say(i + 1)));
  await until("told", () => told.length > 0); const at = tries;
  await until("tried on", () => tries > at + 50);
  assert.equal(told.length, 1);
});
test("a button press comes once, however often Slack sends it", async t => {
  const { inbox, got } = await setup(t), r = readEnvelope({ type: "interactive", payload: pressPayload("yes") } as never, known);
  assert.equal(r.is, "delivery");
  const d = (r as { delivery: ChatDelivery }).delivery;
  inbox.start(); await inbox.catchUp();
  await inbox.take(d); await inbox.take(d);
  await until("there", () => got.length === 1);
  assert.equal(text(got[0]!), "yes"); assert.equal(got[0]!.person.id, ID);
});
test("one that waits is never overtaken by the next one, however long a look at them takes", async t => {
  // The clock moves on between two of them, as on a busy computer.
  let clock = Date.now(), away = true; const tried: string[] = [];
  const { inbox, live } = await setup(t, { now: () => clock, backoff: { min: 5, max: 5 }, lane: async () => { clock++; return "acme"; }, deliver: async e => { tried.push(text(e.delivery)); if (away) throw new Error("away"); } });
  for (const [i, words] of ["one", "two", "three"].entries()) await inbox.take(live(words, `1790000000.00010${i}`));
  inbox.start();
  await until("tried often", () => tried.length >= 20); assert.deepEqual([...new Set(tried)], ["one"]);
  away = false; tried.length = 0; await until("all", () => tried.length >= 3); assert.deepEqual(tried.slice(-3), ["one", "two", "three"]);
});
test("one that is away holds up only its own, in order, and each is told about once", async t => {
  let away = true; const got: string[] = [], told: string[] = [], lane = (e: { delivery: ChatDelivery }) => text(e.delivery)[0]!;
  const { inbox, live } = await setup(t, { lane: async e => lane(e), tellMs: 10, waiting: async e => { told.push(text(e.delivery)); }, deliver: async e => { if (away && lane(e) !== "c") throw new Error("away"); got.push(text(e.delivery)); } }), at = Math.floor(Date.now() / 1000);
  inbox.start(); await inbox.catchUp();
  for (const [n, w] of ["a1", "b1", "c1", "a2", "c2", "b2"].entries()) await inbox.take(live(w, `${at}.000${100 + n}`));
  await until("the others", () => got.length === 2); await until("told", () => told.length === 2); assert.deepEqual([got, [...told].sort()], [["c1", "c2"], ["a1", "b1"]]);
  away = false; await until("all", () => got.length === 6); assert.deepEqual(got.filter(x => x[0] === "a"), ["a1", "a2"]); assert.deepEqual(got.filter(x => x[0] === "b"), ["b1", "b2"]); assert.equal(told.length, 2);
});
