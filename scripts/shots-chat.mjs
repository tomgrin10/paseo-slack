// Messages from Slack in an agent's chat, in every state, with real turns of the agent that only repeats. Run by shots.mjs --chat.
import * as fs from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { FAKE_DEVELOPER, pressPayload } from "../tests/support/fake-slack.ts";

const HEBREW = "\u05d0\u05e4\u05e9\u05e8 \u05dc\u05d1\u05d3\u05d5\u05e7 \u05d0\u05ea \u05d4\u05belogin \u05e9\u05dc \u05d4\u05d7\u05e0\u05d5\u05ea?\nThe one on staging, please.\n\u05ea\u05d5\u05d3\u05d4!";
// What Follow-up wants at the end of a turn, called for real while it is installed beside this plugin.
const SYNC = { tool: "follow_sync_workspace", args: { summary: "Answered in Slack" } }, ASK = { tool: "follow_needs_you", args: { ask: "Nothing needed. Answered in Slack.", kind: "done" } };
const HI = "Hi! Slack works, your message reached me. What do you need?";
const SCRIPT = Object.fromEntries(Object.entries({
  hello: ["Ready."],
  "hi!": [HI, SYNC, ASK, "Hi! I'm here and ready when you are."],
  "*Before Friday* we still need:": ["I'll look at the three.", { tool: "Read" }, "All three are done. The sign-in fix is in review, the old links go to the new page, and the price is right on phones."],
  [HEBREW.split("\n")[0]]: ["The login on staging works again: a cookie had run out."],
  "Why does this dip on Tuesday?": ["Orders stopped for two hours on Tuesday while the payment page was down."],
  "Can you answer Noa? Keep it short": ["Answer for Noa: \"Yes, the export has all columns since Monday.\""],
  "Forget the blog": ["Then only the shop. I'll leave the blog as it is."],
  "Voice message (0:07), as text: Call Dana back about the invoice, and tell her it went out this morning.": ["Dana knows: the invoice went out at nine."],
  "Put the new price page up": [{ tool: "slack_ask", args: { question: "Where should it go first?", options: [{ label: "Staging" }, { label: "Live" }] } }, "I asked where it should go."],
  "Tell me when the backup is through": [{ tool: "slack_send", args: { text: "The backup is through: 42 files, no errors." } }, "Sent."],
  "Is the site up?": ["The site is up."],
  "Staging": ["Then staging it is. It is up in a minute."],
  "On a list of their own, please.": ["Done. The two orders are on a list of their own, and the May export has the other 1,202."],
  "June": ["June it is. I start tonight and write here when it is through."],
}).map(([k, v]) => [k, v.includes(SYNC) ? v : [...v, SYNC, ASK]]));
/** The Assistant writes for the agent `id`. */
const writesFor = id => Object.fromEntries(Object.entries({
  "Is anything stuck?": [{ tool: "slack_send", args: { agent: id, text: "The **May export** is ready: 1,204 orders, two of them without an address.\n\nShould I leave those two out, or put them on a list of their own?" } }, "One thing: the May export needs a word from you. I wrote it in a message of its own, so you can answer there."],
  "And what is next?": [{ tool: "slack_ask", args: { agent: id, question: "Which month should I export next?", options: [{ label: "June" }, { label: "April" }] } }, "The next export. I asked you which month."],
}).map(([k, v]) => [k, [...v, SYNC, ASK]]));

/** Dictation's engine, as far as a clip needs it: it always heard the same. */
async function engine(home) {
  await fs.mkdir(join(home, "dictation"), { recursive: true });
  const server = createServer(s => { s.on("error", () => undefined); createInterface({ input: s }).on("line", l => { const m = JSON.parse(l); s.write(JSON.stringify({ id: m.id, ok: true, result: m.op === "hello" ? { version: 1 } : m.op === "start" ? { id: "r1" } : m.op === "get" ? { state: "done", text: "Call Dana back about the invoice, and tell her it went out this morning." } : {} }) + "\n"); }); });
  await new Promise(r => server.listen(join(home, "dictation", "engine.sock"), r));
  return server;
}
/** An invented chart, drawn by the browser. */
async function chart(page) {
  await page.setContent(`<body style="margin:0;width:760px;height:420px;background:#fff;font:15px system-ui;color:#222"><div style="padding:24px 28px"><b style="font-size:19px">Orders this week</b><div style="display:flex;align-items:flex-end;gap:26px;height:290px;margin-top:26px">${[["Mon", 230], ["Tue", 70], ["Wed", 215], ["Thu", 250], ["Fri", 280]].map(([d, h]) => `<div style="text-align:center;width:110px"><div style="height:${h}px;background:${h < 100 ? "#d9534f" : "#4a7bd0"};border-radius:6px 6px 0 0"></div><div style="margin-top:8px">${d}</div></div>`).join("")}</div></div></body>`);
  return page.locator("body").screenshot({ type: "png" });
}

export async function chatShots({ slack, call, act, setup, until, sleep, check, results, pages, client, cli, root, home, port, out, exec, justFor }) {
  const dictation = await engine(home);
  try {
    await fs.writeFile(join(root, "script.json"), JSON.stringify(SCRIPT));
    await call("slack.paste", { box: "app", text: slack.appToken }); await call("slack.paste", { box: "bot", text: slack.botToken });
    slack.say((await until("a code", async () => { const s = await setup(); return s.state === "connected" && s.code?.code && s; })).code.code);
    await until("paired", async () => (await setup()).person?.user === FAKE_DEVELOPER);
    const dir = join(root, "site"); await fs.mkdir(dir); await exec("git", ["init", "-q", dir]);
    const drawer = await pages[0].page.context().newPage(), file = (name, type, bytes, more = {}) => ({ id: `F${name}`, name, mimetype: type, size: bytes.length, user: FAKE_DEVELOPER, url_private_download: slack.file(name, bytes, { type }), ...more });
    const png = await chart(drawer); await drawer.close();
    const run = async title => { const r = JSON.parse(await cli("run", "--provider", "echo", "--title", title, "--cwd", dir, "hello")); return r.agentId ?? r.id; };
    const answers = () => slack.dm.filter(m => m.bot_id).map(m => m.text), answered = words => until(`"${words}"`, () => answers().includes(words), 25_000);
    const chosen = async title => { const id = await run(title); await act({ do: "chat", plugin: null, agent: id }); await sleep(2_500); return id; };
    const idle = async id => { await until("idle", async () => { const a = (await client.fetchAgent(id)).agent; return a.status === "idle" && !a.nextTurnPending; }); await sleep(1_200); };

    async function rows(id) { return (await client.fetchAgentTimeline(id, { direction: "tail", limit: 200 })).entries; }
    const others = async () => {
    const one = await chosen("Shop site");
    slack.say("hi!"); await answered(HI); await idle(one);
    check("only the answer is posted, not what the agent wrote after the reminder", !answers().includes("Hi! I'm here and ready when you are.") && answers().filter(t => t === HI).length === 1);
    slack.say("*Before Friday* we still need:\n1. the _sign-in_ fix (`auth.ts`)\n2. ~the new logo~ the old links on <https://example.com/shop|the shop page>\n3. the price on phones\n&gt; It was wrong since the last release"); await answered(SCRIPT["*Before Friday* we still need:"][2]);
    slack.say(HEBREW); await answered(SCRIPT[HEBREW.split("\n")[0]][0]); await idle(one);
    const two = await chosen("Shop numbers");
    slack.say("Why does this dip on Tuesday?", { files: [file("orders.png", "image/png", png)] }); await answered(SCRIPT["Why does this dip on Tuesday?"][0]);
    slack.say("", { files: [file("clip.m4a", "audio/mp4", new Uint8Array(await fs.readFile(process.env.CLIP)), { subtype: "slack_audio", duration_ms: 7_400 })] }); await until("the clip", async () => (await rows(two)).some(r => r.item.type === "user_message" && /Voice message \(0:07\), as text: Call Dana/.test(r.item.text)), 60_000);
    slack.say("Can you answer Noa? Keep it short", { attachments: [{ is_share: true, author_name: "Noa Example", channel_name: "shop-orders", from_url: "https://acme-example.slack.com/archives/C0ACME0001/p1772701200000100", ts: "1772701200.000100", text: "Does the export have *all* columns now?\nWe need the tax one for the report." }] });
    await answered(SCRIPT["Can you answer Noa? Keep it short"][0]); await idle(two);
    const four = await chosen("Shop plans");
    slack.say("Forget the blog"); slack.say("Only the shop counts this week"); await answered(SCRIPT["Forget the blog"][0]); await idle(four);
    const three = await chosen("Shop buttons");
    slack.say("Put the new price page up"); const asked = await until("asked", () => slack.dm.find(m => m.bot_id && /^Where should it/.test(m.text))), button = slack.posts().at(-1).body.blocks.at(-1).elements[0];
    await idle(three);
    slack.push("interactive", pressPayload(button.value, { ts: asked.ts })); await answered("Then staging it is. It is up in a minute."); await idle(three);
    slack.say("Tell me when the backup is through"); await answered("The backup is through: 42 files, no errors."); await idle(three);
    slack.fail("chat.postMessage", { error: "restricted_action" }, 1); slack.say("Is the site up?"); await answered("This is done, but Slack didn't take the answer. It is in Paseo."); await idle(three);

    return [["words", one], ["parts", two], ["several", four], ["turns", three]];
    };
    /** The Assistant writes for another agent, and the replies go straight to that one. */
    const writing = async () => {
      const five = await run("Shop exports"), six = await chosen("Assistant"), from = slack.dm.length;
      await fs.writeFile(join(root, "script.json"), JSON.stringify({ ...SCRIPT, ...writesFor(five) }));
      const of = words => until(words, () => slack.dm.find(m => m.bot_id && m.text.includes(words)), 25_000);
      const q = slack.say("Is anything stuck?"), news = await of("Should I leave those two out"), own = await of("One thing: the May export"); await idle(six);
      check("a message of its own that names the agent; the Assistant's own answer is still posted", !news.thread_ts && news.text.startsWith("Shop exports \u00b7 written by Assistant:") && own.thread_ts === q);
      slack.say("On a list of their own, please.", { thread_ts: news.ts }); const back = await of("Done. The two orders"); await idle(five);
      check("the reply went straight to that agent, which answered there", back.thread_ts === news.ts && !(await rows(six)).some(r => r.item.type === "user_message" && /list of their own, please/.test(r.item.text)));
      slack.say("And what is next?"); const asked = await of("Which month should I export next?"); await of("The next export."); await idle(six);
      slack.push("interactive", pressPayload(slack.posts().findLast(p => p.body.blocks?.some(b => b.type === "actions")).body.blocks.find(b => b.type === "actions").elements[0].value, { ts: asked.ts })); const june = await of("June it is."); await idle(five);
      check("a pressed button goes to that agent too", june.thread_ts === asked.ts);
      const blocks = new Map(slack.posts().filter(p => p.method === "chat.postMessage").map(p => [p.body.text, p.body.blocks])), after = slack.posts().filter(p => p.method === "chat.update").at(-1).body;
      await fs.writeFile(join(out, "slack.json"), JSON.stringify(slack.dm.slice(from).map(m => ({ ts: m.ts, thread: m.thread_ts ?? null, app: !!m.bot_id, text: m.text, blocks: m.ts === after.ts ? after.blocks : blocks.get(m.text) ?? null, asked: m.ts === after.ts ? blocks.get(m.text) : undefined })), null, 1));
      return [["for", five], ["writer", six]];
    };
    const scenes = [...justFor ? [] : await others(), ...await writing()];
    for (const [name, id] of scenes) await fs.writeFile(join(out, `${name}.json`), JSON.stringify((await rows(id)).map(r => r.item), null, 1));
    const posted = justFor ? [] : (await rows(scenes[0][1])).filter(r => r.item.type === "plugin" && r.item.pluginId === "slack");
    if (!justFor) check(`a row under each of the three answers (${posted.length})`, posted.length === 3 && posted.every(r => r.item.data.state === "posted" && r.item.data.link));

    // Every card in the chat, from the top: a picture of each part of it, as high as the window.
    const shoot = async (name, id) => Promise.all(pages.map(async ({ name: size, page, scale }) => {
      const view = page.viewportSize(), ws = (await client.fetchAgent(id)).agent.workspaceId;
      try {
        if (!page.url().startsWith("http")) { await page.goto(`http://127.0.0.1:${port}/`); await page.waitForTimeout(2_500); }
        // Follow-up greets once, in the first page that asks.
        if (name === scenes[0][0]) { const skip = page.getByText("Skip setup").filter({ visible: true }).first(); if (await skip.waitFor({ timeout: 25_000 }).then(() => true, () => false)) { await skip.click(); await skip.waitFor({ state: "hidden" }); } }
        await page.goto(`http://127.0.0.1:${port}/h/srv_slackshots/workspace/${ws}?open=agent:${id}`);
        const cards = page.getByTestId("slack-message").filter({ visible: true }); await cards.first().waitFor({ timeout: 40_000 }); await page.waitForTimeout(2_000);
        for (let i = 0; i < await cards.count(); i++) {
          await cards.nth(i).evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(350);
          const boxes = [];
          for (const what of ["slack-message", "slack-posted", "slack-not"]) for (const el of await page.getByTestId(what).filter({ visible: true }).all()) { const b = await el.boundingBox(); if (b && b.y > 60 && b.y + b.height < view.height - 110) boxes.push([b.x - 5, b.y - 5, b.width + 10, b.height + 10].map(v => Math.max(0, Math.round(v * scale))).join(",")); }
          const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), raw = await page.evaluate(() => /\[From Slack|How to answer/.test(document.body.innerText));
          await page.screenshot({ path: join(out, `${name}-${i + 1}-${size}.png`) }); results.push({ shot: `${name}-${i + 1}-${size}`, ok: !wide && !raw, wide, raw, boxes });
        }
        if (name === "several") {
          const fill = await cards.first().evaluate(card => { const of = el => getComputedStyle(el).backgroundColor; return [of(card.firstElementChild), of(document.querySelector('[data-testid="user-message"] > div > div:not([data-testid])'))]; });
          results.push({ check: `the card has the fill of the person's other messages (${size})`, ok: fill[0] === fill[1] && fill[0] !== "rgba(0, 0, 0, 0)", why: fill.join(" / ") });
        }
        if (name === "words") {
          const seen = () => page.getByTestId("slack-message-buttons").filter({ visible: true }).first().evaluate(el => getComputedStyle(el).opacity), phone = size.startsWith("phone");
          await cards.first().evaluate(el => el.scrollIntoView({ block: "center" })); await page.mouse.move(5, 5); await page.waitForTimeout(200); const away = await seen();
          if (!phone) { await cards.first().hover(); await page.waitForTimeout(200); await page.screenshot({ path: join(out, `${name}-pointer-${size}.png`) }); }
          const over = await seen(); await page.mouse.move(5, 5);
          await page.getByRole("button", { name: "Copy the message" }).filter({ visible: true }).first().focus(); await page.keyboard.press("Shift+Tab"); await page.keyboard.press("Tab"); await page.waitForTimeout(200); const byKey = await seen(); await page.evaluate(() => document.activeElement?.blur());
          results.push({ check: `copy and the arrow only with the pointer or the keyboard there, always on a phone (${size})`, ok: away === (phone ? "1" : "0") && over === "1" && byKey === "1", why: [away, over, byKey].join(" ") });
          const href = await page.getByRole("link", { name: "Open this message in Slack" }).filter({ visible: true }).first().evaluate(el => el.closest("a")?.href ?? el.outerHTML.slice(0, 200));
          results.push({ check: `a real link (${size})`, ok: /^https:\/\/acme-example\.slack\.invalid\/archives\/D/.test(href ?? ""), why: href });
          const fold = page.getByRole("button", { name: "Show what the agent got" }).filter({ visible: true }).first(); await fold.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(300); await fold.click(); await page.waitForTimeout(400);
          await page.getByTestId("slack-message-raw").first().evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(200); await page.screenshot({ path: join(out, `${name}-open-${size}.png`) });
        }
      } catch (error) { await page.screenshot({ path: join(out, `${name}-${size}-FAILED.png`) }).catch(() => undefined); results.push({ shot: `${name}-${size}`, ok: false, why: String(error).slice(0, 300), boxes: [] }); }
    }));
    for (const [name, id] of scenes) await shoot(name, id);
    for (const r of results.filter(r => !r.ok)) console.log("NOT OK", r.shot ?? r.check, r.why ?? "", r.wide ? "wide" : "", r.raw ? "machine text shows" : "");
  } catch (error) {
    // What each agent and the fake Slack had by then.
    const agents = (await client.fetchAgents({ page: { limit: 20 } })).entries.map(e => e.agent), rows = await Promise.all(agents.map(async a => [a.title, a.status, (await client.fetchAgentTimeline(a.id, { direction: "tail", limit: 50 })).entries.map(r => ({ turn: r.turnId, ...r.item }))]));
    await fs.writeFile(join(out, "stuck.json"), JSON.stringify({ rows, dm: slack.dm }, null, 1));
    throw error;
  } finally { dictation.close(); }
}
