import { createHash } from "node:crypto";
import { backoffMs, settled } from "./backoff.ts";
import { redactAll, SlackError, type SlackApi } from "./slack-api.ts";

/**
 * The one Socket Mode connection of this plugin. The app-level token opens a WebSocket (`apps.connections.open`, then the
 * URL it returns) and Slack sends each event in an envelope that must be acked. Taken from Follow-up's line, with the
 * journal moved out (server/inbox.ts) and one thing added:
 *
 * - **`may`** is asked before every connect and again before every ack (server/line-owner). Not allowed: the socket closes,
 *   nothing is acked, and it waits until `again`.
 *
 * States: `off` (no token), `held` (another plugin has the app), `connected` once Slack says hello, `backoff` after a
 * failure (1 s doubling to 60 s, or Slack's Retry-After), `unauthorized` when Slack refuses the token. The token is read
 * for each connection and never kept; the socket URL carries a ticket, so it is cut out of errors too.
 */
export type SocketLike = {
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: "open" | "message" | "close" | "error", listener: (event: { data?: unknown; code?: number }) => void): void;
};
export type Envelope = { envelope_id?: string; type: string; payload?: Record<string, any>; accepts_response_payload?: boolean };
export type Transport = { state: "off" | "held" | "connected" | "backoff" | "unauthorized"; failures: number; lastError: string | null; reason: string | null; since: number | null; connections: number };

export type SocketOptions = {
  token: () => Promise<string | null>;
  api: (token: string) => SlackApi;
  may: () => Promise<{ may: boolean; again: number | null }>;
  /** Saved once it returns: only then the envelope is acked, with what it returns as Slack's response. A throw: no ack. */
  onEnvelope: (envelope: Envelope) => Promise<Record<string, unknown> | void>;
  onHello?: (hello: { app: string | null; connections: number }) => void;
  onClosed?: () => void;
  open?: (url: string) => SocketLike;
  backoff?: { min: number; max: number };
  helloMs?: number;
  log?: (line: string) => void;
  now?: () => number;
};

export const HELLO_MS = 15_000;
/** Slack refreshes a connection about hourly and says when. One that outlives that by this much is dead without a word. */
const OVERDUE_MS = 120_000;
/** A short, one-way id for a token. */
export const tokenKey = (token: string) => createHash("sha256").update(token).digest("hex").slice(0, 16);

const OFF: Transport = { state: "off", failures: 0, lastError: null, reason: null, since: null, connections: 0 };

/** A button under one of the app's messages, not one inside a pop-up. */
const isPress = (e: Envelope) => { const p = e.payload as { type?: string; container?: { type?: string } } | undefined; return e.type === "interactive" && p?.type === "block_actions" && p.container?.type === "message"; };

export class SlackSocket {
  private readonly o: SocketOptions;
  private readonly now: () => number;
  private readonly backoff: { min: number; max: number };
  private status_: Transport = { ...OFF };
  private running = false;
  private loop: Promise<void> | null = null;
  private abort: AbortController | null = null;
  private current: SocketLike | null = null;
  private wakeUp: (() => void) | null = null;
  private woken = false;
  private taking: Promise<void> = Promise.resolve();
  private pressing: Promise<void> = Promise.resolve();
  constructor(o: SocketOptions) { this.o = o; this.now = o.now ?? Date.now; this.backoff = o.backoff ?? { min: 1_000, max: 60_000 }; }

  status(): Transport { return { ...this.status_ }; }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run().catch(error => { this.o.log?.(`the connection stopped: ${String((error as Error)?.message ?? error)}`); });
  }

  /** Read the token and ask `may` again now. An open socket closes and opens again. */
  wake(): void {
    this.woken = true;
    this.abort?.abort();
    try { this.current?.close(1000); } catch { /* closed */ }
    this.wakeUp?.();
  }

  /** Once this returns, the socket is closed and nothing opens another. */
  async stop(): Promise<void> {
    this.running = false;
    this.wake();
    await this.loop;
    this.loop = null;
    await settled([this.taking, this.pressing]);
  }

  private async run(): Promise<void> {
    while (this.running) {
      this.woken = false;
      let token: string | null, may: { may: boolean; again: number | null };
      try { token = await this.o.token(); may = token ? await this.o.may() : { may: false, again: null }; } catch (error) {
        // Whose app it is couldn't be read: nobody connects on a guess.
        this.fail(String((error as Error)?.message ?? error), "record");
        await this.idle(backoffMs(this.status_.failures, this.backoff));
        continue;
      }
      if (this.woken) continue;
      if (!token) { this.status_ = { ...OFF }; await this.idle(); continue; }
      if (!may.may) { this.status_ = { ...OFF, state: "held" }; await this.idle(may.again === null ? undefined : Math.max(20, may.again - this.now() + 20)); continue; }
      if (this.status_.state === "off" || this.status_.state === "held") this.status_ = { ...OFF, state: "backoff" };
      this.abort = new AbortController();
      let url: string | null = null, failure: SlackError | null = null, reason: string | null = null;
      try { url = await this.o.api(token).connectionsOpen(this.abort.signal); } catch (error) {
        if (!this.running) break;
        if (this.abort.signal.aborted) continue;
        failure = error instanceof SlackError ? error : new SlackError(0, String((error as Error)?.message ?? error));
        reason = failure.status === 0 ? "network" : failure.status >= 500 ? "server_error" : failure.code;
      } finally { this.abort = null; }
      if (this.woken) continue;
      if (url) {
        const ended = await this.session(url, may.again);
        if (ended.hello) this.o.onClosed?.();
        if (!this.running) break;
        if (this.woken || (ended.refresh && ended.hello)) continue;
        failure = new SlackError(0, ended.hello ? "The Slack connection closed." : "Slack didn't open the connection.");
        reason = ended.hello ? "closed" : "no_hello";
      }
      if (!failure) continue;
      const said = redactAll(failure.message, [token, url]);
      this.fail(said, reason);
      if (failure.unauthorized) { this.status_.state = "unauthorized"; this.o.log?.(`${said}; stopped until the token changes`); await this.idle(); continue; }
      const wait = Math.max(backoffMs(this.status_.failures, this.backoff), (failure.retryAfterS ?? 0) * 1000);
      this.o.log?.(`${said}; again in ${Math.round(wait / 1000)} s`);
      await this.idle(wait);
    }
    this.status_ = { ...OFF };
  }

  private fail(lastError: string, reason: string | null): void {
    this.status_ = { state: "backoff", failures: this.status_.failures + 1, lastError, reason, since: null, connections: 0 };
  }

  /** `until`: allowed only until then unless it is asked again (a move being tried). */
  private session(url: string, until: number | null): Promise<{ hello: boolean; refresh: boolean }> {
    return new Promise(resolve => {
      let hello = false, refresh = false, settled = false, socket: SocketLike;
      let timer: ReturnType<typeof setTimeout> | undefined, ends: ReturnType<typeof setTimeout> | undefined;
      try { socket = (this.o.open ?? (u => new WebSocket(u) as unknown as SocketLike))(url); } catch { resolve({ hello, refresh }); return; }
      this.current = socket;
      const done = () => {
        if (settled) return;
        settled = true; clearTimeout(timer); clearTimeout(ends);
        if (this.current === socket) this.current = null;
        resolve({ hello, refresh });
      };
      const close = () => { try { socket.close(1000); } catch { /* closed */ } done(); };
      this.wakeUp = close;
      timer = setTimeout(close, this.o.helloMs ?? HELLO_MS);
      if (until !== null) ends = setTimeout(() => { void this.o.may().then(m => { if (!m.may) close(); }, close); }, Math.max(0, until - this.now()));
      socket.addEventListener("message", event => {
        if (settled) return;
        let m: Envelope & { connection_info?: { app_id?: string }; num_connections?: number; debug_info?: { approximate_connection_time?: number } };
        try { m = JSON.parse(String(event.data)); } catch { return; }
        if (m.type === "hello") {
          hello = true; clearTimeout(timer);
          const lasts = Number(m.debug_info?.approximate_connection_time) || 0;
          if (lasts > 0) { timer = setTimeout(() => { refresh = true; close(); }, lasts * 1000 + OVERDUE_MS); (timer as { unref?: () => void }).unref?.(); }
          const connections = Math.max(1, Number(m.num_connections) || 1);
          this.status_ = { state: "connected", failures: 0, lastError: null, reason: null, since: this.now(), connections };
          this.o.onHello?.({ app: typeof m.connection_info?.app_id === "string" ? m.connection_info.app_id : null, connections });
          return;
        }
        if (m.type === "disconnect") { if ((m as { reason?: string }).reason === "warning") return; refresh = true; close(); return; }
        if (!m.envelope_id) return;
        // One after the other, in the order they came. The first of two presses counts, so presses keep their order too, but
        // don't wait behind messages. A menu or a pop-up is somebody waiting for an answer: at once.
        if (m.type === "events_api") this.taking = this.taking.then(() => this.receive(m, socket, close));
        else if (isPress(m)) this.pressing = this.pressing.then(() => this.receive(m, socket, close));
        else void this.receive(m, socket, close);
      });
      socket.addEventListener("close", done);
      socket.addEventListener("error", close);
    });
  }

  private async receive(envelope: Envelope, socket: SocketLike, close: () => void): Promise<void> {
    try {
      if (!(await this.o.may()).may) { close(); return; }
      const payload = await this.o.onEnvelope(envelope);
      socket.send(JSON.stringify({ envelope_id: envelope.envelope_id, ...(payload ? { payload } : {}) }));
    } catch (error) { this.o.log?.(`an event wasn't taken: ${String((error as Error)?.message ?? error).slice(0, 200)}`); }
  }

  private idle(ms?: number): Promise<void> {
    if (!this.running || this.woken) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); if (this.wakeUp === done) this.wakeUp = null; resolve(); };
      const timer = ms === undefined ? undefined : setTimeout(done, Math.min(ms, 2 ** 31 - 1));
      this.wakeUp = done;
    });
  }
}
