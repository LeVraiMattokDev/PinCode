// Lanceur POSIX du paquet portable. Il doit retrouver le dossier réel de
// PinCode même quand il est appelé par un lien symbolique, car l'installateur
// place « pincode » dans ~/.local/bin et fait pointer ce lien vers
// ~/.local/share/pincode/pincode. Sans résolution du lien, le runtime Node
// embarqué serait cherché à côté du lien et non à côté des fichiers installés.
// readlink sans option est disponible sur Linux comme sur macOS ; readlink -f
// ne l'est pas partout, d'où la boucle explicite. Elle est bornée par sécurité :
// le noyau refuse déjà d'exécuter une chaîne circulaire, mais la borne évite
// toute boucle infinie si le lanceur est interprété autrement.
export const posixLauncher = `#!/bin/sh
TARGET=$0
LINKS=0
while [ -L "$TARGET" ]; do
  LINKS=$((LINKS + 1))
  if [ "$LINKS" -gt 40 ]; then
    echo "pincode : trop de liens symboliques à résoudre depuis $0" >&2
    exit 1
  fi
  LINK=$(readlink -- "$TARGET")
  case $LINK in
    /*) TARGET=$LINK ;;
    *) TARGET=$(dirname -- "$TARGET")/$LINK ;;
  esac
done
HERE=$(CDPATH= cd -- "$(dirname -- "$TARGET")" && pwd)
exec "$HERE/runtime/node" "$HERE/dist/cli.js" "$@"
`;
