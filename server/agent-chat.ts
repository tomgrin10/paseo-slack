import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { backoffMs } from "./backoff.ts";
import { readJson, writeFileAtomic } from "./files-atomic.ts";
import { compareTs } from "./ts.ts";
import type { Working } from "../shared/relay/protocol.ts";
import type { SlackBlock } from "./slack-api.ts";
import type { SendInput } from "./out.ts";
import { parts, promptOf } from "../shared/message.ts";
import type { PostedRow } from "../shared/chat.ts";
import type { ChatDelivery, ChatMessage, ChatPress, FileSource, Refusal } from "../shared/contract.ts";

/**
 * An agent as the one who gets the messages (docs/design.md, "An agent gets the messages").
 *
 * - **Collecting.** What somebody writes in one go reaches the agent as one prompt: `quiet` after the last message, `most`
 *   after the first at the latest. It is on disk before the inbox lets go of it.
 * - **Sent once.** The prompt's text and id are written down before it is sent and stay the same at every try, and Paseo
 *   takes one id only once.
 * - **The answer.** What a turn says after its last work (`turnsOf` in server/paseo.ts) goes into the thread by itself only if
 *   everything that was asked in that turn came from Slack, from one person, and the agent used neither `slack_send` nor
 *   `slack_ask` in that turn. What it writes once a reminder spoke to it is never posted.
 * - **Said in the chat.** Under the turn a row says what was posted, with its link, or why nothing was (`show`).
 * - **Never silence.** Whatever ends with nothing posted in the thread it was asked in gets one of the `LINES` there. They
 *   are fixed: no word of the agent's is in them. So does an agent that waits for a permission for a minute.
 * - **Slack shows that it works** (`working`), as long as something of a thread is with the agent, and its Stop button stops
 *   the turn that message is in (`halt`), never one that has nothing of it.
 */
export type AgentInfo = { id: string; title: string; status: string; archived: boolean; project: string | null; /** Another turn is about to start. */ next: boolean; /** The permissions it waits for, by id. */ asks: string[]; /** Its mode runs commands without asking first. */ free?: boolean };
/** `prompts`: the message id of everything that was asked in it, null for what has none (another agent, a schedule, Paseo itself). */
export type Turn = { id: string; began: number; prompts: (string | null)[]; answer: string | null; /** Words are the last thing in it. */ ended: boolean; /** It wrote more after the answer, because a hook spoke to it. */ more: boolean };
/** Paseo, as far as this needs it (server/paseo.ts). Every call throws when Paseo can't be asked. */
export type Agents = {
  get(id: string): Promise<AgentInfo | null>;
  list(): Promise<AgentInfo[]>;
  /** Waits behind a running turn. The same `messageId` twice counts once. */
  send(id: string, text: string, messageId: string): Promise<void>;
  /** The newest turns, oldest first. */
  turns(id: string): Promise<Turn[]>;
  /** Stops the turn that runs. */
  cancel(id: string): Promise<void>;
  /** Opens its session again, so it gets its tools. Ends a running turn. */
  refresh(id: string): Promise<void>;
};
export type Outcome = "completed" | "failed" | "canceled";
type Sent = { sent: boolean; ts: string | null; dm?: string | null; refused?: Refusal };
export type AgentChatOptions = {
  file: string;
  agents: Agents;
  /** A file of a message, on this computer, with an ending a program goes by. */
  path: (source: FileSource, name: string, type: string) => Promise<{ path: string } | { why: string }>;
  /** A voice clip's words, or null when nothing here can turn it into text. */
  hear: (path: string) => Promise<string | null>;
  send: (i: SendInput) => Promise<Sent>;
  /** The address of a message in Slack, or null when Slack doesn't say it soon. */
  link: (dm: string, ts: string) => Promise<string | null>;
  /** A row in the agent's chat; the same `id` replaces it. */
  show?: (agent: string, id: string, row: PostedRow) => Promise<void>;
  /** The agent began a thread of its own: this message. */
  began?: (agent: string, person: string, ts: string) => Promise<void>;
  edit: (i: { person: string; ts: string; text: string; blocks: SlackBlock[] }) => Promise<unknown>;
  /** Whether the app is an agent in Slack, as far as this computer knows. */
  shows?: () => Promise<boolean>;
  /** Tells Slack whether the app works on something in this thread. `later`: it may take it soon. `no`: it won't. Without this nothing is said. */
  working?: (i: { person: string; thread: string; status: Working }) => Promise<"done" | "later" | "no">;
  /** The agent is gone: these go back to wait for whoever is chosen next. */
  back: (deliveries: ChatDelivery[]) => Promise<void>;
  now?: () => number;
  collect?: { quiet: number; most: number };
  backoff?: { min: number; max: number };
  tellMs?: number;
  /** How long an idle agent may have a prompt that no turn of it shows. */
  lostMs?: number;
  log?: (line: string) => void;
};

type Batch = {
  /** Also the prompt's message id. */
  id: string; agent: string; person: string; app: string;
  /** Where the answer goes. `top`: written outside a thread, so it goes under the newest of them. */
  thread: string; top: boolean;
  parts: ChatMessage[]; /** For a pressed button: what was asked and chosen. */ chose?: { question: string; label: string; ts: string; link: string | null };
  first: number; last: number; now?: true;
  /** The newest message in it, as Slack numbers them. */ upto?: string;
  /** When the person pressed Stop in Slack. */ halt?: string;
  /** From here on nothing is added to it. */
  closed?: true; text?: string; sent?: number; tries: number; next?: number;
  /** `line`: one of ours, not the agent's. */
  answer?: { texts: string[]; done: number; line?: Line; /** The agent wrote more after it. */ more?: true; /** Where its first piece is. */ link?: string | null; /** Slack's code for why it refused it. */ why?: string };
};
type Ask = { id: string; agent: string; person: string; question: string; options: string[]; ts: string | null; thread: string | null; chosen?: number; at: number };
type State = { version: 1; batches: Batch[]; asks: Ask[]; /** When and in which threads each agent wrote to Slack with a tool, the newest last. */ spoke: Record<string, { at: number; thread: string | null }[]>; /** The thread each agent got something from last. */ where: Record<string, { person: string; thread: string }>; /** Agents whose session has the rules in its instructions. */ told: string[]; seen: string[]; /** What Slack was told last about the threads something is done in. Written down first, so nothing goes on looking busy after a restart. */ showing: Record<string, { person: string; thread: string; status: Working; at: number }> };
const empty = (): State => ({ version: 1, batches: [], asks: [], spoke: {}, where: {}, told: [], seen: [], showing: {} });

const COLLECT = { quiet: 3_000, most: 30_000 }, TELL_MS = 60_000, KEEP_MS = 7 * 24 * 60 * 60_000, SEEN = 1000, ASKS = 200;
/** What is said when there is no answer to post. Never a word of the agent's. */
export const LINES = {
  mixed: "This is done, but the answer is only in Paseo.",
  silent: "This is done, but it ended without an answer in words. Paseo shows what was done.",
  elsewhere: "This is done. I wrote about it outside this thread.",
  failed: "Something went wrong before I had an answer. Open Paseo to see what.",
  canceled: "I was stopped before I had an answer.",
  lost: "This is over, but I can't tell how it ended. Open Paseo to see it.",
  gone: "The agent that had this isn't there any more. Paseo shows how far it got.",
  refused: "This is done, but Slack didn't take the answer. It is in Paseo.",
  busy: "The agent is on something else right now. I'll stop this as soon as it gets to it.",
  cut: "Slack didn't take the rest of this answer. All of it is in Paseo.",
  asks: "I need your OK in Paseo before I can go on.",
} as const;
type Line = keyof typeof LINES;
/** Why the agent's words weren't posted, for the chat in Paseo. Null: they are somewhere in Slack, or nobody is there to read it. */
const WHY: Record<Line, string | null> = {
  mixed: "Something other than Slack wrote to the agent in the same turn. Slack only says it is done",
  silent: "The turn ended without an answer in words. Slack says so",
  failed: "The turn failed. Slack says so", canceled: "The turn was stopped. Slack says so", lost: "How the turn ended isn't known. Slack says so",
  refused: "", cut: "The rest is missing there. ", elsewhere: null, gone: null, asks: null, busy: null,
};
/** Slack's reasons in plain words, for the chat in Paseo. A code never stands there: the log has it. */
const REASONS: [RegExp, string][] = [
  [/too_long|too_many_characters/, "The answer was too long for Slack"],
  [/^(invalid_auth|not_authed|account_inactive|token_|missing_scope|no_permission|not_allowed_token_type)/, "Slack doesn't accept the app's token any more. See Settings, Slack"],
  [/^(channel_not_found|not_in_channel|is_archived|user_not_found|user_disabled|messages_tab_disabled|cannot_dm|no_dm)/, "The app can't write in your chat with it any more"],
  [/^(restricted_action|access_denied|team_access|ekm_|org_login|enterprise_|two_factor|as_user|cannot_)/, "Your Slack workspace doesn't allow it"],
  [/^(off|nobody)$/, "Slack isn't connected"],
];
export const reasonOf = (code: string): string => REASONS.find(([known]) => known.test(code))?.[1] ?? "Slack refused it";
const TOO_LONG = /too_long|too_many_characters/, SHORTEST = 500;
/** Smaller pieces of one that Slack found too long, or null when its length can't be why. */
const smaller = (r: Sent, text: string): string[] | null => TOO_LONG.test(r.refused?.code ?? "") && text.length > SHORTEST ? split(text, Math.ceil(text.length / 2) + 100) : null;
const START = 160;
const startOf = (text: string): string => { const t = text.replace(/\s+/g, " ").trim(); return t.length > START ? `${t.slice(0, START - 1).trimEnd()}\u2026` : t; };
const LOST_MS = 30_000, SURE_MS = 2_000, UNREADABLE = 5, SPOKE = 20;
/** Slack stops showing it by itself after an hour. After a no it isn't asked again for as long: the app may be no agent, or its relay an older one. */
const WORKS_MS = 60 * 60_000, RENEW_MS = 45 * 60_000, HALT_MS = 2_000, AGAIN_MS = 10_000;
/** Tries before what was written later goes on without this one. */
const HOLDS = 5;
/** Slack's limit for one markdown block. */
export const MARKDOWN_MAX = 12_000;
const ASK_VALUE = /^ask:([0-9a-f]{16}):(\d)$/;

export class AgentChat {
  private readonly o: AgentChatOptions;
  private readonly now: () => number;
  private readonly collect: { quiet: number; most: number };
  private state: State | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private on = false;
  /** Two of them, so a long voice clip never holds up an answer. */
  private readonly sending: Loop;
  private readonly answering: Loop;
  private readonly watching: Loop;
  private readonly showing: Loop;
  /** Slack took none of it: not before this. */
  private hush = 0; private missed = 0;
  /** Agents to look at, and when. */
  private readonly watched = new Map<string, { at: number; tries: number }>();
  /** How often in a row the turns of an idle agent couldn't be read. Not being able to ask Paseo at all doesn't count. */
  private readonly unread = new Map<string, number>();
  /** Turns that were found over, and not yet believed. */
  private readonly once = new Set<string>();
  /** Permissions an agent waits for: since when, and whether it was said. */
  private readonly asked = new Map<string, { agent: string; at: number }>();
  /** The turn of each agent that was stopped last, and when. */
  private readonly stopped = new Map<string, { turn: string; at: number }>();
  /** Open sessions that still have to be opened again for their tools. */
  private readonly toolless = new Set<string>();
  constructor(o: AgentChatOptions) {
    this.o = o; this.now = o.now ?? Date.now; this.collect = o.collect ?? COLLECT;
    this.sending = new Loop(() => this.sendDue(), o.log); this.answering = new Loop(() => this.answerDue(), o.log); this.watching = new Loop(() => this.watchDue(), o.log); this.showing = new Loop(() => this.showDue(), o.log);
  }

  /** Until this is called nothing is read, and `turnEnded` does nothing. */
  async start(): Promise<void> {
    if (this.on) return;
    this.on = true;
    this.sending.start(); this.answering.start(); this.watching.start(); this.showing.start();
    await this.locked(async s => {
      const old = this.now() - KEEP_MS, kept = s.batches.filter(b => !b.sent || b.last > old);
      if (kept.length !== s.batches.length) { s.batches = kept; await this.save(); }
    });
    // Turns that ended, and permissions asked for, while this plugin wasn't there.
    for (const agent of new Set((await this.load()).batches.filter(open).map(b => b.agent))) this.watch(agent);
  }
  async stop(): Promise<void> { this.on = false; await Promise.all([this.sending.stop(), this.answering.stop(), this.watching.stop(), this.showing.stop()]); await this.lock.catch(() => undefined); }
  async forget(person?: string): Promise<void> {
    await this.locked(async () => {
      const s = await this.load(); this.hush = 0;
      this.state = person ? { ...s, showing: Object.fromEntries(Object.entries(s.showing).filter(([, x]) => x.person !== person)), batches: s.batches.filter(b => b.person !== person), asks: s.asks.filter(a => a.person !== person) } : empty();
      await this.save();
    });
  }

  /** Saved once this returns. */
  async take(d: ChatMessage, agent: string): Promise<void> {
    await this.locked(async s => {
      if (s.seen.includes(d.id)) return;
      const now = this.now(), top = d.thread === null;
      let b = s.batches.find(b => !b.closed && !b.chose && b.agent === agent && b.person === d.person.id && (top ? b.top : b.thread === d.thread && !b.top) && now < b.first + this.collect.most);
      if (!b) s.batches.push(b = { id: `slack-${randomUUID()}`, agent, person: d.person.id, app: d.app, thread: d.thread ?? d.ts, top, parts: [], first: now, last: now, tries: 0 });
      b.parts = [...b.parts, d].sort((x, y) => compareTs(x.ts, y.ts)); b.last = now;
      b.upto = b.parts.at(-1)!.ts; if (top) b.thread = b.upto;
      s.seen = [...s.seen, d.id].slice(-SEEN);
      await this.save();
    });
    this.sending.kick();
  }

  /** A pressed button. False: it isn't one of `ask`'s. The first press counts, and it goes to the agent that asked. */
  async press(d: ChatPress): Promise<boolean> {
    const m = ASK_VALUE.exec(d.value);
    if (!m) return false;
    const ask = await this.locked(async s => {
      const a = s.asks.find(a => a.id === m[1] && a.person === d.person.id), n = Number(m[2]);
      if (!a || a.options[n] === undefined) return null;
      if (a.chosen === undefined) {
        a.chosen = n; a.ts ??= d.ts;
        const now = this.now(), id = `slack-ask-${a.id}`;
        s.batches.push({ id, agent: a.agent, person: a.person, app: d.app, thread: a.thread ?? d.ts, top: false, parts: [], chose: { question: a.question, label: a.options[n]!, ts: d.ts, link: d.link ?? null }, first: now, last: now, now: true, tries: 0 });
        await this.save();
      }
      return { ...a };
    });
    if (!ask) { await this.o.send({ key: `over:${d.id}`, person: d.person.id, thread: d.ts, text: "This question is too old to answer with a button. Write your answer here instead." }); return true; }
    this.sending.kick();
    const label = ask.options[ask.chosen!]!;
    await Promise.resolve(this.o.edit({ person: ask.person, ts: ask.ts ?? d.ts, text: `${ask.question}\nYou chose: ${label}`, blocks: [words(ask.question), { type: "context", elements: [{ type: "plain_text", text: `You chose: ${label}`.slice(0, 2_000) }] }] })).catch(error => this.log("showing the choice", error));
    return true;
  }

  /** Slack's Stop button in this thread, pressed at `at`. What was written after that goes on. */
  async halt({ person, thread, at }: { person: string; thread: string; at: string }): Promise<void> {
    const agents = await this.locked(async s => {
      const mine = s.batches.filter(b => b.person === person && b.thread === thread && !b.answer && !b.halt && !(b.upto && compareTs(b.upto, at) > 0));
      for (const b of mine) b.halt = at;
      // Slack goes on showing that it works until it is told, also when there is nothing here any more.
      const key = `${person} ${thread}`; s.showing[key] ??= { person, thread, status: "processing", at: this.now() };
      // No agent has these yet.
      const early = mine.filter(b => b.text === undefined && !this.busy.has(b.id));
      this.end(s, early, () => "canceled");
      await this.save();
      return new Set(mine.filter(b => !early.includes(b)).map(b => b.agent));
    });
    this.answering.kick();
    for (const a of agents) this.watch(a);
  }
  /** Stops the turn that runs, if a stopped message is in it. One that waits behind another turn is stopped once it runs. Returns when to look again. */
  private async halts(agent: string, works: boolean, turns: Turn[]): Promise<number | null> {
    const all = (await this.load()).batches.filter(b => b.agent === agent && b.halt && b.sent && !b.answer);
    if (!all.length) return null;
    if (!works) return this.now() + HALT_MS;
    const turn = turns.at(-1), runs = turn?.prompts ?? [], stops = all.filter(b => runs.includes(b.id));
    if (turn && stops.length) {
      // The person has written on, and that is in this turn too: they want it after all.
      const on = await this.locked(async s => {
        const asked = s.batches.filter(b => b.agent === agent && !b.halt && runs.includes(b.id)), after = (b: Batch, at: string) => b.upto ? compareTs(b.upto, at) > 0 : b.first > Number(at) * 1000;
        const kept = s.batches.filter(b => stops.some(x => x.id === b.id) && asked.some(x => x.person === b.person && after(x, b.halt!)));
        if (!kept.length) return false;
        for (const b of kept) delete b.halt;
        await this.save();
        return true;
      });
      const last = this.stopped.get(agent);
      // It may take a while to end. Asked again too soon, a stop can hit the next turn.
      if (!on && !(last?.turn === turn.id && this.now() - last.at < AGAIN_MS)) { this.stopped.set(agent, { turn: turn.id, at: this.now() }); await this.o.agents.cancel(agent); }
    }
    // Not at once: its turn may only just begin. And said once, as the same key is posted once.
    else for (const b of all.filter(b => this.now() - b.sent! >= (this.o.lostMs ?? LOST_MS) / 5)) void this.o.send({ key: `busy:${b.id}`, person: b.person, thread: b.thread, text: LINES.busy }).catch(() => undefined);
    return this.now() + HALT_MS;
  }

  // What Slack shows meanwhile. Never in the way of an answer.
  private async showDue(): Promise<number | null> {
    const { working } = this.o;
    if (!working || this.hush > this.now()) return null;
    const s = await this.load(), want = new Map<string, { person: string; thread: string; status: Working }>(), waits = new Set([...this.asked.values()].map(x => x.agent));
    for (const b of s.batches) if (!b.halt) { const key = `${b.person} ${b.thread}`; if (!(b.answer ? key in s.showing : b.sent)) continue; if (want.get(key)?.status !== "processing") want.set(key, { person: b.person, thread: b.thread, status: !b.answer && waits.has(b.agent) ? "suspended" : "processing" }); }
    const now = this.now(), told = Object.entries(s.showing);
    const due = [...[...want].filter(([k, w]) => { const was = s.showing[k]; return !was || was.status !== w.status || now - was.at >= RENEW_MS; }), ...told.filter(([k]) => !want.has(k)).map(([k, w]) => [k, { ...w, status: "active" as const }] as const)];
    if (due.length && !await this.o.shows?.()) { if (told.length) await this.locked(async s => { s.showing = {}; await this.save(); }); return null; }
    for (const [key, w] of due) {
      if (!this.on) return null;
      const over = w.status === "active", since = s.showing[key]?.at;
      if (!over) await this.locked(async s => { s.showing[key] = { ...w, at: this.now() }; await this.save(); });
      const r = over && now - since! >= WORKS_MS ? "done" : await working({ person: w.person, thread: w.thread, status: w.status }).catch(() => "later" as const);
      if (r === "later") {
        // Not told yet: it is due again.
        if (!over) await this.locked(async s => { const x = s.showing[key]; if (x) { x.at = 0; await this.save(); } });
        return backoffMs(++this.missed, this.o.backoff);
      }
      this.missed = 0;
      if (r === "no") { this.hush = this.now() + WORKS_MS; await this.locked(async s => { s.showing = {}; await this.save(); }); return null; }
      if (over) await this.locked(async s => { delete s.showing[key]; await this.save(); });
    }
    const at = Object.values((await this.load()).showing).map(x => x.at);
    return at.length ? Math.max(0, Math.min(...at) + RENEW_MS - this.now()) : null;
  }

  /** Somebody else is chosen: what no agent has yet is handed back, and goes to whoever it is for now. */
  async release(keep: string | null): Promise<void> {
    await this.handBack(b => !b.sent && !b.answer && !b.chose && b.agent !== keep && !this.busy.has(b.id));
  }
  private async handBack(which: (b: Batch) => boolean): Promise<void> {
    const given = await this.locked(async s => {
      const all = s.batches.filter(which), parts = new Set(all.flatMap(b => b.parts.map(p => p.id)));
      if (!all.length) return all;
      // They may come here again at once, for another agent: not known any more, and not sent meanwhile.
      for (const b of all) b.next = this.now() + 60 * 60_000;
      s.seen = s.seen.filter(x => !parts.has(x));
      await this.save();
      return all;
    });
    if (!given.length) return;
    // First there, then gone from here: a crash in between brings a message twice, never not at all.
    await this.o.back(given.flatMap(b => b.parts));
    await this.locked(async s => { const gone = new Set(given.map(b => b.id)); s.batches = s.batches.filter(b => !gone.has(b.id)); await this.save(); });
  }

  // What the agent does itself.
  /** `thread`: undefined is the one it is answering, else the last one it got something from. Null: a new message. */
  async say(agent: string, person: string, text: string, thread: string | null | undefined): Promise<Sent> {
    const to = thread === undefined ? await this.lastThread(agent, person) : thread, key = `tool:${randomUUID()}`;
    let first: Sent | null = null;
    const pieces = split(text);
    for (let n = 0; n < pieces.length; n++) {
      const r = await this.post(`${key}:${n}`, person, to, pieces[n]!), less = smaller(r, pieces[n]!);
      if (less) { pieces.splice(n--, 1, ...less); continue; }
      if (!r.sent) return first ? { ...r, ts: first.ts } : r;
      if (to === null && r.ts) await this.began(agent, person, r.ts);
      if (!first) { first = r; await this.spoke(agent, to); }
    }
    if (first) void this.show(agent, `slack-${key}`, { state: "posted", did: "wrote", words: startOf(text), link: await this.linkOf(first) });
    return first ?? { sent: false, ts: null, refused: { code: "empty", words: "There is no text.", retry: false } };
  }
  async ask(agent: string, person: string, question: string, options: { label: string; description?: string }[], thread: string | null | undefined): Promise<Sent> {
    const to = thread === undefined ? await this.lastThread(agent, person) : thread, id = randomBytes(8).toString("hex");
    // Known before it is sent: the button can be pressed before Slack's answer is here.
    await this.locked(async s => { s.asks = [...s.asks, { id, agent, person, question, options: options.map(o => o.label), ts: null, thread: to, at: this.now() }].slice(-ASKS); await this.save(); });
    const about = options.filter(o => o.description).map(o => `${o.label}: ${o.description}`).join("\n");
    const blocks: SlackBlock[] = [words(question), ...(about ? [words(about)] : []),
      { type: "actions", elements: options.map((o, n) => ({ type: "button", action_id: `ask-${n}`, value: `ask:${id}:${n}`, text: { type: "plain_text", text: o.label } })) }];
    const r = await this.o.send({ key: `ask:${id}`, person, thread: to, text: `${question}\n${options.map(o => o.label).join(" / ")}`, blocks });
    await this.locked(async s => { if (r.sent) { const a = s.asks.find(a => a.id === id); if (a) a.ts = r.ts; } else s.asks = s.asks.filter(a => a.id !== id); await this.save(); });
    if (r.sent && to === null && r.ts) await this.began(agent, person, r.ts);
    if (r.sent) { await this.spoke(agent, to); void this.show(agent, `slack-ask-${id}`, { state: "posted", did: "asked", words: startOf(question), link: await this.linkOf(r) }); }
    return r;
  }
  /** It is in Slack already: a note that can't be written doesn't make it unsent. */
  private async began(agent: string, person: string, ts: string): Promise<void> { await this.o.began?.(agent, person, ts).catch(error => this.log("whose thread it is", error)); }
  private async spoke(agent: string, thread: string | null): Promise<void> { await this.locked(async s => { s.spoke = { ...s.spoke, [agent]: [...s.spoke[agent] ?? [], { at: this.now(), thread }].slice(-SPOKE) }; await this.save(); }); }
  async lastThread(agent: string, person: string): Promise<string | null> {
    // What was sent later still waits behind the turn that runs now.
    const s = await this.load(), last = s.where[agent];
    return s.batches.find(b => b.agent === agent && b.person === person && b.text !== undefined && !b.answer)?.thread ?? (last?.person === person ? last.thread : null);
  }

  // Tools: an open session got none when it was opened, as it wasn't chosen then.
  async giveTools(agent: string): Promise<void> {
    this.toolless.clear(); this.toolless.add(agent);
    await this.locked(async s => { if (s.told.includes(agent)) { s.told = s.told.filter(a => a !== agent); await this.save(); } });
    await this.reopen(agent).catch(error => this.log("opening the agent again", error)); }
  /** Its session opens now, with the tools; `told`: and with the rules in its instructions. */
  async opened(agent: string, told: boolean): Promise<void> {
    this.toolless.delete(agent);
    if ((await this.load()).told.includes(agent) !== told) await this.locked(async s => { s.told = [...s.told.filter(a => a !== agent), ...told ? [agent] : []]; await this.save(); });
  }
  private async reopen(agent: string): Promise<void> {
    if (!this.toolless.has(agent)) return;
    const a = await this.o.agents.get(agent);
    if (!a || a.archived || a.status === "closed") { this.toolless.delete(agent); return; }
    if (a.status !== "idle" || a.next || !this.on) return;
    this.toolless.delete(agent);
    await this.o.agents.refresh(agent);
  }

  // The answer.
  /** Paseo says a turn of `agent` is over: any agent's, so this asks nothing unless something of ours is with that agent. */
  async turnEnded(agent: string, turnId: string | null, outcome: Outcome): Promise<void> {
    if (!this.on) return;
    if (await this.has(agent)) {
      const turn = turnId ? (await this.read(agent).catch(error => { this.log("reading a turn", error); return []; })).find(t => t.id === turnId) : undefined;
      if (turn) await this.settle(agent, turn, outcome);
      if (await this.has(agent)) this.watch(agent, this.now() + (turn ? this.o.lostMs ?? LOST_MS : 0));
    }
    await this.reopen(agent);
  }
  /** It asks for a permission, or it was archived: any agent, as above. */
  async changed(agent: string): Promise<void> { if (this.on && await this.has(agent)) this.watch(agent); }
  private async has(agent: string): Promise<boolean> { return (await this.load()).batches.some(b => b.agent === agent && open(b)); }

  private async holds(agent: string, turn: Turn): Promise<boolean> { return (await this.load()).batches.some(b => b.agent === agent && open(b) && turn.prompts.includes(b.id)); }

  private async settle(agent: string, turn: Turn, outcome: Outcome | "lost"): Promise<void> {
    await this.locked(async s => {
      const ours = turn.prompts.map(id => id === null ? undefined : s.batches.find(b => b.id === id && b.agent === agent && !b.answer)), mine = ours.filter(b => b !== undefined);
      if (!mine.length) return;
      const last = mine.at(-1)!, words = outcome === "completed" ? turn.answer?.trim() : "", spoke = (s.spoke[agent] ?? []).filter(x => x.at >= turn.began);
      const alone = mine.length === ours.length && mine.every(b => b.person === last.person), posts = alone && !spoke.length && !!words;
      const line = (b: Batch): Line | null => outcome !== "completed" ? b.halt && outcome === "lost" ? "canceled" : outcome : spoke.some(x => x.thread === b.thread) ? null : posts || spoke.length ? "elsewhere" : words ? "mixed" : "silent";
      this.end(s, mine, b => posts && b === last ? { texts: split(words!), done: 0, ...turn.more ? { more: true as const } : {} } : line(b));
      await this.save();
    });
    this.answering.kick();
  }
  /** These are over. Each thread gets one thing: the answer, a line, or nothing where the agent wrote itself. */
  private end(s: State, all: Batch[], what: (b: Batch) => Batch["answer"] | Line | null): void {
    // The newest of a thread stands for it, and the one with the answer is the newest of all.
    const stands = new Set(new Map(all.map(b => [`${b.person} ${b.thread}`, b])).values()), over = new Set(all.filter(b => !stands.has(b)));
    for (const b of stands) {
      const w = what(b);
      if (w === null) { over.add(b); continue; }
      b.answer = typeof w === "string" ? { texts: [LINES[w]], done: 0, line: w } : w;
      b.tries = 0; b.parts = []; delete b.next;
    }
    s.batches = s.batches.filter(b => !over.has(b));
  }

  // Looking at an agent that has something of ours, when its turn's end alone doesn't tell.
  private watch(agent: string, at = this.now()): void {
    const w = this.watched.get(agent);
    if (w && w.at <= at) return;
    this.watched.set(agent, { at, tries: w?.tries ?? 0 });
    this.watching.kick();
  }
  private async watchDue(): Promise<number | null> {
    for (const [agent, w] of [...this.watched]) {
      if (!this.on) return null;
      if (w.at > this.now()) continue;
      this.watched.delete(agent);
      try { const next = await this.look(agent); if (next !== null) this.watch(agent, next); } catch (error) {
        this.log("looking at an agent", error);
        this.watched.set(agent, { at: this.now() + backoffMs(w.tries + 1, this.o.backoff), tries: w.tries + 1 });
      }
    }
    return this.watched.size ? Math.max(0, Math.min(...[...this.watched.values()].map(w => w.at)) - this.now()) : null;
  }
  private async read(agent: string): Promise<Turn[]> { const turns = await this.o.agents.turns(agent); this.unread.delete(agent); return turns; }
  /** Returns when to look again, null when only news from Paseo can change something. */
  private async look(agent: string): Promise<number | null> {
    if (!await this.has(agent)) return null;
    const a = await this.o.agents.get(agent);
    if (!a || a.archived) { await this.over(agent, b => !!b.sent, "gone"); return null; }
    const works = a.status === "running" || a.status === "initializing";
    let next = await this.asks(a);
    this.showing.kick();
    let turns: Turn[] = [];
    try { turns = await this.read(agent); } catch (error) {
      const failed = works ? 0 : (this.unread.get(agent) ?? 0) + 1;
      this.unread.set(agent, failed);
      if (failed < UNREADABLE) throw error;
      this.unread.delete(agent);
      await this.over(agent, b => !!b.sent, "lost");
      return next;
    }
    const again = await this.halts(agent, works, turns);
    if (again !== null) next = Math.min(next ?? Infinity, again);
    // How these ended isn't written down, only whether words are the last thing in them. The word of one that ended just now is still on its way: so not at first sight.
    for (const t of works ? turns.slice(0, -1) : turns) {
      if (!await this.holds(agent, t)) continue;
      if (!this.once.delete(t.id)) { this.once.add(t.id); next = Math.min(next ?? Infinity, this.now() + Math.min(SURE_MS, this.o.lostMs ?? LOST_MS)); continue; }
      await this.settle(agent, t, t.ended ? "completed" : "lost");
    }
    if (works || a.next) return next;
    // It does nothing, and no turn shows these: a little later they still may.
    const known = new Set(turns.flatMap(t => t.prompts)), late = this.now() - (this.o.lostMs ?? LOST_MS);
    await this.over(agent, b => !!b.sent && b.sent <= late && !known.has(b.id), "lost");
    const rest = (await this.load()).batches.filter(b => b.agent === agent && open(b) && b.sent);
    if (rest.length) next = Math.min(next ?? Infinity, Math.max(this.now() + 100, Math.min(...rest.map(b => b.sent!)) + (this.o.lostMs ?? LOST_MS)));
    return next;
  }
  private async over(agent: string, which: (b: Batch) => boolean, line: Line, /** No agent has it yet. */ early = false): Promise<void> {
    await this.locked(async s => {
      const all = s.batches.filter(b => b.agent === agent && (open(b) || early) && which(b));
      if (!all.length) return;
      this.end(s, all, b => b.halt && line === "lost" ? "canceled" : line);
      await this.save();
    });
    this.answering.kick();
  }
  /** What it waits for in Paseo is said once it has waited for a while, in each thread that waits for it. */
  private async asks(a: AgentInfo): Promise<number | null> {
    for (const [id, x] of this.asked) if (x.agent === a.id && !a.asks.includes(id)) this.asked.delete(id);
    let next: number | null = null;
    for (const id of a.asks) {
      const x = this.asked.get(id) ?? { agent: a.id, at: this.now() }, due = x.at + (this.o.tellMs ?? TELL_MS);
      this.asked.set(id, x);
      if (due > this.now()) { next = Math.min(next ?? due, due); continue; }
      const waits = new Map((await this.load()).batches.filter(b => b.agent === a.id && open(b) && b.sent).map(b => [`${b.person} ${b.thread}`, b]));
      for (const b of waits.values()) {
        const r = await this.o.send({ key: `asks:${id}:${b.thread}`, person: b.person, thread: b.thread, text: LINES.asks });
        if (!r.sent && r.refused?.retry) throw new Error(r.refused.words);
      }
    }
    return next;
  }

  // The loops: each does what is due and says when to come back.
  /** Being made or sent right now. */
  private readonly busy = new Set<string>();
  private async sendDue(): Promise<number | null> {
    const held = new Set<string>();
    let next: number | null = null;
    const later = (at: number) => { next = Math.min(next ?? at, at); };
    for (const b of (await this.load()).batches.filter(b => !b.sent && !b.answer)) {
      if (!this.on) return null;
      if (held.has(b.agent)) continue;
      const due = b.next ?? (b.now || b.closed ? 0 : Math.min(b.last + this.collect.quiet, b.first + this.collect.most));
      if (due > this.now()) { later(due); if (b.tries && b.tries < HOLDS) held.add(b.agent); continue; }
      this.busy.add(b.id);
      try { await this.sendOne(b.id); } catch (error) {
        held.add(b.agent);
        later(await this.failed(b.id, error, async () => {
          const a = await this.o.agents.get(b.agent).catch(() => undefined);
          if (a !== null && !a?.archived) return false;
          await this.gone(b.id);
          return true;
        }));
      } finally { this.busy.delete(b.id); }
    }
    return next === null ? null : Math.max(0, next - this.now());
  }
  private async sendOne(id: string): Promise<void> {
    const b = await this.locked(async s => { const b = s.batches.find(b => b.id === id); if (b && !b.closed) { b.closed = true; await this.save(); } return b && { ...b }; });
    if (!b) return;
    const text = b.text ?? await this.compose(b);
    if ((await this.load()).batches.find(x => x.id === id)?.halt && b.text === undefined) return this.over(b.agent, x => x.id === id, "canceled", true);
    if (b.text === undefined) await this.locked(async s => { const x = s.batches.find(x => x.id === id); if (x) { x.text = text; s.where = { ...s.where, [b.agent]: { person: b.person, thread: b.thread } }; await this.save(); } });
    await this.o.agents.send(b.agent, text, b.id);
    // Its turn may be over already, and this gone with it.
    await this.locked(async s => { const x = s.batches.find(x => x.id === id); if (x) { x.sent = this.now(); x.parts = []; x.tries = 0; delete x.next; await this.save(); } });
    // It may be waiting for a permission already, or stopped meanwhile.
    this.watch(b.agent, this.now() + ((await this.load()).batches.find(x => x.id === id)?.halt ? 0 : this.o.lostMs ?? LOST_MS));
  }
  /** The agent isn't there any more. Its messages wait for whoever is chosen next. */
  private async gone(id: string): Promise<void> {
    const b = (await this.load()).batches.find(b => b.id === id);
    if (!b) return;
    if (!b.chose) return this.handBack(x => x.id === id);
    await this.o.send({ key: `gone:${b.id}`, person: b.person, thread: b.thread, text: "The agent that asked this isn't there any more, so nobody got your answer." });
    await this.locked(async s => { s.batches = s.batches.filter(x => x.id !== id); await this.save(); });
  }
  private async answerDue(): Promise<number | null> {
    let next: number | null = null;
    for (const b of (await this.load()).batches.filter(b => b.answer)) {
      if (!this.on) return null;
      if ((b.next ?? 0) > this.now()) { next = Math.min(next ?? Infinity, b.next!); continue; }
      try {
        for (let n = b.answer!.done; n < b.answer!.texts.length; n++) {
          const { line } = b.answer!, r = line ? await this.o.send({ key: `line:${b.id}`, person: b.person, thread: b.thread, text: b.answer!.texts[n]! }) : await this.post(`answer:${b.id}:${n}`, b.person, b.thread, b.answer!.texts[n]!);
          if (!r.sent && r.refused?.retry) throw new Error(r.refused.words);
          if (!r.sent) {
            this.o.log?.(`${line ? "a line" : "an answer"} wasn't posted: ${r.refused?.words ?? "refused"}`);
            if (line) break;
            const less = smaller(r, b.answer!.texts[n]!);
            if (less) { await this.locked(async () => { b.answer!.texts.splice(n, 1, ...less); await this.save(); }); n--; continue; }
            await this.locked(async () => { b.answer = { texts: [LINES[n ? "cut" : "refused"]], done: 0, line: n ? "cut" : "refused", why: r.refused?.code ?? "", link: b.answer!.link }; await this.save(); });
            n = -1; continue;
          }
          const link = n || line ? b.answer!.link : await this.linkOf(r);
          await this.locked(async () => { b.answer!.done = n + 1; b.answer!.link = link; await this.save(); });
        }
        await this.showAnswer(b);
        await this.locked(async s => { s.batches = s.batches.filter(x => x.id !== b.id); await this.save(); });
      } catch (error) {
        if (!b.tries && !b.answer?.line) void this.show(b.agent, `slack-answer-${b.id}`, { state: "trying", did: "answered", words: null, link: null });
        next = Math.min(next ?? Infinity, await this.failed(b.id, error));
      }
    }
    return next === null ? null : Math.max(0, next - this.now());
  }
  private async showAnswer(b: Batch): Promise<void> {
    const { line, texts, more, why, link = null } = b.answer!, about = line && WHY[line];
    if (about === null) return;
    await this.show(b.agent, `slack-answer-${b.id}`, line ? { state: "not", did: "answered", words: `${about}${why === undefined ? "" : reasonOf(why)}.`, link } : { state: "posted", did: "answered", words: more ? startOf(texts[0]!) : null, link });
  }
  /** Never in the way of what goes to Slack. */
  private async show(agent: string, id: string, row: PostedRow): Promise<void> { await this.o.show?.(agent, id, row).catch(error => this.log("a row in the chat", error)); }
  private async linkOf(r: Sent): Promise<string | null> { return r.dm && r.ts ? this.o.link(r.dm, r.ts).catch(() => null) : null; }
  /** One failure more. Returns when to try again. */
  private async failed(id: string, error: unknown, over?: () => Promise<boolean>): Promise<number> {
    this.log("an agent's messages", error);
    if (await over?.()) return this.now();
    const b = await this.locked(async s => { const b = s.batches.find(b => b.id === id); if (!b) return null; b.tries++; b.next = this.now() + backoffMs(b.tries, this.o.backoff); await this.save(); return { ...b }; });
    if (!b) return this.now();
    if (!b.answer && this.now() - b.first > (this.o.tellMs ?? TELL_MS)) void this.o.send({ key: `waiting:${b.id}`, person: b.person, thread: b.thread, text: "I have this, but I can't reach the agent right now. I'll pass it on as soon as I can." }).catch(() => undefined);
    return b.next!;
  }

  /** As markdown, which agents write. A Slack that doesn't know that block gets the same words as they are. */
  private async post(key: string, person: string, thread: string | null, text: string): Promise<Sent> {
    const r = await this.o.send({ key, person, thread, text, blocks: [{ type: "markdown", text }] });
    return r.sent || !/^invalid_blocks/.test(r.refused?.code ?? "") ? r : this.o.send({ key, person, thread, text });
  }

  /** The prompt: the person's words first (shared/message.ts). */
  private async compose(b: Batch): Promise<string> {
    const rules = !(await this.load()).told.includes(b.agent);
    // A press kept from before an update has neither its message nor its link.
    if (b.chose) return promptOf([[b.chose.label, parts.pressed(b.chose.question), parts.from(b.chose.link ?? null, b.chose.ts ?? b.thread)].join("\n\n")], rules);
    const messages: string[] = [];
    for (const d of b.parts) messages.push([...await this.describe(d), parts.from(d.link ?? null, d.ts)].join("\n\n"));
    return promptOf(messages, rules);
  }
  private async describe(d: ChatMessage): Promise<string[]> {
    const out: string[] = [];
    if (d.text) out.push(readable(d.text).trim());
    for (const [n, f] of d.forwards.entries()) {
      out.push(parts.forward({ ...f, text: readable(f.text) }));
      for (const p of d.pictures.filter(p => p.forward === n)) out.push(parts.picture(p.name, await this.first(p.sources, p.name, p.type), true));
    }
    for (const p of d.pictures.filter(p => p.forward === undefined)) out.push(parts.picture(p.name, await this.first(p.sources, p.name, p.type)));
    if (d.clip) {
      const f = await this.first(d.clip.sources, d.clip.name, d.clip.type), said = "why" in f ? null : await this.o.hear(f.path).catch(error => { this.log("a voice clip", error); return null; });
      out.push(parts.clip(d.clip, "why" in f ? f : said ? { said } : { path: f.path, ...said === "" ? { silent: true } : {} }));
    }
    const doubt = d.pictures.some(p => p.unchecked), heard = !!d.clip?.unchecked;
    if (doubt || heard) out.push(parts.unchecked(doubt, heard));
    if (d.undelivered.length) out.push(parts.missing(d.undelivered));
    if (d.late) out.push(parts.late(d.at));
    return out;
  }
  private async first(sources: FileSource[], name: string, type: string): Promise<{ path: string } | { why: string }> {
    let why = "";
    for (const s of sources) { const f = await this.o.path(s, name, type); if ("path" in f) return f; why ||= f.why; }
    return { why };
  }

  private log(what: string, error: unknown): void { this.o.log?.(`${what}: ${String((error as Error)?.message ?? error).slice(0, 200)}`); }
  private locked<T>(fn: (s: State) => Promise<T>): Promise<T> {
    const run = this.lock.then(async () => fn(await this.load())).catch(error => { this.state = null; throw error; });
    this.lock = run.catch(() => undefined);
    return run;
  }
  private async load(): Promise<State> {
    if (this.state) return this.state;
    const kept = await readJson<State>(this.o.file);
    return this.state ??= { ...empty(), ...kept };
  }
  private async save(): Promise<void> { await writeFileAtomic(this.o.file, JSON.stringify(this.state)); this.showing.kick(); }
}
export const agentChatFile = (directory: string) => join(directory, "agent-chat.json");

/** Runs `step` again whenever it is kicked or its time has come; one at a time. `step` says how long to wait, null for nothing left. */
class Loop {
  private on = false;
  private again = false;
  private running: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private readonly step: () => Promise<number | null>;
  private readonly log?: (line: string) => void;
  constructor(step: () => Promise<number | null>, log?: (line: string) => void) { this.step = step; this.log = log; }
  start(): void { this.on = true; this.kick(); }
  async stop(): Promise<void> { this.on = false; this.wake?.(); await Promise.race([this.running, new Promise(r => { const t = setTimeout(r, 2_000); (t as { unref?: () => void }).unref?.(); })]); }
  kick(): void {
    if (!this.on) return;
    this.again = true; this.wake?.();
    this.running ??= this.run().finally(() => { this.running = null; if (this.again) this.kick(); });
  }
  private async run(): Promise<void> {
    while (this.on) {
      this.again = false;
      const wait = await this.step().catch(error => { this.log?.(`agent chat: ${String((error as Error)?.message ?? error)}`); return 5_000; });
      if (this.again) continue;
      if (wait === null) return;
      await new Promise<void>(resolve => { const done = () => { clearTimeout(timer); this.wake = null; resolve(); }; const timer = setTimeout(done, Math.min(wait, 2 ** 31 - 1)); this.wake = done; if (!this.on || this.again) done(); });
    }
  }
}

/** With the agent, and not over. */
const open = (b: Batch): boolean => b.text !== undefined && !b.answer;
const words = (text: string): SlackBlock => ({ type: "section", text: { type: "plain_text", text: text.slice(0, 3_000) } });
/** Slack's own writing as an agent reads it: links as markdown, names for what Slack names, and no `&lt;`. */
export const readable = (text: string): string => text
  .replace(/<((?:https?|mailto):[^|>]+)\|([^>]+)>/g, (_m, url: string, label: string) => label === url || url === `mailto:${label}` || url.endsWith(`//${label}`) ? url.replace(/^mailto:/, "") : `[${label}](${url})`)
  .replace(/<((?:https?|mailto):[^>]+)>/g, "$1")
  .replace(/<([@#])[A-Z0-9]+\|([^>]+)>/g, "$1$2").replace(/<!(?:subteam|date)\^[^|>]*\|([^>]+)>/g, "$1").replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, "@$1")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** In pieces Slack takes, cut between paragraphs, else lines, else anywhere. A code block that is cut is closed and opened again. */
export function split(text: string, max = MARKDOWN_MAX): string[] {
  const out: string[] = [];
  let left = text.trim();
  while (left.length > max) {
    const room = left.slice(0, max - 100), at = [room.lastIndexOf("\n\n"), room.lastIndexOf("\n"), room.lastIndexOf(" ")].find(n => n > max / 2) ?? room.length;
    let piece = left.slice(0, at);
    left = left.slice(at).replace(/^\s*\n/, "");
    const fences = piece.match(/^```.*$/gm) ?? [];
    if (fences.length % 2) { piece += "\n```"; left = `${fences.at(-1)!.slice(0, 40)}\n${left}`; }
    out.push(piece);
  }
  if (left) out.push(left);
  return out;
}
