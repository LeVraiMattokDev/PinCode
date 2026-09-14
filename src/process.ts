import { spawn } from "node:child_process";
import { BoundedOutput, saveCommandLog } from "./command-logs.js";

export type ProcessResult = { stdout: string; stderr: string; code: number; truncated?: boolean; logId?: string };

export function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; input?: string; timeoutMs?: number; shell?: boolean; signal?: AbortSignal; onOutput?: (chunk: string) => void; log?: boolean; outputLimit?: number },
): Promise<ProcessResult> {
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: options.shell ?? false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout = new BoundedOutput(options.outputLimit ?? 24_000);
    const stderr = new BoundedOutput(options.outputLimit ?? 24_000);
    const log = new BoundedOutput(250_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      const text = String(chunk);
      stdout.append(text);
      if (options.log) log.append(`[stdout] ${text}`);
      options.onOutput?.(text);
    });
    child.stderr.on("data", (chunk) => {
      const text = String(chunk);
      stderr.append(text);
      if (options.log) log.append(`[stderr] ${text}`);
      options.onOutput?.(text);
    });
    let timedOut = false;
    const stop = () => {
      if (!child.pid) return;
      if (process.platform === "win32") {
        const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        killer.on("error", () => child.kill());
      } else {
        try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      }
    };
    const abort = () => stop();
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    const timeout = setTimeout(() => { timedOut = true; stop(); }, options.timeoutMs ?? 120_000);
    child.on("error", (error) => {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      reject(Object.assign(new Error(`Impossible de lancer ${command} : ${error.message}`), { code: (error as NodeJS.ErrnoException).code }));
    });
    child.stdin.on("error", () => undefined);
    child.on("close", async (code) => {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      let logId: string | undefined;
      let logError = "";
      if (options.log) {
        try { logId = await saveCommandLog(options.cwd, `Commande : ${command} ${args.join(" ")}\ncode=${code ?? 1}\n${log.text()}`); }
        catch (error) { logError = `\nJournal indisponible : ${error instanceof Error ? error.message : String(error)}`; }
      }
      const logHint = logId ? `\nJournal privé : ${logId} (view_command_log).` : logError;
      if (options.signal?.aborted) { reject(new Error(`Commande arrêtée : ${String(options.signal.reason ?? "annulée")}${logHint}\n${stderr.text().slice(-1000) || stdout.text().slice(-1000)}`)); return; }
      if (timedOut) { reject(new Error(`Commande interrompue après ${Math.round((options.timeoutMs ?? 120_000) / 1000)} secondes.${logHint} Dernière sortie : ${stderr.text().slice(-1000) || stdout.text().slice(-1000)}`)); return; }
      resolve({ stdout: stdout.text(), stderr: `${stderr.text()}${logError}`, code: code ?? 1, truncated: stdout.truncated || stderr.truncated, ...(logId ? { logId } : {}) });
    });
    if (options.input) child.stdin.write(options.input);
    child.stdin.end();
  });
}
