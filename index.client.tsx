import type { PluginClientContext } from "@getpaseo/plugin/client";
import { contributeChat } from "./client/chat";
import { SettingsScreen } from "./client/settings";

export default function contribute(client: PluginClientContext) {
  const remove = client.addSettingsScreen({ id: "settings", title: "Slack", icon: "Slack", Component: SettingsScreen }), chat = contributeChat(client);
  return () => { void remove(); chat(); };
}
