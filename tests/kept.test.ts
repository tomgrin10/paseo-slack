import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SlackService } from "../server/service.ts";
import { readJson } from "../server/files-atomic.ts";

// Errors end up in Paseo's log, and Node's own says what it stumbled over with the characters around it.
test("a damaged file is an error that names it and quotes nothing from it", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-slack-kept-")), at = join(home, "plugin-data", "slack");
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(at, { recursive: true });
  const private_ = "kumquat", damaged = `${private_}{"version":1}`;
  for (const f of ["inbox.json", "agent-chat.json", "sent.json", "files.json", "threads.json", "offers.json", "line.json"]) {
    await writeFile(join(at, f), damaged);
    await assert.rejects(readJson(join(at, f)), (e: Error) => e.message.includes(f) && !e.message.includes(private_.slice(0, 3)));
  }
  assert.equal(await readJson(join(at, "nothing.json")), null);
  // And so through the whole plugin: every read of a kept file goes by there.
  const said: string[] = [], keep = (e: unknown) => { said.push(String((e as Error)?.message ?? e)); };
  await writeFile(join(at, "app-token"), "xapp-1-A0EXAMPLE1-1-invented\n");
  const s = new SlackService({ paseoHome: home, base: "http://127.0.0.1:9", call: async () => ({ status: "absent" }) as never, log: l => { said.push(l); }, backoff: { min: 5, max: 10 } });
  await s.start().catch(keep); await s.setup().catch(keep); await s.inbox.dm("x").catch(keep); await s.threads.has("x").catch(keep); await s.agentChat.lastThread("x", "y").catch(keep);
  await s.files.get("x", 1).catch(keep); await s.send({ key: "k", person: "x", thread: null, text: "t" }).catch(keep);
  await s.stop().catch(keep);
  assert.ok(said.length > 3); assert.deepEqual(said.filter(l => l.includes(private_.slice(0, 3))), []);
});
