import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import open from "open";
import type { Config } from "./config.js";
import { clearTokens, readTokens, writeTokens, type StoredTokens } from "./token-store.js";

export function createPkce() {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export async function login(config: Config): Promise<StoredTokens> {
  const pkce = createPkce();
  const state = randomBytes(24).toString("base64url");
  const result = await new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close();
      callback();
    };
    const server = createServer((request, response) => {
      const url = new URL(request.url || "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") { response.writeHead(404).end(); return; }
      if (url.searchParams.get("state") !== state) {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end("État OAuth invalide. Retournez dans le terminal.");
        finish(() => reject(new Error("Le state OAuth ne correspond pas."))); return;
      }
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      if (error || !code) {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end("Autorisation refusée. Vous pouvez fermer cette fenêtre.");
        finish(() => reject(new Error(error === "access_denied" ? "Autorisation refusée." : "Code OAuth absent."))); return;
      }
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end("<!doctype html><meta charset=utf-8><title>PinCode connecté</title><style>body{font:18px system-ui;padding:48px;background:#f7f5ef;color:#35251c}</style><h1>PinCode est connecté.</h1><p>Vous pouvez fermer cette fenêtre et revenir dans le terminal.</p>");
      const address = server.address();
      if (!address || typeof address === "string") { finish(() => reject(new Error("Port OAuth introuvable."))); return; }
      const redirectUri = `http://127.0.0.1:${address.port}/callback`;
      finish(() => resolve({ code, redirectUri }));
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", async () => {
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("Impossible d'ouvrir le callback OAuth."));
      const redirectUri = `http://127.0.0.1:${address.port}/callback`;
      const authorize = new URL("/oauth/authorize", config.baseUrl);
      authorize.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: redirectUri, response_type: "code", code_challenge: pkce.challenge, code_challenge_method: "S256", scope: "ai.generate profile.read", state }).toString();
      await open(authorize.toString()).catch(() => undefined);
      process.stdout.write(`Ouvrez cette adresse si le navigateur ne démarre pas :\n${authorize}\n`);
    });
    const timer = setTimeout(() => finish(() => reject(new Error("La connexion OAuth a expiré."))), 5 * 60_000);
    timer.unref();
  });
  const response = await fetch(new URL("/api/oauth/token", config.baseUrl), {
    method: "POST",
    body: new URLSearchParams({ grant_type: "authorization_code", client_id: config.clientId, code: result.code, redirect_uri: result.redirectUri, code_verifier: pkce.verifier }),
  });
  const body = await response.json() as Record<string, unknown>;
  if (!response.ok) throw new Error(String(body.error_description || "Connexion PinAI impossible."));
  const tokens = tokenResponse(body);
  await writeTokens(config, tokens);
  return tokens;
}

function tokenResponse(body: Record<string, unknown>): StoredTokens {
  if (typeof body.access_token !== "string" || typeof body.refresh_token !== "string" || typeof body.expires_in !== "number") throw new Error("Réponse OAuth PinAI invalide.");
  return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt: Date.now() + body.expires_in * 1000, scope: typeof body.scope === "string" ? body.scope : "" };
}

export async function accessToken(config: Config) {
  const current = await readTokens(config);
  if (!current) throw new Error("Vous n'êtes pas connecté. Lancez `pincode login`.");
  if (current.expiresAt > Date.now() + 60_000) return current.accessToken;
  const response = await fetch(new URL("/api/oauth/token", config.baseUrl), { method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", client_id: config.clientId, refresh_token: current.refreshToken }) });
  const body = await response.json() as Record<string, unknown>;
  if (!response.ok) { await clearTokens(config); throw new Error("Votre session PinAI a expiré. Relancez `pincode login`."); }
  const next = tokenResponse(body);
  await writeTokens(config, next);
  return next.accessToken;
}

export async function logout(config: Config) {
  const tokens = await readTokens(config);
  if (tokens) await fetch(new URL("/api/oauth/revoke", config.baseUrl), { method: "POST", body: new URLSearchParams({ token: tokens.refreshToken, client_id: config.clientId }) }).catch(() => undefined);
  await clearTokens(config);
}
