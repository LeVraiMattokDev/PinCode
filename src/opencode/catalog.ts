import { z } from "zod";

const path = z.string().min(1);
const pagination = { path: path.optional(), offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(500).optional() };
const definitions = {
  list_files: { description: "Liste paginée des fichiers visibles du projet.", schema: z.object(pagination) },
  find_files: { description: "Recherche des chemins par glob dans le projet.", schema: z.object({ ...pagination, pattern: z.string().min(1) }) },
  read_file: { description: "Lit un fichier et mémorise son empreinte avant toute modification. Instructions AGENTS.md jointes.", schema: z.object({ path, start: z.number().int().positive().optional(), end: z.number().int().positive().optional(), column: z.number().int().positive().optional() }) },
  edit_file: { description: "Remplace un texte exact unique après lecture. Refuse une version modifiée entre-temps.", schema: z.object({ path, old_text: z.string().min(1).max(200_000), new_text: z.string().max(200_000) }) },
  write_file: { description: "Crée un fichier ou le réécrit après lecture avec overwrite=true. Écriture atomique et sauvegarde pour annulation.", schema: z.object({ path, content: z.string().max(500_000), overwrite: z.boolean().optional() }) },
  search: { description: "Recherche du texte littéral dans les fichiers autorisés.", schema: z.object({ query: z.string().min(1), path: path.optional(), limit: z.number().int().positive().max(200).optional() }) },
  apply_patch: { description: "Applique un diff git textuel après lecture de toutes les cibles ; pas de création/suppression/renommage.", schema: z.object({ patch: z.string().min(1) }) },
  run_command: { description: "Exécute une commande avec les permissions PinCode. Les écritures shell ne sont pas annulables. Code de sortie et journal retournés.", schema: z.object({ command: z.string().min(1), timeout_ms: z.number().int().positive().max(600_000).optional() }) },
  view_command_log: { description: "Lit une page d'un journal de commande.", schema: z.object({ id: z.string(), offset: z.number().int().min(0).optional(), limit: z.number().int().positive().max(24_000).optional() }) },
  preview_changes: { description: "Affiche les changements de la tâche courante.", schema: z.object({ offset: z.number().int().min(0).optional(), limit: z.number().int().positive().max(10).optional() }) },
  undo_changes: { description: "Annule les changements locaux de la tâche après confirmation, en conservant les conflits.", schema: z.object({}) },
  git_status: { description: "Affiche l'état Git du projet.", schema: z.object({}) },
  update_plan: { description: "Conserve les décisions et les étapes restantes. Vider remaining lorsque toutes les étapes sont terminées.", schema: z.object({ decisions: z.array(z.string().max(500)).max(20), remaining: z.array(z.string().max(500)).max(20) }) },
  mcp_list: { description: "Liste les serveurs externes personnels, ou connecte un serveur et liste ses outils après autorisation.", schema: z.object({ server: z.string().optional() }) },
  mcp_call: { description: "Appelle un outil externe déjà listé après confirmation explicite.", schema: z.object({ server: z.string(), tool: z.string(), arguments: z.record(z.string(), z.unknown()) }) },
  delegate: { description: "Au maximum deux inspections indépendantes, sans écriture, commande shell, extension ou délégation récursive.", schema: z.object({ tasks: z.array(z.string().min(10).max(2000)).min(1).max(2) }) },
  finish: { description: "Termine la tâche avec un résumé des actions et tests réellement exécutés. status=warning si des vérifications manquent, blocked si le travail reste bloqué. Aucun outil ne peut être exécuté après.", schema: z.object({ message: z.string().min(1).max(40_000), status: z.enum(["completed", "warning", "blocked"]) }) },
};

export type ToolName = keyof typeof definitions;
export function parseNativeTool(name: string, args: unknown) {
  if (!Object.hasOwn(definitions, name)) throw new Error(`Outil inconnu : ${name}`);
  return definitions[name as ToolName].schema.parse(args) as Record<string, unknown>;
}

export function nativeCatalog(readOnly: boolean, delegated = false) {
  return Object.entries(definitions).filter(([name]) => {
    if (delegated) return ["list_files", "find_files", "read_file", "search", "git_status", "update_plan", "finish"].includes(name);
    return !readOnly || !["edit_file", "write_file", "apply_patch", "undo_changes", "mcp_list", "mcp_call"].includes(name);
  }).map(([name, value]) => ({ name, description: value.description,
    inputSchema: z.toJSONSchema(value.schema) as { type: "object"; properties: Record<string, unknown> },
  }));
}
