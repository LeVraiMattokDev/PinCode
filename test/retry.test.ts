import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { fetchGeneration } from "../src/retry.js";

const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

test("429 attend Retry-After et reprend exactement la même requête", async () => {
  let calls = 0;
  const waits: number[] = [];
  const notices: string[] = [];
  globalThis.fetch = async (_url, init) => {
    assert.equal(init?.body, "same-task");
    return ++calls === 1 ? new Response("busy", { status: 429, headers: { "Retry-After": "21" } }) : new Response("ok");
  };
  const result = await fetchGeneration(new URL("https://example.test"), { body: "same-task", method: "POST" }, (message) => notices.push(message), async (ms) => { waits.push(ms); });
  assert.equal(await result.text(), "ok");
  assert.deepEqual(waits, [21_000]);
  assert.match(notices[0]!, /21 s/);
});

test("un refus persistant est borné à trois reprises", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(null, { status: 429, headers: { "Retry-After": "1" } }); };
  assert.equal((await fetchGeneration(new URL("https://example.test"), {}, undefined, async () => {})).status, 429);
  assert.equal(calls, 4);
});

test("une annulation pendant l'attente empêche la reprise", async () => {
  const abort = new AbortController();
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response(null, { status: 429 }); };
  await assert.rejects(() => fetchGeneration(new URL("https://example.test"), { signal: abort.signal }, undefined, async () => { abort.abort(); }), /abort/i);
  assert.equal(calls, 1);
});

test("les erreurs autres que 429 et les attentes excessives ne sont pas rejouées", async () => {
  for (const status of [200, 401, 402, 500, 429]) {
    let calls = 0;
    globalThis.fetch = async () => { calls++; return new Response(null, { status, headers: { "Retry-After": "999" } }); };
    assert.equal((await fetchGeneration(new URL("https://example.test"), {}, undefined, async () => { assert.fail("ne doit pas attendre"); })).status, status);
    assert.equal(calls, 1);
  }
});
