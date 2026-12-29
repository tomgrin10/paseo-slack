import type { Envelope } from "../slack-socket.ts";
import { fromBase64, sameText, sha256, slackSignature, text, type Request } from "../../shared/relay/protocol.ts";
import { rm } from "node:fs/promises";
import { readJson, writeFileAtomic } from "../files-atomic.ts";
import { tsMs } from "../ts.ts";

/**
 * Whether what the relay brought really came from Slack, from this computer's own person, now, and once (docs/relay.md).
 * The relay may be anybody's: nothing it says about a message counts, only Slack's signed bytes.
 */
export const SIGNED_MS = 24 * 60 * 60_000, AHEAD_MS = 5 * 60_000, HAPPENED_MS = 2 * SIGNED_MS, KEPT_MS = 3 * SIGNED_MS;
/** The menu and its pop-ups are for now: whoever brings a press later brings something the person has given up on. */
export const LIVE_MS = 5 * 60_000;
const LIVE = new Set(["message_action", "view_submission", "view_closed", "block_suggestion"]);
/** Why it was thrown away. Never with a word of it. */
export type Why = "damaged" | "signature" | "time" | "kind" | "app" | "person" | "old" | "question";
export type Checked = { ok: true; envelope: Envelope; number: string; happened: number } | { ok: false; why: Why } | { ok: "again" };
export type Whose = { secret: string; /** Null: the owner's, before the first signed message said which app it is. */ app: string | null; team: string; /** Null while joining: anybody's message passes, only to compare its code. */ user: string | null };
type Raw = Record<string, any>;

const object = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
/**
 * What Slack's bytes are, from the bytes alone. The signature is the same for every kind, so a message with
 * `&payload={…}` in its words would be a press for whoever reads it as a form. An event is JSON and begins with `{`; a
 * press is one field and nothing else, and what is in it was written by Slack. `live`: the message menu and its pop-ups,
 * which only come as a question that Slack waits for, and nothing else comes that way.
 */
export function kindOf(body: string, live = false): Envelope | null {
  if (body.startsWith("{")) {
    const p = JSON.parse(body) as unknown;
    return !live && object(p) && p.type === "event_callback" && object(p.event) && typeof p.event_id === "string" ? { type: "events_api", payload: p } : null;
  }
  if (!body.startsWith("payload=") || body.includes("&")) return null;
  const p = JSON.parse(new URLSearchParams(body).get("payload")!) as unknown;
  return object(p) && object(p.user) && (live ? LIVE.has(p.type) || p.type === "block_actions" && p.container?.type === "view" : p.type === "block_actions") ? { type: "interactive", payload: p } : null;
}

const emoji = /:[a-z0-9_+'-]+:(?::skin-tone-\d:)?|\p{Extended_Pictographic}(?:\p{Emoji_Modifier}|\ufe0f|\u200d\p{Extended_Pictographic})*/giu;
const plain = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(emoji, "\u25a1").replace(/[<>\s]+/g, " ").trim();
/**
 * What a person sees and can press in a message, as one text. Slack writes blocks back with ids of its own, emoji as names
 * and `&` as `&amp;`, so the words, the kinds and what a button carries are compared, in their order, and of an emoji only that there is one.
 */
export function shown(blocks: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown, name: string) => {
    if (typeof v === "string") { if (["type", "text", "value", "action_id", "url", "alt_text", "image_url", "style"].includes(name)) out.push(`${name}=${plain(v)}`); return; }
    if (Array.isArray(v)) { out.push(`[${v.length}`); for (const x of v) walk(x, name); return; }
    if (object(v)) for (const k of Object.keys(v).sort()) walk(v[k], k);
  };
  walk(Array.isArray(blocks) ? blocks : [], "blocks");
  return JSON.stringify(out);
}

/** A pop-up as the person sees it, and what comes back with it unseen. */
export function shownView(v: unknown): string {
  const p: Raw = object(v) ? v : {}, words = (x: unknown) => plain(object(x) ? String(x.text ?? "") : "");
  return JSON.stringify([p.type ?? "", p.callback_id ?? "", p.private_metadata ?? "", words(p.title), words(p.submit), words(p.close), shown(p.blocks)]);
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

export async function check(r: Request, who: Whose, seen: Seen, now: number, live = false): Promise<Checked> {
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
  const happened = live ? signed : press ? tsMs(String(p.actions?.[0]?.action_ts ?? "0")) : tsMs(String(e.ts ?? "0"));
  if (!(now - happened <= HAPPENED_MS)) return no("old");
  const number = press ? `b:${await sha256(body)}` : `e:${p.event_id}`;
  if (await seen.has(number)) return { ok: "again" };
  // A pop-up this computer didn't send: the relay can show one as the app, with other words over the same button.
  if (live) { if (p.type !== "message_action" && !await seen.askedView(p.view)) return no("question"); }
  else if (press) {
    const m: Raw = p.message ?? {};
    if (p.container?.type !== "message" || p.container.message_ts !== m.ts || m.attachments?.length || !await seen.asked(String(m.ts), m.blocks)) return no("question");
  }
  return { ok: true, envelope, number, happened };
}
