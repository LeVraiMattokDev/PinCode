import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, stat, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { configDirectory } from "./config.js";
import { fingerprint } from "./changes.js";

/** Bound memory and preserve both the first diagnostic and the final failure. */
export class BoundedOutput {
  private head = "";
  private tail = "";
  private total = 0;
  constructor(private readonly limit = 48_000) {}
  append(chunk: string) {
    this.total += chunk.length;
    const remaining = Math.max(0, Math.floor(this.limit / 2) - this.head.length);
    this.head += chunk.slice(0, remaining);
    this.tail = `${this.tail}${chunk.slice(remaining)}`.slice(-Math.ceil(this.limit / 2));
  }
  get truncated() { return this.total > this.limit; }
  text() { return this.truncated ? `${this.head}\n[${this.total - this.head.length - this.tail.length} caractères omis ; début et fin conservés]\n${this.tail}` : `${this.head}${this.tail}`; }
}

function logDirectory(workspace: string) { return join(configDirectory, "logs", fingerprint(resolve(workspace)).slice(0, 24)); }

export async function saveCommandLog(workspace: string, content: string) {
  const directory = logDirectory(workspace);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const id = `${Date.now()}-${randomUUID()}`;
  const file = await open(join(directory, `${id}.log`), "wx", 0o600);
  try { await file.writeFile(content); } finally { await file.close(); }
  const existing = (await readdir(directory)).filter((name) => /^\d+-[a-f0-9-]+\.log$/.test(name)).sort().reverse();
  // Only our own validated log filenames are removed; retain at most twenty 1 MiB logs.
  await Promise.all(existing.slice(20).map((name) => unlink(join(directory, name)).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; })));
  return id;
}

export async function readCommandLog(workspace: string, id: string, offset = 0, limit = 16_000) {
  if (!/^\d+-[a-f0-9-]+$/.test(id)) throw new Error("Identifiant de journal invalide.");
  const path = join(logDirectory(workspace), `${id}.log`);
  if ((await stat(path)).size > 5 * 1024 * 1024) throw new Error("Journal invalide : taille excessive.");
  const content = await readFile(path, "utf8");
  const page = content.slice(offset, offset + limit);
  return `${page}\n[Journal ${id}, caractères ${offset}-${offset + page.length}/${content.length}${offset + page.length < content.length ? ` ; suite : offset=${offset + page.length}` : " ; fin"}]`;
}
