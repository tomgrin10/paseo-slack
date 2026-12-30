import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, Relay, type FileRecord, type Wire } from "../../relay/core.ts";
import { deviceId, makeKeys, PING, PONG, publicKeys, slackSignature, utf8, writeLine, type FromRelay, type TeamLine } from "../../shared/relay/protocol.ts";
import { RelayLink, type LinkOptions } from "../../server/relay/link.ts";
import { dmEvent, FAKE_APP, FAKE_TEAM, pressPayload } from "./fake-slack.ts";
import { until } from "./until.ts";

export const SECRET = "0f1e2d3c4b5a69788796a5b4c3d2e1f0", ADDRESS = "ab".repeat(24), DOOR = "a-door-for-the-team-1", BOT = `xoxb-1111111111-2222222222-${"i".repeat(24)}`;
export const OWNER = { user: "U0OWNER001", dm: "D0OWNERDM1" }, DANA = { user: "U0DANA0007", dm: "D0ACMEDM01" }, SAM = { user: "U0SAM00001", dm: "D0SAMDM001" };

/** A relay, a stand-in for Slack on both its sides, and computers on lines in memory. */
export async function team() {
  const clock = { now: 1_800_000_000_000 }, store = new MemoryStore(), key = (await makeKeys()).sign, ownerKeys = await makeKeys(), ownerId = await deviceId(publicKeys(ownerKeys)), wakes: number[] = [], logs: string[] = [], sent: string[] = [], got: FromRelay[] = [];
  const slack = { /** Each person's chat with the app. */ chats: new Map<string, string>([OWNER, DANA, SAM].map(p => [p.user, p.dm])), posts: [] as { channel: string; text: string; ts: string; thread_ts?: string; blocks?: unknown }[], statuses: [] as { channel_id: string; thread_ts: string; status: string }[], updates: [] as { channel: string; ts: string; text: string }[], files: new Map<string, Uint8Array>(), homes: [] as { user_id: string; view: Record<string, unknown> }[], /** What Slack has on a file, by its id, and the addresses the relay loaded from. */ records: new Map<string, FileRecord | Error>(), loaded: [] as string[], /** What the relay says when a code comes: apart, so a test counts its own. */ codes: [] as { channel: string; text: string }[], fail: null as Error | null, views: [] as { op: string; to: string; view: any }[] };
  let count = 0, triggers = 0;
  const make = () => new Relay({
    store, key, address: ADDRESS, door: DOOR, now: () => clock.now, log: l => logs.push(l), owner: ownerId, wake: at => { wakes.push(at); },
    slack: bot => ({
      post: async a => { if (slack.fail) throw slack.fail; if (a.text.startsWith("This code connects")) { slack.codes.push(a); return { ts: "1700000000.000001" }; } const ts = `${Math.floor(clock.now / 1000)}.${String(++count).padStart(6, "0")}`; slack.posts.push({ ...a, ts }); return { ts, ...(/^[UW]/.test(a.channel) && slack.chats.has(a.channel) ? { channel: slack.chats.get(a.channel)! } : {}) }; },
      update: async a => { slack.updates.push(a); }, home: async a => { slack.homes.push(a); }, status: async a => { if (slack.fail) throw slack.fail; slack.statuses.push(a); }, open: async a => { slack.views.push({ op: "open", to: a.trigger_id, view: a.view }); }, view: async a => { slack.views.push({ op: "update", to: a.view_id, view: a.view }); }, 
      info: async file => { const r = slack.records.get(file); if (r instanceof Error) throw r; return r ?? null; },
      file: async function* (url) { slack.loaded.push(url); yield slack.files.get(url)!; },
    }),
  });
  const t = {
    clock, store, slack, logs, sent, got, wakes, ownerId, relay: make(), down: false, /** The connections that are open, whose each is, and a program that slept. */ wires: [] as { device: string | null; deaf: boolean; wake(): void }[], folders: [] as string[], links: [] as RelayLink[],
    line: { url: "ws://127.0.0.1:1/", relayKey: publicKeys({ sign: key, box: key }).sign, door: DOOR, app: FAKE_APP, team: FAKE_TEAM.id, secret: SECRET } as TeamLine,
    /** The same store, a new relay: a restart. */
    restart() { t.relay = make(); },
    /** The program slept with its connections open, and is made anew. */
    sleep() { t.relay = make(); for (const w of t.wires) w.wake(); },
    open(_url: string) {
      const on: Record<string, ((e: { data?: unknown }) => void)[]> = {}; let closed = false;
      const say = (type: string, e: { data?: unknown } = {}) => queueMicrotask(() => { for (const f of on[type] ?? []) f(e); });
      const close = () => { if (closed) return; closed = true; c?.closed(); say("close"); };
      let c: ReturnType<Relay["connect"]> | null = null, me: (typeof t.wires)[number] | null = null;
      if (t.down) say("error"); else setImmediate(() => {
        const wire: Wire = { send: m => { if (!closed && !me?.deaf) { got.push(m); say("message", { data: JSON.stringify(m) }); } }, close, keep: d => { me!.device = d; } };
        me = { device: null as string | null, deaf: false, wake: () => { if (closed) return; if (me!.device) c = t.relay.connect(wire, me!.device); else close(); } };
        t.wires.push(me); c = t.relay.connect(wire); say("open");
      });
      return { addEventListener: (type: string, f: (e: { data?: unknown }) => void) => { (on[type] ??= []).push(f); }, close, send: (d: string) => { sent.push(d); if (d === PING) { if (!me?.deaf) say("message", { data: PONG }); return; } void c?.receive(JSON.parse(d)); } };
    },
    async computer(name: string, onEnvelope: LinkOptions["onEnvelope"] = async () => undefined, folder?: string, pingMs?: number, onLive?: LinkOptions["onLive"], more: Partial<LinkOptions> = {}) {
      const directory = folder ?? await mkdtemp(join(tmpdir(), "slack-relay-"));
      if (!folder) t.folders.push(directory);
      const link = new RelayLink({ directory, name, onEnvelope, onLive, open: t.open, now: () => clock.now, backoff: { min: 5, max: 20 }, answerMs: 3_000, ...(pingMs ? { pingMs } : {}), log: l => logs.push(l), ...more });
      t.links.push(link);
      return Object.assign(link, { directory });
    },
    async owner(onEnvelope?: LinkOptions["onEnvelope"], more: Partial<LinkOptions> = {}) {
      const l = await t.computer("Owner's computer", onEnvelope, undefined, undefined, undefined, more); await l.own(t.line, ownerKeys);
      await until("a code", () => l.status().state === "joining"); await l.bringApp(BOT);
      await t.post(t.message(l.status().code!, OWNER)); await until("an account", () => l.status().account === OWNER.user); await l.thatIsMe(true);
      await until("the owner is connected", async () => l.status().state === "connected" && (await store.list("item:")).size === 0); return l; },
    /** From Slack: signed as Slack does. `secret`: somebody else's key. */
    async post(body: string, o: { secret?: string; at?: number; path?: string; signature?: string } = {}) {
      const timestamp = String(Math.floor((o.at ?? clock.now) / 1000)), bytes = utf8(body);
      return t.relay.intake(o.path ?? ADDRESS, { timestamp, signature: o.signature ?? await slackSignature(o.secret ?? SECRET, timestamp, bytes) }, bytes);
    },
    /** A file somebody sent, as Slack has it. `ims`: the direct chats it is in. */
    file(id: string, url: string, bytes: Uint8Array, who = DANA, ims = [who.dm]) { slack.files.set(url, bytes); slack.records.set(id, { id, user: who.user, ims, url }); },
    ts: (() => { let n = 0; return () => `${Math.floor(clock.now / 1000)}.${String(++n).padStart(6, "0")}`; })(),
    message: (words: string, who = DANA, o: Parameters<typeof dmEvent>[1] = {}) => JSON.stringify(dmEvent(words, { user: who.user, channel: who.dm, ts: t.ts(), ...o })),
    press: (value: string, ts: string, blocks: unknown, who = DANA) => { const p = pressPayload(value, { user: who.user, channel: who.dm, ts }); return `payload=${encodeURIComponent(JSON.stringify({ ...p, message: { ts, blocks: t.withIds(blocks, slack.posts.find(p => p.ts === ts)?.blocks) }, actions: [{ ...p.actions[0], action_ts: t.ts() }] }))}`; },
    /** Slack sends every block back with the id it was sent with. */
    withIds: (blocks: unknown, sent: unknown): unknown => Array.isArray(blocks) ? blocks.map((b, n) => ({ block_id: Array.isArray(sent) ? sent[n]?.block_id : undefined, ...b })) : blocks,
    /** The message menu, or a pop-up of it: `view` as Slack sends it back. */
    menu: (type: string, more: Record<string, unknown> = {}, who = DANA) => `payload=${encodeURIComponent(JSON.stringify({ type, api_app_id: FAKE_APP, user: { id: who.user, team_id: FAKE_TEAM.id }, team: { id: FAKE_TEAM.id }, trigger_id: `trigger.${++triggers}`, ...(type === "message_action" ? { callback_id: "send_to_paseo", action_ts: "1800000000.1", channel: { id: "C0ACME0001" }, message: { ts: "1800000000.000100", text: "The deploy fails since noon" } } : {}), ...more }))}`,
    async join(who = DANA, onEnvelope?: LinkOptions["onEnvelope"], onLive?: LinkOptions["onLive"]) {
      const owner = t.links[0] ?? await t.owner(), l = await t.computer("Dana's laptop", onEnvelope, undefined, undefined, onLive);
      await l.join(writeLine(t.line));
      await until("a code", () => l.status().state === "joining");
      await t.post(t.message(l.status().code!, who));
      await until("an account", () => l.status().account === who.user);
      await l.thatIsMe(true);
      const asking = (await owner.people() as { asking: { device: string; user: string }[] }).asking[0]!;
      await owner.approve(asking.device, asking.user);
      // The relay's copy of the code is gone too, so a test counts only its own messages.
      await until("joined", async () => l.status().state === "connected" && (await store.list("item:")).size === 0);
      return l;
    },
    async end() { for (const l of t.links) await l.stop(); for (const f of t.folders) await rm(f, { recursive: true, force: true }); },
  };
  return t;
}
