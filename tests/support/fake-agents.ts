// Paseo's agents as this plugin sees them: what it sends them, and turns a test makes up.
import type { AgentInfo, Agents, Turn } from "../../server/agent-chat.ts";

export class FakeAgents implements Agents {
  readonly all = new Map<string, AgentInfo>();
  readonly sent: { agent: string; text: string; id: string }[] = [];
  /** When each was sent, by its id. */
  readonly times = new Map<string, number>();
  readonly refreshed: string[] = [];
  readonly history = new Map<string, Turn[]>();
  asked = 0;
  /** Paseo can't be asked. */
  down = false;
  /** Its turns can't be read. */
  unreadable = false;
  /** The next sends arrive, but their answer gets lost. */
  lost = 0;
  private n = 0;
  constructor() { for (const [id, title] of [["agent-one", "Site"], ["agent-two", "Shop"]] as const) this.all.set(id, { id, title, status: "idle", archived: false, project: "acme", next: false, asks: [] }); }
  private up(): void { this.asked++; if (this.down) throw new Error("Paseo isn't there"); }
  get = async (id: string) => { this.up(); return this.all.get(id) ?? null; };
  list = async () => { this.up(); return [...this.all.values()]; };
  send = async (agent: string, text: string, id: string) => {
    this.up();
    const was = this.sent.find(s => s.id === id);
    if (was && was.text !== text) throw new Error("agent_request_key_conflict");
    if (!was) { this.sent.push({ agent, text, id }); this.times.set(id, Date.now()); }
    if (this.lost-- > 0) throw new Error("no answer");
  };
  turns = async (id: string) => { this.up(); if (this.unreadable) throw new Error("no timeline"); return structuredClone(this.history.get(id) ?? []); };
  readonly canceled: string[] = [];
  cancel = async (id: string) => { this.up(); this.canceled.push(id); };
  refresh = async (id: string) => { this.up(); this.refreshed.push(id); };
  /** A turn that asked `prompts` and ended with `answer`. Returns its id. */
  turn(agent: string, prompts: (string | null)[], answer: string | null, o: { ended?: boolean; began?: number; more?: boolean } = {}): string {
    const id = `turn-${++this.n}`;
    this.history.set(agent, [...this.history.get(agent) ?? [], { id, began: o.began ?? Date.now(), prompts, answer, ended: o.ended ?? answer !== null, more: o.more ?? false }]);
    return id;
  }
}
