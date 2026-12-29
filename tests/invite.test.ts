// Joining with a link instead of the line (docs/relay.md, "A link instead of the line"): the whole way, and what a relay or a stranger can't do.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Door } from "../server/relay/door.ts";
import { Joiner } from "../server/relay/joiner.ts";
import type { RelayLink } from "../server/relay/link.ts";
import { readSigned } from "../server/relay/signed.ts";
import type { Envelope } from "../server/slack-socket.ts";
import { codeOf, JOIN_PAGE, numberOf, proofOf, readInvite, readLetter, writeInvite, writeLetter, type ToJoiner, type ToOwner } from "../shared/relay/invite.ts";
import { deviceId, makeKeys, publicKeys, random, sha256, type Keys } from "../shared/relay/protocol.ts";
import { CLIENT, CLIENT_SECRET, FAKE_APP, FAKE_TEAM, fakeSlack, signedAnswer } from "./support/fake-slack.ts";
import { DANA, OWNER, SAM, SECRET, team } from "./support/team.ts";
import { until } from "./support/until.ts";

const words = (e: Envelope) => String((e.payload?.event as any)?.text);
async function rig(t: TestContext) {
  const r = await team(), slack = await fakeSlack(); r.clock.now = Date.now(); r.line.url = `ws://127.0.0.1:1/paseo/${"d0".repeat(16)}`;
  let door!: Door; const errors: unknown[] = [];
  const owner = await r.owner(undefined, { onTold: (d, l, from) => door.told(d, l, from), onBack: (s, b) => { void (async () => { if (await door.waits(s)) await door.came(s, b); })().catch(e => errors.push(e)); }, onReady: () => { void door?.ready().catch(e => errors.push(e)); } });
  door = new Door({ directory: owner.directory, link: owner, client: async () => ({ app: FAKE_APP, id: CLIENT, secret: CLIENT_SECRET }), base: slack.base, now: () => r.clock.now, log: l => r.logs.push(l) });
  t.after(async () => { await r.end(); await slack.close(); assert.deepEqual(errors, []); });
  const x = {
    r, slack, owner, door,
    async computer(name = "Sam's laptop", folder?: string) {
      const got: string[] = [], secrets: boolean[] = []; let joined = 0, joiner!: Joiner;
      const link = await r.computer(name, async e => { got.push(words(e)); }, folder, undefined, undefined, { onNote: l => joiner.got(l), onOpen: () => { void joiner.next(); }, onJoined: () => { joined++; } });
      joiner = new Joiner({ directory: link.directory, link, base: slack.base, now: () => r.clock.now, log: l => r.logs.push(l), onSecret: first => secrets.push(first) });
      return { link, joiner, got, secrets, joined: () => joined };
    },
    invite: async () => (await door.invite("Dana"))!,
    /** The page is looked at until it is so. */
    see: async (j: Joiner, what: string, ok: (v: NonNullable<Awaited<ReturnType<Joiner["view"]>>>) => unknown) => { let v: Awaited<ReturnType<Joiner["view"]>> = null; await until(what, async () => { await j.next(); v = await j.view(); return v && ok(v); }, 20_000); return v!; },
    /** What Slack does after the press on Allow. */
    async allow(url: string, who = SAM, more: Record<string, unknown> = {}) {
      const q = new URL(url).searchParams, code = `code-${random(4)}`; slack.signIn.codes.set(code, { user: who.user, nonce: q.get("nonce")!, ...more });
      await r.relay.back(q.get("state")!, { code });
    },
    asking: async () => (await owner.people() as { asking: { device: string; user: string; name: string }[] }).asking,
  };
  return x;
}
async function until1(x: Awaited<ReturnType<typeof rig>>) { await until("somebody asks", async () => (await x.asking()).length === 1 && (await x.door.asking()).length === 1); return { it: (await x.asking())[0]!, mine: (await x.door.asking())[0]! }; }

test("the link holds no key, is read back as it was, and nothing else is taken for one", async t => {
  const x = await rig(t), url = await x.invite(), i = readInvite(url)!;
  assert.ok(url.startsWith(`${JOIN_PAGE}#`)); assert.deepEqual([i.app, i.team, i.from, i.relayKey], [FAKE_APP, FAKE_TEAM.id, "Dana", x.r.line.relayKey]); assert.equal(writeInvite(i), url); assert.deepEqual(readInvite(url.split("#")[1]!), i);
  assert.equal(JSON.stringify(i).includes(SECRET) || JSON.stringify(i).includes(CLIENT_SECRET), false);
  for (const s of ["", "hello", JOIN_PAGE, url.replace(JOIN_PAGE, "https://evil.example/#"), `${url}!`, writeInvite({ ...i, url: "https://relay.example/" }), writeInvite({ ...i, word: "short" }), writeInvite({ ...i, owner: { sign: "x", box: "y" } })]) assert.equal(readInvite(s), null, s.slice(0, 60));
  assert.deepEqual([readInvite(writeInvite({ ...i, from: "Dana\u202e <b>\n*x*" }))!.from, await x.invite()], ["Dana b x", url]);
});
test("the page a link opens: its own few lines only, nothing from the link in it, and it names nobody", async () => {
  const page = await readFile("pages/join/index.html", "utf8"), csp = /Content-Security-Policy" content="([^"]+)"/.exec(page)![1]!, part = (tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(page)![1]!, script = part("script");
  for (const tag of ["style", "script"]) assert.ok(csp.includes(`${tag}-src 'sha256-${createHash("sha256").update(part(tag)).digest("base64")}'`), `${tag}: its mark in the page is old`);
  assert.equal(csp.replace(/'sha256-[^']+'/g, "own"), "default-src 'none'; style-src own; script-src own; base-uri 'none'; form-action 'none'"); assert.match(page, /name="referrer" content="no-referrer"/);
  assert.deepEqual(page.match(/https?:\/\/[^"]+/g), ["https://github.com/tomgrin10/paseo-slack#install"]);
  // The address is looked at and copied, and nothing of it is read or shown.
  assert.deepEqual(script.match(/location\.\w+/g), ["location.hash", "location.href", "location.reload"]); assert.equal(/innerHTML|atob|fetch|decode|append|storage/i.test(script), false);
  const takes = new RegExp(/\/(\^#.+\$)\/\.test/.exec(script)![1]!), whole = writeInvite({ url: "wss://relay.acme.example", relayKey: "k".repeat(87), door: "d".repeat(43), owner: { sign: "s".repeat(87), box: "b".repeat(87) }, app: FAKE_APP, team: FAKE_TEAM, name: "Acme Example", from: "Dana", word: "0".repeat(32) });
  assert.ok(whole.startsWith(JOIN_PAGE)); assert.ok(takes.test(new URL(whole).hash)); for (const bad of ["", "#", "#abc", `${new URL(whole).hash}<b>`]) assert.equal(takes.test(bad), false, bad);
});
test("joining with a link: Allow, the same code on both sides, and only then the key and the messages", async t => {
  const x = await rig(t), s = await x.computer(); await s.joiner.begin(await x.invite(), false);
  const a = await x.see(s.joiner, "the way to Slack", v => v.link), url = new URL(a.link!);
  assert.deepEqual([url.origin + url.pathname, url.searchParams.get("client_id"), url.searchParams.get("scope"), url.searchParams.get("team"), a.from, a.by, a.code], ["https://slack.com/openid/connect/authorize", CLIENT, "openid profile", FAKE_TEAM.id, "Dana", null, null]);
  assert.deepEqual([await x.asking(), await x.door.asking()], [[], []], "nobody is shown before Slack said who it is");
  await x.allow(a.link!); const v = await x.see(s.joiner, "the code", v => v.code), { it, mine } = await until1(x);
  assert.match(v.code!, /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/); assert.deepEqual([mine.code, mine.person, v.me, it.user, it.name], [v.code, "Sam Example", { user: SAM.user, name: "Sam Example" }, SAM.user, "Sam's laptop"]);
  assert.match(x.r.slack.posts.at(-1)!.text, /"Sams? ?'?s? ?laptop" asks to join as you\. Isn't it yours\?/); assert.equal(x.r.slack.posts.at(-1)!.channel, SAM.user);
  assert.deepEqual(x.slack.signIn.ended.length, 1, "the key that came with Slack's answer is ended");
  // Before the owner's yes: no key here, and nothing of theirs arrives.
  await x.r.post(x.r.message("too early", SAM)); assert.equal(await readFile(join(s.link.directory, "relay.json"), "utf8").then(f => f.includes(SECRET)), false); assert.equal(s.link.status().state, "waiting-for-ok");
  await x.door.approve(it.device, it.user, mine.code); await until("in", () => s.link.status().state === "connected" && s.joined() === 1);
  // Slack's stand-in signed with the real time; what is written after it counts.
  x.r.clock.now = Date.now() + 2_000; await x.r.post(x.r.message("hello", SAM)); await until("it came", () => s.got.length === 1); assert.deepEqual([s.got, s.secrets, await s.joiner.view(), s.link.info()!.dm], [["hello"], [true], null, SAM.dm]);
  assert.deepEqual([await x.asking(), (await x.door.list()).map(l => l.person)], [[], ["Sam Example"]]);
  // The relay had none of it: not the word, not the key, not Slack's answer, not the client secret.
  const all = x.r.sent.join() + JSON.stringify(x.r.got) + x.r.store.dump() + x.r.logs.join(), i = readInvite(await x.invite())!; for (const secret of [i.word, SECRET, CLIENT_SECRET]) assert.equal(all.includes(secret), false);
});
test("an agent brought the link: nothing goes out before the person presses", async t => {
  const x = await rig(t), s = await x.computer(), before = x.r.sent.length; await s.joiner.begin(await x.invite(), true);
  await s.joiner.next(); assert.deepEqual([(await s.joiner.view())!.step, (await s.joiner.view())!.link, s.link.info(), x.r.sent.length], ["press", null, null, before]);
  await s.joiner.press((await s.joiner.view())!.mark); await x.see(s.joiner, "the way to Slack", v => v.link);
});
test("a request without the link's word is dropped, and with an old link too; the new one works", async t => {
  const x = await rig(t), old = await x.invite(), i = readInvite(old)!, bad = await x.computer("Mallory"); await bad.joiner.begin(writeInvite({ ...i, word: "ab".repeat(16) }), false);
  assert.match((await x.see(bad.joiner, "no", v => v.wrong)).wrong!, /doesn't work any more/);
  await x.door.fresh(); assert.notEqual(await x.invite(), old); const late = await x.computer("Late"); await late.joiner.begin(old, false); assert.match((await x.see(late.joiner, "no", v => v.wrong)).wrong!, /doesn't work any more/);
  assert.deepEqual([await x.asking(), await x.door.asking()], [[], []]);
  const s = await x.computer(); await s.joiner.begin(await x.invite(), false); await x.see(s.joiner, "the way to Slack", v => v.link);
});

/** Somebody who writes the letters by hand. */
async function byHand(x: Awaited<ReturnType<typeof rig>>, link: RelayLink, keys: Keys) {
  const i = readInvite(await x.invite())!, device = await deviceId(publicKeys(keys)), notes: (ToJoiner | null)[] = [];
  const say = async (w: ToOwner, by = keys) => link.tell(await writeLetter({ side: "joiner", relayKey: i.relayKey, device }, by.sign, i.owner.box, w));
  const ask = async (word = i.word, o: Partial<Extract<ToOwner, { t: "ask" }>> = {}) => { const a = random(32), it = { id: random(16), keys: publicKeys(keys), name: "x", hash: await sha256(a), r: random(32), ...o }; await say({ t: "ask", ...it, proof: await proofOf(word, i.relayKey, it) }); return { ...it, a }; };
  return { i, device, notes, say, ask, read: async (l: unknown) => { notes.push(await readLetter<ToJoiner>({ side: "owner", relayKey: i.relayKey, device }, keys.box, l as never, () => i.owner.sign)); } };
}
async function mallory(x: Awaited<ReturnType<typeof rig>>) {
  let h!: Awaited<ReturnType<typeof byHand>>; const link = await x.r.computer("Mallory", undefined, undefined, undefined, undefined, { onNote: l => h.read(l) }), i = readInvite(await x.invite())!;
  await link.asInvited({ url: i.url, relayKey: i.relayKey, door: i.door, app: i.app, team: i.team, secret: "" }); h = await byHand(x, link, link.self()!.keys); await until("open", () => link.isOpen()); return { link, ...h };
}
test("the owner's part comes once per request, and only the number that was fixed before counts", async t => {
  const x = await rig(t), m = await mallory(x), one = await m.ask(); await until("b", () => m.notes.length === 1); const b = (m.notes[0] as any).b;
  await m.say({ t: "ask", ...(({ a: _a, ...it }) => it)(one), proof: await proofOf(m.i.word, m.i.relayKey, one) }); await until("again", () => m.notes.length === 2); assert.equal((m.notes[1] as any).b, b, "never a second one");
  await m.say({ t: "open", id: one.id, a: random(32) }); await m.say({ t: "again", id: one.id }); await m.say({ t: "open", id: one.id, a: one.a }, await makeKeys()); const two = await m.ask(); await until("the next", () => m.notes.length === 3);
  assert.deepEqual(m.notes.map(n => n?.t), ["answer", "answer", "answer"], "no way to Slack without the fixed part, and none for another's signature"); assert.notEqual((m.notes[2] as any).b, b);
  await m.say({ t: "open", id: two.id, a: two.a }); await until("the way", () => m.notes.at(-1)?.t === "go");
});
test("a relay that sends somebody on to Slack with its own keys gets nothing: without the link's word it is no request", async t => {
  const x = await rig(t), s = await x.computer(); await s.joiner.begin(await x.invite(), false); const a = await x.see(s.joiner, "the way", v => v.link), keys = await makeKeys(), i = readInvite(await x.invite())!;
  // Slack's real answer about Sam, with the number of the relay's keys, handed over for Sam's way back.
  const number = await numberOf({ app: i.app, team: i.team, relayKey: i.relayKey, owner: i.owner }, publicKeys(keys), random(32)); await x.allow(a.link!, SAM, { nonce: number });
  assert.match((await x.see(s.joiner, "it says so", v => v.wrong)).wrong!, /didn't say who you are/); assert.deepEqual([await x.asking(), await x.door.asking()], [[], []]);
});
test("somebody else's account on Sam's computer: their Allow needs Sam's own way to Slack, which only the two know", async t => {
  const x = await rig(t), s = await x.computer(); await s.joiner.begin(await x.invite(), false); const a = await x.see(s.joiner, "the way", v => v.link), i = readInvite(await x.invite())!;
  // Whoever knows Sam's public keys, as the relay does, can't make the number without `r`.
  const guess = await numberOf({ app: i.app, team: i.team, relayKey: i.relayKey, owner: i.owner }, publicKeys(s.link.self()!.keys), "00".repeat(32)); assert.notEqual(guess, new URL(a.link!).searchParams.get("nonce")); assert.equal(x.r.store.dump().includes(new URL(a.link!).searchParams.get("nonce")!), false);
  await x.allow(a.link!, DANA, { nonce: guess }); assert.ok((await x.see(s.joiner, "no", v => v.wrong)).wrong); assert.equal((await x.asking()).length, 0);
  await s.joiner.over(); const again = await x.see(s.joiner, "a new way", v => v.link); assert.notEqual(new URL(again.link!).searchParams.get("nonce"), new URL(a.link!).searchParams.get("nonce")); await x.allow(again.link!); await x.see(s.joiner, "the code", v => v.code);
});
test("only computers the owner let in here get the key: one the relay names itself doesn't, and a changed key goes to the others by itself", async t => {
  const x = await rig(t), s = await x.computer(); await s.joiner.begin(await x.invite(), false); await x.allow((await x.see(s.joiner, "the way", v => v.link)).link!); await x.see(s.joiner, "the code", v => v.code);
  const { it, mine } = await until1(x); await assert.rejects(x.door.approve(it.device, DANA.user, mine.code), /another account/); await x.door.approve(it.device, it.user, mine.code); await until("in", () => s.joined() === 1);
  // By code, as ever: the relay lets it in, and no sealed key goes there.
  const m = await mallory(x), store = x.r.store; await store.write({ [`joining:${m.device}`]: { ...await store.get<object>(`joining:${m.device}`), claimed: DANA.user, seen: { [DANA.user]: DANA.dm } } });
  await x.door.approve(m.device, DANA.user); assert.deepEqual(m.notes, []);
  const link = await x.invite(), next = "9".repeat(32); await x.owner.changeKey(next); await x.door.newKey(); await until("the new key", () => s.secrets.length === 2); assert.deepEqual([s.secrets, s.link.isKey(next), m.notes], [[true, false], true, []]); assert.notEqual(await x.invite(), link);
  // An older letter of the owner's, brought again: the key stays.
  const me = s.link.self()!, own = x.owner.self()!, i = readInvite(await x.invite())!, old = (n: number, by = own.keys) => writeLetter({ side: "owner", relayKey: i.relayKey, device: me.device }, by.sign, publicKeys(me.keys).box, { t: "in", n, app: i.app, team: i.team, user: SAM.user, secret: SECRET });
  await s.joiner.got(await old(1)); await s.joiner.got(await old(99, await makeKeys())); assert.equal(s.link.isKey(next), true);
  await x.door.remove(it.device); await until("out", () => s.link.status().state === "removed"); assert.equal((await x.door.list()).length, 0);
});
test("the owner's computer is off: it says so, goes on by itself, and a yes reaches somebody who was away", async t => {
  const x = await rig(t), url = await x.invite(); await x.owner.stop(); const s = await x.computer(); await s.joiner.begin(url, false); await x.see(s.joiner, "off", v => v.step === "away");
  await x.owner.start(); await until("back", () => x.owner.status().state === "connected"); x.r.clock.now += 5_000; const a = await x.see(s.joiner, "the way", v => v.link);
  await x.allow(a.link!); await x.see(s.joiner, "the code", v => v.code); const { it, mine } = await until1(x); await s.link.stop(); await x.door.approve(it.device, it.user, mine.code); assert.equal(s.joined(), 0); await s.link.start(); await until("in", () => s.joined() === 1);
});
test("whose account signed in as the one who runs it: only the owner's own at the owner's, and only with the number of the owner's keys at the other one's", async t => {
  const x = await rig(t); await x.allow(await x.door.sayWho(), DANA, { name: "Mallory" }); await until("Slack was asked", () => x.slack.signIn.ended.length === 1); await x.invite(); assert.equal(await x.door.who(), null, "looked at after the answer was read");
  await x.allow(await x.door.sayWho(), OWNER, { name: "Dana Example" }); await until("known", async () => await x.door.who() === "Dana Example");
  const s = await x.computer(); await s.joiner.begin(await x.invite(), false); const v = await x.see(s.joiner, "the way", v => v.link); assert.deepEqual([v.by, v.from], [{ user: OWNER.user, name: "Dana Example" }, "Dana Example"]);
  // The owner's computer says the name of somebody whose answer from Slack was for something else.
  const o = await letters(x, s), go = JSON.parse(await readFile(join(s.link.directory, "invite.json"), "utf8")).asking.go; await o.say({ t: "go", id: o.id, ...go, by: signedAnswer({ user: DANA.user, name: "Dana", nonce: "0".repeat(64) }) }); assert.equal((await s.joiner.view())!.by, null);
});
/** What a changed program on the owner's side could write to a computer that joins. */
async function letters(x: Awaited<ReturnType<typeof rig>>, s: { link: RelayLink; joiner: Joiner }) {
  const me = s.link.self()!, own = x.owner.self()!, i = readInvite(await x.invite())!, { id } = JSON.parse(await readFile(join(s.link.directory, "invite.json"), "utf8")).asking as { id: string };
  return { i, id, me, say: async (w: ToJoiner) => s.joiner.got(await writeLetter({ side: "owner", relayKey: i.relayKey, device: me.device }, own.keys.sign, publicKeys(me.keys).box, w)) };
}
test("Slack's answer counts for the computer that joins only with its own number: another sign-in of the same person doesn't", async t => {
  const x = await rig(t), s = await x.computer(); await s.joiner.begin(await x.invite(), false); const a = await x.see(s.joiner, "the way", v => v.link), o = await letters(x, s);
  await o.say({ t: "signed", id: o.id, token: signedAnswer({ user: SAM.user, name: "Sam Example", nonce: await numberOf({ app: o.i.app, team: o.i.team, relayKey: o.i.relayKey, owner: o.i.owner }, publicKeys(await makeKeys()), random(32)) }) });
  const v = (await s.joiner.view())!; assert.match(v.wrong!, /doesn't fit this computer/); assert.deepEqual([v.me, v.code, s.link.info()!.user], [null, null, null]);
  await s.joiner.over(); await x.allow((await x.see(s.joiner, "a new way", v => v.link)).link!); await x.see(s.joiner, "the code", v => v.code); assert.ok(a.link);
});
test("the key is taken only for the account that Slack named here", async t => {
  const x = await rig(t), s = await x.computer(); await s.joiner.begin(await x.invite(), false); await x.allow((await x.see(s.joiner, "the way", v => v.link)).link!); await x.see(s.joiner, "the code", v => v.code); const o = await letters(x, s), key = "9".repeat(32), w = { t: "in" as const, n: 50, app: o.i.app, team: o.i.team, secret: key };
  await o.say({ ...w, user: DANA.user }); assert.deepEqual([s.link.isKey(key), s.link.noSecretYet()], [false, true]); await o.say({ ...w, user: SAM.user }); assert.equal(s.link.isKey(key), true);
});
test("a letter counts only from the computer whose keys are in it, and messages wait at the relay until the key is here", async t => {
  const x = await rig(t), m = await mallory(x), keys = await makeKeys(), a = random(32), it = { id: random(16), keys: publicKeys(keys), name: "x", hash: await sha256(a), r: random(32) };
  await m.say({ t: "ask", ...it, proof: await proofOf(m.i.word, m.i.relayKey, it) }, keys); await m.ask("ab".repeat(16)); await until("the next one is answered", () => m.notes.length > 0); assert.deepEqual(m.notes.map(n => n?.t), ["no"], "only the second, for its wrong word");
  // The relay sends a message to somebody who has no key to check it with.
  const s = await x.computer(); await s.joiner.begin(await x.invite(), false); await x.see(s.joiner, "the way", v => v.link); const l = s.link as any, sent: any[] = [], send = l.send.bind(l); l.send = (w: any) => { sent.push(w); return send(w); };
  await l.item({ t: "item", n: 1, sealed: { eph: "x", iv: "x", box: "x" } }, () => undefined); assert.deepEqual([sent.filter(w => w.t === "have"), s.got, s.link.status().thrownAway], [[], [], 0], "neither taken nor thrown away");
});
test("one place can't use up the requests for everybody, the owner hears when many ask, and a new link begins anew", async t => {
  const x = await rig(t), i = readInvite(await x.invite())!, ask = async (from: string) => { const keys = await makeKeys(), a = random(32), it = { id: random(16), keys: publicKeys(keys), name: "x", hash: await sha256(a), r: random(32) }, device = await deviceId(it.keys); await x.door.told(device, await writeLetter({ side: "joiner", relayKey: i.relayKey, device }, keys.sign, i.owner.box, { t: "ask", ...it, proof: await proofOf(i.word, i.relayKey, it) }), from).catch(() => undefined); return JSON.parse(await readFile(join(x.owner.directory, "door.json"), "utf8")).asks.some((k: any) => k.device === device); };
  for (let n = 0; n < 20; n++) assert.equal(await ask("one"), true); assert.equal(x.door.crowded(), false); assert.deepEqual([await ask("one"), x.door.crowded(), await ask("another")], [false, true, true]);
  await x.door.fresh(); assert.equal(x.door.crowded(), false); const s = await x.computer(); await s.joiner.begin(await x.invite(), false); await x.see(s.joiner, "the way", v => v.link);
});
test("Slack's answer counts only when it is Slack's, for this app, this workspace, now, and with the right number", async t => {
  const slack = await fakeSlack(); t.after(() => slack.close()); const now = Date.now(), s = Math.floor(now / 1000), read = (token: string, o = {}) => readSigned(token, { client: CLIENT, team: FAKE_TEAM.id, number: "n", base: slack.base, now, ...o }), good = signedAnswer({ user: SAM.user, nonce: "n" });
  assert.deepEqual({ ...await read(good), at: 0 }, { user: SAM.user, name: "Sam Example", number: "n", at: 0 });
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey, [h, b, sig] = good.split(".") as [string, string, string], part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  for (const [why, token] of Object.entries({ key: signedAnswer({ user: SAM.user, nonce: "n" }, other), none: `${part({ alg: "none" })}.${b}.`, hmac: `${part({ alg: "HS256", kid: "fake" })}.${b}.${sig}`, body: `${h}.${part({ ...JSON.parse(Buffer.from(b, "base64url").toString()), sub: DANA.user })}.${sig}`, app: signedAnswer({ user: SAM.user, nonce: "n", aud: "9.9" }), team: signedAnswer({ user: SAM.user, nonce: "n", "https://slack.com/team_id": "T0OTHER001" }), issuer: signedAnswer({ user: SAM.user, nonce: "n", iss: "https://slack.example" }), over: signedAnswer({ user: SAM.user, nonce: "n", exp: s - 1 }), old: signedAnswer({ user: SAM.user, nonce: "n", iat: s - 3600, exp: s + 3600 }), ahead: signedAnswer({ user: SAM.user, nonce: "n", iat: s + 600 }), number: signedAnswer({ user: SAM.user, nonce: "m" }), junk: "a.b.c" })) assert.equal(await read(token), null, why);
});
