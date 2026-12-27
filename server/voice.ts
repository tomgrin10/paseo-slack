import { spawn } from "node:child_process";
import { connect } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { sleep } from "./backoff.ts";

/**
 * A voice clip to text on this computer: ffmpeg makes plain sound of it, and the Dictation plugin's engine writes it down
 * (its docs/socket.md). Nothing leaves the computer. Null when one of the two isn't there or it takes too long: the
 * agent then gets the clip itself.
 */
export type VoiceOptions = { paseoHome: string; ffmpeg?: string; timeoutMs?: number; log?: (line: string) => void };
const TIMEOUT_MS = 120_000, VERSION = 1, RATE = 16_000, SOURCE = "Slack";

export async function hear(file: string, o: VoiceOptions): Promise<string | null> {
  const engine = await openEngine(join(o.paseoHome, "dictation", "engine.sock")).catch(() => null);
  if (!engine) return null;
  let over = false, stop = () => undefined as void;
  const timer = setTimeout(() => { over = true; stop(); engine.close(); }, o.timeoutMs ?? TIMEOUT_MS);
  let recording: string | null = null;
  try {
    if (Number((await engine.call("hello")).version) < VERSION) return null;
    const p = spawn(o.ffmpeg ?? "ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "pipe:1"], { stdio: ["ignore", "pipe", "ignore"] });
    stop = () => { p.kill("SIGKILL"); };
    const ended = new Promise<boolean>(resolve => { p.on("error", () => resolve(false)); p.on("close", code => resolve(code === 0)); });
    let rest = Buffer.alloc(0), seq = 0;
    const send = async (pcm: Buffer) => {
      recording ??= String((await engine.call("start", { source: SOURCE })).id);
      await engine.call("chunk", { recording, seq: seq++, pcm: pcm.toString("base64") });
    };
    for await (const piece of p.stdout) {
      rest = Buffer.concat([rest, piece as Buffer]);
      for (let at = cutAt(rest); at; at = cutAt(rest)) { await send(rest.subarray(0, at)); rest = rest.subarray(at); }
    }
    if (!await ended) throw new Error("ffmpeg couldn't read it, or isn't there");
    if (rest.length > 1) await send(rest.subarray(0, rest.length & ~1));
    if (!recording) return "";
    await engine.call("finish", { recording, total: seq });
    for (;;) {
      const r = await engine.call("get", { recording });
      if (r.state === "done") { await engine.call("inserted", { recording }).catch(() => undefined); return String(r.text ?? "").trim(); }
      if (r.state !== "recording" && r.state !== "transcribing") throw new Error(`Dictation says ${String(r.state)}`);
      await sleep(300);
    }
  } catch (error) {
    o.log?.(`a voice clip wasn't turned into text: ${over ? "it took too long" : String((error as Error)?.message ?? error).slice(0, 200)}`);
    if (recording && !over) await Promise.race([engine.call("cancel", { recording }).catch(() => undefined), sleep(2_000)]);
    return null;
  } finally { clearTimeout(timer); stop(); engine.close(); }
}

const SECOND = RATE * 2, WINDOW = SECOND / 10;
/** Where to cut sound into parts: the quietest tenth of a second between 6 and 10 s, so words stay whole. 0: not yet. */
export function cutAt(pcm: Buffer): number {
  if (pcm.length < 10 * SECOND) return 0;
  let best = 0, quietest = Infinity;
  for (let at = 6 * SECOND; at + WINDOW <= 10 * SECOND; at += WINDOW) {
    let sum = 0;
    for (let i = at; i < at + WINDOW; i += 2) sum += pcm.readInt16LE(i) ** 2;
    if (sum < quietest) { quietest = sum; best = at + WINDOW / 2; }
  }
  return best;
}

type Answer = Record<string, unknown>;
function openEngine(path: string): Promise<{ call(op: string, args?: Answer): Promise<Answer>; close(): void }> {
  return new Promise((resolve, reject) => {
    const socket = connect(path), waiting = new Map<number, { ok: (a: Answer) => void; no: (e: Error) => void }>();
    let n = 0, closed = false;
    socket.on("error", reject);
    socket.on("close", () => { closed = true; reject(new Error("closed")); for (const w of waiting.values()) w.no(new Error("Dictation closed the connection")); waiting.clear(); });
    createInterface({ input: socket }).on("line", line => {
      let m: { id?: number; ok?: boolean; result?: Answer | null; error?: string };
      try { m = JSON.parse(line); } catch { return; }
      const w = waiting.get(m.id ?? -1);
      if (!w) return;
      waiting.delete(m.id!);
      if (m.ok) w.ok(m.result ?? {}); else w.no(new Error(m.error ?? "Dictation refused"));
    }).on("error", () => undefined);
    socket.once("connect", () => resolve({
      call: (op, args = {}) => new Promise((ok, no) => { if (closed) { no(new Error("Dictation closed the connection")); return; } const id = ++n; waiting.set(id, { ok, no }); socket.write(`${JSON.stringify({ ...args, id, op })}\n`); }),
      close: () => { closed = true; socket.destroy(); },
    }));
  });
}
