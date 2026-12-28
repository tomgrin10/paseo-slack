import { useMemo, useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { SetupView } from "../shared/setup.ts";
import { appName } from "../shared/slack.ts";
import { Button } from "./kit";
import { Card, Lines, open, row, Warning, type Kit } from "./parts";
import { withAlpha } from "./theme";
import { canDraw, draw, letterOf, LETTERS, pick, save, SMALLEST, type Choice } from "./picture-draw";

const FILE = "paseo-slack-picture.png", TILE = 192;
/** Slack's own two looks, as this row has to be seen in both whatever Paseo's theme is. */
const SLACKS = [{ id: "light", ground: "#ffffff", ink: "#1d1c1d", quiet: "#616061", tag: "#e8e8e8" }, { id: "dark", ground: "#1a1d21", ink: "#e8e8e8", quiet: "#ababad", tag: "#35373b" }] as const;

/**
 * A picture for the app. Slack takes one only on the app's own page: its call for it (apps.icon.set) wants a token of
 * another kind, copied by hand and good for 12 hours, which is more work than dropping the picture there.
 */
export function Picture({ kit, v }: { kit: Kit; v: SetupView }) {
  const { theme, compact, t } = kit, c = theme.colors, able = canDraw(), name = v.name;
  const [chosen, setChosen] = useState<Choice>("blue"), [own, setOwn] = useState<{ width: number; height: number } | null>(null), [wrong, setWrong] = useState(false), [saved, setSaved] = useState(false);
  const tiles = useMemo(() => able ? ([...LETTERS, "paseo", "chat"] as const).map(id => ({ id: id as Choice, uri: draw(id, name, null, TILE) })) : [], [able, name]);
  const mine = useMemo(() => own && draw("own", name, own, TILE), [own, name]);
  if (!able) return <Card kit={kit} testID="slack-picture"><Text style={t.body}>This part needs a browser. Open Paseo on your computer, then come back here.</Text></Card>;
  const words: Record<Choice, string> = { blue: `${letterOf(name)} on blue`, green: `${letterOf(name)} on green`, orange: `${letterOf(name)} on orange`, paseo: "Paseo's mark", chat: "A speech bubble", own: "Your own picture" };
  const take = async () => { try { const got = await pick(); setOwn(got); setChosen("own"); setWrong(false); setSaved(false); } catch { setWrong(true); } };
  const shown = chosen === "own" ? mine! : tiles.find(x => x.id === chosen)!.uri, small = chosen === "own" && own && Math.min(own.width, own.height) < SMALLEST;
  const tile = (id: Choice, uri: string) => <Pressable key={id} testID={`slack-picture-${id}`} accessibilityRole="radio" accessibilityLabel={words[id]} accessibilityState={{ checked: chosen === id }} onPress={() => { setChosen(id); setSaved(false); }}
    style={{ padding: 3, borderRadius: 15, borderWidth: 2, borderColor: chosen === id ? c.foreground : "transparent" }}><Image source={{ uri }} style={{ width: 46, height: 46, borderRadius: 10, borderWidth: 1, borderColor: withAlpha(c.foreground, 0.14) }} /></Pressable>;
  return <Card kit={kit} testID="slack-picture">
    <View accessibilityRole="radiogroup" accessibilityLabel="Picture" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4, marginLeft: -5 }}>
      {tiles.map(x => tile(x.id, x.uri))}
      {mine && tile("own", mine)}
      <View style={{ marginLeft: 6 }}><Button theme={theme} compact={compact} icon="Upload" title={own ? "Another one" : "Your own"} onPress={() => void take()} testID="slack-picture-pick" /></View>
    </View>
    {wrong && <Warning kit={kit} tone="danger" words="That file couldn't be read as a picture. Try a PNG or a JPG." />}
    {small && <Warning kit={kit} words={`It is only ${Math.min(own.width, own.height)} pixels wide, so it may look blurred.`} />}
    <View testID="slack-picture-preview" style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>{SLACKS.map(s => <View key={s.id} style={{ flex: compact ? undefined : 1, minWidth: 0, flexDirection: "row", gap: 9, padding: 12, borderRadius: 8, backgroundColor: s.ground, borderWidth: 1, borderColor: c.border }}>
      <Image source={{ uri: shown }} accessibilityLabel={`${words[chosen]}, as it looks in Slack`} style={{ width: 36, height: 36, borderRadius: 8 }} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}><Text numberOfLines={1} style={{ flexShrink: 1, color: s.ink, fontSize: 14, lineHeight: 19, fontWeight: "700" }}>{appName(name)}</Text>
          <Text style={{ color: s.quiet, backgroundColor: s.tag, fontSize: 9, lineHeight: 13, fontWeight: "600", paddingHorizontal: 3, borderRadius: 2 }}>APP</Text><Text style={{ color: s.quiet, fontSize: 11, lineHeight: 15 }}>9:41</Text></View>
        <Text style={{ color: s.ink, fontSize: 14, lineHeight: 20 }}>The deploy is done.</Text>
      </View>
    </View>)}</View>
    <View style={row}><Button theme={theme} compact={compact} kind="primary" icon="Download" title="Save it and open the app's page" onPress={() => { save(draw(chosen, name, own), FILE); open(v.pages.appLevelTokens); setSaved(true); }} testID="slack-picture-save" />
      {saved && <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Icon name="Check" size={13} color={c.statusSuccess} /><Text style={t.meta}>Saved in your downloads</Text></View>}</View>
    <Lines kit={kit} lines={["On that page, scroll down to Display Information.", `Press Add App Icon and choose ${FILE}.`, "Press Save Changes."]} />
  </Card>;
}
