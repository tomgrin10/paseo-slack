import { join } from "node:path";
import { readIfThere, writeFileAtomic } from "./files-atomic.ts";
import type { Target } from "./line.ts";
import type { About } from "../shared/message.ts";

/**
 * Who is in which thread (docs/design.md, "A thread stays with whoever is in it"). A thread is known by its first message.
 * It belongs to whoever got that message, or wrote it, until they are gone. One nobody is known for goes to the chosen one.
 */
type Kept = { root: string; person: string; who: Target; /** What somebody wrote there for `who`, until they got the first reply to it. */ about?: About };
type State = { version: 1; app: string; threads: Kept[] };
const KEPT = 500;

export class Threads {
  private readonly file: string;
  private state: State | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  constructor(file: string) { this.file = file; }

  async of(person: string, root: string): Promise<Target | null> { return (await this.load()).threads.find(t => t.root === root && t.person === person)?.who ?? null; }
  async about(person: string, root: string): Promise<About | null> { return (await this.load()).threads.find(t => t.root === root && t.person === person)?.about ?? null; }
  /** The person in whose chat this agent has a thread, or null. */
  async personOf(agent: string): Promise<string | null> { return (await this.load()).threads.findLast(t => t.who.kind === "agent" && t.who.agent === agent)?.person ?? null; }
  async has(plugin: string): Promise<boolean> { return (await this.load()).threads.some(t => t.who.kind === "plugin" && t.who.plugin === plugin); }

  /** The newest are kept: one that is written in again counts as new. */
  set(person: string, root: string, who: Target, about?: About): Promise<void> {
    return this.change(s => {
      const last = s.threads.at(-1);
      if (last?.root === root && last.person === person && !last.about && !about && JSON.stringify(last.who) === JSON.stringify(who)) return false;
      s.threads = [...s.threads.filter(t => t.root !== root || t.person !== person), { root, person, who, ...about ? { about } : {} }].slice(-KEPT);
      return true;
    });
  }
  /** Another app's threads say nothing about this one's. */
  use(app: string): Promise<void> { return this.change(s => { if (s.app === app) return false; s.app = app; s.threads = []; return true; }); }
  forget(person?: string): Promise<void> { return this.change(s => { s.threads = person ? s.threads.filter(t => t.person !== person) : []; return true; }); }

  private change(fn: (s: State) => boolean): Promise<void> {
    const run = this.lock.then(async () => { const s = { ...await this.load() }; if (!fn(s)) return; await writeFileAtomic(this.file, JSON.stringify(s)); this.state = s; });
    this.lock = run.catch(() => undefined);
    return run;
  }
  private async load(): Promise<State> {
    if (this.state) return this.state;
    const text = await readIfThere(this.file);
    return this.state ??= text === null ? { version: 1, app: "", threads: [] } : JSON.parse(text) as State;
  }
}
export const threadsFile = (directory: string) => join(directory, "threads.json");
