import { spawn } from "node:child_process";

export type ProcessResult = { stdout: string; stderr: string; code: number };

export function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; input?: string; timeoutMs?: number; shell?: boolean; signal?: AbortSignal; onOutput?: (chunk: string) => void },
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
    let stdout = "";
    let stderr = "";
    const limit = 100_000;
    child.stdout.on("data", (chunk) => {
      const text = String(chunk);
      if (stdout.length < limit) stdout += text;
      options.onOutput?.(text);
    });
    child.stderr.on("data", (chunk) => {
      const text = String(chunk);
      if (stderr.length < limit) stderr += text;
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
      reject(error);
    });
    child.stdin.on("error", () => undefined);
    child.on("close", (code) => {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      if (options.signal?.aborted) { reject(options.signal.reason ?? new Error("Commande arrêtée.")); return; }
      if (timedOut) { reject(new Error(`Commande interrompue après ${Math.round((options.timeoutMs ?? 120_000) / 1000)} secondes. Dernière sortie : ${(stderr || stdout).slice(-1000)}`)); return; }
      resolve({ stdout: stdout.slice(0, limit), stderr: stderr.slice(0, limit), code: code ?? 1 });
    });
    if (options.input) child.stdin.write(options.input);
    child.stdin.end();
  });
}
