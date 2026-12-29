// Joining a team's app with a link, as Settings and an agent do it: two whole plugins, a relay and stand-ins for Slack and Cloudflare.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { SlackService } from "../server/service.ts";
import { slackTools } from "../server/tools.ts";
import { readInvite } from "../shared/relay/invite.ts";
import { slackSignature, utf8 } from "../shared/relay/protocol.ts";
import { FakeAgents } from "./support/fake-agents.ts";
import { fakeCloudflare } from "./support/fake-cloudflare.ts";
import { CLIENT_SECRET, dmEvent, fakeSlack, SIGNING, STRONG } from "./support/fake-slack.ts";
import { OWNER, SAM } from "./support/team.ts";
import { until } from "./support/until.ts";

const NEXT = "ab12".repeat(8);
async function rig(t: TestContext) {
  const cf = await fakeCloudflare(), slack = await fakeSlack(), logs: string[] = [], all: SlackService[] = [], homes: string[] = []; let shown = "", ahead = 0;
  slack.strong.user = OWNER.user; for (const p of [OWNER, SAM]) cf.slack.chats.set(p.user, p.dm);
  const relay = (path: string) => cf.here(`https://${cf.script}.${cf.sub}.workers.dev${path}`);
  async function paseo(computer: string, home?: string) {
    if (!home) homes.push(home = await mkdtemp(join(tmpdir(), "paseo-slack-invite-")));
    const agents = new FakeAgents(), make = () => { const s = new SlackService({ paseoHome: home!, base: slack.base, cloudflare: cf.base, computer, now: () => Date.now() + ahead, agents, open: u => new WebSocket(cf.here(u)) as never, call: async () => ({ status: "absent", reason: "not-installed" }) as never, backoff: { min: 5, max: 50 }, lock: { pollMs: 5 }, collect: { quiet: 0, most: 0 }, suggestName: async () => "Dana", log: l => logs.push(l) }); all.push(s); return s; };
    const p = {
      s: make(), agents, folder: join(home, "plugin-data", "slack"),
      tool: async (i: Record<string, unknown>) => { const [setup] = slackTools(p.s) as any[], r = await setup.execute(setup.input.parse(i), { agent: { id: "a" } }); shown += JSON.stringify(r); return r as { text: string; structuredContent: Record<string, any> }; },
      async view() { const v = await p.s.setup(); shown += JSON.stringify(v); await p.tool({}); return v; },
      see: async <T>(what: string, ok: (v: Awaited<ReturnType<SlackService["setup"]>>) => T): Promise<T> => { let r!: T; await until(what, async () => (r = ok(await p.s.setup())), 15_000); await p.view(); return r; },
      async restart() { await p.s.stop(); p.s = make(); await p.s.start(); },
      files: async () => { let all = ""; for (const f of await readdir(p.folder).catch(() => [])) all += `${f}: ${await readFile(join(p.folder, f), "utf8").catch(() => "")}\n`; return all; },
      code: () => p.see("the code", v => v.join?.code),
    };
    return p;
  }
  const owner = await paseo("Dana's computer"), x = {
    cf, slack, owner, paseo, logs, shown: () => shown, later: (ms: number) => { ahead += ms; },
    link: async () => (await owner.s.inviteLink())!,
    /** What Slack does after the press on Allow. */
    async allow(url: string, who: { user: string }, more: Record<string, unknown> = {}) { const q = new URL(url).searchParams, code = `code-${randomBytes(4).toString("hex")}`; slack.signIn.codes.set(code, { user: who.user, nonce: q.get("nonce")!, ...more }); await fetch(relay(`/back?${new URLSearchParams({ state: q.get("state")!, code })}`)); },
    /** Up to the code on both sides. */
    async asks(p: Awaited<ReturnType<typeof paseo>>, who = SAM) {
      await p.s.act({ do: "join", line: await x.link() }); await p.s.act({ do: "invite-press" }); await x.allow((await p.see("the way to Slack", v => v.join?.link))!, who); const code = await p.code();
      const a = (await owner.see("somebody asks", v => v.relay?.team?.asking[0]))!; return { a, code };
    },
    async lets(p: Awaited<ReturnType<typeof paseo>>) { const { a } = await x.asks(p); await owner.s.act({ do: "approve", device: a.device, user: a.user }); await p.see("in", v => v.connected && v.person && v.relay?.state === "connected"); return a; },
    async post(words: string, who = SAM, secret = SIGNING) {
      const at = String(Math.floor(Date.now() / 1000)), body = JSON.stringify(dmEvent(words, { user: who.user, channel: who.dm, ts: `${Number(at) + 1}.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}` }));
      assert.equal((await fetch(relay(`/slack/${cf.env.ADDRESS}`), { method: "POST", body, headers: { "x-slack-request-timestamp": at, "x-slack-signature": await slackSignature(secret, at, utf8(body)) } })).status, 200);
    },
  };
  t.after(async () => { for (const s of all) await s.stop(); await cf.close(); await slack.close(); for (const h of homes) await rm(h, { recursive: true, force: true }); });
  await owner.s.act({ do: "quick-start" }); await owner.see("kept?", v => v.share.quick?.step === "claim"); await owner.s.act({ do: "quick-claimed", yes: true }); await owner.see("the key", v => v.share.quick?.step === "key"); await owner.s.act({ do: "quick-app", key: STRONG });
  const state = new URL((await owner.see("Allow", v => v.share.quick?.allow))!).searchParams.get("state")!; slack.strong.codes.set("mine", { user: OWNER.user }); await fetch(relay(`/back?state=${state}&code=mine`));
  await owner.see("the owner is in", v => v.share.invite && v.relay?.team);
  return x;
}

test("the whole way: an agent may bring the link, the person joins, both see one code, and only the yes brings messages; a new key comes by itself, and whoever was taken out needs a new link", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"), given = await x.owner.tool({ do: "invite" }), link: string = given.structuredContent.link;
  assert.equal(link, await x.link()); assert.match(given.text, /holds no key/); for (const key of [SIGNING, CLIENT_SECRET]) assert.equal(JSON.stringify(readInvite(link)).includes(key), false);
  // The agent brings it, and nothing goes out.
  const calls = x.slack.calls.length, r = await sam.tool({ do: "join", link }); assert.match(r.text, /presses Join with Slack/);
  const v = await sam.view(); assert.deepEqual([v.join?.step, v.join?.from, v.join?.link, v.relay, v.connected, sam.s.link.info(), x.slack.calls.length], ["press", "Dana", null, null, false, null, calls]);
  await sam.restart(); assert.equal((await sam.view()).join?.step, "press");
  assert.equal((await sam.tool({ do: "look" })).structuredContent.join.step, "press"); await assert.rejects(sam.tool({ do: "invite-press" }));
  await sam.s.act({ do: "invite-press" }); const url = (await sam.see("the way to Slack", v => v.join?.link))!; assert.match((await sam.tool({ do: "join", link })).text, /is joining an app with a link already/);
  await x.allow(url, SAM); const code = await sam.code(), a = (await x.owner.see("asks", v => v.relay?.team?.asking[0]))!;
  assert.deepEqual([a.link?.code, a.link?.person, a.name, a.link?.times, a.link?.twin], [code, "Sam Example", "Sam's laptop".replace("'", "'"), 1, false]);
  assert.deepEqual([(await sam.view()).person, (await sam.view()).connected], [null, false]); assert.equal((await sam.files()).includes(SIGNING), false);
  assert.match((await x.owner.tool({})).text, /Asking to join: "Sam's laptop" \(Sam Example, U0SAM00001\)/);
  await x.owner.s.act({ do: "approve", device: a.device, user: a.user }); await sam.see("in", v => v.connected && v.person?.user === SAM.user);
  await until("told in Slack", () => x.cf.slack.posts().some(p => p.channel === SAM.dm && /^Connected\./.test(p.text!)));
  await sam.s.act({ do: "chat", plugin: null, agent: "agent-one" }); await x.post("Hello there"); await until("the agent has it", () => sam.agents.sent.length === 1); assert.match(sam.agents.sent[0]!.text, /Hello there/);
  assert.equal((await x.owner.see("the name", v => v.relay?.team?.people.find(p => p.user === SAM.user)))!.person, "Sam Example"); assert.deepEqual([(await sam.view()).join, (await sam.view()).relay?.invited], [null, true]);
  // Another key: nothing to paste. Paseo of the owner's stopped right after it was changed.
  await x.owner.s.link.changeKey(NEXT); await x.owner.restart(); await until("the new key is there", () => sam.s.link.isKey(NEXT)); await sam.see("still in", v => v.relay?.state === "connected"); await x.post("With the new key", SAM, NEXT); await until("it came", () => sam.agents.sent.length === 2);
  await x.owner.see("connected", v => v.share.invite); assert.notEqual(await x.link(), link);
  // Taken out: the link that was good until then isn't.
  const old = await x.link(); await x.owner.s.act({ do: "remove", device: a.device }); await sam.see("out", v => v.relay?.state === "removed"); assert.notEqual(await x.link(), old);
  await sam.s.act({ do: "join", line: old }); await sam.s.act({ do: "invite-press" }); assert.deepEqual(await sam.see("a dead link", v => v.join?.wrong && [/doesn't work any more/.test(v.join.wrong), v.join.again]), [true, false]);
  await x.lets(sam); await x.post("Back again", SAM, NEXT); await until("it came again", () => sam.agents.sent.length >= 3 || sam.s.setup().then(v => v.waiting.count === 1));
  // Nothing of it on any page, in any answer of a tool, or in the log. The code is only on the two pages.
  for (const secret of [SIGNING, NEXT, CLIENT_SECRET, STRONG]) assert.equal((x.shown() + x.logs.join()).includes(secret), false); assert.equal((await sam.tool({})).text.includes(code!), false);
  await sam.s.act({ do: "disconnect" }); assert.doesNotMatch(await sam.files(), /invite\.json|relay\.json|door\.json/);
});
test("the owner says no; and one who changes their mind before that is nobody", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"), { a } = await x.asks(sam);
  await x.owner.s.act({ do: "remove", device: a.device }); const j = await sam.see("no", v => v.join?.wrong && v.join); assert.ok(j); assert.deepEqual([j.again, j.code], [false, j.code]); assert.match(j.wrong!, /didn't let this computer in|doesn't work any more/);
  await sam.s.act({ do: "disconnect" }); assert.deepEqual([(await sam.view()).join, (await sam.view()).relay], [null, null]); await until("nobody asks", async () => (await x.owner.s.setup()).relay?.team?.asking.length === 0);
  // The account that is asked for has to be the one that Slack signed.
  const again = await x.asks(sam); await assert.rejects(x.owner.s.act({ do: "approve", device: again.a.device, user: OWNER.user }), /another account/); assert.equal(again.a.link?.times, 2);
});
test("somebody who is in asks from another computer: the owner hears which one goes, from their own list, and only the new one stays", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"), next = await x.paseo("Sam's new laptop"), first = await x.lets(sam); assert.equal(first.replaces, undefined);
  // The relay leaves it out.
  const people = x.owner.s.link.people.bind(x.owner.s.link); (x.owner.s.link as any).people = async () => { const p = JSON.parse(JSON.stringify(await people())); for (const a of p.asking) delete a.replaces; return p; };
  const { a } = await x.asks(next); assert.equal(a.replaces?.name, "Sam's laptop"); assert.match((await x.owner.tool({})).text, /in place of their computer "Sam's laptop"/);
  await x.owner.s.act({ do: "approve", device: a.device, user: a.user }); await next.see("the new one is in", v => v.connected && v.person); await sam.see("the old one is out", v => v.relay?.state === "removed");
});
test("Slack doesn't let them: they say so, try again, or paste the line instead, which works as ever", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"); await sam.s.act({ do: "join", line: await x.link() }); await sam.s.act({ do: "invite-press" });
  const url = new URL((await sam.see("the way to Slack", v => v.join?.link))!); await fetch(x.cf.here(`https://${x.cf.script}.${x.cf.sub}.workers.dev/back?state=${url.searchParams.get("state")}&error=access_denied`));
  assert.match((await sam.see("it says so", v => v.join?.wrong))!, /Allow wasn't pressed/); await sam.s.act({ do: "invite-over" }); await sam.see("a new way", v => v.join?.link);
  // Also when Slack has said who they are and nobody let them in yet.
  await x.allow((await sam.see("it", v => v.join?.link))!, SAM); await sam.code();
  await sam.s.act({ do: "join", line: x.owner.s.link.lineForTeam()! }); const code = await sam.see("today's code", v => !v.join && v.relay?.code); await x.post(code as string); await sam.see("Is this you?", v => v.relay?.state === "is-this-you"); await sam.s.act({ do: "that-is-me", yes: true });
  const a = (await x.owner.see("asks", v => v.relay?.team?.asking.find(a => !a.link)))!; await x.owner.s.act({ do: "approve", device: a.device, user: a.user }); await sam.see("in", v => v.connected && v.person);
});
test("who runs it is signed by Slack once the owner pressed Allow; the owner's own link is refused here, and an app made by hand has only the line", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"); await assert.rejects(x.owner.s.act({ do: "join", line: await x.link() }), /This is your own app/);
  await x.allow(await x.owner.s.door.sayWho(), OWNER, { name: "Dana Example" }); assert.equal(await x.owner.see("signed", v => v.share.runBy), "Dana Example");
  await sam.s.act({ do: "join", line: await x.link() }); await sam.s.act({ do: "invite-press" }); assert.equal(await sam.see("the name", v => v.join?.by), "Dana Example");
  const first = await x.link(); assert.equal((await x.owner.tool({ do: "invite-new" })).structuredContent.needsConfirm, true); assert.equal(await x.link(), first); await x.owner.tool({ do: "invite-new", confirm: true }); assert.notEqual(await x.link(), first);
  await x.owner.s.stop(); const file = join(x.owner.folder, "relay-place.json"), { client: _gone, ...place } = JSON.parse(await readFile(file, "utf8")); await writeFile(file, JSON.stringify(place)); await x.owner.restart();
  const v = await x.owner.see("connected", v => v.relay?.team && v); assert.equal(v && v.share.invite, false); assert.equal(await x.owner.s.inviteLink(), null); assert.match((await x.owner.tool({ do: "invite" })).text, /copies the line/); assert.match((await sam.tool({ do: "invite" })).text, /Only whoever runs/);
});
