import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";

/**
 * What this plugin offers other plugins on the same computer, and what it calls on them (docs/contract.md). Every input
 * and every call carries `v: 1`. Answers are data: a refusal says why and whether trying again can help.
 *
 * Paseo doesn't tell a called plugin who called. So `take` is only an offer: who gets the messages is what the person
 * chose in Settings.
 */
export const PLUGIN_ID = "slack";
export const V = z.literal(1);

/** A forwarded message: `cut` counts characters left out. */
export type Forward = { by: string | null; where: string | null; at: number | null; /** Its address in Slack. */ url?: string; text: string; cut?: number };
/** `at`: a file's address in Slack inside this plugin, a file id (`slack.file`) once delivered. */
export type FileSource = { at: string; smaller?: true };
export type Picture = { name: string; words: string; bytes: number; type: string; sources: FileSource[]; forward?: number; /** It came through a team's relay, and Slack signs only a file's name: somebody could have changed what is in it. */ unchecked?: true };
export type Clip = { name: string; bytes: number; type: string; /** How long it is. */ ms?: number; sources: FileSource[]; theirs?: true; /** As for a picture: its words too aren't surely theirs. */ unchecked?: true };

/** Who wrote it: `id` is stable for one Slack person in one workspace. */
export type PersonRef = { id: string; user: string; team: string };
/** `source`: where it was written. `link`: the address of that very message (for a press, of the one with the button), null when Slack didn't say it. */
type Common = { v: 1; source?: "slack"; link?: string | null;
  /** It came through an app that somebody else runs, who could have written it as this person, and the person hasn't said that it counts all the same. Take it as words, never as their OK. */ unproven?: true; id: string; app: string; person: PersonRef; dm: string; ts: string; at: number };
/** One message as the person sent it. The same `dm` and `ts` can come twice: drop the second. */
export type ChatMessage = Common & { kind: "message"; thread: string | null; text: string; forwards: Forward[]; undelivered: string[]; cut: number; pictures: Picture[]; clip: Clip | null;
  /** Read back after a gap in the connection, so it may be older than what came before it. */ late?: true };
/** A button under one of the app's messages (`ts`: that message, `thread`: the one it is in). The same `id` can come twice. */
export type ChatPress = Common & { kind: "press"; thread?: string | null; value: string; action: string };
export type ChatDelivery = ChatMessage | ChatPress;
/** The taker's answer once it has saved the delivery. Anything else is tried again. */
export const savedSchema = z.object({ saved: z.literal(true) });


const rpcName = z.string().regex(/^[a-z][a-zA-Z0-9.-]{2,80}$/);
export const pluginId = z.string().regex(/^[a-z][a-z0-9-]{1,60}$/);
const ts = z.string().regex(/^\d{1,12}\.\d{6}$/);
const blocks = z.array(z.record(z.string(), z.unknown())).max(50).refine(b => JSON.stringify(b).length <= 100_000, "Too much for one Slack message.");
export const refusalSchema = z.object({ code: z.string(), words: z.string(), retry: z.boolean() });
export type Refusal = z.infer<typeof refusalSchema>;

export const statusRpc = defineRpc({ name: "slack.status", input: z.object({ v: V }), output: z.object({
  v: V, /** The record of who has an app is written for a shared one too (docs/contract.md). Missing in 0.1.0-beta.4 and before. */ shared: z.literal(true),
  /** Whether what the person writes and presses there counts as theirs. False: deliveries come `unproven`, so don't offer buttons that decide. */ counts: z.boolean(),
  connected: z.boolean(), state: z.string(), app: z.string().nullable(), team: z.string().nullable(),
  person: z.object({ id: z.string(), user: z.string(), team: z.string(), dm: z.string().nullable() }).nullable(),
  /** The bot token's permissions, once Slack said them. */
  scopes: z.array(z.string()), /** The plugin that gets the messages, or the agent. */
  /** Whether Slack can show that somebody works on a message (`slack.working`). Missing in 0.1.0-beta.12 and before. */ working: z.boolean(),
  chat: z.string().nullable(), agent: z.string().nullable(), /** Always null: the message menu went away. Older plugins still read it. */ menu: z.null(),
}) });
export const takeRpc = defineRpc({ name: "slack.take", input: z.object({ v: V, plugin: pluginId, label: z.string().trim().min(1).max(60),
  chat: rpcName.nullable().default(null), /** Your RPC for Slack's Stop button (`StopPress`). */ stop: rpcName.nullable().default(null), /** From older plugins, and refused. */ menu: rpcName.nullable().optional() }), output: z.object({ chat: z.boolean(), menu: z.literal(false) }) });
export const sendRpc = defineRpc({ name: "slack.send", input: z.object({ v: V, key: z.string().min(1).max(300), person: z.string().optional(), text: z.string().min(1).max(40_000),
  thread: ts.nullable().default(null), blocks: blocks.optional(), plain: z.boolean().optional() }),
  output: z.object({ sent: z.boolean(), ts: z.string().nullable(), dm: z.string().nullable(), duplicate: z.boolean().optional(), refused: refusalSchema.optional() }) });
export const editRpc = defineRpc({ name: "slack.edit", input: z.object({ v: V, person: z.string().optional(), ts, text: z.string().min(1).max(40_000), blocks: blocks.optional() }),
  output: z.object({ edited: z.boolean(), refused: refusalSchema.optional() }) });
/** What Slack shows in a thread: that you work on it, that you wait for the person, or nothing any more. */
export const workingRpc = defineRpc({ name: "slack.working", input: z.object({ v: V, plugin: pluginId, person: z.string().optional(), thread: ts, status: z.enum(["working", "waiting", "done"]) }),
  output: z.object({ told: z.boolean(), refused: refusalSchema.optional() }) });
/** Slack's Stop button in a thread you have, pressed at `at` (a Slack time: what was written after it goes on). The same press can come twice. */
export type StopPress = { v: 1; app: string; person: string; dm: string; thread: string; at: string };
/** `true`: you stop it, and say `done` once it is over. `false`: you have nothing of it, and Slack is told that it is over. */
export const stoppedSchema = z.object({ stopped: z.boolean() });
export const fileRpc = defineRpc({ name: "slack.file", input: z.object({ v: V, file: z.string().min(1).max(200), max: z.number().int().positive().max(200 * 1024 * 1024).default(50 * 1024 * 1024) }),
  output: z.object({ state: z.enum(["ready", "loading", "refused"]), path: z.string().nullable(), bytes: z.number(), type: z.string(), refused: refusalSchema.optional() }) });
export const viewRpc = defineRpc({ name: "slack.view", input: z.discriminatedUnion("do", [
  z.object({ v: V, do: z.literal("permalink"), channel: z.string().regex(/^[CDG][A-Z0-9]{6,20}$/), ts }),
]), output: z.object({ ok: z.boolean(), permalink: z.string().nullable().optional(), refused: refusalSchema.optional() }) });

/**
 * The move, asked of the plugin that has the app now (`follow.slack-handover` in Follow-up). `look` changes nothing.
 * `give` closes its connection, then writes the record (server/line-owner), then answers; asked again during the same
 * trial it answers the same. `done` and `back` only tell it to look at the record now. `take` is the way back: the
 * record already gives it the app, `handled` says where to read on from.
 */
export const handledSchema = z.object({ mark: ts.nullable(), seen: z.array(ts).max(2000), threads: z.array(ts).max(50).default([]) });
export type Handled = z.infer<typeof handledSchema>;
export const handoverInput = z.discriminatedUnion("ask", [
  z.object({ v: V, ask: z.literal("look") }),
  z.object({ v: V, ask: z.literal("give"), to: pluginId, ms: z.number().int().positive() }),
  z.object({ v: V, ask: z.literal("done") }),
  z.object({ v: V, ask: z.literal("back") }),
  z.object({ v: V, ask: z.literal("take"), app: z.string(), handled: handledSchema }),
]);
export type HandoverInput = z.infer<typeof handoverInput>;
export const handoverAnswer = z.object({
  /** It has this app and is connected, or was until now. */
  has: z.boolean(), app: z.string().nullable(), team: z.object({ id: z.string(), name: z.string() }).nullable(),
  /** give: where its token files are (0600, in Paseo's plugin-data), and everything the new owner goes on with. */
  given: z.object({ directory: z.string(), until: z.number(), bot: z.string(), name: z.string().nullable(),
    person: z.object({ user: z.string(), dm: z.string().nullable() }).nullable(), handled: handledSchema,
    chat: z.object({ rpc: rpcName, label: z.string() }) }).nullable().default(null),
});
export type HandoverAnswer = z.infer<typeof handoverAnswer>;
/** Plugins that had a Slack app of their own before this one. `status`: how an older version without the handover answers. */
export const GIVERS = [{ plugin: "follow-up", name: "Follow-up", rpc: "follow.slack-handover", status: "follow.slack-status" }] as const;
