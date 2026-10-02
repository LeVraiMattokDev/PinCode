import type { PinAiModel } from "./client.js";
import type { ResponseEffort } from "./client.js";

export const commandHelp = [
  "/model — voir les modèles disponibles",
  "/model <numéro ou nom> — choisir un modèle",
  "/plan [demande] — préparer un plan en lecture seule ou revoir le plan prêt",
  "/build [instruction] — exécuter explicitement le plan préparé",
  "/continue [instruction] — reprendre le travail interrompu et son plan",
  "/task — voir le plan, les fichiers et les vérifications",
  "/diff — consulter les changements Git",
  "/sessions [recherche] — retrouver une session par nom ou contenu",
  "/resume <identifiant> — reprendre une session",
  "/rename <nom> — nommer la session actuelle",
  "/history — réafficher toute la conversation de la session",
  "/usage — afficher l'utilisation et la prochaine remise à zéro",
  "/changes [tâche] — voir les fichiers modifiés par PinCode",
  "/undo [tâche] — restaurer les changements après confirmation",
  "/mcp — afficher les serveurs et outils configurés",
  "/effort <rapide|équilibré|approfondi> — régler la profondeur",
  "/mode <read-only|workspace|autonomous> — changer les permissions",
  "/whoami — afficher le compte PinAI connecté",
  "/status — afficher le projet, le modèle et le mode actifs",
  "/new — commencer une nouvelle session",
  "/clear — nettoyer l'écran sans effacer la session",
  "/quit — quitter PinCode",
  "",
  "Entrée : envoyer · Alt/Shift+Entrée ou Ctrl+J : nouvelle ligne",
  "↑↓ : rappels et déplacement · Page↑/Page↓ : parcourir la conversation",
  "Ctrl+P : commandes · Échap : fermer le menu ou arrêter le travail",
  "Tab : compléter · Coller : insérer le texte sans l'envoyer",
].join("\n");

const commands = ["/model ", "/effort ", "/mode ", "/plan ", "/build", "/continue", "/task", "/diff", "/sessions", "/resume ", "/rename ", "/history", "/usage", "/changes", "/undo", "/mcp", "/whoami", "/status", "/new", "/clear", "/help", "/quit"];

const descriptions: Record<string, string> = {
  "/continue": "Reprendre la tâche interrompue",
  "/task": "Voir le plan et les vérifications",
  "/plan": "Préparer ou consulter un plan",
  "/build": "Exécuter le plan préparé",
  "/diff": "Consulter les changements Git",
  "/sessions": "Lister les sessions du projet",
  "/resume": "Reprendre une session sauvegardée",
  "/rename": "Nommer la session",
  "/history": "Réafficher toute la conversation",
  "/usage": "Consulter l'utilisation du forfait",
  "/changes": "Voir les changements de la dernière tâche",
  "/undo": "Annuler les changements après confirmation",
  "/mcp": "Consulter les outils MCP configurés",
  "/model": "Choisir le modèle",
  "/effort": "Régler la profondeur de réflexion",
  "/mode": "Changer les permissions",
  "/whoami": "Afficher le compte connecté",
  "/status": "Afficher l'état de la session",
  "/new": "Commencer une nouvelle session",
  "/clear": "Nettoyer le terminal",
  "/help": "Afficher toutes les commandes",
  "/quit": "Quitter PinCode",
};

export function completionDescription(completion: string) {
  return descriptions[completion.trim().split(/\s+/)[0] ?? ""] ?? "Compléter la commande";
}

export function commandCompletions(input: string, models: PinAiModel[] = []) {
  if (!input.startsWith("/")) return [];
  const separator = input.indexOf(" ");
  if (separator === -1) return commands.filter((command) => command.trimStart().startsWith(input.toLowerCase()));
  const command = input.slice(0, separator).toLowerCase();
  const query = input.slice(separator + 1).toLocaleLowerCase("fr");
  const values = command === "/mode"
    ? ["read-only", "workspace", "autonomous"]
    : command === "/effort"
      ? ["auto", "rapide", "équilibré", "approfondi"]
      : command === "/model"
        ? uniqueModelNames(models)
        : [];
  return [...new Set(values)]
    .filter((value) => value.toLocaleLowerCase("fr").startsWith(query))
    .map((value) => `${command} ${value}`);
}

function uniqueModelNames(models: PinAiModel[]) {
  const names = new Map<string, string>();
  for (const model of models) {
    const name = model.name.trim();
    if (!name) continue;
    const key = name.toLocaleLowerCase("fr");
    if (!names.has(key)) names.set(key, name);
  }
  return [...names.values()];
}

export const effortLabels: Record<ResponseEffort, string> = {
  auto: "Automatique",
  minimal: "Minimal",
  low: "Rapide",
  medium: "Équilibré",
  high: "Approfondi",
};

export function effortSelection(value: string): ResponseEffort | undefined {
  const normalized = value.trim().toLocaleLowerCase("fr").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const aliases: Record<string, ResponseEffort> = {
    auto: "auto", automatique: "auto", minimal: "minimal",
    low: "low", rapide: "low", fast: "low",
    medium: "medium", equilibre: "medium", balanced: "medium",
    high: "high", approfondi: "high", deep: "high",
  };
  return aliases[normalized];
}

export function modelSelection(models: PinAiModel[], query: string): PinAiModel | undefined {
  const wanted = query.trim();
  if (["auto", "automatic", "automatique", "0"].includes(wanted.toLowerCase())) return undefined;
  const number = Number.parseInt(wanted, 10);
  if (String(number) === wanted && number >= 1) return models[number - 1];
  return models.find((model) => model.id === wanted || model.name.toLocaleLowerCase("fr") === wanted.toLocaleLowerCase("fr"));
}

export function modelsText(models: PinAiModel[], activeId: string | null) {
  const rows = [
    ...models.map((model, index) => `${index + 1}. ${model.name}${model.isDefault ? "  · par défaut" : ""}${model.id === activeId ? "  ✓ actif" : ""}${model.description ? `\n   ${model.description}` : ""}`),
  ];
  return `Modèles disponibles avec votre forfait :\n${rows.join("\n")}\n\nChoisissez avec /model <numéro>, par exemple /model 1.`;
}
