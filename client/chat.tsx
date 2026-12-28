import { useEffect, useRef, useState, type ReactNode } from "react";
import { Image, Platform, Pressable, Text, View, type TextStyle } from "react-native";
import { openExternalUrl, useRpc, type PluginClientContext, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { CARD_KIND, pictureRpc, POSTED_KIND, postedSchema, type PostedRow } from "../shared/chat.ts";
import { readPrompt, type Seen, type SeenPicture } from "../shared/message.ts";
import { blocksOf, isRtl, type Span } from "../shared/mrkdwn.ts";
import { SLACK_MARK } from "./slack-mark";
import { mono, tabular, withAlpha, type Colors, type Theme } from "./theme";

/**
 * A message from Slack in the chat: the person's own message, where theirs sit, with one quiet line about where it is
 * from. All of it is read from the message's own text; only its pictures are asked for.
 */
const seen = z.object({ words: z.string(), link: z.string().nullable(), ts: z.string(), forwards: z.array(z.object({ by: z.string().nullable(), where: z.string().nullable(), at: z.string().nullable(), link: z.string().nullable(), text: z.string(), cut: z.number(), pictures: z.array(z.object({ name: z.string(), file: z.string().nullable(), why: z.string().nullable() })) })),
  pictures: z.array(z.object({ name: z.string(), file: z.string().nullable(), why: z.string().nullable() })), clip: z.object({ length: z.string().nullable(), theirs: z.boolean(), said: z.string().nullable(), why: z.string().nullable() }).nullable(), missing: z.string().nullable(), question: z.string().nullable(), asker: z.string().nullable(), about: z.object({ by: z.string(), for: z.string(), text: z.string(), cut: z.number() }).nullable(), late: z.boolean() });
const cardSchema = z.object({ messages: z.array(seen), text: z.string() });
type Card = z.infer<typeof cardSchema>;

const WEB = Platform.OS === "web";
type Look = { c: Colors; size: number; body: TextStyle; meta: TextStyle };
const lookOf = (theme: Theme): Look => {
  const c = theme.colors, size = theme.fontSize?.content ?? 15, small = theme.fontSize?.sm ?? 12;
  return { c, size, body: { color: c.foreground, fontSize: size, lineHeight: Math.round(size * 1.45), ...(WEB ? { overflowWrap: "anywhere" } as object : {}) }, meta: { color: c.foregroundMuted, fontSize: small, lineHeight: Math.round(small * 1.45), ...tabular } };
};
const side = (rtl: boolean): TextStyle => ({ writingDirection: rtl ? "rtl" : "ltr", textAlign: rtl ? "right" : "left" });
const timeOf = (ms: number): string => {
  const d = new Date(ms), now = new Date(), time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) })}, ${time}`;
};

type Press = { preventDefault?(): void; nativeEvent?: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } };
/** A real link: in a browser it has its address, so a right press copies it and Ctrl opens a tab. Paseo's own link has none and draws an arrow of its own. */
function Link({ href, label, style, children }: { href: string; label: string; style?: TextStyle; children: ReactNode }) {
  const press = (e: Press) => { const n = e.nativeEvent; if (WEB && (n?.ctrlKey || n?.metaKey || n?.shiftKey)) return; e.preventDefault?.(); void openExternalUrl(href).catch(() => undefined); };
  return <Text accessibilityRole="link" accessibilityLabel={label} onPress={press as never} style={style} {...(WEB ? { href, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } as object : {})}>{children}</Text>;
}
function SlackLink({ look, href, title, label }: { look: Look; href: string; title: string; label: string }) {
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 3, paddingVertical: 2 }}>
    <Link href={href} label={label} style={{ ...look.meta, color: look.c.foreground, fontWeight: "500" }}>{title}</Link><Icon name="ArrowUpRight" size={12} color={look.c.foregroundMuted} />
  </View>;
}
function Spans({ look: { c }, spans }: { look: Look; spans: Span[] }) {
  return <>{spans.map((s, n) => {
    const style: TextStyle = { ...(s.bold ? { fontWeight: "700" } : {}), ...(s.italic ? { fontStyle: "italic" } : {}), ...(s.strike ? { textDecorationLine: "line-through" } : {}),
      ...(s.code ? { ...mono, fontSize: 13, backgroundColor: withAlpha(c.foreground, 0.08), borderRadius: 4 } : {}), ...(s.url ? { textDecorationLine: "underline" } : {}) };
    const words = s.code ? `\u2009${s.text}\u2009` : s.text;
    return s.url ? <Link key={n} href={s.url} label={s.text} style={{ color: c.foreground, ...style }}>{words}</Link> : <Text key={n} style={style}>{words}</Text>;
  })}</>;
}
/** What somebody wrote, with Slack's formatting drawn, each line in its own direction. */
function Words({ look, text, quiet = false }: { look: Look; text: string; quiet?: boolean }) {
  const { c, body } = look, tone = quiet ? { ...body, color: c.foregroundMuted } : body;
  return <View>{blocksOf(text).map((b, n) => {
    if (b.is === "gap") return <View key={n} style={{ height: 8 }} />;
    if (b.is === "code") return <View key={n} style={{ marginVertical: 4, borderRadius: 8, backgroundColor: withAlpha(c.foreground, 0.06) }}><ScrollView horizontal contentContainerStyle={{ paddingHorizontal: 10, paddingVertical: 8 }}><Text selectable style={{ ...mono, color: c.foreground, fontSize: 13, lineHeight: 19 }}>{b.text}</Text></ScrollView></View>;
    const line = <Text selectable style={[tone, side(b.rtl), { flexShrink: 1 }]}><Spans look={look} spans={b.spans} /></Text>;
    if (b.is === "quote") return <Beside key={n} look={look} rtl={b.rtl}>{line}</Beside>;
    if (b.is === "item") return <View key={n} style={{ flexDirection: b.rtl ? "row-reverse" : "row", gap: 8, [b.rtl ? "paddingRight" : "paddingLeft"]: 4 + b.depth * 18 }}><Text style={[tone, { color: c.foregroundMuted }]}>{b.mark}</Text>{line}</View>;
    return <View key={n}>{line}</View>;
  })}</View>;
}
function Beside({ look: { c }, rtl = false, children }: { look: Look; rtl?: boolean; children: ReactNode }) {
  return <View style={{ flexDirection: rtl ? "row-reverse" : "row", gap: 10 }}><View style={{ width: 3, borderRadius: 2, backgroundColor: withAlpha(c.foreground, 0.22) }} /><View style={{ flex: 1, minWidth: 0 }}>{children}</View></View>;
}
/** At its own shape, never larger than it is; pressed, it opens large. */
function Picture({ look, picture, theirs = false }: { look: Look; picture: SeenPicture; theirs?: boolean }) {
  const { c, meta } = look, ask = useRpc(pictureRpc), [shape, setShape] = useState<{ width: number; height: number } | null>(null), [large, setLarge] = useState(false);
  const read = useQuery({ queryKey: ["slack", "picture", picture.file], queryFn: () => ask({ file: picture.file! }), enabled: !!picture.file, staleTime: Infinity, gcTime: 10 * 60_000, retry: 1 });
  const uri = read.data?.uri, why = picture.why ?? read.data?.why ?? (read.error ? "It couldn't be loaded." : null);
  useEffect(() => { if (uri) Image.getSize(uri, (width, height) => setShape({ width, height }), () => setShape({ width: 320, height: 200 })); }, [uri]);
  if (why || !picture.file) return <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Icon name="ImageOff" size={14} color={c.foregroundMuted} /><Text style={[meta, { flexShrink: 1 }]}>{`${picture.name}. ${why ?? "It isn't here any more."}`}</Text></View>;
  const scale = shape ? Math.min(1, 440 / shape.width, 280 / shape.height) : 1, width = shape ? Math.max(48, Math.round(shape.width * scale)) : 240;
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={`Show ${picture.name} large`} disabled={!uri} onPress={() => setLarge(true)} style={{ width, maxWidth: "100%", aspectRatio: shape ? shape.width / shape.height : 1.6, borderRadius: 8, overflow: "hidden", backgroundColor: withAlpha(c.foreground, 0.06), alignItems: "center", justifyContent: "center" }}>
      {uri && shape ? <Image source={{ uri }} accessibilityLabel={`${theirs ? "Forwarded picture" : "Picture"}: ${picture.name}`} resizeMode="cover" style={{ width: "100%", height: "100%" }} /> : <Icon name="Image" size={18} color={c.foregroundMuted} />}
    </Pressable>
    {large && uri && shape ? <Modal title={picture.name} open onOpenChange={setLarge}><Image source={{ uri }} accessibilityLabel={picture.name} resizeMode="contain" style={{ width: "100%", maxWidth: shape.width, alignSelf: "center", aspectRatio: shape.width / shape.height }} /></Modal> : null}
  </>;
}
function Clip({ look, clip }: { look: Look; clip: NonNullable<Seen["clip"]> }) {
  const { c, meta } = look;
  return <View style={{ gap: 4 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Icon name="Mic" size={13} color={c.foregroundMuted} /><Text style={meta}>{`${clip.theirs ? "Somebody else's voice message" : "Voice message"}${clip.length ? ` \u00b7 ${clip.length}` : ""}`}</Text></View>
    {clip.said ? <Words look={look} text={clip.said} quiet={clip.theirs} /> : clip.why ? <Text style={meta}>{clip.why}</Text> : null}
  </View>;
}
function Forward({ look, f }: { look: Look; f: Seen["forwards"][number] }) {
  const { meta, c } = look, from = [f.by ?? "Somebody", f.where && `in ${f.where}`].filter(Boolean).join(" ");
  return <Beside look={look} rtl={isRtl(f.text)}><View style={{ gap: 4 }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10 }}>
      <Text style={[meta, { flexShrink: 1 }]}><Text style={{ color: c.foreground, fontWeight: "600" }}>{from}</Text>{f.at ? ` \u00b7 ${timeOf(Date.parse(f.at))}` : ""}</Text>
      {f.link ? <SlackLink look={look} href={f.link} title="Open" label={`Open ${f.by ?? "somebody"}'s message in Slack`} /> : null}
    </View>
    {f.text ? <Words look={look} text={f.text} quiet /> : null}
    {f.pictures.map((p, n) => <Picture key={n} look={look} picture={p} theirs />)}
    {f.cut ? <Text style={meta}>{`${f.cut.toLocaleString()} more characters are only in Slack.`}</Text> : null}
  </View></Beside>;
}
function Message({ look, m, many }: { look: Look; m: Seen; many: boolean }) {
  const { meta, c } = look;
  return <View style={{ gap: 8 }}>
    {m.about ? <Beside look={look} rtl={isRtl(m.about.text)}><View style={{ gap: 4 }}>
      <Text style={meta}><Text style={{ color: c.foreground, fontWeight: "600" }}>{m.about.by}</Text>{` wrote for ${m.about.for}`}</Text>
      {/* An agent writes markdown, a person Slack's own marks. */}
      <Words look={look} text={m.about.text.replace(/\*\*(.+?)\*\*/g, "*$1*").replace(/~~(.+?)~~/g, "~$1~").replace(/^#{1,6} +(.+)$/gm, "*$1*")} quiet />
      {m.about.cut ? <Text style={meta}>{`${m.about.cut.toLocaleString()} more characters are only in Slack.`}</Text> : null}
    </View></Beside> : null}
    {m.question ? <Beside look={look} rtl={isRtl(m.question)}><View style={{ gap: 4 }}>{m.asker ? <Text style={meta}><Text style={{ color: c.foreground, fontWeight: "600" }}>{m.asker}</Text> asked for this agent</Text> : null}<Words look={look} text={m.question} quiet /></View></Beside> : null}
    {m.question ? <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Icon name="Check" size={14} color={c.foregroundMuted} /><Text selectable style={[look.body, { flexShrink: 1 }]}>You chose <Text style={{ fontWeight: "700" }}>{m.words}</Text></Text></View>
      : m.words ? <Words look={look} text={m.words} /> : null}
    {m.forwards.map((f, n) => <Forward key={n} look={look} f={f} />)}
    {m.pictures.length ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{m.pictures.map((p, n) => <Picture key={n} look={look} picture={p} />)}</View> : null}
    {m.clip ? <Clip look={look} clip={m.clip} /> : null}
    {m.missing ? <Text style={meta}>{`Only in Slack: ${m.missing}.`}</Text> : null}
    {many ? <Where look={look} m={m} /> : null}
  </View>;
}
function Where({ look, m }: { look: Look; m: Seen }) {
  return <View style={{ flexDirection: "row", alignItems: "center", columnGap: 10 }}>
    <Text style={look.meta}>{`${timeOf(Number(m.ts) * 1000)}${m.late ? " \u00b7 arrived late" : ""}`}</Text>
    {m.link ? <SlackLink look={look} href={m.link} title="Open in Slack" label="Open this message in Slack" /> : null}
  </View>;
}
/** Paseo's own fill for what the person writes, which a theme (Chat Polish's too) can change. Plugins aren't told it, so in a browser its variable is read. */
const mineOf = (c: Colors): string => (c as Colors & { surface3?: string }).surface3 ?? (WEB ? `var(--colors-surface3, ${c.surface2})` : c.surface2);
/** The quiet buttons show while the pointer is on the card or the keyboard is in it; always where there is no pointer. */
function useNear(always: boolean): { near: boolean; watch: object } {
  const [over, setOver] = useState(false), [inside, setInside] = useState(false), touch = useRef(WEB && !!(globalThis as { matchMedia?(q: string): { matches: boolean } }).matchMedia?.("(hover: none)").matches).current;
  if (always || !WEB || touch) return { near: true, watch: {} };
  // A press with the mouse leaves the focus behind too: only the keyboard's counts.
  const byKey = (e: { target: unknown }) => { try { return !!(e.target as { matches?(q: string): boolean }).matches?.(":focus-visible"); } catch { return true; } };
  return { near: over || inside, watch: { onMouseEnter: () => setOver(true), onMouseLeave: () => setOver(false), onFocus: (e: { target: unknown }) => setInside(byKey(e)), onBlur: () => setInside(false) } };
}
function SlackMessage({ item, theme, layout }: PluginTimelineItemProps<Card>) {
  // The person's own fill is a step darker than the page's: quiet words get a little more ink on it.
  const base = lookOf(theme), quiet = withAlpha(base.c.foreground, 0.7), c = { ...base.c, foregroundMuted: quiet }, meta = { ...base.meta, color: quiet }, look: Look = { ...base, c, meta }, { messages, text } = item.data, one = messages.length === 1 ? messages[0]! : null, [open, setOpen] = useState(false), toast = useToast(), { near, watch } = useNear(layout.compact);
  const copy = () => void copyText(messages.map(m => m.words).filter(Boolean).join("\n\n")).then(() => toast.show("Copied"), () => toast.error("Couldn't copy"));
  return <View testID="slack-message" {...watch} style={{ alignSelf: "flex-end", alignItems: "stretch", maxWidth: layout.compact ? "100%" : 640, minWidth: Math.min(layout.compact ? 240 : 300, 640), marginVertical: 16 }}>
    <View style={{ backgroundColor: mineOf(c), borderRadius: 16, borderTopRightRadius: 4, overflow: "hidden" }}>
      <View style={{ paddingHorizontal: 16, paddingTop: 14, gap: 12 }}>
        {messages.map((m, n) => <View key={`${m.ts}:${n}`} style={n ? { borderTopWidth: 1, borderTopColor: withAlpha(c.foreground, 0.1), paddingTop: 12 } : null}><Message look={look} m={m} many={!one} /></View>)}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Icon icon={SLACK_MARK} size={12} color={c.foregroundMuted} /><Text style={meta}>From Slack</Text></View>
        {one ? <Where look={look} m={one} /> : null}
        <View testID="slack-message-buttons" style={{ marginLeft: "auto", flexDirection: "row", gap: 2, opacity: near || open ? 1 : 0 }}>
        <Quiet look={look} label="Copy the message" onPress={copy} compact={layout.compact}><Icon name="Copy" size={13} color={c.foregroundMuted} /></Quiet>
        <Quiet look={look} label={open ? "Hide what the agent got" : "Show what the agent got"} open={open} onPress={() => setOpen(!open)} compact={layout.compact}><View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}><Icon name="ChevronDown" size={14} color={c.foregroundMuted} /></View></Quiet>
        </View>
      </View>
      {open ? <View testID="slack-message-raw" style={{ borderTopWidth: 1, borderTopColor: withAlpha(c.foreground, 0.1), paddingHorizontal: 16, paddingVertical: 12, gap: 6 }}>
        <Text style={meta}>What the agent got</Text>
        <ScrollView style={{ maxHeight: 260, ...(WEB ? { overscrollBehavior: "contain" } as object : {}) }}><Text selectable style={{ ...mono, color: c.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{text}</Text></ScrollView>
      </View> : null}
    </View>
  </View>;
}
function Quiet({ look: { c }, label, open, onPress, compact, children }: { look: Look; label: string; open?: boolean; onPress: () => void; compact: boolean; children: ReactNode }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} aria-expanded={open} onPress={onPress} hitSlop={compact ? 10 : 4} style={s => ({ width: 24, height: 24, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: s.pressed || (s as { hovered?: boolean }).hovered ? withAlpha(c.foreground, 0.08) : "transparent" })}>{children}</Pressable>;
}

const DID = { answered: "Posted in Slack", wrote: "Written in Slack", asked: "Asked in Slack" } as const;
/** Under a turn: what went to Slack, or why nothing did. */
function Posted({ item: { data: p }, theme }: PluginTimelineItemProps<PostedRow>) {
  const look = lookOf(theme), { c, meta } = look, not = p.state === "not";
  return <View testID={`slack-${p.state}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, marginVertical: 6 }}>
    <View style={{ paddingTop: 3 }}><Icon icon={SLACK_MARK} size={12} color={not ? c.statusDanger : c.foregroundMuted} /></View>
    <View style={{ flexShrink: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10 }}>
      <Text style={[meta, { flexShrink: 1 }]}><Text style={not ? { color: c.statusDanger, fontWeight: "600" } : { color: c.foreground, fontWeight: "500" }}>{not ? "Not posted in Slack" : p.state === "trying" ? "Not posted in Slack yet" : p.by ? `${p.by} ${p.did === "asked" ? "asked" : "wrote"} in Slack for this agent` : p.for ? `${DID[p.did]} for ${p.for}` : DID[p.did]}</Text>
        {p.state === "trying" ? " \u00b7 Slack can't be reached. It is tried again." : p.words ? not ? ` \u00b7 ${p.words}` : `: \u201c${p.words}\u201d` : ""}</Text>
      {p.link ? <SlackLink look={look} href={p.link} title="Open" label="Open it in Slack" /> : null}
    </View>
  </View>;
}

export function contributeChat(client: PluginClientContext): () => void {
  const removers = [
    client.addTimelineRenderer({ kind: CARD_KIND, version: 1, schema: cardSchema, Component: SlackMessage }),
    client.addTimelineRenderer({ kind: POSTED_KIND, version: 1, schema: postedSchema, Component: Posted }),
    client.addTimelineTransformer({ id: "slack-messages", query: { itemType: "user_message" }, transform: ({ item }) => { const messages = readPrompt(item.text); return messages ? { items: [{ type: "plugin", kind: CARD_KIND, version: 1, data: { messages, text: item.text } }] } : undefined; } }),
  ];
  return () => { for (const remove of removers) void remove(); };
}
