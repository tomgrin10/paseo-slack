import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { pressed } from "../client/press.ts";

test("only the pressed button turns, and the others wait", () => {
  const row = (now: string | null) => ["one", "two", "three"].map(id => pressed(now, id));
  assert.deepEqual(row(null), Array(3).fill({ loading: false, disabled: false }));
  assert.deepEqual(row("two"), [{ loading: false, disabled: true }, { loading: true, disabled: false }, { loading: false, disabled: true }]);
  assert.deepEqual([pressed(null, "one", true), pressed("one", "one", true)], [{ loading: false, disabled: true }, { loading: true, disabled: false }]);
});
test("no button on the pages turns because of what another one does", async () => {
  // Of one action alone: a list read again, or looking again. Everything that is sent goes through `pressed`.
  const own = /^(page\.isFetching|all\.isFetching|looking)$/, found: string[] = []; let on = 0;
  for (const f of (await readdir("client")).filter(f => f.endsWith(".tsx") && f !== "kit.tsx")) {
    const text = await readFile(`client/${f}`, "utf8");
    for (const [, by] of text.matchAll(/ loading=\{([^}]*)\}/g)) if (!own.test(by!)) found.push(`${f}: loading={${by}}`);
    const ids = [...text.matchAll(/\{\.\.\.(?:s|act)\.on\("([^"]+)"/g)].map(m => m[1]!); on += ids.length;
    // What Enter sends has the id of a button that is there.
    for (const [, id] of text.matchAll(/s\.send\(\{[^\n]*?\}, (?:x === null \? "[^"]+" : )?"([^"]+)"\)/g)) if (!ids.includes(id!)) found.push(`${f}: ${id} is no button`);
  }
  assert.deepEqual(found, []); assert.ok(on >= 20, `only ${on} buttons found`);
});
