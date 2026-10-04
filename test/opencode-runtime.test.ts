import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { startEngine } from "../src/opencode/runtime.js";

test("le moteur redémarre sur un port explicite et ferme son serveur avant le nettoyage", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-engine-runtime-"));
  const executable = fileURLToPath(new URL("./fixtures/opencode-server.mjs", import.meta.url));
  try {
    for (let index = 0; index < 2; index++) {
      const engine = await startEngine({ directory, workspace: directory, config: {}, executable });
      try {
        const result = await engine.request<{ pid: number; port: number }>("/probe");
        assert.equal(String(result.port), new URL(engine.url).port);
        assert.notEqual(result.port, 4096);
        assert.ok(result.pid > 0);
        assert.equal((await fetch(engine.url)).status, 401);
      } finally { await engine.close(); }
      await assert.rejects(() => fetch(engine.url));
    }
  } finally { await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
