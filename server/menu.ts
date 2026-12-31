import type { SlackApi } from "./slack-api.ts";
import { notSent, popup } from "../shared/relay/popup.ts";

/**
 * The entry "Send to Paseo" that apps from before have in Slack's message menu. New apps don't have it: a message is forwarded
 * instead. An app keeps the entry until somebody takes it out at Slack, so a press on it gets an answer, and nothing else happens.
 */
export const GONE = "Forward the message to this app's chat instead: your agent gets it with its pictures.";
export type MenuOptions = {
  /** This person is one of this app's here. */
  mine: (user: string | null) => boolean;
  api: <T>(fn: (api: SlackApi) => Promise<T>) => Promise<T | null>;
};

export function menu(o: MenuOptions, user: string | null, payload: Record<string, any>): Record<string, unknown> | undefined {
  // A pop-up that was open during the update: it stays, with what was typed.
  if (payload.type === "view_submission") return notSent(payload, `Nothing was sent: this isn't here any more. ${GONE}`) ?? { response_action: "clear" };
  if (payload.type === "block_suggestion") return { options: [] };
  if (payload.type === "message_action" && typeof payload.trigger_id === "string") {
    const view = o.mine(user) ? popup("This entry is gone", GONE) : popup("This isn't yours", "This Paseo answers only the person who set it up.");
    // Slack opens it only within 3 s of the press, and nobody waits for it here.
    void o.api(api => api.openView({ trigger_id: payload.trigger_id, view })).catch(() => undefined);
  }
  return undefined;
}
