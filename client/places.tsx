import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Text, View } from "react-native";
import { Icon, SettingsCard } from "@getpaseo/plugin/client/ui";
import type { AppsDo, PageView } from "../shared/setup.ts";
import { Button } from "./kit";
import { PressScale } from "./motion";
import { withAlpha } from "./theme";
import type { Kit } from "./parts";
import type { Page } from "./settings";

/** The page is short: how it is, what is still to do, and a row for everything else, which opens in its place with a way back. */
export type Place = "now" | "who" | "team" | "look" | "agent" | "help" | "drop";
export const TITLES: Record<Place, string> = { now: "The app you use now", who: "Who answers", team: "Your team", look: "How it looks in Slack", agent: "Make it an agent", help: "Something doesn't work", drop: "Remove or start over" };
/** What a press about the apps themselves does. `wrong`: why the last one didn't work, which stays on the page beside its button. */
export type Apps = { on: (id: string, what: AppsDo, how?: { anyway?: boolean; id?: string }) => { loading: boolean; disabled: boolean; onPress: () => void }; wrong: { id: string; words: string } | null; clear: () => void };
/** `v` is the app in use, or on the setup page the one that is being set up. `page`: everything. `at`: what is open there from the start. */
export type P = Page & { page: PageView; apps: Apps; at: string | null; go: (to: Place, open?: string) => void; home: () => void };

/** What stands under each other on the page. None of it brings a margin, so the first one has nothing above it. */
export const groups = { gap: 24 } as const;
/** Paseo's own section has other margins in the card it makes for each host, where the groups run into each other. This one is the same everywhere. */
export const Section = ({ kit, title, children }: { kit: Kit; title: string; children: ReactNode }) => <View style={{ gap: 8 }}><Text accessibilityRole="header" style={{ color: kit.theme.colors.foregroundMuted, fontSize: kit.theme.fontSize?.sm ?? 12 }}>{title}</Text>{children}</View>;
/** Free content in one of Paseo's own cards. */
export const Pad = ({ kit, children, first = true, testID }: { kit: Kit; children: ReactNode; first?: boolean; testID?: string }) => <View testID={testID} style={{ padding: 16, gap: 12, borderTopWidth: first ? 0 : 1, borderTopColor: kit.theme.colors.border }}>{children}</View>;
/** A row that opens something. */
export function Go({ kit, label, hint, value, onPress, first = false, testID }: { kit: Kit; label: string; hint?: string; value?: string; onPress: () => void; first?: boolean; testID: string }) {
  const c = kit.theme.colors, { t } = kit;
  return <PressScale testID={testID} accessibilityRole="button" accessibilityLabel={value ? `${label}: ${value}` : label} accessibilityHint={hint} onPress={onPress} style={({ pressed, hovered }) => ({ minHeight: 56, paddingHorizontal: 16, paddingVertical: 11, flexDirection: "row", alignItems: "center", gap: 12, borderTopWidth: first ? 0 : 1, borderTopColor: c.border, backgroundColor: pressed || hovered ? c.surface2 : "transparent" })}>
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}><Text style={{ color: c.foreground, fontSize: 14, lineHeight: 20 }}>{label}</Text>{hint ? <Text style={t.meta}>{hint}</Text> : null}</View>
    {value ? <Text numberOfLines={1} style={{ ...t.body, color: c.foregroundMuted, flexShrink: 1, maxWidth: kit.compact ? 130 : 320 }}>{value}</Text> : null}
    <Icon name="ChevronRight" size={16} color={c.foregroundMuted} />
  </PressScale>;
}
export type Tone = "ok" | "wait" | "bad";
export const Light = ({ kit: { theme: { colors: c } }, tone }: { kit: Kit; tone: Tone }) => <View style={{ width: 8, height: 8, borderRadius: 4, marginTop: 7, backgroundColor: tone === "ok" ? c.statusSuccess : tone === "bad" ? c.statusDanger : c.foregroundMuted }} />;
/** How it is, in one line, and what that means. */
export const Head = ({ kit, tone, title, words, side = false }: { kit: Kit; tone: Tone; title: string; words?: string; /** A button stands beside it. */ side?: boolean }) => <View testID="slack-head" style={{ flexDirection: "row", gap: 10, ...(side && !kit.compact ? { flex: 1 } : { width: "100%" as const }), minWidth: 0 }}><Light kit={kit} tone={tone} /><View style={{ flex: 1, minWidth: 0, gap: 3 }}><Text accessibilityLiveRegion="polite" style={kit.t.title}>{title}</Text>{words ? <Text style={kit.t.meta}>{words}</Text> : null}</View></View>;

/** Only in a browser, where the keyboard moves from one thing to the next. */
type Spot = { focus?(o?: { preventScroll?: boolean }): void; scrollIntoView?(o: { block: "start" }): void; querySelector?(what: string): Spot | null } | null;
const spot = (r: RefObject<unknown>) => r.current as Spot;
const nowhere = () => { const d = (globalThis as { document?: { activeElement: unknown; body: unknown } }).document; return !!d && (!d.activeElement || d.activeElement === d.body); };
/** Whatever had the keyboard is gone: it goes on at the first of these that is there. */
export function goOn(r: RefObject<unknown>, where: string[]): void {
  if (!nowhere()) return;
  for (const w of where) { const to = spot(r)?.querySelector?.(w); if (to) { to.focus?.(); return; } }
}
/** Whatever had the keyboard is gone with the step or the question before: it goes on here. */
export function useStay(key: unknown): RefObject<View | null> {
  const at = useRef<View | null>(null), was = useRef(key);
  useEffect(() => { if (was.current === key) return; was.current = key; if (nowhere()) spot(at)?.focus?.(); }, [key]);
  return at;
}
type El = { isConnected: boolean; parentElement: El | null; focus(): void; querySelector(what: string): El | null };
type Page_ = El & { addEventListener(on: string, f: (e: { target: unknown }) => void): void; removeEventListener(on: string, f: (e: { target: unknown }) => void): void };
const FIRST = '[role="button"]:not([aria-disabled="true"]), a[href], input, select, textarea, button:not([disabled])';
/** For all of the page: when a press took away what had the keyboard, it goes on at the nearest thing that is still there. A question comes before its buttons, so a second Enter answers nothing. */
function useNearest(page: RefObject<unknown>): void {
  useEffect(() => {
    const at = page.current as Page_ | null, Watch = (globalThis as unknown as { MutationObserver?: new (f: () => void) => { observe(at: unknown, o: object): void; disconnect(): void } }).MutationObserver;
    if (!at?.addEventListener || !Watch) return;
    let around: El[] = [], timer: ReturnType<typeof setTimeout> | undefined;
    const on = (e: { target: unknown }) => { around = []; for (let x = e.target as El | null; x && x !== at.parentElement; x = x.parentElement) around.push(x); };
    // They pressed somewhere else on the page: then there is nothing to go on with.
    const off = () => setTimeout(() => { if (around[0]?.isConnected && nowhere()) around = []; }, 0);
    // A step or a place that knows better goes first.
    const look = () => { clearTimeout(timer); timer = setTimeout(() => {
      if (!around.length || around[0]!.isConnected || !nowhere()) return;
      for (const x of around) { const to = x.isConnected ? x.querySelector('[data-testid="slack-stay"]') ?? x.querySelector(FIRST) : null; if (to) { to.focus(); return; } }
    }, 30); };
    const watch = new Watch(look); watch.observe(at, { childList: true, subtree: true }); at.addEventListener("focusin", on); at.addEventListener("focusout", off);
    return () => { clearTimeout(timer); watch.disconnect(); at.removeEventListener("focusin", on); at.removeEventListener("focusout", off); };
  }, [page]);
}
/** Where the keyboard goes on, without a frame around it: nothing can be pressed there. */
export const Stay = ({ at, children }: { at?: RefObject<View | null>; children: ReactNode }) => <View ref={at} testID="slack-stay" tabIndex={-1} style={{ outlineWidth: 0, gap: 4 } as object}>{children}</View>;
/** The one step of a setup that they are at. `waits`: there is nothing to do, and the next one opens by itself. `foot`: ways back, and other ways. */
export function Stage({ kit, section, n, of, title, hint, waits = false, foot, children, testID }: { kit: Kit; section: string; n: number; of: number; title: string; hint?: string; waits?: boolean; foot?: ReactNode; children: ReactNode; testID: string }) {
  const { theme: { colors: c }, t } = kit, at = useStay(`${n} ${title}`);
  return <Section kit={kit} title={section}><SettingsCard testID="slack-setup">
    <Pad kit={kit} testID={testID}>
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", gap: 4 }}>{Array.from({ length: of }, (_, i) => <View key={i} style={{ height: 3, width: 28, borderRadius: 2, backgroundColor: i < n ? c.foreground : withAlpha(c.foregroundMuted, 0.4) }} />)}</View>
        <Text style={t.meta} testID="slack-now" accessibilityLiveRegion="polite">{`Step ${n} of ${of}. ${waits ? "Nothing to do now: the next step opens by itself." : "Do this now:"}`}</Text>
      </View>
      <Stay at={at}><Text style={t.title} accessibilityRole="header">{title}</Text>{hint ? <Text style={t.body}>{hint}</Text> : null}</Stay>
      {children}
    </Pad>
    {foot ? <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingHorizontal: 8, paddingVertical: 6, flexDirection: "row", flexWrap: "wrap", gap: 4 }}>{foot}</View> : null}
  </SettingsCard></Section>;
}
/** A place opens at its top, with the way back under the keyboard. Back again, the keyboard is on the row it came from. */
export function Shell({ kit, trail, onBack, children }: { kit: Kit; trail: Place[]; onBack: () => void; children: ReactNode }) {
  const at = useRef<View | null>(null), here = trail.join("/"), was = useRef(here);
  useNearest(at);
  useEffect(() => {
    if (was.current === here) return;
    const from = was.current.split("/").at(-1)!, deeper = here.length > was.current.length; was.current = here;
    const page = spot(at), to = page?.querySelector?.(`[data-testid="${deeper ? "slack-back" : `slack-go-${from}`}"]`);
    if (deeper || !to) page?.scrollIntoView?.({ block: "start" });
    // What was open is gone, and its row too: on with the first thing there.
    if (to) to.focus?.({ preventScroll: deeper }); else if (nowhere()) page?.querySelector?.('[role="button"]')?.focus?.({ preventScroll: true });
  }, [here]);
  // Paseo's own heading comes right under it.
  return <View ref={at} style={{ marginBottom: groups.gap }}>
    {trail.length > 0 && <View style={{ flexDirection: "row", marginBottom: 14, /* The arrow stands on the line of the headings, also in the card Paseo makes for each host. */ marginLeft: kit.compact ? -16 : -12 }}><Button theme={kit.theme} compact={kit.compact} kind="ghost" icon="ChevronLeft" title={trail.length > 1 ? TITLES[trail.at(-2)!] : "Slack settings"} onPress={onBack} testID="slack-back" /></View>}
    {children}
  </View>;
}
