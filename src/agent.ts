import { basename } from "node:path";
import type { AgentMessage, PinAiClient } from "./client.js";
import type { PermissionMode } from "./permissions.js";
import type { Session } from "./session.js";
import { saveSession } from "./session.js";
import { executeTool, parseToolRequest, toolDocumentation } from "./tools.js";
import { projectInstructions } from "./workspace.js";

export type AgentHooks = {
  activity: (message: string) => void;
  confirm: (question: string) => Promise<boolean>;
};

type ModelEnvelope =
  | { type: "tool"; tool: string; arguments?: Record<string, unknown> }
  | { type: "final"; message: string };

function extractEnvelope(text: string): ModelEnvelope | null {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    const value = JSON.parse(cleaned) as unknown;
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    if (record.type === "final" && typeof record.message === "string") return { type: "final", message: record.message };
    const tool = parseToolRequest(value);
    return tool ? { ...tool, arguments: tool.arguments } : null;
  } catch {
    return null;
  }
}

function baseInstructions(workspace: string, instructions: string) {
  return `Tu es PinCode, l'agent de programmation de PinAI. Tu travailles dans le projet « ${basename(workspace)} ».

Règles impératives :
- inspecte le code avant de le modifier ; conserve les changements existants ;
- n'accède jamais aux secrets ni aux chemins hors du projet ;
- utilise les outils locaux, puis vérifie les changements ;
- demande une confirmation quand l'outil l'exige ;
- ne prétends jamais avoir exécuté une action qui n'a pas été exécutée ;
- réponds uniquement avec le format JSON décrit ci-dessous.

${toolDocumentation}

Instructions du projet :
${instructions || "Aucune instruction AGENTS.md à la racine."}`;
}

export async function runAgent(
  client: PinAiClient,
  session: Session,
  prompt: string,
  workspace: string,
  mode: PermissionMode,
  hooks: AgentHooks,
  signal?: AbortSignal,
) {
  const instructions = baseInstructions(workspace, await projectInstructions(workspace));
  session.messages.push({ role: "user", content: prompt });
  await saveSession(session);

  for (let turn = 0; turn < 30; turn += 1) {
    hooks.activity(turn === 0 ? "PinCode analyse la demande" : "PinCode poursuit le travail");
    const response = await client.respond(compactHistory(session.messages), instructions, signal, session.assistantId ?? null, session.effort ?? "medium");
    const envelope = extractEnvelope(response.text);
    session.messages.push({ role: "assistant", content: response.text });
    await saveSession(session);

    if (!envelope) return { message: response.text, remainingPercent: response.remainingPercent };
    if (envelope.type === "final") return { message: envelope.message, remainingPercent: response.remainingPercent };

    try {
      const result = await executeTool(
        { type: "tool", tool: envelope.tool, arguments: envelope.arguments ?? {} },
        { workspace, mode, confirm: hooks.confirm, activity: hooks.activity, signal },
      );
      session.messages.push({ role: "user", content: `Résultat de l'outil ${envelope.tool} :\n${String(result).slice(0, 100_000)}` });
    } catch (error) {
      session.messages.push({ role: "user", content: `L'outil ${envelope.tool} a échoué : ${error instanceof Error ? error.message : "Erreur inconnue"}` });
    }
    await saveSession(session);
  }
  throw new Error("PinCode a atteint sa limite d'étapes pour cette demande. Relancez avec une consigne plus ciblée.");
}

function compactHistory(messages: AgentMessage[]) {
  const limit = 80_000;
  let size = 0;
  const kept: AgentMessage[] = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    size += message.content.length;
    if (size > limit && kept.length > 4) break;
    kept.unshift(message);
  }
  return kept;
}
