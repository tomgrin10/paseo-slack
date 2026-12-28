import { useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSelect, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actRpc, pasteRpc, setupRpc, type ActInput, type SetupView } from "../shared/setup.ts";
import { appName, PRODUCT } from "../shared/slack.ts";
import { nameNote, noNameAsk, slackName } from "../shared/slack-setup/index.mjs";
import { Button, errorText } from "./kit";
import { Keys } from "./keys";
import { Agents } from "./agents";
import { AppTokenDrawing, InstallDrawing } from "./drawings";
import { Busy, Card, codeText, fieldStyle, Lines, Link, open, row, Step, useKit, Warning, type Kit } from "./parts";
import { Picture } from "./picture";

const KEY = ["slack", "setup"];
const NOBODY = "", AGENT = "agent", PICK = "pick";
type Act = { run: (a: ActInput) => void; /** What is being done now. */ doing: ActInput["do"] | null };
type Page = { kit: Kit; v: SetupView; act: Act; onView: (v: SetupView) => void };

/** Everything about Slack on one page: moving an app here, or making one in four steps, one open at a time; then who gets the messages. */
export function SettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const kit = useKit(theme, layout.compact), toast = useToast(), cache = useQueryClient();
  const read = useRpc(setupRpc), act = useRpc(actRpc);
  const page = useQuery({
    queryKey: KEY, queryFn: () => read({}), staleTime: 0, retry: false, refetchOnWindowFocus: true,
    refetchInterval: q => {
      const v = q.state.data;
      if (!v) return 5_000;
      if (v.move.state === "moving" || v.move.state === "returning") return 1_000;
      if (!v.connected) return false;
      return v.code?.state === "open" || v.state !== "connected" && v.state !== "unauthorized" ? 1_500 : v.waiting.count || v.waiting.refused || v.menuNeeds ? 5_000 : 20_000;
    },
  });
  const onView = (v: SetupView) => cache.setQueryData(KEY, v);
  const change = useMutation({ mutationFn: (a: ActInput) => act(a), onSuccess: onView, onError: error => { toast.error(errorText(error)); void page.refetch(); } });
  const v = page.data;
  if (!v) return page.error
    ? <Card kit={kit}><Warning kit={kit} words={`Couldn't read the Slack setup: ${errorText(page.error)}`} /><Button theme={theme} compact={kit.compact} title="Try again" loading={page.isFetching} onPress={() => void page.refetch()} /></Card>
    : <Busy kit={kit} words="Loading" />;
  const p: Page = { kit, v, onView, act: { run: a => change.mutate(a), doing: change.isPending ? change.variables.do : null } };
  const again = async () => { try { onView(await read({ fresh: true })); } catch (error) { toast.error(errorText(error)); } };
  return <View style={{ gap: 20 }}>
    {v.move.state === "moving" || v.move.state === "returning" ? <Moving {...p} /> : v.connected ? <Connected {...p} /> : <SetUp {...p} again={again} />}
  </View>;
}

function Moving({ kit, v }: Page) {
  const back = v.move.state === "returning";
  return <SettingsSection title={back ? `Going back to ${v.move.name}` : "Moving here"}><Card kit={kit} testID="slack-moving">
    <Busy kit={kit} words={back ? `${v.move.name} is taking the Slack app back.` : `Taking over the Slack app from ${v.move.name}.`} />
    <Text style={kit.t.meta}>{back ? "If that doesn't work, it stays here." : `If that doesn't work, it goes back to ${v.move.name} by itself within two minutes.`} What you write in Slack meanwhile isn't lost.</Text>
  </Card></SettingsSection>;
}

/** Nothing is connected: the app another plugin has, or a new one. */
function SetUp({ again, ...p }: Page & { again: () => Promise<void> }) {
  const { kit, v, act } = p, { t, theme, compact } = kit, m = v.move, [looking, setLooking] = useState(false), [fresh, setFresh] = useState(false);
  const look = <Button theme={theme} compact={compact} title="Look again" loading={looking} onPress={() => { setLooking(true); void again().finally(() => setLooking(false)); }} testID="slack-look-again" />;
  const there = m.state !== "none";
  const started = v.boxes.app === "checked" || v.boxes.bot === "checked";
  return <>
    {there && <SettingsSection title={m.state === "unasked" ? m.name! : `Your Slack app is in ${m.name}`}><Card kit={kit} testID="slack-move">
      {m.state === "old" ? <><Text style={t.body}>Update {m.name} first. Then its Slack app can move here with one press.</Text><View style={row}>{look}</View></>
        : m.state === "unasked" ? <><Text style={t.body}>{m.name} didn't answer, so I can't tell whether it has a Slack app.</Text><View style={row}>{look}</View></>
          : <>
            {m.state === "failed" && <Warning kit={kit} words={`The move didn't work. ${m.why ?? ""}`.trim()} testID="slack-move-failed" />}
            <Text style={t.body}>{m.team ? `It is connected to ${m.team}. ` : ""}Move it here and other plugins can use the same app. Your chat in Slack stays, and {m.name} keeps answering in it.</Text>
            <Text style={t.meta}>It takes a few seconds. If it doesn't work, it goes back by itself. You can also move it back later.</Text>
            <View style={row}><Button theme={theme} compact={compact} kind="primary" title={m.state === "failed" ? "Try again" : "Move Slack here"} loading={act.doing === "move"} onPress={() => act.run({ do: "move" })} testID="slack-move-here" /></View>
          </>}
    </Card></SettingsSection>}
    {there && !fresh && !started
      ? <View style={{ ...row, marginBottom: 20 }}><Button theme={theme} compact={compact} kind="ghost" icon="ChevronRight" title="Make a new Slack app instead" onPress={() => setFresh(true)} testID="slack-new-app" /></View>
      : <SettingsSection title={there ? "A new Slack app" : "Set up Slack"}><Guide {...p} /></SettingsSection>}
  </>;
}

/** Whether they went to Slack to make the app: nothing here can know whether they did it. Kept while Paseo is open. */
let went = false;
/** The four steps: the one they are at is open, the others are one line. The first token carries the app's id, so from then on every button opens that app's own page. */
function Guide(p: Page) {
  const { kit, v } = p, { theme, compact, t } = kit, toast = useToast(), send = useRpc(pasteRpc), [made, setMade] = useState(went);
  const has = { app: v.connected || v.boxes.app === "checked", bot: v.connected || v.boxes.bot === "checked" }, proven = has.app || has.bot;
  const at = !proven && !made ? 1 : !has.app ? 2 : !has.bot ? 3 : 4;
  const go = () => { went = true; setMade(true); }, back = () => { went = false; setMade(false); };
  const change = (box: "app" | "bot") => v.connected ? undefined : <Button theme={theme} compact={compact} small kind="ghost" title="Change" accessibilityLabel={box === "app" ? "Change the app-level token" : "Change the bot token"} testID={`slack-change-${box}`}
    onPress={() => void send({ box, text: null }).then(r => p.onView(r.view), error => toast.error(errorText(error)))} />;
  const beside = (words: React.ReactNode, drawing: React.ReactNode) => <View style={{ flexDirection: compact ? "column" : "row", gap: compact ? 12 : 20, alignItems: compact ? "stretch" : "flex-start" }}><View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 10 }}>{words}</View>{drawing}</View>;
  return <Card kit={kit} testID="slack-steps">
    <Step kit={kit} n={1} first title="Make the app" testID="slack-step-1" state={at === 1 ? "now" : proven ? "done" : "past"} hint={at === 1 ? "Slack opens with everything filled in. Pick your workspace there, then press Next and Create." : undefined}
      right={at > 1 && !proven ? <Button theme={theme} compact={compact} small kind="ghost" title="Back to it" onPress={back} testID="slack-step-back" /> : undefined}>{at === 1 && <Create {...p} onGone={go} />}</Step>
    <Step kit={kit} n={2} title="Get the app-level token" testID="slack-step-2" state={has.app ? "done" : at === 2 ? "now" : "later"} right={has.app ? change("app") : undefined}>{at === 2 && <>
      {beside(<><Lines kit={kit} lines={["In your new app, under Basic Information, scroll to App-Level Tokens. Press Generate Token and Scopes.", "Give it any name, press Add Scope and choose connections:write. Then press Generate.", "Copy the token."]} />
        <Text style={t.meta}>Somewhere else in Slack? <Link kit={kit} title="Open your Slack apps" url={v.pages.appLevelTokens} /> and choose this one.</Text></>, <AppTokenDrawing kit={kit} />)}
      <Keys kit={kit} v={v} onView={p.onView} only="app" bare /></>}</Step>
    <Step kit={kit} n={3} title="Install it and get the bot token" testID="slack-step-3" state={has.bot ? "done" : at === 3 ? "now" : "later"} right={has.bot ? change("bot") : undefined}>{at === 3 && <>
      {beside(<><View style={row}><Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title="Open Install App" onPress={() => open(v.pages.install)} testID="slack-open-install" /></View>
        <Lines kit={kit} lines={["Press Install, then Allow.", "Copy the Bot User OAuth Token."]} />
        <Text style={t.meta}>Does it say Request to Install? Press that. Once an admin of your workspace has said yes, install it on the same page.</Text></>, <InstallDrawing kit={kit} />)}
      <Keys kit={kit} v={v} onView={p.onView} only="bot" bare /></>}</Step>
    <Step kit={kit} n={4} title="Say hello" testID="slack-step-4" state={at === 4 ? "now" : "later"}>{at === 4 && (v.connected ? <>{v.state !== "connected" && <Status kit={kit} v={v} />}<Hello {...p} /></> : <Busy kit={kit} words="Connecting to Slack" />)}</Step>
  </Card>;
}
/** One line: how the connection is. */
function Status({ kit, v }: { kit: Kit; v: SetupView }) {
  const c = kit.theme.colors, s = stateOf(v);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
    {v.state === "off" ? <Busy kit={kit} words={s.words} style={kit.t.body} />
      : <><View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: s.tone === "ok" ? c.statusSuccess : s.tone === "bad" ? c.statusWarning : c.foregroundMuted }} /><Text accessibilityLiveRegion="polite" style={[kit.t.body, { flex: 1, minWidth: 0 }]}>{s.words}</Text></>}
  </View>;
}

const NAME_MS = 400;
const ASK = noNameAsk(PRODUCT);
/** Step 1: the name, the button that opens Slack with all of it filled in, and the same as text. Without a name the button asks first, in its own place. */
function Create({ kit, v, onView, onGone }: Page & { /** They are on their way to Slack, or say that they made it. */ onGone: () => void }) {
  const { theme, compact, t } = kit, c = theme.colors, toast = useToast(), act = useRpc(actRpc);
  const [typed, setTyped] = useState<string | null>(null), [text, setText] = useState(false), [asking, setAsking] = useState(false), field = useRef<{ focus(): void } | null>(null);
  const save = useMutation({ mutationFn: (name: string) => act({ do: "name", name }), onSuccess: onView, onError: error => toast.error(errorText(error)) });
  // The link and the text wait until they hold the name that was typed.
  const saved = typed === null || save.isSuccess && save.variables === typed;
  const now = () => { if (!saved && !save.isPending) save.mutate(typed!); };
  const due = !saved && !save.isPending && !(save.isError && save.variables === typed);
  useEffect(() => { if (!due) return; const timer = setTimeout(now, NAME_MS); return () => clearTimeout(timer); }, [typed, due]);
  const name = typed ?? v.name, nameless = !slackName(name), note = nameNote(PRODUCT, name);
  const create = () => { setAsking(false); open(v.createLink); onGone(); };
  return <>
    <View style={{ gap: 6 }}>
      <Text style={t.meta}>Name on the app</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: compact ? undefined : 360 }}>
        <Text style={[t.body, { color: c.foregroundMuted }]}>{PRODUCT} (</Text>
        <TextInput ref={field as never} accessibilityLabel="Name on the app" value={name} onChangeText={setTyped} onBlur={now} onSubmitEditing={now} maxLength={80} placeholder="your name" placeholderTextColor={c.foregroundMuted} autoCorrect={false} style={fieldStyle(kit)} />
        <Text style={[t.body, { color: c.foregroundMuted }]}>)</Text>
      </View>
      {note && <Text accessibilityLiveRegion="polite" testID="slack-name-note" style={t.meta}>{note}</Text>}
    </View>
    {asking && nameless && <View accessibilityLiveRegion="polite" testID="slack-no-name" style={{ borderWidth: 1, borderColor: c.border, borderRadius: 6, padding: 12, gap: 10 }}>
      <View style={{ gap: 2 }}><Text style={t.label}>{ASK.title}</Text><Text style={t.meta}>{ASK.why}</Text></View>
      <View style={row}>
        <Button theme={theme} compact={compact} kind="primary" title={ASK.back} onPress={() => { setAsking(false); field.current?.focus(); }} testID="slack-add-name" />
        <Button theme={theme} compact={compact} icon="ExternalLink" title={ASK.create} disabled={!saved} onPress={create} testID="slack-create-nameless" />
      </View>
    </View>}
    <View style={row}>
      {!(asking && nameless) && <Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title="Create your Slack app" disabled={!saved} onPress={() => nameless ? setAsking(true) : create()} testID="slack-create" />}
      <Button theme={theme} compact={compact} kind="ghost" icon={text ? "ChevronDown" : "ChevronRight"} title="Paste it into Slack instead" onPress={() => setText(!text)} testID="slack-manifest-fold" />
      <Button theme={theme} compact={compact} kind="ghost" title="I made it already" onPress={onGone} testID="slack-made" />
    </View>
    {text && <Manifest kit={kit} text={v.manifest} ready={saved} hint="In Slack: Create New App, From a manifest. Paste this there." />}
  </>;
}
function Manifest({ kit, text, hint, ready = true }: { kit: Kit; text: string; hint: string; ready?: boolean }) {
  const { theme, compact, t } = kit, c = theme.colors;
  return <View testID="slack-manifest" style={{ borderWidth: 1, borderColor: c.border, borderRadius: 6, padding: 10, gap: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Text style={[t.meta, { flex: 1, minWidth: 0 }]}>{hint}</Text><Button theme={theme} compact={compact} icon="Copy" title="Copy" disabled={!ready} onPress={() => kit.copy(text)} testID="slack-manifest-copy" /></View>
    <ScrollView style={{ maxHeight: 168 }} nestedScrollEnabled><Text selectable style={codeText(kit)}>{text}</Text></ScrollView>
  </View>;
}

const REASON: Record<string, string> = { ratelimited: "Slack is limiting requests.", rate_limited: "Slack is limiting requests.", server_error: "Slack is having trouble.", network: "Slack can't be reached from this computer.", closed: "The connection closed.", no_hello: "Slack didn't open the connection." };
function stateOf(v: SetupView): { words: string; tone: "ok" | "wait" | "bad" } {
  const team = v.team ?? "Slack";
  switch (v.state) {
    case "connected": return { words: v.person ? `Connected to ${team}. It answers only you.` : `Connected to ${team}. One step is left.`, tone: v.person ? "ok" : "wait" };
    case "unauthorized": return { words: `${team} refused a token. Paste a new one below.`, tone: "bad" };
    case "backoff": return { words: `Reconnecting to ${team}. ${v.reason && REASON[v.reason] || v.lastError || ""}`.trim(), tone: "bad" };
    case "held": return { words: "Not connected: another plugin has this app at the moment.", tone: "bad" };
    default: return { words: `Connecting to ${team}`, tone: "wait" };
  }
}
const ago = (at: number) => { const m = Math.max(1, Math.round((Date.now() - at) / 60_000)); return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };

function Connected(p: Page) {
  const { kit, v, act } = p, { theme, compact } = kit, refused = v.boxes.app === "refused" ? "app" : v.boxes.bot === "refused" ? "bot" : null;
  const [details, setDetails] = useState(false), [picking, setPicking] = useState(false), [picture, setPicture] = useState(false);
  const getsChat = v.offers.filter(o => o.chat), getsMenu = v.offers.filter(o => o.menu);
  /** Whoever is chosen stays in the list, also while that plugin isn't running. */
  const options = (list: { plugin: string; label: string }[], chosen: SetupView["menu"], more: { label: string; value: string }[] = []) => [
    ...list.map(o => ({ label: o.label, value: o.plugin })), ...(chosen && !list.some(o => o.plugin === chosen.plugin) ? [{ label: `${chosen.label} (not running)`, value: chosen.plugin }] : []), ...more, { label: "Nobody", value: NOBODY }];
  const agent = v.chat?.agent ? v.chat : null, plugin = v.chat?.plugin ? { ...v.chat, plugin: v.chat.plugin } : null;
  const whoGets = options(getsChat, plugin, [...(agent ? [{ label: agent.there ? agent.label : `${agent.label} (archived)`, value: AGENT }] : []), { label: agent ? "Another agent" : "An agent", value: PICK }]);
  const choose = (to: string) => { setPicking(to === PICK); if (to !== PICK && to !== AGENT) act.run({ do: "chat", plugin: to || null }); };
  return <>
    {!v.person && !refused ? <SettingsSection title="Set up Slack"><Guide {...p} /></SettingsSection> : <SettingsSection title="Slack"><Card kit={kit} testID="slack-status">
      <View style={{ ...row, flexWrap: compact ? "wrap" : "nowrap" }}>
        <View style={{ flex: 1, minWidth: compact ? "100%" : 0 }}><Status kit={kit} v={v} /></View>
        {v.person && v.dmUrl && !refused && <Button theme={theme} compact={compact} icon="ExternalLink" title="Open the chat" onPress={() => open(v.dmUrl!)} testID="slack-open-dm" />}
      </View>
      {v.others && v.state === "connected" && <Warning kit={kit} testID="slack-others" words="Another program is connected to this app with the same tokens, so some of your messages go there. Disconnect it there, or make new tokens in Slack." />}
      {v.waiting.count > 0 && <Warning kit={kit} testID="slack-waiting" words={`${v.waiting.count === 1 ? "1 message has been waiting" : `${v.waiting.count} messages wait, the oldest`} for ${ago(v.waiting.oldest!)}. ${v.waiting.who ? `${v.waiting.who}, whose thread it is in, hasn't taken it yet.` : v.chat ? v.chat.there ? `${v.chat.label} hasn't taken ${v.waiting.count === 1 ? "it" : "them"} yet.` : v.chat.agent ? `${v.chat.label} is archived. Choose somebody else below.` : `${v.chat.label} isn't running.` : "Choose below who gets your messages."}`} />}
      {v.waiting.refused > 0 && <Warning kit={kit} testID="slack-refused" words={`${v.waiting.refuser ?? v.chat?.label ?? "Nobody"} refused ${v.waiting.refused === 1 ? "1 message" : `${v.waiting.refused} messages`}. ${v.waiting.refused === 1 ? "It is" : "They are"} kept and tried again now and then.`} />}
      {v.waiting.refused > 0 && <View style={row}><Button theme={theme} compact={compact} title={v.waiting.refused === 1 ? "Stop trying it" : "Stop trying them"} loading={act.doing === "let-go"} onPress={() => act.run({ do: "let-go" })} testID="slack-let-go" /></View>}
      {refused && <Keys kit={kit} v={v} onView={p.onView} only={refused} />}
      {!refused && v.code && <Hello {...p} />}
    </Card></SettingsSection>}

    {v.person && <SettingsSection title="What arrives from Slack"><View style={{ gap: 12 }}>
      <SettingsCard><Stack on={compact} value={picking ? "" : v.chat?.label ?? ""}><SettingsSelect testID="slack-chat" label="Your messages go to" hint={v.chat ? "It answers in the same thread. If you change this, a thread stays with whoever is in it." : "Whoever you pick answers in the same thread. What you write is kept until then."} value={picking ? PICK : agent ? AGENT : plugin?.plugin ?? NOBODY} options={whoGets} disabled={act.doing !== null} onValueChange={choose} /></Stack></SettingsCard>
      {picking && <Agents kit={kit} now={agent?.agent ?? null} busy={act.doing === "chat"} onPick={id => { act.run({ do: "chat", plugin: null, agent: id }); setPicking(false); }} onClose={() => setPicking(false)} />}
      {(getsMenu.length > 0 || v.menu) && <SettingsCard><Stack on={compact} value={v.menu?.label ?? ""}><SettingsSelect testID="slack-menu" label="The message menu goes to" hint="Send to Paseo, under a message's three dots in Slack. Only you can use it." value={v.menu?.plugin ?? NOBODY} options={options(getsMenu, v.menu)} disabled={act.doing !== null} onValueChange={plugin => act.run({ do: "menu", plugin: plugin || null })} /></Stack></SettingsCard>}
    </View></SettingsSection>}
    {v.menuNeeds && <MenuNeeds {...p} />}

    <View style={{ gap: 12, marginBottom: 20 }}>
      {v.person && !refused && <><View style={row}><Button theme={theme} compact={compact} kind="ghost" icon={picture ? "ChevronDown" : "ChevronRight"} title="Give it a picture" onPress={() => setPicture(!picture)} testID="slack-picture-fold" /></View>
        {picture && <Picture kit={kit} v={v} />}</>}
      <View style={row}><Button theme={theme} compact={compact} kind="ghost" icon={details ? "ChevronDown" : "ChevronRight"} title={details ? "Less" : "Tokens, moving and disconnecting"} onPress={() => setDetails(!details)} testID="slack-details" /></View>
      {details && <Details {...p} refused={refused !== null} />}
    </View>
  </>;
}

/** On a phone Paseo puts a select under its words only when both don't fit in one line. With a short value they just fit, in a column of words. A narrower row never has room for both. */
const Stack = ({ on, value, children }: { on: boolean; value: string; children: React.ReactNode }) => <View style={on && value.length < 24 ? { width: value.length < 10 ? 250 : 300, maxWidth: "100%" } : undefined}>{children}</View>;

/** The one-time code. Whoever sends it to the app is the one it answers. */
function Hello({ kit, v, act }: Page) {
  const { theme, compact, t } = kit, code = v.code?.state === "open" ? v.code.code : null, left = v.code?.left ?? null;
  const fresh = <Button theme={theme} compact={compact} kind={code ? "secondary" : "primary"} title="Get a new code" loading={act.doing === "code"} onPress={() => act.run({ do: "code" })} testID="slack-new-code" />;
  if (!code) return <View style={row}><Text style={[t.meta, { flexShrink: 1 }]}>{v.code ? "That code ran out: each one lasts 10 minutes." : "You send your app a short code, so it knows it's you."}</Text>{fresh}</View>;
  return <View style={{ gap: 10 }}>
    <Text style={t.meta}>Send this code to your app in Slack, so it knows it's you. It works once, for 10 minutes.</Text>
    <Text selectable accessibilityLabel={code.split("").join(" ")} testID="slack-code" style={{ ...codeText(kit), fontSize: 28, lineHeight: 36, letterSpacing: 6, fontWeight: "700" }}>{code}</Text>
    <View style={row}>
      <Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title="Copy it and open the chat" onPress={() => { kit.copy(code); if (v.dmUrl) open(v.dmUrl); }} testID="slack-code-open" />
      <Busy kit={kit} words="Waiting for your message" />
    </View>
    {left !== null && <Warning kit={kit} testID="slack-code-wrong" words={left ? `A wrong code arrived. Whoever sent it has ${left} ${left === 1 ? "try" : "tries"} left.` : "Someone sent five wrong codes, so this one no longer works for them. If that was you, get a new one."} />}
    {left === 0 && <View style={row}>{fresh}</View>}
  </View>;
}

/** The message menu needs one more permission than the app has. Nothing changes until it is there. */
function MenuNeeds({ kit, v, act }: Page) {
  const { theme, compact, t } = kit;
  return <SettingsSection title="One more permission for the message menu"><Card kit={kit} testID="slack-menu-needs">
    <Text style={t.body}>Your app keeps working as it is until this is done. A workspace admin may have to approve it.</Text>
    <Step kit={kit} n={1} first title="Give the app its new text" hint="Open the app's page in Slack, choose App Manifest in the list, replace what is there with this, and save." state="now">
      <View style={row}><Link kit={kit} title="Open the app's page" url={v.pages.app} testID="slack-app-page" /></View>
      <Manifest kit={kit} text={v.manifest} hint={`The app's new text. It names the app ${appName(v.name)}.`} />
    </Step>
    <Step kit={kit} n={2} title="Install it again" hint="Slack asks for this when you save. If it shows a new bot token then, paste it below, under Tokens." state="now">
      <View style={row}><Link kit={kit} title="Open Install App" url={v.pages.install} /></View>
    </Step>
    <View style={row}><Button theme={theme} compact={compact} title="Look again" loading={act.doing === "check"} onPress={() => act.run({ do: "check" })} testID="slack-check" /><Text style={[t.meta, { flexShrink: 1 }]}>This goes away by itself once Slack says the permission is there.</Text></View>
  </Card></SettingsSection>;
}

function Details({ refused, ...p }: Page & { refused: boolean }) {
  const { kit, v, act } = p, { theme, compact, t } = kit, [sure, setSure] = useState(false), m = v.move;
  const part = (label: string, hint: string, button: React.ReactNode) => <View style={{ gap: 8 }}><View style={{ gap: 2 }}><Text style={t.label}>{label}</Text><Text style={t.meta}>{hint}</Text></View><View style={row}>{button}</View></View>;
  return <Card kit={kit} testID="slack-details-open">
    <View style={{ gap: 18 }}>
      {!refused && <Keys kit={kit} v={v} onView={p.onView} />}
      {v.person && part("Someone else", "The app answers one person. With a new code, whoever sends it takes your place.", <Button theme={theme} compact={compact} title="Get a new code" loading={act.doing === "code"} onPress={() => act.run({ do: "code" })} testID="slack-other-person" />)}
      {m.state === "moved" && part(`Back to ${m.name}`, `${m.why ? `${m.why} ` : ""}This app came from ${m.name}. It can have it again. Your chat in Slack stays.`, <Button theme={theme} compact={compact} title={`Use Slack in ${m.name} again`} loading={act.doing === "move-back"} onPress={() => act.run({ do: "move-back" })} testID="slack-move-back" />)}
      {part("Disconnect", "Deletes both tokens here and forgets who you are. What still waits is dropped. The app itself stays in Slack.", sure
        ? <><Button theme={theme} compact={compact} kind="primary" title="Yes, disconnect" loading={act.doing === "disconnect"} onPress={() => act.run({ do: "disconnect" })} testID="slack-disconnect-yes" /><Button theme={theme} compact={compact} title="Keep it" onPress={() => setSure(false)} /></>
        : <Button theme={theme} compact={compact} icon="Unplug" title="Disconnect" onPress={() => setSure(true)} testID="slack-disconnect" />)}
    </View>
  </Card>;
}
