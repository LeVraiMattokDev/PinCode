import assert from "node:assert/strict";
import { test } from "node:test";
import { compactHistory, extractEnvelope } from "../src/agent.js";

test("les longues sessions respectent les 80 messages de l'API, rappel inclus", () => {
  for (const count of [79, 80, 81, 160, 240]) {
    const messages = Array.from({ length: count }, (_, index) => ({ role: "user" as const, content: `message ${index}` }));
    const before = structuredClone(messages);
    const compacted = compactHistory(messages);
    assert.ok(compacted.length <= 80, `${count} messages dépassent la limite`);
    assert.deepEqual(compacted.at(-1), messages.at(-1));
    assert.match(compacted[0]!.content, /message 0/);
    assert.deepEqual(messages, before, "l'historique sauvegardé doit rester intact");
    if (count <= 80) assert.deepEqual(compacted, messages);
  }
});

test("les limites de taille et de nombre s'appliquent ensemble", () => {
  const messages = Array.from({ length: 120 }, (_, index) => ({ role: "user" as const, content: `${index}: ${"x".repeat(5000)}` }));
  const compacted = compactHistory(messages);
  assert.ok(compacted.length <= 80);
  assert.ok(compacted.reduce((sum, message) => sum + message.content.length, 0) <= 120_000);
  assert.deepEqual(compacted.at(-1), messages.at(-1));
});

test("le contexte reste borné avec de gros résultats et conserve la demande initiale", () => {
  const history = compactHistory([{ role: "user", content: "Construire le projet" }, ...Array.from({ length: 20 }, () => ({ role: "user" as const, content: "x".repeat(100_000) }))]);
  assert.ok(history.reduce((size, message) => size + message.content.length, 0) < 90_000);
  assert.match(history[0]!.content, /Construire le projet/);
});

test("le protocole récupère un appel d'outil précédé de raisonnement", () => {
  assert.deepEqual(
    extractEnvelope('<think>Je dois créer le fichier.</think>\nJe m’en occupe.\n{"type":"tool","tool":"write_file","arguments":{"path":"site/index.html","content":"<h1>PinCode</h1>"}}'),
    { type: "tool", tool: "write_file", arguments: { path: "site/index.html", content: "<h1>PinCode</h1>" } },
  );
});

test("une réponse de chatbot sans protocole n'est pas acceptée", () => {
  assert.equal(extractEnvelope("Je n'ai pas accès à votre système de fichiers."), null);
});

test("l'ancien bavardage autour des outils est retiré du contexte", () => {
  assert.deepEqual(compactHistory([
    { role: "user", content: "Crée un fichier" },
    { role: "assistant", content: 'Je vais le faire. {"type":"tool","tool":"write_file","arguments":{"path":"index.html","content":"ok"}} Un second texte inutile.' },
  ]), [
    { role: "user", content: "Crée un fichier" },
    { role: "assistant", content: '{"type":"tool","tool":"write_file","arguments":{"path":"index.html","content":"ok"}}' },
  ]);
});
