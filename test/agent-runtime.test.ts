import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgent } from "../src/agent.js";
import type { PinAiClient, PinCodeTelemetry } from "../src/client.js";
import type { Session } from "../src/session.js";

function session(workspace: string): Session { return { id: randomUUID(), workspace, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: [], assistantId: "allowed" }; }
const hooks = { activity: () => undefined, confirm: async () => false };
function client(answer: () => object, events: PinCodeTelemetry[] = []) {
  return { models: async () => [{ id: "allowed" }], telemetry: async (e: PinCodeTelemetry) => { events.push(e); return true; }, respondStreaming: async () => ({ text: JSON.stringify(answer()), remainingPercent: 50 }) } as unknown as PinAiClient;
}
test("la vraie boucle agent stoppe les lectures identiques sans progrès", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-agent-test-"));
  try {
    const events: PinCodeTelemetry[] = [];
    const state = session(directory);
    const result = await runAgent(client(() => ({ type: "tool", tool: "list_files", arguments: { path: "." } }), events), state, "Inspecte ce projet", directory, "read-only", hooks, undefined, { save: false });
    assert.equal(result.status, "blocked");
    assert.equal(events.at(-1)?.event, "task.blocked");
    assert.equal(state.activeTask?.objective, "Inspecte ce projet");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test("l'agent ne transforme pas un plan inachevé en succès", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-agent-test-"));
  try {
    let calls = 0;
    const result = await runAgent(client(() => ++calls === 1 ? { type: "tool", tool: "update_plan", arguments: { decisions: ["conserver API"], remaining: ["tester le build"] } } : { type: "final", message: "Fini" }), session(directory), "Corrige le projet", directory, "workspace", hooks, undefined, { save: false });
    assert.equal(result.status, "warning");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test("l'agent refuse un modèle supprimé avant toute génération", async () => {
  const state = session(process.cwd()); state.assistantId = "deleted";
  await assert.rejects(() => runAgent(client(() => { throw new Error("ne doit pas générer"); }), state, "test", process.cwd(), "read-only", hooks, undefined, { save: false }), /plus disponible/);
});
