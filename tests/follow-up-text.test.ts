import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Files } from "../server/files.ts";
import { pictureRpc } from "../shared/chat.ts";
import { readFollowUp } from "../shared/follow-up-text.ts";
import { parts, promptOf, readPrompt, type Seen } from "../shared/message.ts";

// The same file as tests/fixtures/slack-text.json in Follow-up, which tests that it writes these texts. A change goes to both.
const cases = JSON.parse(await readFile(new URL("./follow-up-text.json", import.meta.url), "utf8")) as { name: string; text: string; images?: string[]; reads: Seen[] }[];
const of = (name: string) => cases.find(c => c.name === name)!;
for (const c of cases) test(`Follow-up's text: ${c.name}`, () => {
  assert.deepEqual(readFollowUp(c.text, c.images), c.reads);
  assert.equal(readPrompt(c.text), null);
});
test("a text that doesn't fit to its end stays plain text", () => {
  const { text } = of("a plain message"), line = /\[thread\] Message .*\n/;
  const others = ["", "hi", promptOf([`hi\n\n${parts.from(null, "1700000000.000100")}`], false),
    text.replace(line, ""), text.replace("3 lines", "2 lines"), text.replace("3 lines", "4 lines"), text.replace("3 lines", "900000 lines"), `${text}\n\nand more`, `${text}\n\n[image] x.png`, text.slice(0, text.indexOf("Answer on")), `so:\n${text}`,
    text.replace("Slack, from", "Telegram, from"), `${text}\n<paseo-message kind="agent-message" />`];
  for (const [n, x] of others.entries()) assert.equal(readFollowUp(x), null, `${n}: ${x.slice(0, 80)}`);
});
test("a link to another message than the one it stands for isn't shown", () => {
  const { text } = of("a plain message");
  assert.equal(readFollowUp(text.replace("p1700000000000100", "p1600000000000100"))![0]!.link, null);
});
test("without every picture the text names there is no card: Paseo's own row shows them", () => {
  const { text, images } = of("a picture");
  for (const some of [undefined, [], images!.slice(1), [...images!, "x"]]) assert.equal(readFollowUp(text, some), null);
});
test("a picture Paseo keeps with a prompt is drawn; nothing else in its folders is", async t => {
  const home = await mkdtemp(join(tmpdir(), "slack-uploads-")); t.after(() => rm(home, { recursive: true, force: true }));
  const files = new Files({ directory: join(home, "slack"), home, token: async () => null, base: "http://127.0.0.1:1" }), png = Buffer.from("89504e470d0a1a0a", "hex");
  const id = (n: number) => `upload_0000000${n}-0000-4000-8000-000000000000`, put = async (n: number, name: string, bytes: Buffer | string) => { await mkdir(join(home, "uploads", id(n)), { recursive: true }); await writeFile(join(home, "uploads", id(n), name), bytes); };
  await put(1, "plan.png", png); await put(2, "notes.txt", "a secret"); await put(3, "big.png", Buffer.concat([png, Buffer.alloc(7 << 20)]));
  await mkdir(join(home, "uploads", id(4))); await symlink(join(home, "uploads", id(1), "plan.png"), join(home, "uploads", id(4), "x.png"));
  assert.deepEqual(await files.picture(id(1)), { uri: `data:image/png;base64,${png.toString("base64")}`, why: null });
  for (const n of [2, 3, 4, 5]) { const r = await files.picture(id(n)); assert.equal(r.uri, null); assert.ok(r.why); }
  for (const file of ["upload_../../x", `${id(1)}/..`, "upload_", "plan.png"]) assert.equal(pictureRpc.input.safeParse({ file }).success, false, file);
  assert.equal(pictureRpc.input.safeParse({ file: id(1) }).success, true);
});
