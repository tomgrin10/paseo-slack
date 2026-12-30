import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { SettingsSection } from "@getpaseo/plugin/client/ui";
import type { AppsDo, PageView } from "../shared/setup.ts";
import { Button } from "./kit";
import { Busy, Card, Lines, Link, open, row, Warning, type Kit } from "./parts";
import type { Page } from "./settings";
import { Share } from "./team";

/** Another Slack app beside the one in use (server/apps.ts): it is set up while that one goes on, takes over, and the one from before is kept until they say so. */
export type Beside = { v: PageView; on: (id: string, what: AppsDo) => { loading: boolean; disabled: boolean; onPress: () => void } };

/** While a new one isn't finished it comes first, at the step it is at, every time the page opens. The one in use is one row below it. `page`: for the new one. `status`: how the one in use is. `children`: everything about that one. */
export function SettingUp({ page, beside, status, children }: { page: Page; beside: Beside; status: ReactNode; children: ReactNode }) {
  const { kit } = page, { theme, compact, t } = kit, { v } = beside, [shown, setShown] = useState(false), mates = v.relay?.team?.people.filter(p => !p.owner).length ?? 0;
  if (v.beside.switching) return <SettingsSection title="Your new Slack app"><Card kit={kit} testID="slack-beside-switching"><Busy kit={kit} words="It works. Switching to it" /><Text style={t.meta}>That takes a few seconds.</Text></Card></SettingsSection>;
  return <>
    <Share {...page} onBack={beside.on("slack-beside-drop", "drop").onPress} />
    <View style={{ ...row, marginBottom: 20 }} testID="slack-beside-now">
      <Button theme={theme} compact={compact} kind="ghost" icon={shown ? "ChevronDown" : "ChevronRight"} title="The app you use now" onPress={() => setShown(!shown)} testID="slack-beside-fold" />
      {!shown && <View style={{ flexShrink: 1, minWidth: 0 }}>{status}</View>}
    </View>
    {shown && <View style={{ gap: 20 }} testID="slack-beside-old">
      <Text style={t.meta}>{`It goes on as it is. The new one takes over when it works${v.chat ? `, and ${v.chat.label} answers there too` : ""}. You can go back.${mates ? ` ${mates === 1 ? "1 other person is" : `${mates} other people are`} in this one. They stay there, so invite them to the new one afterwards.` : ""}`}</Text>
      {children}
    </View>}
  </>;
}

/** The one that isn't in use: go back to it, or say that it isn't needed any more, and how it is deleted where it lives. */
export function Other({ kit, beside }: { kit: Kit; beside: Beside }) {
  const { theme, compact, t } = kit, { v, on } = beside, o = v.beside.other, [done, setDone] = useState(false);
  if (!o) return null;
  const its = o.newer ? "newer" : "old";
  return <SettingsSection title={o.newer ? "Your newer app" : "Your app from before"}><Card kit={kit} testID="slack-other">
    {o.gone ? <>
      <Text style={t.body}>Slack says that this app is gone: somebody deleted it there, or took it out of the workspace. So you can't go back to it.</Text>
      <Text style={t.meta}>{o.relay ? `Open Cloudflare and delete its relay, the Worker called ${o.relay.name}. Then press Forget it.` : "Press Forget it, and Paseo has nothing of it any more."}</Text>
      {o.relay && o.people !== 0 && <Warning kit={kit} testID="slack-other-people" words={o.people === null ? "Did somebody else use it? Invite them to the one you use now." : `${o.people === 1 ? "1 other person was" : `${o.people} other people were`} in it. Invite them to the one you use now.`} />}
      <View style={row}>
        {o.relay && <Button theme={theme} compact={compact} icon="ExternalLink" title="Open Cloudflare" onPress={() => open(o.relay!.page)} testID="slack-other-relay" />}
        <Button theme={theme} compact={compact} kind="primary" title="Forget it" {...on("slack-other-forget", "keep")} testID="slack-other-forget" />
      </View>
    </> : !done ? <>
      <Text style={t.body}>{o.newer ? "You went back, so the newer app is quiet. It is kept as it was." : "It is quiet now, and kept as it was."}</Text>
      {!o.newer && <Text style={t.meta}>{"Both have the same name in Slack. The new one is the chat that begins with \"Connected. I'm your new Paseo app\"."}</Text>}
      <View style={row}>
        {/* Not before something arrived there: until then nobody knows. */}
        {!v.share.unheard && <Button theme={theme} compact={compact} kind={o.newer ? "secondary" : "primary"} title={o.newer ? "I don't need it" : "The new one works"} onPress={() => setDone(true)} testID="slack-other-done" />}
        <Button theme={theme} compact={compact} title={o.newer ? "Use the newer one again" : "Go back to it"} {...on("slack-other-use", "other")} testID="slack-other-use" />
      </View>
    </> : <>
      <Text style={t.body}>{`Then delete the ${its} one, so nobody writes to it by mistake.`}</Text>
      <Lines kit={kit} lines={[`Open the ${its} app's page at Slack. At the bottom of Basic Information, press Delete App.`, ...(o.relay ? [`Open Cloudflare and delete its relay. It is the Worker called ${o.relay.name}.`] : []), "Come back and press Forget it. Then Paseo has nothing of it any more, and you can't go back."]} />
      <View style={row}>
        <Button theme={theme} compact={compact} icon="ExternalLink" title={`Open the ${its} app`} onPress={() => open(o.page)} testID="slack-other-page" />
        {o.relay && <Button theme={theme} compact={compact} icon="ExternalLink" title="Open Cloudflare" onPress={() => open(o.relay!.page)} testID="slack-other-relay" />}
      </View>
      {o.relay && o.people !== 0 && <Warning kit={kit} testID="slack-other-people" words={`${o.people === null ? "Did somebody else join it? Then" : o.people === 1 ? "1 other person is still in it:" : `${o.people} other people are still in it:`} invite them to the other one first. Once you forget this one, nobody can let anybody in or put anybody out there.`} />}
      <View style={row}>
        <Button theme={theme} compact={compact} kind="primary" title="Forget it" {...on("slack-other-forget", "keep")} testID="slack-other-forget" />
        <Button theme={theme} compact={compact} title="Not yet" onPress={() => setDone(false)} testID="slack-other-not-yet" />
      </View>
    </>}
  </Card></SettingsSection>;
}

/** They got in without a code, so nothing from Slack has come here yet. Gone with the first message. */
export function FirstMessage({ kit, v }: Page) {
  const { theme, compact, t } = kit, [help, setHelp] = useState(false);
  return <SettingsSection title="Write to it once"><Card kit={kit} testID="slack-first-message">
    <Text style={t.body}>{`Write anything to the app in Slack, so you know that it arrives.${v.chat ? ` ${v.chat.label} answers.` : ""}`}</Text>
    <View style={row}>{v.dmUrl && <Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title="Open the chat" onPress={() => open(v.dmUrl!)} testID="slack-first-open" />}<Busy kit={kit} words="Waiting for your message" /></View>
    <View style={row}><Button theme={theme} compact={compact} small kind="ghost" icon={help ? "ChevronDown" : "ChevronRight"} title="Nothing comes?" onPress={() => setHelp(!help)} testID="slack-first-help" /></View>
    {help && <><Lines kit={kit} lines={["Open the app's page and go to Event Subscriptions. Beside the Request URL it has to say Verified. If it doesn't, press Retry.", "On the same page switch on Enable Events, and press Save Changes. Then write once more."]} />
      <View style={row}><Link kit={kit} title="Open the app's page" url={v.pages.app} testID="slack-first-page" /></View></>}
  </Card></SettingsSection>;
}
