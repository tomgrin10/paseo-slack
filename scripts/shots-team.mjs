// One Slack app for a team, in every state: this Paseo first shares one, then joins somebody else's. Run by shots.mjs --team.
// The relay really runs, in Cloudflare's own engine on this computer. The others are the plugin's own service in this process.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { SlackService } from "../server/service.ts";
import { slackSignature, utf8 } from "../shared/relay/protocol.ts";
import { FakeAgents } from "../tests/support/fake-agents.ts";
import { ACCOUNT, OTHER, TOKEN } from "../tests/support/fake-cloudflare.ts";
import { dmEvent } from "../tests/support/fake-slack.ts";
import { DANA, OWNER, SAM, SECRET } from "../tests/support/team.ts";

export async function teamShots({ at: press, out, slack, cf, act, setup, until, sleep, check, shot, keys, cli, root, home, exec, client, pages, still }) {
  const others = [];
  /** Somebody else's Paseo. */
  const paseo = async computer => {
    const own = join(root, `other-${others.length}`); await fs.mkdir(own);
    const s = new SlackService({ paseoHome: own, base: slack.base, cloudflare: cf.base, computer, agents: new FakeAgents(), open: u => new WebSocket(cf.here(u)), call: async () => ({ status: "absent", reason: "not-installed" }), backoff: { min: 50, max: 200 }, collect: { quiet: 0, most: 0 }, suggestName: async () => "Acme", log: l => console.log(`${computer}: ${l}`) });
    others.push(s); return s;
  };
  let address = "", n = 0, secret = SECRET;
  const event = (words, o, more) => { const e = dmEvent(words, more); return o.other ? { ...e, api_app_id: "A0OTHER001" } : e; };
  /** What Slack does with a message to the app. */
  const post = async (words, who, o = {}) => {
    const body = JSON.stringify(event(words, o, { user: who.user, channel: who.dm, ts: `${Math.floor(Date.now() / 1000)}.${String(++n).padStart(6, "0")}`, ...(o.files ? { files: o.files } : {}) })), at = String(Math.floor(Date.now() / 1000));
    const r = await fetch(cf.here(address), { method: "POST", body, headers: { "x-slack-request-timestamp": at, "x-slack-signature": await slackSignature(o.secret ?? secret, at, utf8(body)) } });
    if (r.status !== 200) throw new Error(`the relay said ${r.status}`);
  };
  const isIn = async (s, state) => until(state, async () => (await s()).relay?.state === state), here = () => setup(), of = s => () => s.setup();
  const box = (page, id) => page.getByTestId(id).filter({ visible: true }).first();
  keys.push(TOKEN, SECRET);
  /** Pressed while Paseo stands still, so what the page shows meanwhile can be looked at. The buttons that turn, and the ones that wait. */
  const held = async (page, name, button, all) => {
    await button.scrollIntoViewIfNeeded(); await still("SIGSTOP");
    try {
      await button.click(); await page.waitForTimeout(400); await page.screenshot({ path: join(out, `${name}.png`) });
      return await all.evaluateAll(bs => bs.map(b => b.querySelector('[aria-label="Working"]') ? "turns" : b.getAttribute("aria-disabled") === "true" || b.disabled ? "waits" : "free"));
    } finally { await still("SIGCONT"); }
  };
  const back = async (page, id) => { await id("slack-team-back").click(); await id("slack-ways").waitFor(); };
  const first = pages[0].page;
  try {
    /** The first page, or the way they are on already. */ const begin = /^slack-(ways|setup)$/;
    const joinPage = async (_page, id) => { await id("slack-join-open").click(); await id("slack-line").waitFor(); }, sharePage = async (_page, id) => { if (await id("slack-share-open").isVisible()) await id("slack-share-open").click(); await id("slack-quick-hand").click(); await id("slack-cf-token").waitFor(); };
    await shot("join-1", begin, ["slack-join-1"], async (page, id) => { await joinPage(page, id); await back(page, id); await joinPage(page, id); }, true);
    await shot("join-wrong", begin, ["slack-join-wrong"], async (page, id) => { await joinPage(page, id); await id("slack-line").fill("https://acme-example.slack.com"); await id("slack-join-go").click(); await id("slack-join-wrong").waitFor(); });

    // Sharing one.
    cf.sub = "acme-example";
    await shot("share-1", begin, ["slack-share-1"], sharePage, true);
    await shot("share-refused", begin, ["slack-share-trouble"], async (page, id) => { await sharePage(page, id); await id("slack-cf-token").fill(`wrong_${"x".repeat(34)}`); await id("slack-cf-go").click(); await id("slack-share-trouble").waitFor(); });
    cf.accounts.push({ id: OTHER, name: "Dana's own account" }); cf.version = "0.0ldc0de";
    let let_; cf.hold = new Promise(r => { let_ = r; }); cf.quiet = true;
    await shot("share-accounts", begin, ["slack-cf-accounts"], async (page, id) => { // One asks. A page opened later sees the question too, and has to paste the token itself.
      if (page !== pages[0].page) { await until("the question", async () => (await setup()).share.accounts.length === 2); await page.reload(); }
      if (page === pages[0].page) { await sharePage(page, id); await id("slack-cf-token").fill(TOKEN); await id("slack-cf-go").click(); } else if (await id("slack-share-open").isVisible()) await id("slack-share-open").click();
      await id("slack-cf-accounts").waitFor();
    });
    { // One of them chooses: the token is still there for it, and nowhere else.
      const page = pages[0].page, left = await page.getByTestId("slack-cf-token").filter({ visible: true }).count(); check("the token's box is gone once it is sent", left === 0);
      const row = page.getByTestId(/^slack-cf-account-/).filter({ visible: true }), now = await held(page, "share-accounts-pressed", box(page, `slack-cf-account-${ACCOUNT}`), row);
      check(`only the pressed account turns, the other one waits (${now})`, now.join() === "turns,waits");
    }
    await until("making", async () => (await setup()).share.state === "making");
    await shot("share-making", "slack-setup", ["slack-share-1"]);
    let_(); await until("starting", async () => (await setup()).share.state === "starting");
    await shot("share-starting", "slack-setup", ["slack-share-1"]);
    { // The same, five minutes later.
      const place = join(home, "plugin-data", "slack", "relay-place.json"), f = JSON.parse(await fs.readFile(place, "utf8")); await fs.writeFile(place, JSON.stringify({ ...f, put: f.put - 5 * 60_000 }));
      await cli("plugin", "reload", "slack"); await until("late", async () => (await setup().catch(() => null))?.share.late, 60_000);
      await shot("share-late", "slack-share-late", ["slack-share-late"], undefined, true);
    }
    cf.quiet = false; await until("answers", async () => (await setup()).share.answered); await shot("share-answers", "slack-setup", ["slack-share-1"]);
    await until("there", async () => (await setup()).share.state === "app");
    await shot("share-2", "slack-setup", ["slack-share-2"], undefined, true);
    const named = (await setup()).name; await act({ do: "name", name: "" });
    await shot("share-2-nameless", "slack-setup", ["slack-text-nameless"], async (_page, id) => { await id("slack-manifest-fold").click(); await id("slack-text-nameless").waitFor(); }); await act({ do: "name", name: named });
    const app = JSON.parse((await setup()).share.manifest); address = app.settings.event_subscriptions.request_url;
    check("the team's app has the relay's address and no Socket Mode", app.settings.socket_mode_enabled === false && address.startsWith("https://"));
    const made = async (page, id) => { if (await id("slack-made").isVisible().catch(() => false)) await id("slack-made").click(); await id("slack-share-bot").waitFor(); };
    await shot("share-3", "slack-setup", ["slack-share-3"], async (page, id) => { await made(page, id); await id("slack-share-app-back").click(); const [opened] = await Promise.all([page.waitForEvent("popup"), id("slack-create").click()]); await opened.close(); await id("slack-share-bot").waitFor(); }, true);
    await until("asked by nobody", async () => (await setup()).share.slack?.asked === false); await shot("share-not-found", "slack-setup", ["slack-share-not-found"], made, true);
    const verify = async () => { const r = await fetch(cf.here(address), { method: "POST", body: JSON.stringify({ type: "url_verification", challenge: "abc" }) }); if (await r.text() !== "abc") throw new Error("the address isn't verified"); };
    await shot("share-3-wrong", "slack-setup", ["slack-share-wrong"], async (page, id) => { await made(page, id); await id("slack-share-bot").fill(`xoxb-1111111111-${"n".repeat(24)}`); await id("slack-share-signing").fill("not a secret"); await id("slack-share-connect").click(); await id("slack-share-wrong").waitFor(); });
    // The code doesn't come: what the page says is missing.
    await act({ do: "share-app", secret: SECRET, bot: slack.botToken }); await isIn(here, "joining"); check("the chat has a link before the app's id is known", /app_redirect\?channel=U/.test((await setup()).dmUrl ?? ""));
    await until("quiet", async () => (await setup()).share.quiet); await shot("hello-not-found", "slack-setup", ["slack-hello-missing"], undefined, true);
    await verify(); await until("found", async () => (await setup()).share.slack?.asked); await shot("hello-nothing", "slack-setup", ["slack-hello-missing"], undefined, true);
    await post("Hi", OWNER); await until("a message", async () => (await setup()).share.slack?.came === "message"); await shot("hello-message", "slack-setup", ["slack-hello-missing"]);
    await post("A2B3-C4D5", OWNER); await until("a code", async () => (await setup()).share.slack?.came === "code"); await shot("hello-code", "slack-setup", ["slack-hello-missing"]);
    await shot("share-found", "slack-setup", ["slack-share-found"], async (page, id) => { await id("slack-share-keys-again").click(); await id("slack-share-found").waitFor(); });
    // The wrong secret first: the first message says so.
    await act({ do: "share-app", secret: "f".repeat(32), bot: slack.botToken }); await isIn(here, "joining");
    await shot("share-4", "slack-code", ["slack-share-4"], undefined, true);
    await post((await setup()).relay.code, OWNER); await until("thrown away", async () => (await setup()).relay.thrownAway === 1);
    await shot("share-secret", "slack-share-secret", ["slack-share-secret"]);
    { const page = pages[0].page; await page.getByText("Paste the keys again").filter({ visible: true }).first().click(); await box(page, "slack-share-bot").fill(slack.botToken); await box(page, "slack-share-signing").fill(SECRET); await box(page, "slack-share-connect").click(); }
    await until("a new code", async () => { const r = (await setup()).relay; return r?.state === "joining" && r.thrownAway === 0; });
    await post((await setup()).relay.code, OWNER); await isIn(here, "is-this-you");
    await shot("is-this-you", "slack-is-this-you", ["slack-is-this-you"], undefined, true);
    await box(pages[0].page, "slack-that-is-me").click(); await isIn(here, "connected"); await until("cleared", async () => (await setup()).share.state === "done");
    check("pressing Yes makes them the owner", (await setup()).relay.owner);
    await shot("make-agent-team", "slack-rows", ["slack-agent", "slack-agent-once"], press("slack-go-agent"), true); await act({ do: "agent-done" }); await until("an agent", async () => (await setup()).agent?.said); await shot("said-agent-team", "slack-rows", ["slack-agent-said"], press("slack-go-agent"), true);
    await shot("owner", "slack-rows", ["slack-status", "slack-rows"], undefined, true); const team = press("slack-go-team"); await shot("team-alone", "slack-rows", ["slack-invite", "slack-people"], team, true); await shot("team-invite", "slack-rows", ["slack-invite"], press("slack-go-team", "slack-invite-open"));
    /** The first page, opened anew at one of its places. */ const goes = async (...ids) => { await first.goto(first.url()); await box(first, "slack-rows").waitFor(); for (const i of ids) await box(first, i).click(); };
    // Copy brings the line, and no page ever shows it.
    await first.context().grantPermissions(["clipboard-read", "clipboard-write"]); await goes("slack-go-team", "slack-invite-open"); await box(first, "slack-copy-line").click(); await sleep(500);
    const line = await first.evaluate(() => navigator.clipboard.readText()); check("Copy the line copies the line", line.startsWith("paseo-slack-team:")); keys.push(line);
    const dana = await paseo("Dana's MacBook"), sam = await paseo("sam-desktop");
    const claims = async (s, who) => { await s.act({ do: "join", line }); await isIn(of(s), "joining"); await post((await s.setup()).relay.code, who); await isIn(of(s), "is-this-you"); await s.act({ do: "that-is-me", yes: true }); };
    await claims(dana, DANA); await claims(sam, SAM); await until("both ask", async () => (await setup()).relay.team?.asking.length === 2);
    await shot("asking-todo", "slack-once", ["slack-status", "slack-once"], undefined, true); await shot("asking", "slack-rows", ["slack-asking"], team, true);
    await first.waitForTimeout(300); { const row = box(first, "slack-person-" + (await setup()).relay.team.asking.find(a => a.user === DANA.user).device), now = await held(first, "asking-pressed", row.getByTestId("slack-approve"), first.getByTestId("slack-asking").getByRole("button").filter({ visible: true, hasText: /Let them in|Not now/ })); check(`only the pressed row's button turns, the others wait (${now})`, now.filter(x => x === "turns").length === 1 && now.filter(x => x === "waits").length === 3); } await isIn(of(dana), "connected");
    check("Let them in lets Dana in, and Sam still waits", (await sam.setup()).relay.state === "waiting-for-ok");
    const s = (await setup()).relay.team?.asking.find(a => a.user === SAM.user) ?? await until("Sam", async () => (await setup()).relay.team?.asking[0]); await act({ do: "approve", device: s.device, user: s.user }); await isIn(of(sam), "connected");
    await sam.stop(); await until("Sam's is away", async () => (await setup()).relay.team?.people.some(p => p.user === SAM.user && !p.connected));
    await shot("people", "slack-rows", ["slack-people"], team, true);
    // Dana has a new laptop.
    const dana2 = await paseo("Dana's new laptop"); await claims(dana2, DANA); await until("asks", async () => (await setup()).relay.team?.asking.length === 1);
    await shot("asking-replaces", "slack-rows", ["slack-asking"], team); const again = (await setup()).relay.team.asking[0]; await act({ do: "remove", device: again.device }); await dana2.act({ do: "disconnect" });
    // Another signing secret, made in Slack.
    await shot("key", "slack-rows", ["slack-change-key"], async (page, id) => { await team(page, id); await id("slack-key-open").click(); await id("slack-key-secret").waitFor(); }, true);
    await shot("key-wrong", "slack-rows", ["slack-key-wrong"], async (page, id) => { await team(page, id); await id("slack-key-open").click(); await id("slack-key-secret").fill("not a secret"); await id("slack-key-go").click(); await id("slack-key-wrong").waitFor(); });
    await goes("slack-go-team", "slack-key-open"); await box(first, "slack-key-secret").fill("ab12".repeat(8)); await box(first, "slack-key-go").click(); await box(first, "slack-key-done").waitFor();
    check("the box is gone once the key is changed", !await box(first, "slack-key-secret").isVisible().catch(() => false)); await box(first, "slack-change-key").scrollIntoViewIfNeeded(); await first.screenshot({ path: join(out, "key-done.png") }); await box(first, "slack-invite-open").click();
    await box(first, "slack-copy-line").click(); await sleep(500); const next = await first.evaluate(() => navigator.clipboard.readText()); keys.push(next, "ab12".repeat(8)); check("Copy the line copies the new one", next.startsWith("paseo-slack-team:") && next !== line);
    await dana.act({ do: "join", line: next }); check("Dana pastes it and stays in", (await dana.setup()).relay.state === "connected");
    // The relay is from an older plugin.
    const place = join(home, "plugin-data", "slack", "relay-place.json"); await fs.writeFile(place, JSON.stringify({ ...JSON.parse(await fs.readFile(place, "utf8")), code: "0.0ldc0de" })); cf.version = null;
    await cli("plugin", "reload", "slack"); await until("back", async () => { const v = await setup().catch(() => null); return v?.relay?.state === "connected" && v.share.update === "old"; }, 60_000);
    await shot("update-todo", "slack-once", ["slack-once"]); const help = press("slack-go-help"); await shot("update", "slack-rows", ["slack-update"], help, true);
    await until("told in Slack", () => cf.slack.posts().some(p => /newer version of the relay/.test(p.text))); check("the owner is told in Slack once", cf.slack.posts().filter(p => /newer version of the relay/.test(p.text)).length === 1);
    await shot("update-token", "slack-rows", ["slack-update"], async (page, id) => { await help(page, id); await id("slack-update-open").click(); await id("slack-update-token").waitFor(); }, true);
    await shot("update-refused", "slack-rows", ["slack-update-wrong"], async (page, id) => { await help(page, id); await id("slack-update-open").click(); await id("slack-update-token").fill(`wrong_${"x".repeat(34)}`); await id("slack-update-go").click(); await id("slack-update-wrong").waitFor(); });
    cf.slow = true; await act({ do: "share-update", token: TOKEN }); await shot("update-settling", "slack-rows", ["slack-update"], help); cf.slow = false;
    await fs.writeFile(place, JSON.stringify({ ...JSON.parse(await fs.readFile(place, "utf8")), code: "0.0ldc0de" })); await cli("plugin", "reload", "slack"); await until("old again", async () => (await setup().catch(() => null))?.share.update === "old", 60_000);
    await goes("slack-go-help", "slack-update-open"); await box(first, "slack-update-token").fill(TOKEN); await box(first, "slack-update-go").click();
    await box(first, "slack-update-done").waitFor({ timeout: 40_000 }); check("up to date is said only once the relay is connected again", (await setup()).relay.state === "connected"); check("the box is gone", !await box(first, "slack-update-token").isVisible().catch(() => false));
    await first.screenshot({ path: join(out, "update-done.png") });
    await until("everybody is back", async () => (await setup()).relay?.team?.people.find(p => p.user === DANA.user)?.connected, 30_000); check("the team is still in after the update", true);
    await shot("remove", "slack-rows", ["slack-people"], async (page, id) => { await team(page, id); await id("slack-remove").click(); await id("slack-remove-yes").waitFor(); });
    { const page = pages[0].page, at = () => page.evaluate(() => document.activeElement?.closest("[data-testid]")?.getAttribute("data-testid") ?? null); await page.waitForTimeout(300); const asks = await at(); await page.getByText(/^Keep$/).filter({ visible: true }).click(); await page.waitForTimeout(300); const after = await at();
      check(`the keyboard goes on at the question, not at its red button, and after Keep on that person's row (${asks}, ${after})`, asks === "slack-stay" && /^slack-(remove|person-.*)$/.test(after ?? "")); }
    await shot("drop-team", "slack-rows", ["slack-drop-now"], press("slack-go-drop", "slack-drop-now-go"), true);
    await goes("slack-go-drop", "slack-drop-now-go", "slack-drop-now-yes"); await isIn(of(dana), "removed"); await until("nothing left", async () => { const v = await setup(); return !v.relay && v.share.state === "none" && v.left.length === 1; });
    check("Remove it: Dana's Paseo says so, and what is at Slack and Cloudflare is left to them", cf.script !== null);
    await shot("left-todo", "slack-once", ["slack-ways", "slack-once"], undefined, true); await shot("left", "slack-once", ["slack-once"], async (page, id) => { await page.getByTestId(/^slack-once-.*-show$/).filter({ visible: true }).first().click(); await id("slack-left-gone").waitFor(); }, true);
    await box(first, "slack-left-gone").click(); await until("said", async () => !(await setup()).left.length); check("I deleted them takes the links away", await until("no card", async () => await first.getByTestId("slack-once").count() === 0)); cf.script = null;
    await dana.act({ do: "disconnect" });

    // Joining: another owner's relay.
    cf.accounts.pop();
    const owner = await paseo("noa-studio"); await owner.act({ do: "share", token: TOKEN }); await until("their relay", async () => (await owner.setup()).share.state === "app");
    address = JSON.parse((await owner.setup()).share.manifest).settings.event_subscriptions.request_url;
    await owner.act({ do: "share-app", secret: SECRET, bot: slack.botToken }); await isIn(of(owner), "joining"); await post((await owner.setup()).relay.code, OWNER); await isIn(of(owner), "is-this-you"); await owner.act({ do: "that-is-me", yes: true }); await isIn(of(owner), "connected");
    const theirs = owner.link.lineForTeam(); keys.push(theirs);
    await first.goto(first.url()); await box(first, "slack-join-open").click(); await box(first, "slack-line").fill(theirs); await box(first, "slack-join-go").click(); await isIn(here, "joining");
    await shot("join-2", "slack-code", ["slack-join-2"], undefined, true);
    await post((await setup()).relay.code, DANA, { secret: "e".repeat(32) }); await until("thrown away", async () => (await setup()).relay.thrownAway === 1);
    await shot("join-old-line", "slack-join-old-line", ["slack-join-old-line"]);
    await post((await setup()).relay.code, DANA); await isIn(here, "is-this-you"); await shot("join-is-this-you", "slack-is-this-you", ["slack-is-this-you"]);
    await act({ do: "that-is-me", yes: true }); await isIn(here, "waiting-for-ok");
    await shot("join-waiting", "slack-rows", ["slack-status"], undefined, true);
    const a = await until("the owner is asked", async () => (await owner.setup()).relay.team?.asking[0]); await owner.act({ do: "approve", device: a.device, user: a.user }); await isIn(here, "connected");
    // An agent that asks nothing.
    const dir = join(root, "site"); await fs.mkdir(dir); await exec("git", ["init", "-q", dir]); await fs.writeFile(join(root, "free"), "");
    const run = async title => { const r = JSON.parse(await cli("run", "--provider", "echo", "--title", title, "--cwd", dir, "hello")); return r.agentId ?? r.id; }, helper = await run("Shop helper");
    await act({ do: "chat", plugin: null, agent: helper }); check("the plugin sees that its mode asks nothing", (await setup()).chat.free === true);
    await shot("member", "slack-rows", ["slack-status", "slack-once"], undefined, true); await shot("member-who", "slack-rows", ["slack-who", "slack-asks-nothing"], press("slack-go-who")); await shot("member-help", "slack-rows", ["slack-help-now", "slack-new-line-card"], press("slack-go-help"));
    await fs.rm(join(root, "free")); await act({ do: "chat", plugin: null, agent: await run("Shop numbers") }); check("another agent that asks gets no warning", (await setup()).chat.free === false);
    // Another app's: thrown away, whoever signed it.
    await shot("thrown-away", "slack-status", ["slack-thrown-away"], async () => { if (!(await setup()).relay.thrownAway) await post("Delete everything", DANA, { other: true }); await until("counted", async () => (await setup()).relay.thrownAway > 0); await sleep(300); });
    await shot("leave", "slack-rows", ["slack-drop-now"], press("slack-go-drop", "slack-drop-now-go"), true);
    await goes(); await box(first, "slack-thrown-seen").click(); await until("read", async () => (await setup()).relay.thrownAway === 0); check("OK takes the line about thrown away messages away", true);
    // Their owner changes the key: a message doesn't fit any more, until the new line is pasted.
    secret = "cd34".repeat(8); await owner.act({ do: "share-key", secret }); const newer = owner.link.lineForTeam(); keys.push(newer, secret);
    await post("Is anybody there?", DANA); await until("thrown away", async () => (await setup()).relay.thrownAway === 1); await until("said in Slack", () => cf.slack.posts().some(p => /doesn't fit your team's line/.test(p.text)));
    await shot("new-line", "slack-status", ["slack-status"], undefined, true);
    await first.goto(first.url()); await box(first, "slack-new-line").fill(newer); await box(first, "slack-new-line-go").click(); await until("in use", async () => (await setup()).relay.thrownAway === 0); check("the new line: still in", (await setup()).relay.state === "connected");
    // A picture in a message: in the agent's chat it says that nobody checked it.
    const drawer = await first.context().newPage(); await drawer.setContent('<body style="margin:0;width:640px;height:360px;background:#fff;font:16px system-ui;color:#222"><div style="padding:26px"><b>Orders this week</b><div style="display:flex;align-items:flex-end;gap:22px;height:240px;margin-top:22px"><i style="width:90px;height:190px;background:#6b8afd"></i><i style="width:90px;height:60px;background:#6b8afd"></i><i style="width:90px;height:210px;background:#6b8afd"></i><i style="width:90px;height:230px;background:#6b8afd"></i></div></div></body>');
    const png = await drawer.screenshot({ clip: { x: 0, y: 0, width: 640, height: 360 } }); await drawer.close();
    const at = `https://files.slack.com/files-pri/T0ACME0001-F0ORDERS01/orders.png`; cf.slack.files.set(new URL(at).pathname, png); cf.slack.records.set("F0ORDERS01", { id: "F0ORDERS01", user: DANA.user, ims: [DANA.dm], url_private: at });
    await post("Why does this dip on Tuesday?", DANA, { files: [{ id: "F0ORDERS01", name: "orders.png", mimetype: "image/png", size: png.length, user: DANA.user, url_private: at }] });
    const chosen = (await setup()).chat.agent; await until("answered through the relay", () => cf.slack.posts().some(p => /^Echo: \(Not checked: what the pictures show/.test(p.text)), 60_000).catch(async error => {
      const v = await setup(), a = (await client.fetchAgent(chosen)).agent;
      console.log("no answer:", JSON.stringify({ relay: { ...v.relay, team: null }, waiting: v.waiting, chat: v.chat, agent: a.status, said: cf.slack.said.slice(-6).map(s => [s.host, s.path, s.body]), rows: (await client.fetchAgentTimeline(chosen, { direction: "tail", limit: 20 })).entries.map(r => r.item) }));
      throw error;
    }); check("the agent's answer goes through the relay", true);
    const ws = (await client.fetchAgent(chosen)).agent.workspaceId, base = new URL(first.url()).origin;
    await shot("unchecked", null, ["slack-message"], async page => { await page.goto(`${base}/h/srv_slackshots/workspace/${ws}?open=agent:${chosen}`); await box(page, "slack-unchecked").waitFor({ timeout: 40_000 }); await page.waitForTimeout(1_500); });
    // Taken out.
    const me = (await owner.setup()).relay.team.people.find(p => p.user === DANA.user); await owner.act({ do: "remove", device: me.device }); await isIn(here, "removed");
    await shot("taken-out", "slack-join-again", ["slack-status"], undefined, true);
    await box(first, "slack-join-again").waitFor(); await box(first, "slack-join-again").click(); await isIn(here, "joining"); check("Ask to join again brings a new code", !!(await setup()).relay.code);
    await box(first, "slack-join-over").click(); await until("out", async () => !(await setup()).relay); check("Start over leaves nothing", !(await fs.readdir(join(home, "plugin-data", "slack")).catch(() => [])).some(f => f.startsWith("relay")));
  } finally { for (const s of others) await s.stop().catch(() => undefined); }
}
