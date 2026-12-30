// One Slack app for a team without a token: a press at Cloudflare, one key from Slack, a press there. Run by shots.mjs --quick.
import { mkdir, readdir, readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { CLAIM, TEMPORARY, TOKEN } from "../tests/support/fake-cloudflare.ts";
import { whyNot } from "../server/relay/reach.ts";
import { slackSignature, utf8 } from "../shared/relay/protocol.ts";
import { CLIENT_SECRET, dmEvent, SIGNING, STRONG } from "../tests/support/fake-slack.ts";
import { DANA, OWNER } from "../tests/support/team.ts";

/** What the plugin says, and what the page is told instead: this computer's resolver can't be made to remember a name as missing. */
export const told = { words: null };
const REFRESH = `xoxe-1-${"r".repeat(60)}`;
/** What Paseo itself keeps of a call from the page: every file it has here, its log, and what the browser keeps. Searched for as it is, in base64, and in packed files. */
async function kept(dirs, log, pages, words) {
  const found = []; let files = 0, bytes = 0, control = 0;
  // Base64 depends on where in a file the words stand: all three ways.
  const shapes = words.flatMap(w => [Buffer.from(w), Buffer.from(w, "utf16le"), ...[0, 1, 2].map(n => Buffer.from(Buffer.from("x".repeat(n) + w).toString("base64").slice(n ? 4 : 0, -4)))]);
  const look = (name, b) => { if (shapes.some(s => b.includes(s))) found.push(name); if (b.includes("quick-starts-here")) control++; };
  for (const dir of dirs) for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) if (e.isFile()) {
    const at = join(e.parentPath, e.name), b = await readFile(at).catch(() => null); if (!b) continue;
    files++; bytes += b.length; look(at, b); if (b[0] === 0x1f && b[1] === 0x8b) try { look(`${at} (unpacked)`, gunzipSync(b)); } catch { /* not whole yet */ }
  }
  look("daemon.log", await readFile(log));
  for (const { name, page } of pages) look(`the browser, ${name}`, Buffer.from(await page.evaluate(async () => {
    const all = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })];
    for (const { name } of await indexedDB.databases()) await new Promise(done => { const r = indexedDB.open(name); r.onerror = done; r.onsuccess = () => { const db = r.result, stores = [...db.objectStoreNames]; if (!stores.length) return done(); const t = db.transaction(stores); t.oncomplete = t.onerror = done; for (const s of stores) { const g = t.objectStore(s).getAll(); g.onsuccess = () => { try { all.push(JSON.stringify(g.result)); } catch { /* not words */ } }; } }; });
    return all.join("\n");
  }).catch(() => "")));
  return { found, files, bytes, control };
}

export async function quickShots({ at: press, slack, cf, act, setup, until, check, shot, keys, call, pages, cli, root, exec, out }) {
  const step = s => until(`the step ${s}`, async () => (await setup()).share.quick?.step === s, 60_000), box = (page, id) => page.getByTestId(id).filter({ visible: true }).first();
  slack.strong.user = OWNER.user; cf.slack.chats.set(OWNER.user, OWNER.dm); cf.sub = "acme-example"; keys.push(CLAIM, TEMPORARY, STRONG, CLIENT_SECRET, SIGNING);
  const first = pages[0].page, open = async (_page, id) => { await id("slack-share-open").click(); await id("slack-quick-start").waitFor(); };
  await shot("quick-1", "slack-ways", ["slack-quick-1"], open, true);
  await shot("quick-hand", "slack-ways", ["slack-share-1"], async (page, id) => { await open(page, id); await id("slack-quick-hand").click(); await id("slack-cf-token").waitFor(); });
  cf.fail = ["POST", 429]; await act({ do: "quick-start" }); await until("the trouble", async () => (await setup()).share.trouble); await shot("quick-trouble", "slack-quick-trouble", ["slack-quick-trouble"]);
  let go; const holds = () => { cf.hold = new Promise(r => { go = r; }); }; holds();
  await box(first, "slack-quick-start").click(); await step("making"); await shot("quick-making", "slack-quick-1", ["slack-setup", "slack-meanwhile"]);
  // Stopped while the relay is being made: nothing of it stays, here or there.
  await shot("quick-stop", "slack-setup", ["slack-drop-new"], press("slack-go-drop"), true); await box(first, "slack-drop-new-yes").click(); await first.waitForTimeout(500); go();
  await until("nothing left", async () => { const v = await setup(); return v.share.state === "none" && !v.share.quick && !v.left.length; }, 60_000); await box(first, "slack-ways").waitFor(); check("stopped while the relay is made: nothing is left at Cloudflare", cf.all.size === 0);
  holds(); await box(first, "slack-share-open").click(); await box(first, "slack-quick-start").click(); await step("making"); go();
  // Go back, from every step until the relay is theirs and answers: to the choice, with nothing left over that this computer could take down.
  const goBack = async (words, left = 0) => { await box(first, "slack-quick-back").click(); await box(first, "slack-where-own").waitFor(); const v = await setup(); check(`Go back ${words}: both accounts are to choose from`, v.share.state === "none" && await box(first, "slack-quick-start").isVisible() && v.left.length === left && cf.all.size === left); };
  await step("claim"); await goBack("at the claim"); holds(); await box(first, "slack-quick-start").click(); await step("making"); await box(first, "slack-quick-back").click(); go(); await box(first, "slack-where-own").waitFor(); check("Go back while the relay is made: nothing is left", (await setup()).share.state === "none" && cf.all.size === 0);
  holds(); await box(first, "slack-where-own").click(); await box(first, "slack-cf-token").fill(TOKEN); await box(first, "slack-cf-go").click(); await step("making"); await shot("quick-own-making", "slack-quick-1", ["slack-quick-1"]); await box(first, "slack-quick-back").click(); go(); await box(first, "slack-where-own").waitFor(); check("Go back while it is made in their own account: the choice, not the box for the token", await first.getByTestId("slack-cf-token").filter({ visible: true }).count() === 0 && cf.all.size === 0);
  cf.quiet = true; await box(first, "slack-where-own").click(); await box(first, "slack-cf-token").fill(TOKEN); await box(first, "slack-cf-go").click(); await step("starting"); await shot("quick-own-starting", "slack-quick-1", ["slack-quick-1", "slack-quick-back-words"], undefined, true);
  cf.front = 403; const blocked = await until("something in the network blocks it", async () => { const { late } = (await setup()).share; return late?.problem.includes("your network") && late; }, 90_000); await shot("quick-own-blocked", "slack-quick-late", ["slack-quick-1", "slack-quick-late"], undefined, true); cf.front = 0;
  { const w = await whyNot("https://x.example/", async () => { throw Object.assign(new Error("x"), { cause: { code: "ENOTFOUND" } }); }), json = o => JSON.stringify(o).slice(1, -1); told.words = [json({ problem: blocked.problem, fix: blocked.fix }), json({ problem: w.problem, fix: w.fix, missing: true })]; }
  await shot("quick-own-missing", "slack-quick-late", ["slack-quick-1", "slack-quick-late", "slack-quick-back-words"], undefined, true); told.words = null;
  await goBack("in their own account", 1); await shot("quick-back-left", "slack-ways", ["slack-setup", "slack-once"], async (page, id) => { await open(page, id); const [{ id: was }] = (await setup()).left; await id(`slack-once-${was}-show`).click(); }, true);
  await call("slack.apps", { do: "left-gone", id: (await setup()).left[0].id }); cf.quiet = false; cf.all.clear(); await until("no line", async () => !(await setup()).left.length); await first.goto(first.url()); await box(first, "slack-share-open").click(); await box(first, "slack-quick-start").click();
  await step("claim"); await shot("quick-keep", "slack-quick-keep", ["slack-quick-1"], undefined, true);
  await shot("quick-no", null, ["slack-quick-no"], async (_page, id) => { await id("slack-quick-no-open").click(); await id("slack-quick-no").waitFor(); });
  await box(first, "slack-quick-no-own").click(); await box(first, "slack-cf-token").waitFor(); check("No with an account they have: the relay that waited is gone, and the box for the token is there", cf.all.size === 0);
  await box(first, "slack-where-new").click(); await box(first, "slack-quick-start").click(); await step("claim"); await box(first, "slack-quick-no-open").click(); await box(first, "slack-quick-not-claimed").click(); await box(first, "slack-quick-start").waitFor(); await box(first, "slack-quick-start").click(); await step("claim");
  check("the claim link is only given to the page that asks for it", (await call("slack.claim-link")).url === CLAIM && !JSON.stringify(await setup()).includes(CLAIM));
  cf.quiet = true; await box(first, "slack-quick-claimed").click(); await until("kept", async () => (await setup()).share.quick?.step !== "claim");
  if ((await setup()).share.quick.step === "starting") await shot("quick-starting", "slack-quick-1", ["slack-quick-1"]);
  cf.quiet = false; await step("key"); await shot("quick-claim-later", null, ["slack-once"], press("slack-once-claim-show")); await shot("quick-key", "slack-quick-key", ["slack-quick-2"], undefined, true);
  slack.fail("apps.manifest.create", { error: "invalid_manifest", errors: [{ message: "didn't respond", pointer: "/settings/event_subscriptions/request_url" }] });
  await box(first, "slack-quick-key").fill(REFRESH); await box(first, "slack-quick-app").click(); await box(first, "slack-quick-wrong").waitFor();
  await box(first, "slack-quick-key").fill(STRONG); await box(first, "slack-quick-app").click(); await until("said", async () => (await setup()).share.quick?.again);
  check("the key's box is empty once it is sent, also when Slack says no", await box(first, "slack-quick-key").inputValue() === "");
  await shot("quick-again", null, ["slack-quick-again"]);
  await box(first, "slack-quick-again").click(); await step("allow"); await until("the link", async () => (await setup()).share.quick?.allow); await shot("quick-allow", "slack-quick-allow", ["slack-quick-account"], undefined, true);
  await box(first, "slack-quick-not-me").click(); await step("key"); await shot("quick-not-me", "slack-quick-key", ["slack-quick-not-mine", "slack-once-key"]); slack.strong.ended = false;
  // This workspace doesn't take an agent: the app is made all the same, without it.
  slack.fail("apps.manifest.create", { error: "invalid_manifest", errors: [{ message: "is not allowed", pointer: "/features/agent_view" }] });
  await act({ do: "quick-app", key: STRONG }); await step("allow"); await until("the link", async () => (await setup()).share.quick?.allow); await shot("quick-plain", "slack-quick-allow", ["slack-quick-plain"], undefined, true);
  const back = async (user, code) => { const state = new URL((await setup()).share.quick.allow).searchParams.get("state"); slack.strong.codes.set(code, { user }); const r = await fetch(cf.here(`https://${cf.script}.${cf.sub}.workers.dev/back?state=${state}&code=${code}`)); return r.text(); };
  await back(DANA.user, "wrong"); await until("somebody else", async () => (await setup()).share.quick?.wrong && (await setup()).share.quick.allow); await shot("quick-somebody-else", "slack-quick-allow-wrong", ["slack-quick-allow-wrong"]);
  await shot("quick-allow-hand", null, ["slack-quick-3"], async (_page, id) => { await id("slack-quick-allow-hand").click(); await id("slack-quick-bot").waitFor(); });
  const html = await back(OWNER.user, "right"); check("the page after Allow says only: go back", /Go back to Paseo/.test(html) && !html.includes("right"));
  await until("in", async () => (await setup()).relay?.state === "connected"); await shot("quick-done", "slack-rows", ["slack-status", "slack-once"], undefined, true);
  await shot("quick-key-left", "slack-rows", ["slack-once-key"], press("slack-once-key-show"));
  await box(first, "slack-key-gone").click(); await until("gone", async () => !(await setup()).share.keyLeft); check("I deleted it takes the reminder away", true);

  // Another one beside it: the one in use goes on, the new one takes over once it works.
  const next = i => call("slack.act-next", i), beside = async () => (await setup()).beside, at = s => until(`the new one's step ${s}`, async () => (await beside()).next?.share.quick?.step === s, 60_000);
  const post = async words => { const now = String(Math.floor(Date.now() / 1000)), body = JSON.stringify(dmEvent(words, { user: OWNER.user, channel: OWNER.dm, ts: `${now}.${String(Math.floor(Math.random() * 1e6)).padStart(6, "0")}` })); return fetch(cf.here(`https://${cf.script}.${cf.sub}.workers.dev/slack/${cf.env.ADDRESS}`), { method: "POST", body, headers: { "x-slack-request-timestamp": now, "x-slack-signature": await slackSignature(SIGNING, now, utf8(body)) } }); };
  await post("Hello"); await until("the first message", async () => !(await setup()).share.unheard);
  // An agent that only repeats gets the messages, before the switch and after it.
  const dir = join(root, "site"); await mkdir(dir); await exec("git", ["init", "-q", dir]);
  const made = JSON.parse(await cli("run", "--provider", "echo", "--title", "Site helper", "--cwd", dir, "hello")), agent = made.agentId ?? made.id, chosen = async () => (await setup()).chat?.agent === agent, said = words => until(`the answer to ${words}`, () => cf.slack.posts().some(p => p.text === `Echo: ${words}`), 90_000).catch(async error => { const v = await setup(); console.log("it stood so:", JSON.stringify({ posts: cf.slack.posts().slice(-6), chat: v.chat, waiting: v.waiting, state: v.state, relay: v.relay && { ...v.relay, code: null } })); throw error; });
  await act({ do: "chat", plugin: null, agent }); await said("Hello"); await post("in the app of today"); await said("in the app of today");
  await shot("beside-begin", "slack-rows", ["slack-drop-begin"], press("slack-go-drop"));
  await box(first, "slack-beside-begin").click(); await until("begun", async () => (await beside()).next); await shot("beside-1", "slack-setup", ["slack-setup", "slack-meanwhile"], undefined, true);
  await shot("beside-old", "slack-setup", ["slack-status"], press("slack-go-now"));
  // The hour ends while the page is open: it says so by itself, and what to do.
  const stays = cf.stays; cf.stays = 25_000; await next({ do: "quick-start" }); await at("claim"); await first.goto(first.url()); await box(first, "slack-quick-keep").waitFor(); await until("the hour is over", async () => /The hour is over/.test(await box(first, "slack-quick-1").innerText()), 60_000);
  check("when the hour is over the way to Cloudflare is gone", await first.getByTestId("slack-quick-keep").count() === 0); await shot("beside-late", "slack-setup", ["slack-quick-1", "slack-quick-no-open"]); await shot("beside-late-no", null, ["slack-quick-no"], async (_page, id) => { await id("slack-quick-no-open").click(); await id("slack-quick-no").waitFor(); });
  await box(first, "slack-quick-not-claimed").click(); await until("thrown away", async () => !(await beside()).next?.share.quick); cf.stays = 23 * 60_000 - 5_000;
  slack.strong.ended = false; await next({ do: "quick-start" }); await at("claim"); check("the minutes that are left are shown", await until("minutes", async () => { await first.goto(first.url()); await box(first, "slack-quick-1").waitFor(); return /in 2[23] minutes/.test(await box(first, "slack-quick-1").innerText()); })); cf.stays = stays; await shot("beside-claim", "slack-quick-keep", ["slack-setup", "slack-meanwhile"], undefined, true); await shot("beside-stop", "slack-setup", ["slack-drop-new"], press("slack-go-drop"), true); await next({ do: "quick-claimed", yes: true }); await at("key"); await next({ do: "quick-app", key: STRONG });
  let state = ""; await until("the link", async () => { const a = (await beside()).next?.share.quick?.allow; state = a ? new URL(a).searchParams.get("state") : ""; return state; });
  slack.strong.codes.set("beside", { user: OWNER.user }); await fetch(cf.here(`https://${cf.script}.${cf.sub}.workers.dev/back?state=${state}&code=beside`));
  await until("it took over", async () => { const b = await beside(); return b.other && !b.switching; }, 60_000); await shot("beside-switched", "slack-rows", ["slack-status", "slack-once-old"], undefined, true);
  await shot("beside-first-help", "slack-first-help", ["slack-help-now", "slack-help-steps"], press("slack-first-help"), true); await shot("beside-early", "slack-rows", ["slack-drop-old"], press("slack-go-drop"));
  check("the same agent gets the messages of the new app", await chosen()); await post("in the new app"); await said("in the new app"); check("and answers there", true); await until("the first message", async () => !(await setup()).share.unheard); await first.goto(first.url()); await box(first, "slack-status").waitFor(); check("nothing asks for a first message any more", await until("no card", async () => await first.getByTestId("slack-first-help").count() === 0)); await shot("beside-works", "slack-rows", ["slack-status", "slack-once-old"], undefined, true);
  await shot("beside-forget", "slack-rows", ["slack-drop-old"], press("slack-go-drop", "slack-drop-old-go"), true);
  await call("slack.apps", { do: "other" }); await until("back", async () => (await beside()).other?.newer); await shot("beside-back", "slack-rows", ["slack-drop-old"], press("slack-go-drop")); check("and the same one after going back", await chosen());
  // The newer one is deleted at Slack meanwhile: the press finds that out, and the one in use stays.
  cf.slack.gone = true; await box(first, "slack-other-use").click(); await until("found gone", async () => (await beside()).other?.gone && !(await beside()).switching, 60_000);
  check("the one in use stays when the other one is gone", !!(await beside()).other.newer && await chosen()); check("and nothing offers to go back to it", await until("no button", async () => await first.getByTestId("slack-other-use").count() === 0));
  await shot("beside-gone", "slack-rows", ["slack-status", "slack-once-old"], undefined, true); await shot("beside-gone-drop", "slack-rows", ["slack-drop-old"], press("slack-once-old-show"), true); cf.slack.gone = false;
  // The key went through the page three times: refused here, refused by Slack, taken. Then a word that Paseo surely keeps, so the search is known to find one.
  await cli("run", "--provider", "echo", "--title", "Search", "--cwd", dir, "quick-starts-here"); await until("Paseo wrote", async () => (await kept([root], join(out, "daemon.log"), [], [STRONG])).control > 0);
  const k = await kept([root], join(out, "daemon.log"), pages, [STRONG, REFRESH]); console.log("searched:", JSON.stringify({ files: k.files, bytes: k.bytes, control: k.control, log: process.argv.includes("--log") ? "debug" : "usual", found: k.found.map(f => f.replace(root, "")) }));
  check("Paseo keeps nothing of the key: not in its home, its log or the browser", !k.found.length);
  // The relay is dead, and the app in use is removed all the same, without a token. Then nothing is set up, and the links stay until they say so.
  await shot("beside-now-drop", "slack-rows", ["slack-drop-now"], press("slack-go-drop", "slack-drop-now-go")); for (const { relay } of cf.all.values()) await relay.end(); cf.on = false; await until("away", async () => (await setup()).relay?.state !== "connected", 60_000);
  await shot("dead", "slack-rows", ["slack-status"]); await shot("dead-team", "slack-rows", ["slack-team-away"], press("slack-go-team")); await shot("dead-drop", "slack-rows", ["slack-drop-now"], press("slack-go-drop", "slack-drop-now-go"), true);
  await box(first, "slack-drop-now-yes").click(); await until("removed", async () => { const v = await setup(); return !v.relay && v.left.length; }, 60_000); await shot("dead-left", "slack-once", ["slack-ways", "slack-once"], undefined, true); 
  // The other app is kept until they say so, with what it needs. Then no key is left at all.
  const keysHere = async () => (await readdir(join(root, "paseo", "plugin-data", "slack"), { recursive: true })).filter(f => /token|relay-(line|place)|door/.test(f)), still = await keysHere(); check(`removed with a dead relay: only the other app, which is still kept, has keys here (${still.join(", ")})`, still.length > 0 && new Set(still.map(f => /^apps\/[^/]+\//.exec(f)?.[0] ?? "the first one's")).size === 1);
  await box(first, "slack-once-old-show").click(); await box(first, "slack-drop-old-yes").click(); await until("forgotten", async () => !(await beside()).other); check("and once that one is forgotten too, Paseo has no key at all", !(await keysHere()).length);
}
