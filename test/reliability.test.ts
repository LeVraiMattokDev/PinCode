import assert from "node:assert/strict";
import { test, afterEach } from "node:test";
import { redactDiagnostic } from "../src/privacy.js";
import { isRevokedRefresh } from "../src/oauth.js";
import { compactHistory } from "../src/agent.js";
import { ProgressGuard, finalAssessment } from "../src/task-state.js";
import { mcpConfigSchema } from "../src/mcp.js";
import { PinAiClient } from "../src/client.js";
import type { TaskState } from "../src/session.js";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const task: TaskState = { id: "task", objective: "Corriger la demande ACTUELLE", startedAt: "2026-09-14", decisions: ["préserver les fichiers"], remaining: [], changedFiles: [], checks: [] };

test("compaction conserve l'objectif actuel, les décisions et les vérifications sous les limites API", () => {
  const history = compactHistory(Array.from({ length: 160 }, (_, i) => ({ role: i % 2 ? "assistant" as const : "user" as const, content: `${i} ${"x".repeat(1000)}` })), task);
  assert.ok(history.length <= 80);
  assert.match(history[0]!.content, /ACTUELLE/);
  assert.match(history[0]!.content, /préserver/);
  assert.ok(history.reduce((n, m) => n + m.content.length, 0) < 120_000);
});
test("arrêt des boucles répétées et reset après vraie modification", () => {
  const guard = new ProgressGuard();
  assert.equal(guard.record("read_file", { path: "missing" }, "absent", true, false), "continue");
  assert.equal(guard.record("read_file", { path: "missing" }, "absent", true, false), "warn");
  guard.record("read_file", { path: "missing" }, "absent", true, false);
  assert.equal(guard.record("read_file", { path: "missing" }, "absent", true, false), "stop");
  assert.equal(guard.record("write_file", {}, "créé", false, true), "continue");
  assert.equal(guard.record("read_file", { path: "missing" }, "absent", true, false), "continue");
});
test("une fin non vérifiée ou avec tests échoués n'est pas un succès sans réserve", () => {
  assert.equal(finalAssessment(task), "completed");
  assert.equal(finalAssessment({ ...task, changedFiles: ["app.ts"] }), "warning");
  assert.equal(finalAssessment({ ...task, changedFiles: ["app.ts"], checks: ["OK : npm test"] }), "completed");
  assert.equal(finalAssessment({ ...task, checks: ["ÉCHEC : npm test"] }), "warning");
  assert.equal(finalAssessment(task, "blocked"), "blocked");
});
test("OAuth ne supprime pas la connexion sur surcharge ou erreur serveur", () => {
  assert.equal(isRevokedRefresh(500, "invalid_grant"), false);
  assert.equal(isRevokedRefresh(429, "temporarily_unavailable"), false);
  assert.equal(isRevokedRefresh(400, "invalid_grant"), true);
});
test("diagnostics retirent clés, authentification et données personnelles évidentes", () => {
  const redacted = redactDiagnostic("password=secret123 Bearer abcdef12345 sk-test123456789 person@example.org C:\\Users\\Alice\\project -----BEGIN PRIVATE KEY-----secret-----END PRIVATE KEY-----");
  for (const secret of ["secret123", "abcdef12345", "sk-test123456789", "person@example.org", "Alice"]) assert.ok(!redacted.includes(secret));
});
test("MCP refuse les transports inconnus, HTTP distant et doublons", () => {
  assert.equal(mcpConfigSchema.safeParse({ servers: [{ name: "a", transport: "ftp", url: "ftp://example.org" }] }).success, false);
  assert.equal(mcpConfigSchema.safeParse({ servers: [{ name: "a", transport: "stdio", command: "node" }, { name: "a", transport: "stdio", command: "node" }] }).success, false);
  assert.throws(() => mcpConfigSchema.parse({ servers: [{ name: "a", transport: "http", url: "http://example.org" }] }));
});
test("flux interrompu après du texte ne permet pas une action partielle", async () => {
  globalThis.fetch = async () => new Response('{"type":"response.output_text.delta","delta":"partial"}\n');
  const client = new PinAiClient({ baseUrl: "https://ai.example", clientId: "pincode-cli" }, async () => "test");
  await assert.rejects(() => client.respondStreaming([{ role: "user", content: "test" }], "test"), /interrompue avant la fin/);
});
test("session stable et quota restent des données publiques non techniques", async () => {
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/usage")) return Response.json({ remaining_percent: 75, reset_at: "2026-09-15" });
    assert.equal(JSON.parse(String(init?.body)).session_id, "real-session-uuid");
    return Response.json({ output_text: "ok", usage: { remaining_percent: 74 } });
  };
  const client = new PinAiClient({ baseUrl: "https://ai.example", clientId: "pincode-cli" }, async () => "test");
  await client.respond([{ role: "user", content: "test" }], "test", undefined, "model", "medium", undefined, undefined, "real-session-uuid");
  assert.deepEqual(await client.usage(), { remainingPercent: 75, resetAt: "2026-09-15" });
});
test("la collecte détaillée peut être désactivée sans aucun envoi", async () => {
  globalThis.fetch = async () => { throw new Error("ne doit pas envoyer"); };
  const client = new PinAiClient({ baseUrl: "https://ai.example", clientId: "pincode-cli", telemetry: false }, async () => { throw new Error("ne doit pas lire les secrets"); });
  assert.equal(await client.telemetry({ event: "task.started", task_id: "test" }), false);
});
