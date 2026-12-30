// The whole page with the keyboard alone: a team's app and one's own, who answers, the team, help, and removing it. Run by shots.mjs --keys.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { dmEvent, SIGNING, STRONG } from "../tests/support/fake-slack.ts";
import { slackSignature, utf8 } from "../shared/relay/protocol.ts";
import { OWNER } from "../tests/support/team.ts";

export async function keysRun({ slack, cf, act, setup, until, check, results, pages, url, out, cli, root, exec, plain }) {
  const { page } = pages[0], seen = []; let most = 0, n = 0;
  slack.strong.user = OWNER.user; cf.slack.chats.set(OWNER.user, OWNER.dm); cf.sub = "acme-example";
  /** What has the keyboard now: its own id, or that of the nearest thing around it. */
  const now = () => page.evaluate(() => { const e = document.activeElement; if (!e || e === document.body) return null; const b = e.getBoundingClientRect(), s = getComputedStyle(e); return { id: e.closest("[data-testid]")?.getAttribute("data-testid") ?? null, words: (e.getAttribute("aria-label") || e.innerText || "").slice(0, 60), shown: b.bottom > 0 && b.top < innerHeight, ring: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0 || s.boxShadow !== "none" }; });
  const shows = async id => { const it = page.getByTestId(id).filter({ visible: true }).first(); await it.waitFor({ timeout: 60_000 }); /* The page reads how it is every second or two, and a button that waits is passed over by Tab. */ await until(`${id} can be pressed`, async () => await it.getAttribute("aria-disabled") !== "true", 60_000); };
  /** Tab until it is there. */
  const to = async id => { await shows(id); for (let i = 0; i <= 60; i++) { const at = await now(); if (at?.id === id) { most = Math.max(most, i); if (!at.shown) results.push({ check: `${id} is on the screen when it has the keyboard`, ok: false }); if (!at.ring) seen.push(id); return i; } await page.keyboard.press("Tab"); } throw new Error(`Tab never comes to ${id}, it is at ${JSON.stringify(await now())}`); };
  const press = async (id, key = "Enter") => { const i = await to(id); await page.keyboard.press(key); console.log(`     ${id}: ${i} tabs`); };
  /** Opens something outside this computer. */
  const opens = async id => { await to(id); const [popup] = await Promise.all([page.waitForEvent("popup"), page.keyboard.press("Enter")]); await popup.close(); await page.bringToFront(); };
  const types = async (id, words) => { await to(id); await page.keyboard.insertText(words); };
  const state = (what, ok) => until(what, async () => ok(await setup()), 60_000), pic = async name => { await page.waitForTimeout(300); await plain(page); await page.screenshot({ path: join(out, `keys-${String(++n).padStart(2, "0")}-${name}.png`) }); };
  /** Where the keyboard goes on after a press that took its button away: never back to the top of the window. */
  const goesOn = async (what, near) => { await page.waitForTimeout(400); const at = await now(); check(`${what}: the keyboard goes on there`, !!at && (!near || near.includes(at.id))); if (!at || near && !near.includes(at.id)) console.log("     it is at", JSON.stringify(at)); };
  await page.goto(url); await shows("slack-ways");

  // One app for a team.
  await press("slack-share-open"); await shows("slack-quick-start"); await goesOn("after For my team"); await press("slack-quick-start");
  await state("claim", v => v.share.quick?.step === "claim"); await opens("slack-quick-keep"); await pic("claim"); await press("slack-quick-claimed"); await state("key", v => v.share.quick?.step === "key"); await shows("slack-quick-key"); await goesOn("the next step");
  await opens("slack-quick-key-open"); await types("slack-quick-key", STRONG); await pic("key"); await page.keyboard.press("Enter"); let allow; await state("allow", v => (allow = v.share.quick?.allow)); await opens("slack-quick-allow");
  slack.strong.codes.set("mine", { user: OWNER.user }); await fetch(cf.here(`https://${cf.script}.${cf.sub}.workers.dev/back?state=${new URL(allow).searchParams.get("state")}&code=mine`)); await state("in", v => v.relay?.state === "connected" && v.person); await shows("slack-rows"); check("a team's app is set up with the keyboard alone", true);
  // Who answers: Paseo's own list, then the agents.
  const dir = join(root, "site"); await mkdir(dir); await exec("git", ["init", "-q", dir]); await cli("run", "--provider", "echo", "--title", "Site helper", "--cwd", dir, "hello");
  await press("slack-choose"); await shows("slack-chat"); await goesOn("a place opens", ["slack-back"]); await pic("who");
  for (let i = 0; i < 12 && !await page.evaluate(() => !!document.activeElement?.closest('[data-testid="slack-chat"]')); i++) await page.keyboard.press("Tab");
  await page.keyboard.press("Enter"); const agent = page.getByText(/^An agent$/).filter({ visible: true }).last(); await agent.waitFor(); await pic("who-list");
  for (let i = 0; i < 12 && !/^An agent/.test((await now())?.words ?? ""); i++) await page.keyboard.press(i < 6 ? "ArrowDown" : "Tab"); await page.keyboard.press("Enter"); await shows("slack-agents"); await pic("agents");
  const row = await page.getByTestId(/^slack-agent-(?!find|cancel)/).filter({ visible: true }).first().getAttribute("data-testid"); await press(row); await state("chosen", v => v.chat?.label === "Site helper"); await goesOn("an agent is chosen"); check("an agent is chosen with the keyboard alone", true);
  await press("slack-back"); await shows("slack-status"); await goesOn("back on the first page"); await pic("first-message");
  { const at = String(Math.floor(Date.now() / 1000)), body = JSON.stringify(dmEvent("Hello", { user: OWNER.user, channel: OWNER.dm, ts: `${at}.000001` })); await fetch(cf.here(`https://${cf.script}.${cf.sub}.workers.dev/slack/${cf.env.ADDRESS}`), { method: "POST", body, headers: { "x-slack-request-timestamp": at, "x-slack-signature": await slackSignature(SIGNING, at, utf8(body)) } }); } await state("heard", v => !v.share.unheard);
  // Each row and back: the keyboard is on the row it came from.
  for (const id of ["who", "team", "look", "help", "drop"]) { await press(`slack-go-${id}`); await shows("slack-back"); await goesOn(`${id} opens`, ["slack-back"]); await page.keyboard.press("Enter"); await shows("slack-rows"); await goesOn(`back from ${id}`, [`slack-go-${id}`]); await pic(`back-from-${id}`); }
  await press("slack-go-team"); await press("slack-invite-open"); await goesOn("Invite somebody"); await types("slack-invite-name", "Dana Example"); await pic("invite"); await to("slack-copy-link"); await press("slack-invite-close"); await goesOn("after Close", ["slack-invite-open"]); await press("slack-key-open"); await goesOn("Change the key"); await press("slack-key-close"); await goesOn("after that Close", ["slack-key-open"]); await press("slack-back");
  // Taking it away: No first, then Yes.
  await press("slack-go-drop"); await press("slack-drop-now-go"); await goesOn("the question"); await pic("question"); await press("slack-drop-now-no"); await goesOn("after Keep it", ["slack-drop-now-go"]); await press("slack-drop-now-go"); await press("slack-drop-now-yes"); await state("gone", v => !v.relay && v.left.length === 1); await shows("slack-ways"); await goesOn("after removing it"); await pic("removed");
  const left = await page.getByTestId(/^slack-once-.*-show$/).filter({ visible: true }).evaluateAll(all => all.map(e => e.getAttribute("data-testid"))); for (const id of left) { await press(id); await press(id === "slack-once-key-show" ? "slack-key-gone" : "slack-left-gone"); await page.waitForTimeout(800); } await state("said", v => !v.left.length && !v.share.keyLeft); check("removed, and both reminders answered, with the keyboard alone", true);

  // An app of one's own.
  await press("slack-me-open"); await shows("slack-step-1"); await goesOn("after Just for me"); await opens("slack-create"); await shows("slack-box-app"); await goesOn("step 2");
  const token = async (label, words) => { for (let i = 0; i < 30 && !((await now())?.words ?? "").startsWith(label); i++) await page.keyboard.press("Tab"); await page.keyboard.insertText(words); };
  await token("App-level token", slack.appToken); await shows("slack-step-3"); await goesOn("step 3"); await opens("slack-open-install"); await token("Bot token", slack.botToken); await shows("slack-step-4"); await goesOn("step 4"); await pic("code");
  slack.say((await until("a code", async () => (await setup()).code?.code))); await state("paired", v => v.person); await shows("slack-rows"); check("an app of one's own is set up with the keyboard alone", true); await pic("mine");
  check(`nothing is more than 40 presses of Tab away (${most})`, most <= 40); check(`whatever has the keyboard shows it${seen.length ? `, but not ${[...new Set(seen)].join(", ")}` : ""}`, !seen.length); void act;
}
