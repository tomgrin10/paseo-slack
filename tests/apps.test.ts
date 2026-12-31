// A new Slack app is set up beside the one that runs, and takes over once it works (server/apps.ts). Whatever stops halfway: one app is used afterwards.
import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Apps } from "../server/apps.ts";
import { SlackService, type ServiceOptions } from "../server/service.ts";
import { slackTools } from "../server/tools.ts";
import { slackSignature, utf8 } from "../shared/relay/protocol.ts";
import type { ActInput, PageView, SetupView } from "../shared/setup.ts";
import { FakeAgents } from "./support/fake-agents.ts";
import { fakeCloudflare, TOKEN } from "./support/fake-cloudflare.ts";
import { dmEvent, FAKE_APP, fakeSlack, SIGNING, STRONG } from "./support/fake-slack.ts";
import { DANA, OWNER } from "./support/team.ts";
import { until } from "./support/until.ts";

type Cf = Awaited<ReturnType<typeof fakeCloudflare>>;
/** `old`: the app from before, with a relay of its owner's or an app of one's own. */
async function rig(t: TestContext, old: "relay" | "own" = "relay") {
  const before = await fakeCloudflare(), cf = await fakeCloudflare(), slack = await fakeSlack(), agents = new FakeAgents(), logs: string[] = [], ends: (() => Promise<void>)[] = [], home = await mkdtemp(join(tmpdir(), "paseo-slack-apps-"));
  slack.strong.user = OWNER.user; for (const c of [before, cf]) { c.slack.chats.set(OWNER.user, OWNER.dm); c.slack.chats.set(DANA.user, DANA.dm); }
  const o = (more: Partial<ServiceOptions> = {}): ServiceOptions => ({
    paseoHome: home, base: slack.base, cloudflare: cf.base, computer: "dev-box", agents, call: async () => ({ status: "absent", reason: "not-installed" }) as never, backoff: { min: 5, max: 50 }, lock: { pollMs: 5 }, collect: { quiet: 0, most: 0 }, suggestName: async () => "Acme", log: l => logs.push(l),
    open: u => { const to = before.here(u); return new WebSocket(to.startsWith("ws") ? to : u.includes(".workers.dev/") ? cf.here(u) : u) as never; }, ...more,
  });
  const x = {
    before, cf, slack, agents, logs, home, folder: join(home, "plugin-data", "slack"), a: null as unknown as Apps,
    o, paseo(more?: Partial<ServiceOptions>) { const a = new Apps(o(more)); ends.push(() => a.stop()); return a; },
    async restart() { await x.a.stop(); x.a = x.paseo(); await x.a.start(); },
    async post(c: Cf, words: string, who = OWNER) {
      const at = String(Math.floor(Date.now() / 1000)), body = JSON.stringify(dmEvent(words, { user: who.user, channel: who.dm, ts: `${at}.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}` }));
      assert.equal((await fetch(c.here(`https://${c.script}.${c.sub}.workers.dev/slack/${c.env.ADDRESS}`), { method: "POST", body, headers: { "x-slack-request-timestamp": at, "x-slack-signature": await slackSignature(SIGNING, at, utf8(body)) } })).status, 200);
    },
    got: (words: string) => agents.sent.filter(s => s.text.includes(words)).map(s => s.agent),
    /** The short way, up to where the person is in. */
    async setUp(c: Cf, act: (a: ActInput) => Promise<unknown>, view: () => Promise<SetupView | null>) {
      const is = (step: string) => until(`the step ${step}`, async () => (await view())?.share.quick?.step === step);
      slack.strong.ended = false;
      await act({ do: "quick-start" }); await is("claim"); await act({ do: "quick-claimed", yes: true }); await is("key"); await act({ do: "quick-app", key: STRONG });
      let url = ""; await until("the link to Allow", async () => !!(url = (await view())?.share.quick?.allow ?? ""));
      const code = `code-${slack.strong.made.length}`; slack.strong.codes.set(code, { user: OWNER.user });
      assert.equal((await fetch(c.here(`https://${c.script}.${c.sub}.workers.dev/back?${new URLSearchParams({ state: new URL(url).searchParams.get("state")!, code })}`))).status, 200);
    },
    next: () => x.setUp(cf, a => x.a.actNext(a), async () => (await x.a.view()).beside.next),
    /** Everything the app from before keeps that opens or names something. */
    async kept() { const all: Record<string, string> = {}; for (const f of ["line.json", "relay.json", "relay-place.json", "app-token", "bot-token"]) { const s = await readFile(join(x.folder, f), "utf8").catch(() => null); if (s !== null) all[f] = s; } return all; },
    switched: () => until("it took over", async () => { const { beside } = await x.a.view(); return !!beside.other && !beside.next && !beside.switching; }),
  };
  t.after(async () => { for (const e of ends) await e(); await before.close(); await cf.close(); await slack.close(); await rm(home, { recursive: true, force: true }); });
  // The app from before, as an older version of this plugin left it.
  const s = new SlackService(o({ cloudflare: before.base }));
  if (old === "relay") { await x.setUp(before, a => s.act(a), () => s.setup()); await until("in", async () => (await s.setup()).share.state === "done" && (await s.setup()).person !== null); }
  else {
    await s.paste(slack.appToken, "app"); await s.paste(slack.botToken, "bot"); await until("a code", async () => !!(await s.setup()).code?.code); await until("connected", async () => (await s.setup()).state === "connected");
    slack.say((await s.setup()).code!.code!, { user: OWNER.user }); await until("in", async () => !!(await s.setup()).person);
  }
  await s.act({ do: "name", name: "Dana" }); await s.act({ do: "chat", plugin: null, agent: "agent-one" }); await s.stop();
  x.a = x.paseo(); await x.a.start(); await until("the app from before is connected", async () => (await x.a.view()).state === "connected");
  return x;
}
const host = (v: SetupView) => v.relay?.host ?? null;

test("a new app beside the one that runs: that one goes on until the person is in, then the new one answers with the same agent", async t => {
  const x = await rig(t); await x.post(x.before, "The first one"); await until("it answers", () => x.got("The first one").length === 1); const kept = await x.kept(), v = await x.a.view(); assert.deepEqual(v.beside, { next: null, other: null, can: true, switching: false });
  await assert.rejects(x.a.current.act({ do: "quick-start" }), /in a team's app already/, "never in the place of the one that runs"); assert.deepEqual((await readdir(x.folder)).filter(f => f.startsWith("apps")), [], "nothing of it is there yet");
  await x.a.do("begin"); await x.a.do("begin"); assert.equal((await readdir(join(x.folder, "apps"), {}).catch(() => [])).length <= 1, true);
  const setting = x.next(); await x.post(x.before, "Written meanwhile"); await until("the one from before still answers", () => x.got("Written meanwhile").length === 1);
  await setting; await x.switched();
  const w = await x.a.view(); assert.deepEqual([host(w), w.chat?.agent, w.person?.user, w.state], [`${x.cf.script}.${x.cf.sub}.workers.dev`, "agent-one", OWNER.user, "connected"]);
  assert.equal(x.slack.strong.made.at(-1)!.display_information.name, "Paseo (Dana)", "called as the one before");
  const hello = x.cf.slack.posts(); assert.equal(hello.length, 1); assert.match(String(hello[0]!.text), /I'm your new Paseo app, and your old one isn't used now\. From now on write to me here and Site answers\. Forward any message here, and it comes with its pictures\./);
  assert.match(String(x.before.slack.posts().at(-1)!.text), /Your new Paseo app answers from now on, in its own chat\. This one isn't used now/);
  await x.post(x.cf, "To the new one"); await until("the new one answers", () => x.got("To the new one").length === 1); assert.deepEqual(x.got("To the new one"), ["agent-one"]);
  // Nothing of the old one was touched, and it is connected no more.
  assert.deepEqual(await x.kept(), kept); assert.equal(x.a.other!.link.status().state, "off");
  assert.deepEqual(w.beside.other, { people: 0, newer: false, team: "Acme Example", page: "https://api.slack.com/apps/A0ACME0042", relay: { name: x.before.script!, page: "https://dash.cloudflare.com/0123456789abcdef0123456789abcdef/workers-and-pages" }, gone: false }); assert.equal(w.beside.can, false);
  await assert.rejects(x.a.do("begin"), /two apps already/);
  await x.restart(); await until("the new one after a restart", async () => (await x.a.view()).state === "connected"); assert.equal(host(await x.a.view()), host(w)); assert.ok((await x.a.view()).beside.other);
});
test("into another Cloudflare account: a new app beside the one that runs, with a token of an account they have; the relay from before isn't touched", async t => {
  const x = await rig(t), script = x.before.script; await x.post(x.before, "The first one"); await until("it answers", () => x.got("The first one").length === 1); const kept = await x.kept(); x.cf.accounts[0]!.name = "Second"; x.cf.sub = "second-example"; assert.deepEqual((await x.a.view()).share.runsIn?.name, null, "one that was made without a token doesn't know its account's name");
  await x.a.do("begin"); await x.a.actNext({ do: "share", token: TOKEN, short: true }); const step = (s: string) => until(`the step ${s}`, async () => (await x.a.view()).beside.next?.share.quick?.step === s);
  await step("key"); await x.post(x.before, "Written meanwhile"); await until("the one from before still answers", () => x.got("Written meanwhile").length === 1);
  x.slack.strong.ended = false; await x.a.actNext({ do: "quick-app", key: STRONG }); let url = ""; await until("the link to Allow", async () => !!(url = (await x.a.view()).beside.next?.share.quick?.allow ?? "")); x.slack.strong.codes.set("second", { user: OWNER.user });
  assert.equal((await fetch(x.cf.here(`https://${x.cf.script}.second-example.workers.dev/back?${new URLSearchParams({ state: new URL(url).searchParams.get("state")!, code: "second" })}`))).status, 200); await x.switched();
  const w = await x.a.view(); assert.deepEqual([host(w), w.share.runsIn?.name, w.chat?.agent, w.state], [`${x.cf.script}.second-example.workers.dev`, "Second", "agent-one", "connected"]); assert.ok(w.share.invite, "a new link for the team");
  await x.post(x.cf, "To the new one"); await until("the new one answers", () => x.got("To the new one").length === 1);
  assert.equal(x.before.script, script, "the relay from before still runs, for whoever hasn't come along"); assert.deepEqual(await x.kept(), kept); for (const l of [JSON.stringify(w), ...x.logs]) assert.equal(l.includes(TOKEN), false);
  await x.a.do("other"); await until("back again", async () => (await x.a.view()).state === "connected"); await x.post(x.before, "Once more"); await until("the one from before answers", () => x.got("Once more").length === 1);
});
test("going back, and forward again: each time one answers and the other keeps what it had; then the old one is forgotten", async t => {
  const x = await rig(t); await x.a.do("begin"); await x.next(); await x.switched(); const theNew = host(await x.a.view());
  await x.post(x.before, "Written to the quiet one"); await x.a.do("other"); const v = await x.a.view(); assert.equal(v.beside.other!.newer, true); assert.notEqual(host(v), theNew); assert.equal(v.chat?.agent, "agent-one");
  await until("what waited there arrives", () => x.got("Written to the quiet one").length === 1); assert.match(String(x.cf.slack.posts().at(-1)!.text), /Your other Paseo app answers from now on/);
  await x.restart(); assert.equal((await x.a.view()).beside.other!.newer, true); await x.a.do("other"); assert.deepEqual([host(await x.a.view()), (await x.a.view()).beside.other!.newer], [theNew, false]);
  await until("connected", async () => (await x.a.view()).state === "connected"); await x.post(x.cf, "Once more"); await until("the new one answers", () => x.got("Once more").length === 1);
  await x.a.do("keep"); assert.deepEqual(await x.kept().then(k => Object.keys(k)), ["line.json"], "only the empty line file"); assert.equal(JSON.stringify(await x.kept()).includes(OWNER.user), false);
  const w = await x.a.view(); assert.deepEqual([w.beside, host(w), w.state], [{ next: null, other: null, can: true, switching: false }, theNew, "connected"]);
  await x.restart(); await until("still there", async () => (await x.a.view()).state === "connected"); assert.equal(host(await x.a.view()), theNew);
  // And once more, from here: the first folder isn't special.
  await x.a.do("begin"); assert.ok((await x.a.view()).beside.next); await x.a.do("drop"); assert.equal((await readdir(join(x.folder, "apps"))).length, 1); assert.equal((await x.a.view()).beside.next, null);
});
test("an app of one's own is switched the same way, and has its connection to itself", async t => {
  const x = await rig(t, "own"); await x.a.do("begin"); assert.equal(x.slack.open(), 1); await x.next(); await x.switched(); await until("the old connection is closed", () => x.slack.open() === 0);
  assert.equal((await x.a.view()).beside.other!.relay, null); x.slack.say("Into the old chat", { user: OWNER.user }); await x.post(x.cf, "Into the new chat"); await until("the new one answers", () => x.got("Into the new chat").length === 1); assert.equal(x.got("Into the old chat").length, 0);
  await x.a.do("other"); await until("back", () => x.got("Into the old chat").length === 1); assert.equal(x.slack.open(), 1); assert.equal(x.slack.most(), 1);
});
test("the app from before was deleted at Slack: the press finds out, the new one goes on without a break, and after that it is only forgotten", async t => {
  const x = await rig(t); await x.a.do("begin"); await x.next(); await x.switched(); const theNew = host(await x.a.view()), posts = x.cf.slack.posts().length; x.before.slack.gone = true;
  await assert.rejects(x.a.do("other"), /Slack says that this app is gone/); const v = await x.a.view(); assert.deepEqual([v.beside.other!.gone, v.beside.other!.newer, host(v), v.state], [true, false, theNew, "connected"]);
  assert.equal(x.cf.slack.posts().length, posts, "nothing is said in the chat that stays"); assert.equal(x.a.other!.link.status().state, "off"); await x.post(x.cf, "Still here"); await until("it answers", () => x.got("Still here").length === 1);
  await x.restart(); assert.equal((await x.a.view()).beside.other!.gone, true, "kept over a restart"); const look = (await (slackTools(x.a)[0]! as any).execute({ do: "look" }, { agent: { id: "agent-one" } })).text; assert.match(look, /gone there, so nobody can go back/); assert.doesNotMatch(look, /do: app-other/);
  await assert.rejects(x.a.do("other"), /is gone/);
  // Slack has it again after all: whoever asks gets there, and the mark is gone.
  x.before.slack.gone = false; await x.a.do("other"); assert.deepEqual([(await x.a.view()).beside.other!.gone, (await x.a.view()).beside.other!.newer], [false, true]); await x.a.do("other");
  x.before.slack.gone = true; await assert.rejects(x.a.do("other"), /is gone/); await x.a.do("keep"); assert.equal((await x.a.view()).beside.other, null); assert.equal(host(await x.a.view()), theNew);
});
test("an app that was gone already when the new one took over is shown as gone at once", async t => {
  const x = await rig(t); await x.a.do("begin"); x.before.slack.gone = true; await x.next(); await x.switched(); assert.equal((await x.a.view()).beside.other!.gone, true);
});
test("an app of one's own that was deleted at Slack: the same", async t => {
  const x = await rig(t, "own"); await x.a.do("begin"); await x.next(); await x.switched(); const theNew = host(await x.a.view());
  x.slack.fail("auth.test", { error: "account_inactive" }, 1_000); x.slack.fail("apps.connections.open", { error: "account_inactive" }, 1_000);
  await assert.rejects(x.a.do("other"), /is gone/); assert.deepEqual([(await x.a.view()).beside.other!.gone, host(await x.a.view())], [true, theNew]);
});
test("Slack can't be asked whether it is still there: it goes there as before", async t => {
  const x = await rig(t); await x.a.do("begin"); await x.next(); await x.switched(); await x.a.stop(); x.a = x.paseo({ askMs: 0 }); await x.a.start(); await x.a.do("other"); assert.equal((await x.a.view()).beside.other!.newer, true); await until("connected", async () => (await x.a.view()).state === "connected");
});
test("Paseo stops while the other one is asked: the one in use is used after the next start", async t => {
  const x = await rig(t); await x.a.do("begin"); await x.next(); await x.switched(); const theNew = host(await x.a.view()); x.a.other!.atSlack = async (_ms, over) => { while (!over()) await new Promise(r => setTimeout(r, 5)); return null; };
  const going = assert.rejects(x.a.do("other"), /restarting/); await until("under way", async () => x.a.other!.link.status().state === "connected"); await x.a.stop(); await going; x.a = x.paseo(); await x.a.start(); await until("connected", async () => (await x.a.view()).state === "connected"); assert.equal(host(await x.a.view()), theNew);
});
test("by hand beside the one that runs: it takes over once the code came", async t => {
  const x = await rig(t); await x.a.do("begin"); await x.a.actNext({ do: "quick-start" }); const next = async () => (await x.a.view()).beside.next!;
  await until("claim", async () => (await next()).share.quick?.step === "claim"); await x.a.actNext({ do: "quick-claimed", yes: true }); await until("the address", async () => !!(await next()).share.createLink);
  await x.a.actNext({ do: "share-app", secret: SIGNING, bot: x.slack.botToken }); let code = ""; await until("a code", async () => { const r = (await next()).relay; return !!(code = r?.state === "joining" ? r.code ?? "" : ""); });
  await x.post(x.cf, code); await until("whose it is", async () => (await next()).relay?.state === "is-this-you"); assert.equal((await x.a.view()).beside.other, null); await x.a.actNext({ do: "that-is-me", yes: true }); await x.switched();
  assert.equal((await x.a.view()).chat?.agent, "agent-one"); await until("hello", () => x.cf.slack.posts().some(p => /I'm your new Paseo app/.test(String(p.text))));
});
test("half set up: it is there after a restart, one press drops it with its relay, and nothing is left", async t => {
  const x = await rig(t); await x.a.do("begin"); await x.a.actNext({ do: "quick-start" }); await until("claim", async () => (await x.a.view()).beside.next?.share.quick?.step === "claim");
  await x.restart(); await until("connected", async () => (await x.a.view()).state === "connected"); assert.equal((await x.a.view()).beside.next!.share.quick!.step, "claim");
  await x.a.do("drop"); assert.deepEqual((await x.a.view()).left, []); assert.deepEqual(await readdir(join(x.folder, "apps")), []); assert.equal(x.cf.script, null);
  assert.equal((await x.a.view()).beside.can, true); await assert.rejects(x.a.actNext({ do: "quick-start" }), /No new app/);
});
test("Paseo is killed at every step of the switch, there and back: one app is used afterwards, and what is written to it arrives once", async t => {
  const x = await rig(t); await x.a.do("begin");
  /** The disk as it is at that moment, for a Paseo that starts after it. */
  const copies = new Map<string, string>(), copy = (name: string) => { const to = `${x.home}-${name}`; cpSync(x.home, to, { recursive: true, filter: f => !f.endsWith(".lock") }); copies.set(name, to); };
  t.after(async () => { for (const to of copies.values()) await rm(to, { recursive: true, force: true }); });
  await x.a.stop(); let way = "there"; const at = (step: string) => { if (["said", "stopped", "switched"].includes(step)) copy(`${way}-${step}`); };
  x.a = x.paseo({ at }); await x.a.start(); await x.next(); await x.switched(); way = "back"; await x.a.do("other"); await x.a.stop();
  assert.deepEqual([...copies.keys()], ["there-said", "there-stopped", "there-switched", "back-said", "back-stopped", "back-switched"]);
  for (const [name, home] of copies) {
    const a = x.paseo({ paseoHome: home }); await a.start(); const isNew = name !== "back-switched", c = isNew ? x.cf : x.before;
    await until(`${name}: connected`, async () => { const v = await a.view(); return !v.beside.switching && !!v.beside.other && v.state === "connected"; });
    const v = await a.view(); assert.equal(host(v), `${c.script}.${c.sub}.workers.dev`, name); assert.equal(v.chat?.agent, "agent-one", name); assert.equal(a.other!.link.status().state, "off", name);
    await x.post(c, `After ${name}.`); await until(`${name}: it arrives`, () => x.got(`After ${name}.`).length === 1); await a.stop();
  }
  assert.equal(copies.size, new Set(x.agents.sent.filter(s => /After /.test(s.text)).map(s => s.text.match(/After [\w-]+\./)![0])).size); assert.equal(x.agents.sent.filter(s => /After /.test(s.text)).length, copies.size);
});
test("two Paseos of a reload: the second one waits for the first, and then uses the app that one switched to", async t => {
  const x = await rig(t); await x.a.do("begin"); const second = x.paseo(), started = second.start(); await x.next(); await x.switched(); const now = host(await x.a.view());
  await x.a.stop(); await started; await until("connected", async () => (await second.view()).state === "connected"); assert.equal(host(await second.view()), now); assert.ok((await second.view()).beside.other);
});
test("a list that can't be read, or isn't one: the first app is used", async t => {
  const x = await rig(t); await x.a.stop(); for (const bad of ["{", "null", '{"version":1,"current":"../../other","next":null,"other":null}']) { const home = await mkdtemp(join(tmpdir(), "paseo-slack-apps-")); await cp(x.home, home, { recursive: true }); const { writeFile } = await import("node:fs/promises"); await writeFile(join(home, "plugin-data", "slack", "apps.json"), bad); const a = x.paseo({ paseoHome: home }); assert.equal((await a.view()).person?.user, OWNER.user); await a.stop(); await rm(home, { recursive: true, force: true }); }
});
test("an agent sees both, and switches or forgets only with the user's word; the new app's steps are the person's", async t => {
  const x = await rig(t), run = (i: object) => (slackTools(x.a)[0]! as any).execute(i, { agent: { id: "agent-one" } });
  assert.match((await run({ do: "app-other" })).text, /no other Slack app/); await x.a.do("begin"); assert.match((await run({ do: "look" })).text, /new Slack app is being set up beside this one/);
  x.a.current.teammates = async () => 2; await x.next(); await x.switched(); const look = await run({ do: "look" }); assert.match(look.text, /Another Slack app of the user's in Acme Example is kept here and quiet, the older one/); assert.match(look.text, new RegExp(x.before.script!)); assert.equal(JSON.stringify(look).includes(SIGNING), false);
  // The old one's people stay behind, and forgetting it is for good.
  await x.restart(); assert.equal((await x.a.view()).beside.other!.people, 2); assert.match((await run({ do: "app-keep" })).text, /2 other people are still in it.*invites them to the one in use first/);
  assert.equal((await run({ do: "app-other" })).structuredContent.needsConfirm, true); assert.equal((await x.a.view()).beside.other!.newer, false); await run({ do: "app-other", confirm: true }); assert.equal((await x.a.view()).beside.other!.newer, true);
  assert.equal((await run({ do: "app-keep" })).structuredContent.needsConfirm, true); await run({ do: "app-keep", confirm: true }); assert.equal((await x.a.view() as PageView).beside.other, null);
});
test("a new app is dropped while its relay is being made: nothing of it is left, at Cloudflare either", async t => {
  const x = await rig(t);
  for (const step of ["account", "placed"]) {
    await x.a.stop(); let there = () => {}; const at = new Promise<void>(r => { there = r; }); x.a = x.paseo({ at: s => { if (s === step) there(); } }); await x.a.start();
    await x.a.do("begin"); await x.a.actNext({ do: "quick-start" }); await at; await x.a.do("drop");
    const v = await x.a.view(); assert.deepEqual([v.beside.next, v.left, x.cf.script, await readdir(join(x.folder, "apps"))], [null, [], null, []], step); assert.equal(v.person?.user, OWNER.user, "the one in use goes on");
  }
});
test("a new app is dropped after it was claimed, also when its relay is dead: Paseo forgets it, and says what is still at Slack and Cloudflare until the person deleted it", async t => {
  const x = await rig(t); x.slack.strong.ended = false; await x.a.do("begin"); await x.a.actNext({ do: "quick-start" }); const step = async () => (await x.a.view()).beside.next?.share.quick?.step;
  await until("claim", async () => await step() === "claim"); await x.a.actNext({ do: "quick-claimed", yes: true }); await until("key", async () => await step() === "key"); await x.a.actNext({ do: "quick-app", key: STRONG }); const script = x.cf.script!; await x.cf.relay!.end();
  await x.a.do("drop"); const want = [{ id: script, team: null, app: `https://api.slack.com/apps/${FAKE_APP}`, relay: { name: script, page: "https://dash.cloudflare.com/0123456789abcdef0123456789abcdef/workers-and-pages" } }];
  assert.deepEqual((await x.a.view()).left.map(l => ({ ...l, team: null })), want); assert.equal((await x.a.view()).beside.next, null);
  await x.restart(); assert.equal((await x.a.view()).left.length, 1, "kept over a restart"); assert.doesNotMatch(await readFile(join(x.folder, "removed.json"), "utf8"), /xox|xapp|secret|token/i);
  await x.a.do("left-gone", { id: script }); assert.deepEqual((await x.a.view()).left, []); assert.equal((await readdir(x.folder)).includes("removed.json"), false);
});
test("Go back leads to the choice where the relay goes: while it is made, at the claim, with a token of their own; the app in use and the new one's place stay", async t => {
  const x = await rig(t), next = async () => (await x.a.view()).beside.next!, step = (s: string) => until(`the step ${s}`, async () => (await next()).share.quick?.step === s);
  const chooses = async (left: unknown[], why: string) => { const v = await x.a.view(), n = v.beside.next!; assert.deepEqual([n.share.state, n.share.own, n.share.quick, n.share.trouble, v.left.map(l => [l.app, l.relay?.name])], ["none", false, null, null, left], why); assert.equal(v.person?.user, OWNER.user, "the one in use goes on"); };
  await x.a.do("begin"); await x.a.do("back"); await chooses([], "nothing is begun yet");
  // Before Cloudflare has anything of it, and while it is uploaded there. With their own token it is known only until then.
  x.cf.sub = "acme-example";
  for (const uploads of [false, true]) for (const start of [{ do: "quick-start" }, { do: "share", token: TOKEN, short: true }] as ActInput[]) {
    let go = () => {}; x.cf.calls.length = 0; x.cf.hold = new Promise<void>(r => { go = r; }); await x.a.actNext(start); if (uploads) await until("the upload", () => x.cf.calls.some(c => /^PUT .*\/scripts\//.test(c)));
    let over = false; const back = x.a.do("back").finally(() => { over = true; }); await until("it is stopping", () => over || x.a.next!.share["dropped"]); go(); await back; await chooses([], `${start.do}, ${uploads}`); assert.equal(x.cf.script, null, "taken down again");
  }
  await x.a.actNext({ do: "quick-start" }); await step("claim"); await x.a.do("back"); await chooses([], "at the claim"); assert.equal(x.cf.script, null);
  // And the next one is made as if nothing had been.
  await x.next(); await x.switched(); await assert.rejects(x.a.do("back"), /ready already/); assert.ok((await x.a.view()).beside.other);
});
test("Go back from a relay that is in their account already: it stays there, and the page says where until they deleted it", async t => {
  for (const own of [false, true]) {
    const x = await rig(t), next = async () => (await x.a.view()).beside.next!; await x.a.do("begin"); x.cf.quiet = true; x.cf.sub = "acme-example";
    if (own) await x.a.actNext({ do: "share", token: TOKEN, short: true });
    else { await x.a.actNext({ do: "quick-start" }); await until("claim", async () => (await next()).share.quick?.step === "claim"); await x.a.actNext({ do: "quick-claimed", yes: true }); }
    await until("starting", async () => (await next()).share.quick?.step === "starting"); const script = x.cf.script!; assert.ok(script);
    await x.a.do("back"); const v = await x.a.view(); assert.deepEqual([v.beside.next!.share.state, v.beside.next!.share.own, v.beside.next!.share.claimUntil, v.left.map(l => [l.app, l.relay?.name])], ["none", false, null, [[null, script]]]); assert.equal(x.cf.script, script, "Paseo has no token for it");
    await x.restart(); assert.equal((await x.a.view()).left.length, 1, "kept over a restart"); assert.doesNotMatch(await readFile(join(x.folder, "removed.json"), "utf8"), /claim|token|secret/i);
    // The next one works beside that line.
    x.cf.quiet = false; await x.next(); await x.switched(); assert.equal((await x.a.view()).left.length, 1); await x.a.do("left-gone", { id: script }); assert.deepEqual((await x.a.view()).left, []);
  }
});
test("Go back in the first setup, and once the relay answers there is nothing to go back from", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-slack-back-")), cf = await fakeCloudflare(), slack = await fakeSlack(), a = new Apps({ paseoHome: home, base: slack.base, cloudflare: cf.base, computer: "dev-box", agents: new FakeAgents(), call: async () => ({ status: "absent", reason: "not-installed" }) as never, lock: { pollMs: 5 }, open: u => new WebSocket(cf.here(u)) as never });
  t.after(async () => { await a.stop(); await cf.close(); await slack.close(); await rm(home, { recursive: true, force: true }); }); await a.start();
  await a.current.act({ do: "quick-start" }); await a.do("back"); let v = await a.view(); assert.deepEqual([v.share.state, v.left, cf.script], ["none", [], null]);
  await a.current.act({ do: "quick-start" }); await until("claim", async () => (await a.view()).share.quick?.step === "claim"); await a.current.act({ do: "quick-claimed", yes: true }); await until("key", async () => (await a.view()).share.quick?.step === "key");
  const { script } = cf; await assert.rejects(a.do("back"), /ready already/); v = await a.view(); assert.deepEqual([v.share.quick?.step, v.left, cf.script], ["key", [], script]);
});
test("Go back from a relay that is gone since the hour is over: a late answer about it says nothing about the next one", async t => {
  // A dead address takes a moment to say so.
  const dead = () => ({ send() {}, close() {}, addEventListener: (k: string, f: () => void) => { if (k === "error") setTimeout(f, 250); } });
  let ahead = 0; const home = await mkdtemp(join(tmpdir(), "paseo-slack-late-")), cf = await fakeCloudflare(), slack = await fakeSlack(), a = new Apps({ paseoHome: home, base: slack.base, cloudflare: cf.base, computer: "dev-box", now: () => Date.now() + ahead, agents: new FakeAgents(), call: async () => ({ status: "absent", reason: "not-installed" }) as never, lock: { pollMs: 5 }, open: u => (cf.quiet ? dead() : new WebSocket(cf.here(u))) as never });
  t.after(async () => { await a.stop(); await cf.close(); await slack.close(); await rm(home, { recursive: true, force: true }); }); await a.start();
  const { share } = a.current, step = (s: string) => until(`the step ${s}`, async () => (await a.view()).share.quick?.step === s), claim = async () => { await a.current.act({ do: "quick-start" }); await step("claim"); }; share["o"].goneMs = 0;
  await claim(); cf.quiet = true; await a.current.act({ do: "quick-claimed", yes: true });
  ahead = cf.stays; await until("it is asked whether it was kept", async () => { await share.view(); return share["proving"]; });
  await a.do("back"); assert.equal(share["proving"], true, "the answer comes after that"); await until("it came", () => !share["proving"]); assert.equal(share["missing"], null);
  cf.quiet = false; cf.stays *= 2; await claim(); await a.current.act({ do: "quick-claimed", yes: true }); await step("key"); assert.equal((await a.view()).share.gone, false);
});
test("the app in use is removed: whoever is in it is taken out first, and the links to what stays are kept", async t => {
  const x = await rig(t), s = x.a.current, asked: string[] = [], mate = (device: string, name: string) => ({ device, name, user: DANA.user, owner: false, connected: true }), all = [{ device: "0".repeat(32), name: "dev-box", user: OWNER.user, owner: true, connected: true }, mate("1".repeat(32), "studio"), mate("2".repeat(32), "attic")];
  s.link.people = async () => ({ people: all, asking: [], version: "9" }); s.link.remove = async d => { asked.push(d); if (d.startsWith("2")) throw new Error("closed"); };
  await assert.rejects(x.a.do("remove"), /attic is still in it: the relay stopped answering\. Here nothing was removed/); assert.equal((await x.a.view()).person?.user, OWNER.user); assert.deepEqual((await x.a.view()).left, []);
  s.link.remove = async d => { asked.push(d); }; await x.a.do("remove"); assert.deepEqual(asked.slice(-2), ["1".repeat(32), "2".repeat(32)]);
  const v = await x.a.view(); assert.deepEqual([v.person, v.relay, v.share.state, v.left.map(l => [l.team, l.app, l.relay?.name])], [null, null, "none", [["Acme Example", "https://api.slack.com/apps/A0ACME0042", x.before.script]]]);
});
test("the app in use is removed while its relay is dead, or won't say who is in", async t => {
  const x = await rig(t); x.a.current.link.people = async () => { throw new Error("closed"); };
  await assert.rejects(x.a.do("remove"), /didn't say who is in, so nobody was taken out/); assert.ok((await x.a.view()).person);
  const keys = async () => (await readdir(x.folder, { recursive: true })).filter(f => /token|relay-(line|place)|door/.test(f)); assert.ok((await keys()).length, "its keys are here until then");
  await x.a.do("remove", { anyway: true }); assert.equal((await x.a.view()).person, null); assert.equal((await x.a.view()).left.length, 1); assert.deepEqual(await keys(), [], "and none of them after it");
  const y = await rig(t); y.a.current.link.status = () => ({ ...Object.getPrototypeOf(y.a.current.link).status.call(y.a.current.link), state: "connecting" });
  await assert.rejects(y.a.do("remove"), /can't reach the relay now, so nobody was taken out and nothing was removed.*remove it anyway/); assert.ok((await y.a.view()).person); assert.deepEqual((await y.a.view()).left, []); await y.a.do("remove", { anyway: true }); assert.equal((await y.a.view()).person, null); assert.equal((await y.a.view()).left.length, 1);
});
test("while the relay is away the page still knows who was in it", async t => {
  const x = await rig(t), s = x.a.current, one = (device: string, name: string, owner: boolean) => ({ device: device.repeat(32), name, user: owner ? OWNER.user : DANA.user, owner, connected: true });
  s.link.people = async () => ({ people: [one("0", "dev-box", true), one("1", "studio", false)], asking: [], version: "9" }); s["asking"].at = 0;
  const others = async () => (await x.a.view()).relay?.team?.people.filter(p => !p.owner).map(p => [p.name, p.connected]);
  await until("one other", async () => (await others())?.length === 1);
  await x.before.relay!.end(); await until("away", async () => (await x.a.view()).relay?.state !== "connected"); assert.deepEqual(await others(), [["studio", false]]);
  await x.a.do("remove", { anyway: true }); assert.equal((await x.a.view()).relay, null);
});
test("a removal that is refused while a move is under way says nothing was removed", async t => {
  const x = await rig(t, "own"); x.a.current.move.underWay = async () => true;
  for (const anyway of [false, true]) await assert.rejects(x.a.do("remove", { anyway }), /move is over/);
  const v = await x.a.view(); assert.ok(v.person); assert.deepEqual(v.left, []);
});
test("an app of one's own is removed: its page stays until the person deleted it", async t => {
  const x = await rig(t, "own"); await x.a.do("remove"); const v = await x.a.view(); assert.deepEqual([v.connected, v.person, v.left.length, v.left[0]?.relay], [false, null, 1, null]); assert.match(v.left[0]!.app!, /^https:\/\/api\.slack\.com\/apps\/A/); assert.equal(x.slack.open(), 0);
});
test("the app in use is removed while the old one is kept: going back leaves only that one, also after a restart", async t => {
  const x = await rig(t); await x.a.do("begin"); await x.next(); await x.switched(); await x.a.do("remove"); assert.equal((await x.a.view()).person, null); assert.ok((await x.a.view()).beside.other);
  await x.a.do("other"); const v = await x.a.view(); assert.deepEqual([v.beside.other, v.person?.user, host(v)], [null, OWNER.user, `${x.before.script}.${x.before.sub}.workers.dev`]); assert.deepEqual(await readdir(join(x.folder, "apps")), []);
  await x.restart(); await until("connected", async () => (await x.a.view()).state === "connected"); assert.equal(host(await x.a.view()), host(v));
});
test("the app in use is removed while a new one is set up: the new one takes over, with nothing beside it", async t => {
  const x = await rig(t); await x.a.do("begin"); await x.a.do("remove"); assert.ok((await x.a.view()).beside.next); await x.next(); await until("it took over", async () => { const v = await x.a.view(); return !v.beside.next && !v.beside.switching && v.state === "connected"; });
  const v = await x.a.view(); assert.equal(v.beside.other, null); assert.equal(host(v), `${x.cf.script}.${x.cf.sub}.workers.dev`);
});
test("the first setup is stopped while the relay is made, and with half of the keys pasted", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-slack-first-")), cf = await fakeCloudflare(), slack = await fakeSlack(), a = new Apps({ paseoHome: home, base: slack.base, cloudflare: cf.base, computer: "dev-box", agents: new FakeAgents(), call: async () => ({ status: "absent", reason: "not-installed" }) as never, lock: { pollMs: 5 }, open: u => new WebSocket(cf.here(u)) as never });
  t.after(async () => { await a.stop(); await cf.close(); await slack.close(); await rm(home, { recursive: true, force: true }); }); await a.start();
  await a.current.act({ do: "quick-start" }); assert.equal((await a.view()).share.state, "making"); await a.do("remove"); let v = await a.view(); assert.deepEqual([v.share.state, v.share.trouble, v.left, cf.script], ["none", null, [], null]);
  await a.current.act({ do: "quick-start" }); await until("claim", async () => (await a.view()).share.quick?.step === "claim"); await a.do("remove"); assert.equal((await a.view()).share.state, "none");
  await a.current.paste(slack.appToken, "app"); assert.equal((await a.view()).boxes.app, "checked"); await a.do("remove"); v = await a.view(); assert.equal(v.boxes.app, "empty");
});
