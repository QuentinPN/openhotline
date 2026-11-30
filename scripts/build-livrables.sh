#!/usr/bin/env bash
# Recompile les applis Windows et Android et les place dans livrables/,
# d'où le serveur les propose au téléchargement (https://VOTRE-DOMAINE/telechargements/).
#
# À lancer sur un PC Windows avec : Node 22, Rust (rustup), Android Studio.
#   bash scripts/build-livrables.sh
#
# Marque (facultatif) : nom et icône des applis installées, pour ce build seulement (aucun fichier du dépôt modifié).
#   BRAND_NAME="Hotline Dupont" BRAND_ICON=chemin/logo.svg bash scripts/build-livrables.sh
#   BRAND_ICON : SVG ou PNG carré de 1024 px (icônes générées par « tauri icon »).
# Le contenu des applis (nom, logo, couleurs) vient du serveur : Réglages > Apparence.
set -euo pipefail
# Chemin de l'icône résolu avant de changer de dossier (relatif au dossier de lancement)
ICON="${BRAND_ICON:+$(realpath "$BRAND_ICON")}"
cd "$(dirname "$0")/.."
mkdir -p livrables

DEFAULT_NAME=OpenHotline # nom de desktop/src-tauri/tauri.conf.json (productName) et de mobile/android (app_name)
NAME="${BRAND_NAME:-$DEFAULT_NAME}"
[ -z "$ICON" ] || [ -f "$ICON" ] || { echo "BRAND_ICON introuvable : $BRAND_ICON" >&2; exit 1; }
# Chemins passés à Tauri et Gradle (outils Windows) : forme C:/...
winpath() { cygpath -m "$1" 2>/dev/null || printf '%s' "$1"; }

echo "==> Appli Windows (Tauri)"
( cd desktop && npm ci --no-fund --no-audit )

TAURI_ARGS=()
GRADLE_ARGS=()
if [ -n "${BRAND_NAME:-}$ICON" ]; then
  echo "==> Marque du build : $NAME${ICON:+, icône $ICON}"
  BRAND_DIR="$(mktemp -d)"
  trap 'rm -rf "$BRAND_DIR"' EXIT
  export BRAND_NAME="$NAME" DEFAULT_NAME

  # Pages locales de configuration du serveur (avant connexion) : copies avec le nom et le logo de la marque.
  # « OpenHotlineAndroid » (passerelle JavaScript, nom technique) n'est pas touché.
  mkdir -p "$BRAND_DIR/android/assets" "$BRAND_DIR/android/res/values"
  cp -r desktop/setup "$BRAND_DIR/setup"
  cp mobile/android/app/src/main/assets/setup.html "$BRAND_DIR/android/assets/setup.html"
  LOGO=icon.svg
  if [ -n "$ICON" ]; then
    LOGO="logo.${ICON##*.}"
    cp "$ICON" "$BRAND_DIR/setup/$LOGO"
    cp "$ICON" "$BRAND_DIR/android/assets/$LOGO"
  fi
  export LOGO
  for page in "$BRAND_DIR/setup/index.html" "$BRAND_DIR/android/assets/setup.html"; do
    perl -pi -e 'BEGIN { ($n = $ENV{BRAND_NAME}) =~ s/&/&amp;/g; $n =~ s/</&lt;/g; $n =~ s/>/&gt;/g }
                 s/\Q$ENV{DEFAULT_NAME}\E(?!Android)/$n/g; s/src="icon\.svg"/src="$ENV{LOGO}"/g' "$page"
  done
  # Android : nom de l'appli (ressource app_name)
  perl -e '($n = $ENV{BRAND_NAME}) =~ s/&/&amp;/g; $n =~ s/</&lt;/g; $n =~ s/'\''/\\'\''/g; $n =~ s/"/\\"/g;
           print qq{<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="app_name">$n</string>\n</resources>\n}' \
    > "$BRAND_DIR/android/res/values/strings.xml"

  BUNDLE_ICONS='"icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.ico"'
  if [ -n "$ICON" ]; then
    ( cd desktop && npx tauri icon "$(winpath "$ICON")" -o "$(winpath "$BRAND_DIR/icons")" )
    cp -r "$BRAND_DIR/icons/android/." "$BRAND_DIR/android/res/"
    I="$(winpath "$BRAND_DIR/icons")"
    BUNDLE_ICONS="\"$I/32x32.png\", \"$I/128x128.png\", \"$I/128x128@2x.png\", \"$I/icon.ico\""
  fi
  # Surcharge de desktop/src-tauri/tauri.conf.json pour ce build (fusion JSON, cf. « tauri build --config »)
  NAME_JSON="$(node -p 'JSON.stringify(process.env.BRAND_NAME)')"
  cat > "$BRAND_DIR/tauri.brand.json" <<JSON
{
  "productName": $NAME_JSON,
  "build": { "frontendDist": "$(winpath "$BRAND_DIR/setup")" },
  "bundle": { "icon": [$BUNDLE_ICONS] }
}
JSON
  TAURI_ARGS=(--config "$(winpath "$BRAND_DIR/tauri.brand.json")")
  GRADLE_ARGS=("-PbrandDir=$(winpath "$BRAND_DIR/android")")
fi

( cd desktop && npx tauri build "${TAURI_ARGS[@]}" )
# Noms des livrables fixes, repris dans client/src/lib/brand.ts (DOWNLOADS) ; l'installateur porte le nom du produit
cp "desktop/src-tauri/target/release/bundle/nsis/${NAME}"_*_x64-setup.exe livrables/OpenHotline-Setup.exe

echo "==> Appli Android"
JBR="/c/Program Files/Android/Android Studio/jbr"
[ -d "$JBR" ] && export JAVA_HOME="$JBR"
[ -f mobile/android/keystore.properties ] || echo "[!] Pas de keystore.properties : APK signé avec la clé de debug (voir mobile/README.md)"
( cd mobile/android && ./gradlew assembleRelease --console=plain -q "${GRADLE_ARGS[@]}" )
cp mobile/android/app/build/outputs/apk/release/app-release.apk livrables/OpenHotline.apk  # idem

ls -lh livrables/
