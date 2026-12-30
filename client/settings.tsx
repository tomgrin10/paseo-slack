import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useRpc, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actNextRpc, actRpc, appsRpc, setupRpc, type ActInput, type AppsDo, type PageView, type SetupView } from "../shared/setup.ts";
import { MakeAgent } from "./agent-app";
import { Drop } from "./drop";
import { Help } from "./help";
import { Button, errorText } from "./kit";
import { Look, Main } from "./main";
import { Busy, Card, useKit, Warning, type Kit } from "./parts";
import { groups, Section, Shell, type P, type Place } from "./places";
import { pressed } from "./press";
import { begun, SetUp } from "./setup";
import { joining, People } from "./team";
import { Who } from "./who";

const KEY = ["slack", "setup"];
type Act = { /** `id`: the button it came from. */ run: (a: ActInput, id?: string) => void; /** The button of what is being done now. */ doing: string | null; /** A button that does this. */ on: (id: string, a: ActInput) => { loading: boolean; disabled: boolean; onPress: () => void } };
export type Page = { kit: Kit; v: SetupView; act: Act; onView: (v: PageView) => void; /** It is about the new app, set up beside the one in use. */ next?: true };
/** An app is in use here: somebody is in it, or one of its keys was refused. */
export const inUse = (v: SetupView): boolean => v.connected && !joining(v) && !v.join && (!!v.person || refusedBox(v) !== null);
export const refusedBox = (v: SetupView): "app" | "bot" | null => v.relay ? null : v.boxes.app === "refused" ? "app" : v.boxes.bot === "refused" ? "bot" : null;

/** Everything about Slack: how it is and what is still to do, then a row for each other thing. While something is being set up, only the step they are at. */
export function SettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const kit = useKit(theme, layout.compact), toast = useToast(), cache = useQueryClient(), [trail, setTrail] = useState<{ to: Place; open: string | null }[]>([]);
  const read = useRpc(setupRpc), act = useRpc(actRpc), actNext = useRpc(actNextRpc), apps = useRpc(appsRpc);
  const page = useQuery({
    queryKey: KEY, queryFn: () => read({}), staleTime: 0, retry: false, refetchOnWindowFocus: true,
    refetchInterval: q => {
      const v = q.state.data;
      if (!v) return 5_000;
      if (v.move.state === "moving" || v.move.state === "returning") return 1_000;
      // A team's app: somebody has to do something in Slack, at Cloudflare or in their own Paseo.
      if (v.join || v.share.quick || v.share.unheard || v.beside.next || v.beside.switching) return 1_500;
      if (v.relay && v.relay.state !== "connected") return v.relay.state === "removed" || v.relay.state === "refused" ? 20_000 : 1_500;
      if (v.share.state === "making" || v.share.state === "starting") return 1_500;
      if (v.relay?.owner) return v.share.update === "settling" ? 1_500 : 5_000;
      if (!v.connected) return false;
      return v.code?.state === "open" || v.state !== "connected" && v.state !== "unauthorized" ? 1_500 : v.waiting.count || v.waiting.refused || v.menuNeeds ? 5_000 : 20_000;
    },
  });
  const onView = (v: PageView) => cache.setQueryData(KEY, v);
  const change = useMutation({ mutationFn: (x: { a: ActInput; id: string; next?: true } | { apps: AppsDo; how?: { anyway?: boolean; id?: string }; id: string }) => "apps" in x ? apps({ do: x.apps, ...x.how }) : x.next ? actNext(x.a) : act(x.a), onSuccess: onView,
    // About an app itself it stays on the page, beside the button.
    onError: (error, x) => { if (!("apps" in x)) toast.error(errorText(error)); void page.refetch(); } });
  const v = page.data, is = v && [inUse(v), begun(v), v.relay?.owner, !!v.beside.next, !!v.beside.other, v.beside.other?.newer, v.beside.switching].join();
  // Another app is there now, or none: the place that was open was about the one before.
  useEffect(() => { setTrail([]); }, [is]);
  if (!v) return page.error
    ? <Card kit={kit}><Warning kit={kit} words={`Couldn't read the Slack setup: ${errorText(page.error)}`} /><Button theme={theme} compact={kit.compact} title="Try again" loading={page.isFetching} onPress={() => void page.refetch()} /></Card>
    : <Busy kit={kit} words="Loading" />;
  const doing = change.isPending ? change.variables.id : null, acts = (next?: true): Act => { const run: Act["run"] = (a, id = a.do) => change.mutate({ a, id, ...(next ? { next } : {}) }); return { run, doing, on: (id, a) => ({ ...pressed(doing, id), onPress: () => run(a, id) }) }; };
  const here = trail.at(-1), clear = () => { if (change.isError) change.reset(); };
  const p: P = { kit, v, page: v, onView, act: acts(), at: here?.open ?? null, go: (to, open) => { clear(); setTrail(all => [...all, { to, open: open ?? null }]); }, home: () => { clear(); setTrail([]); },
    apps: { on: (id, what, how) => ({ ...pressed(doing, id), onPress: () => change.mutate({ apps: what, id, ...(how ? { how } : {}) }) }), wrong: change.isError && "apps" in change.variables ? { id: change.variables.id, words: errorText(change.error) } : null, clear } };
  const again = async () => { try { onView(await read({ fresh: true })); } catch (error) { toast.error(errorText(error)); } };
  const root = v.move.state === "moving" || v.move.state === "returning" ? <Moving {...p} /> : v.beside.switching ? <Switching kit={kit} />
    : v.beside.next ? <SetUp key="next" {...p} v={v.beside.next} next act={acts(true)} again={again} /> : inUse(v) ? <Main {...p} /> : <SetUp key="first" {...p} again={again} />;
  return <Shell kit={kit} trail={trail.map(x => x.to)} onBack={() => { clear(); setTrail(all => all.slice(0, -1)); }}><View key={trail.map(x => x.to).join("/")} style={groups}>
    {!here ? root : here.to === "now" ? <Main {...p} /> : here.to === "who" ? <Who {...p} /> : here.to === "team" ? <People {...p} /> : here.to === "look" ? <Look {...p} /> : here.to === "agent" ? <MakeAgent {...p} /> : here.to === "help" ? <Help {...p} /> : <Drop {...p} />}
  </View></Shell>;
}

function Moving({ kit, v }: Page) {
  const back = v.move.state === "returning";
  return <Section kit={kit} title={back ? `Going back to ${v.move.name}` : "Moving here"}><Card kit={kit} testID="slack-moving">
    <Busy kit={kit} words={back ? `${v.move.name} is taking the Slack app back.` : `Taking over the Slack app from ${v.move.name}.`} />
    <Text style={kit.t.meta}>{back ? "If that doesn't work, it stays here." : `If that doesn't work, it goes back to ${v.move.name} by itself within two minutes.`} What you write in Slack meanwhile isn't lost.</Text>
  </Card></Section>;
}
const Switching = ({ kit }: { kit: Kit }) => <Section kit={kit} title="Your new Slack app"><Card kit={kit} testID="slack-beside-switching"><Busy kit={kit} words="It works. Switching to it" /><Text style={kit.t.meta}>That takes a few seconds.</Text></Card></Section>;
