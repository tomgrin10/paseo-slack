import type { Envelope } from "../slack-socket.ts";
import { fromBase64, sameText, sha256, slackSignature, text, type Request } from "../../shared/relay/protocol.ts";
import { rm } from "node:fs/promises";
import { readJson, writeFileAtomic } from "../files-atomic.ts";
import { compareTs, tsMs } from "../ts.ts";
import { EMOJI } from "./emoji.ts";

/**
 * Whether what the relay brought really came from Slack, from this computer's own person, now, and once (docs/relay.md).
 * The relay may be anybody's: nothing it says about a message counts, only Slack's signed bytes.
 */
export const SIGNED_MS = 24 * 60 * 60_000, AHEAD_MS = 5 * 60_000, HAPPENED_MS = 2 * SIGNED_MS, KEPT_MS = 3 * SIGNED_MS;
/** The menu and its pop-ups are for now: whoever brings a press later brings something the person has given up on. */
export const LIVE_MS = 5 * 60_000;
const LIVE = new Set(["message_action", "view_submission", "view_closed", "block_suggestion"]);
/** What only comes as something for now: the menu and its pop-ups, or Slack's Stop button. */
export type Live = "menu" | "stop";
/** Why it was thrown away. Never with a word of it. */
export type Why = "damaged" | "signature" | "time" | "kind" | "app" | "person" | "old" | "question";
export type Checked = { ok: true; envelope: Envelope; number: string; happened: number } | { ok: false; why: Why; /** A press that Slack signed for this person, under a question that isn't this computer's. */ press?: Envelope } | { ok: "again" };
export type Whose = { secret: string; /** Null: the owner's, before the first signed message said which app it is. */ app: string | null; team: string; /** Null while joining: anybody's message passes, only to compare its code. */ user: string | null; /** When the code was written that made it theirs: nothing from before counts, whatever this computer has forgotten since. */ since?: string | null };
type Raw = Record<string, any>;

const object = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
/**
 * What Slack's bytes are, from the bytes alone. The signature is the same for every kind, so a message with
 * `&payload={…}` in its words would be a press for whoever reads it as a form. An event is JSON and begins with `{`; a
 * press is one field and nothing else, and what is in it was written by Slack. `live`: the message menu and its pop-ups,
 * which only come as a question that Slack waits for, or the Stop button. Nothing else comes that way, and neither comes as a message.
 */
export function kindOf(body: string, live: Live | null = null): Envelope | null {
  if (body.startsWith("{")) {
    const p = JSON.parse(body) as unknown;
    return live !== "menu" && object(p) && p.type === "event_callback" && object(p.event) && (p.event.type === "agent_session_stopped") === (live === "stop") && typeof p.event_id === "string" ? { type: "events_api", payload: p } : null;
  }
  if (live === "stop" || !body.startsWith("payload=") || body.includes("&")) return null;
  const p = JSON.parse(new URLSearchParams(body).get("payload")!) as unknown;
  return object(p) && object(p.user) && (live ? LIVE.has(p.type) || p.type === "block_actions" && p.container?.type === "view" : p.type === "block_actions") ? { type: "interactive", payload: p } : null;
}

let names: Map<string, string> | null = null;
/** Slack's names for emoji, read from their list the first time one is looked for. */
const signOf = (name: string): string | undefined => (names ??= new Map(EMOJI.split("\n").flatMap(line => { const [code, ...all] = line.split(" "), sign = String.fromCodePoint(...code!.split("-").map(c => parseInt(c, 16))); return all.map(n => [n, sign] as const); }))).get(name);
/** One way to write each emoji: `:+1::skin-tone-2:` and the sign itself are the same. A name that isn't on the list is only itself. */
function emoji(s: string): string {
  let out = "", at = 0;
  for (const name = /:([a-z0-9_+'-]{1,80}):/g, all = s; ;) {
    const m = name.exec(all);
    if (!m) break;
    const sign = signOf(m[1]!) ?? (/^skin-tone-[2-6]$/.test(m[1]!) ? String.fromCodePoint(0x1f3f9 + Number(m[1]!.at(-1))) : undefined);
    // Its last colon may be the first one of the next name.
    if (sign === undefined) { name.lastIndex = m.index + m[0].length - 1; continue; }
    out += s.slice(at, m.index) + sign; at = m.index + m[0].length;
  }
  return (out + s.slice(at)).replace(/\ufe0f/g, "").replace(/\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\u200d\p{Extended_Pictographic})*/gu, e => e.replace(/\p{Emoji_Modifier}/gu, "") + (e.match(/\p{Emoji_Modifier}/gu) ?? []).join(""));
}
const entities = (s: string) => s.replace(/&(lt|gt|amp);/g, (_, e: string) => e === "lt" ? "<" : e === "gt" ? ">" : "&");
const lines = (s: string) => s.replace(/\r\n?/g, "\n").replace(/\s+/g, w => w.includes("\n") ? "\n" : " ").trim();
/** Words with markup: what is escaped stays apart from what isn't, and a link that shows its own address is that address, since Slack makes one of it. */
const marked = (s: string) => s.split(/(<[^<>\n]+>)/).map((part, n) => {
  if (n % 2 === 0) return part.replace(/&(?!(?:lt|gt|amp);)/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const [, to, label] = /^<((?:https?:\/\/|mailto:)[^|]+)(?:\|(.*))?>$/s.exec(part) ?? [], own = to && [to, to.replace(/^(?:http:\/\/|mailto:)/, "")];
  return own && (label === undefined || own.includes(label)) ? (label ?? to!).replace(/&(?!(?:lt|gt|amp);)/g, "&amp;") : part;
}).join("");
/** Slack adds these by itself. None changes what a person sees or presses. */
const SLACKS = new Set(["emoji", "verbatim", "dispatch_action_config"]);
/**
 * Every block with an id before it is sent: what a person types comes back under it, so it is compared like everything else, and
 * Slack only makes one up where there is none. The same blocks get the same ids, so a post that is tried again stays the same.
 */
export async function named<T>(blocks: T): Promise<T> {
  return Array.isArray(blocks) ? await Promise.all(blocks.map(async (b, n) => object(b) && !b.block_id ? { ...b, block_id: `p${n}-${(await sha256(JSON.stringify(b))).slice(0, 12)}` } : b)) as T : blocks;
}
export const namedView = async (v: Record<string, unknown>): Promise<Record<string, unknown>> => ({ ...v, blocks: await named(v.blocks) });
/**
 * What a person sees and can press in a message, as one text. Slack writes blocks back with defaults, emoji as
 * names and `&` as `&amp;`: exactly that is evened out, and every other field counts as it is. One that nobody here knows
 * makes it another question, and then a press doesn't count.
 */
export function shown(blocks: unknown): string {
  const even = (v: unknown, name = "", of: Raw = {}): unknown => {
    if (typeof v === "string") return name !== "text" ? entities(v) : of.type === "mrkdwn" ? lines(emoji(marked(v))) : of.type === "plain_text" ? lines(emoji(entities(v))) : entities(v);
    if (Array.isArray(v)) return v.map(x => even(x));
    // As pairs: a name like __proto__ is a name like any other.
    return object(v) ? Object.keys(v).filter(k => !SLACKS.has(k) && v[k] !== null && v[k] !== undefined && v[k] !== false).sort().map(k => [k, even(v[k], k, v)]) : v;
  };
  return JSON.stringify(Array.isArray(blocks) ? even(blocks) : []);
}

/** A pop-up as the person sees it, and what comes back with it unseen. */
export function shownView(v: unknown): string {
  const p: Raw = object(v) ? v : {};
  return JSON.stringify([p.type ?? "", p.callback_id ?? "", p.external_id ?? "", p.private_metadata ?? "", ...[p.title, p.submit, p.close].map(x => shown(object(x) ? [x] : [])), shown(p.blocks)]);
}

type File = { version: 1; seen: Record<string, number>; asked: Record<string, { hash: string; at: number }> };
const ASKED = 1000;

/** The numbers that came and the questions that were asked, kept over a restart. */
export class Seen {
  private readonly path: string; private readonly now: () => number;
  private file: File | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  constructor(path: string, now: () => number = Date.now) { this.path = path; this.now = now; }
  private async read(): Promise<File> { return this.file ??= await readJson<File>(this.path) ?? { version: 1, seen: {}, asked: {} }; }
  private change(fn: (f: File) => File): Promise<void> {
    const run = this.lock.then(async () => { const next = fn(await this.read()); await writeFileAtomic(this.path, JSON.stringify(next)); this.file = next; });
    this.lock = run.catch(() => undefined);
    return run;
  }
  async forget(): Promise<void> { await this.lock; await rm(this.path, { force: true }); this.file = null; }
  async has(number: string): Promise<boolean> { return number in (await this.read()).seen; }
  /** Dropped by age only, never by how many there are: pushing old ones out would let them in again. */
  add(number: string): Promise<void> { const now = this.now(); return this.change(f => ({ ...f, seen: { ...Object.fromEntries(Object.entries(f.seen).filter(([, at]) => now - at < KEPT_MS)), [number]: now } })); }
  async ask(ts: string, blocks: unknown): Promise<void> { return this.note(ts, await sha256(shown(blocks))); }
  /** A pop-up has no id yet when it is sent, so it is known by what is in it. */
  async askView(view: unknown): Promise<void> { const hash = await sha256(shownView(view)); return this.note(`v:${hash}`, hash); }
  async askedView(view: unknown): Promise<boolean> { return `v:${await sha256(shownView(view))}` in (await this.read()).asked; }
  private async note(ts: string, hash: string): Promise<void> {
    const at = this.now();
    await this.change(f => ({ ...f, asked: Object.fromEntries([...Object.entries(f.asked).filter(([k]) => k !== ts), [ts, { hash, at }] as const].slice(-ASKED)) }));
  }
  async asked(ts: string, blocks: unknown): Promise<boolean> { const q = (await this.read()).asked[ts]; return !!q && sameText(q.hash, await sha256(shown(blocks))); }
}

export async function check(r: Request, who: Whose, seen: Seen, now: number, live: Live | null = null): Promise<Checked> {
  const no = (why: Why): Checked => ({ ok: false, why });
  let body: ReturnType<typeof fromBase64>;
  try { body = fromBase64(r.body); } catch { return no("damaged"); }
  if (typeof r.timestamp !== "string" || typeof r.signature !== "string" || !/^\d{1,12}$/.test(r.timestamp)) return no("damaged");
  if (!sameText(await slackSignature(who.secret, r.timestamp, body), r.signature)) return no("signature");
  const signed = Number(r.timestamp) * 1000;
  if (now - signed > (live ? LIVE_MS : SIGNED_MS) || signed - now > AHEAD_MS) return no("time");
  let envelope: Envelope | null;
  try { envelope = kindOf(text(body), live); } catch { envelope = null; }
  if (!envelope) return no("kind");
  const p = envelope.payload!, e: Raw = p.event ?? {}, press = envelope.type === "interactive";
  if (typeof p.api_app_id !== "string" || who.app !== null && p.api_app_id !== who.app || (press ? p.user.team_id ?? p.team?.id : p.team_id) !== who.team) return no("app");
  if (typeof (press ? p.user.id : e.user) !== "string" || who.user !== null && (press ? p.user.id : e.user) !== who.user) return no("person");
  // Slack signs anew when it sends something again, up to a day later. So a stop counts from the press.
  const stop = live === "stop", at = String((press ? p.actions?.[0]?.action_ts : stop ? e.event_ts : e.ts) ?? "0");
  const happened = live === "menu" ? signed : tsMs(at);
  if (!(now - happened <= (stop ? LIVE_MS : HAPPENED_MS))) return no("old");
  if (who.since && (live === "menu" ? signed + 1000 <= tsMs(who.since) : compareTs(at, who.since) <= 0)) return no("old");
  const number = press ? `b:${await sha256(body)}` : `e:${p.event_id}`;
  if (await seen.has(number)) return { ok: "again" };
  if (stop) return { ok: true, envelope, number, happened };
  // A pop-up this computer didn't send: the relay can show one as the app, with other words over the same button.
  if (live) { if (p.type !== "message_action" && !await seen.askedView(p.view)) return no("question"); }
  else if (press) {
    const m: Raw = p.message ?? {};
    if (p.container?.type !== "message" || p.container.message_ts !== m.ts || m.attachments?.length || m.files?.length || !await seen.asked(String(m.ts), m.blocks)) return { ok: false, why: "question", press: envelope };
  }
  return { ok: true, envelope, number, happened };
}
