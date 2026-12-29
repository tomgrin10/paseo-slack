import { tsOfLink, type Seen, type SeenPicture } from "./message.ts";

/**
 * A message from Slack as Follow-up writes it for its Assistant, read for the same card. Follow-up writes that text
 * itself, also while this plugin has the app. The form is in docs/contract.md; `tests/follow-up-text.json` is in both
 * repositories, and each tests its side with it.
 *
 * Follow-up says in lines of its own how many lines the person's words take, and a forwarded message's. So where words
 * end is counted, never guessed, and words that look like one of those lines stay words. Any text that doesn't fit to its
 * last line is not read at all: it stays the plain text it is. That is also what an older Follow-up's text does.
 */
const HEAD = /^Slack, from .* \((?:a message|a voice note|\d+ messages(?:, (?:1 voice note|\d+ voice notes))?)\):$/;
const THREAD = "[thread] ", FORWARD = "fwd> ", IMAGE = "[image] ", MISSING = "[undelivered] ", END = "Answer on Slack with slack_send ";
const MESSAGE = /^Message (\d{1,12}\.\d{6}), (?:voice (\d+:\d\d), )?(?:no words|(\d{1,6}) lines?)(?:, (https:\/\/[\w.-]+\/archives\/\S+))?$/;
const FORWARDED = /^Forwarded message(.*?)(?:, (\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC)?, (?:no words|(\d{1,6}) lines?)(?:, (\d{1,3}) images?)?\. Someone else's words: /;
const PLACE = /^(?: from (.+?))?(?: in (#\S+|an? [a-z ]+))?$/;

/** `images`: the ids of the pictures that came with the prompt, in the order the text names them. */
export function readFollowUp(text: string, images: readonly string[] = []): Seen[] | null {
  if (!text.startsWith("Slack, from ")) return null;
  const lines = text.trimEnd().split("\n"), out: Seen[] = [], drawn: SeenPicture[] = [];
  if (!HEAD.test(lines[0]!)) return null;
  let at = 1, m: Seen | null = null, ended = false, without = false;
  /** The lines from here that start with `mark`, without it. */
  const block = (mark: string): string[] => { const from = at; while (lines[at]?.startsWith(mark)) at++; return lines.slice(from, at).map(l => l.slice(mark.length)); };
  const picture = (name: string): SeenPicture => { const p: SeenPicture = { name, file: null, why: null }; drawn.push(p); return p; };
  while (at < lines.length) {
    if (lines[at++] !== "") return null;
    const line = lines[at] ?? "";
    if (line.startsWith(THREAD)) {
      const said = MESSAGE.exec(block(THREAD).at(-1)!);
      // Follow-up's word about the whole prompt ("sends this again") stands before the first message.
      if (!said) { if (m || !lines[at + 1]?.startsWith(THREAD)) return null; continue; }
      const [, ts, voice, count, link] = said, last = out.at(-1);
      if (last?.ts === ts) m = last;
      else out.push(m = { words: "", link: link && tsOfLink(link) === ts ? link : null, ts: ts!, forwards: [], pictures: [], clip: null, missing: null, question: null, late: false });
      if (!count) continue;
      if (lines[at++] !== "" || at + Number(count) > lines.length) return null;
      const words = lines.slice(at, at += Number(count)).join("\n");
      if (voice) m.clip = { length: voice, theirs: false, said: words.startsWith(`[voice ${voice}] `) ? words.slice(voice.length + 9) : words, why: null };
      else m.words = m.words ? `${m.words}\n\n${words}` : words;
    } else if (line.startsWith(END) && m && !ended) { ended = true; at++; }
    else if (line.startsWith(MISSING) && m) { m.missing = [m.missing, ...block(MISSING)].filter(Boolean).join(", "); without ||= ended; }
    else if (!m || ended) return null;
    else if (line.startsWith(IMAGE)) m.pictures.push(...block(IMAGE).map(picture));
    else if (line.startsWith(FORWARD)) {
      const [first = "", ...rest] = block(FORWARD), f = FORWARDED.exec(first);
      if (!f) return null;
      const [, whose = "", day, time, count = 0, pictures = 0] = f, from = PLACE.exec(whose), cut = /^\[cut here: (\d+) more characters\]$/.exec(rest[Number(count) + Number(pictures)] ?? "")?.[1];
      const names = rest.slice(Number(count), Number(count) + Number(pictures));
      if (rest.length !== Number(count) + Number(pictures) + (cut ? 1 : 0) || !names.every(l => l.startsWith(IMAGE))) return null;
      const next = { by: from ? from[1] ?? null : whose.replace(/^ from /, ""), where: from?.[2] ?? null, at: day ? `${day}T${time}:00.000Z` : null, link: null, text: rest.slice(0, Number(count)).join("\n"), cut: Number(cut ?? 0), pictures: names.map(l => picture(l.slice(IMAGE.length))) };
      // More pictures than one part of the prompt takes go on under the same forward's name.
      const before = count ? undefined : m.forwards.find(o => o.by === next.by && o.where === next.where && o.at === next.at);
      if (before) before.pictures.push(...next.pictures); else m.forwards.push(next);
    } else return null;
  }
  if (!ended || !out.length) return null;
  // Said after the end: the agent takes no pictures, so none came along. Else each has to be there, or the plain message
  // stays, where Paseo shows them (before 0.23 a plugin isn't told of them).
  if (!without && images.length !== drawn.length) return null;
  if (!without) for (const [n, p] of drawn.entries()) p.file = images[n]!;
  return out;
}
