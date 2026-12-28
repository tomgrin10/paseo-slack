import type { ReactNode } from "react";
import { Text, View } from "react-native";
import { Dot, type Kit } from "./parts";
import { mono, withAlpha } from "./theme";

/** Small drawings of the two pages in Slack where something is copied. Their numbers are those of the lines beside them. */
function Page({ kit: { theme: { colors: c }, compact }, at, children }: { kit: Kit; at: string; children: ReactNode }) {
  return <View testID="slack-drawing" aria-hidden importantForAccessibility="no-hide-descendants" style={{ width: compact ? "100%" : 316, flexDirection: "row", borderWidth: 1, borderColor: c.border, borderRadius: 8, overflow: "hidden", backgroundColor: c.surface0 }}>
    <View style={{ width: 104, paddingVertical: 8, gap: 1, backgroundColor: c.surface1, borderRightWidth: 1, borderRightColor: c.border }}>
      {["Basic Information", "Collaborators", "Socket Mode", "Install App"].map(p => <View key={p} style={{ paddingHorizontal: 9, paddingVertical: 3, backgroundColor: p === at ? withAlpha(c.foreground, 0.12) : "transparent" }}>
        <Text numberOfLines={1} style={{ fontSize: 10, lineHeight: 14, color: p === at ? c.foreground : c.foregroundMuted, fontWeight: p === at ? "600" : "400" }}>{p}</Text></View>)}
    </View>
    <View style={{ flex: 1, minWidth: 0, padding: 10, gap: 8 }}>{children}</View>
  </View>;
}
const Title = ({ kit: { theme: { colors: c } }, children }: { kit: Kit; children: string }) => <Text style={{ color: c.foreground, fontSize: 11, lineHeight: 15, fontWeight: "700" }}>{children}</Text>;
/** Something to press or to choose, with its number. */
function Spot({ kit, n, children, code = false }: { kit: Kit; n?: number; children: string; code?: boolean }) {
  const c = kit.theme.colors;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
    <View style={{ borderWidth: n ? 1.5 : 1, borderColor: n ? c.foreground : c.border, borderRadius: 4, paddingHorizontal: 7, paddingVertical: 3, flexShrink: 1 }}><Text numberOfLines={1} style={{ ...(code ? mono : {}), color: n ? c.foreground : c.foregroundMuted, fontSize: 10, lineHeight: 14, fontWeight: n && !code ? "600" : "400" }}>{children}</Text></View>
    {n ? <Dot kit={kit} n={n} /> : null}
  </View>;
}
function Token({ kit, n, start }: { kit: Kit; n: number; start: string }) {
  const c = kit.theme.colors;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
    <View style={{ flex: 1, minWidth: 0, borderRadius: 4, borderWidth: 1, borderColor: c.border, paddingHorizontal: 7, paddingVertical: 3 }}><Text numberOfLines={1} style={{ ...mono, color: c.foregroundMuted, fontSize: 10, lineHeight: 14 }}>{start}</Text></View>
    <Spot kit={kit} n={n}>Copy</Spot>
  </View>;
}
export const AppTokenDrawing = ({ kit }: { kit: Kit }) => <Page kit={kit} at="Basic Information">
  <Title kit={kit}>App-Level Tokens</Title>
  <Spot kit={kit} n={1}>Generate Token and Scopes</Spot>
  <Spot kit={kit} n={2} code>connections:write</Spot>
  <Token kit={kit} n={3} start={"xapp-1-\u2026"} />
</Page>;
export const InstallDrawing = ({ kit }: { kit: Kit }) => <Page kit={kit} at="Install App">
  <Title kit={kit}>Install App</Title>
  <Spot kit={kit} n={1}>Install to your workspace</Spot>
  <Text style={{ color: kit.theme.colors.foregroundMuted, fontSize: 10, lineHeight: 14 }}>Bot User OAuth Token</Text>
  <Token kit={kit} n={2} start={"xoxb-\u2026"} />
</Page>;
