import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { disableWindowsLaunchers, isPinCodePackage, verifiedPortableRoot } from "../src/uninstall.js";

test("la désinstallation exige le marqueur d'un paquet PinCode", async () => {
  const parent = await mkdtemp(join(tmpdir(), "pincode-uninstall-test-"));
  const root = join(parent, "PinCode");
  const runtime = join(root, "runtime");
  await mkdir(runtime, { recursive: true });

  try {
    await assert.rejects(verifiedPortableRoot(join(runtime, "node"), parent), /installation portable PinCode introuvable/i);
    await writeFile(join(root, ".pincode-portable.json"), JSON.stringify({ product: "PinCode" }));
    assert.equal(await verifiedPortableRoot(join(runtime, "node"), parent), root);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("une installation npm de PinCode est reconnue sans marqueur portable", async () => {
  const parent = await mkdtemp(join(tmpdir(), "pincode-npm-test-"));
  const root = join(parent, "package");
  const dist = join(root, "dist");
  await mkdir(dist, { recursive: true });
  try {
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "@pinai/pincode" }));
    assert.equal(await isPinCodePackage(join(dist, "cli.js")), true);
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "autre-paquet" }));
    assert.equal(await isPinCodePackage(join(dist, "cli.js")), false);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("les lanceurs portables Windows sont retirés immédiatement", async () => {
  const root = await mkdtemp(join(tmpdir(), "pincode-launchers-test-"));
  try {
    await Promise.all([
      writeFile(join(root, "pincode.cmd"), "launcher"),
      writeFile(join(root, "pincode.ps1"), "launcher"),
    ]);
    await disableWindowsLaunchers([root]);
    await assert.rejects(() => readFile(join(root, "pincode.cmd")), { code: "ENOENT" });
    await assert.rejects(() => readFile(join(root, "pincode.ps1")), { code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
