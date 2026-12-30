import { useEffect, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsCard, useToast } from "@getpaseo/plugin/client/ui";
import { pasteRpc, type SetupView } from "../shared/setup.ts";
import { Create } from "./create";
import { AppTokenDrawing, InstallDrawing } from "./drawings";
import { Button, errorText } from "./kit";
import { Keys } from "./keys";
import { Hello, Once } from "./main";
import { Busy, Card, Lines, Link, open, row, Warning } from "./parts";
import { goOn, Go, groups, Section, Stage, type P } from "./places";
import { Back } from "./send";
import { inUse, type Page } from "./settings";
import { Join, Share } from "./team";

type Way = "me" | "share" | "join" | "move";
const ROW: Record<Way, string> = { me: "slack-me-open", share: "slack-share-open", join: "slack-join-open", move: "slack-move-open" };
const pasted = (v: SetupView) => v.boxes.app === "checked" || v.boxes.bot === "checked";
/** Something of it is here, so there is something to stop. */
export const begun = (v: SetupView): boolean => v.share.state !== "none" || !!v.relay || !!v.join || pasted(v) || v.connected && !v.person;

/** Nothing is in use yet, or a new app is set up beside the one that is: one question, then only the step they are at. */
export function SetUp({ again, ...p }: P & { again: () => Promise<void> }) {
  const { v, page } = p, [picked, setPicked] = useState<Way | null>();
  // What is there already decides; before that, what they pressed.
  const way: Way | null = p.next ? "share" : v.join ? "join" : v.share.state !== "none" || v.relay?.owner ? "share" : v.relay ? "join" : pasted(v) || v.connected ? "me" : picked !== undefined ? picked : v.share.trouble ? "share" : v.move.state === "failed" ? "move" : null;
  // A question of a way that isn't begun yet: with No to it they are still on that way. So they are when a relay is thrown away to make another one.
  useEffect(() => { if (picked === undefined && way && (way === "share" || !begun(v))) setPicked(way); }, [picked, way, v]);
  const onBack = () => setPicked(null), back = p.next ? null : <Back kit={p.kit} onBack={onBack} />, title = p.next ? "Your new Slack app" : "Set up Slack";
  // The row or the Back they pressed is gone: the keyboard goes on in what opened, or on the row it came from.
  const at = useRef<View | null>(null), was = useRef(way);
  useEffect(() => { const from = was.current; if (from === way) return; was.current = way; goOn(at, way ? ['[tabindex="-1"]', '[role="button"]'] : [`[data-testid="${ROW[from!]}"]`]); }, [way]);
  return <View ref={at} style={groups}>
    {way === "join" ? <Join {...p} onBack={onBack} /> : way === "share" ? <Share {...p} section={title} back={back} /> : way === "me" ? <Guide {...p} back={begun(v) ? null : back} /> : way === "move" ? <Move {...p} again={again} back={back} /> : <Ways {...p} onPick={setPicked} />}
    <Once {...p} />
    <Meanwhile {...p} stops={begun(v) && way !== "join" || !!p.next} used={!!p.next && inUse(page)} />
  </View>;
}

function Ways({ kit, v, onPick }: Page & { onPick: (way: Way) => void }) {
  const m = v.move;
  return <Section kit={kit} title="Set up Slack: who is it for?"><SettingsCard testID="slack-ways">
    {m.state !== "none" && <Go kit={kit} first label={`Use the Slack app that ${m.name} has`} hint={m.team ? `It is connected to ${m.team}. Your chat in Slack stays.` : undefined} onPress={() => onPick("move")} testID="slack-move-open" />}
    <Go kit={kit} first={m.state === "none"} label="Just for me" hint="You make your own Slack app. It answers only you." onPress={() => onPick("me")} testID="slack-me-open" />
    <Go kit={kit} label="For my team" hint="Everybody writes to one app, and each message goes to the Paseo of whoever wrote it." onPress={() => onPick("share")} testID="slack-share-open" />
    <Go kit={kit} label="My team has an app already" hint="Paste the link you got from the admin of that app." onPress={() => onPick("join")} testID="slack-join-open" />
  </SettingsCard></Section>;
}

/** What is there besides the step. */
function Meanwhile({ kit, page, go, stops, used }: P & { /** There is something to stop. */ stops: boolean; /** Another app is in use. */ used: boolean }) {
  if (!stops && !used) return null;
  return <Section kit={kit} title={used ? "Meanwhile" : "Changed your mind?"}><SettingsCard testID="slack-meanwhile">
    {used && <Go kit={kit} first label="The app you use now" hint={page.chat?.there ? `It goes on as it is. ${page.chat.label} answers.` : "It goes on as it is."} onPress={() => go("now")} testID="slack-go-now" />}
    {stops && <Go kit={kit} first={!used} label="Stop this setup" hint={used ? "The app you use now stays as it is." : "Then you can start over."} onPress={() => go("drop", "new")} testID="slack-go-drop" />}
  </SettingsCard></Section>;
}

/** Another plugin has an app: it can come here. */
function Move({ again, back, ...p }: Page & { again: () => Promise<void>; back: ReactNode }) {
  const { kit, v, act } = p, { t, theme, compact } = kit, m = v.move, [looking, setLooking] = useState(false);
  const look = <Button theme={theme} compact={compact} title="Look again" loading={looking} onPress={() => { setLooking(true); void again().finally(() => setLooking(false)); }} testID="slack-look-again" />;
  return <Section kit={kit} title={m.state === "unasked" ? m.name! : `Your Slack app is in ${m.name}`}><Card kit={kit} testID="slack-move">
    {m.state === "old" ? <><Text style={t.body}>Update {m.name} first. Then its Slack app can move here with one press.</Text><View style={row}>{look}</View></>
      : m.state === "unasked" ? <><Text style={t.body}>{m.name} didn't answer, so I can't tell whether it has a Slack app.</Text><View style={row}>{look}</View></>
        : <>
          {m.state === "failed" && <Warning kit={kit} words={`The move didn't work. ${m.why ?? ""}`.trim()} testID="slack-move-failed" />}
          <Text style={t.body}>{m.team ? `It is connected to ${m.team}. ` : ""}Move it here and other plugins can use the same app. Your chat in Slack stays, and {m.name} keeps answering in it.</Text>
          <Text style={t.meta}>It takes a few seconds. If it doesn't work, it goes back by itself. You can also move it back later.</Text>
          <View style={row}><Button theme={theme} compact={compact} kind="primary" title={m.state === "failed" ? "Try again" : "Move Slack here"} {...act.on("slack-move-here", { do: "move" })} testID="slack-move-here" /></View>
        </>}
    <View style={{ ...row, marginLeft: -8 }}>{back}</View>
  </Card></Section>;
}

/** Whether they went to Slack to make the app: nothing here can know whether they did it. Kept while Paseo is open. */
let went = false;
/** An app of one's own, in four steps. The first token carries the app's id, so from then on every button opens that app's own page. */
function Guide({ back: way, ...p }: Page & { /** Before anything is begun. */ back: ReactNode }) {
  const { kit, v } = p, { theme, compact, t } = kit, toast = useToast(), send = useRpc(pasteRpc), [made, setMade] = useState(went);
  const has = { app: v.connected || v.boxes.app === "checked", bot: v.connected || v.boxes.bot === "checked" }, proven = has.app || has.bot, at = !proven && !made ? 1 : !has.app ? 2 : !has.bot ? 3 : 4;
  const go = () => { went = true; setMade(true); }, again = () => { went = false; setMade(false); };
  const small = (title: string, onPress: () => void, testID: string) => <Button theme={theme} compact={compact} kind="ghost" title={title} onPress={onPress} testID={testID} />;
  const change = (box: "app" | "bot") => has[box] && !v.connected && small(box === "app" ? "Change the app-level token" : "Change the bot token", () => void send({ box, text: null }).then(r => p.onView(r.view), error => toast.error(errorText(error))), `slack-change-${box}`);
  const beside = (words: ReactNode, drawing: ReactNode) => <View style={{ flexDirection: compact ? "column" : "row", gap: compact ? 12 : 20, alignItems: compact ? "stretch" : "flex-start" }}><View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 10 }}>{words}</View>{drawing}</View>;
  const one = { kit, section: "Set up Slack", of: 4 };
  if (at === 1) return <Stage {...one} n={1} title="Make the app" hint="Slack opens with everything filled in. Pick your workspace there, then press Next and Create." testID="slack-step-1" foot={way}><Create {...p} onGone={go} /></Stage>;
  if (at === 2) return <Stage {...one} n={2} title="Get the app-level token" testID="slack-step-2" foot={<>{!proven && small("Show how to make the app again", again, "slack-step-back")}{change("bot")}{way}</>}>
    {beside(<><Lines kit={kit} lines={["In your new app, under Basic Information, scroll to App-Level Tokens. Press Generate Token and Scopes.", "Give it any name, press Add Scope and choose connections:write. Then press Generate.", "Copy the token."]} />
      <Text style={t.meta}>Somewhere else in Slack? <Link kit={kit} title="Open your Slack apps" url={v.pages.appLevelTokens} /> and choose this one.</Text></>, <AppTokenDrawing kit={kit} />)}
    <Keys kit={kit} v={v} onView={p.onView} only="app" bare /></Stage>;
  if (at === 3) return <Stage {...one} n={3} title="Install it and get the bot token" testID="slack-step-3" foot={change("app")}>
    {beside(<><View style={row}><Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title="Open Install App" onPress={() => open(v.pages.install)} testID="slack-open-install" /></View>
      <Lines kit={kit} lines={["Press Install, then Allow.", "Copy the Bot User OAuth Token."]} />
      <Text style={t.meta}>Does it say Request to Install? Press that. Once an admin of your workspace has said yes, install it on the same page.</Text></>, <InstallDrawing kit={kit} />)}
    <Keys kit={kit} v={v} onView={p.onView} only="bot" bare /></Stage>;
  return <Stage {...one} n={4} title="Say hello" testID="slack-step-4" waits={!v.connected} foot={v.connected ? undefined : <>{change("app")}{change("bot")}</>}>
    {!v.connected || v.state === "off" ? <Busy kit={kit} words="Connecting to Slack" /> : <>{v.state !== "connected" && <Warning kit={kit} words={`Not connected to Slack now. ${v.lastError ?? "It is tried again by itself."}`} />}<Hello {...p} /></>}</Stage>;
}
