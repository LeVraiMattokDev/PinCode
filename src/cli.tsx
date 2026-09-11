import React from "react";
import { render } from "ink";
import { App, clearTerminal } from "./ui.js";
import { PinAiClient } from "./client.js";
import { loadConfig, normalizeBaseUrl, saveConfig } from "./config.js";
import { login, logout } from "./oauth.js";
import { uninstallPinCode } from "./uninstall.js";
import type { PermissionMode } from "./permissions.js";
import { findWorkspace } from "./workspace.js";

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  const config = await loadConfig();

  if (command === "login") {
    const urlIndex = args.indexOf("--url");
    const requestedUrl = urlIndex >= 0 ? args[urlIndex + 1] : undefined;
    if (requestedUrl) { config.baseUrl = normalizeBaseUrl(requestedUrl); await saveConfig(config); }
    process.stdout.write("Connexion à PinAI…\n");
    await login(config);
    process.stdout.write("PinCode est connecté à votre compte PinAI.\n");
    return;
  }
  if (command === "logout") { await logout(config); process.stdout.write("PinCode est déconnecté.\n"); return; }
  if (command === "uninstall") {
    await uninstallPinCode(args.includes("--purge"));
    await logout(config).catch(() => undefined);
    process.stdout.write(`PinCode va être désinstallé.${args.includes("--purge") ? " Les sessions et réglages locaux seront aussi supprimés." : " Vos sessions locales sont conservées."}\n`);
    return;
  }
  if (command === "whoami") {
    const profile = await new PinAiClient(config).profile();
    process.stdout.write(`${profile.name || profile.email} <${profile.email}>\n`); return;
  }
  if (command === "models") {
    const models = await new PinAiClient(config).models();
    process.stdout.write(`${models.map((model, index) => `${index + 1}. ${model.name}${model.isDefault ? " (par défaut)" : ""}`).join("\n")}\n`);
    return;
  }
  if (command === "help" || command === "--help" || command === "-h") { help(); return; }

  const modeValue = valueAfter(args, "--mode") || "workspace";
  if (!["read-only", "workspace", "autonomous"].includes(modeValue)) throw new Error("Mode invalide.");
  const workspace = await findWorkspace(valueAfter(args, "--cwd") || process.cwd());
  clearTerminal();
  render(<App client={new PinAiClient(config)} workspace={workspace} initialMode={modeValue as PermissionMode} />);
}

function valueAfter(args: string[], key: string) {
  const index = args.indexOf(key);
  return index >= 0 ? args[index + 1] : undefined;
}

function help() {
  process.stdout.write(`PinCode — l'agent de programmation PinAI\n\nUtilisation :\n  pincode login [--url https://ai.pinstudio.ch]\n  pincode [--cwd chemin] [--mode workspace]\n  pincode models\n  pincode whoami\n  pincode logout\n  pincode uninstall [--purge]\n\nDans PinCode : /model, /effort, /mode, /whoami, /status, /new, /clear, /help, /quit\nAppuyez sur Tab pour compléter une commande.\nModes : read-only, workspace, autonomous\n`);
}

main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : "Erreur PinCode"}\n`); process.exitCode = 1; });
