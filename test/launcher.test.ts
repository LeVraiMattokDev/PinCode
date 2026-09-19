import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
// @ts-expect-error -- module JavaScript partagé avec le script d'empaquetage.
import { posixLauncher } from "../scripts/posix-launcher.mjs";

const run = promisify(execFile);
const windows = process.platform === "win32";

// Installation portable factice : le « runtime Node » embarqué se contente de
// réécrire les arguments reçus, ce qui suffit à vérifier que le lanceur trouve
// le bon dossier et transmet la ligne de commande telle quelle.
async function portableInstallation(directory: string) {
  const root = join(directory, "dossier avec espaces", "pincode");
  await mkdir(join(root, "runtime"), { recursive: true });
  await mkdir(join(root, "dist"), { recursive: true });
  await writeFile(join(root, "dist", "cli.js"), "");
  await writeFile(join(root, "runtime", "node"), '#!/bin/sh\nfor argument in "$@"; do echo "$argument"; done\n');
  await chmod(join(root, "runtime", "node"), 0o755);
  const launcher = join(root, "pincode");
  await writeFile(launcher, posixLauncher as string);
  await chmod(launcher, 0o755);
  return { root, launcher };
}

test("le lanceur portable résout son dossier réel et transmet les arguments", { skip: windows }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pincode-launcher-test-"));
  try {
    const { root, launcher } = await portableInstallation(directory);
    const expected = [join(root, "dist", "cli.js"), "login", "--help"];

    const direct = await run(launcher, ["login", "--help"]);
    assert.deepEqual(direct.stdout.trim().split("\n"), expected);

    // Reproduit l'installateur : ~/.local/bin/pincode pointe vers le paquet
    // installé dans ~/.local/share/pincode. Le lanceur doit alors chercher le
    // runtime embarqué à côté de sa cible, pas à côté du lien.
    const binaries = join(directory, "bin");
    await mkdir(binaries);
    const link = join(binaries, "pincode");
    await symlink(launcher, link);
    const linked = await run(link, ["login", "--help"]);
    assert.deepEqual(linked.stdout.trim().split("\n"), expected);

    // Un lien relatif vers un autre lien doit se résoudre pareillement.
    const relay = join(binaries, "pincode-relais");
    await symlink("pincode", relay);
    const relayed = await run(relay, ["login", "--help"]);
    assert.deepEqual(relayed.stdout.trim().split("\n"), expected);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

