import type { PluginServerContext } from "@getpaseo/plugin/server";
import { SlackService } from "./server/service.ts";
import { gitFirstName, PaseoLink } from "./server/paseo.ts";
import { slackTools } from "./server/tools.ts";
import { editRpc, fileRpc, sendRpc, statusRpc, takeRpc, viewRpc } from "./shared/contract.ts";
import { actRpc, pasteRpc, setupRpc } from "./shared/setup.ts";

export default function contribute(server: PluginServerContext) {
  const log = (line: string) => console.error(`[slack] ${line}`);
  const paseo = new PaseoLink();
  const service = new SlackService({ call: paseo.call, running: () => paseo.running(), keepWarm: paseo.keepWarm, suggestName: gitFirstName, log });
  const started = service.start().catch(error => log(`start: ${String((error as Error)?.message ?? error)}`));

  // For other plugins (docs/contract.md).
  server.handle(statusRpc, () => service.status());
  server.handle(takeRpc, ({ plugin, label, chat, menu }) => service.take(plugin, { label, chat, menu }));
  server.handle(sendRpc, ({ v: _v, ...input }) => service.out.send(input));
  server.handle(editRpc, ({ v: _v, ...input }) => service.out.edit(input));
  server.handle(fileRpc, ({ file, max }) => service.files.get(file, max));
  server.handle(viewRpc, input => service.view(input));

  // For Settings.
  server.handle(setupRpc, ({ fresh }) => service.setup(fresh));
  server.handle(pasteRpc, async ({ box, text }) => { const answer = await service.paste(text, box); return { answer, view: await service.setup() }; });
  server.handle(actRpc, async input => { await service.act(input); return service.setup(); });

  const tools = slackTools(service);
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose === "history" || !request.capabilities.tools || !await service.line.connected()) return;
    return { ...request, tools: [...request.tools, ...tools] };
  });

  return async () => {
    // First stop, so a start that waits for the worker before this one gives up.
    await service.stop();
    await started;
    await paseo.close();
  };
}
