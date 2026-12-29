import type { SlackApi } from "./slack-api.ts";

/**
 * The message menu and its pop-ups. Slack wants an answer in 3 s and a pop-up can be opened only within 3 s of the press,
 * so nothing is saved here: the taker is asked at once, and what it answers goes back to Slack. A pop-up sent off while
 * the taker is away stays open with what was typed.
 */
export const MENU_MS = 2_200;
export type MenuOptions = {
  /** The taker's answer, or null when it couldn't be asked. */
  ask: (user: string, payload: Record<string, unknown>) => Promise<{ ack?: Record<string, unknown> } | null>;
  /** This person may use the menu (it is the owner's). */
  mine: (user: string | null) => Promise<boolean>;
  /** A plugin was chosen for the menu. */
  chosen: () => Promise<boolean>;
  api: <T>(fn: (api: SlackApi) => Promise<T>) => Promise<T | null>;
  log?: (line: string) => void;
};
const words = (title: string, text: string) => ({ type: "modal", title: { type: "plain_text", text: title }, close: { type: "plain_text", text: "Close" }, blocks: [{ type: "section", text: { type: "plain_text", text } }] });

export class NotAnswered extends Error { constructor() { super("the menu's plugin didn't answer"); } }

export async function menu(o: MenuOptions, user: string | null, payload: Record<string, any>): Promise<Record<string, unknown> | undefined> {
  const say = async (title: string, text: string) => {
    if (payload.type === "message_action" && typeof payload.trigger_id === "string") await o.api(api => api.openView({ trigger_id: payload.trigger_id, view: words(title, text) }));
  };
  if (!await o.mine(user)) { void say("This isn't yours", "This Paseo answers only the person who set it up.").catch(() => undefined); return undefined; }
  if (!await o.chosen()) { void say("Nothing here yet", "Open Paseo, Settings, Slack, and choose which plugin the message menu belongs to.").catch(() => undefined); return undefined; }
  const answer = await o.ask(user!, payload);
  if (answer) return answer.ack;
  o.log?.(`the menu's plugin didn't answer a ${String(payload.type).slice(0, 30)}`);
  if (payload.type === "view_submission") {
    const first = (Array.isArray(payload.view?.blocks) ? payload.view.blocks : []).find((b: any) => b?.type === "input" && typeof b.block_id === "string");
    // Without a field to put the words at there is no ack: Slack then says itself that it didn't work, and the pop-up stays.
    if (!first) throw new NotAnswered();
    return { response_action: "errors", errors: { [first.block_id]: "Paseo didn't answer. Nothing was sent. Press the button again in a moment." } };
  }
  if (payload.type === "block_suggestion") return { options: [] };
  void say("Paseo didn't answer", "It may be restarting. Try again in a moment.").catch(() => undefined);
  return undefined;
}
