import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { SlackService } from "./server/service.ts";
import { gitFirstName, PaseoLink } from "./server/paseo.ts";
import { agentTools, slackTools } from "./server/tools.ts";
import { editRpc, fileRpc, sendRpc, statusRpc, takeRpc, viewRpc } from "./shared/contract.ts";
import { pictureRpc, POSTED_KIND } from "./shared/chat.ts";
import { RULES } from "./shared/message.ts";
import { actRpc, agentsRpc, claimLinkRpc, pasteRpc, setupRpc, teamLineRpc } from "./shared/setup.ts";

export default function contribute(server: PluginServerContext) {
  const log = (line: string) => console.error(`[slack] ${line}`);
  const paseo = new PaseoLink();
  let api: PluginHandlerContext["paseo"] | null = null;
  const service = new SlackService({ call: paseo.call, agents: paseo.agents, running: () => paseo.running(), keepWarm: paseo.keepWarm, suggestName: gitFirstName, log,
    // Only a plugin's own session may add a row, and only a call of Paseo's brings one. A closed agent isn't woken for it.
    show: async (agent, id, data) => { if (api && (await paseo.agents.get(agent))?.status !== "closed") await api.agents.ref(agent).timeline.append({ type: "plugin", id, kind: POSTED_KIND, version: 1, data }); } });
  const started = service.start().catch(error => log(`start: ${String((error as Error)?.message ?? error)}`));

  // For other plugins (docs/contract.md).
  server.handle(statusRpc, () => service.status());
  server.handle(takeRpc, ({ plugin, label, chat, menu }) => service.take(plugin, { label, chat, menu }));
  server.handle(sendRpc, ({ v: _v, ...input }) => service.send(input));
  server.handle(editRpc, ({ v: _v, ...input }) => service.out.edit(input));
  server.handle(fileRpc, ({ file, max }) => service.files.get(file, max));
  server.handle(viewRpc, input => service.view(input));

  // For Settings.
  server.handle(setupRpc, ({ fresh }) => service.setup(fresh));
  server.handle(pasteRpc, async ({ box, text }) => { const answer = await service.paste(text, box); return { answer, view: await service.setup() }; });
  server.handle(actRpc, async input => { await service.act(input); return service.setup(); });

  server.handle(claimLinkRpc, async () => ({ url: await service.share.claimLink() }));
  server.handle(teamLineRpc, () => ({ line: service.link.lineForTeam() }));

  server.handle(pictureRpc, ({ file }) => service.files.picture(file));
  server.handle(agentsRpc, async () => ({ agents: await service.listAgents() }));

  // The app's Home tab names the agent. Paseo says nothing when one gets another name, so it is looked at after each turn.
  const home = (id: string) => void service.agentChanged(id).catch(error => log(`the Home tab: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  const tools = slackTools(service), chosen = agentTools(service);
  server.addHook("agent.open.before", async ({ request }, context) => {
    api = context.paseo;
    if (request.purpose === "history") return;
    const { tools: may, appendSystemPrompt: told } = request.capabilities, gets = await service.writer(request.agentId).catch(() => null);
    if (gets) home(request.agentId);
    if (gets) await service.agentChat.opened(request.agentId, told).catch(error => log(`opening an agent: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
    return { ...request, tools: [...request.tools, ...may ? tools : [], ...may && gets ? chosen : []], ...(gets && told ? { appendSystemPrompt: [...request.appendSystemPrompt ?? [], RULES] } : {}) };
  });
  // Every agent's turns come by here. It asks Paseo nothing unless a message from Slack is with that agent.
  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, context) => {
    api = context.paseo;
    home(agent.id);
    void service.agentChat.turnEnded(agent.id, turnId, outcome.kind).catch(error => log(`after a turn: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  });

  // An agent that waits for an OK, or is gone: said in Slack, if a message from there is with it.
  const changed = (id: string) => void service.agentChat.changed(id).catch(error => log(`after a change: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
  server.addHook("agent.permission.before", async ({ agent }) => changed(agent.id));
  server.addHook("agent.archive.after", async ({ agent }) => { changed(agent.id); home(agent.id); });

  return async () => {
    // First stop, so a start that waits for the worker before this one gives up.
    await service.stop();
    await started;
    await paseo.close();
  };
}
