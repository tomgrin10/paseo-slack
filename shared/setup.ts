import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";

/** What Settings and the agent tools share: everything one screen shows, and every action on it. Never a key. */
const words = z.object({ problem: z.string(), fix: z.string() });
export const pasteAnswer = z.object({ box: z.enum(["app", "bot"]), moved: z.boolean(), ok: z.boolean(), retry: z.boolean(), problem: z.string().nullable(), fix: z.string().nullable() });
export type PasteAnswer = z.infer<typeof pasteAnswer>;
const box = z.enum(["empty", "checked", "kept", "refused"]);
export const moveView = z.object({
  /** none: no plugin has an app to move. found: it can move here. old: that plugin has to be updated first. unasked: it is there and didn't answer. */
  state: z.enum(["none", "found", "old", "unasked", "moving", "moved", "failed", "returning"]),
  plugin: z.string().nullable(), name: z.string().nullable(), team: z.string().nullable(), until: z.number().nullable(), why: z.string().nullable(),
});
export type MoveView = z.infer<typeof moveView>;
const member = z.object({ device: z.string(), /** The computer. */ name: z.string(), user: z.string() });
/** Off the relay's own list, which may be anybody's: only what looks like a computer, an account and a short name is taken over. */
const computerName = z.string().max(200).transform(n => n.replace(/[\p{C}<>&*_~`@"]/gu, "").replace(/\s+/g, " ").trim().slice(0, 60) || "A computer");
const said = z.object({ device: z.string().regex(/^[0-9a-f]{32}$/), name: computerName, user: z.string().regex(/^[UW][A-Z0-9]{6,20}$/) });
/** What the relay says to its owner. `url` in the view: that account's page in Slack, since the relay knows no names. */
export const relayPeople = z.object({ people: z.array(said.extend({ owner: z.boolean(), connected: z.boolean() })), asking: z.array(said.extend({ /** The computer that goes when this one is let in, and since when it was in. */ replaces: z.object({ name: computerName, since: z.number() }).optional() })), /** Which one it is. */ version: z.string().max(60).optional() });
/** This computer in a team's app, behind a relay (docs/relay.md). `why`: the last message that was thrown away, and why. */
export const relayView = z.object({
  state: z.enum(["off", "connecting", "joining", "is-this-you", "waiting-for-ok", "connected", "removed", "refused"]), host: z.string(), owner: z.boolean(), /** Came with a link instead of the line. */ invited: z.boolean(),
  code: z.string().nullable(), account: z.string().nullable(), accountUrl: z.string().nullable(), thrownAway: z.number(), why: z.string().nullable(), lastError: z.string().nullable(), /** Somebody else runs it: who, and whether Slack says so or only the link this computer came with. Null: that isn't known, or it is one's own. */ admin: z.object({ name: z.string(), signed: z.boolean() }).nullable(),
  /** The owner's computer only. Null: not the owner's, or the relay didn't say. */
  team: z.object({
    people: z.array(member.extend({ owner: z.boolean(), connected: z.boolean(), url: z.string(), /** Whose computer it is, as Slack signed it. Null: they came with a code. */ person: z.string().nullable(), /** Let in here, and the relay doesn't name it. */ unnamed: z.boolean() })),
    asking: z.array(member.extend({ url: z.string(), /** They came with a link: what the two people compare, the name Slack signed, how often that account asked in the last day, and whether somebody of the same name is in with another account. */ link: z.object({ code: z.string(), person: z.string(), times: z.number(), twin: z.boolean(), /** A yes broke off on the way: they may have the app's key already. */ hasKey: z.boolean() }).nullable(), replaces: z.object({ name: z.string(), since: z.number() }).optional() })),
  }).nullable(),
});
export type RelayView = z.infer<typeof relayView>;
/**
 * One's own relay for a team (server/relay/share.ts). none: not made. making: Cloudflare is asked. starting: it is there, and its
 * address doesn't answer yet. app: the Slack app can be made. done: the owner has joined.
 */
/** Setting it up with a press at Cloudflare and one key from Slack (server/relay/quick.ts): the step that is next. */
export const quickView = z.object({
  /** making: Cloudflare makes an account and the relay. claim: the person keeps it. starting: its address doesn't answer long enough yet. key: Slack's key is needed. allow: the app is there. hello: today's code, when Slack didn't say who they are. */
  step: z.enum(["making", "claim", "starting", "key", "allow", "hello"]),
  /** claim: when Cloudflare deletes it. */ until: z.number().nullable(), /** claim: there is a link to keep it; without one the hour is over. */ claim: z.boolean(),
  /** key: the last try can be made once more without pasting. */ again: z.boolean(),
  /** allow: Slack's page. Null: it is being prepared. */ allow: z.string().nullable(), /** allow: Slack made the app only without the agent part. */ plain: z.boolean().optional(), /** allow: somebody pressed it, and Slack is asked. */ busy: z.boolean().optional(),
  /** allow: whose key it was, so whom the app will answer. Null: Slack didn't say, and a code does. */ account: z.object({ name: z.string().nullable(), url: z.string() }).nullable(),
  wrong: z.string().nullable(),
});
export type QuickView = z.infer<typeof quickView>;
export const shareView = z.object({
  /** Null: by hand, or done. */ quick: quickView.nullable(), /** The key from Slack still has to be deleted there. ended: it does nothing any more. */ keyLeft: z.object({ ended: z.boolean(), /** Slack may have made an app that isn't used here. */ app: z.boolean() }).nullable(),
  /** The person said they kept it, and since Cloudflare's hour is over it doesn't answer. */ gone: z.boolean(),
  /** After their yes: until when the page can still open Cloudflare's claim page. */ claimUntil: z.number().nullable(),
  /** Others can join with a link. Else the line is the way. */ invite: z.boolean(), /** The owner's name, as the link says it. `sure`: they wrote it, or Slack said it. Null: there is no link until they say it. */ from: z.object({ name: z.string(), sure: z.boolean() }).nullable(), /** The owner's Slack account signed in to this app: whoever gets a link sees it. */ runBy: z.string().nullable(), /** So many ask with the link that others may not get through. */ crowded: z.boolean(),
  /** done: nothing came from Slack yet, and nobody knows whether it arrives. */ unheard: z.boolean(),
  state: z.enum(["none", "making", "starting", "app", "done"]), tokenLink: z.string(), /** Where a token is deleted again. */ tokensPage: z.string(), host: z.string().nullable(), trouble: words.nullable(),
  /** Which account at Cloudflare it is in, for whoever runs it. name: null when Cloudflare never said it. */ runsIn: z.object({ name: z.string().nullable(), page: z.string() }).nullable(),
  /** The last try was with a token, for the short steps. */ own: z.boolean(),
  /** The account has no workers.dev name. It is one for everything there, so nothing is done until the person says yes to this one. */ naming: z.object({ name: z.string(), account: z.object({ id: z.string(), name: z.string() }) }).nullable(),
  /** To choose from, when the token is for several. */ accounts: z.array(z.object({ id: z.string(), name: z.string() })),
  /** The app's link and settings, with the address Slack posts to in it: whoever has that and the signing secret can write as anybody. */
  createLink: z.string().nullable(), manifest: z.string().nullable(), /** The page to install the app on by hand, when Slack made it here. */ install: z.string().nullable(),
  /** starting for longer than usual: why, and what to do. */ late: words.extend({ /** Only this computer or its network can't find it. */ missing: z.boolean().optional() }).nullable(), /** starting, and it answers here: Slack gets a minute to find it too. */ answered: z.boolean(),
  /** app: whether Slack asked for the address, and what came since the code is shown that wasn't it. Null: the relay doesn't say. */
  slack: z.object({ asked: z.boolean(), came: z.enum(["nothing", "message", "code"]) }).nullable(), /** The code is shown for a while, and it hasn't come. */ quiet: z.boolean(),
  /** old: this plugin brings a newer relay. settling: the newer one is there, and Cloudflare hasn't switched to it yet. */
  update: z.enum(["old", "settling"]).nullable(),
});
export type ShareView = z.infer<typeof shareView>;
/** Joining a team's app with a link (server/relay/joiner.ts). */
export const joinView = z.object({
  /** press: the person hasn't said yes. asking: the owner's computer is asked. away: it is off. allow: `link` goes to Slack. code: to be compared with what the owner sees. */
  step: z.enum(["press", "asking", "away", "allow", "code"]), /** Who runs it, as the link says. Empty: it names nobody. */ from: z.string(), team: z.string(), /** Of the link, for the press. */ mark: z.string(), /** The account that signed in to the app as the one who runs it. Names can be chosen freely. */ by: z.object({ name: z.string(), user: z.string(), url: z.string() }).nullable(),
  link: z.string().nullable(), wrong: z.string().nullable(), again: z.boolean(), /** Why the relay isn't there. */ trouble: z.string().nullable(), me: z.object({ user: z.string(), name: z.string() }).nullable(), code: z.string().nullable(),
});
export type JoinView = z.infer<typeof joinView>;
export const setupView = z.object({
  connected: z.boolean(), state: z.enum(["off", "held", "connected", "backoff", "unauthorized"]), reason: z.string().nullable(), lastError: z.string().nullable(), others: z.boolean(),
  team: z.string().nullable(), app: z.string().nullable(), dmUrl: z.string().nullable(), pages: z.object({ app: z.string(), appLevelTokens: z.string(), oauth: z.string(), install: z.string(), appHome: z.string() }),
  name: z.string(), manifest: z.string(), createLink: z.string(),
  boxes: z.object({ app: box, bot: box, why: words.nullable() }),
  code: z.object({ state: z.enum(["open", "expired"]), code: z.string().nullable(), expiresAt: z.number(), left: z.number().nullable() }).nullable(),
  person: z.object({ id: z.string(), user: z.string() }).nullable(),
  /** A plugin or an agent. `there`: the plugin runs, the agent isn't archived. */
  chat: z.object({ plugin: z.string().nullable(), agent: z.string().nullable(), label: z.string(), there: z.boolean(), /** It runs commands without asking first. */ free: z.boolean() }).nullable(),
  /** Whether answers from Slack count as the person's for the plugin that gets them. Null: nobody is asked, because the app is their own or an agent gets them. */
  answersCount: z.boolean().nullable(),
  menu: z.object({ plugin: z.string(), label: z.string(), there: z.boolean() }).nullable(),
  offers: z.array(z.object({ plugin: z.string(), label: z.string(), chat: z.boolean(), menu: z.boolean() })),
  /** The menu needs one more permission that this app doesn't have yet. */
  menuNeeds: z.boolean(),
  /** Whether the app is an agent in Slack. For a team's app that is the person's word, when Slack didn't say it here. `manifest`: the new text that makes one's own app an agent. Null: the app is somebody else's, or nobody is in it yet. */
  agent: z.object({ is: z.boolean(), /** Only the person says so: Slack didn't. */ said: z.boolean(), manifest: z.string().nullable() }).nullable(),
  /** The app is from before the Home tab, and it is switched off there. */ homeOff: z.boolean(),
  waiting: z.object({ count: z.number(), oldest: z.number().nullable(), /** Set aside: whoever gets the messages is there and refuses them. */ refused: z.number(),
    /** Who the oldest waits for, and who refused the first, when that is whoever is in its thread and not the chosen one. */ who: z.string().nullable(), refuser: z.string().nullable() }),
  move: moveView,
  /** Null: the app is one's own. */
  relay: relayView.nullable(), share: shareView, /** Null: nobody is joining with a link. */ join: joinView.nullable(),
});
export type SetupView = z.infer<typeof setupView>;
/** The app that isn't in use now, kept until the person says so (server/apps.ts). */
export const otherView = z.object({
  /** It is the newer one: they went back from it. */ newer: z.boolean(), /** Slack says that it is gone there: nobody can go back to it. */ gone: z.boolean(), team: z.string().nullable(), /** Its page at Slack, where it is deleted. */ page: z.string(),
  /** How many others were in it when it was left. Null: that isn't known. */ people: z.number().nullable(),
  /** Its relay, when it was run from here: the name, and where it is deleted. */ relay: z.object({ name: z.string(), page: z.string() }).nullable(),
});
export type OtherView = z.infer<typeof otherView>;
/** Removed here, and still at Slack or Cloudflare until the person has deleted it there (server/apps.ts). */
export const leftView = z.object({ id: z.string(), team: z.string().nullable(), app: z.string().nullable(), relay: z.object({ name: z.string(), page: z.string() }).nullable() });
export type LeftView = z.infer<typeof leftView>;
/** The app in use, and the ones beside it. `can`: another one can be set up beside it. `switching`: the other one takes over now. */
export const pageView = setupView.extend({ beside: z.object({ next: setupView.nullable(), other: otherView.nullable(), can: z.boolean(), switching: z.boolean() }), left: z.array(leftView) });
export type PageView = z.infer<typeof pageView>;
export const setupRpc = defineRpc({ name: "slack.setup", input: z.object({ fresh: z.boolean().optional() }), output: pageView });
export const pasteRpc = defineRpc({ name: "slack.paste", input: z.object({ box: z.enum(["app", "bot"]), text: z.string().max(1000).nullable() }), output: z.object({ answer: pasteAnswer.nullable(), view: pageView }) });
/** The agents to choose from, asked only while somebody chooses. */
export const agentsRpc = defineRpc({ name: "slack.agents", input: z.object({}), output: z.object({ agents: z.array(z.object({ id: z.string(), title: z.string(), project: z.string().nullable() })) }) });
export const actInput = z.discriminatedUnion("do", [
  z.object({ do: z.literal("name"), name: z.string().max(80) }),
  z.object({ do: z.literal("code") }),
  z.object({ do: z.literal("chat"), plugin: z.string().nullable(), /** Instead of a plugin. */ agent: z.string().max(200).optional() }),
  /** Only a person's: no agent tool has it. */
  z.object({ do: z.literal("answers-count"), yes: z.boolean() }),
  z.object({ do: z.literal("menu"), plugin: z.string().nullable() }),
  z.object({ do: z.literal("move") }),
  z.object({ do: z.literal("move-back") }),
  z.object({ do: z.literal("check") }),
  /** Let go of the messages that whoever gets them refuses. */
  z.object({ do: z.literal("let-go") }),
  /** Read that messages from the relay were thrown away. */
  z.object({ do: z.literal("thrown-seen") }),
  /** A team's app: the person switched it to an agent at Slack. Their own app says so itself. */
  z.object({ do: z.literal("agent-done") }),
  /** They didn't after all: the steps are there again. */ z.object({ do: z.literal("agent-not-done") }),
  z.object({ do: z.literal("disconnect") }),
  // A team's app. `join`: the line somebody sent. The next three are only a person's: no agent tool has them.
  z.object({ do: z.literal("join"), line: z.string().max(4000) }),
  z.object({ do: z.literal("that-is-me"), yes: z.boolean() }),
  // With a link: the person joins, or asks once more. Only a person's too.
  z.object({ do: z.literal("invite-press"), /** The mark of the link that was on the screen. */ link: z.string().max(80) }),
  z.object({ do: z.literal("invite-over") }),
  /** The owner's: the links that are out there end. */
  z.object({ do: z.literal("invite-new") }),
  /** Their name, as the links say it. */
  z.object({ do: z.literal("invite-name"), name: z.string().max(80) }),
  z.object({ do: z.literal("approve"), device: z.string().max(100), user: z.string().max(40), /** The code that was on the screen, for somebody with a link. */ code: z.string().max(20).nullable().optional() }),
  // One's own relay. Tokens and keys go where they are needed and are kept nowhere here, but for the signing secret.
  z.object({ do: z.literal("share"), token: z.string().max(400), account: z.string().max(40).optional(), /** The person said yes to this workers.dev name. */ naming: z.string().max(40).optional(), /** Then Slack makes the app with a key, instead of the person by hand. */ short: z.boolean().optional() }),
  /** No to which account, or to the name. */
  z.object({ do: z.literal("share-leave") }),
  // The same without a token. All five only by a person on the page: the first accepts Cloudflare's terms, and the key can change every app they have.
  z.object({ do: z.literal("quick-start") }),
  z.object({ do: z.literal("quick-claimed"), yes: z.boolean(), /** With no: next they use an account they have. */ own: z.boolean().optional() }),
  /** They looked once more, and it is theirs: the claim link isn't needed any more. */ z.object({ do: z.literal("quick-claim-sure") }),
  z.object({ do: z.literal("quick-app"), key: z.string().max(1000) }),
  z.object({ do: z.literal("quick-again") }),
  z.object({ do: z.literal("quick-key-gone") }),
  /** The key was somebody else's: not that app. */
  z.object({ do: z.literal("quick-not-me") }),
  /** Without the secret: Slack made the app here, so it is known. */
  z.object({ do: z.literal("share-app"), secret: z.string().max(200).optional(), bot: z.string().max(400) }),
  /** The app has another signing secret: everybody else needs the new line then. */
  z.object({ do: z.literal("share-key"), secret: z.string().max(200) }),
  z.object({ do: z.literal("share-update"), token: z.string().max(400) }),
  z.object({ do: z.literal("share-stop"), /** Null: only forget it here. */ token: z.string().max(400).nullable() }),
  z.object({ do: z.literal("remove"), device: z.string().max(100) }),
]);
export type ActInput = z.infer<typeof actInput>;
/** The line for the team, when a person presses Copy. No view and no agent tool has it. */
export const teamLineRpc = defineRpc({ name: "slack.team-line", input: z.object({}), output: z.object({ line: z.string().nullable() }) });
/** Where the person keeps the relay at Cloudflare. Whoever opens it can take it: no view and no agent tool has it. */
export const claimLinkRpc = defineRpc({ name: "slack.claim-link", input: z.object({ /** Of the new app beside the one in use. */ next: z.boolean().optional() }), output: z.object({ url: z.string().nullable() }) });
/** What to send somebody who joins. It holds no key, and the owner still says yes to each of them. */
export const inviteLinkRpc = defineRpc({ name: "slack.invite-link", input: z.object({}), output: z.object({ link: z.string().nullable() }) });
/** Slack's page where the owner lets Slack sign that they run this app. */
export const sayWhoRpc = defineRpc({ name: "slack.say-who", input: z.object({}), output: z.object({ url: z.string() }) });
export const actRpc = defineRpc({ name: "slack.act", input: actInput, output: pageView });
/** The same for the app that is being set up beside the one in use. */
export const actNextRpc = defineRpc({ name: "slack.act-next", input: actInput, output: pageView });
/** begin: set another app up beside this one. drop: not after all. other: use the one that isn't in use now. keep: this one works, forget the other. remove: the one in use goes, with everybody in it, or the setup of the first one is stopped. left-gone: what was left of a removed one at Slack and Cloudflare is deleted. */
export const appsDo = z.enum(["begin", "drop", "other", "keep", "remove", "back", "left-gone"]);
export type AppsDo = z.infer<typeof appsDo>;
export const appsRpc = defineRpc({ name: "slack.apps", input: z.object({ do: appsDo, /** remove: also while somebody couldn't be taken out. */ anyway: z.boolean().optional(), /** left-gone: which one. */ id: z.string().max(80).optional() }), output: pageView });
