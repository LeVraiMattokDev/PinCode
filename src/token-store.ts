import keytar from "keytar";
import type { Config } from "./config.js";

const SERVICE = "ch.pinstudio.pincode";
export type StoredTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  scope: string;
};

const account = (config: Config) => new URL(config.baseUrl).host;

export async function readTokens(config: Config): Promise<StoredTokens | null> {
  const value = await keytar.getPassword(SERVICE, account(config));
  if (!value) return null;
  try { return JSON.parse(value) as StoredTokens; } catch { return null; }
}

export async function writeTokens(config: Config, tokens: StoredTokens) {
  await keytar.setPassword(SERVICE, account(config), JSON.stringify(tokens));
}

export async function clearTokens(config: Config) {
  await keytar.deletePassword(SERVICE, account(config));
}
