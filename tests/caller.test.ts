// What only the person's own page may have: the link that takes the relay, and the line with the app's key (index.server.ts).
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

async function rpcs(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "paseo-slack-caller-")), was = process.env.PASEO_HOME, calls = new Map<string, any>(); process.env.PASEO_HOME = home;
  const { default: contribute } = await import("../index.server.ts"), stop = contribute({ handle: (r: any, f: any) => calls.set(r.name, f), addHook: () => undefined } as any) as () => Promise<void>;
  t.after(async () => { await stop(); if (was === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = was; await rm(home, { recursive: true, force: true }); });
  return ["slack.claim-link", "slack.team-line"].map(name => async (context: object) => calls.get(name)({}, { paseo: {}, ...context }));
}
const me = { service: false, permissions: ["daemon.manage"] };

test("the claim link and the line for the team are refused for an agent, a schedule, another plugin, a service account and a guest", async t => {
  for (const ask of await rpcs(t)) {
    for (const c of [{ origin: { agentId: "a" }, account: me }, { origin: { scheduleId: "a" }, account: me }, { origin: { transport: "plugin" }, account: me }, { origin: {}, account: { ...me, service: true } }]) await assert.rejects(ask(c), /Only a person/);
    await assert.rejects(ask({ origin: { transport: "relay" }, account: { service: false, permissions: ["workspace.read", "daemon.read"] } }), /may manage/);
    for (const transport of ["direct", "relay", "local_ipc", "hub"]) assert.deepEqual(Object.values(await ask({ origin: { sessionId: "s", transport }, account: me })), [null], transport);
  }
});
test("a Paseo that doesn't say who calls: the page gets them as before", async t => { for (const ask of await rpcs(t)) assert.deepEqual(Object.values(await ask({})), [null]); });
