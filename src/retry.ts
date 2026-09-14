import { setTimeout as delay } from "node:timers/promises";

export async function fetchGeneration(
  url: URL,
  init: RequestInit,
  onWait?: (message: string) => void,
  wait: (ms: number, signal?: AbortSignal) => Promise<void> = async (ms, signal) => { await delay(ms, undefined, { signal }); },
) {
  let elapsedWait = 0;
  for (let attempt = 0; ; attempt += 1) {
    init.signal?.throwIfAborted();
    const response = await fetch(url, init);
    // Only retry explicit rejection before generation, never a partial stream.
    if (response.status !== 429 || attempt >= 3) return response;
    const header = response.headers.get("retry-after");
    const seconds = header?.trim() ? Number(header) : NaN;
    const parsed = Number.isFinite(seconds) ? seconds * 1000 : header ? Date.parse(header) - Date.now() : NaN;
    const ms = Number.isFinite(parsed) ? Math.max(1000, parsed) : 15_000 * (attempt + 1);
    if (elapsedWait + ms > 180_000) return response;
    await response.body?.cancel();
    elapsedWait += ms;
    onWait?.(`Limite temporaire · reprise dans ${Math.ceil(ms / 1000)} s · Ctrl+C pour arrêter`);
    await wait(ms, init.signal ?? undefined);
    onWait?.("Reprise de la demande");
  }
}
