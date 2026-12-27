import { defineAgentTool } from "@getpaseo/plugin/server";
import { z } from "zod";
import type { SlackService } from "./service.ts";
import { MENU_SCOPE } from "../shared/slack.ts";
import type { SetupView } from "../shared/setup.ts";

/** The same things a person sees and does in Settings, for agents. Added to an agent only once Slack is set up. */

/** Settings in a few lines of text. Never a key. */
export function describe(v: SetupView): string {
  const at = (n: number) => new Date(n).toISOString();
  const m = v.move;
  const lines = [
    !v.connected ? "Slack isn't set up here. The person sets it up in Settings, Slack."
      : v.state === "connected" ? `Connected to ${v.team} as app ${v.app}.`
        : v.state === "unauthorized" ? `Slack refused a key. ${v.boxes.why ? `${v.boxes.why.problem} ${v.boxes.why.fix}` : ""}`.trim()
          : v.state === "held" ? "Not connected: another plugin has this app at the moment." : `Not connected yet, trying again. ${v.lastError ?? v.reason ?? ""}`.trim(),
    v.others ? "Another program also reads this app with the same keys, so some messages may go there. Only one may." : null,
    v.connected && (v.person ? `It answers one person: ${v.person.user}.` : "Nobody is connected yet: a person sends the one-time code to the app in Slack."),
    v.code?.state === "open" ? `One-time code: ${v.code.code} (until ${at(v.code.expiresAt)}).` : v.code ? "The one-time code ran out. Make a new one with do: code." : null,
    v.connected && (v.chat ? `Messages go to ${v.chat.label}${v.chat.there ? "" : ", which isn't running"}.` : "Nobody is chosen to get the messages."),
    v.menu ? `The message menu goes to ${v.menu.label}${v.menu.there ? "" : ", which isn't running"}.` : null,
    v.menuNeeds ? `The message menu needs one more permission (${MENU_SCOPE}). The person adds it in Slack (steps in Settings, Slack), and a workspace admin may have to approve it. Everything else keeps working meanwhile.` : null,
    v.waiting.count ? `${v.waiting.count} waiting to be passed on, the oldest from ${at(v.waiting.oldest!)}.` : null,
    v.offers.length ? `Can be chosen: ${v.offers.map(o => `${o.plugin} (${[o.chat && "chat", o.menu && "menu"].filter(Boolean).join(", ")})`).join("; ")}.` : null,
    m.state === "none" ? null : m.state === "moved" ? `This app came from ${m.name} and can go back there with do: move-back.${m.why ? ` ${m.why}` : ""}`
      : m.state === "moving" ? `Moving here from ${m.name}.` : m.state === "returning" ? `Going back to ${m.name}.` : m.state === "failed" ? `The move from ${m.name} didn't work. ${m.why ?? ""}`.trim() : null,
  ];
  return lines.filter(Boolean).join("\n");
}
/** What an agent gets as data: the page without the long manifest and links to make an app. */
const data = ({ manifest: _m, createLink: _c, ...v }: SetupView) => v;

/** What can't simply be pressed again: told first, done with `confirm`. */
const ASKS = {
  disconnect: "This deletes the app's two keys here and forgets who it answers. Messages that still wait to be passed on are dropped. To connect again, the person pastes the keys and sends a new code.",
  move: "This moves the Slack app here from the plugin that has it now. It takes a few seconds, and it goes back by itself if it doesn't work.",
  "move-back": "This gives the Slack app back to the plugin it came from. It takes a few seconds, and it stays here if that plugin doesn't take it.",
} as const;

export function slackTools(service: SlackService) {
  const status = defineAgentTool({
    name: "slack_status", title: "Slack status",
    description: "How the Slack app of this Paseo is doing: connected or not, who it answers, who gets the messages, what is waiting and what still has to be set up. Never returns a key.",
    input: z.object({}),
    async execute() { const v = await service.setup(true); return { text: describe(v), structuredContent: data(v) }; },
  });
  const setup = defineAgentTool({
    name: "slack_setup", title: "Set up Slack",
    description: "Changes the Slack setup, as Settings, Slack does. do: chat or menu (choose which plugin gets the messages or the message menu; plugin null for nobody), code (a new one-time code for the person to send to the app), name (the name on the app), keys (new keys, from two files the user attached as secrets), check (look at Slack again, after the app was changed there), move, move-back, disconnect. The last three first answer with what will happen: tell the user, and call again with confirm: true once they agree.",
    input: z.object({
      do: z.enum(["chat", "menu", "code", "name", "keys", "check", "move", "move-back", "disconnect"]),
      plugin: z.string().nullable().optional().describe("For chat and menu: a plugin id from slack_status, or null for nobody"),
      name: z.string().max(80).optional().describe("For name"),
      appKeyFile: z.string().optional().describe("For keys: the path of the attached secret with the app-level token (xapp-). Never read the file."),
      botKeyFile: z.string().optional().describe("For keys: the path of the attached secret with the bot token (xoxb-). Never read the file."),
      confirm: z.boolean().optional().describe("For move, move-back and disconnect: the user agreed"),
    }),
    async execute(i) {
      const done = async (first: string | null = null) => { const v = await service.setup(true); return { text: [first, describe(v)].filter(Boolean).join("\n"), structuredContent: { done: true, ...data(v) } }; };
      const no = (text: string) => ({ text, structuredContent: { done: false, why: text } });
      try {
        switch (i.do) {
          case "chat": case "menu":
            if (i.plugin === undefined) return no("Say which plugin, or null for nobody.");
            await service.act({ do: i.do, plugin: i.plugin }); return done();
          case "name": if (i.name === undefined) return no("Say the name."); await service.act({ do: "name", name: i.name }); return done("Saved. It shows on the next app made from here.");
          case "keys": {
            if (!i.appKeyFile || !i.botKeyFile) return no("Both files are needed. Ask the user to attach the two keys as secrets.");
            const a = await service.connectFiles(i.appKeyFile, i.botKeyFile);
            return a.ok ? done() : no(`${a.problem ?? "Slack refused it."} ${a.fix ?? ""}`.trim());
          }
          case "move": case "move-back": case "disconnect":
            if (!i.confirm) return { text: `${ASKS[i.do]} Nothing has changed yet. Tell the user, and call again with confirm: true once they agree.`, structuredContent: { done: false, needsConfirm: true } };
            await service.act({ do: i.do }); return done();
          default: await service.act({ do: i.do }); return done();
        }
      } catch (error) { return no(String((error as Error)?.message ?? error)); }
    },
  });
  return [status, setup];
}
