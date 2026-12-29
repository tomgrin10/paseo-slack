/**
 * Writes server/relay/emoji.ts: Slack's names for emoji, as `emoji-datasource` 16.0.0 has them (MIT, (c) Cal Henderson; the
 * emoji themselves are Unicode's). `node scripts/emoji.mjs <the package's emoji.json>`
 */
import { readFile, writeFile } from "node:fs/promises";

const all = JSON.parse(await readFile(process.argv[2], "utf8"));
const lines = all.map(e => {
  const code = String(e.unified).toLowerCase().split("-").filter(c => c !== "fe0f").join("-"), names = e.short_names.map(String);
  if (!/^[0-9a-f]+(-[0-9a-f]+)*$/.test(code) || !names.every(n => /^[a-z0-9_+'-]+$/.test(n))) throw new Error(`Not an emoji: ${JSON.stringify(e.short_names)}`);
  return `${code} ${names.join(" ")}`;
});
await writeFile(new URL("../server/relay/emoji.ts", import.meta.url), `/** Slack's names for emoji, written by scripts/emoji.mjs out of emoji-datasource 16.0.0 (MIT, (c) Cal Henderson). One in each line: its code points without U+FE0F, then its names. */\nexport const EMOJI = \`${lines.join("\n")}\`;\n`);
