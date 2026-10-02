import { chmod, copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { posixLauncher } from "./posix-launcher.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const platform = { win32: "windows", darwin: "macos", linux: "linux" }[process.platform];
if (!platform) throw new Error(`Plateforme non prise en charge : ${process.platform}`);

const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const destination = join(root, "release", `pincode-${platform}-${process.arch}${process.argv.includes("--versioned") ? `-${packageJson.version}` : ""}`);
await rm(destination, { recursive: true, force: true });
await mkdir(join(destination, "runtime"), { recursive: true });
await mkdir(join(destination, "node_modules", "keytar"), { recursive: true });

await cp(join(root, "dist"), join(destination, "dist"), { recursive: true });
await copyFile(process.execPath, join(destination, "runtime", process.platform === "win32" ? "node.exe" : "node"));
await cp(join(root, "node_modules", "keytar", "lib"), join(destination, "node_modules", "keytar", "lib"), { recursive: true });
await cp(join(root, "node_modules", "keytar", "build"), join(destination, "node_modules", "keytar", "build"), { recursive: true });
await copyFile(join(root, "node_modules", "keytar", "package.json"), join(destination, "node_modules", "keytar", "package.json"));
await copyFile(join(root, "LICENSE"), join(destination, "LICENSE"));
await cp(join(root, "third_party"), join(destination, "third_party"), { recursive: true });

// Ship one self-contained upstream binary. Baseline x64 works without AVX2,
// unlike the optimized binary selected for a developer's newer machine.
const upstream = JSON.parse(await readFile(join(root, "third_party/opencode/upstream.json"), "utf8"));
const enginePackage = JSON.parse(await readFile(join(root, "node_modules/opencode-ai/package.json"), "utf8"));
if (enginePackage.version !== upstream.version) throw new Error("Version OpenCode différente de la source figée.");
const enginePlatform = { win32: "windows", darwin: "darwin", linux: "linux" }[process.platform];
const musl = process.platform === "linux" && !process.report.getReport().header.glibcVersionRuntime;
const binaryPackage = `opencode-${enginePlatform}-${process.arch}${process.arch === "x64" ? "-baseline" : ""}${musl ? "-musl" : ""}`;
const binaryManifest = JSON.parse(await readFile(join(root, "node_modules", binaryPackage, "package.json"), "utf8"));
if (binaryManifest.version !== upstream.version) throw new Error("Version du binaire OpenCode incorrecte.");
const binarySource = join(root, "node_modules", binaryPackage, "bin", process.platform === "win32" ? "opencode.exe" : "opencode");
const engineRoot = join(destination, "node_modules", "opencode-ai");
await mkdir(join(engineRoot, "bin"), { recursive: true });
await copyFile(binarySource, join(engineRoot, "bin", "opencode.exe"));
await chmod(join(engineRoot, "bin", "opencode.exe"), 0o755);
await writeFile(join(engineRoot, "package.json"), JSON.stringify({ name: "opencode-ai", version: upstream.version, bin: { opencode: "./bin/opencode.exe" }, license: "MIT" }));
await copyFile(join(root, "third_party/opencode/LICENSE"), join(engineRoot, "LICENSE"));

await writeFile(join(destination, "VERSION"), `${packageJson.version}\n`);
await writeFile(join(destination, "package.json"), `${JSON.stringify({ private: true, type: "module" })}\n`);
await writeFile(join(destination, ".pincode-portable.json"), `${JSON.stringify({ product: "PinCode", version: packageJson.version })}\n`);
await writeFile(join(destination, "LISEZ-MOI.txt"), "PinCode portable\n\n1. Ouvrez un terminal dans ce dossier.\n2. Lancez pincode login.\n3. Placez-vous dans votre projet et lancez pincode.\n\nDocumentation : https://ai.pinstudio.ch/documentation\n");

if (process.platform === "win32") {
  await writeFile(join(destination, "pincode.cmd"), "@echo off\r\n\"%~dp0runtime\\node.exe\" \"%~dp0dist\\cli.js\" %*\r\n");
} else {
  const launcher = join(destination, "pincode");
  await writeFile(launcher, posixLauncher);
  await chmod(launcher, 0o755);
  await chmod(join(destination, "runtime", "node"), 0o755);
}

process.stdout.write(`${destination}\n`);
