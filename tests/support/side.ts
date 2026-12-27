// One side of a move in a process of its own, so a test can kill or freeze it as a crash or a sleeping computer would.
// The test is Paseo in between: `call` goes out as a line of JSON, answers and calls come in the same way.
import { createInterface } from "node:readline";
import { appendFile, readFile } from "node:fs/promises";
import { SlackService } from "../../server/service.ts";
import { FakeFollowUp } from "./fake-follow-up.ts";
import { CHECKOUT, realFollowUp } from "./real-follow-up.ts";

const { side, home, base, trialMs, dieAt, got } = JSON.parse(process.argv[2]!) as { side: "slack" | "follow-up"; home: string; base: string; trialMs: number; dieAt: string | null; got: string };
const say = (m: unknown) => { process.stdout.write(JSON.stringify(m) + "\n"); };
const at = (step: string) => { if (step === dieAt) process.kill(process.pid, "SIGKILL"); };
const waiting = new Map<number, (r: any) => void>();
let n = 0;
const fast = { min: 10, max: 100 };
const call = (plugin: string, rpc: string, input: unknown, timeoutMs: number): Promise<any> => new Promise(resolve => {
  const id = ++n, timer = setTimeout(() => { waiting.delete(id); resolve({ status: "unknown", reason: "timeout", message: "timeout" }); }, timeoutMs);
  waiting.set(id, r => { clearTimeout(timer); resolve(r); });
  say({ call: id, plugin, rpc, input });
});
let handle: (rpc: string, input: any) => Promise<unknown>, start: () => Promise<void>;
if (side === "slack") {
  const s = new SlackService({ paseoHome: home, base, trialMs, at, backoff: fast, holdMs: 1_000, othersMs: 200, lock: { pollMs: 20 }, log: line => say({ log: line }), call });
  start = () => s.start();
  handle = async (rpc, input) => {
    if (rpc === "act") { await s.act(input); return null; }
    if (rpc === "setup") return s.setup(true);
    if (rpc === "paste") return s.paste(input.text, input.box);
    if (rpc === "send" || rpc === "slack.send") return s.out.send(input);
    if (rpc === "slack.edit") return s.out.edit(input);
    if (rpc === "slack.status") return s.status();
    if (rpc === "slack.take") return s.take(input.plugin, input);
    if (rpc === "slack.file") return s.files.get(input.file, input.max);
    throw new Error(rpc);
  };
} else if (CHECKOUT) {
  ({ start, handle } = await realFollowUp({ home, base, got, at, call, log: line => say({ log: line }) }));
} else {
  // Its Assistant's list, on disk before it answers. Killed between the two, it is asked again about that one message, the
  // last in the list, and knows it (docs/contract.md). Any other one that comes twice is written twice, and the test fails.
  let last = (await readFile(got, "utf8").catch(() => "")).split("\n").filter(Boolean).at(-1) ?? null;
  const f = new FakeFollowUp({ home, base, at, log: line => say({ log: line }), onMessage: async d => {
    const text = d.kind === "message" ? d.text : d.value, again = text === last;
    last = null;
    if (!again) await appendFile(got, `${text}\n`);
  } });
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
