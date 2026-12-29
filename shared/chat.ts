import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";

/** What this plugin draws in an agent's chat (client/chat.tsx). */
export const CARD_KIND = "slack-message", POSTED_KIND = "slack-posted";
/**
 * Under a turn: what went to Slack. `did`: the turn's answer, or a tool of the agent's that wrote or asked there.
 * `words`: for `not`, why; else what was sent, where the chat doesn't show it by itself.
 */
export const postedSchema = z.object({ state: z.enum(["posted", "not", "trying"]), did: z.enum(["answered", "wrote", "asked"]), words: z.string().nullable(), link: z.string().nullable() });
export type PostedRow = z.infer<typeof postedSchema>;
/** A picture of a message, small enough to draw: a file of this plugin's, or one that Paseo keeps with the prompt it came in. */
export const pictureRpc = defineRpc({ name: "slack.picture", input: z.object({ file: z.string().regex(/^(?:[0-9a-f]{32}|upload_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/) }), output: z.object({ uri: z.string().nullable(), why: z.string().nullable() }) });
