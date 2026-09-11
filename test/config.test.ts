import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeBaseUrl } from "../src/config.js";

test("PinAI utilise HTTPS hors du développement local", () => {
  assert.equal(normalizeBaseUrl("https://ai.pinstudio.ch/"), "https://ai.pinstudio.ch");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:3000/"), "http://127.0.0.1:3000");
  assert.throws(() => normalizeBaseUrl("http://pinai.example"), /HTTPS/);
});
