/** Waits that double from `min` to `max`, with jitter. */
export function backoffMs(failures: number, { min = 1_000, max = 60_000, random = Math.random }: { min?: number; max?: number; random?: () => number } = {}): number {
  const ceiling = Math.min(max, min * 2 ** Math.min(30, Math.max(0, failures - 1)));
  return Math.max(min, Math.round(ceiling * random()));
}

export const sleep = (ms: number): Promise<void> => new Promise(resolve => { const t = setTimeout(resolve, ms); (t as { unref?: () => void }).unref?.(); });
