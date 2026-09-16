import assert from "node:assert/strict";
import test from "node:test";
import { cleApiValide } from "../src/token-store.js";

test("une clé PinAI se reconnaît à son préfixe et à sa longueur", () => {
  assert.equal(cleApiValide("pinai_" + "a".repeat(43)), true);
  // Les clés sont en base64url : tirets et soulignés compris.
  assert.equal(cleApiValide("pinai_ab-cd_ef" + "g".repeat(30)), true);
});

test("les espaces autour d'une clé collée sont tolérés", () => {
  // Un copier-coller depuis un navigateur traîne souvent une fin de ligne.
  assert.equal(cleApiValide(`  pinai_${"a".repeat(43)}\n`), true);
});

test("ce qui n'est pas une clé PinAI est refusé avant d'être enregistré", () => {
  for (const valeur of [
    "",
    "   ",
    "sk-proj-abcdefghijklmnopqrstuvwxyz",
    "pinai_court",
    "PINAI_" + "a".repeat(43),
    "pinai_" + "a".repeat(10) + " " + "b".repeat(30),
  ]) {
    assert.equal(cleApiValide(valeur), false, JSON.stringify(valeur));
  }
});
