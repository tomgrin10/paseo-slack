import { useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { SettingsCard } from "@getpaseo/plugin/client/ui";
import type { LeftView, SetupView } from "../shared/setup.ts";
import { adminWords } from "../shared/home.ts";
import { InviteAgain } from "./invite";
import { Keys } from "./keys";
import { Button } from "./kit";
import { Busy, Code, Link, open, row, Warning } from "./parts";
import { Picture } from "./picture";
import { Go, Head, Pad, Section, type P, type Tone } from "./places";
import { ClaimLater, DeleteKey } from "./quick";
import { refusedBox, type Page } from "./settings";
import { NewLine, outWords, thrownWords } from "./team";

export const APPS = "https://api.slack.com/apps", WORKERS = "https://dash.cloudflare.com/?to=/:account/workers-and-pages";
const REASON: Record<string, string> = { ratelimited: "Slack is limiting requests.", rate_limited: "Slack is limiting requests.", server_error: "Slack is having trouble.", network: "Slack can't be reached from this computer.", closed: "The connection closed.", no_hello: "Slack didn't open the connection." };
export const mates = (v: SetupView) => v.relay?.team?.people.filter(p => !p.owner).length ?? 0;
export const ago = (at: number) => { const m = Math.max(1, Math.round((Date.now() - at) / 60_000)); return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };

export function Main(p: P) {
  const { kit, v, go } = p, n = mates(v), r = v.relay, own = !r || r.owner;
  return <>
    <SettingsCard testID="slack-status"><Pad kit={kit}><Works {...p} /></Pad></SettingsCard>
    <Once {...p} />
    <Section kit={kit} title="Settings"><SettingsCard testID="slack-rows">
      {v.person && <Go kit={kit} first label="Who answers" value={v.chat?.label ?? "Nobody"} onPress={() => go("who")} testID="slack-go-who" />}
      {r?.owner && <Go kit={kit} label="Your team" value={r.team ? n ? `You and ${n} ${n === 1 ? "other" : "others"}` : "Only you" : undefined} onPress={() => go("team")} testID="slack-go-team" />}
      {v.person && own && <Go kit={kit} label="How it looks in Slack" value={v.homeOff ? "The Home tab is off" : undefined} onPress={() => go("look")} testID="slack-go-look" />}
      {v.agent && (!v.agent.is || v.agent.said) && <Go kit={kit} label="Make it an agent" value={v.agent.said ? "Done" : undefined} onPress={() => go("agent")} testID="slack-go-agent" />}
      <Go kit={kit} first={!v.person} label="Something doesn't work" onPress={() => go("help")} testID="slack-go-help" />
      <Go kit={kit} label={own ? "Remove or start over" : "Leave this app"} onPress={() => go("drop")} testID="slack-go-drop" />
    </SettingsCard></Section>
  </>;
}

/** How it is now: it works, or the one thing that is wrong and what to press. */
function stateOf(v: SetupView): { tone: Tone; title: string; words: string } {
  const team = v.team ?? "Slack", r = v.relay, w = v.waiting, who = v.chat?.label, one = w.count === 1, wait = one ? "1 message waits" : `${w.count} messages wait`, since = w.count ? `${one ? "It" : "The oldest"} has been waiting for ${ago(w.oldest!)}.` : "";
  const answers = r && !r.owner || mates(v) ? " Each of you gets answers from your own Paseo." : r && !r.team ? "" : " It answers only you.";
  if (v.share.gone) return { tone: "bad", title: "Nothing arrives from Slack", words: "The relay doesn't answer since Cloudflare's hour is over. Look in your Cloudflare account, under Workers & Pages. If it isn't there, Cloudflare has deleted it: remove it here, delete the app at Slack, and set it up again." };
  if (refusedBox(v)) return { tone: "bad", title: "Slack refused a token", words: "Paste a new one here." };
  if (r && r.state !== "connected") {
    if (r.state === "waiting-for-ok") return { tone: "wait", title: `Almost in ${team}`, words: "The admin of this app has to let you in, in Paseo's Slack settings." };
    const out = outWords(r);
    return out ? { tone: "bad", ...(r.state === "removed" ? { title: "You aren't in this app any more", words: "Somebody took this computer out, or the app was stopped." } : { title: "Not connected", words: out }) } : { tone: "bad", title: "Reconnecting to your team's relay", words: r.lastError ?? "It is tried again by itself." };
  }
  if (v.state === "backoff") return { tone: "bad", title: `Reconnecting to ${team}`, words: v.reason && REASON[v.reason] || v.lastError || "It is tried again by itself." };
  if (v.state === "held") return { tone: "bad", title: "Not connected", words: "Another plugin has this app at the moment." };
  if (v.state !== "connected") return { tone: "wait", title: `Connecting to ${team}`, words: "That takes a few seconds." };
  // Whoever is chosen gets them, unless somebody else is in that thread.
  if (v.chat && !v.chat.there) return { tone: "bad", title: w.count ? `Nobody answers. ${wait}` : "Nobody answers", words: `${who} ${v.chat.agent ? "is archived" : "isn't running"}.${since && ` ${since}`} Choose somebody else${w.count ? `, and they get ${one ? "it" : "them"}` : ""}.` };
  if (!v.chat) return { tone: w.count ? "bad" : "wait", title: w.count ? `Nobody answers. ${wait}` : "Connected, but nobody answers yet", words: w.count ? `${since} Choose who gets ${one ? "it" : "them"}.` : `Connected to ${team}.${answers}` };
  if (v.share.unheard) return { tone: "wait", title: "Write to it once", words: `Write anything to the app in Slack, so you know that it arrives. ${who} answers.` };
  if (v.others || w.refused || r?.thrownAway) return { tone: "bad", title: "Some messages don't arrive", words: `Connected to ${team}. ${who} answers.` };
  return { tone: "ok", title: `It works. ${who} answers.`, words: `Connected to ${team}.${answers}` };
}
function Works(p: P) {
  const { kit, v, act, go } = p, { theme, compact, t } = kit, s = stateOf(v), r = v.relay, w = v.waiting, refused = refusedBox(v), out = r ? outWords(r) : null, member = !!r && !r.owner, up = !r || r.state === "connected";
  const chat = v.person && v.dmUrl && !refused && !out && !v.share.gone, nobody = up && v.state === "connected" && (!v.chat || !v.chat.there), first = v.share.unheard && !!v.chat && !nobody && !v.share.gone;
  const openChat = (primary = false) => <Button theme={theme} compact={compact} kind={primary ? "primary" : "secondary"} icon="ExternalLink" title="Open the chat" onPress={() => open(v.dmUrl!)} testID="slack-open-dm" />;
  const under = (children: ReactNode) => <View style={{ ...row, marginLeft: compact ? 0 : 18 }}>{children}</View>;
  const thrown = !!r && r.thrownAway > 0 && r.state === "connected";
  return <>
    <View style={{ ...row, flexWrap: compact ? "wrap" : "nowrap" }}>
      <Head kit={kit} side tone={s.tone} title={s.title} words={s.words} />
      {chat && !nobody && !first && <View style={{ marginLeft: compact ? 18 : 0 }}>{openChat()}</View>}
    </View>
    {member && r.state === "connected" && r.admin && <Text style={{ ...t.meta, marginLeft: 18 }} testID="slack-admin-is">{adminWords(r.admin)}</Text>}
    {v.share.gone && under(<><Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title="Open Cloudflare" onPress={() => open(WORKERS)} testID="slack-gone-open" /><Button theme={theme} compact={compact} title="Remove it" onPress={() => go("drop", "now")} testID="slack-gone-remove" /></>)}
    {nobody && !v.share.gone && under(<><Button theme={theme} compact={compact} kind="primary" title="Choose who answers" onPress={() => go("who", v.chat ? "pick" : undefined)} testID="slack-choose" />{chat && openChat()}</>)}
    {first && under(<>{chat && openChat(true)}<Busy kit={kit} words="Waiting for your message" /><Button theme={theme} compact={compact} kind="ghost" title="Nothing comes?" onPress={() => go("help")} testID="slack-first-help" /></>)}
    {refused && <Keys kit={kit} v={v} onView={p.onView} only={refused} />}
    {out && (r!.invited ? <InviteAgain {...p} /> : under(<Button theme={theme} compact={compact} kind="primary" title="Ask to join again" {...act.on("slack-join-again", { do: "code" })} testID="slack-join-again" />))}
    {v.others && v.state === "connected" && <Warning kit={kit} testID="slack-others" words="Another program is connected to this app with the same tokens, so some of your messages go there. Disconnect it there, or make new tokens in Slack." />}
    {w.count > 0 && !nobody && <Warning kit={kit} testID="slack-waiting" words={`${w.count === 1 ? "1 message has been waiting" : `${w.count} messages wait, the oldest`} for ${ago(w.oldest!)}.${w.who ? ` ${w.who}, whose thread it is in, hasn't taken it yet.` : v.chat?.there ? ` ${v.chat.label} hasn't taken ${w.count === 1 ? "it" : "them"} yet.` : ""}`} />}
    {w.refused > 0 && <>
      <Warning kit={kit} testID="slack-refused" words={`${w.refuser ?? v.chat?.label ?? "Nobody"} refused ${w.refused === 1 ? "1 message" : `${w.refused} messages`}. ${w.refused === 1 ? "It is" : "They are"} kept and tried again now and then.`} />
      {under(<Button theme={theme} compact={compact} title={w.refused === 1 ? "Stop trying it" : "Stop trying them"} {...act.on("slack-let-go", { do: "let-go" })} testID="slack-let-go" />)}
    </>}
    {thrown && <>
      <Warning kit={kit} testID="slack-thrown-away" words={thrownWords(r)} />
      {member && r.why === "signature" ? <NewLine {...p} /> : under(<>
        {r.owner && r.why === "signature" && <Button theme={theme} compact={compact} title="Change the key" onPress={() => go("team", "key")} testID="slack-thrown-key" />}
        <Button theme={theme} compact={compact} title="OK" accessibilityLabel="OK, I read it" {...act.on("slack-thrown-seen", { do: "thrown-seen" })} testID="slack-thrown-seen" /></>)}
    </>}
    {!refused && v.code && <Hello {...p} />}
  </>;
}

/** The one-time code. Whoever sends it to the app is the one it answers. */
export function Hello({ kit, v, act }: Page) {
  const { theme, compact, t } = kit, code = v.code?.state === "open" ? v.code.code : null, left = v.code?.left ?? null;
  const fresh = <Button theme={theme} compact={compact} kind={code ? "secondary" : "primary"} title="Get a new code" {...act.on("slack-new-code", { do: "code" })} testID="slack-new-code" />;
  if (!code) return <View style={row}><Text style={[t.meta, { flexShrink: 1 }]}>{v.code ? "That code ran out: each one lasts 10 minutes." : "You send your app a short code, so it knows it's you."}</Text>{fresh}</View>;
  return <View style={{ gap: 10 }}>
    <Text style={t.meta}>Send this code to your app in Slack, so it knows it's you. It works once, for 10 minutes.</Text>
    <Code kit={kit} code={code} chat={v.dmUrl} />
    {left !== null && <Warning kit={kit} testID="slack-code-wrong" words={left ? `A wrong code arrived. Whoever sent it has ${left} ${left === 1 ? "try" : "tries"} left.` : "Someone sent five wrong codes, so this one no longer works for them. If that was you, get a new one."} />}
    {left === 0 && <View style={row}>{fresh}</View>}
  </View>;
}

/** What still has to be done once: a line each, until it is. `v` is the app the lines are about; who asks to join is always about the one in use. */
export function Once(p: P) {
  const { kit, v, page, go, act, apps } = p, { theme, compact, t } = kit, c = theme.colors, [shown, setShown] = useState<string | null>(null);
  const k = v.share.quick?.again ? null : v.share.keyLeft, o = page.beside.other;
  const line = (id: string, words: string, press: () => void, body?: ReactNode) => ({ id, words, press, body });
  const fold = (id: string, words: string, body: ReactNode) => line(id, words, () => setShown(shown === id ? null : id), body);
  const all = [
    ...(page.relay?.owner ? page.relay.team?.asking ?? [] : []).map(a => line(a.device, `${a.link?.person ?? a.name} wants to join`, () => go("team"))),
    ...(v.share.claimUntil ? [fold("claim", "Make sure that the relay is yours", <ClaimLater kit={kit} until={v.share.claimUntil} act={act} next={p.next} />)] : []),
    ...(k ? [fold("key", "Delete the key at Slack", <DeleteKey kit={kit} k={k} v={v} act={act} />)] : []),
    ...page.left.map(l => fold(l.id, leftWords(l), <View style={{ gap: 10 }}>
      <Text style={t.meta}>{`Paseo has nothing of it any more.${l.app ? " Open the app's page. At the bottom of Basic Information, press Delete App." : ""}${l.relay ? ` ${l.app ? "Then open Cloudflare and delete its relay." : "If it is in your Cloudflare account, delete it there."} It is the Worker called ${l.relay.name}.` : ""}`}</Text>
      <View style={row}>
        {l.app && <Button theme={theme} compact={compact} icon="ExternalLink" title="Open the app's page" onPress={() => open(l.app!)} testID="slack-left-app" />}
        {l.relay && <Button theme={theme} compact={compact} icon="ExternalLink" title="Open Cloudflare" onPress={() => open(l.relay!.page)} testID="slack-left-relay" />}
        <Button theme={theme} compact={compact} title={l.app && l.relay ? "I deleted them" : "I deleted it"} {...apps.on(`left-${l.id}`, "left-gone", { id: l.id })} testID="slack-left-gone" />
      </View>
      {apps.wrong?.id === `left-${l.id}` && <Warning kit={kit} tone="danger" words={apps.wrong.words} />}
    </View>)),
    ...(o && !p.next ? [line("old", o.gone ? `Your ${o.newer ? "newer" : "old"} app is gone at Slack` : o.newer ? "Your newer app is still kept" : "Your old app is still kept", () => go("drop", o.gone ? "old" : undefined))] : []),
    ...(page.menuNeeds ? [line("menu", "The message menu needs one more permission", () => go("who"))] : []),
    ...(page.relay && !page.relay.owner && page.chat?.free ? [line("free", `${page.chat.label} runs commands without asking you first`, () => go("who"))] : []),
    ...(page.share.update === "old" ? [line("update", "There is a newer version of your team's relay", () => go("help"))] : []),
  ];
  if (!all.length) return null;
  return <Section kit={kit} title="Still to do"><SettingsCard testID="slack-once">{all.map((x, n) => <View key={x.id} testID={`slack-once-${x.id}`} style={{ paddingHorizontal: 16, paddingVertical: 10, gap: 10, borderTopWidth: n ? 1 : 0, borderTopColor: c.border }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}><Text style={{ ...t.body, flex: 1, minWidth: 0 }}>{x.words}</Text><Button theme={theme} compact={compact} small title={x.body && shown === x.id ? "Close" : "Show"} accessibilityLabel={x.body && shown === x.id ? `Close: ${x.words}` : `Show: ${x.words}`} onPress={x.press} testID={`slack-once-${x.id}-show`} /></View>
    {shown === x.id && x.body}</View>)}</SettingsCard></Section>;
}
const leftWords = (l: LeftView) => l.app && l.relay ? "The app you removed is still at Slack, and its relay at Cloudflare" : l.app ? "The app you removed is still at Slack" : "A relay from before may still be at Cloudflare";

export function Look({ kit, v }: P) {
  return <><Section kit={kit} title="Picture"><Picture kit={kit} v={v} /></Section>
    {v.homeOff && <Section kit={kit} title="Home tab in Slack"><SettingsCard testID="slack-home-off"><Pad kit={kit}>
      <Text style={kit.t.body}>Your app can show who answers, with a way to open it in Paseo. Switch on Home Tab on the app's page.</Text>
      <View style={row}><Link kit={kit} title="Open the app's page" url={v.pages.appHome} testID="slack-home-link" /></View>
    </Pad></SettingsCard></Section>}</>;
}
