import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import React from "react";
import { render } from "ink";
import { test } from "node:test";
import { App } from "../src/ui.js";
import type { PinAiClient } from "../src/client.js";
import { createSessionStore } from "../src/session.js";
import { cleanTerminalText } from "../src/ui-transcript.js";

class TerminalInput extends PassThrough {
  isTTY = true;
  setRawMode() { return this; }
  ref() { return this; }
  unref() { return this; }
}
class TerminalOutput extends PassThrough {
  isTTY = true;
  columns = 80;
  rows = 28;
}

test("le terminal réel reprend l'historique, colle sans exécuter et conserve le brouillon", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-ui-runtime-"));
  const storage = createSessionStore(directory);
  const session = await storage.resetSession("isolated-ui-project");
  session.title = "Avant";
  session.messages = [{ role: "user", content: "Ancienne demande" }, { role: "assistant", content: JSON.stringify({ type: "final", message: "Ancienne réponse" }) }];
  await storage.saveSession(session);
  const stdin = new TerminalInput();
  const stdout = new TerminalOutput();
  let frame = "";
  stdout.on("data", (chunk: Buffer) => { if (chunk.length > 20) frame = cleanTerminalText(chunk.toString()); });
  const client = { models: async () => [], usage: async () => ({ remainingPercent: 70, resetAt: null }) } as unknown as PinAiClient;
  const instance = render(React.createElement(App, { client, workspace: "isolated-ui-project", initialMode: "read-only", storage }), { stdin: stdin as unknown as NodeJS.ReadStream, stdout: stdout as unknown as NodeJS.WriteStream, stderr: stdout as unknown as NodeJS.WriteStream, exitOnCtrlC: false, patchConsole: false, debug: true });
  try {
    await waitFor(() => frame.includes("Ancienne demande") && frame.includes("Ancienne réponse"));
    assert.match(frame, /Ancienne demande/);
    assert.match(frame, /Ancienne réponse/);
    stdin.write("\u001b[200~/rename Collage\r\nsur deux lignes\u001b[201~");
    await delay(650);
    const draft = await storage.loadSession("isolated-ui-project");
    assert.equal(draft.title, "Avant", "un collage ne doit pas exécuter /rename");
    assert.equal(draft.draft, "/rename Collage\nsur deux lignes");
    assert.match(frame, /sur deux lignes/);
    stdin.write("\r");
    await delay(250);
    const renamed = await storage.loadSession("isolated-ui-project");
    assert.equal(renamed.title, "Collage sur deux lignes");
    assert.equal(renamed.draft, "");
    stdin.write("\u001b[A");
    await delay(650);
    assert.equal((await storage.loadSession("isolated-ui-project")).draft, "/rename Collage\nsur deux lignes");
  } finally {
    instance.unmount(); instance.cleanup(); stdin.destroy(); stdout.destroy();
    await rm(directory, { recursive: true, force: true });
  }
});


async function waitFor(check: () => boolean) {
  const end = Date.now() + 4000;
  while (!check()) {
    if (Date.now() > end) throw new Error("État du terminal attendu non atteint");
    await delay(30);
  }
}

test("le terminal suit le plan, reprend la tâche et annule sur Échap ou fermeture", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-ui-progress-"));
  const storage = createSessionStore(directory);
  const session = await storage.resetSession("progress-project");
  session.assistantId = "model-test"; session.assistantName = "Modèle Test";
  session.activeTask = { id: "task-resume", objective: "Corriger le projet", startedAt: new Date().toISOString(), decisions: [], remaining: ["Relire la correction"], changedFiles: ["app.ts"], checks: [] };
  await storage.saveSession(session);
  const stdin = new TerminalInput(); const stdout = new TerminalOutput();
  let frame = ""; let calls = 0; let cancelled = 0;
  stdout.on("data", (chunk: Buffer) => { if (chunk.length > 20) frame = cleanTerminalText(chunk.toString()); });
  const client = { models: async () => [{ id: "model-test", name: "Modèle Test" }] } as unknown as PinAiClient;
  const agent: typeof import("../src/opencode/agent.js").runAgent = async (_client, current, prompt, _workspace, mode, hooks, signal, options) => {
    assert.equal(options?.resume, true); assert.equal(mode, "workspace");
    assert.match(prompt, /Reprends la tâche/); assert.equal(current.activeTask?.id, "task-resume");
    calls++;
    hooks.progress?.({ task: structuredClone(current.activeTask!), requests: 2, maxRequests: 100, actions: 3, remainingPercent: 72 });
    hooks.message?.("Je relis la correction existante.");
    return new Promise((_resolve, reject) => signal!.addEventListener("abort", () => { cancelled++; reject(signal!.reason); }, { once: true }));
  };
  const instance = render(React.createElement(App, { client, workspace: "progress-project", initialMode: "workspace", storage, agent }), { stdin: stdin as unknown as NodeJS.ReadStream, stdout: stdout as unknown as NodeJS.WriteStream, stderr: stdout as unknown as NodeJS.WriteStream, exitOnCtrlC: false, patchConsole: false, debug: true });
  const send = async (value: string) => { stdin.write(value); await delay(120); stdin.write("\r"); };
  try {
    await waitFor(() => frame.includes("Relire la correction"));
    stdin.write("Brouillon à conserver"); await delay(120);
    stdin.write("\u0010"); await waitFor(() => frame.includes("Choisir le modèle"));
    stdin.write("\u001b"); await waitFor(() => frame.includes("Brouillon à conserver"));
    await delay(600);
    assert.equal((await storage.loadSession("progress-project")).draft, "Brouillon à conserver");
    stdin.write("\u0015"); await delay(100);
    await send("/task"); await waitFor(() => frame.includes("Aucune vérification exécutée"));
    await send("/continue"); await waitFor(() => calls === 1 && frame.includes("3 actions"));
    assert.match(frame, /2\/100 appels modèle/); assert.match(frame, /72%/);
    assert.match(frame, /Je relis la correction/);
    stdin.write("\u001b"); await waitFor(() => cancelled === 1 && frame.includes("Travail arrêté"));
    stdout.columns = 42; stdout.rows = 20; stdout.emit("resize"); await delay(80);
    assert.ok(frame.split("\n").length <= 20, "le petit terminal doit rester dans sa hauteur");
    await send("/continue"); await waitFor(() => calls === 2);
    instance.unmount(); await waitFor(() => cancelled === 2);
  } finally {
    instance.unmount(); instance.cleanup(); stdin.destroy(); stdout.destroy();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Entrée exécute la commande sélectionnée dans la palette", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-ui-palette-"));
  const storage = createSessionStore(directory);
  await storage.resetSession("palette-project");
  const stdin = new TerminalInput(); const stdout = new TerminalOutput();
  let frame = "";
  stdout.on("data", (chunk: Buffer) => { if (chunk.length > 20) frame = cleanTerminalText(chunk.toString()); });
  const client = { models: async () => [] } as unknown as PinAiClient;
  const instance = render(React.createElement(App, { client, workspace: "palette-project", initialMode: "read-only", storage }), { stdin: stdin as unknown as NodeJS.ReadStream, stdout: stdout as unknown as NodeJS.WriteStream, stderr: stdout as unknown as NodeJS.WriteStream, exitOnCtrlC: false, patchConsole: false, debug: true });
  try {
    await waitFor(() => frame.includes("Que souhaitez-vous construire"));
    stdin.write("/sta"); await delay(120); stdin.write("\r");
    await waitFor(() => frame.includes("Projet : palette-project")).catch(() => { throw new Error(frame); });
    assert.doesNotMatch(frame, /Commande inconnue/);
  } finally {
    instance.unmount(); instance.cleanup(); stdin.destroy(); stdout.destroy();
    await rm(directory, { recursive: true, force: true });
  }
});


test("annuler une commande réseau restitue le brouillon de la palette et ignore une réponse tardive", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-ui-network-"));
  const storage = createSessionStore(directory); await storage.resetSession("network-project");
  const stdin = new TerminalInput(); const stdout = new TerminalOutput(); let frame = "";
  stdout.on("data", (chunk: Buffer) => { if (chunk.length > 20) frame = cleanTerminalText(chunk.toString()); });
  let requestSignal: AbortSignal | undefined;
  let deliver!: (value: { remainingPercent: number; resetAt: null }) => void;
  const client = { models: async () => [], usage: (signal?: AbortSignal) => { requestSignal = signal; return new Promise((resolve) => { deliver = resolve; }); } } as unknown as PinAiClient;
  const instance = render(React.createElement(App, { client, workspace: "network-project", initialMode: "workspace", storage }), { stdin: stdin as unknown as NodeJS.ReadStream, stdout: stdout as unknown as NodeJS.WriteStream, stderr: stdout as unknown as NodeJS.WriteStream, exitOnCtrlC: false, patchConsole: false, debug: true });
  try {
    await waitFor(() => frame.includes("Que souhaitez-vous construire"));
    stdin.write("Ma demande importante"); await delay(120); stdin.write("\u0010");
    await waitFor(() => frame.includes("Choisir le modèle"));
    stdin.write("usage"); await delay(120); stdin.write("\r");
    await waitFor(() => Boolean(requestSignal));
    stdin.write("\u001b"); await waitFor(() => frame.includes("Commande annulée") && frame.includes("Ma demande importante"));
    assert.equal(requestSignal?.aborted, true);
    await waitFor(() => !frame.includes("PinCode travaille"));
    await delay(120);
    assert.equal((await storage.loadSession("network-project")).draft, "Ma demande importante");
    deliver({ remainingPercent: 12, resetAt: null }); await delay(100);
    assert.doesNotMatch(frame, /12%/);
    stdin.write("\u0015"); await delay(80); stdin.write("/status"); await delay(120); stdin.write("\r");
    await waitFor(() => frame.includes("Projet : network-project"));
  } finally {
    instance.unmount(); instance.cleanup(); stdin.destroy(); stdout.destroy();
    await rm(directory, { recursive: true, force: true });
  }
});

test("le terminal retrouve le bilan enregistré et n'exécute un plan qu'après /build autorisé", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-ui-build-"));
  const storage = createSessionStore(directory); const session = await storage.resetSession("build-project");
  session.assistantId = "test";
  session.savedPlan = { task: { id: "prepared-plan", kind: "plan", objective: "Créer le module", startedAt: "2026-10-02", decisions: [], remaining: ["Créer le module", "Tester"], changedFiles: [], checks: [] }, status: "completed", message: "Plan validé", finishedAt: "2026-10-02" };
  session.lastTask = { task: { id: "last-work", objective: "Corriger le test", startedAt: "2026-10-02", decisions: [], remaining: [], changedFiles: ["test.ts"], checks: ["OK : npm test"] }, status: "completed", message: "Correction testée et conservée", finishedAt: "2026-10-02" };
  await storage.saveSession(session);
  const stdin = new TerminalInput(); const stdout = new TerminalOutput(); let frame = ""; let calls = 0;
  stdout.on("data", (chunk: Buffer) => { if (chunk.length > 20) frame = cleanTerminalText(chunk.toString()); });
  const client = { models: async () => [] } as unknown as PinAiClient;
  const agent: typeof import("../src/opencode/agent.js").runAgent = async (_client, current, prompt, _workspace, mode, _hooks, _signal, options) => {
    assert.equal(options?.build, true); assert.equal(mode, "workspace"); assert.match(prompt, /Exécute le plan/);
    assert.equal(current.savedPlan?.task.id, "prepared-plan"); calls++;
    return { message: "Exécution demandée", status: "completed", remainingPercent: null, taskId: "built-task", verification: [] };
  };
  const instance = render(React.createElement(App, { client, workspace: "build-project", initialMode: "read-only", storage, agent }), { stdin: stdin as unknown as NodeJS.ReadStream, stdout: stdout as unknown as NodeJS.WriteStream, stderr: stdout as unknown as NodeJS.WriteStream, exitOnCtrlC: false, patchConsole: false, debug: true });
  const send = async (value: string) => { stdin.write(value); await delay(120); stdin.write("\r"); };
  try {
    await waitFor(() => frame.includes("Plan prêt"));
    await send("/task"); await waitFor(() => frame.includes("OK : npm test"));
    stdin.write("\u001b[5~"); await waitFor(() => frame.includes("Correction testée et conservée"));
    await send("/build"); await waitFor(() => frame.includes("read-only interdit")); assert.equal(calls, 0);
    stdin.write("\u0015"); await delay(100);
    await send("/mode workspace"); await waitFor(() => frame.includes("Mode : workspace"));
    await send("/build"); await waitFor(() => calls === 1 && frame.includes("Exécution demandée"));
  } finally {
    instance.unmount(); instance.cleanup(); stdin.destroy(); stdout.destroy();
    await rm(directory, { recursive: true, force: true });
  }
});
