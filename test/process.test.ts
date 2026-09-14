import assert from "node:assert/strict";
import { test } from "node:test";
import { runProcess } from "../src/process.js";
import { BoundedOutput, readCommandLog } from "../src/command-logs.js";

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

test("les sorties bornées gardent le début et la fin y compris pour un seul gros chunk", async () => {
  const output = new BoundedOutput(100);
  output.append(`START${"x".repeat(500)}FINISH`);
  assert.match(output.text(), /^START/);
  assert.match(output.text(), /FINISH$/);
  assert.match(output.text(), /omis/);
  const result = await runProcess(process.execPath, ["-e", "process.stdout.write('HEAD' + 'x'.repeat(200000) + 'TAIL')"], { cwd: process.cwd(), log: true });
  assert.match(result.stdout, /^HEAD/);
  assert.match(result.stdout, /TAIL$/);
  assert.ok(result.stdout.length < 25_000);
  assert.equal(result.truncated, true);
  assert.ok(result.logId);
  assert.match(await readCommandLog(process.cwd(), result.logId!, 0, 500), /HEAD/);
});

test("une erreur de lancement identifie le programme absent", async () => {
  await assert.rejects(runProcess("pincode-program-does-not-exist-91847", [], { cwd: process.cwd() }), /Impossible de lancer/);
});
