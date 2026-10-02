import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { PinAiClient } from "../src/client.js";
import { apiJson } from "../src/http.js";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const client = () => new PinAiClient({ baseUrl: "https://ai.example", clientId: "pincode-cli" }, async () => "test-only");
const context = { assistantId: "test", taskId: "task", sessionId: "session", effort: "medium" as const, instructions: "test" };
const request = { model: "selected", messages: [{ role: "user", content: "test" }] };

test("les commandes réseau annulées avant départ ne lisent pas le trousseau", async () => {
  let credentials = 0;
  const api = new PinAiClient({ baseUrl: "https://ai.example", clientId: "pincode-cli" }, async () => { credentials++; return "test-only"; });
  const signal = AbortSignal.abort(new Error("Annulation avant départ"));
  for (const run of [() => api.models(signal), () => api.profile(signal), () => api.usage(signal)]) await assert.rejects(run, /Annulation avant départ/);
  assert.equal(credentials, 0);
});

test("models, profile et usage annulent aussi un fetch qui ne respecte pas le signal", async () => {
  for (const name of ["models", "profile", "usage"] as const) {
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    let sent: AbortSignal | undefined;
    globalThis.fetch = async (_url, init) => { sent = init?.signal ?? undefined; started(); return new Promise(() => {}); };
    const abort = new AbortController();
    const rejected = assert.rejects(client()[name](abort.signal), /Annulé/);
    await ready; abort.abort(new Error("Annulé")); await rejected;
    assert.equal(sent?.aborted, true);
  }
});

test("un corps de réponse bloqué est annulé et son flux libéré", async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  const abort = new AbortController();
  const rejected = assert.rejects(apiJson(response, abort.signal), /Lecture annulée/);
  abort.abort(new Error("Lecture annulée")); await rejected;
  assert.equal(cancelled, true);
  assert.equal(response.body?.locked, false);
});

test("la limite de réponse est appliquée pendant le téléchargement", async () => {
  let chunks = 0; let cancelled = false;
  const response = new Response(new ReadableStream({
    pull(controller) { chunks++; controller.enqueue(new Uint8Array(600_000)); },
    cancel() { cancelled = true; },
  }));
  await assert.rejects(apiJson(response, AbortSignal.timeout(1000)), /trop volumineuse/);
  assert.ok(chunks <= 5); assert.equal(cancelled, true);
});

test("une panne HTML garde son statut HTTP sans exposer le contenu du proxy", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response("<html>gateway internals</html>", { status: 502 }); };
  await assert.rejects(client().completeNative(request, context), (error: unknown) => error instanceof Error && /HTTP 502/.test(error.message) && !/html|gateway|JSON/.test(error.message));
  assert.equal(calls, 1, "une génération en erreur n'est jamais rejouée");
  globalThis.fetch = async () => new Response("{incomplete");
  await assert.rejects(client().completeNative(request, context), /illisible ou incomplète/);
});
