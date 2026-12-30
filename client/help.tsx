import { Text, View } from "react-native";
import { SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { Button } from "./kit";
import { Keys } from "./keys";
import { Lines, open, row } from "./parts";
import { Go, Light, Pad, type P } from "./places";
import { NewLine, UpdateRelay } from "./team";

/** What to look at when something doesn't come: what Paseo knows, then what only the person can see. */
export function Help(p: P) {
  const { kit, v, go } = p, { theme, compact, t } = kit, r = v.relay, w = v.waiting.count + v.waiting.refused, up = v.state === "connected" && (!r || r.state === "connected"), old = p.page.beside.other;
  const fact = (ok: boolean, words: string) => <View key={words} style={{ flexDirection: "row", gap: 10 }}><Light kit={kit} tone={ok ? "ok" : "bad"} /><Text style={{ ...t.body, flex: 1, minWidth: 0, lineHeight: 22 }}>{words}</Text></View>;
  return <>
    <SettingsSection title="Now"><SettingsCard testID="slack-help-now"><Pad kit={kit}><View style={{ gap: 4 }}>
      {fact(up, up ? `Connected to ${v.team ?? "Slack"}.` : "Not connected. It is tried again by itself.")}
      {fact(!!v.chat?.there, v.chat ? v.chat.there ? `${v.chat.label} answers.` : v.chat.agent ? `${v.chat.label} is archived, so nobody answers.` : `${v.chat.label} isn't running, so nobody answers.` : "Nobody answers yet.")}
      {fact(!w, w ? `${w} ${w === 1 ? "message waits" : "messages wait"}.` : "No message waits.")}
    </View></Pad></SettingsCard></SettingsSection>
    {(!r || r.owner) && <SettingsSection title="You write in Slack, and nothing comes"><SettingsCard testID="slack-help-steps"><Pad kit={kit}>
      {r ? <Lines kit={kit} lines={["Open the app's page and go to Event Subscriptions. Beside the Request URL it has to say Verified. If it doesn't, press Retry.", "On the same page switch on Enable Events, and press Save Changes. Then write once more."]} />
        : <Text style={t.body}>Look whether you write to this app: the button opens its chat.</Text>}
      <View style={row}>{r && <Button theme={theme} compact={compact} icon="ExternalLink" title="Open the app's page" onPress={() => open(v.pages.app)} testID="slack-first-page" />}{v.dmUrl && <Button theme={theme} compact={compact} icon="ExternalLink" title="Open the chat" onPress={() => open(v.dmUrl!)} testID="slack-help-dm" />}</View>
      {old && !old.gone && !old.newer && <Text style={t.meta}>{TWO_CHATS}</Text>}
    </Pad></SettingsCard></SettingsSection>}
    <UpdateRelay {...p} />
    {!r && <SettingsSection title="The app's tokens"><SettingsCard testID="slack-tokens"><Pad kit={kit}><Text style={t.meta}>Did you make new ones in Slack? Paste them here.</Text><Keys kit={kit} v={v} onView={p.onView} /></Pad></SettingsCard></SettingsSection>}
    {r && !r.owner && <SettingsSection title="A new line for your team"><SettingsCard testID="slack-new-line-card"><Pad kit={kit}><Text style={t.meta}>Did the admin of this app send you a new line? Paste it here. You stay in, and nothing else changes.</Text><NewLine {...p} /></Pad></SettingsCard></SettingsSection>}
    <SettingsSection title="Nothing helped"><SettingsCard><Go kit={kit} first label={r && !r.owner ? "Leave this app" : "Remove or start over"} onPress={() => go("drop")} testID="slack-go-drop" /></SettingsCard></SettingsSection>
  </>;
}
export const TWO_CHATS = "Both have the same name in Slack. The new one is the chat that begins with \"Connected. I'm your new Paseo app\".";
