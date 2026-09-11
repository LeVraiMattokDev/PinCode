import { spawn } from "node:child_process";

export type ProcessResult = { stdout: string; stderr: string; code: number };

export function runProcess(
  command: string,
  args: string[],
  options: { cwd: string; input?: string; timeoutMs?: number; shell?: boolean; signal?: AbortSignal; onOutput?: (chunk: string) => void },
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: options.shell ?? false,
      windowsHide: true,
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
    child.on("error", reject);
    const abort = () => child.kill();
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    const timeout = setTimeout(() => child.kill(), options.timeoutMs ?? 120_000);
    child.on("close", (code) => {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      resolve({ stdout: stdout.slice(0, limit), stderr: stderr.slice(0, limit), code: code ?? 1 });
    });
    if (options.input) child.stdin.write(options.input);
    child.stdin.end();
  });
}
