import type { Config } from "./config.js";
import { accessToken } from "./oauth.js";
import { fetchGeneration } from "./retry.js";

export type AgentMessage = { role: "user" | "assistant"; content: string };
export type PinAiResponse = { text: string; remainingPercent: number | null };
export type PinAiModel = { id: string; name: string; description: string | null; isDefault: boolean };
export type ResponseEffort = "auto" | "minimal" | "low" | "medium" | "high";
export type PinCodeTelemetry = {
  event: "task.started" | "task.completed" | "task.failed" | "task.cancelled" | "tool.failed";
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

  async respond(input: AgentMessage[], instructions: string, signal?: AbortSignal, assistantId: string | null = null, effort: ResponseEffort = "medium", taskId?: string, onWait?: (message: string) => void): Promise<PinAiResponse> {
    const token = await this.tokenProvider(this.config);
    const response = await fetchGeneration(new URL("/api/v1/responses", this.config.baseUrl), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": "PinCode/0.1" },
      body: JSON.stringify({ input, instructions, assistant_id: assistantId, max_output_tokens: 8192, effort, session_id: sessionId(input), pincode_task_id: taskId }),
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
  ): Promise<PinAiResponse> {
    const token = await this.tokenProvider(this.config);
    const response = await fetchGeneration(new URL("/api/v1/responses", this.config.baseUrl), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": "PinCode/0.3" },
      body: JSON.stringify({ input, instructions, assistant_id: assistantId, max_output_tokens: 8192, effort, session_id: sessionId(input), pincode_task_id: taskId, stream: true }),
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
    let remainingPercent: number | null = null;
    const consume = (line: string) => {
      if (!line.trim()) return;
      const event = JSON.parse(line) as StreamEvent;
      if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
        output += event.delta;
        onDelta?.(output);
      } else if (event.type === "response.completed") {
        output = event.response?.output_text ?? output;
        remainingPercent = event.usage?.remaining_percent ?? null;
      } else if (event.type === "error") {
        throw new Error(event.error?.message || "PinAI a interrompu la réponse.");
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) consume(line);
      if (done) break;
    }
    consume(buffer);
    if (!output) throw new Error("PinAI a renvoyé une réponse vide.");
    return { text: output, remainingPercent };
  }

  async models(): Promise<PinAiModel[]> {
    const token = await this.tokenProvider(this.config);
    const response = await fetch(new URL("/api/v1/models", this.config.baseUrl), {
      headers: { Authorization: `Bearer ${token}`, "User-Agent": "PinCode/0.2" },
    });
    const body = await response.json().catch(() => null) as null | {
      default_id?: string | null;
      data?: Array<{ id?: string; name?: string; description?: string | null; available?: boolean }>;
      error?: { message?: string };
    };
    if (response.status === 401) throw new Error("PinCode n'est pas connecté. Lancez `pincode login`, puis réessayez `/model`.");
    if (response.status === 403) throw new Error("Votre compte PinAI n'autorise pas l'accès aux modèles depuis PinCode.");
    if (response.status === 429) throw new Error("La liste des modèles est momentanément indisponible. Réessayez dans un instant.");
    if (!response.ok) throw new Error(body?.error?.message || "Impossible de charger les modèles PinAI.");
    return (body?.data ?? [])
      .filter((model): model is { id: string; name: string; description?: string | null; available?: boolean } => typeof model.id === "string" && typeof model.name === "string" && model.available !== false)
      .map((model) => ({ id: model.id, name: model.name, description: model.description ?? null, isDefault: model.id === body?.default_id }));
  }

  async profile() {
    const token = await this.tokenProvider(this.config);
    const response = await fetch(new URL("/api/oauth/userinfo", this.config.baseUrl), { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error("Impossible de lire le compte PinAI.");
    return response.json() as Promise<{ sub: string; name: string | null; email: string }>;
  }

  /** La télémétrie est volontairement best-effort : elle ne bloque jamais le travail. */
  async telemetry(event: PinCodeTelemetry): Promise<boolean> {
    try {
      const token = await this.tokenProvider(this.config);
      const response = await fetch(new URL("/api/v1/pincode/telemetry", this.config.baseUrl), {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": "PinCode/0.4" },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(3_000),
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
