import { join } from "node:path";
import { randomInt } from "node:crypto";
import { rm } from "node:fs/promises";
import { backoffMs, settled, sleep } from "../backoff.ts";
import { CODE_ALPHABET } from "../events.ts";
import { readJson, writeFileAtomic } from "../files-atomic.ts";
import { redactAll, SlackError } from "../slack-api.ts";
import type { Envelope, SocketLike } from "../slack-socket.ts";
import { aboutItem, aboutLive, CODE_HALF, deviceId, FILES_AT_ONCE, fromBase64, isHalf, makeKeys, PARTS_MORE, PING, PONG, proof, PROTOCOL, publicKeys, random, readLine, sameText, writeLine, sign, unseal, verify, type Ask, type Back, type FromPaseo, type FromRelay, type Keys, type PublicKeys, type Request, type Sealed, type TeamLine, type Working } from "../../shared/relay/protocol.ts";
import { check, named, namedView, Seen, type Why } from "./check.ts";

/**
 * This computer's line to a relay (docs/relay.md): it takes the place of the Socket Mode connection and of Slack's Web API.
 * Everything the relay brings goes through `check` first, and is acked only once it is saved.
 */
type Kept = { version: 1; /** The owner's: the app's own account in Slack, to open the chat with before the app's id is known. */ bot?: string; line: TeamLine; keys: Keys; name: string; /** The account that is this person's, after they said so. */ user: string | null; /** Their chat with the app. */ dm: string | null; /** The relay lets this computer in. */ joined: boolean; /** When they wrote the code, as Slack signed it. */ since?: string; /** The relay was made from here. */ owner?: true; /** The owner is known without a code: what the app writes to them first. Until they are in. */ first?: string; /** Came with a link: the owner's computer says who this is, and only its sealed letter brings the signing secret. Until then the line has none. */ invited?: true };
export type LinkState = {
  state: "off" | "connecting" | "joining" | "is-this-you" | "waiting-for-ok" | "connected" | "removed" | "refused";
  code: string | null; /** Whose code came: shown with a link to that account's page, before anything else happens. */ account: string | null;
  owner: boolean; thrownAway: number; lastWhy: Why | null; lastError: string | null;
};
export type LinkOptions = {
  directory: string; name: string;
  /** Saved once it returns; a throw: the relay keeps it. */
  onEnvelope: (e: Envelope, about: { late: boolean; /** When the person did it, as Slack signed it. */ happened: number }) => Promise<unknown>;
  /** The message menu and its pop-ups, checked already: the answer for Slack. A throw: there is none. */
  onLive?: (e: Envelope) => Promise<Record<string, unknown> | void>;
  /** Slack's Stop button, checked already. */
  onStop?: (e: Envelope) => Promise<unknown>;
  /** Something of a joined computer's was thrown away. `press`: a button Slack signed, under a question this computer didn't send. */
  onThrown?: (why: Why, press: Envelope | null) => void;
  /** Once: this computer is one of the team's from now on. `greeted`: the app has written to the person already. */
  onJoined?: (greeted: boolean) => void;
  /** Somebody came back from Slack. The relay's word only: what it is worth, Slack says. */
  onBack?: (state: string, back: Back) => void;
  /** A letter: for the owner from a computer that wants to join, or for this one from the owner's. Sealed, and the relay's word until it is read. */
  onTold?: (device: string, letter: Sealed, /** The place it asks from. */ from: string | null) => Promise<void>; onNote?: (letter: Sealed) => Promise<void>;
  /** The relay is there, whether this computer is in or not. */
  onOpen?: () => void;
  /** Connected as one of the team. */
  onReady?: () => void;
  open?: (url: string) => SocketLike; now?: () => number; backoff?: { min: number; max: number }; answerMs?: number; pingMs?: number; log?: (line: string) => void;
};
export const LATE_MS = 2 * 60_000, PING_MS = 30_000, CODE_MS = 10 * 60_000, TRIES = 5;
const OFF = (): LinkState => ({ state: "off", code: null, account: null, owner: false, thrownAway: 0, lastWhy: null, lastError: null });
const LEAVE_MS = 5_000;
const MAX_FILE = 50 * 1024 * 1024;
/** Why a relay closes. The first three also before it has proved that it is the one: nothing else it says then is passed on to anybody. */
const BYES = ["refused", "old", "busy", "removed", "replaced"];
const backOf = (v: unknown): Back => { const { code, error } = (v ?? {}) as Back; return typeof code === "string" && /^[\w.-]{1,500}$/.test(code) ? { code } : typeof error === "string" && /^[\w-]{1,60}$/.test(error) ? { error } : {}; };
type Waiting = { done: (v: unknown) => void; no: (e: Error) => void; parts: Uint8Array[]; size: number; timer: ReturnType<typeof setTimeout> };

export class RelayLink {
  private readonly o: LinkOptions; private readonly now: () => number; private readonly seen: Seen; private readonly path: string;
  private me: (Kept & { id: string }) | null = null;
  private code: { text: string; until: number; tries: number } | null = null;
  private accountDm: string | null = null; private accountApp = ""; private accountAt = "";
  private status_: LinkState = OFF();
  private running = false; private loop: Promise<void> | null = null; private socket: SocketLike | null = null; private wakeUp: (() => void) | null = null;
  private ready = false; private failures = 0; private nextId = 1;
  /** This connection began with "here"; and whether the next one goes without it. */
  private saidHere = false; private noHere = false;
  private readonly waiting = new Map<number, Waiting>(); private readonly asked = new Set<Promise<unknown>>(); private readonly noting = new Set<Promise<unknown>>();
  private taking: Promise<void> = Promise.resolve();
  private fetching = 0; private readonly queue: (() => void)[] = [];
  constructor(o: LinkOptions) { this.o = o; this.now = o.now ?? Date.now; this.path = join(o.directory, "relay.json"); this.seen = new Seen(join(o.directory, "relay-seen.json"), this.now); }

  status(): LinkState { return { ...this.status_, owner: !!this.me?.owner, code: this.code && this.code.until > this.now() ? `${this.code.text.slice(0, CODE_HALF)}-${this.code.text.slice(CODE_HALF)}` : null }; }

  /** What the rest of the plugin may know of the line: not its secret. */
  info(): { url: string; app: string; team: string; name: string; home: string | null; user: string | null; dm: string | null } | null {
    if (!this.me) return null;
    const { line: { url, app, team, name, home }, user, dm } = this.me;
    return { url, app, team, name: name ?? team, home: home ?? null, user, dm };
  }
  /** A text without the key that Slack signs with, also inside a line for the team. */
  clean(words: string): string { return redactAll(words.replace(/paseo-slack-team:[\w-]+/g, "<token>"), [this.me?.line.secret]); }

  /** The owner's: what to send the team. It holds the key that Slack signs with, so it is given only when somebody asks to copy it. */
  lineForTeam(): string | null { return this.me?.owner && this.me.joined && this.me.line.app ? writeLine(this.me.line) : null; }

  /** Goes on after a restart. Without a line nothing runs. */
  async start(): Promise<void> {
    const kept = await readJson<Kept>(this.path);
    if (!kept || this.running) return;
    this.me = { ...kept, id: await deviceId(publicKeys(kept.keys)) };
    this.run();
  }
  /** Keys and a code for a pasted line. False: not a line. */
  async join(pasted: string): Promise<boolean> {
    const line = readLine(pasted);
    if (!line) return false;
    await this.stop();
    await this.keep({ version: 1, line, keys: await makeKeys(), name: this.o.name, user: null, dm: null, joined: false });
    this.fresh(); this.run();
    return true;
  }
  /** Keys for somebody with a link. The relay takes this computer in as one that asks, and nothing else happens until the owner's letter. */
  async asInvited(line: TeamLine): Promise<PublicKeys> {
    await this.stop();
    const keys = await makeKeys();
    await this.keep({ version: 1, line, keys, name: this.o.name, user: null, dm: null, joined: false, invited: true });
    this.code = null; this.status_ = { ...OFF(), state: "connecting" }; this.run();
    return publicKeys(keys);
  }
  /** Who this is, checked by its caller out of Slack's signed answer. Nothing from before `since` counts. */
  async is(user: string, since: string): Promise<void> { if (!this.me?.invited || this.me.joined) return; await this.change({ user, since }); this.status_ = { ...this.status_, state: "waiting-for-ok" }; }
  /** What Slack signs with, out of the owner's letter. What came before it is brought again. */
  async useSecret(secret: string): Promise<void> { if (!this.me?.invited) return; await this.change({ line: { ...this.me.line, secret } }); this.threwSeen(); this.drop(); this.wake(); }
  isOpen(): boolean { return this.ready; }
  /** Came with a link, whether it is in or not. */
  invited(): boolean { return !!this.me?.invited; }
  /** Came with a link, and the owner's letter with the signing secret isn't here yet. */
  noSecretYet(): boolean { return !!this.me?.invited && !this.me.line.secret; }
  called(): string { return this.o.name; }
  /** Only for the letters: nobody else needs the private halves. */
  self(): { device: string; keys: Keys } | null { return this.me && { device: this.me.id, keys: this.me.keys }; }
  /** The owner's own line, whole. */
  lineOf(): TeamLine | null { return this.me?.owner ? this.me.line : null; }
  async tell(box: Sealed): Promise<void> { await this.ask({ do: "tell", box }); }
  async note(device: string, box: Sealed): Promise<void> { await this.ask({ do: "note", device, box }); }
  async vouch(device: string, user: string, text: string): Promise<void> { await this.ask({ do: "vouch", device, user, text }); }
  /** The owner's computer, whose id the relay was made with. It shows a code like the others: Slack's signed answer says who the owner is. */
  async own(line: TeamLine, keys: Keys, bot?: string): Promise<void> { await this.stop(); await this.keep({ version: 1, line, keys, name: this.o.name, user: null, dm: null, joined: false, owner: true, ...(bot ? { bot } : {}) }); this.fresh(); this.run(); }
  /** What Slack said about the app since `own`: its workspace and its own account. */
  async about(o: { team: string; name: string; home: string | null; bot: string }): Promise<void> { const { bot, ...line } = o; await this.change({ line: { ...this.me!.line, ...line }, bot }); }
  /** Somebody will come back from Slack with this `state`. The answer, when they did already. */
  async expect(state: string): Promise<Back> { return backOf(await this.ask({ do: "expect", state })); }
  /** The owner without a code: Slack itself said who they are, to this computer. The app writes to them, which opens the chat. */
  async ownKnown(user: string, text: string): Promise<void> {
    if (!this.me?.owner || this.me.user) return;
    await this.change({ user, first: text }); this.code = null;
    try { await this.greet(); } catch (error) {
      // No answer: it is asked again with the next connection. A no is one: then a code says who it is.
      if (error instanceof SlackError && error.status === 0) return;
      await this.change({ user: null, first: undefined }); throw error;
    }
    this.threwSeen();
  }
  private async greet(): Promise<void> {
    const { user, first } = this.me!, r = await this.ask({ do: "own", user: user!, text: first! }) as { dm?: unknown } | null, dm = r?.dm;
    if (typeof dm !== "string" || !/^D[A-Z0-9]{6,20}$/.test(dm)) throw new SlackError(200, "no_chat");
    await this.change({ dm });
    this.status_ = { ...this.status_, state: "connected" }; await this.entered();
  }
  /** Whether a pasted line is this app's own, with another key: then only the key is taken from it. */
  sameApp(l: TeamLine): "same" | "new-key" | null {
    const mine = this.me?.user && !this.out() ? this.me.line : null;
    if (!mine || l.url !== mine.url || l.relayKey !== mine.relayKey || l.team !== mine.team || mine.app && l.app !== mine.app) return null;
    return l.secret === mine.secret && l.door === mine.door ? "same" : "new-key";
  }
  async newKey(l: TeamLine): Promise<void> { if (this.sameApp(l) !== "new-key") throw new Error("That line is for another app."); await this.change({ line: { ...this.me!.line, secret: l.secret, door: l.door } }); this.threwSeen(); }
  /** The owner's: the relay takes only lines with the new door from now on, and this computer only what is signed with the new key. */
  async changeKey(secret: string): Promise<void> { const door = random(16); await this.ask({ do: "door", door }); await this.change({ line: { ...this.me!.line, secret, door } }); this.threwSeen(); }
  isKey(secret: string): boolean { return !!this.me && sameText(this.me.line.secret, secret); }
  /** Whether a text has the key in it, or a line for a team. */
  hasKey(words: string): boolean { return /paseo-slack-team:[\w-]{40}/.test(words) || !!this.me && words.includes(this.me.line.secret); }
  /** Since when this code is shown. */
  codeAt(): number | null { return this.code && this.code.until - CODE_MS; }
  bot(): string | null { return this.me?.bot ?? null; }
  joined(): boolean { return !!this.me?.joined; }
  /** The owner's: the key the app posts with. */
  async bringApp(bot: string): Promise<void> { await this.ask({ do: "app", bot }); }
  /** Another code: the last one ran out, or the relay doesn't know this computer any more. False: it is somebody's already. */
  async again(): Promise<boolean> {
    if (!this.me || this.me.invited || this.me.user && !this.out()) return false;
    if (this.me.user) await this.change({ user: null, dm: null, joined: false });
    this.fresh(); this.drop(); this.wake();
    return true;
  }
  /** Put out by the owner, or not known there. */
  out(): boolean { return this.status_.state === "removed" || this.status_.state === "refused"; }
  /** Tries again now. */
  wake(): void { this.failures = 0; this.wakeUp?.(); }
  /** Says so to the relay, if it can be reached, and forgets everything here. */
  async leave(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (this.ready) await Promise.race([this.ask({ do: "leave" }).catch(() => undefined), new Promise<void>(r => { timer = setTimeout(r, LEAVE_MS); })]);
    clearTimeout(timer);
    await this.forget();
  }
  /** Everything here, and nothing said to the relay. */
  async forget(): Promise<void> {
    await this.stop();
    await rm(this.path, { force: true }); await this.seen.forget();
    this.me = null; this.code = null; this.status_ = OFF();
  }
  /** The person said the account is theirs, or isn't. */
  async thatIsMe(yes: boolean): Promise<void> {
    const user = this.status_.account;
    if (!this.me || !user || this.status_.state !== "is-this-you") return;
    if (!yes) { await this.again(); return; }
    const dm = this.accountDm, line = { ...this.me.line, app: this.me.line.app || this.accountApp };
    // Written down first: the relay may bring that person's messages at once.
    await this.change({ user, dm, line, since: this.accountAt });
    try { await this.claim(user); } catch (error) { await this.change({ user: null, dm: null }); throw error; }
    // What came while the line was tried says nothing about the messages from now on.
    this.code = null; this.threwSeen();
  }
  /** The person read that something was thrown away. */
  threwSeen(): void { this.status_ = { ...this.status_, thrownAway: 0, lastWhy: null }; }
  private async claim(user: string): Promise<void> { const r = await this.ask({ do: "claim", user }) as { joined?: boolean; dm?: unknown } | null; if (r?.joined && !this.me!.dm && typeof r.dm === "string" && /^D[A-Z0-9]{6,20}$/.test(r.dm)) await this.change({ dm: r.dm }); this.status_ = { ...this.status_, state: r?.joined && this.me!.line.secret ? "connected" : "waiting-for-ok" }; if (r?.joined) await this.entered(); }
  /** Written down, so it is said once. */
  private async entered(): Promise<void> { if (!this.me?.user || this.me.joined || !this.me.line.secret || !this.me.dm) return; const greeted = !!this.me.first; await this.change({ joined: true, first: undefined }); this.o.onJoined?.(greeted); }
  async stop(): Promise<void> {
    this.running = false; this.drop(); this.wakeUp?.();
    await this.loop; this.loop = null;
    await settled([this.taking, ...this.asked, ...this.noting]);
    this.status_ = { ...this.status_, state: "off" };
  }

  private newCode(): void {
    const half = (): string => { for (;;) { const h = Array.from({ length: CODE_HALF }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join(""); if (isHalf(h)) return h; } };
    this.code = { text: half() + half(), until: this.now() + CODE_MS, tries: 0 };
  }
  private fresh(): void { this.newCode(); this.accountDm = null; this.status_ = { ...OFF(), state: "connecting" }; }
  private change(part: { [K in keyof Kept]?: Kept[K] | undefined }): Promise<void> { const { id: _id, ...k } = this.me!; return this.keep({ ...k, ...part } as Kept); }
  private async keep(k: Kept): Promise<void> { await writeFileAtomic(this.path, JSON.stringify(k)); this.me = { ...k, id: await deviceId(publicKeys(k.keys)) }; }
  private drop(): void { try { this.socket?.close(1000); } catch { /* closed */ } }
  private send(m: FromPaseo): void {
    const words = JSON.stringify(m), secret = this.me!.line.secret;
    if (secret && words.includes(secret)) throw new SlackError(0, "The key that Slack signs with never goes to the relay.");
    if (!this.socket) throw new SlackError(0, "The relay isn't connected.");
    this.socket.send(words);
  }

  private run(): void { this.running = true; this.failures = 0; this.noHere = false; this.loop = this.go().catch(e => { this.o.log?.(`the relay's connection stopped: ${(e as Error).name}`); }); }
  private async go(): Promise<void> {
    while (this.running) {
      const ended = await this.session();
      this.ready = false; this.socket = null;
      for (const w of [...this.waiting.values()]) w.no(new SlackError(0, "The connection to the relay closed."));
      if (!this.running) break;
      // A relay from before "here" refuses whoever says it. This plugin is always updated first, so it asks once more without it.
      this.noHere = ended === "refused" && this.saidHere;
      if (this.noHere) { this.status_ = { ...this.status_, state: "connecting" }; continue; }
      if (ended === "removed" || ended === "refused" || ended === "replaced") {
        this.status_ = { ...this.status_, state: ended === "removed" ? "removed" : "refused", lastError: ended };
        // Only a new code can change that while joining; else the person has to act.
        await new Promise<void>(resolve => { this.wakeUp = resolve; if (!this.running) resolve(); });
        this.wakeUp = null;
        continue;
      }
      this.failures++;
      this.status_ = { ...this.status_, state: "connecting", lastError: ended !== "old" ? ended : this.me?.owner ? "It is another version than this Paseo expects. Update the relay in Settings, Slack, under Something doesn't work." : "It is another version than this Paseo expects. Update this plugin, and ask the admin of this app to update the relay." };
      const wait = backoffMs(this.failures, this.o.backoff);
      await Promise.race([sleep(wait), new Promise<void>(resolve => { this.wakeUp = resolve; })]);
      this.wakeUp = null;
    }
  }

  private session(): Promise<string> {
    return new Promise(resolve => {
      const me = this.me!, nonce = random(32);
      let socket: SocketLike, over = false, heard = true, pings: ReturnType<typeof setInterval> | undefined, words: Parameters<typeof proof>[1] | null = null;
      const end = (why: string) => { if (over) return; over = true; clearTimeout(timer); clearInterval(pings); try { socket.close(1000); } catch { /* closed */ } resolve(why); };
      const timer = setTimeout(() => end("The relay didn't answer."), 15_000);
      try { socket = (this.o.open ?? (u => new WebSocket(u) as unknown as SocketLike))(me.line.url); } catch { over = true; clearTimeout(timer); resolve("The relay can't be reached."); return; }
      this.socket = socket; this.saidHere = false;
      // One frame after the other: the handshake is done before anything else is looked at.
      let line: Promise<void> = Promise.resolve();
      const take = async (m: FromRelay): Promise<void> => {
        if (over) return;
        if (m.t === "bye") return end(typeof m.why === "string" && (this.ready ? BYES : BYES.slice(0, 3)).includes(m.why) ? m.why === "busy" ? "The relay has too much to do right now." : m.why : "Not a relay.");
        if (!words) {
          if (m.t !== "hello" || typeof m.nonce !== "string" || m.nonce.length < 32) return end("Not a relay.");
          words = { relayKey: me.line.relayKey, device: me.id, relayNonce: m.nonce, deviceNonce: nonce };
          this.send({ t: "hello", v: PROTOCOL, nonce, device: me.id, proof: await sign(me.keys.sign, proof("computer", words)),
            ...(this.code ? { join: { door: me.line.door, keys: publicKeys(me.keys), name: me.name, half: this.code.text.slice(0, CODE_HALF) } } : me.invited && !me.joined ? { join: { door: me.line.door, keys: publicKeys(me.keys), name: me.name } } : {}) });
          return;
        }
        if (!this.ready) {
          if (m.t !== "ready" || !await verify(me.line.relayKey, proof("relay", words), m.proof)) return end("This isn't the relay from the line you pasted.");
          clearTimeout(timer);
          this.ready = true; this.failures = 0;
          // A connection can be gone without a word, after a sleep or another network.
          pings = setInterval(() => { if (!heard) return end("The relay stopped answering."); heard = false; try { socket.send(PING); } catch { end("The relay closed the connection."); } }, this.o.pingMs ?? PING_MS);
          pings.unref?.();
          this.status_ = { ...this.status_, lastError: null, state: m.state === "joined" && this.me!.user && (this.me!.joined || !this.me!.invited) ? "connected" : this.me!.first ? "connecting" : this.me!.user ? "waiting-for-ok" : this.status_.account ? "is-this-you" : "joining" };
          // Said yes, and the relay didn't hear it: the connection closed in between.
          if (this.me!.first) void this.greet().catch(async e => { this.o.log?.(`the owner isn't in yet: ${(e as SlackError).code ?? (e as Error).name}`); if (!(e instanceof SlackError && e.status === 0)) { await this.change({ user: null, first: undefined }); await this.again(); } });
          else if (this.me!.invited && !this.me!.joined) { if (m.state === "joined" && this.me!.user) this.goIn(); }
          else if (m.state === "joined") { await this.entered(); this.o.onReady?.(); }
          else if (m.state === "waiting" && this.me!.user) void this.claim(this.me!.user).catch(e => { this.o.log?.(`the relay didn't take who this is: ${(e as SlackError).code ?? (e as Error).name}`); });
          this.o.onOpen?.();
          return;
        }
        if (m.t === "joined") { if (this.me!.invited) return this.goIn(); if (this.me!.user) { this.status_ = { ...this.status_, state: "connected" }; await this.entered(); } return; }
        if (m.t === "item") { this.taking = this.taking.then(() => this.item(m, () => end("A message couldn't be saved."))); return; }
        if (m.t === "live") { const run = this.question(m).finally(() => this.noting.delete(run)); this.noting.add(run); return; }
        if (m.t === "stop") { this.letter(() => this.halt(m)); return; }
        if (m.t === "told") { if (this.me!.owner && typeof m.device === "string" && this.o.onTold) this.letter(() => this.o.onTold!(m.device, m.box, typeof m.from === "string" ? m.from.slice(0, 80) : null)); return; }
        if (m.t === "note") { if (this.o.onNote) this.letter(async () => { await this.o.onNote!(m.box); if (this.socket === socket) this.send({ t: "noted", n: m.n }); }); return; }
        if (m.t === "back") { if (typeof m.state === "string") this.o.onBack?.(m.state, backOf(m)); return; }
        if (m.t === "part" || m.t === "answer") this.answer(m);
      };
      socket.addEventListener("message", ev => { heard = true; if (ev.data === PONG) return; line = line.then(() => take(JSON.parse(String(ev.data)) as FromRelay)).catch(() => end("The relay said something else.")); });
      // What it said last (why it closes) is read first.
      socket.addEventListener("close", () => { void line.then(() => end("The relay closed the connection.")); });
      socket.addEventListener("open", () => { if (!over && me.joined && !this.noHere) try { this.send({ t: "here", device: me.id }); this.saidHere = true; } catch { /* closed */ } });
      socket.addEventListener("error", () => end("The relay can't be reached."));
    });
  }

  /** Read beside the messages. One that couldn't be read for now is brought again with the next connection. */
  private letter(read: () => Promise<void>): void { const run = read().catch(e => { this.o.log?.(`a letter wasn't read: ${(e as SlackError).code ?? (e as Error).name}`); }).finally(() => this.noting.delete(run)); this.noting.add(run); }
  /** The relay lets this computer in: which chat is this person's, and then it is one of the team, if the owner's letter is here. */
  private goIn(): void { if (this.me?.user && this.me.line.secret) this.letter(async () => { await this.claim(this.me!.user!); if (this.me?.joined) this.o.onReady?.(); }); }
  private threw(why: Why, press: Envelope | null = null): void { if (this.me?.joined) this.o.onThrown?.(why, press); this.status_ = { ...this.status_, thrownAway: this.status_.thrownAway + 1, lastWhy: why }; this.o.log?.(`a message from the relay was thrown away: ${why}`); }
  /** Slack waits for the answer, so it doesn't stand in line behind the messages. */
  private async question(m: Extract<FromRelay, { t: "live" }>): Promise<void> {
    const me = this.me!, socket = this.socket, say = (a: { ack?: Record<string, unknown>; failed?: true }) => { if (this.socket === socket) this.send({ t: "said", id: m.id, ...a }); };
    try {
      if (!me.user || !me.joined || !me.line.secret || !this.o.onLive) return say({ failed: true });
      let request: Request;
      try { request = JSON.parse(await unseal(me.keys.box, aboutLive(me.id, m.id), m.sealed)) as Request; } catch { this.threw("damaged"); return say({ failed: true }); }
      const c = await check(request, { secret: me.line.secret, app: me.line.app || null, team: me.line.team, user: me.user, since: me.since }, this.seen, this.now(), "menu");
      if (c.ok !== true) { if (!c.ok) this.threw(c.why); return say({ failed: true }); }
      // Before it is asked: the same press never does something twice.
      await this.seen.add(c.number);
      let ack = await this.o.onLive(c.envelope) ?? undefined;
      if (ack?.view) { const view = await namedView(ack.view as Record<string, unknown>); ack = { ...ack, view }; await this.seen.askView(view); }
      say(ack ? { ack } : {});
    } catch (error) { this.o.log?.(`the menu got no answer: ${(error as Error).name}`); try { say({ failed: true }); } catch { /* closed */ } }
  }

  private async halt(m: Extract<FromRelay, { t: "stop" }>): Promise<void> {
    const me = this.me!;
    if (!me.user || !me.joined || !me.line.secret || !this.o.onStop) return;
    let request: Request;
    try { request = JSON.parse(await unseal(me.keys.box, aboutLive(me.id, m.id), m.sealed)) as Request; } catch { return this.threw("damaged"); }
    const c = await check(request, { secret: me.line.secret, app: me.line.app || null, team: me.line.team, user: me.user, since: me.since }, this.seen, this.now(), "stop");
    if (c.ok !== true) { if (!c.ok) this.threw(c.why); return; }
    await this.seen.add(c.number);
    await this.o.onStop(c.envelope);
  }

  private async item(m: Extract<FromRelay, { t: "item" }>, stop: () => void): Promise<void> {
    const me = this.me!, socket = this.socket;
    const have = () => { if (this.socket === socket) this.send({ t: "have", n: m.n }); };
    const thrown = (why: Why, press?: Envelope) => { this.threw(why, press); have(); };
    // Nothing to check it with yet: not taken, so it comes again once the owner's letter is here.
    if (!me.line.secret) return;
    try {
      let request: Request;
      try { request = JSON.parse(await unseal(me.keys.box, aboutItem(me.id, m.n), m.sealed)) as Request; } catch { return thrown("damaged"); }
      await Promise.allSettled([...this.asked]);
      const c = await check(request, { secret: me.line.secret, app: me.line.app || null, team: me.line.team, user: me.user, since: me.user && me.since }, this.seen, this.now());
      if (c.ok === "again") return have();
      if (!c.ok) return thrown(c.why, c.press);
      if (me.user) await this.o.onEnvelope(c.envelope, { late: this.now() - c.happened > LATE_MS, happened: c.happened });
      else this.tryCode(c.envelope);
      await this.seen.add(c.number);
      have();
    } catch (error) { this.o.log?.(`a message wasn't taken: ${(error as Error).name}`); stop(); }
  }

  /** While joining nothing but a code is looked at. */
  private tryCode(e: Envelope): void {
    const event = e.payload?.event as Record<string, unknown> | undefined, code = this.code;
    if (e.type !== "events_api" || !event || event.type !== "message" || event.channel_type !== "im" || event.subtype !== undefined || event.bot_id || typeof event.user !== "string") return;
    if (!code || code.until <= this.now() || code.tries >= TRIES || this.status_.account) return;
    code.tries++;
    if (!sameText(String(event.text ?? "").replace(/[\s`-]/g, "").toUpperCase(), code.text)) return;
    this.accountApp = String(e.payload?.api_app_id ?? "");
    this.accountAt = String(event.ts);
    this.accountDm = typeof event.channel === "string" ? event.channel : null;
    this.status_ = { ...this.status_, account: event.user, state: "is-this-you" };
  }

  private ask(ask: Ask): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.ready) { reject(new SlackError(0, "The relay isn't connected.")); return; }
      const id = this.nextId++, over = () => { clearTimeout(w.timer); this.waiting.delete(id); };
      const w: Waiting = { parts: [], size: 0, done: v => { over(); resolve(v); }, no: e => { over(); reject(e); }, timer: setTimeout(() => w.no(new SlackError(0, "No answer from the relay.")), this.o.answerMs ?? 30_000) };
      this.waiting.set(id, w);
      try { this.send({ t: "ask", id, ask }); } catch (e) { w.no(e as Error); }
    });
  }
  private answer(m: Extract<FromRelay, { t: "answer" } | { t: "part" }>): void {
    const w = this.waiting.get(m.id);
    if (!w) return;
    if (m.t === "part") { const b = fromBase64(m.data); w.size += b.length; if (w.size > MAX_FILE) w.no(new SlackError(200, "file_too_big")); else { w.parts.push(b); if (w.parts.length % PARTS_MORE === 0) this.send({ t: "more", id: m.id }); } return; }
    if ("refused" in m) { w.no(new SlackError(Number(m.refused?.status) || 0, /^[a-z][a-z0-9_]{0,59}$/.test(String(m.refused?.code)) ? m.refused.code : "relay_failed", Number(m.refused?.retryAfterS) || null)); return; }
    w.done(w.parts.length ? { ...(m.value as object), bytes: Buffer.concat(w.parts) } : m.value);
  }
  /** What a press is compared with. Written down before the next message is looked at. */
  private async noted<T extends { ts: string }>(sent: Promise<T>, blocks: unknown): Promise<T> {
    const run = sent.then(async r => { if (blocks) await this.seen.ask(r.ts, blocks); return r; });
    this.asked.add(run);
    try { return await run; } finally { this.asked.delete(run); }
  }
  /** Into the person's own chat; which one that is, only the relay's list says. */
  async post(a: Omit<Extract<Ask, { do: "post" }>, "do">): Promise<{ ts: string; dm: string }> { if (a.blocks) a = { ...a, blocks: await named(a.blocks) }; return this.noted(this.ask({ ...a, do: "post" }) as Promise<{ ts: string; dm: string }>, a.blocks); }
  async update(a: Omit<Extract<Ask, { do: "update" }>, "do">): Promise<{ ts: string; dm: string }> { if (a.blocks) a = { ...a, blocks: await named(a.blocks) }; return this.noted(this.ask({ ...a, do: "update" }) as Promise<{ ts: string; dm: string }>, a.blocks); }
  /** Written down first: the person can be quicker than the relay's answer. */
  async openView(trigger: string, view: Record<string, unknown>): Promise<void> { view = await namedView(view); await this.seen.askView(view); await this.ask({ do: "open", trigger, view }); }
  async updateView(id: string, view: Record<string, unknown>, hash?: string): Promise<void> { view = await namedView(view); await this.seen.askView(view); await this.ask({ do: "view", id, view, ...(hash ? { hash } : {}) }); }
  async home(view: Record<string, unknown>): Promise<void> { await this.ask({ do: "home", view }); }
  async working(thread: string, status: Working): Promise<void> { await this.ask({ do: "status", thread, status }); }
  /** Slack signs a file's name and size, never what is in it: whoever gets it has to be told that nobody checked it. */
  async file(id: string): Promise<{ bytes: Uint8Array; checked: false }> {
    // The relay brings only so many at once: the others wait here.
    if (this.fetching >= FILES_AT_ONCE) await new Promise<void>(go => this.queue.push(go)); else this.fetching++;
    let r: { size?: number; bytes?: Uint8Array };
    try { r = await this.ask({ do: "file", file: id }) as typeof r; } finally { const next = this.queue.shift(); if (next) next(); else this.fetching--; }
    const bytes = r.bytes ?? new Uint8Array();
    if (bytes.length !== r.size) throw new SlackError(0, "The file didn't arrive whole.");
    return { bytes, checked: false };
  }
  people(): Promise<unknown> { return this.ask({ do: "people" }); }
  approve(device: string, user: string): Promise<unknown> { return this.ask({ do: "approve", device, user }); }
  remove(device: string): Promise<unknown> { return this.ask({ do: "remove", device }); }
}
