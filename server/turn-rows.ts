import type { Row } from "./paseo.ts";

export type TimelineAsk = { direction: "tail" | "before"; limit: number; wholeTurns?: true; cursor?: Cursor };
export type TimelinePage = { entries: Row[]; hasOlder: boolean; startCursor: Cursor | null; reset?: boolean };
type Cursor = { epoch: string; seq: number };
/** At least this many rows, for the turns that ended lately. */
const TURN_ROWS = 30;
/** Paseo 0.23 gives no more in one page (nor over 512 KiB). */
export const PAGE_ROWS = 200;
const MAX_PAGES = 50;

/**
 * The newest rows of a chat, with every turn in them whole. Paseo 0.23 cuts a long turn at the size of a page, so older
 * pages are read until a row of another turn shows where the oldest one began. A message at the top of a page is no sign of
 * that: a turn can get more than one, and whose they all are decides if its answer may be posted.
 * A turn whose beginning isn't reached is left out.
 */
export async function wholeTurnRows(read: (ask: TimelineAsk) => Promise<TimelinePage>): Promise<Row[]> {
  let page = await read({ direction: "tail", limit: TURN_ROWS, wholeTurns: true });
  const rows = page.entries, oldest = rows.find(r => r.turnId)?.turnId, pages: Row[][] = [];
  if (!oldest) return rows;
  for (let n = 0; page.hasOlder && page.startCursor; n++) {
    if (n === MAX_PAGES) return rows.filter(r => r.turnId !== oldest);
    // Mostly the turn is whole already, and one row tells.
    page = await read({ direction: "before", cursor: page.startCursor, limit: n ? PAGE_ROWS : 1 });
    if (page.reset) throw new Error("The chat changed while it was read");
    pages.push(page.entries.filter(r => r.turnId === oldest));
    if (page.entries.some(r => r.turnId && r.turnId !== oldest)) break;
  }
  return [...pages.reverse().flat(), ...rows];
}
