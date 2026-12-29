/** Waits for something to be so. Never a fixed sleep in place of it. The limit only ends a wait for what never comes, so it leaves room for a very busy computer. */
export async function until(what: string, ok: () => unknown | Promise<unknown>, ms = 60_000): Promise<void> {
  for (const end = Date.now() + ms; ;) {
    if (await ok()) return;
    if (Date.now() > end) throw new Error(`Never so: ${what}`);
    await new Promise(r => setTimeout(r, 10));
  }
}
