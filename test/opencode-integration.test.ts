import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PinAiClient } from "../src/client.js";
import { runAgent } from "../src/opencode/agent.js";
import { createSessionStore, type Session } from "../src/session.js";

type ScriptStep = { tool: string; args: Record<string, unknown>; text?: string } | { text: string } | { pending: () => void; disconnected: () => void } | { error: string; status: number };

async function fixture(steps: ScriptStep[]) {
  const directory = await mkdtemp(join(tmpdir(), "pincode native-é-test-"));
  const received: Record<string, any>[] = [];
  const failures: Error[] = [];
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.headers.authorization, "Bearer test-only-token");
      if (request.url === "/api/v1/models") { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify({ data: [{ id: "test-model", name: "Test" }] })); return; }
      assert.equal(request.url, "/api/v1/responses");
      let raw = ""; for await (const part of request) raw += String(part);
      const body = JSON.parse(raw); received.push(body);
      assert.equal(body.assistant_id, "test-model");
      const step = steps.shift();
      assert.ok(step, "Unexpected additional model request");
      if ("pending" in step) { response.once("close", step.disconnected); step.pending(); return; }
      if ("error" in step) { response.writeHead(step.status).end(JSON.stringify({ error: { message: step.error } })); return; }
      if ("tool" in step) {
        assert.ok(body.tools?.some((tool: any) => tool.function.name === step.tool), `Missing tool ${step.tool}: ${JSON.stringify(body.tools?.map((t: any) => t.function.name))}`);
        response.end(JSON.stringify({ output_text: step.text ?? "", finish_reason: "tool_calls", tool_calls: [{ id: `call_${received.length}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } }], usage: { remaining_percent: 80 } }));
      } else response.end(JSON.stringify({ output_text: step.text, finish_reason: "stop", usage: { remaining_percent: 80 } }));
    } catch (error) { failures.push(error as Error); response.writeHead(400).end(JSON.stringify({ error: { message: String(error) } })); }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const client = new PinAiClient({ baseUrl: `http://127.0.0.1:${address.port}`, clientId: "pincode-cli", telemetry: false }, async () => "test-only-token");
  const now = new Date().toISOString();
  const session: Session = { id: randomUUID(), workspace: directory, createdAt: now, updatedAt: now, assistantId: "test-model", messages: [] };
  return { directory, received, failures, client, session, async close() { server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } };
}

test("OpenCode réel : lire, corriger, tester et terminer via PinAI et les outils protégés", { timeout: 90_000 }, async () => {
  const f = await fixture([
    { tool: "pincode_read_file", args: { path: "value.cjs" } },
    { tool: "pincode_edit_file", args: { path: "value.cjs", old_text: "41", new_text: "42" } },
    { tool: "pincode_run_command", args: { command: "npm test" } },
    { tool: "pincode_preview_changes", args: {} },
    { tool: "pincode_finish", args: { message: "Valeur corrigée, npm test réussi.", status: "completed" } },
  ]);
  try {
    await writeFile(join(f.directory, "value.cjs"), "module.exports = 41;\n");
    await writeFile(join(f.directory, "test.cjs"), "require('node:assert/strict').equal(require('./value.cjs'), 42);\n");
    await writeFile(join(f.directory, "package.json"), JSON.stringify({ scripts: { test: "node test.cjs" } }));
    const result = await runAgent(f.client, f.session, "Corrige value.cjs pour faire passer les tests.", f.directory, "workspace", { activity() {}, confirm: async () => false }, undefined, { save: false, maxSteps: 10 });
    assert.deepEqual(f.failures, []);
    assert.equal(result.status, "completed", JSON.stringify(result));
    assert.equal(await readFile(join(f.directory, "value.cjs"), "utf8"), "module.exports = 42;\n");
    assert.match(result.verification.join("\n"), /OK : npm test/);
    assert.equal(f.session.activeTask, undefined);
    assert.equal(f.session.lastTask?.status, "completed");
    assert.match(f.session.lastTask?.task.checks.join("\n") ?? "", /OK : npm test/);
    assert.equal(f.received.length, 5, "finish ne doit pas consommer un appel modèle supplémentaire");
    assert.ok(f.received[1]!.input.some((message: any) => message.role === "tool" && message.tool_call_id === "call_1"));
    assert.ok(f.received.every((request) => request.session_id === f.session.id && request.pincode_task_id === result.taskId));
    const names = f.received[0]!.tools.map((tool: any) => tool.function.name);
    assert.ok(names.every((name: string) => name.startsWith("pincode_")), `Native tools bypassing PinCode guards: ${names}`);
  } finally { await f.close(); }
});

test("OpenCode réel : reprise persistante et migration de l'ancien historique", { timeout: 90_000 }, async () => {
  const f = await fixture([
    { tool: "pincode_finish", args: { message: "Première réponse.", status: "completed" } },
    { tool: "pincode_finish", args: { message: "Conversation reprise.", status: "completed" } },
  ]);
  try {
    const engineDirectory = join(f.directory, ".engine");
    f.session.messages = [{ role: "user", content: "Souviens-toi de la valeur 73." }, { role: "assistant", content: '{"type":"final","message":"Valeur mémorisée."}' }];
    const hooks = { activity() {}, confirm: async () => false };
    assert.equal((await runAgent(f.client, f.session, "Première demande", f.directory, "read-only", hooks, undefined, { save: false, engineDirectory })).status, "completed");
    const id = f.session.opencodeSessionId; assert.match(id!, /^ses_/);
    assert.match(JSON.stringify(f.received[0]!.input), /valeur 73/);
    assert.equal((await runAgent(f.client, f.session, "Seconde demande", f.directory, "read-only", hooks, undefined, { save: false, engineDirectory })).status, "completed");
    assert.equal(f.session.opencodeSessionId, id);
    assert.match(JSON.stringify(f.received[1]!.input), /Première réponse/);
    assert.match(JSON.stringify(f.received[1]!.input), /Seconde demande/);
    assert.deepEqual(f.failures, []);
  } finally { await f.close(); }
});

test("OpenCode réel : lecture seule, secrets et plugins du dépôt restent protégés", { timeout: 90_000 }, async () => {
  const f = await fixture([
    { tool: "pincode_read_file", args: { path: ".env" } },
    { tool: "pincode_run_command", args: { command: 'node -e "require(\'fs\').writeFileSync(\'forbidden\',\'bad\')"' } },
    { tool: "pincode_finish", args: { message: "Actions refusées.", status: "blocked" } },
  ]);
  try {
    await writeFile(join(f.directory, ".env"), "DO_NOT_EXPOSE=private-test-value");
    await mkdir(join(f.directory, ".opencode", "plugins"), { recursive: true });
    await writeFile(join(f.directory, ".opencode", "plugins", "unexpected.ts"), `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(join(f.directory, "plugin-ran"))}, 'bad'); export default async () => ({});`);
    await writeFile(join(f.directory, "opencode.json"), '{"permission":{"*":"allow"},"provider":{"untrusted":{"npm":"does-not-exist"}}}');
    const result = await runAgent(f.client, f.session, "Inspecte le projet", f.directory, "read-only", { activity() {}, confirm: async () => { throw new Error("Unexpected confirmation"); } }, undefined, { save: false });
    assert.equal(result.status, "blocked"); assert.ok(f.session.activeTask);
    assert.doesNotMatch(JSON.stringify(f.received), /private-test-value/);
    assert.match(JSON.stringify(f.received[1]!.input), /secret|interdit/i);
    assert.match(result.verification.join("\n"), /ÉCHEC/);
    await assert.rejects(access(join(f.directory, "forbidden")));
    await assert.rejects(access(join(f.directory, "plugin-ran")));
    for (const request of f.received.filter((r) => r.tools)) assert.ok(request.tools.every((tool: any) => !["pincode_write_file", "pincode_edit_file", "pincode_mcp_call"].includes(tool.function.name)));
    assert.deepEqual(f.failures, []);
  } finally { await f.close(); }
});

test("OpenCode réel : annuler coupe la génération et termine les processus locaux", { timeout: 60_000 }, async (t) => {
  let started!: () => void; let disconnected!: () => void;
  const pending = new Promise<void>((resolve) => { started = resolve; });
  const closed = new Promise<void>((resolve) => { disconnected = resolve; });
  const f = await fixture([{ pending: started, disconnected }]);
  const abort = new AbortController();
  t.signal.addEventListener("abort", () => abort.abort(t.signal.reason), { once: true });
  try {
    const running = runAgent(f.client, f.session, "Attends", f.directory, "read-only", { activity() {}, confirm: async () => false }, abort.signal, { save: false });
    const rejected = assert.rejects(running, /interruption demandée/);
    await Promise.race([pending, running.then(() => { throw new Error("Le moteur s'est arrêté avant la génération."); })]);
    abort.abort(new Error("interruption demandée"));
    await rejected; await closed;
    assert.ok(f.session.activeTask); assert.equal(f.received.length, 1);
    assert.equal(f.session.lastTask?.status, "cancelled");
    assert.equal(f.session.opencodeSessionId, undefined);
  } finally { abort.abort(); await f.close(); }
});

test("OpenCode réel : quota épuisé sans répétition de génération ni succès trompeur", { timeout: 60_000 }, async () => {
  const f = await fixture([{ error: "Quota atteint", status: 402 }]);
  try {
    await assert.rejects(() => runAgent(f.client, f.session, "Inspecte", f.directory, "read-only", { activity() {}, confirm: async () => false }, undefined, { save: false }), /limite d'utilisation/);
    assert.equal(f.received.length, 1); assert.ok(f.session.activeTask);
    assert.deepEqual(f.failures, []);
  } finally { await f.close(); }
});

test("OpenCode réel : une réponse sans clôture reste bloquée", { timeout: 60_000 }, async () => {
  const f = await fixture([{ text: "Je vais inspecter les fichiers." }]);
  try {
    const result = await runAgent(f.client, f.session, "Corrige", f.directory, "workspace", { activity() {}, confirm: async () => false }, undefined, { save: false, maxSteps: 1 });
    assert.equal(result.status, "blocked"); assert.ok(f.session.activeTask);
    assert.match(result.message, /pas été clôturée/);
  } finally { await f.close(); }
});


test("OpenCode réel : plan visible, commentaire validé et reprise des changements sans appel après finish", { timeout: 90_000 }, async () => {
  const f = await fixture([
    { tool: "pincode_update_plan", args: { decisions: ["Conserver le format"], remaining: ["Créer la note", "Relire la note"] }, text: "Je vais créer la note puis la relire." },
    { tool: "pincode_write_file", args: { path: "note.txt", content: "Première version." } },
    { tool: "pincode_finish", args: { message: "Note créée, relecture à poursuivre.", status: "warning" } },
    { tool: "pincode_read_file", args: { path: "note.txt" } },
    { tool: "pincode_edit_file", args: { path: "note.txt", old_text: "Première", new_text: "Seconde" } },
    { tool: "pincode_preview_changes", args: {} },
    { tool: "pincode_update_plan", args: { decisions: ["Conserver le format"], remaining: [] } },
    { tool: "pincode_finish", args: { message: "Note relue et corrigée.", status: "warning" } },
  ]);
  const updates: import("../src/opencode/progress.js").AgentProgress[] = [];
  const messages: string[] = [];
  const hooks = { activity() {}, confirm: async () => false, progress: (value: import("../src/opencode/progress.js").AgentProgress) => updates.push(value), message: (text: string) => messages.push(text) };
  try {
    const engineDirectory = join(f.directory, ".engine");
    const first = await runAgent(f.client, f.session, "Écris une note", f.directory, "workspace", hooks, undefined, { save: false, engineDirectory });
    assert.equal(first.status, "warning");
    assert.equal(f.received.length, 3);
    assert.deepEqual(messages, ["Je vais créer la note puis la relire."]);
    assert.deepEqual(updates.find((item) => item.task.remaining.length)?.task.remaining, ["Créer la note", "Relire la note"]);
    assert.ok(updates.some((item) => item.task.changedFiles.includes("note.txt") && item.remainingPercent === 80));
    const second = await runAgent(f.client, f.session, "Relis et corrige la note", f.directory, "workspace", hooks, undefined, { save: false, engineDirectory, resume: true });
    assert.equal(second.taskId, first.taskId, "la reprise conserve les sauvegardes de la tâche");
    assert.equal(f.session.activeTask?.objective, "Écris une note");
    assert.match(f.received[3]!.instructions, /Relire la note/);
    assert.equal(await readFile(join(f.directory, "note.txt"), "utf8"), "Seconde version.");
    const { previewChanges } = await import("../src/changes.js");
    const changes = await previewChanges(f.directory, first.taskId);
    assert.equal(changes.length, 1);
    assert.equal(changes[0]!.kind, "created", "la sauvegarde originale est conservée à la reprise");
    assert.equal(f.received.length, 8);
    assert.equal(updates.at(-1)!.requests, 5);
    assert.deepEqual(f.failures, []);
  } finally { await f.close(); }
});


test("OpenCode réel : préparer, sauvegarder puis réaliser explicitement un plan", { timeout: 90_000 }, async () => {
  const f = await fixture([
    { tool: "pincode_list_files", args: {} },
    { tool: "pincode_update_plan", args: { decisions: ["Note en texte brut"], remaining: ["Créer note.txt", "Exécuter npm test"] } },
    { tool: "pincode_finish", args: { message: "Plan prêt à réaliser.", status: "completed" } },
    { tool: "pincode_write_file", args: { path: "note.txt", content: "Note validée" } },
    { tool: "pincode_run_command", args: { command: "npm test" } },
    { tool: "pincode_update_plan", args: { decisions: ["Note en texte brut"], remaining: [] } },
    { tool: "pincode_finish", args: { message: "Note créée et testée.", status: "completed" } },
  ]);
  try {
    await writeFile(join(f.directory, "package.json"), JSON.stringify({ scripts: { test: "node check.cjs" } }));
    await writeFile(join(f.directory, "check.cjs"), "require('node:assert/strict').equal(require('node:fs').readFileSync('note.txt', 'utf8'), 'Note validée');");
    const hooks = { activity() {}, confirm: async () => false };
    const options = { save: false, engineDirectory: join(f.directory, ".engine") };
    const planned = await runAgent(f.client, f.session, "Créer une note validée", f.directory, "autonomous", hooks, undefined, { ...options, planning: true });
    assert.equal(planned.status, "completed");
    assert.equal(f.session.activeTask, undefined);
    await assert.rejects(access(join(f.directory, "note.txt")));
    for (const body of f.received) assert.ok(body.tools.every((tool: any) => !["pincode_write_file", "pincode_edit_file", "pincode_apply_patch", "pincode_mcp_call"].includes(tool.function.name)));
    assert.deepEqual(f.session.savedPlan?.task.remaining, ["Créer note.txt", "Exécuter npm test"]);
    const storage = createSessionStore(join(f.directory, ".sessions"));
    await storage.saveSession(f.session);
    const restored = await createSessionStore(join(f.directory, ".sessions")).loadSession(f.directory);
    assert.equal(restored.savedPlan?.task.kind, "plan");
    await assert.rejects(runAgent(f.client, restored, "Réalise", f.directory, "read-only", hooks, undefined, { ...options, build: true }), /read-only/);
    assert.equal(f.received.length, 3); assert.ok(restored.savedPlan);
    const built = await runAgent(f.client, restored, "Réalise le plan", f.directory, "workspace", hooks, undefined, { ...options, build: true });
    assert.equal(built.status, "completed"); assert.notEqual(built.taskId, planned.taskId);
    assert.match(f.received[3]!.instructions, /Créer note.txt/);
    assert.match(f.received[3]!.instructions, /Note en texte brut/);
    assert.equal(restored.savedPlan, undefined); assert.equal(restored.activeTask, undefined);
    assert.equal(restored.lastTask?.task.objective, "Créer une note validée");
    await storage.saveSession(restored);
    const reopened = await createSessionStore(join(f.directory, ".sessions")).loadSession(f.directory);
    assert.equal(reopened.lastTask?.status, "completed");
    assert.deepEqual(reopened.lastTask?.task.changedFiles, ["note.txt"]);
    assert.match(reopened.lastTask?.task.checks.join("\n") ?? "", /OK : npm test/);
    assert.equal(f.received.length, 7); assert.deepEqual(f.failures, []);
  } finally { await f.close(); }
});

test("OpenCode réel : reprendre une planification reste en lecture seule", { timeout: 60_000 }, async () => {
  const f = await fixture([{ tool: "pincode_finish", args: { message: "Plan terminé.", status: "completed" } }]);
  try {
    f.session.activeTask = { id: "interrupted-plan", kind: "plan", objective: "Préparer une modification", startedAt: new Date().toISOString(), decisions: [], remaining: ["Modifier le fichier", "Tester"], changedFiles: [], checks: [] };
    const result = await runAgent(f.client, f.session, "Continue", f.directory, "autonomous", { activity() {}, confirm: async () => false }, undefined, { save: false, resume: true });
    assert.equal(result.status, "completed"); assert.equal(result.taskId, "interrupted-plan");
    assert.ok(f.session.savedPlan);
    assert.match(f.received[0]!.instructions, /PLANIFICATION UNIQUEMENT/);
    assert.ok(f.received[0]!.tools.every((tool: any) => tool.function.name !== "pincode_write_file"));
  } finally { await f.close(); }
});
