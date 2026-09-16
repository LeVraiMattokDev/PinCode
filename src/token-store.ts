import type { Config } from "./config.js";

const SERVICE = "ch.pinstudio.pincode";
export type StoredTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string;
};

const account = (config: Config) => new URL(config.baseUrl).host;
/**
 * La clé API vit dans la même voûte, sous un compte distinct.
 *
 * Deux entrées séparées plutôt qu'un champ de plus dans la même : une session
 * OAuth expire et se renouvelle, une clé API ne bouge pas. Les mélanger
 * ferait qu'une rotation de jeton risquerait d'écraser la clé.
 */
const compteCle = (config: Config) => `apikey:${new URL(config.baseUrl).host}`;

export async function readTokens(config: Config): Promise<StoredTokens | null> {
  const { default: keytar } = await import("keytar");
  const value = await keytar.getPassword(SERVICE, account(config));
  if (!value) return null;
  try { return JSON.parse(value) as StoredTokens; } catch { return null; }
}

export async function writeTokens(config: Config, tokens: StoredTokens) {
  const { default: keytar } = await import("keytar");
  await keytar.setPassword(SERVICE, account(config), JSON.stringify(tokens));
}

export async function clearTokens(config: Config) {
  const { default: keytar } = await import("keytar");
  await keytar.deletePassword(SERVICE, account(config));
}

export async function readApiKey(config: Config): Promise<string | null> {
  const { default: keytar } = await import("keytar");
  return keytar.getPassword(SERVICE, compteCle(config));
}

export async function writeApiKey(config: Config, cle: string) {
  const { default: keytar } = await import("keytar");
  await keytar.setPassword(SERVICE, compteCle(config), cle);
}

export async function clearApiKey(config: Config) {
  const { default: keytar } = await import("keytar");
  await keytar.deletePassword(SERVICE, compteCle(config));
}

/** Le format que PinAI donne à ses clés. Vérifié avant d'enregistrer. */
export function cleApiValide(valeur: string): boolean {
  return /^pinai_[A-Za-z0-9_-]{20,}$/.test(valeur.trim());
}
