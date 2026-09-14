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
    await delay(150);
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
