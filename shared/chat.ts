import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";

/** What this plugin draws in an agent's chat (client/chat.tsx). */
export const CARD_KIND = "slack-message", POSTED_KIND = "slack-posted";
/**
 * Under a turn: what went to Slack. `did`: the turn's answer, or a tool of the agent's that wrote or asked there.
 * `words`: for `not`, why; else what was sent, where the chat doesn't show it by itself.
 */
export const postedSchema = z.object({ state: z.enum(["posted", "not", "trying"]), did: z.enum(["answered", "wrote", "asked"]), words: z.string().nullable(), link: z.string().nullable(),
  /** In the chat of the agent it was written for: who wrote it. And in the writer's: for whom. */ by: z.string().nullable().optional(), for: z.string().nullable().optional() });
export type PostedRow = z.infer<typeof postedSchema>;
/** A picture of a message, small enough to draw. */
export const pictureRpc = defineRpc({ name: "slack.picture", input: z.object({ file: z.string().regex(/^[0-9a-f]{32}$/) }), output: z.object({ uri: z.string().nullable(), why: z.string().nullable() }) });
