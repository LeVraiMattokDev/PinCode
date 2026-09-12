import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { executeTool } from "../src/tools.js";

test("edit_file refuse les cibles ambiguës et conserve le reste du fichier", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "pincode-edit-test-"));
  const context = { workspace, mode: "workspace" as const, confirm: async () => true, activity: () => undefined };
  try {
    await executeTool({ type: "tool", tool: "write_file", arguments: { path: "a.txt", content: "avant\nx x\naprès" } }, context);
    const request = { type: "tool" as const, tool: "edit_file", arguments: { path: "a.txt", old_text: "x", new_text: "y" } };
    await assert.rejects(() => executeTool(request, context), /Plusieurs occurrences/);
    await assert.rejects(() => executeTool({ ...request, arguments: { ...request.arguments, old_text: "absent" } }, context), /n'existe pas/);
    await assert.rejects(() => executeTool(request, { ...context, mode: "read-only" }), /lecture seule/);
    await executeTool({ ...request, arguments: { ...request.arguments, old_text: "x x" } }, context);
    assert.equal(await readFile(join(workspace, "a.txt"), "utf8"), "avant\ny\naprès");
  } finally { await rm(workspace, { recursive: true, force: true }); }
});

test("write_file crée les dossiers parents et le fichier demandé", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "pincode-write-test-"));
  try {
    const result = await executeTool(
      { type: "tool", tool: "write_file", arguments: { path: "pincodetest/index.html", content: "<h1>PinCode</h1>" } },
      { workspace, mode: "workspace", confirm: async () => true, activity: () => undefined },
    );
    assert.equal(result, join("Fichier créé : pincodetest", "index.html"));
    assert.equal(await readFile(join(workspace, "pincodetest", "index.html"), "utf8"), "<h1>PinCode</h1>");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("write_file ne remplace jamais silencieusement un fichier existant", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "pincode-write-test-"));
  const request = { type: "tool" as const, tool: "write_file", arguments: { path: "index.html", content: "initial" } };
  const context = { workspace, mode: "workspace" as const, confirm: async () => true, activity: () => undefined };
  try {
    await executeTool(request, context);
    await assert.rejects(() => executeTool({ ...request, arguments: { ...request.arguments, content: "remplacé" } }, context), /existe déjà/i);
    assert.equal(await readFile(join(workspace, "index.html"), "utf8"), "initial");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("write_file peut remplacer explicitement un fichier déjà inspecté", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "pincode-write-test-"));
  const context = { workspace, mode: "workspace" as const, confirm: async () => true, activity: () => undefined };
  try {
    await executeTool({ type: "tool", tool: "write_file", arguments: { path: "index.html", content: "initial" } }, context);
    await executeTool({ type: "tool", tool: "write_file", arguments: { path: "index.html", content: "amélioré", overwrite: true } }, context);
    assert.equal(await readFile(join(workspace, "index.html"), "utf8"), "amélioré");
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
