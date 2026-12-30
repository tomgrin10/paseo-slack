// An agent for the harness's Paseo (Agent Client Protocol over stdio): it repeats what it was asked, so real
// turns run without any model. Words in the prompt make it do more:
//   "please wait"    ends its turn only once the file ECHO_GO exists
//   "use the tool"   writes "From the tool" with slack_send, as Paseo gave it that tool
//   "ask me"         asks with slack_ask
//   "needs an OK"    asks Paseo for a permission first
//   "say nothing"    ends its turn without a word
// The file ECHO_SCRIPT holds, for whole messages, what it says and does instead: { "<words>": ["words", { "tool": name, "args"?: to call it really }, { "until": file that lets it go on }] }.
// While the file ECHO_FREE exists, a new session is in a mode that runs commands without asking.
// Each session's tool names go to the file ECHO_LOG.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const out = m => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
const servers = new Map(), stopped = new Set();
let n = 0;
/** The tools of the servers Paseo gave this session, asked over MCP's HTTP. */
async function mcp(server) {
  let session = null, id = 0;
  const post = async (method, params, answer = true) => {
    const res = await fetch(server.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...Object.fromEntries((server.headers ?? []).map(h => [h.name, h.value])), ...(session ? { "mcp-session-id": session } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", method, params, ...(answer ? { id: ++id } : {}) }) });
    session ??= res.headers.get("mcp-session-id");
    const text = await res.text();
    if (!answer) return null;
    const m = JSON.parse(text.startsWith("{") ? text : text.split("\n").filter(l => l.startsWith("data:")).at(-1).slice(5));
    if (m.error) throw new Error(m.error.message);
    return m.result;
  };
  await post("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "echo", version: "1" } });
  await post("notifications/initialized", {}, false);
  return { tools: async () => (await post("tools/list", {})).tools.map(t => t.name), call: (name, args) => post("tools/call", { name, arguments: args }) };
}
const tool = async (session, name, args) => { for (const s of servers.get(session) ?? []) { const m = await mcp(s); if ((await m.tools()).includes(name)) return m.call(name, args); } throw new Error(`no ${name}`); };
async function opened(session, list) {
  servers.set(session, (list ?? []).filter(s => s.url));
  const names = [];
  for (const s of servers.get(session)) try { names.push(...await (await mcp(s)).tools()); } catch (e) { names.push(`error: ${e.message}`); }
  appendFileSync(process.env.ECHO_LOG, JSON.stringify({ session, tools: names.filter(x => /slack|error/.test(x)) }) + "\n");
}
/** What it does for a message: found by its first line, or for one from Follow-up, which puts lines of its own first, by the last line that is one. */
const scripted = (all, text) => all[text.startsWith("Slack, from ") ? text.split("\n").map(l => l.replace(/^\[voice \d+:\d\d\] /, "")).findLast(l => all[l]) ?? "" : text.split("\n")[0]];
const waits = new Map();
const permission = sessionId => new Promise(ok => { const id = `ok-${++n}`; waits.set(id, ok); out({ id, method: "session/request_permission", params: { sessionId, toolCall: { toolCallId: id, title: "Touch the site", kind: "execute", status: "pending" }, options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }] } }); });
async function on(m) {
  const p = m.params ?? {};
  if (m.method === "initialize") return { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } }, authMethods: [] };
  if (m.method === "session/new") { const sessionId = `echo-${process.pid}-${++n}`; await opened(sessionId, p.mcpServers); return { sessionId, ...(existsSync(process.env.ECHO_FREE ?? "") ? { modes: { currentModeId: "full-access", availableModes: [{ id: "ask", name: "Ask" }, { id: "full-access", name: "Full Access" }] } } : {}) }; }
  if (m.method === "session/load") { await opened(p.sessionId, p.mcpServers); return {}; }
  if (m.method === "session/cancel") { stopped.add(p.sessionId); return null; }
  if (m.method !== "session/prompt") return {};
  const whole = p.prompt.map(b => b.text ?? "").join("\n").trim(), text = whole.split(/\n+\[From Slack/)[0].replace(/^From Slack:\n/, ""), say = t => out({ method: "session/update", params: { sessionId: p.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } } } });
  stopped.delete(p.sessionId);
  const steps = existsSync(process.env.ECHO_SCRIPT ?? "") ? scripted(JSON.parse(readFileSync(process.env.ECHO_SCRIPT, "utf8")), text) : null;
  for (const step of steps ?? []) {
    if (typeof step === "string") say(step);
    else if (step.until) while (!existsSync(step.until) && !stopped.has(p.sessionId)) await new Promise(r => setTimeout(r, 50));
    else { const toolCallId = `t-${++n}`, update = u => out({ method: "session/update", params: { sessionId: p.sessionId, update: { toolCallId, ...u } } }); update({ sessionUpdate: "tool_call", title: step.tool, kind: "other", status: "in_progress" }); if (step.args) await tool(p.sessionId, step.tool, step.args).catch(e => appendFileSync(process.env.ECHO_LOG, JSON.stringify({ tools: [], failed: e.message }) + "\n")); else await new Promise(r => setTimeout(r, 150)); update({ sessionUpdate: "tool_call_update", status: "completed" }); }
    await new Promise(r => setTimeout(r, 150));
  }
  if (steps) return { stopReason: "end_turn" };
  if (/please wait/.test(text)) while (!existsSync(process.env.ECHO_GO) && !stopped.has(p.sessionId)) await new Promise(r => setTimeout(r, 50));
  if (stopped.has(p.sessionId)) return { stopReason: "cancelled" };
  if (/needs an OK/.test(text)) await permission(p.sessionId);
  if (/say nothing/.test(text)) return { stopReason: "end_turn" };
  try {
    if (/use the tool/.test(text)) await tool(p.sessionId, "slack_send", { text: "From the tool" });
    if (/ask me/.test(text)) await tool(p.sessionId, "slack_ask", { question: "Which one?", options: [{ label: "Staging" }, { label: "Live" }] });
  } catch (e) { say(`The tool failed: ${e.message}. `); }
  say(`Echo: ${/^Live\n\n\(My answer/.test(text) ? "you chose Live" : text.split("\n").at(-1)}`);
  return { stopReason: "end_turn" };
}
createInterface({ input: process.stdin }).on("line", async line => {
  const m = JSON.parse(line);
  if (!m.method) { waits.get(m.id)?.(m.result); waits.delete(m.id); return; }
  try { const result = await on(m); if (m.id !== undefined) out({ id: m.id, result }); } catch (e) { if (m.id !== undefined) out({ id: m.id, error: { code: -32000, message: String(e.message) } }); }
});
