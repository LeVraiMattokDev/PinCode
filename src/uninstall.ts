import { lstat, readFile, readlink, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { configDirectory } from "./config.js";

export async function verifiedPortableRoot(execPath = process.execPath, userHome = homedir()) {
  const root = resolve(dirname(execPath), "..");
  if (root === resolve(userHome) || root === resolve(dirname(root))) throw new Error("Emplacement d'installation non sûr.");
  try {
    const marker = JSON.parse(await readFile(join(root, ".pincode-portable.json"), "utf8")) as { product?: string };
    if (marker.product !== "PinCode") throw new Error("Marqueur invalide.");
  } catch {
    throw new Error("Installation portable PinCode introuvable. Si vous avez utilisé npm, lancez `npm uninstall -g @pinai/pincode`.");
  }
  return root;
}

export async function uninstallPinCode(purge: boolean) {
  const root = await verifiedPortableRoot();
  if (process.platform === "win32") await scheduleWindowsRemoval(root, purge);
  else await scheduleUnixRemoval(root, purge);
}

async function scheduleWindowsRemoval(root: string, purge: boolean) {
  const script = join(tmpdir(), `pincode-uninstall-${randomUUID()}.ps1`);
  await writeFile(script, `param([string]$Root, [string]$Data, [string]$Purge)
Start-Sleep -Milliseconds 1500
$current = [Environment]::GetEnvironmentVariable("Path", "User")
if ($current) {
  $clean = (($current -split ";") | Where-Object { $_ -and $_.TrimEnd("\\") -ne $Root.TrimEnd("\\") }) -join ";"
  [Environment]::SetEnvironmentVariable("Path", $clean, "User")
}
Remove-Item -LiteralPath $Root -Recurse -Force -ErrorAction SilentlyContinue
if ($Purge -eq "yes") { Remove-Item -LiteralPath $Data -Recurse -Force -ErrorAction SilentlyContinue }
Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
`);
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, root, configDirectory, purge ? "yes" : "no"], { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
}

async function scheduleUnixRemoval(root: string, purge: boolean) {
  const launcher = join(homedir(), ".local", "bin", "pincode");
  try {
    if ((await lstat(launcher)).isSymbolicLink() && resolve(dirname(launcher), await readlink(launcher)) === join(root, "pincode")) await unlink(launcher);
  } catch {
    // Le lanceur n'était pas installé à cet emplacement.
  }
  const script = purge
    ? 'sleep 1; rm -rf -- "$1" "$2"'
    : 'sleep 1; rm -rf -- "$1"';
  const child = spawn("/bin/sh", ["-c", script, "pincode-uninstall", root, configDirectory], { detached: true, stdio: "ignore" });
  child.unref();
}
