import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { z } from "zod";
import { configDirectory } from "./config.js";
import { withFileLock } from "./file-lock.js";
import { resolveWorkspacePath } from "./workspace.js";

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_JOURNAL_BYTES = 24 * 1024 * 1024;
const versions = new Map<string, Map<string, string>>();
const locks = new Map<string, Promise<unknown>>();
const entrySchema = z.object({ path: z.string(), before: z.string().nullable(), after: z.string(), beforeMode: z.number().int(), undone: z.boolean().default(false) });
const journalSchema = z.object({ workspace: z.string(), taskId: z.string(), entries: z.array(entrySchema).max(256) });
type Journal = z.infer<typeof journalSchema>;
type Entry = Journal["entries"][number];
export type ChangePreview = { path: string; kind: "created" | "modified"; status: "ready" | "conflict" | "undone"; beforeBytes: number; afterBytes: number; diff: string };
export type UndoResult = { restored: string[]; conflicts: string[]; skipped: string[] };
export type WriteContext = { workspace: string; taskId?: string; sessionId?: string; signal?: AbortSignal };

export function fingerprint(content: Buffer | string) { return createHash("sha256").update(content).digest("hex"); }
function scope(context: WriteContext) { return `${resolve(context.workspace)}\0${context.taskId ?? context.sessionId ?? "legacy"}`; }
export function rememberFileRead(context: WriteContext, target: string, version: string) {
  const key = scope(context);
  const reads = versions.get(key) ?? new Map<string, string>();
  if (reads.size >= 1024 && !reads.has(target)) reads.delete(reads.keys().next().value!);
  reads.set(target, version);
  versions.set(key, reads);
  if (versions.size > 128) versions.delete(versions.keys().next().value!);
}
export function assertFileRead(context: WriteContext, target: string, content: Buffer) {
  const known = versions.get(scope(context))?.get(target);
  if (!known) throw new Error("Lis d'abord ce fichier avec read_file avant de le modifier.");
  if (known !== fingerprint(content)) throw new Error("Conflit : ce fichier a été modifié depuis sa lecture. Relis-le avant de réessayer ; aucune modification appliquée.");
}

export async function snapshotFile(target: string): Promise<{ content: Buffer; mode: number } | null> {
  try {
    const metadata = await stat(target);
    if (!metadata.isFile()) throw new Error("La cible doit être un fichier ordinaire.");
    if (metadata.size > MAX_FILE_BYTES) throw new Error("Fichier trop volumineux pour une modification sûre (limite : 8 Mio). Utilise une opération ciblée manuelle.");
    const content = await readFile(target);
    if (content.length > MAX_FILE_BYTES) throw new Error("Le fichier a dépassé la limite de 8 Mio pendant sa lecture.");
    return { content, mode: metadata.mode & 0o777 };
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

function journalPath(workspace: string, taskId: string) { return join(configDirectory, "changes", fingerprint(resolve(workspace)).slice(0, 24), `${fingerprint(taskId)}.json`); }
async function readJournal(workspace: string, taskId: string): Promise<Journal> {
  const file = journalPath(workspace, taskId);
  try {
    if ((await stat(file)).size > MAX_JOURNAL_BYTES) throw new Error("Journal de modifications trop volumineux.");
    const journal = journalSchema.parse(JSON.parse(await readFile(file, "utf8")));
    if (journal.workspace !== resolve(workspace) || journal.taskId !== taskId) throw new Error("Le journal ne correspond pas à cette tâche.");
    return journal;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { workspace: resolve(workspace), taskId, entries: [] }; throw error; }
}

async function saveJournal(journal: Journal) {
  const path = journalPath(journal.workspace, journal.taskId);
  const content = JSON.stringify(journal);
  if (Buffer.byteLength(content) > MAX_JOURNAL_BYTES) throw new Error("Limite du journal de cette tâche atteinte (24 Mio). Aucune nouvelle écriture effectuée.");
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, "wx", 0o600);
    try { await file.writeFile(content); await file.sync(); } finally { await file.close(); }
    await rename(temporary, path);
  } finally { await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; }); }
}

async function withLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const pending = previous.catch(() => undefined).then(action);
  locks.set(key, pending);
  try { return await pending; } finally { if (locks.get(key) === pending) locks.delete(key); }
}

async function atomicReplace(workspace: string, target: string, content: Buffer, expected: string | null, mode: number, signal?: AbortSignal) {
  await resolveWorkspacePath(workspace, target, true);
  await mkdir(dirname(target), { recursive: true });
  await resolveWorkspacePath(workspace, target, true);
  const temporary = join(dirname(target), `.pincode-write-${randomUUID()}.tmp`);
  try {
    const file = await open(temporary, "wx", mode);
    try { await file.writeFile(content); await file.sync(); } finally { await file.close(); }
    signal?.throwIfAborted();
    await resolveWorkspacePath(workspace, target, true);
    const current = await snapshotFile(target);
    if ((current ? fingerprint(current.content) : null) !== expected) throw new Error("Conflit : le fichier a changé pendant l'écriture. Aucune modification appliquée.");
    if (expected === null) {
      // Linking a complete sibling file provides atomic creation without replacing a concurrent file.
      await link(temporary, target);
    } else {
      await rename(temporary, target);
    }
  } finally { await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; }); }
}

export async function writeTrackedFile(context: WriteContext, path: string, content: string, createOnly = false) {
  const target = await resolveWorkspacePath(context.workspace, path, true);
  return withLock(`workspace:${resolve(context.workspace)}`, () => withFileLock(join(dirname(journalPath(context.workspace, "lock")), ".workspace.lock"), () => withLock(`journal:${scope(context)}`, async () => {
    context.signal?.throwIfAborted();
    const current = await snapshotFile(target);
    if (current && createOnly) throw new Error("Ce fichier existe déjà. Lis-le puis utilise edit_file ou overwrite: true.");
    if (current) assertFileRead(context, target, current.content);
    const next = Buffer.from(content, "utf8");
    if (next.length > MAX_FILE_BYTES) throw new Error("Contenu trop volumineux (limite : 8 Mio).");
    const taskId = context.taskId ?? context.sessionId ?? "legacy";
    const journal = await readJournal(context.workspace, taskId);
    const relativePath = relative(context.workspace, target);
    const previous = journal.entries.find((entry) => entry.path === relativePath);
    if (!previous && journal.entries.length >= 256) throw new Error("Limite de 256 fichiers modifiés par tâche atteinte.");
    const entry: Entry = { path: relativePath, before: current?.content.toString("base64") ?? null, after: next.toString("base64"), beforeMode: current?.mode ?? 0o644, undone: false };
    if (previous && !previous.undone) {
      // An external edit between this task's writes must remain the new undo baseline.
      const currentVersion = current ? fingerprint(current.content) : null;
      const beforeVersion = previous.before === null ? null : fingerprint(Buffer.from(previous.before, "base64"));
      if (currentVersion !== fingerprint(Buffer.from(previous.after, "base64")) && currentVersion !== beforeVersion) throw new Error("Conflit avec une modification externe depuis l'écriture précédente. Annule ou démarre une nouvelle tâche avant de modifier ce fichier.");
      entry.before = previous.before;
      entry.beforeMode = previous.beforeMode;
    }
    if (previous) journal.entries[journal.entries.indexOf(previous)] = entry;
    else journal.entries.push(entry);
    // Write-ahead journal also recovers a crash between the rename and the next UI event.
    await saveJournal(journal);
    await atomicReplace(context.workspace, target, next, current ? fingerprint(current.content) : null, current?.mode ?? 0o644, context.signal);
    rememberFileRead(context, target, fingerprint(next));
    return target;
  })));
}

function previewDiff(entry: Entry) {
  const before = entry.before === null ? "" : Buffer.from(entry.before, "base64").toString("utf8");
  const after = Buffer.from(entry.after, "base64").toString("utf8");
  const oldLines = before.split(/\r?\n/);
  const newLines = after.split(/\r?\n/);
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  let oldEnd = oldLines.length, newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) { oldEnd--; newEnd--; }
  const removed = oldLines.slice(start, Math.min(oldEnd, start + 80)).map((line) => `-${line.slice(0, 300)}`);
  const added = newLines.slice(start, Math.min(newEnd, start + 80)).map((line) => `+${line.slice(0, 300)}`);
  return [`--- ${entry.before === null ? "/dev/null" : entry.path}`, `+++ ${entry.path}`, `@@ ligne ${start + 1} @@`, ...removed, ...added, ...(oldEnd - start > 80 || newEnd - start > 80 ? ["[Aperçu tronqué ; contenu complet conservé dans le journal privé.]"] : [])].join("\n").slice(0, 12_000);
}

async function entryStatus(workspace: string, entry: Entry): Promise<ChangePreview["status"]> {
  try {
    const target = await resolveWorkspacePath(workspace, entry.path, true);
    const current = await snapshotFile(target);
    const version = current ? fingerprint(current.content) : null;
    if (entry.undone || version === (entry.before === null ? null : fingerprint(Buffer.from(entry.before, "base64")))) return "undone";
    return version === fingerprint(Buffer.from(entry.after, "base64")) ? "ready" : "conflict";
  } catch { return "conflict"; }
}

export async function previewChanges(workspace: string, taskId: string): Promise<ChangePreview[]> {
  const journal = await readJournal(workspace, taskId);
  return Promise.all(journal.entries.map(async (entry) => ({ path: entry.path, kind: entry.before === null ? "created" as const : "modified" as const, status: await entryStatus(workspace, entry), beforeBytes: entry.before === null ? 0 : Buffer.from(entry.before, "base64").length, afterBytes: Buffer.from(entry.after, "base64").length, diff: previewDiff(entry) })));
}

export async function undoChanges(workspace: string, taskId: string, confirm?: (question: string) => Promise<boolean>): Promise<UndoResult> {
  const preview = await previewChanges(workspace, taskId);
  const eligible = preview.filter((entry) => entry.status === "ready");
  if (eligible.length && confirm && !(await confirm(`Annuler les modifications de cette tâche dans : ${eligible.map((entry) => entry.path).join(", ")} ? Les conflits seront conservés.`))) return { restored: [], conflicts: preview.filter((entry) => entry.status === "conflict").map((entry) => entry.path), skipped: eligible.map((entry) => entry.path) };
  return withLock(`workspace:${resolve(workspace)}`, () => withFileLock(join(dirname(journalPath(workspace, "lock")), ".workspace.lock"), () => withLock(`journal:${resolve(workspace)}\0${taskId}`, async () => {
    const journal = await readJournal(workspace, taskId);
    const result: UndoResult = { restored: [], conflicts: [], skipped: [] };
    for (const entry of journal.entries) {
      const target = await resolveWorkspacePath(workspace, entry.path, true).catch(() => null);
      if (!target) { result.conflicts.push(entry.path); continue; }
      const status = await entryStatus(workspace, entry);
      if (status === "undone") { result.skipped.push(entry.path); continue; }
      if (status === "conflict") { result.conflicts.push(entry.path); continue; }
      try {
        if (entry.before === null) {
          await resolveWorkspacePath(workspace, target, true);
          const current = await snapshotFile(target);
          if (!current || fingerprint(current.content) !== fingerprint(Buffer.from(entry.after, "base64"))) { result.conflicts.push(entry.path); continue; }
          await unlink(target);
        } else await atomicReplace(workspace, target, Buffer.from(entry.before, "base64"), fingerprint(Buffer.from(entry.after, "base64")), entry.beforeMode);
        entry.undone = true;
        await saveJournal(journal);
        versions.get(`${resolve(workspace)}\0${taskId}`)?.delete(target);
        result.restored.push(entry.path);
      } catch { result.conflicts.push(entry.path); }
    }
    return result;
  })));
}
