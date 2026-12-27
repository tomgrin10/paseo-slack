import assert from "node:assert/strict";
import { test } from "node:test";
import { SlackSocket } from "../server/slack-socket.ts";
import { slackApi } from "../server/slack-api.ts";
import { dmEvent, fakeSlack } from "./support/fake-slack.ts";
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
