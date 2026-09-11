import { lstat, readFile, readlink, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { configDirectory } from "./config.js";

async function spawnDetached(command: string, args: string[]) {
  const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
  await new Promise<void>((resolvePromise, rejectPromise) => {
    child.once("spawn", resolvePromise);
    child.once("error", rejectPromise);
  });
  child.unref();
}

async function verifyRoot(root: string, userHome: string) {
  if (root === resolve(userHome) || root === resolve(dirname(root))) throw new Error("Emplacement d'installation non sûr.");
  try {
    const marker = JSON.parse(await readFile(join(root, ".pincode-portable.json"), "utf8")) as { product?: string };
    if (marker.product !== "PinCode") throw new Error("Marqueur invalide.");
  } catch {
    throw new Error("Installation portable PinCode introuvable. Si vous avez utilisé npm, lancez `npm uninstall -g @pinai/pincode`.");
  }
  return root;
}

export async function verifiedPortableRoot(execPath = process.execPath, userHome = homedir()) {
  return verifyRoot(resolve(dirname(execPath), ".."), userHome);
}

export async function isPinCodePackage(entryPath = process.argv[1]) {
  if (!entryPath) return false;
  try {
    const packageRoot = resolve(dirname(entryPath), "..");
    const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as { name?: string };
    return manifest.name === "@pinai/pincode";
  } catch {
    return false;
  }
}

async function portableRoots() {
  const userHome = homedir();
  const candidates = new Set<string>([resolve(dirname(process.execPath), "..")]);
  if (process.platform === "win32" && process.env.LOCALAPPDATA) candidates.add(resolve(process.env.LOCALAPPDATA, "PinCode"));
  if (process.platform !== "win32") candidates.add(resolve(userHome, ".local", "share", "pincode"));

  const roots: string[] = [];
  for (const candidate of candidates) {
    try {
      roots.push(await verifyRoot(candidate, userHome));
    } catch {
      // Un candidat sans marqueur n'est pas une installation portable.
    }
  }
  return roots;
}

export async function uninstallPinCode(purge: boolean) {
  const [roots, npmInstall] = await Promise.all([portableRoots(), isPinCodePackage()]);
  if (!roots.length && !npmInstall) {
    throw new Error("Installation PinCode introuvable.");
  }
  if (process.platform === "win32") {
    // Le runtime Node courant reste verrouillé jusqu'à la fin du processus sous
    // Windows. Le lanceur, lui, peut être retiré tout de suite : une seconde
    // commande `pincode` ne doit donc jamais pouvoir redémarrer l'installation.
    await disableWindowsLaunchers(roots);
    await scheduleWindowsRemoval(roots, purge, npmInstall);
  }
  else await scheduleUnixRemoval(roots, purge, npmInstall);
}

export async function disableWindowsLaunchers(roots: string[]) {
  await Promise.all(roots.flatMap((root) => ["pincode.cmd", "pincode.ps1", "pincode.exe"].map(async (launcher) => {
    try {
      await unlink(join(root, launcher));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  })));
}

async function scheduleWindowsRemoval(roots: string[], purge: boolean, npmInstall: boolean) {
  const script = join(tmpdir(), `pincode-uninstall-${randomUUID()}.ps1`);
  await writeFile(script, `param([string]$Data, [string]$Purge, [string]$NpmInstall, [Parameter(ValueFromRemainingArguments=$true)][string[]]$Roots)
$current = [Environment]::GetEnvironmentVariable("Path", "User")
foreach ($Root in $Roots) {
  try {
    $marker = Get-Content -LiteralPath (Join-Path $Root ".pincode-portable.json") -Raw | ConvertFrom-Json
    if ($marker.product -ne "PinCode") { continue }
    if ($current) {
      $current = (($current -split ";") | Where-Object { $_ -and $_.TrimEnd("\\") -ne $Root.TrimEnd("\\") }) -join ";"
    }
    for ($attempt = 0; $attempt -lt 30 -and (Test-Path -LiteralPath $Root); $attempt++) {
      Start-Sleep -Seconds 1
      Remove-Item -LiteralPath $Root -Recurse -Force -ErrorAction SilentlyContinue
    }
  } catch {}
}
if ($current) { [Environment]::SetEnvironmentVariable("Path", $current, "User") }
if ($NpmInstall -eq "yes") {
  $npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($npm) { & $npm.Source uninstall -g @pinai/pincode *> $null }
}
if ($Purge -eq "yes") { Remove-Item -LiteralPath $Data -Recurse -Force -ErrorAction SilentlyContinue }
Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
`);
  await spawnDetached("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Data", configDirectory, "-Purge", purge ? "yes" : "no", "-NpmInstall", npmInstall ? "yes" : "no", "-Roots", ...roots]);
}

async function scheduleUnixRemoval(roots: string[], purge: boolean, npmInstall: boolean) {
  const launcher = join(homedir(), ".local", "bin", "pincode");
  try {
    const target = resolve(dirname(launcher), await readlink(launcher));
    if ((await lstat(launcher)).isSymbolicLink() && roots.some((root) => target === join(root, "pincode"))) await unlink(launcher);
  } catch {
    // Le lanceur n'était pas installé à cet emplacement.
  }
  const script = 'sleep 1; data="$1"; purge="$2"; npm_install="$3"; shift 3; for root do if [ -f "$root/.pincode-portable.json" ] && grep -q \'"product":"PinCode"\' "$root/.pincode-portable.json"; then rm -rf -- "$root"; fi; done; if [ "$npm_install" = yes ] && command -v npm >/dev/null 2>&1; then npm uninstall -g @pinai/pincode >/dev/null 2>&1 || true; fi; if [ "$purge" = yes ]; then rm -rf -- "$data"; fi';
  await spawnDetached("/bin/sh", ["-c", script, "pincode-uninstall", configDirectory, purge ? "yes" : "no", npmInstall ? "yes" : "no", ...roots]);
}
