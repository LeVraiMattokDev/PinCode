import { mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";

function code(error: unknown) { return (error as NodeJS.ErrnoException)?.code; }
const pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

export class FileLockedError extends Error {
  constructor(public readonly path: string) {
    super(`Une autre fenêtre utilise encore ces données. Réessayez dans un instant. Verrou : ${path}`);
    this.name = "FileLockedError";
  }
}

async function abandoned(path: string) {
  try {
    const details = JSON.parse(await readFile(path, "utf8")) as { pid?: number };
    if (!Number.isSafeInteger(details.pid) || !details.pid || details.pid <= 0) return false;
    try { process.kill(details.pid, 0); return false; }
    catch (error) { return code(error) === "ESRCH"; }
  } catch (error) {
    if (code(error) === "ENOENT") return false;
    // A process may have exited between creation and writing its owner record.
    const details = await stat(path).catch(() => null);
    return details !== null && Date.now() - details.mtimeMs > 60_000;
  }
}

async function recoverAbandonedLock(path: string) {
  // Serialize recovery so two waiters cannot unlink a newly acquired lock.
  const recoveryPath = `${path}.recovery`;
  let recovery;
  try { recovery = await open(recoveryPath, "wx", 0o600); }
  catch (error) { if (code(error) === "EEXIST") return; throw error; }
  try { if (await abandoned(path)) await unlink(path).catch((error) => { if (code(error) !== "ENOENT") throw error; }); }
  finally { await recovery.close(); await unlink(recoveryPath).catch(() => undefined); }
}

/** A short cross-process critical section. Pass the full path of the lock file. */
export async function withFileLock<T>(path: string, action: () => Promise<T>, timeoutMs = 5000): Promise<T> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const waitLimit = Number.isFinite(timeoutMs) ? Math.max(1, Math.min(30_000, timeoutMs)) : 5000;
  const startedAt = Date.now();
  for (let attempt = 0; attempt === 0 || Date.now() - startedAt < waitLimit; attempt += 1) {
    let handle;
    try { handle = await open(path, "wx", 0o600); }
    catch (error) {
      if (code(error) !== "EEXIST") throw error;
      if (attempt % 10 === 0) await recoverAbandonedLock(path);
      await pause(40 + Math.floor(Math.random() * 20));
      continue;
    }
    try {
      await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      return await action();
    } finally {
      await handle.close();
      await unlink(path).catch((error) => { if (code(error) !== "ENOENT") throw error; });
    }
  }
  throw new FileLockedError(path);
}
