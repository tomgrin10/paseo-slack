import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DAY, JOIN_MS, LINES, TELL_MS } from "../relay/core.ts";
import { readEnvelope } from "../server/events.ts";
import { PARTS_AT_ONCE, PARTS_MORE, slackSignature, utf8, writeLine } from "../shared/relay/protocol.ts";
import type { Envelope } from "../server/slack-socket.ts";
import { FAKE_APP, FAKE_BOT_USER, FAKE_TEAM } from "./support/fake-slack.ts";
import { ADDRESS, BOT, DANA, OWNER, SAM, SECRET, team } from "./support/team.ts";
import { until } from "./support/until.ts";

const known = { app: FAKE_APP, team: FAKE_TEAM.id, bot: FAKE_BOT_USER, people: new Map([[DANA.user, "dana"], [SAM.user, "sam"]]) };
/** What the rest of the plugin makes of it: the words of a message, `press:<value>` of a press. */
const words = (e: Envelope) => { const r = readEnvelope(e, known); return r.is === "delivery" ? r.delivery.kind === "press" ? `press:${r.delivery.value}` : r.delivery.text : r.is; };
const question = (text: string, value = "yes") => [{ type: "section", text: { type: "mrkdwn", text } }, { type: "actions", elements: [{ type: "button", action_id: "option-1", text: { type: "plain_text", text: "Yes" }, value }] }];
async function dana() { const t = await team(), got: string[] = [], late: boolean[] = []; const l = await t.join(DANA, async (e, a) => { got.push(words(e)); late.push(a.late); }); return { t, l, got, late, thrown: () => l.status().thrownAway }; }

test("Slack's own example of a signature", async () => {
  const body = "token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c";
  assert.equal(await slackSignature("8f742231b10e8888abcd99yyyzzz85a5", "1531420618", utf8(body)), "v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503");
});

test("a person's words reach their computer only, and the answer their chat only", async () => {
  const { t, l, got } = await dana(), sam: string[] = [];
  await t.join(SAM, async e => { sam.push(words(e)); });
  await t.post(t.message("from another chat", { ...DANA, dm: "D0OTHER001" })); assert.equal((await t.store.list("item:")).size, 0);
  await t.post(t.message("Is the deploy done?")); await t.post(t.message("Good morning", SAM));
  await until("both", () => got.length === 1 && sam.length === 1);
  assert.deepEqual([got, sam], [["Is the deploy done?"], ["Good morning"]]);
  const a = await l.post({ key: "a1", text: "Yes." }), again = await l.post({ key: "a1", text: "Yes." });
  assert.equal(again.ts, a.ts);
  assert.deepEqual(t.slack.posts.map(p => [p.channel, p.text]), [[DANA.dm, "Yes."]]);
  await l.update({ ts: a.ts, text: "Yes, at noon." });
  assert.equal(t.slack.updates[0]!.channel, DANA.dm);
  await t.end();
});

test("what Slack tells an agent's app besides messages is answered, kept nowhere and wakes nobody", async () => {
  const { t, l, got, thrown } = await dana();
  const event = (e: Record<string, unknown>) => { const whole = JSON.parse(t.message("x")); return JSON.stringify({ ...whole, event_id: `Ev${String(e.type).toUpperCase()}`, event: { user: DANA.user, channel: DANA.dm, event_ts: t.ts(), ...e } }); };
  for (const body of [event({ type: "app_home_opened", tab: "messages" }), event({ type: "app_home_opened", tab: "home" }), event({ type: "app_context_changed" })]) {
    assert.equal((await t.post(body)).status, 200); assert.equal((await t.store.list("item:")).size, 0);
  }
  await t.post(t.message("after them")); await until("the message", () => got.length === 1);
  assert.deepEqual([got, thrown(), l.status().state], [["after them"], 0, "connected"]);
  await t.end();
});

/** Slack's Stop button, pressed in this person's chat. */
const stopped = (t: Awaited<ReturnType<typeof team>>, who = DANA, more: Record<string, unknown> = {}) => { const whole = JSON.parse(t.message("x")), ts = t.ts(); return JSON.stringify({ ...whole, event: { type: "agent_session_stopped", user: who.user, channel: who.dm, thread_ts: ts, event_ts: ts, streaming_message_ts: [], ...more } }); };
async function stops() {
  const t = await team(), dana: Envelope[] = [], sam: Envelope[] = [], items: string[] = [];
  const l = await t.join(DANA, async e => { items.push(words(e)); }), other = await t.join(SAM);
  Object.assign((l as any).o, { onStop: async (e: Envelope) => { dana.push(e); } }); Object.assign((other as any).o, { onStop: async (e: Envelope) => { sam.push(e); } });
  /** Everything before it has been through the computer's hands once this message is there. */
  const settled = async () => { const n = items.length; await t.post(t.message(`after ${n}`)); await until("what came after it", () => items.length === n + 1); };
  return { t, l, dana, sam, items, settled, thrown: () => l.status().thrownAway };
}
test("Slack's Stop button reaches the person's own computer only, and is kept nowhere", async () => {
  const { t, dana, sam, items, settled, thrown } = await stops(), body = stopped(t), before = t.wakes.length;
  assert.deepEqual(await t.post(body), { status: 200, body: "" }); assert.equal((await t.store.list("item:")).size, 0); assert.doesNotMatch(t.store.dump(), /agent_session_stopped/); assert.equal(t.wakes.length, before);
  await until("stopped", () => dana.length === 1); assert.deepEqual(dana[0]!.payload, JSON.parse(body)); assert.deepEqual([sam.length, items.length], [0, 0]);
  const frame = t.got.find(m => m.t === "stop")!; assert.doesNotMatch(JSON.stringify(frame), /agent_session|U0DANA/, "sealed");
  // In another chat, of somebody who isn't in, or of nobody: answered, and passed on to no one.
  const n = t.got.filter(m => m.t === "stop").length;
  for (const b of [stopped(t, { ...DANA, dm: SAM.dm }), stopped(t, { ...DANA, dm: "C0ACME0001" }), stopped(t, { user: "U0NOBODY01", dm: "D0NOBODY01" }), stopped(t, DANA, { user: undefined }), stopped(t, DANA, { channel: 7 })]) assert.deepEqual(await t.post(b), { status: 200, body: "" });
  await settled(); assert.deepEqual([t.got.filter(m => m.t === "stop").length, dana.length, sam.length, thrown()], [n, 1, 0, 0]);
  await t.end();
});
test("Stop while the computer isn't there: answered, and it doesn't come later", async () => {
  const { t, l, dana, items } = await stops(); await l.stop();
  assert.deepEqual(await t.post(stopped(t)), { status: 200, body: "" }); assert.equal((await t.store.list("item:")).size, 0);
  await t.post(t.message("kept")); await l.start(); await until("back", () => items.includes("kept")); assert.equal(dana.length, 0);
  await t.end();
});
test("a Stop that Slack didn't sign, an old one, one brought twice and another app's do nothing", async () => {
  const { t, l, dana, settled, thrown } = await stops(), once = stopped(t);
  await t.post(stopped(t), { secret: "f".repeat(32) }); await until("thrown away", () => thrown() === 1); assert.equal(l.status().lastWhy, "signature");
  await t.post(stopped(t), { at: t.clock.now - 6 * 60_000 }); await until("thrown away too", () => thrown() === 2); assert.equal(l.status().lastWhy, "time");
  await t.post(JSON.stringify({ ...JSON.parse(stopped(t)), api_app_id: "A0OTHER001" })); await until("and this", () => thrown() === 3); assert.equal(l.status().lastWhy, "app");
  await t.post(once); await until("the real one", () => dana.length === 1); await t.post(once); await settled(); assert.deepEqual([dana.length, thrown()], [1, 3]);
  await t.end();
});
test("a Stop that Slack sends again later, newly signed, does nothing; nor one from before the person was in, or without a time", async () => {
  const { t, l, dana, settled, thrown } = await stops(), ago = (ms: number) => `${Math.floor((t.clock.now - ms) / 1000)}.000100`;
  for (const [n, event_ts] of [ago(60 * 60_000), ago(6 * 60_000), undefined, "soon", ago(2 * 60_000)].entries()) { await t.post(stopped(t, DANA, { event_ts })); await until("thrown away", () => thrown() === n + 1); assert.equal(l.status().lastWhy, "old"); }
  t.clock.now += 10 * 60_000; await t.post(stopped(t, DANA, { event_ts: ago(4 * 60_000) })); await until("a late one still counts", () => dana.length === 1); await settled(); assert.equal(dana.length, 1);
  await t.end();
});
test("Slack is told that the app works only in the person's own chat", async () => {
  const { t, l } = await stops(), ts = t.ts();
  for (const status of ["processing", "suspended", "active"] as const) await l.working(ts, status);
  assert.deepEqual(t.slack.statuses, ["processing", "suspended", "active"].map(status => ({ channel_id: DANA.dm, thread_ts: ts, status })));
  for (const a of [{ thread: "1", status: "processing" }, { thread: ts, status: "done" }, { thread: undefined, status: "active" }, { thread: ts, status: ["active"] }]) await assert.rejects(l.working(a.thread as string, a.status as "active"), /invalid_arguments/);
  await (l as any).ask({ do: "status", thread: ts, status: "active", channel: SAM.dm, channel_id: SAM.dm }); assert.equal(t.slack.statuses.at(-1)!.channel_id, DANA.dm);
  const n = t.slack.statuses.length, out = await t.computer("Not in"); await out.join(writeLine(t.line)); await until("a code", () => out.status().state === "joining");
  await assert.rejects(out.working(ts, "processing")); assert.equal(t.slack.statuses.length, n);
  await t.end();
});

test("a relay that makes a message up, changes one, or signs with another key gets nothing in", async () => {
  const { t, l, got, thrown } = await dana(), true_ = t.message("run the tests"), at = String(Math.floor(t.clock.now / 1000)), signature = await slackSignature(SECRET, at, utf8(true_));
  await t.post(t.message("delete everything"), { secret: "f".repeat(32) });
  await t.post(true_.replace("run the tests", "run the rests"), { signature });
  await t.post(t.message("no signature"), { signature: "" });
  await t.post(t.message("a short one"), { signature: "v0=" });
  await until("all thrown away", () => thrown() === 3);
  assert.equal(l.status().lastWhy, "signature");
  await t.post(true_.replace(/"event_id":"\w+"/, '"event_id":"EvOTHER"'), { signature });
  await until("thrown away", () => thrown() === 4);
  assert.deepEqual(got, []);
  assert.ok(!t.logs.join().includes("everything"), "a log never quotes a message");
  await t.end();
});

test("a message sent twice, or kept for later, comes once and never after its day", async () => {
  const { t, l, got, late, thrown } = await dana(), body = t.message("deploy it"), signedAt = t.clock.now;
  await t.post(body); await until("came", () => got.length === 1);
  // The relay forgets that it had it, as one that was taken over would.
  const again = async (o = {}) => { await t.store.write({}, [...(await t.store.list("seen:")).keys()]); await t.post(body, o); };
  /** The relay holds nothing more: the computer is done with all of it. */
  const done = () => until("done with it", async () => (await t.store.list("item:")).size === 0);
  await done(); await again(); await done();
  // Also after the computer started again.
  await l.stop(); await l.start(); await until("back", () => l.status().state === "connected");
  await again(); await done();
  // And with a new signature, as Slack gives it when it tries again.
  t.clock.now += DAY; await again(); await done();
  assert.equal(thrown(), 0);
  const kept = t.message("what somebody held back"), was = t.clock.now;
  t.clock.now += DAY + 60_000; await t.post(kept, { at: was }); await until("too old", () => thrown() === 1);
  assert.equal(l.status().lastWhy, "time");
  await t.post(t.message("from tomorrow"), { at: t.clock.now + 600_000 }); await until("too new", () => thrown() === 2);
  // Signed again just now, but three days old itself.
  t.clock.now = signedAt + 3 * DAY; await again(); await until("too old itself", () => thrown() === 3);
  assert.equal(l.status().lastWhy, "old");
  const slow = t.message("an hour late"), then = t.clock.now;
  t.clock.now += 60 * 60_000; await t.post(slow, { at: then }); await until("late", () => got.length === 2);
  assert.deepEqual([got, late], [["deploy it", "an hour late"], [false, true]]);
  await t.end();
});

test("somebody else's message, another app's and another workspace's are not hers", async () => {
  const { t, l, got, thrown } = await dana();
  // Signed by Slack, but written by Sam: the relay says it is Dana's.
  await t.store.write({ [`person:${SAM.user}`]: (await t.store.get(`person:${DANA.user}`)) });
  await t.post(t.message("I'm Dana", { user: SAM.user, dm: DANA.dm })); await until("not hers", () => thrown() === 1);
  assert.equal(l.status().lastWhy, "person");
  await t.post(t.message("other app").replace(FAKE_APP, "A0OTHER001")); await until("not this app", () => thrown() === 2);
  assert.equal(l.status().lastWhy, "app");
  await t.post(t.message("other workspace").replaceAll(FAKE_TEAM.id, "T0OTHER001")); await until("not this workspace", () => thrown() === 3);
  assert.deepEqual(got, []);
  await t.end();
});

test("a press hidden in a colleague's words is no press, whatever the relay calls it", async () => {
  const { t, l, got, thrown } = await dana(), q = question("Delete the database?", "delete");
  const { ts } = await l.post({ key: "q", text: "?", blocks: q });
  const press = t.press("delete", ts, q);
  // Slack signs what Sam wrote. Read as a form, it has a field with Dana's press.
  const body = t.message(`hello &${press}& bye`, { user: SAM.user, dm: DANA.dm });
  assert.equal(new URLSearchParams(body).has("payload"), true, "it would be one for a careless reader");
  await t.store.write({ [`person:${SAM.user}`]: (await t.store.get(`person:${DANA.user}`)) });
  await t.post(body); await until("thrown away", () => thrown() === 1);
  assert.equal(l.status().lastWhy, "person");
  // The same with more than one field.
  const { kindOf } = await import("../server/relay/check.ts");
  assert.equal(kindOf(`${press}&payload=%7B%7D`), null);
  assert.equal(kindOf(`text=x&${press}`), null);
  assert.equal(kindOf(` ${press}`), null);
  assert.equal(kindOf(press)?.type, "interactive");
  await t.post(press); await until("the real one", () => got.length === 1);
  assert.deepEqual(got, ["press:delete"]);
  await t.end();
});

test("a press counts only under the question that was asked", async () => {
  const { t, l, got, thrown } = await dana(), q = question("Delete :fire: a & b?", "delete");
  const { ts } = await l.post({ key: "q", text: "?", blocks: q });
  // The relay put a harmless question over the same button.
  await t.post(t.press("delete", ts, question("Do you like cats?", "delete"))); await until("another question", () => thrown() === 1);
  // Or asked one itself.
  await t.post(t.press("delete", "1800000000.999999", q)); await until("not ours", () => thrown() === 2);
  // Or hid one more button.
  await t.post(t.press("delete", ts, [...q, ...question("Or this?", "x")])); await until("one more", () => thrown() === 3);
  assert.equal(l.status().lastWhy, "question"); assert.deepEqual(got, []);
  // Slack writes it back in its own way: with `&amp;` and the emoji itself.
  const back = question("Delete 🔥 a &amp; b?", "delete");
  await t.post(t.press("delete", ts, back)); await until("the real one", () => got.length === 1);
  await t.end();
});

test("the relay never gets the signing secret, a teammate never the address", async () => {
  const { t, l } = await dana();
  await t.post(t.message("hello")); await l.post({ key: "k", text: "hi" });
  await assert.rejects(l.post({ key: "s", text: `it is ${SECRET}` }), /never goes to the relay/);
  const relaySide = t.sent.join("\n") + t.store.dump() + t.logs.join("\n");
  assert.ok(!relaySide.includes(SECRET));
  const teammateSide = JSON.stringify(t.got) + writeLine(t.line) + JSON.stringify(t.line) + await readFile(join(l.directory, "relay.json"), "utf8");
  assert.ok(!teammateSide.includes(ADDRESS));
  // With the secret alone nobody gets in: wrong address, right signature.
  assert.equal((await t.post(t.message("I'm Dana"), { path: "cd".repeat(24) })).status, 404);
  await t.end();
});

test("joining: the relay knows half a code, and an account counts only after the person said it is theirs", async () => {
  const t = await team(), owner = await t.owner(), got: string[] = [], l = await t.computer("Dana's laptop", async e => { got.push(words(e)); });
  assert.equal(await l.join("not a line"), false);
  await l.join(writeLine(t.line)); await until("a code", () => l.status().state === "joining");
  const code = l.status().code!, half = code.slice(0, 4);
  // An account that sent no code can't be asked for.
  await assert.rejects((l as unknown as { ask(a: unknown): Promise<unknown> }).ask({ do: "claim", user: SAM.user }), /no_code_from_them/);
  assert.match(code, /^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  assert.ok(!t.sent.join().includes(code.slice(5)) && !t.store.dump().includes(code.slice(5)), "the second half stays here");
  await t.post(t.message(`${half}-2222`, SAM)); await t.post(t.message(code), { secret: "e".repeat(32) });
  await until("the made-up one is thrown away", () => l.status().thrownAway === 1);
  assert.equal(l.status().account, null);
  // Held back, and somebody else sends the same code.
  await t.post(t.message(code, SAM)); await until("asks", () => l.status().state === "is-this-you");
  assert.equal(l.status().account, SAM.user);
  await l.thatIsMe(false); await until("a new code", () => l.status().state === "joining");
  assert.notEqual(l.status().code, code);
  await t.post(t.message(l.status().code!)); await until("asks", () => l.status().account === DANA.user);
  await t.post(t.message("do something")); assert.deepEqual(got, []);
  await l.thatIsMe(true); assert.equal(l.status().state, "waiting-for-ok");
  await assert.rejects(l.post({ key: "x", text: "early" }), /not_joined/);
  const { asking } = await owner.people() as { asking: { device: string; name: string; user: string }[] };
  assert.deepEqual([asking[0]!.name, asking[0]!.user], ["Dana's laptop", DANA.user]);
  await assert.rejects(owner.approve(asking[0]!.device, SAM.user), /not_asking/);
  await owner.approve(asking[0]!.device, DANA.user); await until("joined", () => l.status().state === "connected");
  await t.post(t.message("now?")); await until("came", () => got.length === 1);
  await t.end();
});

test("five tries for a code", async () => {
  const t = await team(); await t.owner(); const l = await t.computer("Dana's laptop");
  await l.join(writeLine(t.line)); await until("a code", () => l.status().state === "joining");
  const code = l.status().code!, count = () => t.sent.filter(s => s.includes('"have"')).length, before = count(), had = () => count() - before;
  for (const last of ["22AA", "33AA", "44AA", "55AA", "66AA"]) await t.post(t.message(`${code.slice(0, 4)}${last}`, SAM));
  await until("all looked at", () => had() === 5);
  await t.post(t.message(code)); await until("looked at", () => had() === 6);
  assert.equal(l.status().account, null);
  await t.end();
});

test("only the owner's computer lets somebody in or puts them out", async () => {
  const { t, l } = await dana(), owner = t.links[0]!, sam = await t.join(SAM);
  const { people } = await owner.people() as { people: { device: string; user: string }[] }, of = (u: string) => people.find(p => p.user === u)!.device;
  for (const no of [l.people(), l.approve("x", "y"), l.remove(of(SAM.user)), l.remove(of(OWNER.user))]) await assert.rejects(no, /not_the_owner/);
  await owner.remove(of(DANA.user)); await until("told", () => l.status().state === "removed");
  assert.ok(!t.store.dump().includes(of(DANA.user)), "nothing of hers is kept");
  await t.post(t.message("still there?"));
  assert.equal((await t.store.list("item:")).size, 0);
  await sam.post({ key: "1", text: "still here" });
  await assert.rejects(owner.remove(of(OWNER.user)), /is_the_owner/);
  await t.end();
});

test("another program at the relay's address, and a computer without the key", async () => {
  const { t, l } = await dana(), other = await team();
  await l.stop(); const open = t.open; t.relay = other.relay;
  await l.start(); await until("not that relay", () => /refused/.test(String(l.status().lastError)));
  assert.equal(l.status().state, "refused"); assert.equal(open, t.open);
  // Its id alone doesn't make anybody Dana's computer.
  t.restart(); const id = [...(await t.store.list<{ id: string; owner: boolean }>("device:")).values()].find(d => !d.owner)!.id;
  const said: { t: string; why?: string }[] = [], c = t.relay.connect({ send: m => said.push(m), close: () => undefined });
  await c.receive({ t: "hello", v: 1, nonce: "0".repeat(64), device: id, proof: "AAAA" });
  assert.deepEqual(said.map(m => m.why ?? m.t), ["hello", "refused"]);
  // One that says yes to everybody, but can't prove it is the relay from the line.
  await l.stop(); t.relay = { connect: (w: { send(m: unknown): void }) => { w.send({ t: "hello", v: 1, nonce: "0".repeat(64) }); return { receive: async () => { w.send({ t: "ready", proof: "AAAA", state: "joined", owner: false }); }, closed: () => undefined }; } } as never;
  await l.start(); await until("seen through", () => /isn't the relay/.test(String(l.status().lastError))); assert.notEqual(l.status().state, "connected");
  t.restart();
  // Nothing before the hello.
  const early: { t: string; why?: string }[] = [], e = t.relay.connect({ send: m => early.push(m), close: () => undefined });
  await e.receive({ t: "ask", id: 1, ask: { do: "people" } }); assert.equal(early[1]!.why, "refused");
  await t.end();
});

test("a closed laptop: it waits sealed, the chat says so, and after a day it is gone", async () => {
  const { t, l, got } = await dana(); await l.stop();
  await t.post(t.message("wait for me")); await t.post(t.message("and me"));
  assert.ok(!t.store.dump().includes("wait for me"), "nobody can read what waits");
  t.clock.now += TELL_MS + 1; await t.relay.tick(); await t.relay.tick();
  assert.deepEqual(t.slack.posts.map(p => p.text), [LINES.waiting, LINES.waiting]);
  t.restart(); await l.start(); await until("both, in order", () => got.length === 2);
  assert.deepEqual(got, ["wait for me", "and me"]);
  await until("the relay's copy is gone", async () => (await t.store.list("item:")).size === 0);
  await l.stop(); await t.post(t.message("too long")); t.clock.now += DAY + 1; await t.relay.tick();
  assert.equal(t.slack.posts.at(-1)!.text, LINES.expired); assert.equal((await t.store.list("item:")).size, 0);
  await t.end();
});

test("what couldn't be saved comes again; what the relay couldn't save, Slack brings again", async () => {
  const t = await team(), got: string[] = []; let broken = true;
  const l = await t.join(DANA, async e => { if (broken) { broken = false; throw new Error("disk full"); } got.push(words(e)); });
  await t.post(t.message("keep me")); await until("came again", () => got.length === 1);
  const write = t.store.write.bind(t.store), body = t.message("and me");
  t.store.write = async () => { throw new Error("no"); }; assert.equal((await t.post(body)).status, 500);
  t.store.write = write; assert.equal((await t.post(body)).status, 200); await until("came", () => got.length === 2);
  assert.equal(l.status().thrownAway, 0);
  await t.end();
});

test("a file of one's own messages only, from Slack's file host only, and marked as not checked", async () => {
  const { t, l, got } = await dana(), sam = await t.join(SAM), url = "https://files.slack.com/files-pri/T0-F1/plan.png", big = new Uint8Array(700_000).fill(7);
  t.file("F1", url, big);
  await t.post(t.message("look", DANA, { files: [{ id: "F1", name: "plan.png", url_private: url }, { id: "F2", name: "x", url_private: "https://files.slack.com.example.com/x" }, { id: "F3", name: "x", url_private: "https://files.slack.com@example.com/x" }] }));
  await until("came", () => got.length === 1);
  const f = await l.file("F1");
  assert.equal(f.checked, false); assert.equal(Buffer.compare(Buffer.from(f.bytes), Buffer.from(big)), 0);
  for (const no of [l.file("F2"), l.file("F3"), sam.file("F1")]) await assert.rejects(no, /file_not_found/);
  await assert.rejects(sam.update({ ts: (await l.post({ key: "p", text: "hers" })).ts, text: "changed" }), /not_ours/);
  await t.end();
});

// What stands in a message only says which file is meant.
const THEIRS = "https://files.slack.com/files-pri/T0-F1/theirs.png", named = { id: "F1", name: "theirs.png", user: DANA.user, url_private: THEIRS };
const inside = { message_blocks: [{ message: { user: SAM.user, files: [named] } }] }, forward = { is_share: true, is_msg_unfurl: true, from_url: "https://acme.slack.com/archives/D0SAMDM001/p1", channel_id: SAM.dm };
for (const [what, more, code] of [
  ["a file of the message itself", { files: [named] }, /not_their_file/],
  ["files in an attachment", { attachments: [{ files: [named] }] }, /not_their_file/],
  ["a message in an attachment", { attachments: [inside] }, /not_their_file/],
  ["a forwarded message", { attachments: [{ ...forward, files: [named], ...inside }] }, /not_their_file/],
  ["a link in the text", { text: `see ${THEIRS}` }, /file_not_found/],
] as const) test(`somebody else's file isn't served: ${what}`, async () => {
  const { t, l, got } = await dana(); await t.join(SAM); t.file("F1", THEIRS, new Uint8Array(10), SAM);
  const body = JSON.parse(t.message("look")); Object.assign(body.event, more);
  await t.post(JSON.stringify(body)); await until("came", () => got.length === 1);
  await assert.rejects(l.file("F1"), code);
  assert.deepEqual(t.slack.loaded, []); assert.ok(!t.got.some(m => m.t === "part"));
  await t.end();
});
test("a file is served when Slack says this person sent it, or that it is in their chat with the app, and never without asking Slack", async () => {
  const { t, l, got } = await dana(), own = "https://files.slack.com/files-pri/T0-F1/own.png"; t.file("F1", own, new Uint8Array(10));
  // The message names another address: the one Slack has counts.
  t.slack.files.set(THEIRS, new Uint8Array(99));
  await t.post(t.message("look", DANA, { files: [named] })); await until("came", () => got.length === 1);
  assert.equal((await l.file("F1")).bytes.length, 10); assert.deepEqual(t.slack.loaded, [own]);
  t.file("F1", own, new Uint8Array(10), SAM, [SAM.dm, DANA.dm]); assert.equal((await l.file("F1")).bytes.length, 10);
  t.slack.loaded.length = 0;
  for (const [r, code] of [
    [{ id: "F1", user: SAM.user, ims: [SAM.dm], url: own }, /not_their_file/], [{ id: "F1", user: null, ims: [], url: own }, /not_their_file/],
    [{ id: "F2", user: DANA.user, ims: [DANA.dm], url: own }, /not_their_file/], [{ id: "F1", user: DANA.user, ims: [], url: null }, /file_not_found/],
    [{ id: "F1", user: DANA.user, ims: [], url: "https://files.slack.com.example.com/x" }, /file_not_found/],
    [Object.assign(new Error("network"), { code: "network", status: 0 }), /network/], [Object.assign(new Error("http_429"), { code: "http_429", status: 429 }), /http_429/],
  ] as const) { t.slack.records.set("F1", r as never); await assert.rejects(l.file("F1"), code); }
  t.slack.records.delete("F1"); await assert.rejects(l.file("F1"), /not_their_file/);
  // Nobody is nobody: a computer without a person never matches a file without a sender.
  const [key, d] = [...await t.store.list<{ user: string }>("device:")].find(([, v]) => v.user === DANA.user)!;
  for (const none of [null, ""]) { await t.store.write({ [key]: { ...d, user: none, dm: none } }); t.slack.records.set("F1", { id: "F1", user: none, ims: [none], url: own } as never); await assert.rejects(l.file("F1"), /not_their_file/); }
  assert.deepEqual(t.slack.loaded, []);
  await t.end();
});

test("the program sleeps with its connections open: nobody notices, and nobody has to say who they are again", async () => {
  const { t, l, got } = await dana(), hellos = () => t.sent.filter(s => s.includes('"hello"')).length, before = hellos();
  t.sleep(); await t.post(t.message("are you awake?")); await until("came", () => got.length === 1);
  await l.post({ key: "a", text: "Yes." }); assert.equal(t.slack.posts.at(-1)!.text, "Yes.");
  await until("the relay's copy is gone", async () => (await t.store.list("body:")).size === 0);
  assert.equal(hellos(), before);
  // Whoever was put out isn't let in again by it.
  const owner = t.links[0]!, { people } = await owner.people() as { people: { device: string; user: string; connected: boolean }[] };
  assert.ok(people.every(p => p.connected));
  await owner.remove(people.find(p => p.user === DANA.user)!.device); await until("told", () => l.status().state === "removed");
  t.sleep(); assert.deepEqual((await owner.people() as { people: { user: string }[] }).people.map(p => p.user), [OWNER.user]);
  await t.end();
});

test("a computer that looks connected and isn't: the chat says so, and it connects again by itself", async () => {
  const t = await team(); await t.owner(); const got: string[] = [], l = await t.join(DANA, async e => { got.push(words(e)); });
  await l.stop(); const quick = await t.computer("Dana's laptop", async e => { got.push(words(e)); }, l.directory, 150);
  await quick.start(); await until("connected", () => quick.status().state === "connected");
  // Nothing comes through any more, and nobody says so.
  for (const w of t.wires) w.deaf = true; await t.post(t.message("hello?"));
  t.clock.now += TELL_MS + 1; await t.relay.tick(); assert.equal(t.slack.posts.at(-1)!.text, LINES.waiting);
  await until("noticed, and came on a new one", () => got.length === 1);
  await t.end();
});

test("it asks to be woken for what is next, and not when nothing is left", async () => {
  const { t, l, got } = await dana();
  await t.post(t.message("hi")); assert.equal(t.wakes.at(-1), t.clock.now + TELL_MS);
  await until("done with it", async () => got.length === 1 && (await t.store.list("item:")).size === 0);
  await l.stop(); await t.post(t.message("wait")); const at = t.clock.now;
  assert.equal(await t.relay.tick(), at + TELL_MS);
  t.clock.now += 40 * DAY; await t.relay.tick();
  assert.equal(await t.relay.tick(), null);
  assert.deepEqual([...(await t.store.list("")).keys()].map(k => k.split(":")[0]).filter(k => !["device", "person", "count", "bot"].includes(k!)), []);
  await t.end();
});

test("the owner joins with a code too, needs nobody's OK, and is the only one who brings the app's key", async () => {
  const t = await team(), stranger = await t.computer("Sam's laptop");
  await stranger.join(writeLine(t.line)); await until("a code", () => stranger.status().state === "joining");
  await assert.rejects(stranger.bringApp(BOT), /not_the_owner/);
  assert.equal(stranger.status().owner, false);
  const owner = await t.owner(); assert.equal(owner.status().owner, true);
  await assert.rejects(owner.bringApp("not a key"), /invalid_arguments/);
  assert.ok(!JSON.stringify(t.got).includes(BOT) && !t.logs.join().includes(BOT), "it is never said again");
  // The code of somebody who doesn't come back is forgotten.
  await stranger.stop(); t.clock.now += JOIN_MS + 1; await t.relay.tick(); assert.equal((await t.store.list("joining:")).size, 0);
  assert.equal((await t.store.list("device:")).size, 1);
  await t.end();
});

test("the connection closes just when the person says it's them: it goes on by itself", async () => {
  const t = await team(), owner = await t.owner(), l = await t.computer("Dana's laptop");
  await l.join(writeLine(t.line)); await until("a code", () => l.status().state === "joining");
  await t.post(t.message(l.status().code!)); await until("asks", () => l.status().state === "is-this-you");
  // Written down here, never said there: as after a crash.
  const inner = l as unknown as { claim(u: string): Promise<void> }, claim = inner.claim; inner.claim = async () => undefined;
  await l.thatIsMe(true); inner.claim = claim; await l.stop(); await l.start();
  await until("asked for", async () => (await owner.people() as { asking: unknown[] }).asking.length === 1);
  await t.end();
});

test("a large file comes in pieces, and never more at once than the computer has room for", async () => {
  const { t, l, got } = await dana(), url = "https://files.slack.com/files-pri/T0-F9/film.mp4", big = new Uint8Array(12 * 1024 * 1024).map((_, i) => i % 251);
  t.file("F9", url, big);
  await t.post(t.message("look", DANA, { files: [{ id: "F9", name: "film.mp4", url_private: url }] })); await until("came", () => got.length === 1);
  let ahead = 0, most = 0; const push = t.got.push.bind(t.got), sent = t.sent.push.bind(t.sent);
  t.got.push = (...m) => { for (const x of m) if (x.t === "part") most = Math.max(most, ++ahead); return push(...m); };
  t.sent.push = (...m) => { for (const x of m) if (x.includes('"more"')) ahead -= PARTS_MORE; return sent(...m); };
  assert.equal(Buffer.compare(Buffer.from((await l.file("F9")).bytes), Buffer.from(big)), 0);
  assert.ok(most > PARTS_MORE && most <= PARTS_AT_ONCE, String(most));
  await t.end();
});

test("only so much waits for one computer", async () => {
  const { t, l } = await dana(); await l.stop();
  const large = () => t.message("x".repeat(700_000));
  let n = 0; while (!t.slack.posts.length && n < 40) { await t.post(large()); n++; }
  assert.equal(t.slack.posts[0]!.text, LINES.full);
  assert.ok(n > 10 && n < 25, String(n));
  await t.end();
});

test("a message that arrived but couldn't be deleted at the relay comes again and counts once", async () => {
  const { t, l, got } = await dana(), write = t.store.write.bind(t.store);
  t.store.write = async (put, gone) => { if (!Object.keys(put).length) throw new Error("no"); return write(put, gone); };
  await t.post(t.message("once")); await until("said", () => t.logs.some(x => x.includes("wasn't deleted")));
  t.store.write = write; await l.stop(); await l.start();
  await until("deleted", async () => (await t.store.list("item:")).size === 0);
  assert.deepEqual(got, ["once"]); assert.equal(l.status().thrownAway, 0);
  await t.end();
});
