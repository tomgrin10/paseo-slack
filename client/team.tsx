import { useEffect, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, SettingsCard, useToast } from "@getpaseo/plugin/client/ui";
import { readInvite } from "../shared/relay/invite.ts";
import { teamLineRpc, type ActInput, type RelayView, type SetupView } from "../shared/setup.ts";
import { appName } from "../shared/slack.ts";
import { Create } from "./create";
import { Button, errorText } from "./kit";
import { Busy, Card, Code, day, Lines, Link, open, row, Warning, type Kit } from "./parts";
import { Go, Pad, Section, Stage, Stay, useStay, type P } from "./places";
import { AsksWithLink, InviteLink, TheirOk, TRUST, WhoYouAre } from "./invite";
import { GoBack, GoBackWords, Quick } from "./quick";
import { Back, Secret, useSend } from "./send";
import type { Page } from "./settings";
import { OwnAccount, RunsIn } from "./where";

/** One Slack app for a whole team, behind a relay (docs/relay.md): joining somebody's, or sharing one. */
export const joining = (v: SetupView): boolean => v.relay?.state === "joining" || v.relay?.state === "is-this-you";
/** Why this computer isn't in it any more. Null: it is, or it isn't known yet. */
export const outWords = (r: RelayView): string | null => r.state === "removed" ? "You aren't in this app any more: somebody took this computer out, or the app was stopped."
  : r.state === "refused" ? r.lastError === "replaced" ? "Another Paseo is connected as this computer. Did you copy its files?" : "This app doesn't know this computer any more. If your team has a new link or line, leave and join with that one." : null;
export function thrownWords(r: RelayView): string {
  const one = r.thrownAway === 1;
  if (r.why === "signature" && !r.owner) return `${one ? "A message" : `${r.thrownAway} messages`} came that ${one ? "doesn't" : "don't"} fit your team's line, so ${one ? "it wasn't" : "they weren't"} passed on. The key was probably changed. Ask the admin of this app for the new line and paste it here.`;
  return `${one ? "1 message was" : `${r.thrownAway} messages were`} thrown away: ${r.why === "signature" || r.why === "damaged" || r.why === "question" ? `${one ? "it" : "the last one"} wasn't from Slack, or was changed on the way. ${r.owner && r.why === "signature" ? "Did you change the signing secret in Slack? Then paste the new one here." : r.owner ? "If this goes on, remove the app and set up a new one." : "Ask the admin of this app about it."}` : `${one ? "it" : "the last one"} was too old, or not meant for you.`}`;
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
  if (r.state === "waiting-for-ok") return <Busy kit={kit} words="Waiting for the admin of this app to let you in" />;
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
  const { kit, v, act } = p, { theme, compact } = kit, [line, setLine] = useState(""), s = useSend(p), j = v.join, at = j ? j.step === "code" && !j.wrong ? 3 : 2 : v.relay ? 2 : 1, section = "Join your team's app";
  const join = async (x = line.trim()) => { if (x && !s.busy && await s.send({ do: "join", line: x }, "slack-join-go")) setLine(""); };
  // A link does nothing by itself: the next step says whose it is and asks.
  const typed = (x: string) => { setLine(x); s.clear(); if (readInvite(x)) void join(x.trim()); };
  const over = <Button theme={theme} compact={compact} kind="ghost" title="Start over" {...act.on("slack-join-over", { do: "disconnect" })} testID="slack-join-over" />;
  if (at === 1) return <Stage kit={kit} section={section} n={1} of={3} title="Paste the link you got" testID="slack-join-1" foot={<Back kit={kit} onBack={onBack} />} hint="The admin of this app can copy it in their Paseo. You need no Slack admin and no keys. If they sent a line that begins with paseo-slack-team, paste that.">
    <Warning kit={kit} testID="slack-join-trust" words={TRUST} />
    <Secret kit={kit} label="The link" shape="https://…" value={line} onChange={typed} onSubmit={() => void join()} busy={s.busy} wrong={!!s.wrong} testID="slack-line" />
    {s.wrong && <Warning kit={kit} tone="danger" testID="slack-join-wrong" words={s.wrong} />}
    <View style={row}><Button theme={theme} compact={compact} kind="primary" title="Join" {...s.on("slack-join-go", !line.trim())} onPress={() => void join()} /></View>
  </Stage>;
  if (at === 2) return <Stage kit={kit} section={section} n={2} of={3} title={v.relay && !j ? "Say hello" : "Show that it's you"} waits={j?.step === "away"} testID="slack-join-2" foot={over}>{j ? <WhoYouAre {...p} j={j} /> : <>
    {v.relay!.state === "joining" && v.relay!.thrownAway > 0 && v.relay!.why === "signature" && <Warning kit={kit} testID="slack-join-old-line" words="A message came that doesn't fit this line. If you just sent the code, ask for a new line: this one is probably old." />}
    <SayHello {...p} /></>}</Stage>;
  return <Stage kit={kit} section={section} n={3} of={3} title="Get their OK" testID="slack-join-3" foot={over}><TheirOk kit={kit} j={j!} /></Stage>;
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
export function Share({ back, section, apps, ...p }: Page & Pick<P, "apps"> & { section: string; /** Before anything is begun. */ back: ReactNode }) {
  const { kit, v } = p, { theme, compact, t } = kit, { share } = v, asked = !!share.naming || share.accounts.length > 0, r = v.relay, [made, setMade] = useState(went), [keys, setKeys] = useState(false), [hand, setHand] = useState(false);
  // The short way, unless they chose the other one or it was begun with a token. A question that was asked there is answered there, also in another window. Once Slack made the app there is nothing left to do by hand.
  const short = share.quick ? !(hand && share.quick.step === "key") : share.state === "none" && !hand && !(asked && !share.own);
  const there = share.state === "app" || share.state === "done", at = !there ? 1 : r && !keys ? 4 : !made && !r ? 2 : 3, badSecret = r?.why === "signature" && r.state === "joining";
  const gone = (yes: boolean) => { went = yes; setMade(yes); };
  // Another relay needs another app: whether they made one belongs to the one that was stopped.
  useEffect(() => { if (share.state === "none") gone(false); }, [share.state]);
  if (short) return <Quick {...p} apps={apps} section={section} back={back} hello={<SayHello {...p} />} onHand={() => setHand(true)} />;
  const quick = hand && (share.state === "none" || share.quick) ? <Button theme={theme} compact={compact} kind="ghost" icon="ChevronLeft" title="Back" onPress={() => setHand(false)} testID="slack-team-back" /> : null, small = (title: string, onPress: () => void, testID: string) => <Button theme={theme} compact={compact} kind="ghost" title={title} onPress={onPress} testID={testID} />;
  const one = { kit, section, of: 4 };
  if (at === 1) return <Stage {...one} n={1} title="Put the relay on Cloudflare" waits={share.state === "making" || share.state === "starting"} testID="slack-share-1" foot={share.state !== "none" ? <GoBack kit={kit} apps={apps} onPress={() => setHand(false)} /> : asked ? undefined : quick}>
    {share.state === "none" && !asked && <Text style={t.body}>Your team writes to one Slack app, and each message goes to the Paseo of whoever wrote it. A small program in between, the relay, runs on your own Cloudflare account. As its owner you can read what your team writes to the app, and the messages they use its menu on.</Text>}
    <Place {...p} /><GoBackWords kit={kit} v={v} apps={apps} /></Stage>;
  if (at === 2) return <Stage {...one} n={2} title="Make the Slack app" hint="Slack opens with everything filled in. Pick your workspace there, then press Next and Create." testID="slack-share-2" foot={quick}>
    <Create kit={kit} next={p.next} onView={p.onView} team v={{ ...v, createLink: share.createLink ?? v.createLink, manifest: share.manifest ?? v.manifest }} onGone={() => gone(true)} />
    {!share.quick && <TokenOver kit={kit} v={v} now />}</Stage>;
  if (at === 3) return <Stage {...one} n={3} title="Install it and paste its keys" testID="slack-share-3" foot={<>{!r && small("Show how to make the app again", () => gone(false), "slack-share-app-back")}{quick}</>}><AppKeys {...p} onDone={() => setKeys(false)} /></Stage>;
  return <Stage {...one} n={4} title="Say hello" testID="slack-share-4" foot={small("Change the app's keys", () => setKeys(true), "slack-share-keys-again")}>
    {badSecret && <><Warning kit={kit} tone="danger" testID="slack-share-secret" words="A message came from Slack, but it doesn't fit the signing secret you pasted." /><View style={row}><Button theme={theme} compact={compact} title="Paste the keys again" onPress={() => setKeys(true)} /></View></>}
    <SayHello {...p} /></Stage>;
}

/** `pasted`: the button under the box is the one to press now. */
const TokenLines = ({ kit, v, pasted }: { kit: Kit; v: SetupView; pasted: boolean }) => <>
  <View style={row}><Button theme={kit.theme} compact={kit.compact} kind={pasted ? "secondary" : "primary"} icon="ExternalLink" title="Create a Cloudflare token" onPress={() => open(v.share.tokenLink)} testID="slack-cf-open" /></View>
  <Lines kit={kit} lines={["The two permissions are filled in. Under Token expiration choose 7 days, then it ends by itself.", "Press Continue to summary, then Create Token.", "Copy the token. Cloudflare shows it only once."]} />
  <Text style={kit.t.meta}>Do you see a list of templates instead? Then you just signed in: press the button here once more.</Text>
</>;
/** The plugin keeps no token, but Cloudflare does, and without a date it never ends. `now`: it was used. */
const TokenOver = ({ kit, v, now = false }: { kit: Kit; v: SetupView; now?: boolean }) => <Text style={kit.t.meta} testID="slack-token-over">{now ? "The token isn't needed any more. If it doesn't end by itself, " : "The token is used once and not kept here. If it doesn't end by itself, "}<Link kit={kit} title="delete it at Cloudflare" url={v.share.tokensPage} />.</Text>;
function Place(p: Page) {
  const { kit, v } = p, { theme, compact, t } = kit, { share } = v;
  if (share.state === "none" || share.state === "making") return <OwnAccount {...p} />;
  if (share.state === "starting" && share.answered) return <View style={{ gap: 6 }}><Busy kit={kit} words="It answers. One more minute, so Slack finds it too" /><Text style={t.meta}>Slack looks for it once, when you make the app. Then the next step opens by itself.</Text></View>;
  if (share.state === "starting") return <View style={{ gap: 6 }}><Busy kit={kit} words="It is there. Waiting for its address to answer" />
    {share.late ? <Warning kit={kit} testID="slack-share-late" words={`This takes longer than usual. ${share.late.problem} ${share.late.fix}`} /> : <Text style={t.meta}>That usually takes 1 to 2 minutes, because the address is new. Then the next step opens by itself. You can leave this page.</Text>}</View>;
  return null;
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
export function People(p: P) {
  const { kit, v, act } = p, { theme, compact, t } = kit, c = theme.colors, toast = useToast(), ask = useRpc(teamLineRpc), team = v.relay?.team ?? null, [invite, setInvite] = useState(false), spot = useStay(invite), [sure, setSure] = useState<string | null>(null), [byLine, setByLine] = useState(false), [refused, setRefused] = useState<{ device: string; person: string; hasKey: boolean } | null>(null);
  const copy = async () => { try { const { line } = await ask({}); if (line) kit.copy(line); else toast.error("There is no line yet."); } catch (error) { toast.error(errorText(error)); } };
  // Every row has the same buttons, so the computer is part of which one it is.
  const on = (device: string, a: ActInput) => { const o = act.on(`${a.do}-${device}`, a); return { ...o, onPress: () => { setSure(null); o.onPress(); } }; };
  // With the link anybody can ask again.
  const again = useSend(p);
  const refuse = (a: { device: string; link: { person: string; hasKey: boolean } | null }) => { const o = on(a.device, { do: "remove", device: a.device }); return { ...o, onPress: () => { setRefused(a.link && { device: a.device, person: a.link.person, hasKey: a.link.hasKey }); o.onPress(); } }; };
  if (!v.relay?.owner) return null;
  const where = v.share.runsIn && <Section kit={kit} title="The relay"><SettingsCard testID="slack-relay-where"><Pad kit={kit}><RunsIn kit={kit} v={v} other={p.page.beside.can && <Button theme={theme} compact={compact} title="Set up a new app" {...p.apps.on("slack-runs-in-new", "begin")} testID="slack-runs-in-new" />} />
    {p.apps.wrong?.id === "slack-runs-in-new" && <Warning kit={kit} tone="danger" words={p.apps.wrong.words} />}</Pad></SettingsCard></Section>;
  if (v.relay.state !== "connected") return <><Section kit={kit} title="Your team"><SettingsCard testID="slack-team-away"><Pad kit={kit}><Text style={t.body}>Paseo isn't connected to your team's relay now. Your team is shown here again when it is.</Text></Pad></SettingsCard></Section>{where}</>;
  return <>
    {!!team?.asking.length && <Section kit={kit} title={team.asking.length === 1 ? "Somebody wants to join" : `${team.asking.length} people want to join`}><SettingsCard testID="slack-asking">
      {team.asking.map((a, n) => <Pad key={a.device} kit={kit} first={n === 0} testID={`slack-person-${a.device}`}>
        <Text style={t.title}>{`${a.link?.person ?? a.name} wants to join`}</Text>
        {a.link ? <AsksWithLink kit={kit} a={{ ...a, link: a.link }} /> : <Text style={t.meta}><Link kit={kit} title="See whose Slack account it is" url={a.url} /> before you let them in.{a.replaces ? ` This replaces their computer ${a.replaces.name}, in since ${day(a.replaces.since)}. If they didn't tell you about it, ask them first.` : ""}</Text>}
        <View style={row}><Button theme={theme} compact={compact} kind={n ? "secondary" : "primary"} title={a.link ? "It's the same, let them in" : "Let them in"} {...on(a.device, { do: "approve", device: a.device, user: a.user, code: a.link?.code ?? null })} testID="slack-approve" />
          <Button theme={theme} compact={compact} title={a.link ? "No" : "Not now"} {...refuse(a)} testID="slack-refuse" /></View>
      </Pad>)}
    </SettingsCard></Section>}
    {refused && v.share.invite && team && !team.asking.some(a => a.device === refused.device) && <Section kit={kit} title={`${refused.person} isn't in`}><SettingsCard testID="slack-refused"><Pad kit={kit}>
      <Text style={t.body}>{refused.hasKey ? `${refused.person} isn't in, but may have the app's key already. Change the key below, so it is worth nothing to them. The link from before has ended.` : `${refused.person} isn't in. If that wasn't really them, somebody else has the link and can ask again. A new link ends the one from before.`}</Text>
      {refused.hasKey ? <View style={row}><Button theme={theme} compact={compact} title="OK" onPress={() => setRefused(null)} testID="slack-refused-ok" /></View> : <View style={row}>
        <Button theme={theme} compact={compact} title="Make a new link" {...again.on("slack-refused-new")} onPress={() => void (async () => { if (await again.send({ do: "invite-new" }, "slack-refused-new")) setRefused(null); })()} />
        <Button theme={theme} compact={compact} kind="ghost" title="Keep the link" onPress={() => setRefused(null)} testID="slack-refused-keep" />
      </View>}
      {again.wrong && <Warning kit={kit} tone="danger" words={again.wrong} />}
    </Pad></SettingsCard></Section>}
    <Section kit={kit} title="Your team"><SettingsCard testID="slack-invite">
      {!invite ? <Go kit={kit} first label="Invite somebody" onPress={() => setInvite(true)} testID="slack-invite-open" /> : <Pad kit={kit}>
        <Stay at={spot}>{v.share.invite ? <View style={{ gap: 12 }}><InviteLink {...p} first={!team?.asking.length} /></View> : <Text style={t.label}>Invite somebody</Text>}</Stay>
        {v.share.invite && <View style={row}><Button theme={theme} compact={compact} kind="ghost" icon={byLine ? "ChevronDown" : "ChevronRight"} title="Use a code instead" onPress={() => setByLine(!byLine)} testID="slack-line-open" /></View>}
        {(byLine || !v.share.invite) && <><Text style={t.meta}>{v.share.invite ? `For when Slack doesn't let them join with the link. They paste this line in their own Paseo, in Settings, Slack, under ${HAS_ONE}, and send the app a code.` : `Everybody pastes the same line in their own Paseo, in Settings, Slack, under ${HAS_ONE}. You let each of them in here.`} There is a key in it, so send it to people directly, not to a channel.</Text>
          <View style={row}><Button theme={theme} compact={compact} kind={v.share.invite || team?.asking.length ? "secondary" : "primary"} icon="Copy" title="Copy the line" onPress={() => void copy()} testID="slack-copy-line" /></View></>}
        <View style={row}><Button theme={theme} compact={compact} title="Close" onPress={() => setInvite(false)} testID="slack-invite-close" /></View>
      </Pad>}
    </SettingsCard></Section>
    <Section kit={kit} title="Who is in"><SettingsCard testID="slack-people">{!team ? <Pad kit={kit}><Busy kit={kit} words="Asking the relay who is in" /></Pad>
      : [...team.people].sort((a, b) => Number(b.owner) - Number(a.owner) || (a.person ?? a.name).localeCompare(b.person ?? b.name)).map((m, n) => <View key={m.device} testID={`slack-person-${m.device}`} style={{ flexDirection: compact && sure === m.device ? "column" : "row", alignItems: compact && sure === m.device ? "stretch" : "center", gap: 10, paddingHorizontal: 16, paddingVertical: 10, minHeight: 56, borderTopWidth: n ? 1 : 0, borderTopColor: c.border }}>
        <View style={{ flex: compact && sure === m.device ? undefined : 1, minWidth: 0, gap: 2 }}><Text style={t.body} numberOfLines={1}>{m.owner || m.person ? <>{m.owner ? "You" : m.person}<Text style={t.meta}>{`  ${m.name}`}</Text></> : m.name}</Text>
          {m.owner ? null : sure === m.device ? <Stay><Text style={t.meta} testID="slack-remove-what">They still have the app's key. After removing them, change the key below, so it is worth nothing to them.</Text></Stay> : <Text style={t.meta}>{m.unnamed ? "You let them in, but the relay doesn't name them. They may have left. Until you remove them they get every new key." : m.connected ? "Connected" : "Away. Messages wait up to a day."}{"  "}<Link kit={kit} title={"Slack\u00a0account"} url={m.url} /></Text>}</View>
        {m.owner ? <Text style={t.meta} testID="slack-admin">Admin</Text> : sure === m.device
          ? <View style={row}><Button theme={theme} compact={compact} danger title="Yes, remove" {...on(m.device, { do: "remove", device: m.device })} testID="slack-remove-yes" /><Button theme={theme} compact={compact} title="Keep" disabled={act.doing !== null} onPress={() => setSure(null)} /></View>
          : <Button theme={theme} compact={compact} small title="Remove" accessibilityLabel={`Remove ${m.person ?? m.name}`} {...on(m.device, { do: "remove", device: m.device })} onPress={() => setSure(m.device)} testID="slack-remove" />}</View>)}</SettingsCard></Section>
    <ChangeKey {...p} open={p.at === "key"} />
    {where}
  </>;
}
/** What it is called where a new Paseo begins. */
const HAS_ONE = "My team has an app already";

/** Another signing secret, made in Slack: the line from before is worth nothing then, and everybody pastes the new one once. */
function ChangeKey({ open: opened, ...p }: Page & { open: boolean }) {
  const { kit, v } = p, { theme, compact, t } = kit, [open_, setOpen] = useState(opened), [secret, setSecret] = useState(""), [done, setDone] = useState(false), s = useSend(p), spot = useStay(open_);
  const go = async () => { if (secret.trim() && !s.busy && await s.send({ do: "share-key", secret: secret.trim() }, "slack-key-go")) { setSecret(""); setOpen(false); setDone(true); } };
  return <Section kit={kit} title="The app's key"><SettingsCard testID="slack-change-key">
    {!open_ && <Go kit={kit} first label="Change the key" hint="Do this after you removed somebody, or when the line got into the wrong hands. Everybody else stays in." onPress={() => { setOpen(true); setDone(false); }} testID="slack-key-open" />}
    {(done || open_) && <Pad kit={kit} first={open_}>
    {done && <View testID="slack-key-done" accessibilityLiveRegion="polite" style={{ flexDirection: "row", gap: 8 }}><View style={{ paddingTop: 2 }}><Icon name="Check" size={13} color={theme.colors.statusSuccess} /></View><Text style={[t.meta, { flex: 1, minWidth: 0, color: theme.colors.foreground }]}>The key is changed. Whoever joined with a link gets it by itself. Copy the new line and send it to the others. Until they paste it, what they write in Slack isn't passed on.</Text></View>}
    {open_ && <>
      <Stay at={spot}><Text style={t.label}>Change the key</Text></Stay>
      <Text style={t.meta}>Do this after you removed somebody, or when the line got into the wrong hands. Everybody else stays in. Whoever joined with a link gets the new key by itself, the others paste the new line once.</Text>
      <Lines kit={kit} lines={["Open your app in Slack. Under Basic Information, App Credentials, press Regenerate beside the Signing Secret.", "Copy the new one and paste it here right away. Until then nobody's messages are passed on."]} />
      <View style={row}><Link kit={kit} title="Open your Slack apps" url={v.pages.app} /></View>
      <Secret kit={kit} label="New signing secret" shape="32 letters and digits" value={secret} onChange={x => { setSecret(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} wrong={!!s.wrong} testID="slack-key-secret" />
      {s.wrong && <Warning kit={kit} tone="danger" testID="slack-key-wrong" words={s.wrong} />}
      <View style={row}><Button theme={theme} compact={compact} kind={secret.trim() ? "primary" : "secondary"} title="Change the key" {...s.on("slack-key-go", !secret.trim())} onPress={() => void go()} /><Button theme={theme} compact={compact} title="Close" disabled={s.busy} onPress={() => { setOpen(false); setSecret(""); s.clear(); }} testID="slack-key-close" /></View>
    </>}
    </Pad>}
  </SettingsCard></Section>;
}

/** A newer version of the owner's relay. Stays until they leave the page, to say that it worked. */
export function UpdateRelay(p: Page) {
  const { kit, v } = p, { theme, compact, t } = kit, { update } = v.share, [open_, setOpen] = useState(false), [token, setToken] = useState(""), [sent, setSent] = useState(false), s = useSend(p);
  const go = async () => { if (token.trim() && !s.busy && await s.send({ do: "share-update", token: token.trim() }, "slack-update-go")) { setToken(""); setSent(true); setOpen(false); } };
  if (!update && !sent) return null;
  return <Section kit={kit} title="Your team's relay"><Card kit={kit} testID="slack-update">
    {!update ? <View testID="slack-update-done" accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Icon name="Check" size={13} color={theme.colors.statusSuccess} /><Text style={t.body}>The relay is up to date.</Text></View>
      : update === "settling" ? <View style={{ gap: 6 }}><Busy kit={kit} words="The new version is there. Waiting for Cloudflare to switch to it" /><Text style={t.meta}>That can take a few minutes. You can leave this page.</Text></View>
        : <>
          <View style={{ gap: 2 }}><Text style={t.label}>There is a newer version of the relay</Text><Text style={t.meta}>Your team and the app stay as they are, and waiting messages are kept. Everybody is disconnected for a moment. Cloudflare needs a token for this again.</Text></View>
          {!open_ ? <View style={row}><Button theme={theme} compact={compact} kind="primary" title="Update the relay" onPress={() => setOpen(true)} testID="slack-update-open" /></View> : <>
            <TokenLines kit={kit} v={v} pasted={!!token.trim()} />
            <Secret kit={kit} label="Cloudflare token" shape="Paste it here" value={token} onChange={x => { setToken(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} wrong={!!s.wrong} testID="slack-update-token" />
            {s.wrong && <Warning kit={kit} tone="danger" testID="slack-update-wrong" words={s.wrong} />}
            <View style={row}><Button theme={theme} compact={compact} kind={token.trim() ? "primary" : "secondary"} title="Update the relay" {...s.on("slack-update-go", !token.trim())} onPress={() => void go()} /></View>
            <TokenOver kit={kit} v={v} />
          </>}
        </>}
  </Card></Section>;
}
