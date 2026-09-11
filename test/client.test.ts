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
  ], "Reste dans le workspace");
  assert.equal(result.text, "Terminé");
  assert.equal(result.remainingPercent, 73);
  assert.deepEqual(requestBody?.input, [
    { role: "user", content: "Inspecte le projet" },
    { role: "assistant", content: "Je regarde." },
    { role: "user", content: "Continue" },
  ]);
  assert.equal(requestBody?.instructions, "Reste dans le workspace");
});

test("une limite atteinte est expliquée sans exposer les tokens", async () => {
  globalThis.fetch = async () => Response.json({ error: { message: "quota" } }, { status: 402 });
  const client = new PinAiClient({ baseUrl: "https://ai.example", clientId: "pincode-cli" }, async () => "oauth-test");
  await assert.rejects(() => client.respond([{ role: "user", content: "Continue" }], "Instructions"), /limite d'utilisation/);
});
