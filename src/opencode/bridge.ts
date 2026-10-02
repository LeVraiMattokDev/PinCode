import { createServer, type IncomingMessage } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { PinAiClient } from "../client.js";
import { VERSION } from "../version.js";
import { completion, nativeResponse, type NativeContext, type NativeResponse } from "./provider.js";
import { nativeCatalog, parseNativeTool } from "./catalog.js";

async function jsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of request) {
    size += Buffer.byteLength(chunk);
    if (size > 2_000_000) throw new Error("Requête locale trop volumineuse.");
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export async function startBridge(options: {
  client: PinAiClient; context: () => NativeContext; readOnly: boolean; delegated?: boolean; maxRequests: number;
  execute: (name: string, args: Record<string, unknown>) => Promise<string>;
  finalMessage?: () => string | undefined; onRequest?: () => void;
  onResponse: (result: NativeResponse) => void | Promise<void>; onError: (error: Error) => void;
}) {
  const token = randomBytes(32).toString("hex");
  const abort = new AbortController();
  const transports = new Set<StreamableHTTPServerTransport>();
  const pending = new Set<Promise<unknown>>();
  const catalog = nativeCatalog(options.readOnly, options.delegated);
  const names = new Set(catalog.map((tool) => tool.name));
  let requests = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const server = createServer((request, response) => {
    const handle = async () => {
      response.setHeader("Cache-Control", "no-store");
      if (request.headers.authorization !== `Bearer ${token}` || request.headers.origin || !/^127\.0\.0\.1:\d+$/.test(request.headers.host ?? "")) {
        response.writeHead(403).end(); return;
      }
      if (request.method !== "POST") { response.writeHead(405).end(); return; }
      const body = await jsonBody(request);
      if (request.url === "/mcp") {
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        transports.add(transport);
        const mcp = new Server({ name: "PinCode", version: VERSION }, { capabilities: { tools: {} } });
        mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: catalog }));
        mcp.setRequestHandler(CallToolRequestSchema, async (call) => {
          const operation = queue.catch(() => undefined).then(async () => {
            abort.signal.throwIfAborted(); options.context().signal?.throwIfAborted();
            if (!names.has(call.params.name)) throw new Error("Cet outil est désactivé dans ce mode.");
            return options.execute(call.params.name, parseNativeTool(call.params.name, call.params.arguments ?? {}));
          });
          queue = operation;
          try { return { content: [{ type: "text" as const, text: await operation }] }; }
          catch (error) { return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : "Erreur d'outil" }] }; }
        });
        response.once("close", () => { transports.delete(transport); void mcp.close().catch(() => undefined); });
        await mcp.connect(transport);
        await transport.handleRequest(request, response, body);
        return;
      }
      if (request.url !== "/v1/chat/completions") { response.writeHead(404).end(); return; }
      // OpenCode still needs a final assistant message after the finish tool.
      // Produce it locally: another paid generation cannot improve a closed task.
      const finalMessage = options.finalMessage?.();
      if (finalMessage !== undefined) {
        const stream = Boolean(body && typeof body === "object" && "stream" in body && body.stream === true);
        response.writeHead(200, { "Content-Type": stream ? "text/event-stream" : "application/json" });
        response.end(completion(nativeResponse({ output_text: finalMessage }, 0), `chatcmpl-${randomUUID()}`, stream));
        return;
      }
      if (++requests > options.maxRequests) throw new Error("Limite d'étapes atteinte. La tâche et ses changements sont conservés.");
      options.onRequest?.();
      const disconnected = new AbortController();
      response.once("close", () => { if (!response.writableEnded) disconnected.abort(new Error("Connexion au moteur interrompue.")); });
      const context = options.context();
      const signal = AbortSignal.any([abort.signal, disconnected.signal, ...(context.signal ? [context.signal] : [])]);
      try {
        const { result, stream } = await options.client.completeNative(body, { ...context, signal });
        await options.onResponse(result);
        response.writeHead(200, { "Content-Type": stream ? "text/event-stream" : "application/json" });
        response.end(completion(result, `chatcmpl-${randomUUID()}`, stream));
      } catch (error) {
        const failure = error instanceof Error ? error : new Error("Erreur PinAI");
        options.onError(failure);
        // OpenCode must not replay an ambiguous failed generation or charge again.
        response.writeHead(400, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: { message: failure.message, type: "pincode_error" } }));
      }
    };
    const operation = handle().catch((error: unknown) => {
      const failure = error instanceof Error ? error : new Error("Erreur de passerelle locale");
      if (request.url === "/v1/chat/completions") options.onError(failure);
      if (!response.headersSent) response.writeHead(400, { "Content-Type": "application/json" });
      if (!response.writableEnded) response.end(JSON.stringify({ error: { message: failure.message } }));
    }).finally(() => pending.delete(operation));
    pending.add(operation);
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  await new Promise<void>((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Impossible d'ouvrir la passerelle PinCode.");
  return {
    url: `http://127.0.0.1:${address.port}`, token,
    async close() {
      abort.abort(new Error("Fin de la tâche."));
      const closed = new Promise<void>((done) => server.close(() => done()));
      server.closeAllConnections();
      await Promise.allSettled([...transports].map((transport) => transport.close()));
      await Promise.allSettled([...pending, queue]);
      await closed;
    },
  };
}
