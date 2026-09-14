import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { previewChanges, undoChanges } from "../src/changes.js";
import { executeTool, type ToolContext } from "../src/tools.js";
import { runProcess } from "../src/process.js";

async function fixture(action: (context: ToolContext, call: (tool: string, arguments_: Record<string, unknown>) => Promise<string>) => Promise<void>) {
  const workspace = await mkdtemp(join(tmpdir(), "pincode-reliability-"));
  const context: ToolContext = { workspace, taskId: randomUUID(), mode: "workspace", confirm: async () => true, activity: () => undefined };
  try { await action(context, (tool, arguments_) => executeTool({ type: "tool", tool, arguments: arguments_ }, context)); }
  finally { await rm(workspace, { recursive: true, force: true }); }
}

test("les écritures exigent une lecture de la version courante", () => fixture(async (context, call) => {
  const file = join(context.workspace, "existing.txt");
  await writeFile(file, "user content");
  await assert.rejects(call("write_file", { path: "existing.txt", content: "overwrite", overwrite: true }), /Lis d'abord/);
  await call("read_file", { path: "existing.txt" });
  await writeFile(file, "external edit");
  await assert.rejects(call("edit_file", { path: "existing.txt", old_text: "external", new_text: "bad" }), /Conflit/);
  await assert.rejects(call("write_file", { path: "existing.txt", content: "bad", overwrite: true }), /Conflit/);
  assert.equal(await readFile(file, "utf8"), "external edit");
  await call("read_file", { path: "existing.txt" });
  await call("edit_file", { path: "existing.txt", old_text: "external", new_text: "approved" });
  assert.equal(await readFile(file, "utf8"), "approved edit");
  assert.deepEqual((await readdir(context.workspace)).filter((name) => name.startsWith(".pincode-write-")), []);
}));

test("l'annulation préserve les modifications préexistantes, les fichiers étrangers et les conflits", () => fixture(async (context, call) => {
  await writeFile(join(context.workspace, "dirty.txt"), "uncommitted user work");
  await writeFile(join(context.workspace, "unrelated.txt"), "keep me");
  await call("read_file", { path: "dirty.txt" });
  await call("edit_file", { path: "dirty.txt", old_text: "work", new_text: "work plus task" });
  await call("write_file", { path: "created.txt", content: "task created" });
  await call("write_file", { path: "conflict.txt", content: "task created" });
  await writeFile(join(context.workspace, "conflict.txt"), "later user edit");
  const preview = await previewChanges(context.workspace, context.taskId!);
  assert.equal(preview.find((entry) => entry.path === "dirty.txt")?.status, "ready");
  assert.equal(preview.find((entry) => entry.path === "conflict.txt")?.status, "conflict");
  assert.match(preview.find((entry) => entry.path === "dirty.txt")!.diff, /uncommitted user work/);
  const result = await undoChanges(context.workspace, context.taskId!, async () => true);
  assert.deepEqual(result.restored.sort(), ["created.txt", "dirty.txt"]);
  assert.deepEqual(result.conflicts, ["conflict.txt"]);
  assert.equal(await readFile(join(context.workspace, "dirty.txt"), "utf8"), "uncommitted user work");
  assert.equal(await readFile(join(context.workspace, "unrelated.txt"), "utf8"), "keep me");
  assert.equal(await readFile(join(context.workspace, "conflict.txt"), "utf8"), "later user edit");
  await assert.rejects(readFile(join(context.workspace, "created.txt")), { code: "ENOENT" });
}));

test("refuser l'annulation ne modifie aucun fichier", () => fixture(async (context, call) => {
  await call("write_file", { path: "created.txt", content: "retained" });
  const result = await undoChanges(context.workspace, context.taskId!, async () => false);
  assert.deepEqual(result.skipped, ["created.txt"]);
  assert.equal(await readFile(join(context.workspace, "created.txt"), "utf8"), "retained");
}));

test("le patch vérifie toutes les cibles avant d'écrire et refuse les métadonnées dangereuses", () => fixture(async (context, call) => {
  await call("write_file", { path: "a.txt", content: "before\n" });
  const patch = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-before\n+after\n";
  await call("apply_patch", { patch });
  assert.equal(await readFile(join(context.workspace, "a.txt"), "utf8"), "after\n");
  await assert.rejects(call("apply_patch", { patch: "diff --git a/a.txt b/new.txt\nsimilarity index 100%\nrename from a.txt\nrename to new.txt\n" }), /non pris en charge/);
  await assert.rejects(call("apply_patch", { patch: "--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-after\n+wrong\n--- a/.git/config\n+++ b/.git/config\n@@ -1 +1 @@\n-old\n+new\n" }), /\.git/);
  assert.equal(await readFile(join(context.workspace, "a.txt"), "utf8"), "after\n");
  await writeFile(join(context.workspace, "a.txt"), "external\n");
  await assert.rejects(call("apply_patch", { patch }), /Conflit/);
}));

test("les liens et jonctions ne permettent pas d'échapper au projet", () => fixture(async (context, call) => {
  const outside = await mkdtemp(join(tmpdir(), "pincode-outside-"));
  try {
    await writeFile(join(outside, "secret.txt"), "not readable");
    await symlink(outside, join(context.workspace, "escape"), process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(call("read_file", { path: "escape/secret.txt" }), /dehors du projet/);
    await assert.rejects(call("write_file", { path: "escape/created.txt", content: "bad" }), /dehors du projet/);
    await assert.rejects(call("list_files", { path: "escape" }), /dehors du projet/);
    await assert.rejects(call("search", { path: "escape", query: "not readable" }), /dehors du projet/);
    assert.doesNotMatch(await call("find_files", { pattern: "*" }), /secret\.txt/);
    await mkdir(join(context.workspace, ".git"));
    await writeFile(join(context.workspace, ".git", "config"), "private");
    await symlink(join(context.workspace, ".git"), join(context.workspace, "git-alias"), process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(call("read_file", { path: "git-alias/config" }), /\.git/);
    await assert.rejects(call("write_file", { path: ".env.local", content: "secret" }), /secrets/);
  } finally { await rm(join(context.workspace, "escape"), { force: true, recursive: true }); await rm(outside, { recursive: true, force: true }); }
}));

test("lecture paginée au-delà de 5 000 lignes et reprise des lignes longues", () => fixture(async (context, call) => {
  await writeFile(join(context.workspace, "large.txt"), Array.from({ length: 12_000 }, (_, index) => `line ${index + 1} ${"x".repeat(30)}`).join("\n"));
  const later = await call("read_file", { path: "large.txt", start: 10_000, end: 10_001 });
  assert.match(later, /10000: line 10000/);
  assert.match(later, /"start":10002/);
  assert.match(later, /sha256=[a-f0-9]{64}/);
  await writeFile(join(context.workspace, "long.txt"), `${"a".repeat(30_000)}TAIL`);
  const first = await call("read_file", { path: "long.txt" });
  assert.ok(first.length < 25_000);
  const column = Number(/"column":(\d+)/.exec(first)?.[1]);
  assert.ok(column > 20_000);
  assert.match(await call("read_file", { path: "long.txt", column }), /TAIL/);
}));

test("list et find sont paginés ; le repli de search filtre les secrets", () => fixture(async (context, call) => {
  await mkdir(join(context.workspace, "src"));
  await writeFile(join(context.workspace, "src", "a.ts"), "find-this");
  await writeFile(join(context.workspace, "b.ts"), "find-this");
  await writeFile(join(context.workspace, ".env"), "find-this NEVER");
  await writeFile(join(context.workspace, "private.pem"), "find-this NEVER");
  const listing = await call("list_files", { limit: 1 });
  assert.match(listing, /offset=1/);
  assert.doesNotMatch(listing, /\.env|private.pem/);
  const found = await call("find_files", { pattern: "**/*.ts", limit: 1 });
  assert.match(found, /offset=1/);
  assert.match(await call("find_files", { pattern: "**/*.ts", offset: 1 }), /a\.ts/);
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = "";
    const output = await call("search", { query: "find-this" });
    assert.match(output, /rg indisponible/);
    assert.match(output, /a\.ts:1:find-this/);
    assert.doesNotMatch(output, /NEVER/);
  } finally { process.env.PATH = oldPath; }
}));

test("les instructions AGENTS imbriquées sont jointes au fichier concerné", () => fixture(async (context, call) => {
  await mkdir(join(context.workspace, "src"));
  await writeFile(join(context.workspace, "AGENTS.md"), "Root instructions");
  await writeFile(join(context.workspace, "src", "AGENTS.md"), "Nested instructions");
  await writeFile(join(context.workspace, "src", "a.txt"), "text");
  const result = await call("read_file", { path: "src/a.txt" });
  assert.match(result, /Root instructions/);
  assert.match(result, /Nested instructions/);
}));

test("deux tâches ayant lu la même version ne peuvent pas écraser leurs modifications", () => fixture(async (context, call) => {
  await writeFile(join(context.workspace, "shared.txt"), "original");
  const second: ToolContext = { ...context, taskId: randomUUID() };
  await call("read_file", { path: "shared.txt" });
  await executeTool({ type: "tool", tool: "read_file", arguments: { path: "shared.txt" } }, second);
  const results = await Promise.allSettled([
    call("write_file", { path: "shared.txt", content: "first", overwrite: true }),
    executeTool({ type: "tool", tool: "write_file", arguments: { path: "shared.txt", content: "second", overwrite: true } }, second),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.match(String((results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason), /Conflit/);
  assert.ok(["first", "second"].includes(await readFile(join(context.workspace, "shared.txt"), "utf8")));
}));

test("git diff en lecture seule masque aussi les secrets déjà suivis", () => fixture(async (context) => {
  const git = async (args: string[]) => {
    const result = await runProcess("git", args, { cwd: context.workspace });
    assert.equal(result.code, 0, result.stderr);
  };
  await git(["init", "--quiet"]);
  await writeFile(join(context.workspace, ".env"), "TOKEN=old\n");
  await writeFile(join(context.workspace, "visible.txt"), "old\n");
  await git(["add", ".env", "visible.txt"]);
  await git(["-c", "user.name=PinCode Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "-m", "fixture"]);
  await writeFile(join(context.workspace, ".env"), "TOKEN=TOP-SECRET\n");
  await writeFile(join(context.workspace, "visible.txt"), "public change\n");
  const result = await executeTool({ type: "tool", tool: "run_command", arguments: { command: "git diff" } }, { ...context, mode: "read-only", confirm: async () => { throw new Error("inspection must not request approval"); } });
  assert.match(result, /Exit code: 0/);
  assert.match(result, /public change/);
  assert.doesNotMatch(result, /TOP-SECRET|TOKEN=old/);
  await assert.rejects(executeTool({ type: "tool", tool: "run_command", arguments: { command: "rg TOKEN .env" } }, { ...context, mode: "read-only" }));
}));
