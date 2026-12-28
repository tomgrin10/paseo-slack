import assert from "node:assert/strict";
import { test } from "node:test";
import { SlackSocket } from "../server/slack-socket.ts";
import { slackApi } from "../server/slack-api.ts";
import { dmEvent, fakeSlack, pressPayload } from "./support/fake-slack.ts";
import { until } from "./support/until.ts";

test("messages are taken in the order they came, though the check before the first one is slow; a menu waits for none", async t => {
  const slack = await fakeSlack(), got: string[] = [];
  let asked = 0, free!: () => void;
  const slow = new Promise<void>(r => { free = r; });
  const s = new SlackSocket({
    token: async () => slack.appToken, api: token => slackApi({ token, base: slack.base }),
    // The first is asked before connecting, the second for the first message.
    may: async () => { if (++asked === 2) await slow; return { may: true, again: null }; },
    onEnvelope: async e => { got.push(e.type === "interactive" ? "menu" : (e.payload as any).event.text); },
  });
  t.after(async () => { free(); await s.stop(); await slack.close(); });
  s.start();
  await until("connected", () => s.status().state === "connected");
  slack.push("events_api", dmEvent("one")); await until("the first is being checked", () => asked === 2);
  slack.push("events_api", dmEvent("two")); slack.push("interactive", { type: "message_action" });
  await until("the menu", () => got.length > 0);
  assert.deepEqual(got, ["menu"]);
  free();
  await until("all", () => got.length === 3);
  assert.deepEqual(got, ["menu", "one", "two"]);
});

test("two presses are taken in the order they came, though the check before the first one is slow; they don't wait for messages", async t => {
  const slack = await fakeSlack(), got: string[] = [];
  let asked = 0, free!: () => void, freeMessage!: () => void;
  const slow = new Promise<void>(r => { free = r; }), slowMessage = new Promise<void>(r => { freeMessage = r; });
  const s = new SlackSocket({
    token: async () => slack.appToken, api: token => slackApi({ token, base: slack.base }),
    // Before connecting, for the message, for the first press.
    may: async () => { const n = ++asked; if (n === 2) await slowMessage; if (n === 3) await slow; return { may: true, again: null }; },
    onEnvelope: async e => { const p = e.payload as any; got.push(e.type === "events_api" ? p.event.text : p.type === "block_actions" ? p.actions[0].value : "menu"); },
  });
  t.after(async () => { free(); freeMessage(); await s.stop(); await slack.close(); });
  s.start();
  await until("connected", () => s.status().state === "connected");
  slack.push("events_api", dmEvent("message")); await until("the message is being checked", () => asked === 2);
  slack.push("interactive", pressPayload("first")); await until("the first press is being checked", () => asked === 3);
  slack.push("interactive", pressPayload("second")); slack.push("interactive", { type: "message_action" });
  await until("the menu", () => got.length > 0); assert.deepEqual(got, ["menu"]);
  free(); await until("both presses", () => got.length === 3); assert.deepEqual(got, ["menu", "first", "second"]);
  freeMessage(); await until("all", () => got.length === 4);
});

test("it stops only when the message and the press it was taking are saved", async t => {
  const slack = await fakeSlack(), saved: string[] = [];
  let free!: () => void, taking = 0, stopped = false;
  const slow = new Promise<void>(r => { free = r; });
  const s = new SlackSocket({
    token: async () => slack.appToken, api: token => slackApi({ token, base: slack.base }), may: async () => ({ may: true, again: null }),
    onEnvelope: async e => { taking++; await slow; saved.push(e.type); },
  });
  t.after(async () => { free(); await s.stop(); await slack.close(); });
  s.start(); await until("connected", () => s.status().state === "connected");
  slack.push("events_api", dmEvent("one")); slack.push("interactive", pressPayload("first")); await until("both are being taken", () => taking === 2);
  const stopping = s.stop().then(() => { stopped = true; });
  await new Promise(r => setTimeout(r, 60)); assert.equal(stopped, false);
  free(); await stopping; assert.deepEqual(saved.sort(), ["events_api", "interactive"]);
});
