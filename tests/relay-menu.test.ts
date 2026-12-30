import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DAY } from "../relay/core.ts";
import { kindOf } from "../server/relay/check.ts";
import type { Envelope } from "../server/slack-socket.ts";
import { DANA, SAM, team } from "./support/team.ts";
import { until } from "./support/until.ts";

const POPUP = { type: "modal", callback_id: "send_to_paseo_modal", private_metadata: "ref-1", title: { type: "plain_text", text: "Send to Paseo" }, submit: { type: "plain_text", text: "Send" }, blocks: [{ type: "input", block_id: "words", label: { type: "plain_text", text: "Message" }, element: { type: "plain_text_input", action_id: "text" } }, { type: "actions", elements: [{ type: "button", action_id: "more", text: { type: "plain_text", text: "More :rocket:" }, value: "more" }] }] };
/** As Slack sends it back: an id, a state, defaults of its own, and each block with the id it was sent with. */
const back = (sent: any, view: any = POPUP, more = {}) => ({ view: { id: "V0ACME0001", team_id: "T0ACME0001", hash: "1.abc", state: { values: {} }, clear_on_close: false, ...view, blocks: view.blocks.map((b: any, n: number) => ({ block_id: sent?.blocks[n]?.block_id, optional: false, ...b })), ...more } });
async function dana(t: TestContext) {
  const r = await team(), live: Envelope[] = [], stored: Envelope[] = [];
  const x = { r, live, stored, ack: async (_e: Envelope): Promise<Record<string, unknown> | void> => undefined, l: null as unknown as Awaited<ReturnType<typeof r.join>>, thrown: () => x.l.status().thrownAway, async open() { const m = r.menu("message_action"); assert.equal((await r.post(m)).status, 200); } };
  x.l = await r.join(DANA, async e => { stored.push(e); }, async e => { live.push(e); if (e.payload!.type === "message_action") await x.l.openView(String(e.payload!.trigger_id), POPUP); return x.ack(e); });
  t.after(() => r.end()); return x;
}

test("the message menu: the computer opens the pop-up, gets what was typed, and its answer is Slack's answer", async t => {
  const x = await dana(t); await x.open();
  assert.deepEqual([x.live.length, (x.live[0]!.payload as any).message.text], [1, "The deploy fails since noon"]);
  assert.deepEqual(x.r.slack.views.map(v => [v.op, v.view.callback_id]), [["open", "send_to_paseo_modal"]]);
  x.ack = async () => ({ response_action: "clear" });
  const a = await x.r.post(x.r.menu("view_submission", back(x.r.slack.views[0]?.view)));
  assert.deepEqual(a, { status: 200, body: '{"response_action":"clear"}', json: true });
  // A press in the pop-up, and the pop-up changed after it, also once the relay slept.
  x.ack = async () => undefined; assert.deepEqual(await x.r.post(x.r.menu("block_actions", { ...back(x.r.slack.views[0]?.view), container: { type: "view", view_id: "V0ACME0001" }, actions: [{ action_id: "more" }] })), { status: 200, body: "" });
  x.r.sleep(); await x.l.updateView("V0ACME0001", { ...POPUP, private_metadata: "ref-2" }); assert.deepEqual(x.r.slack.views.at(-1)!.to, "V0ACME0001");
  assert.equal((await x.r.post(x.r.menu("view_submission", back(x.r.slack.views.at(-1)!.view, { ...POPUP, private_metadata: "ref-2" })))).status, 200);
  // Nothing of it waits anywhere, and the pop-up's id is forgotten after a day.
  assert.equal(x.stored.length, 0); assert.equal(/deploy fails|item:|body:/.test(x.r.store.dump()), false); assert.match(x.r.store.dump(), /view:/);
  x.r.clock.now += DAY + 1; await x.r.relay.tick(); assert.doesNotMatch(x.r.store.dump(), /view:/); assert.equal(x.thrown(), 0);
});
test("a pop-up the answer itself brings counts as the computer's own", async t => {
  const x = await dana(t); await x.open(); const next = { ...POPUP, title: { type: "plain_text", text: "Which agent?" } };
  x.ack = async () => ({ response_action: "update", view: next }); const a = await x.r.post(x.r.menu("view_submission", back(x.r.slack.views[0]?.view)));
  x.ack = async () => undefined; assert.equal((await x.r.post(x.r.menu("view_submission", back(JSON.parse(a.body).view, next)))).status, 200); assert.equal(x.live.length, 3);
});
test("a pop-up the computer didn't send, a press from before, one brought twice, and somebody else's do nothing", async t => {
  const x = await dana(t); await x.open(); const no = async (body: string, o = {}) => assert.equal((await x.r.post(body, o)).status, 500);
  for (const changed of [{ ...POPUP, title: { type: "plain_text", text: "Lunch poll" } }, { ...POPUP, private_metadata: "ref-9" }, { ...POPUP, callback_id: "other" }, { ...POPUP, external_id: "another" }, { ...POPUP, submit: { type: "plain_text", text: "OK" } }, { ...POPUP, blocks: [{ type: "section", text: { type: "plain_text", text: "Win a prize" } }, ...POPUP.blocks] }]) await no(x.r.menu("view_submission", back(x.r.slack.views[0]?.view, changed)));
  assert.deepEqual([x.thrown(), x.l.status().lastWhy], [6, "question"]);
  await no(x.r.menu("view_submission", back(x.r.slack.views[0]?.view)), { secret: "f".repeat(32) }); assert.equal(x.l.status().lastWhy, "signature");
  await no(x.r.menu("view_submission", back(x.r.slack.views[0]?.view)), { at: x.r.clock.now - 6 * 60_000 }); assert.equal(x.l.status().lastWhy, "time");
  assert.equal(x.live.length, 1);
  const once = x.r.menu("view_submission", back(x.r.slack.views[0]?.view)); assert.equal((await x.r.post(once)).status, 200); await no(once); assert.equal(x.live.length, 2);
});
test("only the two ways: a message never comes as a question, and a question never waits like a message", () => {
  const form = (p: object) => `payload=${encodeURIComponent(JSON.stringify({ user: { id: "U1" }, ...p }))}`, event = JSON.stringify({ type: "event_callback", event_id: "Ev1", event: {} });
  assert.deepEqual([kindOf(event), kindOf(event, "menu")].map(Boolean), [true, false]);
  for (const type of ["message_action", "view_submission", "view_closed", "block_suggestion"]) assert.deepEqual([kindOf(form({ type })), kindOf(form({ type }), "menu")].map(Boolean), [false, true]);
  assert.deepEqual([kindOf(form({ type: "block_actions", container: { type: "message" } }), "menu"), kindOf(form({ type: "shortcut" }), "menu"), kindOf(`${form({ type: "message_action" })}&x=1`, "menu")], [null, null, null]);
  const stop = JSON.stringify({ type: "event_callback", event_id: "Ev2", event: { type: "agent_session_stopped" } });
  assert.deepEqual([kindOf(stop), kindOf(stop, "menu"), kindOf(stop, "stop"), kindOf(event, "stop"), kindOf(form({ type: "message_action" }), "stop"), kindOf(form({ type: "block_actions" }), "stop")].map(Boolean), [false, false, true, false, false, false]);
});
test("a computer opens a pop-up only with a trigger that came to it, and changes only its own person's", async t => {
  const x = await dana(t), sam = await x.r.join(SAM), first = x.r.menu("message_action"), trigger = JSON.parse(new URLSearchParams(first).get("payload")!).trigger_id as string;
  await x.r.post(first); await x.r.post(x.r.menu("block_actions", { ...back(x.r.slack.views[0]?.view), container: { type: "view" } }));
  await assert.rejects(sam.openView(trigger, POPUP), /expired_trigger_id/); await assert.rejects(x.l.openView("made.up", POPUP), /expired_trigger_id/);
  await assert.rejects(sam.updateView("V0ACME0001", POPUP), /not_ours/); await assert.rejects(x.l.updateView("V0OTHER001", POPUP), /not_ours/);
  x.r.clock.now += 11_000; await assert.rejects(x.l.openView(trigger, POPUP), /expired_trigger_id/);
  assert.equal(x.r.slack.views.length, 1);
});
test("nobody there: a pop-up says so at once, what was typed stays, and somebody who hasn't joined learns how", async t => {
  const x = await dana(t); await x.open(); await x.l.stop();
  await x.r.post(x.r.menu("message_action")); assert.match(JSON.stringify(x.r.slack.views.at(-1)), /isn't connected right now, so nothing was sent/);
  const a = await x.r.post(x.r.menu("view_submission", back(x.r.slack.views[0]?.view))); assert.equal(a.status, 200); assert.match(JSON.parse(a.body).errors.words, /nothing was sent/);
  await x.r.post(x.r.menu("message_action", {}, SAM)); assert.match(JSON.stringify(x.r.slack.views.at(-1)), /doesn't know you yet/);
  assert.equal(x.live.length, 1);
});
test("a computer that says nothing, or can't answer: Slack is told that it didn't work", async t => {
  const x = await dana(t); await x.open();
  x.ack = async () => { throw new Error("busy"); }; assert.equal((await x.r.post(x.r.menu("view_submission", back(x.r.slack.views[0]?.view)))).status, 500);
  for (const w of x.r.wires) w.deaf = true;
  const began = Date.now(); assert.equal((await x.r.post(x.r.menu("view_submission", back(x.r.slack.views[0]?.view)))).status, 500); assert.ok(Date.now() - began < 3_000, "within Slack's three seconds");
  await until("nothing hangs", () => (x.r.relay as any).questions.size === 0);
});
test("another computer can't answer in this one's place", async t => {
  const x = await dana(t); await x.open(); const sam = await x.r.join(SAM);
  x.ack = async () => { const q = x.r.got.filter(m => m.t === "live").at(-1)! as { id: string }; (sam as any).send({ t: "said", id: q.id, ack: { response_action: "clear", from: "sam" } }); await new Promise(r => setTimeout(r, 50)); return { response_action: "clear" }; };
  assert.equal((await x.r.post(x.r.menu("view_submission", back(x.r.slack.views[0]?.view)))).body, '{"response_action":"clear"}');
});
