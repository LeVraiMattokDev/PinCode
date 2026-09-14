import assert from "node:assert/strict";
import { test } from "node:test";
import { commandAllowedReadOnly, commandNeedsApproval, isDestructiveCommand } from "../src/permissions.js";

test("les commandes destructives sont bloquées", () => {
  assert.equal(isDestructiveCommand("git reset --hard HEAD"), true);
  assert.equal(isDestructiveCommand("rm -rf ."), true);
  assert.equal(isDestructiveCommand("rm -r -f ."), true);
  assert.equal(isDestructiveCommand("Get-Content .env"), true);
  assert.equal(isDestructiveCommand("npm test"), false);
});

test("les écritures demandent une confirmation en mode workspace", () => {
  assert.equal(commandNeedsApproval("npm test", "workspace"), false);
  assert.equal(commandNeedsApproval("npm install lodash", "workspace"), true);
  assert.equal(commandNeedsApproval("git commit -am test", "autonomous"), true);
  assert.equal(commandNeedsApproval("git -C project push origin main", "autonomous"), true);
  assert.equal(commandNeedsApproval("npm --prefix project install lodash", "autonomous"), true);
  assert.equal(commandNeedsApproval("node custom-script.js", "autonomous"), false);
  assert.equal(commandNeedsApproval("node first.js && node second.js", "autonomous"), false);
  assert.equal(commandNeedsApproval("curl https://example.test", "autonomous"), true);
  assert.equal(commandNeedsApproval("node custom-script.js", "workspace"), true);
});

test("le mode lecture seule limite les commandes à l'inspection", () => {
  assert.equal(commandAllowedReadOnly("git diff"), true);
  assert.equal(commandAllowedReadOnly("rg utilisateur src"), false);
  assert.equal(commandAllowedReadOnly("npm test"), false);
  assert.equal(commandAllowedReadOnly("rg --pre=node value ."), false);
  assert.equal(commandAllowedReadOnly("rg -Oecho value ."), false);
  assert.equal(commandAllowedReadOnly("rg --hostname-bin=node value ."), false);
  assert.equal(commandAllowedReadOnly("git diff --output=modified.txt"), false);
});
