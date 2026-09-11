import { mkdir, readFile, writeFile } from "node:fs/promises";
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
  await writeFile(sessionPath(session.workspace), `${JSON.stringify({ ...session, updatedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
}

export async function resetSession(workspace: string) {
  const now = new Date().toISOString();
  const session: Session = { id: randomUUID(), workspace, createdAt: now, updatedAt: now, messages: [] };
  await saveSession(session);
  return session;
}
