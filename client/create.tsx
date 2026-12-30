import { useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { actNextRpc, actRpc, type PageView, type SetupView } from "../shared/setup.ts";
import { PRODUCT, withoutAgent } from "../shared/slack.ts";
import { nameNote, noNameAsk, slackName } from "../shared/slack-setup/index.mjs";
import { Button, errorText } from "./kit";
import { codeText, fieldStyle, open, row, Warning, type Kit } from "./parts";

const NAME_MS = 400;
const ASK = noNameAsk(PRODUCT);
/** Step 1: the name, the button that opens Slack with all of it filled in, and the same as text. Without a name the button asks first, in its own place. */
export function Create({ kit, v, onView, onGone, next, team = false }: { /** The one that is set up beside another. */ next?: true; kit: Kit; v: SetupView; onView: (v: PageView) => void; /** The app is for a whole team. */ team?: boolean; /** They are on their way to Slack, or say that they made it. */ onGone: () => void }) {
  const { theme, compact, t } = kit, c = theme.colors, toast = useToast(), now_ = useRpc(actRpc), next_ = useRpc(actNextRpc), act = next ? next_ : now_;
  const [typed, setTyped] = useState<string | null>(null), [text, setText] = useState(false), [asking, setAsking] = useState(false), [plain, setPlain] = useState(false), field = useRef<{ focus(): void } | null>(null);
  const save = useMutation({ mutationFn: (name: string) => act({ do: "name", name }), onSuccess: onView, onError: error => toast.error(errorText(error)) });
  // The link and the text wait until they hold the name that was typed.
  const saved = typed === null || save.isSuccess && save.variables === typed;
  const now = () => { if (!saved && !save.isPending) save.mutate(typed!); };
  const due = !saved && !save.isPending && !(save.isError && save.variables === typed);
  useEffect(() => { if (!due) return; const timer = setTimeout(now, NAME_MS); return () => clearTimeout(timer); }, [typed, due]);
  const name = typed ?? v.name, nameless = !slackName(name), note = nameNote(PRODUCT, name);
  const app = plain ? withoutAgent(v.manifest) : { link: v.createLink, text: v.manifest };
  const create = () => { setAsking(false); open(app.link); onGone(); };
  return <>
    <View style={{ gap: 6 }}>
      <Text style={t.meta}>{team ? "Name on the app. Your whole team sees it" : "Name on the app"}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: compact ? undefined : 360 }}>
        <Text style={[t.body, { color: c.foregroundMuted }]}>{PRODUCT} (</Text>
        <TextInput ref={field as never} accessibilityLabel="Name on the app" value={name} onChangeText={setTyped} onBlur={now} onSubmitEditing={now} maxLength={80} placeholder={team ? "your team" : "your name"} placeholderTextColor={c.foregroundMuted} autoCorrect={false} style={fieldStyle(kit)} />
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
    <Text style={t.meta} testID="slack-plain">{plain ? "Without the agent part now, so Slack won't show the app as an agent. " : "Does Slack refuse it? "}<Text accessibilityRole="button" onPress={() => setPlain(!plain)} testID="slack-plain-switch" style={{ color: c.foreground, fontWeight: "600", textDecorationLine: "underline" }}>{plain ? "Put it back" : "Make it without the agent part"}</Text></Text>
    {text && nameless && <Warning kit={kit} testID="slack-text-nameless" words={`Without a name the app is called just ${PRODUCT}, also an app that you have already. Add one above.`} />}
    {text && <Manifest kit={kit} text={app.text} ready={saved} hint="In Slack: Create New App, From a manifest. Paste this there." />}
  </>;
}
export function Manifest({ kit, text, hint, ready = true }: { kit: Kit; text: string; hint: string; ready?: boolean }) {
  const { theme, compact, t } = kit, c = theme.colors;
  return <View testID="slack-manifest" style={{ borderWidth: 1, borderColor: c.border, borderRadius: 6, padding: 10, gap: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Text style={[t.meta, { flex: 1, minWidth: 0 }]}>{hint}</Text><Button theme={theme} compact={compact} icon="Copy" title="Copy" disabled={!ready} onPress={() => kit.copy(text)} testID="slack-manifest-copy" /></View>
    <ScrollView style={{ maxHeight: 168 }} nestedScrollEnabled><Text selectable style={codeText(kit)}>{text}</Text></ScrollView>
  </View>;
}
