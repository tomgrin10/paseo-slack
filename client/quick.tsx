import { useEffect, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { claimLinkRpc } from "../shared/setup.ts";
import { Button } from "./kit";
import { Busy, Lines, Link, open, row, Warning, type Kit } from "./parts";
import { Stage, type P } from "./places";
import { Secret, useSend } from "./send";
import type { Page } from "./settings";
import { choosing, WhereItRuns } from "./where";

/** One app for a team with a press at Cloudflare, one key from Slack and a press there (server/relay/quick.ts). */
const APPS = "https://api.slack.com/apps";

/** Whether this has been on the page for longer than it should take. */
export function useLong(on: boolean, ms: number): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => { setLong(false); if (!on) return; const timer = setTimeout(() => setLong(true), ms); return () => clearTimeout(timer); }, [on, ms]);
  return long;
}
/** Whole minutes until then, counted on while the page is open. 0: it is over. */
export function useMinutes(until: number | null): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (until === null) return; setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 5_000); return () => clearInterval(timer); }, [until]);
  return until === null ? 0 : Math.max(0, Math.ceil((until - now) / 60_000));
}
function Wait({ kit, words, usual, late }: { kit: Kit; words: string; usual: string; late: string | null }) {
  return <View style={{ gap: 6 }}><Busy kit={kit} words={words} />{late ? <Warning kit={kit} testID="slack-quick-late" words={`This takes longer than usual. ${late}`} /> : <Text style={kit.t.meta}>{usual}</Text>}</View>;
}

/** Before the relay is theirs and answers: back to the choice between a new free account and one they have. Nothing to agree to first. */
export function GoBack({ kit, apps, onPress }: Pick<P, "kit" | "apps"> & { onPress?: () => void }) {
  const on = apps.on("slack-quick-back", "back");
  return <Button theme={kit.theme} compact={kit.compact} kind="ghost" icon="ChevronLeft" title="Go back" {...on} onPress={() => { onPress?.(); on.onPress(); }} testID="slack-quick-back" />;
}
/** What Go back leaves there, and why it didn't work. */
export function GoBackWords({ kit, v, apps }: Pick<P, "kit" | "v" | "apps">) {
  const wrong = apps.wrong?.id === "slack-quick-back" ? apps.wrong.words : null;
  return <>{v.share.state === "starting" && v.share.quick?.step !== "claim" && <Text style={kit.t.meta} testID="slack-quick-back-words">If you go back now, this relay stays in your Cloudflare account until you delete it. "Still to do" on this page then shows you where.{v.share.late?.missing ? " If you then make it again, it gets a new name. That may help sooner, but not for sure." : ""}</Text>}
    {wrong && <Warning kit={kit} tone="danger" testID="slack-quick-back-wrong" words={wrong} />}</>;
}

export function Quick({ hello, onHand, back, section, apps, ...p }: Page & Pick<P, "apps"> & { section: string; /** The code, when Slack didn't say who they are. */ hello: ReactNode; onHand: () => void; /** Before anything is begun. */ back: ReactNode }) {
  const { kit, v } = p, { t, theme, compact } = kit, q = v.share.quick, step = q?.step ?? "none", left = useMinutes(q?.step === "claim" ? q.until : null), [no, setNo] = useState(false);
  useEffect(() => { if (step !== "claim") setNo(false); }, [step]);
  const hand = <Button theme={theme} compact={compact} kind="ghost" title="Do it by hand" onPress={onHand} testID="slack-quick-hand" />;
  if (step === "key") return <Stage kit={kit} section={section} n={2} of={3} title="Get a key from Slack" testID="slack-quick-2" foot={hand}><Key {...p} /></Stage>;
  if (step === "allow") return <Stage kit={kit} section={section} n={3} of={3} title="Allow the app in Slack" waits={!!q!.busy} testID="slack-quick-3"><Allow {...p} /></Stage>;
  if (step === "hello") return <Stage kit={kit} section={section} n={4} of={4} title="Say hello" testID="slack-quick-4">{hello}</Stage>;
  const waits = step === "making" || step === "starting", asked = !!v.share.naming || v.share.accounts.length > 0, title = step === "none" || step === "making" ? "Put the relay on Cloudflare" : step === "starting" ? "Waiting for the relay" : q!.claim && left ? "Claim the relay at Cloudflare" : "The hour is over";
  return <Stage kit={kit} section={section} n={1} of={3} title={title} waits={waits} testID="slack-quick-1" foot={step === "claim" && no ? undefined : step !== "none" ? <GoBack kit={kit} apps={apps} /> : !asked ? <>{back}{hand}</> : undefined}>
    {step === "none" && !asked && <Text style={t.body}>Your team writes to one Slack app, and each message goes to the Paseo of whoever wrote it. As its owner you can read what your team writes to the app, and the messages they use its menu on.</Text>}
    {choosing(v) ? <WhereItRuns {...p} /> : <Relay {...p} left={left} no={no} setNo={setNo} />}<GoBackWords kit={kit} v={v} apps={apps} /></Stage>;
}

/** Cloudflare's claim page. Asked for once and kept only here, so the press opens it at once. */
function useClaim(on: boolean, next?: true): string | null {
  const link = useRpc(claimLinkRpc), [url, setUrl] = useState<string | null>(null);
  useEffect(() => { let here = true; setUrl(null); if (on) void link({ next }).then(r => { if (here) setUrl(r.url); }, () => undefined); return () => { here = false; }; }, [on, next]);
  return url;
}
const minutes = (left: number): string => left === 1 ? "a minute" : `${left} minutes`;

function Relay({ kit, v, act, left, next, no, setNo }: Page & { /** Of the hour to claim it. */ left: number; /** They said No: what they can do. With that they are at the choice already, so nothing else goes back to it. */ no: boolean; setNo: (no: boolean) => void }) {
  const { t, theme, compact } = kit, { share } = v, q = share.quick, waits = q?.step === "claim" && q.claim, url = useClaim(waits, next), long = useLong(q?.step === "making", 4 * 60_000), still = waits && left > 0;
  if (q?.step === "making") return <Wait kit={kit} words="Making the relay" usual="That usually takes about a minute: Cloudflare gives this computer something to work out first. You can leave this page." late={long ? "This computer may be busy. After ten minutes it stops by itself, and says so here." : null} />;
  if (q?.step === "starting") return <Wait kit={kit} words={share.answered || !share.late ? "It is yours. Waiting until Slack can find it too" : "It is yours. Waiting for its address to answer"} usual="That usually takes 1 to 2 minutes, because the address is new. Then the next step opens by itself." late={share.late && `${share.late.problem} ${share.late.fix}`} />;
  if (q?.step !== "claim") return null;
  const page = still && <View style={row}><Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title="Open Cloudflare" disabled={!url} onPress={() => { if (url) open(url); }} testID="slack-quick-keep" /></View>;
  const yes = (title: string) => <Button theme={theme} compact={compact} title={title} {...act.on("slack-quick-claimed", { do: "quick-claimed", yes: true })} testID="slack-quick-claimed" />;
  // Nothing is thrown away before they chose what comes instead.
  if (no) return <View testID="slack-quick-no" style={{ gap: 14 }}>
    {still && <><Text style={t.body}>{`Press Claim once more first: open Cloudflare again here, also if it said that something went wrong. The relay is kept for you for ${left === 1 ? "one more minute" : `${left} more minutes`}.`}</Text>
      {page}<View style={row}>{yes("Now it's there")}</View></>}
    <View style={{ gap: 8 }}>
      <View style={{ gap: 2 }}><Text style={t.label}>{still ? "It still doesn't work?" : "What do you want to do?"}</Text>
        <Text style={t.meta}>{`With a Cloudflare account that you have already, there is nothing to claim: you make a token there and paste it here. Or make a new relay and claim that one.${still ? " Either way, Paseo throws this one away." : ""}`}</Text></View>
      <View style={row}>
        <Button theme={theme} compact={compact} title="Use an account I have" {...act.on("slack-quick-no-own", { do: "quick-claimed", yes: false, own: true })} testID="slack-quick-no-own" />
        <Button theme={theme} compact={compact} title="Make a new relay" {...act.on("slack-quick-not-claimed", { do: "quick-claimed", yes: false })} testID="slack-quick-not-claimed" />
      </View>
    </View>
    <View style={{ ...row, marginLeft: -8 }}><Button theme={theme} compact={compact} kind="ghost" icon="ChevronLeft" title="Back" onPress={() => setNo(false)} testID="slack-quick-no-back" /></View>
  </View>;
  return <>
    <Text style={t.body}>{still ? `The relay is the small program that passes the messages on. It is there, but it isn't yours yet. Open Cloudflare, sign in or make a free account, and claim it. Otherwise Cloudflare deletes it in ${minutes(left)}.` : "If you didn't claim the relay, Cloudflare has deleted it: press No. Only if you did claim it, press \"Yes, it's there\"."}</Text>
    {page}
    <View style={{ gap: 8 }}>
      <View style={{ gap: 2 }}><Text style={t.label}>Does Cloudflare show it in your account?</Text>{still && <Text style={t.meta}>If something went wrong there, or Cloudflare says that somebody has it already, press No. You then see what you can do.</Text>}</View>
      <View style={row}>{yes("Yes, it's there")}<Button theme={theme} compact={compact} title="No" disabled={act.doing !== null} onPress={() => setNo(true)} testID="slack-quick-no-open" /></View>
    </View>
  </>;
}

/** They said yes. Until the hour is over they can go back to Cloudflare's page, if they hadn't claimed it after all. */
export function ClaimLater({ kit, until, act, next }: Pick<Page, "kit" | "act" | "next"> & { until: number }) {
  const { t, theme, compact } = kit, left = useMinutes(until), url = useClaim(true, next);
  return <View style={{ gap: 10 }} testID="slack-claim-later">
    <Text style={t.meta}>{left ? `Does Cloudflare show the relay in your account? Then all is well. If not, open its claim page again and press Claim. Otherwise Cloudflare deletes the relay in ${minutes(left)}, and nothing arrives from Slack any more.` : "The hour is over."}</Text>
    <View style={row}>
      <Button theme={theme} compact={compact} icon="ExternalLink" title="Open the claim page" disabled={!url || !left} onPress={() => { if (url) open(url); }} testID="slack-claim-later-open" />
      <Button theme={theme} compact={compact} title="It's in my account" {...act.on("slack-claim-sure", { do: "quick-claim-sure" })} testID="slack-claim-sure" />
    </View>
  </View>;
}

function Key(p: Page) {
  const { kit, v } = p, { t, theme, compact } = kit, [key, setKey] = useState(""), s = useSend(p);
  // The box is empty as soon as the key is on its way, also when Slack says no.
  const go = async () => { const x = key.trim(); if (!x || s.busy) return; setKey(""); await s.send({ do: "quick-app", key: x }, "slack-quick-app"); };
  return <>
    <View style={row}><Button theme={theme} compact={compact} kind={key.trim() ? "secondary" : "primary"} icon="ExternalLink" title="Open Slack" onPress={() => open(APPS)} testID="slack-quick-key-open" /></View>
    <Lines kit={kit} lines={["At the bottom of that page, under Your App Configuration Tokens, press Generate Token. Choose your workspace and press Generate.", "It has to be your own key, from your own Slack account: the app answers only whoever the key belongs to.", "Copy the Access Token. It is the one that begins with xoxe.xoxp, not the Refresh Token beside it."]} />
    <Warning kit={kit} testID="slack-quick-power" words="This key can change and delete every Slack app you have in that workspace. Paseo makes this one app with it, keeps it only in memory, and ends it then, after ten minutes at the latest." />
    <Secret kit={kit} label="Access Token" shape="xoxe.xoxp-…" value={key} onChange={x => { setKey(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} wrong={!!s.wrong} testID="slack-quick-key" />
    {s.wrong ? <Warning kit={kit} tone="danger" testID="slack-quick-wrong" words={s.wrong} /> : v.share.quick?.wrong && !s.busy && <Warning kit={kit} testID="slack-quick-not-mine" words={v.share.quick.wrong} />}
    {!s.wrong && !s.busy && v.share.quick?.again && <Warning kit={kit} testID="slack-quick-kept" words="The last try didn't work. The key is still in memory for a few minutes, so you don't have to paste it again." />}
    <View style={row}>
      {v.share.quick?.again && !key.trim() ? <Button theme={theme} compact={compact} kind="primary" title="Try again" {...s.on("slack-quick-again")} onPress={() => void s.send({ do: "quick-again" }, "slack-quick-again")} />
        : <Button theme={theme} compact={compact} kind={key.trim() ? "primary" : "secondary"} title="Make the app" {...s.on("slack-quick-app", !key.trim())} onPress={() => void go()} />}
    </View>
    {s.busy && <Text style={t.meta}>Slack makes the app now. That takes a few seconds.</Text>}
  </>;
}

function Allow(p: Page) {
  const { kit, v, act } = p, { t, theme, compact } = kit, [hand, setHand] = useState(false), q = v.share.quick!, [went, setWent] = useState(false), slow = useLong(!q.allow && !q.busy, 30_000);
  if (q.busy) return <Wait kit={kit} words="Slack answered. Connecting" usual="That takes a few seconds." late={null} />;
  if (hand) return <ByHand {...p} onBack={() => setHand(false)} />;
  return <>
    {q.account && <View style={{ gap: 8 }} testID="slack-quick-account">
      <Text style={t.body}>This key belongs to {q.account.name ? <Text style={{ fontWeight: "600" }}>@{q.account.name}</Text> : "this account"}. Your app will answer only them. <Link kit={kit} title="See the account" url={q.account.url} /></Text>
      <View style={row}><Button theme={theme} compact={compact} small kind="ghost" title="That's not me" {...act.on("slack-quick-not-me", { do: "quick-not-me" })} testID="slack-quick-not-me" /></View>
    </View>}
    <Text style={t.body}>{q.account ? "Is that you? Then press Allow in Slack. The app writes to you there, and you're done." : "Press Allow in Slack. Then you send the app a short code, so it knows who you are."}</Text>
    {q.plain && <Text style={t.meta} testID="slack-quick-plain">Slack didn't take the agent part, so it may not show the app as an agent. Everything else works.</Text>}
    {q.wrong && <Warning kit={kit} tone="danger" testID="slack-quick-allow-wrong" words={q.wrong} />}
    <View style={row}><Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title="Open Slack" disabled={!q.allow} onPress={() => { if (q.allow) { open(q.allow); setWent(true); } }} testID="slack-quick-allow" />
      {!q.allow ? <Busy kit={kit} words="Connecting to the relay" /> : went && <Busy kit={kit} words="Waiting for your Allow" />}</View>
    {slow && <Warning kit={kit} testID="slack-quick-late" words="This takes longer than usual. This computer can't reach the relay right now. Check its internet connection, and whether your network blocks workers.dev. It is tried again by itself." />}
    <View style={row}><Button theme={theme} compact={compact} small={!q.wrong} kind={q.wrong ? "secondary" : "ghost"} title="Do it by hand" onPress={() => setHand(true)} testID="slack-quick-allow-hand" /></View>
    <Text style={t.meta}>Does Slack say Request to Install? Press that. Once an admin of your workspace has said yes, press Open Slack here again.</Text>
  </>;
}

/** The same on the app's own page at Slack. The rest of the app is known here already, so only the token for posting is pasted. */
function ByHand({ onBack, ...p }: Page & { onBack: () => void }) {
  const { kit, v } = p, { t, theme, compact } = kit, [bot, setBot] = useState(""), s = useSend(p);
  const go = async () => { if (bot.trim() && !s.busy && await s.send({ do: "share-app", bot: bot.trim() }, "slack-quick-bot-go")) setBot(""); };
  return <>
    {v.share.quick!.wrong && <Warning kit={kit} testID="slack-quick-allow-wrong" words={v.share.quick!.wrong} />}
    <View style={row}><Button theme={theme} compact={compact} kind={bot.trim() ? "secondary" : "primary"} icon="ExternalLink" title="Open Install App" disabled={!v.share.install} onPress={() => open(v.share.install!)} testID="slack-quick-install" /></View>
    <Lines kit={kit} lines={["Press Install, then Allow.", "Copy the Bot User OAuth Token and paste it here."]} />
    <Secret kit={kit} label="Bot token" shape="xoxb-…" value={bot} onChange={x => { setBot(x); s.clear(); }} onSubmit={() => void go()} busy={s.busy} wrong={!!s.wrong} testID="slack-quick-bot" />
    {s.wrong && <Warning kit={kit} tone="danger" testID="slack-quick-bot-wrong" words={s.wrong} />}
    <View style={row}><Button theme={theme} compact={compact} kind={bot.trim() ? "primary" : "secondary"} title="Connect it" {...s.on("slack-quick-bot-go", !bot.trim())} onPress={() => void go()} /><Button theme={theme} compact={compact} kind="ghost" title="Back" onPress={onBack} testID="slack-quick-bot-back" /></View>
    <Text style={t.meta}>Then you send the app a short code in Slack, so it knows it's you.</Text>
  </>;
}

/** Slack has no way to throw both of its keys away from here, so the person does it. Stays until they say so. */
export function DeleteKey({ kit, k, act }: Pick<Page, "kit" | "v" | "act"> & { k: NonNullable<Page["v"]["share"]["keyLeft"]> }) {
  const { t, theme, compact } = kit;
  return <View style={{ gap: 10 }} testID="slack-key-left">
    <Text style={t.meta}>{k.ended ? "Paseo has ended the key you pasted. The Refresh Token beside it may still work, and it can make new keys." : "Paseo has forgotten the key you pasted, but it still works at Slack, and it can change every app you have."} Delete it at the bottom of the page with your Slack apps.{k.app ? " Slack may also have made an app there that isn't used here. If you see one that you don't know, delete it too." : ""}</Text>
    <View style={row}>
      <Button theme={theme} compact={compact} icon="ExternalLink" title="Open your Slack apps" onPress={() => open(APPS)} testID="slack-key-left-open" />
      <Button theme={theme} compact={compact} title="I deleted it" {...act.on("slack-key-gone", { do: "quick-key-gone" })} testID="slack-key-gone" />
    </View>
  </View>;
}
