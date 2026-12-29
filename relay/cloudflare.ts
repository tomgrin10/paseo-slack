import { MAX_BODY, Relay, type Store, type Wire } from "./core.ts";
import { slackWith } from "./slack.ts";
import { isBack, PING, PONG, sameText, type Jwk } from "../shared/relay/protocol.ts";

/**
 * The relay on Cloudflare (docs/relay.md): a Worker at the door, and one Durable Object behind it that is the relay.
 * It may sleep with every computer still connected, so an idle relay costs nothing. Whatever it needs after waking up is in
 * its storage or on the connection itself. Only types and names of Cloudflare's own are in this file.
 */
type Socket = { send(data: string): void; close(code?: number, reason?: string): void; serializeAttachment(v: unknown): void; deserializeAttachment(): unknown };
type Storage = {
  get<T>(key: string): Promise<T | undefined>; put(entries: Record<string, unknown>): Promise<void>; delete(keys: string[]): Promise<number>; list<T>(o: { prefix: string }): Promise<Map<string, T>>;
  getAlarm(): Promise<number | null>; setAlarm(at: number): Promise<void>;
};
type State = { storage: Storage; acceptWebSocket(s: Socket): void; getWebSockets(): Socket[]; setWebSocketAutoResponse(p: unknown): void; blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> };
export type Env = {
  RELAY: { idFromName(name: string): unknown; get(id: unknown): { fetch(r: Request): Promise<Response> } };
  /** Set when it is put there. None of them is Slack's signing secret. */
  ADDRESS: string; DOOR: string; KEY: string; OWNER: string;
  /** Said to the owner's computer, and comes anew with every version. */
  VERSION?: string;
};
declare const WebSocketPair: new () => { 0: Socket; 1: Socket };
declare const WebSocketRequestResponsePair: new (ask: string, answer: string) => unknown;

/** Cloudflare takes this many keys in one call. Calls with no `await` between them are saved together or not at all. */
const KEYS = 128, MAX_FRAME = 1024 * 1024;
const parts = <T>(all: T[]): T[][] => Array.from({ length: Math.ceil(all.length / KEYS) }, (_, i) => all.slice(i * KEYS, (i + 1) * KEYS));
export const storeOn = (s: Storage): Store => ({
  get: key => s.get(key), list: prefix => s.list({ prefix }),
  write: async (put, gone = []) => { await Promise.all([...parts(Object.entries(put)).map(p => s.put(Object.fromEntries(p))), ...parts(gone).map(p => s.delete(p))]); },
});

/** After Allow. The same for everybody, with no script and nothing out of the address: whether it worked, Paseo says. */
const BACK = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Go back to Paseo</title><style>body{font:18px/1.5 system-ui,sans-serif;max-width:32em;margin:20vh auto;padding:0 1em;color-scheme:light dark}</style><h1>Go back to Paseo</h1><p>It goes on there. You can close this page.</p></html>`;
const BACK_HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-robots-tag": "noindex", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };
const nothing = () => new Response(null, { status: 404 });
/** Null when it is larger. A length that is said is not believed. */
export async function bodyOf(r: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  const got: Uint8Array[] = []; let size = 0;
  const reader = r.body?.getReader();
  if (reader) for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > MAX_BODY) { await reader.cancel(); return null; } got.push(value); }
  const all = new Uint8Array(size); let at = 0;
  for (const b of got) { all.set(b, at); at += b.length; }
  return all;
}

export class RelayObject {
  private readonly state: State; private readonly relay: Relay;
  private readonly on = new Map<Socket, ReturnType<Relay["connect"]>>();
  private alarmAt: number | null | undefined; private setting: Promise<void> = Promise.resolve();
  constructor(state: State, env: Env) {
    this.state = state;
    this.relay = new Relay({ store: storeOn(state.storage), slack: slackWith, address: env.ADDRESS, door: env.DOOR, key: JSON.parse(env.KEY) as Jwk, owner: env.OWNER, version: env.VERSION, wake: at => this.wake(at), log: line => console.log(line) });
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    // Awake again: whoever proved itself is still who it was. A connection in the middle of its hello starts over.
    for (const s of state.getWebSockets()) { const was = s.deserializeAttachment(); if (typeof was === "string") this.on.set(s, this.relay.connect(this.wire(s), was)); else s.close(1012); }
  }
  private wire(s: Socket): Wire { return { send: m => s.send(JSON.stringify(m)), close: () => s.close(1000), keep: device => s.serializeAttachment(device) }; }
  /** Only ever earlier; `alarm` says when to come back. */
  private wake(at: number): void {
    this.setting = this.setting.then(async () => { this.alarmAt ??= await this.state.storage.getAlarm(); if (this.alarmAt === null || at < this.alarmAt) { this.alarmAt = at; await this.state.storage.setAlarm(at); } }).catch(() => { this.alarmAt = undefined; });
  }
  async alarm(): Promise<void> { this.alarmAt = null; const next = await this.relay.tick(); if (next !== null) this.wake(next); await this.setting; }

  async fetch(r: Request): Promise<Response> {
    const [, what, word = ""] = new URL(r.url).pathname.split("/");
    if (what === "slack") {
      const body = await bodyOf(r);
      if (!body) return new Response(null, { status: 413 });
      const a = await this.relay.intake(word, { timestamp: r.headers.get("x-slack-request-timestamp"), signature: r.headers.get("x-slack-signature") }, body);
      await this.setting;
      return new Response(a.body, { status: a.status, headers: { "content-type": a.json ? "application/json" : "text/plain" } });
    }
    if (what === "back") {
      const q = new URL(r.url).searchParams;
      await this.relay.back(q.get("state") ?? "", { code: q.get("code") ?? undefined, error: q.get("error") ?? undefined }).catch(() => undefined);
      await this.setting;
      return new Response(BACK, { headers: BACK_HEADERS });
    }
    const heard = await this.relay.heard().catch(() => undefined), { 0: theirs, 1: ours } = new WebSocketPair();
    this.state.acceptWebSocket(ours);
    this.on.set(ours, this.relay.connect(this.wire(ours), undefined, r.headers.get("cf-connecting-ip") ?? undefined, heard));
    return new Response(null, { status: 101, webSocket: theirs } as ResponseInit);
  }
  async webSocketMessage(s: Socket, data: string | ArrayBuffer): Promise<void> {
    const c = this.on.get(s);
    let m: unknown;
    try { m = c && typeof data === "string" && data.length <= MAX_FRAME ? JSON.parse(data) : null; } catch { m = null; }
    if (!c || !m) { this.webSocketClose(s); return; }
    await c.receive(m);
    await this.setting;
  }
  webSocketClose(s: Socket): void { this.on.get(s)?.closed(); this.on.delete(s); try { s.close(1000); } catch { /* closed */ } }
  webSocketError(s: Socket): void { this.webSocketClose(s); }
}

/** The door: a wrong address or door ends here, and the relay sleeps on. Every no looks the same. */
export default {
  async fetch(r: Request, env: Env): Promise<Response> {
    const url = new URL(r.url), [, what, word = "", ...more] = url.pathname.split("/");
    // Slack sends the browser here after Allow. Whoever doesn't know the door can't make such an address.
    const back = url.pathname === "/back" && r.method === "GET" && await isBack(env.DOOR, url.searchParams.get("state") ?? "");
    const slack = what === "slack" && r.method === "POST" && sameText(word, env.ADDRESS);
    const paseo = what === "paseo" && r.method === "GET" && r.headers.get("upgrade")?.toLowerCase() === "websocket" && sameText(word, env.DOOR);
    if (more.length || !slack && !paseo && !back) return nothing();
    try { return await env.RELAY.get(env.RELAY.idFromName("relay")).fetch(r); } catch { return new Response(null, { status: 500 }); }
  },
};
