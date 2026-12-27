import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { backoffMs } from "./backoff.ts";
import { readIfThere, writeFileAtomic } from "./files-atomic.ts";
import { compareTs } from "./ts.ts";
import type { SlackBlock } from "./slack-api.ts";
import type { SendInput } from "./out.ts";
import type { ChatDelivery, ChatMessage, ChatPress, FileSource, Refusal } from "../shared/contract.ts";

/**
 * An agent as the one who gets the messages (docs/design.md, "An agent gets the messages").
 *
 * - **Collecting.** What somebody writes in one go reaches the agent as one prompt: `quiet` after the last message, `most`
 *   after the first at the latest. It is on disk before the inbox lets go of it.
 * - **Sent once.** The prompt's text and id are written down before it is sent and stay the same at every try, and Paseo
 *   takes one id only once.
 * - **The answer.** The last message of a turn goes into the thread by itself only if everything that was asked in that turn
 *   came from Slack, from one person. Anything else in it, or a turn that can't be read: nothing is posted. Neither is it
 *   when the agent used `slack_send` or `slack_ask` in that turn: it has spoken for itself.
 */
export type AgentInfo = { id: string; title: string; status: string; archived: boolean; project: string | null; /** Another turn is about to start. */ next: boolean };
/** `prompts`: the message id of everything that was asked in it, null for what has none (another agent, a schedule, Paseo itself). */
export type Turn = { id: string; began: number; prompts: (string | null)[]; answer: string | null; /** The answer is the last thing in it. */ ended: boolean };
/** Paseo, as far as this needs it (server/paseo.ts). Every call throws when Paseo can't be asked. */
export type Agents = {
  get(id: string): Promise<AgentInfo | null>;
  list(): Promise<AgentInfo[]>;
  /** Waits behind a running turn. The same `messageId` twice counts once. */
  send(id: string, text: string, messageId: string): Promise<void>;
  /** The newest turns, oldest first. */
  turns(id: string): Promise<Turn[]>;
  /** Opens its session again, so it gets its tools. Ends a running turn. */
  refresh(id: string): Promise<void>;
};
export type Outcome = "completed" | "failed" | "canceled";
type Sent = { sent: boolean; ts: string | null; refused?: Refusal };
export type AgentChatOptions = {
  file: string;
  agents: Agents;
  /** A file of a message, on this computer, with an ending a program goes by. */
  path: (source: FileSource, name: string, type: string) => Promise<{ path: string } | { why: string }>;
  /** A voice clip's words, or null when nothing here can turn it into text. */
  hear: (path: string) => Promise<string | null>;
  send: (i: SendInput) => Promise<Sent>;
  edit: (i: { person: string; ts: string; text: string; blocks: SlackBlock[] }) => Promise<unknown>;
  /** The agent is gone: these go back to wait for whoever is chosen next. */
  back: (deliveries: ChatDelivery[]) => Promise<void>;
  now?: () => number;
  collect?: { quiet: number; most: number };
  backoff?: { min: number; max: number };
  tellMs?: number;
  log?: (line: string) => void;
};

type Batch = {
  /** Also the prompt's message id. */
  id: string; agent: string; person: string; app: string;
  /** Where the answer goes. `top`: written outside a thread, so it goes under the newest of them. */
  thread: string; top: boolean;
  parts: ChatMessage[]; /** For a pressed button: what was asked and chosen. */ chose?: { question: string; label: string };
  first: number; last: number; now?: true;
  /** From here on nothing is added to it. */
  closed?: true; text?: string; sent?: true; tries: number; next?: number;
  answer?: { texts: string[]; done: number };
};
type Ask = { id: string; agent: string; person: string; question: string; options: string[]; ts: string | null; thread: string | null; chosen?: number; at: number };
type State = { version: 1; batches: Batch[]; asks: Ask[]; /** When each agent last wrote to Slack with a tool. */ spoke: Record<string, number>; /** The thread each agent got something from last. */ where: Record<string, { person: string; thread: string }>; seen: string[] };
const empty = (): State => ({ version: 1, batches: [], asks: [], spoke: {}, where: {}, seen: [] });

const COLLECT = { quiet: 3_000, most: 30_000 }, TELL_MS = 60_000, KEEP_MS = 7 * 24 * 60 * 60_000, SEEN = 1000, ASKS = 200;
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
  /** Open sessions that still have to be opened again for their tools. */
  private readonly toolless = new Set<string>();
  constructor(o: AgentChatOptions) {
    this.o = o; this.now = o.now ?? Date.now; this.collect = o.collect ?? COLLECT;
    this.sending = new Loop(() => this.sendDue(), o.log); this.answering = new Loop(() => this.answerDue(), o.log);
  }

  /** Until this is called nothing is read, and `turnEnded` does nothing. */
  async start(): Promise<void> {
    if (this.on) return;
    this.on = true;
    this.sending.start(); this.answering.start();
    await this.locked(async s => {
      const old = this.now() - KEEP_MS, kept = s.batches.filter(b => !b.sent || b.last > old);
      if (kept.length !== s.batches.length) { s.batches = kept; await this.save(); }
    });
    await this.missed().catch(error => this.log("looking for missed answers", error));
  }
  async stop(): Promise<void> { this.on = false; await Promise.all([this.sending.stop(), this.answering.stop()]); await this.lock.catch(() => undefined); }
  async forget(person?: string): Promise<void> {
    await this.locked(async () => {
      const s = await this.load();
      this.state = person ? { ...s, batches: s.batches.filter(b => b.person !== person), asks: s.asks.filter(a => a.person !== person) } : empty();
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
      if (top) b.thread = b.parts.at(-1)!.ts;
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
        s.batches.push({ id, agent: a.agent, person: a.person, app: d.app, thread: a.thread ?? d.ts, top: false, parts: [], chose: { question: a.question, label: a.options[n]! }, first: now, last: now, now: true, tries: 0 });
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

  /** Somebody else is chosen: what no agent has yet is handed back. */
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
    for (const [n, piece] of split(text).entries()) {
      const r = await this.post(`${key}:${n}`, person, to, piece);
      if (!r.sent) return first ? { ...r, ts: first.ts } : r;
      if (!first) { first = r; await this.spoke(agent); }
    }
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
    if (r.sent) await this.spoke(agent);
    return r;
  }
  private async spoke(agent: string): Promise<void> { await this.locked(async s => { s.spoke = { ...s.spoke, [agent]: this.now() }; await this.save(); }); }
  private async lastThread(agent: string, person: string): Promise<string | null> {
    // What was sent later still waits behind the turn that runs now.
    const s = await this.load(), last = s.where[agent];
    return s.batches.find(b => b.agent === agent && b.person === person && b.text !== undefined && !b.answer)?.thread ?? (last?.person === person ? last.thread : null);
  }

  // Tools: an open session got none when it was opened, as it wasn't chosen then.
  async giveTools(agent: string): Promise<void> { this.toolless.clear(); this.toolless.add(agent); await this.reopen(agent).catch(error => this.log("opening the agent again", error)); }
  /** Its session opens now, with the tools. */
  opened(agent: string): void { this.toolless.delete(agent); }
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
    if (turnId && (await this.load()).batches.some(b => b.agent === agent && b.text !== undefined && !b.answer)) {
      const turn = (await this.o.agents.turns(agent)).find(t => t.id === turnId);
      if (turn) await this.settle(agent, turn, outcome);
    }
    await this.reopen(agent);
  }
  private async settle(agent: string, turn: Turn, outcome: Outcome): Promise<void> {
    await this.locked(async s => {
      const ours = turn.prompts.map(id => id === null ? undefined : s.batches.find(b => b.id === id && b.agent === agent && !b.answer)), mine = ours.filter(b => b !== undefined);
      if (!mine.length) return;
      const last = mine.at(-1)!;
      const alone = mine.length === ours.length && mine.every(b => b.person === last.person), spoke = (s.spoke[agent] ?? 0) >= turn.began;
      const text = !alone || spoke ? null : outcome === "completed" ? turn.answer?.trim() : outcome === "failed" ? "Something went wrong before I had an answer. Open Paseo to see what." : "I was stopped before I had an answer.";
      s.batches = s.batches.filter(b => !mine.includes(b) || (b === last && !!text));
      if (text) { last.answer = { texts: split(text), done: 0 }; last.tries = 0; delete last.next; }
      await this.save();
    });
    this.answering.kick();
  }
  /** Turns that ended while this plugin wasn't there. */
  private async missed(): Promise<void> {
    const s = await this.load();
    for (const agent of new Set(s.batches.filter(b => b.text !== undefined && !b.answer).map(b => b.agent))) {
      const a = await this.o.agents.get(agent);
      if (!a) continue;
      const turns = await this.o.agents.turns(agent);
      if (a.status === "running" || a.status === "initializing") turns.pop();
      // How it ended isn't written down: without words at its end it was cut off.
      for (const t of turns) await this.settle(agent, t, t.ended ? "completed" : "canceled");
    }
  }

  // The two loops: each does what is due and says when to come back.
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
    if (b.text === undefined) await this.locked(async s => { const x = s.batches.find(x => x.id === id); if (x) { x.text = text; s.where = { ...s.where, [b.agent]: { person: b.person, thread: b.thread } }; await this.save(); } });
    await this.o.agents.send(b.agent, text, b.id);
    // Its turn may be over already, and this gone with it.
    await this.locked(async s => { const x = s.batches.find(x => x.id === id); if (x) { x.sent = true; x.parts = []; x.tries = 0; delete x.next; await this.save(); } });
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
          const r = await this.post(`answer:${b.id}:${n}`, b.person, b.thread, b.answer!.texts[n]!);
          if (!r.sent && r.refused?.retry) throw new Error(r.refused.words);
          if (!r.sent) { this.o.log?.(`an answer wasn't posted: ${r.refused?.words ?? "refused"}`); break; }
          await this.locked(async () => { b.answer!.done = n + 1; await this.save(); });
        }
        await this.locked(async s => { s.batches = s.batches.filter(x => x.id !== b.id); await this.save(); });
      } catch (error) { next = Math.min(next ?? Infinity, await this.failed(b.id, error)); }
    }
    return next === null ? null : Math.max(0, next - this.now());
  }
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

  /** The prompt. Its first line never starts with "/", so nothing written in Slack is read as a command. */
  private async compose(b: Batch): Promise<string> {
    const how = `Your last message in this turn is posted there as the answer, unless you use slack_send or slack_ask, or something other than Slack writes to you meanwhile. Then answer with slack_send.`;
    if (b.chose) return `From Slack (thread ${b.thread}): the answer to your question "${b.chose.question}" is: ${b.chose.label}\n${how}`;
    const parts: string[] = [];
    for (const d of b.parts) parts.push(await this.describe(d));
    return `From Slack (thread ${b.thread}). ${how}\n\n${parts.join("\n\n")}`;
  }
  private async describe(d: ChatMessage): Promise<string> {
    const out: string[] = [];
    if (d.late) out.push(`(Written ${new Date(d.at).toISOString()}, passed on late.)`);
    if (d.text) out.push(readable(d.text));
    for (const [n, f] of d.forwards.entries()) {
      out.push(`Forwarded, somebody else's words${f.by ? `, by ${f.by}` : ""}${f.where ? ` in ${f.where}` : ""}${f.at ? `, ${new Date(f.at).toISOString()}` : ""}:\n${readable(f.text).split("\n").map(l => `> ${l}`).join("\n")}${f.cut ? `\n(${f.cut} more characters left out.)` : ""}`);
      for (const p of d.pictures.filter(p => p.forward === n)) out.push(await this.picture(p));
    }
    for (const p of d.pictures.filter(p => p.forward === undefined)) out.push(await this.picture(p));
    if (d.clip) {
      const f = await this.first(d.clip.sources, d.clip.name, d.clip.type), who = d.clip.theirs ? "Voice clip, recorded by somebody else" : "Voice clip";
      if ("why" in f) out.push(`${who}: couldn't be loaded. ${f.why}`);
      else { const said = await this.o.hear(f.path).catch(error => { this.log("a voice clip", error); return null; }); out.push(said ? `${who}, as text: ${said}` : said === "" ? `${who}: nothing is said in it. ${f.path}` : `${who}, not turned into text: ${f.path}`); }
    }
    if (d.undelivered.length) out.push(`Not passed on: ${d.undelivered.join("; ")}.`);
    return out.join("\n\n");
  }
  private async picture(p: { sources: FileSource[]; name: string; type: string }): Promise<string> {
    const f = await this.first(p.sources, p.name, p.type);
    return "path" in f ? `Picture "${p.name}": ${f.path}` : `Picture "${p.name}": couldn't be loaded. ${f.why}`;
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
    const text = await readIfThere(this.o.file);
    return this.state ??= text === null ? empty() : { ...empty(), ...JSON.parse(text) as State };
  }
  private async save(): Promise<void> { await writeFileAtomic(this.o.file, JSON.stringify(this.state)); }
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

const words = (text: string): SlackBlock => ({ type: "section", text: { type: "plain_text", text: text.slice(0, 3_000) } });
/** Slack's own writing as an agent reads it: links as links, and no `&lt;`. */
export const readable = (text: string): string => text
  .replace(/<((?:https?|mailto):[^|>]+)\|([^>]+)>/g, (_m, url: string, label: string) => label === url || url === `mailto:${label}` || url.endsWith(`//${label}`) ? url.replace(/^mailto:/, "") : `${label} (${url})`)
  .replace(/<((?:https?|mailto):[^>]+)>/g, "$1")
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
