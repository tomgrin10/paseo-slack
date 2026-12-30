import { useEffect, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { readInvite } from "../shared/relay/invite.ts";
import { teamLineRpc, type ActInput, type RelayView, type SetupView } from "../shared/setup.ts";
import { appName } from "../shared/slack.ts";
import { Create } from "./create";
import { Button, errorText } from "./kit";
import { Busy, Card, Code, day, Lines, Link, open, row, Step, Warning, type Kit } from "./parts";
import { AsksWithLink, InviteLink, TheirOk, TRUST, WhoYouAre } from "./invite";
import { KeyLeft, Now, nowWords, Quick, useMinutes } from "./quick";
import { Back, Secret, useSend } from "./send";
import type { Page } from "./settings";

/** One Slack app for a whole team, behind a relay (docs/relay.md): joining somebody's, or sharing one. */
export const joining = (v: SetupView): boolean => v.relay?.state === "joining" || v.relay?.state === "is-this-you";
/** Why this computer isn't in it any more. Null: it is, or it isn't known yet. */
export const outWords = (r: RelayView): string | null => r.state === "removed" ? "You aren't in this app any more: somebody took this computer out, or the app was stopped."
  : r.state === "refused" ? r.lastError === "replaced" ? "Another Paseo is connected as this computer. Did you copy its files?" : "This app doesn't know this computer any more. If your team has a new link or line, leave and join with that one." : null;
export function thrownWords(r: RelayView): string {
  const one = r.thrownAway === 1;
  if (r.why === "signature" && !r.owner) return `${one ? "A message" : `${r.thrownAway} messages`} came that ${one ? "doesn't" : "don't"} fit your team's line, so ${one ? "it wasn't" : "they weren't"} passed on. The key was probably changed. Ask the admin of this app for the new line and paste it here.`;
  return `${one ? "1 message was" : `${r.thrownAway} messages were`} thrown away: ${r.why === "signature" || r.why === "damaged" || r.why === "question" ? `${one ? "it" : "the last one"} wasn't from Slack, or was changed on the way. ${r.owner && r.why === "signature" ? "Did you change the signing secret in Slack? Then paste the new one below, under Change the key." : r.owner ? "If this goes on, stop the relay and make a new one." : "Ask the admin of this app about it."}` : `${one ? "it" : "the last one"} was too old, or not meant for you.`}`;
}

/** The owner's, while the code doesn't come: what the relay knows, and the one thing to do. */
function Missing({ kit, v }: Page) {
  const { slack, quiet, state } = v.share;
  if (state !== "app" || v.relay?.thrownAway || !quiet && (slack?.came ?? "nothing") === "nothing") return null;
  if (slack?.came === "code") return <Warning kit={kit} testID="slack-hello-missing" words="A code came, but not this one. Send the one that is here now." />;
  if (slack?.came === "message") return <Warning kit={kit} testID="slack-hello-missing" words="A message came, but it wasn't the code. Send the code alone, without other words." />;
  return <><Warning kit={kit} testID="slack-hello-missing" words={slack && !slack.asked ? "Slack hasn't found the relay yet, so your message can't come. Open the app's Event Subscriptions and press Retry until it says Verified. Switch on Enable Events, press Save Changes, then send the code again."
    : "Nothing came from Slack yet. If you sent the code, open the app's Event Subscriptions: it has to say Verified, and Enable Events has to be on and saved. Also look whether you wrote to the same app whose keys you pasted."} />
    <View style={row}><Link kit={kit} title="Open your Slack apps" url={v.pages.app} /></View></>;
}

/** The code, then the question whose account it came from: the relay sees the code, and could let somebody else send it. */
function SayHello(p: Page) {
  const { kit, v, act } = p, { theme, compact, t } = kit, c = theme.colors, r = v.relay!, out = outWords(r);
  const fresh = (title: string, kind: "primary" | "secondary" = "primary") => <Button theme={theme} compact={compact} kind={kind} title={title} {...act.on("slack-new-code", { do: "code" })} testID="slack-new-code" />;
  if (out) return <><Warning kit={kit} words={out} /><View style={row}>{fresh("Get a new code")}</View></>;
  if (r.state === "is-this-you") return <View testID="slack-is-this-you" style={{ borderWidth: 1, borderColor: c.border, borderRadius: 6, padding: 12, gap: 10 }}>
    <View style={{ gap: 2 }}><Text style={t.label}>Is this you?</Text><Text style={t.meta}>The code came from a Slack account. Open it and look whose it is. If it isn't yours, press No. Otherwise somebody else could write to your agents.</Text></View>
    {r.accountUrl && <View style={row}><Link kit={kit} title="Open the account in Slack" url={r.accountUrl} testID="slack-account" /></View>}
    <View style={row}>
      <Button theme={theme} compact={compact} kind="primary" title="Yes, that's me" {...act.on("slack-that-is-me", { do: "that-is-me", yes: true })} testID="slack-that-is-me" />
      <Button theme={theme} compact={compact} title="No" {...act.on("slack-not-me", { do: "that-is-me", yes: false })} testID="slack-not-me" />
    </View>
  </View>;
  if (r.state !== "joining") return <View style={{ gap: 6 }}><Busy kit={kit} words="Connecting to the relay" />{r.lastError && <Text style={t.meta}>{r.lastError} It is tried again.</Text>}</View>;
  if (!r.code) return <View style={row}><Text style={[t.meta, { flexShrink: 1 }]}>That code ran out: each one lasts 10 minutes.</Text>{fresh("Get a new code")}</View>;
  return <View style={{ gap: 10 }}>
    <Text style={t.meta}>{v.dmUrl ? `Send this code to the app in Slack, so it knows this computer is yours. It works once, for 10 minutes.${v.app ? "" : ` If the chat doesn't open, look for the app under Apps.`}` : `In Slack, look for ${appName(v.name)} under Apps and send it this code. It works once, for 10 minutes.`}</Text>
    <Code kit={kit} code={r.code} chat={v.dmUrl} />
    <Missing {...p} />
  </View>;
}

/** Somebody sent a link, or a line. With a link Slack says who this is, with a line a code does. Then the admin of this app says yes. */
export function Join({ onBack, ...p }: Page & { onBack: () => void }) {
  const { kit, v, act } = p, { theme, compact, t } = kit, [line, setLine] = useState(""), s = useSend(p), j = v.join, at = j ? j.step === "code" && !j.wrong ? 3 : 2 : v.relay ? 2 : 1;
  const join = async (x = line.trim()) => { if (x && !s.busy && await s.send({ do: "join", line: x }, "slack-join-go")) setLine(""); };
  // A link does nothing by itself: the next step says whose it is and asks.
  const typed = (x: string) => { setLine(x); s.clear(); if (readInvite(x)) void join(x.trim()); };
  return <>
    <SettingsSection title="Join your team's app"><Card kit={kit} testID="slack-join">
      <Step kit={kit} n={1} first title="Paste the link you got" state={at === 1 ? "now" : "done"} testID="slack-join-1" hint={at === 1 ? "The admin of this app can copy it in their Paseo. You need no Slack admin and no keys. If they sent a line that begins with paseo-slack-team, paste that." : undefined}
        right={at > 1 ? <Button theme={theme} compact={compact} small kind="ghost" title="Start over" {...act.on("slack-join-over", { do: "disconnect" })} testID="slack-join-over" /> : undefined}>{at === 1 && <>
          <Warning kit={kit} testID="slack-join-trust" words={TRUST} />
          <Secret kit={kit} label="The link" shape="https://…" value={line} onChange={typed} onSubmit={() => void join()} busy={s.busy} wrong={!!s.wrong} testID="slack-line" />
          {s.wrong && <Warning kit={kit} tone="danger" testID="slack-join-wrong" words={s.wrong} />}
          <View style={row}><Button theme={theme} compact={compact} kind="primary" title="Join" {...s.on("slack-join-go", !line.trim())} onPress={() => void join()} /></View>
        </>}</Step>
      <Step kit={kit} n={2} title={v.relay && !j ? "Say hello" : "Show that it's you"} state={at === 2 ? "now" : at > 2 ? "done" : "later"} testID="slack-join-2">{at === 2 && j ? <WhoYouAre {...p} j={j} /> : at === 2 && <>
        {v.relay!.thrownAway > 0 && v.relay!.why === "signature" && <Warning kit={kit} testID="slack-join-old-line" words="A message came that doesn't fit this line. If you just sent the code, ask for a new line: this one is probably old." />}
        <SayHello {...p} /></>}</Step>
      <Step kit={kit} n={3} title="Get their OK" testID="slack-join-3" state={at === 3 ? "now" : "later"} hint={at === 3 ? undefined : "The admin of this app lets you in."}>{at === 3 && <TheirOk kit={kit} j={j!} />}</Step>
    </Card></SettingsSection>
    {at === 1 && <Back kit={kit} onBack={onBack} />}
  </>;
}

/** The same app, another key: this computer stays in. */
export function NewLine(p: Page) {
  const { kit } = p, [line, setLine] = useState(""), s = useSend(p), toast = useToast();
  const go = async () => { if (line.trim() && !s.busy && await s.send({ do: "join", line: line.trim() }, "slack-new-line-go")) { setLine(""); toast.show("The new line is in use."); } };
  return <View style={{ gap: 10 }}>
    <Secret kit={kit} label="The new line" shape="paseo-slack-team:…" value={line} onChange={x => { setLine(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} wrong={!!s.wrong} testID="slack-new-line" />
    {s.wrong && <Warning kit={kit} tone="danger" testID="slack-new-line-wrong" words={s.wrong} />}
    <View style={row}><Button theme={kit.theme} compact={kit.compact} kind={line.trim() ? "primary" : "secondary"} title="Use the new line" {...s.on("slack-new-line-go", !line.trim())} onPress={() => void go()} /></View>
  </View>;
}

/** Whether they went to Slack to make the team's app. Kept while Paseo is open. */
let went = false;
/** The relay on their own Cloudflare account, the Slack app that posts to it, its two keys, and hello. */
export function Share({ onBack, ...p }: Page & { onBack: () => void }) {
  const { kit, v } = p, { theme, compact, t } = kit, { share } = v, r = v.relay, [made, setMade] = useState(went), [keys, setKeys] = useState(false), [stop, setStop] = useState(false), [hand, setHand] = useState(false);
  // The short way, unless they chose the other one or it was begun with a token. Once Slack made the app there is nothing left to do by hand.
  const short = share.quick ? !(hand && share.quick.step === "key") : share.state === "none" && !hand;
  const there = share.state === "app" || share.state === "done", at = !there ? 1 : r && !keys ? 4 : !made && !r ? 2 : 3, badSecret = r?.why === "signature" && r.state === "joining";
  const gone = (yes: boolean) => { went = yes; setMade(yes); };
  const stopping = share.state !== "none" && share.state !== "making" && <View style={{ gap: 12, marginBottom: 12 }}>
    <View style={row}><Button theme={theme} compact={compact} kind="ghost" icon={stop ? "ChevronDown" : "ChevronRight"} title="Stop and delete the relay" onPress={() => setStop(!stop)} testID="slack-share-stop-fold" /></View>
    {stop && <Card kit={kit} testID="slack-share-stop"><StopSharing {...p} /></Card>}
  </View>;
  const q = share.quick, left = useMinutes(p.next && q?.step === "claim" ? q.until : null), now = p.next ? nowWords(v, short, left) : null;
  if (short) return <>
    <Quick {...p} now={now} hello={<SayHello {...p} />} onHand={() => setHand(true)} />
    {share.state === "none" ? <Back kit={kit} onBack={onBack} /> : share.quick?.step !== "claim" && stopping}
  </>;
  return <>
    <SettingsSection title={now ? "Your new Slack app" : "Share one app with your team"}><Card kit={kit} testID="slack-share">
      {now && <Now kit={kit} words={now} />}
      {share.state === "none" && <Text style={t.body}>Your team writes to one Slack app, and each message goes to the Paseo of whoever wrote it. A small program in between, the relay, runs on your own Cloudflare account. As its owner you can read what your team writes to the app, and the messages they use its menu on.</Text>}
      <Step kit={kit} n={1} first={share.state !== "none" && !now} title="Put the relay on Cloudflare" testID="slack-share-1" state={at === 1 ? "now" : "done"}>{at === 1 ? <Place {...p} /> : <TokenOver kit={kit} v={v} now />}</Step>
      <Step kit={kit} n={2} title="Make the Slack app" testID="slack-share-2" state={at < 2 ? "later" : at === 2 ? "now" : r ? "done" : "past"} hint={at === 2 ? "Slack opens with everything filled in. Pick your workspace there, then press Next and Create." : undefined}
        right={at === 3 && !r ? <Button theme={theme} compact={compact} small kind="ghost" title="Show again" accessibilityLabel="Show how to make the app again" onPress={() => gone(false)} testID="slack-share-app-back" /> : undefined}>
        {at === 2 && <Create kit={kit} onView={p.onView} team v={{ ...v, createLink: share.createLink ?? v.createLink, manifest: share.manifest ?? v.manifest }} onGone={() => gone(true)} />}</Step>
      <Step kit={kit} n={3} title="Install it and paste its keys" testID="slack-share-3" state={at < 3 ? "later" : at === 3 ? "now" : "done"}
        right={at === 4 ? <Button theme={theme} compact={compact} small kind="ghost" title="Change" accessibilityLabel="Change the app's keys" onPress={() => setKeys(true)} testID="slack-share-keys-again" /> : undefined}>{at === 3 && <AppKeys {...p} onDone={() => setKeys(false)} />}</Step>
      <Step kit={kit} n={4} title="Say hello" testID="slack-share-4" state={at === 4 ? "now" : "later"}>{at === 4 && <>
        {badSecret && <><Warning kit={kit} tone="danger" testID="slack-share-secret" words="A message came from Slack, but it doesn't fit the signing secret you pasted." /><View style={row}><Button theme={theme} compact={compact} title="Paste the keys again" onPress={() => setKeys(true)} /></View></>}
        <SayHello {...p} /></>}</Step>
    </Card></SettingsSection>
    <UpdateRelay {...p} />
    {hand && (share.state === "none" || share.quick) && <Back kit={kit} onBack={() => setHand(false)} />}
    {stopping}
  </>;
}

const TokenLines = ({ kit, v }: { kit: Kit; v: SetupView }) => <>
  <View style={row}><Button theme={kit.theme} compact={kit.compact} kind="primary" icon="ExternalLink" title="Create a Cloudflare token" onPress={() => open(v.share.tokenLink)} testID="slack-cf-open" /></View>
  <Lines kit={kit} lines={["The two permissions are filled in. Under Token expiration choose 7 days, then it ends by itself.", "Press Continue to summary, then Create Token.", "Copy the token. Cloudflare shows it only once."]} />
  <Text style={kit.t.meta}>Do you see a list of templates instead? Then you just signed in: press the button here once more.</Text>
</>;
/** The plugin keeps no token, but Cloudflare does, and without a date it never ends. `now`: it was used. */
const TokenOver = ({ kit, v, now = false }: { kit: Kit; v: SetupView; now?: boolean }) => <Text style={kit.t.meta} testID="slack-token-over">{now ? "The token isn't needed any more. If it doesn't end by itself, " : "The token is used once and not kept here. If it doesn't end by itself, "}<Link kit={kit} title="delete it at Cloudflare" url={v.share.tokensPage} />.</Text>;
function Place(p: Page) {
  const { kit, v } = p, { theme, compact, t } = kit, { share } = v, [token, setToken] = useState(""), s = useSend(p), sent = useRef("");
  useEffect(() => () => { sent.current = ""; }, []);
  // The box is empty as soon as the token is on its way. It stays here only for the next question: which account.
  const go = async (account?: string) => { const x = token.trim() || sent.current; if (!x || s.busy) return; if (await s.send({ do: "share", token: x, ...(account ? { account } : {}) }, account ? `slack-cf-account-${account}` : "slack-cf-go")) { sent.current = x; setToken(""); } };
  if (share.state === "making") return <Busy kit={kit} words="Putting the relay there" />;
  if (share.state === "starting" && share.answered) return <View style={{ gap: 6 }}><Busy kit={kit} words="It answers. One more minute, so Slack finds it too" /><Text style={t.meta}>Slack looks for it once, when you make the app. Then the next step opens by itself.</Text></View>;
  if (share.state === "starting") return <View style={{ gap: 6 }}><Busy kit={kit} words="It is there. Waiting for its address to answer" />
    {share.late ? <Warning kit={kit} testID="slack-share-late" words={`This takes longer than usual. ${share.late.problem} ${share.late.fix}`} /> : <Text style={t.meta}>That usually takes 1 to 2 minutes, because the address is new. Then the next step opens by itself. You can leave this page.</Text>}</View>;
  const wrong = s.wrong ?? (share.trouble && !share.accounts.length ? `${share.trouble.problem} ${share.trouble.fix}` : null);
  return <>
    <Text style={t.meta}>No Cloudflare account yet? You make one on the same page. The relay is small enough for its free plan.</Text>
    <TokenLines kit={kit} v={v} />
    <Secret kit={kit} label="Cloudflare token" shape="Paste it here" value={token} onChange={x => { setToken(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} wrong={!!wrong} testID="slack-cf-token" />
    {wrong && !s.busy && <Warning kit={kit} tone="danger" testID="slack-share-trouble" words={wrong} />}
    {share.accounts.length > 0 && <View testID="slack-cf-accounts" style={{ gap: 8 }}>
      <Text style={t.label}>Which account gets the relay?</Text>
      {!sent.current && !token.trim() && <Text style={t.meta}>Paste the token again, then choose.</Text>}
      <View style={row}>{share.accounts.map(a => <Button key={a.id} theme={theme} compact={compact} title={a.name} {...s.on(`slack-cf-account-${a.id}`, !sent.current && !token.trim())} onPress={() => void go(a.id)} />)}</View>
    </View>}
    {!share.accounts.length && <View style={row}><Button theme={theme} compact={compact} kind={token.trim() ? "primary" : "secondary"} title="Put the relay on Cloudflare" {...s.on("slack-cf-go", !token.trim())} onPress={() => void go()} /></View>}
    <TokenOver kit={kit} v={v} />
  </>;
}
function AppKeys({ onDone, ...p }: Page & { onDone: () => void }) {
  const { kit, v } = p, { theme, compact, t } = kit, [secret, setSecret] = useState(""), [bot, setBot] = useState(""), s = useSend(p), ready = !!secret.trim() && !!bot.trim();
  const go = async () => { if (ready && !s.busy && await s.send({ do: "share-app", secret: secret.trim(), bot: bot.trim() }, "slack-share-connect")) { setSecret(""); setBot(""); onDone(); } };
  return <>
    <Lines kit={kit} lines={["In your new app, open Event Subscriptions. Beside the Request URL it has to say Verified. If it says that the URL didn't respond, press Retry.", "On the same page switch on Enable Events and Delayed Events, and press Save Changes. With Delayed Events, Slack brings later what the relay missed.", "Under Install App, press Install, then Allow. Copy the Bot User OAuth Token.", "Under Basic Information, App Credentials, copy the Signing Secret."]} />
    {v.share.slack && (v.share.slack.asked ? <View testID="slack-share-found" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Icon name="Check" size={13} color={theme.colors.statusSuccess} /><Text style={t.body}>Slack found the relay.</Text></View>
      : <View testID="slack-share-not-found"><Busy kit={kit} words="Slack hasn't found the relay yet. Press Retry there" /></View>)}
    <Text style={t.meta}>Somewhere else in Slack? <Link kit={kit} title="Open your Slack apps" url={v.pages.app} /> and choose this one.</Text>
    <Secret kit={kit} label="Bot token" shape="xoxb-…" value={bot} onChange={x => { setBot(x); s.clear(); }} busy={s.busy} testID="slack-share-bot" />
    <Secret kit={kit} label="Signing secret" shape="32 letters and digits" value={secret} onChange={x => { setSecret(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} testID="slack-share-signing" />
    {s.wrong && <Warning kit={kit} tone="danger" testID="slack-share-wrong" words={s.wrong} />}
    <View style={row}><Button theme={theme} compact={compact} kind="primary" title="Connect it" {...s.on("slack-share-connect", !ready)} onPress={() => void go()} /></View>
    <Text style={t.meta}>The bot token goes to the relay. The signing secret never does: with it, every Paseo checks that a message is really from Slack.</Text>
  </>;
}

/** The owner's: the line to send, who asks, and who is in. */
export function People(p: Page) {
  const { kit, v, act } = p, { theme, compact, t } = kit, c = theme.colors, toast = useToast(), ask = useRpc(teamLineRpc), team = v.relay!.team, [sure, setSure] = useState<string | null>(null), [byLine, setByLine] = useState(false), [refused, setRefused] = useState<{ device: string; person: string; hasKey: boolean } | null>(null);
  const copy = async () => { try { const { line } = await ask({}); if (line) kit.copy(line); else toast.error("There is no line yet."); } catch (error) { toast.error(errorText(error)); } };
  // Every row has the same buttons, so the computer is part of which one it is.
  const on = (device: string, a: ActInput) => { const o = act.on(`${a.do}-${device}`, a); return { ...o, onPress: () => { setSure(null); o.onPress(); } }; };
  // With the link anybody can ask again.
  const again = useSend(p);
  const refuse = (a: { device: string; link: { person: string; hasKey: boolean } | null }) => { const o = on(a.device, { do: "remove", device: a.device }); return { ...o, onPress: () => { setRefused(a.link && { device: a.device, person: a.link.person, hasKey: a.link.hasKey }); o.onPress(); } }; };
  const line = (key: string, name: string, about: ReactNode, buttons: ReactNode, first: boolean) => <View key={key} testID={`slack-person-${key}`} style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: 10, paddingTop: first ? 0 : 12, borderTopWidth: first ? 0 : 1, borderTopColor: c.border }}>
    <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 2 }}><Text style={t.body} numberOfLines={1}>{name}</Text>{about}</View>{buttons ? <View style={row}>{buttons}</View> : null}</View>;
  return <SettingsSection title="Your team"><View style={{ gap: 12 }}>
    <KeyLeft {...p} />
    {!!team?.asking.length && <Card kit={kit} testID="slack-asking">
      {team.asking.map((a, n) => line(a.device, `${a.link?.person ?? a.name} wants to join`, a.link ? <AsksWithLink kit={kit} a={{ ...a, link: a.link }} /> : <Text style={t.meta}><Link kit={kit} title="See whose Slack account it is" url={a.url} /> before you let them in.{a.replaces ? ` This replaces their computer ${a.replaces.name}, in since ${day(a.replaces.since)}. If they didn't tell you about it, ask them first.` : ""}</Text>, <>
        <Button theme={theme} compact={compact} kind="primary" title={a.link ? "It's the same, let them in" : "Let them in"} {...on(a.device, { do: "approve", device: a.device, user: a.user, code: a.link?.code ?? null })} testID="slack-approve" />
        <Button theme={theme} compact={compact} title={a.link ? "No" : "Not now"} {...refuse(a)} testID="slack-refuse" /></>, n === 0))}
    </Card>}
    {refused && v.share.invite && team && !team.asking.some(a => a.device === refused.device) && <Card kit={kit} testID="slack-refused">
      <Text style={t.body}>{refused.hasKey ? `${refused.person} isn't in, but may have the app's key already. Change the key below, so it is worth nothing to them. The link from before has ended.` : `${refused.person} isn't in. If that wasn't really them, somebody else has the link and can ask again. A new link ends the one from before.`}</Text>
      {refused.hasKey ? <View style={row}><Button theme={theme} compact={compact} title="OK" onPress={() => setRefused(null)} testID="slack-refused-ok" /></View> : <View style={row}>
        <Button theme={theme} compact={compact} title="Make a new link" {...again.on("slack-refused-new")} onPress={() => void (async () => { if (await again.send({ do: "invite-new" }, "slack-refused-new")) setRefused(null); })()} />
        <Button theme={theme} compact={compact} kind="ghost" title="Keep the link" onPress={() => setRefused(null)} testID="slack-refused-keep" />
      </View>}
      {again.wrong && <Warning kit={kit} tone="danger" words={again.wrong} />}
    </Card>}
    <Card kit={kit} testID="slack-invite">
      {v.share.invite && <InviteLink {...p} first={!team?.asking.length} />}
      {v.share.invite && <View style={row}><Button theme={theme} compact={compact} kind="ghost" icon={byLine ? "ChevronDown" : "ChevronRight"} title="Use a code instead" onPress={() => setByLine(!byLine)} testID="slack-line-open" /></View>}
      {(byLine || !v.share.invite) && <><View style={{ gap: 2 }}>{!v.share.invite && <Text style={t.label}>Invite somebody</Text>}<Text style={t.meta}>{v.share.invite ? "For when Slack doesn't let them join with the link. They paste this line in their own Paseo, in Settings, Slack, under Join it, and send the app a code." : "Everybody pastes the same line in their own Paseo, in Settings, Slack, under Join it. You let each of them in here."} There is a key in it, so send it to people directly, not to a channel.</Text></View>
        <View style={row}><Button theme={theme} compact={compact} kind={v.share.invite || team?.asking.length ? "secondary" : "primary"} icon="Copy" title="Copy the line" onPress={() => void copy()} testID="slack-copy-line" /></View></>}
      <ChangeKey {...p} />
    </Card>
    <Card kit={kit} testID="slack-people">{!team ? <Busy kit={kit} words="Asking the relay who is in" />
      : [...team.people].sort((a, b) => Number(b.owner) - Number(a.owner) || a.name.localeCompare(b.name)).map((m, n) => line(m.device, m.person ? `${m.person}, ${m.name}` : m.name, sure === m.device ? <Text style={t.meta} testID="slack-remove-what">They still have the app's key. After removing them, change the key above, so it is worth nothing to them.</Text> : <Text style={t.meta}>{m.owner ? "You" : m.unnamed ? "You let them in, but the relay doesn't name them. They may have left. Until you remove them they get every new key." : m.connected ? "Connected" : "Away. Messages wait up to a day."}{m.owner ? null : <>{"  "}<Link kit={kit} title="Slack account" url={m.url} /></>}</Text>,
        m.owner ? null : sure === m.device
          ? <><Button theme={theme} compact={compact} kind="primary" title="Yes, remove" {...on(m.device, { do: "remove", device: m.device })} testID="slack-remove-yes" /><Button theme={theme} compact={compact} title="Keep" disabled={act.doing !== null} onPress={() => setSure(null)} /></>
          : <Button theme={theme} compact={compact} title="Remove" accessibilityLabel={`Remove ${m.name}`} {...on(m.device, { do: "remove", device: m.device })} onPress={() => setSure(m.device)} testID="slack-remove" />, n === 0))}</Card>
  </View></SettingsSection>;
}

/** Another signing secret, made in Slack: the line from before is worth nothing then, and everybody pastes the new one once. */
function ChangeKey(p: Page) {
  const { kit, v } = p, { theme, compact, t } = kit, [open_, setOpen] = useState(false), [secret, setSecret] = useState(""), [done, setDone] = useState(false), s = useSend(p);
  const go = async () => { if (secret.trim() && !s.busy && await s.send({ do: "share-key", secret: secret.trim() }, "slack-key-go")) { setSecret(""); setOpen(false); setDone(true); } };
  return <View style={{ gap: 10 }} testID="slack-change-key">
    <View style={row}><Button theme={theme} compact={compact} kind="ghost" icon={open_ ? "ChevronDown" : "ChevronRight"} title="Change the key" onPress={() => { setOpen(!open_); setDone(false); }} testID="slack-key-open" /></View>
    {done && <View testID="slack-key-done" accessibilityLiveRegion="polite" style={{ flexDirection: "row", gap: 8 }}><View style={{ paddingTop: 2 }}><Icon name="Check" size={13} color={theme.colors.statusSuccess} /></View><Text style={[t.meta, { flex: 1, minWidth: 0, color: theme.colors.foreground }]}>The key is changed. Whoever joined with a link gets it by itself. Copy the new line and send it to the others. Until they paste it, what they write in Slack isn't passed on.</Text></View>}
    {open_ && <>
      <Text style={t.meta}>Do this after you removed somebody, or when the line got into the wrong hands. Everybody else stays in. Whoever joined with a link gets the new key by itself, the others paste the new line once.</Text>
      <Lines kit={kit} lines={["Open your app in Slack. Under Basic Information, App Credentials, press Regenerate beside the Signing Secret.", "Copy the new one and paste it here right away. Until then nobody's messages are passed on."]} />
      <View style={row}><Link kit={kit} title="Open your Slack apps" url={v.pages.app} /></View>
      <Secret kit={kit} label="New signing secret" shape="32 letters and digits" value={secret} onChange={x => { setSecret(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} wrong={!!s.wrong} testID="slack-key-secret" />
      {s.wrong && <Warning kit={kit} tone="danger" testID="slack-key-wrong" words={s.wrong} />}
      <View style={row}><Button theme={theme} compact={compact} kind={secret.trim() ? "primary" : "secondary"} title="Change the key" {...s.on("slack-key-go", !secret.trim())} onPress={() => void go()} /></View>
    </>}
  </View>;
}

/** A newer version of the owner's relay. Stays until they leave the page, to say that it worked. */
export function UpdateRelay(p: Page) {
  const { kit, v } = p, { theme, compact, t } = kit, { update } = v.share, [open_, setOpen] = useState(false), [token, setToken] = useState(""), [sent, setSent] = useState(false), s = useSend(p);
  const go = async () => { if (token.trim() && !s.busy && await s.send({ do: "share-update", token: token.trim() }, "slack-update-go")) { setToken(""); setSent(true); setOpen(false); } };
  if (!update && !sent) return null;
  return <SettingsSection title="Your team's relay"><Card kit={kit} testID="slack-update">
    {!update ? <View testID="slack-update-done" accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Icon name="Check" size={13} color={theme.colors.statusSuccess} /><Text style={t.body}>The relay is up to date.</Text></View>
      : update === "settling" ? <View style={{ gap: 6 }}><Busy kit={kit} words="The new version is there. Waiting for Cloudflare to switch to it" /><Text style={t.meta}>That can take a few minutes. You can leave this page.</Text></View>
        : <>
          <View style={{ gap: 2 }}><Text style={t.label}>There is a newer version of the relay</Text><Text style={t.meta}>Your team and the app stay as they are, and waiting messages are kept. Everybody is disconnected for a moment. Cloudflare needs a token for this again.</Text></View>
          {!open_ ? <View style={row}><Button theme={theme} compact={compact} kind="primary" title="Update the relay" onPress={() => setOpen(true)} testID="slack-update-open" /></View> : <>
            <TokenLines kit={kit} v={v} />
            <Secret kit={kit} label="Cloudflare token" shape="Paste it here" value={token} onChange={x => { setToken(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} wrong={!!s.wrong} testID="slack-update-token" />
            {s.wrong && <Warning kit={kit} tone="danger" testID="slack-update-wrong" words={s.wrong} />}
            <View style={row}><Button theme={theme} compact={compact} kind={token.trim() ? "primary" : "secondary"} title="Update the relay" {...s.on("slack-update-go", !token.trim())} onPress={() => void go()} /></View>
            <TokenOver kit={kit} v={v} />
          </>}
        </>}
  </Card></SettingsSection>;
}

/** Gone at Cloudflare, or only forgotten here when nobody has the account any more. */
export function StopSharing(p: Page) {
  const { kit, v } = p, { theme, compact, t } = kit, [token, setToken] = useState(""), [forget, setForget] = useState(false), s = useSend(p);
  const stop = async (x: string | null) => { if (!s.busy && await s.send({ do: "share-stop", token: x }, x === null ? "slack-stop-forget-yes" : "slack-stop-go")) { went = false; setToken(""); } };
  return <View style={{ gap: 12 }}>
    <View style={{ gap: 2 }}><Text style={t.label}>Stop and delete the relay</Text><Text style={t.meta}>Nobody on your team can use the app after that, and what still waits is dropped. The app itself stays in Slack: <Link kit={kit} title="delete it there" url={v.pages.app} /> too. Cloudflare needs a token for this again.</Text></View>
    <TokenLines kit={kit} v={v} />
    <Secret kit={kit} label="Cloudflare token" shape="Paste it here" value={token} onChange={x => { setToken(x); s.clear(); }} busy={s.busy} wrong={!!s.wrong} testID="slack-stop-token" />
    {s.wrong && <Warning kit={kit} tone="danger" testID="slack-stop-wrong" words={s.wrong} />}
    <TokenOver kit={kit} v={v} />
    <View style={row}>
      <Button theme={theme} compact={compact} title="Stop and delete it" {...s.on("slack-stop-go", !token.trim())} onPress={() => void stop(token.trim())} />
      {!forget && <Button theme={theme} compact={compact} kind="ghost" title="I can't get a token" onPress={() => setForget(true)} testID="slack-stop-forget" />}
    </View>
    {forget && <View style={{ gap: 8 }}><Text style={t.meta}>{`No token? Then only this Paseo forgets it. The relay${v.share.host ? ` ${v.share.host.split(".")[0]}` : ""} stays on Cloudflare and keeps passing on messages until you delete it there, under Workers & Pages.`}</Text>
      <View style={row}><Button theme={theme} compact={compact} title="Only forget it here" {...s.on("slack-stop-forget-yes")} onPress={() => void stop(null)} /></View></View>}
  </View>;
}
