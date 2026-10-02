import { z } from "zod";
import type { ResponseEffort } from "../client.js";

const toolCall = z.object({ id: z.string().min(1), type: z.literal("function"), function: z.object({ name: z.string().min(1), arguments: z.string() }) });
const text = z.union([z.string(), z.array(z.object({ type: z.literal("text"), text: z.string() }))]).nullish();
const schema = z.object({
  model: z.literal("selected"), stream: z.boolean().optional(),
  messages: z.array(z.object({ role: z.enum(["system", "developer", "user", "assistant", "tool"]), content: text, tool_calls: z.array(toolCall).nullish(), tool_call_id: z.string().nullish() })).min(1).max(400),
  tools: z.array(z.object({ type: z.literal("function"), function: z.object({ name: z.string(), description: z.string().optional(), parameters: z.unknown() }) })).max(128).optional(),
  tool_choice: z.union([z.enum(["auto", "none", "required"]), z.object({ type: z.literal("function"), function: z.object({ name: z.string() }) })]).optional(),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().positive().optional(),
});
export type NativeContext = { assistantId: string; taskId: string; sessionId: string; effort: ResponseEffort; instructions: string; signal?: AbortSignal };
export type NativeResponse = { text: string; toolCalls: z.infer<typeof toolCall>[]; finish: string; remainingPercent: number | null; inputTokens: number; outputTokens: number };

export function nativeRequest(value: unknown, context: NativeContext) {
  const parsed = schema.parse(value);
  const strings = (value: z.infer<typeof text>) => typeof value === "string" ? value : value?.map((part) => part.text).join("\n") ?? "";
  const instructions = parsed.messages.filter((m) => m.role === "system" || m.role === "developer").map((m) => strings(m.content));
  const input = parsed.messages.filter((m) => m.role !== "system" && m.role !== "developer").map((m) => ({
    role: m.role, content: strings(m.content) || (m.role === "tool" ? "" : null),
    ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}), ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
  }));
  // Reattach task state on every model request, including after native compaction.
  instructions.push(context.instructions);
  const body = { input, instructions: instructions.join("\n\n"), assistant_id: context.assistantId,
    session_id: context.sessionId, pincode_task_id: context.taskId, effort: context.effort,
    max_output_tokens: Math.max(64, Math.min(8192, parsed.max_tokens ?? 8192)),
    ...(parsed.tools?.length ? { tools: parsed.tools, tool_choice: parsed.tool_choice ?? "auto" } : {}),
    ...(parsed.temperature === undefined ? {} : { temperature: parsed.temperature }), stream: false,
  };
  if (JSON.stringify(body).length > 400_000) throw new Error("Le contexte dépasse la limite PinAI. Reprenez dans une nouvelle session.");
  return { body, stream: parsed.stream === true };
}

export function nativeResponse(value: unknown, inputCharacters: number): NativeResponse {
  const parsed = z.object({ output_text: z.string().optional(), tool_calls: z.array(toolCall).optional(),
    finish_reason: z.string().optional(), usage: z.object({ remaining_percent: z.number().finite().nullable().optional() }).optional(),
  }).parse(value);
  const calls = parsed.tool_calls ?? [];
  if (new Set(calls.map((call) => call.id)).size !== calls.length) throw new Error("PinAI a renvoyé des appels d'outils en double.");
  // No tool can run from an incomplete generation, even if the JSON parses.
  if (parsed.finish_reason === "length") throw new Error("Réponse PinAI tronquée. Aucune action partielle n'a été exécutée.");
  if (parsed.finish_reason === "content_filter") throw new Error("La réponse a été filtrée par PinAI.");
  for (const call of calls) {
    const args: unknown = JSON.parse(call.function.arguments);
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Arguments d'outil PinAI invalides.");
  }
  if (!parsed.output_text?.trim() && !calls.length) throw new Error("PinAI a renvoyé une réponse vide.");
  return { text: parsed.output_text ?? "", toolCalls: calls, finish: calls.length ? "tool_calls" : "stop",
    remainingPercent: parsed.usage?.remaining_percent ?? null,
    // PinAI exposes quota, not provider token counts. Conservative local estimates
    // are used only by OpenCode's compaction, never as billing/usage figures.
    inputTokens: Math.ceil(inputCharacters / 3), outputTokens: Math.ceil(((parsed.output_text?.length ?? 0) + JSON.stringify(calls).length) / 3),
  };
}

export function completion(result: NativeResponse, id: string, stream: boolean) {
  const base = { id, created: Math.floor(Date.now() / 1000), model: "selected" };
  const usage = { prompt_tokens: result.inputTokens, completion_tokens: result.outputTokens, total_tokens: result.inputTokens + result.outputTokens };
  if (!stream) return JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: result.text || null, ...(result.toolCalls.length ? { tool_calls: result.toolCalls } : {}) }, finish_reason: result.finish }], usage });
  const chunk = (delta: unknown, finish_reason: string | null, usage?: unknown) => `data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) })}\n\n`;
  return chunk({ role: "assistant", content: result.text || null, ...(result.toolCalls.length ? { tool_calls: result.toolCalls.map((call, index) => ({ ...call, index })) } : {}) }, null)
    + chunk({}, result.finish, usage) + "data: [DONE]\n\n";
}
