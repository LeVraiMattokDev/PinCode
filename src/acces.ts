import { createInterface } from "node:readline/promises";
import type { Config } from "./config.js";
import { connecterAvecCle, login } from "./oauth.js";
import { cleApiValide, readApiKey, readTokens } from "./token-store.js";

/**
 * Le choix d'accès au premier lancement.
 *
 * PinCode ne connaissait qu'OAuth, ce qui suppose un navigateur et une session
 * interactive. Une clé API couvre les cas où l'un ou l'autre manque : machine
 * sans interface graphique, conteneur, intégration continue, ou simplement
 * quelqu'un qui préfère coller une clé.
 *
 * La question ne se pose qu'une fois, et seulement dans un terminal
 * interactif : ailleurs, l'absence d'accès reste une erreur qui dit quoi
 * taper.
 */

export async function aUnAcces(config: Config): Promise<boolean> {
  if (await readApiKey(config)) return true;
  return (await readTokens(config)) !== null;
}

/** Ce que l'on propose, et dans quel ordre. */
const MENU = `Aucun accès PinAI enregistré. Deux façons de connecter PinCode :

  1. Se connecter avec son compte PinAI  (ouvre le navigateur)
  2. Coller une clé API                  (console → Clés API)

Votre choix [1] : `;

/**
 * Pose la question et applique la réponse.
 *
 * Rend `false` si la personne renonce — un Ctrl-C ou une ligne vide au moment
 * de coller la clé — pour que l'appelant s'arrête proprement au lieu de
 * démarrer sans accès.
 */
export async function choisirAcces(config: Config): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const reponse = (await rl.question(MENU)).trim();
    // Entrée vide : le choix par défaut, celui de la majorité des postes.
    if (reponse === "" || reponse === "1") {
      rl.close();
      process.stdout.write("\nConnexion à PinAI…\n");
      await login(config);
      process.stdout.write("PinCode est connecté à votre compte PinAI.\n\n");
      return true;
    }
    if (reponse !== "2") {
      process.stdout.write("\nChoix inconnu. Relancez `pincode login` quand vous voulez.\n");
      return false;
    }

    process.stdout.write(
      "\nCréez une clé sur https://ai.pinstudio.ch/console/cles, avec l'autorisation\n" +
        "« ai.generate » et la destination « PinCode » — c'est elle qui fait\n" +
        "consommer votre forfait plutôt que des crédits prépayés.\n" +
        "La clé ne s'affiche qu'une fois, à sa création.\n\n",
    );
    const cle = (await rl.question("Clé API : ")).trim();
    if (!cle) {
      process.stdout.write("\nAucune clé saisie. Relancez `pincode login` quand vous voulez.\n");
      return false;
    }
    if (!cleApiValide(cle)) {
      process.stdout.write(
        "\nCette clé ne ressemble pas à une clé PinAI : elle commence par « pinai_ ».\n" +
          "Relancez `pincode login` pour réessayer.\n",
      );
      return false;
    }
    await connecterAvecCle(config, cle);
    process.stdout.write("\nClé enregistrée. PinCode s'en servira pour tous ses appels.\n\n");
    return true;
  } finally {
    rl.close();
  }
}
