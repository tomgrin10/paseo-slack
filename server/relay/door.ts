import { rm } from "node:fs/promises";
import { join } from "node:path";
import { readJson, writeFileAtomic } from "../files-atomic.ts";
import { backState, deviceId, random, sameText, sha256, type Back, type Keys, type PublicKeys, type Sealed } from "../../shared/relay/protocol.ts";
import { tame, codeOf, isAsked, nameOf, numberOf, ownerNumber, plain, readLetter, writeInvite, writeLetter, type Team, type ToJoiner, type ToOwner } from "../../shared/relay/invite.ts";
import { readSigned, signInLink, tradeSignIn } from "./signed.ts";
import type { RelayLink } from "./link.ts";
import { SlackError } from "../slack-api.ts";

/**
 * Inviting with a link, on the owner's computer (docs/relay.md, "A link instead of the line"). It asks Slack itself who somebody
 * is, and keeps its own list of the computers it let in: the signing secret is sealed for those, never for one that only the
 * relay names.
 */
type State = { state: string; until: number };
type Asks = { id: string; device: string; keys: PublicKeys; name: string; hash: string; r: string; b: string; at: number; a?: string; states: State[]; /** As Slack signed it. */ user?: string; person?: string; /** Slack's answer, until the computer has it. */ token?: string; /** The relay knows it too, and the person was told in Slack. */ told?: true };
type In = { device: string; keys: PublicKeys; name: string; user: string; person: string; at: number; /** Of the signing secret it was sent, so another one is noticed. */ has: string };
/** One message to the owner for everybody who asks. It is changed when something happens, so asking again brings no new one for a day. `ts`: it is there. `now`: what it says. `over`: what came of it. */
type Said = { key: string; device: string; user: string; person: string; name: string; at: number; ts?: string; now?: What; over?: "in" | "no" };
type What = "asks" | "in" | "no" | "over";
type File = { version: 1; word: string; /** Of the letters with the secret: a number is never used twice. */ n: number; /** Of the signing secret the links are for. */ key?: string; /** The owner's name, as they wrote it for the links. */ from?: string; /** An agent wrote it: the owner is still asked. */ told?: true; /** What the owner heard in Slack about who asks. */ said?: Said[]; /** Slack's signed answer about the owner. */ by?: { token: string; name: string }; me?: State; asks: Asks[]; list: In[]; /** Who asked, and when, for the last day. */ lately: { user: string; at: number }[] };
export type Asking = { device: string; code: string; person: string; /** How often as this account in the last day, with this one. */ times: number; /** Somebody in with the same name and another account. */ twin: boolean; /** Their computer that goes when this one is let in, from the own list. */ replaces: { name: string; since: number } | null; /** The owner said yes to it, and that broke off on the way: the key may be there already. */ hasKey: boolean };
export type DoorOptions = { directory: string; link: RelayLink; client: () => Promise<{ app: string; id: string; secret: string } | null>; /** Tells the owner in their own chat, or changes that message (`ts`). Null: it didn't get there. */ tell?: (m: { key: string; ts: string | null; text: string; open: boolean }) => Promise<string | null>; base?: string; now?: () => number; log?: (line: string) => void };
const GO_MS = 10 * 60_000, KEEP_MS = 24 * 60 * 60_000, FEW_MS = 10 * 60_000, FEW = 100, /** From one place: a whole office may be behind one. */ FEW_HERE = 20, MAX_ASKS = FEW, LETTER = 12_000;
const LOOK = "Look again: this computer came with a link, and it is let in only with the code you see beside it.";

export class Door {
  private readonly o: DoorOptions; private readonly path: string; private readonly now: () => number;
  private file: File | null | undefined; private line: Promise<unknown> = Promise.resolve(); private times: { at: number; from: string | null }[] = []; private full: number | null = null;
  constructor(o: DoorOptions) { this.o = o; this.now = o.now ?? Date.now; this.path = join(o.directory, "door.json"); }
  private async read(): Promise<File | null> { return this.file === undefined ? this.file = await readJson<File>(this.path) : this.file; }
  private async save(f: File): Promise<void> { await writeFileAtomic(this.path, JSON.stringify(f)); this.file = f; }
  private async mine(): Promise<File> { return await this.read() ?? { version: 1, word: random(16), n: 0, asks: [], list: [], lately: [] }; }
  private one<T>(fn: () => Promise<T>): Promise<T> { const run = this.line.then(fn, fn); this.line = run.catch(() => undefined); return run; }
  async forget(): Promise<void> { await this.line.catch(() => undefined); await rm(this.path, { force: true }); this.file = null; }
  private self(): { device: string; keys: Keys } { return this.o.link.self()!; }
  private team(): Team { const l = this.o.link.lineOf()!, { keys } = this.self(); return { app: l.app, team: l.team, relayKey: l.relayKey, owner: { sign: `${keys.sign.x}.${keys.sign.y}`, box: `${keys.box.x}.${keys.box.y}` } }; }
  private back(): string { return `https://${new URL(this.o.link.lineOf()!.url).host}/back`; }

  /** Whether a link can be made: Slack gave this computer what it needs to ask who somebody is. */
  async can(): Promise<boolean> { return !!await this.o.client() && !!this.o.link.lineForTeam(); }
  /** What to send. It holds no key; with it somebody can ask to join. */
  invite(guess: string): Promise<string | null> { return this.one(async () => {
    const from = (await this.from(guess))?.name;
    if (!from || !await this.can()) return null;
    const f = await this.keyed(await this.mine()), l = this.o.link.lineOf()!;
    return writeInvite({ url: l.url, relayKey: l.relayKey, door: l.door, owner: this.team().owner, app: l.app, team: l.team, name: l.name ?? l.team, from, word: f.word });
  }); }
  /** Whose name the links have. `sure`: the owner wrote it, or Slack said it. Null: they have to be asked first. */
  async from(guess: string): Promise<{ name: string; sure: boolean } | null> {
    const f = await this.read(), said = nameOf(f?.from), name = said || nameOf(f?.by?.name) || nameOf(guess);
    return name ? { name, sure: said ? !f!.told : !!nameOf(f?.by?.name) } : null;
  }
  /** `told`: an agent says so. */
  called(name: string, told = false): Promise<void> { return this.one(async () => {
    const from = nameOf(name);
    if (!from) throw new Error("Write your name first, as your team knows you.");
    const { told: _was, ...f } = await this.mine();
    if (told && !_was && nameOf(f.from) === from) return;
    await this.save({ ...f, from, ...(told ? { told: true as const } : {}) });
  }); }
  /** The links that are out there are worth nothing from now on. Whoever was asking has to ask with the new one. */
  fresh(): Promise<void> { return this.one(() => this.renew(f => f)); }
  /** A new word. Requests that Slack has said nothing about yet began with the old one: they end, and hear it. */
  private async renew(part: (f: File) => File): Promise<void> {
    const f = await this.read(); if (!f) return;
    const over = f.asks.filter(a => !a.user);
    this.times = []; this.full = null;
    await this.save(part({ ...f, word: random(16), asks: f.asks.filter(a => a.user) }));
    for (const a of over) await this.say(a, { t: "no", id: a.id, why: "dead" }).catch(() => undefined);
  }
  /** So many ask with the present link that others may not get through. */
  crowded(): boolean { return this.full !== null && this.now() - this.full < FEW_MS; }

  /** A letter from a computer that wants to join. `from`: the place it asks from, as the relay tells them apart. */
  told(device: string, letter: Sealed, from: string | null = null): Promise<void> { return this.one(async () => {
    const l = this.o.link.lineOf(), client = await this.o.client(), f = await this.read();
    if (!l || !client || !f || JSON.stringify(letter ?? null).length > LETTER) return;
    const w = await readLetter<ToOwner>({ side: "joiner", relayKey: l.relayKey, device }, this.self().keys.box, letter, x => x.t === "ask" ? String(x.keys?.sign) : f.asks.find(a => a.device === device && a.id === x.id)?.keys.sign ?? null);
    if (!w) return;
    const now = this.now(), k = f.asks.find(a => a.device === device && a.id === w.id), put = async (next: Asks) => { const all = (await this.read())!; await this.save({ ...all, asks: [...all.asks.filter(a => a.device !== device), next] }); };
    if (w.t === "ask") {
      if (k) return this.say(k, { t: "answer", id: k.id, b: k.b });
      if (![w.id, w.name, w.hash, w.r, w.proof, w.keys?.box].every(x => typeof x === "string" && x.length <= 200) || !/^[0-9a-f]{32}$/.test(w.id) || !/^[0-9a-f]{64}$/.test(w.hash) || !/^[0-9a-f]{64}$/.test(w.r) || await deviceId(w.keys) !== device) return;
      // Whoever has no right link hears only that.
      if (!await isAsked(f.word, l.relayKey, w)) return this.say({ device, keys: w.keys }, { t: "no", id: w.id, why: "dead" });
      this.times = this.times.filter(x => now - x.at < FEW_MS);
      if (this.times.length >= FEW || from !== null && this.times.filter(x => x.from === from).length >= FEW_HERE) { this.full = now; return; }
      this.times.push({ at: now, from });
      const next: Asks = { id: w.id, device, keys: { sign: w.keys.sign, box: w.keys.box }, name: plain(w.name) || "A computer", hash: w.hash, r: w.r, b: random(32), at: now, states: [] };
      const others = f.asks.filter(a => a.device !== device && now - a.at < KEEP_MS), out = others.filter(a => !a.user).slice(0, Math.max(0, others.length - MAX_ASKS + 1));
      await this.save({ ...f, asks: [...others.filter(a => !out.includes(a)), next] });
      return this.say(next, { t: "answer", id: next.id, b: next.b });
    }
    if (!k || k.user) return;
    // Its part was fixed before it knew this one's.
    if (w.t === "open" && !k.a && (typeof w.a !== "string" || await sha256(w.a) !== k.hash)) return;
    if (w.t === "again" && !k.a) return;
    const last = k.states.at(-1), state = last && last.until - now > GO_MS / 2 ? last : { state: await backState(l.url.split("/").at(-1)!, random(16)), until: now + GO_MS };
    const next: Asks = { ...k, a: k.a ?? (w as { a: string }).a, states: [...k.states.filter(s => s.until > now && s.state !== state.state), state].slice(-3) };
    await put(next); const came = await this.o.link.expect(state.state);
    await this.say(next, { t: "go", id: k.id, state: state.state, until: state.until, client: client.id, ...(f.by ? { by: f.by.token } : {}) });
    if (came.code || came.error) void this.came(state.state, came);
  }); }
  private async say(to: { device: string; keys: PublicKeys }, words: ToJoiner): Promise<void> {
    await this.o.link.note(to.device, await writeLetter({ side: "owner", relayKey: this.team().relayKey, device: to.device }, this.self().keys.sign, to.keys.box, words));
  }

  /** Whether somebody came back to a way that was opened here. What they are worth, only Slack says. */
  async waits(state: string): Promise<boolean> { const f = await this.read(), all = [...f?.asks.flatMap(a => a.states) ?? [], ...(f?.me ? [f.me] : [])]; return all.some(s => sameText(s.state, state)); }
  came(state: string, b: Back): Promise<void> { return this.one(async () => {
    const f = await this.read(), client = await this.o.client(), now = this.now(), own = !!f?.me && sameText(f.me.state, state), k = f?.asks.find(a => a.states.some(s => sameText(s.state, state)));
    if (!f || !client || !own && !k) return;
    if (own) { const { me: _over, ...rest } = f; await this.save(rest); } else await this.save({ ...f, asks: f.asks.map(a => a === k ? { ...a, states: a.states.filter(s => !sameText(s.state, state)) } : a) });
    const no = async (why: string) => { if (k && !k.user) await this.say(k, { t: "no", id: k.id, why }); };
    if (!b.code) return no(b.error === "access_denied" ? "denied" : "blocked");
    const token = await tradeSignIn({ base: this.o.base, client: client.id, clientSecret: client.secret, code: b.code, back: this.back() }), t = this.team();
    const s = token && await readSigned(token, { client: client.id, team: t.team, base: this.o.base, now }).catch(() => null);
    if (!s) return no("failed");
    // The number says whose answer it is, never the way it came: the relay could hand over somebody else's.
    if (sameText(s.number, await ownerNumber(t))) { if (s.user === this.o.link.info()?.user) await this.save({ ...(await this.read())!, by: { token: token!, name: s.name } }); return; }
    for (const a of (await this.read())!.asks) if (a.a && !a.user && sameText(s.number, await numberOf(t, a.keys, a.r))) {
      const all = (await this.read())!, next: Asks = { ...a, user: s.user, person: s.name, token: token!, states: [] };
      await this.save({ ...all, asks: all.asks.map(x => x.id === a.id ? next : x), lately: [...all.lately.filter(x => now - x.at < KEEP_MS), { user: s.user, at: now }].slice(-200) });
      await this.vouch(next);
      return;
    }
    await no("failed");
  }); }
  /** The computer gets Slack's answer, the person hears of it in Slack, and the relay puts it on the owner's page. */
  private async vouch(a: Asks): Promise<void> {
    const f = (await this.read())!, who = nameOf(f.from) || nameOf(f.by?.name);
    if (a.token) await this.say(a, { t: "signed", id: a.id, token: a.token });
    await this.o.link.vouch(a.device, a.user!, `The computer "${tame(a.name) || "without a name"}" asks to join as you. Isn't it yours? Then tell ${who ? `${who}, ` : ""}the admin of this app.`);
    await this.save({ ...f, asks: f.asks.map(x => x.id === a.id ? { ...x, told: true as const, token: undefined } : x) });
    this.tellOwner();
  }
  private telling: Promise<void> = Promise.resolve();
  /** The owner's own message about everybody who asks, as things are now. What doesn't get there goes out with the next connection. */
  private tellOwner(): void { this.telling = this.telling.then(() => this.tellNow()).catch(error => { this.o.log?.(`the owner didn't hear who asks: ${error instanceof SlackError ? error.code : (error as Error)?.name}`); }); }
  /** What is on its way there now. */
  settled(): Promise<void> { return this.telling; }
  private async tellNow(): Promise<void> {
    if (!this.o.tell) return;
    const todo = await this.one(async () => {
      const f = await this.read(); if (!f) return [];
      const now = this.now(), asks = f.asks.filter(a => a.user && a.told), said = (f.said ?? []).filter(s => asks.some(a => a.user === s.user) || now - s.at < KEEP_MS);
      for (const a of asks) {
        const i = said.findIndex(s => s.user === a.user), was = said[i], about = { device: a.device, user: a.user!, person: a.person!, name: a.name };
        if (!was || was.now && was.now !== "asks" && now - was.at >= KEEP_MS) { if (was) said.splice(i, 1); said.push({ ...about, key: `asks:${random(8)}`, at: now }); }
        else said[i] = { ...was, ...about, over: undefined };
      }
      if (JSON.stringify(said) !== JSON.stringify(f.said ?? [])) await this.save({ ...f, said });
      return said.map(s => ({ s, what: (asks.some(a => a.user === s.user) ? "asks" : s.over ?? "over") as What })).filter(x => x.s.now !== x.what);
    });
    for (const { s, what } of todo) {
      // Whoever asks chose both names: in quotes, and never long enough to say something of its own.
      const person = tame(s.person), name = tame(s.name), who = `${person ? `"${person}"` : "Somebody"} ${what === "asks" ? "wants" : "asked"} to join${name ? `, from the computer "${name}"` : ""}.`;
      // Never said while they waited, and over: nothing to say any more.
      if (!s.ts && what !== "asks") continue;
      const ts = await this.o.tell({ key: s.key, ts: s.ts ?? null, open: what === "asks", text: `${who} ${{ asks: "Compare the code with them in person or by phone. Let them in only if it's the same.", in: "You let them in.", no: "You said no.", over: "That is over: they have to ask again." }[what]}` });
      if (ts) await this.one(async () => { const f = await this.read(); if (f) await this.save({ ...f, said: f.said?.map(x => x.key === s.key ? { ...x, ts, now: what } : x) }); });
    }
  }
  /** What the owner said to whoever asked from there. */
  private over(f: File, device: string, over: "in" | "no"): File { return f.said ? { ...f, said: f.said.map(s => s.device === device && !s.over ? { ...s, over } : s) } : f; }

  /** What is shown beside somebody who asks. */
  async asking(): Promise<Asking[]> {
    const f = await this.read(); if (!f || !this.o.link.lineOf()) return [];
    const t = this.team();
    const was = (a: Asks) => f.list.find(x => x.user === a.user && x.device !== a.device);
    return Promise.all(f.asks.filter(a => a.user).map(async a => ({ hasKey: f.list.some(x => x.device === a.device), replaces: was(a) ? { name: was(a)!.name, since: was(a)!.at } : null, device: a.device, person: a.person!, code: await codeOf(t, a.keys, a.a!, a.b), times: f.lately.filter(x => x.user === a.user && this.now() - x.at < KEEP_MS).length, twin: f.list.some(x => x.user !== a.user && x.person.toLowerCase() === a.person!.toLowerCase()) })));
  }
  /** Who the owner let in, by the own list. The relay may leave somebody out, who gets every new key all the same. */
  async list(): Promise<{ device: string; name: string; user: string; person: string }[]> { return (await this.read())?.list.map(({ device, name, user, person }) => ({ device, name, user, person })) ?? []; }
  /**
   * The owner said the code is the same: `code` is the one they saw. A computer that came with a link is let in only with that, since the relay
   * can name it before Slack said who it is. Written down here first; then the secret goes to it, then the relay lets it in.
   */
  approve(device: string, user: string, code: string | null = null): Promise<void> { return this.one(async () => {
    const f = await this.read(), a = f?.asks.find(x => x.device === device);
    if (!a && code !== null) throw new Error("This request is over. Look again.");
    if (f && a) {
      if (!a.user || code === null || !sameText(code, await codeOf(this.team(), a.keys, a.a!, a.b))) throw new Error(LOOK);
      if (a.user !== user) throw new Error("That is another account than the one that asked. Look again.");
      await this.save({ ...f, list: [...f.list.filter(x => x.device !== device), { device, keys: a.keys, name: a.name, user, person: a.person!, at: this.now(), has: "" }] });
      await this.deliver(device);
    }
    await this.o.link.approve(device, user);
    // Only now the computer they had before goes: if this breaks off, that one is still in and gets every new key.
    if (a) { const now = this.over((await this.read())!, device, "in"); await this.save({ ...now, asks: now.asks.filter(x => x.device !== device), list: now.list.filter(x => x.device === device || x.user !== user) }); this.tellOwner(); }
  }); }
  /** Not let in, or put out. `out`: they were in, so the links that are out there end too, whichever way they came. */
  async remove(device: string, out = false): Promise<void> {
    const f = await this.read(), a = f?.asks.find(x => x.device === device);
    if (a) await this.say(a, { t: "no", id: a.id, why: "refused" }).catch(() => undefined);
    await this.one(async () => {
      const f = await this.read(); if (!f) return;
      const part = (f: File): File => ({ ...this.over(f, device, "no"), asks: f.asks.filter(x => x.device !== device), list: f.list.filter(x => x.device !== device) });
      if (out || f.list.some(x => x.device === device)) await this.renew(part); else await this.save(part(f));
    });
    this.tellOwner();
    await this.o.link.remove(device);
  }
  /** The app has another signing secret: everybody on the own list gets it, sealed for them, and the links from before end. */
  newKey(): Promise<void> { return this.one(() => this.deliver()).finally(() => this.tellOwner()); }
  /** Another secret than the links were made for, also when Paseo stopped right after it was changed. */
  private async keyed(f: File): Promise<File> {
    const key = await sha256(this.o.link.lineOf()!.secret);
    if (f.key === key) return f;
    const next: File = { ...f, key, ...(f.key ? { word: random(16), asks: [] } : {}) };
    await this.save(next); return next;
  }
  /** Connected: whatever Paseo's stop left undone. */
  ready(): Promise<void> { return this.one(async () => {
    if (!await this.read()) return;
    await this.deliver();
    const f = (await this.read())!;
    for (const a of f.asks) if (a.user && !a.told) await this.vouch(a);
    this.tellOwner();
    for (const s of [...f.asks.flatMap(a => a.states), ...(f.me ? [f.me] : [])]) if (s.until > this.now()) { const b = await this.o.link.expect(s.state); if (b.code || b.error) void this.came(s.state, b); }
  }); }
  /** One that can't be reached doesn't stop the others: it is tried again with the next connection. `must`: this one has to get it now. */
  private async deliver(must?: string): Promise<void> {
    const was = await this.read(); if (!was || !this.o.link.lineOf()) return;
    const { key, list } = await this.keyed(was);
    for (const x of list) if (x.has !== key) {
      const f = (await this.read())!, l = this.o.link.lineOf()!, n = f.n + 1;
      // Counted first: a number is never used twice.
      await this.save({ ...f, n });
      try { await this.say(x, { t: "in", n, app: l.app, team: l.team, user: x.user, secret: l.secret }); } catch (error) {
        if (x.device === must) throw error;
        this.o.log?.(`a computer didn't get the new key: ${error instanceof SlackError ? error.code : (error as Error)?.name}`); continue;
      }
      const now = (await this.read())!; await this.save({ ...now, list: now.list.map(y => y.device === x.device ? { ...y, has: key! } : y) });
    }
  }
  /** Slack signs whose app it is, so that whoever gets a link can see it. */
  sayWho(): Promise<string> { return this.one(async () => {
    const client = await this.o.client(), f = await this.mine(), l = this.o.link.lineOf();
    if (!client || !l) throw new Error("There is no app from here.");
    const me = { state: await backState(l.url.split("/").at(-1)!), until: this.now() + GO_MS };
    await this.save({ ...f, me }); await this.o.link.expect(me.state);
    return signInLink({ client: client.id, team: l.team, state: me.state, number: await ownerNumber(this.team()), back: this.back() });
  }); }
  async who(): Promise<string | null> { return (await this.read())?.by?.name ?? null; }
}
