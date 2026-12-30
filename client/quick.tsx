import { useEffect, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { SettingsSection } from "@getpaseo/plugin/client/ui";
import { claimLinkRpc } from "../shared/setup.ts";
import { Button } from "./kit";
import { Busy, Card, Lines, Link, open, row, Step, Warning, type Kit } from "./parts";
import { Secret, useSend } from "./send";
import type { Page } from "./settings";

/** One app for a team with a press at Cloudflare, one key from Slack and a press there (server/relay/quick.ts). */
const TERMS = "https://www.cloudflare.com/terms/", PRIVACY = "https://www.cloudflare.com/privacypolicy/", APPS = "https://api.slack.com/apps";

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

export function Quick({ hello, onHand, now, ...p }: Page & { /** The new app beside another: what to do now. */ now: string | null; /** The code, when Slack didn't say who they are. */ hello: ReactNode; onHand: () => void }) {
  const { kit, v } = p, { t, theme, compact } = kit, q = v.share.quick, step = q?.step ?? "none", at = ["none", "making", "claim", "starting"].includes(step) ? 1 : step === "key" ? 2 : step === "allow" ? 3 : 4;
  const s = (n: number) => n < at ? "done" as const : n === at ? "now" as const : "later" as const;
  return <>
    <SettingsSection title={now ? "Your new Slack app" : "Share one app with your team"}><Card kit={kit} testID="slack-quick">
      {now && <Now kit={kit} words={now} />}
      {step === "none" && <Text style={t.body}>Your team writes to one Slack app, and each message goes to the Paseo of whoever wrote it. As its owner you can read what your team writes to the app, and the messages they use its menu on.</Text>}
      <Step kit={kit} n={1} first={step !== "none" && !now} title="Put the relay on Cloudflare" state={s(1)} testID="slack-quick-1">{at === 1 && <Relay {...p} />}</Step>
      <Step kit={kit} n={2} title="Get a key from Slack" state={s(2)} testID="slack-quick-2">{at === 2 && <Key {...p} />}</Step>
      <Step kit={kit} n={3} title="Allow the app in Slack" state={s(3)} testID="slack-quick-3">{at === 3 && <Allow {...p} />}</Step>
      {at === 4 && <Step kit={kit} n={4} title="Say hello" state="now" testID="slack-quick-4">{hello}</Step>}
    </Card></SettingsSection>
    {v.share.gone && <Gone kit={kit} />}
    {v.share.keyLeft && !q?.again && <View style={{ marginBottom: 20 }}><KeyLeft {...p} /></View>}
    {(step === "none" || step === "key") && <View style={{ ...row, marginBottom: 12 }}><Button theme={theme} compact={compact} kind="ghost" icon="ChevronRight" title="Do it by hand" onPress={onHand} testID="slack-quick-hand" /></View>}
  </>;
}

/** One line above the steps: what to do now. Whoever comes back later doesn't know where they were. */
export const Now = ({ kit, words }: { kit: Kit; words: string }) => <View testID="slack-now" style={{ gap: 2 }}><Text style={kit.t.meta}>Do this now</Text><Text style={{ ...kit.t.label, fontSize: 15, lineHeight: 21 }}>{words}</Text></View>;
const NOTHING = "Nothing. The next step opens by itself.";
export function nowWords(v: Page["v"], short: boolean, /** Of the hour to claim it. */ left: number): string {
  const q = v.share.quick, s = v.share.state;
  if (v.relay) return "Say hello to the app in Slack.";
  if (short && q) switch (q.step) {
    case "making": case "starting": return NOTHING;
    case "claim": return q.claim && left ? "Open Cloudflare and claim the relay there. Then come back and press \"Yes, it's there\"." : "The hour is over. Press No and set it up again. Only if you did claim it, press \"Yes, it's there\".";
    case "key": return q.again ? "Press Try again." : "Get a key from Slack and paste it below.";
    case "allow": return q.busy || !q.allow ? NOTHING : "Open Slack and press Allow there.";
  }
  return s === "none" ? short ? "Press Set it up." : "Paste a Cloudflare token below." : s === "making" || s === "starting" ? NOTHING : "Make the app in Slack, install it, and paste its keys below.";
}

function Relay({ kit, v, act }: Page) {
  const { t, theme, compact } = kit, { share } = v, q = share.quick, link = useRpc(claimLinkRpc), [url, setUrl] = useState<string | null>(null), waits = q?.step === "claim" && q.claim, long = useLong(q?.step === "making", 4 * 60_000), left = useMinutes(q?.step === "claim" ? q.until : null), still = waits && left > 0;
  // Asked for once and kept only here, so the press opens it at once.
  useEffect(() => { let on = true; setUrl(null); if (waits) void link({}).then(r => { if (on) setUrl(r.url); }, () => undefined); return () => { on = false; }; }, [waits]);
  if (q?.step === "making") return <Wait kit={kit} words="Making the relay" usual="That usually takes about a minute: Cloudflare gives this computer something to work out first. You can leave this page." late={long ? "This computer may be busy. After ten minutes it stops by itself, and says so here." : null} />;
  if (q?.step === "starting") return <Wait kit={kit} words={share.answered || !share.late ? "It is yours. Waiting until Slack can find it too" : "It is yours. Waiting for its address to answer"} usual="That usually takes 1 to 2 minutes, because the address is new. Then the next step opens by itself." late={share.late && `${share.late.problem} ${share.late.fix}`} />;
  if (q?.step === "claim") {
    return <>
      <Text style={t.body}>{still ? `The relay is there, but it isn't yours yet. Open Cloudflare, sign in or make a free account, and claim it. Otherwise Cloudflare deletes it in ${left === 1 ? "a minute" : `${left} minutes`}.` : "The hour is over. If you didn't claim the relay, Cloudflare has deleted it."}</Text>
      {still && <View style={row}><Button theme={theme} compact={compact} kind="primary" icon="ExternalLink" title="Open Cloudflare" disabled={!url} onPress={() => { if (url) open(url); }} testID="slack-quick-keep" /></View>}
      <View style={{ gap: 8 }}>
        <View style={{ gap: 2 }}><Text style={t.label}>Does Cloudflare show it in your account?</Text><Text style={t.meta}>If it didn't work, or Cloudflare says that somebody has it already, press No. Then this one is thrown away, and you make a new one.</Text></View>
        <View style={row}>
          <Button theme={theme} compact={compact} title="Yes, it's there" {...act.on("slack-quick-claimed", { do: "quick-claimed", yes: true })} testID="slack-quick-claimed" />
          <Button theme={theme} compact={compact} title="No" {...act.on("slack-quick-not-claimed", { do: "quick-claimed", yes: false })} testID="slack-quick-not-claimed" />
        </View>
      </View>
    </>;
  }
  return <>
    <Text style={t.body}>The relay is a small program that passes the messages on. It runs at Cloudflare, for free. You don't need an account yet, and there is nothing to install.</Text>
    {share.trouble && <Warning kit={kit} tone="danger" testID="slack-quick-trouble" words={`${share.trouble.problem} ${share.trouble.fix}`} />}
    <View style={row}><Button theme={theme} compact={compact} kind="primary" title="Set it up" {...act.on("slack-quick-start", { do: "quick-start" })} testID="slack-quick-start" /></View>
    <Text style={t.meta}>By pressing it you accept Cloudflare's <Link kit={kit} title="Terms" url={TERMS} /> and <Link kit={kit} title="Privacy Policy" url={PRIVACY} />.</Text>
  </>;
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

/** They said that they kept it, and it is gone since the hour is over. */
export const Gone = ({ kit }: { kit: Kit }) => <View style={{ marginBottom: 20 }}><Card kit={kit} testID="slack-relay-gone">
  <Warning kit={kit} words="The relay doesn't answer since Cloudflare's hour is over. Look in your Cloudflare account, under Workers & Pages. If it isn't there, Cloudflare has deleted it: stop it below, delete the app at Slack, and set it up again." />
</Card></View>;
/** Slack has no way to throw both of its keys away from here, so the person does it. Stays until they say so. */
export function KeyLeft({ kit, v, act }: Page) {
  const { t, theme, compact } = kit, k = v.share.keyLeft;
  if (!k) return null;
  return <Card kit={kit} testID="slack-key-left">
    <View style={{ gap: 2 }}><Text style={t.label}>Delete the key at Slack</Text><Text style={t.meta}>{k.ended ? "Paseo has ended the key you pasted. The Refresh Token beside it may still work, and it can make new keys." : "Paseo has forgotten the key you pasted, but it still works at Slack, and it can change every app you have."} Delete it at the bottom of the page with your Slack apps.{k.app ? " Slack may also have made an app there that isn't used here. If you see one that you don't know, delete it too." : ""}</Text></View>
    <View style={row}>
      <Button theme={theme} compact={compact} icon="ExternalLink" title="Open your Slack apps" onPress={() => open(APPS)} testID="slack-key-left-open" />
      <Button theme={theme} compact={compact} title="I deleted it" {...act.on("slack-key-gone", { do: "quick-key-gone" })} testID="slack-key-gone" />
    </View>
  </Card>;
}
