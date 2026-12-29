import { Worker } from "node:worker_threads";

/**
 * What Cloudflare asks before it makes an account without signing in: k times g SHA-256, one after the other (Cloudflare's docs,
 * "Claim deployments"). Ten seconds and more of plain counting, so it runs beside the plugin and never in its own thread.
 */
export type Puzzle = { seed: string; k: number; g: number };
export const MOST = 64_000_000;
const PUZZLE_MS = 10 * 60_000;
export const isPuzzle = (p: unknown): p is Puzzle => { const { seed, k, g } = (p ?? {}) as Partial<Puzzle>; return typeof seed === "string" && Buffer.from(seed, "base64url").length === 32 && Number.isSafeInteger(k) && Number.isSafeInteger(g) && k! > 0 && g! > 0 && k! * g! <= MOST; };

/** As text, because Paseo bundles a plugin and a thread needs a file or its source. Plain JavaScript is much faster here than a call of Node's own for each 32 bytes. */
const SOURCE = `"use strict";
const { parentPort, workerData } = require("node:worker_threads"), { createHash } = require("node:crypto");
const { seed, k, g } = workerData, bytes = Buffer.from(seed, "base64url");
const K = new Uint32Array(64), H = new Uint32Array(8), W = new Int32Array(64), part = x => (x - Math.floor(x)) * 2 ** 32;
for (let c = 2, n = 0; n < 64; c++) { let prime = true; for (let d = 2; d * d <= c; d++) if (c % d === 0) { prime = false; break; } if (prime) { if (n < 8) H[n] = part(Math.sqrt(c)); K[n++] = part(Math.cbrt(c)); } }
function step(s) {
  for (let i = 0; i < 8; i++) W[i] = s[i];
  W[8] = 0x80000000 | 0; for (let i = 9; i < 15; i++) W[i] = 0; W[15] = 256;
  for (let i = 16; i < 64; i++) { const x = W[i - 15], y = W[i - 2]; W[i] = (W[i - 16] + W[i - 7] + ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ x >>> 3) + ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ y >>> 10)) | 0; }
  let a = H[0] | 0, b = H[1] | 0, c = H[2] | 0, d = H[3] | 0, e = H[4] | 0, f = H[5] | 0, g = H[6] | 0, h = H[7] | 0;
  for (let i = 0; i < 64; i++) {
    const t1 = (h + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + (e & f ^ ~e & g) + K[i] + W[i]) | 0, t2 = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b ^ a & c ^ b & c)) | 0;
    h = g; g = f; f = e; e = d + t1 | 0; d = c; c = b; b = a; a = t1 + t2 | 0;
  }
  s[0] = a + H[0] | 0; s[1] = b + H[1] | 0; s[2] = c + H[2] | 0; s[3] = d + H[3] | 0; s[4] = e + H[4] | 0; s[5] = f + H[5] | 0; s[6] = g + H[6] | 0; s[7] = h + H[7] | 0;
}
const s = new Int32Array(8), out = Buffer.alloc((k + 1) * 32); for (let i = 0; i < 8; i++) s[i] = bytes.readInt32BE(i * 4);
const put = n => { for (let i = 0; i < 8; i++) out.writeInt32BE(s[i], n * 32 + i * 4); };
step(s); put(0);
if (!out.subarray(0, 32).equals(createHash("sha256").update(bytes).digest())) throw new Error("counted wrong");
for (let n = 1; n <= k; n++) { for (let i = 0; i < g; i++) step(s); put(n); }
parentPort.postMessage(out.toString("base64"));`;

/** The checkpoints, as Cloudflare wants them. Ends at once when `signal` says so. */
export function solve(p: Puzzle, signal?: AbortSignal): Promise<string> {
  if (!isPuzzle(p)) return Promise.reject(new Error("not a puzzle"));
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("stopped"));
    // Nothing of this process goes along: no environment, no flags.
    const w = new Worker(SOURCE, { eval: true, workerData: { seed: p.seed, k: p.k, g: p.g }, env: {}, execArgv: [] });
    const end = (error: Error | null, said?: string) => { clearTimeout(timer); signal?.removeEventListener("abort", stop); void w.terminate(); if (error) reject(error); else resolve(said!); };
    const stop = () => end(new Error("stopped")), timer = setTimeout(() => end(new Error("too slow")), PUZZLE_MS);
    signal?.addEventListener("abort", stop, { once: true });
    w.once("message", (said: string) => end(null, said)); w.once("error", error => end(error as Error)); w.once("exit", () => end(new Error("ended early")));
  });
}
