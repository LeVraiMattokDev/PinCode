import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { executeTool } from "../src/tools.js";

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
