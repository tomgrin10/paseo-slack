// The relay in a Cloudflare account the person has: a token, which account, its workers.dev name, then the short steps. Run by shots.mjs --where.
import { ACCOUNT, OTHER, TOKEN } from "../tests/support/fake-cloudflare.ts";
import { CLIENT_SECRET, SIGNING, STRONG } from "../tests/support/fake-slack.ts";
import { OWNER } from "../tests/support/team.ts";

export async function whereShots({ at: press, slack, cf, act, setup, until, check, shot, keys, pages }) {
  const step = s => until(`the step ${s}`, async () => (await setup()).share.quick?.step === s, 60_000), box = (page, id) => page.getByTestId(id).filter({ visible: true }).first(), first = pages[0].page;
  slack.strong.user = OWNER.user; cf.slack.chats.set(OWNER.user, OWNER.dm); cf.accounts.push({ id: OTHER, name: "Dana's own account" }); keys.push(TOKEN, STRONG, CLIENT_SECRET, SIGNING);
  const puts = () => cf.calls.filter(c => c.startsWith("PUT")).length, /** The first page, or the way they are on already. */ begin = /^slack-(ways|setup)$/, open = async (_page, id) => { if (await id("slack-share-open").isVisible()) await id("slack-share-open").click(); await id("slack-quick-1").waitFor(); }, own = async (page, id) => { await open(page, id); if (await id("slack-where-own").isVisible()) await id("slack-where-own").click(); await id("slack-cf-token").waitFor(); };
  await shot("where-1", begin, ["slack-where-own"], open, true);
  await shot("where-own", begin, ["slack-quick-1"], own, true);
  await shot("where-refused", begin, ["slack-share-trouble"], async (page, id) => { await own(page, id); await id("slack-cf-token").fill(`wrong_${"x".repeat(34)}`); await id("slack-cf-go").click(); await id("slack-share-trouble").waitFor(); });
  // One asks and goes on. The others come later, see the same question, and are asked for the token again.
  await shot("where-accounts", begin, ["slack-cf-accounts"], async (page, id) => {
    if (page !== first) { await until("the question", async () => (await setup()).share.accounts.length === 2); await page.reload(); await open(page, id); } else { await own(page, id); await id("slack-cf-token").fill(TOKEN); await id("slack-cf-go").click(); }
    await id("slack-cf-accounts").waitFor();
  }, true);
  check("the token's box is gone once it is sent", await first.getByTestId("slack-cf-token").count() === 0);
  await box(first, `slack-cf-account-${ACCOUNT}`).click(); await box(first, "slack-cf-naming").waitFor();
  check("nothing was made and no name was taken before the yes", puts() === 0 && cf.sub === null);
  await shot("where-name", null, ["slack-cf-naming"], async (page, id) => { if (page !== first) { await page.reload(); await open(page, id); } await id("slack-cf-naming").waitFor(); }, true);
  await box(first, "slack-cf-leave").click(); await until("stopped", async () => !(await setup()).share.naming); check("Stop leaves nothing", puts() === 0 && (await setup()).share.state === "none"); await box(first, "slack-cf-open").waitFor();
  // Once more with one account only, and yes.
  cf.accounts.pop(); await box(first, "slack-cf-token").fill(TOKEN); await box(first, "slack-cf-go").click(); await box(first, "slack-cf-naming").waitFor(); const { name } = (await setup()).share.naming;
  let go; cf.hold = new Promise(r => { go = r; }); await box(first, "slack-cf-naming-yes").click(); await until("making", async () => (await setup()).share.state === "making"); await shot("where-making", null, ["slack-quick-1"], async (page, id) => { if (page !== first) await page.reload(); await id("slack-quick-1").waitFor(); }); go();
  await step("key"); check("the account has the very name that was shown", cf.sub === name); check("nobody has to claim anything", !cf.calls.some(c => c.includes("provisioning")));
  await shot("where-key", "slack-quick-key", ["slack-quick-2"]);
  await act({ do: "quick-app", key: STRONG }); let link = ""; await until("the link", async () => { link = (await setup()).share.quick?.allow ?? ""; return link; });
  slack.strong.codes.set("mine", { user: OWNER.user }); await fetch(cf.here(`https://${cf.script}.${cf.sub}.workers.dev/back?state=${new URL(link).searchParams.get("state")}&code=mine`));
  await until("in", async () => (await setup()).relay?.state === "connected"); await shot("where-runs-in", "slack-rows", ["slack-runs-in"], press("slack-go-team"), true);
  // Into another account: a new app beside this one.
  check("the page says how it gets into another account", await until("the sentence", () => box(first, "slack-runs-in-other").isVisible().catch(() => false)));
  await box(first, "slack-runs-in-new").click(); await until("begun", async () => (await setup()).beside.next);
  await shot("where-beside", null, ["slack-now", "slack-where-own"], async (page, id) => { if (page !== first) await page.reload(); await id("slack-where-own").waitFor(); }, true);
  await shot("where-beside-own", null, ["slack-now", "slack-cf-token"], async (page, id) => { if (page !== first) await page.reload(); await id("slack-where-own").click(); await id("slack-cf-token").waitFor(); }, true);
}
