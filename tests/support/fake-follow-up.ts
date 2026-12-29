// The other side of a move, as Follow-up will have it: its own folder, keys, connection and inbox, and the handover
// (shared/contract.ts). It is made of the parts Follow-up takes over (line-owner, the connection's `may`, reading back),
// so what is tested here is the way both sides work together, not Follow-up's own code.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LineOwner } from "../../server/line-owner/index.ts";
import { SlackSocket } from "../../server/slack-socket.ts";
import { slackApi } from "../../server/slack-api.ts";
import { Inbox } from "../../server/inbox.ts";
import { readEnvelope, readHistory } from "../../server/events.ts";
import { FAKE_APP, FAKE_BOT_USER, FAKE_DEVELOPER, FAKE_TEAM } from "./fake-slack.ts";
import type { ChatDelivery, HandoverAnswer, HandoverInput } from "../../shared/contract.ts";

const ME = "follow-up", PERSON = `${FAKE_TEAM.id}-${FAKE_DEVELOPER}`;
const known = { app: FAKE_APP, team: FAKE_TEAM.id, bot: FAKE_BOT_USER, people: new Map([[FAKE_DEVELOPER, PERSON]]) };

export type FakeFollowUpOptions = { home: string; base: string; /** Its Assistant: gets each message once, saved before it answers. */ onMessage: (d: ChatDelivery) => Promise<void> | void; at?: (step: string) => void; log?: (l: string) => void };

export class FakeFollowUp {
  readonly directory: string;
  readonly owner: LineOwner;
  private readonly o: FakeFollowUpOptions;
  private readonly socket: SlackSocket;
  private readonly inbox: Inbox;
  constructor(o: FakeFollowUpOptions) {
    this.o = o;
    this.directory = join(o.home, "plugin-data", "follow-up", "slack");
    this.owner = new LineOwner({ directory: join(o.home, "plugin-data", "slack-line"), me: ME });
    const api = (t: string) => slackApi({ token: t, base: o.base }), backoff = { min: 10, max: 100 };
    this.inbox = new Inbox({ file: join(this.directory, "inbox.json"), backoff, holdMs: 1_000, log: o.log,
      api: async () => { const t = await this.token("bot-token"); return t ? api(t) : null; },
      read: (m, id, dm) => readHistory(m, dm, { id, user: FAKE_DEVELOPER }, known), deliver: async e => { await o.onMessage(e.delivery); } });
    this.socket = new SlackSocket({ token: () => this.token("app-token"), api, backoff, may: () => this.owner.mayConnect(FAKE_APP, true), log: o.log,
      onEnvelope: async e => { const r = readEnvelope(e, known); if (r.is === "delivery") await this.inbox.take(r.delivery); },
      onHello: () => { this.inbox.hold(); void this.inbox.catchUp(); }, onClosed: () => this.inbox.closed() });
  }
  /** Keys it can use. Once the app is settled elsewhere they are put aside, so an older version finds none. */
  private async token(name: string): Promise<string | null> {
    const o = await this.owner.read(FAKE_APP), path = join(this.directory, name);
    if (o.state === "settled") await (o.owner === ME ? rename(`${path}.moved`, path) : rename(path, `${path}.moved`)).catch(() => undefined);
    return (await readFile(path, "utf8").catch(() => "")).trim() || null;
  }
  async setUp(slack: { appToken: string; botToken: string }, from: string): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    await writeFile(join(this.directory, "app-token"), slack.appToken + "\n", { mode: 0o600 });
    await writeFile(join(this.directory, "bot-token"), slack.botToken + "\n", { mode: 0o600 });
    await this.inbox.use(FAKE_APP);
    await this.inbox.adopt(PERSON, "D0ACMEDM01", { mark: from, seen: [from], threads: [] });
  }
  start(): void { this.inbox.start(); this.socket.start(); }
  async stop(): Promise<void> { await this.socket.stop(); await this.inbox.stop(); }
  state() { return this.socket.status().state; }

  /** What the holder's `chat` calls: the same inbox, so whatever came twice is known. */
  async chat(d: ChatDelivery): Promise<{ saved: true }> { if (this.theirs.delete(d.ts)) await this.o.onMessage(d); else await this.inbox.take(d); return { saved: true }; }
  /** What the other side took before the app came back: some of it may still be on its way here. */
  private theirs = new Set<string>();

  async handover(input: HandoverInput): Promise<HandoverAnswer> {
    const mine = async () => { const o = await this.owner.read(FAKE_APP); return o.state === "none" || (o.state === "settled" && o.owner === ME) || (o.state === "expired" && o.from === ME); };
    const team = { id: FAKE_TEAM.id, name: FAKE_TEAM.name };
    if (input.ask === "look") { const has = await mine() && !!await this.token("app-token"); return { has, app: has ? FAKE_APP : null, team: has ? team : null, given: null }; }
    if (input.ask === "done" || input.ask === "back") { this.start(); this.socket.wake(); return { has: await mine(), app: FAKE_APP, team, given: null }; }
    if (input.ask === "take") { const mine = (await this.inbox.handled(PERSON)).seen; this.theirs = new Set(input.handled.seen.filter(ts => !mine.includes(ts))); await this.inbox.adopt(PERSON, null, input.handled); await this.takeBack(input.app); return { has: true, app: FAKE_APP, team, given: null }; }
    const now = await this.owner.read(FAKE_APP);
    let until = now.state === "trial" && now.owner === input.to ? now.until : null;
    if (until === null) {
      if (!await mine()) return { has: false, app: null, team: null, given: null };
      await this.socket.stop();
      this.o.at?.("closed");
      until = (await this.owner.give(FAKE_APP, input.to, input.ms)).until;
      this.o.at?.("gave");
      this.start(); // held, until the time is up
    }
    return { has: true, app: FAKE_APP, team, given: { directory: this.directory, until, bot: FAKE_BOT_USER, name: "Dana", person: { user: FAKE_DEVELOPER, dm: "D0ACMEDM01" }, handled: await this.inbox.handled(PERSON), chat: { rpc: "follow.slack-in", label: "Follow-up's Assistant" } } };
  }
  private async takeBack(app: string): Promise<void> {
    for (const name of ["app-token", "bot-token"]) await rename(join(this.directory, `${name}.moved`), join(this.directory, name)).catch(() => undefined);
    this.start(); this.socket.wake();
    const o = await this.owner.read(app);
    if (o.state !== "trial") return;
    while (Date.now() < o.until && this.socket.status().state !== "connected") await new Promise(r => setTimeout(r, 10));
    this.o.at?.("took");
    if (this.socket.status().state === "connected") await this.owner.confirm(app);
  }
}
