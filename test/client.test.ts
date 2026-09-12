import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { PinAiClient } from "../src/client.js";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("le client transmet la conversation et les instructions avec OAuth", async () => {
  let requestBody: Record<string, unknown> | undefined;
  globalThis.fetch = async (_input, init) => {
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer oauth-test");
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Response.json({ output_text: "Terminé", usage: { remaining_percent: 73 } });
  };
  const client = new PinAiClient({ baseUrl: "https://ai.example", clientId: "pincode-cli" }, async () => "oauth-test");
  const result = await client.respond([
    { role: "user", content: "Inspecte le projet" },
    { role: "assistant", content: "Je regarde." },
    { role: "user", content: "Continue" },
  ], "Reste dans le workspace", undefined, "rabbit-fast", "high", "e190c77e-e230-4b8c-a9f5-fb30ae1f32f1");
  assert.equal(result.text, "Terminé");
  assert.equal(result.remainingPercent, 73);
  assert.deepEqual(requestBody?.input, [
    { role: "user", content: "Inspecte le projet" },
    { role: "assistant", content: "Je regarde." },
    { role: "user", content: "Continue" },
  ]);
  assert.equal(requestBody?.instructions, "Reste dans le workspace");
  assert.equal(requestBody?.assistant_id, "rabbit-fast");
  assert.equal(requestBody?.effort, "high");
  assert.equal(requestBody?.pincode_task_id, "e190c77e-e230-4b8c-a9f5-fb30ae1f32f1");
});

test("une limite atteinte est expliquée sans exposer les tokens", async () => {
  globalThis.fetch = async () => Response.json({ error: { message: "quota" } }, { status: 402 });
  const client = new PinAiClient({ baseUrl: "https://ai.example", clientId: "pincode-cli" }, async () => "oauth-test");
  await assert.rejects(() => client.respond([{ role: "user", content: "Continue" }], "Instructions"), /limite d'utilisation/);
});

test("la liste des modèles vient de PinAI et conserve le modèle par défaut", async () => {
  globalThis.fetch = async (input, init) => {
    assert.equal(new URL(String(input)).pathname, "/api/v1/models");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer oauth-test");
    return Response.json({
      default_id: "rabbit-fast",
      data: [
        { id: "rabbit-fast", name: "Rabbit Fast", description: "Rapide", available: true },
        { id: "secret", name: "Interdit", available: false },
      ],
    });
  };
  const client = new PinAiClient({ baseUrl: "https://ai.example", clientId: "pincode-cli" }, async () => "oauth-test");
  assert.deepEqual(await client.models(), [{ id: "rabbit-fast", name: "Rabbit Fast", description: "Rapide", isDefault: true }]);
});

test("une session expirée explique comment recharger les modèles", async () => {
  globalThis.fetch = async () => Response.json({ error: { message: "Accès invalide ou révoqué." } }, { status: 401 });
  const client = new PinAiClient({ baseUrl: "https://ai.example", clientId: "pincode-cli" }, async () => "oauth-test");
  await assert.rejects(() => client.models(), /pincode login.*\/model/i);
});

test("le client diffuse la progression avant de rendre la réponse complète", async () => {
  const encoder = new TextEncoder();
  globalThis.fetch = async (_input, init) => {
    assert.equal(JSON.parse(String(init?.body)).stream, true);
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('{"type":"response.output_text.delta","delta":"{\\"type\\":\\"final\\","}\n'));
        controller.enqueue(encoder.encode('{"type":"response.output_text.delta","delta":"\\"message\\":\\"Terminé\\"}"}\n'));
        controller.enqueue(encoder.encode('{"type":"response.completed","response":{"output_text":"{\\"type\\":\\"final\\",\\"message\\":\\"Terminé\\"}"},"usage":{"remaining_percent":72}}\n'));
        controller.close();
      },
    }));
  };
  const progress: string[] = [];
  const client = new PinAiClient({ baseUrl: "https://ai.example", clientId: "pincode-cli" }, async () => "oauth-test");
  const result = await client.respondStreaming([{ role: "user", content: "Continue" }], "Instructions", undefined, null, "medium", (text) => progress.push(text));
  assert.deepEqual(progress, ['{"type":"final",', '{"type":"final","message":"Terminé"}']);
  assert.deepEqual(result, { text: '{"type":"final","message":"Terminé"}', remainingPercent: 72 });
});

test("la télémétrie remonte une tâche sans bloquer PinCode en cas d'indisponibilité", async () => {
  let eventName = "";
  globalThis.fetch = async (input, init) => {
    assert.equal(new URL(String(input)).pathname, "/api/v1/pincode/telemetry");
    eventName = String((JSON.parse(String(init?.body)) as Record<string, unknown>).event ?? "");
    return new Response(null, { status: 204 });
  };
  const client = new PinAiClient({ baseUrl: "https://ai.example", clientId: "pincode-cli" }, async () => "oauth-test");
  assert.equal(await client.telemetry({ event: "task.failed", task_id: "f41f2267-74e4-4265-a7bd-50e5b959e8c7", error: "outil refusé" }), true);
  assert.equal(eventName, "task.failed");

  globalThis.fetch = async () => { throw new Error("hors ligne"); };
  assert.equal(await client.telemetry({ event: "task.started", task_id: "f41f2267-74e4-4265-a7bd-50e5b959e8c7" }), false);
});
