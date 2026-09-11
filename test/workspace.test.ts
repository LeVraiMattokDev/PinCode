import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveInWorkspace, assertReadable } from "../src/workspace.js";

test("un chemin reste dans le projet", () => {
  const root = process.platform === "win32" ? "C:\\projet" : "/projet";
  assert.match(resolveInWorkspace(root, "src/index.ts"), /src[\\/]index\.ts$/);
  assert.throws(() => resolveInWorkspace(root, "../secret.txt"), /dehors du projet/);
});

test("les fichiers de secrets connus ne sont jamais lisibles", () => {
  assert.throws(() => assertReadable("/projet/.env.production"), /secrets/);
  assert.throws(() => assertReadable("/projet/private.pem"), /secrets/);
  assert.doesNotThrow(() => assertReadable("/projet/src/index.ts"));
});
