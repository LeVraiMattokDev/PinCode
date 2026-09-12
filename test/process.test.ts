import assert from "node:assert/strict";
import { test } from "node:test";
import { runProcess } from "../src/process.js";

test("une commande diffuse sa sortie et conserve son code de retour", async () => {
  let output = "";
  const result = await runProcess(process.execPath, ["-e", "console.log('progress'); process.exitCode = 2"], { cwd: process.cwd(), onOutput: (chunk) => { output += chunk; } });
  assert.equal(result.code, 2);
  assert.match(output, /progress/);
});

test("un timeout est une erreur explicite", async () => {
  await assert.rejects(() => runProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: process.cwd(), timeoutMs: 200 }), /Commande interrompue/);
});

test("une commande annulée avant lancement ne démarre pas", async () => {
  const controller = new AbortController();
  controller.abort(new Error("annulé"));
  assert.throws(() => runProcess(process.execPath, ["-e", "process.exit(0)"], { cwd: process.cwd(), signal: controller.signal }), /annulé/);
});
