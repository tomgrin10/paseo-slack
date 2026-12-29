// The relay as Cloudflare takes it: the same files, one module each, with only the types blanked out. Nothing is bundled,
// so what runs there can be read line by line against this repository.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { stripTypeScriptTypes } from "node:module";

const ROOT = new URL("../", import.meta.url);
export const MAIN = "relay/cloudflare.js";
/** Name and text of every module, the main one first. */
export async function relayModules() {
  const all = new Map();
  const add = async path => {
    if (all.has(path)) return;
    const text = stripTypeScriptTypes(await readFile(new URL(path.replace(/\.js$/, ".ts"), ROOT), "utf8"), { mode: "strip" }), from = [];
    all.set(path, text.replace(/(from ")(\.[^"]+)\.ts(")/g, (_, a, to, b) => { from.push(new URL(`${to}.js`, new URL(path, "file:///")).pathname.slice(1)); return `${a}${to}.js${b}`; }));
    for (const next of from) await add(next);
  };
  await add(MAIN);
  return [...all].map(([name, text]) => ({ name, text }));
}

/**
 * The same as one file of the plugin, server/relay/code.ts: Paseo bundles a plugin, so it can't read its own files later.
 * `node scripts/relay-modules.mjs` writes it; tests/share.test.ts fails while it is old.
 */
export const CODE = new URL("server/relay/code.ts", ROOT);
export async function relayCode() {
  const all = await relayModules(), version = createHash("sha256").update(JSON.stringify(all)).digest("hex").slice(0, 12);
  return `// Made by scripts/relay-modules.mjs from relay/ and shared/relay/. Don't change it here.\nexport const RELAY_VERSION = ${JSON.stringify(version)};\nexport const RELAY_MAIN = ${JSON.stringify(MAIN)};\nexport const RELAY_MODULES: readonly { name: string; text: string }[] = [\n${all.map(m => `  { name: ${JSON.stringify(m.name)}, text: ${JSON.stringify(m.text)} },\n`).join("")}];\n`;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await writeFile(CODE, await relayCode());
