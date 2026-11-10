#!/usr/bin/env bash
# Recompile les applis Windows et Android et les place dans livrables/,
# d'où le serveur les propose au téléchargement (https://VOTRE-DOMAINE/telechargements/).
#
# À lancer sur un PC Windows avec : Node 22, Rust (rustup), Android Studio.
#   bash scripts/build-livrables.sh
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p livrables

echo "==> Appli Windows (Tauri)"
( cd desktop && npm ci --no-fund --no-audit && npx tauri build )
cp desktop/src-tauri/target/release/bundle/nsis/OpenHotline_*_x64-setup.exe livrables/OpenHotline-Setup.exe

echo "==> Appli Android"
JBR="/c/Program Files/Android/Android Studio/jbr"
[ -d "$JBR" ] && export JAVA_HOME="$JBR"
[ -f mobile/android/keystore.properties ] || echo "[!] Pas de keystore.properties : APK signé avec la clé de debug (voir mobile/README.md)"
( cd mobile/android && ./gradlew assembleRelease --console=plain -q )
cp mobile/android/app/build/outputs/apk/release/app-release.apk livrables/OpenHotline.apk

ls -lh livrables/
