import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { readJson, writeFileAtomic } from "./files-atomic.ts";
import { workerPage } from "./relay/cloudflare-api.ts";
import { SlackService, type ServiceOptions } from "./service.ts";
import { WorkerLock } from "./worker-lock.ts";
import type { ActInput, AppsDo, OtherView, PageView } from "../shared/setup.ts";

/**
 * The Slack app this Paseo uses, and one beside it. Each has a folder with everything it keeps, and a service of its own; the
 * first one's is slack/ itself. A new one is set up beside the one that runs, which goes on untouched. Once the person is in there,
 * it takes over: `slack/apps.json` says which one is used, and writing it is the whole switch, so whatever is stopped halfway, one of
 * them is the one after the next start. The other stays as it was until the person says that the new one works, or goes back.
 */
type File = { version: 1; current: string; next: string | null; other: string | null; /** They went back: the other one is the newer. */ back?: true; /** How many others were in the one that isn't used, when it was left. */ people?: number; /** Slack says that the one that isn't used is gone there. */ gone?: true };
type Was = Pick<File, "people" | "gone">;
type Left = { id: string; team: string | null; app: string | null; relay: { account: string; script: string } | null };
const ALONE: File = { version: 1, current: "", next: null, other: null }, FOLDER = /^[0-9a-f]{8}$/;
const folderOf = (id: string): string | undefined => id ? join("apps", id) : undefined;
const isFile = (f: unknown): f is File => { const x = f as File | null, ok = (v: unknown) => v === "" || typeof v === "string" && FOLDER.test(v); return !!x && ok(x.current) && (x.next === null || ok(x.next)) && (x.other === null || ok(x.other)); };

export class Apps {
  current: SlackService;
  /** Being set up beside the current one. */
  next: SlackService | null = null;
  /** Kept, and not running. */
  other: SlackService | null = null;
  private readonly o: ServiceOptions; private readonly root: string; private readonly lock: WorkerLock;
  private readonly offers: NonNullable<ServiceOptions["offers"]> = { all: null }; private readonly warm = new Set<string>();
  private file: File; private mine: Promise<boolean> | null = null; private stopped = false;
  private going: Promise<void> | null = null;
  constructor(o: ServiceOptions) {
    this.o = o; this.root = join(o.paseoHome ?? process.env.PASEO_HOME ?? join(homedir(), ".paseo"), "plugin-data", "slack");
    this.lock = new WorkerLock(join(this.root, "apps.lock"), o.lock);
    this.file = this.readNow(); this.current = this.make(this.file.current);
  }
  /** What was removed here and may still be at Slack and Cloudflare. Beside the apps, since none of them is here any more; no key is in it. */
  private get leftPath(): string { return join(this.root, "removed.json"); }
  private left: Left[] | undefined;
  private async lefts(): Promise<Left[]> { return this.left ??= (await readJson<{ left: Left[] }>(this.leftPath))?.left ?? []; }
  private async setLeft(part: (all: Left[]) => Left[]): Promise<void> {
    const was = await this.lefts(), next = part(was); if (next === was) return;
    if (next.length) await writeFileAtomic(this.leftPath, JSON.stringify({ version: 1, left: next })); else await rm(this.leftPath, { force: true });
    this.left = next;
  }
  /** Written before anything of it goes: whatever stops halfway, the person still finds where to delete it. */
  private async note(s: SlackService, gone = false): Promise<string | null> {
    const e = await s.elsewhereToo(), app = gone ? null : e?.app ?? null, relay = e?.relay ?? null, id = relay?.script ?? app;
    if (!e || !id) return null;
    const team = (await s.line.info()).team?.name ?? null;
    await this.setLeft(all => [...all.filter(x => x.id !== id), { id, team, app, relay }].slice(-LEFT_MOST)); return id;
  }
  /** Everything of it that is here goes, and what stays elsewhere is noted. */
  private async removed(s: SlackService, go = () => s.removeHere()): Promise<void> {
    await this.still(s);
    const id = await this.note(s), relay = await go();
    // A relay that this computer could still take down is gone; one that was just being made may be there without anybody knowing.
    await this.setLeft(all => { const it = all.find(x => x.id === id), next = { id: relay?.script ?? it?.app ?? "", team: it?.team ?? null, app: it?.app ?? null, relay }; return [...all.filter(x => x !== it), ...(next.id ? [next] : [])]; });
  }
  /** Before anything is said or written: a move that is under way is finished first. */
  private async still(s: SlackService): Promise<void> { if (await s.move.underWay()) throw new Error("Wait until the move is over."); }
  private get path(): string { return join(this.root, "apps.json"); }
  private readNow(): File { try { const f = JSON.parse(readFileSync(this.path, "utf8")) as unknown; return isFile(f) ? f : ALONE; } catch { return ALONE; } }
  /** Only the worker that has the lock writes it: during a reload there are two for a moment. */
  private async write(f: File): Promise<void> { if (!await this.lock.held()) throw new Error(RESTARTS); await writeFileAtomic(this.path, JSON.stringify(f)); this.file = f; }
  private hold(): Promise<boolean> { return this.stopped ? Promise.resolve(false) : this.mine ??= this.lock.take().then(ok => { if (!ok) this.mine = null; return ok; }); }

  private make(id: string, beside = false): SlackService {
    const s: SlackService = new SlackService({
      ...this.o, folder: folderOf(id), offers: this.offers,
      keepWarm: on => { if (on) this.warm.add(id); else this.warm.delete(id); this.o.keepWarm?.(this.warm.size > 0); },
      // The person, also where the new app is called as the one that runs.
      ownerName: this.o.ownerName ?? this.o.suggestName,
      ...(beside ? {
        // Called as the one that runs is called, and its messages go to whoever gets them there.
        suggestName: async () => (await this.current.line.info()).name ?? await this.o.suggestName?.() ?? null,
        beside: { carry: async () => { const p = await this.current.line.person(); return p && { chat: p.chat, menu: p.menu }; }, ready: () => { void this.takeOver(s).catch(error => this.o.log?.(`the new app didn't take over: ${(error as Error)?.name}`)); } },
      } : {}),
    });
    return s;
  }

  async start(): Promise<void> {
    const kept = await readJson<unknown>(this.path);
    if (kept !== null) {
      if (!await this.hold() || this.stopped) return;
      // Whoever ran before may have switched since this one looked.
      const now = this.readNow();
      if (now.current !== this.file.current) this.current = this.make(now.current);
      this.file = now;
      if (now.other !== null) this.other = this.make(now.other);
      if (now.next !== null) this.next = this.make(now.next, true);
    }
    await this.current.start();
    if (!this.next || this.stopped) return;
    await this.next.start();
    // Stopped between the two.
    if (await this.next.ready()) await this.takeOver(this.next);
  }
  async stop(): Promise<void> {
    this.stopped = true;
    await this.lock.release();
    await this.going?.catch(() => undefined);
    await Promise.all([this.current, this.next, this.other].map(s => s?.stop()));
  }

  /** One after the other: a press and an app that is ready can come together. */
  private run(what: () => Promise<void>): Promise<void> {
    const run = (this.going ?? Promise.resolve()).catch(() => undefined).then(async () => { if (this.stopped) throw new Error(RESTARTS); await what(); });
    const end = this.going = run.finally(() => { if (this.going === end) this.going = null; });
    end.catch(() => undefined);
    return end;
  }
  private takeOver(s: SlackService): Promise<void> {
    return this.run(async () => {
      if (s !== this.next || !await s.ready() || !await this.lock.held()) return;
      const was = this.current, none = await this.empty(was), at = this.file.current;
      this.switching = true;
      const left = await this.leave(was, "Your new Paseo app answers from now on, in its own chat. This one isn't used now: what you write here reaches nobody.");
      await this.switch({ version: 1, current: this.file.next!, next: null, ...(none ? { other: null } : { other: at, ...left }) });
      this.o.at?.("switched");
      this.current = s; this.next = null; this.other = none ? null : this.make(at); if (none) await this.wipe(at);
    }).finally(() => { this.switching = false; });
  }
  private switching = false;
  /** It was removed, so there is nothing to come back to. */
  private async empty(s: SlackService): Promise<boolean> { const e = await s.elsewhereToo(); return !await s.line.person() && !await s.line.connected() && !!e && !e.app && !e.relay; }
  /** Says it in its chat and stops. From here to the file being written the next start still uses this one. */
  private async leave(s: SlackService, words: string): Promise<Was> {
    const people = await s.teammates();
    await s.goQuiet(words); this.o.at?.("said");
    await s.stop(); this.warm.delete(this.file.current); this.o.at?.("stopped");
    return { ...(people === null ? {} : { people }), ...(s.line.atSlack() === false ? { gone: true as const } : {}) };
  }
  /** The quiet one runs beside the one in use for a moment. Says whether Slack still has it. */
  private async wake(s: SlackService, id: string): Promise<boolean | null> {
    try { await s.start(); return await s.atSlack(this.o.askMs ?? ASK_MOST_MS, () => this.stopped); } catch (error) { await this.rest(s, id); throw error; }
  }
  /** And is quiet again: one that was stopped can't be started, so there is a new one for it. */
  private async rest(s: SlackService, id: string): Promise<void> { await s.stop(); this.warm.delete(id); this.o.keepWarm?.(this.warm.size > 0); if (this.other === s) this.other = this.make(id); }
  /** Couldn't be written: the one that just stopped goes on. */
  private async switch(f: File): Promise<void> { try { await this.write(f); } catch (error) { await (this.current = this.make(this.file.current)).start(); throw error; } }

  async do(what: AppsDo, how: { anyway?: boolean; id?: string } = {}): Promise<void> {
    if (!await this.hold()) throw new Error(RESTARTS);
    return this.run(async () => {
      const f = this.file;
      switch (what) {
        case "begin": {
          if (f.next !== null) return;
          if (!await this.can()) throw new Error(f.other !== null ? "There are two apps already. Say first which one you keep." : "Another app can't be set up beside this one now.");
          const id = randomBytes(4).toString("hex");
          await this.write({ ...f, next: id }); this.next = this.make(id, true); return;
        }
        case "drop": {
          if (f.next === null || !this.next) return;
          await this.removed(this.next); await this.next.stop();
          await this.write({ ...f, next: null }); this.next = null;
          await this.wipe(f.next); return;
        }
        case "other": {
          if (f.other === null || !this.other) throw new Error("There is no other app here.");
          if (f.next !== null) throw new Error("A new app is being set up. Finish that first, or stop it.");
          if (!await this.lock.held()) throw new Error(RESTARTS);
          // It runs before the one in use is left: one that is gone at Slack never takes its place.
          const to = this.other, there = await this.wake(to, f.other);
          if (there === false || there === null && f.gone) {
            await this.rest(to, f.other);
            if (this.stopped) throw new Error(RESTARTS);
            if (!f.gone) await this.write({ ...f, gone: true });
            throw new Error("Slack says that this app is gone, so Paseo stays with the one you use now.");
          }
          if (this.stopped) throw new Error(RESTARTS);
          const none = await this.empty(this.current);
          const left = await this.leave(this.current, "Your other Paseo app answers from now on, in its own chat. This one isn't used now: what you write here reaches nobody.");
          const { back, people: _were, gone: _gone, ...rest } = f;
          try { await this.switch(none ? { ...rest, current: f.other, other: null } : { ...rest, current: f.other, other: f.current, ...left, ...(back ? {} : { back: true as const }) }); } catch (error) { await this.rest(to, f.other); throw error; }
          this.o.at?.("switched");
          this.current = to; this.other = none ? null : this.make(this.file.other!); if (none) await this.wipe(f.current); return;
        }
        case "keep": {
          if (f.other === null || !this.other) return;
          const gone = this.other, { back: _back, people: _people, gone: _gone, ...rest } = f;
          // Forgotten first: a start in between finds one app, and at most a folder nobody uses.
          await this.note(gone, !!f.gone);
          await this.write({ ...rest, other: null }); this.other = null;
          await gone.throwAway(); await this.wipe(f.other); return;
        }
        case "remove": {
          await this.still(this.current);
          if (!how.anyway) await this.current.takeOut();
          return this.removed(this.current);
        }
        case "back": {
          // Only until the relay is theirs and answers. After that there is more than a relay, and that is removed with a question.
          const s = this.next ?? this.current, { state } = await s.share.view();
          if (state === "none") return;
          if (state !== "making" && state !== "starting") throw new Error("The relay is ready already. To start over, press Stop this setup.");
          return this.removed(s, () => s.goBack());
        }
        case "left-gone": return this.setLeft(all => all.filter(x => x.id !== how.id));
      }
    });
  }
  /** The first one's folder has the others in it, so only its files went. */
  private async wipe(id: string): Promise<void> { if (FOLDER.test(id)) await rm(join(this.root, "apps", id), { recursive: true, force: true }); }
  private async can(): Promise<boolean> {
    if (this.file.next !== null || this.file.other !== null || await this.current.move.underWay()) return false;
    // Somebody else's app: they leave it first, so whoever runs it sees that they did.
    return !!await this.current.line.person() && await this.current.line.connected() && (!this.current.link.info() || this.current.link.status().owner);
  }

  async view(fresh = false): Promise<PageView> {
    const v = await this.current.setup(fresh), next = await this.next?.setup() ?? null;
    return { ...v, beside: { next, other: await this.otherView(), can: await this.can(), switching: this.switching }, left: (await this.lefts()).map(x => ({ id: x.id, team: x.team, app: x.app && appPage(x.app), relay: x.relay && { name: x.relay.script, page: workerPage(x.relay) } })) };
  }
  private async otherView(): Promise<OtherView | null> {
    if (!this.other) return null;
    const { app, team } = await this.other.line.info(), at = await this.other.share.there();
    return { gone: !!this.file.gone, people: at ? this.file.people ?? null : 0, newer: !!this.file.back, team: team?.name ?? null, page: appPage(app), relay: at && { name: at.script, page: workerPage(at) } };
  }
  /** For the one that is being set up. */
  async actNext(a: ActInput): Promise<void> { if (!this.next) throw new Error("No new app is being set up."); return this.next.act(a); }
}
const appPage = (app: string | null) => `https://api.slack.com/apps${app ? `/${app}` : ""}`;
/** Nobody has more to delete. */
const LEFT_MOST = 10;
/** As long as somebody waits who pressed Go back to it. */
const ASK_MOST_MS = 8_000;
const RESTARTS = "Paseo is restarting this plugin. Try again in a moment.";
