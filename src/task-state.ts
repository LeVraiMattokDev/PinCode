import { createHash } from "node:crypto";
import type { TaskState } from "./session.js";

export function taskReminder(task: TaskState) {
  return `Tâche actuelle (prioritaire sur les anciennes demandes de la session) :\n${task.objective.slice(0, 12_000)}\nDécisions : ${task.decisions.join("; ").slice(0, 4000)}\nReste à faire : ${task.remaining.join("; ").slice(0, 4000)}\nFichiers modifiés : ${task.changedFiles.join(", ").slice(0, 3000)}\nVérifications réellement exécutées : ${task.checks.join("; ").slice(-6000)}`;
}

/** Repeated tool/result pairs with no intervening writes are not progress. */
export class ProgressGuard {
  private seen = new Map<string, number>();
  private consecutiveFailures = 0;
  record(tool: string, args: unknown, output: string, failed: boolean, changed: boolean): "continue" | "warn" | "stop" {
    if (changed) { this.seen.clear(); this.consecutiveFailures = 0; return "continue"; }
    this.consecutiveFailures = failed ? this.consecutiveFailures + 1 : 0;
    const key = createHash("sha256").update(JSON.stringify([tool, args, output])).digest("hex");
    const count = (this.seen.get(key) ?? 0) + 1;
    this.seen.set(key, count);
    if (count >= 4 || this.consecutiveFailures >= 6) return "stop";
    return count >= 2 || this.consecutiveFailures >= 3 ? "warn" : "continue";
  }
}

export function finalAssessment(task: TaskState, requested: "completed" | "warning" | "blocked" = "completed") {
  if (requested === "blocked") return "blocked";
  if (requested === "warning" || task.remaining.length || (task.changedFiles.length && !task.checks.some((c) => c.startsWith("OK :"))) || task.checks.some((c) => c.startsWith("ÉCHEC :"))) return "warning";
  return "completed";
}
