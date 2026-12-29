import { useState } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { actNextRpc, actRpc, type ActInput } from "../shared/setup.ts";
import { Button, errorText } from "./kit";
import { fieldStyle, row, type Kit } from "./parts";
import { pressed } from "./press";
import type { Page } from "./settings";

/**
 * Sends something with a key in it: with a plain call, because React Query would keep it. True: it was taken. What went
 * wrong is said beside the boxes. `id`: the button it came from, which alone turns meanwhile.
 */
export function useSend(p: Page): { busy: boolean; wrong: string | null; send: (a: ActInput, id: string) => Promise<boolean>; clear: () => void; on: (id: string, disabled?: boolean) => { loading: boolean; disabled: boolean; testID: string } } {
  const now = useRpc(actRpc), next = useRpc(actNextRpc), act = p.next ? next : now, [doing, setDoing] = useState<string | null>(null), [wrong, setWrong] = useState<string | null>(null);
  return { busy: doing !== null, wrong, clear: () => setWrong(null), on: (id, disabled) => ({ ...pressed(doing, id, disabled), testID: id }), send: async (a, id) => {
    setDoing(id); setWrong(null);
    try { p.onView(await act(a)); return true; } catch (error) { setWrong(errorText(error)); return false; } finally { setDoing(null); }
  } };
}
/** A masked box for a key. */
export function Secret({ kit, label, shape, value, onChange, onSubmit, busy = false, wrong = false, testID }: { kit: Kit; label: string; shape: string; value: string; onChange: (v: string) => void; onSubmit?: () => void; busy?: boolean; wrong?: boolean; testID: string }) {
  return <View style={{ gap: 6, maxWidth: kit.compact ? undefined : 520 }}>
    <Text style={kit.t.body}>{label}</Text>
    <View style={{ flexDirection: "row" }}><TextInput accessibilityLabel={label} testID={testID} value={value} onChangeText={onChange} onSubmitEditing={onSubmit} placeholder={shape} placeholderTextColor={kit.theme.colors.foregroundMuted} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" spellCheck={false} editable={!busy} maxLength={4000}
      style={[fieldStyle(kit), wrong ? { borderColor: kit.theme.colors.statusDanger } : null]} /></View>
  </View>;
}
export const Back = ({ kit, onBack }: { kit: Kit; onBack: () => void }) => <View style={{ ...row, marginBottom: 20 }}><Button theme={kit.theme} compact={kit.compact} kind="ghost" icon="ChevronLeft" title="Back" onPress={onBack} testID="slack-team-back" /></View>;
