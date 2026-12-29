// The relay as Cloudflare takes it: the same files, one module each, with only the types blanked out. Nothing is bundled,
// so what runs there can be read line by line against this repository.
import { readFile } from "node:fs/promises";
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
