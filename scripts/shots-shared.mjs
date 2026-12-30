// One app that a team shares, with Follow-up as the one who gets the messages: first whoever runs the app, then somebody who
// joined it. Run by shots.mjs --shared <a built Follow-up>. The relay really runs, in Cloudflare's own engine on this computer.
// An older version of this plugin (--slack <folder>) must never offer Follow-up there.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { SlackService } from "../server/service.ts";
import { slackSignature, utf8 } from "../shared/relay/protocol.ts";
import { FakeAgents } from "../tests/support/fake-agents.ts";
import { TOKEN } from "../tests/support/fake-cloudflare.ts";
import { dmEvent, FAKE_APP, pressPayload } from "../tests/support/fake-slack.ts";
import { DANA, OWNER, SECRET } from "../tests/support/team.ts";

export async function sharedShots({ at: opens, out, slack, cf, act, setup, until, sleep, check, shot, keys, client, cli, root, home, pages, port, call }) {
  const follow = (m, i = {}) => client.invokePluginRpc("follow-up", m, i), here = () => setup(), record = async app => JSON.parse(await fs.readFile(join(home, "plugin-data", "slack-line", `${app}.json`), "utf8").catch(() => "null"));
  let owner = null, address = "", n = 0;
  const send = async body => { const at = String(Math.floor(Date.now() / 1000)), r = await fetch(cf.here(address), { method: "POST", body, headers: { "x-slack-request-timestamp": at, "x-slack-signature": await slackSignature(SECRET, at, utf8(body)) } }); if (r.status !== 200) throw new Error(`the relay said ${r.status}`); };
  const post = async (words, who, o = {}) => { const ts = `${Math.floor(Date.now() / 1000)}.${String(++n).padStart(6, "0")}`; await send(JSON.stringify(dmEvent(words, { user: who.user, channel: who.dm, ts, ...o }))); return ts; };
  /** As Slack sends a press: with the message it is under, as it was posted. */
  const press = (value, m, who) => { const p = pressPayload(value, { user: who.user, channel: who.dm, ts: m.ts }); return send(`payload=${encodeURIComponent(JSON.stringify({ ...p, message: { ts: m.ts, blocks: m.blocks }, actions: [{ ...p.actions[0], action_ts: `${Math.floor(Date.now() / 1000)}.${String(++n).padStart(6, "0")}`, ...m.blocks.flatMap(b => (b.elements ?? []).filter(e => e.value === value).map(e => ({ action_id: e.action_id, block_id: b.block_id })))[0] }] }))}`); };
  const isIn = (s, state) => until(state, async () => (await s()).relay?.state === state);
  /** What the relay posted, with the ts Slack gave it (tests/support/workerd.ts counts the posts and changes). */
  const said = words => cf.slack.said.filter(x => x.path === "/api/chat.postMessage" && JSON.stringify(x.body).includes(words));
  keys.push(TOKEN, SECRET); cf.sub = "acme-example"; // the account has its workers.dev name already, or the page asks about it
  const older = (await call("slack.status", { v: 1 })).shared !== true;
  if (older) console.log("an older version of this plugin");
  try {
    await fs.writeFile(join(root, "script.json"), JSON.stringify({ "What needs me today?": ["Two things: the price page and the login fix."], "And from my own app?": ["The same two."], "And back again?": ["Nothing new."], "Is it still you?": ["Yes, still here."], "And do mine count now?": ["They do."] }));
    await until("Follow-up", async () => { await follow("follow.set-feature", { id: "slack", on: true }); return follow("follow.slack-status"); }, 60_000); await follow("follow.set-onboarding", { action: "finish" });
    const assistant = (await follow("follow.overseer-start")).agentId, rows = async () => (await client.fetchAgentTimeline(assistant, { direction: "tail", limit: 200 })).entries.map(r => r.item);
    const heard = async words => (await rows()).filter(i => i.type === "user_message" && i.text.includes(words)).length;
    const answers = async (words, answer) => { await until(`the Assistant has "${words}"`, async () => await heard(words) === 1, 60_000); await until(`"${answer}"`, async () => (await rows()).some(i => i.type === "assistant_message" && i.text.includes(answer)), 60_000); };

    // Follow-up's own app goes to this plugin and back, as everybody with an app from before does it.
    for (const [box, text] of [["app", slack.appToken], ["bot", slack.botToken]]) { const { paste } = await follow("follow.slack-token", { box, text }); if (!paste.ok) throw new Error(`${box} token: ${paste.problem}`); }
    slack.say((await until("a code", async () => (await follow("follow.slack-status")).code)).code);
    await until("paired", async () => (await follow("follow.slack-status")).user);
    if (older) {
      await act({ do: "move" }); await until("refused", async () => (await setup()).move.state === "failed"); check("an older version is given no app: it stays with Follow-up, still connected", slack.open() === 1 && await record(FAKE_APP) === null);
      slack.say("And from my own app?"); await answers("And from my own app?", "The same two.");
    } else {
      await act({ do: "move" }); await until("moved", async () => { const s = await setup(); return s.state === "connected" && s.move.state === "moved"; }, 90_000);
      slack.say("And from my own app?"); await answers("And from my own app?", "The same two."); check("moved here: the message reached the Assistant once, over one connection", await heard("And from my own app?") === 1 && slack.open() === 1);
      await act({ do: "move-back" }); await until("back", async () => (await setup()).move.state === "found" && (await follow("follow.slack-status")).connected && slack.open() === 1, 90_000);
      slack.say("And back again?"); await answers("And back again?", "Nothing new."); check("and back: once, over one connection", await heard("And back again?") === 1 && slack.open() === 1 && slack.most() === 1);
    }
    await follow("follow.slack-act", { action: "disconnect" }); await until("Follow-up has no app", () => slack.open() === 0);

    // An agent with a workspace of its own asks; the Assistant passes it on.
    const dir = join(root, "shop"); await fs.mkdir(dir, { recursive: true });
    const run = JSON.parse(await cli("run", "--provider", "echo", "--title", "Price page", "--cwd", dir, "hello")), asker = run.agentId ?? run.id, shop = (await client.fetchAgent(asker)).agent.workspaceId;
    await until("the workspace is followed", async () => { await follow("follow.activate", { workspaceId: shop }); return true; }); await follow("follow.enroll", { workspaceId: shop, agentId: asker, goal: "Ship the price page" });
    /** A decision, its message in Slack, and what is recorded once `answer` was given there. */
    let asked = 0;
    const file = async name => JSON.parse(await fs.readFile(join(home, "plugin-data", "follow-up", name), "utf8"));
    /** The answer Follow-up has saved for a question; null while it is open. */
    const answerOf = async (workspaceId, id) => { const q = (await follow("follow.get", { workspaceId })).workspace?.questions.find(q => q.id === id); if (!q) throw new Error(`no question ${id} in ${workspaceId}`); return q.answer ?? null; };
    const decide = async (who, title, answer) => {
      const { workspaceId, question } = await follow("follow.ask-question", { agentId: asker, title, question: `${title} The colours are ready.`, options: [{ letter: "A", label: "Ship it" }, { letter: "B", label: "Changes first" }], recommend: "A" });
      const before = cf.slack.said.length, words = `${title} All colours are ready.\nA. Ship it\nB. Changes first`;
      await follow("follow.slack-send", { key: `ask-${++asked}`, decisions: [{ workspaceId, questionId: question.id }], text: words });
      const m = await until("the decision in Slack", () => cf.slack.said.slice(before).find(x => x.path === "/api/chat.postMessage" && x.body.channel === who.dm && JSON.stringify(x.body.blocks ?? "").includes('"button"')));
      const buttons = m.body.blocks.flatMap(b => b.elements ?? []).filter(e => e.type === "button");
      await answer({ ts: m.ts, thread: m.body.thread_ts ?? m.ts, blocks: m.body.blocks, buttons });
      return { buttons: buttons.map(b => b.text.text), answered: await until(`${title} answered`, () => answerOf(workspaceId, question.id)) };
    };
    /** Before the person says that their answers count: a decision to read, with a link, and nothing said in Slack answers it. */
    const notYet = async (who, name) => {
      const title = `Ship the footer for ${name}?`, { workspaceId, question } = await follow("follow.ask-question", { agentId: asker, title, question: `${title} The colours are ready.`, options: [{ letter: "A", label: "Ship it" }, { letter: "B", label: "Changes first" }], recommend: "A" });
      const before = cf.slack.said.length, words = `${title} All colours are ready.\nA. Ship it\nB. Changes first`, since = () => cf.slack.said.slice(before).filter(x => x.path === "/api/chat.postMessage" && x.body.channel === who.dm);
      await follow("follow.slack-send", { key: `ask-${++asked}`, decisions: [{ workspaceId, questionId: question.id }], text: words });
      const m = await until("the decision in Slack", () => since().find(x => JSON.stringify(x.body).includes(title))), body = JSON.stringify(m.body), kept = async () => await answerOf(workspaceId, question.id) === null;
      await fs.writeFile(join(out, "not-yet.json"), JSON.stringify(m.body, null, 1));
      check(`${name}, before their answers count: the decision has no button, and a link that opens it in Paseo`, !body.includes('"button"') && body.includes(`https://app.paseo.sh/h/srv_slackshots/${workspaceId === "assistant" ? `agent/${assistant}` : `workspace/${workspaceId}`}|Answer it in Paseo`));
      const { page } = pages[0]; await page.goto(`http://127.0.0.1:${port}/`); await page.waitForTimeout(2_000); const skip = page.getByText("Skip setup").filter({ visible: true }).first(); if (await skip.waitFor({ timeout: 15_000 }).then(() => true, () => false)) { await skip.click(); await skip.waitFor({ state: "hidden" }); }
      await page.goto(`http://127.0.0.1:${port}${/https:\/\/app\.paseo\.sh([^|]+)\|Answer/.exec(body)?.[1] ?? "/"}`); const pill = page.getByText(`Question ${question.id}`, { exact: true }).filter({ visible: true }).first(); await pill.click({ timeout: 60_000 }).catch(() => undefined);
      check(`${name}: the link opens the chat that asks, and its question opens there`, await page.getByText(title).filter({ visible: true }).first().waitFor({ timeout: 20_000 }).then(() => true, () => false)); await page.waitForTimeout(500); await page.screenshot({ path: join(out, "teammate-link.png") });
      const told = () => since().filter(x => JSON.stringify(x.body).includes("Answers here don't count yet, because")).length;
      await post("A", who, { thread_ts: m.body.thread_ts ?? m.ts }); await until("told why, for the typed yes", () => told() === 1);
      await sleep(1_000); check(`${name}, before their answers count: a typed yes doesn't answer it`, await kept());
      return { title, workspaceId, question, m, kept };
    };
    /** The Assistant passes the person's answer on to the agent that asked. What reached that agent, and what became of its question. */
    const passOn = async (who, name, words) => {
      const title = `Ship ${words} for ${name}?`, { workspaceId, question } = await follow("follow.ask-question", { agentId: asker, title, question: `${title} The colours are ready.`, options: [{ letter: "A", label: "Ship it" }, { letter: "B", label: "Changes first" }], recommend: "A" });
      await until("it waits for them", async () => (await follow("follow.inbox-list", {})).rows.find(r => r.agentId === asker)?.needs, 60_000);
      const ask = `Tell the price page agent yes for ${words}`; await post(ask, who); await until("the Assistant has it", async () => await heard(ask) === 1, 60_000); await sleep(1_500);
      const said = `Yes for ${words}, they say.`, r = await follow("follow.overseer-act", { agentId: assistant, tool: "send_to_agent", args: { agentId: asker, text: said, reply_to_ask: true } });
      const got = await until("the agent has it", async () => (await client.fetchAgentTimeline(asker, { direction: "tail", limit: 60 })).entries.map(e => JSON.stringify(e.item)).find(x => x.includes(said)), 60_000);
      await fs.writeFile(join(out, `passed-on-${words}.json`), JSON.stringify({ r, got: JSON.parse(got) }, null, 1));
      return { r: r.result ?? r, got, open: await answerOf(workspaceId, question.id) === null };
    };
    /** Who Follow-up says wrote the Assistant's message with these words. */
    const wroteBy = async words => { const row = (await rows()).find(i => i.type === "user_message" && i.text.includes(words)), { ledger = [] } = await file("inbox.json"); await fs.writeFile(join(out, "ledger.json"), JSON.stringify({ row, ledger: ledger.slice(-6) }, null, 1)); return ledger.find(x => x.messageId === row?.messageId)?.by ?? (ledger.some(x => x.messageId === row?.messageId) ? "nobody" : `no line (${row?.messageId})`); };
    const talk = async (who, name) => {
      const v = await setup(); check(`${name}: Follow-up is there to choose`, v.offers.some(o => o.plugin === "follow-up" && o.chat)); console.log(`${name}: chosen by itself: ${v.chat?.plugin ?? "nobody"}`);
      if (v.chat?.plugin !== "follow-up") await act({ do: "chat", plugin: "follow-up", agent: null });
      const r = await record(FAKE_APP); check(`${name}: the record says that this plugin has the app`, r?.owner === "slack" && r.trial === null);
      const words = name === "the owner" ? "What needs me today?" : "Is it still you?", answer = name === "the owner" ? "Two things" : "Yes, still here.", ts = await post(words, who);
      await answers(words, answer);
      await follow("follow.slack-send", { key: `answer-${name}`, text: answer }); // what the Assistant's own tool calls
      const m = await until("the answer in Slack", () => said(answer).find(x => x.body.channel === who.dm), 60_000).catch(() => null); check(`${name}: the answer is in the thread of the message, once`, !!m && m.body.thread_ts === ts && said(answer).length === 1);
      if (name === "the teammate") {
        check("the teammate: their answers don't count at first, and Settings shows the switch", (await setup()).answersCount === false && (await call("slack.status", { v: 1 })).counts === false);
        check("the teammate's message before is nobody's own words", await until("the ledger", async () => { const by = await wroteBy(words); return by.startsWith("no line") ? null : by; }) !== "developer"); await notYet(who, name); await shot("teammate-off", "slack-rows", ["slack-answers-count"], opens("slack-go-who"));
        const off = await passOn(who, name, "the header"); check("the teammate, before their answers count: what the Assistant passes on says that nobody can say they wrote it, and the agent's question stays open", off.got.includes("From the Assistant. Nobody can say that the developer wrote this") && !off.got.includes("From the developer") && off.r.askOpen === true && off.r.clearsNeedsYou === false && off.open);
        await act({ do: "answers-count", yes: true }); check("the teammate switched it on", (await call("slack.status", { v: 1 })).counts === true);
        await post("And do mine count now?", who); await answers("And do mine count now?", "They do."); check("and after it is theirs", await until("the ledger", async () => { const by = await wroteBy("And do mine count now?"); return by.startsWith("no line") ? null : by; }) === "developer");
      } else { check("the owner: their answers count without a switch", (await setup()).answersCount === null && (await call("slack.status", { v: 1 })).counts === true); check("the owner's message is written down as theirs", await until("the ledger", async () => { const by = await wroteBy(words); return by.startsWith("no line") ? null : by; }) === "developer"); }
      const on = await passOn(who, name, name === "the owner" ? "the menu" : "the sidebar"); check(`${name}: what the Assistant passes on counts as theirs`, on.got.includes("From the developer") && !on.got.includes("Nobody can say") && on.r.askOpen !== true && on.r.clearsNeedsYou === true);
      const one = await decide(who, `Ship the price page for ${name}?`, m => press(m.buttons[0].value, m, who)); check(`${name}: the decision had its buttons (${one.buttons.join(", ")}) and the press was recorded`, one.buttons.length >= 2 && !!one.answered);
      const two = await decide(who, `Ship the login fix for ${name}?`, m => post("A", who, { thread_ts: m.thread })); check(`${name}: a typed yes in the thread was recorded`, !!two.answered);
      if (name === "the teammate") {
        // A message from while they counted still has its buttons; switched off again, a press there decides nothing.
        const { workspaceId, question } = await follow("follow.ask-question", { agentId: asker, title: "Ship the search for the teammate?", question: "Is the search ready?", options: [{ letter: "A", label: "Ship it" }, { letter: "B", label: "Changes first" }], recommend: "A" }), before = cf.slack.said.length;
        await follow("follow.slack-send", { key: "ask-late", decisions: [{ workspaceId, questionId: question.id }], text: "Ship the search for the teammate?\nA. Ship it\nB. Changes first" });
        const m = await until("its buttons", () => cf.slack.said.slice(before).find(x => x.path === "/api/chat.postMessage" && JSON.stringify(x.body.blocks ?? "").includes('"button"'))), at = { ts: m.ts, blocks: m.body.blocks }, value = m.body.blocks.flatMap(b => b.elements ?? []).find(e => e.type === "button").value;
        await act({ do: "answers-count", yes: false }); await press(value, at, who); await until("told why, for the press", () => cf.slack.said.slice(before).some(x => JSON.stringify(x.body).includes("Answers here don't count yet, because")));
        await sleep(1_000); check("switched off again: a press on an older message decides nothing, and the thread says why", await answerOf(workspaceId, question.id) === null);
        await act({ do: "answers-count", yes: true }); await press(value, at, who); check("and on again it counts", (await until("answered", () => answerOf(workspaceId, question.id))).by === "developer");
      }
      const both = JSON.stringify([one.answered, two.answered]); check(`${name}: both count as the person's own (${both.slice(0, 300)})`, one.answered?.choice === "A" && two.answered?.choice === "A" && !/"by":"agent"/.test(both));
      await fs.writeFile(join(out, `answers-${name.replace("the ", "")}.json`), JSON.stringify([one, two], null, 1));
    };
    const box = async s => { address = JSON.parse((await s.setup()).share.manifest).settings.event_subscriptions.request_url; };

    if (!older) {
      // Whoever runs the app.
      await act({ do: "share", token: TOKEN }); await until("the relay", async () => (await setup()).share.state === "app"); await box({ setup });
      await act({ do: "share-app", secret: SECRET, bot: slack.botToken }); await isIn(here, "joining"); await post((await setup()).relay.code, OWNER); await isIn(here, "is-this-you"); await act({ do: "that-is-me", yes: true }); await isIn(here, "connected");
      await talk(OWNER, "the owner");
      await shot("owner", "slack-rows", ["slack-chat"], opens("slack-go-who"));
      await act({ do: "share-stop", token: TOKEN }); await until("nothing left", async () => { const v = await setup(); return !v.relay && v.share.state === "none"; });
      check("the owner stops sharing: the record is gone", await record(FAKE_APP) === null);
    }

    // Somebody who joins another one's.
    owner = await (async () => { const at = join(root, "other"); await fs.mkdir(at); return new SlackService({ paseoHome: at, base: slack.base, cloudflare: cf.base, computer: "noa-studio", agents: new FakeAgents(), open: u => new WebSocket(cf.here(u)), call: async () => ({ status: "absent", reason: "not-installed" }), backoff: { min: 50, max: 200 }, collect: { quiet: 0, most: 0 }, suggestName: async () => "Acme", log: l => console.log(`noa-studio: ${l}`) }); })();
    const of = () => owner.setup();
    await owner.act({ do: "share", token: TOKEN }); await until("their relay", async () => (await owner.setup()).share.state === "app"); await box(owner);
    await owner.act({ do: "share-app", secret: SECRET, bot: slack.botToken }); await isIn(of, "joining"); await post((await owner.setup()).relay.code, OWNER); await isIn(of, "is-this-you"); await owner.act({ do: "that-is-me", yes: true }); await isIn(of, "connected");
    const theirs = owner.link.lineForTeam(); keys.push(theirs);
    await act({ do: "join", line: theirs }); await isIn(here, "joining"); await post((await setup()).relay.code, DANA); await isIn(here, "is-this-you"); await act({ do: "that-is-me", yes: true }); await isIn(here, "waiting-for-ok");
    const a = await until("the owner is asked", async () => (await owner.setup()).relay.team?.asking[0]); await owner.act({ do: "approve", device: a.device, user: a.user }); await isIn(here, "connected");
    if (older) {
      await sleep(3_000); const v = await setup();
      check("an older version: Follow-up is neither offered nor chosen", !v.offers.some(o => o.plugin === "follow-up") && !v.chat);
      check("and can't be chosen", await act({ do: "chat", plugin: "follow-up", agent: null }).then(() => false, () => true));
      await act({ do: "chat", plugin: null, agent: assistant }); await post("Is it still you?", DANA); await answers("Is it still you?", "Yes, still here."); check("its Assistant can be chosen as an agent, and answers", !!await until("the answer in Slack", () => said("Yes, still here.")[0]));
      return;
    }
    await talk(DANA, "the teammate");
    await shot("teammate", "slack-rows", ["slack-chat"], opens("slack-go-who"), true);
    // Leaving.
    await act({ do: "disconnect" }); await until("out", async () => !(await setup()).relay);
    check("the teammate leaves: the record is gone, and Follow-up says that it isn't connected", await record(FAKE_APP) === null && (await follow("follow.slack-status")).connected === false);
  } catch (error) {
    await fs.writeFile(join(out, "stuck.json"), JSON.stringify({ setup: await setup().catch(String), follow: await follow("follow.slack-status").catch(String), said: cf.slack.said.slice(-12), logs: String(error?.stack ?? error) }, null, 1));
    throw error;
  } finally { await owner?.stop().catch(() => undefined); }
}
