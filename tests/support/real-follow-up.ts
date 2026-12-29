// Follow-up's own code as the other side of a move, from a checkout named by PASEO_FOLLOW_UP: its line, its inbox and its
// handover, without the rest of it. The messages reach its "Assistant" in batches, each under a key its queue takes once.
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { FAKE_APP, FAKE_BOT_USER, FAKE_DEVELOPER, FAKE_DM, FAKE_TEAM } from "./fake-slack.ts";

export const CHECKOUT = process.env.PASEO_FOLLOW_UP ?? null;
const fast = { min: 10, max: 100 };
type Call = (plugin: string, rpc: string, input: unknown, timeoutMs: number) => Promise<any>;

/** A line connected for months: its files as the version before the move wrote them. */
export async function setUpReal(home: string, slack: { appToken: string; botToken: string }, last: string): Promise<void> {
  const directory = join(home, "plugin-data/follow-up/slack"), key = createHash("sha256").update(slack.appToken).digest("hex").slice(0, 16);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "app-token"), slack.appToken + "\n", { mode: 0o600 });
  await writeFile(join(directory, "bot-token"), slack.botToken + "\n", { mode: 0o600 });
  await writeFile(join(directory, "line.json"), JSON.stringify({ version: 1, team: FAKE_TEAM, bot: { userId: FAKE_BOT_USER, key }, app: FAKE_APP, user: FAKE_DEVELOPER, name: "Dana", code: null, used: null, dropped: { count: 0, lastAt: null } }));
  await writeFile(join(directory, "inbound.json"), JSON.stringify({ version: 1, app: key, dm: FAKE_DM, member: FAKE_DEVELOPER, items: [], batches: [], lastAt: 1, last: { ts: last, root: last }, seen: [], delivered: [`slack:${key}:${FAKE_DM}:${last}-${last}`], threads: [], sent: [] }));
}

const OURS = /^(before|after|last|a message|on the way|while .*|during \d+|after the .*)$/;
export async function realFollowUp(o: { home: string; base: string; got: string; at: (step: string) => void; log: (l: string) => void; call: Call }) {
  const load = (file: string) => import(join(CHECKOUT!, file));
  const [{ SlackChannel }, { SlackInbound }, { SlackHandover }, { slackHandoverRpc, slackInRpc }] = await Promise.all([load("server/slack.ts"), load("server/slack-inbound.ts"), load("server/slack-handover.ts"), load("shared/slack-line.ts")]);
  const data = join(o.home, "plugin-data"), directory = join(data, "follow-up/slack");
  let handover: any = null;
  const line = new SlackChannel({ directory, ownerDirectory: join(data, "slack-line"), secretsDirectory: join(o.home, "secrets"), base: o.base, log: o.log, socket: { backoff: fast },
    onMessage: (m: unknown) => inbound.message(m), onPress: (p: unknown) => inbound.press(p), call: (rpc: string, input: unknown, ms: number) => o.call("slack", rpc, input, ms), onGap: () => handover.connected() });
  const inbound: any = new SlackInbound({ directory, log: o.log, app: () => line.appKey(), member: async () => (await line.developer())?.user ?? null, withApi: (fn: unknown, member: unknown) => line.withApi(fn, member), quietMs: 20, firstMs: 10, retryMs: 20,
    deliver: async (text: string, key: string) => {
      const before = await readFile(o.got, "utf8").catch(() => "");
      if (before.includes(`\t${key}\n`)) return; // its queue takes a key once
      await appendFile(o.got, text.split("\n").filter(l => OURS.test(l)).map(l => `${l}\t${key}\n`).join(""));
    } });
  const stop = line.socket.stop.bind(line.socket);
  line.socket.stop = async () => { await stop(); o.at("closed"); };
  handover = new SlackHandover({ line, inbound: async () => inbound, call: o.call, at: o.at, log: o.log, retryMs: 20 });
  return {
    start: async () => { line.start(); void inbound.start(); },
    handle: async (rpc: string, input: unknown): Promise<unknown> => {
      if (rpc === "follow.slack-handover") return slackHandoverRpc.output.parse(await handover.answer(slackHandoverRpc.input.parse(input)));
      if (rpc === "follow.slack-in") return slackInRpc.output.parse(await handover.passedOn(slackInRpc.input.parse(input)));
      if (rpc === "state") return line.socket.status().state;
      if (rpc === "status") return line.status();
      if (rpc === "again") return line.connectAgain();
      if (rpc === "reply") { const i = input as { text: string; key: string }; return inbound.reply(i.text, i.key, { kind: "assistant" }); }
      if (rpc === "edit") { const i = input as { ts: string; text: string }; return inbound.edit(FAKE_DM, i.ts, i.text); }
      throw new Error(rpc);
    },
  };
}
