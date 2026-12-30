import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { SetupView } from "../shared/setup.ts";
import { appName } from "../shared/slack.ts";
import { Agents } from "./agents";
import { Manifest } from "./create";
import { Button } from "./kit";
import { Card, Link, row, Step, Warning } from "./parts";
import type { P } from "./places";
import type { Page } from "./settings";

const NOBODY = "", AGENT = "agent", PICK = "pick";
/** Who gets the messages, and the message menu. */
export function Who(p: P) {
  const { kit, v, act } = p, { compact } = kit, [picking, setPicking] = useState(p.at === "pick"), getsChat = v.offers.filter(o => o.chat), getsMenu = v.offers.filter(o => o.menu);
  /** Whoever is chosen stays in the list, also while that plugin isn't running. */
  const options = (list: { plugin: string; label: string }[], chosen: SetupView["menu"], more: { label: string; value: string }[] = []) => [
    ...list.map(o => ({ label: o.label, value: o.plugin })), ...(chosen && !list.some(o => o.plugin === chosen.plugin) ? [{ label: `${chosen.label} (not running)`, value: chosen.plugin }] : []), ...more, { label: "Nobody", value: NOBODY }];
  const agent = v.chat?.agent ? v.chat : null, plugin = v.chat?.plugin ? { ...v.chat, plugin: v.chat.plugin } : null;
  const whoGets = options(getsChat, plugin, [...(agent ? [{ label: agent.there ? agent.label : `${agent.label} (archived)`, value: AGENT }] : []), { label: agent ? "Another agent" : "An agent", value: PICK }]);
  const choose = (to: string) => { setPicking(to === PICK); if (to !== PICK && to !== AGENT) act.run({ do: "chat", plugin: to || null }); };
  return <>
    <SettingsSection title="Who answers"><View style={{ gap: 12 }}>
      <SettingsCard testID="slack-who"><Stack on={compact} value={picking ? "" : v.chat?.label ?? ""}><SettingsSelect testID="slack-chat" label="Your messages go to" hint={v.chat ? "It answers in the same thread. If you change this, a thread stays with whoever is in it." : "Whoever you pick answers in the same thread. What you write is kept until then."} value={picking ? PICK : agent ? AGENT : plugin?.plugin ?? NOBODY} options={whoGets} disabled={act.doing !== null} onValueChange={choose} /></Stack></SettingsCard>
      {!!v.relay && !v.relay.owner && v.chat?.free && !picking && <Warning kit={kit} testID="slack-asks-nothing" words={`${v.chat.label} runs commands without asking you first. On a shared app, pick a mode for it that asks: the admin of this app could write to it in your name.`} />}
      {v.answersCount !== null && !picking && <SettingsCard><SettingsSwitch testID="slack-answers-count" label="My answers in Slack count"
        hint={v.answersCount ? "A button or a yes in Slack decides, as in Paseo. The admin of this app could also answer in your name while this is on." : "Now a decision or a merge waits until you press it in Paseo. If you switch this on, the admin of this app could also answer in your name."}
        value={v.answersCount} disabled={act.doing !== null} onValueChange={yes => act.run({ do: "answers-count", yes })} /></SettingsCard>}
      {picking && <Agents kit={kit} now={agent?.agent ?? null} busy={act.doing !== null} onPick={id => { act.run({ do: "chat", plugin: null, agent: id }); setPicking(false); }} onClose={() => setPicking(false)} />}
      {(getsMenu.length > 0 || v.menu) && <SettingsCard><Stack on={compact} value={v.menu?.label ?? ""}><SettingsSelect testID="slack-menu" label="The message menu goes to" hint="Send to Paseo, under a message's three dots in Slack. Only you can use it." value={v.menu?.plugin ?? NOBODY} options={options(getsMenu, v.menu)} disabled={act.doing !== null} onValueChange={plugin => act.run({ do: "menu", plugin: plugin || null })} /></Stack></SettingsCard>}
    </View></SettingsSection>
    {v.menuNeeds && <MenuNeeds {...p} />}
  </>;
}
/** On a phone Paseo puts a select under its words only when both don't fit in one line. With a short value they just fit, in a column of words. A narrower row never has room for both. */
const Stack = ({ on, value, children }: { on: boolean; value: string; children: ReactNode }) => <View style={on && value.length < 24 ? { width: value.length < 10 ? 250 : 300, maxWidth: "100%" } : undefined}>{children}</View>;

/** The message menu needs one more permission than the app has. Nothing changes until it is there. */
function MenuNeeds({ kit, v, act }: Page) {
  const { theme, compact, t } = kit;
  return <SettingsSection title="One more permission for the message menu"><Card kit={kit} testID="slack-menu-needs">
    <Text style={t.body}>Your app keeps working as it is until this is done. A workspace admin may have to approve it.</Text>
    <Step kit={kit} n={1} first title="Give the app its new text" hint="Open the app's page in Slack, choose App Manifest in the list, replace what is there with this, and save." state="now">
      <View style={row}><Link kit={kit} title="Open the app's page" url={v.pages.app} testID="slack-app-page" /></View>
      <Manifest kit={kit} text={v.manifest} hint={`The app's new text. It names the app ${appName(v.name)}.`} />
    </Step>
    <Step kit={kit} n={2} title="Install it again" hint="Slack asks for this when you save. If it shows a new bot token then, paste it in Paseo's Slack settings, under Something doesn't work." state="now">
      <View style={row}><Link kit={kit} title="Open Install App" url={v.pages.install} /></View>
    </Step>
    <View style={row}><Button theme={theme} compact={compact} title="Look again" {...act.on("slack-check", { do: "check" })} testID="slack-check" /><Text style={[t.meta, { flexShrink: 1 }]}>This goes away by itself once Slack says the permission is there.</Text></View>
  </Card></SettingsSection>;
}
