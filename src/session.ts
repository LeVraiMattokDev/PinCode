import { mkdir, readFile, readdir, writeFile, rename } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { configDirectory } from "./config.js";
import type { AgentMessage, ResponseEffort } from "./client.js";

export type Session = {
  id: string;
  workspace: string;
  createdAt: string;
  updatedAt: string;
  messages: AgentMessage[];
  assistantId?: string | null;
  assistantName?: string | null;
  effort?: ResponseEffort;
};

const sessionsDirectory = join(configDirectory, "sessions");

function workspaceKey(workspace: string) {
  return createHash("sha256").update(workspace).digest("hex").slice(0, 20);
}

function sessionPath(workspace: string) {
  return join(sessionsDirectory, `${workspaceKey(workspace)}.json`);
}

export async function loadSession(workspace: string): Promise<Session> {
  try {
    const parsed = JSON.parse(await readFile(sessionPath(workspace), "utf8")) as Session;
    if (parsed.workspace === workspace && Array.isArray(parsed.messages)) return parsed;
  } catch {
    // Une première session est créée ci-dessous.
  }
  const now = new Date().toISOString();
  return { id: randomUUID(), workspace, createdAt: now, updatedAt: now, messages: [] };
}

export async function saveSession(session: Session) {
  await mkdir(sessionsDirectory, { recursive: true, mode: 0o700 });
  session.updatedAt = new Date().toISOString();
  const archive = join(sessionsDirectory, workspaceKey(session.workspace));
  await mkdir(archive, { recursive: true, mode: 0o700 });
  const data = `${JSON.stringify(session, null, 2)}\n`;
  for (const target of [join(archive, `${session.id}.json`), sessionPath(session.workspace)]) {
    const temporary = `${target}.${randomUUID()}.tmp`;
    await writeFile(temporary, data, { mode: 0o600 });
    await rename(temporary, target);
  }
}

export async function listSessions(workspace: string): Promise<Session[]> {
  const directory = join(sessionsDirectory, workspaceKey(workspace));
  const files = await readdir(directory).catch(() => [] as string[]);
  const sessions = await Promise.all(files.filter((file) => file.endsWith(".json")).map(async (file) => {
    try {
      const value = JSON.parse(await readFile(join(directory, file), "utf8")) as Session;
      return value.workspace === workspace && Array.isArray(value.messages) ? value : null;
    } catch { return null; }
  }));
  return sessions.filter((value): value is Session => value !== null).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function resumeSession(workspace: string, id: string) {
  const matches = (await listSessions(workspace)).filter((session) => session.id.startsWith(id));
  if (!id || matches.length !== 1) throw new Error("Session introuvable ou identifiant ambigu. Consultez /sessions.");
  const session = matches[0]!;
  await saveSession(session);
  return session;
}

export async function resetSession(workspace: string) {
  const now = new Date().toISOString();
  const session: Session = { id: randomUUID(), workspace, createdAt: now, updatedAt: now, messages: [] };
  await saveSession(session);
  return session;
}
