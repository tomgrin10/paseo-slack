// One Slack app for a team without a token: a press at Cloudflare, one key from Slack, a press there. Run by shots.mjs --quick.
import { CLAIM, TEMPORARY } from "../tests/support/fake-cloudflare.ts";
import { CLIENT_SECRET, SIGNING, STRONG } from "../tests/support/fake-slack.ts";
import { DANA, OWNER } from "../tests/support/team.ts";

export async function quickShots({ slack, cf, act, setup, until, check, shot, keys, call, pages }) {
  const step = s => until(`the step ${s}`, async () => (await setup()).share.quick?.step === s, 60_000), box = (page, id) => page.getByTestId(id).filter({ visible: true }).first();
  slack.strong.user = OWNER.user; cf.slack.chats.set(OWNER.user, OWNER.dm); cf.sub = "acme-example"; keys.push(CLAIM, TEMPORARY, STRONG, CLIENT_SECRET, SIGNING);
  const first = pages[0].page, open = async (_page, id) => { await id("slack-share-open").click(); await id("slack-quick-start").waitFor(); };
  await shot("quick-1", "slack-steps", ["slack-quick-1"], open, true);
  await shot("quick-hand", "slack-steps", ["slack-share-1"], async (page, id) => { await open(page, id); await id("slack-quick-hand").click(); await id("slack-cf-token").waitFor(); });
  cf.fail = ["POST", 429]; await act({ do: "quick-start" }); await until("the trouble", async () => (await setup()).share.trouble); await shot("quick-trouble", "slack-steps", ["slack-quick-trouble"], open);
  let go; cf.hold = new Promise(r => { go = r; });
  await box(first, "slack-quick-start").click(); await step("making"); await shot("quick-making", "slack-quick", ["slack-quick-1"]); go();
  await step("claim"); await shot("quick-keep", "slack-quick-keep", ["slack-quick-1"], undefined, true);
  check("the claim link is only given to the page that asks for it", (await call("slack.claim-link")).url === CLAIM && !JSON.stringify(await setup()).includes(CLAIM));
  cf.quiet = true; await box(first, "slack-quick-claimed").click(); await until("kept", async () => (await setup()).share.quick?.step !== "claim");
  if ((await setup()).share.quick.step === "starting") await shot("quick-starting", "slack-quick", ["slack-quick-1"]);
  cf.quiet = false; await step("key"); await shot("quick-key", "slack-quick-key", ["slack-quick-2"], undefined, true);
  slack.fail("apps.manifest.create", { error: "invalid_manifest", errors: [{ message: "didn't respond", pointer: "/settings/event_subscriptions/request_url" }] });
  await box(first, "slack-quick-key").fill(STRONG); await box(first, "slack-quick-app").click(); await box(first, "slack-quick-wrong").waitFor();
  check("the key's box is empty once it is sent, also when Slack says no", await box(first, "slack-quick-key").inputValue() === "");
  await shot("quick-again", null, ["slack-quick-again"]);
  await box(first, "slack-quick-again").click(); await step("allow"); await until("the link", async () => (await setup()).share.quick?.allow); await shot("quick-allow", "slack-quick-allow", ["slack-quick-3"], undefined, true);
  const back = async (user, code) => { const state = new URL((await setup()).share.quick.allow).searchParams.get("state"); slack.strong.codes.set(code, { user }); const r = await fetch(cf.here(`https://${cf.script}.${cf.sub}.workers.dev/back?state=${state}&code=${code}`)); return r.text(); };
  await back(DANA.user, "wrong"); await until("somebody else", async () => (await setup()).share.quick?.wrong && (await setup()).share.quick.allow); await shot("quick-somebody-else", "slack-quick-allow-wrong", ["slack-quick-allow-wrong"]);
  const html = await back(OWNER.user, "right"); check("the page after Allow says only: go back", /Go back to Paseo/.test(html) && !html.includes("right"));
  await until("in", async () => (await setup()).relay?.state === "connected"); await shot("quick-done", "slack-invite", ["slack-status", "slack-key-left", "slack-invite"], undefined, true);
  await box(first, "slack-key-gone").click(); await until("gone", async () => !(await setup()).share.keyLeft); check("I deleted it takes the reminder away", true);
}
