import { createSocket } from "node:dgram";
import type { AddressInfo } from "node:net";

/** A name server on this computer. `own`: it says that what it says is its own word, as the servers of a zone do. A resolver remembers a no. */
export async function nameServer(names: Set<string>, how: { own?: boolean; code?: number; mute?: number; wrongId?: boolean } = {}) {
  const s = createSocket("udp4"), asked: { name: string; forOthers: boolean }[] = [];
  s.on("message", (q, from) => {
    let at = 12; const labels: string[] = []; while (q[at]) { labels.push(q.subarray(at + 1, at + 1 + q[at]!).toString("ascii")); at += 1 + q[at]!; }
    const name = labels.join("."); asked.push({ name, forOthers: !!(q[2]! & 1) }); if (how.mute && how.mute-- > 0) return;
    const has = names.has(name), head = Buffer.from(q.subarray(0, 12)); head[2] = 0x80 | (how.own === false ? 0 : 0x04); head[3] = how.code ?? (has ? 0 : 3); head.writeUInt16BE(has ? 1 : 0, 6);
    if (how.wrongId) head.writeUInt16BE(head.readUInt16BE(0) ^ 1, 0);
    s.send(Buffer.concat([head, q.subarray(12), ...(has ? [Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 127, 0, 0, 1])] : [])]), from.port, from.address);
  });
  await new Promise<void>(r => s.bind(0, "127.0.0.1", r));
  return { address: "127.0.0.1", port: (s.address() as AddressInfo).port, asked, end: () => new Promise<void>(r => s.close(() => r())) };
}
