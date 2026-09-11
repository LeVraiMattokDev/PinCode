import { access, readFile } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const SECRET_NAMES = /^(\.env(?:\..*)?|id_(?:rsa|ed25519)|.*\.(?:pem|key|p12)|credentials(?:\.json)?)$/i;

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
  if (SECRET_NAMES.test(basename(target))) throw new Error("Ce fichier peut contenir des secrets et n'est pas accessible à PinCode.");
}

export async function projectInstructions(workspace: string) {
  const target = resolve(workspace, "AGENTS.md");
  try {
    await access(target);
    assertReadable(target);
    return (await readFile(target, "utf8")).slice(0, 16_000);
  } catch {
    return "";
  }
}
