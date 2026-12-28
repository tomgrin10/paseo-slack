// A turn longer than a page of Paseo's timeline. Paseo 0.23 has a limit for every page (below), whatever is asked;
// 0.22 gives the oldest turn of a page whole.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PaseoLink, type Row } from "../server/paseo.ts";
import { PAGE_ROWS } from "../server/turn-rows.ts";

/** Its TIMELINE_PAGE_BUDGET, with PAGE_ROWS: 512 KiB. */
const PAGE_BYTES = 524_288;
type Ask = { direction: "tail" | "before"; limit: number; wholeTurns?: boolean; cursor?: { epoch: string; seq: number } };
const row = (turnId: string | null, type: string, more = {}): Row => ({ turnId, timestamp: "2026-03-04T09:00:00.000Z", item: { type, ...more } });
const steps = (turnId: string, n: number, text = "") => Array.from({ length: n }, (_, i) => row(turnId, "tool_call", { callId: `toolu_${i}`, text }));
const turn = (id: string, n: number, text?: string) => [row(id, "user_message", { clientMessageId: `slack-${id}` }), ...steps(id, n, text), row(id, "assistant_message", { text: `done ${id}` })];

/** Pages as each version cuts them (0.22.4: timeline-projection.ts, 0.23.0: page-selector.ts). A row's place is its seq, from 1. */
function paseo(version: "0.22" | "0.23", rows: Row[], reset = false) {
  const asks: Ask[] = [];
  const client = {
    close: async () => undefined,
    fetchAgentTimeline: async (_id: string, o: Ask) => {
      asks.push(o);
      const end = o.direction === "tail" ? rows.length : o.cursor!.seq - 1, most = version === "0.23" ? PAGE_ROWS : Infinity, max = version === "0.23" ? PAGE_BYTES : Infinity;
      let start = end, bytes = 2;
      while (start > 0) {
        const next = rows[start - 1]!, size = Buffer.byteLength(JSON.stringify(next)) + 1, taken = end - start;
        if (taken >= Math.min(o.limit, most) && !(o.wholeTurns && next.turnId === rows[start]!.turnId)) break;
        if (taken && (taken >= most || bytes + size > max)) break;
        bytes += size; start--;
      }
      return { entries: rows.slice(start, end), hasOlder: start > 0, startCursor: end ? { epoch: "e", seq: start + 1 } : null, reset: reset && o.direction === "before" };
    },
  };
  const link = new PaseoLink("/nowhere");
  Object.assign(link, { client });
  return { asks, turns: async () => { try { return await link.agents.turns("agent-one"); } finally { await link.close(); } } };
}
const short = (all: Awaited<ReturnType<ReturnType<typeof paseo>["turns"]>>) => all.map(t => [t.id, t.prompts, t.answer, t.ended]);

for (const version of ["0.22", "0.23"] as const) {
  const long = async (rows: Row[]) => short(await paseo(version, rows).turns()).at(-1);
  test(`${version}: a turn of many steps still has the message that asked for it`, async () => {
    for (const n of [PAGE_ROWS - 2, PAGE_ROWS - 1, 300, 1_000]) assert.deepEqual(await long([...turn("a", 3), ...turn("b", n)]), ["b", ["slack-b"], "done b", true], `${n} steps`);
  });
  test(`${version}: so does a turn of few but large steps`, async () => {
    assert.deepEqual(await long([...turn("a", 3), ...turn("b", 60, "x".repeat(40_000))]), ["b", ["slack-b"], "done b", true]);
  });
  test(`${version}: and the first turn of a chat`, async () => {
    assert.deepEqual(await long(turn("b", 300)), ["b", ["slack-b"], "done b", true]);
  });
  test(`${version}: a message that came in the middle doesn't hide an earlier one`, async () => {
    // The page ends right at the later message: it looks like a start, but somebody else asked first.
    const rows = [...turn("a", 3), row("b", "tool_call", { callId: "paseo-agent-message:1" }), ...steps("b", 50), row("b", "user_message", { clientMessageId: "slack-b" }), ...steps("b", 198), row("b", "assistant_message", { text: "done b" })];
    assert.deepEqual(await long(rows), ["b", [null, "slack-b"], "done b", true]);
  });
  test(`${version}: a long turn that isn't the last one is whole too`, async () => {
    assert.deepEqual(short(await paseo(version, [...turn("a", 3), ...turn("b", 300), ...turn("c", 2)]).turns()), [["b", ["slack-b"], "done b", true], ["c", ["slack-c"], "done c", true]]);
  });
  test(`${version}: short turns cost one more small read, of one row`, async () => {
    const p = paseo(version, Array.from({ length: 40 }, (_, i) => turn(`t${i}`, 2)).flat());
    const got = short(await p.turns());
    assert.ok(got.length >= 7 && got.every(([id, prompts]) => (prompts as string[])[0] === `slack-${id as string}`));
    assert.deepEqual(p.asks.map(a => [a.direction, a.limit]), [["tail", 30], ["before", 1]]);
  });
}
test("0.23: a turn without an end isn't read forever, and without its start it isn't given at all", async () => {
  const p = paseo("0.23", [...turn("a", 3), ...turn("b", 30_000)]);
  assert.deepEqual(await p.turns(), []);
  assert.ok(p.asks.length <= 52, `${p.asks.length} reads`);
});
test("a chat that was rewound while it was read is an error, never half a turn", async () => {
  await assert.rejects(paseo("0.23", turn("b", 300), true).turns(), /changed while/);
});
