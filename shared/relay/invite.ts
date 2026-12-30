import { fromBase64, hex, sameText, seal, sha256, sign, text, toBase64, unseal, utf8, verify, type Jwk, type PublicKeys, type Sealed } from "./protocol.ts";

/**
 * Inviting somebody with a link (docs/relay.md, "A link instead of the line"). What the two Paseos say to each other goes
 * through the relay as letters: sealed for the one, signed by the other. The relay carries them and can read none.
 */
const { subtle } = globalThis.crypto, LABEL = "paseo-slack-invite-1";
export const JOIN_PAGE = "https://tomgrin10.github.io/paseo-slack/join/";
/** `word`: whoever has it may ask to join, and nothing more. The relay never sees it. `door`: what the relay itself wants to hear. */
export type Invite = { url: string; relayKey: string; door: string; owner: PublicKeys; app: string; team: string; name: string; /** Who says they run it. Only the link's word. Empty: it is from before every link had a name. */ from: string; word: string };
const APP = /^A[A-Z0-9]{6,20}$/, TEAM = /^T[A-Z0-9]{6,20}$/, KEY = /^[\w-]{40,50}\.[\w-]{40,50}$/, HEX = /^[0-9a-f]{32}$/;
/** A name from somewhere else: one short line, without signs nobody sees and without markup. */
export const plain = (n: unknown, most = 60): string => String(n ?? "").replace(/\s+/g, " ").replace(/[\p{C}<>&*_~`@"]/gu, "").replace(/ +/g, " ").trim().slice(0, most);
/** What somebody else chose, where the app says it in Slack: short, for quotes, and without anything that Slack would make a link of. */
export const tame = (n: unknown, most = 30): string => {
  const all = [...plain(String(n ?? "").normalize("NFKC"), 200).replace(/[“”„‟«»]/g, "").split(" ").filter(w => !/:\/\/|^www\.|[\p{L}\p{N}][.。．｡][\p{L}\p{N}]/iu.test(w)).join(" ")];
  return all.length > most ? `${all.slice(0, most - 1).join("").trim()}…` : all.join("");
};
/** Somebody's name as it stands in a link. Empty for none, and for the word that stood there when nobody was asked. */
export const nameOf = (n: unknown): string => { const name = plain(n); return name === "Somebody" ? "" : name; };
export const writeInvite = (i: Invite): string => `${JOIN_PAGE}#${toBase64(utf8(JSON.stringify([1, i.url, i.relayKey, i.door, i.owner.sign, i.owner.box, i.app, i.team, i.name, i.from, i.word]))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
/** The link, or only what is after its `#`. Null for anything else. */
export function readInvite(pasted: string): Invite | null {
  const s = pasted.trim(), at = s.indexOf("#"), data = at < 0 ? s : s.startsWith(JOIN_PAGE) ? s.slice(at + 1) : "";
  if (!/^[\w-]{200,3000}$/.test(data)) return null;
  try {
    const a = JSON.parse(text(fromBase64(data.replace(/-/g, "+").replace(/_/g, "/")))) as unknown;
    if (!Array.isArray(a) || a[0] !== 1 || a.length < 11 || a.slice(1, 11).some(x => typeof x !== "string")) return null;
    const [, url, relayKey, door, ownerSign, ownerBox, app, team, name, from, word] = a as [number, ...string[]] as string[], u = new URL(url!);
    if (u.protocol !== "wss:" && !(u.protocol === "ws:" && u.hostname === "127.0.0.1")) return null;
    if (![relayKey, ownerSign, ownerBox].every(k => KEY.test(k!)) || !/^[\w-]{16,64}$/.test(door!) || !HEX.test(word!) || !APP.test(app!) || !TEAM.test(team!)) return null;
    return { url: url!, relayKey: relayKey!, door: door!, owner: { sign: ownerSign!, box: ownerBox! }, app: app!, team: team!, name: plain(name, 80) || team!, from: nameOf(from), word: word! };
  } catch { return null; }
}

export type ToOwner =
  /** `hash`: of the random part `a`, which is only shown once the owner's part is there. `proof`: made with the link's word. */
  | { t: "ask"; id: string; keys: PublicKeys; name: string; hash: string; r: string; proof: string }
  | { t: "open"; id: string; a: string }
  /** The way to Slack is over: a new one, for the same request. */
  | { t: "again"; id: string };
export type ToJoiner =
  | { t: "answer"; id: string; b: string }
  /** The way to Slack. `by`: Slack's signed answer about who the owner is, when there is one. */
  | { t: "go"; id: string; state: string; until: number; client: string; by?: string }
  /** What Slack signed about the one who pressed Allow. */
  | { t: "signed"; id: string; token: string }
  | { t: "no"; id: string; why: string }
  /** Let in, or the key was changed. `n` only goes up. */
  | { t: "in"; n: number; app: string; team: string; user: string; secret: string };
export type Side = "joiner" | "owner";
type Envelope = { /** Who writes. */ side: Side; relayKey: string; /** The joining computer, whoever writes. */ device: string };
const about = (e: Envelope) => `${LABEL}:${e.side}:${e.relayKey}:${e.device}`;
export async function writeLetter(e: Envelope, own: Jwk, to: string, words: ToOwner | ToJoiner): Promise<Sealed> {
  const body = JSON.stringify(words);
  return seal(to, about(e), JSON.stringify([body, await sign(own, JSON.stringify([LABEL, e.side, e.relayKey, e.device, to, body]))]));
}
/** `from`: the key that must have signed it; for a first letter it says itself which one. Null: not a letter from there. */
export async function readLetter<T extends ToOwner | ToJoiner>(e: Envelope, box: Jwk, letter: Sealed, from: (words: T) => string | null): Promise<T | null> {
  try {
    const [body, signature] = JSON.parse(await unseal(box, about(e), letter)) as [string, string], words = JSON.parse(body) as T, key = from(words);
    return key && await verify(key, JSON.stringify([LABEL, e.side, e.relayKey, e.device, `${box.x}.${box.y}`, body]), signature) ? words : null;
  } catch { return null; }
}

type Asked = { id: string; keys: PublicKeys; name: string; hash: string; r: string };
/** Only somebody with the link can make it, and it fits these keys only. */
export async function proofOf(word: string, relayKey: string, a: Asked): Promise<string> {
  const key = await subtle.importKey("raw", utf8(word), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await subtle.sign("HMAC", key, utf8(JSON.stringify([LABEL, "ask", relayKey, a.id, a.keys.sign, a.keys.box, a.name, a.hash, a.r])))));
}
export const isAsked = async (word: string, relayKey: string, a: Asked & { proof: string }): Promise<boolean> => sameText(await proofOf(word, relayKey, a), a.proof);
export type Team = { app: string; team: string; relayKey: string; owner: PublicKeys };
const of = (t: Team) => [t.app, t.team, t.relayKey, t.owner.sign, t.owner.box];
/** The number in Slack's signed answer. `r` is known to the two computers only, so nobody else can make a way to Slack that fits. */
export const numberOf = (t: Team, joiner: PublicKeys, r: string): Promise<string> => sha256(JSON.stringify([LABEL, "number", ...of(t), joiner.sign, joiner.box, r]));
/** The same for the owner: Slack signs whose these keys are. */
export const ownerNumber = (t: Team): Promise<string> => sha256(JSON.stringify([LABEL, "owner", ...of(t)]));
const LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
/** What the two people compare. Neither side can try out numbers until it fits: `a` was fixed before `b` was known. */
export async function codeOf(t: Team, joiner: PublicKeys, a: string, b: string): Promise<string> {
  const h = await sha256(JSON.stringify([LABEL, "code", ...of(t), joiner.sign, joiner.box, a, b]));
  const s = Array.from({ length: 8 }, (_, i) => LETTERS[parseInt(h.slice(i * 8, i * 8 + 8), 16) % LETTERS.length]).join("");
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
