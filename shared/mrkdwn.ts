/** Slack's formatting as pieces to draw: what stands in a message of a person, not all of markdown. Pure. */
export type Span = { text: string; bold?: true; italic?: true; strike?: true; code?: true; url?: string };
export type Block = { is: "text" | "quote"; spans: Span[]; rtl: boolean } | { is: "item"; mark: string; depth: number; spans: Span[]; rtl: boolean } | { is: "code"; text: string } | { is: "gap" };

export function blocksOf(text: string): Block[] {
  const out: Block[] = [];
  for (const [n, piece] of text.split("```").entries()) {
    if (n % 2 && n < text.split("```").length - 1) { out.push({ is: "code", text: piece.replace(/^\n|\n$/g, "") }); continue; }
    const body = n % 2 ? "```" + piece : piece, lines = (n ? body.replace(/^\n/, "") : body).split("\n");
    if (body.trim() === "") continue;
    for (const [i, l] of lines.entries()) {
      if (!l.trim()) { if (i && i < lines.length - 1) out.push({ is: "gap" }); continue; }
      const quote = /^(?:>|&gt;) ?(.*)$/.exec(l), item = /^(\s*)([•◦▪*-]|\d{1,3}[.)])\s+(.+)$/.exec(l);
      const words = quote ? quote[1]! : item ? item[3]! : l, spans = spansOf(words), rtl = isRtl(words);
      if (item && !quote) out.push({ is: "item", mark: /\d/.test(item[2]!) ? item[2]! : "•", depth: Math.min(3, Math.floor(item[1]!.replace(/\t/g, "    ").length / 4)), spans, rtl });
      else out.push({ is: quote ? "quote" : "text", spans, rtl });
    }
  }
  return out;
}
/** A mark counts at the edge of a word only, as in Slack: snake_case and 2*3*4 stay as they are. */
const EDGE = String.raw`(?<![\p{L}\p{N}])`, END = String.raw`(?![\p{L}\p{N}])`;
const INLINE = new RegExp([
  "`([^`\\n]+)`", String.raw`\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)`, String.raw`(https?:\/\/[^\s<>]*[^\s<>.,;:!?)\]}'"])`,
  String.raw`${EDGE}\*(?=\S)([^*\n]*[^*\s])\*${END}`, String.raw`${EDGE}_(?=\S)([^_\n]*[^_\s])_${END}`, String.raw`${EDGE}~(?=\S)([^~\n]*[^~\s])~${END}`,
].join("|"), "gu");
export function spansOf(text: string, on: Omit<Span, "text"> = {}): Span[] {
  const out: Span[] = [];
  let last = 0;
  const plain = (to: number) => { if (to > last) out.push({ ...on, text: text.slice(last, to) }); };
  for (const m of text.matchAll(INLINE)) {
    plain(m.index);
    last = m.index + m[0].length;
    if (m[1]) out.push({ ...on, code: true, text: m[1] });
    else if (m[2]) out.push(...spansOf(m[2], { ...on, url: m[3]! }));
    else if (m[4]) out.push({ ...on, text: m[4], url: on.url ?? m[4] });
    else if (m[5]) out.push(...spansOf(m[5], { ...on, bold: true }));
    else if (m[6]) out.push(...spansOf(m[6], { ...on, italic: true }));
    else out.push(...spansOf(m[7]!, { ...on, strike: true }));
  }
  plain(text.length);
  return out;
}
/** Which way a line runs: as its first letter does. Links and code don't count. */
export function isRtl(text: string): boolean {
  const m = /[\p{L}]/u.exec(text.replace(/`[^`]*`|https?:\/\/\S+/g, " "));
  return !!m && /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/.test(m[0]);
}
