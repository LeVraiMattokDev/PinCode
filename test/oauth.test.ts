import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { createPkce } from "../src/oauth.js";

test("PKCE produit un verifier fort et son challenge S256", () => {
  const pair = createPkce();
  assert.match(pair.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.equal(pair.challenge, createHash("sha256").update(pair.verifier).digest("base64url"));
});
