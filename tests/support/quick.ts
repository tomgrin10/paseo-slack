// The owner's short way with stand-ins for Slack and Cloudflare, as tests/quick.test.ts and tests/quick-safety.test.ts use it.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { SlackService } from "../../server/service.ts";
import { slackTools } from "../../server/tools.ts";
import { slackSignature, utf8 } from "../../shared/relay/protocol.ts";
import { FakeAgents } from "./fake-agents.ts";
import { fakeCloudflare } from "./fake-cloudflare.ts";
import { dmEvent, fakeSlack, SIGNING, STRONG } from "./fake-slack.ts";
import { DANA, OWNER } from "./team.ts";
import { until } from "./until.ts";

export const HOUR = 60 * 60_000, KEY_FOR = new Set(["auth.test", "apps.manifest.create", "auth.revoke"]);
export async function rig(t: TestContext) {
  const cf = await fakeCloudflare(), slack = await fakeSlack(), logs: string[] = [], all: SlackService[] = [], home = await mkdtemp(join(tmpdir(), "paseo-slack-quick-"));
  slack.strong.user = OWNER.user; cf.slack.chats.set(OWNER.user, OWNER.dm); cf.slack.chats.set(DANA.user, DANA.dm);
  const x = {
    cf, slack, logs, home, folder: join(home, "plugin-data", "slack"), ahead: 0, s: null as unknown as SlackService, /** Everything any page or agent was shown. */ shown: "",
    async paseo() {
      const s = new SlackService({ paseoHome: home, base: slack.base, cloudflare: cf.base, computer: "dev-box", now: () => Date.now() + x.ahead, agents: new FakeAgents(), open: u => new WebSocket(cf.here(u)) as never, call: async () => ({ status: "absent", reason: "not-installed" }) as never, backoff: { min: 5, max: 50 }, lock: { pollMs: 5 }, collect: { quiet: 0, most: 0 }, suggestName: async () => "Acme", log: l => logs.push(l) });
      all.push(s); return s;
    },
    async restart() { await x.s.stop(); x.s = await x.paseo(); await x.s.start(); },
    async view() { const v = await x.s.setup(); x.shown += JSON.stringify([v, await (slackTools(x.s)[0]! as any).execute({ do: "look" }, { agent: { id: "a" } })]); return v; },
    async step() { return (await x.view()).share.quick?.step ?? null; },
    is: (step: string | null) => until(`the step ${step}`, async () => { const v = await x.view(); if (v.share.trouble) throw new Error(v.share.trouble.problem); return (v.share.quick?.step ?? null) === step; }, 15_000),
    async claimed() { await x.s.act({ do: "quick-start" }); await x.is("claim"); await x.s.act({ do: "quick-claimed", yes: true }); await x.is("key"); },
    /** The code, once the page shows it: when the relay knows it too. */
    async code() { let code = ""; await until("a code", async () => { const r = (await x.view()).relay; code = r?.state === "joining" ? r.code ?? "" : ""; return !!code; }); return code; },
    async allow() { let url = ""; await until("the link to Allow", async () => !!(url = (await x.view()).share.quick?.allow ?? "")); return new URL(url); },
    /** What Slack does after the press: its code, and the browser at the way back. */
    async press(o: { user?: string; app?: string; team?: string; error?: string; state?: string } = {}) {
      const q = (await x.allow()).searchParams, code = `code-${randomBytes(4).toString("hex")}`;
      if (!o.error) slack.strong.codes.set(code, { user: o.user ?? OWNER.user, ...o });
      return x.back(o.state ?? q.get("state")!, o.error ? { error: o.error } : { code });
    },
    back: (state: string, more: Record<string, string>) => fetch(cf.here(`https://${cf.script}.${cf.sub}.workers.dev/back?${new URLSearchParams({ state, ...more })}`)),
    async post(words: string, who: { user: string; dm: string }) {
      const address = cf.env.ADDRESS, body = JSON.stringify(dmEvent(words, { user: who.user, channel: who.dm, ts: `${Math.floor(Date.now() / 1000)}.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}` })), at = String(Math.floor(Date.now() / 1000));
      const r = await fetch(cf.here(`https://${cf.script}.${cf.sub}.workers.dev/slack/${address}`), { method: "POST", body, headers: { "x-slack-request-timestamp": at, "x-slack-signature": await slackSignature(SIGNING, at, utf8(body)) } }); assert.equal(r.status, 200);
    },
    async files() { let all = ""; for (const f of await readdir(x.folder).catch(() => [])) all += `${f}: ${await readFile(join(x.folder, f), "utf8").catch(() => "")}\n`; return all; },
  };
  x.s = await x.paseo();
  // The key does three things at Slack in every test here: whose it is, this one app, and its own end.
  t.after(() => { for (const c of slack.calls.filter(c => c.token === STRONG || JSON.stringify(c.body).includes(STRONG))) assert.ok(c.token === STRONG && KEY_FOR.has(c.method), `the key was used for ${c.method}`); assert.equal(JSON.stringify([cf.calls, cf.slack.said, cf.env]).includes(STRONG), false); });
  t.after(async () => { for (const s of all) await s.stop(); await cf.close(); await slack.close(); await rm(home, { recursive: true, force: true }); });
  return x;
}

export type Rig = Awaited<ReturnType<typeof rig>>;
