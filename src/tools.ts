import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative } from "node:path";
import { z } from "zod";
import { commandAllowedReadOnly, commandNeedsApproval, isDestructiveCommand, type PermissionMode } from "./permissions.js";
import { runProcess } from "./process.js";
import { assertReadable, resolveInWorkspace } from "./workspace.js";

export const toolDocumentation = `Outils locaux disponibles :
- list_files {"path":"."}
- read_file {"path":"src/app.ts","start":1,"end":240}
- edit_file {"path":"src/app.ts","old_text":"texte exact à remplacer","new_text":"nouveau texte"} (une seule occurrence attendue, sinon préciser le contexte)
- search {"query":"terme","path":"src"}
- write_file {"path":"nouveau-dossier/index.html","content":"contenu complet","overwrite":false} (crée aussi les dossiers parents ; mets overwrite à true uniquement après avoir lu un fichier existant)
- apply_patch {"patch":"diff unifié commençant par *** Begin Patch n'est PAS accepté ; utilise un diff git standard avec --- a/... et +++ b/..."}
- run_command {"command":"npm test"}
- git_status {}

Réponds avec un seul objet JSON, sans markdown :
{"type":"tool","tool":"read_file","arguments":{"path":"src/app.ts"}}
ou, lorsque le travail est réellement terminé :
{"type":"final","message":"résumé concis"}`;

export type ToolRequest = { type: "tool"; tool: string; arguments: Record<string, unknown> };
export type ToolContext = {
  workspace: string;
  mode: PermissionMode;
  confirm: (question: string) => Promise<boolean>;
  activity: (message: string) => void;
  signal?: AbortSignal;
};

const requestSchema = z.object({ type: z.literal("tool"), tool: z.string(), arguments: z.record(z.string(), z.unknown()).default({}) });
export function parseToolRequest(value: unknown): ToolRequest | null {
  const parsed = requestSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export async function executeTool(request: ToolRequest, context: ToolContext) {
  switch (request.tool) {
    case "list_files": return listFiles(request.arguments, context);
    case "read_file": return readProjectFile(request.arguments, context);
    case "edit_file": return editProjectFile(request.arguments, context);
    case "search": return searchProject(request.arguments, context);
    case "write_file": return writeProjectFile(request.arguments, context);
    case "apply_patch": return applyProjectPatch(request.arguments, context);
    case "run_command": return runProjectCommand(request.arguments, context);
    case "git_status": return gitStatus(context);
    default: throw new Error(`Outil inconnu : ${request.tool}`);
  }
}

async function editProjectFile(args: Record<string, unknown>, context: ToolContext) {
  if (context.mode === "read-only") throw new Error("Le mode lecture seule interdit les modifications.");
  const input = z.object({ path: z.string().min(1), old_text: z.string().min(1).max(200_000), new_text: z.string().max(200_000) }).parse(args);
  const target = resolveInWorkspace(context.workspace, input.path);
  assertReadable(target);
  const content = await readFile(target, "utf8");
  const index = content.indexOf(input.old_text);
  if (index < 0) throw new Error("Le texte a changé ou n'existe pas. Relis le fichier avant de réessayer.");
  if (content.indexOf(input.old_text, index + 1) >= 0) throw new Error("Plusieurs occurrences correspondent. Ajoute du contexte pour cibler une seule modification.");
  context.signal?.throwIfAborted();
  context.activity(`Modification de ${relative(context.workspace, target)}`);
  await writeFile(target, content.slice(0, index) + input.new_text + content.slice(index + input.old_text.length), "utf8");
  return `Fichier modifié : ${relative(context.workspace, target)}`;
}

async function writeProjectFile(args: Record<string, unknown>, context: ToolContext) {
  if (context.mode === "read-only") throw new Error("Le mode lecture seule interdit les modifications.");
  const input = z.object({ path: z.string().min(1), content: z.string().max(500_000), overwrite: z.boolean().default(false) }).parse(args);
  const target = resolveInWorkspace(context.workspace, input.path);
  assertReadable(target);
  context.activity(`Création de ${relative(context.workspace, target)}`);
  await mkdir(dirname(target), { recursive: true });
  try {
    await writeFile(target, input.content, { flag: input.overwrite ? "w" : "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error("Ce fichier existe déjà. Lis-le puis utilise apply_patch pour le modifier.");
    }
    throw error;
  }
  return `Fichier créé : ${relative(context.workspace, target)}`;
}

async function listFiles(args: Record<string, unknown>, context: ToolContext) {
  const input = z.object({ path: z.string().default(".") }).parse(args);
  const target = resolveInWorkspace(context.workspace, input.path);
  context.activity(`Lecture de ${relative(context.workspace, target) || "."}`);
  const entries = await readdir(target, { withFileTypes: true });
  return entries.filter((entry) => ![".git", "node_modules", "dist", ".next"].includes(entry.name)).slice(0, 400).map((entry) => `${entry.isDirectory() ? "d" : "f"} ${entry.name}`).join("\n");
}

async function readProjectFile(args: Record<string, unknown>, context: ToolContext) {
  const input = z.object({ path: z.string().min(1), start: z.number().int().min(1).default(1), end: z.number().int().min(1).max(5000).default(400) }).parse(args);
  const target = resolveInWorkspace(context.workspace, input.path);
  assertReadable(target);
  context.activity(`Lecture de ${relative(context.workspace, target)}`);
  const text = await readFile(target, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new Error(`Fichier introuvable : ${input.path}. Utilise list_files sur le dossier parent ou search pour retrouver le chemin réel avant de réessayer. Ne suppose pas que ce fichier existe.`);
    throw error;
  });
  const lines = text.slice(0, 200_000).split(/\r?\n/);
  return lines.slice(input.start - 1, input.end).map((line, index) => `${input.start + index}: ${line}`).join("\n");
}

async function searchProject(args: Record<string, unknown>, context: ToolContext) {
  const input = z.object({ query: z.string().min(1).max(500), path: z.string().default(".") }).parse(args);
  const target = resolveInWorkspace(context.workspace, input.path);
  context.activity(`Recherche de « ${input.query.slice(0, 60)} »`);
  const result = await runProcess("rg", ["-n", "--hidden", "--glob", "!.git/**", "--glob", "!node_modules/**", "--glob", "!.env*", "--", input.query, target], { cwd: context.workspace, timeoutMs: 30_000, signal: context.signal });
  if (result.code > 1) throw new Error(result.stderr || "La recherche a échoué.");
  return result.stdout || "Aucun résultat.";
}

function patchTargets(patch: string) {
  return [...patch.matchAll(/^\+\+\+\s+b\/(.+)$/gm)].map((match) => match[1]?.trim()).filter((value): value is string => Boolean(value));
}

async function applyProjectPatch(args: Record<string, unknown>, context: ToolContext) {
  if (context.mode === "read-only") throw new Error("Le mode lecture seule interdit les modifications.");
  const input = z.object({ patch: z.string().min(1).max(300_000) }).parse(args);
  const targets = patchTargets(input.patch);
  if (!targets.length) throw new Error("Le patch ne contient aucune cible git valide.");
  for (const target of targets) assertReadable(resolveInWorkspace(context.workspace, target));
  context.activity(`Modification de ${targets.slice(0, 3).join(", ")}`);
  const check = await runProcess("git", ["apply", "--check", "--whitespace=nowarn", "-"], { cwd: context.workspace, input: input.patch, timeoutMs: 30_000, signal: context.signal });
  if (check.code !== 0) throw new Error(check.stderr || "Le patch ne s'applique pas.");
  const applied = await runProcess("git", ["apply", "--whitespace=nowarn", "-"], { cwd: context.workspace, input: input.patch, timeoutMs: 30_000, signal: context.signal });
  if (applied.code !== 0) throw new Error(applied.stderr || "Le patch n'a pas pu être appliqué.");
  return `Patch appliqué : ${targets.join(", ")}`;
}

async function runProjectCommand(args: Record<string, unknown>, context: ToolContext) {
  const input = z.object({ command: z.string().min(1).max(2000), timeout_ms: z.number().int().min(1000).max(600_000).default(120_000) }).parse(args);
  if (isDestructiveCommand(input.command)) throw new Error("Cette commande destructive est bloquée par PinCode.");
  if (context.mode === "read-only" && !commandAllowedReadOnly(input.command)) throw new Error("Cette commande n'est pas disponible en mode lecture seule.");
  if (commandNeedsApproval(input.command, context.mode) && !(await context.confirm(`Exécuter : ${input.command}`))) throw new Error("Commande refusée par l'utilisateur.");
  context.activity(`Exécution de ${input.command.slice(0, 80)}`);
  const shell = process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
  const shellArgs = process.platform === "win32" ? ["/d", "/s", "/c", input.command] : ["-lc", input.command];
  let latestOutput = "";
  const result = await runProcess(shell, shellArgs, {
    cwd: context.workspace,
    timeoutMs: input.timeout_ms,
    signal: context.signal,
    onOutput: (chunk) => {
      latestOutput = `${latestOutput}${chunk}`.slice(-240).trim();
      const lastLine = latestOutput.split(/\r?\n/).filter(Boolean).at(-1);
      context.activity(lastLine ? `Exécution de ${input.command.slice(0, 55)}\n${lastLine.slice(0, 100)}` : `Exécution de ${input.command.slice(0, 80)}`);
    },
  });
  return `code=${result.code}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`;
}

async function gitStatus(context: ToolContext) {
  context.activity("Consultation de git status");
  const result = await runProcess("git", ["status", "--short"], { cwd: context.workspace, timeoutMs: 15_000, signal: context.signal });
  return result.code === 0 ? result.stdout || "Arbre de travail propre." : result.stderr;
}
