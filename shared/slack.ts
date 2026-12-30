import { SLACK_LIMITS, createAppUrl, ownedName } from "./slack-setup/index.mjs";

/** The Slack app's pure rules: ids, tokens, permissions, the manifest and links. No calls, no schemas. */
export const TEAM_ID = /^[TE][A-Z0-9]{6,20}$/;
export const MEMBER_ID = /^[UW][A-Z0-9]{6,20}$/;
export const APP_ID = /^A[A-Z0-9]{6,20}$/;
export const DM_ID = /^D[A-Z0-9]{6,20}$/;
export const APP_TOKEN_SHAPE = /^xapp-\d-[A-Za-z0-9-]{20,240}$/;
export const BOT_TOKEN_SHAPE = /^xoxb-[A-Za-z0-9-]{20,240}$/;
export const SLACK_APP_TOKEN = "SLACK_APP_TOKEN", SLACK_BOT_TOKEN = "SLACK_BOT_TOKEN";

/** chat:write (answers), im:history (the DMs sent to the app, and reading back after a gap), files:read (pictures and clips sent to it). */
export const BOT_SCOPES = ["chat:write", "im:history", "files:read"] as const;
/** The message menu's permission: asked for only when a plugin has a menu to put there. */
export const MENU_SCOPE = "commands";
/** With this and `agent_view` the app is an agent in Slack's eyes (docs/design.md). */
export const AGENT_SCOPE = "assistant:write";
/** Send to Paseo's own id for its entry in the message menu, so its pop-up works the same in this app. */
export const MENU_CALLBACK = "send_to_paseo";

export const PRODUCT = "Paseo";
/** What the app is called in Slack. */
export const appName = (name: string | null): string => ownedName(PRODUCT, name, SLACK_LIMITS.appName);
/** The manifest Slack makes the app from, or changes it to. It names nobody but the name the person gave. */
/** `address`: where Slack posts to, for an app behind a relay. Without it the app is connected from here. `agent`: an agent in Slack's eyes, which nobody can take back there. */
export function slackManifest(name: string | null, menu: boolean, address: string | null = null, agent = true) {
  const to = address ? { request_url: address } : {};
  return {
    display_information: { name: appName(name), description: "Write to Paseo from Slack." },
    features: {
      app_home: { home_tab_enabled: true, messages_tab_enabled: true, messages_tab_read_only_enabled: false, /* On by itself for an agent, and nothing here does what is asked there. */ ...(agent ? { agent_tasks_enabled: false } : {}) },
      ...(agent ? { agent_view: { agent_description: "Write to your Paseo agents, and get their answers in the thread." } } : {}),
      bot_user: { display_name: ownedName(PRODUCT, name, SLACK_LIMITS.botDisplayName), always_online: true },
      ...(menu ? { shortcuts: [{ name: "Send to Paseo", type: "message", callback_id: MENU_CALLBACK, description: "Send this message to a Paseo agent" }] } : {}),
    },
    oauth_config: { scopes: { bot: [...BOT_SCOPES, ...(menu ? [MENU_SCOPE] : []), ...(agent ? [AGENT_SCOPE] : [])] } },
    settings: { event_subscriptions: { ...to, /* The two for an agent are what Slack recommends. app_context_changed isn't here: it says what the person looks at. */ bot_events: ["message.im", ...(agent ? ["app_home_opened", "agent_session_stopped"] : [])] }, interactivity: { is_enabled: true, ...to }, org_deploy_enabled: false, socket_mode_enabled: !address, token_rotation_enabled: false },
  };
}
export const manifestText = (name: string | null, menu: boolean, address: string | null = null, agent = true): string => JSON.stringify(slackManifest(name, menu, address, agent), null, 2);
export const createLink = (name: string | null, menu: boolean, address: string | null = null, agent = true): string => createAppUrl(slackManifest(name, menu, address, agent));

/** The same app without the agent part, for a workspace where Slack refuses that. */
export function withoutAgent(manifest: string): { text: string; link: string } {
  const m = JSON.parse(manifest) as ReturnType<typeof slackManifest>, { agent_view: _view, app_home, ...features } = m.features as Record<string, any>, { agent_tasks_enabled: _tasks, ...home } = app_home;
  const plain = { ...m, features: { app_home: home, ...features }, oauth_config: { ...m.oauth_config, scopes: { bot: m.oauth_config.scopes.bot.filter(s => s !== AGENT_SCOPE) } }, settings: { ...m.settings, event_subscriptions: { ...m.settings.event_subscriptions, bot_events: ["message.im"] } } };
  return { text: JSON.stringify(plain, null, 2), link: createAppUrl(plain) };
}

/** The DM with the app, as a link that works in the browser and in Slack. */
export const dmUrl = (team: string | null | undefined, app: string | null | undefined): string | null =>
  team && app && TEAM_ID.test(team) && APP_ID.test(app) ? `https://slack.com/app_redirect?app=${app}&team=${team}` : null;
/** The same by the app's own account, while its id isn't known. Slack's page names only channels here, so the words beside it say where the app is too. */
export const botDmUrl = (team: string | null | undefined, bot: string | null | undefined): string | null =>
  team && bot && TEAM_ID.test(team) && MEMBER_ID.test(bot) ? `https://slack.com/app_redirect?channel=${bot}&team=${team}` : null;
