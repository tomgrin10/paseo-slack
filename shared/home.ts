/** The app's Home tab in Slack: who answers there, and a way to it. Pure. */
export const OPEN_PAGE = "https://tomgrin10.github.io/paseo-slack/open/", HOME_OPEN = "paseo_home_open";
/** `agent`: only with one that can be opened. `over`: it was chosen and doesn't answer any more. */
export type Answers = { name: string; agent: string | null; over?: "archived" | "gone" } | null;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
/** What is after `#` stays in the browser: the page's own server never sees it. */
export const openLink = (server: string | null, agent: string | null): string | null => server && agent && ID.test(server) && ID.test(agent) ? `${OPEN_PAGE}#h/${server}/agent/${agent}` : null;
/** This plugin's page in Paseo's Settings, the same way. */
export const settingsLink = (server: string | null): string | null => server && ID.test(server) ? `${OPEN_PAGE}#settings/hosts/${server}/plugins/slack/settings` : null;
export const openButton = (url: string) => ({ type: "actions", elements: [{ type: "button", action_id: HOME_OPEN, style: "primary", text: { type: "plain_text", text: "Open in Paseo", emoji: false }, url }] });
const words = (text: string) => ({ type: "section", text: { type: "plain_text", text, emoji: false } });

/** `admin`: who runs a team's app, "you" for the one whose Home it is. */
export function homeView(a: Answers, server: string | null, admin: { name: string } | "you" | null = null): Record<string, unknown> {
  const runs = admin ? [{ type: "context", elements: [{ type: "plain_text", text: admin === "you" ? "You're the admin of this app." : `${admin.name} is the admin of this app.`, emoji: false }] }] : [];
  if (!a) return { type: "home", blocks: [words("No agent answers here yet. Choose one in Paseo."), ...runs] };
  // An agent's name is anybody's words: plain text, one line, as long as Slack takes.
  const name = a.name.replace(/\s+/g, " ").trim().slice(0, 150) || "An agent without a name", link = a.over ? null : openLink(server, a.agent);
  return { type: "home", blocks: [
    { type: "header", text: { type: "plain_text", text: name, emoji: false } },
    words(a.over ? `This agent${a.over === "archived" ? "'s chat is archived" : " isn't there any more"}. Choose another one in Paseo.` : a.agent ? "This agent answers your new messages here." : "It answers your new messages here."),
    ...(link ? [openButton(link)] : []),
    ...runs,
  ] };
}
