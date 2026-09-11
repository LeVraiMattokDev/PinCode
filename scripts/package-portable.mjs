import { chmod, copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const platform = { win32: "windows", darwin: "macos", linux: "linux" }[process.platform];
if (!platform) throw new Error(`Plateforme non prise en charge : ${process.platform}`);

const destination = join(root, "release", `pincode-${platform}-${process.arch}`);
await rm(destination, { recursive: true, force: true });
await mkdir(join(destination, "runtime"), { recursive: true });
await mkdir(join(destination, "node_modules", "keytar"), { recursive: true });

await cp(join(root, "dist"), join(destination, "dist"), { recursive: true });
await copyFile(process.execPath, join(destination, "runtime", process.platform === "win32" ? "node.exe" : "node"));
await cp(join(root, "node_modules", "keytar", "lib"), join(destination, "node_modules", "keytar", "lib"), { recursive: true });
await cp(join(root, "node_modules", "keytar", "build"), join(destination, "node_modules", "keytar", "build"), { recursive: true });
await copyFile(join(root, "node_modules", "keytar", "package.json"), join(destination, "node_modules", "keytar", "package.json"));
await copyFile(join(root, "LICENSE"), join(destination, "LICENSE"));

const packageJson = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
await writeFile(join(destination, "VERSION"), `${packageJson.version}\n`);
await writeFile(join(destination, "package.json"), `${JSON.stringify({ private: true, type: "module" })}\n`);
await writeFile(join(destination, ".pincode-portable.json"), `${JSON.stringify({ product: "PinCode", version: packageJson.version })}\n`);
await writeFile(join(destination, "LISEZ-MOI.txt"), "PinCode portable\n\n1. Ouvrez un terminal dans ce dossier.\n2. Lancez pincode login.\n3. Placez-vous dans votre projet et lancez pincode.\n\nDocumentation : https://ai.pinstudio.ch/documentation\n");

if (process.platform === "win32") {
  await writeFile(join(destination, "pincode.cmd"), "@echo off\r\n\"%~dp0runtime\\node.exe\" \"%~dp0dist\\cli.js\" %*\r\n");
} else {
  const launcher = join(destination, "pincode");
  await writeFile(launcher, "#!/bin/sh\nHERE=$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)\nexec \"$HERE/runtime/node\" \"$HERE/dist/cli.js\" \"$@\"\n");
  await chmod(launcher, 0o755);
  await chmod(join(destination, "runtime", "node"), 0o755);
}

process.stdout.write(`${destination}\n`);
