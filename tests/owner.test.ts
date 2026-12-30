import assert from "node:assert/strict";
import { mkdtemp, rm, readdir, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { LineOwner } from "../server/line-owner/index.ts";
import { WorkerLock } from "../server/worker-lock.ts";

const APP = "A0ACME0042";
async function folder(t: TestContext) { const d = await mkdtemp(join(tmpdir(), "paseo-slack-owner-")); t.after(() => rm(d, { recursive: true, force: true })); return d; }
async function two(t: TestContext) {
  const directory = await folder(t), clock = { at: 1_000 }, now = () => clock.at;
  return { clock, directory, old: new LineOwner({ directory, me: "follow-up", now }), next: new LineOwner({ directory, me: "slack", now }) };
}

test("no record: only the one who had the app before may connect", async t => {
  const { old, next } = await two(t);
  assert.equal((await old.mayConnect(APP, true)).may, true);
  assert.equal((await next.mayConnect(APP, false)).may, false);
});
test("during the trial only the new owner may; confirmed, it stays so for good", async t => {
  const { old, next, clock } = await two(t);
  await old.give(APP, "slack", 100);
  assert.deepEqual(await old.mayConnect(APP, true), { may: false, again: 1_100 });
  assert.equal((await next.mayConnect(APP, false)).may, true);
  assert.equal(await next.confirm(APP), true);
  clock.at = 1e9;
  assert.equal((await old.mayConnect(APP, true)).may, false, "never takes over by itself after that");
  assert.equal((await next.mayConnect(APP, false)).may, true);
});
test("time up: the old owner has it, and a late confirm says no", async t => {
  const { old, next, clock } = await two(t);
  await old.give(APP, "slack", 100);
  clock.at = 1_100;
  assert.equal((await next.mayConnect(APP, false)).may, false);
  assert.equal((await old.mayConnect(APP, true)).may, true);
  clock.at = 1_050; // a clock that was set back, or a process that read it before it was frozen
  assert.equal(await next.confirm(APP), false);
  assert.equal((await next.mayConnect(APP, false)).may, false);
  assert.equal((await old.mayConnect(APP, true)).may, true);
});
test("confirm and time up at the same moment: exactly one wins, every time", async t => {
  const { directory } = await two(t);
  for (let i = 0; i < 100; i++) {
    const before = { at: 0 }, old = new LineOwner({ directory, me: "follow-up", now: () => 200 }), next = new LineOwner({ directory, me: "slack", now: () => before.at });
    await new LineOwner({ directory, me: "follow-up", now: () => 0 }).give(APP, "slack", 100);
    const [a, b] = await Promise.all([next.confirm(APP), old.mayConnect(APP, true).then(m => m.may)]);
    assert.equal(Number(a) + Number(b), 1);
  }
  assert.ok((await readdir(directory)).filter(f => f.endsWith(".decided")).length <= 1, "old decisions are cleared away");
});
test("giving up hands it back at once; after a confirm it can't", async t => {
  const { old, next } = await two(t);
  await old.give(APP, "slack", 100);
  assert.equal(await next.giveUp(APP), true);
  assert.equal((await old.mayConnect(APP, true)).may, true);
  await old.give(APP, "slack", 100); await next.confirm(APP);
  assert.equal(await next.giveUp(APP), false);
});
test("a record that can't be read lets nobody connect", async t => {
  const { old, next, directory } = await two(t);
  await writeFile(join(directory, `${APP}.json`), "{}");
  await assert.rejects(old.mayConnect(APP, true)); await assert.rejects(next.mayConnect(APP, false));
});

test("one worker at a time: the second waits, and stops waiting when told", async t => {
  const path = join(await folder(t), "worker.lock"), o = { pollMs: 5 }, a = new WorkerLock(path, o), b = new WorkerLock(path, o);
  assert.equal(await a.take(), true);
  let has = false;
  const waiting = b.take().then(ok => { has = ok; return ok; });
  await new Promise(r => setTimeout(r, 40));
  assert.equal(has, false);
  await a.release();
  assert.equal(await waiting, true);
  const c = new WorkerLock(path, o), third = c.take();
  await c.release();
  assert.equal(await third, false);
  assert.equal(await b.held(), true, "the one that gave up waiting didn't take it away");
  await b.release();
});
test("a worker that is gone, or silent for too long, is taken over and knows it", async t => {
  const path = join(await folder(t), "worker.lock");
  await writeFile(path, "999999999:x"); // no such process
  const a = new WorkerLock(path, { pollMs: 5, staleMs: 1_000 });
  assert.equal(await a.take(), true);
  await utimes(path, new Date(0), new Date(0));
  const b = new WorkerLock(path, { pollMs: 5, staleMs: 1_000 });
  assert.equal(await b.take(), true);
  assert.equal(await a.held(), false);
  await a.release();
  assert.equal(await b.held(), true, "letting go of a lost lock leaves the new holder's alone");
  await b.release();
});
test("released: only by the one who has it, never during a trial, and a decision from before goes with it", async t => {
  const { old, next, clock, directory } = await two(t);
  await old.give(APP, "slack", 100); await next.release(APP); await old.release(APP);
  assert.equal((await next.read(APP)).state, "trial");
  await next.confirm(APP); await old.release(APP);
  assert.deepEqual(await next.read(APP), { state: "settled", owner: "slack" });
  await next.release(APP); clock.at = 1e9;
  assert.deepEqual([(await next.read(APP)).state, await readdir(directory)], ["none", []]);
  await next.release(APP);
});
