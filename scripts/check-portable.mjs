import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { checkOpenCodePortable } from "./check-opencode-portable.mjs";

const run = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const platform = { win32: "windows", darwin: "macos", linux: "linux" }[process.platform];
if (!platform) throw new Error(`Plateforme non prise en charge : ${process.platform}`);
const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const source = join(root, "release", `pincode-${platform}-${process.arch}${process.argv.includes("--versioned") ? `-${packageJson.version}` : ""}`);
const manifest = JSON.parse(await readFile(join(source, ".pincode-portable.json"), "utf8"));
assert.equal(manifest.product, "PinCode", "Manifest portable invalide.");
assert.equal(manifest.version, packageJson.version, "Le paquet portable doit être reconstruit pour cette version.");
assert.equal((await readFile(join(source, "VERSION"), "utf8")).trim(), manifest.version);

function contains(parent, candidate) {
  const path = relative(parent, candidate);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

const temporary = await mkdtemp(join(tmpdir(), "pincode-portable-check-"));
const canonicalTemporary = await realpath(temporary);
const canonicalRoot = await realpath(root);
const canonicalTempParent = await realpath(tmpdir());
// This exact mkdtemp result is the only tree the check may remove.
assert.ok(contains(canonicalTempParent, canonicalTemporary) && canonicalTemporary !== canonicalTempParent, "Le dossier temporaire doit rester dans le répertoire temporaire du système.");
try {
  assert.ok(!contains(canonicalRoot, canonicalTemporary), "TMPDIR doit désigner un dossier extérieur au dépôt pour vérifier l'isolation.");
  const portable = join(temporary, "portable");
  await cp(source, portable, { recursive: true, dereference: false, verbatimSymlinks: true });
  const executable = join(portable, "runtime", process.platform === "win32" ? "node.exe" : "node");
  const cli = join(portable, "dist", "cli.js");
  const isolatedHome = join(temporary, "profile");
  await mkdir(isolatedHome);
  const audit = join(temporary, "resolved-modules.log");
  await writeFile(audit, "");
  const guard = join(temporary, "guard.cjs");
  const loader = join(temporary, "guard.mjs");
  const portableRoot = await realpath(portable);
  const shared = `
const root = realpathSync.native(${JSON.stringify(portableRoot)});
const audit = ${JSON.stringify(audit)};
function inspect(filename) {
  const canonical = realpathSync.native(filename);
  const rel = relative(root, canonical);
  const inside = rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
  appendFileSync(audit, (inside ? 'INSIDE' : 'OUTSIDE') + '\\t' + canonical + '\\n');
  if (!inside) throw new Error('Dépendance résolue hors du paquet portable : ' + canonical);
}
`;
  await writeFile(guard, `const { appendFileSync, realpathSync } = require('node:fs');\nconst { relative, sep, isAbsolute } = require('node:path');\nconst Module = require('node:module');\n${shared}\nconst original = Module._resolveFilename;\nModule._resolveFilename = function (...args) { const filename = original.apply(this, args); if (!Module.isBuiltin(filename)) inspect(filename); return filename; };\n`);
  await writeFile(loader, `import { appendFileSync, realpathSync } from 'node:fs';\nimport { relative, sep, isAbsolute } from 'node:path';\nimport { fileURLToPath } from 'node:url';\n${shared}\nexport async function resolve(specifier, context, nextResolve) { const result = await nextResolve(specifier, context); if (result.url.startsWith('file:')) inspect(fileURLToPath(result.url)); else if (!result.url.startsWith('node:')) throw new Error('Import non local interdit : ' + result.url); return result; }\n`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^NODE_|^PINAI_|^PINCODE_|^OPENAI_/i.test(name)));
  Object.assign(env, { HOME: isolatedHome, USERPROFILE: isolatedHome, XDG_CONFIG_HOME: isolatedHome, APPDATA: isolatedHome, LOCALAPPDATA: isolatedHome, PINAI_URL: "http://127.0.0.1:1", CI: "1", NO_COLOR: "1" });
  const options = { cwd: portable, env, windowsHide: true, timeout: 20_000, maxBuffer: 1_000_000 };
  const nodeArgs = ["--no-warnings", "--require", guard, "--experimental-loader", pathToFileURL(loader).href];
  // execFile rejects every nonzero exit code; an unreachable endpoint and empty
  // profile ensure version/help do not need authentication or account access.
  const version = await run(executable, [...nodeArgs, cli, "--version"], options);
  assert.equal(version.stdout.trim(), manifest.version, "--version ne correspond pas au manifeste portable.");
  const help = await run(executable, [...nodeArgs, cli, "--help"], options);
  for (const expected of [`Version ${manifest.version}`, "PinCode", "pincode login", "pincode exec", "pincode doctor", "read-only", "autonomous"]) assert.ok(help.stdout.includes(expected), `Texte absent de --help : ${expected}`);
  assert.doesNotMatch(`${version.stderr}\n${help.stderr}`, /connectez-vous|authentification|unauthorized|ECONNREFUSED|Cannot find (?:module|package)/i);
  const upstream = JSON.parse(await readFile(join(portable, "third_party/opencode/upstream.json"), "utf8"));
  const engine = await run(executable, [...nodeArgs, cli, "engine", "--version"], options);
  assert.equal(engine.stdout.trim(), `OpenCode ${upstream.version}`, "Le moteur natif doit fonctionner depuis le paquet isolé.");
  // keytar is intentionally loaded lazily by the CLI. Check the shipped native
  // module explicitly without calling any credential-store operation.
  await run(executable, [...nodeArgs, "--input-type=commonjs", "-e", "const { homedir } = require('node:os'); if (homedir() !== process.env.USERPROFILE) throw new Error('Profil utilisateur non isolé'); const keytar = require('keytar'); if (typeof keytar.getPassword !== 'function') throw new Error('API keytar absente');"], options);
  await checkOpenCodePortable({ temporary, portable, executable, cli, nodeArgs, options, run });
  const modules = (await readFile(audit, "utf8")).trim().split("\n").filter(Boolean);
  assert.ok(modules.length, "Aucun module contrôlé : l'audit de résolution n'a pas fonctionné.");
  assert.ok(modules.every((line) => line.startsWith("INSIDE\t")), "Une dépendance externe au portable a été résolue.");
  assert.ok(modules.some((line) => /keytar[\\/]build[\\/]Release[\\/]keytar\.node$/.test(line)), "L'extension native keytar livrée n'a pas été chargée.");
  process.stdout.write(`Portable ${platform}-${process.arch} ${manifest.version} : version, aide et tâche OpenCode réelle OK (PinAI simulé) ; ${new Set(modules).size} modules contrôlés, tous dans la copie isolée.\n`);
} finally {
  const current = await realpath(temporary);
  assert.equal(current, canonicalTemporary, "Le dossier temporaire a changé : nettoyage refusé.");
  assert.ok(contains(canonicalTempParent, current) && current !== canonicalTempParent);
  await rm(temporary, { recursive: true, force: true });
}
