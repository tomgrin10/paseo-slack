import type { ChatDelivery, ChatMessage, ChatPress } from "../shared/contract.ts";
import type { Envelope } from "./slack-socket.ts";
import { clipOf, slackContent } from "./slack-content.ts";
import { HOME_OPEN } from "../shared/home.ts";
import { MEMBER_ID } from "../shared/slack.ts";
import { tsMs } from "./ts.ts";

/** What this plugin knows of itself and its people when an envelope arrives. */
export type Known = { app: string; team: string; bot: string; /** Slack user ids of its people, to their ids here. */ people: ReadonlyMap<string, string>; /** Whether words are the one-time code that is open, or the one last used. */ isCode?: (text: string) => boolean };
export type Read =
  | { is: "delivery"; delivery: ChatDelivery }
  /** A DM from someone who isn't one of its people (or an edit): `code` when it is a one-time code and nothing else. */
  | { is: "stranger"; user: string | null; dm: string; ts: string; code: string | null }
  /** Slack's Stop button, under an agent that works in this thread. */
  | { is: "stop"; person: string; dm: string; thread: string; at: string }
  | { is: "nothing" }
  /** The message menu and its pop-ups: a live question. */
  | { is: "menu"; user: string | null; payload: Record<string, unknown> };

/** No 0/O, 1/I/L: read off a screen, typed on a phone. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ", CODE_LENGTH = 6;
/** A message that is a code and nothing else, however it is spaced or cased. */
export function codeIn(text: unknown): string | null {
  const t = String(text ?? "").replace(/[\s`-]/g, "").toUpperCase();
  return t.length === CODE_LENGTH && [...t].every(c => CODE_ALPHABET.includes(c)) ? t : null;
}

const NOT_AN_EDIT = new Set(["file_share", "thread_broadcast", "me_message"]);
type Raw = Record<string, any>;
const TS = /^\d{1,12}\.\d{1,8}$/;

function messageOf(e: Raw, dm: string, k: Known, person: string): ChatMessage {
  const c = slackContent(e);
  return { v: 1, kind: "message", id: `${dm}:${e.ts}`, app: k.app, person: { id: person, user: e.user, team: k.team }, dm, ts: String(e.ts), at: tsMs(String(e.ts)),
    thread: e.thread_ts && e.thread_ts !== e.ts ? String(e.thread_ts) : null, text: c.text, forwards: c.forwards, undelivered: c.undelivered, cut: c.cut, pictures: c.pictures, clip: clipOf(e) };
}
const isOwnWords = (e: Raw, k: Known) => typeof e.user === "string" && e.user !== k.bot && !e.bot_id && e.subtype !== "bot_message" && (typeof e.subtype !== "string" || NOT_AN_EDIT.has(e.subtype));

/** `words`: a code was tried and is none, so it is only words. */
export function readEnvelope(envelope: Envelope, k: Known, words = false): Read {
  const p: Raw = envelope.payload ?? {};
  if (envelope.type === "events_api") {
    const e: Raw = p.event ?? {};
    if (e.type === "agent_session_stopped") {
      const person = p.team_id === k.team ? k.people.get(e.user) : undefined;
      return person && typeof e.channel === "string" && TS.test(e.thread_ts) && TS.test(e.event_ts) ? { is: "stop", person, dm: e.channel, thread: e.thread_ts, at: e.event_ts } : { is: "nothing" };
    }
    if (e.type !== "message" || e.channel_type !== "im" || typeof e.channel !== "string" || typeof e.ts !== "string") return { is: "nothing" };
    if (!isOwnWords(e, k) || !MEMBER_ID.test(e.user) || e.user === "USLACKBOT") return { is: "nothing" };
    // Someone from another workspace (a shared channel's guest) is nobody here, whatever their id.
    const home = [p.team_id, e.team, e.user_team, e.source_team].every(t => t === undefined || t === null || t === k.team);
    const person = home ? k.people.get(e.user) : undefined;
    const code = !words && home && !e.app_id && !e.bot_profile ? codeIn(e.text) : null;
    if (!person || code) return { is: "stranger", user: home ? e.user : null, dm: e.channel, ts: e.ts, code };
    return { is: "delivery", delivery: messageOf(e, e.channel, k, person) };
  }
  // A press in the Home tab, or on a button of ours that says the same, only opens a link, and Slack says so all the same.
  if (envelope.type !== "interactive" || p.type === "block_actions" && (p.view?.type === "home" || p.actions?.[0]?.action_id === HOME_OPEN)) return { is: "nothing" };
  const user = typeof p.user?.id === "string" && (p.user.team_id ?? p.team?.id) === k.team ? p.user.id as string : null;
  const container: Raw = p.container ?? {}, dm = p.channel?.id ?? container.channel_id;
  // A button under one of the app's own messages in the DM. Buttons inside a pop-up belong to the menu.
  if (p.type === "block_actions" && container.type === "message") {
    const a: Raw = Array.isArray(p.actions) ? p.actions[0] ?? {} : {}, person = user ? k.people.get(user) : undefined;
    if (!person || typeof dm !== "string" || !dm.startsWith("D")) return { is: "stranger", user, dm: String(dm ?? ""), ts: "", code: null };
    const press: ChatPress = { v: 1, kind: "press", id: `press:${String(p.trigger_id ?? a.action_ts)}`, app: k.app, person: { id: person, user: user!, team: k.team }, dm, ts: String(container.message_ts ?? p.message?.ts ?? ""),
      at: tsMs(String(a.action_ts ?? "0")), value: String(a.value ?? a.selected_option?.value ?? ""), action: String(a.action_id ?? "") };
    const root = container.thread_ts ?? p.message?.thread_ts;
    if (typeof root === "string" && root !== press.ts) press.thread = root;
    return { is: "delivery", delivery: press };
  }
  return { is: "menu", user, payload: p };
}

/** A message from the DM's history, for one person. The one-time code, the app's own words and edits are nobody's message; a word that only looks like a code ("thanks") is theirs. */
export function readHistory(m: Raw, dm: string, person: { id: string; user: string }, k: Known): ChatMessage | null {
  const code = codeIn(m.text);
  return isOwnWords(m, k) && m.user === person.user && !(code && k.isCode?.(code)) ? messageOf(m, dm, k, person.id) : null;
}
