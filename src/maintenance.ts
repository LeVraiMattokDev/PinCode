import { access, mkdtemp, writeFile, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { arch, platform, tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { VERSION } from "./version.js";
import { verifiedPortableRoot } from "./uninstall.js";
import { configDirectory, type Config } from "./config.js";
import { PinAiClient } from "./client.js";
import { engineVersion } from "./opencode/runtime.js";

export async function executables(name: string, searchPath = process.env.PATH ?? "") {
  const extensions = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.PS1").split(";") : [""];
  const found: string[] = [];
  for (const directory of searchPath.split(delimiter).filter(Boolean)) for (const ext of extensions) {
    const path = resolve(directory, `${name}${ext.toLowerCase()}`);
    if (found.includes(path)) continue;
    try { await access(path, process.platform === "win32" ? constants.F_OK : constants.X_OK); found.push(path); } catch { /* Not an executable on PATH. */ }
  }
  return found;
}

export async function doctor(config: Config) {
  const [launchers, git, rg] = await Promise.all([executables("pincode"), executables("git"), executables("rg")]);
  let account = "Non connecté ou PinAI indisponible (pincode login pour se connecter).";
  try { await new PinAiClient(config).profile(); account = "Compte PinAI connecté."; } catch { /* Do not expose credential errors. */ }
  const lines = [`PinCode ${VERSION} · ${platform()} ${arch()} · Node ${process.version}`, `Runtime : ${process.execPath}`, `Configuration : ${configDirectory}`, account, `Git : ${git.length ? "disponible" : "absent — les fonctions Git seront indisponibles"}`, `Recherche : ${rg.length ? "ripgrep disponible" : "recherche intégrée (ripgrep absent)"}`, `Collecte diagnostics : ${config.telemetry === false ? "désactivée" : "activée — consignes et erreurs filtrées (masquage non garanti pour tout texte libre)"}`, "Commandes PinCode trouvées :", ...launchers.map((p) => `  ${p}`)];
  try { lines.splice(1, 0, `Moteur : OpenCode ${await engineVersion()}`); }
  catch { lines.splice(1, 0, "Moteur OpenCode absent ou incompatible : réinstallez PinCode (npm ci depuis les sources)."); }
  if (!launchers.length) lines.push("  absente du PATH : ouvrez un nouveau terminal après installation.");
  if (new Set(launchers.map((p) => p.replace(/\.(?:cmd|ps1|exe|bat)$/i, ""))).size > 1) lines.push("Plusieurs installations détectées : le premier chemin dans PATH est utilisé. Désinstallez explicitement les copies inutiles.");
  return lines.join("\n");
}

/** Only an explicit CLI update invokes the existing HTTPS installer. The
 * independent helper waits for our runtime to exit (Windows locks node.exe). */
export async function updatePinCode(config: Config) {
  const root = await verifiedPortableRoot().catch(() => null);
  if (!root) throw new Error("Pour une installation npm : npm install -g @pinai/pincode@latest. Pour le code source : mettez à jour le dépôt et reconstruisez-le. Aucune installation n'a été modifiée.");
  const base = new URL(config.baseUrl);
  if (base.protocol !== "https:") throw new Error("La mise à jour requiert une instance PinAI HTTPS.");
  const directory = await mkdtemp(join(tmpdir(), "pincode-update-"));
  const windows = process.platform === "win32";
  const installer = join(directory, windows ? "install.ps1" : "install.sh");
  const response = await fetch(new URL(windows ? "/install.ps1" : "/install.sh", base), { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error("Impossible de télécharger l'installateur. Votre version actuelle est conservée.");
  const script = await response.text();
  if (script.length > 100_000 || !script.includes("PINCODE_INSTALL_DIR")) throw new Error("Installateur PinCode inattendu. Mise à jour annulée.");
  await writeFile(installer, script, { mode: 0o600 });
  const log = join(directory, "update.log");
  const helper = join(directory, windows ? "update.ps1" : "update.sh");
  await writeFile(helper, windows
    ? `param([int]$ParentId,[string]$Installer,[string]$Log)\nwhile (Get-Process -Id $ParentId -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 250 }\ntry { & $Installer *> $Log; if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { exit $LASTEXITCODE } } catch { $_ | Out-File -LiteralPath $Log; exit 1 }\n`
    : `#!/bin/sh\nwhile kill -0 "$1" 2>/dev/null; do sleep 1; done\nsh "$2" >"$3" 2>&1\n`, { mode: 0o700 });
  // Validate marker again immediately before handing the target to installer.
  const marker = JSON.parse(await readFile(join(root, ".pincode-portable.json"), "utf8")) as { product?: string };
  if (marker.product !== "PinCode") throw new Error("Installation non reconnue : mise à jour annulée.");
  const child = spawn(windows ? "powershell.exe" : "sh", windows
    ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", helper, "-ParentId", String(process.pid), "-Installer", installer, "-Log", log]
    : [helper, String(process.pid), installer, log], { detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, PINCODE_INSTALL_DIR: root, PINCODE_DOWNLOAD_BASE: new URL("/api/pincode/download", base).toString() } });
  await new Promise<void>((done, reject) => { child.once("spawn", done); child.once("error", reject); });
  child.unref();
  return `La mise à jour démarrera à la fermeture de cette commande. Fermez les autres fenêtres PinCode, puis vérifiez avec pincode --version.\nJournal : ${log}`;
}
