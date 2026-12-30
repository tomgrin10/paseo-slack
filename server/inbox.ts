import { join } from "node:path";
import { backoffMs, sleep } from "./backoff.ts";
import { readJson, writeFileAtomic } from "./files-atomic.ts";
import { compareTs, laterTs, msTs, tsMs } from "./ts.ts";
import { withSlackRetries, type SlackApi, type SlackMessage } from "./slack-api.ts";
import type { ChatDelivery, Handled } from "../shared/contract.ts";

/**
 * Every message on its way from Slack to whoever takes it, each with its person (docs/design.md, "Nothing lost, nothing twice").
 *
 * - **Saved before the ack**, kept until the taker says it saved it, tried again with growing waits until then.
 * - **Known by its DM and `ts`**, however it came: live, sent again by Slack, or read back.
 * - **Reading back.** While connected, everything arrives, so `mark` moves along with the newest message. A gap (a new
 *   connection, a restart, a move) stops it; after the next hello the DM's history since `mark` is read, at most a day,
 *   and only then `mark` moves on. New messages wait for that (at most `HOLD_MS`), so the order stays.
 * - **Older than `mark` but unknown** is the one case where it can't tell from its own notes. There an answer of the app
 *   after it in the thread means it was handled, and it stays out.
 * - **Two ways not to be taken.** The taker is away or doesn't answer: everything for it waits, in order (`lane`), and what is
 *   for somebody else goes on. It is there and refuses
 *   this one (`Refused`): after `REFUSALS` tries the ones behind it go on, and this one is tried again ever more rarely,
 *   until it is taken or the person lets it go.
 */
export class Refused extends Error {}
export type Entry = { id: string; person: string; delivery: ChatDelivery; at: number; tries: number; error?: string; /** The person was told it is waiting. */ told?: true;
  /** Times the taker refused it. From `REFUSALS` on it is set aside: tried again at `again`, and nothing waits for it. */ refusals?: number; again?: number;
  /** It was set aside, and then another one was chosen: it goes to that one, whoever is in its thread. */ anew?: true; /** Whom the person was told it waits for. */ lane?: string };
type PersonInbox = { dm: string | null; mark: string | null; seen: string[]; threads: { root: string; at: string }[] };
type State = { version: 1; app: string; people: Record<string, PersonInbox>; entries: Entry[]; presses: string[] };

export type InboxOptions = {
  file: string;
  now?: () => number;
  /** The taker saved it. A throw: tried again. */
  deliver: (entry: Entry) => Promise<void>;
  /** Whom it is for: only what is for the same one waits behind it. */
  lane?: (entry: Entry) => Promise<string>;
  /** The Web API with the bot token, or null when there is none. */
  api: () => Promise<SlackApi | null>;
  /** A message read back, as a delivery; null when it isn't one of the person's (the app's own, an edit, a code). */
  read: (message: SlackMessage, person: string, dm: string) => ChatDelivery | null;
  /** Waiting for longer than `tellMs`: said once, in the DM. */
  waiting?: (entry: Entry) => Promise<void>;
  /** Set aside because the taker refuses it. Called at each refusal from then on: say it once per message. */
  refused?: (entry: Entry) => Promise<void>;
  /** A step was reached (tests stop the process here). */
  at?: (step: string) => void;
  log?: (line: string) => void;
  backoff?: { min: number; max: number };
  /** How long until a message that is set aside is tried again, growing. */
  asideMs?: { min: number; max: number };
  tellMs?: number;
  holdMs?: number;
};

export const DAY_MS = 24 * 60 * 60_000;
/** How far behind `mark` the history is read again: Slack may deliver two messages the other way round. */
const OVERLAP_MS = 2 * 60_000;
/** Tries of one message that the taker refuses before the ones behind it go on. */
export const REFUSALS = 5;
const ASIDE_MS = { min: 60_000, max: 60 * 60_000 };
const HOLD_MS = 20_000, TELL_MS = 60_000;
const SEEN_KEPT = 1000, THREADS_KEPT = 200, THREADS_READ = 20, THREAD_DAYS = 7;

export class Inbox {
  private readonly o: InboxOptions;
  private readonly now: () => number;
  private readonly backoff: { min: number; max: number };
  private state: State | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private draining: Promise<void> | null = null;
  private again = false;
  private stopped = true;
  private wake: (() => void) | null = null;
  /** Who is away, by lane: how often it was tried, and when to try again. */
  private readonly away = new Map<string, { failures: number; until: number }>();
  /** A gap in the connection not read back yet. A fresh process doesn't know what it missed. */
  private gap = true;
  private round = 0;
  private held: Promise<void> | null = null;
  private free: (() => void) | null = null;
  private readonly tellTimers = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(o: InboxOptions) { this.o = o; this.now = o.now ?? Date.now; this.backoff = o.backoff ?? { min: 1_000, max: 60_000 }; }

  start(): void { this.stopped = false; this.kick(); }
  async stop(): Promise<void> {
    this.stopped = true; this.round++;
    for (const timer of this.tellTimers.values()) clearTimeout(timer);
    this.tellTimers.clear();
    this.wake?.();
    await Promise.race([this.draining, sleep(2_000)]);
    await this.lock.catch(() => undefined);
  }

  async waitingCount(): Promise<{ count: number; oldest: number | null; error: string | null; refused: number; /** The first that waits, and the first that was refused. */ first: Entry | null; firstRefused: Entry | null }> {
    const { entries } = await this.load(), waiting = entries.filter(e => !aside(e));
    return { count: waiting.length, oldest: waiting[0]?.at ?? null, error: waiting[0]?.error ?? null, refused: entries.length - waiting.length, first: waiting[0] ?? null, firstRefused: entries.find(aside) ?? null };
  }
  /** The taker started again, or it is another one now (`other`): what was set aside is tried at once. */
  async retry(other = false): Promise<void> {
    await this.locked(async s => {
      if (!s.entries.some(e => e.refusals)) return;
      for (const e of s.entries) { if (other) { if (aside(e)) e.anew = true; delete e.refusals; } delete e.again; }
      await this.save();
    });
    this.kick();
  }
  /** Taken once, and handed back: whoever got them can't pass them on. They wait again, in their old place. */
  async back(deliveries: ChatDelivery[]): Promise<void> {
    await this.locked(async s => {
      for (const d of deliveries) if (!s.entries.some(e => e.id === d.id)) this.enter(s, d);
      await this.save();
    });
    this.kick();
  }
  /** The person lets go of what is set aside. */
  async letGo(): Promise<void> { await this.locked(async s => { s.entries = s.entries.filter(e => !aside(e)); await this.save(); }); this.kick(); }
  /** Everything of `app`; another app's notes say nothing about this one. */
  async use(app: string): Promise<void> { await this.locked(async s => { if (s.app !== app) { this.state = { version: 1, app, people: {}, entries: [], presses: [] }; await this.save(); } }); }
  /** A person's place to read on from, as another owner of the app left it. */
  async adopt(person: string, dm: string | null, handled: Handled): Promise<void> {
    await this.locked(async s => {
      const p = this.person(s, person);
      p.dm = dm ?? p.dm;
      p.mark = laterTs(p.mark, handled.mark);
      p.seen = [...new Set([...p.seen, ...handled.seen])].sort(compareTs).slice(-SEEN_KEPT);
      for (const root of handled.threads) this.thread(p, root, root);
      await this.save();
    });
  }
  async handled(person: string): Promise<Handled> {
    const p = (await this.load()).people[person];
    return p ? { mark: p.mark, seen: p.seen, threads: p.threads.slice(-50).map(t => t.root) } : { mark: null, seen: [], threads: [] };
  }
  async dm(person: string): Promise<string | null> { return (await this.load()).people[person]?.dm ?? null; }
  /** Read for good without a delivery: the one-time code. The person's DM is known from here on. */
  async consumed(person: string, dm: string, ts: string): Promise<void> {
    await this.locked(async s => { const p = this.person(s, person); p.dm = dm; this.saw(p, ts); p.mark = laterTs(p.mark, ts); await this.save(); });
  }
  async forget(person?: string): Promise<void> {
    await this.locked(async s => { if (person) { delete s.people[person]; s.entries = s.entries.filter(e => e.person !== person); } else this.state = { version: 1, app: "", people: {}, entries: [], presses: [] }; await this.save(); });
  }

  /** Saved once this returns. */
  async take(d: ChatDelivery): Promise<void> {
    const fresh = await this.locked(async s => {
      const p = this.person(s, d.person.id);
      if (!this.add(s, p, d)) return false;
      if (!this.gap && d.kind === "message") p.mark = laterTs(p.mark, d.ts);
      await this.save();
      return true;
    });
    this.o.at?.("saved");
    if (fresh) this.kick();
  }

  /** The connection ended: from here on messages may be missing. */
  closed(): void { this.gap = true; this.round++; this.free?.(); }

  /** Called with the hello itself, before anything can arrive: new messages wait until the older ones are read back, for a while. */
  hold(): void {
    if (this.held) return;
    const held = this.held = Promise.race([new Promise<void>(r => { this.free = r; }), sleep(this.o.holdMs ?? HOLD_MS)]);
    void held.then(() => { if (this.held === held) { this.held = null; this.free = null; this.kick(); } });
  }

  /**
   * After every hello: what came while nobody listened. True once every person's DM is read; false when the connection
   * ended first. A failure is tried again as long as the connection lasts.
   */
  async catchUp(): Promise<boolean> {
    const round = ++this.round;
    this.gap = true;
    this.hold();
    try {
      for (let failures = 0; ;) {
        if (this.stopped || round !== this.round) return false;
        try {
          const people = Object.entries((await this.load()).people);
          for (const [id, p] of people) if (p.dm && p.mark) await this.readBack(id, p.dm, p.mark, round);
          return await this.locked(async s => {
            if (round !== this.round) return false;
            this.gap = false;
            for (const p of Object.values(s.people)) if (p.mark) p.mark = laterTs(p.mark, p.seen.at(-1) ?? null);
            await this.save();
            return true;
          });
        } catch (error) {
          this.o.log?.(`reading back failed: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
          await sleep(backoffMs(++failures, this.backoff));
        }
      }
    } finally { if (round === this.round) this.free?.(); }
  }

  private async readBack(person: string, dm: string, mark: string, round: number): Promise<void> {
    const api = await this.o.api();
    if (!api) throw new Error("There is no bot token.");
    const stopped = () => this.stopped || round !== this.round;
    const ask = <T>(fn: () => Promise<T>) => withSlackRetries(fn, { minMs: this.backoff.min, stopped });
    const oldest = msTs(Math.max(tsMs(mark) - OVERLAP_MS, this.now() - DAY_MS));
    const found = new Map<string, SlackMessage>(), threads = new Map<string, SlackMessage[]>();
    const thread = async (root: string) => {
      if (threads.has(root) || stopped()) return threads.get(root) ?? [];
      const all = await ask(() => api.replies({ channel: dm, ts: root, oldest }));
      threads.set(root, all);
      for (const m of all) if (compareTs(m.ts, oldest) > 0) found.set(m.ts, m);
      return all;
    };
    for (const m of await ask(() => api.history({ channel: dm, oldest }))) { found.set(m.ts, m); if (m.reply_count) await thread(m.ts); }
    // A reply isn't in the DM's own list, and its first message may be older than the gap: the newest known threads are asked.
    const known = (await this.load()).people[person]?.threads ?? [];
    for (const t of known.filter(t => tsMs(t.at) > this.now() - THREAD_DAYS * DAY_MS).slice(-THREADS_READ)) await thread(t.root);
    if (stopped()) return;
    this.o.at?.("read");
    const mine: ChatDelivery[] = [];
    for (const m of [...found.values()].sort((a, b) => compareTs(a.ts, b.ts))) {
      const d = this.o.read(m, person, dm);
      if (!d) continue;
      // Not after the mark and not known: an answer after it says it was handled.
      if (compareTs(m.ts, mark) <= 0 && (threads.get(m.thread_ts ?? m.ts) ?? []).some(r => r.bot_id && compareTs(r.ts, m.ts) > 0)) continue;
      mine.push({ ...d, late: true } as ChatDelivery);
    }
    await this.locked(async s => {
      const p = this.person(s, person);
      let added = false;
      for (const d of mine) added = this.add(s, p, d) || added;
      if (added) await this.save();
    });
    this.kick();
  }

  private add(s: State, p: PersonInbox, d: ChatDelivery): boolean {
    if (d.kind === "press") {
      if (s.presses.includes(d.id)) return false;
      s.presses = [...s.presses, d.id].slice(-SEEN_KEPT);
      s.entries.push({ id: d.id, person: d.person.id, delivery: d, at: this.now(), tries: 0 });
      return true;
    }
    p.dm = d.dm;
    if (p.seen.includes(d.ts)) return false;
    this.saw(p, d.ts);
    this.thread(p, d.thread ?? d.ts, d.ts);
    this.enter(s, d);
    return true;
  }
  private enter(s: State, d: ChatDelivery): void {
    s.entries.push({ id: d.id, person: d.person.id, delivery: d, at: this.now(), tries: 0 });
    // What was read back goes before what came after it. Presses stay where they came.
    const messages = s.entries.filter(e => e.person === d.person.id && e.delivery.kind === "message").sort((a, b) => compareTs(a.delivery.ts, b.delivery.ts));
    s.entries = s.entries.map(e => e.person === d.person.id && e.delivery.kind === "message" ? messages.shift()! : e);
  }
  private saw(p: PersonInbox, ts: string): void { p.seen = [...p.seen, ts].sort(compareTs).slice(-SEEN_KEPT); }
  private thread(p: PersonInbox, root: string, at: string): void {
    const was = p.threads.find(t => t.root === root)?.at ?? null;
    p.threads = [...p.threads.filter(t => t.root !== root), { root, at: laterTs(was, at)! }].sort((a, b) => compareTs(a.at, b.at)).slice(-THREADS_KEPT);
  }
  private person(s: State, id: string): PersonInbox { return s.people[id] ??= { dm: null, mark: null, seen: [], threads: [] }; }

  /** Try now: a new message, a taker that came back, another choice in Settings. */
  kick(): void {
    if (this.stopped) return;
    this.again = true;
    this.wake?.();
    this.draining ??= this.drain().catch(error => { this.o.log?.(`passing on stopped: ${String((error as Error)?.message ?? error)}`); }).finally(() => { this.draining = null; });
  }

  private async drain(): Promise<void> {
    while (!this.stopped) {
      if (this.again) for (const a of this.away.values()) a.until = 0;
      this.again = false;
      if (this.held !== null) { await Promise.race([this.held, this.pause(60_000)]); continue; }
      const { entries } = await this.load();
      let entry: Entry | null = null, lane = "", next = Infinity;
      // One time for all of them: else the wait can end between two looks, and the next one overtakes the first.
      const now = this.now();
      for (const e of [...entries]) {
        const own = await this.lane(e), at = Math.max(e.again ?? 0, this.away.get(own)?.until ?? 0);
        if (at <= now) { entry = e; lane = own; break; }
        next = Math.min(next, at);
      }
      if (!entry) {
        if (this.again) continue;
        if (!entries.length) return;
        await this.pause(Math.max(5, next - this.now()));
        continue;
      }
      try {
        await this.o.deliver(entry);
        this.o.at?.("delivered");
        await this.locked(async s => { s.entries = s.entries.filter(e => e.id !== entry.id); await this.save(); });
        this.away.delete(lane);
      } catch (error) {
        entry.tries++; entry.error = String((error as Error)?.message ?? error).slice(0, 200);
        if (error instanceof Refused) {
          if (await this.refuse(entry.id)) { this.away.delete(lane); continue; }
        } else this.tell(entry, lane);
        const failures = (this.away.get(lane)?.failures ?? 0) + 1;
        this.away.set(lane, { failures, until: this.now() + backoffMs(failures, this.backoff) });
      }
    }
  }
  private async lane(e: Entry): Promise<string> { return await this.o.lane?.(e) ?? ""; }
  /** One refusal more. True once it is set aside. */
  private async refuse(id: string): Promise<boolean> {
    const entry = await this.locked(async s => {
      const e = s.entries.find(e => e.id === id);
      if (!e) return null;
      e.refusals = (e.refusals ?? 0) + 1;
      if (!aside(e)) return e;
      e.again = this.now() + backoffMs(e.refusals - REFUSALS + 1, { ...this.o.asideMs ?? ASIDE_MS, random: () => 1 });
      // From here on it comes after newer ones.
      if (e.delivery.kind === "message") e.delivery.late = true;
      await this.save();
      return e;
    });
    if (!entry) return true;
    if (!aside(entry)) return false;
    void this.o.refused?.(entry).catch(error => { this.o.log?.(`couldn't say that a message was refused: ${String((error as Error)?.message ?? error).slice(0, 200)}`); });
    return true;
  }
  private pause(ms: number): Promise<void> {
    if (this.stopped || this.again) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); if (this.wake === done) this.wake = null; resolve(); };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }
  /** One line in the DM about the first message that has waited too long; the ones behind it wait for the same reason. */
  private tell(entry: Entry, lane: string): void {
    const said = (s: State | null) => !!s?.entries.some(e => e.told && !aside(e) && (e.lane ?? lane) === lane);
    if (!this.o.waiting || this.tellTimers.has(lane) || said(this.state)) return;
    const timer = setTimeout(() => {
      this.tellTimers.delete(lane);
      void this.locked(async s => {
        const still = s.entries.find(e => e.id === entry.id);
        // Another try may have started this a second time before the first was written down.
        if (!still || aside(still) || this.stopped || said(s)) return null;
        still.told = true; still.lane = lane; await this.save(); return still;
      }).then(still => still && this.o.waiting!(still)).catch(error => { this.o.log?.(`couldn't say that a message is waiting: ${String((error as Error)?.message ?? error).slice(0, 200)}`); });
    }, Math.max(0, entry.at + (this.o.tellMs ?? TELL_MS) - this.now()));
    this.tellTimers.set(lane, timer);
    timer.unref?.();
  }

  private locked<T>(fn: (s: State) => Promise<T>): Promise<T> {
    const run = this.lock.then(async () => fn(await this.load())).catch(error => { this.state = null; throw error; });
    this.lock = run.catch(() => undefined);
    return run;
  }
  private async load(): Promise<State> {
    if (this.state) return this.state;
    const s = await readJson<State>(this.o.file);
    return this.state ??= s?.version === 1 ? s : { version: 1, app: "", people: {}, entries: [], presses: [] };
  }
  private async save(): Promise<void> { await writeFileAtomic(this.o.file, JSON.stringify(this.state)); }
}
const aside = (e: Entry) => (e.refusals ?? 0) >= REFUSALS;
export const inboxFile = (directory: string) => join(directory, "inbox.json");
