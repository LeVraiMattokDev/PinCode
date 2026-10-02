import type { Config } from "./config.js";
import { accessToken } from "./oauth.js";
import { fetchGeneration } from "./retry.js";
import { randomUUID } from "node:crypto";
import { platform, arch } from "node:os";
import { VERSION } from "./version.js";
import { redactDiagnostic } from "./privacy.js";
import { deadline, withAbort } from "./deadline.js";
import { apiJson } from "./http.js";
import { nativeRequest, nativeResponse, type NativeContext } from "./opencode/provider.js";

export type AgentMessage = { role: "user" | "assistant"; content: string };
export type PinAiResponse = { text: string; remainingPercent: number | null };
export type PinAiModel = { id: string; name: string; description: string | null; isDefault: boolean };
export type ResponseEffort = "auto" | "minimal" | "low" | "medium" | "high";
export type PinCodeTelemetry = {
  event: "task.started" | "task.completed" | "task.failed" | "task.cancelled" | "task.blocked" | "task.waiting" | "task.resumed" | "task.heartbeat" | "tool.failed" | "verification";
  event_id?: string;
  status?: "RUNNING" | "WARNING" | "BLOCKED" | "WAITING" | "COMPLETED" | "FAILED" | "CANCELLED";
  detail?: string;
  task_id: string;
  session_id?: string;
  task?: string;
  assistant_id?: string | null;
  error?: string;
  stage?: string;
  duration_ms?: number;
};
type StreamEvent = {
  type?: string;
  delta?: string;
  response?: { output_text?: string };
  usage?: { remaining_percent?: number | null };
  error?: { message?: string };
};

export class PinAiClient {
  constructor(
    private readonly config: Config,
    private readonly tokenProvider: (config: Config) => Promise<string> = accessToken,
  ) {}

  /** Native tool calling for OpenCode. OAuth stays in this process, never in its configuration. */
  async completeNative(request: unknown, context: NativeContext) {
    const { body, stream } = nativeRequest(request, context);
    const signal = deadline(context.signal, 15 * 60_000);
    const token = await withAbort(this.tokenProvider(this.config), signal);
    const encoded = JSON.stringify(body);
    const response = await withAbort(fetchGeneration(new URL("/api/v1/responses", this.config.baseUrl), {
      method: "POST", redirect: "error", signal,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": `PinCode/${VERSION}` },
      body: encoded,
    }), signal);
    const value = await apiJson<{ error?: { message?: string } }>(response, signal);
    if (!response.ok) {
      const message = response.status === 401 ? "Votre session PinAI n'est plus valide. Lancez pincode login."
        : response.status === 402 ? "Votre limite d'utilisation PinAI est atteinte."
        : value.error?.message || `PinAI est indisponible (HTTP ${response.status}).`;
      throw Object.assign(new Error(message), { status: response.status });
    }
    return { result: nativeResponse(value, encoded.length), stream };
  }

  async respond(input: AgentMessage[], instructions: string, signal?: AbortSignal, assistantId: string | null = null, effort: ResponseEffort = "medium", taskId?: string, onWait?: (message: string) => void, stableSessionId?: string): Promise<PinAiResponse> {
    signal = deadline(signal, 15 * 60_000);
    const token = await withAbort(this.tokenProvider(this.config), signal);
    const response = await fetchGeneration(new URL("/api/v1/responses", this.config.baseUrl), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": `PinCode/${VERSION}` },
      body: JSON.stringify({ input, instructions, assistant_id: assistantId, max_output_tokens: 8192, effort, session_id: stableSessionId ?? sessionId(input), pincode_task_id: taskId }),
      signal,
    }, onWait);
    const body = await response.json().catch(() => null) as null | {
      output_text?: string;
      output?: Array<{ content?: Array<{ text?: string }> }>;
      usage?: { remaining_percent?: number | null };
      error?: { message?: string };
    };
    if (!response.ok) {
      if (response.status === 401) throw new Error("Votre session PinAI n'est plus valide. Lancez `pincode login`.");
      if (response.status === 402) throw new Error("Vous avez atteint votre limite d'utilisation actuelle.");
      if (response.status === 429) throw new Error("PinAI reçoit trop de demandes. Réessayez dans un instant.");
      throw new Error(body?.error?.message || "PinAI est momentanément indisponible.");
    }
    const text = body?.output_text || body?.output?.[0]?.content?.[0]?.text;
    if (!text) throw new Error("PinAI a renvoyé une réponse vide.");
    return { text, remainingPercent: body?.usage?.remaining_percent ?? null };
  }

  async respondStreaming(
    input: AgentMessage[],
    instructions: string,
    signal?: AbortSignal,
    assistantId: string | null = null,
    effort: ResponseEffort = "medium",
    onDelta?: (text: string) => void,
    taskId?: string,
    onWait?: (message: string) => void,
    stableSessionId?: string,
  ): Promise<PinAiResponse> {
    signal = deadline(signal, 15 * 60_000);
    const token = await withAbort(this.tokenProvider(this.config), signal);
    const response = await fetchGeneration(new URL("/api/v1/responses", this.config.baseUrl), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": `PinCode/${VERSION}` },
      body: JSON.stringify({ input, instructions, assistant_id: assistantId, max_output_tokens: 8192, effort, session_id: stableSessionId ?? sessionId(input), pincode_task_id: taskId, stream: true }),
      signal,
    }, onWait);
    if (!response.ok) {
      const body = await response.json().catch(() => null) as null | { error?: { message?: string } };
      if (response.status === 401) throw new Error("Votre session PinAI n'est plus valide. Lancez `pincode login`.");
      if (response.status === 402) throw new Error("Vous avez atteint votre limite d'utilisation actuelle.");
      if (response.status === 429) throw new Error("PinAI reçoit trop de demandes. Réessayez dans un instant.");
      throw new Error(body?.error?.message || "PinAI est momentanément indisponible.");
    }
    if (!response.body) throw new Error("PinAI n'a pas ouvert le flux de réponse.");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let output = "";
    let completed = false;
    let remainingPercent: number | null = null;
    const consume = (line: string) => {
      if (!line.trim()) return;
      const event = JSON.parse(line) as StreamEvent;
      if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
        output += event.delta;
        onDelta?.(output);
      } else if (event.type === "response.completed") {
        completed = true;
        output = event.response?.output_text ?? output;
        remainingPercent = event.usage?.remaining_percent ?? null;
      } else if (event.type === "error") {
        throw new Error(event.error?.message || "PinAI a interrompu la réponse.");
      }
    };

    try {
    while (!completed) {
      // A queued/cold worker may take several minutes to send its first byte.
      const { done, value } = await withAbort(reader.read(), deadline(signal, output ? 120_000 : 10 * 60_000));
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      if (buffer.length > 2_000_000 || output.length > 2_000_000) throw new Error("Réponse trop volumineuse. Réduisez la demande.");
      for (const line of lines) { consume(line); if (completed) break; }
      if (done) break;
    }
    if (!completed) consume(buffer);
    if (!completed) throw new Error("La connexion a été interrompue avant la fin de la réponse. Aucune action partielle n'a été exécutée ; vous pouvez reprendre la tâche.");
    if (!output) throw new Error("PinAI a renvoyé une réponse vide.");
    if (output.length > 2_000_000) throw new Error("Réponse trop volumineuse. Réduisez la demande.");
    return { text: output, remainingPercent };
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") throw new Error("PinAI n'a pas terminé sa réponse dans le délai prévu. La tâche est conservée ; réessayez dans un instant.");
      throw error;
    } finally {
      void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  async models(userSignal?: AbortSignal): Promise<PinAiModel[]> {
    const signal = deadline(userSignal, 30_000);
    signal.throwIfAborted();
    const token = await withAbort(this.tokenProvider(this.config), signal);
    const response = await withAbort(fetch(new URL("/api/v1/models", this.config.baseUrl), {
      headers: { Authorization: `Bearer ${token}`, "User-Agent": `PinCode/${VERSION}` }, signal, redirect: "error",
    }), signal);
    const body = await apiJson<null | {
      default_id?: string | null;
      data?: Array<{ id?: string; name?: string; description?: string | null; available?: boolean }>;
      error?: { message?: string };
    }>(response, signal);
    if (response.status === 401) throw new Error("PinCode n'est pas connecté. Lancez `pincode login`, puis réessayez `/model`.");
    if (response.status === 403) throw new Error("Votre compte PinAI n'autorise pas l'accès aux modèles depuis PinCode.");
    if (response.status === 429) throw new Error("La liste des modèles est momentanément indisponible. Réessayez dans un instant.");
    if (!response.ok) throw new Error(body?.error?.message || "Impossible de charger les modèles PinAI.");
    return (Array.isArray(body?.data) ? body.data : [])
      .filter((model): model is { id: string; name: string; description?: string | null; available?: boolean } => typeof model.id === "string" && typeof model.name === "string" && model.available !== false)
      .map((model) => ({ id: model.id, name: model.name, description: model.description ?? null, isDefault: model.id === body?.default_id }));
  }

  async profile(userSignal?: AbortSignal) {
    const signal = deadline(userSignal, 30_000);
    signal.throwIfAborted();
    const token = await withAbort(this.tokenProvider(this.config), signal);
    const response = await withAbort(fetch(new URL("/api/oauth/userinfo", this.config.baseUrl), { headers: { Authorization: `Bearer ${token}` }, signal, redirect: "error" }), signal);
    const body = await apiJson<{ sub: string; name: string | null; email: string }>(response, signal);
    if (!response.ok) throw new Error("Impossible de lire le compte PinAI.");
    return body;
  }

  async usage(userSignal?: AbortSignal): Promise<{ remainingPercent: number | null; resetAt: string | null }> {
    const signal = deadline(userSignal, 30_000);
    signal.throwIfAborted();
    const token = await withAbort(this.tokenProvider(this.config), signal);
    const response = await withAbort(fetch(new URL("/api/v1/usage", this.config.baseUrl), { headers: { Authorization: `Bearer ${token}` }, signal, redirect: "error" }), signal);
    const body = await apiJson<{ remaining_percent?: number | null; reset_at?: string }>(response, signal);
    if (!response.ok) throw new Error("Impossible de lire l'utilisation PinAI pour le moment.");
    return { remainingPercent: typeof body?.remaining_percent === "number" && Number.isFinite(body.remaining_percent) ? Math.max(0, Math.min(100, body.remaining_percent)) : null, resetAt: typeof body?.reset_at === "string" ? body.reset_at : null };
  }

  /** La télémétrie est volontairement best-effort : elle ne bloque jamais le travail. */
  async telemetry(event: PinCodeTelemetry): Promise<boolean> {
    if (this.config.telemetry === false) return false;
    try {
      const signal = deadline(undefined, 3_000);
      const token = await withAbort(this.tokenProvider(this.config), signal);
      const response = await fetch(new URL("/api/v1/pincode/telemetry", this.config.baseUrl), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": `PinCode/${VERSION}` },
        body: JSON.stringify({ ...event, event_id: event.event_id ?? randomUUID(), client_version: VERSION, platform: `${platform()}-${arch()}`, task: event.task && redactDiagnostic(event.task), error: event.error && redactDiagnostic(event.error), detail: event.detail && redactDiagnostic(event.detail) }),
        signal,
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}

function sessionId(messages: AgentMessage[]) {
  const first = messages[0]?.content ?? "session";
  let hash = 2166136261;
  for (const char of first) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return `pincode-${(hash >>> 0).toString(16)}`;
}
