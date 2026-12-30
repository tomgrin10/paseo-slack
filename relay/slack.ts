import { fileHost, type Slack } from "./core.ts";

/** Slack's Web API, as little of it as the relay needs: `fetch` and nothing of a host's own. */
const API = "https://slack.com/api/", ANSWER_MS = 10_000, FILE_MS = 120_000;
class SlackRefused extends Error {
  readonly code: string; readonly status: number; readonly retryAfterS: number | null;
  constructor(status: number, code: string, retryAfterS: number | null = null) { super(code); this.name = "SlackRefused"; this.status = status; this.code = code; this.retryAfterS = retryAfterS; }
}
/** Its timer is gone as soon as the call is over: while one runs, the relay can't sleep. */
function within(ms: number): { signal: AbortSignal; over(): void } { const c = new AbortController(), timer = setTimeout(() => c.abort(), ms); return { signal: c.signal, over: () => clearTimeout(timer) }; }
type Answer = { ok?: boolean; error?: unknown; ts?: unknown; channel?: unknown; file?: unknown };
const word = (v: unknown): string | null => typeof v === "string" && v ? v : null;

export function slackWith(bot: string): Slack {
  const headers = { authorization: `Bearer ${bot}` };
  /** `form`: what only reads takes no JSON. */
  const call = async (method: string, body: Record<string, unknown>, form = false): Promise<Answer> => {
    let r: Response, a: Answer; const { signal, over } = within(ANSWER_MS);
    try {
      r = await fetch(API + method, { method: "POST", headers: { ...headers, "content-type": form ? "application/x-www-form-urlencoded" : "application/json; charset=utf-8" }, body: form ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body), redirect: "manual", signal });
      if (r.status !== 200) { await r.body?.cancel(); a = {}; } else a = await r.json() as Answer;
    } catch { throw new SlackRefused(0, "network"); } finally { over(); }
    if (r.status === 200 && a.ok) return a;
    const code = typeof a.error === "string" && /^[\w-]{1,80}$/.test(a.error) ? a.error : `http_${r.status}`;
    throw new SlackRefused(r.status, code, Number(r.headers.get("retry-after")) || null);
  };
  return {
    // No preview of a link: Slack would fetch it.
    post: async a => { const { ts, channel } = await call("chat.postMessage", { ...a, unfurl_links: false, unfurl_media: false }); if (typeof ts !== "string") throw new SlackRefused(200, "no_ts"); return { ts, ...(typeof channel === "string" ? { channel } : {}) }; },
    update: async a => { await call("chat.update", a); },
    open: async a => { await call("views.open", a); },
    view: async a => { await call("views.update", a); },
    info: async file => {
      let a: Answer;
      try { a = await call("files.info", { file }, true); } catch (error) {
        const code = error instanceof SlackRefused ? error.code : "";
        if (code === "not_visible" || code === "access_denied") return null;
        if (code === "file_deleted") throw new SlackRefused(200, "file_not_found");
        throw error;
      }
      const f = (a.file && typeof a.file === "object" ? a.file : {}) as Record<string, unknown>, id = word(f.id);
      return id ? { id, user: word(f.user), ims: Array.isArray(f.ims) ? f.ims.filter(i => typeof i === "string") : [], url: word(f.url_private_download) ?? word(f.url_private) } : null;
    },
    status: async a => { await call("agents.sessions.setStatus", a); },
    home: async a => { await call("views.publish", a); },
    file: async function* (url) {
      if (!fileHost(url)) throw new SlackRefused(200, "file_not_found");
      const { signal, over } = within(FILE_MS);
      try {
        const r = await fetch(url, { headers, redirect: "manual", signal });
        // Without the right to files Slack answers with its sign-in page.
        if (r.status !== 200 || !r.body || /^text\/html/i.test(r.headers.get("content-type") ?? "") && !/\.html?(?:$|\?)/i.test(url)) { await r.body?.cancel(); throw new SlackRefused(r.status, "file_not_available"); }
        const reader = r.body.getReader();
        try { for (;;) { const { done, value } = await reader.read(); if (done) return; yield value; } } finally { await reader.cancel().catch(() => undefined); }
      } finally { over(); }
    },
  };
}
