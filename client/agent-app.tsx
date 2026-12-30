import { Text, View } from "react-native";
import { SettingsCard } from "@getpaseo/plugin/client/ui";
import { Manifest } from "./create";
import { Button } from "./kit";
import { Lines, Link, open, row, Step, Warning } from "./parts";
import { Pad, Section, type P } from "./places";

/** An app from before becomes an agent in Slack's eyes. All of it happens at Slack, and nothing before the person does it there. */
export function MakeAgent({ kit, v, act }: P) {
  const { theme, compact, t } = kit, a = v.agent;
  if (!a) return null;
  if (a.said) return <Section kit={kit} title="Make it an agent"><SettingsCard testID="slack-agent-said"><Pad kit={kit}>
    <Text style={t.body}>You said that this app is an agent now. If Slack doesn't show it yet, reload Slack.</Text>
    <View style={row}><Button theme={theme} compact={compact} title="Show the steps again" {...act.on("slack-agent-not-done", { do: "agent-not-done" })} testID="slack-agent-not-done" /></View>
  </Pad></SettingsCard></Section>;
  if (a.is) return <Section kit={kit} title="Make it an agent"><SettingsCard testID="slack-agent-is"><Pad kit={kit}><Text style={t.body}>This app is an agent in Slack. If Slack doesn't show it yet, reload Slack.</Text></Pad></SettingsCard></Section>;
  const page = <View style={row}><Button theme={theme} compact={compact} icon="ExternalLink" title="Open the app's page" onPress={() => open(v.pages.app)} testID="slack-agent-page" /></View>;
  return <Section kit={kit} title="Make it an agent"><SettingsCard testID="slack-agent"><Pad kit={kit}>
    <Text style={t.body}>Slack then marks the app as an agent and lists it with your other agents. On a free Slack plan it may not show. Your chat with it stays, and so does who answers.</Text>
    <Warning kit={kit} testID="slack-agent-once" words={`Slack doesn't let you take this back.${v.relay ? " It changes for everybody in your team." : ""} It asks for one new permission, and a workspace admin may have to approve it. Until then the app works as it does now.`} />
    <Step kit={kit} n={1} first title="Change the app at Slack" state="now">
      {a.manifest
        ? <><Text style={t.meta}>On the app's page choose App Manifest in the list. Replace what is there with this, and save.</Text>{page}<Manifest kit={kit} text={a.manifest} hint="The app's new text" /></>
        : <><Lines kit={kit} lines={["On the app's page choose Agents in the list, and switch it on. If Slack wants a description, write what the app is for.", "Choose App Home in the list. Under Show Tabs, switch off Tasks Tab, if it is there: Paseo doesn't use it.", "So that Slack's Stop button works, choose Event Subscriptions in the list. Under Subscribe to bot events, add agent_session_stopped, and save."]} />{page}</>}
    </Step>
    <Step kit={kit} n={2} title="Install it again" hint={`Slack asks for this after the change.${v.relay ? "" : " If it shows a new bot token then, paste it in Paseo's Slack settings, under Something doesn't work."}`} state="now">
      <View style={row}><Link kit={kit} title="Open Install App" url={v.pages.install} /></View>
    </Step>
    <View style={row}>{v.relay ? <Button theme={theme} compact={compact} title="I did both" {...act.on("slack-agent-done", { do: "agent-done" })} testID="slack-agent-done" /> : <Button theme={theme} compact={compact} title="Look again" {...act.on("slack-agent-check", { do: "check" })} testID="slack-agent-check" />}
      {!v.relay && <Text style={[t.meta, { flexShrink: 1 }]}>This page says it once Slack has the new permission.</Text>}</View>
  </Pad></SettingsCard></Section>;
}
