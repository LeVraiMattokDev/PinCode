import assert from "node:assert/strict";
import { test } from "node:test";
import { commandCompletions, completionDescription, effortSelection, modelSelection, modelsText } from "../src/commands.js";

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

test("le routage automatique ne peut plus être sélectionné", () => {
  assert.equal(modelSelection(models, "auto"), undefined);
  assert.equal(modelSelection(models, "0"), undefined);
  assert.doesNotMatch(modelsText(models, null), /Automatique/);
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

test("Tab complète les commandes et leurs valeurs", () => {
  assert.deepEqual(commandCompletions("/sta", models), ["/status"]);
  assert.deepEqual(commandCompletions("/mode w", models), ["/mode workspace"]);
  assert.deepEqual(commandCompletions("/effort é", models), ["/effort équilibré"]);
  assert.deepEqual(commandCompletions("/model Rabbit D", models), ["/model Rabbit Deep"]);
  assert.deepEqual(commandCompletions("bonjour", models), []);
});

test("l'autocomplétion des modèles masque les identifiants internes et les doublons", () => {
  const duplicated = [
    ...models,
    { id: "rabbit-fast-secondary", name: "rabbit fast", description: null, isDefault: false },
  ];
  const completions = commandCompletions("/model ", duplicated);
  assert.deepEqual(completions, ["/model Rabbit Fast", "/model Rabbit Deep"]);
  assert.equal(completions.some((completion) => completion.includes("rabbit-fast-secondary")), false);
});

test("le menu d'autocomplétion explique chaque commande", () => {
  assert.equal(completionDescription("/model "), "Choisir le modèle");
  assert.equal(completionDescription("/effort approfondi"), "Régler la profondeur de réflexion");
});


test("les commandes exposent le suivi et la reprise de tâche", () => {
  assert.deepEqual(commandCompletions("/cont"), ["/continue"]);
  assert.deepEqual(commandCompletions("/ta"), ["/task"]);
});


test("la palette donne accès à la réalisation explicite d'un plan", () => {
  assert.deepEqual(commandCompletions("/bu"), ["/build"]);
  assert.equal(completionDescription("/build"), "Exécuter le plan préparé");
});
