import assert from "node:assert/strict";
import { test } from "node:test";
import { compactHistory, extractEnvelope } from "../src/agent.js";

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
