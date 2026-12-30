// What the README and the plugin's page show, light and dark, at twice the size. Run by shots.mjs --readme.
// The chat is taken step by step: scripts/readme-scene.mjs puts those pictures beside a drawn phone.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { chart, engine } from "./shots-chat.mjs";
import { FAKE_DEVELOPER, pressPayload } from "../tests/support/fake-slack.ts";

const HELLO = "Look after the shop's site", SHOES = "Are the new shoes in the shop?", DIP = "Why does this dip on Tuesday?", PRICES = "Put the new price page up", VOICE = "Call Dana back about the invoice, and tell her it went out this morning.", NOA = "Can you answer Noa? Keep it short";
const THERE = "Yes, since this morning. All sizes are there, and the photos too.", WHY = "Orders stopped for two hours on Tuesday while the payment page was down.", DONE = "Then staging it is. It is up in a minute.", LATE = "Dana knows: the invoice went out at nine.", YES = "Answer for Noa: \"Yes, the export has all columns since Monday.\"";

export async function readmeShots({ slack, call, act, setup, until, sleep, check, results, browser, pages, plain, url, client, cli, root, home, port, out, exec }) {
  const dictation = await engine(home);
  try {
    const gate = n => join(root, `gate-${n}`), pass = n => fs.writeFile(gate(n), "");
    await fs.writeFile(join(root, "script.json"), JSON.stringify({
      [HELLO]: ["I will. Write to me here, or from Slack."], [SHOES]: [THERE], [DIP]: [{ until: gate("why") }, WHY],
      [PRICES]: [{ until: gate("ask") }, { tool: "slack_ask", args: { question: "Where should it go first?", options: [{ label: "Staging" }, { label: "Live" }] } }, "I asked where it should go."],
      Staging: [{ until: gate("staging") }, DONE], [`Voice message (0:07), as text: ${VOICE}`]: [LATE], [NOA]: [YES],
    }));
    const views = [];
    for (const theme of ["light", "dark"]) for (const [size, viewport] of [["page", { width: 1180, height: 1000 }], ["chat", { width: 880, height: 700 }]]) {
      const context = await browser.newContext({ viewport, colorScheme: theme, deviceScaleFactor: 2, reducedMotion: "reduce" });
      await context.route(u => !["127.0.0.1", "localhost"].includes(u.hostname), r => r.abort());
      await context.addInitScript(theme => { try { localStorage.setItem("@paseo:onboarding", JSON.stringify({ completedAt: "2026-03-04T09:00:00.000Z" })); localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); localStorage.setItem("@paseo:app-settings", JSON.stringify({ theme })); } catch { /* none */ } }, theme);
      views.push({ theme, size, page: await context.newPage() });
    }
    const wide = views.filter(v => v.size === "page"), narrow = views.filter(v => v.size === "chat"), seen = (page, id) => page.getByTestId(id).filter({ visible: true });
    /** The page in Settings, from the top of `first` to the end of `last`, with a little air. */
    const settings = (name, wait, first, last, before, above = 20) => Promise.all(wide.map(async ({ theme, page }) => {
      await page.goto(url); await seen(page, wait).first().waitFor({ timeout: 60_000 }); if (before) await before(id => seen(page, id).first());
      await page.waitForTimeout(500); await plain(page); await seen(page, first).first().evaluate(el => el.scrollIntoView({ block: "start" })); await page.evaluate(() => { for (const e of document.querySelectorAll("*")) if (e.scrollTop > 0) e.scrollTop -= 90; }); await page.waitForTimeout(200);
      const a = await seen(page, first).first().boundingBox(), b = await seen(page, last).last().boundingBox();
      await page.mouse.move(2, 2); await page.screenshot({ path: join(out, `${name}-whole-${theme}.png`) });
      await page.screenshot({ path: join(out, `${name}-${theme}.png`), clip: { x: a.x - 14, y: Math.max(0, a.y - above), width: a.width + 28, height: b.y + b.height - a.y + above + 20 } }); results.push({ shot: `${name}-${theme}`, ok: b.y + b.height < 1000 });
    }));

    await call("slack.setup"); await act({ do: "name", name: "Paseo" });
    await settings("setup", "slack-ways", "slack-setup", "slack-setup", async id => { await id("slack-me-open").click(); await id("slack-made").click(); await id("slack-box-app").waitFor(); }, 48);
    await call("slack.paste", { box: "app", text: slack.appToken }); await call("slack.paste", { box: "bot", text: slack.botToken });
    if (!slack.scopes.includes("assistant:write")) slack.scopes.push("assistant:write");
    slack.say((await until("a code", async () => { const s = await setup(); return s.state === "connected" && s.code?.code && s; })).code.code);
    await until("paired", async () => (await setup()).person?.user === FAKE_DEVELOPER); await act({ do: "check" });

    const dir = join(root, "shop"); await fs.mkdir(dir); await exec("git", ["init", "-q", dir]);
    const run = async title => { const r = JSON.parse(await cli("run", "--provider", "echo", "--title", title, "--cwd", dir, HELLO)), id = r.agentId ?? r.id; await act({ do: "chat", plugin: null, agent: id }); await sleep(2_000); return id; };
    const at = async id => `http://127.0.0.1:${port}/h/srv_slackshots/workspace/${(await client.fetchAgent(id)).agent.workspaceId}?open=agent:${id}`;
    const answered = words => until(`"${words}"`, () => slack.dm.some(m => m.bot_id && m.text === words), 40_000);
    const file = (name, type, bytes, more = {}) => ({ id: `F${name}`, name, mimetype: type, size: bytes.length, user: FAKE_DEVELOPER, url_private_download: slack.file(name, bytes, { type }), ...more });
    const drawer = await pages[0].page.context().newPage(), png = await chart(drawer, .42); await drawer.close(); await fs.writeFile(join(out, "chart.png"), png);

    const site = await run("Shop site"), there = await at(site);
    await settings("page", "slack-rows", "slack-status", "slack-rows");
    for (const { page } of narrow) { await page.goto(`http://127.0.0.1:${port}/`); await page.getByText("New workspace").filter({ visible: true }).first().waitFor({ timeout: 60_000 }); await page.goto(there); await page.getByText("I will. Write to me here").filter({ visible: true }).first().waitFor({ timeout: 60_000 }); }
    /** Each step of the chat once these words are in it. */
    const step = async (name, words, count = 1) => { for (const { theme, page } of narrow) { await until(`${words} on the page`, async () => await page.getByText(words).filter({ visible: true }).count() >= count, 40_000); await page.mouse.move(2, 2); await page.waitForTimeout(900); await page.screenshot({ path: join(out, `${name}-chat-${theme}.png`) }); } console.log("step", name); };
    slack.say(SHOES); await answered(THERE); for (const { page } of narrow) await seen(page, "slack-posted").first().waitFor({ timeout: 30_000 }); await step("c0", THERE);
    slack.say(DIP, { files: [file("orders.png", "image/png", png)] }); for (const { page } of narrow) await page.locator('[data-testid="slack-message"] img').first().waitFor({ timeout: 40_000 }); await step("c1", DIP);
    await pass("why"); await answered(WHY); for (const { page } of narrow) await until("the line under the second answer", async () => await seen(page, "slack-posted").count() === 2, 30_000); await step("c2", WHY);
    slack.say(PRICES); await step("c3", PRICES);
    await pass("ask"); const asked = await until("asked", () => slack.dm.find(m => m.bot_id && /^Where should it/.test(m.text))), button = slack.posts().at(-1).body.blocks.at(-1).elements[0]; await step("c4", "I asked where it should go.");
    slack.push("interactive", pressPayload(button.value, { ts: asked.ts })); await sleep(1_500); await step("c5", "Staging");
    await pass("staging"); await answered(DONE); await sleep(1_500); await step("c6", DONE);

    const mail = await run("Shop orders");
    slack.say("", { files: [file("clip.m4a", "audio/mp4", new Uint8Array(await fs.readFile(process.env.CLIP)), { subtype: "slack_audio", duration_ms: 7_400 })] }); await answered(LATE);
    slack.say(NOA, { attachments: [{ is_share: true, author_name: "Noa Example", channel_name: "shop-orders", from_url: "https://acme-example.slack.com/archives/C0ACME0001/p1772701200000100", ts: "1772701200.000100", text: "Does the export have *all* columns now?\nWe need the tax one for the report." }] }); await answered(YES);
    await Promise.all(wide.map(async ({ theme, page }) => {
      await page.goto(await at(mail)); await until("both answers", async () => await seen(page, "slack-posted").count() === 2, 60_000); await page.waitForTimeout(1_500); await page.mouse.move(2, 2);
      await page.screenshot({ path: join(out, `messages-whole-${theme}.png`) });
      const a = await seen(page, "slack-message").first().boundingBox(), b = await seen(page, "slack-posted").last().boundingBox();
      await page.screenshot({ path: join(out, `messages-${theme}.png`), clip: { x: b.x - 18, y: a.y - 24, width: a.x + a.width - b.x + 36, height: b.y + b.height - a.y + 48 } }); results.push({ shot: `messages-${theme}`, ok: true });
    }));
    check("everything for the README is taken", true);
  } catch (error) {
    for (const [i, { page }] of (await Promise.all(browser.contexts().flatMap(c => c.pages()).map(async page => ({ page })))).entries()) if (page.url().startsWith("http")) await page.screenshot({ path: join(out, `FAILED-${i}.png`) }).catch(() => undefined);
    throw error;
  } finally { dictation.close(); }
}
