import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { SlackService, type ServiceOptions } from "../../server/service.ts";
import { writeLine } from "../../shared/relay/protocol.ts";
import { FakeAgents } from "./fake-agents.ts";
import { DANA, team } from "./team.ts";
import { until } from "./until.ts";

export const HOME = "https://acme-example.slack.com/";
/** Dana's Paseo with the whole plugin, a relay, and the owner's computer beside it. */
export async function dana(t: TestContext, over: Partial<ServiceOptions> = {}) {
  const r = await team(), owner = await r.owner(), home = await mkdtemp(join(tmpdir(), "paseo-slack-team-")), logs: string[] = [], agents = new FakeAgents(), got: any[] = [], line = writeLine({ ...r.line, name: "Acme Example", home: HOME });
  const all: SlackService[] = [];
  const make = () => { const s = new SlackService({ paseoHome: home, agents, computer: "Dana's laptop", open: r.open, now: () => r.clock.now, backoff: { min: 5, max: 20 }, lock: { pollMs: 5 }, collect: { quiet: 0, most: 0 }, base: "http://127.0.0.1:9",
    call: async (_p, rpc, input) => { if (rpc === "helper.take") { got.push(input); return { status: "ok", value: { saved: true } }; } if (rpc === "helper.stop") { got.push({ stop: input }); return { status: "ok", value: { stopped: false } }; } return { status: "absent", reason: "not-installed" } as never; }, hear: async () => "Delete the old one", log: l => logs.push(l), ...over }); all.push(s); return s; };
  t.after(async () => { for (const s of all) await s.stop(); await r.end(); await rm(home, { recursive: true, force: true }); });
  const x = {
    r, owner, home, logs, agents, got, line, make, s: make(), folder: join(home, "plugin-data", "slack"),
    state: async () => (await x.s.setup()).relay?.state,
    async code(who = DANA) { await until("a code", async () => (await x.s.setup()).relay?.state === "joining"); await r.post(r.message((await x.s.setup()).relay!.code!, who)); await until("an account", async () => await x.state() === "is-this-you"); },
    async approve() { await until("asked", async () => (await owner.people() as { asking: unknown[] }).asking.length === 1); const a = (await owner.people() as { asking: { device: string; user: string }[] }).asking[0]!; await owner.approve(a.device, a.user); await until("in", async () => await x.state() === "connected"); },
    async join() { await x.s.act({ do: "join", line }); await x.code(); await x.s.act({ do: "that-is-me", yes: true }); await x.approve(); await until("told", () => r.slack.posts.some(p => /^Connected\./.test(p.text))); },
  };
  return x;
}
