import { useState } from "react";
import { Text, View } from "react-native";
import { useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actNextRpc, actRpc, appsRpc, pasteRpc, setupRpc, type ActInput, type AppsDo, type PageView, type SetupView } from "../shared/setup.ts";
import { appName } from "../shared/slack.ts";
import { Button, errorText } from "./kit";
import { Keys } from "./keys";
import { Agents } from "./agents";
import { FirstMessage, Other, SettingUp, type Beside } from "./beside";
import { Create, Manifest } from "./create";
import { AppTokenDrawing, InstallDrawing } from "./drawings";
import { Busy, Card, Code, Lines, Link, open, row, Step, useKit, Warning, type Kit } from "./parts";
import { Picture } from "./picture";
import { pressed } from "./press";
import { InviteAgain } from "./invite";
import { Gone, KeyLeft } from "./quick";
import { RunsIn } from "./where";
import { Join, joining, NewLine, outWords, People, Share, StopSharing, thrownWords, UpdateRelay } from "./team";

const KEY = ["slack", "setup"];
const NOBODY = "", AGENT = "agent", PICK = "pick";
type Act = { /** `id`: the button it came from. */ run: (a: ActInput, id?: string) => void; /** The button of what is being done now. */ doing: string | null; /** A button that does this. */ on: (id: string, a: ActInput) => { loading: boolean; disabled: boolean; onPress: () => void } };
export type Page = { kit: Kit; v: SetupView; act: Act; onView: (v: PageView) => void; /** It is about the new app, set up beside the one in use. */ next?: true };

/** Everything about Slack on one page: moving an app here, or making one in four steps, one open at a time; then who gets the messages. */
export function SettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const kit = useKit(theme, layout.compact), toast = useToast(), cache = useQueryClient();
  const read = useRpc(setupRpc), act = useRpc(actRpc), actNext = useRpc(actNextRpc), apps = useRpc(appsRpc);
  const page = useQuery({
    queryKey: KEY, queryFn: () => read({}), staleTime: 0, retry: false, refetchOnWindowFocus: true,
    refetchInterval: q => {
      const v = q.state.data;
      if (!v) return 5_000;
      if (v.move.state === "moving" || v.move.state === "returning") return 1_000;
      // A team's app: somebody has to do something in Slack, at Cloudflare or in their own Paseo.
      if (v.join || v.share.quick || v.share.unheard || v.beside.next || v.beside.switching) return 1_500;
      if (v.relay && v.relay.state !== "connected") return v.relay.state === "removed" || v.relay.state === "refused" ? 20_000 : 1_500;
      if (v.share.state === "making" || v.share.state === "starting") return 1_500;
      if (v.relay?.owner) return v.share.update === "settling" ? 1_500 : 5_000;
      if (!v.connected) return false;
      return v.code?.state === "open" || v.state !== "connected" && v.state !== "unauthorized" ? 1_500 : v.waiting.count || v.waiting.refused || v.menuNeeds ? 5_000 : 20_000;
    },
  });
  const onView = (v: PageView) => cache.setQueryData(KEY, v);
  const change = useMutation({ mutationFn: (x: { a: ActInput; id: string; next?: true } | { apps: AppsDo; id: string }) => "apps" in x ? apps({ do: x.apps }) : x.next ? actNext(x.a) : act(x.a), onSuccess: onView, onError: error => { toast.error(errorText(error)); void page.refetch(); } });
  const v = page.data;
  if (!v) return page.error
    ? <Card kit={kit}><Warning kit={kit} words={`Couldn't read the Slack setup: ${errorText(page.error)}`} /><Button theme={theme} compact={kit.compact} title="Try again" loading={page.isFetching} onPress={() => void page.refetch()} /></Card>
    : <Busy kit={kit} words="Loading" />;
  const doing = change.isPending ? change.variables.id : null, run: Act["run"] = (a, id = a.do) => change.mutate({ a, id });
  const p: Page = { kit, v, onView, act: { run, doing, on: (id, a) => ({ ...pressed(doing, id), onPress: () => run(a, id) }) } };
  const nextRun: Act["run"] = (a, id = a.do) => change.mutate({ a, id, next: true });
  const beside: Beside = { v, on: (id, what) => ({ ...pressed(doing, id), onPress: () => change.mutate({ apps: what, id }) }) }, next = v.beside.next;
  const again = async () => { try { onView(await read({ fresh: true })); } catch (error) { toast.error(errorText(error)); } };
  const inUse = v.move.state === "moving" || v.move.state === "returning" ? <Moving {...p} /> : v.connected && !joining(v) && !v.join ? <Connected {...p} beside={beside} /> : <><SetUp {...p} again={again} /><Other kit={kit} beside={beside} /></>;
  if (next || v.beside.switching) return <View><SettingUp page={{ ...p, v: next ?? v, next: true, act: { run: nextRun, doing, on: (id, a) => ({ ...pressed(doing, id), onPress: () => nextRun(a, id) }) } }} beside={beside} status={<Status kit={kit} v={v} />}>{inUse}</SettingUp></View>;
  return <View style={{ gap: 20 }}>{inUse}</View>;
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
  const { kit, v, act } = p, { t, theme, compact } = kit, m = v.move, [looking, setLooking] = useState(false), [fresh, setFresh] = useState(false), [picked, setPicked] = useState<"join" | "share" | null>(null);
  // What is there already decides; before that, what they pressed.
  const way = v.join ? "join" : v.share.state !== "none" || v.relay?.owner ? "share" : v.relay ? "join" : picked;
  if (way) return way === "join" ? <Join {...p} onBack={() => setPicked(null)} /> : <Share {...p} onBack={() => setPicked(null)} />;
  const look = <Button theme={theme} compact={compact} title="Look again" loading={looking} onPress={() => { setLooking(true); void again().finally(() => setLooking(false)); }} testID="slack-look-again" />;
  const there = m.state !== "none";
  const started = v.boxes.app === "checked" || v.boxes.bot === "checked";
  return <>
    {v.share.keyLeft && <View style={{ marginBottom: 20 }}><KeyLeft {...p} /></View>}
    {there && <SettingsSection title={m.state === "unasked" ? m.name! : `Your Slack app is in ${m.name}`}><Card kit={kit} testID="slack-move">
      {m.state === "old" ? <><Text style={t.body}>Update {m.name} first. Then its Slack app can move here with one press.</Text><View style={row}>{look}</View></>
        : m.state === "unasked" ? <><Text style={t.body}>{m.name} didn't answer, so I can't tell whether it has a Slack app.</Text><View style={row}>{look}</View></>
          : <>
            {m.state === "failed" && <Warning kit={kit} words={`The move didn't work. ${m.why ?? ""}`.trim()} testID="slack-move-failed" />}
            <Text style={t.body}>{m.team ? `It is connected to ${m.team}. ` : ""}Move it here and other plugins can use the same app. Your chat in Slack stays, and {m.name} keeps answering in it.</Text>
            <Text style={t.meta}>It takes a few seconds. If it doesn't work, it goes back by itself. You can also move it back later.</Text>
            <View style={row}><Button theme={theme} compact={compact} kind="primary" title={m.state === "failed" ? "Try again" : "Move Slack here"} {...act.on("slack-move-here", { do: "move" })} testID="slack-move-here" /></View>
          </>}
    </Card></SettingsSection>}
    {there && !fresh && !started
      ? <View style={{ ...row, marginBottom: 20 }}><Button theme={theme} compact={compact} kind="ghost" icon="ChevronRight" title="Make a new Slack app instead" onPress={() => setFresh(true)} testID="slack-new-app" /></View>
      : <SettingsSection title={there ? "A new Slack app" : "Set up Slack"}><Guide {...p} before={started ? undefined : <View style={row} testID="slack-join-line"><Text style={[t.body, { flexShrink: 1 }]}>Does your team already have an app?</Text><Button theme={theme} compact={compact} title="Join it" accessibilityLabel="Join my team's app" onPress={() => setPicked("join")} testID="slack-join-open" /></View>} /></SettingsSection>}
    {!started && <View style={{ ...row, marginBottom: 20 }}>
      {there && !fresh && <Button theme={theme} compact={compact} kind="ghost" icon="ChevronRight" title="Join my team's app" onPress={() => setPicked("join")} testID="slack-join-open" />}
      <Button theme={theme} compact={compact} kind="ghost" icon="ChevronRight" title="Share one app with my team" onPress={() => setPicked("share")} testID="slack-share-open" />
    </View>}
  </>;
}

/** Whether they went to Slack to make the app: nothing here can know whether they did it. Kept while Paseo is open. */
let went = false;
/** The four steps: the one they are at is open, the others are one line. The first token carries the app's id, so from then on every button opens that app's own page. */
function Guide({ before, ...p }: Page & { /** A line above the first step. */ before?: React.ReactNode }) {
  const { kit, v } = p, { theme, compact, t } = kit, toast = useToast(), send = useRpc(pasteRpc), [made, setMade] = useState(went);
  const has = { app: v.connected || v.boxes.app === "checked", bot: v.connected || v.boxes.bot === "checked" }, proven = has.app || has.bot;
  const at = !proven && !made ? 1 : !has.app ? 2 : !has.bot ? 3 : 4;
  const go = () => { went = true; setMade(true); }, back = () => { went = false; setMade(false); };
  const change = (box: "app" | "bot") => v.connected ? undefined : <Button theme={theme} compact={compact} small kind="ghost" title="Change" accessibilityLabel={box === "app" ? "Change the app-level token" : "Change the bot token"} testID={`slack-change-${box}`}
    onPress={() => void send({ box, text: null }).then(r => p.onView(r.view), error => toast.error(errorText(error)))} />;
  const beside = (words: React.ReactNode, drawing: React.ReactNode) => <View style={{ flexDirection: compact ? "column" : "row", gap: compact ? 12 : 20, alignItems: compact ? "stretch" : "flex-start" }}><View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 10 }}>{words}</View>{drawing}</View>;
  return <Card kit={kit} testID="slack-steps">
    {before}
    <Step kit={kit} n={1} first={!before} title="Make the app" testID="slack-step-1" state={at === 1 ? "now" : proven ? "done" : "past"} hint={at === 1 ? "Slack opens with everything filled in. Pick your workspace there, then press Next and Create." : undefined}
      right={at > 1 && !proven ? <Button theme={theme} compact={compact} small kind="ghost" title="Show again" accessibilityLabel="Show how to make the app again" onPress={back} testID="slack-step-back" /> : undefined}>{at === 1 && <Create {...p} onGone={go} />}</Step>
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

const REASON: Record<string, string> = { ratelimited: "Slack is limiting requests.", rate_limited: "Slack is limiting requests.", server_error: "Slack is having trouble.", network: "Slack can't be reached from this computer.", closed: "The connection closed.", no_hello: "Slack didn't open the connection." };
function stateOf(v: SetupView): { words: string; tone: "ok" | "wait" | "bad" } {
  const team = v.team ?? "Slack", r = v.relay;
  if (r && r.state !== "connected") return r.state === "waiting-for-ok" ? { words: `Almost in ${team}. The admin of this app has to let you in, in Paseo's Slack settings.`, tone: "wait" }
    : outWords(r) ? { words: outWords(r)!, tone: "bad" } : { words: `Reconnecting to your team's relay. ${r.lastError ?? ""}`.trim(), tone: "bad" };
  switch (v.state) {
    case "connected": return { words: v.person ? `Connected to ${team}. It answers only you.` : `Connected to ${team}. One step is left.`, tone: v.person ? "ok" : "wait" };
    case "unauthorized": return { words: `${team} refused a token. Paste a new one below.`, tone: "bad" };
    case "backoff": return { words: `Reconnecting to ${team}. ${v.reason && REASON[v.reason] || v.lastError || ""}`.trim(), tone: "bad" };
    case "held": return { words: "Not connected: another plugin has this app at the moment.", tone: "bad" };
    default: return { words: `Connecting to ${team}`, tone: "wait" };
  }
}
const ago = (at: number) => { const m = Math.max(1, Math.round((Date.now() - at) / 60_000)); return m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };

function Connected({ beside, ...p }: Page & { beside: Beside }) {
  const { kit, v, act } = p, { theme, compact } = kit, refused = v.relay ? null : v.boxes.app === "refused" ? "app" : v.boxes.bot === "refused" ? "bot" : null;
  const [details, setDetails] = useState(false), [picking, setPicking] = useState(false), [picture, setPicture] = useState(false);
  const r = v.relay, member = !!r && !r.owner;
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
        {v.person && v.dmUrl && !refused && !(r && outWords(r)) && <Button theme={theme} compact={compact} icon="ExternalLink" title="Open the chat" onPress={() => open(v.dmUrl!)} testID="slack-open-dm" />}
      </View>
      {v.others && v.state === "connected" && <Warning kit={kit} testID="slack-others" words="Another program is connected to this app with the same tokens, so some of your messages go there. Disconnect it there, or make new tokens in Slack." />}
      {v.waiting.count > 0 && <Warning kit={kit} testID="slack-waiting" words={`${v.waiting.count === 1 ? "1 message has been waiting" : `${v.waiting.count} messages wait, the oldest`} for ${ago(v.waiting.oldest!)}. ${v.waiting.who ? `${v.waiting.who}, whose thread it is in, hasn't taken it yet.` : v.chat ? v.chat.there ? `${v.chat.label} hasn't taken ${v.waiting.count === 1 ? "it" : "them"} yet.` : v.chat.agent ? `${v.chat.label} is archived. Choose somebody else below.` : `${v.chat.label} isn't running.` : "Choose below who gets your messages."}`} />}
      {v.waiting.refused > 0 && <Warning kit={kit} testID="slack-refused" words={`${v.waiting.refuser ?? v.chat?.label ?? "Nobody"} refused ${v.waiting.refused === 1 ? "1 message" : `${v.waiting.refused} messages`}. ${v.waiting.refused === 1 ? "It is" : "They are"} kept and tried again now and then.`} />}
      {v.waiting.refused > 0 && <View style={row}><Button theme={theme} compact={compact} title={v.waiting.refused === 1 ? "Stop trying it" : "Stop trying them"} {...act.on("slack-let-go", { do: "let-go" })} testID="slack-let-go" /></View>}
      {r && r.thrownAway > 0 && r.state === "connected" && <Warning kit={kit} testID="slack-thrown-away" words={thrownWords(r)} />}
      {r && r.thrownAway > 0 && r.state === "connected" && !(member && r.why === "signature") && <View style={row}><Button theme={theme} compact={compact} title="OK" accessibilityLabel="OK, I read it" {...act.on("slack-thrown-seen", { do: "thrown-seen" })} testID="slack-thrown-seen" /></View>}
      {member && r.thrownAway > 0 && r.state === "connected" && r.why === "signature" && <NewLine {...p} />}
      {r && outWords(r) && r.invited && <InviteAgain {...p} />}
      {r && outWords(r) && !r.invited && <View style={row}><Button theme={theme} compact={compact} kind="primary" title="Ask to join again" {...act.on("slack-join-again", { do: "code" })} testID="slack-join-again" /></View>}
      {refused && <Keys kit={kit} v={v} onView={p.onView} only={refused} />}
      {!refused && v.code && <Hello {...p} />}
    </Card></SettingsSection>}

    {v.share.gone && <Gone kit={kit} />}
    {v.share.keyLeft && !(r?.owner && r.state === "connected") && <View style={{ marginBottom: 20 }}><KeyLeft {...p} /></View>}
    {v.share.unheard && v.chat && <FirstMessage {...p} />}
    {r?.owner && v.share.runsIn && <SettingsSection title="The relay"><Card kit={kit} testID="slack-relay-where"><RunsIn kit={kit} v={v} can={beside.v.beside.can} /></Card></SettingsSection>}
    {r?.owner && <UpdateRelay {...p} />}
    {v.person && <SettingsSection title="What arrives from Slack"><View style={{ gap: 12 }}>
      <SettingsCard><Stack on={compact} value={picking ? "" : v.chat?.label ?? ""}><SettingsSelect testID="slack-chat" label="Your messages go to" hint={v.chat ? "It answers in the same thread. If you change this, a thread stays with whoever is in it." : "Whoever you pick answers in the same thread. What you write is kept until then."} value={picking ? PICK : agent ? AGENT : plugin?.plugin ?? NOBODY} options={whoGets} disabled={act.doing !== null} onValueChange={choose} /></Stack></SettingsCard>
      {member && v.chat?.free && !picking && <Warning kit={kit} testID="slack-asks-nothing" words={`${v.chat.label} runs commands without asking you first. On a shared app, pick a mode for it that asks: the admin of this app could write to it in your name.`} />}
      {v.answersCount !== null && !picking && <SettingsCard><SettingsSwitch testID="slack-answers-count" label="My answers in Slack count"
        hint={v.answersCount ? "A button or a yes in Slack decides, as in Paseo. The admin of this app could also answer in your name while this is on." : "Now a decision or a merge waits until you press it in Paseo. If you switch this on, the admin of this app could also answer in your name."}
        value={v.answersCount} disabled={act.doing !== null} onValueChange={yes => act.run({ do: "answers-count", yes })} /></SettingsCard>}
      {picking && <Agents kit={kit} now={agent?.agent ?? null} busy={act.doing !== null} onPick={id => { act.run({ do: "chat", plugin: null, agent: id }); setPicking(false); }} onClose={() => setPicking(false)} />}
      {(getsMenu.length > 0 || v.menu) && <SettingsCard><Stack on={compact} value={v.menu?.label ?? ""}><SettingsSelect testID="slack-menu" label="The message menu goes to" hint="Send to Paseo, under a message's three dots in Slack. Only you can use it." value={v.menu?.plugin ?? NOBODY} options={options(getsMenu, v.menu)} disabled={act.doing !== null} onValueChange={plugin => act.run({ do: "menu", plugin: plugin || null })} /></Stack></SettingsCard>}
    </View></SettingsSection>}
    {v.share.unheard && !v.chat && <FirstMessage {...p} />}
    <Other kit={kit} beside={beside} />
    {r?.owner && r.state === "connected" && <People {...p} />}
    {v.menuNeeds && <MenuNeeds {...p} />}
    {v.homeOff && <SettingsSection title="Home tab in Slack"><Card kit={kit} testID="slack-home-off">
      <Text style={kit.t.body}>Your app can show who answers, with a way to open it in Paseo. Switch on Home Tab on the app's page.</Text>
      <View style={row}><Link kit={kit} title="Open the app's page" url={v.pages.appHome} testID="slack-home-link" /></View>
    </Card></SettingsSection>}

    <View style={{ gap: 12, marginBottom: 20 }}>
      {v.person && !refused && !member && <><View style={row}><Button theme={theme} compact={compact} kind="ghost" icon={picture ? "ChevronDown" : "ChevronRight"} title="Give it a picture" onPress={() => setPicture(!picture)} testID="slack-picture-fold" /></View>
        {picture && <Picture kit={kit} v={v} />}</>}
      <View style={row}><Button theme={theme} compact={compact} kind="ghost" icon={details ? "ChevronDown" : "ChevronRight"} title={!r ? "Tokens, moving and disconnecting" : r.owner ? "Stop sharing" : "Paste a new line, or leave this app"} onPress={() => setDetails(!details)} testID="slack-details" /></View>
      {beside.v.beside.can && <View style={row}><Button theme={theme} compact={compact} kind="ghost" icon="ChevronRight" title="Set up a new app beside this one" {...beside.on("slack-beside-begin", "begin")} testID="slack-beside-begin" /></View>}
      {details && r?.owner && <Card kit={kit} testID="slack-details-open"><StopSharing {...p} /></Card>}
      {details && !r?.owner && <Details {...p} refused={refused !== null} />}
    </View>
  </>;
}

/** On a phone Paseo puts a select under its words only when both don't fit in one line. With a short value they just fit, in a column of words. A narrower row never has room for both. */
const Stack = ({ on, value, children }: { on: boolean; value: string; children: React.ReactNode }) => <View style={on && value.length < 24 ? { width: value.length < 10 ? 250 : 300, maxWidth: "100%" } : undefined}>{children}</View>;

/** The one-time code. Whoever sends it to the app is the one it answers. */
function Hello({ kit, v, act }: Page) {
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
    <View style={row}><Button theme={theme} compact={compact} title="Look again" {...act.on("slack-check", { do: "check" })} testID="slack-check" /><Text style={[t.meta, { flexShrink: 1 }]}>This goes away by itself once Slack says the permission is there.</Text></View>
  </Card></SettingsSection>;
}

function Details({ refused, ...p }: Page & { refused: boolean }) {
  const { kit, v, act } = p, { theme, compact, t } = kit, [sure, setSure] = useState(false), m = v.move;
  const part = (label: string, hint: string, button: React.ReactNode) => <View style={{ gap: 8 }}><View style={{ gap: 2 }}><Text style={t.label}>{label}</Text><Text style={t.meta}>{hint}</Text></View><View style={row}>{button}</View></View>;
  return <Card kit={kit} testID="slack-details-open">
    <View style={{ gap: 18 }}>
      {!refused && !v.relay && <Keys kit={kit} v={v} onView={p.onView} />}
      {v.person && !v.relay && part("Someone else", "The app answers one person. With a new code, whoever sends it takes your place.", <Button theme={theme} compact={compact} title="Get a new code" {...act.on("slack-other-person", { do: "code" })} testID="slack-other-person" />)}
      {m.state === "moved" && part(`Back to ${m.name}`, `${m.why ? `${m.why} ` : ""}This app came from ${m.name}. It can have it again. Your chat in Slack stays.`, <Button theme={theme} compact={compact} title={`Use Slack in ${m.name} again`} {...act.on("slack-move-back", { do: "move-back" })} testID="slack-move-back" />)}
      {v.relay && <View style={{ gap: 8 }}><View style={{ gap: 2 }}><Text style={t.label}>A new line for your team</Text><Text style={t.meta}>Did the admin of this app send you a new line? Paste it here. You stay in, and nothing else changes.</Text></View><NewLine {...p} /></View>}
      {part(v.relay ? "Leave" : "Disconnect", v.relay ? "Forgets your team's app and who you are. What still waits is dropped. You can join again." : "Deletes both tokens here and forgets who you are. What still waits is dropped. The app itself stays in Slack.", sure
        ? <><Button theme={theme} compact={compact} kind="primary" title={v.relay ? "Yes, leave" : "Yes, disconnect"} {...act.on("slack-disconnect-yes", { do: "disconnect" })} testID="slack-disconnect-yes" /><Button theme={theme} compact={compact} title={v.relay ? "Stay" : "Keep it"} disabled={act.doing !== null} onPress={() => setSure(false)} /></>
        : <Button theme={theme} compact={compact} icon="Unplug" title={v.relay ? "Leave" : "Disconnect"} onPress={() => setSure(true)} testID="slack-disconnect" />)}
    </View>
  </Card>;
}
