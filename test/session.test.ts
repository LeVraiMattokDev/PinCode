import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createSessionStore, SessionConflictError, sessionTitle } from "../src/session.js";
import { withFileLock } from "../src/file-lock.js";

test("les fenêtres concurrentes ne peuvent pas écraser une même révision", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-session-lock-"));
  try {
    const first = createSessionStore(directory);
    const second = createSessionStore(directory);
    const initial = await first.resetSession("project");
    const other = await second.loadSession("project");
    initial.messages.push({ role: "user", content: "Première fenêtre" });
    other.messages.push({ role: "user", content: "Deuxième fenêtre" });
    const results = await Promise.allSettled([first.saveSession(initial), second.saveSession(other)]);
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    const failure = results.find((result) => result.status === "rejected");
    assert.ok(failure?.status === "rejected" && failure.reason instanceof SessionConflictError);
    const saved = await first.loadSession("project");
    assert.equal(saved.revision, 2);
    assert.equal(saved.messages.length, 1);
    const loser = results[0]!.status === "rejected" ? initial : other;
    const fork = await first.forkSession(loser);
    assert.notEqual(fork.id, saved.id);
    assert.deepEqual(fork.messages, loser.messages);
    assert.equal((await first.listSessions("project")).length, 2);
    assert.deepEqual((await first.resumeSession("project", saved.id)).messages, saved.messages);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("le brouillon, le modèle explicite et l'état de tâche survivent à la reprise", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-session-draft-"));
  try {
    const store = createSessionStore(directory);
    const session = await store.loadSession("project");
    session.assistantId = "selected-model"; session.assistantName = "Mon modèle"; session.effort = "high";
    session.draft = "Un brouillon\nsur deux lignes"; session.title = "Corriger la recherche";
    session.promptHistory = ["Première consigne", "/model Mon modèle"];
    session.messages = [{ role: "user", content: "Retrouver le café" }];
    session.activeTask = { id: "task", objective: "Recherche", startedAt: new Date().toISOString(), decisions: ["conserver les accents"], remaining: ["tester"], changedFiles: ["src/search.ts"], checks: [] };
    session.lastTaskId = "task";
    await store.saveSession(session);
    const restored = await createSessionStore(directory).loadSession("project");
    assert.deepEqual(restored, session);
    assert.equal(sessionTitle(restored), "Corriger la recherche");
    assert.equal((await store.listSessions("project", "CAFÉ"))[0]?.id, session.id);
    assert.equal((await store.listSessions("project", "recherche"))[0]?.id, session.id);
    assert.deepEqual(await store.listSessions("different-project"), []);
    const fresh = await store.resetSession("project");
    assert.equal(fresh.assistantId, undefined, "le stockage ne choisit jamais de modèle automatiquement");
    await assert.rejects(store.resumeSession("project", ""), /ambigu/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("les anciennes sessions migrent et une archive plus récente répare une reprise interrompue", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-session-legacy-"));
  try {
    const key = createHash("sha256").update("project").digest("hex").slice(0, 20);
    const activePath = join(directory, `${key}.json`);
    const legacy = { id: "legacy", workspace: "project", createdAt: "2025-01-01", updatedAt: "2025-01-01", messages: [{ role: "user", content: "ancienne demande" }] };
    await writeFile(activePath, JSON.stringify(legacy));
    const store = createSessionStore(directory);
    const session = await store.loadSession("project");
    await store.saveSession(session);
    assert.equal(session.revision, 1);
    await writeFile(activePath, JSON.stringify(legacy));
    assert.equal((await store.loadSession("project")).revision, 1);
    assert.equal((await store.listSessions("project"))[0]?.revision, 1);
    assert.equal((await readdir(directory)).some((name) => name.endsWith(".tmp") || name.endsWith(".lock")), false);
    await writeFile(activePath, "{invalid");
    await assert.rejects(store.loadSession("project"), SyntaxError);
    assert.equal(await readFile(activePath, "utf8"), "{invalid");
    const replacement = await store.resetSession("project");
    assert.equal((await store.loadSession("project")).id, replacement.id);
    const backup = (await readdir(directory)).find((name) => name.includes(".unreadable."));
    assert.ok(backup);
    assert.equal(await readFile(join(directory, backup), "utf8"), "{invalid");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("les sauvegardes d'une même instance restent ordonnées", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-session-queue-"));
  try {
    const store = createSessionStore(directory);
    const session = await store.loadSession("project");
    await Promise.all(Array.from({ length: 10 }, () => store.saveSession(session)));
    assert.equal(session.revision, 10);
    assert.equal((await store.loadSession("project")).revision, 10);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("le verrou sérialise les actions et se libère même après une erreur", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-file-lock-"));
  try {
    const lock = join(directory, "nested", "test.lock");
    const order: string[] = [];
    await Promise.all([
      withFileLock(lock, async () => { order.push("start-a"); await new Promise((resolve) => setTimeout(resolve, 30)); order.push("end-a"); }),
      withFileLock(lock, async () => { order.push("start-b"); order.push("end-b"); }),
    ]);
    assert.equal(order[0]!.replace("start-", ""), order[1]!.replace("end-", ""));
    await assert.rejects(withFileLock(lock, async () => { throw new Error("boom"); }), /boom/);
    assert.equal(await withFileLock(lock, async () => "ok"), "ok");
    await mkdir(join(directory, "dead"));
    const dead = join(directory, "dead", "session.lock");
    await writeFile(dead, JSON.stringify({ pid: 2147483647 }));
    assert.equal(await withFileLock(dead, async () => "recovered"), "recovered");
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test("un bilan endommagé est conservé et ne fait pas planter le rendu d'une session", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-session-report-"));
  try {
    const key = createHash("sha256").update("project").digest("hex").slice(0, 20);
    const file = join(directory, `${key}.json`);
    const broken = JSON.stringify({ id: "old", workspace: "project", createdAt: "date", updatedAt: "date", messages: [], lastTask: { task: { remaining: null }, status: "completed" } });
    await writeFile(file, broken);
    const store = createSessionStore(directory);
    await assert.rejects(store.loadSession("project"), /Session invalide/);
    assert.equal(await readFile(file, "utf8"), broken);
    await store.resetSession("project");
    const backup = (await readdir(directory)).find((name) => name.includes(".unreadable."));
    assert.ok(backup); assert.equal(await readFile(join(directory, backup), "utf8"), broken);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
