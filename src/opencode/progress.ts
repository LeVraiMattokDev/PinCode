import type { TaskReport, TaskState } from "../session.js";

export type AgentProgress = {
  task: TaskState;
  requests: number;
  maxRequests: number;
  actions: number;
  remainingPercent: number | null;
};

export function taskDetails(task: TaskState) {
  return [
    `Objectif : ${task.objective}`,
    `Décisions :\n${task.decisions.map((item) => `• ${item}`).join("\n") || "Aucune décision enregistrée."}`,
    `Reste à faire :\n${task.remaining.map((item, index) => `${index + 1}. ${item}`).join("\n") || "Aucune étape restante enregistrée."}`,
    `Fichiers modifiés :\n${task.changedFiles.join("\n") || "Aucun fichier enregistré."}`,
    `Vérifications :\n${task.checks.join("\n") || "Aucune vérification exécutée."}`,
  ].join("\n\n");
}


export function taskReportDetails(report: TaskReport) {
  const labels = { completed: "Terminé", warning: "À vérifier", blocked: "Bloqué", cancelled: "Arrêté", failed: "Échec" };
  return `${labels[report.status]} · ${report.finishedAt}\n${report.message}\n\n${taskDetails(report.task)}`;
}
