// The README's first picture and its GIF: a drawn phone beside the real chat that shots.mjs --readme took.
//   node scripts/readme-scene.mjs <dir of shots.mjs --readme> [--still]
// Writes <dir>/hero-<theme>.png and <dir>/talk-<theme>.gif. Needs PLAYWRIGHT_CORE, CHROMIUM and ffmpeg.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const STILL = 5, FPS = 15, END = 14.4, out = resolve(process.argv[2]), size = { width: 880, height: 620 };
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_CORE, "package.json"))(process.env.PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--no-sandbox", "--allow-file-access-from-files"] });
const open = async (theme, scale) => { const page = await (await browser.newContext({ viewport: size, deviceScaleFactor: scale })).newPage(); await page.goto(`${pathToFileURL(join(import.meta.dirname, "readme-scene.html"))}?${new URLSearchParams({ theme, out: pathToFileURL(out).href })}`); await page.waitForFunction(() => window.ready); return page; };
try {
  await Promise.all(["light", "dark"].map(async theme => {
    const still = await open(theme, 2); await still.evaluate(t => window.render(t), STILL); await still.screenshot({ path: join(out, `hero-${theme}.png`) });
    if (process.argv.includes("--still")) return;
    const frames = join(out, `frames-${theme}`), page = await open(theme, 1.5); await fs.rm(frames, { recursive: true, force: true }); await fs.mkdir(frames);
    for (let i = 0; i < FPS * END; i++) { await page.evaluate(t => window.render(t), i / FPS); await page.screenshot({ path: join(frames, `${String(i).padStart(4, "0")}.png`) }); }
    execFileSync("ffmpeg", ["-v", "error", "-y", "-framerate", String(FPS), "-i", join(frames, "%04d.png"), "-filter_complex", "split[a][b];[a]palettegen=max_colors=128:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle", join(out, `talk-${theme}.gif`)]);
    await fs.rm(frames, { recursive: true });
  }));
} finally { await browser.close(); }
