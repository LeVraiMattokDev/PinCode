import { mkdir, readFile, readdir, writeFile, rename, unlink, copyFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { configDirectory } from "./config.js";
import type { AgentMessage, ResponseEffort } from "./client.js";
import { withFileLock } from "./file-lock.js";

export type TaskState = {
  id: string; objective: string; startedAt: string; kind?: "plan" | "work";
  decisions: string[]; remaining: string[]; changedFiles: string[]; checks: string[];
};

export type TaskReport = { task: TaskState; status: "completed" | "warning" | "blocked" | "cancelled" | "failed"; message: string; finishedAt: string };

export type Session = {
  id: string;
  workspace: string;
  createdAt: string;
  updatedAt: string;
  messages: AgentMessage[];
  assistantId?: string | null;
  assistantName?: string | null;
  effort?: ResponseEffort;
  revision?: number;
  title?: string;
  draft?: string;
  promptHistory?: string[];
  activeTask?: TaskState;
  lastTask?: TaskReport;
  savedPlan?: TaskReport;
  lastTaskId?: string;
  opencodeSessionId?: string;
};

export class SessionConflictError extends Error {
  constructor(public readonly sessionId: string) {
    super("Cette session a été modifiée dans une autre fenêtre. Vos changements n'ont pas écrasé sa version. Reprenez la session ou conservez votre travail dans une nouvelle session.");
    this.name = "SessionConflictError";
  }
}

function workspaceKey(workspace: string) {
  // Keep existing hashes so sessions from earlier versions remain available.
  return createHash("sha256").update(workspace).digest("hex").slice(0, 20);
}

function newSession(workspace: string): Session {
  const now = new Date().toISOString();
  return { id: randomUUID(), workspace, createdAt: now, updatedAt: now, messages: [], revision: 0 };
}

function validTask(value: unknown): value is TaskState {
  if (!value || typeof value !== "object") return false;
  const task = value as TaskState;
  return typeof task.id === "string" && /^[a-zA-Z0-9_-]+$/.test(task.id)
    && typeof task.objective === "string" && typeof task.startedAt === "string"
    && (task.kind === undefined || task.kind === "plan" || task.kind === "work")
    && [task.decisions, task.remaining, task.changedFiles, task.checks].every((items) => Array.isArray(items) && items.every((item) => typeof item === "string"));
}

function validReport(value: unknown): value is TaskReport {
  if (!value || typeof value !== "object") return false;
  const report = value as TaskReport;
  return validTask(report.task) && ["completed", "warning", "blocked", "cancelled", "failed"].includes(report.status)
    && typeof report.message === "string" && typeof report.finishedAt === "string";
}

function validateSession(value: unknown, workspace: string): value is Session {
  if (!value || typeof value !== "object") return false;
  const parsed = value as Session;
  return parsed.workspace === workspace && typeof parsed.id === "string" && /^[a-zA-Z0-9_-]+$/.test(parsed.id)
    && typeof parsed.createdAt === "string" && typeof parsed.updatedAt === "string"
    && (parsed.revision === undefined || (Number.isSafeInteger(parsed.revision) && parsed.revision >= 0))
    && (parsed.activeTask === undefined || validTask(parsed.activeTask))
    && (parsed.lastTask === undefined || validReport(parsed.lastTask))
    && (parsed.savedPlan === undefined || validReport(parsed.savedPlan) && parsed.savedPlan.task.kind === "plan" && parsed.savedPlan.status === "completed")
    && Array.isArray(parsed.messages) && parsed.messages.every((message) => message
      && ["user", "assistant"].includes(message.role) && typeof message.content === "string");
}

async function readSession(path: string, workspace: string): Promise<Session | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!validateSession(parsed, workspace)) throw new Error(`Session invalide : ${path}. Le fichier a été conservé.`);
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function atomicWrite(path: string, value: Session) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(() => undefined); }
}

export function sessionTitle(session: Session) {
  return session.title || session.messages.find((message) => message.role === "user")?.content.replace(/\s+/g, " ").slice(0, 80) || "Nouvelle session";
}

/** Separate stores also make storage tests independent of the user's sessions. */
export function createSessionStore(directory: string) {
  const paths = (workspace: string) => ({
    active: join(directory, `${workspaceKey(workspace)}.json`),
    archive: join(directory, workspaceKey(workspace)),
    lock: join(directory, `${workspaceKey(workspace)}.lock`),
  });
  const pending = new Map<string, Promise<void>>();

  async function loadSession(workspace: string): Promise<Session> {
    const location = paths(workspace);
    const active = await readSession(location.active, workspace);
    if (!active) return newSession(workspace);
    // The archive is authoritative if an interruption occurred between the two renames.
    return await readSession(join(location.archive, `${active.id}.json`), workspace) ?? active;
  }

  async function saveSession(session: Session): Promise<void> {
    if (!validateSession(session, session.workspace)) throw new Error("Impossible d'enregistrer une session invalide.");
    const location = paths(session.workspace);
    const queueKey = resolve(location.lock);
    const previous = pending.get(queueKey) ?? Promise.resolve();
    const operation = previous.catch(() => undefined).then(() => withFileLock(location.lock, async () => {
      await mkdir(location.archive, { recursive: true, mode: 0o700 });
      const target = join(location.archive, `${session.id}.json`);
      const archived = await readSession(target, session.workspace);
      let active: Session | null = null;
      if (!archived) {
        try { active = await readSession(location.active, session.workspace); }
        catch (error) {
          if ((session.revision ?? 0) !== 0) throw error;
          // /new remains usable after damaged JSON, without destroying the recoverable original.
          await copyFile(location.active, `${location.active}.unreadable.${randomUUID()}`);
        }
      }
      const current = archived ?? (active?.id === session.id ? active : null);
      if ((current && (current.revision ?? 0) !== (session.revision ?? 0))
        || (!current && (session.revision ?? 0) > 0)) throw new SessionConflictError(session.id);
      const next = { ...session, revision: (session.revision ?? 0) + 1, updatedAt: new Date().toISOString() };
      await atomicWrite(target, next);
      session.revision = next.revision;
      session.updatedAt = next.updatedAt;
      await atomicWrite(location.active, next);
    }));
    pending.set(queueKey, operation);
    try { await operation; }
    finally { if (pending.get(queueKey) === operation) pending.delete(queueKey); }
  }

  async function listSessions(workspace: string, query = ""): Promise<Session[]> {
    const location = paths(workspace);
    const files = await readdir(location.archive).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [] as string[];
      throw error;
    });
    const sessions = await Promise.all(files.filter((file) => file.endsWith(".json")).map(async (file) => {
      try { return await readSession(join(location.archive, file), workspace); }
      catch { return null; } // One damaged archive must not hide every healthy session.
    }));
    const active = await readSession(location.active, workspace).catch(() => null);
    if (active && !sessions.some((session) => session?.id === active.id)) sessions.push(active);
    const wanted = query.trim().toLocaleLowerCase("fr");
    return sessions.filter((session): session is Session => session !== null)
      .filter((session) => !wanted || [session.id, sessionTitle(session), ...session.messages.map((message) => message.content)].some((text) => text.toLocaleLowerCase("fr").includes(wanted)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async function resumeSession(workspace: string, id: string) {
    const matches = (await listSessions(workspace)).filter((session) => session.id.startsWith(id));
    if (!id || matches.length !== 1) throw new Error("Session introuvable ou identifiant ambigu. Consultez /sessions.");
    const session = matches[0]!;
    await saveSession(session);
    return session;
  }

  async function resetSession(workspace: string) {
    const session = newSession(workspace);
    await saveSession(session);
    return session;
  }

  async function forkSession(session: Session) {
    const fork = { ...structuredClone(session), ...newSession(session.workspace), messages: structuredClone(session.messages), title: `${sessionTitle(session)} (copie)` };
    await saveSession(fork);
    return fork;
  }

  return { loadSession, saveSession, listSessions, resumeSession, resetSession, forkSession };
}

const store = createSessionStore(join(configDirectory, "sessions"));
export const { loadSession, saveSession, listSessions, resumeSession, resetSession, forkSession } = store;
