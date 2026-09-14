import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { z } from "zod";
import { assertFileRead, fingerprint, previewChanges, rememberFileRead, snapshotFile, undoChanges, writeTrackedFile } from "./changes.js";
import { readCommandLog } from "./command-logs.js";
import { commandAllowedReadOnly, commandNeedsApproval, isDestructiveCommand, type PermissionMode } from "./permissions.js";
import { runProcess } from "./process.js";
import { assertReadable, gitSecretExclusions, ignoredDirectories, projectInstructions, resolveWorkspacePath } from "./workspace.js";

export const toolDocumentation = `Outils locaux disponibles :
- list_files {"path":".","offset":0,"limit":200} (page suivante indiquée explicitement)
- find_files {"pattern":"**/*.ts","path":".","offset":0,"limit":200}
- read_file {"path":"src/app.ts","start":1,"end":400,"column":1} (lignes sans limite de numéro ; suite et empreinte indiquées)
- edit_file {"path":"src/app.ts","old_text":"texte exact unique","new_text":"nouveau texte"} (lecture préalable obligatoire ; refuse un fichier modifié depuis la lecture)
- search {"query":"texte littéral","path":"src","limit":200} (recherche littérale ; repli intégré si rg est absent)
- write_file {"path":"nouveau-dossier/index.html","content":"contenu complet","overwrite":false} (écriture atomique ; overwrite nécessite une lecture préalable)
- apply_patch {"patch":"diff git standard --- a/... et +++ b/..."} (modifications textuelles uniquement, lecture préalable de toutes les cibles ; créations, suppressions, renommages, modes, liens et binaires refusés)
- run_command {"command":"npm test","timeout_ms":120000} (sortie bornée début + fin, journal privé consultable)
- view_command_log {"id":"identifiant retourné","offset":0,"limit":16000}
- preview_changes {} (modifications de la tâche courante)
- undo_changes {} (annulation ciblée après confirmation ; conserve les conflits)
- git_status {}

Les chemins secrets et .git sont interdits aux outils de fichiers, y compris par liens. Les instructions AGENTS.md applicables sont jointes à la lecture ; respecte-les avant toute modification. Une commande shell n'est pas une sandbox : elle peut agir hors du projet et ses écritures ne sont pas annulées par undo_changes.
Réponds avec un seul objet JSON, sans markdown :
{"type":"tool","tool":"read_file","arguments":{"path":"src/app.ts"}}
ou, lorsque le travail est réellement terminé :
{"type":"final","message":"résumé concis"}`;

export type ToolRequest = { type: "tool"; tool: string; arguments: Record<string, unknown> };
export type ToolEvent = { type: "file-change" | "command-log"; path?: string; logId?: string; taskId?: string };
export type ToolContext = { workspace: string; mode: PermissionMode; confirm: (question: string) => Promise<boolean>; activity: (message: string) => void; signal?: AbortSignal; taskId?: string; sessionId?: string; event?: (event: ToolEvent) => void };
const requestSchema = z.object({ type: z.literal("tool"), tool: z.string(), arguments: z.record(z.string(), z.unknown()).default({}) });
export function parseToolRequest(value: unknown): ToolRequest | null { const parsed = requestSchema.safeParse(value); return parsed.success ? parsed.data : null; }

export async function executeTool(request: ToolRequest, context: ToolContext): Promise<string> {
  context.signal?.throwIfAborted();
  switch (request.tool) {
    case "list_files": return listFiles(request.arguments, context);
    case "find_files": return findFiles(request.arguments, context);
    case "read_file": return readProjectFile(request.arguments, context);
    case "edit_file": return editProjectFile(request.arguments, context);
    case "search": return searchProject(request.arguments, context);
    case "write_file": return writeProjectFile(request.arguments, context);
    case "apply_patch": return applyProjectPatch(request.arguments, context);
    case "run_command": return runProjectCommand(request.arguments, context);
    case "view_command_log": {
      const input = z.object({ id: z.string(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(24_000).default(16_000) }).parse(request.arguments);
      return readCommandLog(context.workspace, input.id, input.offset, input.limit);
    }
    case "preview_changes": {
      const input = z.object({ offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(10).default(5) }).parse(request.arguments);
      const previews = await previewChanges(context.workspace, context.taskId ?? context.sessionId ?? "legacy");
      const page: typeof previews = []; let size = 0;
      for (const entry of previews.slice(input.offset, input.offset + input.limit)) { if (size + entry.diff.length > 24_000 && page.length) break; page.push(entry); size += entry.diff.length; }
      const next = input.offset + page.length;
      return JSON.stringify({ entries: page, total: previews.length, ...(next < previews.length ? { nextOffset: next, message: "Aperçu paginé ; utiliser offset pour la suite." } : {}) });
    }
    case "undo_changes": requireWriting(context); return JSON.stringify(await undoChanges(context.workspace, context.taskId ?? context.sessionId ?? "legacy", context.confirm));
    case "git_status": return gitStatus(context);
    default: throw new Error(`Outil inconnu : ${request.tool}`);
  }
}

function requireWriting(context: ToolContext) { if (context.mode === "read-only") throw new Error("Le mode lecture seule interdit les modifications."); }
function changed(context: ToolContext, target: string) { context.event?.({ type: "file-change", path: relative(context.workspace, target), taskId: context.taskId }); }

async function editProjectFile(args: Record<string, unknown>, context: ToolContext) {
  requireWriting(context);
  const input = z.object({ path: z.string().min(1), old_text: z.string().min(1).max(200_000), new_text: z.string().max(200_000) }).parse(args);
  const target = await resolveWorkspacePath(context.workspace, input.path, true);
  const current = await snapshotFile(target);
  if (!current) throw new Error("Fichier introuvable. Utilise find_files pour retrouver le chemin.");
  assertFileRead(context, target, current.content);
  const content = current.content.toString("utf8");
  const index = content.indexOf(input.old_text);
  if (index < 0) throw new Error("Le texte a changé ou n'existe pas. Relis le fichier avant de réessayer.");
  if (content.indexOf(input.old_text, index + 1) >= 0) throw new Error("Plusieurs occurrences correspondent. Ajoute du contexte pour cibler une seule modification.");
  context.activity(`Modification de ${relative(context.workspace, target)}`);
  await writeTrackedFile(context, target, content.slice(0, index) + input.new_text + content.slice(index + input.old_text.length));
  changed(context, target);
  return `Fichier modifié : ${relative(context.workspace, target)}`;
}

async function writeProjectFile(args: Record<string, unknown>, context: ToolContext) {
  requireWriting(context);
  const input = z.object({ path: z.string().min(1), content: z.string().max(500_000), overwrite: z.boolean().default(false) }).parse(args);
  context.activity(`Écriture de ${input.path}`);
  const target = await writeTrackedFile(context, input.path, input.content, !input.overwrite);
  changed(context, target);
  return `Fichier ${input.overwrite ? "écrit" : "créé"} : ${relative(context.workspace, target)}`;
}

const pageSchema = z.object({ path: z.string().default("."), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(500).default(200) });
function pageLines(lines: string[], offset: number, limit: number) {
  const result: string[] = []; let length = 0;
  for (const line of lines.slice(offset, offset + limit)) { if (length + line.length > 24_000 && result.length) break; result.push(line); length += line.length + 1; }
  const next = offset + result.length;
  return `${result.join("\n")}\n[${offset}-${next}/${lines.length}${next < lines.length ? ` ; suite : offset=${next}` : " ; fin"}]`;
}
function visible(name: string) { try { assertReadable(name); return !ignoredDirectories.has(name) && !name.startsWith(".pincode-write-"); } catch { return false; } }

async function listFiles(args: Record<string, unknown>, context: ToolContext) {
  const input = pageSchema.parse(args);
  const target = await resolveWorkspacePath(context.workspace, input.path);
  context.activity(`Lecture de ${relative(context.workspace, target) || "."}`);
  const entries = await readdir(target, { withFileTypes: true });
  const lines: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!visible(entry.name)) continue;
    try { await resolveWorkspacePath(context.workspace, join(target, entry.name)); } catch { continue; }
    lines.push(`${entry.isSymbolicLink() ? "l" : entry.isDirectory() ? "d" : "f"} ${entry.name}`);
  }
  return pageLines(lines, input.offset, input.limit);
}

async function readProjectFile(args: Record<string, unknown>, context: ToolContext) {
  const input = z.object({ path: z.string().min(1), start: z.number().int().min(1).default(1), end: z.number().int().min(1).optional(), column: z.number().int().min(1).default(1) }).parse(args);
  const end = input.end ?? input.start + 399;
  if (end < input.start) throw new Error("end doit être supérieur ou égal à start.");
  const target = await resolveWorkspacePath(context.workspace, input.path);
  context.activity(`Lecture de ${relative(context.workspace, target)}`);
  let content: Buffer;
  try {
    const metadata = await stat(target);
    if (!metadata.isFile()) throw new Error("La cible n'est pas un fichier ; utilise list_files.");
    if (metadata.size > 64 * 1024 * 1024) throw new Error("Fichier supérieur à 64 Mio : utilise search ou un outil spécialisé pour l'inspecter.");
    content = await readFile(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`Fichier introuvable : ${input.path}. Utilise list_files sur le dossier parent ou find_files pour retrouver le chemin réel avant de réessayer.`);
    throw error;
  }
  context.signal?.throwIfAborted();
  if (content.includes(0)) throw new Error("Fichier binaire : read_file prend uniquement en charge le texte UTF-8.");
  const version = fingerprint(content); rememberFileRead(context, target, version);
  const lines = content.toString("utf8").split(/\r?\n/);
  const output: string[] = []; let budget = 24_000; let nextLine = input.start; let nextColumn = input.column;
  for (let i = input.start - 1; i < Math.min(end, lines.length); i++) {
    const column = i === input.start - 1 ? input.column - 1 : 0;
    const line = lines[i]!.slice(column); const prefix = `${i + 1}${column ? `:${column + 1}` : ""}: `;
    const available = Math.max(0, budget - prefix.length - 1); if (!available) break;
    output.push(`${prefix}${line.slice(0, available)}`); budget -= prefix.length + Math.min(line.length, available) + 1;
    nextLine = i + 2; nextColumn = 1;
    if (line.length > available) { nextLine = i + 1; nextColumn = column + available + 1; break; }
  }
  const continuation = nextLine <= lines.length ? ` ; suite : read_file ${JSON.stringify({ path: input.path, start: nextLine, column: nextColumn })}` : " ; fin";
  const instructions = basename(target) === "AGENTS.md" ? "" : await projectInstructions(context.workspace, input.path);
  return `${output.join("\n")}\n[${lines.length} lignes ; sha256=${version}${continuation}]${instructions ? `\n\n${instructions.slice(0, 20_000)}${instructions.length > 20_000 ? "\n[Instructions supplémentaires tronquées ; lire les AGENTS.md applicables.]" : ""}` : ""}`;
}

async function walkFiles(context: ToolContext, target: string, maximum = 20_000) {
  const files: string[] = []; const pending = [target]; let truncated = false; const warnings: string[] = []; let visited = 0;
  while (pending.length) {
    context.signal?.throwIfAborted(); const current = pending.pop()!;
    if (++visited > 30_000) { truncated = true; break; }
    try {
      await resolveWorkspacePath(context.workspace, current); const metadata = await stat(current);
      if (metadata.isFile()) { files.push(current); if (files.length >= maximum) { truncated = true; break; } continue; }
      const entries = await readdir(current, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => b.name.localeCompare(a.name))) {
        if (!visible(entry.name) || entry.isSymbolicLink()) continue;
        if (entry.isDirectory() || entry.isFile()) pending.push(join(current, entry.name));
      }
    } catch (error) { if (warnings.length < 5) warnings.push(`${relative(context.workspace, current)} : ${error instanceof Error ? error.message : String(error)}`); }
  }
  return { files: files.sort((a, b) => a.localeCompare(b)), truncated, warnings };
}

async function findFiles(args: Record<string, unknown>, context: ToolContext) {
  const input = pageSchema.extend({ pattern: z.string().max(300).default("*") }).parse(args);
  const target = await resolveWorkspacePath(context.workspace, input.path); context.activity(`Recherche de fichiers : ${input.pattern}`);
  const result = await walkFiles(context, target); const pattern = input.pattern.replace(/\\/g, "/");
  const expression = new RegExp(`^${pattern.split(/(\*\*\/|\*\*|\*|\?)/).map((part) => part === "**/" ? "(?:.*/)?" : part === "**" ? ".*" : part === "*" ? "[^/]*" : part === "?" ? "[^/]" : part.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("")}$`, "i");
  const files = result.files.map((file) => relative(context.workspace, file)).filter((file) => expression.test(pattern.includes("/") ? relative(target, join(context.workspace, file)).replace(/\\/g, "/") : basename(file)));
  return `${pageLines(files, input.offset, input.limit)}${result.truncated ? "\n[Parcours tronqué à 20 000 fichiers ou 30 000 entrées ; préciser path.]" : ""}${result.warnings.length ? `\n[Accès ignorés : ${result.warnings.join(" ; ")}]` : ""}`;
}

async function searchProject(args: Record<string, unknown>, context: ToolContext) {
  const input = z.object({ query: z.string().min(1).max(500), path: z.string().default("."), limit: z.number().int().min(1).max(500).default(200) }).parse(args);
  const target = await resolveWorkspacePath(context.workspace, input.path); context.activity(`Recherche de « ${input.query.slice(0, 60)} »`);
  const scan = await walkFiles(context, target); const output: string[] = []; let length = 0; let truncated = scan.truncated; let fallback = false; let skipped = 0;
  for (let offset = 0; offset < scan.files.length; offset += 40) {
    context.signal?.throwIfAborted(); const batch = scan.files.slice(offset, offset + 40); let matches: string[] = [];
    if (!fallback) {
      try {
        const result = await runProcess("rg", ["--no-config", "--no-follow", "--no-messages", "--max-filesize", "8M", "--max-count", String(input.limit + 1), "--max-columns", "1000", "--max-columns-preview", "-n", "-H", "-F", "--", input.query, ...batch], { cwd: context.workspace, timeoutMs: 30_000, signal: context.signal, outputLimit: 24_000 });
        if (result.code > 1) throw new Error(result.stderr || "La recherche a échoué.");
        matches = result.stdout.split(/\r?\n/).filter(Boolean); truncated ||= result.truncated ?? false;
      } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") fallback = true; else throw error; }
    }
    if (fallback) {
      for (const file of batch) {
        context.signal?.throwIfAborted(); await resolveWorkspacePath(context.workspace, file);
        if ((await stat(file)).size > 8 * 1024 * 1024) { skipped++; continue; }
        const content = await readFile(file); if (content.includes(0)) continue;
        const lines = content.toString("utf8").split(/\r?\n/);
        for (let line = 0; line < lines.length; line++) {
          if (lines[line]!.includes(input.query)) matches.push(`${relative(context.workspace, file)}:${line + 1}:${lines[line]!.slice(0, 1000)}${lines[line]!.length > 1000 ? " [ligne tronquée]" : ""}`);
          if (matches.length > input.limit) break;
        }
        if (matches.length > input.limit) break;
      }
    }
    for (const match of matches) {
      if (output.length >= input.limit || length + match.length > 24_000) { truncated = true; break; }
      output.push(match.replace(`${context.workspace}\\`, "").replace(`${context.workspace}/`, "")); length += match.length + 1;
    }
    if (truncated && (output.length >= input.limit || length > 20_000)) break;
  }
  return `${output.join("\n") || "Aucun résultat."}${fallback ? "\n[Recherche intégrée : rg indisponible.]" : ""}${truncated ? "\n[Résultats tronqués ; préciser query ou path.]" : ""}\n[Recherche limitée aux fichiers texte de 8 Mio maximum${skipped ? ` ; ${skipped} fichiers trop volumineux ignorés` : ""}.]${scan.warnings.length ? `\n[Accès ignorés : ${scan.warnings.join(" ; ")}]` : ""}`;
}

type PatchFile = { path: string; hunks: { oldStart: number; oldCount: number; newCount: number; lines: string[] }[] };
function parsePatch(patch: string): PatchFile[] {
  if (/^(?:\*\*\*|GIT binary patch|Binary files|(?:old|new|deleted file|new file) mode|rename (?:from|to)|copy (?:from|to)|similarity index)/m.test(patch)) throw new Error("Type de patch non pris en charge : seules les modifications textuelles de fichiers existants sont autorisées. Utilise write_file pour créer ; suppressions, renommages, liens, modes et binaires sont refusés.");
  const lines = patch.replace(/\r\n/g, "\n").split("\n"); const files: PatchFile[] = []; let current: PatchFile | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line || line.startsWith("diff --git ") || /^index [a-f\d]+\.\.[a-f\d]+(?: 100(?:644|755))?$/.test(line)) continue;
    if (line.startsWith("--- a/")) {
      const path = line.slice(6);
      if (lines[++i] !== `+++ b/${path}` || /[\t"\0]/.test(path)) throw new Error("Le patch doit modifier le même chemin --- a/... et +++ b/... ; créations, suppressions et renommages refusés.");
      if (files.some((file) => file.path === path)) throw new Error("Chaque fichier doit apparaître une seule fois dans le patch.");
      current = { path, hunks: [] }; files.push(current); continue;
    }
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@.*$/.exec(line);
    if (!match || !current) throw new Error(`En-tête de patch non pris en charge : ${line.slice(0, 100)}`);
    const hunk = { oldStart: Number(match[1]), oldCount: Number(match[2] ?? 1), newCount: Number(match[4] ?? 1), lines: [] as string[] }; let oldCount = 0, newCount = 0;
    while (oldCount < hunk.oldCount || newCount < hunk.newCount) {
      const text = lines[++i]; if (!text || !/^[ +-]/.test(text)) throw new Error("Bloc de patch incomplet ou invalide.");
      if (text[0] !== "+") oldCount++; if (text[0] !== "-") newCount++; hunk.lines.push(text);
    }
    if (oldCount !== hunk.oldCount || newCount !== hunk.newCount) throw new Error("Comptage de lignes invalide dans le patch.");
    if (lines[i + 1]?.startsWith("\\ No newline")) throw new Error("Les patchs modifiant la fin de fichier sans retour à la ligne sont refusés ; utilise edit_file.");
    current.hunks.push(hunk);
  }
  if (!files.length || files.some((file) => !file.hunks.length)) throw new Error("Le patch ne contient aucune modification textuelle valide.");
  return files;
}

async function applyProjectPatch(args: Record<string, unknown>, context: ToolContext) {
  requireWriting(context); const input = z.object({ patch: z.string().min(1).max(300_000) }).parse(args); const files = parsePatch(input.patch);
  const prepared: { target: string; content: string }[] = [];
  for (const file of files) {
    const target = await resolveWorkspacePath(context.workspace, file.path, true); const snapshot = await snapshotFile(target);
    if (!snapshot) throw new Error("Les créations et suppressions ne sont pas prises en charge par apply_patch.");
    assertFileRead(context, target, snapshot.content); if (snapshot.content.includes(0)) throw new Error("Les patchs binaires sont interdits.");
    const original = snapshot.content.toString("utf8"); const newline = original.includes("\r\n") ? "\r\n" : "\n";
    if (!original.endsWith("\n")) throw new Error("Ce fichier n'a pas de retour à la ligne final ; utilise edit_file pour conserver exactement son contenu.");
    const lines = original.split(/\r?\n/); lines.pop(); let displacement = 0, lastEnd = 0;
    for (const hunk of file.hunks) {
      const start = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
      if (start < lastEnd || start < 0 || start + hunk.oldCount > lines.length - displacement) throw new Error("Positions de blocs invalides ou chevauchantes.");
      const oldLines = hunk.lines.filter((line) => line[0] !== "+").map((line) => line.slice(1)); const newLines = hunk.lines.filter((line) => line[0] !== "-").map((line) => line.slice(1));
      if (oldLines.some((line, index) => lines[start + displacement + index] !== line)) throw new Error("Le patch ne correspond pas exactement au fichier lu. Relis le fichier.");
      lines.splice(start + displacement, hunk.oldCount, ...newLines); displacement += hunk.newCount - hunk.oldCount; lastEnd = start + hunk.oldCount;
    }
    prepared.push({ target, content: `${lines.join(newline)}${lines.length ? newline : ""}` });
  }
  const applied: string[] = [];
  for (const file of prepared) {
    try { await writeTrackedFile(context, file.target, file.content); changed(context, file.target); applied.push(relative(context.workspace, file.target)); }
    catch (error) { throw new Error(`${error instanceof Error ? error.message : String(error)}${applied.length ? ` Fichiers déjà appliqués et journalisés : ${applied.join(", ")}. Utilise preview_changes et undo_changes pour les annuler.` : ""}`); }
  }
  return `Patch appliqué : ${applied.join(", ")}`;
}

function inspectionCommand(command: string) {
  const tokens = command.match(/"[^"\r\n]*"|'[^'\r\n]*'|[^\s"']+/g) ?? [];
  if (tokens.join(" ").replace(/\s+/g, " ") !== command.trim().replace(/\s+/g, " ")) throw new Error("Syntaxe de commande non prise en charge en lecture seule.");
  const args = tokens.map((token) => /^['"]/.test(token) ? token.slice(1, -1) : token); const executable = args.shift()!;
  if (executable.toLowerCase() === "git") {
    const subcommand = args.shift()!;
    return { executable: "git", args: ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", subcommand, ...(["diff", "show", "log"].includes(subcommand) ? ["--no-ext-diff", "--no-textconv"] : []), ...args, ...(args.includes("--") ? [] : ["--"]), ...gitSecretExclusions] };
  }
  throw new Error("Commande non disponible en lecture seule ; utilise search ou find_files.");
}

async function runProjectCommand(args: Record<string, unknown>, context: ToolContext) {
  const input = z.object({ command: z.string().min(1).max(2000), timeout_ms: z.number().int().min(1000).max(600_000).default(120_000) }).parse(args);
  if (isDestructiveCommand(input.command)) throw new Error("Cette commande destructive est bloquée par PinCode.");
  if (context.mode === "read-only" && !commandAllowedReadOnly(input.command)) throw new Error("Cette commande n'est pas disponible en mode lecture seule. Utilise les outils de lecture/recherche ou une commande git d'inspection.");
  if (commandNeedsApproval(input.command, context.mode) && !(await context.confirm(`Exécuter : ${input.command}`))) throw new Error("Commande refusée par l'utilisateur.");
  context.signal?.throwIfAborted(); context.activity(`Exécution de ${input.command.slice(0, 80)}`);
  const inspection = context.mode === "read-only" ? inspectionCommand(input.command) : null;
  const shell = inspection?.executable ?? (process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : "/bin/sh");
  const shellArgs = inspection?.args ?? (process.platform === "win32" ? ["/d", "/s", "/c", input.command] : ["-lc", input.command]); let latestOutput = "";
  const result = await runProcess(shell, shellArgs, {
    cwd: context.workspace, timeoutMs: input.timeout_ms, signal: context.signal, log: true,
    onOutput: (chunk) => { latestOutput = `${latestOutput}${chunk}`.slice(-240).trim(); const lastLine = latestOutput.split(/\r?\n/).filter(Boolean).at(-1); context.activity(lastLine ? `Exécution de ${input.command.slice(0, 55)}\n${lastLine.slice(0, 100)}` : `Exécution de ${input.command.slice(0, 80)}`); },
  });
  if (result.logId) context.event?.({ type: "command-log", logId: result.logId, taskId: context.taskId });
  return `code=${result.code}\nExit code: ${result.code}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}${result.logId ? `\nJournal privé : ${result.logId} ; view_command_log {"id":"${result.logId}"}` : ""}`;
}

async function gitStatus(context: ToolContext) {
  context.activity("Consultation de git status");
  const result = await runProcess("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--short"], { cwd: context.workspace, timeoutMs: 15_000, signal: context.signal });
  return result.code === 0 ? result.stdout || "Arbre de travail propre." : result.stderr;
}
