#!/usr/bin/env bash
# Recompile les applis Windows et Android et les place dans livrables/. Le serveur les propose au téléchargement
# (https://VOTRE-DOMAINE/api/telechargements/windows et .../android) ; sans livrables locaux, il renvoie vers la
# dernière release GitHub (voir docs/INSTALLATION.md, « Publier une version »).
#
# À lancer sur un PC Windows avec : Node 22, Rust (rustup), Android Studio.
#   bash scripts/build-livrables.sh
#
# Marque (facultatif) : nom, icône et identifiant des applis installées, pour ce build seulement (aucun fichier du
# dépôt modifié).
#   BRAND_NAME="Hotline Dupont" BRAND_ICON=chemin/logo.svg bash scripts/build-livrables.sh
#   BRAND_ICON : SVG ou PNG carré de 1024 px (icônes générées par « tauri icon »).
#   BRAND_ID : identifiant inversé (ex. fr.dupont.hotline), distinct de celui de l'appli standard pour qu'une appli à
#   la marque s'installe à côté d'elle. Par défaut avec BRAND_NAME : io.github.quentinpn.openhotline.<nom simplifié>.
#   Windows : <BRAND_ID>.desktop (« _ » remplacés par « - »).
# Clé de signature Android : mobile/android/keystore.properties, ou KEYSTORE_PROPERTIES=chemin/vers/fichier.properties.
# Le contenu des applis (nom, logo, couleurs) vient du serveur : Réglages > Apparence.
set -euo pipefail
# Chemins résolus avant de changer de dossier (relatifs au dossier de lancement)
ICON="${BRAND_ICON:+$(realpath "$BRAND_ICON")}"
KEYSTORE="${KEYSTORE_PROPERTIES:+$(realpath "$KEYSTORE_PROPERTIES")}"
cd "$(dirname "$0")/.."
. scripts/livrables.conf.sh
mkdir -p "$LIVRABLES_DIR"

DEFAULT_NAME=OpenHotline # nom de desktop/src-tauri/tauri.conf.json (productName) et de mobile/android (app_name)
DEFAULT_ID=io.github.quentinpn.openhotline # applicationId de mobile/android/app/build.gradle.kts ; Tauri : <id>.desktop
NAME="${BRAND_NAME:-$DEFAULT_NAME}"
# Même règle que le serveur (server/src/branding.ts) : 1 à 40 caractères, sans caractère de contrôle ni « \ »
case "$NAME" in *[[:cntrl:]]*|*'\'*) echo "BRAND_NAME : caractères de contrôle et « \ » interdits" >&2; exit 1 ;; esac
[ "${#NAME}" -ge 1 ] && [ "${#NAME}" -le 40 ] || { echo "BRAND_NAME : entre 1 et 40 caractères" >&2; exit 1; }
# Échappement du nom, une fonction par format de sortie
esc_html() { perl -e '($n = $ARGV[0]) =~ s/&/&amp;/g; $n =~ s/</&lt;/g; $n =~ s/>/&gt;/g; $n =~ s/"/&quot;/g; $n =~ s/\x27/&#39;/g; print $n' -- "$1"; }
esc_android() { perl -e '($n = $ARGV[0]) =~ s/&/&amp;/g; $n =~ s/</&lt;/g; $n =~ s/>/&gt;/g; $n =~ s/(["\x27])/\\$1/g; $n =~ s/^([@?])/\\$1/; print $n' -- "$1"; }
esc_json() { node -p 'JSON.stringify(process.argv[1])' -- "$1"; }
[ -z "$ICON" ] || [ -f "$ICON" ] || { echo "BRAND_ICON introuvable : $BRAND_ICON" >&2; exit 1; }
[ -z "$KEYSTORE" ] || [ -f "$KEYSTORE" ] || { echo "KEYSTORE_PROPERTIES introuvable : $KEYSTORE_PROPERTIES" >&2; exit 1; }
# Chemins passés à Tauri et Gradle (outils Windows) : forme C:/...
winpath() { cygpath -m "$1" 2>/dev/null || printf '%s' "$1"; }

# Identifiant des applis. Android (applicationId) : segments [a-z][a-z0-9_]* séparés par des points, au moins deux,
# aucun mot réservé Java.
JAVA_RESERVED=" abstract assert boolean break byte case catch char class const continue default do double else enum
  extends final finally float for goto if implements import instanceof int interface long native new package private
  protected public return short static strictfp super switch synchronized this throw throws transient try void
  volatile while true false null "
valid_id() {
  [[ "$1" =~ ^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$ ]] || return 1
  local seg segs
  IFS=. read -ra segs <<< "$1"
  for seg in "${segs[@]}"; do
    case "$JAVA_RESERVED" in *[[:space:]]"$seg"[[:space:]]*) return 1 ;; esac
  done
}
# Nom simplifié en un segment : accents retirés, minuscules, autres caractères remplacés par « _ »
slug() {
  perl -CA -MUnicode::Normalize -e '$_ = NFD($ARGV[0]); s/\p{Mn}//g; $_ = lc; s/[^a-z0-9]+/_/g; s/^_+|_+$//g;
    s/^(?=[0-9])/app/; print' -- "$1"
}
if [ -n "${BRAND_ID:-}" ]; then
  ID="$BRAND_ID"
elif [ "$NAME" != "$DEFAULT_NAME" ]; then
  ID="$DEFAULT_ID.$(slug "$NAME")"
else
  ID="$DEFAULT_ID"
fi
valid_id "$ID" || {
  echo "Identifiant invalide : « $ID » (segments [a-z][a-z0-9_]* séparés par des points, au moins deux, sans mot" \
    "réservé Java). Le choisir avec BRAND_ID, ex. BRAND_ID=fr.dupont.hotline" >&2
  exit 1
}
if [ "$ID" != "$DEFAULT_ID" ] && [ "$NAME" = "$DEFAULT_NAME" ]; then
  # L'installeur Windows (dossier d'installation, entrée « Applications installées ») est nommé d'après BRAND_NAME
  echo "BRAND_ID demande un BRAND_NAME différent de « $DEFAULT_NAME » (sinon l'appli Windows remplace la standard)" >&2
  exit 1
fi
[ "$ID" != "$DEFAULT_ID" ] || [ "$NAME" = "$DEFAULT_NAME" ] ||
  echo "[!] Identifiant standard : cette appli à la marque remplacera l'appli $DEFAULT_NAME sur les postes"
ID_DESKTOP="${ID//_/-}.desktop" # Tauri : lettres, chiffres, « - » et « . » seulement

echo "==> Appli Windows (Tauri)"
( cd desktop && npm ci --no-fund --no-audit )

TAURI_ARGS=()
GRADLE_ARGS=()
if [ -n "${BRAND_NAME:-}$ICON" ]; then
  echo "==> Marque du build : $NAME${ICON:+, icône $ICON}"
  echo "==> Identifiant : $ID (Android), $ID_DESKTOP (Windows)"
  BRAND_DIR="$(mktemp -d)"
  trap 'rm -rf "$BRAND_DIR"' EXIT
  export DEFAULT_NAME BRAND_HTML="$(esc_html "$NAME")"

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
    perl -pi -e 's/\Q$ENV{DEFAULT_NAME}\E(?!Android)/$ENV{BRAND_HTML}/g; s/src="icon\.svg"/src="$ENV{LOGO}"/g' "$page"
  done
  # Android : nom de l'appli (ressource app_name)
  # formatted="false" : « % » littéral (sans lui, aapt le prend pour un format)
  printf '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="app_name" formatted="false">%s</string>\n</resources>\n' "$(esc_android "$NAME")" \
    > "$BRAND_DIR/android/res/values/strings.xml"

  BUNDLE_ICONS='"icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png", "icons/icon.ico"'
  if [ -n "$ICON" ]; then
    ( cd desktop && npx tauri icon "$(winpath "$ICON")" -o "$(winpath "$BRAND_DIR/icons")" )
    cp -r "$BRAND_DIR/icons/android/." "$BRAND_DIR/android/res/"
    I="$(winpath "$BRAND_DIR/icons")"
    BUNDLE_ICONS="\"$I/32x32.png\", \"$I/128x128.png\", \"$I/128x128@2x.png\", \"$I/icon.ico\""
  fi
  # Surcharge de desktop/src-tauri/tauri.conf.json pour ce build (fusion JSON, cf. « tauri build --config »).
  # identifier : dossiers de données, instance unique ; productName : dossier d'installation, entrée de désinstallation.
  NAME_JSON="$(esc_json "$NAME")"
  cat > "$BRAND_DIR/tauri.brand.json" <<JSON
{
  "productName": $NAME_JSON,
  "identifier": "$ID_DESKTOP",
  "build": { "frontendDist": "$(winpath "$BRAND_DIR/setup")" },
  "bundle": { "icon": [$BUNDLE_ICONS] }
}
JSON
  TAURI_ARGS=(--config "$(winpath "$BRAND_DIR/tauri.brand.json")")
  GRADLE_ARGS=("-PbrandDir=$(winpath "$BRAND_DIR/android")")
fi
[ "$ID" = "$DEFAULT_ID" ] || GRADLE_ARGS+=("-PbrandId=$ID")

( cd desktop && npx tauri build "${TAURI_ARGS[@]}" )
# L'installateur porte le nom du produit ; le livrable garde son nom technique (livrables.conf.sh)
cp "desktop/src-tauri/target/release/bundle/nsis/${NAME}"_*_x64-setup.exe "$LIVRABLES_DIR/$LIVRABLE_WINDOWS"

echo "==> Appli Android"
JBR="/c/Program Files/Android/Android Studio/jbr"
[ -d "$JBR" ] && export JAVA_HOME="$JBR"
if [ -n "$KEYSTORE" ]; then
  GRADLE_ARGS+=("-PkeystoreProperties=$(winpath "$KEYSTORE")")
elif [ ! -f mobile/android/keystore.properties ]; then
  echo "[!] Pas de keystore.properties : APK signé avec la clé de debug (voir mobile/README.md)"
fi
( cd mobile/android && ./gradlew assembleRelease --console=plain -q "${GRADLE_ARGS[@]}" )
cp mobile/android/app/build/outputs/apk/release/app-release.apk "$LIVRABLES_DIR/$LIVRABLE_ANDROID"

ls -lh "$LIVRABLES_DIR/"
