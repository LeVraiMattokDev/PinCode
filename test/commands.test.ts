import assert from "node:assert/strict";
import { test } from "node:test";
import { effortSelection, modelSelection, modelsText } from "../src/commands.js";

const models = [
  { id: "rabbit-fast", name: "Rabbit Fast", description: "Rapide", isDefault: true },
  { id: "rabbit-deep", name: "Rabbit Deep", description: null, isDefault: false },
];

test("un modèle se choisit par numéro, nom ou identifiant", () => {
  assert.equal(modelSelection(models, "1")?.id, "rabbit-fast");
  assert.equal(modelSelection(models, "rabbit deep")?.id, "rabbit-deep");
  assert.equal(modelSelection(models, "rabbit-fast")?.id, "rabbit-fast");
  assert.equal(modelSelection(models, "inconnu"), undefined);
});

test("auto rétablit le routage automatique", () => {
  assert.equal(modelSelection(models, "auto"), null);
  assert.equal(modelSelection(models, "0"), null);
});

test("la liste signale les modèles autorisés, le défaut et le choix actif", () => {
  const text = modelsText(models, "rabbit-deep");
  assert.match(text, /Rabbit Fast\s+· par défaut/);
  assert.match(text, /Rabbit Deep\s+✓ actif/);
  assert.doesNotMatch(text, /tokens/i);
});

test("l'effort accepte des termes simples en français", () => {
  assert.equal(effortSelection("rapide"), "low");
  assert.equal(effortSelection("Équilibré"), "medium");
  assert.equal(effortSelection("approfondi"), "high");
  assert.equal(effortSelection("inconnu"), undefined);
});
