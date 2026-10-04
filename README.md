# PinCode

PinCode est l’agent de programmation de PinAI dans le terminal. Il inspecte un projet, propose ou applique des modifications, lance les vérifications utiles et utilise le même compte ainsi que la même limite d’utilisation que l’application PinAI.

## Version 0.10 : préparer, réaliser et retrouver le résultat

La version 0.10.1 utilise un port local distinct à chaque démarrage du moteur et attend l'arrêt de ses processus avant le nettoyage des fichiers temporaires sous Windows.

`/plan <demande>` inspecte le projet en lecture seule et enregistre les décisions ainsi que les étapes proposées. `/plan` permet de les revoir après fermeture ou reprise de la session. `/build [instruction]` lance explicitement leur réalisation avec le modèle choisi et les permissions actuelles ; en mode `read-only`, il faut d'abord choisir `/mode workspace`. Une préparation interrompue se poursuit avec `/continue` et reste en lecture seule. Un plan n'est jamais exécuté automatiquement.

`/task` retrouve maintenant le dernier bilan après redémarrage : résultat, état, fichiers et vérifications. Une tâche interrompue ou échouée conserve aussi son bilan et reste disponible avec `/continue`. Les anciennes sessions restent lisibles ; un fichier de session endommagé est conservé et `/new` crée une nouvelle session avec une copie de récupération.

Échap ou Ctrl+C annule aussi le chargement des modèles, du compte, du quota et du diff Git. La palette conserve le brouillon pendant les commandes de consultation et le restitue à leur fin, même après annulation. Une réponse réseau tardive ne remplace plus cet état. Les réponses trop volumineuses sont interrompues pendant leur lecture ; une erreur HTML d'un proxy reste un diagnostic HTTP compréhensible, sans rejouer la génération.

Pour construire et tester une version portable dans son propre dossier, notamment lorsqu'une autre version est ouverte :

```bash
npm run package:portable -- --versioned
npm run check:portable -- --versioned
# Exemple Linux : release/pincode-linux-x64-0.10.1/pincode
```

## Version 0.9 : suivi et reprise du travail

- Un panneau affiche l'étape suivante, les actions, les appels au modèle, les fichiers modifiés et les commandes réussies. Le quota est actualisé après chaque réponse.
- Les commentaires publics du modèle accompagnant ses actions apparaissent dès que la réponse complète est validée, et sont conservés dans l'historique.
- `/task` détaille l'objectif, les décisions, les étapes restantes, les fichiers et les vérifications. `/continue [instruction]` reprend une tâche interrompue ou à vérifier en conservant son identifiant et ses sauvegardes pour `/changes` et `/undo`.
- `Ctrl+P` ouvre la palette de commandes ; les flèches sélectionnent, Entrée lance la commande ou complète son argument. Échap referme la palette en restituant le brouillon. Pendant une tâche, Échap et Ctrl+C demandent l'arrêt.
- Une clôture avec `pincode_finish` produit son message final localement, sans appel PinAI supplémentaire. Le nombre d'appels reste borné ; les générations en erreur ne sont pas rejouées.
- La fermeture de l'interface annule le travail en cours. Les erreurs d'outils restent des erreurs dans l'historique et ne polluent plus le rappel des demandes.

Le moteur OpenCode reste en version 1.18.34. Aucun modèle n'est sélectionné automatiquement. La délégation reste limitée à deux inspections en lecture seule ; les permissions et confirmations continuent de s'appliquer.

## Version 0.8 : moteur OpenCode

PinCode utilise désormais le **véritable moteur OpenCode 1.18.34** pour la boucle agent, les appels d'outils natifs, le stockage des conversations et la compaction du contexte. L'interface terminal PinCode, la connexion PinAI, les quotas, les permissions, les journaux de commandes et l'annulation des changements sont conservés. Il n'y a pas de retour automatique vers l'ancien moteur JSON si OpenCode échoue.

La dépendance `opencode-ai` est figée dans le manifeste et le verrou npm. Sa source est [anomalyco/opencode](https://github.com/anomalyco/opencode/tree/aec0b9a6d8898f68f923aaf08b7306d931fd9d76), commit `aec0b9a6d8898f68f923aaf08b7306d931fd9d76`. La licence MIT et la provenance sont conservées dans `third_party/opencode/`. PinCode est un projet indépendant, sans affiliation avec l'équipe OpenCode.

```bash
npm ci
npm run build
node dist/cli.js engine --version
npm run test:opencode
```

L'instance PinAI doit prendre en charge les champs natifs `tools`, `tool_calls` et les messages `tool` sur `/api/v1/responses`. Le modèle reste explicitement choisi dans PinCode et chaque appel conserve les identifiants de tâche et de session ainsi que l'effort demandé. Les identifiants PinAI ne sont jamais copiés dans la configuration OpenCode.

Le moteur démarre dans un répertoire privé, avec son API et la passerelle limitées à `127.0.0.1` et protégées par des identifiants éphémères. Ses outils directs, plugins de dépôt, fournisseurs externes, partage et mises à jour automatiques sont désactivés. Les accès au véritable projet passent par les outils protégés de PinCode. Ce cloisonnement de configuration n'est pas un bac à sable système pour les commandes shell autorisées.

Les anciennes sessions sont conservées et leur historique est importé au premier usage. L'état OpenCode des sessions interactives reste sous `~/.pincode/opencode/`; les exécutions `exec` utilisent un stockage moteur temporaire. `/new` ouvre une session distincte. `pincode uninstall --purge` retire aussi ces données moteur.

Une réponse native est validée en entier avant de transmettre ses appels d'outils : une réponse tronquée ou interrompue n'exécute aucune action partielle. Le texte du modèle est donc affiché à la fin de sa génération ; l'activité des outils et la sortie des commandes continuent d'être affichées pendant le travail. Les générations ayant échoué ne sont pas rejouées automatiquement ; les refus temporaires 429 restent bornés et annulables.

### Sources et tests du moteur

`npm run upstream:fetch` récupère le code source exact dans `.upstream/opencode/`, vérifie le commit et la version et refuse d'écraser des modifications locales. Ce dossier est ignoré par Git. L'installation normale utilise le binaire publié de cette même version ; elle ne nécessite pas Bun.

Pour reconstruire le moteur depuis ses sources, utilisez la version Bun indiquée par le `packageManager` du dépôt récupéré, puis les commandes amont :

```bash
npm run upstream:fetch
cd .upstream/opencode
bun install --frozen-lockfile
OPENCODE_VERSION=1.18.34 bun run packages/opencode/script/build.ts --single --baseline --skip-embed-web-ui
```

La reconstruction amont est distincte du build TypeScript de PinCode. Les tests d'intégration exécutent le binaire officiel réel avec un serveur PinAI simulé localement : lecture, correction, commande de test, permissions, reprise de session, refus de plugins de dépôt, quota et annulation. Ils ne consomment pas de quota PinAI et ne valident pas la disponibilité d'une instance distante. La CI répète les contrôles sur Linux, Windows et macOS ; un lancement local valide seulement sa propre plateforme.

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

Le dépôt produit automatiquement des archives portables pour Windows x64, macOS Apple Silicon, macOS Intel et Linux x64. Elles embarquent Node.js et le moteur OpenCode : l’utilisateur n’a pas besoin d’installer ces runtimes. Git reste requis. Les binaires x64 utilisent la variante baseline pour fonctionner sans AVX2. La compatibilité des anciens systèmes, notamment macOS 10.15, n'est plus garantie par cette version du moteur.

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

Si un fournisseur interrompt une réponse, PinCode conserve le travail déjà effectué et signale l'erreur sans rejouer la génération. Les fichiers existants peuvent être réécrits par l'agent après lecture, sans dépendre d'un patch Git fragile.

- `/new` : repartir sur une nouvelle session pour ce projet ;
- `/model` : charger les modèles disponibles avec votre forfait ;
- `/model 2` ou `/model Rabbit Fast` : choisir un modèle ;
- Un modèle explicite est requis avant la première demande ; ce choix est conservé avec les nouvelles sessions. Le mode automatique des modèles a été retiré.
- `/plan <demande>` : inspecter et préparer un plan en lecture seule ; `/plan` pour le revoir ;
- `/build [instruction]` : réaliser explicitement le plan enregistré avec les permissions actives ;
- `/task` : consulter le plan, les fichiers et les vérifications ;
- `/continue [instruction]` : reprendre la tâche interrompue avec ses sauvegardes ;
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
- `src/opencode/agent.ts` : moteur OpenCode, état des tâches et reprise des sessions ;
- `src/opencode/runtime.ts` : lancement et arrêt du moteur local isolé ;
- `src/opencode/bridge.ts` : passerelle locale authentifiée entre OpenCode, PinAI et les outils ;
- `src/opencode/provider.ts` : traduction des appels natifs et validation des réponses ;
- `src/agent.ts` : ancien moteur conservé comme référence de compatibilité et pour ses tests, non utilisé par le CLI ou l'interface ;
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
