import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { homeView, type Answers } from "../shared/home.ts";
import { readJson, writeFileAtomic } from "./files-atomic.ts";
import { SlackError } from "./slack-api.ts";

/** What this person's Home tab says now. Only a mark of it, to send nothing twice. */
type File = { version: 1; app: string; user: string; hash: string };
export type HomeOptions = {
  file: string; server: () => Promise<string | null>;
  /** Whose Home it is and who answers them. Null: nobody is connected. Throws when Paseo can't be asked. */
  now: () => Promise<{ app: string; user: string; answers: Answers; admin?: { name: string } | "you" | null } | null>;
  publish: (user: string, view: Record<string, unknown>) => Promise<unknown>;
  retryMs?: number[]; clock?: () => number; log?: (line: string) => void;
};
const RETRY_MS = [5_000, 30_000, 120_000], LOOK_MS = 30_000, CLEAR_MS = 3_000;

/** Keeps the app's Home tab as it should be. One at a time, and always what is so at the end. */
export class Home {
  private readonly o: HomeOptions;
  private going: Promise<void> | null = null; private again = false; private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null; private tries = 0;
  /** The app has its Home tab switched off, and when that was last seen. */
  private offAt: number | null = null;
  /** Slack doesn't take the app's key any more: nothing is tried by itself until something changes or it connects again. */
  private dead = false;
  constructor(o: HomeOptions) { this.o = o; }
  off(): boolean { return this.offAt !== null; }
  /** Somebody looks at Settings: maybe it is switched on by now. */
  look(): void {
    const now = (this.o.clock ?? Date.now)();
    // Counted from this look, whatever comes of it: the page asks every second.
    if (this.offAt !== null && now - this.offAt > LOOK_MS) { this.offAt = now; void this.show(); }
  }
  show(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.going) { this.again = true; return this.going; }
    return this.going = (async () => { do { this.again = false; await this.once(); } while (this.again && !this.stopped); })().finally(() => { this.going = null; });
  }
  async stop(): Promise<void> { this.stopped = true; if (this.timer) clearTimeout(this.timer); await this.going; }
  /** Before the app is forgotten here: the tab doesn't go on naming an agent that doesn't answer. As far as Slack can be reached. */
  async clear(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    await this.going;
    const f = await readJson<File>(this.o.file).catch(() => null);
    if (f) { let t: ReturnType<typeof setTimeout> | undefined; await Promise.race([this.o.publish(f.user, homeView(null, null)).catch(() => undefined), new Promise(r => { t = setTimeout(r, CLEAR_MS); })]); clearTimeout(t); }
    await rm(this.o.file, { force: true }); this.offAt = null; this.dead = false;
  }

  private async once(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    try {
      const n = await this.o.now();
      if (!n) return;
      const was = await readJson<File>(this.o.file).catch(() => null), view = homeView(n.answers, await this.o.server(), n.admin), hash = createHash("sha256").update(JSON.stringify(view)).digest("hex");
      const mine = was?.app === n.app ? was : null;
      if (mine?.user === n.user && mine.hash === hash && this.offAt === null && !this.dead) return;
      // Somebody else is this computer's person now.
      if (mine && mine.user !== n.user) await this.o.publish(mine.user, homeView(null, null)).catch(() => undefined);
      await this.o.publish(n.user, view);
      this.offAt = null; this.dead = false; this.tries = 0;
      await writeFileAtomic(this.o.file, JSON.stringify({ version: 1, app: n.app, user: n.user, hash } satisfies File));
    } catch (error) {
      const code = error instanceof SlackError ? error.code : "";
      if (code === "not_enabled") { this.offAt = (this.o.clock ?? Date.now)(); this.dead = false; this.tries = 0; return; }
      if (error instanceof SlackError && error.unauthorized && code !== "missing_scope") {
        if (!this.dead) this.o.log?.(`the Home tab wasn't changed, and isn't tried again: ${code}`);
        this.dead = true; this.offAt = null; this.tries = 0; return;
      }
      // A relay from before this. It is updated in Settings, and connects again then.
      if (code === "unknown") return;
      const wait = Math.max((this.o.retryMs ?? RETRY_MS)[this.tries++] ?? 0, (error instanceof SlackError && error.retryAfterS || 0) * 1000);
      this.o.log?.(`the Home tab wasn't changed: ${code || (error as Error)?.name}`);
      if (wait && this.tries <= (this.o.retryMs ?? RETRY_MS).length && !this.stopped) { this.timer = setTimeout(() => void this.show(), wait); this.timer.unref?.(); } else this.tries = 0;
    }
  }
}
