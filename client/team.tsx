import { useEffect, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, SettingsSection, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { actRpc, teamLineRpc, type ActInput, type RelayView, type SetupView } from "../shared/setup.ts";
import { appName } from "../shared/slack.ts";
import { Create } from "./create";
import { Button, errorText } from "./kit";
import { Busy, Card, Code, fieldStyle, Lines, Link, open, row, Step, Warning, type Kit } from "./parts";
import type { Page } from "./settings";

/** One Slack app for a whole team, behind a relay (docs/relay.md): joining somebody's, or sharing one. */
export const joining = (v: SetupView): boolean => v.relay?.state === "joining" || v.relay?.state === "is-this-you";
/** Why this computer isn't in it any more. Null: it is, or it isn't known yet. */
export const outWords = (r: RelayView): string | null => r.state === "removed" ? "You aren't in this app any more: somebody took this computer out, or the app was stopped."
  : r.state === "refused" ? r.lastError === "replaced" ? "Another Paseo is connected as this computer. Did you copy its files?" : "This app doesn't know this computer any more. If your team has a new line, leave and join with that one." : null;
export function thrownWords(r: RelayView): string {
  const one = r.thrownAway === 1;
  if (r.why === "signature" && !r.owner) return `${one ? "A message" : `${r.thrownAway} messages`} came that ${one ? "doesn't" : "don't"} fit your team's line, so ${one ? "it wasn't" : "they weren't"} passed on. The key was probably changed. Ask whoever runs the app for the new line and paste it here.`;
  return `${one ? "1 message was" : `${r.thrownAway} messages were`} thrown away: ${r.why === "signature" || r.why === "damaged" || r.why === "question" ? `${one ? "it" : "the last one"} wasn't from Slack, or was changed on the way. ${r.owner && r.why === "signature" ? "Did you change the signing secret in Slack? Then paste the new one below, under Change the key." : r.owner ? "If this goes on, stop the relay and make a new one." : "Ask whoever runs the app about it."}` : `${one ? "it" : "the last one"} was too old, or not meant for you.`}`;
}

/**
 * Sends something with a key in it: with a plain call, because React Query would keep it. True: it was taken. What went
 * wrong is said beside the boxes.
 */
function useSend(p: Page): { busy: boolean; wrong: string | null; send: (a: ActInput) => Promise<boolean>; clear: () => void } {
  const act = useRpc(actRpc), [busy, setBusy] = useState(false), [wrong, setWrong] = useState<string | null>(null);
  return { busy, wrong, clear: () => setWrong(null), send: async a => {
    setBusy(true); setWrong(null);
    try { p.onView(await act(a)); return true; } catch (error) { setWrong(errorText(error)); return false; } finally { setBusy(false); }
  } };
}
/** A masked box for a key. */
function Secret({ kit, label, shape, value, onChange, onSubmit, busy = false, wrong = false, testID }: { kit: Kit; label: string; shape: string; value: string; onChange: (v: string) => void; onSubmit?: () => void; busy?: boolean; wrong?: boolean; testID: string }) {
  return <View style={{ gap: 6, maxWidth: kit.compact ? undefined : 520 }}>
    <Text style={kit.t.body}>{label}</Text>
    <View style={{ flexDirection: "row" }}><TextInput accessibilityLabel={label} testID={testID} value={value} onChangeText={onChange} onSubmitEditing={onSubmit} placeholder={shape} placeholderTextColor={kit.theme.colors.foregroundMuted} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} editable={!busy} maxLength={4000}
      style={[fieldStyle(kit), wrong ? { borderColor: kit.theme.colors.statusDanger } : null]} /></View>
  </View>;
}
const Back = ({ kit, onBack }: { kit: Kit; onBack: () => void }) => <View style={{ ...row, marginBottom: 20 }}><Button theme={kit.theme} compact={kit.compact} kind="ghost" icon="ChevronLeft" title="Back" onPress={onBack} testID="slack-team-back" /></View>;

/** The code, then the question whose account it came from: the relay sees the code, and could let somebody else send it. */
function SayHello(p: Page) {
  const { kit, v, act } = p, { theme, compact, t } = kit, c = theme.colors, r = v.relay!, out = outWords(r);
  const fresh = (title: string, kind: "primary" | "secondary" = "primary") => <Button theme={theme} compact={compact} kind={kind} title={title} loading={act.doing === "code"} onPress={() => act.run({ do: "code" })} testID="slack-new-code" />;
  if (out) return <><Warning kit={kit} words={out} /><View style={row}>{fresh("Get a new code")}</View></>;
  if (r.state === "is-this-you") return <View testID="slack-is-this-you" style={{ borderWidth: 1, borderColor: c.border, borderRadius: 6, padding: 12, gap: 10 }}>
    <View style={{ gap: 2 }}><Text style={t.label}>Is this you?</Text><Text style={t.meta}>The code came from a Slack account. Open it and look whose it is. If it isn't yours, press No. Otherwise somebody else could write to your agents.</Text></View>
    {r.accountUrl && <View style={row}><Link kit={kit} title="Open the account in Slack" url={r.accountUrl} testID="slack-account" /></View>}
    <View style={row}>
      <Button theme={theme} compact={compact} kind="primary" title="Yes, that's me" loading={act.doing === "that-is-me"} onPress={() => act.run({ do: "that-is-me", yes: true })} testID="slack-that-is-me" />
      <Button theme={theme} compact={compact} title="No" disabled={act.doing !== null} onPress={() => act.run({ do: "that-is-me", yes: false })} testID="slack-not-me" />
    </View>
  </View>;
  if (r.state !== "joining") return <View style={{ gap: 6 }}><Busy kit={kit} words="Connecting to the relay" />{r.lastError && <Text style={t.meta}>{r.lastError} It is tried again.</Text>}</View>;
  if (!r.code) return <View style={row}><Text style={[t.meta, { flexShrink: 1 }]}>That code ran out: each one lasts 10 minutes.</Text>{fresh("Get a new code")}</View>;
  return <View style={{ gap: 10 }}>
    <Text style={t.meta}>{v.dmUrl ? "Send this code to the app in Slack, so it knows this computer is yours. It works once, for 10 minutes." : `In Slack, look for ${appName(v.name)} under Apps and send it this code. It works once, for 10 minutes.`}</Text>
    <Code kit={kit} code={r.code} chat={v.dmUrl} />
  </View>;
}

/** Somebody sent a line. Paste it, send the code, and whoever runs the app says yes. */
export function Join({ onBack, ...p }: Page & { onBack: () => void }) {
  const { kit, v, act } = p, { theme, compact, t } = kit, [line, setLine] = useState(""), s = useSend(p), at = v.relay ? 2 : 1;
  const join = async () => { if (line.trim() && !s.busy && await s.send({ do: "join", line: line.trim() })) setLine(""); };
  return <>
    <SettingsSection title="Join your team's app"><Card kit={kit} testID="slack-join">
      <Step kit={kit} n={1} first title="Paste your team's line" state={at === 1 ? "now" : "done"} testID="slack-join-1" hint={at === 1 ? "Whoever set the app up can copy it in their Paseo. You need no Slack admin and no keys." : undefined}
        right={at === 2 ? <Button theme={theme} compact={compact} small kind="ghost" title="Start over" loading={act.doing === "disconnect"} onPress={() => act.run({ do: "disconnect" })} testID="slack-join-over" /> : undefined}>{at === 1 && <>
          <Warning kit={kit} testID="slack-join-trust" words="Whoever runs the app can read what you write to it, and can write to your agents in your name. Join only if you would let them use your computer." />
          <Secret kit={kit} label="The line" shape="paseo-slack-team:…" value={line} onChange={x => { setLine(x); s.clear(); }} onSubmit={() => void join()} busy={s.busy} wrong={!!s.wrong} testID="slack-line" />
          {s.wrong && <Warning kit={kit} tone="danger" testID="slack-join-wrong" words={s.wrong} />}
          <View style={row}><Button theme={theme} compact={compact} kind="primary" title="Join" disabled={!line.trim()} loading={s.busy} onPress={() => void join()} testID="slack-join-go" /></View>
        </>}</Step>
      <Step kit={kit} n={2} title="Say hello" state={at === 2 ? "now" : "later"} testID="slack-join-2">{at === 2 && <>
        {v.relay!.thrownAway > 0 && v.relay!.why === "signature" && <Warning kit={kit} testID="slack-join-old-line" words="A message came that doesn't fit this line. If you just sent the code, ask for a new line: this one is probably old." />}
        <SayHello {...p} /></>}</Step>
      <Step kit={kit} n={3} title="Get their OK" state="later" hint="Whoever runs the app lets you in." />
    </Card></SettingsSection>
    {at === 1 && <Back kit={kit} onBack={onBack} />}
  </>;
}

/** The same app, another key: this computer stays in. */
export function NewLine(p: Page) {
  const { kit } = p, [line, setLine] = useState(""), s = useSend(p), toast = useToast();
  const go = async () => { if (line.trim() && !s.busy && await s.send({ do: "join", line: line.trim() })) { setLine(""); toast.show("The new line is in use."); } };
  return <View style={{ gap: 10 }}>
    <Secret kit={kit} label="The new line" shape="paseo-slack-team:…" value={line} onChange={x => { setLine(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} wrong={!!s.wrong} testID="slack-new-line" />
    {s.wrong && <Warning kit={kit} tone="danger" testID="slack-new-line-wrong" words={s.wrong} />}
    <View style={row}><Button theme={kit.theme} compact={kit.compact} kind={line.trim() ? "primary" : "secondary"} title="Use the new line" disabled={!line.trim()} loading={s.busy} onPress={() => void go()} testID="slack-new-line-go" /></View>
  </View>;
}

/** Whether they went to Slack to make the team's app. Kept while Paseo is open. */
let went = false;
/** The relay on their own Cloudflare account, the Slack app that posts to it, its two keys, and hello. */
export function Share({ onBack, ...p }: Page & { onBack: () => void }) {
  const { kit, v } = p, { theme, compact, t } = kit, { share } = v, r = v.relay, [made, setMade] = useState(went), [keys, setKeys] = useState(false), [stop, setStop] = useState(false);
  const there = share.state === "app" || share.state === "done", at = !there ? 1 : r && !keys ? 4 : !made && !r ? 2 : 3, badSecret = r?.why === "signature" && r.state === "joining";
  const gone = (yes: boolean) => { went = yes; setMade(yes); };
  return <>
    <SettingsSection title="Share one app with your team"><Card kit={kit} testID="slack-share">
      {share.state === "none" && <Text style={t.body}>Your team writes to one Slack app, and each message goes to the Paseo of whoever wrote it. A small program in between, the relay, runs on your own Cloudflare account. As its owner you can read what your team writes to the app, and the messages they use its menu on.</Text>}
      <Step kit={kit} n={1} first={share.state !== "none"} title="Put the relay on Cloudflare" testID="slack-share-1" state={at === 1 ? "now" : "done"}>{at === 1 ? <Place {...p} /> : <TokenOver kit={kit} v={v} now />}</Step>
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
    {share.state === "none" ? <Back kit={kit} onBack={onBack} /> : share.state !== "making" && <View style={{ gap: 12, marginBottom: 20 }}>
      <View style={row}><Button theme={theme} compact={compact} kind="ghost" icon={stop ? "ChevronDown" : "ChevronRight"} title="Stop and delete the relay" onPress={() => setStop(!stop)} testID="slack-share-stop-fold" /></View>
      {stop && <Card kit={kit} testID="slack-share-stop"><StopSharing {...p} /></Card>}
    </View>}
  </>;
}

const TokenLines = ({ kit, v }: { kit: Kit; v: SetupView }) => <>
  <View style={row}><Button theme={kit.theme} compact={kit.compact} kind="primary" icon="ExternalLink" title="Create a Cloudflare token" onPress={() => open(v.share.tokenLink)} testID="slack-cf-open" /></View>
  <Lines kit={kit} lines={["The two permissions are filled in. Press Continue to summary, then Create Token.", "Copy the token. Cloudflare shows it only once."]} />
</>;
/** The plugin keeps no token, but Cloudflare does, and it never ends by itself. `now`: it was used. */
const TokenOver = ({ kit, v, now = false }: { kit: Kit; v: SetupView; now?: boolean }) => <Text style={kit.t.meta} testID="slack-token-over">{now ? "The token isn't needed any more. " : "The token is used once and not kept here. Afterwards, "}<Link kit={kit} title={now ? "Delete it at Cloudflare" : "delete it at Cloudflare"} url={v.share.tokensPage} />.</Text>;
function Place(p: Page) {
  const { kit, v } = p, { theme, compact, t } = kit, { share } = v, [token, setToken] = useState(""), s = useSend(p), sent = useRef("");
  useEffect(() => () => { sent.current = ""; }, []);
  // The box is empty as soon as the token is on its way. It stays here only for the next question: which account.
  const go = async (account?: string) => { const x = token.trim() || sent.current; if (!x || s.busy) return; if (await s.send({ do: "share", token: x, ...(account ? { account } : {}) })) { sent.current = x; setToken(""); } };
  if (share.state === "making") return <Busy kit={kit} words="Putting the relay there" />;
  if (share.state === "starting") return <View style={{ gap: 6 }}><Busy kit={kit} words="It is there. Waiting for its address to answer" /><Text style={t.meta}>A new address can take a few minutes. You can leave this page.</Text></View>;
  const wrong = s.wrong ?? (share.trouble && !share.accounts.length ? `${share.trouble.problem} ${share.trouble.fix}` : null);
  return <>
    <Text style={t.meta}>No Cloudflare account yet? You make one on the same page. The relay is small enough for its free plan.</Text>
    <TokenLines kit={kit} v={v} />
    <Secret kit={kit} label="Cloudflare token" shape="Paste it here" value={token} onChange={x => { setToken(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} wrong={!!wrong} testID="slack-cf-token" />
    {wrong && !s.busy && <Warning kit={kit} tone="danger" testID="slack-share-trouble" words={wrong} />}
    {share.accounts.length > 0 && <View testID="slack-cf-accounts" style={{ gap: 8 }}>
      <Text style={t.label}>Which account gets the relay?</Text>
      {!sent.current && !token.trim() && <Text style={t.meta}>Paste the token again, then choose.</Text>}
      <View style={row}>{share.accounts.map(a => <Button key={a.id} theme={theme} compact={compact} title={a.name} disabled={!sent.current && !token.trim()} loading={s.busy} onPress={() => void go(a.id)} testID={`slack-cf-account-${a.id}`} />)}</View>
    </View>}
    {!share.accounts.length && <View style={row}><Button theme={theme} compact={compact} kind={token.trim() ? "primary" : "secondary"} title="Put the relay on Cloudflare" disabled={!token.trim()} loading={s.busy} onPress={() => void go()} testID="slack-cf-go" /></View>}
    <TokenOver kit={kit} v={v} />
  </>;
}
function AppKeys({ onDone, ...p }: Page & { onDone: () => void }) {
  const { kit, v } = p, { theme, compact, t } = kit, [secret, setSecret] = useState(""), [bot, setBot] = useState(""), s = useSend(p), ready = !!secret.trim() && !!bot.trim();
  const go = async () => { if (ready && !s.busy && await s.send({ do: "share-app", secret: secret.trim(), bot: bot.trim() })) { setSecret(""); setBot(""); onDone(); } };
  return <>
    <Lines kit={kit} lines={["In your new app, under Event Subscriptions, switch on Delayed Events and save. Then Slack brings later what the relay missed.", "Under Install App, press Install, then Allow. Copy the Bot User OAuth Token.", "Under Basic Information, App Credentials, copy the Signing Secret."]} />
    <Text style={t.meta}>Somewhere else in Slack? <Link kit={kit} title="Open your Slack apps" url={v.pages.app} /> and choose this one.</Text>
    <Secret kit={kit} label="Bot token" shape="xoxb-…" value={bot} onChange={x => { setBot(x); s.clear(); }} busy={s.busy} testID="slack-share-bot" />
    <Secret kit={kit} label="Signing secret" shape="32 letters and digits" value={secret} onChange={x => { setSecret(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} testID="slack-share-signing" />
    {s.wrong && <Warning kit={kit} tone="danger" testID="slack-share-wrong" words={s.wrong} />}
    <View style={row}><Button theme={theme} compact={compact} kind="primary" title="Connect it" disabled={!ready} loading={s.busy} onPress={() => void go()} testID="slack-share-connect" /></View>
    <Text style={t.meta}>The bot token goes to the relay. The signing secret never does: with it, every Paseo checks that a message is really from Slack.</Text>
  </>;
}

/** The owner's: the line to send, who asks, and who is in. */
export function People(p: Page) {
  const { kit, v, act } = p, { theme, compact, t } = kit, c = theme.colors, toast = useToast(), ask = useRpc(teamLineRpc), team = v.relay!.team, [sure, setSure] = useState<string | null>(null), [doing, setDoing] = useState<string | null>(null);
  const copy = async () => { try { const { line } = await ask({}); if (line) kit.copy(line); else toast.error("There is no line yet."); } catch (error) { toast.error(errorText(error)); } };
  const run = (device: string, a: ActInput) => { setDoing(device); setSure(null); act.run(a); }, busy = (device: string, what: ActInput["do"]) => act.doing === what && doing === device;
  const line = (key: string, name: string, about: ReactNode, buttons: ReactNode, first: boolean) => <View key={key} testID={`slack-person-${key}`} style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: 10, paddingTop: first ? 0 : 12, borderTopWidth: first ? 0 : 1, borderTopColor: c.border }}>
    <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 2 }}><Text style={t.body} numberOfLines={1}>{name}</Text>{about}</View>{buttons ? <View style={row}>{buttons}</View> : null}</View>;
  return <SettingsSection title="Your team"><View style={{ gap: 12 }}>
    {!!team?.asking.length && <Card kit={kit} testID="slack-asking">
      {team.asking.map((a, n) => line(a.device, `${a.name} wants to join`, <Text style={t.meta}><Link kit={kit} title="See whose Slack account it is" url={a.url} /> before you let them in.{a.replaces ? ` This replaces their computer ${a.replaces.name}, in since ${day(a.replaces.since)}. If they didn't tell you about it, ask them first.` : ""}</Text>, <>
        <Button theme={theme} compact={compact} kind="primary" title="Let them in" loading={busy(a.device, "approve")} disabled={act.doing !== null} onPress={() => run(a.device, { do: "approve", device: a.device, user: a.user })} testID="slack-approve" />
        <Button theme={theme} compact={compact} title="Not now" loading={busy(a.device, "remove")} disabled={act.doing !== null} onPress={() => run(a.device, { do: "remove", device: a.device })} testID="slack-refuse" /></>, n === 0))}
    </Card>}
    <Card kit={kit} testID="slack-invite">
      <View style={{ gap: 2 }}><Text style={t.label}>Invite somebody</Text><Text style={t.meta}>Everybody pastes the same line in their own Paseo, in Settings, Slack, under Join it. You let each of them in here. There is a key in it, so send it to people directly, not to a channel.</Text></View>
      <View style={row}><Button theme={theme} compact={compact} kind={team?.asking.length ? "secondary" : "primary"} icon="Copy" title="Copy the line" onPress={() => void copy()} testID="slack-copy-line" /></View>
      <ChangeKey {...p} />
    </Card>
    <Card kit={kit} testID="slack-people">{!team ? <Busy kit={kit} words="Asking the relay who is in" />
      : [...team.people].sort((a, b) => Number(b.owner) - Number(a.owner) || a.name.localeCompare(b.name)).map((m, n) => line(m.device, m.name, sure === m.device ? <Text style={t.meta} testID="slack-remove-what">They keep your team's line, with the key in it. After removing them, change the key above, so it is worth nothing to them.</Text> : <Text style={t.meta}>{m.owner ? "You" : m.connected ? "Connected" : "Away. Messages wait up to a day."}{m.owner ? null : <>{"  "}<Link kit={kit} title="Slack account" url={m.url} /></>}</Text>,
        m.owner ? null : sure === m.device
          ? <><Button theme={theme} compact={compact} kind="primary" title="Yes, remove" onPress={() => run(m.device, { do: "remove", device: m.device })} testID="slack-remove-yes" /><Button theme={theme} compact={compact} title="Keep" onPress={() => setSure(null)} /></>
          : <Button theme={theme} compact={compact} title="Remove" accessibilityLabel={`Remove ${m.name}`} loading={busy(m.device, "remove")} disabled={act.doing !== null} onPress={() => setSure(m.device)} testID="slack-remove" />, n === 0))}</Card>
  </View></SettingsSection>;
}

const day = (ms: number) => { const d = new Date(ms); return d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) }); };
/** Another signing secret, made in Slack: the line from before is worth nothing then, and everybody pastes the new one once. */
function ChangeKey(p: Page) {
  const { kit, v } = p, { theme, compact, t } = kit, [open_, setOpen] = useState(false), [secret, setSecret] = useState(""), [done, setDone] = useState(false), s = useSend(p);
  const go = async () => { if (secret.trim() && !s.busy && await s.send({ do: "share-key", secret: secret.trim() })) { setSecret(""); setOpen(false); setDone(true); } };
  return <View style={{ gap: 10 }} testID="slack-change-key">
    <View style={row}><Button theme={theme} compact={compact} kind="ghost" icon={open_ ? "ChevronDown" : "ChevronRight"} title="Change the key" onPress={() => { setOpen(!open_); setDone(false); }} testID="slack-key-open" /></View>
    {done && <View testID="slack-key-done" accessibilityLiveRegion="polite" style={{ flexDirection: "row", gap: 8 }}><View style={{ paddingTop: 2 }}><Icon name="Check" size={13} color={theme.colors.statusSuccess} /></View><Text style={[t.meta, { flex: 1, minWidth: 0, color: theme.colors.foreground }]}>The key is changed. Copy the new line and send it to everybody. Until they paste it, what they write in Slack isn't passed on.</Text></View>}
    {open_ && <>
      <Text style={t.meta}>Do this after you removed somebody, or when the line got into the wrong hands. Everybody else stays in and pastes the new line once.</Text>
      <Lines kit={kit} lines={["Open your app in Slack. Under Basic Information, App Credentials, press Regenerate beside the Signing Secret.", "Copy the new one and paste it here right away. Until then nobody's messages are passed on."]} />
      <View style={row}><Link kit={kit} title="Open your Slack apps" url={v.pages.app} /></View>
      <Secret kit={kit} label="New signing secret" shape="32 letters and digits" value={secret} onChange={x => { setSecret(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} wrong={!!s.wrong} testID="slack-key-secret" />
      {s.wrong && <Warning kit={kit} tone="danger" testID="slack-key-wrong" words={s.wrong} />}
      <View style={row}><Button theme={theme} compact={compact} kind={secret.trim() ? "primary" : "secondary"} title="Change the key" disabled={!secret.trim()} loading={s.busy} onPress={() => void go()} testID="slack-key-go" /></View>
    </>}
  </View>;
}

/** A newer version of the owner's relay. Stays until they leave the page, to say that it worked. */
export function UpdateRelay(p: Page) {
  const { kit, v } = p, { theme, compact, t } = kit, { update } = v.share, [open_, setOpen] = useState(false), [token, setToken] = useState(""), [sent, setSent] = useState(false), s = useSend(p);
  const go = async () => { if (token.trim() && !s.busy && await s.send({ do: "share-update", token: token.trim() })) { setToken(""); setSent(true); setOpen(false); } };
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
            <View style={row}><Button theme={theme} compact={compact} kind={token.trim() ? "primary" : "secondary"} title="Update the relay" disabled={!token.trim()} loading={s.busy} onPress={() => void go()} testID="slack-update-go" /></View>
            <TokenOver kit={kit} v={v} />
          </>}
        </>}
  </Card></SettingsSection>;
}

/** Gone at Cloudflare, or only forgotten here when nobody has the account any more. */
export function StopSharing(p: Page) {
  const { kit, v } = p, { theme, compact, t } = kit, [token, setToken] = useState(""), [forget, setForget] = useState(false), s = useSend(p);
  const stop = async (x: string | null) => { if (!s.busy && await s.send({ do: "share-stop", token: x })) { went = false; setToken(""); } };
  return <View style={{ gap: 12 }}>
    <View style={{ gap: 2 }}><Text style={t.label}>Stop and delete the relay</Text><Text style={t.meta}>Nobody on your team can use the app after that, and what still waits is dropped. The app itself stays in Slack. Cloudflare needs a token for this again.</Text></View>
    <TokenLines kit={kit} v={v} />
    <Secret kit={kit} label="Cloudflare token" shape="Paste it here" value={token} onChange={x => { setToken(x); s.clear(); }} busy={s.busy} wrong={!!s.wrong} testID="slack-stop-token" />
    {s.wrong && <Warning kit={kit} tone="danger" testID="slack-stop-wrong" words={s.wrong} />}
    <TokenOver kit={kit} v={v} />
    <View style={row}>
      <Button theme={theme} compact={compact} title="Stop and delete it" disabled={!token.trim()} loading={s.busy && !forget} onPress={() => void stop(token.trim())} testID="slack-stop-go" />
      {!forget && <Button theme={theme} compact={compact} kind="ghost" title="I can't get a token" onPress={() => setForget(true)} testID="slack-stop-forget" />}
    </View>
    {forget && <View style={{ gap: 8 }}><Text style={t.meta}>{`No token? Then only this Paseo forgets it. The relay${v.share.host ? ` ${v.share.host.split(".")[0]}` : ""} stays on Cloudflare and keeps passing on messages until you delete it there, under Workers & Pages.`}</Text>
      <View style={row}><Button theme={theme} compact={compact} title="Only forget it here" loading={s.busy} onPress={() => void stop(null)} testID="slack-stop-forget-yes" /></View></View>}
  </View>;
}
