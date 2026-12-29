/** The app's Home tab in Slack: who answers there, and a way to it. Pure. */
export const OPEN_PAGE = "https://tomgrin10.github.io/paseo-slack/open/", HOME_OPEN = "paseo_home_open";
/** `agent`: only with one that can be opened. `over`: it was chosen and doesn't answer any more. */
export type Answers = { name: string; agent: string | null; over?: "archived" | "gone" } | null;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
/** What is after `#` stays in the browser: the page's own server never sees it. */
export const openLink = (server: string | null, agent: string | null): string | null => server && agent && ID.test(server) && ID.test(agent) ? `${OPEN_PAGE}#h/${server}/agent/${agent}` : null;
const words = (text: string) => ({ type: "section", text: { type: "plain_text", text, emoji: false } });

export function homeView(a: Answers, server: string | null): Record<string, unknown> {
  if (!a) return { type: "home", blocks: [words("No agent answers here yet. Choose one in Paseo.")] };
  // An agent's name is anybody's words: plain text, one line, as long as Slack takes.
  const name = a.name.replace(/\s+/g, " ").trim().slice(0, 150) || "An agent without a name", link = a.over ? null : openLink(server, a.agent);
  return { type: "home", blocks: [
    { type: "header", text: { type: "plain_text", text: name, emoji: false } },
    words(a.over ? `This agent${a.over === "archived" ? "'s chat is archived" : " isn't there any more"}. Choose another one in Paseo.` : a.agent ? "This agent answers your new messages here." : "It answers your new messages here."),
    ...(link ? [{ type: "actions", elements: [{ type: "button", action_id: HOME_OPEN, style: "primary", text: { type: "plain_text", text: "Open in Paseo", emoji: false }, url: link }] }] : []),
  ] };
}
