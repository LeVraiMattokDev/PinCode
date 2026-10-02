import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PinAiClient } from "../src/client.js";
import { runAgent } from "../src/opencode/agent.js";
import type { Session } from "../src/session.js";

type ScriptStep = { tool: string; args: Record<string, unknown> } | { text: string } | { pending: () => void; disconnected: () => void } | { error: string; status: number };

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
        response.end(JSON.stringify({ output_text: "", finish_reason: "tool_calls", tool_calls: [{ id: `call_${received.length}`, type: "function", function: { name: step.tool, arguments: JSON.stringify(step.args) } }], usage: { remaining_percent: 80 } }));
      } else response.end(JSON.stringify({ output_text: step.text, finish_reason: "stop", usage: { remaining_percent: 80 } }));
    } catch (error) { failures.push(error as Error); response.writeHead(400).end(JSON.stringify({ error: { message: String(error) } })); }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const client = new PinAiClient({ baseUrl: `http://127.0.0.1:${address.port}`, clientId: "pincode-cli", telemetry: false }, async () => "test-only-token");
  const now = new Date().toISOString();
  const session: Session = { id: randomUUID(), workspace: directory, createdAt: now, updatedAt: now, assistantId: "test-model", messages: [] };
  return { directory, received, failures, client, session, async close() { server.closeAllConnections(); await new Promise<void>((done) => server.close(() => done())); await rm(directory, { recursive: true, force: true }); } };
}

test("OpenCode réel : lire, corriger, tester et terminer via PinAI et les outils protégés", { timeout: 90_000 }, async () => {
  const f = await fixture([
    { tool: "pincode_read_file", args: { path: "value.cjs" } },
    { tool: "pincode_edit_file", args: { path: "value.cjs", old_text: "41", new_text: "42" } },
    { tool: "pincode_run_command", args: { command: "npm test" } },
    { tool: "pincode_preview_changes", args: {} },
    { tool: "pincode_finish", args: { message: "Valeur corrigée, npm test réussi.", status: "completed" } },
    { text: "Valeur corrigée, npm test réussi." },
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
    assert.equal(f.received.length, 6);
    assert.ok(f.received[1]!.input.some((message: any) => message.role === "tool" && message.tool_call_id === "call_1"));
    assert.ok(f.received.every((request) => request.session_id === f.session.id && request.pincode_task_id === result.taskId));
    const names = f.received[0]!.tools.map((tool: any) => tool.function.name);
    assert.ok(names.every((name: string) => name.startsWith("pincode_")), `Native tools bypassing PinCode guards: ${names}`);
  } finally { await f.close(); }
});

test("OpenCode réel : reprise persistante et migration de l'ancien historique", { timeout: 90_000 }, async () => {
  const f = await fixture([
    { tool: "pincode_finish", args: { message: "Première réponse.", status: "completed" } }, { text: "Première réponse." },
    { tool: "pincode_finish", args: { message: "Conversation reprise.", status: "completed" } }, { text: "Conversation reprise." },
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
    assert.match(JSON.stringify(f.received[2]!.input), /Première réponse/);
    assert.match(JSON.stringify(f.received[2]!.input), /Seconde demande/);
    assert.deepEqual(f.failures, []);
  } finally { await f.close(); }
});

test("OpenCode réel : lecture seule, secrets et plugins du dépôt restent protégés", { timeout: 90_000 }, async () => {
  const f = await fixture([
    { tool: "pincode_read_file", args: { path: ".env" } },
    { tool: "pincode_run_command", args: { command: 'node -e "require(\'fs\').writeFileSync(\'forbidden\',\'bad\')"' } },
    { tool: "pincode_finish", args: { message: "Actions refusées.", status: "blocked" } }, { text: "Actions refusées." },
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
