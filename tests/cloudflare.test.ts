// The relay in Cloudflare's own engine (docs/relay.md), with real connections from the plugin's side. Slack is a stand-in.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { bodyOf } from "../relay/cloudflare.ts";
import { HELLO_MS, LINES, MAX_BODY, MAX_FROM, placeOf } from "../relay/core.ts";
import { RelayLink } from "../server/relay/link.ts";
import type { Envelope } from "../server/slack-socket.ts";
import { deviceId, makeKeys, publicKeys, slackSignature, utf8, writeLine, type TeamLine } from "../shared/relay/protocol.ts";
import { dmEvent, FAKE_APP, FAKE_TEAM } from "./support/fake-slack.ts";
import { ADDRESS, BOT, DANA, DOOR, OWNER, SECRET } from "./support/team.ts";
import { slackHost, workerd } from "./support/workerd.ts";
import { until } from "./support/until.ts";

const words = (e: Envelope) => String(e.payload?.event?.text);
/** After `/test/hurry` an alarm comes at once, and the clock there is then past what it was set for. Not before: joining takes its own time. */
const HURRY = `import relay, { RelayObject as Real } from "./relay/cloudflare.js";
const real = Date.now; let ahead = 0; Date.now = () => real() + ahead;
const hurries = r => new URL(r.url).pathname === "/test/hurry";
export default { fetch: (r, env) => hurries(r) ? env.RELAY.get(env.RELAY.idFromName("relay")).fetch(r) : relay.fetch(r, env) };
export class RelayObject extends Real {
  constructor(state, env) {
    const s = state.storage, set = s.setAlarm.bind(s);
    s.setAlarm = async at => { await s.put({ "test:at": at }); await set(await s.get("test:hurry") ? real() + 300 : at); };
    super(state, env); this.kept = s; this.ring = () => set(real() + 300);
  }
  async fetch(r) { if (!hurries(r)) return super.fetch(r); await this.kept.put({ "test:hurry": true }); await this.ring(); return new Response("ok"); }
  async alarm() { ahead = Math.max(ahead, (await this.kept.get("test:at")) - real() + 1); await super.alarm(); }
}`;
const COUNTED = `import relay, { RelayObject as Real } from "./relay/cloudflare.js";
export default relay;
export class RelayObject extends Real { constructor(state, env) { super(state, env); console.log("made anew"); } }`;

/** Nobody is let go for being slow to greet: on a busy computer opening many connections takes longer than that. */
const PATIENT = `import relay, { RelayObject } from "./relay/cloudflare.js";
const real = globalThis.setTimeout; globalThis.setTimeout = (f, ms, ...more) => real(f, ms === ${HELLO_MS} ? 600_000 : ms, ...more);
export { RelayObject }; export default relay;`;

async function rig(t: TestContext, entry?: string) {
  const slack = await slackHost(), key = (await makeKeys()).sign, ownerKeys = await makeKeys(), folders: string[] = [], links: RelayLink[] = [];
  const w = await workerd({ internet: slack.port, entry, env: { ADDRESS, DOOR, KEY: JSON.stringify(key), OWNER: await deviceId(publicKeys(ownerKeys)) } });
  t.after(async () => { for (const l of links) await l.stop(); await w.end(); await slack.close(); for (const f of folders) await rm(f, { recursive: true, force: true }); });
  const line: TeamLine = { url: `ws://127.0.0.1:${w.port}/paseo/${DOOR}`, relayKey: publicKeys({ sign: key, box: key }).sign, door: DOOR, app: FAKE_APP, team: FAKE_TEAM.id, secret: SECRET };
  let n = 0;
  const c = {
    slack, w, line,
    async computer(name: string, got: string[] = []) {
      const directory = await mkdtemp(join(tmpdir(), "slack-relay-")); folders.push(directory);
      const l = new RelayLink({ directory, name, onEnvelope: async e => { got.push(words(e)); }, backoff: { min: 50, max: 200 } }); links.push(l);
      return l;
    },
    message: (text: string, who = DANA, o: Parameters<typeof dmEvent>[1] = {}) => JSON.stringify(dmEvent(text, { user: who.user, channel: who.dm, ts: `${Math.floor(Date.now() / 1000)}.${String(++n).padStart(6, "0")}`, ...o })),
    async post(body: string, path = `/slack/${ADDRESS}`) {
      const at = String(Math.floor(Date.now() / 1000));
      return fetch(`http://127.0.0.1:${w.port}${path}`, { method: "POST", body, headers: { "content-type": "application/json", "x-slack-request-timestamp": at, "x-slack-signature": await slackSignature(SECRET, at, utf8(body)) } });
    },
    async owner() {
      const l = await c.computer("Owner's computer"); await l.own(line, ownerKeys); await until("a code", () => l.status().state === "joining");
      await l.bringApp(BOT); await c.post(c.message(l.status().code!, OWNER)); await until("an account", () => l.status().account === OWNER.user);
      await l.thatIsMe(true); await until("connected", () => l.status().state === "connected"); return l;
    },
    async team(got: string[] = []) {
      const owner = await c.owner(), l = await c.computer("Dana's laptop", got); await l.join(writeLine(line)); await until("a code", () => l.status().state === "joining");
      await c.post(c.message(l.status().code!)); await until("an account", () => l.status().account === DANA.user); await l.thatIsMe(true);
      const { asking } = await owner.people() as { asking: { device: string; user: string }[] }; await owner.approve(asking[0]!.device, asking[0]!.user);
      await until("joined", () => l.status().state === "connected"); return { owner, l };
    },
  };
  return c;
}

/** Without the relay's line about a code that came. */
const own = (c: { slack: { posts(): Record<string, unknown>[] } }) => c.slack.posts().filter(p => !/^This code connects/.test(String(p.text)));
test("on Cloudflare: joining, a message, its answer, a file, and a restart in between", async t => {
  const c = await rig(t), got: string[] = [], { l } = await c.team(got);
  assert.equal((await c.post(c.message("Is the deploy done?"))).status, 200);
  await until("came", () => got.length === 1);
  const a = await l.post({ key: "a", text: "Yes." }), again = await l.post({ key: "a", text: "Yes." }); assert.equal(a.ts, again.ts);
  assert.deepEqual(own(c), [{ channel: DANA.dm, text: "Yes.", unfurl_links: false, unfurl_media: false }]);
  assert.deepEqual([c.slack.said.at(-1)!.host, c.slack.said.at(-1)!.token], ["slack.com", BOT]);
  const big = new Uint8Array(6 * 1024 * 1024).map((_, i) => i % 251); c.slack.files.set("/files-pri/T0-F1/plan.png", big); c.slack.records.set("F1", { id: "F1", user: DANA.user, ims: [], url_private: "https://files.slack.com/files-pri/T0-F1/plan.png" });
  await c.post(c.message("look", DANA, { files: [{ id: "F1", name: "plan.png", url_private: "https://files.slack.com/files-pri/T0-F1/plan.png" }] })); await until("came", () => got.length === 2);
  assert.equal(Buffer.compare(Buffer.from((await l.file("F1")).bytes), Buffer.from(big)), 0);
  // Slack's record of the file decides, whatever the message said: somebody else's, then the same one in this person's chat.
  const loads = () => c.slack.said.filter(s => s.host === "files.slack.com").length, before = loads(), theirs = { ...c.slack.records.get("F1"), user: OWNER.user };
  c.slack.records.set("F1", theirs); await assert.rejects(l.file("F1"), /not_their_file/);
  for (const error of ["not_visible", "access_denied"]) { c.slack.answers.push({ status: 200, body: { ok: false, error } }); await assert.rejects(l.file("F1"), /not_their_file/); }
  c.slack.answers.push({ status: 200, body: { ok: false, error: "file_deleted" } }); await assert.rejects(l.file("F1"), /file_not_found/);
  c.slack.answers.push({ status: 429, headers: { "retry-after": "7" }, body: {} }); await assert.rejects(l.file("F1"), (e: { status?: number }) => e.status === 429);
  c.slack.answers.push({ status: 200, body: { ok: true } }); await assert.rejects(l.file("F1"), /not_their_file/);
  assert.equal(loads(), before, "nothing of it was loaded");
  c.slack.records.set("F1", { ...theirs, ims: [DANA.dm] }); assert.equal((await l.file("F1")).bytes.length, big.length);
  // The machine it ran on is gone, with a message that waits.
  await l.stop(); await c.post(c.message("wait for me")); await c.w.kill(); await c.w.start(); await l.start();
  await until("came after the restart", () => got.length === 3); assert.equal(got[2], "wait for me");
  assert.equal((await l.post({ key: "a", text: "Yes." })).ts, a.ts, "it still knows what it posted");
  assert.equal(l.status().thrownAway, 0);
  assert.ok(!c.w.output.join("").includes(ADDRESS) && !c.w.output.join("").includes(BOT));
});

test("on Cloudflare: Slack refuses, says slow down, or sends its sign-in page", async t => {
  const c = await rig(t), got: string[] = [], { l } = await c.team(got);
  c.slack.answers.push({ status: 200, body: { ok: false, error: "msg_too_long" } }, { status: 429, headers: { "retry-after": "7" }, body: {} }, { status: 302, headers: { location: "https://example.com/" }, body: {} });
  await assert.rejects(l.post({ key: "1", text: "x" }), (e: { code?: string; status?: number }) => e.code === "msg_too_long" && e.status === 200);
  await assert.rejects(l.post({ key: "1", text: "x" }), (e: { status?: number; retryAfterS?: number }) => e.status === 429 && e.retryAfterS === 7);
  await assert.rejects(l.post({ key: "1", text: "x" }), /http_302/);
  assert.ok(!c.slack.said.some(s => s.host === "example.com"), "the key never follows to another place");
  assert.ok((await l.post({ key: "1", text: "x" })).ts, "the same key goes out once it can");
  await c.post(c.message("look", DANA, { files: [{ id: "F1", name: "plan.png", url_private: "https://files.slack.com/files-pri/T0-F1/plan.png" }] })); await until("came", () => got.length === 1);
  c.slack.answers.push({ status: 200, body: { ok: true, file: { id: "F1", user: DANA.user, ims: [], url_private: "https://files.slack.com/files-pri/T0-F1/plan.png" } } }, { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: "sign in" });
  await assert.rejects(l.file("F1"), /file_not_available/);
});

test("on Cloudflare: nothing but the two right addresses answers, and a wrong one doesn't wake the relay", async t => {
  const c = await rig(t, COUNTED), at = (path: string, o: RequestInit = {}) => fetch(`http://127.0.0.1:${c.w.port}${path}`, o).then(async r => [r.status, await r.text()]);
  const no = [404, ""];
  for (const path of ["/", "/slack", "/slack/", `/slack/${"cd".repeat(24)}`, `/slack/${ADDRESS}/x`, `/slack/${ADDRESS}x`, `/${ADDRESS}`, `/paseo/${DOOR}`, "/paseo/x"]) for (const method of ["GET", "POST"]) if (!(method === "POST" && path === `/slack/${ADDRESS}`)) assert.deepEqual(await at(path, { method }), no, `${method} ${path}`);
  assert.deepEqual(await at(`/slack/${ADDRESS}`), no);
  const s = new WebSocket(`ws://127.0.0.1:${c.w.port}/paseo/${"x".repeat(DOOR.length)}`); await new Promise(r => { s.onerror = r; s.onclose = r; });
  assert.ok(!c.w.output.join("").includes("made anew"));
  assert.deepEqual(await at(`/slack/${ADDRESS}`, { method: "POST", headers: { "x-slack-request-timestamp": "1", "x-slack-signature": "v0=1" }, body: JSON.stringify({ type: "url_verification", challenge: "abc" }) }), [200, "abc"]);
  assert.deepEqual(await at(`/slack/${ADDRESS}`, { method: "POST", body: "{}" }), [400, ""]);
  assert.deepEqual((await at(`/slack/${ADDRESS}`, { method: "POST", body: "x".repeat(1024 * 1024 + 1) }))[0], 413);
  assert.ok(c.w.output.join("").includes("made anew"));
});

test("on Cloudflare: it sleeps with everybody connected, wakes up for a message, and nobody connects again", { timeout: 180_000 }, async t => {
  const c = await rig(t, COUNTED), got: string[] = [], { l, owner } = await c.team(got), made = () => c.w.output.join("").split("made anew").length - 1;
  assert.equal(made(), 1);
  // It is put to sleep after ten quiet seconds.
  await new Promise(r => setTimeout(r, 13_000));
  await c.post(c.message("are you awake?")); await until("came", () => got.length === 1);
  assert.equal(made(), 2, "it slept");
  await l.post({ key: "a", text: "Yes." }); assert.equal(own(c).length, 1);
  assert.ok((await owner.people() as { people: { connected: boolean }[] }).people.every(p => p.connected));
  assert.deepEqual([l.status().lastError, owner.status().lastError], [null, null]);
});

test("on Cloudflare: it wakes itself to say that a message waits, and a day later that it is over", async t => {
  const c = await rig(t, HURRY), { l } = await c.team(); await l.stop();
  const body = c.message("anybody there?"), { ts } = JSON.parse(body).event as { ts: string }, said = () => c.slack.posts().filter(p => p.thread_ts === ts).map(p => p.text);
  await c.post(body); await fetch(`http://127.0.0.1:${c.w.port}/test/hurry`); await until("over", () => said().length >= 2); assert.deepEqual(said(), [LINES.waiting, LINES.expired]);
});
test("on Cloudflare: the message menu, answered while Slack waits", async t => {
  const c = await rig(t), { l } = await c.team(); await l.stop();
  const view = { type: "modal", callback_id: "ask", title: { type: "plain_text", text: "Send" }, blocks: [{ type: "input", block_id: "w", element: { type: "plain_text_input", action_id: "t" } }] };
  const m = new RelayLink({ directory: (l as any).o.directory, name: "Dana's laptop", onEnvelope: async () => undefined, backoff: { min: 50, max: 200 }, onLive: async e => { if (e.payload!.type === "message_action") { await m.openView(String(e.payload!.trigger_id), view); return; } return { response_action: "clear" }; } });
  t.after(() => m.stop()); await m.start(); await until("connected", () => m.status().state === "connected");
  const menu = (type: string, more: object) => `payload=${encodeURIComponent(JSON.stringify({ type, api_app_id: FAKE_APP, user: { id: DANA.user, team_id: FAKE_TEAM.id }, team: { id: FAKE_TEAM.id }, trigger_id: `t.${type}`, ...more }))}`;
  const a = await c.post(menu("message_action", { message: { text: "hi" } })); assert.deepEqual([a.status, await a.text()], [200, ""]);
  assert.deepEqual(c.slack.said.filter(s => s.path === "/api/views.open").map(s => [s.body.trigger_id, s.token]), [["t.message_action", BOT]]);
  const b = await c.post(menu("view_submission", { view: { id: "V0ACME0001", ...view } })); assert.deepEqual([b.status, b.headers.get("content-type"), await b.json()], [200, "application/json", { response_action: "clear" }]);
  await m.updateView("V0ACME0001", view); assert.equal(c.slack.said.at(-1)!.path, "/api/views.update");
});
test("on Cloudflare: nobody asks to join as an account that sent no code", async t => {
  const c = await rig(t), owner = await c.owner(), l = await c.computer("Dana's laptop"); await l.join(writeLine(c.line)); await until("a code", () => l.status().state === "joining");
  for (const user of ["constructor", "__proto__"]) { await assert.rejects((l as unknown as { ask(a: unknown): Promise<unknown> }).ask({ do: "claim", user }), /no_code_from_them/); assert.deepEqual((await owner.people() as { asking: unknown[] }).asking, []); }
});
test("on Cloudflare: very large messages arrive, and what comes after them too", async t => {
  const c = await rig(t), got: string[] = []; await c.team(got);
  for (const n of [300_000, 700_000, 1_040_000]) assert.equal((await c.post(c.message("x".repeat(n)))).status, 200);
  assert.equal((await c.post(c.message("x".repeat(1_100_000)))).status, 413);
  await c.post(c.message("after")); await until("all of them", () => got.length === 4); assert.deepEqual(got.map(g => g.length), [300_000, 700_000, 1_040_000, 5]);
});
test("on Cloudflare: a changed key is known after a restart, and everybody who is in stays in", async t => {
  const c = await rig(t), got: string[] = [], { owner, l } = await c.team(got); await owner.changeKey("ab12".repeat(8)); const line = owner.lineForTeam()!;
  const old = await c.computer("Sam's laptop"); await old.join(writeLine(c.line)); await until("the old line", () => old.status().state === "refused"); await old.join(line); await until("the new line", () => old.status().state === "joining");
  assert.equal(l.status().state, "connected");
});
test("on Cloudflare: many connections from one line at home push out one of their own, and nobody elsewhere", { timeout: 180_000 }, async t => {
  const c = await rig(t, PATIENT), gone: string[] = [], all: WebSocket[] = []; t.after(() => { for (const s of all) s.close(); });
  const open = async (ip: string) => { const s = new (WebSocket as any)(c.line.url, { headers: { "cf-connecting-ip": ip } }) as WebSocket; all.push(s); await new Promise<void>((r, no) => { s.onmessage = e => { const m = JSON.parse(String(e.data)); if (m.t === "bye") gone.push(`${ip} ${m.why}`); r(); }; s.onerror = () => no(new Error("no connection")); }); };
  await open("2001:db8:1:2::1");
  for (let n = 0; n < MAX_FROM; n++) await open(`2001:db8:1:1::${n.toString(16)}`);
  assert.deepEqual(gone, []); await open("2001:db8:1:1:ffff:1:2:3"); await until("one goes", () => gone.length > 0); assert.deepEqual(gone, ["2001:db8:1:1::0 busy"]);
});
test("where somebody calls from: a whole IPv4 address, and the first half of an IPv6 one however it is written", () => {
  for (const [ip, place] of [["203.0.113.7", "203.0.113.7"], ["::ffff:203.0.113.7", "203.0.113.7"], ["2001:db8:1:1::5", "2001:db8:1:1"], ["2001:0DB8:0001:0001:a:b:c:d", "2001:db8:1:1"], ["2001:db8::1", "2001:db8:0:0"], ["2001:db8:0:0:1::", "2001:db8:0:0"], ["::1", "0:0:0:0"]] as const) assert.equal(placeOf(ip), place, ip);
});
test("a body that is too large isn't read to its end", async () => {
  const PIECE = 64 * 1024; let read = 0, stopped = false;
  const body = new ReadableStream({ pull(c) { read += PIECE; if (read > 5 * MAX_BODY) c.close(); else c.enqueue(new Uint8Array(PIECE)); }, cancel() { stopped = true; } });
  assert.equal(await bodyOf(new Request("https://relay.example/", { method: "POST", body, duplex: "half" } as RequestInit)), null);
  assert.ok(stopped && read <= MAX_BODY + 4 * PIECE, String(read));
});
