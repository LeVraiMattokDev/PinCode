import React from "react";
import { render } from "ink";
import { App, clearTerminal } from "./ui.js";
import { PinAiClient } from "./client.js";
import { loadConfig, normalizeBaseUrl, saveConfig } from "./config.js";
import { connecterAvecCle, deconnecterTout, login, logout } from "./oauth.js";
import { aUnAcces, choisirAcces } from "./acces.js";
import { uninstallPinCode } from "./uninstall.js";
import type { PermissionMode } from "./permissions.js";
import { findWorkspace } from "./workspace.js";
import { VERSION } from "./version.js";
import { doctor, updatePinCode } from "./maintenance.js";
import { mcpSummary } from "./mcp.js";
import { runAgent } from "./opencode/agent.js";
import { randomUUID } from "node:crypto";
import type { Session } from "./session.js";
import { engineVersion } from "./opencode/runtime.js";

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  if (command === "--version" || command === "-v" || command === "version") { process.stdout.write(`${VERSION}\n`); return; }
  if (command === "engine") { process.stdout.write(`OpenCode ${await engineVersion()}\n`); return; }
  const config = await loadConfig();
  if (command === "doctor") { process.stdout.write(`${await doctor(config)}\n`); return; }
  if (command === "update") { process.stdout.write(`${await updatePinCode(config)}\n`); return; }
  if (command === "mcp") { process.stdout.write(`${await mcpSummary()}\n`); return; }
  if (command === "privacy") {
    if (args[1] === "on" || args[1] === "off") { config.telemetry = args[1] === "on"; await saveConfig(config); }
    process.stdout.write(`Diagnostics détaillés : ${config.telemetry === false ? "désactivés" : "activés"}. Les consignes et erreurs sont filtrées avant envoi à PinAI ; ce filtre n'est pas infaillible. Le service enregistre toujours les appels, modèles et consommations nécessaires au fonctionnement du compte.\nRéglage : pincode privacy on|off\n`); return;
  }

  if (command === "login") {
    const urlIndex = args.indexOf("--url");
    const requestedUrl = urlIndex >= 0 ? args[urlIndex + 1] : undefined;
    if (requestedUrl) { config.baseUrl = normalizeBaseUrl(requestedUrl); await saveConfig(config); }

    // Une clé passée en argument : le chemin des machines sans navigateur et
    // des intégrations continues, qui ne peuvent répondre à aucune question.
    const cle = valueAfter(args, "--api-key");
    if (cle) {
      await connecterAvecCle(config, cle);
      process.stdout.write("Clé API enregistrée. PinCode s'en servira pour tous ses appels.\n");
      return;
    }
    // Hors terminal interactif on ne peut rien demander : OAuth reste le seul
    // chemin, et il dira lui-même s'il ne trouve pas de navigateur.
    if (!process.stdin.isTTY) {
      process.stdout.write("Connexion à PinAI…\n");
      await login(config);
      process.stdout.write("PinCode est connecté à votre compte PinAI.\n");
      return;
    }
    if (!(await choisirAcces(config))) process.exitCode = 1;
    return;
  }
  if (command === "logout") { await deconnecterTout(config); process.stdout.write("PinCode est déconnecté.\n"); return; }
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
    process.stdout.write(`${models.map((model, index) => `${index + 1}. ${model.name} · ${model.id}`).join("\n")}\n`);
    return;
  }
  if (command === "help" || command === "--help" || command === "-h") { help(); return; }

  if (command && command !== "exec" && !command.startsWith("--")) throw new Error("Commande inconnue. Lancez pincode --help.");
  const modeValue = valueAfter(args, "--mode") || (command === "exec" ? "read-only" : "workspace");
  if (!["read-only", "workspace", "autonomous"].includes(modeValue)) throw new Error("Mode invalide.");
  const workspace = await findWorkspace(valueAfter(args, "--cwd") || process.cwd());
  if (command === "exec") {
    const model = valueAfter(args, "--model");
    if (!model) throw new Error("Indiquez --model avec un nom ou identifiant de pincode models. Aucun modèle automatique n'est utilisé.");
    const client = new PinAiClient(config);
    const models = await client.models();
    const matches = models.filter((m) => m.id === model || m.name.toLocaleLowerCase() === model.toLocaleLowerCase());
    if (matches.length !== 1) throw new Error("Modèle inconnu ou nom ambigu. Utilisez l'identifiant indiqué par pincode models.");
    const separator = args.indexOf("--");
    let prompt = separator >= 0 ? args.slice(separator + 1).join(" ") : "";
    if (!prompt && !process.stdin.isTTY) for await (const part of process.stdin) { prompt += String(part); if (prompt.length > 40_000) throw new Error("Consigne trop longue."); }
    if (!prompt.trim() || prompt.length > 40_000) throw new Error("Ajoutez une consigne (40 000 caractères maximum) après -- ou via l'entrée standard.");
    const maxSteps = Number(valueAfter(args, "--max-steps") ?? 40);
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 100) throw new Error("--max-steps doit être compris entre 1 et 100.");
    const now = new Date().toISOString();
    const session: Session = { id: randomUUID(), workspace, createdAt: now, updatedAt: now, messages: [], assistantId: matches[0]!.id, assistantName: matches[0]!.name, effort: "medium" };
    const abort = new AbortController();
    const stop = () => abort.abort(new Error("Arrêt demandé."));
    process.once("SIGINT", stop); process.once("SIGTERM", stop);
    try {
      const result = await runAgent(client, session, prompt, workspace, modeValue as PermissionMode, { activity: (message) => process.stderr.write(`${message}\n`), message: (message) => process.stderr.write(`${message}\n`), event: (message) => process.stderr.write(`${message}\n`), confirm: async (question) => { process.stderr.write(`Autorisation requise (refusée en mode non interactif) : ${question}\n`); return false; } }, abort.signal, { maxSteps, save: false });
      process.stdout.write(args.includes("--json") ? `${JSON.stringify(result)}\n` : `${result.message}\nStatut : ${result.status}\n`);
      process.exitCode = result.status === "completed" ? 0 : result.status === "warning" ? 2 : 3;
    } finally { process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); }
    return;
  }
  if (!process.stdin.isTTY) throw new Error("Utilisez pincode exec pour une exécution non interactive.");
  // Le premier lancement tombait sur « aucun accès enregistré » au premier
  // message, une fois l'interface déjà ouverte. La question se pose maintenant
  // avant : Ink et une invite de saisie ne cohabitent pas.
  if (!(await aUnAcces(config)) && !(await choisirAcces(config))) {
    process.exitCode = 1;
    return;
  }
  clearTerminal();
  render(<App client={new PinAiClient(config)} workspace={workspace} initialMode={modeValue as PermissionMode} onMcp={mcpSummary} diagnosticsEnabled={config.telemetry !== false} />, { exitOnCtrlC: false });
}

function valueAfter(args: string[], key: string) {
  const separator = args.indexOf("--");
  const options = separator < 0 ? args : args.slice(0, separator);
  const index = options.indexOf(key);
  return index >= 0 ? options[index + 1] : undefined;
}

function help() {
  process.stdout.write(`Version ${VERSION}\nNouveau : pincode doctor, update, --version, mcp, privacy on|off\nExécution sans interface :\n  pincode exec --model "Rabbit 1" [--mode read-only|workspace|autonomous] [--max-steps 40] [--json] -- "Consigne"\nLes confirmations sont refusées en mode non interactif ; aucune permission implicite.\nSessions : /sessions, /resume, /rename, /history, /task, /plan, /build, /continue, /changes, /undo, /usage, /mcp\n\n`);
  process.stdout.write(`PinCode — l'agent de programmation PinAI\n\nUtilisation :\n  pincode login [--url https://ai.pinstudio.ch] [--api-key pinai_…]\n  pincode [--cwd chemin] [--mode workspace]\n  pincode models\n  pincode whoami\n  pincode logout\n  pincode uninstall [--purge]\n\nDans PinCode : /model, /effort, /mode, /whoami, /status, /new, /clear, /help, /quit\nAppuyez sur Tab pour compléter une commande.\nModes : read-only, workspace, autonomous\n`);
}

main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : "Erreur PinCode"}\n`); process.exitCode = 1; });
