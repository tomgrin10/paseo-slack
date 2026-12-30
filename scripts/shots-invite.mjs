// Joining a team's app with a link, on both sides. Run by shots.mjs --invite. This Paseo is first the one that joins, then the owner's; the other side is the plugin itself in this process.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SlackService } from "../server/service.ts";
import { FakeAgents } from "../tests/support/fake-agents.ts";
import { CLIENT_SECRET, SIGNING, STRONG } from "../tests/support/fake-slack.ts";
import { OWNER, SAM } from "../tests/support/team.ts";

export async function inviteShots({ at: press, slack, cf, act, setup, until, check, shot, keys, call, home, pages, cli, root, out }) {
  slack.strong.user = OWNER.user; cf.sub = "acme-example"; for (const p of [OWNER, SAM]) cf.slack.chats.set(p.user, p.dm); keys.push(CLIENT_SECRET, SIGNING, STRONG);
  const box = id => pages[0].page.getByTestId(id).filter({ visible: true }).first(), running = [], wait = (what, ok, of = setup) => until(what, async () => ok(await of()), 90_000);
  const other = async (computer, at) => { const s = new SlackService({ paseoHome: at ?? await mkdtemp(join(root, "other-")), base: slack.base, cloudflare: cf.base, computer, agents: new FakeAgents(), open: u => new WebSocket(cf.here(u)), call: async () => ({ status: "absent", reason: "not-installed" }), backoff: { min: 50, max: 500 }, collect: { quiet: 0, most: 0 }, suggestName: async () => "Dana", log: () => undefined }); running.push(s); return s; };
  const back = q => fetch(cf.here(`https://${cf.script}.${cf.sub}.workers.dev/back?${new URLSearchParams(q)}`));
  const allow = async (url, user, name) => { const q = new URL(url).searchParams, code = `code-${Math.random().toString(36).slice(2)}`; slack.signIn.codes.set(code, { user, nonce: q.get("nonce"), ...(name ? { name } : {}) }); await back({ state: q.get("state"), code }); };
  try {
    const at = await mkdtemp(join(root, "dana-")); let dana = await other("Dana's computer", at); const hers = () => dana.setup();
    await dana.act({ do: "quick-start" }); await wait("kept?", v => v.share.quick?.step === "claim", hers); await dana.act({ do: "quick-claimed", yes: true }); await wait("the key", v => v.share.quick?.step === "key", hers); await dana.act({ do: "quick-app", key: STRONG });
    let url; await wait("Allow", v => (url = v.share.quick?.allow), hers); slack.strong.codes.set("mine", { user: OWNER.user }); await back({ state: new URL(url).searchParams.get("state"), code: "mine" }); await wait("the owner is in", v => v.share.invite && v.relay?.team, hers);
    await allow(await dana.door.sayWho(), OWNER.user, "Dana Example"); await wait("the account is known", v => v.share.runBy, hers); const link = await dana.inviteLink();

    // The one who joins.
    const open = async (_page, id) => { await id("slack-join-open").click(); await id("slack-line").waitFor(); };
    await shot("join-paste", "slack-join-open", ["slack-join-1"], open, true);
    await box("slack-line").fill(link); await wait("it asks first", v => v.join?.step === "press"); check("a pasted link asks nobody before the press", !(await setup()).relay && !(await hers()).relay.team.asking.length);
    await shot("join-press", "slack-invite-press", ["slack-join-2"], undefined, true);
    await dana.stop(); await box("slack-invite-press").click(); await wait("the owner is away", v => v.join?.step === "away"); await shot("join-away", "slack-invite-away", ["slack-join-2"]);
    dana = await other("Dana's computer", at); await dana.start(); await wait("the way to Slack", v => v.join?.link); await shot("join-allow", "slack-invite-allow", ["slack-join-2"], undefined, true);
    await back({ state: new URL((await setup()).join.link).searchParams.get("state"), error: "access_denied" }); await wait("not allowed", v => v.join?.wrong); await shot("join-refused", "slack-invite-wrong", ["slack-join-2"]);
    await box("slack-invite-over").click(); await wait("a new way", v => v.join?.link); await allow((await setup()).join.link, SAM.user); await wait("the code", v => v.join?.code); await shot("join-code", "slack-invite-code", ["slack-join-3"], undefined, true);
    const a = (await hers()).relay.team.asking[0]; check("both see the same code", a.link.code === (await setup()).join.code);
    await dana.act({ do: "approve", device: a.device, user: a.user, code: a.link.code }); await wait("in", v => v.connected && v.person?.user === SAM.user); await shot("join-in", "slack-rows", ["slack-status"], undefined, true);
    await dana.act({ do: "remove", device: a.device }); await wait("put out", v => v.relay?.state === "removed"); await shot("join-out", "slack-invite-again", ["slack-invite-again"]);

    // The owner: what Dana's plugin kept, taken over by this Paseo.
    await act({ do: "disconnect" }); await dana.stop(); await cli("plugin", "disable", "slack"); const folder = join(home, "plugin-data", "slack"); await rm(folder, { recursive: true, force: true }); await mkdir(folder, { recursive: true });
    await cp(join(at, "plugin-data", "slack"), folder, { recursive: true, filter: f => !f.endsWith(".lock") }); { const door = join(folder, "door.json"), { by: _signedIn, ...f } = JSON.parse(await readFile(door, "utf8")); await writeFile(door, JSON.stringify(f)); } await cli("plugin", "enable", "slack"); await until("the owner's page", async () => { const v = await setup().catch(() => null); return v?.share.invite && v.relay?.team; }, 90_000);
    const team = press("slack-go-team"), inviting = press("slack-go-team", "slack-invite-open");
    await shot("invite-first", "slack-rows", ["slack-invite"], inviting, true); check("the name this computer knows is only suggested", (await setup()).share.from?.name === "Dana" && !(await setup()).share.from.sure);
    await box("slack-invite-name").fill("Dana E."); await box("slack-copy-link").click(); await wait("the name is in the link", v => v.share.from?.sure && v.share.from.name === "Dana E."); await shot("invite-named", "slack-rows", ["slack-invite"], inviting);
    await allow((await call("slack.say-who")).url, OWNER.user, "Dana Example"); await wait("Slack said who it is", v => v.share.runBy); await shot("invite-confirmed", "slack-rows", ["slack-invite"], inviting);
    const joins = async (computer, user) => { const s = await other(computer); await s.act({ do: "join", line: (await call("slack.invite-link")).link }); await s.act({ do: "invite-press", link: (await s.setup()).join.mark }); await wait("the way", v => v.join?.link, () => s.setup()); await allow((await s.setup()).join.link, user); await wait("a code", v => v.join?.code, () => s.setup()); return s; };
    const first = await joins("Sam's laptop", SAM.user); await wait("asks", v => v.relay.team.asking.length === 1); await shot("invite-asks-todo", "slack-once", ["slack-once"], undefined, true); await shot("invite-asks", "slack-rows", ["slack-asking"], team, true);
    const [who] = (await setup()).relay.team.asking; check("the owner sees the code that the other one sees", who.link.code === (await first.setup()).join.code);
    await act({ do: "approve", device: who.device, user: who.user, code: who.link.code }); await wait("Sam is in", v => v.connected && v.person, () => first.setup()); await wait("and on the list", v => v.relay.team.people.some(p => p.user === SAM.user)); await shot("invite-people", "slack-rows", ["slack-people"], team, true);
    await joins("Sam's old laptop", SAM.user); await wait("asks again", v => v.relay.team.asking.length === 1); check("the owner hears which computer goes", (await setup()).relay.team.asking[0].replaces?.name === "Sam's laptop"); await shot("invite-asks-again", "slack-rows", ["slack-asking"], team);
    await box("slack-refuse").click(); await box("slack-refused").waitFor(); await pages[0].page.screenshot({ path: join(out, "invite-refused-1440-light.png") }); check("after a no the page offers a new link", await box("slack-refused-new").isVisible());
    // A yes that broke off after the key went out: the one who asks is on the owner's own list already.
    await joins("Sam's old laptop", SAM.user); await wait("asks once more", v => v.relay.team.asking.length === 1); await cli("plugin", "disable", "slack");
    { const file = join(folder, "door.json"), f = JSON.parse(await readFile(file, "utf8")), one = f.asks.find(a => a.user); await writeFile(file, JSON.stringify({ ...f, list: [...f.list, { device: one.device, keys: one.keys, name: one.name, user: one.user, person: one.person, at: Date.now(), has: f.key }] })); }
    await cli("plugin", "enable", "slack"); await until("it may have the key", async () => (await setup().catch(() => null))?.relay?.team?.asking[0]?.link?.hasKey, 90_000); await shot("invite-broken", "slack-rows", ["slack-asking"], team);
    await box("slack-refuse").click(); await box("slack-refused").waitFor(); await pages[0].page.screenshot({ path: join(out, "invite-broken-no-1440-light.png") }); check("a no then says to change the key", /Change the key below/.test(await box("slack-refused").innerText()) && !await box("slack-refused-new").isVisible());
    // Sam leaves by themself, and the owner's own list still has them.
    await first.act({ do: "disconnect" }); await wait("not named", v => v.relay?.team?.people.some(p => p.unnamed)); await shot("invite-unnamed", "slack-rows", ["slack-people"], team);
  } finally { for (const s of running) await s.stop().catch(() => undefined); }
}
