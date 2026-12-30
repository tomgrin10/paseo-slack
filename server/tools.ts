import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import { Apps } from "./apps.ts";
import type { SlackService } from "./service.ts";
import { MENU_SCOPE, PRODUCT } from "../shared/slack.ts";
import { noNameAsk, slackName } from "../shared/slack-setup/index.mjs";
import { threadOfLink } from "../shared/message.ts";
import type { PageView, SetupView } from "../shared/setup.ts";

/** The same things a person sees and does in Settings, for agents. There from the start, so an agent can set Slack up. */

/**
 * Who the app answers is set by a person, in Settings (person-set-by-a-person): whoever sends the code to the app is that
 * person, so no agent tool shows it, and no agent opens a new one while somebody is connected.
 */
const WHERE = "Settings, Slack";

/** What is left to do, for an agent that walks somebody through it. */
function notYet(v: SetupView): string {
  const own = [
    slackName(v.name) ? null : `0. The app has no name of its own yet. Ask the user for one, in English letters, and set it with do: name. If they want none, go on. Why it helps: ${noNameAsk(PRODUCT).why}`,
    `1. The user opens this link, picks the workspace and presses Next and Create: ${v.createLink}`,
    "2. In the app's Basic Information they make an app-level token with connections:write (xapp-...), and under Install App they install it and copy the bot token (xoxb-...).",
    "3. They attach both as secrets, or paste them in Settings, Slack. Never into the chat. Then do: keys with the two files.",
    `4. ${WHERE} then shows them a one-time code, which they send to the app in Slack.`,
    "5. do: chat, to choose who gets the messages.",
  ].filter(Boolean).join("\n");
  const m = v.move;
  if (m.state === "found" || m.state === "failed") return `Slack isn't set up here, but ${m.name} has a Slack app. Move it here with do: move, instead of making a new one.`;
  if (m.state === "old") return `Slack isn't set up here. ${m.name} has a Slack app that can move here once ${m.name} is updated.`;
  if (m.state === "unasked") return `Slack isn't set up here. ${m.name} may have a Slack app, but it didn't answer. Look again in a moment.`;
  return `Slack isn't set up here. To set it up:\n${own}`;
}
/** This computer in a team's app. */
function inTeam(r: NonNullable<SetupView["relay"]>): string {
  const own = `Only the user can do that, in ${WHERE}.`;
  switch (r.state) {
    case "connected": return `Connected to the team's Slack app through the relay at ${r.host}.`;
    case "joining": return r.code ? `${WHERE} shows a one-time code. The user sends it to the app in Slack. ${own}` : `The one-time code ran out. Open a new one with do: code; it shows in ${WHERE}.`;
    case "is-this-you": return `The code came. ${WHERE} now asks the user whether the Slack account is theirs. ${own}`;
    case "waiting-for-ok": return "The admin of this app has to let this computer in. They see it in their own Paseo, in Settings, Slack.";
    case "removed": case "refused": return `The team's relay doesn't let this computer in. do: code starts over with a new code, or disconnect.`;
    default: return `Not connected to the team's relay at ${r.host}, trying again. ${r.lastError ?? ""}`.trim();
  }
}
/** With a link: what the user does next. */
function joins(j: NonNullable<SetupView["join"]>): string {
  const own = `Only the user can do that, in ${WHERE}.`;
  if (j.wrong) return `Joining the team's Slack app didn't work. ${j.wrong}`;
  switch (j.step) {
    case "press": return `A link is there${j.from ? `, from ${j.from}` : ""} for ${j.team}. ${WHERE} says ${j.from ? "who the admin of that app is" : "that it names nobody"} and what they can do, and the user presses Join with Slack. ${own}`;
    case "asking": return "The computer of the admin of this app is being asked. That takes a few seconds. Look again.";
    case "away": return "The computer of the admin of this app is off, or its Paseo isn't running. It goes on by itself once it is back.";
    case "allow": return `The user presses Open Slack in ${WHERE}, then Allow. ${own}`;
    default: return `Slack said who the user is. ${WHERE} shows them a short code, and the admin of this app sees the same one. The two compare it in person or by phone, never in the chat with this app, and then that person lets this computer in.`;
  }
}
/** The user's own relay for a team. */
function sharing(s: SetupView["share"]): string | null {
  const why = s.trouble ? `${s.trouble.problem} ${s.trouble.fix}` : "", which = s.accounts.length ? ` Accounts: ${s.accounts.map(a => `${a.name} (${a.id})`).join("; ")}.` : s.naming ? ` The name would be ${s.naming.name}, for the account ${s.naming.account.name}. Ask the user. Only after their yes: do: share again, with workersName: ${s.naming.name} and account: ${s.naming.account.id}.` : "";
  if (s.quick) return quickly(s.quick, s);
  switch (s.state) {
    case "none": return why ? `The relay for the team wasn't made. ${why}${which}` : null;
    case "making": return "The relay for the team is being made.";
    case "starting": if (s.answered) return `The relay is at ${s.host} and answers. One more minute, so Slack finds it too. Look again.`;
      return `The relay is at ${s.host}, and its address doesn't answer yet. ${s.late ? `This takes longer than usual. ${s.late.problem} ${s.late.fix}` : "That usually takes 1 to 2 minutes. Look again."}`;
    case "app": return `The relay runs at ${s.host}. Next the user makes the Slack app with the link in ${WHERE}, and installs it. On its Event Subscriptions page the Request URL has to say Verified (if not: Retry), and Enable Events and Delayed Events have to be on and saved.${s.slack ? s.slack.asked ? " Slack found the relay already." : " Slack hasn't found the relay yet." : ""}${s.slack && s.slack.came !== "nothing" ? ` Since the code is shown, ${s.slack.came === "code" ? "another code" : "a message without the code"} came.` : ""} Then its signing secret (Basic Information) and its bot token (Install App) go into ${WHERE}, or are attached as secrets for do: share-app.`;
    default: return `The team's relay runs from here, at ${s.host}. ${s.invite ? `Others join with a link: do: invite gives it, or the user copies it in ${WHERE}. It holds no key, and the user still lets each of them in.` : `The user copies the line for the team in ${WHERE} and sends it to people directly. It holds a key, so it never belongs in a chat with an agent.`}`;
  }
}
/** The user does these on the page: they accept Cloudflare's terms, and the key from Slack can change every app they have. */
function quickly(q: NonNullable<SetupView["share"]["quick"]>, s: SetupView["share"]): string {
  const own = `Only the user can do that, in ${WHERE}.`;
  switch (q.step) {
    case "making": return "Cloudflare is making the relay for the team. That takes a minute or two.";
    case "claim": return q.claim ? `The relay is made. The user has to keep it at Cloudflare until ${new Date(q.until!).toISOString()}, else Cloudflare deletes it. ${own}` : `The time to keep the relay at Cloudflare is over. ${WHERE} asks the user whether Cloudflare shows it in their account. ${own}`;
    case "starting": return `The relay is kept, and its address has to answer for a minute, so that Slack finds it. ${s.late ? `${s.late.problem} ${s.late.fix}` : "Look again."}`;
    case "key": return `The relay runs at ${s.host}. Next Slack makes the app from a key that the user copies there and pastes in ${WHERE}. That key can change every app they have: never take it in a chat or as a secret. ${own}`;
    case "allow": return `The Slack app is made. The user presses Open Slack in ${WHERE}, then Allow.${q.account ? ` The app will answer only ${q.account.name ? `@${q.account.name}` : "the account the key belongs to"}. If that isn't the user, they press That's not me there.` : ""} ${own}${q.wrong ? ` The last try: ${q.wrong}` : ""}`;
    default: return "The Slack app is installed. The user connects their account next.";
  }
}
/** The plugin forgets it, but at Cloudflare it goes on for ever. */
const tokenOver = (s: SetupView["share"]) => `The token isn't needed any more. The user deletes it at Cloudflare, ${s.tokensPage} , and the attached secret too.`;
/** Whoever joined the app that isn't used any more is left there. */
const others = (n: number | null): string => n === 0 ? "" : `${n === null ? "Other people may still be" : n === 1 ? "1 other person is still" : `${n} other people are still`} in it: it goes on for them, but nobody can let anybody in or put anybody out there any more. The user invites them to the one in use first. `;
/** Settings in a few lines of text. Never a key. */
export function describe(v: SetupView & Partial<Pick<PageView, "beside">>): string {
  const at = (n: number) => new Date(n).toISOString();
  const m = v.move;
  const { next, other } = v.beside ?? {}, lines = [
    next ? `A new Slack app is being set up beside this one, which goes on until the new one works. ${sharing(next.share) ?? `The user goes on in ${WHERE}: they press Set it up.`}` : null,
    other ? `Another Slack app of the user's${other.team ? ` in ${other.team}` : ""} is kept here and quiet, the ${other.newer ? "newer" : "older"} one. ${other.gone ? "Slack says that it is gone there, so nobody can go back to it. " : "do: app-other uses it instead of this one. "}${others(other.people)}do: app-keep keeps this one and forgets the other${other.gone && !other.relay ? "" : `; the user then deletes ${[other.gone ? null : `that one at ${other.page}`, other.relay && `its relay, the Worker ${other.relay.name}, at ${other.relay.page}`].filter(Boolean).join(" and ")}`} .` : null,
    sharing(v.share),
    v.share.gone ? `The relay doesn't answer since Cloudflare's hour is over. If the user doesn't see it in their Cloudflare account, it is deleted for good: do: share-stop, then they set it up again.` : null,
    v.share.claimUntil ? `The user said that the relay is in their Cloudflare account. If they didn't press Claim there after all, they can still do it until ${at(v.share.claimUntil)}, from ${WHERE}. After that Cloudflare deletes it.` : null,
    v.share.keyLeft ? `The key the user made at Slack ${v.share.keyLeft.ended ? "is ended, but still listed there" : "may still work"}. They delete it at the bottom of https://api.slack.com/apps , and say so in ${WHERE}.${v.share.keyLeft.app ? " Slack may also have made an app that isn't used here: they look for it on the same page and delete it." : ""}` : null,
    v.share.update === "old" ? `There is a newer version of the relay. do: share-update, with a Cloudflare token.` : v.share.update ? "The newer relay is there, and Cloudflare switches to it within a few minutes." : null,
    v.join ? joins(v.join) : v.relay ? inTeam(v.relay) : v.share.state !== "none" ? null : !v.connected ? notYet(v)
      : v.state === "connected" ? `Connected to ${v.team} as app ${v.app}.`
        : v.state === "unauthorized" ? `Slack refused a key. ${v.boxes.why ? `${v.boxes.why.problem} ${v.boxes.why.fix}` : ""}`.trim()
          : v.state === "held" ? "Not connected: another plugin has this app at the moment." : `Not connected yet, trying again. ${v.lastError ?? v.reason ?? ""}`.trim(),
    v.relay?.thrownAway ? `${v.relay.thrownAway} from the relay thrown away, because it didn't pass the check that it came from Slack and from the user (${v.relay.why}). Tell the user if this goes on.` : null,
    v.relay?.team ? [`In the team: ${v.relay.team.people.map(p => `"${p.name}" (${p.person ? `${p.person}, ` : ""}${p.user}, ${p.device})${p.unnamed ? ", let in by the user, but the relay doesn't name it: it may have left, and gets every new key until it is removed" : p.connected ? "" : ", not connected"}`).join("; ")}.`, v.relay.team.asking.length ? `Asking to join: ${v.relay.team.asking.map(p => `"${p.name}" (${p.link ? `${p.link.person}, ` : ""}${p.user})${p.replaces ? `, in place of their computer "${p.replaces.name}"` : ""}${p.link?.hasKey ? ", the user said yes but it didn't get through: it may have the app's key already, so after a no the key has to be changed" : ""}`).join("; ")}. The names in quotes are what the computers call themselves. Only the user can let them in, in ${WHERE}.` : ""].filter(Boolean).join("\n") : null,
    v.share.unheard ? "Nothing from Slack has arrived yet. The user writes one message to the app. If it doesn't come: on the app's Event Subscriptions page the Request URL has to say Verified (if not: Retry), and Enable Events has to be on and saved." : null,
    v.homeOff ? `The app's Home tab in Slack could show who answers, with a link that opens the agent in Paseo. It is switched off: the user switches on Home Tab at ${v.pages.appHome} .` : null,
    v.others ? "Another program also reads this app with the same keys, so some messages may go there. Only one may." : null,
    v.connected && !(v.relay && !v.person) && (v.person ? `It answers one person: ${v.person.user}. Only the user can change that, in ${WHERE}.` : "Nobody is connected yet: a person sends the one-time code to the app in Slack."),
    v.code?.state === "open" ? `A one-time code is open until ${at(v.code.expiresAt)}. Only the user sees it, in ${WHERE}: whoever sends it to the app is the one it answers.` : v.code ? `The one-time code ran out. ${v.person ? `The user can get a new one in ${WHERE}.` : `Open a new one with do: code; it shows in ${WHERE}.`}` : null,
    v.connected && (v.chat ? `Messages go to ${v.chat.agent ? `the agent "${v.chat.label}" (${v.chat.agent})` : v.chat.label}${v.chat.there ? "" : v.chat.agent ? ", which isn't there any more" : ", which isn't running"}.` : "Nobody is chosen to get the messages."),
    v.menu ? `The message menu goes to ${v.menu.label}${v.menu.there ? "" : ", which isn't running"}.` : null,
    v.menuNeeds ? `The message menu needs one more permission (${MENU_SCOPE}). The person adds it in Slack (steps in Settings, Slack), and a workspace admin may have to approve it. Everything else keeps working meanwhile.` : null,
    v.agent && !v.agent.is ? `Slack doesn't show this app as an agent yet. The user can make it one, with the steps in ${WHERE}, Make it an agent. Slack doesn't let them take that back, and asks for one new permission.${v.relay ? " Once they did it: do: agent-done." : " Then do: check."} Everything works without it too.` : null,
    v.waiting.count ? `${v.waiting.count} waiting to be passed on${v.waiting.who ? ` (the oldest to ${v.waiting.who}, whose thread it is in)` : ""}, the oldest from ${at(v.waiting.oldest!)}.` : null,
    v.waiting.refused ? `${v.waiting.refused} ${v.waiting.refuser ?? v.chat?.label ?? "nobody"} refuses. They are kept and tried again now and then. do: chat with another choice passes them on, do: let-go drops them.` : null,
    v.person && !v.relay ? `A picture for the app: the person makes and saves one in ${WHERE}, How it looks in Slack, and adds it on the app's page, ${v.pages.appLevelTokens}, under Display Information.` : null,
    v.connected && `Can be chosen: ${[...v.offers.map(o => `${o.plugin} (${[o.chat && "chat", o.menu && "menu"].filter(Boolean).join(", ")})`), "any agent (chat)"].join("; ")}.`,
    m.state === "none" ? null : m.state === "moved" ? `This app came from ${m.name} and can go back there with do: move-back.${m.why ? ` ${m.why}` : ""}`
      : m.state === "moving" ? `Moving here from ${m.name}.` : m.state === "returning" ? `Going back to ${m.name}.` : m.state === "failed" ? `The move from ${m.name} didn't work. ${m.why ?? ""}`.trim() : null,
  ];
  return lines.filter(Boolean).join("\n");
}
/** What an agent gets as data: the page without the long manifest, links to make an app, and the code itself. */
const data = ({ manifest: _m, createLink: _c, agent, code, relay, share, join, ...v }: SetupView & Partial<Pick<PageView, "beside">>) => ({ ...v, agentInSlack: agent ? agent.said ? "the user said so" : agent.is : null, ...(v.beside ? { beside: { other: v.beside.other, can: v.beside.can, next: v.beside.next && { state: v.beside.next.share.state, step: v.beside.next.share.quick?.step ?? null, host: v.beside.next.share.host } } } : {}), share: { state: share.state, step: share.quick?.step ?? null, keyLeft: share.keyLeft, host: share.host, invite: share.invite, runBy: share.runBy, crowded: share.crowded, unheard: share.unheard, tokenLink: share.tokenLink, tokensPage: share.tokensPage, update: share.update, late: share.late, slack: share.slack, trouble: share.trouble, accounts: share.accounts, naming: share.naming, runsIn: share.runsIn }, join: join && { ...join, link: join.link && "shown in Settings", code: join.code && "shown in Settings" }, relay: relay && { ...relay, code: relay.code && "shown in Settings", team: relay.team && { ...relay.team, asking: relay.team.asking.map(({ link, ...a }) => ({ ...a, person: link?.person ?? null })) } }, code: code && { state: code.state, expiresAt: code.expiresAt } });

const LEAVES = "This takes this computer out of the team's Slack app and forgets who it answers. Messages that still wait to be passed on are dropped. To come back, the user needs a link or the line for the team, and another OK.";
/** What can't simply be pressed again: told first, done with `confirm`. */
const ASKS = {
  "app-other": "This makes the other Slack app the one that answers. Both chats in Slack say so. The one in use now is kept and quiet, and the user can go back.",
  "app-keep": "This forgets the other Slack app here for good: its keys, who it answers and what still waited there. Do this only once the user said that the one in use works.",
  disconnect: "This deletes the app's two keys here and forgets who it answers. Messages that still wait to be passed on are dropped. To connect again, the person pastes the keys and sends a new code.",
  move: "This moves the Slack app here from the plugin that has it now. It takes a few seconds, and it goes back by itself if it doesn't work.",
  "let-go": "This drops the messages that whoever gets them refuses. They stay in Slack, but nobody here answers them.",
  "move-back": "This gives the Slack app back to the plugin it came from. It takes a few seconds, and it stays here if that plugin doesn't take it.",
} as const;

export function slackTools(of: SlackService | Apps) {
  const setup = defineAgentTool({
    name: "slack_setup", title: "Set up Slack",
    description: "Set up Slack for this Paseo, see how it is doing, or change it. Without `do` it only looks, and says what comes next.",
    input: z.object({
      do: z.enum(["look", "keys", "code", "chat", "menu", "name", "check", "move", "move-back", "let-go", "agent-done", "agent-not-done", "disconnect", "join", "invite", "invite-new", "remove", "share", "share-app", "share-key", "share-update", "share-stop", "app-other", "app-keep"]).default("look")
        .describe("keys: connect the app. code: a new one-time code while nobody is connected; the user sees it in Settings, you don't. chat, menu: who gets the messages, or the message menu; chat asks first when somebody is chosen already. check: ask Slack again. agent-done: the user switched their team's app to an agent at Slack; only when they said so. agent-not-done: they didn't after all. join: a team's app, with the link or the line somebody sent the user; also the new line after its key was changed. invite: the link that others join the user's own team app with. invite-new: the links from before end. remove: a computer from the user's own team app. share: one app for a team, through a relay on the user's Cloudflare account. share-app: its two keys. share-key: the app has a new signing secret. share-update: a newer version of that relay. share-stop: take the relay down. app-other: use the user's other Slack app that is kept here, when there is one. app-keep: forget that other one. move, move-back, let-go, disconnect, invite-new, remove, share, share-key, share-update and share-stop first say what will happen"),
      plugin: z.string().nullable().optional().describe("For chat and menu: a plugin id, as look lists them, or null for nobody"),
      agent: z.string().max(200).optional().describe("For chat, instead of plugin: the id of the agent that gets the messages, or \"me\" for yourself"),
      name: z.string().max(80).optional().describe("For name: the app's name. For invite: the user's own name as the link says it, when they want another one or none is known"),
      appKeyFile: z.string().optional().describe("For keys: the path of the attached secret with the app-level token (xapp-). Never read the file."),
      botKeyFile: z.string().optional().describe("For keys: the path of the attached secret with the bot token (xoxb-). Never read the file."),
      link: z.string().max(4000).optional().describe("For join: the link somebody sent the user (https://…/join/#…). It holds no key."),
      lineFile: z.string().optional().describe("For join: the path of the attached secret with the line for the team (paseo-slack-team:). Never read the file."),
      tokenFile: z.string().optional().describe("For share, share-update and share-stop: the path of the attached secret with a Cloudflare token. The user makes it with `share.tokenLink`."),
      account: z.string().max(40).optional().describe("For share, when the token is for several Cloudflare accounts: the id of one"),
      workersName: z.string().max(40).optional().describe("For share, when the account has no workers.dev name yet: the name you were told, only after the user said yes to it. It names everything in that account"),
      secretFile: z.string().optional().describe("For share-app and share-key: the path of the attached secret with the app's signing secret. For share-app the bot token goes into botKeyFile."),
      device: z.string().max(100).optional().describe("For remove: the computer's id, as look lists it"),
      confirm: z.boolean().optional().describe("The user agreed. For app-other, app-keep, move, move-back, let-go, disconnect, invite-new, remove, share, share-key, share-update and share-stop, for join with a changed key, and for chat when somebody else gets the messages now"),
    }),
    async execute(i, { agent }) {
      const apps = of instanceof Apps ? of : null, service = of instanceof Apps ? of.current : of;
      const done = async (first: string | null = null, did = true) => { const v = await (apps ? apps.view(true) : service.setup(true)); return { text: [first, describe(v)].filter(Boolean).join("\n"), structuredContent: { ...did ? { done: true } : {}, ...data(v) } }; };
      const no = (text: string) => ({ text, structuredContent: { done: false, why: text } });
      const ask = (what: string) => ({ text: `${what} Nothing has changed yet. Tell the user, and call again with confirm: true once they agree.`, structuredContent: { done: false, needsConfirm: true } });
      try {
        switch (i.do) {
          case "look": return done(null, false);
          case "chat": {
            if (!i.agent && i.plugin === undefined) return no("Say which agent or plugin, or plugin: null for nobody.");
            const to = i.agent ? { plugin: null, agent: i.agent === "me" ? agent.id : i.agent } : { plugin: i.plugin! };
            // These are a person's own messages, and any agent can call this.
            const change = await service.change(to);
            if (change.from && change.to !== change.from && !i.confirm) return ask(`${change.from} gets what the user writes in Slack now. This gives new messages to ${change.to ?? "nobody"} instead, a thread stays with whoever is in it, and it says so in their Slack chat.`);
            await service.act({ do: "chat", ...to }); return done();
          }
          case "menu":
            if (i.plugin === undefined) return no("Say which plugin, or null for nobody.");
            await service.act({ do: "menu", plugin: i.plugin }); return done();
          case "name": if (i.name === undefined) return no("Say the name."); await service.act({ do: "name", name: i.name }); return done("Saved. It shows on the next app made from here.");
          case "code":
            if (!await service.firstCode()) return no(`Somebody is connected already. Only the user can change who the app answers, in ${WHERE}: Remove or start over, Let someone else use it.`);
            return done();
          case "keys": {
            if (!i.appKeyFile || !i.botKeyFile) return no("Both files are needed. Ask the user to attach the two keys as secrets.");
            const a = await service.connectFiles(i.appKeyFile, i.botKeyFile);
            return a.ok ? done() : no(`${a.problem ?? "Slack refused it."} ${a.fix ?? ""}`.trim());
          }
          case "join":
            if (!i.link && !i.lineFile) return no("Ask the user for the link they were sent (link). If they have a line instead, which begins with paseo-slack-team:, it holds a key: they attach it as a secret (lineFile), or paste it in Settings, Slack.");
            // Whatever the person has begun there is theirs, also a link that only waits for their press.
            { const { join } = await service.setup(); if (join && !join.wrong && (i.lineFile || join.step !== "press")) return no(`The user is joining an app with a link already. ${joins(join)}`); }
            if (i.link) { await service.joinWith(i.link, true); return done(); }
            if (!await service.joinFile(i.lineFile!, !!i.confirm)) return ask("This computer is in that app already, and the line has another key. From then on it takes only messages signed with the new key. Do this only if the admin of this app said they changed it.");
            return done();
          case "invite": {
            if (i.name?.trim() && (await service.setup()).share.invite) await service.nameForLink(i.name);
            const link = await service.inviteLink(), { share } = await service.setup();
            if (!link && share.invite && !share.from) return no(`The link says whose app it is, so it needs the user's name. Ask them how their team knows them, and call do: invite again with name.`);
            return link ? { text: `The link to join the user's team app: ${link}\nWhoever gets it opens it, or pastes it in their own Paseo, in ${WHERE}. It holds no key, so it can go into a channel. The user lets each of them in, in ${WHERE}. The link says that it is from ${share.from!.name}.${share.from!.sure ? "" : ` Nobody confirmed that name: ask the user whether their team knows them by it. do: invite with name changes it, and so does the user in ${WHERE}.`}`, structuredContent: { done: true, link } }
              : no(`There is no link for this app. ${(await service.setup()).relay?.owner ? `The user copies the line for the team in ${WHERE}, and sends it to people directly.` : "Only the admin of a team's app can invite others."}`);
          }
          case "invite-new":
            if (!(await service.setup()).share.invite) return no("There is no link for this app.");
            if (!i.confirm) return ask("The links that were sent out so far end, and whoever wants to join needs the new one. Nobody who is in is affected.");
            await service.act({ do: "invite-new" }); return done("The links from before don't work any more. do: invite gives the new one.");
          case "share": {
            const v = await service.setup();
            if (!i.tokenFile) return no(`Easiest: the user opens ${WHERE}, For my team, and presses Set it up. That needs no token. Or they open ${v.share.tokenLink} , create the token and attach it as a secret.`);
            if (!i.confirm) return ask("This puts a small program, the relay, on the user's Cloudflare account. It will hold one Slack app for the whole team, and whoever runs it can read what people write to that app, and the messages they use its menu on.");
            await service.shareFile(i.tokenFile, i.account, i.workersName);
            const { share } = await service.setup(); return share.trouble ? no(sharing(share)!) : done(tokenOver(share));
          }
          case "share-app":
          {
            // Slack made the app here: its signing secret is known.
            const at = apps?.next ?? service, known = (await at.setup()).share.quick?.step === "allow";
            if (!i.secretFile && !known || !i.botKeyFile) return no(known ? "The bot token is needed, as an attached secret: botKeyFile." : "Both are needed, as attached secrets: secretFile and botKeyFile.");
            await at.shareAppFiles(i.secretFile ?? null, i.botKeyFile); return done();
          }
          case "app-other": case "app-keep":
          {
            const other = (await apps?.view())?.beside.other;
            if (!other) return no("There is no other Slack app here.");
            if (!i.confirm) return ask(`${i.do === "app-keep" ? others(other.people) : ""}${ASKS[i.do]}`);
            await apps!.do(i.do === "app-other" ? "other" : "keep"); return done();
          }
          case "share-update": {
            const { share } = await service.setup();
            if (share.update !== "old") return no(share.update ? "The newer relay is there already, and Cloudflare switches to it within a few minutes." : share.host ? "The relay is up to date." : "There is no relay from here.");
            if (!i.tokenFile) return no(`Ask the user to open ${share.tokenLink} , create the token and attach it as a secret, or to paste it in ${WHERE}.`);
            if (!i.confirm) return ask("This puts the newer relay in the place of the one on the user's Cloudflare account. The team, the app and what still waits stay. Everybody is disconnected for a moment.");
            await service.shareUpdateFile(i.tokenFile); return done(tokenOver(share));
          }
          case "share-key":
            if (!i.secretFile) return no("Ask the user to open the app's page in Slack, Basic Information, App Credentials, and to press Regenerate beside the Signing Secret. Then they attach the new one as a secret (secretFile), or paste it in Settings, Slack.");
            if (!i.confirm) return ask("This changes the key every Paseo in the team checks messages with, for after somebody was removed or the line got into the wrong hands. The user has to have made the new signing secret in Slack already. Whoever joined with a link gets the new key by itself. The others need the new line, which the user sends them: until they paste it, what they write in Slack isn't passed on.");
            await service.shareKeyFile(i.secretFile); return done("The key is changed. Whoever joined with a link has it already, or gets it once their Paseo runs. The user copies the new line and sends it to the others.");
          case "share-stop":
            if (!i.confirm) return ask(`This takes the team's Slack app away from everybody: the relay is deleted with every message that still waits in it. ${i.tokenFile ? "" : "Without a Cloudflare token (tokenFile) it is only forgotten here, and stays on the user's Cloudflare account."}`.trim());
            { const { share } = await service.setup(); await service.shareStopFile(i.tokenFile ?? null); return done(i.tokenFile ? tokenOver(share) : null); }
          case "remove": {
            if (!i.device) return no("Say which computer, by its id.");
            const p = (await service.setup()).relay?.team?.people.find(p => p.device === i.device);
            if (!p) return no("No such computer in the team.");
            if (!i.confirm) return ask(`This removes ${p.name} (${p.user}) from the team's Slack app. What they write there reaches nobody then. To come back they need the user's OK again. They still have the app's key, until it is changed (do: share-key).`);
            await service.act({ do: "remove", device: i.device }); return done();
          }
          case "move": case "move-back": case "let-go": case "disconnect":
            if (!i.confirm) return ask(i.do === "disconnect" && (await service.setup()).relay ? LEAVES : ASKS[i.do]);
            await service.act({ do: i.do }); return done();
          default: await service.act({ do: i.do }); return done();
        }
      } catch (error) { return no(String((error as Error)?.message ?? error)); }
    },
  });
  return [setup];
}

const thread = z.string().refine(t => t === "new" || !!threadIn(t), "The link of a message from Slack, or \"new\".").optional().describe("Under which message: its link, as the message from Slack ends with it. Leave it out for the one you are answering, or answered last; \"new\" for a new message.");
const threadIn = (t: string): string | null => /^\d{1,12}\.\d{6}$/.test(t) ? t : threadOfLink(t);
/** For the agent that gets the messages, and one that is in a thread, there: checked again at every call, as an old session keeps its tools. */
export function agentTools(of: () => SlackService) {
  const at = (t: string | undefined) => t === "new" ? null : t === undefined ? t : threadIn(t);
  const run = async (agent: string, to: string | null | undefined, what: (person: string) => Promise<{ sent: boolean; refused?: { words: string } }>, done: string) => {
    const may = await of().mayWrite(agent, to), r = "why" in may ? { sent: false, refused: { words: may.why } } : await what(may.person);
    return { text: r.sent ? done : `Not sent. ${r.refused?.words ?? ""}`.trim(), structuredContent: { sent: r.sent }, ...(r.sent ? {} : { isError: true }) };
  };
  return [
    defineAgentTool({
      name: "slack_send", title: "Write in Slack",
      description: "Write to the user in Slack, in markdown. You don't need it to answer: what you say after your last work in a turn that a message from Slack started is posted there by itself. Use it for news while you work, or when something else started the turn. Once you used it in a turn, nothing of that turn is posted by itself, so send the answer with it too.",
      input: z.object({ text: z.string().min(1).max(100_000), thread }),
      execute: (i, { agent }) => run(agent.id, at(i.thread), p => of().agentChat.say(agent.id, p, i.text, at(i.thread)), "Sent. From now on nothing you write in this turn is posted in Slack by itself, not even its end. If this wasn't the answer yet, send that with slack_send too."),
    }),
    defineAgentTool({
      name: "slack_ask", title: "Ask in Slack",
      description: "Ask the user in Slack with buttons to press. The answer comes as a message of its own, so end your turn if you can't go on without it. They can also answer in words.",
      input: z.object({ question: z.string().min(1).max(2_900), options: z.array(z.object({ label: z.string().min(1).max(75), description: z.string().max(300).optional() })).min(2).max(5), thread }),
      execute: (i, { agent }) => run(agent.id, at(i.thread), p => of().agentChat.ask(agent.id, p, i.question, i.options, at(i.thread)), "Asked. The answer comes as a message of its own. Nothing else you write in this turn is posted in Slack by itself: use slack_send for it."),
    }),
  ];
}
