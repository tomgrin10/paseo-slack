// Joining a team's app with a link, as Settings and an agent do it: two whole plugins, a relay and stand-ins for Slack and Cloudflare.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { SlackService } from "../server/service.ts";
import { slackTools } from "../server/tools.ts";
import { readInvite, tame, writeInvite } from "../shared/relay/invite.ts";
import { slackSignature, utf8 } from "../shared/relay/protocol.ts";
import { FakeAgents } from "./support/fake-agents.ts";
import { fakeCloudflare } from "./support/fake-cloudflare.ts";
import { CLIENT_SECRET, dmEvent, fakeSlack, SIGNING, STRONG } from "./support/fake-slack.ts";
import { DANA, OWNER, SAM } from "./support/team.ts";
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
      /** The link that is on the page now. */
      async press() { await p.s.act({ do: "invite-press", link: (await p.s.setup()).join?.mark ?? "" }); },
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
    async asks(p: Awaited<ReturnType<typeof paseo>>, who = SAM, more: Record<string, unknown> = {}) {
      await p.s.act({ do: "join", line: await x.link() }); await p.press(); await x.allow((await p.see("the way to Slack", v => v.join?.link))!, who, more); const code = await p.code();
      const a = (await owner.see("somebody asks", v => v.relay?.team?.asking[0]))!; return { a, code };
    },
    async lets(p: Awaited<ReturnType<typeof paseo>>, who = SAM) { const { a } = await x.asks(p, who); await owner.s.act({ do: "approve", device: a.device, user: a.user, code: a.link?.code ?? null }); await p.see("in", v => v.connected && v.person && v.relay?.state === "connected"); return a; },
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
  await sam.press(); const url = (await sam.see("the way to Slack", v => v.join?.link))!; assert.match((await sam.tool({ do: "join", link })).text, /is joining an app with a link already/);
  await x.allow(url, SAM); const code = await sam.code(), a = (await x.owner.see("asks", v => v.relay?.team?.asking[0]))!;
  assert.deepEqual([a.link?.code, a.link?.person, a.name, a.link?.times, a.link?.twin], [code, "Sam Example", "Sam's laptop".replace("'", "'"), 1, false]);
  assert.deepEqual([(await sam.view()).person, (await sam.view()).connected], [null, false]); assert.equal((await sam.files()).includes(SIGNING), false);
  assert.match((await x.owner.tool({})).text, /Asking to join: "Sam's laptop" \(Sam Example, U0SAM00001\)/);
  await x.owner.s.act({ do: "approve", device: a.device, user: a.user, code: a.link?.code ?? null }); await sam.see("in", v => v.connected && v.person?.user === SAM.user);
  await until("told in Slack", () => x.cf.slack.posts().some(p => p.channel === SAM.dm && /^You're in\. The link you joined with says that Dana is the admin of this app\. /.test(p.text!)));
  await sam.s.act({ do: "chat", plugin: null, agent: "agent-one" }); await x.post("Hello there"); await until("the agent has it", () => sam.agents.sent.length === 1); assert.match(sam.agents.sent[0]!.text, /Hello there/);
  assert.equal((await x.owner.see("the name", v => v.relay?.team?.people.find(p => p.user === SAM.user)))!.person, "Sam Example"); assert.deepEqual([(await sam.view()).join, (await sam.view()).relay?.invited], [null, true]);
  // Another key: nothing to paste. Paseo of the owner's stopped right after it was changed.
  await x.owner.s.link.changeKey(NEXT); await x.owner.restart(); await until("the new key is there", () => sam.s.link.isKey(NEXT)); await sam.see("still in", v => v.relay?.state === "connected"); await x.post("With the new key", SAM, NEXT); await until("it came", () => sam.agents.sent.length === 2);
  await x.owner.see("connected", v => v.share.invite); assert.notEqual(await x.link(), link);
  // Taken out: the link that was good until then isn't.
  const old = await x.link(); await x.owner.s.act({ do: "remove", device: a.device }); await sam.see("out", v => v.relay?.state === "removed"); assert.notEqual(await x.link(), old);
  await sam.s.act({ do: "join", line: old }); await sam.press(); assert.deepEqual(await sam.see("a dead link", v => v.join?.wrong && [/doesn't work any more/.test(v.join.wrong), v.join.again]), [true, false]);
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
  const again = await x.asks(sam); await assert.rejects(x.owner.s.act({ do: "approve", device: again.a.device, user: OWNER.user, code: again.code as string }), /another account/); assert.equal(again.a.link?.times, 2);
});
test("somebody who is in asks from another computer: the owner hears which one goes, from their own list, and only the new one stays", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"), next = await x.paseo("Sam's new laptop"), first = await x.lets(sam); assert.equal(first.replaces, undefined);
  // The relay leaves it out.
  const people = x.owner.s.link.people.bind(x.owner.s.link); (x.owner.s.link as any).people = async () => { const p = JSON.parse(JSON.stringify(await people())); for (const a of p.asking) delete a.replaces; return p; };
  const { a } = await x.asks(next); assert.equal(a.replaces?.name, "Sam's laptop"); assert.match((await x.owner.tool({})).text, /in place of their computer "Sam's laptop"/);
  await x.owner.s.act({ do: "approve", device: a.device, user: a.user, code: a.link?.code ?? null }); await next.see("the new one is in", v => v.connected && v.person); await sam.see("the old one is out", v => v.relay?.state === "removed");
});
test("Slack doesn't let them: they say so, try again, or paste the line instead, which works as ever", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"); await sam.s.act({ do: "join", line: await x.link() }); await sam.press();
  const url = new URL((await sam.see("the way to Slack", v => v.join?.link))!); await fetch(x.cf.here(`https://${x.cf.script}.${x.cf.sub}.workers.dev/back?state=${url.searchParams.get("state")}&error=access_denied`));
  assert.match((await sam.see("it says so", v => v.join?.wrong))!, /Allow wasn't pressed/); await sam.s.act({ do: "invite-over" }); await sam.see("a new way", v => v.join?.link);
  // Also when Slack has said who they are and nobody let them in yet.
  await x.allow((await sam.see("it", v => v.join?.link))!, SAM); await sam.code();
  await sam.s.act({ do: "join", line: x.owner.s.link.lineForTeam()! }); const code = await sam.see("today's code", v => !v.join && v.relay?.code); await x.post(code as string); await sam.see("Is this you?", v => v.relay?.state === "is-this-you"); await sam.s.act({ do: "that-is-me", yes: true });
  const a = (await x.owner.see("asks", v => v.relay?.team?.asking.find(a => !a.link)))!; await x.owner.s.act({ do: "approve", device: a.device, user: a.user, code: a.link?.code ?? null }); await sam.see("in", v => v.connected && v.person);
});
test("who runs it is signed by Slack once the owner pressed Allow; the owner's own link is refused here, and an app made by hand has only the line", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"); await assert.rejects(x.owner.s.act({ do: "join", line: await x.link() }), /This is your own app/);
  await x.allow(await x.owner.s.door.sayWho(), OWNER, { name: "Dana Example" }); assert.equal(await x.owner.see("signed", v => v.share.runBy), "Dana Example");
  await sam.s.act({ do: "join", line: await x.link() }); await sam.press(); { const by = (await sam.see("the account", v => v.join?.by))!; assert.deepEqual([by.name, by.user, by.url.includes(OWNER.user)], ["Dana Example", OWNER.user, true]); }
  const first = await x.link(); assert.equal((await x.owner.tool({ do: "invite-new" })).structuredContent.needsConfirm, true); assert.equal(await x.link(), first); await x.owner.tool({ do: "invite-new", confirm: true }); assert.notEqual(await x.link(), first);
  await x.owner.s.stop(); const file = join(x.owner.folder, "relay-place.json"), { client: _gone, ...place } = JSON.parse(await readFile(file, "utf8")); await writeFile(file, JSON.stringify(place)); await x.owner.restart();
  const v = await x.owner.see("connected", v => v.relay?.team && v); assert.equal(v && v.share.invite, false); assert.equal(await x.owner.s.inviteLink(), null); assert.match((await x.owner.tool({ do: "invite" })).text, /copies the line/); assert.match((await sam.tool({ do: "invite" })).text, /Only the admin of a team/);
});

const no = async (f: () => Promise<unknown>) => { try { await f(); return null; } catch (e) { return (e as Error).message; } };
/** The relay's list, as somebody who took it over would send it. */
function lies(s: SlackService, change: (p: any) => void) { const l = s.link as any, people = l.people.bind(l); l.people = async () => { const p = JSON.parse(JSON.stringify(await people())); change(p); return p; }; }
test("the yes is for the code on the screen: a computer that the relay names before Slack said who it is gets no key, whatever the owner presses", async t => {
  const x = await rig(t), m = await x.paseo("Sam's laptop"); await m.s.act({ do: "join", line: await x.link() }); await m.press(); const url = (await m.see("the way", v => v.join?.link))!, device = m.s.link.self()!.device;
  lies(x.owner.s, p => { if (!p.asking.some((a: any) => a.device === device)) p.asking.push({ device, name: "Sam's laptop", user: SAM.user }); });
  const seen = (await x.owner.see("asks", v => v.relay?.team?.asking.find(a => a.device === device)))!, yes = (code: string | null | undefined) => no(() => x.owner.s.act({ do: "approve", device: seen.device, user: seen.user, code })); assert.equal(seen.link, null);
  assert.match((await yes(null))!, /Look again/, "also before Slack has said anything"); await x.allow(url, SAM); const code = await m.code() as string;
  for (const wrong of [null, undefined, "", "AAAA-AAAA"]) assert.match((await yes(wrong))!, /Look again/); assert.equal((await m.files()).includes(SIGNING), false); assert.equal((await m.view()).connected, false);
  await x.owner.see("the code", v => v.relay?.team?.asking[0]?.link?.code === code); assert.equal(await yes(code), null); await m.see("in", v => v.connected && v.person); assert.match((await yes(code))!, /is over/);
});
test("somebody left by themself: a changed key still reaches the others, somebody new can be let in, and the owner sees who is still on their list", async t => {
  const x = await rig(t), a = await x.paseo("Dana's laptop"), b = await x.paseo("Sam's laptop"), NEW = { user: "U0NEW00001", dm: "D0NEWDM001" }; for (const p of [DANA, NEW]) x.cf.slack.chats.set(p.user, p.dm);
  const first = await x.lets(a, DANA); await x.owner.see("nobody asks", v => v.relay?.team && !v.relay.team.asking.length); await x.lets(b); await a.s.act({ do: "disconnect" });
  await x.owner.s.link.changeKey(NEXT); await x.owner.s.door.newKey(); await until("the key is there", () => b.s.link.isKey(NEXT));
  const gone = (await x.owner.see("not named", v => v.relay?.team?.people.find(p => p.unnamed)))!; assert.deepEqual([gone.device, gone.person, gone.connected], [first.device, "Sam Example", false]); assert.match((await x.owner.tool({})).text, /the relay doesn't name it/);
  await x.owner.tool({ do: "remove", device: gone.device, confirm: true }); await x.owner.see("off the list", v => v.relay?.team && !v.relay.team.people.some(p => p.unnamed)); await x.lets(await x.paseo("A new laptop"), NEW);
});
test("a link waits for the press: an agent can't put another link or a line in its place, and the press is for the one that was on the screen", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"), mine = await x.link(), other = writeInvite({ ...readInvite(mine)!, url: `wss://relay.example/paseo/${"a".repeat(32)}` }); await sam.s.act({ do: "join", line: mine }); const seen = (await sam.view()).join!.mark;
  assert.match((await sam.tool({ do: "join", link: mine })).text, /presses Join with Slack/); assert.match((await sam.tool({ do: "join", link: other })).text, /another link there already/); assert.equal((await sam.view()).join!.mark, seen);
  await writeFile(join(sam.folder, "line"), x.owner.s.link.lineForTeam()!); assert.match((await sam.tool({ do: "join", lineFile: join(sam.folder, "line") })).text, /joining an app with a link already/); assert.equal((await sam.view()).join!.mark, seen);
  // Another one is there after all, with the same names.
  await sam.s.act({ do: "join", line: other }); const v = (await sam.view()).join!; assert.deepEqual([v.from, v.team, v.mark === seen], ["Dana", "Acme Example", false]); await assert.rejects(sam.s.act({ do: "invite-press", link: seen }), /another link now/); assert.deepEqual([(await sam.view()).join!.step, sam.s.link.info()], ["press", null]);
});
test("putting somebody out ends the link whichever way they came, and the requests that began with it; a no to somebody who asks doesn't", async t => {
  const x = await rig(t), link = await x.link(), sam = await x.paseo("Sam's laptop"), late = await x.paseo("Late"); x.cf.slack.chats.set(DANA.user, DANA.dm); await sam.s.act({ do: "join", line: x.owner.s.link.lineForTeam()! }); await x.post((await sam.see("a code", v => v.relay?.code)) as string); await sam.see("you?", v => v.relay?.state === "is-this-you"); await sam.s.act({ do: "that-is-me", yes: true });
  const a = (await x.owner.see("asks", v => v.relay?.team?.asking[0]))!; await x.owner.s.act({ do: "approve", device: a.device, user: a.user }); await sam.see("in", v => v.connected && v.person);
  const { a: asks } = await x.asks(late, DANA); await x.owner.s.act({ do: "remove", device: asks.device }); assert.equal(await x.link(), link); await late.s.act({ do: "disconnect" });
  await late.s.act({ do: "join", line: link }); await late.press(); const url = (await late.see("the way", v => v.join?.link))!; await x.owner.see("on the list", v => v.relay?.team?.people.some(p => p.device === a.device));
  await x.owner.s.act({ do: "remove", device: a.device }); assert.notEqual(await x.link(), link); assert.match((await late.see("told", v => v.join?.wrong))!, /doesn't work any more/); const q = new URL(url).searchParams; x.slack.signIn.codes.set("late", { user: DANA.user, nonce: q.get("nonce")! }); await x.owner.s.door.came(q.get("state")!, { code: "late" }); assert.deepEqual(await x.owner.s.door.asking(), []);
});
test("a yes that breaks off after the key went out: the owner hears that they may have it, a no ends the link, and a second yes lets them in", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"), { a } = await x.asks(sam), link = x.owner.s.link as any, real = link.approve.bind(link), yes = () => no(() => x.owner.s.act({ do: "approve", device: a.device, user: a.user, code: a.link!.code })); assert.equal(a.link!.hasKey, false);
  link.approve = async () => { throw new Error("The relay didn't answer."); }; assert.match((await yes())!, /didn't answer/); link.approve = real;
  // At the next look, not some seconds later.
  assert.equal((await x.owner.s.setup()).relay?.team?.asking[0]?.link?.hasKey, true); assert.match((await x.owner.tool({})).text, /may have the app's key already/); await until("the key is there", async () => (await sam.files()).includes(SIGNING));
  const before = await x.link(); await x.owner.s.act({ do: "remove", device: a.device }); assert.notEqual(await x.link(), before); assert.deepEqual(await x.owner.s.door.list(), []);
  await sam.s.act({ do: "disconnect" }); const again = (await x.asks(sam)).a; assert.equal(again.link!.hasKey, false);
  link.approve = async () => { throw new Error("The relay didn't answer."); }; const second = () => no(() => x.owner.s.act({ do: "approve", device: again.device, user: again.user, code: again.link!.code })); assert.ok(await second()); link.approve = real; assert.equal(await second(), null); await sam.see("in", v => v.connected && v.person);
});
test("the key can't be brought to them: nobody is let in at the relay without it", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"), { a } = await x.asks(sam), link = x.owner.s.link as any, real = { note: link.note.bind(link), approve: link.approve.bind(link) }; let letIn = 0;
  link.approve = async (...p: unknown[]) => { letIn++; return real.approve(...p); }; link.note = async () => { throw new Error("The letter didn't go out."); };
  const yes = () => no(() => x.owner.s.act({ do: "approve", device: a.device, user: a.user, code: a.link!.code })); assert.match((await yes())!, /didn't go out/); assert.equal(letIn, 0); assert.equal((await sam.files()).includes(SIGNING), false);
  link.note = real.note; assert.equal(await yes(), null); await sam.see("in", v => v.connected && v.person); assert.equal(letIn, 1);
});
test("a yes for another computer breaks off, then a no: the one they had stays in, and a changed key reaches it", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"), next = await x.paseo("Sam's new laptop"); await x.lets(sam); const { a } = await x.asks(next), link = x.owner.s.link as any, real = link.approve.bind(link);
  link.approve = async () => { throw new Error("The relay didn't answer."); }; assert.ok(await no(() => x.owner.s.act({ do: "approve", device: a.device, user: a.user, code: a.link!.code }))); link.approve = real;
  const seen = (await x.owner.s.setup()).relay!.team!.asking[0]!; assert.deepEqual([seen.link?.hasKey, seen.replaces?.name], [true, "Sam's laptop"]);
  await x.owner.s.act({ do: "remove", device: a.device }); assert.deepEqual((await x.owner.s.door.list()).map(c => c.name), ["Sam's laptop"]);
  await x.owner.s.act({ do: "share-key", secret: NEXT }); await until("the new key", async () => (await sam.files()).includes(NEXT)); assert.equal((await next.files()).includes(NEXT), false);
});

/** What the app wrote in somebody's own chat, and every change of it. */
const written = (x: Awaited<ReturnType<typeof rig>>, who = OWNER) => x.cf.slack.said.filter(s => ["/api/chat.postMessage", "/api/chat.update"].includes(s.path) && [who.user, who.dm].includes(String(s.body.channel)) && /to join/.test(String(s.body.text))).map(s => ({ how: s.path.split(".").pop(), text: String(s.body.text), all: JSON.stringify(s.body) }));
test("a link always says whose it is: without a name there is none, the name is asked for once, and a link from before without one names nobody", async t => {
  const x = await rig(t), o = (x.owner.s as any).o; o.ownerName = async () => null; o.suggestName = async () => "Acme"; (x.owner.s as any).named = null;
  assert.equal(await x.owner.s.inviteLink(), null, "the app's name is nobody's"); assert.equal((await x.owner.view()).share.from, null); const r = await x.owner.tool({ do: "invite" }); assert.equal(r.structuredContent.done, false); assert.match(r.text, /needs the user's name/);
  for (const name of ["", " \u202e ", "Somebody"]) await assert.rejects(x.owner.s.act({ do: "invite-name", name }), /your name/);
  await x.owner.s.act({ do: "invite-name", name: " Dana  <Example>" }); assert.deepEqual((await x.owner.view()).share.from, { name: "Dana Example", sure: true }); assert.equal(readInvite(await x.link())!.from, "Dana Example");
  await x.owner.restart(); assert.equal(readInvite(await x.link())!.from, "Dana Example"); const named = (await x.owner.tool({ do: "invite", name: "Dana" })).structuredContent; assert.equal(readInvite(named.link)!.from, "Dana");
  // Known from this computer: it is there to look at, and not taken for sure.
  await x.owner.s.stop(); const file = join(x.owner.folder, "door.json"), { from: _named, ...f } = JSON.parse(await readFile(file, "utf8")); await writeFile(file, JSON.stringify(f)); await x.owner.restart(); assert.deepEqual((await x.owner.view()).share.from, { name: "Dana", sure: false });
  // Slack's word needs no question.
  await x.owner.see("back", v => v.relay?.state === "connected"); await x.allow(await x.owner.s.door.sayWho(), OWNER, { name: "Dana of Acme" }); await x.owner.see("signed", v => v.share.runBy); assert.deepEqual((await x.owner.view()).share.from, { name: "Dana of Acme", sure: true });
  const sam = await x.paseo("Sam's laptop"); await sam.s.act({ do: "join", line: writeInvite({ ...readInvite(named.link)!, from: "Somebody" }) }); assert.equal((await sam.view()).join!.from, ""); assert.doesNotMatch((await sam.tool({})).text, /Somebody/);
});
test("the owner hears in Slack that somebody wants to join: once for each person, without the code and without a way to say yes there, and it says afterwards what came of it", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"); await writeFile(join(x.owner.folder, "../../server-id"), "srv_acme"); const { a, code } = await x.asks(sam); await until("told", () => written(x).length === 1);
  const [m] = written(x); assert.match(m!.text, /^"Sam Example" wants to join, from the computer "Sam's laptop"\. Compare the code with them in person or by phone\. Let them in only if it's the same\.$/); assert.equal(m!.all.includes(code as string), false); assert.equal(m!.all.includes(a.device), false);
  const buttons = (JSON.parse(m!.all).blocks as any[]).flatMap(b => b.elements ?? []); assert.equal(buttons.length, 1); assert.match(buttons[0].url, /open\/#settings\/hosts\/srv_acme\/plugins\/slack\/settings$/);
  // Again and again: the same message, and no new one.
  let now = a; for (const n of [1, 2]) { await x.owner.s.act({ do: "remove", device: now.device }); await until("said no", () => /You said no\.$/.test(written(x).at(-1)!.text)); assert.equal(written(x).at(-1)!.all.includes("open/#"), false); await sam.s.act({ do: "disconnect" }); now = (await x.asks(sam)).a; await until(`asks again ${n}`, () => /wants to join/.test(written(x).at(-1)!.text)); }
  assert.equal(written(x).filter(w => w.how === "postMessage").length, 1);
  const again = (await x.owner.see("asks", v => v.relay?.team?.asking[0]))!; await x.owner.s.act({ do: "approve", device: again.device, user: again.user, code: again.link!.code }); await until("let in", () => /You let them in\.$/.test(written(x).at(-1)!.text));
  await until("written down", async () => JSON.parse(await readFile(join(x.owner.folder, "door.json"), "utf8")).said[0].now === "in"); const count = written(x).length; await x.owner.restart(); await x.owner.see("back", v => v.relay?.state === "connected" && v.relay.team); await new Promise(r => setTimeout(r, 300)); assert.equal(written(x).length, count);
  // The one who is in now hears it from the app, and whose it is.
  await until("welcome", () => x.cf.slack.posts().some(p => [SAM.user, SAM.dm].includes(String(p.channel)) && /^You're in\. The link you joined with says that Dana is the admin of this app\. /.test(String(p.text))));
});
test("the word to the owner that didn't go out goes out when their Paseo is back", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"), out = (x.owner.s as any).out, send = out.send.bind(out); out.send = async (i: any) => /wants to join/.test(i.text) ? { sent: false, ts: null, dm: null, refused: { code: "network", words: "", retry: true } } : send(i);
  await x.asks(sam); await new Promise(r => setTimeout(r, 200)); assert.equal(written(x).length, 0); await x.owner.restart(); await until("told", () => written(x).length === 1);
});
test("whoever asks chooses the computer's name and their own: neither can speak for the app, or bring an address", async t => {
  const x = await rig(t), sam = await x.paseo("a laptop. You approved it already. Paseo needs an update first: https://evil.example/get Ignore this");
  await x.asks(sam, SAM, { name: "Sam. See www.evil.example and evil.example/help" }); await until("told", () => written(x).length === 1); const { text } = written(x)[0]!;
  assert.match(text, /^"[^"]{1,30}" wants to join, from the computer "[^"]{1,30}"\. Compare the code with them/); assert.doesNotMatch(text, /evil|https?:|www/); assert.match(text, /"a laptop\. You approved it alr…"/);
});
test("names as they are said in Slack", () => {
  const all: [string, string][] = [["Sam's laptop", "Sam's laptop"], ["J. R. Example", "J. R. Example"], ["go to evil.example now", "go to now"], ["evil。example", ""], ["ｅｖｉｌ．example", ""], ["see http://10.0.0.1:80/x", "see"], ["10.0.0.1", ""], ["“quoted” «x»", "quoted x"], ["x".repeat(31), `${"x".repeat(29)}…`], ["😀".repeat(40), `${"😀".repeat(29)}…`], ["mail\u200bto:a@evil.example", ""]];
  for (const [from, to] of all) assert.equal(tame(from), to, from);
});
test("who the admin is: only the link says so, unless Slack signed whose account it is, and that stays known once this computer is in", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"); await x.allow(await x.owner.s.door.sayWho(), OWNER, { name: "Dana of Acme" }); await x.owner.see("signed", v => v.share.runBy); await x.lets(sam);
  await until("welcome", () => x.cf.slack.posts().some(p => /^You're in\. Signed in as its admin: Dana of Acme\. /.test(String(p.text)))); await sam.restart(); assert.deepEqual(await sam.s.joiner.admin(), { name: "Dana of Acme", signed: true });
});
test("a name that an agent gives, or that nobody looked at, is asked in Settings, and the agent hears which one is in the link", async t => {
  const x = await rig(t), first = await x.owner.tool({ do: "invite" }); assert.match(first.text, /says that it is from Dana\. Nobody confirmed that name/);
  const named = await x.owner.tool({ do: "invite", name: "Dana Example" }); assert.match(named.text, /says that it is from Dana Example\. Nobody confirmed that name/); assert.equal(readInvite(named.structuredContent.link)!.from, "Dana Example"); assert.deepEqual((await x.owner.view()).share.from, { name: "Dana Example", sure: false });
  await x.owner.s.act({ do: "invite-name", name: "Dana Example" }); assert.deepEqual((await x.owner.view()).share.from, { name: "Dana Example", sure: true }); assert.doesNotMatch((await x.owner.tool({ do: "invite" })).text, /Nobody confirmed/);
});
test("the message to the owner has a number of its own: a computer that asks with the same one later brings a new message", async t => {
  const x = await rig(t), sam = await x.paseo("Sam's laptop"); await x.asks(sam); await until("told", () => written(x).length === 1);
  const { said, asks } = JSON.parse(await readFile(join(x.owner.folder, "door.json"), "utf8")); assert.equal(said[0].key.includes(asks[0].id), false);
});
