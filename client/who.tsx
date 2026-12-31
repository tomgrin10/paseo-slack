import { useState, type ReactNode } from "react";
import { View } from "react-native";
import { SettingsCard, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Agents } from "./agents";
import { Warning } from "./parts";
import { Section, type P } from "./places";

const NOBODY = "", AGENT = "agent", PICK = "pick";
/** Who gets the messages. */
export function Who(p: P) {
  const { kit, v, act } = p, { compact } = kit, [picking, setPicking] = useState(p.at === "pick");
  const agent = v.chat?.agent ? v.chat : null, plugin = v.chat?.plugin ? { ...v.chat, plugin: v.chat.plugin } : null;
  /** Whoever is chosen stays in the list, also while that plugin isn't running. */
  const whoGets = [...v.offers.map(o => ({ label: o.label, value: o.plugin })), ...(plugin && !v.offers.some(o => o.plugin === plugin.plugin) ? [{ label: `${plugin.label} (not running)`, value: plugin.plugin }] : []), ...(agent ? [{ label: agent.there ? agent.label : `${agent.label} (archived)`, value: AGENT }] : []), { label: agent ? "Another agent" : "An agent", value: PICK }, { label: "Nobody", value: NOBODY }];
  const choose = (to: string) => { setPicking(to === PICK); if (to !== PICK && to !== AGENT) act.run({ do: "chat", plugin: to || null }); };
  return <>
    <Section kit={kit} title="Who answers"><View style={{ gap: 12 }}>
      <SettingsCard testID="slack-who"><Stack on={compact} value={picking ? "" : v.chat?.label ?? ""}><SettingsSelect testID="slack-chat" label="Your messages go to" hint={v.chat ? "It answers in the same thread. If you change this, a thread stays with whoever is in it." : "Whoever you pick answers in the same thread. What you write is kept until then."} value={picking ? PICK : agent ? AGENT : plugin?.plugin ?? NOBODY} options={whoGets} disabled={act.doing !== null} onValueChange={choose} /></Stack></SettingsCard>
      {!!v.relay && !v.relay.owner && v.chat?.free && !picking && <Warning kit={kit} testID="slack-asks-nothing" words={`${v.chat.label} runs commands without asking you first. On a shared app, pick a mode for it that asks: the admin of this app could write to it in your name.`} />}
      {v.answersCount !== null && !picking && <SettingsCard><SettingsSwitch testID="slack-answers-count" label="My answers in Slack count"
        hint={v.answersCount ? "A button or a yes in Slack decides, as in Paseo. The admin of this app could also answer in your name while this is on." : "Now a decision or a merge waits until you press it in Paseo. If you switch this on, the admin of this app could also answer in your name."}
        value={v.answersCount} disabled={act.doing !== null} onValueChange={yes => act.run({ do: "answers-count", yes })} /></SettingsCard>}
      {picking && <Agents kit={kit} now={agent?.agent ?? null} busy={act.doing !== null} onPick={id => { act.run({ do: "chat", plugin: null, agent: id }); setPicking(false); }} onClose={() => setPicking(false)} />}
    </View></Section>
  </>;
}
/** On a phone Paseo puts a select under its words only when both don't fit in one line. With a short value they just fit, in a column of words. A narrower row never has room for both. */
const Stack = ({ on, value, children }: { on: boolean; value: string; children: ReactNode }) => <View style={on && value.length < 24 ? { width: value.length < 10 ? 250 : 300, maxWidth: "100%" } : undefined}>{children}</View>;
