import { useState } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { agentsRpc } from "../shared/setup.ts";
import { Button, errorText } from "./kit";
import { PressScale } from "./motion";
import { Busy, Card, fieldStyle, row, Warning, type Kit } from "./parts";

const SHOWN = 50;
/** Which agent gets the messages: the newest first, or what the box finds in names and projects. */
export function Agents({ kit, now, busy, onPick, onClose }: { kit: Kit; now: string | null; busy: boolean; onPick: (id: string) => void; onClose: () => void }) {
  const { theme, compact, t } = kit, c = theme.colors, list = useRpc(agentsRpc), [find, setFind] = useState("");
  const all = useQuery({ queryKey: ["slack", "agents"], queryFn: () => list({}), staleTime: 0, retry: false });
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (all.data?.agents ?? []).filter(a => { const text = `${a.title} ${a.project ?? ""}`.toLowerCase(); return words.every(w => text.includes(w)); });
  return <Card kit={kit} testID="slack-agents">
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
      <TextInput accessibilityLabel="Find an agent" value={find} onChangeText={setFind} placeholder="Find an agent" placeholderTextColor={c.foregroundMuted} autoCorrect={false} autoCapitalize="none" autoFocus={!compact} style={fieldStyle(kit)} testID="slack-agent-find" />
      <Button theme={theme} compact={compact} title="Cancel" onPress={onClose} testID="slack-agent-cancel" />
    </View>
    {all.isPending ? <Busy kit={kit} words="Loading your agents" />
      : all.error ? <><Warning kit={kit} words={`Couldn't read your agents: ${errorText(all.error)}`} /><View style={row}><Button theme={theme} compact={compact} title="Try again" loading={all.isFetching} onPress={() => void all.refetch()} /></View></>
        : !found.length ? <Text style={t.meta} testID="slack-agents-none">{words.length ? "No agent is called that." : "There is no agent yet. Start one in Paseo first."}</Text>
          : <ScrollView style={{ maxHeight: compact ? 352 : 308, marginHorizontal: -8 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
            {found.slice(0, SHOWN).map(a => <PressScale key={a.id} testID={`slack-agent-${a.id}`} accessibilityRole="button" accessibilityLabel={a.project ? `${a.title}, ${a.project}` : a.title} accessibilityState={{ selected: a.id === now, disabled: busy }} disabled={busy} onPress={() => onPick(a.id)}
              style={({ pressed, hovered }) => ({ minHeight: 44, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 6, flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: pressed ? c.surface2 : hovered ? c.surface1 : "transparent" })}>
              <View style={{ flex: 1, minWidth: 0 }}><Text numberOfLines={1} style={t.body}>{a.title}</Text>{a.project ? <Text numberOfLines={1} style={t.meta}>{a.project}</Text> : null}</View>
              {a.id === now && <Icon name="Check" size={14} color={c.foreground} />}
            </PressScale>)}
            {found.length > SHOWN && <Text style={[t.meta, { padding: 8 }]}>{`${found.length - SHOWN} more. Write part of a name to find them.`}</Text>}
          </ScrollView>}
  </Card>;
}
