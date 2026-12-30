import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { ANYWAY_MS, atTheirs, byHttps, find, HTTPS_MS, NO_ANYWAY_MS, NO_HTTPS_MS, type Found } from "../server/relay/names.ts";
import { nameServer } from "./support/name-server.ts";

const HOST = "slack-relay-example.acme-example.workers.dev", MS = 200;
async function servers(t: TestContext, ...how: [Set<string>, Parameters<typeof nameServer>[1]?][]) { const all = await Promise.all(how.map(h => nameServer(...h))); t.after(() => Promise.all(all.map(s => s.end()))); return all; }
const none = new Set<string>(), has = new Set([HOST]);

test("the servers of workers.dev are asked themselves, and nobody is asked to look it up", async t => {
  const names = new Set<string>(), all = await servers(t, [names], [names]); assert.equal(await atTheirs(HOST, async () => all, MS), "no");
  names.add(HOST); assert.equal(await atTheirs(HOST, async () => all, MS), "yes"); assert.deepEqual(all[0]!.asked, [{ name: HOST, forOthers: false }, { name: HOST, forOthers: false }]);
});
test("it is there only once each of them that answers has it", async t => {
  const all = await servers(t, [has], [none], [has, { mute: 9 }]); assert.equal(await atTheirs(HOST, async () => all, MS), "no"); assert.equal(await atTheirs(HOST, async () => [all[0]!, all[2]!], MS), "yes");
});
test("what a server on the way remembers, refuses or makes up doesn't count", async t => {
  for (const how of [{ own: false }, { code: 5 }, { code: 2 }, { wrongId: true }, { mute: 9 }]) for (const names of [none, has]) assert.equal(await atTheirs(HOST, async () => await servers(t, [names, how]), MS), "unknown", JSON.stringify(how));
  assert.equal(await atTheirs(HOST, async () => { throw new Error("no network"); }, MS), "unknown"); assert.equal(await atTheirs(HOST, async () => [], MS), "unknown");
});
test("one lost packet changes nothing", async t => { const all = await servers(t, [has, { mute: 1 }]); assert.equal(await atTheirs(HOST, async () => all, MS), "yes"); assert.equal(all[0]!.asked.length, 2); });

test("by HTTPS only after a minute, no no is for good, and it isn't asked where the servers themselves say yes", async () => {
  let own: Found = "unknown", https: Found = "no", asked = 0; const by = { theirs: async () => own, https: async () => { asked++; return https; } }, at = (since: number) => find(HOST, since, by);
  assert.equal(await at(0), "unknown"); assert.equal(await at(HTTPS_MS - 1), "unknown"); assert.equal(asked, 0, "it would remember the no");
  assert.equal(await at(HTTPS_MS), "unknown"); assert.equal(asked, 1); assert.equal(await at(ANYWAY_MS), "try", "nobody said that it is there");
  https = "yes"; assert.equal(await at(HTTPS_MS), "yes"); own = "no"; asked = 0; assert.equal(await at(NO_HTTPS_MS - 1), "no"); assert.equal(asked, 0);
  // Something in the network can say no in their name.
  assert.equal(await at(NO_HTTPS_MS), "yes"); https = "no"; assert.equal(await at(NO_ANYWAY_MS - 1), "no"); assert.equal(await at(NO_ANYWAY_MS), "try"); asked = 0; own = "yes"; assert.equal(await at(0), "yes"); assert.equal(asked, 0);
});
test("the answer by HTTPS", async () => {
  const say = (body: unknown, ok = true) => byHttps(HOST, async url => { assert.ok(url.startsWith(`https://cloudflare-dns.com/dns-query?name=${HOST}&type=A`)); return { ok, json: async () => body }; });
  assert.equal(await say({ Status: 0, Answer: [{ data: "192.0.2.1" }] }), "yes"); assert.equal(await say({ Status: 3 }), "no"); assert.equal(await say({ Status: 0 }), "no"); assert.equal(await say({ Status: 2 }), "unknown"); assert.equal(await say(null), "unknown"); assert.equal(await say({ Status: 0, Answer: [1] }, false), "unknown");
  assert.equal(await byHttps(HOST, async () => { throw new Error("no"); }), "unknown");
});
