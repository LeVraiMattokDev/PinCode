import { execFile } from "node:child_process";
import { access, mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const upstream = JSON.parse(await readFile(join(root, "third_party/opencode/upstream.json"), "utf8"));
const destination = join(root, ".upstream", "opencode");
const git = async (args) => (await run("git", args, { cwd: destination, timeout: 120_000, maxBuffer: 2_000_000 })).stdout.trim();
await mkdir(destination, { recursive: true });
try { await access(join(destination, ".git")); }
catch { await git(["init"]); }
const changed = await git(["status", "--porcelain"]);
if (changed) throw new Error("Le code source OpenCode comporte des modifications locales. Conservez-les avant de changer de version.");
await git(["fetch", "--depth=1", upstream.repository, upstream.commit]);
if (await git(["rev-parse", "FETCH_HEAD"]) !== upstream.commit) throw new Error("Le commit téléchargé ne correspond pas à la version attendue.");
await git(["checkout", "--detach", upstream.commit]);
const pkg = JSON.parse(await readFile(join(destination, "packages/opencode/package.json"), "utf8"));
if (pkg.version !== upstream.version) throw new Error("La version du code source ne correspond pas au moteur intégré.");
process.stdout.write(`OpenCode ${upstream.version}\nCommit : ${upstream.commit}\nSources : ${destination}\n`);
