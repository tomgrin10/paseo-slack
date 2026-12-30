import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { Button } from "./kit";
import { TWO_CHATS } from "./help";
import { APPS, mates, WORKERS } from "./main";
import { open, row, Warning } from "./parts";
import { Stay, useStay, type P } from "./places";
import { inUse } from "./settings";
import { begun } from "./setup";
import { outWords } from "./team";

/** Everything that can be dropped, in one place: one press, then one question that says what goes, what stays and where it is deleted. */
export function Drop(p: P) {
  const { kit, page: v, act, apps } = p, { theme, compact, t } = kit, c = theme.colors, [sure, setSure] = useState(p.at), spot = useStay(sure), n = mates(v), r = v.relay, o = v.beside.other, m = v.move, used = inUse(v), member = !!r && !r.owner;
  const s = v.beside.next ?? (used ? null : begun(v) ? v : null), waits = v.waiting.count + v.waiting.refused;
  const ask = (id: string | null) => { apps.clear(); setSure(id); };
  const part = (title: string, words: ReactNode, link?: { title: string; url: string; testID: string }) => <View key={title} style={{ flexDirection: compact ? "column" : "row", gap: compact ? 2 : 12 }}><Text style={{ ...t.label, width: compact ? undefined : 110 }}>{title}</Text>
    <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 2 }}><Text style={t.body}>{words}</Text>{link && <View style={{ ...row, marginTop: 6 }}><Button theme={theme} compact={compact} small icon="ExternalLink" title={link.title} onPress={() => open(link.url)} testID={link.testID} /></View>}</View></View>;
  /** One thing: its words with a button, or the question. `yes`: what the button there does. */
  type Yes = { title: string; no: string; on: { loading: boolean; disabled: boolean; onPress: () => void }; question: string; parts: ReactNode; wrong?: string | null };
  const item = (id: string, label: string, hint: string, button: string | null, yes: Yes | null, more?: ReactNode, under?: ReactNode) => <View key={id} testID={`slack-drop-${id}`} style={{ padding: 16, gap: 14 }}>
    {sure !== id || !yes ? <><View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: 10 }}>
      <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 2 }}><Text style={{ color: c.foreground, fontSize: 14, lineHeight: 20 }}>{label}</Text><Text style={t.meta}>{hint}</Text></View>
      <View style={row}>{more}{button && <Button theme={theme} compact={compact} title={button} disabled={act.doing !== null} onPress={() => ask(id)} testID={`slack-drop-${id}-go`} />}</View></View>{under}</>
      : <><Stay at={spot}><Text style={t.title} accessibilityRole="header">{yes.question}</Text></Stay><View style={{ gap: 12 }}>{yes.parts}</View>
        {yes.wrong && <Warning kit={kit} tone="danger" testID={`slack-drop-${id}-wrong`} words={yes.wrong} />}
        <View style={row}><Button theme={theme} compact={compact} danger title={yes.title} {...yes.on} testID={`slack-drop-${id}-yes`} /><Button theme={theme} compact={compact} title={yes.no} disabled={act.doing !== null} onPress={() => ask(null)} testID={`slack-drop-${id}-no`} /></View></>}
  </View>;
  const wrongOf = (id: string) => apps.wrong?.id === id ? apps.wrong.words : null, script = (host: string | null) => host?.split(".")[0];

  const all: ReactNode[] = [];
  if (s) {
    const q = s.share.quick, claimed = s.share.state !== "none" && s.share.state !== "making" && q?.step !== "claim", known = s.share.install !== null || s.connected || !!s.relay, token = s.share.state !== "none" && (s.share.own || !q || !!s.share.runsIn?.name);
    all.push(item("new", v.beside.next ? "The new app you're setting up" : "The app you're setting up", "It isn't finished.", "Stop this setup", {
      title: "Yes, stop it", no: "Go on with it", question: v.beside.next ? "Stop setting up the new app?" : "Stop setting up the app?", on: apps.on("slack-drop-new", v.beside.next ? "drop" : "remove", v.beside.next ? undefined : { anyway: true }), wrong: wrongOf("slack-drop-new"), parts: <>
        {part("Here", v.beside.next ? `Paseo forgets the new app.${used ? " The app you use now stays as it is." : ""}` : "Paseo forgets everything of it. Then you can start over.")}
        {s.share.state === "making" ? part("At Cloudflare", `Paseo stops making the relay, and deletes what is there of it.${token ? " If the account got a workers.dev name for it, that stays." : ""}`)
          : q?.step === "claim" ? part("At Cloudflare", "If you didn't claim the relay, Cloudflare deletes it by itself. If you did, delete it there.", { title: "Open Cloudflare", url: WORKERS, testID: "slack-drop-relay" })
            : claimed && part("At Cloudflare", `The relay stays there until you delete it. It is the Worker called ${script(s.share.host)}.`, { title: "Open Cloudflare", url: WORKERS, testID: "slack-drop-relay" })}
        {token && part("The token", "Paseo doesn't keep it, but at Cloudflare it still works if it hasn't ended. Delete it there.", { title: "Delete the token at Cloudflare", url: s.share.tokensPage, testID: "slack-drop-token" })}
        {known ? part("At Slack", "The app you made there stays until you delete it. At the bottom of its page, press Delete App.", { title: "Open the app's page", url: s.pages.app, testID: "slack-drop-app" })
          : q || s.share.state === "making" || s.share.state === "starting" ? part("At Slack", "No new app was made there yet.") : part("At Slack", "Did you make the app there already? Then delete it at the bottom of its page.", { title: "Open your Slack apps", url: APPS, testID: "slack-drop-app" })}
      </> }));
  }
  if (used && member) all.push(item("now", "Your team's app", v.team ?? "Slack", "Leave it", {
    title: "Yes, leave", no: "Stay", question: "Leave your team's app?", on: apps.on("slack-drop-now", "remove"), wrong: wrongOf("slack-drop-now"),
    parts: part("Here", `Paseo forgets your team's app and who you are. ${dropped(waits)}To join again you need a link or the line, and the admin of this app has to let you in again.${r.state !== "connected" && !outWords(r) ? " Paseo can't reach the relay now, so the app still counts you as in until its admin takes you out." : ""}`) }));
  else if (used) {
    // The relay answers, so the others can be taken out from here.
    const reaches = r?.state === "connected" && !v.share.gone, known = !!r?.team, wrong = wrongOf("slack-drop-now");
    all.push(item("now", "The app you use now", `${v.team ?? "Slack"}${n ? `, you and ${n} ${n === 1 ? "other" : "others"}` : ""}`, "Remove it", {
      title: wrong ? "Remove it anyway" : "Yes, remove it", no: "Keep it", question: "Remove the app you use now?", on: apps.on("slack-drop-now", "remove", wrong || r && !reaches ? { anyway: true } : undefined), wrong, parts: <>
        {part("Here", `Paseo forgets the app, its keys and who you are. ${dropped(waits)}${v.beside.next ? "The new app you're setting up stays." : o ? o.gone ? `Then nothing is set up: your ${o.newer ? "newer" : "old"} app is gone at Slack.` : `You can still go back to your ${o.newer ? "newer" : "old"} app.` : "Then nothing is set up, and you can start over."}`)}
        {r && (n > 0 || !reaches || !known) && part("Your team", reaches ? known ? `${n === 1 ? "1 other person is" : `${n} other people are`} in it. Paseo takes ${n === 1 ? "that person" : "them"} out first, so nobody can use it any more.` : "Paseo takes out whoever else is in it first, so nobody can use it any more."
          : known && !n ? "Paseo can't reach the relay. When it last could, nobody else was in it."
            : `Paseo can't reach the relay, so it can't take anybody out. ${n ? `${n === 1 ? "1 other person" : `${n} other people`}` : "Whoever is in it"} can go on using it until you delete it at Slack or Cloudflare, but nobody can let anybody in or put anybody out any more.`)}
        {part("At Slack", "The app stays there until you delete it. At the bottom of its page, press Delete App.", { title: "Open the app's page", url: v.pages.app, testID: "slack-drop-app" })}
        {r && part("At Cloudflare", `The relay stays there${reaches ? "" : " and keeps passing on messages"} until you delete it.${reaches ? " Until then it still takes what you write to the app." : ""} It is the Worker called ${script(v.share.host)}.`, { title: "Open Cloudflare", url: WORKERS, testID: "slack-drop-relay" })}
        <Text style={t.meta}>{r ? "You can delete them now or later: both links stay on this page until you say that it is done." : "You can delete it now or later: the link stays on this page until you say that it is done."}</Text>
      </> }));
  }
  if (o) {
    const its = o.newer ? "newer" : "old", back = wrongOf("slack-other-use"), early = !o.gone && !o.newer && v.share.unheard;
    all.push(item("old", `Your ${its} app`, o.gone ? "Slack says that this app is gone: somebody deleted it there, or took it out of the workspace. So you can't go back to it."
      : o.newer ? "You went back, so the newer app isn't used now. It is kept as it was." : `It isn't used now, and is kept as it was. ${TWO_CHATS}${early ? " You can forget it once a message has come to the new one." : ""}`, early ? null : "Forget it", early ? null : {
      title: "Yes, forget it", no: "Not yet", question: `Forget your ${its} app?`, on: apps.on("slack-other-forget", "keep"), wrong: wrongOf("slack-other-forget"), parts: <>
        {part("Here", o.gone ? "Paseo forgets the app and its keys." : "Paseo forgets the app and its keys, and you can't go back.")}
        {!o.gone && part("At Slack", "Delete the app, so nobody writes to it by mistake. At the bottom of its page, press Delete App.", { title: `Open the ${its} app`, url: o.page, testID: "slack-other-page" })}
        {o.relay && o.people !== 0 && part("Your team", <Text testID="slack-other-people">{o.gone ? o.people === null ? "Did somebody else use it? Invite them to the one you use now." : `${o.people === 1 ? "1 other person was" : `${o.people} other people were`} in it. Invite them to the one you use now.`
          : `${o.people === null ? "Did somebody else join it? Then" : o.people === 1 ? "1 other person is still in it:" : `${o.people} other people are still in it:`} invite them to the other one first. Once you forget this one, nobody can let anybody in or put anybody out there.`}</Text>)}
        {o.relay && part("At Cloudflare", `Delete its relay. It is the Worker called ${o.relay.name}.`, { title: "Open Cloudflare", url: o.relay.page, testID: "slack-other-relay" })}
        {(!o.gone || o.relay) && <Text style={t.meta}>{!o.gone && o.relay ? "You can delete them now or later: both links stay on this page until you say that it is done." : "You can delete it now or later: the link stays on this page until you say that it is done."}</Text>}
      </> }, o.gone || v.beside.next ? undefined : <Button theme={theme} compact={compact} kind="ghost" title={o.newer ? "Use it again" : "Go back to it"} {...apps.on("slack-other-use", "other")} testID="slack-other-use" />,
      back && <Warning kit={kit} tone="danger" testID="slack-other-wrong" words={back} />));
  }
  if (used && v.person && !r) all.push(item("person", "Let someone else use it", "The app answers one person. With a new code, whoever sends it takes your place.", null, null, <Button theme={theme} compact={compact} title="Get a new code" {...act.on("slack-other-person", { do: "code" })} onPress={() => { act.run({ do: "code" }, "slack-other-person"); p.home(); }} testID="slack-other-person" />));
  if (used && m.state === "moved") all.push(item("back", `Back to ${m.name}`, `${m.why ? `${m.why} ` : ""}This app came from ${m.name}. It can have it again. Your chat in Slack stays.`, null, null, <Button theme={theme} compact={compact} title={`Use Slack in ${m.name} again`} {...act.on("slack-move-back", { do: "move-back" })} testID="slack-move-back" />));
  if (v.beside.can) all.push(item("begin", "Set up a new app", "The one you have goes on until the new one works.", null, null, <Button theme={theme} compact={compact} title="Set it up" {...apps.on("slack-beside-begin", "begin")} testID="slack-beside-begin" />, wrongOf("slack-beside-begin") && <Warning kit={kit} tone="danger" words={wrongOf("slack-beside-begin")!} />));
  return <SettingsSection title={member && used ? "Leave this app" : "Remove or start over"}><SettingsCard testID="slack-drop">{all.map((x, i) => <View key={i} style={{ borderTopWidth: i ? 1 : 0, borderTopColor: c.border }}>{x}</View>)}</SettingsCard></SettingsSection>;
}
const dropped = (n: number) => n ? `${n === 1 ? "1 message still waits, and it is" : `${n} messages still wait, and they are`} dropped. ` : "";
