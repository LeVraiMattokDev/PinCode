import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export type Config = { baseUrl: string; clientId: string; telemetry?: boolean };
export const configDirectory = join(homedir(), ".pincode");
const configPath = join(configDirectory, "config.json");

const defaults: Config = {
  baseUrl: process.env.PINAI_URL?.trim() || "https://ai.pinstudio.ch",
  clientId: process.env.PINCODE_CLIENT_ID?.trim() || "pincode-cli",
};

export async function loadConfig(): Promise<Config> {
  try {
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as Partial<Config>;
    return {
      baseUrl: normalizeBaseUrl(parsed.baseUrl || defaults.baseUrl),
      clientId: parsed.clientId?.trim() || defaults.clientId,
      telemetry: parsed.telemetry !== false,
    };
  } catch {
    return { ...defaults, baseUrl: normalizeBaseUrl(defaults.baseUrl) };
  }
}

export async function saveConfig(config: Config) {
  await mkdir(configDirectory, { recursive: true, mode: 0o700 });
  await writeFile(configPath, `${JSON.stringify({ ...config, baseUrl: normalizeBaseUrl(config.baseUrl) }, null, 2)}\n`, { mode: 0o600 });
}

export function normalizeBaseUrl(value: string) {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) throw new Error("L'adresse du serveur ne doit contenir ni identifiants, ni paramètres, ni fragment.");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) {
    throw new Error("PINAI_URL doit utiliser HTTPS, sauf en développement local.");
  }
  return url.toString().replace(/\/$/, "");
}
