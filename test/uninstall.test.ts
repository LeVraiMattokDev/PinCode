import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifiedPortableRoot } from "../src/uninstall.js";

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
