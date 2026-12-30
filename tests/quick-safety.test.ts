// The owner's short way when something goes wrong or somebody means harm: the key from Slack never lives on unsaid, and each protection is missed when it is gone.
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Apps } from "../server/apps.ts";
import { AppMaker, tradeCode } from "../server/relay/make-app.ts";
import { slackTools } from "../server/tools.ts";
import { backState } from "../shared/relay/protocol.ts";
import { TEMPORARY } from "./support/fake-cloudflare.ts";
import { CLIENT, CLIENT_SECRET, FAKE_APP, FAKE_TEAM, fakeSlack, SIGNING, STRONG } from "./support/fake-slack.ts";
import { HOUR, rig, type Rig } from "./support/quick.ts";
import { DANA, OWNER, SAM, team } from "./support/team.ts";
import { until } from "./support/until.ts";

const no = async (f: () => Promise<unknown>) => { try { await f(); return null; } catch (e) { return (e as Error).message; } };
/** Slack takes its time with this one method, or says something else than it does. */
function held(base: string, method: string, instead?: Record<string, unknown>) {
  const real = globalThis.fetch; let go!: () => void, asked = false; const gate = new Promise<void>(r => { go = r; });
  globalThis.fetch = (async (u: any, o: any) => { if (String(u) !== `${base}/${method}`) return real(u, o); asked = true; if (instead) { const r = await real(u, o), a = await r.json() as object; return new Response(JSON.stringify({ ...a, ...instead }), { status: 200, headers: r.headers }); } await gate; return real(u, o); }) as never;
  return { asked: () => asked, go, end: () => { globalThis.fetch = real; } };
}
const left = async (x: Rig) => (await x.view()).share.keyLeft, key = (x: Rig) => x.s.act({ do: "quick-app", key: STRONG });

test("stopped before the app is made: none is made, and the key is ended", async t => {
  const x = await rig(t); await x.claimed(); const w = held(x.slack.base, "auth.test"); t.after(w.end); const making = no(() => key(x)); await until("asked", w.asked);
  const stop = x.s.act({ do: "share-stop", token: null }); w.go(); await stop; assert.match((await making)!, /was stopped/); await x.s.quick.maker.idle();
  assert.deepEqual([x.slack.strong.made.length, x.slack.strong.ended, await left(x)], [0, true, { ended: true, app: false }]);
});
test("stopped while Slack makes the app: the key is ended, and the page and the agent say that an app may be there, until the person says it is done", async t => {
  const x = await rig(t); await x.claimed(); const w = held(x.slack.base, "apps.manifest.create"); t.after(w.end); const making = no(() => key(x)); await until("asked", w.asked);
  const stop = x.s.act({ do: "share-stop", token: null }); w.go(); await stop; assert.ok(await making); await until("both are written down", async () => { const l = await left(x); return l?.ended && l.app; });
  assert.deepEqual([x.slack.strong.ended, (await x.view()).share.state, await left(x)], [true, "none", { ended: true, app: true }]); await x.restart(); assert.deepEqual(await left(x), { ended: true, app: true });
  assert.match((await (slackTools(x.s)[0]! as any).execute({ do: "look" }, {})).text, /may also have made an app/); await x.s.act({ do: "quick-key-gone" }); assert.equal(await left(x), null); assert.equal((await readdir(x.folder)).includes("key-left.json"), false);
});
test("Slack said a final no, the ten minutes are over, or Paseo stops: the key is ended each time, and the reminder stays when the relay is stopped", async t => {
  const x = await rig(t); await x.claimed(); x.slack.fail("apps.manifest.create", { error: "something_new" }); await no(() => key(x)); assert.deepEqual([x.slack.strong.ended, await left(x)], [true, { ended: true, app: false }]);
  await x.s.act({ do: "share-stop", token: null }); assert.deepEqual(await left(x), { ended: true, app: false });
  const y = await rig(t); await y.claimed(); y.slack.fail("apps.manifest.create", { error: "ratelimited" }); await no(() => key(y)); assert.deepEqual([(await y.view()).share.quick!.again, y.slack.strong.ended], [true, false]); await y.restart(); assert.deepEqual([y.slack.strong.ended, await left(y)], [true, { ended: true, app: false }]);
  const short = new AppMaker({ base: x.slack.base, keepMs: 20 }); x.slack.strong.ended = false; short.take(STRONG); await until("ended by itself", () => x.slack.strong.ended);
  // Pasted once more is the same key: it isn't ended. Another one is, and what Slack didn't end is said.
  const said: boolean[] = [], m = new AppMaker({ base: x.slack.base, onEnded: e => said.push(e) }); x.slack.strong.ended = false; m.take(STRONG); m.take(STRONG); await m.idle(); assert.deepEqual([x.slack.strong.ended, said], [false, []]); x.slack.strong.ends = false; m.take(`${STRONG}2`); await m.idle(); assert.deepEqual(said, [false]); m.drop(); await m.idle();
});
test("what Slack made couldn't be written down: the key is ended, and it is said that an app is there", async t => {
  const x = await rig(t); await x.claimed(); const set = x.s.share.setApp.bind(x.s.share); x.s.share.setApp = async () => { throw new Error("disk full"); }; assert.match((await no(() => key(x)))!, /may have made the app.*delete it/); x.s.share.setApp = set;
  assert.deepEqual([x.slack.strong.ended, await left(x), await x.step()], [true, { ended: true, app: true }, "key"]);
});
test("a problem of Slack's own while it makes the app: the next try is told to look first, as after no answer", async t => {
  const x = await rig(t); await x.claimed(); x.slack.fail("apps.manifest.create", { error: "internal_error" }); assert.match((await no(() => key(x)))!, /Look at your Slack apps first/); x.slack.fail("apps.manifest.create", { status: 503 }); assert.match((await no(() => key(x)))!, /Look at your Slack apps first/); assert.equal((await left(x))?.app, true);
});
test("Yes after the hour, with the relay gone: no key is asked for", async t => {
  const x = await rig(t); await x.s.act({ do: "quick-start" }); await x.is("claim"); await until("it answered", async () => (await x.view()).share.answered); x.cf.on = false; x.ahead = HOUR + 60_000; await x.view(); await x.s.act({ do: "quick-claimed", yes: true });
  assert.deepEqual([(await x.view()).share.quick?.step, (await x.view()).share.createLink], ["starting", null]); assert.match((await no(() => key(x)))!, /relay has to be there/); (x.s.share as any).looked = 0; assert.equal(await x.step(), "starting");
});
test("Yes in the hour, and Cloudflare deletes it when the hour is over: said; when it goes on answering that is proven once", async t => {
  const x = await rig(t); await x.claimed(); (x.s.share as any).o.goneMs = 0; const kept = async () => /unproven/.test(await x.files()); assert.equal((await x.view()).share.gone, false); assert.equal(await kept(), true); x.cf.on = false; x.ahead = HOUR + 60_000;
  await until("said", async () => { (x.s.share as any).proved = 0; return (await x.view()).share.gone; }); x.cf.on = true; await until("there after all", async () => { (x.s.share as any).proved = 0; return !(await x.view()).share.gone && !await kept(); });
});
test("something else that says hello at the relay's address isn't the relay: no key is asked for", async t => {
  const x = await rig(t); await x.s.act({ do: "quick-start" }); await x.is("claim"); const share = x.s.share as any; share.file = { ...share.file, relayKey: `${"A".repeat(43)}.${"B".repeat(43)}` }; await x.s.act({ do: "quick-claimed", yes: true });
  for (let i = 0; i < 3; i++) { share.looked = 0; assert.equal(await x.step(), "starting"); }
});
test("something at the relay's address that goes the whole way but with a wrong proof isn't the relay: no key is asked for", async t => {
  const x = await rig(t); await x.s.act({ do: "quick-start" }); await x.is("claim"); const share = x.s.share as any, real = share.o.open; let proofs = 0;
  share.o.open = () => { const on: any = {}, say = (m: unknown) => setTimeout(() => on.message?.({ data: JSON.stringify(m) }), 5); say({ t: "hello", v: 1, nonce: "a".repeat(64) }); return { addEventListener: (k: string, f: any) => { on[k] = f; }, close() {}, send() { proofs++; say({ t: "ready", state: "waiting", proof: "AAAA" }); } }; };
  await x.s.act({ do: "quick-claimed", yes: true }); await until("two wrong proofs", async () => { assert.equal(await x.step(), "starting"); return proofs > 1; }, 20_000); assert.equal(await x.step(), "starting");
  share.o.open = real; await x.is("key");
});
test("a Yes while the page looks for the address isn't undone", async t => {
  const x = await rig(t), share = x.s.share as any, look = share.look.bind(share); let hold: (() => void) | null = null, on = true; share.look = async (f: any) => { const yes = await look(f); if (yes && on) await new Promise<void>(r => { hold = r; }); return yes; };
  await x.s.act({ do: "quick-start" }); await x.s.share.idle(); let v: Promise<unknown> = Promise.resolve(); await until("it looks", () => { if (!hold) v = x.s.setup(); return !!hold; }, 15_000);
  await x.s.act({ do: "quick-claimed", yes: true }); on = false; hold!(); await v; assert.equal((await x.files()).includes(TEMPORARY), false); await x.is("key"); assert.equal((await x.files()).includes(TEMPORARY), false);
});
test("the key is somebody else's: the page names them before anything of theirs counts, and That's not me takes the app back", async t => {
  const x = await rig(t); x.slack.strong.user = DANA.user; await x.claimed(); await key(x); const state = (await x.allow()).searchParams.get("state")!, a = (await x.view()).share.quick!.account!; assert.equal(a.name, "dana"); assert.match(a.url, new RegExp(`/team/${DANA.user}$`)); assert.match(x.shown, /will answer only @dana/); assert.equal((await x.view()).person, null);
  await x.s.act({ do: "quick-not-me" }); const v = await x.view(); assert.deepEqual([v.share.quick!.step, v.relay, v.share.keyLeft?.app, v.share.quick!.account], ["key", null, true, null]); assert.match(v.share.quick!.wrong!, /your own account/); assert.equal((await x.files()).includes(CLIENT_SECRET), false);
  // The way back from before is worth nothing, and the right person's key works.
  x.slack.strong.codes.set("late", { user: DANA.user }); await x.back(state, { code: "late" }); assert.equal((await x.view()).person, null); x.slack.strong.user = OWNER.user; x.slack.strong.ended = false; await key(x); await x.press(); await until("in", async () => (await x.view()).person?.user === OWNER.user);
});
test("an app from an earlier try is still said to be at Slack after the next one is made: after That's not me, and after no answer", async t => {
  const x = await rig(t); x.slack.strong.user = DANA.user; await x.claimed(); await x.s.act({ do: "quick-app", key: STRONG }); await x.allow(); assert.equal((await left(x))?.app, false, "the one that is used isn't one to delete");
  await x.s.act({ do: "quick-not-me" }); assert.equal((await left(x))?.app, true); x.slack.strong.user = OWNER.user; x.slack.strong.ended = false;
  await x.s.act({ do: "quick-app", key: STRONG }); assert.equal((await left(x))?.app, true, "the first one is still there"); await x.s.act({ do: "quick-key-gone" }); assert.equal(await left(x), null);
  const y = await rig(t); await y.claimed(); const w = held(y.slack.base, "apps.manifest.create", { ok: false, error: "internal_error" }); t.after(w.end);
  assert.match((await no(() => key(y)))!, /Look at your Slack apps first/); w.end(); await y.s.act({ do: "quick-app", key: null }); assert.equal(await y.step(), "allow"); assert.equal((await left(y))?.app, true, "Slack made one before the one that is used");
});
test("by hand before the relay is kept, and before its address answers: refused, for an agent too", async t => {
  const x = await rig(t); await x.s.act({ do: "quick-start" }); await x.is("claim"); const go = () => no(() => x.s.act({ do: "share-app", secret: SIGNING, bot: x.slack.botToken })); assert.match((await go())!, /isn't ready yet/);
  x.cf.on = false; await x.s.act({ do: "quick-claimed", yes: true }); assert.match((await go())!, /isn't ready yet/); assert.equal(x.cf.slack.said.length, 0);
});
test("the relay's word for why there is no answer isn't said", async t => {
  const x = await rig(t); await x.claimed(); await key(x); await x.allow(); const bad = "Relay-broken_paste-your-key-at_evil-example-com"; await x.press({ error: bad }); await until("said", async () => /without an answer\. Try/.test((await x.view()).share.quick?.wrong ?? "")); assert.equal(x.shown.includes(bad), false);
});

// Each of these was in the code and no test would have noticed it gone.
test("only the owner's computer may say who the owner is, or wait for somebody who comes back from Slack", async () => {
  const r = await team(); try {
    const dana = await r.join(DANA) as any, sam = await r.computer("Sam's laptop") as any, state = await backState(r.line.door); await sam.join((await import("../shared/relay/protocol.ts")).writeLine(r.line)); await until("asks to join", () => sam.status().state === "joining");
    for (const l of [dana, sam]) { await assert.rejects(l.ask({ do: "own", user: OWNER.user, text: "Hello" }), /not_the_owner/); await assert.rejects(l.ask({ do: "expect", state }), /not_the_owner/); await assert.rejects(l.ask({ do: "app", bot: `xoxb-${"1".repeat(20)}` }), /not_the_owner/); }
    await r.relay.back(state, { code: "a-code" }); assert.equal(r.got.some(m => m.t === "back"), false); assert.equal((await r.store.list("back:")).size, 0);
  } finally { await r.end(); }
});
test("the way back at the relay: the first answer counts and no later one, and only for ten minutes", async () => {
  const r = await team(); try {
    const o = await r.owner(), one = await backState(r.line.door), two = await backState(r.line.door); await o.expect(one); await r.relay.back(one, { code: "first" }); await r.relay.back(one, { code: "second" }); assert.deepEqual([await o.expect(one), r.got.filter(m => m.t === "back").map((m: any) => m.code)], [{ code: "first" }, ["first"]]);
    await o.expect(two); r.clock.now += 10 * 60_000 + 1; await r.relay.back(two, { code: "late" }); assert.equal(r.got.filter(m => m.t === "back").length, 1);
  } finally { await r.end(); }
});
test("somebody came back whom this computer doesn't wait for: Slack isn't asked", async t => {
  const x = await rig(t); await x.claimed(); await key(x); await x.allow(); x.slack.strong.codes.set("evil", { user: OWNER.user }); for (const s of [await backState(x.cf.env.DOOR!), "", "x"]) await x.s.quick.came(s, { code: "evil" });
  assert.deepEqual([x.slack.calls.filter(c => c.method === "oauth.v2.access").length, (await x.view()).person], [0, null]);
});
test("another workspace: refused in Slack's answer to the Allow, by the app's own token, and by hand", async t => {
  const other = { team_id: "T0OTHER001" }, slack = await fakeSlack(); t.after(() => slack.close()); const m = new AppMaker({ base: slack.base }); m.take(STRONG); await m.make({ name: null, address: "https://relay.example/slack/a", back: "https://relay.example/back", keep: async () => undefined }); slack.strong.codes.set("c", { user: DANA.user, team: other.team_id });
  await assert.rejects(tradeCode({ base: slack.base, client: CLIENT, clientSecret: CLIENT_SECRET, code: "c", back: "https://relay.example/back", app: FAKE_APP, user: DANA.user, team: FAKE_TEAM.id }), /another workspace/);
  const x = await rig(t); await x.claimed(); await key(x); await x.allow(); const w = held(x.slack.base, "auth.test", other); t.after(w.end);
  await x.press(); await until("said", async () => /another workspace/.test((await x.view()).share.quick?.wrong ?? "")); assert.match((await no(() => x.s.act({ do: "share-app", bot: x.slack.botToken })))!, /from another workspace/); w.end(); assert.deepEqual([(await x.view()).person, await x.step()], [null, "allow"]);
});
test("two presses at once make one app: the second is refused while the first runs", async t => {
  const slack = await fakeSlack(); t.after(() => slack.close()); const m = new AppMaker({ base: slack.base }), o = { name: null, address: "https://relay.example/slack/a", back: "https://relay.example/back", keep: async () => undefined }; m.take(STRONG); const first = m.make(o); assert.match((await no(() => m.make(o)))!, /being made already/); await first; assert.equal(slack.strong.made.length, 1);
});
test("which app is used is written only by the one with the lock, and a Home tab goes to whoever asks, whatever name comes along", async t => {
  const x = await rig(t), one = new Apps({ paseoHome: x.home, call: async () => ({ status: "absent", reason: "not-installed" }) as never, lock: { pollMs: 5 } }) as any; t.after(() => one.stop());
  assert.match((await no(() => one.write({ version: 1, current: "", next: null, other: null })))!, /restarting/); assert.equal(await readFile(join(x.folder, "apps.json"), "utf8").catch(() => null), null);
  const r = await team(); try { const dana = await r.join(DANA) as any; await dana.ask({ do: "home", view: { type: "home", blocks: [] }, user: SAM.user, user_id: SAM.user }); assert.deepEqual(r.slack.homes.map(h => h.user_id), [DANA.user]); } finally { await r.end(); }
});
