import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, stat, utimes } from "node:fs/promises";
import { dirname } from "node:path";
import { createFileOnce, readIfThere } from "./files-atomic.ts";
import { sleep } from "./backoff.ts";

/**
 * One worker of this plugin at a time: a reload can start the new one before the old one has stopped. The holder touches
 * the file every `beatMs`; one whose process is gone, or that hasn't been touched for `staleMs`, is taken over. `held()`
 * reads the file again, so a worker that was frozen meanwhile knows it lost it.
 */
export class WorkerLock {
  private readonly path: string;
  private readonly beatMs: number;
  private readonly staleMs: number;
  private readonly pollMs: number;
  private token: string | null = null;
  private beat: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  constructor(path: string, o: { beatMs?: number; staleMs?: number; pollMs?: number } = {}) {
    this.path = path; this.beatMs = o.beatMs ?? 10_000; this.staleMs = o.staleMs ?? 45_000; this.pollMs = o.pollMs ?? 250;
  }

  /** Waits for the lock. False: `release` came first. */
  async take(): Promise<boolean> {
    this.stopped = false;
    const token = `${process.pid}:${randomUUID()}`;
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    while (!this.stopped) {
      if (await createFileOnce(this.path, token)) {
        if (this.stopped) { await rm(this.path, { force: true }); return false; }
        this.token = token;
        this.beat = setInterval(() => { void this.touch(); }, this.beatMs);
        this.beat.unref?.();
        return true;
      }
      const prior = await readIfThere(this.path);
      if (prior === null) continue;
      if (await this.stale(prior)) await this.clear(prior); else await sleep(this.pollMs);
    }
    return false;
  }

  async held(): Promise<boolean> { return this.token !== null && await readIfThere(this.path).catch(() => null) === this.token; }

  async release(): Promise<void> {
    this.stopped = true;
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
    const token = this.token;
    this.token = null;
    if (token && await readIfThere(this.path).catch(() => null) === token) await rm(this.path, { force: true });
  }

  private async touch(): Promise<void> { if (await this.held()) await utimes(this.path, new Date(), new Date()).catch(() => undefined); }

  private async stale(prior: string): Promise<boolean> {
    const pid = Number(prior.split(":")[0]);
    if (!Number.isInteger(pid) || pid < 1) return true;
    if (pid !== process.pid) { try { process.kill(pid, 0); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return true; } }
    return Date.now() - await stat(this.path).then(s => s.mtimeMs, () => Date.now()) > this.staleMs;
  }

  /** Two workers may both find it stale: only the one that holds `.clear` removes it, and only if it is still the same. */
  private async clear(prior: string): Promise<void> {
    const claim = `${this.path}.clear`;
    const file = await open(claim, "wx", 0o600).catch(() => null);
    if (!file) {
      if (Date.now() - await stat(claim).then(s => s.mtimeMs, () => Date.now()) > this.staleMs) await rename(claim, `${claim}.${randomUUID().slice(0, 8)}`).then(() => undefined, () => undefined);
      return sleep(this.pollMs);
    }
    try { await file.close(); if (await readIfThere(this.path) === prior) await rm(this.path, { force: true }); } finally { await rm(claim, { force: true }); }
  }
}
