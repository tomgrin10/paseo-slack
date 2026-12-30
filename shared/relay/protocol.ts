/**
 * What the relay and a Paseo say to each other (docs/relay.md), and the few pieces of WebCrypto both need. The same code
 * runs in Node and on Cloudflare, so nothing here is Node's own.
 */
export const PROTOCOL = 1;
const { subtle } = globalThis.crypto;
type Key = Parameters<typeof subtle.sign>[1];
export type Jwk = { kty?: string; crv?: string; x?: string; y?: string; d?: string; ext?: boolean; key_ops?: string[] };
export type Bytes = Uint8Array<ArrayBuffer>;

export const utf8 = (s: string): Bytes => new TextEncoder().encode(s) as Bytes;
export const text = (b: Uint8Array): string => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const fromBase64 = (s: string): Bytes => Uint8Array.from(atob(s), c => c.charCodeAt(0)) as Bytes;
export const hex = (b: Uint8Array): string => [...b].map(x => x.toString(16).padStart(2, "0")).join("");
export const sha256 = async (b: Bytes | string): Promise<string> => hex(new Uint8Array(await subtle.digest("SHA-256", typeof b === "string" ? utf8(b) : b)));
export const random = (bytes: number): string => hex(globalThis.crypto.getRandomValues(new Uint8Array(bytes)));
/** The same time whatever differs. */
export function sameText(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  let d = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

/** Slack's signature of a request: `v0=` and the HMAC-SHA256 of `v0:<timestamp>:<body>`, as docs.slack.dev has it. */
export async function slackSignature(secret: string, timestamp: string, body: Bytes): Promise<string> {
  const key = await subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const head = utf8(`v0:${timestamp}:`), all = new Uint8Array(head.length + body.length);
  all.set(head); all.set(body, head.length);
  return `v0=${hex(new Uint8Array(await subtle.sign("HMAC", key, all)))}`;
}

/** The end of the way back's address: a random word, and a proof that somebody who knows the door made it, so a stranger's visit doesn't wake the relay. */
export async function backState(door: string, word = random(16)): Promise<string> {
  const key = await subtle.importKey("raw", utf8(door), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${word}.${hex(new Uint8Array(await subtle.sign("HMAC", key, utf8(`paseo-slack-back ${word}`))))}`;
}
export async function isBack(door: string, state: string): Promise<boolean> { const m = /^([0-9a-f]{32})\.[0-9a-f]{64}$/.exec(state); return !!m && sameText(await backState(door, m[1]), state); }

const SIGN = { name: "ECDSA", namedCurve: "P-256" }, SIGNED = { name: "ECDSA", hash: "SHA-256" }, BOX = { name: "ECDH", namedCurve: "P-256" };
/** Two pairs: one that proves who it is, one its messages are sealed for. The private halves never leave the computer. */
export type Keys = { sign: Jwk; box: Jwk };
export type PublicKeys = { sign: string; box: string };
const pair = async (alg: typeof SIGN, uses: ("sign" | "verify" | "deriveBits")[]): Promise<Jwk> => {
  const p = await subtle.generateKey(alg, true, uses) as { privateKey: Key };
  return await subtle.exportKey("jwk", p.privateKey) as Jwk;
};
export const makeKeys = async (): Promise<Keys> => ({ sign: await pair(SIGN, ["sign", "verify"]), box: await pair(BOX, ["deriveBits"]) });
/** A public key as one word: both coordinates. */
const word = (k: Jwk) => `${k.x}.${k.y}`;
const jwkOf = (w: string): Jwk => { const [x, y, more] = w.split("."); if (!x || !y || more !== undefined) throw new Error("not a key"); return { kty: "EC", crv: "P-256", x, y }; };
export const publicKeys = (k: Keys): PublicKeys => ({ sign: word(k.sign), box: word(k.box) });
/** A computer's id is made from its keys, so nobody can come with another's id. */
export const deviceId = async (k: PublicKeys): Promise<string> => (await sha256(`${k.sign}|${k.box}`)).slice(0, 32);

export async function sign(key: Jwk, words: string): Promise<string> {
  const k = await subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: key.x, y: key.y, d: key.d }, SIGN, false, ["sign"]);
  return toBase64(new Uint8Array(await subtle.sign(SIGNED, k, utf8(words))));
}
export async function verify(publicKey: string, words: string, signature: string): Promise<boolean> {
  try {
    const k = await subtle.importKey("jwk", jwkOf(publicKey), SIGN, false, ["verify"]);
    return await subtle.verify(SIGNED, k, fromBase64(signature), utf8(words));
  } catch { return false; }
}
/** What each side signs. `who` differs, so neither can send the other's own signature back to it. */
export const proof = (who: "computer" | "relay", o: { relayKey: string; device: string; relayNonce: string; deviceNonce: string }): string =>
  JSON.stringify(["paseo-slack-relay", PROTOCOL, who, o.relayKey, o.device, o.relayNonce, o.deviceNonce]);

export type Sealed = { from: string; iv: string; data: string };
const sealKey = async (own: Key, other: Key, from: string, to: string, use: "encrypt" | "decrypt") => {
  const shared = await subtle.deriveBits({ name: "ECDH", public: other } as Parameters<typeof subtle.deriveBits>[0], own, 256);
  const base = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: utf8(`paseo-slack-relay ${from} ${to}`) }, base, { name: "AES-GCM", length: 256 }, false, [use]);
};
/** Seals `plain` for one computer with a key made for this once. `about` (the computer and the number) has to be the same to open it. */
export async function seal(to: string, about: string, plain: string): Promise<Sealed> {
  const once = await subtle.generateKey(BOX, true, ["deriveBits"]) as { privateKey: Key; publicKey: Key };
  const from = word(await subtle.exportKey("jwk", once.publicKey) as Jwk), other = await subtle.importKey("jwk", jwkOf(to), BOX, false, []);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12)), key = await sealKey(once.privateKey, other, from, to, "encrypt");
  return { from, iv: toBase64(iv), data: toBase64(new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(about) }, key, utf8(plain)))) };
}
export async function unseal(box: Jwk, about: string, s: Sealed): Promise<string> {
  const own = await subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: box.x, y: box.y, d: box.d }, BOX, false, ["deriveBits"]);
  const key = await sealKey(own, await subtle.importKey("jwk", jwkOf(s.from), BOX, false, []), s.from, word(box), "decrypt");
  return text(new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: fromBase64(s.iv), additionalData: utf8(about) }, key, fromBase64(s.data))));
}
export const aboutItem = (device: string, n: number): string => `${device}:${n}`;
export const aboutLive = (device: string, id: string): string => `${device}:live:${id}`;

/** What Slack sent, as it came: the body in base64, because the signature is over its bytes. */
export type Request = { body: string; timestamp: string; signature: string };
export type Item = { t: "item"; n: number; sealed: Sealed };
export type Ask =
  | { do: "post"; key: string; text: string; mrkdwn?: false; thread?: string; blocks?: Record<string, unknown>[] }
  | { do: "update"; ts: string; text: string; blocks?: Record<string, unknown>[] }
  | { do: "file"; file: string }
  /** A pop-up, with the trigger that just came to this computer, and a change of one that this person has open. */
  | { do: "open"; trigger: string; view: Record<string, unknown> } | { do: "view"; id: string; view: Record<string, unknown>; hash?: string }
  /** The app's Home tab, of this computer's person: the relay knows who that is. */
  | { do: "home"; view: Record<string, unknown> }
  /** Whether the app works on something in a thread of this person's own chat. Slack shows it. */
  | { do: "status"; thread: string; status: Working }
  /** While joining: the account that sent the code, after the person said it is theirs. */
  | { do: "claim"; user: string }
  /** While joining with a link: a letter for the owner's computer. It is sealed, and refused while that one isn't there. */
  | { do: "tell"; box: Sealed }
  /** This computer isn't one of the team's any more. */
  | { do: "leave" }
  /** The owner's computer only. `app`: the key the app posts with. */
  | { do: "app"; bot: string }
  /** Somebody will come back from Slack with this `state`. The answer, when they were here already. */
  | { do: "expect"; state: string }
  /** The owner is known without a code: the app writes to that account first, and its chat is where that arrived. */
  | { do: "own"; user: string; text: string }
  /** The owner's: a letter for one computer, kept until it has it. */
  | { do: "note"; device: string; box: Sealed }
  /** The owner's: Slack said to their computer that this account is joining from there. The app tells that person. */
  | { do: "vouch"; device: string; user: string; text: string }
  /** The key was changed: only a line with this door joins from now on. */
  | { do: "door"; door: string }
  | { do: "people" } | { do: "approve"; device: string; user: string } | { do: "remove"; device: string };
export const WORKING = ["processing", "suspended", "active"] as const;
export type Working = typeof WORKING[number];
export type Refused = { code: string; status: number; retryAfterS: number | null };
export type FromPaseo =
  /** Said at once, before anything is proved: a computer that is already in keeps its place while many others knock. */
  | { t: "here"; device: string }
  | { t: "hello"; v: number; nonce: string; proof: string; device: string; join?: { door: string; keys: PublicKeys; name: string; /** Of the code. Without it: somebody has a link, and only the owner's computer can say who they are. */ half?: string } }
  | { t: "have"; n: number }
  | { t: "noted"; n: number }
  /** The answer to a live question, for Slack as it is. `failed`: there is none. */
  | { t: "said"; id: string; ack?: Record<string, unknown>; failed?: true }
  /** Room for more parts of a file. */
  | { t: "more"; id: number }
  | { t: "ask"; id: number; ask: Ask };
/** When something last came from Slack, for whoever sets the app up, and never what: Slack asking whether the address is there, a message that is no code, a code that nobody waits for. */
export type Heard = { asked?: number; message?: number; code?: number };
/** What Slack sent the browser back with: a code, worth nothing without the app's client secret, or why there is none. */
export type Back = { code?: string; error?: string };
export type FromRelay =
  /** `heard`: only until the owner has joined. A relay from before that doesn't say it. */
  | { t: "hello"; v: number; nonce: string; heard?: Heard }
  | { t: "ready"; proof: string; state: "joined" | "waiting"; owner: boolean }
  | Item
  | { t: "joined" }
  /** The message menu and its pop-ups: Slack waits for the answer, so it is asked once and kept nowhere. */
  | { t: "live"; id: string; sealed: Sealed }
  /** Slack's Stop button. Only for now, so it is kept nowhere and nobody waits for an answer. A Paseo from before that doesn't know it. */
  | { t: "stop"; id: string; sealed: Sealed }
  | { t: "part"; id: number; data: string }
  | ({ t: "back"; state: string } & Back)
  /** Letters between the owner's computer and one that joins with a link: the relay can read none. */
  | { t: "told"; device: string; box: Sealed; /** Of the place it asks from, to tell apart who asks how often. */ from?: string } | { t: "note"; n: number; box: Sealed }
  | { t: "answer"; id: number; value: unknown } | { t: "answer"; id: number; refused: Refused }
  | { t: "bye"; why: "replaced" | "removed" | "refused" | "old" | "busy" };

/** Said now and then while nothing else is: a frame of its own, which Cloudflare answers without waking the relay. */
export const PING = "ping", PONG = "pong";
/** A file comes in parts, and only so many before the computer says it has room for more. */
export const PARTS_AT_ONCE = 16, PARTS_MORE = 8;

/** The line for the team. It holds the signing secret: from person to person, never to the relay. */
export type TeamLine = { url: string; relayKey: string; door: string; app: string; team: string; secret: string; /** The workspace's name and its address, for links. */ name?: string; home?: string | null };
const LINE = "paseo-slack-team:";
export const writeLine = (l: TeamLine): string => LINE + toBase64(utf8(JSON.stringify([1, l.url, l.relayKey, l.door, l.app, l.team, l.secret, l.name ?? "", l.home ?? ""]))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** Null for anything else. Only wss, or this very computer for tests. */
export function readLine(pasted: string): TeamLine | null {
  const s = pasted.trim();
  if (!s.startsWith(LINE)) return null;
  try {
    const a = JSON.parse(text(fromBase64(s.slice(LINE.length).replace(/-/g, "+").replace(/_/g, "/")))) as unknown;
    if (!Array.isArray(a) || a[0] !== 1 || a.length < 7 || a.slice(1, 7).some(x => typeof x !== "string" || !x)) return null;
    const [, url, relayKey, door, app, team, secret] = a as [number, string, string, string, string, string, string], u = new URL(url);
    if (u.protocol !== "wss:" && !(u.protocol === "ws:" && u.hostname === "127.0.0.1")) return null;
    if (!/^A[A-Z0-9]{6,}$/.test(app) || !/^T[A-Z0-9]{6,}$/.test(team) || secret.length < 16) return null;
    jwkOf(relayKey);
    const [name, home] = a.slice(7, 9).map(x => typeof x === "string" ? x : "");
    return { url, relayKey, door, app, team, secret, name: name?.replace(/[\p{C}]/gu, "").trim().slice(0, 80) || team, home: home && home.length <= 200 && /^https:\/\/[\w-]+(?:\.enterprise)?\.slack\.com\/$/.test(home) ? home : null };
  } catch { return null; }
}
/** `K7M2QX4T`: the first half finds the computer, the second is known to nobody until the person sends it. */
export const CODE_HALF = 4;
/** Half a code has two digits and a letter at least, so nothing a person writes to an agent looks like one. */
export const isHalf = (s: unknown): s is string => typeof s === "string" && /^[2-9A-HJKMNP-Z]{4}$/.test(s) && s.replace(/\D/g, "").length >= 2 && /[A-Z]/.test(s);
/** Any one computer asks for so many files at once. */
export const FILES_AT_ONCE = 4;
