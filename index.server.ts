import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { Apps } from "./server/apps.ts";
import { gitFirstName, PaseoLink } from "./server/paseo.ts";
import { agentTools, slackTools } from "./server/tools.ts";
import { editRpc, fileRpc, sendRpc, statusRpc, takeRpc, viewRpc, workingRpc } from "./shared/contract.ts";
import { pictureRpc, POSTED_KIND } from "./shared/chat.ts";
import { RULES } from "./shared/message.ts";
import { actNextRpc, actRpc, agentsRpc, appsRpc, claimLinkRpc, inviteLinkRpc, pasteRpc, sayWhoRpc, setupRpc, teamLineRpc } from "./shared/setup.ts";

/** Who calls, as Paseo says it. One from before 0.23 says nothing, and the types this is built against don't have it yet. */
type Caller = { origin?: { agentId?: string; scheduleId?: string; transport?: string }; account?: { service: boolean; permissions?: readonly string[] } };
/**
 * Whoever has these can take the relay or pose as the team's app. Refused is what Paseo names as an agent, a schedule, another plugin or
 * a service account. A program that runs as the same user looks like the person: that isn't stopped (docs/contract.md, "Who calls").
 */
function person(context: PluginHandlerContext): void {
  const { origin, account } = context as Caller;
  if (origin?.agentId || origin?.scheduleId || origin?.transport === "plugin" || account?.service) throw new Error("Only a person can do this, in Paseo, Settings, Paseo for Slack.");
  if (account && !account.permissions?.includes("daemon.manage")) throw new Error("Only somebody who may manage this Paseo can do this.");
}

export default function contribute(server: PluginServerContext) {
  const log = (line: string) => console.error(`[slack] ${line}`);
  const paseo = new PaseoLink();
  let api: PluginHandlerContext["paseo"] | null = null;
  const apps = new Apps({ call: paseo.call, agents: paseo.agents, running: () => paseo.running(), keepWarm: paseo.keepWarm, suggestName: gitFirstName, log,
    // Only a plugin's own session may add a row, and only a call of Paseo's brings one. A closed agent isn't woken for it.
    show: async (agent, id, data) => { if (api && (await paseo.agents.get(agent))?.status !== "closed") await api.agents.ref(agent).timeline.append({ type: "plugin", id, kind: POSTED_KIND, version: 1, data }); } });
  const started = apps.start().catch(error => log(`start: ${String((error as Error)?.message ?? error)}`));

  // For other plugins (docs/contract.md).
  server.handle(statusRpc, () => apps.current.status());
  server.handle(takeRpc, ({ plugin, label, chat, stop }) => apps.current.take(plugin, { label, chat, ...(stop ? { stop } : {}) }));
  server.handle(sendRpc, ({ v: _v, ...input }) => apps.current.send(input));
  server.handle(editRpc, ({ v: _v, ...input }) => apps.current.out.edit(input));
  server.handle(workingRpc, ({ v: _v, ...input }) => apps.current.works(input));
  server.handle(fileRpc, ({ file, max }) => apps.current.files.get(file, max));
  server.handle(viewRpc, input => apps.current.view(input));

  // For Settings.
  server.handle(setupRpc, ({ fresh }) => apps.view(fresh));
  server.handle(pasteRpc, async ({ box, text }) => { const answer = await apps.current.paste(text, box); return { answer, view: await apps.view() }; });
  server.handle(actRpc, async input => { await apps.current.act(input); return apps.view(); });
  server.handle(actNextRpc, async input => { await apps.actNext(input); return apps.view(); });
  server.handle(appsRpc, async input => { await apps.do(input.do, input); return apps.view(); });

  server.handle(claimLinkRpc, async ({ next }, context) => { person(context); return { url: await (next ? apps.next : apps.current)?.share.claimLink() ?? null }; });
  server.handle(teamLineRpc, (_, context) => { person(context); return { line: apps.current.link.lineForTeam() }; });
  server.handle(inviteLinkRpc, async () => ({ link: await apps.current.inviteLink() }));
  server.handle(sayWhoRpc, async () => ({ url: await apps.current.door.sayWho() }));

  server.handle(pictureRpc, ({ file }) => apps.current.files.picture(file));
  server.handle(agentsRpc, async () => ({ agents: await apps.current.listAgents() }));

  // The app's Home tab names the agent. Paseo says nothing when one gets another name, so it is looked at after each turn.
  const home = (id: string) => void apps.current.agentChanged(id).catch(error => log(`the Home tab: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  const tools = slackTools(apps), chosen = agentTools(() => apps.current);
  server.addHook("agent.open.before", async ({ request }, context) => {
    api = context.paseo;
    if (request.purpose === "history") return;
    const { tools: may, appendSystemPrompt: told } = request.capabilities, gets = await apps.current.writer(request.agentId).catch(() => null);
    if (gets) home(request.agentId);
    if (gets) await apps.current.agentChat.opened(request.agentId, told).catch(error => log(`opening an agent: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
    return { ...request, tools: [...request.tools, ...may ? tools : [], ...may && gets ? chosen : []], ...(gets && told ? { appendSystemPrompt: [...request.appendSystemPrompt ?? [], RULES] } : {}) };
  });
  // Every agent's turns come by here. It asks Paseo nothing unless a message from Slack is with that agent.
  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, context) => {
    api = context.paseo;
    home(agent.id);
    void apps.current.agentChat.turnEnded(agent.id, turnId, outcome.kind).catch(error => log(`after a turn: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  });

  // An agent that waits for an OK, or is gone: said in Slack, if a message from there is with it.
  const changed = (id: string) => void apps.current.agentChat.changed(id).catch(error => log(`after a change: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  server.addHook("agent.permission.before", async ({ agent }) => changed(agent.id));
  server.addHook("agent.archive.after", async ({ agent }) => { changed(agent.id); home(agent.id); });

  return async () => {
    // First stop, so a start that waits for the worker before this one gives up.
    await apps.stop();
    await started;
    await paseo.close();
  };
}
