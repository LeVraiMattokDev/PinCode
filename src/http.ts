import { withAbort } from "./deadline.js";

/** Bound bytes while reading, including stalled bodies and non-JSON gateway errors. */
export async function apiJson<T>(response: Response, signal: AbortSignal): Promise<T> {
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let text = ""; let bytes = 0;
  try {
    signal.throwIfAborted();
    if (reader) while (true) {
      const { done, value } = await withAbort(reader.read(), signal);
      if (done) { text += decoder.decode(); break; }
      bytes += value.byteLength;
      if (bytes > 2_000_000) throw new Error("Réponse PinAI trop volumineuse. La tâche est conservée.");
      text += decoder.decode(value, { stream: true });
    }
    try { return JSON.parse(text) as T; }
    catch {
      // Keep HTTP status diagnostics useful when a proxy returns an HTML page.
      if (!response.ok) return {} as T;
      throw new Error("PinAI a renvoyé une réponse illisible ou incomplète. La tâche est conservée ; vous pouvez la reprendre.");
    }
  } finally {
    if (reader) { void reader.cancel().catch(() => undefined); reader.releaseLock(); }
  }
}
