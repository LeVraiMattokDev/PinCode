#!/bin/sh
set -eu

DOWNLOAD_BASE="${PINCODE_DOWNLOAD_BASE:-https://ai.pinstudio.ch/api/pincode/download}"
INSTALL_DIR="${PINCODE_INSTALL_DIR:-$HOME/.local/share/pincode}"
BIN_DIR="${PINCODE_BIN_DIR:-$HOME/.local/bin}"

case "$(uname -s)" in
  Linux) system="linux" ;;
  Darwin) system="macos" ;;
  *) echo "PinCode prend en charge Linux et macOS avec cet installateur." >&2; exit 1 ;;
esac

case "$(uname -m)" in
  x86_64|amd64) architecture="x64" ;;
  arm64|aarch64) architecture="arm64" ;;
  *) echo "Architecture non prise en charge : $(uname -m)" >&2; exit 1 ;;
esac

if { [ "$system" = "linux" ] && [ "$architecture" != "x64" ]; } ||
   { [ "$system" = "macos" ] && [ "$architecture" != "arm64" ]; }; then
  echo "Aucune version PinCode précompilée pour ${system}-${architecture}." >&2
  exit 1
fi

case "$INSTALL_DIR" in ""|/|"$HOME"|"$HOME"/) echo "Dossier d'installation non sûr." >&2; exit 1 ;; esac
case "$BIN_DIR" in ""|/|"$HOME"|"$HOME"/) echo "Dossier des commandes non sûr." >&2; exit 1 ;; esac

asset="pincode-${system}-${architecture}.tar.gz"
temporary="$(mktemp -d)"
trap 'rm -rf -- "$temporary"' EXIT HUP INT TERM

echo "Téléchargement de PinCode…"
curl -fL --retry 3 --proto '=https' --tlsv1.2 "$DOWNLOAD_BASE/$asset" -o "$temporary/$asset"
curl -fL --retry 3 --proto '=https' --tlsv1.2 "$DOWNLOAD_BASE/SHA256SUMS" -o "$temporary/SHA256SUMS"

expected="$(awk -v file="$asset" '$2 == file { print $1 }' "$temporary/SHA256SUMS")"
if [ -z "$expected" ]; then echo "Empreinte de sécurité absente pour $asset." >&2; exit 1; fi
if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$temporary/$asset" | awk '{ print $1 }')"
else
  actual="$(shasum -a 256 "$temporary/$asset" | awk '{ print $1 }')"
fi
if [ "$actual" != "$expected" ]; then echo "Le téléchargement est corrompu ou non authentique." >&2; exit 1; fi

next="${INSTALL_DIR}.new.$$"
previous="${INSTALL_DIR}.old.$$"
rm -rf -- "$next" "$previous"
mkdir -p "$next" "$BIN_DIR"
tar -xzf "$temporary/$asset" -C "$next"

if [ -d "$INSTALL_DIR" ]; then mv "$INSTALL_DIR" "$previous"; fi
if mv "$next" "$INSTALL_DIR"; then
  rm -rf -- "$previous"
else
  [ ! -d "$previous" ] || mv "$previous" "$INSTALL_DIR"
  exit 1
fi
ln -sfn "$INSTALL_DIR/pincode" "$BIN_DIR/pincode"

echo "PinCode est installé."
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "Ajoutez $BIN_DIR à votre PATH, puis ouvrez un nouveau terminal." ;;
esac
echo "Lancez : pincode login"
