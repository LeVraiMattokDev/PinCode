import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { runAgent } from "../src/agent.js";
import type { AgentMessage, PinAiClient } from "../src/client.js";
import type { Session } from "../src/session.js";

const execute = promisify(execFile);
const model = { id: "review-model", name: "Review", description: null, isDefault: false };
function unfinished(workspace: string): Session {
  return { id: randomUUID(), workspace, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), assistantId: model.id, messages: [], activeTask: { id: randomUUID(), objective: "Corriger les tests de connexion", startedAt: new Date().toISOString(), decisions: ["Garder le formulaire de connexion"], remaining: ["Corriger et relancer les tests"], changedFiles: ["src/login.ts"], checks: ["ÉCHEC : npm test (sortie 1)"] } };
}
function finalClient(capture?: (messages: AgentMessage[]) => void): PinAiClient {
  return {
    models: async () => [model], telemetry: async () => true,
    respondStreaming: async (messages: AgentMessage[]) => { capture?.(messages); return { text: JSON.stringify({ type: "final", message: "Terminé", status: "completed" }), remainingPercent: 80 }; },
  } as unknown as PinAiClient;
}

test("reprendre une tâche ne fait pas disparaître ses fichiers et vérifications échouées", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "pincode-review-resume-"));
  try {
    const session = unfinished(workspace);
    const result = await runAgent(finalClient(), session, "Continue", workspace, "read-only", { activity: () => undefined, confirm: async () => false }, undefined, { save: false, maxSteps: 1 });
    assert.equal(result.status, "warning");
    assert.deepEqual(session.activeTask?.changedFiles, ["src/login.ts"]);
    assert.ok(session.activeTask?.checks.some((check) => check.startsWith("ÉCHEC")));
    assert.deepEqual(session.activeTask?.remaining, ["Corriger et relancer les tests"]);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("une nouvelle demande n'hérite pas des décisions de l'ancienne tâche bloquée", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "pincode-review-objective-"));
  try {
    const session = unfinished(workspace);
    let history: AgentMessage[] = [];
    await runAgent(finalClient((messages) => { history = messages; }), session, "Explique ce nouveau module indépendant", workspace, "read-only", { activity: () => undefined, confirm: async () => false }, undefined, { save: false, maxSteps: 1 });
    assert.doesNotMatch(history[0]?.content ?? "", /Garder le formulaire de connexion/);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("une annulation préalable observe aussi le rejet de l'opération sous-jacente", async () => {
  const moduleUrl = new URL("../src/deadline.ts", import.meta.url).href;
  const script = `import assert from 'node:assert/strict'; import { withAbort } from ${JSON.stringify(moduleUrl)}; const errors=[]; process.on('unhandledRejection', error=>errors.push(error)); await assert.rejects(withAbort(Promise.reject(new Error('inner failure')), AbortSignal.abort(new Error('cancelled'))), /cancelled/); await new Promise(resolve=>setTimeout(resolve,25)); assert.equal(errors.length,0,'underlying rejection must be observed');`;
  await execute(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], { windowsHide: true, timeout: 10_000 });
});
