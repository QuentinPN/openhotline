#!/usr/bin/env bash
# Restaure une sauvegarde OpenHotline (base, audio, openhotline.env, config Asterisk générée).
# À lancer sur un serveur où install.sh a déjà été exécuté, avec le même domaine / la même IP :
#   sudo bash /srv/openhotline/deploy/debian/restore.sh /var/backups/openhotline/openhotline-AAAA-MM-JJ.tar.gz
# Une archive de l'ancien nom du projet est aussi acceptée (chemins et noms convertis, cf. migration-trustcall.sh).
set -euo pipefail
ARCHIVE=${1:?Usage : restore.sh <archive openhotline-AAAA-MM-JJ.tar.gz>}
[ "$(id -u)" -eq 0 ] || { echo "À lancer en root."; exit 1; }
[ -f "$ARCHIVE" ] || { echo "Archive introuvable : $ARCHIVE"; exit 1; }
. "$(dirname "$0")/migration-trustcall.sh"

umask 077
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
DUMP=$WORK/base.dump
ENV_FILE=/etc/openhotline/openhotline.env
ENV_ARCHIVE=${ENV_FILE#/}
TAR_CONVERSION=()
PG_RESTORE_CONVERSION=()

# Validation complète AVANT tout arrêt de service
tar -tzf "$ARCHIVE" >/dev/null || { echo "Archive illisible : $ARCHIVE"; exit 1; }
if preparer_archive_trustcall "$ARCHIVE"; then
  echo "Archive de l'ancienne version (TrustCall) : chemins, base et configuration convertis vers OpenHotline."
  ENV_ARCHIVE=${TRUSTCALL_ENV#/}
fi
tar -xzOf "$ARCHIVE" base.dump > "$DUMP" 2>/dev/null || { echo "Archive invalide (base.dump absent)."; exit 1; }
runuser -u postgres -- pg_restore -l < "$DUMP" >/dev/null || { echo "base.dump illisible (pg_restore -l a échoué)."; exit 1; }
tar -xzOf "$ARCHIVE" "$ENV_ARCHIVE" > "$WORK/app.env" 2>/dev/null || { echo "Archive invalide ($ENV_ARCHIVE absent)."; exit 1; }
DB_PASSWORD=$(. "$WORK/app.env"; printf '%s' "${DB_PASSWORD:?DB_PASSWORD absent de $ENV_ARCHIVE}")

echo "ATTENTION : la base, les messages vocaux, les annonces, openhotline.env et la config Asterisk"
echo "actuels seront ÉCRASÉS par le contenu de $ARCHIVE."
read -r -p "Tapez RESTAURER pour continuer : " CONFIRM </dev/tty
[ "$CONFIRM" = "RESTAURER" ] || { echo "Annulé."; exit 1; }

# Si la base échoue (restauration en une transaction : l'ancienne base reste intacte), on relance l'API
trap 'echo "ÉCHEC de la restauration de la base ; ancienne base conservée, redémarrage de l API. Corrigez puis relancez restore.sh."; systemctl start openhotline-api || true; rm -rf "$WORK"' ERR
systemctl stop openhotline-api
runuser -u postgres -- pg_restore --single-transaction --clean --if-exists "${PG_RESTORE_CONVERSION[@]}" -d openhotline < "$DUMP"
trap 'echo "ÉCHEC après la restauration de la base : l API reste arrêtée. Relancez restore.sh avec la même archive."; rm -rf "$WORK"' ERR

# Fichiers : seuls les chemins archivés sont écrits ; les dossiers parents existants ne sont pas modifiés
tar -xzpf "$ARCHIVE" -C / --no-overwrite-dir --exclude=base.dump "${TAR_CONVERSION[@]}"
if [ ${#TAR_CONVERSION[@]} -gt 0 ]; then
  migrer_env_trustcall "$ENV_FILE"
  # Fichiers archivés au nom de l'ancien utilisateur système : propriétaires et config Asterisk remis comme install.sh
  chown root:openhotline "$ENV_FILE"
  bash "$(dirname "$0")/render-asterisk-config.sh"
fi
# Le mot de passe du rôle PostgreSQL doit correspondre au openhotline.env restauré
printf "ALTER ROLE openhotline PASSWORD :'pw';\n" | runuser -u postgres -- psql -q -v ON_ERROR_STOP=1 -v pw="$DB_PASSWORD"

systemctl restart asterisk openhotline-api
echo "Restauration terminée. Vérifiez : systemctl status openhotline-api asterisk"
