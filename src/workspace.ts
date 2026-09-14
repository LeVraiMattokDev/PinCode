import { lstat, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const SECRET_NAMES = /^(\.env(?:\..*)?|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|.*\.(?:pem|key|p12|pfx)|credentials(?:\.json)?|\.npmrc|\.netrc|\.pypirc|\.ssh|\.aws|\.azure|\.gnupg|\.pincode)$/i;
export const ignoredDirectories = new Set([".git", "node_modules", "dist", ".next", ".pincode", ".cache", "coverage"]);
export const gitSecretExclusions = [".env*", ".env*/**", "*.pem", "*.key", "*.p12", "*.pfx", "credentials", "credentials.json", "credentials/**", ".npmrc", ".netrc", ".pypirc", "id_rsa*", "id_ed25519*", "id_ecdsa*", "id_dsa*", ".ssh/**", ".aws/**", ".azure/**", ".gnupg/**", ".pincode/**"].flatMap((pattern) => [`:(glob,icase,exclude)${pattern}`, `:(glob,icase,exclude)**/${pattern}`]);

export async function findWorkspace(start = process.cwd()) {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], { cwd: start, windowsHide: true });
    return resolve(stdout.trim());
  } catch {
    return resolve(start);
  }
}

export function resolveInWorkspace(workspace: string, candidate = ".") {
  const target = resolve(workspace, candidate);
  const rel = relative(workspace, target);
  if (rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))) return target;
  throw new Error("Ce chemin se trouve en dehors du projet.");
}

export function assertReadable(target: string) {
  const components = target.split(/[\\/]/);
  if (components.some((component) => component.toLowerCase() === ".git")) throw new Error("Le dossier .git n'est pas accessible aux outils de fichiers PinCode.");
  if (components.some((component) => SECRET_NAMES.test(component))) throw new Error("Ce fichier peut contenir des secrets et n'est pas accessible à PinCode.");
}

/** Resolve existing ancestors too: lexical checks alone allow symlink/junction escapes. */
export async function resolveWorkspacePath(workspace: string, candidate = ".", writing = false) {
  const target = resolveInWorkspace(workspace, candidate);
  const rel = relative(resolve(workspace), target);
  if (rel.split(/[\\/]/).some((part) => part.includes(":") || /[. ]$/.test(part))) throw new Error("Chemin ambigu ou flux alternatif interdit.");
  assertReadable(rel);
  const root = await realpath(workspace);
  let existing = target;
  while (true) {
    try {
      const canonical = await realpath(existing);
      const canonicalTarget = resolveInWorkspace(root, canonical);
      assertReadable(relative(root, canonicalTarget));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // A dangling link is not a new path, and must not be replaced as one.
      const entry = await lstat(existing).catch(() => null);
      if (entry?.isSymbolicLink()) throw new Error("Lien symbolique introuvable : accès refusé.");
      if (existing === resolve(workspace)) throw error;
      existing = dirname(existing);
    }
  }
  if (writing) {
    let current = target;
    while (current !== resolve(workspace)) {
      const entry = await lstat(current).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
      if (entry?.isSymbolicLink()) throw new Error("Les écritures à travers un lien symbolique ou une jonction sont interdites.");
      current = dirname(current);
    }
  }
  return target;
}

export async function projectInstructions(workspace: string, candidate = ".") {
  const target = await resolveWorkspacePath(workspace, candidate);
  const info = await lstat(target).catch(() => null);
  const directory = info?.isDirectory() ? target : dirname(target);
  const folders = [resolve(workspace)];
  let current = resolve(workspace);
  for (const part of relative(workspace, directory).split(sep).filter(Boolean)) { current = resolve(current, part); folders.push(current); }
  const instructions: string[] = [];
  for (const folder of folders) {
    try {
      const file = await resolveWorkspacePath(workspace, resolve(folder, "AGENTS.md"));
      const text = await readFile(file, "utf8");
      instructions.push(`Instructions de ${relative(workspace, file) || "AGENTS.md"} :\n${text.slice(0, 16_000)}${text.length > 16_000 ? "\n[Instructions tronquées ; lire AGENTS.md avec read_file pour la suite.]" : ""}`);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return instructions.join("\n\n");
}
