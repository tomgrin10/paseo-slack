import { join, sep } from "node:path";
import { realpath } from "node:fs/promises";
import { readJson, writeFileAtomic } from "./files-atomic.ts";
import { sleep } from "./backoff.ts";
import { TRIAL_MS, type LineOwner } from "./line-owner/index.ts";
import { GIVERS, handoverAnswer, PLUGIN_ID, type Handled, type HandoverAnswer, type HandoverInput } from "../shared/contract.ts";
import { SlackError } from "./slack-api.ts";
import { explainSlackError } from "../shared/slack-setup/index.mjs";
import type { MoveView } from "../shared/setup.ts";
import type { PluginCallResult } from "./call-plugin/index.ts";

/**
 * Moving an app here from another plugin on this computer, and back (docs/design.md, "The move").
 *
 * The other plugin closes its connection and writes the record that gives the app to this one for two minutes. Within
 * that time this one takes the keys over, connects, reads back what came meanwhile, and confirms. Anything else, a crash
 * and being removed included, ends the same way: the other plugin finds the time is up and connects again. The way back is
 * the same with the sides changed.
 */
type Phase = "trying" | "moved" | "failed" | "returning" | "back";
type MoveFile = { version: 1; phase: Phase; plugin: string; name: string; app: string; team: string | null; directory: string | null; until: number; why: string | null };
export type MoveOptions = {
  directory: string; pluginData: string; owner: LineOwner; now?: () => number; trialMs?: number;
  call: (plugin: string, rpc: string, input: unknown, timeoutMs: number) => Promise<PluginCallResult>;
  /** This side: take over the keys and the place to read on from, then connect. */
  adopt: (given: NonNullable<HandoverAnswer["given"]> & { app: string; team: { id: string; name: string }; plugin: string }) => Promise<void>;
  /** Connected as this app, and everything read back. */
  ready: () => boolean;
  /** Connect if the record says so, or ask it again. */
  connect: () => void;
  /** Close the connection for good, and pass on what is still here (a while at most). */
  quiet: () => Promise<void>;
  /** The app is somewhere else now: delete the keys here. */
  leave: () => Promise<void>;
  handled: () => Promise<Handled>;
  /** This plugin has an app of its own connected. */
  busy: () => Promise<boolean>;
  at?: (step: string) => void;
  log?: (line: string) => void;
};
/** This side stops trying this long before the time is up, so it never confirms on the last tick. */
const EARLY = 0.95;
const NONE: MoveView = { state: "none", plugin: null, name: null, team: null, until: null, why: null };
/** Slack's codes in words. Which box a key came from doesn't matter here: nobody pasted one. */
const plain = (error: unknown): string => error instanceof SlackError ? explainSlackError(error.status === 0 ? "network" : error.status >= 500 ? "internal_error" : error.code, "bot").problem : String((error as Error)?.message ?? error);
const WAIT = "Your messages stay where they were.";

export class Move {
  private readonly o: MoveOptions;
  private readonly now: () => number;
  private file: MoveFile | null | undefined;
  private running: Promise<void> | null = null;
  private stopped = false;
  private looked: { at: number; view: MoveView } | null = null;
  constructor(o: MoveOptions) { this.o = o; this.now = o.now ?? Date.now; }
  private get path() { return join(this.o.directory, "move.json"); }
  private async load(): Promise<MoveFile | null> {
    if (this.file !== undefined) return this.file;
    return this.file = await readJson<MoveFile>(this.path);
  }
  private async save(f: MoveFile): Promise<void> { await writeFileAtomic(this.path, JSON.stringify(f)); this.file = f; }
  stop(): void { this.stopped = true; }
  /** Settled one way or the other. */
  async idle(): Promise<void> { await this.running; }
  /** A move was under way, or this app came from another plugin: something to look at when the plugin starts. */
  async underWay(): Promise<boolean> { const f = await this.load(); return f?.phase === "trying" || f?.phase === "returning"; }

  /** This very app came from another plugin, which can have it back. */
  async brought(app: string): Promise<boolean> { const f = await this.load(); return f?.phase === "moved" && f.app === app; }

  /** What Settings shows. Asks the other plugin only while there is something to offer; `fresh` skips the short memory. */
  async view(fresh = false): Promise<MoveView> {
    const f = await this.load();
    const of = (state: MoveView["state"]): MoveView => ({ state, plugin: f!.plugin, name: f!.name, team: f!.team, until: f!.until, why: f!.why });
    if (f?.phase === "trying") return of("moving");
    if (f?.phase === "returning") return of("returning");
    if (await this.o.busy()) return f?.phase === "moved" ? { ...of("moved"), why: f.why } : NONE;
    if (!fresh && this.looked && this.now() - this.looked.at < 10_000) return this.looked.view;
    let view = NONE;
    for (const g of GIVERS) {
      const base = { plugin: g.plugin, name: g.name, team: null, until: null, why: null };
      const r = await this.ask(g.plugin, g.rpc, { v: 1, ask: "look" }, 4_000);
      if (r.status === "ok") { if (r.value.has) view = f?.phase === "failed" ? { ...of("failed"), team: r.value.team?.name ?? null } : { ...base, state: "found", team: r.value.team?.name ?? null }; }
      else if (r.status === "unknown") view = { ...base, state: "unasked" };
      else if (r.reason === "no-method") {
        const old = await this.o.call(g.plugin, g.status, {}, 4_000);
        if (old.status === "ok" && (old.value as { connected?: unknown })?.connected === true) view = { ...base, state: "old" };
        // Its Slack is switched off, or it has none: an error of its own, not "couldn't ask".
        else if (old.status === "unknown" && old.reason !== "error") view = { ...base, state: "unasked" };
      }
    }
    this.looked = { at: this.now(), view };
    return view;
  }

  /** Whether another plugin has `app` now: why this one may not connect to it, in words. */
  async holds(app: string): Promise<{ problem: string; fix: string } | null> {
    const now = await this.o.owner.read(app);
    if (now.state === "settled" && now.owner === PLUGIN_ID) return null;
    for (const g of GIVERS) {
      const r = await this.ask(g.plugin, g.rpc, { v: 1, ask: "look" }, 4_000);
      if (r.status === "absent" && r.reason === "not-installed") continue;
      const theirs = { problem: `${g.name} is connected to this app.`, fix: "Move it here instead, with the button above. Two connections to one app lose messages." };
      if (r.status === "ok") { if (r.value.has && r.value.app === app) return theirs; continue; }
      const unsaid = { problem: `${g.name} didn't say whether it uses this app.`, fix: "Try again in a moment." };
      if (r.status === "unknown") return unsaid;
      const old = await this.o.call(g.plugin, g.status, {}, 4_000);
      if (old.status === "ok") { const s = old.value as { connected?: unknown; app?: unknown }; if (s?.connected === true && (s.app === app || !s.app)) return { problem: `${g.name} is connected to this app.`, fix: `Update ${g.name} first. Then it can move here.` }; continue; }
      // An older one whose Slack is switched off answers with an error of its own.
      if (old.status === "unknown" && old.reason !== "error") return unsaid;
    }
    return null;
  }

  /** `owner` answered, and has no such app: disconnected there since. Not there, or no answer, is no such word. */
  async without(owner: string, app: string): Promise<boolean> {
    const g = GIVERS.find(g => g.plugin === owner), r = g && await this.ask(g.plugin, g.rpc, { v: 1, ask: "look" }, 4_000);
    return r?.status === "ok" && !(r.value.has && r.value.app === app);
  }

  private async ask(plugin: string, rpc: string, input: HandoverInput, timeoutMs: number): Promise<PluginCallResult<HandoverAnswer>> {
    const r = await this.o.call(plugin, rpc, input, timeoutMs);
    if (r.status !== "ok") return r;
    const parsed = handoverAnswer.safeParse(r.value);
    return parsed.success ? { status: "ok", value: parsed.data } : { status: "unknown", reason: "error", message: "It answered something else." };
  }

  /** The one press. Answers once the move has begun; `view` shows how it goes on. */
  async begin(): Promise<void> {
    if (this.running) return;
    const seen = await this.view(true), g = GIVERS.find(g => g.plugin === seen.plugin);
    if (!g || (seen.state !== "found" && seen.state !== "failed")) throw new Error(seen.state === "old" ? `Update ${seen.name} first.` : "There is no Slack app to move.");
    this.looked = null;
    const ms = this.o.trialMs ?? TRIAL_MS;
    const r = await this.ask(g.plugin, g.rpc, { v: 1, ask: "give", to: PLUGIN_ID, ms }, 28_000);
    this.o.at?.("given");
    // No answer: it may have given the app away all the same. The record decides, and it goes back by itself.
    if (r.status !== "ok" || !r.value.given || !r.value.app || !r.value.team) {
      await this.save({ version: 1, phase: "failed", plugin: g.plugin, name: g.name, app: r.status === "ok" ? r.value.app ?? "" : "", team: seen.team, directory: null, until: this.now(), why: `${g.name} didn't hand it over. ${WAIT}` });
      void this.o.call(g.plugin, g.rpc, { v: 1, ask: "back" }, 5_000);
      return;
    }
    const { given, app, team } = r.value;
    await this.save({ version: 1, phase: "trying", plugin: g.plugin, name: g.name, app, team: team.name, directory: given.directory, until: given.until, why: null });
    this.o.at?.("noted");
    this.run(async () => {
      const root = await realpath(this.o.pluginData), from = await realpath(given.directory);
      if (!from.startsWith(root + sep)) throw new Error("Its keys aren't where a plugin keeps them.");
      await this.o.adopt({ ...given, directory: from, app, team, plugin: g.plugin });
      this.o.at?.("adopted");
      await this.finish(given.until);
    });
  }

  /** After a restart: a move that was under way goes on, or ends. */
  async resume(): Promise<void> {
    const f = await this.load();
    if (f?.phase === "trying") this.run(async () => {
      const o = await this.o.owner.read(f.app);
      if ((o.state === "settled" && o.owner === PLUGIN_ID) || o.state === "trial") await this.finish(f.until); else throw new Error("Paseo restarted in the middle of it.");
    });
    if (f?.phase === "returning") this.run(() => this.awaitReturn(f));
  }

  private run(work: () => Promise<void>): void {
    this.running ??= work().catch(async error => { if (!this.stopped) await this.fail(plain(error)); })
      .catch(error => { this.o.log?.(`the move couldn't be ended: ${String((error as Error)?.message ?? error)}`); }).finally(() => { this.running = null; });
  }

  private async finish(until: number): Promise<void> {
    const f = (await this.load())!, last = until - (this.o.trialMs ?? TRIAL_MS) * (1 - EARLY);
    this.o.connect();
    while (!this.o.ready()) {
      if (this.stopped) return;
      if (this.now() > last) throw new Error("Slack didn't connect here in time.");
      await sleep(50);
    }
    this.o.at?.("ready");
    if (!await this.o.owner.confirm(f.app)) throw new Error("It took too long.");
    this.o.at?.("confirmed");
    await this.save({ ...f, phase: "moved", why: null });
    this.o.connect();
    // Only news: it reads the record by itself when it starts or looks again.
    void this.tell(f, { v: 1, ask: "done" });
  }

  private async fail(why: string): Promise<void> {
    const f = (await this.load())!;
    await this.o.quiet();
    // The other one has it again at once, unless this side had confirmed before.
    if (!await this.o.owner.giveUp(f.app)) { await this.save({ ...f, phase: "moved", why: null }); this.o.connect(); return; }
    await this.o.leave();
    await this.save({ ...f, phase: "failed", why: `${why.slice(0, 200).replace(/([^.!?])$/, "$1.")} ${f.name} has it again.` });
    void this.tell(f, { v: 1, ask: "back" });
  }
  private tell(f: MoveFile, input: HandoverInput) {
    const g = GIVERS.find(g => g.plugin === f.plugin);
    return g ? this.o.call(g.plugin, g.rpc, input, 28_000) : Promise.resolve(null);
  }

  /** The way back: this side gives, the other one connects and confirms, or this side has it again. */
  async back(): Promise<void> {
    const f = await this.load();
    if (this.running || f?.phase !== "moved") throw new Error("This app didn't come from another plugin.");
    const g = GIVERS.find(g => g.plugin === f.plugin)!;
    const there = await this.ask(g.plugin, g.rpc, { v: 1, ask: "look" }, 4_000);
    if (there.status !== "ok") throw new Error(there.status === "absent" ? `${g.name} isn't there, or is too old to take it back.` : `${g.name} didn't answer. Try again in a moment.`);
    await this.o.quiet();
    this.o.at?.("quiet");
    const { until } = await this.o.owner.give(f.app, g.plugin, this.o.trialMs ?? TRIAL_MS);
    const next: MoveFile = { ...f, phase: "returning", until, why: null };
    await this.save(next);
    this.o.at?.("returned");
    void this.o.call(g.plugin, g.rpc, { v: 1, ask: "take", app: f.app, handled: await this.o.handled() }, 28_000);
    this.o.connect(); // held until the time is up, then its own again
    this.run(() => this.awaitReturn(next));
  }
  private async awaitReturn(f: MoveFile): Promise<void> {
    for (;;) {
      if (this.stopped) return;
      const o = await this.o.owner.read(f.app);
      if (o.state === "settled" && o.owner !== PLUGIN_ID) { await this.o.quiet(); await this.o.leave(); await this.save({ ...f, phase: "back", why: null }); this.looked = null; return; }
      if (o.state === "settled" || o.state === "expired" && (await this.o.owner.mayConnect(f.app, false)).may) {
        await this.save({ ...f, phase: "moved", why: `${f.name} didn't take it, so it stays here.` }); this.o.connect(); return;
      }
      await sleep(100);
    }
  }
}
