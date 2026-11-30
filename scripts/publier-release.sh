#!/usr/bin/env bash
# Publie une version : construit les applis standard (scripts/build-livrables.sh, sans marque), puis crée la release
# GitHub vX.Y.Z avec l'installeur Windows et l'APK. Les serveurs sans livrables locaux renvoient leurs agents vers la
# dernière release (RELEASES_URL, cf. server/src/config.ts).
#
#   bash scripts/publier-release.sh 1.2.3
#
# Prérequis : ceux de build-livrables.sh, GitHub CLI connecté (gh auth login), clé de signature Android de la release
# (mobile/android/keystore.properties ou KEYSTORE_PROPERTIES), commit à publier déjà poussé.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/livrables.conf.sh

fail() { echo "$*" >&2; exit 1; }
VERSION="${1:-}"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "Usage : bash scripts/publier-release.sh X.Y.Z"
TAG="v$VERSION"

echo "==> Vérifications"
command -v gh >/dev/null || fail "GitHub CLI (gh) introuvable"
[ -z "$(git status --porcelain)" ] || fail "Arbre de travail non propre : committer ou annuler les modifications"
git fetch -q --tags origin
git rev-parse -q --verify "refs/tags/$TAG" >/dev/null && fail "Le tag $TAG existe déjà"
gh release view "$TAG" >/dev/null 2>&1 && fail "La release $TAG existe déjà"
COMMIT="$(git rev-parse HEAD)"
[ -n "$(git branch -r --contains "$COMMIT")" ] || fail "Commit $COMMIT absent d'origin : le pousser d'abord"
[ -n "${KEYSTORE_PROPERTIES:-}" ] || [ -f mobile/android/keystore.properties ] ||
  fail "Clé de signature Android absente (voir mobile/README.md) : l'APK serait signé avec la clé de debug"

echo "==> Livrables standard"
rm -f "$LIVRABLES_DIR/$LIVRABLE_WINDOWS" "$LIVRABLES_DIR/$LIVRABLE_ANDROID"
env -u BRAND_NAME -u BRAND_ICON -u BRAND_ID bash scripts/build-livrables.sh
for f in "$LIVRABLE_WINDOWS" "$LIVRABLE_ANDROID"; do
  [ -s "$LIVRABLES_DIR/$f" ] || fail "Livrable manquant : $LIVRABLES_DIR/$f"
done

echo "==> Release $TAG"
gh release create "$TAG" "$LIVRABLES_DIR/$LIVRABLE_WINDOWS" "$LIVRABLES_DIR/$LIVRABLE_ANDROID" \
  --target "$COMMIT" --title "$TAG" --generate-notes
