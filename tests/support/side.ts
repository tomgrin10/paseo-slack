// One side of a move in a process of its own, so a test can kill or freeze it as a crash or a sleeping computer would.
// The test is Paseo in between: `call` goes out as a line of JSON, answers and calls come in the same way.
import { createInterface } from "node:readline";
import { appendFile } from "node:fs/promises";
import { SlackService } from "../../server/service.ts";
import { FakeFollowUp } from "./fake-follow-up.ts";

const { side, home, base, trialMs, dieAt, got } = JSON.parse(process.argv[2]!) as { side: "slack" | "follow-up"; home: string; base: string; trialMs: number; dieAt: string | null; got: string };
const say = (m: unknown) => { process.stdout.write(JSON.stringify(m) + "\n"); };
const at = (step: string) => { if (step === dieAt) process.kill(process.pid, "SIGKILL"); };
const waiting = new Map<number, (r: any) => void>();
let n = 0;
const fast = { min: 10, max: 100 };
let handle: (rpc: string, input: any) => Promise<unknown>, start: () => Promise<void>;
if (side === "slack") {
  const s = new SlackService({ paseoHome: home, base, trialMs, at, backoff: fast, holdMs: 1_000, othersMs: 200, lock: { pollMs: 20 }, log: line => say({ log: line }),
    call: (plugin, rpc, input, timeoutMs) => new Promise(resolve => {
      const id = ++n, timer = setTimeout(() => { waiting.delete(id); resolve({ status: "unknown", reason: "timeout", message: "timeout" }); }, timeoutMs);
      waiting.set(id, r => { clearTimeout(timer); resolve(r); });
      say({ call: id, plugin, rpc, input });
    }) });
  start = () => s.start();
  handle = async (rpc, input) => {
    if (rpc === "act") { await s.act(input); return null; }
    if (rpc === "setup") return s.setup(true);
    if (rpc === "send") return s.out.send(input);
    throw new Error(rpc);
  };
} else {
  // Its Assistant's list, on disk before it answers.
  const f = new FakeFollowUp({ home, base, at, log: line => say({ log: line }), onMessage: d => appendFile(got, `${d.kind === "message" ? d.text : d.value}\n`) });
  start = async () => { f.start(); };
  handle = async (rpc, input) => {
    if (rpc === "follow.slack-handover") return f.handover(input);
    if (rpc === "follow.slack-in") return f.chat(input);
    if (rpc === "state") return f.state();
    throw new Error(rpc);
  };
}
createInterface({ input: process.stdin }).on("line", line => {
  const m = JSON.parse(line);
  if (m.answer) { waiting.get(m.answer)?.(m.result); waiting.delete(m.answer); return; }
  handle(m.rpc, m.input).then(value => say({ done: m.id, value }), error => say({ done: m.id, error: String(error?.message ?? error) }));
});
await start();
say({ up: true });
