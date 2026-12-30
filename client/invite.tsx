import { useState } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { inviteLinkRpc, sayWhoRpc, type JoinView, type RelayView } from "../shared/setup.ts";
import { Button, errorText } from "./kit";
import { Busy, codeText, day, fieldStyle, Link, open, row, Warning, type Kit } from "./parts";
import { useLong } from "./quick";
import { Secret, useSend } from "./send";
import type { Page } from "./settings";

/** Joining a team's app with a link, and inviting with one (docs/relay.md, "A link instead of the line"). */
export const TRUST = "The admin of this app, the person who set it up, can read what you write to it, and can write to your agents in your name. Join only if you would let them use your computer.";
const WHERE_TO_ASK = "in person, by phone or in your own chat with them, not in the chat with this app";

/** What two people compare. */
const Same = ({ kit, code, testID }: { kit: Kit; code: string; testID: string }) => <Text selectable accessibilityLabel={code.split("").join(" ")} testID={testID} style={{ ...codeText(kit), fontSize: 24, lineHeight: 32, letterSpacing: 4, fontWeight: "700" }}>{code}</Text>;
/** Who runs the app: only the link says that. Of the account Slack says no more than that it signed in, and its name is whatever its person chose. */
const Runs = ({ kit, j }: { kit: Kit; j: JoinView }) => <View style={{ gap: 6 }}>
  <Text style={kit.t.body} testID="slack-invite-from">{j.from ? `The link says that ${j.from} is the admin of this app in ${j.team}. Paseo can't check that, so make sure you got the link from them.` : `The link doesn't say who the admin of this app in ${j.team} is. Go on only if you know who runs it. Ask whoever sent you the link.`}</Text>
  {j.by && <Text style={kit.t.meta} testID="slack-invite-by">Slack says that this account signed in to the app: {j.by.name}. Names can be chosen freely. <Link kit={kit} title="See the account in Slack" url={j.by.url} /></Text>}
</View>;

/** The second step: the person says yes here, then in Slack. */
export function WhoYouAre({ j, ...p }: Page & { j: JoinView }) {
  const { kit, act } = p, { theme, compact, t } = kit, theirs = j.from ? `the computer of ${j.from}, the admin of this app` : "the computer of whoever sent you the link", long = useLong(j.step === "asking" && !j.wrong, 30_000);
  if (j.wrong) return <>
    <Warning kit={kit} tone="danger" testID="slack-invite-wrong" words={j.wrong} />
    <View style={row}>{j.again ? <Button theme={theme} compact={compact} kind="primary" title="Try again" {...act.on("slack-invite-over", { do: "invite-over" })} testID="slack-invite-over" />
      : <Button theme={theme} compact={compact} kind="primary" title="Paste another link" {...act.on("slack-invite-other", { do: "disconnect" })} testID="slack-invite-other" />}</View>
  </>;
  if (j.step === "press") return <>
    <Runs kit={kit} j={j} />
    <Warning kit={kit} testID="slack-join-trust" words={TRUST} />
    <View style={row}><Button theme={theme} compact={compact} kind="primary" title="Join with Slack" {...act.on("slack-invite-press", { do: "invite-press", link: j.mark })} testID="slack-invite-press" /></View>
  </>;
  if (j.step === "away") return <View style={{ gap: 6 }} testID="slack-invite-away"><Busy kit={kit} words={`Waiting for ${theirs}`} /><Text style={t.meta}>It is off, or Paseo isn't running there. Ask them to start it. This goes on by itself while this page is open, and you can come back later.</Text></View>;
  if (j.step === "asking") return <View style={{ gap: 6 }}><Busy kit={kit} words={`Asking ${theirs}`} />{j.trouble || long ? <Warning kit={kit} testID="slack-invite-late" words={`This takes longer than usual. ${j.trouble ?? "Their Paseo may be very busy."} It is tried again by itself.`} /> : <Text style={t.meta}>That takes a few seconds.</Text>}</View>;
  return <>
    <Runs kit={kit} j={j} />
    <Text style={t.meta}>Slack shows who you are and asks for your OK. Press Allow there, then come back here. The app gets no other rights.</Text>
    <View style={row}><Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title="Open Slack" disabled={!j.link} onPress={() => { if (j.link) open(j.link); }} testID="slack-invite-allow" /><Busy kit={kit} words="Waiting for Slack" /></View>
    <Text style={t.meta}>Does Slack say that an admin has to approve it? Then ask {j.from || "whoever sent you the link"} for a line instead, start over, and paste that.</Text>
  </>;
}
/** The third: both see the same code, and the other one says yes. */
export function TheirOk({ kit, j }: { kit: Kit; j: JoinView }) {
  return <View style={{ gap: 10 }}>
    <Text style={kit.t.body}>You are {j.me!.name} in Slack. {j.from ? `${j.from}, the admin of this app, now sees this code too:` : "Whoever sent you the link now sees this code too:"}</Text>
    <Same kit={kit} code={j.code!} testID="slack-invite-code" />
    <Text style={kit.t.meta}>Tell it to them {WHERE_TO_ASK}. If theirs is another one, they shouldn't let you in: somebody is in between.</Text>
    <Busy kit={kit} words={`Waiting for ${j.from ? `the OK of ${j.from}, the admin of this app` : "their OK"}. You can leave this page`} />
  </View>;
}
/** This computer was taken out, and it came with a link. */
export function InviteAgain(p: Page) {
  const { kit } = p, [link, setLink] = useState(""), s = useSend(p), go = async () => { if (link.trim() && !s.busy && await s.send({ do: "join", line: link.trim() }, "slack-invite-again-go")) setLink(""); };
  return <View style={{ gap: 10 }}>
    <Text style={kit.t.meta}>To come back, ask the admin of this app for a new link.</Text>
    <Secret kit={kit} label="The new link" shape="https://…" value={link} onChange={x => { setLink(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} wrong={!!s.wrong} testID="slack-invite-again" />
    {s.wrong && <Warning kit={kit} tone="danger" testID="slack-invite-again-wrong" words={s.wrong} />}
    <View style={row}><Button theme={kit.theme} compact={kit.compact} kind={link.trim() ? "primary" : "secondary"} title="Join again" {...s.on("slack-invite-again-go", !link.trim())} onPress={() => void go()} /></View>
  </View>;
}

/** The owner's: the link to send, whose name is in it, and Slack's word that it is really them. */
export function InviteLink({ first, ...p }: Page & { /** Nobody is asking now. */ first: boolean }) {
  const { kit, v, act } = p, { theme, compact, t } = kit, toast = useToast(), ask = useRpc(inviteLinkRpc), who = useRpc(sayWhoRpc), s = useSend(p), from = v.share.from;
  const [typed, setTyped] = useState<string | null>(null), asks = !from?.sure || typed !== null, name = typed ?? from?.name ?? "", none = asks && !name.trim();
  const keep = async (id: string) => { if (none) return false; if (!asks) return true; if (!await s.send({ do: "invite-name", name: name.trim() }, id)) return false; setTyped(null); return true; };
  const copy = async () => { if (s.busy || !await keep("slack-copy-link")) return; try { const { link } = await ask({}); if (link) kit.copy(link); else toast.error("There is no link yet."); } catch (error) { toast.error(errorText(error)); } };
  const confirm = async () => { try { open((await who({})).url); } catch (error) { toast.error(errorText(error)); } };
  return <>
    {v.share.crowded && <Warning kit={kit} testID="slack-invite-crowded" words="Very many computers ask to join with this link, so others may not get through. Make a new link, and send it only to the people you want." />}
    <View style={{ gap: 2 }}><Text style={t.label}>Invite somebody</Text><Text style={t.meta}>Send them this link. It holds no key, so it can go into a channel too. Whoever opens it asks to join, and you let each of them in here.</Text></View>
    {asks && <View style={{ gap: 6, maxWidth: compact ? undefined : 320 }}>
      <Text style={t.body}>Your name, as your team knows you</Text>
      <View style={{ flexDirection: "row" }}><TextInput accessibilityLabel="Your name, as your team knows you" testID="slack-invite-name" value={name} onChangeText={x => { setTyped(x); s.clear(); }} onSubmitEditing={() => void copy()} placeholder="Your name" placeholderTextColor={theme.colors.foregroundMuted} autoCorrect={false} editable={!s.busy} maxLength={60} style={fieldStyle(kit)} /></View>
      <Text style={t.meta}>The link says that it is from you.</Text>
    </View>}
    {s.wrong && <Warning kit={kit} tone="danger" testID="slack-invite-name-wrong" words={s.wrong} />}
    <View style={row}>
      <Button theme={theme} compact={compact} kind={first && !none ? "primary" : "secondary"} icon="Copy" title="Copy the link" {...s.on("slack-copy-link", none)} onPress={() => void copy()} />
      <Button theme={theme} compact={compact} kind="ghost" title="Make a new link" accessibilityLabel="Make a new link. The one from before ends" {...act.on("slack-invite-new", { do: "invite-new" })} testID="slack-invite-new" />
    </View>
    {!asks && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}><Text style={[t.meta, { flexShrink: 1 }]} testID="slack-invite-says">{`The link says that it is from ${from!.name.replace(/\.$/, "")}.${v.share.runBy ? ` Whoever gets it also sees that your Slack account, ${v.share.runBy}, signed in to this app.` : ""}`}</Text>
      <Button theme={theme} compact={compact} small kind="ghost" title="Change" accessibilityLabel="Change your name in the link" onPress={() => setTyped(from!.name)} testID="slack-invite-rename" /></View>}
    {!v.share.runBy && !asks && <View style={{ gap: 8 }}><Text style={t.meta}>Press Allow in Slack once, and they see your Slack account too.</Text>
      <View style={row}><Button theme={theme} compact={compact} small icon="ExternalLink" title="Show them my Slack account" onPress={() => void confirm()} testID="slack-say-who" /></View></View>}
  </>;
}
type Asks = NonNullable<RelayView["team"]>["asking"][number];
/** Somebody with a link asks: what to compare before saying yes. */
export function AsksWithLink({ kit, a }: { kit: Kit; a: Asks & { link: NonNullable<Asks["link"]> } }) {
  const { t } = kit, { code, person, times, twin, hasKey } = a.link;
  return <View style={{ gap: 8 }}>
    <Text style={t.meta}>From the computer {a.name}. <Link kit={kit} title="See the Slack account" url={a.url} /></Text>
    <Same kit={kit} code={code} testID="slack-asking-code" />
    <Text style={t.meta}>Does {person} see the same code? Ask {WHERE_TO_ASK}.</Text>
    {a.replaces && <Warning kit={kit} testID="slack-asking-replaces" words={`This replaces their computer ${a.replaces.name}, in since ${day(a.replaces.since)}. If they didn't tell you about it, ask them first.`} />}
    {twin && <Warning kit={kit} testID="slack-asking-twin" words={`Somebody called ${person} is in already, with another Slack account. Look at both accounts first.`} />}
    {hasKey && <Warning kit={kit} testID="slack-asking-key" words={`You said yes, but it didn't get through. ${person} may have the app's key already. Let them in again, or say no and then change the key.`} />}
    {times > 1 && <Warning kit={kit} testID="slack-asking-times" words={`This account asked ${times} times today. If ${person} doesn't know about that, say no.`} />}
  </View>;
}
