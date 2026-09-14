import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { McpTools, mcpConfigSchema } from "../src/mcp.js";

const configured = async () => mcpConfigSchema.parse({ servers: [{ name: "test", transport: "stdio", command: process.execPath, args: [fileURLToPath(new URL("./fixtures/mcp-server.mjs", import.meta.url))] }] }).servers;
test("MCP négocie, liste et appelle un vrai serveur stdio après deux confirmations", async () => {
  const confirmations: string[] = [];
  const mcp = new McpTools({ workspace: process.cwd(), mode: "workspace", activity: () => undefined, confirm: async (q) => { confirmations.push(q); return true; } }, configured);
  try {
    assert.equal(await mcp.list(), "test");
    assert.equal(confirmations.length, 0);
    assert.match(await mcp.list("test"), /echo/);
    assert.match(await mcp.call("test", "echo", { text: "bonjour" }), /bonjour/);
    assert.equal(confirmations.length, 2);
    await assert.rejects(() => mcp.call("test", "unknown", {}), /Listez/);
  } finally { await mcp.close(); }
});
test("MCP ne se lance pas en lecture seule ou sans accord", async () => {
  const context = { workspace: process.cwd(), mode: "read-only" as const, activity: () => undefined, confirm: async () => true };
  const readOnly = new McpTools(context, configured);
  await assert.rejects(() => readOnly.list("test"), /lecture seule/);
  const refused = new McpTools({ ...context, mode: "workspace", confirm: async () => false }, configured);
  await assert.rejects(() => refused.list("test"), /refusée/);
});
