import { useEffect, useRef, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import type { SetupView } from "../shared/setup.ts";
import { Button } from "./kit";
import { Busy, Lines, Link, open, row, Warning } from "./parts";
import { Secret, useSend } from "./send";
import type { Page } from "./settings";

/** Which Cloudflare account the relay goes to, and which one it is in (docs/relay.md, "On Cloudflare"). */
const TERMS = "https://www.cloudflare.com/terms/", PRIVACY = "https://www.cloudflare.com/privacypolicy/";

/** While this is so, WhereItRuns stays on the page, also while the relay is made with a token: the next question may need that once more. */
export const choosing = ({ share }: SetupView): boolean => share.state === "none" || share.state === "making" && share.own;
/** Before anything is made: a new free account with one press, or one they have. `onOwn`: which of the two is on the page. */
export function WhereItRuns({ onOwn, ...p }: Page & { onOwn?: (own: boolean) => void }) {
  const { kit, v, act } = p, { t, theme, compact } = kit, { share } = v, [own, setOwn] = useState(share.own);
  const go = (yes: boolean) => { setOwn(yes); onOwn?.(yes); };
  // They went back while it was made with a token: both are to choose from again.
  const was = useRef(share.own);
  useEffect(() => { if (was.current && !share.own) setOwn(false); was.current = share.own; }, [share.own]);
  if (own) return <>
    <OwnAccount {...p} short />
    {share.state === "none" && !share.naming && !share.accounts.length && <View style={row}><Button theme={theme} compact={compact} kind="ghost" icon="ChevronLeft" title="Use a new free account instead" onPress={() => go(false)} testID="slack-where-new" /></View>}
  </>;
  return <>
    <Text style={t.body}>The relay is a small program that passes the messages on. It runs at Cloudflare, for free. You don't need an account yet, and there is nothing to install.</Text>
    {share.trouble && !share.own && <Warning kit={kit} tone="danger" testID="slack-quick-trouble" words={`${share.trouble.problem} ${share.trouble.fix}`} />}
    <View style={row}>
      <Button theme={theme} compact={compact} kind="primary" title="Set it up" {...act.on("slack-quick-start", { do: "quick-start" })} testID="slack-quick-start" />
      <Button theme={theme} compact={compact} title="Use an account I have" onPress={() => go(true)} testID="slack-where-own" />
    </View>
    <Text style={t.meta}>By pressing Set it up you accept Cloudflare's <Link kit={kit} title="Terms" url={TERMS} /> and <Link kit={kit} title="Privacy Policy" url={PRIVACY} />.</Text>
  </>;
}

/** With a token of an account they have. `short`: then Slack makes the app with a key, else they make it by hand. */
export function OwnAccount({ short = false, ...p }: Page & { short?: boolean }) {
  const { kit, v } = p, { theme, compact, t } = kit, { share } = v, [token, setToken] = useState(""), s = useSend(p), sent = useRef(""), { naming } = share;
  useEffect(() => () => { sent.current = ""; }, []);
  // The box is empty as soon as the token is on its way. It stays here only for the next question: which account, and its name.
  const go = async (more: { account?: string; naming?: string }, id: string) => { const x = token.trim() || sent.current; if (!x || s.busy) return; if (await s.send({ do: "share", token: x, short, ...more }, id)) { sent.current = x; setToken(""); } };
  const leave = async () => { if (await s.send({ do: "share-leave" }, "slack-cf-leave")) { sent.current = ""; setToken(""); } };
  const box = <Secret kit={kit} label="Cloudflare token" shape="Paste it here" value={token} onChange={x => { setToken(x); s.clear(); }} onSubmit={() => { if (!naming && !share.accounts.length) void go({}, "slack-cf-go"); }} busy={s.busy} wrong={!!s.wrong || !!share.trouble && !naming && !share.accounts.length} testID="slack-cf-token" />;
  const none = !sent.current && !token.trim(), again = none && <><Text style={t.meta}>Paste the token again first. It isn't kept.</Text>{box}</>;
  const wrong = s.wrong && <Warning kit={kit} tone="danger" testID="slack-share-trouble" words={s.wrong} />;
  if (share.state === "making") return <Busy kit={kit} words="Putting the relay there" />;
  if (naming) return <View testID="slack-cf-naming" style={{ gap: 10 }}>
    <View style={{ gap: 2 }}><Text style={t.label}>{`${naming.account.name} has no workers.dev name yet`}</Text>
      <Text style={t.meta}>The relay needs one for its address. It is one name for the whole account: it stands in the address of every program that anybody puts there, now and later. In a company's account, ask whoever manages it first.</Text></View>
    <Text style={t.body}>Paseo would take this one: <Text selectable style={{ fontWeight: "600" }}>{`${naming.name}.workers.dev`}</Text></Text>
    {again}{wrong}
    <View style={row}>
      <Button theme={theme} compact={compact} kind="primary" title="Yes, take this name" {...s.on("slack-cf-naming-yes", none)} onPress={() => void go({ account: naming.account.id, naming: naming.name }, "slack-cf-naming-yes")} />
      <Button theme={theme} compact={compact} title="Stop" {...s.on("slack-cf-leave")} onPress={() => void leave()} />
    </View>
    <Text style={t.meta}>Nothing was changed there so far. Want another name? Stop, choose it at Cloudflare under Workers & Pages, and begin here again.</Text>
  </View>;
  if (share.accounts.length) return <View testID="slack-cf-accounts" style={{ gap: 10 }}>
    <Text style={t.label}>Which account gets the relay?</Text>
    <Warning kit={kit} testID="slack-cf-wide" words={`This token can change every Worker in ${share.accounts.length === 2 ? "both" : `all ${share.accounts.length}`} accounts. That is more than the relay needs. Better: delete it at Cloudflare and make one for only that account.`} />
    {again}{wrong}
    <View style={row}>{share.accounts.map(a => <Button key={a.id} theme={theme} compact={compact} title={a.name} {...s.on(`slack-cf-account-${a.id}`, none)} onPress={() => void go({ account: a.id }, `slack-cf-account-${a.id}`)} />)}</View>
    <View style={row}><Button theme={theme} compact={compact} kind="ghost" title="Stop" {...s.on("slack-cf-leave")} onPress={() => void leave()} /><Link kit={kit} title="Delete the token at Cloudflare" url={share.tokensPage} testID="slack-cf-tokens" /></View>
  </View>;
  return <>
    <Text style={t.body}>The relay is a small program that passes the messages on. With a key from Cloudflare, a token, Paseo puts it into your account.{short ? "" : " No account yet? You make one on the same page, and its free plan is enough."}</Text>
    <Warning kit={kit} testID="slack-cf-who" words="Whoever manages that account at Cloudflare can change the relay. Then they could read what is written to the app, and write to your agents. In a company's account that is the company." />
    <Lines kit={kit} lines={["Open Cloudflare. The two permissions are filled in.", "Under Account Resources, choose only the account the relay goes to, instead of all accounts. Under Token expiration, choose 7 days.", "Press Continue to summary, then Create Token. Copy the token: Cloudflare shows it only once."]} />
    <View style={row}><Button theme={theme} compact={compact} kind={token.trim() ? "secondary" : "primary"} icon="ExternalLink" title="Open Cloudflare" onPress={() => open(share.tokenLink)} testID="slack-cf-open" /></View>
    <Text style={t.meta}>Do you see a list of templates instead? Then you just signed in: press the button here once more. Can't you make a token there? In a company's account that may not be allowed.</Text>
    {box}{wrong || share.trouble && !s.busy && <Warning kit={kit} tone="danger" testID="slack-share-trouble" words={`${share.trouble.problem} ${share.trouble.fix}`} />}
    <View style={row}><Button theme={theme} compact={compact} kind={token.trim() ? "primary" : "secondary"} title="Put the relay there" {...s.on("slack-cf-go", !token.trim())} onPress={() => void go({}, "slack-cf-go")} /></View>
    <Text style={t.meta} testID="slack-token-over">While Paseo has the token, it can change every Worker in the accounts you allowed. It uses it once and doesn't keep it. If it doesn't end by itself, <Link kit={kit} title="delete it at Cloudflare" url={share.tokensPage} testID="slack-cf-tokens" />.</Text>
    <Text style={t.meta}>The relay shares the account's free requests with everything else there, and the other way round. Whoever knows its address can use them up, and on a paid account that can cost money. The account's name for its Workers stands in that address, and everybody with an invite link sees it.</Text>
  </>;
}

/** For whoever runs the relay: where it is, and how it gets into another account (server/apps.ts). Nothing while there is none, or while it isn't kept yet. `other`: the button for a new app beside this one, while that can be. */
export function RunsIn({ kit, v, other }: Pick<Page, "kit" | "v"> & { other: ReactNode }) {
  const { t, theme, compact } = kit, at = v.share.runsIn;
  if (!at) return null;
  return <View testID="slack-runs-in" style={{ gap: 14 }}><View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
    <View style={{ flex: 1, minWidth: 180, gap: 2 }}><Text style={t.label}>{at.name ? `Runs in ${at.name}` : "Runs in your Cloudflare account"}</Text>
      <Text style={t.meta}>{`The relay is in ${at.name ? "this Cloudflare account" : "the account you kept it in"}. Whoever manages it could read what your team writes to the app.`}</Text></View>
    <Button theme={theme} compact={compact} icon="ExternalLink" title="Open Cloudflare" onPress={() => open(at.page)} testID="slack-runs-in-open" /></View>
    {other && <><Text style={t.meta} testID="slack-runs-in-other">Do you want it in another account? Set up a new app beside this one. This one goes on until the new one works. Then send your team new links.</Text><View style={row}>{other}</View></>}
  </View>;
}
