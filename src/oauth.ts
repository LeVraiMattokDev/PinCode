import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import open from "open";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { configDirectory } from "./config.js";
import { withFileLock } from "./file-lock.js";
import type { Config } from "./config.js";
import { clearApiKey, clearTokens, readApiKey, readTokens, writeTokens, type StoredTokens } from "./token-store.js";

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
    signal: AbortSignal.timeout(30_000),
    body: new URLSearchParams({ grant_type: "authorization_code", client_id: config.clientId, code: result.code, redirect_uri: result.redirectUri, code_verifier: pkce.verifier }),
  });
  const body = await response.json() as Record<string, unknown>;
  if (!response.ok) throw new Error(String(body.error_description || "Connexion PinAI impossible."));
  const tokens = tokenResponse(body);
  await tokenLock(config, () => writeTokens(config, tokens));
  return tokens;
}

function tokenResponse(body: Record<string, unknown>): StoredTokens {
  if (typeof body.access_token !== "string" || typeof body.refresh_token !== "string" || typeof body.expires_in !== "number") throw new Error("Réponse OAuth PinAI invalide.");
  return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt: Date.now() + body.expires_in * 1000, scope: typeof body.scope === "string" ? body.scope : "" };
}

const refreshes = new Map<string, Promise<string>>();
function credentialKey(config: Config) { return createHash("sha256").update(new URL(config.baseUrl).host).digest("hex"); }
async function tokenLock<T>(config: Config, action: () => Promise<T>): Promise<T> {
  await mkdir(configDirectory, { recursive: true, mode: 0o700 });
  return withFileLock(join(configDirectory, `oauth-${credentialKey(config)}.lock`), action, 25_000);
}
/**
 * L'identifiant à présenter au serveur, quelle que soit sa nature.
 *
 * Une clé API l'emporte sur une session OAuth quand les deux existent : elle a
 * été posée explicitement, alors qu'une session peut traîner d'un ancien
 * `pincode login`. Elle ne périme pas et ne se renouvelle pas, d'où le retour
 * immédiat — tout ce qui suit ne concerne que les jetons OAuth.
 *
 * Côté serveur, les deux arrivent dans le même en-tête `Authorization` et
 * `authenticateApiPrincipal` les distingue lui-même.
 */
export async function accessToken(config: Config): Promise<string> {
  const cle = await readApiKey(config);
  if (cle) return cle;

  const current = await readTokens(config);
  if (!current) throw new Error("Aucun accès enregistré. Lancez `pincode login`.");
  if (current.expiresAt > Date.now() + 60_000) return current.accessToken;
  const key = credentialKey(config);
  const pending = refreshes.get(key);
  if (pending) return pending;
  const refresh = (async () => {
    return tokenLock(config, async () => {
      // A second terminal may already have rotated the refresh credential.
      const latest = await readTokens(config);
      if (!latest) throw new Error("Vous n'êtes pas connecté. Lancez `pincode login`.");
      if (latest.expiresAt > Date.now() + 60_000) return latest.accessToken;
      const response = await fetch(new URL("/api/oauth/token", config.baseUrl), { method: "POST", signal: AbortSignal.timeout(20_000), body: new URLSearchParams({ grant_type: "refresh_token", client_id: config.clientId, refresh_token: latest.refreshToken }) });
      const body = await response.json().catch(() => ({})) as Record<string, unknown>;
      if (!response.ok) {
        if (isRevokedRefresh(response.status, body.error)) {
          await clearTokens(config);
          throw new Error("Votre session PinAI a expiré. Relancez `pincode login`.");
        }
        throw new Error("Connexion à PinAI momentanément impossible. Vos identifiants sont conservés ; réessayez dans un instant.");
      }
      const next = tokenResponse(body);
      await writeTokens(config, next);
      return next.accessToken;
    });
  })();
  refreshes.set(key, refresh);
  try { return await refresh; } finally { refreshes.delete(key); }
}

export function isRevokedRefresh(status: number, error: unknown) {
  return (status === 400 || status === 401) && error === "invalid_grant";
}

/** Enregistre une clé API et écarte la session OAuth, pour n'avoir qu'un accès. */
export async function connecterAvecCle(config: Config, cle: string) {
  const { writeApiKey, cleApiValide } = await import("./token-store.js");
  const valeur = cle.trim();
  if (!cleApiValide(valeur)) {
    throw new Error("Cette clé ne ressemble pas à une clé PinAI. Elle commence par « pinai_ » et se copie depuis la console, à sa création.");
  }
  await writeApiKey(config, valeur);
  // Deux accès valides pour un même serveur rendraient « qui suis-je »
  // ambigu, et la révocation de l'un sans effet visible.
  await logout(config).catch(() => undefined);
}

export async function logout(config: Config) {
  // Serialize with token rotation, so an in-flight refresh cannot sign back in
  // after logout or overwrite a newly authorized account.
  await tokenLock(config, async () => {
  const tokens = await readTokens(config);
  if (tokens) await fetch(new URL("/api/oauth/revoke", config.baseUrl), { method: "POST", signal: AbortSignal.timeout(10_000), body: new URLSearchParams({ token: tokens.refreshToken, client_id: config.clientId }) }).catch(() => undefined);
  await clearTokens(config);
  });
}

/** Retire tout accès enregistré pour ce serveur, clé comprise. */
export async function deconnecterTout(config: Config) {
  await logout(config).catch(() => undefined);
  await clearApiKey(config);
}
