import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { liveOf } from "../relay/core.ts";
import { readEnvelope } from "../server/events.ts";
import { SlackService } from "../server/service.ts";
import type { PluginCallResult } from "../server/call-plugin/index.ts";
import { HOME_OPEN, homeView, OPEN_PAGE, openLink, settingsLink } from "../shared/home.ts";
import { FakeAgents } from "./support/fake-agents.ts";
import { FAKE_APP, FAKE_DEVELOPER, FAKE_TEAM, fakeSlack } from "./support/fake-slack.ts";
import { DANA, OWNER, SAM, team } from "./support/team.ts";
import { until } from "./support/until.ts";

const SERVER = "srv_acme-example", said = (v: unknown) => JSON.stringify(v), link = (id: string) => `${OPEN_PAGE}#h/${SERVER}/agent/${id}`;

test("who answers, and a way to it only where there is one", () => {
  const v = homeView({ name: "Shop site", agent: "agent-one" }, SERVER) as any;
  assert.deepEqual(v.blocks.map((b: any) => b.type), ["header", "section", "actions"]); assert.equal(v.blocks[0].text.text, "Shop site"); assert.equal(v.blocks[1].text.text, "This agent answers your new messages here. Forward any message here, and it comes with its pictures.");
  assert.deepEqual([v.blocks[2].elements.length, v.blocks[2].elements[0].text.text, v.blocks[2].elements[0].url], [1, "Open in Paseo", link("agent-one")]);
  assert.match(said(homeView({ name: "Follow-up", agent: null }, SERVER)), /It answers your new messages here\. Forward any message/);
  for (const x of [null, { name: "Site", agent: "a", over: "gone" as const }]) assert.doesNotMatch(said(homeView(x, SERVER)), /Forward/, "nobody there to get it");
  const none = (x: unknown) => assert.equal(said(x).includes("button"), false);
  none(homeView(null, SERVER)); assert.match(said(homeView(null, SERVER)), /No agent answers here yet\. Choose one in Paseo\./);
  none(homeView({ name: "Site", agent: "a", over: "archived" }, SERVER)); none(homeView({ name: "Site", agent: "a", over: "gone" }, SERVER)); none(homeView({ name: "Follow-up", agent: null }, SERVER)); none(homeView({ name: "Site", agent: "a" }, null));
  for (const bad of ["a/b", "", "../x", "a#b", "x".repeat(81), "a b"]) { assert.equal(openLink(SERVER, bad), null); assert.equal(openLink(bad, "a"), null); }
  // A name is anybody's words: never markup, never longer than Slack takes.
  const h = (homeView({ name: `*Site*\n<https://evil.example|x> ${"n".repeat(200)}`, agent: null }, null) as any).blocks[0].text; assert.equal(h.type, "plain_text"); assert.equal(h.text.length, 150); assert.equal(h.text.includes("\n"), false);
});

async function computer(t: TestContext) {
  const slack = await fakeSlack(), home = await mkdtemp(join(tmpdir(), "paseo-slack-home-")), agents = new FakeAgents(), logs: string[] = [];
  await writeFile(join(home, "server-id"), `${SERVER}\n`);
  const make = () => new SlackService({ paseoHome: home, base: slack.base, agents, call: async () => ({ status: "absent", reason: "not-installed" }) as PluginCallResult, backoff: { min: 5, max: 50 }, lock: { pollMs: 5 }, holdMs: 1_000, now: () => Date.now() + c.ahead, suggestName: async () => "Dana", log: l => logs.push(l) });
  const c = { slack, home, agents, logs, ahead: 0, s: null as unknown as SlackService, views: () => slack.calls.filter(x => x.method === "views.publish").map(x => x.body as { user_id: string; view: unknown }),
    last: (words: RegExp) => until(String(words), () => words.test(said(c.views().at(-1)?.view))),
    async pair() { await c.s.paste(slack.appToken, "app"); await c.s.paste(slack.botToken, "bot"); await until("connected", async () => (await c.s.setup()).state === "connected"); slack.say((await c.s.setup()).code!.code!); await until("paired", async () => !!(await c.s.setup()).person); },
    async restart() { await c.s.stop(); c.s = make(); await c.s.start(); await until("connected again", async () => (await c.s.setup()).state === "connected"); } };
  c.s = make();
  t.after(async () => { await c.s.stop(); await slack.close(); await rm(home, { recursive: true, force: true }); });
  return c;
}

test("an app of one's own: the Home tab follows the choice, a new name and an archived chat, and says nothing twice", async t => {
  const c = await computer(t); await c.pair(); await c.last(/No agent answers here yet/); assert.equal(c.views()[0]!.user_id, FAKE_DEVELOPER);
  await c.s.act({ do: "chat", plugin: null, agent: "agent-one" }); await c.last(/"Site".*answers your new messages here/); assert.ok(said(c.views().at(-1)).includes(link("agent-one")));
  const n = c.views().length; await c.s.agentChanged("agent-one"); await c.s.agentChanged("agent-two"); await c.restart(); await c.s.homeTab.show(); assert.equal(c.views().length, n, "the same isn't sent again, also after a restart");
  c.agents.all.get("agent-one")!.title = "Shop site"; await c.s.agentChanged("agent-one"); await c.last(/"Shop site"/);
  await c.s.act({ do: "chat", plugin: null, agent: "agent-two" }); await c.last(/"Shop"/); assert.ok(said(c.views().at(-1)).includes(link("agent-two")));
  c.agents.all.get("agent-two")!.archived = true; await c.s.agentChanged("agent-two"); await c.last(/chat is archived/); assert.equal(said(c.views().at(-1)).includes("button"), false);
  c.agents.all.delete("agent-two"); await c.s.agentChanged("agent-two"); await c.last(/isn't there any more/);
  // Paseo can't be asked: it stays as it is.
  const m = c.views().length; c.agents.down = true; await c.s.agentChanged("agent-two"); assert.equal(c.views().length, m); c.agents.down = false;
  await c.s.act({ do: "disconnect" }); assert.match(said(c.views().at(-1)!.view), /No agent answers here yet/); assert.equal((await readdir(join(c.home, "plugin-data", "slack")).catch(() => [] as string[])).includes("home.json"), false);
});
test("an app from before with its Home tab off: one line in Settings, and it goes away once it is on", async t => {
  const c = await computer(t); c.slack.fail("views.publish", { error: "not_enabled" }, 1_000); await c.pair();
  await until("seen", async () => (await c.s.setup()).homeOff); assert.match((await c.s.setup()).pages.appHome, /\/app-home$/);
  const n = c.views().length; for (let i = 0; i < 5; i++) await c.s.setup(); assert.equal(c.views().length, n, "looking at Settings doesn't ask Slack each time");
  c.slack.fail("views.publish", { error: "not_enabled" }, 0); c.ahead = 31_000; await c.s.setup(); await until("on", async () => !(await c.s.setup()).homeOff); await c.last(/No agent answers here yet/);
});
test("a key that Slack doesn't take any more: one try and one line, however long Settings is open; the next change tries again", async t => {
  const c = await computer(t); c.slack.fail("views.publish", { error: "not_enabled" }, 1_000); await c.pair(); await until("off, and nothing is on its way", async () => (await c.s.setup()).homeOff && !c.s.homeTab["going"]);
  c.slack.fail("views.publish", { error: "account_inactive" }, 1_000); c.ahead = 31_000; await c.s.setup(); await until("tried", () => c.logs.some(l => /account_inactive/.test(l)));
  const n = c.views().length; for (let i = 0; i < 6; i++) { c.ahead += 31_000; const v = await c.s.setup(); assert.equal(v.homeOff, false, "it isn't switched off: it is gone"); }
  await c.s.homeTab.show(); assert.equal(c.views().length, n + 1); assert.equal(c.logs.filter(l => /Home tab/.test(l)).length, 1);
  c.slack.fail("views.publish", {}, 0); await c.s.agentChanged("agent-one"); await c.s.act({ do: "chat", plugin: null, agent: "agent-one" }); await c.last(/"Site"/);
});
test("a look that fails for another reason counts too: the next one is half a minute later", async t => {
  const c = await computer(t); c.slack.fail("views.publish", { error: "not_enabled" }, 1_000); await c.pair(); await until("off, and nothing is on its way", async () => (await c.s.setup()).homeOff && !c.s.homeTab["going"]);
  c.slack.fail("views.publish", { error: "internal_error" }, 1_000); const n = c.views().length; c.ahead = 31_000; for (let i = 0; i < 6; i++) { await c.s.setup(); await c.s.homeTab["going"]; }
  assert.equal(c.views().length, n + 1);
});
test("a press on the same button in a message is nobody's answer", () => {
  const known = { app: FAKE_APP, team: FAKE_TEAM.id, bot: "U0BOT00001", people: new Map([[DANA.user, "dana"]]) }, press = (action_id: string) => readEnvelope({ type: "interactive", payload: { type: "block_actions", api_app_id: FAKE_APP, team: { id: FAKE_TEAM.id }, user: { id: DANA.user, team_id: FAKE_TEAM.id }, channel: { id: DANA.dm }, container: { type: "message", message_ts: "1.000001", channel_id: DANA.dm }, actions: [{ action_id, action_ts: "2.000001" }] } } as never, known);
  assert.equal(press(HOME_OPEN).is, "nothing"); assert.equal(press("theirs").is, "delivery");
});
test("a press in the Home tab only opens its link: nobody gets it, and nothing is counted", async () => {
  const press = { type: "block_actions", user: { id: DANA.user }, container: { type: "view", view_id: "V0ACMEHOME" }, view: { type: "home", id: "V0ACMEHOME" }, actions: [{ action_id: HOME_OPEN }] };
  assert.equal(liveOf(`payload=${encodeURIComponent(said(press))}`), null);
  assert.notEqual(liveOf(`payload=${encodeURIComponent(said({ ...press, view: { type: "modal" } }))}`), null, "a pop-up's still is");
  const { t, l } = await (async () => { const t = await team(), l = await t.join(DANA); return { t, l }; })();
  try { const n = t.got.length; assert.equal((await t.post(t.menu("block_actions", { container: press.container, view: press.view, actions: press.actions }))).status, 200); assert.equal(t.got.length, n); assert.equal(l.status().thrownAway, 0); } finally { await t.end(); }
});
test("on a shared app each computer writes its own person's Home and nobody else's, and whoever is put out sees that", async () => {
  const t = await team();
  try {
    const dana = await t.join(DANA), sam = await t.join(SAM), view = homeView({ name: "Dana's site", agent: "agent-one" }, SERVER);
    await dana.home(view); await sam.home(homeView(null, null)); assert.deepEqual(t.slack.homes.map(h => h.user_id), [DANA.user, SAM.user]); assert.deepEqual(t.slack.homes[0]!.view, view);
    // Whoever is named beside it doesn't count, and a pop-up or a very large one is none.
    await dana.home({ ...view, user_id: SAM.user, private_metadata: "x" }); assert.deepEqual([t.slack.homes.at(-1)!.user_id, Object.keys(t.slack.homes.at(-1)!.view)], [DANA.user, ["type", "blocks"]]);
    await assert.rejects(dana.home({ ...view, type: "modal" }), /invalid_arguments/); await assert.rejects(dana.home({ type: "home", blocks: ["x".repeat(21_000)] }), /invalid_arguments/);
    const owner = t.links[0]!, { people } = await owner.people() as { people: { device: string; user: string }[] }; await owner.remove(people.find(p => p.user === DANA.user)!.device);
    await until("said", () => /isn't connected to this app any more/.test(said(t.slack.homes.at(-1)))); assert.equal(t.slack.homes.at(-1)!.user_id, DANA.user); assert.equal(t.slack.homes.some(h => h.user_id === OWNER.user), false);
    await until("out", () => dana.status().state === "removed"); await assert.rejects(dana.home(view)); 
  } finally { await t.end(); }
});
test("a team's app names its admin in the Home tab, as plain text", () => {
  const last = (admin: Parameters<typeof homeView>[2]) => (homeView({ name: "Site", agent: "a" }, SERVER, admin) as any).blocks.at(-1);
  assert.deepEqual(last({ name: "Dana", signed: false }), { type: "context", elements: [{ type: "plain_text", text: "The link you joined with says that Dana is the admin of this app.", emoji: false }] }); assert.equal(last({ name: "Dana", signed: true }).elements[0].text, "Signed in as its admin: Dana."); assert.equal(last("you").elements[0].text, "You're the admin of this app."); assert.equal(last(null).type, "actions"); assert.equal((homeView(null, SERVER, "you") as any).blocks.length, 2);
});
test("the public page takes two kinds of address, and runs nothing but its own few lines", async () => {
  const page = await readFile("pages/open/index.html", "utf8"), csp = /Content-Security-Policy" content="([^"]+)"/.exec(page)![1]!, mark = (tag: string) => createHash("sha256").update(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(page)![1]!).digest("base64");
  assert.ok(csp.startsWith("default-src 'none'")); for (const tag of ["style", "script"]) assert.ok(csp.includes(`${tag}-src 'sha256-${mark(tag)}'`), `${tag}: its mark in the page is old`);
  assert.equal(page.match(/https?:\/\/[^"]+/g)!.join(), "https://app.paseo.sh/"); assert.deepEqual((await readdir("pages")).sort(), ["join", "open"]);
  const takes = new RegExp(/if \(\/(.+)\/\.test\(to\)\)/.exec(page)![1]!);
  assert.ok(takes.test(new URL(link("agent-one")).hash.slice(1)));
  assert.ok(takes.test(new URL(settingsLink(SERVER)!).hash.slice(1))); assert.equal(settingsLink("a/b"), null);
  for (const bad of ["", "settings", "settings/hosts/a", "settings/hosts/a/plugins/other/settings", "settings/hosts/a/plugins/slack/settings/b", "settings/hosts/a/b/plugins/slack/settings", "h/a", "h/a/workspace/b", "h/a/agent/b/c", "h/a/agent/b?x", "//evil.example", "h/a/agent/<b>", "javascript:alert(1)", "h/a/agent/b\nx"]) assert.equal(takes.test(bad), false, bad);
});
