import { rm } from "node:fs/promises";
import { sleep } from "../backoff.ts";
import { readJson, writeFileAtomic } from "../files-atomic.ts";
import type { SlackAuth } from "../slack-api.ts";
import { homeOf, SlackError } from "../slack-api.ts";
import { backState, sameText, type Back } from "../../shared/relay/protocol.ts";
import type { QuickView } from "../../shared/setup.ts";
import { AGENT_SCOPE, BOT_SCOPES, MENU_SCOPE } from "../../shared/slack.ts";
import { AppMaker, MakeError, tradeCode } from "./make-app.ts";
import type { RelayLink } from "./link.ts";
import type { OwnApp, Share } from "./share.ts";

/**
 * A team's app with three presses and one paste (docs/relay.md, "Set it up for me"), in this order: the relay is there, the
 * person keeps it at Cloudflare, Slack makes the app with their key, they press Allow. Each step is only offered once the one
 * before is done, so there is never an app whose messages go to an address that may disappear.
 */
export type QuickOptions = {
  share: Share; link: RelayLink; base?: string; now?: () => number; keepMs?: number; log?: (line: string) => void;
  /** What the app is called. */ name: () => Promise<string | null>;
  /** This computer goes to the team's app: the rest of the plugin starts. */ begin: () => Promise<void>;
  /** The key the app posts with, asked of Slack. */ check: (bot: string) => Promise<SlackAuth>;
  /** What the app writes first. */ hello: () => Promise<string>;
  /** Where it is written that a key still has to be deleted at Slack. */ keyFile: string;
  /** The rest of the plugin hears about the team. */ sync: () => Promise<void>;
};
/** A way back ends after ten minutes, and so does the code that lets this computer in at the relay: both are made anew before. */
const STOP_MS = 3_000;
/** The relay brings the word, so only Slack's own are said. */
const KNOWN = new Set(["bad_redirect_uri", "invalid_client_id", "invalid_scope", "invalid_scope_requested", "invalid_team_for_non_distributed_app", "unapproved_scope", "no_scopes", "server_error", "temporarily_unavailable", "invalid_request", "unauthorized_client"]);
type Left = { ended: boolean; /** Slack may have made an app that nobody here knows. */ app?: boolean; /** One from before isn't ended. */ older?: true };
const BACK_MS = 10 * 60_000, SOON_MS = 90_000, CODE_OLD_MS = 8 * 60_000;

export class Quick {
  private readonly o: QuickOptions; private readonly now: () => number; readonly maker: AppMaker;
  private wrong: string | null = null; private preparing = false; private taking: Promise<void> | null = null;
  constructor(o: QuickOptions) { this.o = o; this.now = o.now ?? Date.now; this.maker = new AppMaker({ base: o.base, now: o.now, keepMs: o.keepMs, onEnded: (ended, another) => this.left(k => k && (another ? ended ? k : { ...k, older: true } : { ...k, ended })) }); }
  /** As far as Slack answers soon. */
  async stop(): Promise<void> {
    this.maker.drop(); let t: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.maker.idle(), new Promise(done => { t = setTimeout(done, STOP_MS); })]); clearTimeout(t); await this.line; this.over = true;
  }
  private line: Promise<unknown> = Promise.resolve(); private over = false;
  /** What the person still has to delete at Slack. Beside the apps and not in the relay's file: it stays when the relay is stopped, until they say so. */
  private left(part: (k: Left | null) => Left | null): Promise<void> {
    const run = this.line.then(async () => { if (this.over) return; const was = await readJson<Left>(this.o.keyFile), next = part(was); if (next) await writeFileAtomic(this.o.keyFile, JSON.stringify(next)); else await rm(this.o.keyFile, { force: true }); });
    this.line = run.catch(() => undefined); return run;
  }
  async keyLeft(): Promise<{ ended: boolean; app: boolean } | null> { const k = await readJson<Left>(this.o.keyFile); return k && { ended: k.ended && !k.older, app: !!k.app }; }
  keyGone(): Promise<void> { return this.left(() => null); }
  /** The relay is gone, or is made anew. */
  forget(): void { this.maker.drop(); this.wrong = null; }

  /** `v`: how the relay is. Null: it isn't set up this way, or that is over. */
  view(v: Awaited<ReturnType<Share["view"]>>, making: boolean): QuickView | null {
    const no = { until: null, claim: false, again: false, allow: null, account: null, wrong: this.wrong };
    if (v.state === "making") return making ? { ...no, step: "making" } : null;
    if (!v.quick || v.state === "done" || v.state === "none") return null;
    if (!v.quick.claimed) return { ...no, step: "claim", until: v.quick.until, claim: v.quick.claim };
    if (v.state !== "app") return { ...no, step: "starting" };
    if (!v.app) return { ...no, step: "key", again: this.maker.until() !== null };
    if (v.app.allowed) return { ...no, step: "hello" };
    const last = v.app.states.at(-1), ready = this.ready && last && last.until > this.now() && !this.taking;
    return { ...no, step: "allow", plain: v.app.agent === false, account: v.app.user ? { name: v.app.handle ?? null, url: v.app.home ? `${v.app.home}team/${encodeURIComponent(v.app.user)}` : `slack://user?team=${v.app.team}&id=${encodeURIComponent(v.app.user)}` } : null, busy: !!this.taking, allow: ready ? this.allowLink(v.app, last.state) : null };
  }
  private backOf(host: string): string { return `https://${host}/back`; }
  private host = "";
  private allowLink(a: OwnApp, state: string): string {
    return `https://slack.com/oauth/v2/authorize?${new URLSearchParams({ client_id: a.client, scope: [...BOT_SCOPES, MENU_SCOPE, ...(a.agent ? [AGENT_SCOPE] : [])].join(","), redirect_uri: this.backOf(this.host), state, ...(a.team ? { team: a.team } : {}) })}`;
  }

  /** The key a person pasted. Null: the one from the last try. */
  async makeApp(pasted: string | null): Promise<void> {
    const v = await this.o.share.view(), to = await this.o.share.there();
    if (!v.quick || !v.address || !to?.keys) throw new Error("The relay has to be there first.");
    if (v.app) throw new Error("The app is made already.");
    this.wrong = null;
    if (pasted !== null) this.maker.take(pasted);
    // Said from now on, however it ends: the key goes on working at Slack until the person deletes it.
    await this.left(k => ({ ...k, ended: false }));
    // This try takes back only what it said itself: an app from an earlier one is still at Slack.
    let before = false;
    await this.maker.make({ name: await this.o.name(), address: v.address, back: this.backOf(to.host), keep: made => this.o.share.setApp({ ...made, states: [] }), maybe: app => this.left(k => { if (app) before = !!k?.app; return { ended: false, ...k, app: app || !!k && before }; }) })
      .catch((error: unknown) => { throw error instanceof MakeError ? new Error(error.message) : new Error("Slack may have made the app, but it couldn't be kept here. Look at your Slack apps and delete it there. Then try again."); });
  }
  /** Somebody else's key made the app, so it would answer them. Another one is made for the same relay. */
  async notMe(): Promise<void> {
    const { app } = await this.o.share.view();
    if (!app || app.allowed) throw new Error("There is nothing to take back any more.");
    await this.byHand(async () => { await this.o.link.forget(); await this.o.share.noApp(); await this.left(k => ({ ended: false, ...k, app: true })); });
    this.wrong = "That app isn't used. Whoever the key belongs to can delete it at Slack. Now make a key with your own account.";
  }

  /** The relay lets this computer in, and waits for whoever comes back. */
  private ready = false;
  /** While the person looks at the page: the link to Allow is made, and made anew before it ends. */
  async prepare(): Promise<void> {
    if (this.preparing || this.taking) return;
    this.preparing = true;
    try {
      const { app } = await this.o.share.view(), to = await this.o.share.there(), { link } = this.o;
      if (!app || app.allowed || !to?.keys) { this.ready = false; return; }
      this.host = to.host;
      if (!link.info()) { this.ready = false; await this.o.begin(); await link.own({ url: to.url, relayKey: to.relayKey, door: to.door, app: app.id, team: app.team ?? "", secret: app.secret, name: app.name ?? "", home: app.home }, to.keys); return; }
      const since = link.codeAt();
      if (since === null || link.out() || this.now() - since > CODE_OLD_MS) { this.ready = false; await link.again(); return; }
      if (link.status().state !== "joining") { this.ready = false; return; }
      let open = app.states.filter(s => s.until > this.now());
      if (!open.length || open.at(-1)!.until - this.now() < SOON_MS) await this.o.share.setApp({ ...app, states: open = [...open, { state: await backState(to.door), until: this.now() + BACK_MS }].slice(-3) });
      else if (this.ready) return;
      // Said again after every new connection. Whoever came back meanwhile is in the answer.
      for (const s of open) { const b = await link.expect(s.state); if (b.code || b.error) { void this.came(s.state, b); return; } }
      this.ready = true;
    } catch (error) { this.ready = false; this.o.log?.(`Allow isn't ready yet: ${error instanceof SlackError ? error.code : (error as Error)?.name}`); } finally { this.preparing = false; }
  }
  /** The relay says that somebody came back. Taken once, and only for a way back that was opened here. */
  came(state: string, b: Back): Promise<void> {
    if (this.taking) return this.taking;
    return this.taking = this.take(state, b).catch(error => { this.wrong = error instanceof MakeError ? error.message : "That didn't work. Press Allow once more."; this.o.log?.(`Allow wasn't taken: ${error instanceof SlackError ? error.code : (error as Error)?.name}`); }).finally(() => { this.taking = null; });
  }
  /** They installed it on Slack's page and pasted its token: nothing else touches the connection meanwhile. */
  async byHand(run: () => Promise<void>): Promise<void> {
    if (this.taking) throw new Error("Slack answered already. Look here again in a moment.");
    this.wrong = null; this.ready = false;
    const doing = this.taking = (async () => { while (this.preparing) await sleep(20); await run(); })().finally(() => { this.taking = null; });
    return doing;
  }
  private async take(state: string, b: Back): Promise<void> {
    const { app } = await this.o.share.view(), to = await this.o.share.there();
    if (!app || app.allowed || !to || !app.states.some(s => s.until > this.now() && sameText(s.state, state))) return;
    const { link, share } = this.o, left: OwnApp = { ...app, states: app.states.filter(s => s.state !== state) };
    await share.setApp(left); this.ready = false; this.wrong = null;
    // The next link asks without it: pressing the same one again would end the same way.
    if (!b.code && app.agent && /^(invalid|unapproved)_scope(_requested)?$/.test(b.error ?? "")) { await share.setApp({ ...left, agent: false }); throw new MakeError("Slack didn't allow what the app asks for. Press Open Slack once more: it asks for less now."); }
    if (!b.code) throw new MakeError(b.error === "access_denied" ? "Allow wasn't pressed in Slack. Open Slack and press it there." : `Slack sent you back without an answer${b.error && KNOWN.has(b.error) ? ` (${b.error})` : ""}. Try once more.`);
    const { bot, team } = await tradeCode({ base: this.o.base, client: app.client, clientSecret: app.clientSecret, code: b.code, back: this.backOf(to.host), app: app.id, user: app.user, team: app.team });
    const auth = await this.o.check(bot);
    if (auth.team_id !== team) throw new MakeError("The app was put into another workspace. Press Allow once more.");
    await link.about({ team, name: String(auth.team ?? "").slice(0, 80) || team, home: homeOf(auth.url), bot: auth.user_id });
    await link.bringApp(bot);
    // The code they send has a new one's whole time, and is the only one the page ever shows.
    if (!app.user) await link.again();
    await share.setApp({ ...left, states: [], allowed: true });
    if (auth.scopes) await share.isAgent(auth.scopes.includes(AGENT_SCOPE));
    // Who they are, Slack said to this computer itself: the key was theirs, and so was the Allow. Else, a code as ever.
    if (app.user) try { await link.ownKnown(app.user, await this.o.hello()); } catch (error) { this.o.log?.(`the owner sends a code instead: ${error instanceof SlackError ? error.code : (error as Error)?.name}`); await link.again(); }
    await this.o.sync();
  }
}
