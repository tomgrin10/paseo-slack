import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, TextInput } from "@getpaseo/plugin/client/ui";
import { pasteRpc, type PasteAnswer, type PageView, type SetupView } from "../shared/setup.ts";
import { Button, errorText } from "./kit";
import { Busy, fieldStyle, Link, Warning, type Kit } from "./parts";

type Box = "app" | "bot";
const WORDS = {
  app: { label: "App-level token", shape: "xapp-…", hint: "On Basic Information, under App-Level Tokens, generate a token with the scope connections:write, then copy it.", page: "Open Basic Information", moved: "That was the bot token. It is kept for step 3." },
  bot: { label: "Bot token", shape: "xoxb-…", hint: "On Install App, copy the Bot User OAuth Token. Not installed yet? Press Install there first, then Allow.", page: "Open Install App", moved: "That was the app-level token. It took the place of the other one." },
} as const;
/** Checked this long after the text stopped changing, and never while a key is typed by hand. */
const CHECK_MS = 350, CHECK_FROM = 12;
type Said = Partial<PasteAnswer> & { ok: boolean; failed?: boolean };

/**
 * The two masked boxes. A key goes straight to the plugin's server side as it is pasted, and its box is emptied with
 * the answer, right or wrong; only when Slack couldn't be reached does it stay, for Try again. It is held in this
 * component alone, and sent with a plain call: React Query would keep it.
 */
export function Keys({ kit, v, onView, only, bare = false }: { kit: Kit; v: SetupView; onView: (v: PageView) => void; /** The one box to show. */ only?: Box; /** The step around it says what to do. */ bare?: boolean }) {
  const send = useRpc(pasteRpc), { theme, compact, t } = kit, c = theme.colors;
  const [values, setValues] = useState<Record<Box, string>>({ app: "", bot: "" });
  const [checking, setChecking] = useState<Record<Box, boolean>>({ app: false, bot: false });
  const [said, setSaid] = useState<Record<Box, Said | null>>({ app: null, bot: null });
  const held = useRef<Record<Box, string>>({ app: "", bot: "" }), timers = useRef<Partial<Record<Box, ReturnType<typeof setTimeout>>>>({});
  useEffect(() => () => { for (const timer of Object.values(timers.current)) clearTimeout(timer); held.current = { app: "", bot: "" }; }, []);
  // Back from Slack with the token copied: the box is ready for it. A phone would open its keyboard for that.
  const field = useRef<{ focus(): void } | null>(null);
  useEffect(() => {
    const page = globalThis as unknown as { addEventListener?(on: "focus", fn: () => void): void; removeEventListener?(on: "focus", fn: () => void): void };
    if (!bare || compact || !page.addEventListener) return;
    const ready = () => field.current?.focus();
    page.addEventListener("focus", ready);
    return () => page.removeEventListener?.("focus", ready);
  }, [bare, compact]);
  const hold = (box: Box, value: string) => { held.current[box] = value; setValues(now => ({ ...now, [box]: value })); };
  const check = async (box: Box) => {
    clearTimeout(timers.current[box]);
    const text = held.current[box];
    if (!text.trim()) return;
    setChecking(now => ({ ...now, [box]: true })); setSaid(now => ({ ...now, [box]: null }));
    try {
      const { answer, view } = await send({ box, text });
      if (!answer?.retry && held.current[box] === text) hold(box, "");
      setSaid(now => ({ ...now, [box]: answer }));
      onView(view);
    } catch (error) { setSaid(now => ({ ...now, [box]: { ok: false, failed: true, retry: true, problem: `Couldn't check it: ${errorText(error)}`, fix: null } })); }
    finally { setChecking(now => ({ ...now, [box]: false })); }
  };
  const type = (box: Box, value: string) => {
    hold(box, value);
    clearTimeout(timers.current[box]);
    if (value.trim().length >= CHECK_FROM) timers.current[box] = setTimeout(() => void check(box), CHECK_MS);
  };
  const forget = async (box: Box) => { try { onView((await send({ box, text: null })).view); setSaid(now => ({ ...now, [box]: null })); } catch (error) { setSaid(now => ({ ...now, [box]: { ok: false, problem: errorText(error), fix: null } })); } };
  const box = (id: Box) => {
    const state = v.boxes[id], answer = said[id], w = WORDS[id], known = v.pages.appLevelTokens !== v.pages.install;
    const wrong = answer && !answer.ok ? answer : state === "refused" ? v.boxes.why : null;
    return <View key={id} style={{ gap: 6 }} testID={`slack-box-${id}`}>
      {!bare && <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: 22 }}>
        <Text style={t.body}>{w.label}</Text>
        {state === "checked" && <><Icon name="Check" size={13} color={c.statusSuccess} /><Text style={t.meta}>Works</Text>
          <Button theme={theme} compact={compact} small kind="ghost" title="Change" accessibilityLabel={`Change: ${w.label}`} onPress={() => void forget(id)} testID={`slack-change-${id}`} /></>}
      </View>}
      {state !== "checked" && <>
        {!bare && <Text style={t.meta}>{w.hint} <Link kit={kit} title={known ? w.page : "Your Slack apps"} url={id === "app" ? v.pages.appLevelTokens : v.pages.install} /></Text>}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, maxWidth: compact ? undefined : 520 }}>
          <TextInput ref={field as never} accessibilityLabel={w.label} value={values[id]} onChangeText={value => type(id, value)} onSubmitEditing={() => void check(id)} placeholder={bare ? `Paste it here: ${w.shape}` : w.shape} autoFocus={bare && !compact} placeholderTextColor={c.foregroundMuted}
            secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} editable={!checking[id]} maxLength={1000} style={[fieldStyle(kit), wrong ? { borderColor: c.statusDanger } : null]} />
          {!!values[id] && !!answer?.retry && !checking[id] && <Button theme={theme} compact={compact} title="Try again" onPress={() => void check(id)} />}
        </View>
      </>}
      {checking[id] ? <Busy kit={kit} words="Checking with Slack" />
        : wrong ? <Warning kit={kit} tone="danger" words={`${wrong.problem ?? "Slack refused it."}${wrong.fix ? ` ${wrong.fix}` : ""}`} />
          : answer?.moved ? <Text style={t.meta}>{w.moved}</Text>
            : state === "kept" ? <Text style={t.meta}>Saved. Paste a new one to replace it.</Text> : null}
    </View>;
  };
  return <View style={{ gap: 16 }}>{(["app", "bot"] as const).filter(id => !only || id === only).map(box)}</View>;
}
