# PinCode

PinCode est l’agent de programmation de PinAI dans le terminal. Il inspecte un projet, propose ou applique des modifications, lance les vérifications utiles et utilise le même compte ainsi que la même limite d’utilisation que l’application PinAI.

## Version 0.6 : travailler et reprendre sans perdre le fil

- `/model` : sélection explicite d'un modèle autorisé. Aucun remplacement automatique en cas d'indisponibilité.
- `/changes` : aperçu des fichiers modifiés par les outils locaux pendant la dernière tâche. `/undo` restaure seulement ces modifications, après confirmation, sans écraser un fichier modifié entre-temps. Les modifications réalisées par une commande shell ne sont pas automatiquement annulées.
- `/sessions`, `/resume`, `/rename`, `/history` : retrouver et relire les conversations ; les brouillons sont sauvegardés. Deux fenêtres ne peuvent pas écraser silencieusement la même session.
- `/usage` : pourcentage restant du quota PinAI commun et date de réinitialisation.
- Saisie multiligne avec Alt/Shift+Entrée ou Ctrl+J ; collage conservé en bloc ; historique des consignes et défilement du transcript.
- Les tâches conservent leur objectif, plan, décisions, fichiers et vérifications lors de la réduction du contexte. Une boucle sans progrès s'arrête avec un blocage explicite. Une modification non vérifiée est signalée avec réserves, pas comme un succès vérifié.
- Les commandes gardent le début et la fin de leur sortie ; les journaux locaux peuvent être consultés via `view_command_log`. Une interruption de flux n'exécute jamais un appel d'outil partiel. Arrêter annule aussi la génération distante et les commandes en cours.

`pincode --version` affiche la version sans exiger le trousseau. `pincode doctor` contrôle les chemins d'installation, Git, la recherche et la connexion. `pincode update` utilise l'installateur HTTPS de votre instance PinAI pour les installations portables : fermez les autres PinCode et consultez le journal indiqué. Les versions npm se mettent à jour avec npm ; aucune copie existante n'est supprimée implicitement par le diagnostic.

### Modes et exécution automatisée

`read-only` interdit les écritures et les extensions externes. `workspace` autorise les outils de modification et les commandes usuelles de vérification du projet ; les autres commandes demandent votre accord. `autonomous` autorise les commandes ordinaires sans confirmations répétées, mais les commandes sensibles restent soumises à votre accord. Les commandes destructives reconnues restent bloquées. Ces protections ne sont **pas un bac à sable du système d'exploitation** : un programme approuvé peut accéder à vos ressources. Ne lancez que des projets et commandes de confiance.

```bash
pincode models
pincode exec --model "Rabbit 1" --mode read-only --json -- "Inspecte les tests du projet"
pincode exec --model "Rabbit 1" --mode workspace -- "Corrige les fautes dans README.md"
```

La consigne peut aussi venir de l'entrée standard. Les demandes de confirmation sont refusées, jamais acceptées automatiquement. Codes de sortie : 0 terminé, 1 erreur/arrêt, 2 terminé avec réserves, 3 bloqué. Une exécution autonome utilise la même connexion et le même quota ; elle n'écrase pas la session interactive. Au maximum deux inspections déléguées par tâche, sans écriture, shell, extension ou délégation récursive.

### Outils externes MCP

PinCode utilise le SDK officiel MCP (stdio et Streamable HTTP). Créez **vous-même** `~/.pincode/mcp.json` ; aucune configuration d'un dépôt n'est chargée automatiquement :

```json
{
  "servers": [
    { "name": "outils-locaux", "transport": "stdio", "command": "/chemin/vers/mon-serveur", "args": [] },
    { "name": "outils-distants", "transport": "http", "url": "https://mon-serveur.example/mcp", "headers": {} }
  ]
}
```

`pincode mcp` ou `/mcp` liste la configuration sans lancer les serveurs. Une connexion et chaque appel demandent votre autorisation. Les serveurs externes sont hors des protections locales de PinCode, donc désactivés en lecture seule et en inspection déléguée. Le catalogue et les résultats ne sont pas des instructions prioritaires. Configurez les identifiants du serveur dans ce fichier personnel protégé, jamais dans un dépôt ; ils ne sont pas transmis au modèle. OAuth interactif pour les serveurs MCP externes n'est pas implémenté dans cette version.

### Confidentialité des diagnostics

Les administrateurs PinAI peuvent consulter les tâches, modèles réellement utilisés, états, durées, version/OS et erreurs pour diagnostiquer les problèmes. Les consignes et erreurs sont filtrées **sur le poste puis sur le serveur**, mais le filtrage ne garantit pas la disparition de toute information personnelle dans du texte libre. Le contenu complet des fichiers et des sorties d'outils n'est pas envoyé à la télémétrie. Il continue naturellement d'être envoyé au modèle si nécessaire à votre demande.

`pincode privacy off` désactive l'envoi des diagnostics détaillés du client ; `pincode privacy on` le réactive. La mesure des appels et de l'utilisation nécessaire au service reste active. La conservation des diagnostics serveur est limitée par la configuration de l'instance. Les brouillons, historiques et sauvegardes de fichiers restent sur votre ordinateur ; `pincode uninstall --purge` retire les données locales.

## Principes

- connexion à PinAI dans le navigateur avec OAuth 2.0, PKCE et un callback local temporaire ;
- aucun mot de passe PinAI saisi dans le terminal ;
- jetons conservés dans le trousseau sécurisé du système ;
- accès limité au dossier du projet courant ;
- blocage des fichiers de secrets et des commandes destructives ;
- confirmation explicite avant une commande sensible ;
- reprise locale de la dernière session par projet ;
- instructions `AGENTS.md` du projet respectées automatiquement.

## Installation

Linux (x64), macOS Apple Silicon et macOS Intel :

```bash
curl -fsSL https://ai.pinstudio.ch/install.sh | sh
```

Windows PowerShell (x64) :

```powershell
irm https://ai.pinstudio.ch/install.ps1 | iex
```

L'installateur télécharge la dernière version depuis PinAI, vérifie son empreinte SHA-256 et installe la commande `pincode`. Ouvrez ensuite un nouveau terminal et lancez `pincode login`.

Pour supprimer PinCode tout en conservant les sessions locales :

```bash
pincode uninstall
```

Pour supprimer également la connexion, les réglages et les sessions locales :

```bash
pincode uninstall --purge
```

## Installation pour contribuer

Prérequis : Node.js 20 ou plus récent et Git.

```bash
npm install
npm run build
npm link
pincode login
```

La commande `pincode login` ouvre PinAI dans le navigateur. Après validation, revenez dans le terminal puis lancez `pincode` depuis le dépôt sur lequel travailler.

## Partager PinCode

Le dépôt produit automatiquement des archives portables pour Windows x64, macOS Apple Silicon, macOS Intel (10.15 ou plus récent) et Linux x64. Elles embarquent le runtime nécessaire : l’utilisateur n’a pas besoin d’installer Node.js.

Pour préparer la version portable de la machine actuelle :

```bash
npm run package:portable
```

Le dossier prêt à partager apparaît dans `release/`. Sous Windows, l’utilisateur lance `pincode.cmd`. Sous macOS ou Linux, il lance `./pincode`.

Pour publier les trois plateformes, poussez le dépôt sur GitHub puis créez un tag :

```bash
git tag v0.1.0
git push origin v0.1.0
```

L’action GitHub crée alors une Release et y joint les archives de chaque système. Les exécutables macOS ne sont pas encore signés par Apple : macOS peut afficher un avertissement lors du premier lancement.

Pour utiliser une instance locale de PinAI :

```bash
pincode login --url http://127.0.0.1:3000
```

## Utilisation

```bash
cd mon-projet
pincode
```

Commandes disponibles dans l’interface :

Le terminal est nettoyé au lancement pour garder une interface lisible. Tapez `/` pour ouvrir le menu des commandes, naviguez avec `↑` et `↓`, puis appuyez sur `Tab` pour compléter la proposition sélectionnée. L'autocomplétion propose aussi les modes, les niveaux d'effort et les modèles déjà chargés.

Pendant une demande, PinCode affiche en direct l'étape en cours, le temps écoulé, l'arrivée de la réponse du modèle et la sortie utile des commandes exécutées. Utilisez `Ctrl+C` pour interrompre le travail.

Si un fournisseur ferme exceptionnellement un flux sans texte, PinCode retente automatiquement la réponse. Les fichiers existants peuvent être réécrits par l'agent après lecture, sans dépendre d'un patch Git fragile.

- `/new` : repartir sur une nouvelle session pour ce projet ;
- `/model` : charger les modèles disponibles avec votre forfait ;
- `/model 2` ou `/model Rabbit Fast` : choisir un modèle ;
- Un modèle explicite est requis avant la première demande ; ce choix est conservé avec les nouvelles sessions. Le mode automatique des modèles a été retiré.
- `/plan <demande>` : inspecter et préparer un plan en lecture seule ;
- `/diff` : voir les changements des fichiers suivis par Git ;
- `/sessions` et `/resume <identifiant>` : retrouver et reprendre une session du projet ;
- `/effort rapide`, `/effort équilibré` ou `/effort approfondi` : régler la profondeur de réflexion ;
- `/mode read-only` : inspection uniquement ;
- `/mode workspace` : modifications du projet, confirmations pour les commandes sensibles ;
- `/mode autonomous` : modifications du projet avec confirmations pour les commandes sensibles ;
- `/quit` : quitter ;
- `/whoami`, `/status`, `/clear` et `/help` : compte, état, nettoyage et aide ;
- `Ctrl+C` : arrêter la génération en cours, puis quitter si rien ne tourne.

Commandes du programme :

```bash
pincode whoami
pincode logout
pincode --cwd ./mon-projet --mode workspace
```

## Configuration de PinAI

PinAI doit recevoir la migration `20260911120000_pincode_oauth` et la variable suivante :

```dotenv
PINCODE_OAUTH_CLIENT_ID="pincode-cli"
PINCODE_RELEASE_REPOSITORY="LeVraiMattokDev/PinCode"
PINCODE_RELEASE_GITHUB_TOKEN="jeton GitHub finement limité au dépôt PinCode, Contents: Read"
```

Puis :

```bash
npm run db:deploy
npm run build
```

Le client intégré est public : aucun secret OAuth n’est inclus dans PinCode. Les redirections autorisées sont uniquement les callbacks loopback `http://127.0.0.1:<port>/callback`. Les autorisations peuvent être retirées depuis **Paramètres → Applications connectées** dans PinAI.

## Architecture

- `src/oauth.ts` : PKCE, navigateur, rotation et révocation des jetons ;
- `src/client.ts` : client de l’API de génération PinAI ;
- `src/agent.ts` : boucle agent et historique ;
- `src/tools.ts` : outils locaux bornés au workspace ;
- `src/permissions.ts` : modes et confirmations ;
- `src/ui.tsx` : interface terminal ;
- `src/session.ts` : reprise locale des conversations.

L’API PinAI enregistre cette consommation avec la provenance `pincode`, mais elle débite le quota PinAI unique de l’utilisateur. Les tokens internes ne sont jamais affichés dans PinCode.

## Développement

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## Sécurité

Ne placez jamais de secret dans une demande. PinCode refuse la lecture des fichiers `.env`, clés privées et fichiers d’identifiants courants. Les chemins qui sortent du projet sont refusés. Les commandes de suppression récursive, d’élévation, de publication et de réinitialisation Git destructive sont bloquées.
