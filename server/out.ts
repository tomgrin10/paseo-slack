import { join } from "node:path";
import type { z } from "zod";
import { readIfThere, writeFileAtomic } from "./files-atomic.ts";
import { SlackError, worthRetry, type SlackApi, type SlackBlock } from "./slack-api.ts";
import type { editRpc, Refusal, sendRpc } from "../shared/contract.ts";

/**
 * What goes to Slack: only into a person's own DM with the app, once per `key`. A message can be changed only if it was
 * sent from here to that person. A key whose answer from Slack never came may have been posted: it is tried again, as
 * Slack has no way to ask.
 */
type Sent = { key: string; person: string; dm: string; ts: string };
export type SendInput = Omit<z.output<typeof sendRpc.input>, "v">;
export type OutOptions = {
  file: string;
  api: <T>(fn: (api: SlackApi) => Promise<T>) => Promise<T | null>;
  /** The person (the only one, without an id) and their DM, or null. */
  to: (person?: string) => Promise<{ id: string; dm: string | null } | null>;
  clean: (text: string) => Promise<string>;
};
const KEPT = 1000;

export function refusalOf(error: unknown): Refusal {
  if (!(error instanceof SlackError)) return { code: "failed", words: String((error as Error)?.message ?? error).slice(0, 200), retry: true };
  return { code: error.status === 0 ? "network" : error.code, words: error.message.slice(0, 200), retry: worthRetry(error) };
}
const no = (code: string, words: string, retry = false): Refusal => ({ code, words, retry });

export class Out {
  private readonly o: OutOptions;
  private sent: Sent[] | null = null;
  private readonly going = new Map<string, Promise<z.input<typeof sendRpc.output>>>();
  private lock: Promise<unknown> = Promise.resolve();
  constructor(o: OutOptions) { this.o = o; }

  send(i: SendInput): Promise<z.input<typeof sendRpc.output>> {
    const same = this.going.get(i.key);
    if (same) return same.then(r => r.sent ? { ...r, duplicate: true } : r);
    const run = this.sendOnce(i).finally(() => this.going.delete(i.key));
    this.going.set(i.key, run);
    return run;
  }
  /** What is being posted now, until it is written down. */
  posting(): Promise<unknown>[] { return [...this.going.values()]; }
  private async sendOnce(i: SendInput): Promise<z.input<typeof sendRpc.output>> {
    const refuse = (refused: Refusal) => ({ sent: false, ts: null, dm: null, refused });
    const to = await this.o.to(i.person);
    if (!to) return refuse(no("nobody", "Nobody is connected to the Slack app."));
    const before = (await this.load()).find(s => s.key === i.key && s.person === to.id);
    if (before) return { sent: true, ts: before.ts, dm: before.dm, duplicate: true };
    if (!to.dm) return refuse(no("no_dm", "They haven't written to the app yet."));
    const dm = to.dm;
    try {
      const text = await this.o.clean(i.text), blocks = await this.blocks(i.blocks);
      const posted = await this.o.api(api => api.postMessage({ channel: dm, text, ...(i.plain ? { mrkdwn: false as const } : {}), ...(i.thread ? { thread_ts: i.thread } : {}), ...(blocks ? { blocks } : {}) }));
      if (!posted) return refuse(no("off", "Slack isn't connected."));
      await this.keep({ key: i.key, person: to.id, dm, ts: posted.ts });
      return { sent: true, ts: posted.ts, dm };
    } catch (error) { return refuse(refusalOf(error)); }
  }

  async edit(i: Omit<z.output<typeof editRpc.input>, "v">): Promise<z.input<typeof editRpc.output>> {
    const to = await this.o.to(i.person), was = to && (await this.load()).find(s => s.ts === i.ts && s.person === to.id);
    if (!was) return { edited: false, refused: no("not_ours", "That message wasn't sent from here.") };
    try {
      const text = await this.o.clean(i.text), blocks = await this.blocks(i.blocks);
      const done = await this.o.api(api => api.update({ channel: was.dm, ts: was.ts, text, ...(blocks ? { blocks } : {}) }));
      return done ? { edited: true } : { edited: false, refused: no("off", "Slack isn't connected.") };
    } catch (error) { return { edited: false, refused: refusalOf(error) }; }
  }

  private async blocks(blocks?: SlackBlock[]): Promise<SlackBlock[] | null> { return blocks ? JSON.parse(await this.o.clean(JSON.stringify(blocks))) as SlackBlock[] : null; }
  private keep(s: Sent): Promise<void> {
    const run = this.lock.then(async () => { const all = [...await this.load(), s].slice(-KEPT); await writeFileAtomic(this.o.file, JSON.stringify({ version: 1, sent: all })); this.sent = all; });
    this.lock = run.catch(() => undefined);
    return run;
  }
  private async load(): Promise<Sent[]> {
    if (this.sent) return this.sent;
    const text = await readIfThere(this.o.file);
    return this.sent ??= text === null ? [] : (JSON.parse(text) as { sent: Sent[] }).sent;
  }
}
export const sentFile = (directory: string) => join(directory, "sent.json");
