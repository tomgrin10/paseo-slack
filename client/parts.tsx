import type { ReactNode } from "react";
import { Text, View, type TextStyle } from "react-native";
import { openExternalUrl } from "@getpaseo/plugin/client";
import { copyText, Icon, useToast } from "@getpaseo/plugin/client/ui";
import { Button, errorText, text, type Theme } from "./kit";
import { Spinner } from "./motion";
import { mono, raised } from "./theme";

/** What every part of the page is drawn with. */
export type Kit = { theme: Theme; compact: boolean; t: ReturnType<typeof text>; copy: (value: string) => void };
export function useKit(theme: Theme, compact: boolean): Kit {
  const toast = useToast();
  return { theme, compact, t: text(theme.colors), copy: value => void copyText(value).then(() => toast.show("Copied"), error => toast.error(`Couldn't copy: ${errorText(error)}`)) };
}
export const open = (url: string) => void openExternalUrl(url).catch(() => undefined);

export function Card({ kit: { theme, compact }, children, testID }: { kit: Kit; children: ReactNode; testID?: string }) {
  return <View testID={testID} style={{ ...raised(theme.colors), borderRadius: 10, backgroundColor: theme.colors.surface0, paddingHorizontal: compact ? 14 : 16, paddingVertical: 14, gap: 12 }}>{children}</View>;
}
/** A number that stands both beside a line and at its place in a drawing. */
export function Dot({ kit: { theme: { colors: c } }, n }: { kit: Kit; n: number }) {
  return <View style={{ width: 16, height: 16, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: c.foreground }}><Text style={{ color: c.surface0, fontSize: 10, lineHeight: 14, fontWeight: "700" }}>{n}</Text></View>;
}
/** What to do, a line at a time. */
export function Lines({ kit, lines }: { kit: Kit; lines: readonly string[] }) {
  return <View style={{ gap: 7 }}>{lines.map((line, n) => <View key={line} style={{ flexDirection: "row", gap: 8 }}><View style={{ paddingTop: 1 }}><Dot kit={kit} n={n + 1} /></View><Text style={[kit.t.body, { flex: 1, minWidth: 0, lineHeight: 18 }]}>{line}</Text></View>)}</View>;
}
/** One setup step: its number (a tick once done) and title, and only while it is `now` what to do. `past`: behind the person, though nothing proves it yet. */
export function Step({ kit: { theme, t, compact }, n, title, hint, state, first = false, right, children, testID }: { kit: Kit; n: number; title: string; hint?: string; state: "done" | "past" | "now" | "later"; first?: boolean; right?: ReactNode; children?: ReactNode; testID?: string }) {
  const c = theme.colors;
  return <View testID={testID} style={{ flexDirection: "row", gap: 12, paddingTop: first ? 0 : 14, borderTopWidth: first ? 0 : 1, borderTopColor: c.border, opacity: state === "later" ? 0.6 : 1 }}>
    <View style={{ width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: c.surface2 }}>
      {state === "done" ? <Icon name="Check" size={13} color={c.statusSuccess} /> : <Text style={[t.meta, { color: c.foreground, fontWeight: "600" }]}>{n}</Text>}
    </View>
    <View style={{ flex: 1, minWidth: 0, gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><View style={{ flex: 1, minWidth: 0, gap: 2, minHeight: 22, justifyContent: "center" }}><Text style={t.label}>{title}</Text>{hint ? <Text style={t.meta}>{hint}</Text> : null}</View>{right ? <View style={{ marginVertical: compact ? -11 : -3 }}>{right}</View> : null}</View>
      {children}
    </View>
  </View>;
}
/** A real link: the page's name, opened in the browser. */
export function Link({ kit: { theme, t }, title, url, testID }: { kit: Kit; title: string; url: string; testID?: string }) {
  return <Text accessibilityRole="link" testID={testID} onPress={() => open(url)} style={[t.meta, { color: theme.colors.foreground, fontWeight: "600", textDecorationLine: "underline" }]}>{title}</Text>;
}
export function Busy({ kit: { theme, t }, words, style }: { kit: Kit; words: string; style?: TextStyle }) {
  return <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Spinner color={theme.colors.foregroundMuted} size={12} label={words} /><Text style={[t.meta, { flexShrink: 1 }, style]}>{words}</Text></View>;
}
export function Warning({ kit: { theme, t }, words, tone = "warning", testID }: { kit: Kit; words: string; tone?: "warning" | "danger"; testID?: string }) {
  const c = theme.colors, color = tone === "danger" ? c.statusDanger : c.statusWarning;
  return <View accessibilityRole="alert" testID={testID} style={{ flexDirection: "row", gap: 8 }}><View style={{ paddingTop: 2 }}><Icon name="TriangleAlert" size={13} color={color} /></View><Text style={[t.meta, { flex: 1, minWidth: 0, color: c.foreground }]}>{words}</Text></View>;
}
/** A one-time code, and the way to the chat it is sent in. Without `chat` nobody knows yet where that is. */
export function Code({ kit, code, chat }: { kit: Kit; code: string; chat: string | null }) {
  const { theme, compact } = kit;
  return <>
    <Text selectable accessibilityLabel={code.split("").join(" ")} testID="slack-code" style={{ ...codeText(kit), fontSize: 28, lineHeight: 36, letterSpacing: 6, fontWeight: "700" }}>{code}</Text>
    <View style={row}>
      <Button theme={theme} compact={compact} kind="primary" icon={chat ? "ExternalLink" : "Copy"} title={chat ? "Copy it and open the chat" : "Copy the code"} onPress={() => { kit.copy(code); if (chat) open(chat); }} testID="slack-code-open" />
      <Busy kit={kit} words="Waiting for your message" />
    </View>
  </>;
}
export const codeText = (kit: Kit) => ({ ...mono, fontSize: 12, lineHeight: 17, color: kit.theme.colors.foreground }) as const;
export const fieldStyle = ({ theme: { colors: c }, compact }: Kit) => ({ flex: 1, minWidth: 0, minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, color: c.foreground, fontSize: compact ? 15 : 13, backgroundColor: c.surface0 }) as const;
export const row = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 } as const;
/** A day as people say it, with the year only when it isn't this one. */
export const day = (ms: number) => { const d = new Date(ms); return d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) }); };
