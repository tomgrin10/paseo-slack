import { sha256 } from "../../shared/relay/protocol.ts";
import type { ChatDelivery, FileSource } from "../../shared/contract.ts";
import { SlackError, type SlackApi } from "../slack-api.ts";
import type { RelayLink } from "./link.ts";

/** The few things this plugin asks Slack, asked of the relay. It never names a chat: the relay knows whose computer this is. */
export function relayApi(link: RelayLink): SlackApi {
  const no = async (): Promise<never> => { throw new SlackError(200, "not_through_a_relay"); };
  return {
    postMessage: async ({ key, text, mrkdwn, thread_ts, blocks }) => {
      if (!key) return no();
      const r = await link.post({ key: await sha256(key), text, ...(mrkdwn === false ? { mrkdwn } : {}), ...(thread_ts ? { thread: thread_ts } : {}), ...(blocks ? { blocks } : {}) });
      return { channel: r.dm, ts: r.ts };
    },
    update: async ({ ts, text, blocks }) => { const r = await link.update({ ts, text, ...(blocks ? { blocks } : {}) }); return { channel: r.dm, ts: r.ts }; },
    authTest: no, connectionsOpen: no, history: no, replies: no,
    openView: async ({ trigger_id, view }) => link.openView(trigger_id, view), updateView: async ({ view_id, view, hash }) => link.updateView(view_id, view, hash), permalink: async () => null, publishHome: async ({ view }) => link.home(view), working: async ({ thread_ts, status }) => link.working(thread_ts, status),
  };
}

/** Slack signed the words, but of a file only its name: said with every file. A smaller copy has no id to ask for. */
export function throughRelay(d: ChatDelivery, late: boolean): ChatDelivery {
  if (d.kind === "press") return d;
  const whole = (all: FileSource[]) => all.filter(s => !s.smaller);
  return { ...d, ...(late ? { late: true as const } : {}), pictures: d.pictures.map(p => ({ ...p, sources: whole(p.sources), unchecked: true as const })), clip: d.clip && { ...d.clip, unchecked: true } };
}
