import { randomUUID } from "node:crypto";
import { link, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";

/** A whole file or none: written beside `path`, synced, then renamed over it. 0600 in a 0700 folder. */
export async function writeFileAtomic(path: string, data: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try { await writeSynced(temporary, data); await rename(temporary, path); }
  catch (error) { await rm(temporary, { force: true }).catch(() => undefined); throw error; }
}

/**
 * Creates `path` with `data`, whole, only if nothing is there. False: somebody was first. The file is linked into place,
 * so whoever reads it never sees half of it. A disk without hard links gets an exclusive create instead.
 */
export async function createFileOnce(path: string, data: string): Promise<boolean> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await writeSynced(temporary, data);
    try { await link(temporary, path); return true; } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return false;
      if (code !== "EPERM" && code !== "ENOTSUP" && code !== "ENOSYS" && code !== "EOPNOTSUPP" && code !== "EMLINK") throw error;
    }
    try { await writeFile(path, data, { flag: "wx", mode: 0o600 }); return true; } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  } finally { await rm(temporary, { force: true }).catch(() => undefined); }
}

async function writeSynced(path: string, data: string): Promise<void> {
  const file = await open(path, "wx", 0o600);
  try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
}

/** The file's text, or null when there is none. Any other failure throws: "couldn't read" is never "nothing there". */
export async function readIfThere(path: string): Promise<string | null> {
  try { return await readFile(path, "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * A kept file's content, or null when there is none. The error of a damaged one names the file and quotes nothing of it:
 * errors end up in the log, and Node's own shows the characters around the mistake.
 */
export async function readJson<T>(path: string): Promise<T | null> {
  const text = await readIfThere(path);
  if (text === null) return null;
  try { return JSON.parse(text) as T; } catch { throw new Error(`${basename(path)} is damaged: it isn't JSON.`); }
}
