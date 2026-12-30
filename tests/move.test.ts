import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fakeSlack, FAKE_APP, type FakeSlack } from "./support/fake-slack.ts";
import { FakeFollowUp } from "./support/fake-follow-up.ts";
import { CHECKOUT, setUpReal } from "./support/real-follow-up.ts";
import { LineOwner } from "../server/line-owner/index.ts";
import { until } from "./support/until.ts";

// The other side is a stand-in made of this plugin's parts, or with PASEO_FOLLOW_UP=<checkout> Follow-up's real code.
// Every way a move can go, each side in a process of its own. However it ends: one connection, and each message once.
/** Short where a test waits for the time to be up, long where a move has to work on a slow computer. On a very busy one the short one can be up before the step a test is about: MOVE_TRIAL_MS. */
const TRIAL_MS = Number(process.env.MOVE_TRIAL_MS) || 2_000, LONG_MS = 60_000;
type Side = "slack" | "follow-up";

class Computer {
  readonly slack: FakeSlack; readonly home: string; readonly got: string;
  readonly procs: Partial<Record<Side, ChildProcess>> = {};
  private readonly waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void; side: Side }>();
  private n = 0;
  said: string[] = [];
  logs: string[] = [];
  trialMs = TRIAL_MS;
  constructor(slack: FakeSlack, home: string) { slack.page = 50; this.slack = slack; this.home = home; this.got = join(home, "got.txt"); }
  static async make(): Promise<Computer> {
    const c = new Computer(await fakeSlack(), await mkdtemp(join(tmpdir(), "paseo-slack-move-")));
    const first = c.slack.say("old, answered before"), f = new FakeFollowUp({ home: c.home, base: c.slack.base, onMessage: () => undefined });
    if (CHECKOUT) await setUpReal(c.home, c.slack, first); else await f.setUp(c.slack, first);
    return c;
  }
  async run(side: Side, dieAt: string | null = null): Promise<void> {
    const child = this.procs[side] = spawn(process.execPath, [...(CHECKOUT ? ["--import", join(CHECKOUT, "node_modules/tsx/dist/loader.mjs")] : ["--experimental-strip-types"]), "--no-warnings", join(import.meta.dirname, "support/side.ts"), JSON.stringify({ side, home: this.home, base: this.slack.base, trialMs: this.trialMs, dieAt, got: this.got })], { stdio: ["pipe", "pipe", "inherit"] });
    child.stdin!.on("error", () => undefined);
    child.on("exit", () => { if (this.procs[side] === child) delete this.procs[side]; for (const [id, w] of this.waiting) if (w.side === side) { this.waiting.delete(id); w.no(new Error("gone")); } });
    let up!: () => void;
    const ready = new Promise<void>(r => { up = r; });
    createInterface({ input: child.stdout! }).on("line", line => {
      const m = JSON.parse(line);
      if (m.up) return up();
      if (m.log) { this.logs.push(`${side}: ${m.log}`); return; }
      if (m.done) { const w = this.waiting.get(m.done); this.waiting.delete(m.done); m.error ? w?.no(new Error(m.error)) : w?.ok(m.value); return; }
      // A call to the other plugin: Paseo in between.
      this.ask(m.plugin, m.rpc, m.input).then(value => ({ status: "ok", value }), error => String(error.message) === "not there" ? { status: "absent", reason: "not-installed" } : { status: "unknown", reason: "error", message: error.message })
        .then(result => child.stdin!.write(JSON.stringify({ answer: m.call, result }) + "\n"));
    });
    await Promise.race([ready, new Promise(r => child.once("exit", r))]);
  }
  ask(side: Side, rpc: string, input: unknown): Promise<any> {
    const child = this.procs[side];
    if (!child) return Promise.reject(new Error("not there"));
    const id = ++this.n;
    return new Promise((ok, no) => { this.waiting.set(id, { ok, no, side }); child.stdin!.write(JSON.stringify({ id, rpc, input }) + "\n"); });
  }
  say(text: string): void { this.said.push(text); this.slack.say(text); }
  async kill(side: Side, signal: NodeJS.Signals = "SIGKILL"): Promise<void> { const p = this.procs[side]; if (!p) return; const gone = new Promise(r => p.once("exit", r)); p.kill(signal); await gone; }
  async gotten(): Promise<string[]> { return (await readFile(this.got, "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => l.split("\t")[0]!); }
  async owner(): Promise<string> { const o = await new LineOwner({ directory: join(this.home, "plugin-data/slack-line"), me: "nobody" }).read(FAKE_APP); return o.state === "settled" ? o.owner : o.state; }
  /** The end of every one of these: one connection, one owner, each message once, in the order it was written. */
  async endsWith(owner: Side): Promise<void> {
    await until(`${owner} has it`, async () => await this.owner() === owner && this.slack.open() === 1).catch(async e => { throw new Error(`${e.message}: owner ${await this.owner()}, ${this.slack.open()} open\n${this.logs.slice(-15).join("\n")}`); });
    this.say("after");
    await this.arriving().catch(async e => { throw new Error(`${e.message}: ${await this.gotten()} of ${this.said}\n${this.logs.slice(-15).join("\n")}`); });
    // Another round of reading back finds nothing new.
    const before = this.slack.sockets.length;
    this.slack.disconnect();
    await until("it connected again", () => this.slack.sockets.length > before && this.slack.open() === 1);
    this.say("last");
    await until("the last one arrived", async () => (await this.gotten()).length >= this.said.length);
    assert.deepEqual([...await this.gotten()].sort(), [...this.said].sort());
    assert.equal(await this.owner(), owner);
    assert.equal(this.slack.open(), 1);
  }
  /** How many wait depends on how slow the computer is, so the time counts from the last one that came. */
  async arriving(): Promise<void> {
    let had = -1, since = Date.now();
    await until("everything arrived", async () => {
      const n = (await this.gotten()).length;
      if (n !== had) { had = n; since = Date.now(); }
      if (Date.now() - since > 15_000) throw new Error("Never so: everything arrived");
      return n >= this.said.length;
    }, 55_000);
  }
  async close(): Promise<void> { for (const s of ["slack", "follow-up"] as const) { this.procs[s]?.kill("SIGCONT"); await this.kill(s); } await this.slack.close(); await rm(this.home, { recursive: true, force: true }); }
}
const on = async (dies: Partial<Record<Side, string>> = {}, trialMs = TRIAL_MS): Promise<Computer> => {
  const c = await Computer.make();
  c.trialMs = trialMs;
  await c.run("follow-up", dies["follow-up"] ?? null);
  await c.run("slack", dies.slack ?? null);
  await until("Follow-up is connected", () => c.slack.open() === 1);
  c.say("before");
  await until("it arrived", async () => (await c.gotten()).includes("before"));
  return c;
};
const move = async (c: Computer, what: "move" | "move-back" = "move") => { await c.ask("slack", "act", { do: what }).catch(() => undefined); };
/** Writes all the time while `during` runs. */
async function writing(c: Computer, during: () => Promise<void>): Promise<void> {
  let stop = false, n = 0;
  const pen = (async () => { while (!stop) { c.say(`during ${++n}`); await new Promise(r => setTimeout(r, 25)); } })();
  try { await during(); } finally { stop = true; await pen; }
}

test("a move takes the app over, and nothing written meanwhile is lost or comes twice", async t => {
  const c = await on({}, LONG_MS); t.after(() => c.close());
  await writing(c, async () => { await move(c); await until("moved", async () => (await c.ask("slack", "setup", {})).move.state === "moved"); });
  assert.equal(c.slack.most(), 1, "never two connections at once");
  await c.endsWith("slack");
  // An older Follow-up reads its keys by their old names: it finds none.
  await until("the keys are put aside", async () => await readFile(join(c.home, "plugin-data/follow-up/slack/app-token")).then(() => false, () => true));
});

test("the way back is the same, with the sides changed", async t => {
  const c = await on({}, LONG_MS); t.after(() => c.close());
  await move(c); await until("moved", async () => await c.owner() === "slack");
  await until("it says so", async () => (await c.ask("slack", "setup", {})).move.state === "moved");
  await writing(c, async () => { await move(c, "move-back"); await until("back", async () => await c.owner() === "follow-up"); });
  assert.equal(c.slack.most(), 1);
  await c.endsWith("follow-up");
  await until("the keys here are gone, and it can move again", async () => { const v = await c.ask("slack", "setup", {}); return !v.connected && v.move.state === "found"; });
});

// This plugin dies at each step and never comes back, as if it was removed or switched off in the middle.
for (const [step, owner] of [["given", "follow-up"], ["noted", "follow-up"], ["adopted", "follow-up"], ["hello", "follow-up"], ["read", "follow-up"], ["ready", "follow-up"]] as const)
  test(`it dies at "${step}" and stays away: ${owner} has it again by itself`, async t => {
    const c = await on({ slack: step }); t.after(() => c.close());
    await writing(c, async () => { await move(c); await until("it died", () => !c.procs.slack); });
    await c.endsWith(owner);
  });

// The same, and Paseo starts it again.
for (const step of ["given", "noted", "adopted", "hello", "read", "ready", "confirmed", "saved", "delivered"])
  test(`it dies at "${step}" and is started again: one side has it, each message once`, async t => {
    const c = await on({ slack: step }); t.after(() => c.close());
    await writing(c, async () => { await move(c); c.say("a message"); await until("it died", () => !c.procs.slack); await c.run("slack"); });
    await until("it is decided", async () => ["slack", "follow-up"].includes(await c.owner()));
    await c.endsWith(await c.owner() as Side);
  });

for (const step of ["closed", "gave"])
  test(`Follow-up dies at "${step}" and is started again`, async t => {
    const c = await on({ "follow-up": step }, step === "closed" ? LONG_MS : TRIAL_MS); t.after(() => c.close());
    await writing(c, async () => { await move(c); await until("it died", () => !c.procs["follow-up"]); await c.run("follow-up"); });
    await until("it is decided or never began", async () => ["slack", "follow-up", "none"].includes(await c.owner()));
    if (await c.owner() === "none") { await until("it is connected", () => c.slack.open() === 1); await move(c); await until("moved", async () => await c.owner() === "slack"); }
    await c.endsWith(await c.owner() as Side);
  });

test("it freezes in the middle and wakes after the time is up: it doesn't take the app a second time", async t => {
  const c = await on(); t.after(() => c.close());
  c.slack.slow("conversations.history", 400);
  await move(c);
  await until("it is connected", () => c.slack.open() === 1 && c.slack.calls.some(x => x.method === "conversations.history"));
  c.procs.slack!.kill("SIGSTOP");
  await until("Follow-up has it again", async () => await c.owner() === "follow-up");
  c.slack.slow("conversations.history", 0);
  for (let i = 0; i < 6; i++) c.say(`while frozen ${i}`);
  c.procs.slack!.kill("SIGCONT");
  // Follow-up's next hello reads back what the frozen connection swallowed.
  await until("only one is left", () => c.slack.open() === 1);
  c.slack.disconnect();
  await c.endsWith("follow-up");
  await until("it says it didn't work", async () => (await c.ask("slack", "setup", {})).move.state === "failed");
});

test("Slack refuses the connection here: Follow-up has it again at once, and Settings says why", async t => {
  const c = await on({}, LONG_MS); t.after(() => c.close());
  c.slack.fail("auth.test", { error: "invalid_auth" }, 1);
  const began = Date.now();
  await move(c);
  await until("it gave up", async () => (await c.ask("slack", "setup", {})).move.state === "failed");
  await until("Follow-up is connected", () => c.slack.open() === 1);
  assert.ok(Date.now() - began < TRIAL_MS, "it didn't wait for the time to be up");
  assert.match((await c.ask("slack", "setup", {})).move.why, /Follow-up has it again\.$/);
  await c.endsWith("follow-up");
  // And a second try works.
  await move(c); await until("moved", async () => await c.owner() === "slack");
  await c.endsWith("slack");
});

test("after a move Follow-up never takes over by itself, however long this plugin is away", async t => {
  const c = await on({}, LONG_MS); t.after(() => c.close());
  await move(c); await until("moved", async () => await c.owner() === "slack");
  await c.kill("slack"); await c.kill("follow-up"); await c.run("follow-up");
  await new Promise(r => setTimeout(r, TRIAL_MS + 500)); // the point is that nothing happens
  assert.equal(c.slack.open(), 0);
  c.say("while it was away");
  await c.run("slack");
  await c.endsWith("slack");
});

for (const step of ["quiet", "returned"])
  test(`on the way back it dies at "${step}" and is started again`, async t => {
    const c = await on({}, LONG_MS); t.after(() => c.close());
    await move(c); await until("moved", async () => await c.owner() === "slack");
    await until("it is written down", async () => (await c.ask("slack", "setup", {})).move.state === "moved");
    c.trialMs = TRIAL_MS;
    await c.kill("slack"); await c.run("slack", step);
    await until("it is connected", () => c.slack.open() === 1);
    await writing(c, async () => { await move(c, "move-back"); await until("it died", () => !c.procs.slack); await c.run("slack"); });
    await until("it is decided", async () => ["slack", "follow-up"].includes(await c.owner()));
    await c.endsWith(await c.owner() as Side);
  });

// One side is removed in the middle and the other wasn't running when the time was up: nobody is left who may settle it by
// itself, so a person's press has to.
for (const [how, dies] of [["before Follow-up saw it", null], ["when Follow-up was connected and hadn't confirmed", "took"]] as const)
  test(`removed on the way back, ${how}: one press in Follow-up connects it again`, { skip: CHECKOUT ? false : "the press is Follow-up's own code" }, async t => {
    const c = await on({}, LONG_MS); t.after(() => c.close());
    await move(c); await until("moved", async () => await c.owner() === "slack");
    await until("it is written down", async () => (await c.ask("slack", "setup", {})).move.state === "moved");
    c.trialMs = TRIAL_MS;
    await c.kill("slack"); await c.run("slack", dies ? null : "returned");
    await until("it is connected", () => c.slack.open() === 1);
    await c.kill("follow-up"); await c.run("follow-up", dies);
    await move(c, "move-back");
    if (dies) { await until("Follow-up died", () => !c.procs["follow-up"]); await c.kill("slack"); } else { await until("it died", () => !c.procs.slack); await c.kill("follow-up"); }
    await until("the time is up", async () => await c.owner() === "expired");
    c.say("while nobody had it");
    await c.run("follow-up");
    await until("it says so", async () => (await c.ask("follow-up", "status", {})).moved?.state === "gone");
    assert.equal(c.slack.open(), 0, "never by itself");
    await c.ask("follow-up", "again", {});
    await c.endsWith("follow-up");
  });

test("Follow-up is removed in the middle of a move here, and this side wasn't there in time: the two keys pasted here connect it", async t => {
  const c = await on({ slack: "hello" }); t.after(() => c.close());
  await move(c); await until("it died", () => !c.procs.slack); await c.kill("follow-up");
  await until("the time is up", async () => await c.owner() === "expired");
  c.say("while nobody had it");
  await c.run("slack");
  await until("the move ended", async () => (await c.ask("slack", "setup", {})).move.state === "none");
  assert.equal(c.slack.open(), 0, "never by itself");
  for (const [box, text] of [["app", c.slack.appToken], ["bot", c.slack.botToken]]) assert.equal((await c.ask("slack", "paste", { box, text })).ok, true);
  await until("connected", async () => (await c.ask("slack", "setup", {})).state === "connected");
  // Installed again, it gets the messages as before, and doesn't connect.
  await c.run("follow-up");
  await c.endsWith("slack");
});
