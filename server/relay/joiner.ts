import { rm } from "node:fs/promises";
import { join } from "node:path";
import { readJson, writeFileAtomic } from "../files-atomic.ts";
import { SlackError } from "../slack-api.ts";
import { random, sameText, sha256, type PublicKeys, type Sealed } from "../../shared/relay/protocol.ts";
import { codeOf, nameOf, numberOf, ownerNumber, proofOf, readInvite, readLetter, writeInvite, writeLetter, type Invite, type Team, type ToJoiner, type ToOwner, tame } from "../../shared/relay/invite.ts";
import { readSigned, signInLink } from "./signed.ts";
import type { RelayLink } from "./link.ts";

/**
 * Joining with a link, on the computer that joins (docs/relay.md, "A link instead of the line"). Nothing leaves this computer
 * before a person here pressed Join, and nothing from Slack reaches an agent before the owner let it in: until then there is
 * no signing secret here. What the relay says counts for nothing; the letters are the owner's, by the keys in the link.
 */
type Asking = { id: string; a: string; r: string; b?: string; go?: { state: string; until: number; client: string }; /** The account that signed in to the app with the owner's keys, as Slack signed it. Whoever it is chose the name. */ by?: { user: string; name: string }; wrong?: string; /** Who pressed Allow, as Slack signed it. */ me?: { user: string; name: string } };
type File = { version: 1; invite: Omit<Invite, "word"> & { /** Gone once this computer is in. */ word: string | null }; /** Whose account signed in as the one who runs it, as Slack signed it: known since this computer was let in. */ by?: { user: string; name: string }; /** Somebody has to press first: an agent brought the link. */ waits: boolean; keys: PublicKeys | null; asking: Asking | null; /** The number of the last secret from the owner: never an older one again. */ n: number };
export type Joining = {
  /** press: waits for the person. asking: the owner's computer is asked. away: it is off. allow: `link` goes to Slack. checking: they were there. code: to be compared. */
  step: "press" | "asking" | "away" | "allow" | "code"; from: string; team: string; /** Of this link: the press says which one the person saw. */ mark: string; by: { user: string; name: string } | null; link: string | null; wrong: string | null; /** It can be tried again with the same link. */ again: boolean; me: { user: string; name: string } | null; code: string | null;
};
export type JoinerOptions = { directory: string; link: RelayLink; base?: string; now?: () => number; log?: (line: string) => void; /** The signing secret is here, for the first time or a new one. */ onSecret?: (first: boolean) => void };
/** Asked again when no answer came, and a way to Slack is made anew before it ends. */
const TAKEN = "The user has another link there already. They press Start over in Settings, Slack, before a new one counts.";
const markOf = async (i: Invite): Promise<string> => (await sha256(writeInvite(i))).slice(0, 32);
const AGAIN_MS = 4_000, SOON_MS = 90_000;

export class Joiner {
  private readonly o: JoinerOptions; private readonly path: string; private readonly now: () => number;
  private file: File | null | undefined; private sent = { what: "", at: 0 }; private away = false; private line: Promise<unknown> = Promise.resolve();
  constructor(o: JoinerOptions) { this.o = o; this.now = o.now ?? Date.now; this.path = join(o.directory, "invite.json"); }
  private async read(): Promise<File | null> {
    if (this.file !== undefined) return this.file;
    const f = await readJson<File>(this.path);
    return this.file = f && { ...f, invite: { ...f.invite, from: nameOf(f.invite.from) } };
  }
  /** Who runs the app this computer is in. `signed`: the account that Slack says signed in as that; else it is only the link's word. Null: nobody says a name, or this computer came with a line. */
  async admin(): Promise<{ name: string; signed: boolean } | null> { const f = await this.read(), by = tame(f?.by?.name), name = by || tame(f?.invite.from); return name ? { name, signed: !!by } : null; }
  private async save(f: File): Promise<void> { await writeFileAtomic(this.path, JSON.stringify(f)); this.file = f; }
  async forget(): Promise<void> { await this.line.catch(() => undefined); await rm(this.path, { force: true }); this.file = null; this.away = false; this.sent = { what: "", at: 0 }; }
  /** One change after the other. */
  private one<T>(fn: () => Promise<T>): Promise<T> { const run = this.line.then(fn, fn); this.line = run.catch(() => undefined); return run; }
  private team(f: File): Team { const { app, team, relayKey, owner } = f.invite; return { app, team, relayKey, owner }; }
  private back(f: File): string { return `https://${new URL(f.invite.url).host}/back`; }
  /** The computer is being let in with a link, and isn't in yet. */
  async underWay(): Promise<boolean> { return !!(await this.read())?.invite.word; }
  async is(i: Invite): Promise<boolean> { const f = await this.read(); return !!f && f.invite.relayKey === i.relayKey && f.invite.url === i.url; }

  /** `waits`: the person presses first, where it says who runs the app and what they can do. `keep`: never in the place of another link that is there. */
  async begin(pasted: string, waits: boolean, keep = false): Promise<void> {
    const invite = readInvite(pasted);
    if (!invite) throw new Error("That isn't an invitation. Copy the whole link.");
    const was = await this.read();
    if (keep && was?.invite.word && !was.asking?.wrong) { if (await this.markOf(was) === await markOf(invite)) return; throw new Error(TAKEN); }
    await this.forget();
    await this.save({ version: 1, invite, waits, keys: null, asking: null, n: 0 });
    if (!waits) await this.press(await markOf(invite));
  }
  private async markOf(f: File): Promise<string> { return markOf({ ...f.invite, word: f.invite.word ?? "" }); }
  /** A throw: another link is there than the one the person saw. */
  async sees(mark: string): Promise<void> { const f = await this.read(); if (!f?.invite.word || !sameText(mark, await this.markOf(f))) throw new Error("There is another link now than the one you saw. Look again."); }
  /** The person joins, with the link that was on the screen. */
  async press(mark: string): Promise<void> {
    await this.sees(mark);
    const f = await this.read();
    if (!f?.invite.word || f.keys) return;
    const { url, relayKey, door, app, team, name } = f.invite;
    const keys = await this.o.link.asInvited({ url, relayKey, door, app, team, secret: "", name });
    await this.save({ ...f, waits: false, keys, asking: { id: random(16), a: random(32), r: random(32) } });
  }
  /** From the start: a new request, with everything new in it. */
  async over(): Promise<void> { const f = await this.read(); if (!f?.invite.word || !f.keys) return; this.sent.at = 0; await this.save({ ...f, asking: { id: random(16), a: random(32), r: random(32) } }); await this.next(); }

  /** Whatever is next: when the relay is there, and while the person looks. */
  next(): Promise<void> { return this.one(async () => {
    const f = await this.read(), k = f?.asking;
    if (!f?.invite.word || !k || k.me || k.wrong || !this.o.link.isOpen()) return;
    const what: ToOwner["t"] | null = !k.b ? "ask" : !k.go ? "open" : k.go.until - this.now() < SOON_MS ? "again" : null;
    if (!what || this.sent.what === what && this.now() - this.sent.at < AGAIN_MS) return;
    this.sent = { what, at: this.now() };
    if (what !== "ask") return this.tell(f, what === "open" ? { t: "open", id: k.id, a: k.a } : { t: "again", id: k.id });
    const asked = { id: k.id, keys: f.keys!, name: this.o.link.called(), hash: await sha256(k.a), r: k.r };
    return this.tell(f, { t: "ask", ...asked, proof: await proofOf(f.invite.word, f.invite.relayKey, asked) });
  }); }
  private async tell(f: File, words: ToOwner): Promise<void> {
    const { device, keys } = this.o.link.self()!;
    try { await this.o.link.tell(await writeLetter({ side: "joiner", relayKey: f.invite.relayKey, device }, keys.sign, f.invite.owner.box, words)); this.away = false; } catch (error) {
      this.away = error instanceof SlackError && error.code === "owner_away";
      if (!this.away) this.o.log?.(`the owner wasn't asked: ${error instanceof SlackError ? error.code : (error as Error)?.name}`);
    }
  }

  /** A letter. Written down before the relay forgets it; one that isn't the owner's is nothing. */
  got(letter: Sealed): Promise<void> { return this.one(async () => {
    const f = await this.read(), me = this.o.link.self();
    if (!f || !me) return;
    const w = await readLetter<ToJoiner>({ side: "owner", relayKey: f.invite.relayKey, device: me.device }, me.keys.box, letter, () => f.invite.owner.sign);
    if (!w) return;
    if (w.t === "in") return this.letIn(f, w);
    const k = f.asking;
    if (!k || w.id !== k.id || k.me && w.t !== "no") return;
    const save = async (part: Partial<Asking>) => { this.sent.at = 0; await this.save({ ...f, asking: { ...k, ...part } }); };
    if (w.t === "answer") { if (!k.b && /^[0-9a-f]{64}$/.test(w.b)) await save({ b: w.b }); }
    else if (w.t === "go") { if (k.b && /^[\d.]{5,100}$/.test(w.client) && /^[0-9a-f.]{97}$/.test(w.state) && Number.isFinite(w.until)) await save({ go: { state: w.state, until: w.until, client: w.client }, by: await this.runs(f, w) }); }
    else if (w.t === "no") await save({ wrong: WHY[w.why as keyof typeof WHY] ?? WHY.failed });
    else if (w.t === "signed" && k.go) {
      const s = await readSigned(w.token, { client: k.go.client, team: f.invite.team, number: await numberOf(this.team(f), f.keys!, k.r), base: this.o.base, now: this.now() });
      if (!s) return save({ wrong: "What came back from Slack doesn't fit this computer, so it doesn't count." });
      // Nothing they wrote before counts here.
      await this.o.link.is(s.user, `${Math.floor(s.at / 1000)}.000000`);
      await save({ me: { user: s.user, name: s.name } });
    }
  }).then(() => this.next()); }
  private async runs(f: File, w: Extract<ToJoiner, { t: "go" }>): Promise<Asking["by"]> {
    if (!w.by) return undefined;
    const s = await readSigned(w.by, { client: w.client, team: f.invite.team, number: await ownerNumber(this.team(f)), old: true, base: this.o.base, now: this.now() }).catch(() => null);
    return s ? { user: s.user, name: s.name } : undefined;
  }
  private async letIn(f: File, w: Extract<ToJoiner, { t: "in" }>): Promise<void> {
    if (!Number.isSafeInteger(w.n) || w.n <= f.n || w.app !== f.invite.app || w.team !== f.invite.team || w.user !== this.o.link.info()?.user || !/^[0-9a-f]{32}$/.test(w.secret)) return;
    const first = f.n === 0;
    await this.o.link.useSecret(w.secret);
    await this.save({ ...f, n: w.n, asking: null, ...(f.asking?.by ? { by: f.asking.by } : {}), invite: { ...f.invite, from: f.invite.from || nameOf(f.asking?.by?.name), word: null } });
    this.o.onSecret?.(first);
  }

  async view(): Promise<Joining | null> {
    const f = await this.read(), k = f?.asking;
    if (!f?.invite.word) return null;
    const go = k?.go && k.go.until > this.now() ? k.go : null, by = k?.by ?? null;
    return { step: !k ? "press" : k.me ? "code" : go ? "allow" : this.away ? "away" : "asking", from: f.invite.from, team: f.invite.name, mark: await this.markOf(f), by, wrong: k?.wrong ?? null, again: k?.wrong !== WHY.dead && k?.wrong !== WHY.refused, me: k?.me ?? null,
      link: go && !k!.me && !k!.wrong ? signInLink({ client: go.client, team: f.invite.team, state: go.state, number: await numberOf(this.team(f), f.keys!, k!.r), back: this.back(f) }) : null,
      code: k?.me ? await codeOf(this.team(f), f.keys!, k.a, k.b!) : null };
  }
}
/** The owner's computer says which one, never its own words. */
const WHY = {
  denied: "Allow wasn't pressed in Slack.",
  failed: "Slack didn't say who you are. Try again, or ask for a line instead: with it you send a code to the app.",
  blocked: "Slack doesn't let you sign in to this app. Your workspace may want an admin's OK for that. Ask for a line instead: with it you send a code to the app.",
  dead: "This invitation doesn't work any more. Ask for a new one.",
  refused: "They didn't let this computer in. If that was a mistake, ask them for a new invitation.",
} as const;
