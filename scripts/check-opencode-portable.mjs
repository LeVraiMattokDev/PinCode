import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Exercise the shipped CLI and native engine without any real credential or model. */
export async function checkOpenCodePortable({ temporary, portable, executable, cli, nodeArgs, options, run }) {
  const workspace = join(temporary, "projet test é");
  await mkdir(workspace);
  await writeFile(join(workspace, "probe.txt"), "portable-native-probe");
  const mockCredentials = join(portable, "test-credentials.cjs");
  // Only this isolated child replaces keytar's in-memory read method. The
  // shipped files and the user's real credential store are never modified.
  await writeFile(mockCredentials, `const keytar = require(${JSON.stringify(join(portable, "node_modules/keytar"))}); keytar.getPassword = async () => 'portable-test-only';\n`);
  const errors = [];
  let calls = 0;
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.headers.authorization, "Bearer portable-test-only");
      if (request.url === "/api/v1/models") { response.end(JSON.stringify({ data: [{ id: "test-model", name: "Test" }] })); return; }
      if (request.url === "/api/v1/pincode/telemetry") { response.writeHead(204).end(); return; }
      assert.equal(request.url, "/api/v1/responses");
      let raw = ""; for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      calls++;
      assert.equal(body.assistant_id, "test-model");
      if (calls === 1 || calls === 2) {
        const name = calls === 1 ? "pincode_read_file" : "pincode_finish";
        assert.ok(body.tools.some((tool) => tool.function.name === name));
        if (calls === 2) assert.match(JSON.stringify(body.input), /portable-native-probe/);
        response.end(JSON.stringify({ finish_reason: "tool_calls", tool_calls: [{ id: `portable_${calls}`, type: "function", function: {
          name, arguments: JSON.stringify(calls === 1 ? { path: "probe.txt" } : { message: "Portable vérifié.", status: "completed" }),
        } }] }));
      } else {
        assert.fail("Unexpected extra model request after finish");
        response.end(JSON.stringify({ output_text: "Portable vérifié.", finish_reason: "stop" }));
      }
    } catch (error) { errors.push(error); response.writeHead(400).end(JSON.stringify({ error: { message: String(error) } })); }
  });
  try {
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    const result = await run(executable, [...nodeArgs, "--require", mockCredentials, cli, "exec", "--model", "test-model", "--cwd", workspace, "--json", "--", "Lis probe.txt et termine."], {
      ...options, timeout: 60_000, env: { ...options.env, PINAI_URL: `http://127.0.0.1:${address.port}` },
    });
    assert.deepEqual(errors, []);
    const answer = JSON.parse(result.stdout);
    assert.equal(answer.status, "completed"); assert.equal(calls, 2);
    assert.match(answer.message, /Portable vérifié/);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}
