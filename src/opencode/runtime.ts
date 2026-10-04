// Process startup adapted from anomalyco/opencode packages/sdk/js/src/server.ts
// and process.ts at OPENCODE_COMMIT. See third_party/opencode/LICENSE.
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { mkdir, mkdtemp, open, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { engineEnvironment, OPENCODE_VERSION } from "./config.js";
import { deadline, withAbort } from "../deadline.js";

export function engineExecutable() {
  const require = createRequire(import.meta.url);
  const manifest = require.resolve("opencode-ai/package.json");
  const pkg = require(manifest) as { version: string; bin: { opencode: string } };
  if (pkg.version !== OPENCODE_VERSION) throw new Error(`Moteur OpenCode incompatible : ${pkg.version} (attendu : ${OPENCODE_VERSION}). Relancez npm ci.`);
  return resolve(dirname(manifest), pkg.bin.opencode);
}

export async function engineVersion() {
  const { stdout } = await promisify(execFile)(engineExecutable(), ["--version"], { timeout: 10_000, windowsHide: true, maxBuffer: 100_000 });
  const version = stdout.trim();
  if (version !== OPENCODE_VERSION) throw new Error(`Version OpenCode inattendue : ${version}`);
  return version;
}

async function stop(proc: ChildProcess) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const closed = new Promise<void>((done) => proc.once("close", () => done()));
  let treeClosed: Promise<void> = Promise.resolve();
  if (process.platform === "win32" && proc.pid) {
    const killer = spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    treeClosed = new Promise<void>((done) => killer.once("close", () => done()));
    killer.once("error", () => proc.kill());
  } else proc.kill("SIGTERM");
  const force = setTimeout(() => proc.kill("SIGKILL"), 2000);
  try { await withAbort(Promise.all([closed, treeClosed]), AbortSignal.timeout(5000)); } catch { /* Process already being terminated. */ }
  finally { clearTimeout(force); }
}

async function availablePort() {
  // Upstream --port=0 prefers 4096. Give each engine a fresh OS-selected port
  // so cancelled HTTP connections cannot be reused against its replacement.
  const reservation = createServer();
  await new Promise<void>((done, reject) => {
    reservation.once("error", reject);
    reservation.listen({ host: "127.0.0.1", port: 0, exclusive: true }, done);
  });
  const address = reservation.address();
  await new Promise<void>((done, reject) => reservation.close((error) => error ? reject(error) : done()));
  if (!address || typeof address === "string") throw new Error("Impossible de choisir le port du moteur OpenCode.");
  return address.port;
}

export class EngineHttpError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export async function startEngine(options: { directory: string; workspace: string; config: unknown; signal?: AbortSignal; executable?: string }) {
  options.signal?.throwIfAborted();
  await mkdir(options.directory, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(options.directory, "runtime-"));
  // Recent upstream versions have a second config loader which ignores
  // OPENCODE_DISABLE_PROJECT_CONFIG. Never open the user's repository there.
  // A private empty Git root also stops ancestor config/plugin discovery.
  const engineWorkspace = join(options.directory, "workspace");
  await mkdir(engineWorkspace, { recursive: true, mode: 0o700 });
  const password = randomBytes(32).toString("hex");
  let proc: ChildProcess | undefined;
  let closePromise: Promise<void> | undefined;
  const onAbort = () => { void close(); };
  const close = () => closePromise ??= (async () => {
    options.signal?.removeEventListener("abort", onAbort);
    if (proc) await stop(proc);
    await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  })();
  try {
    await promisify(execFile)("git", ["init", "--quiet", "--template=", engineWorkspace], { timeout: 10_000, windowsHide: true });
    const executable = options.executable ?? engineExecutable();
    // Some upstream versions ship a Node launcher; newer ones ship a native executable.
    const file = await open(executable, "r");
    const head = Buffer.alloc(2);
    try { await file.read(head, 0, 2, 0); } finally { await file.close(); }
    const prefix = head.toString() === "#!";
    const port = await availablePort();
    options.signal?.throwIfAborted();
    proc = spawn(prefix ? process.execPath : executable, [...(prefix ? [executable] : []), "serve", "--hostname=127.0.0.1", `--port=${port}`], {
      cwd: engineWorkspace, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      env: engineEnvironment(options.directory, temporary, options.config, password),
    });
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    let diagnostic = "";
    const ready = new Promise<string>((done, reject) => {
      let pending = "";
      proc!.stdout!.setEncoding("utf8"); proc!.stderr!.setEncoding("utf8");
      proc!.stdout!.on("data", (chunk: string) => {
        pending = (pending + chunk).slice(-16_000);
        const match = pending.match(/opencode server listening on (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) done(match[1]!);
      });
      proc!.stderr!.on("data", (chunk: string) => { diagnostic = (diagnostic + chunk).slice(-4000); });
      proc!.once("error", reject);
      proc!.once("exit", (code) => reject(new Error(`Le moteur OpenCode s'est arrêté (${code}). ${diagnostic}`)));
    });
    const url = await withAbort(ready, deadline(options.signal, 30_000));
    const authorization = `Basic ${Buffer.from(`pincode:${password}`).toString("base64")}`;
    const request = async <T>(path: string, body?: unknown, signal = options.signal): Promise<T> => {
      if (proc!.exitCode !== null || proc!.signalCode !== null) throw new Error("Le moteur OpenCode s'est arrêté. La session est conservée.");
      const bounded = deadline(signal, path.endsWith("/message") && body ? 30 * 60_000 : 30_000);
      const response = await withAbort(fetch(`${url}${path}`, {
        method: body === undefined ? "GET" : "POST", redirect: "error", signal: bounded,
        // Close each request's connection before the engine is stopped.
        headers: { Authorization: authorization, "Content-Type": "application/json", Connection: "close", "x-opencode-directory": encodeURIComponent(engineWorkspace) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), bounded);
      if (!response.ok) {
        await response.body?.cancel();
        throw new EngineHttpError(response.status, `Erreur du moteur OpenCode (HTTP ${response.status}).`);
      }
      return await withAbort(response.json() as Promise<T>, bounded);
    };
    return { request, close, url };
  } catch (error) { await close(); throw error; }
}
