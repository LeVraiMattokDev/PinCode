import assert from "node:assert/strict";
import { test } from "node:test";
import { completion, nativeRequest, nativeResponse, type NativeContext } from "../src/opencode/provider.js";
import { engineConfig, engineEnvironment } from "../src/opencode/config.js";
import { nativeCatalog } from "../src/opencode/catalog.js";

const context: NativeContext = { assistantId: "allowed-model", taskId: "task", sessionId: "session", effort: "high", instructions: "Current task" };
const call = { id: "call-1", type: "function", function: { name: "pincode_read_file", arguments: '{"path":"file.ts"}' } };

test("le fournisseur natif conserve appels, résultats, modèle explicite, effort, tâche et session", () => {
  const { body, stream } = nativeRequest({ model: "selected", stream: true, max_tokens: 50_000, messages: [
    { role: "system", content: [{ type: "text", text: "System" }] }, { role: "user", content: "Inspect" },
    { role: "assistant", content: null, tool_calls: [call] }, { role: "tool", content: "", tool_call_id: call.id },
  ] }, context);
  assert.equal(stream, true);
  assert.equal(body.assistant_id, "allowed-model"); assert.equal(body.effort, "high");
  assert.equal(body.session_id, "session"); assert.equal(body.pincode_task_id, "task");
  assert.equal(body.max_output_tokens, 8192); assert.equal(body.stream, false);
  assert.equal(body.instructions, "System\n\nCurrent task");
  assert.deepEqual(body.input[1]?.tool_calls, [call]);
  assert.equal(body.input[2]?.content, ""); assert.equal(body.input[2]?.tool_call_id, "call-1");
});

test("un changement de modèle implicite, une image ignorée ou un contexte excessif sont refusés", () => {
  assert.throws(() => nativeRequest({ model: "another", messages: [{ role: "user", content: "hello" }] }, context));
  assert.throws(() => nativeRequest({ model: "selected", messages: [{ role: "user", content: [{ type: "image_url", image_url: "https://example.invalid/image" }] }] }, context));
  assert.throws(() => nativeRequest({ model: "selected", messages: [{ role: "user", content: "x".repeat(400_000) }] }, context), /limite PinAI/);
});

test("aucun outil ne part depuis une réponse tronquée, vide, filtrée ou malformée", () => {
  assert.throws(() => nativeResponse({ output_text: "", tool_calls: [call], finish_reason: "length" }, 10), /tronquée/);
  assert.throws(() => nativeResponse({ output_text: "", finish_reason: "content_filter" }, 10), /filtrée/);
  assert.throws(() => nativeResponse({ output_text: " " }, 10), /vide/);
  assert.throws(() => nativeResponse({ tool_calls: [call, call] }, 10), /double/);
  assert.throws(() => nativeResponse({ tool_calls: [{ ...call, function: { ...call.function, arguments: '{"path":' } }] }, 10));
  assert.throws(() => nativeResponse({ tool_calls: [{ ...call, function: { ...call.function, arguments: "[]" } }] }, 10), /invalides/);
});

test("une réponse uniquement composée d'appels d'outils devient un flux OpenAI complet", () => {
  const result = nativeResponse({ tool_calls: [call], finish_reason: "tool_calls", usage: { remaining_percent: 50 } }, 300);
  const output = completion(result, "chatcmpl-test", true);
  const events = output.trim().split("\n\n");
  assert.equal(events.pop(), "data: [DONE]");
  const parsed = events.map((event) => JSON.parse(event.slice(6)));
  assert.deepEqual(parsed[0].choices[0].delta.tool_calls, [{ ...call, index: 0 }]);
  assert.equal(parsed[1].choices[0].finish_reason, "tool_calls");
  assert.equal(parsed[1].usage.prompt_tokens, 100);
});

test("OpenCode ne charge ni configuration étrangère ni outils contournant les permissions", () => {
  const config = engineConfig("http://127.0.0.1:1234", "local-only", "My model", 12);
  assert.deepEqual(config.permission, { "*": "deny", "pincode_*": "allow" });
  assert.equal(config.agent.pincode.steps, 12); assert.equal(config.share, "disabled");
  assert.deepEqual(config.enabled_providers, ["pinai"]);
  const env = engineEnvironment("/data", "/temp", config, "password", { OPENCODE_PERMISSION: '{"*":"allow"}', OPENCODE_CONFIG: "/untrusted", OPENCODE_EXPERIMENTAL: "true", NODE_OPTIONS: "--require bad", PATH: "/bin" });
  assert.equal(env.OPENCODE_PERMISSION, undefined); assert.equal(env.OPENCODE_CONFIG, undefined);
  assert.equal(env.OPENCODE_EXPERIMENTAL, undefined); assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.OPENCODE_DISABLE_PROJECT_CONFIG, "true"); assert.equal(env.OPENCODE_PURE, "true"); assert.equal(env.PATH, "/bin");
  const readOnly = nativeCatalog(true).map((tool) => tool.name);
  for (const name of ["edit_file", "write_file", "apply_patch", "mcp_call", "undo_changes"]) assert.ok(!readOnly.includes(name));
  const delegated = nativeCatalog(true, true).map((tool) => tool.name);
  for (const name of ["run_command", "delegate", "mcp_call"]) assert.ok(!delegated.includes(name));
});
