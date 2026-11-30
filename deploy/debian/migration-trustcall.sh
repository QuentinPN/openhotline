# shellcheck shell=bash
# =====================================================================
#  Migration d'une installation TrustCall (ancien nom du projet) vers OpenHotline.
#  Fichier chargé (« source ») par install.sh et restore.sh ; il ne fait rien tout seul.
#
#  Correspondance des noms :
#    utilisateur et groupe système trustcall      -> openhotline
#    base et rôle PostgreSQL trustcall            -> openhotline
#    /etc/trustcall/trustcall.env                 -> /etc/openhotline/openhotline.env
#    /srv, /var/log, /var/backups .../trustcall   -> .../openhotline
#    dossiers Asterisk trustcall-voicemail et sounds/trustcall -> openhotline-voicemail, sounds/openhotline
#    service trustcall-api, cron trustcall-backup, logrotate et site nginx trustcall -> supprimés
#      (install.sh installe ensuite leurs équivalents openhotline)
# =====================================================================

TRUSTCALL_ENV=/etc/trustcall/trustcall.env

# Dossiers déplacés tels quels (ancien:nouveau). /etc/trustcall est traité à part (fichier env renommé).
TRUSTCALL_DOSSIERS=(
  /srv/trustcall:/srv/openhotline
  /var/log/trustcall:/var/log/openhotline
  /var/backups/trustcall:/var/backups/openhotline
  /var/spool/asterisk/trustcall-voicemail:/var/spool/asterisk/openhotline-voicemail
  /var/lib/asterisk/sounds/trustcall:/var/lib/asterisk/sounds/openhotline
)

# Remplace les anciens noms dans un fichier de configuration (.env) : chemins, base, utilisateur AMI,
# tag syslog, identifiant de l'appli Android. Ciblé (pas de remplacement global) pour ne jamais
# toucher un mot de passe ; sans effet sur un fichier déjà converti.
migrer_env_trustcall() { # migrer_env_trustcall <fichier .env>
  sed -i \
    -e 's#postgres://trustcall:#postgres://openhotline:#' \
    -e 's#:5432/trustcall\b#:5432/openhotline#' \
    -e 's#^AMI_USER=trustcall\b#AMI_USER=openhotline#' \
    -e 's#/etc/trustcall/trustcall\.env#/etc/openhotline/openhotline.env#g' \
    -e 's#/srv/trustcall\b#/srv/openhotline#g' \
    -e 's#trustcall-backup#openhotline-backup#g' \
    -e 's#fr\.trustcall\.app#io.github.quentinpn.openhotline#g' \
    -e 's#^\# TrustCall - #\# OpenHotline - #' \
    "$1"
}

# Migration complète d'une installation native TrustCall, appelée par install.sh avant toute autre étape.
# Ne fait rien si aucune installation TrustCall n'est détectée, ou si /etc/openhotline existe déjà.
# Chaque étape vérifie son état avant d'agir : relancer install.sh après une interruption reprend là
# où la migration s'est arrêtée. Le déplacement de /etc/trustcall vient en dernier et marque la fin.
# Utilise APP_DIR, CONF_DIR et ENV_FILE d'install.sh ; corrige REPO_DIR s'il pointait sur /srv/trustcall.
migrer_depuis_trustcall() {
  [ -f "$TRUSTCALL_ENV" ] && [ ! -e "$CONF_DIR" ] || return 0
  echo
  echo "==> Installation TrustCall détectée : migration vers OpenHotline"

  echo "    Arrêt des services (API et Asterisk) le temps de la migration"
  systemctl disable --now trustcall-api >/dev/null 2>&1 || true
  systemctl stop asterisk >/dev/null 2>&1 || true

  echo "    Base PostgreSQL : trustcall -> openhotline"
  systemctl start postgresql >/dev/null 2>&1 || true
  psql_admin() { runuser -u postgres -- psql -tAq -v ON_ERROR_STOP=1 -c "$1"; }
  if [ "$(psql_admin "SELECT 1 FROM pg_database WHERE datname='trustcall'")" = 1 ] \
     && [ "$(psql_admin "SELECT 1 FROM pg_database WHERE datname='openhotline'")" != 1 ]; then
    psql_admin "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='trustcall'" >/dev/null
    psql_admin "ALTER DATABASE trustcall RENAME TO openhotline"
  fi
  # Renommer un rôle efface son mot de passe s'il est chiffré en MD5 : la section « Base de données »
  # d'install.sh le repose ensuite (ALTER ROLE openhotline PASSWORD) avec DB_PASSWORD du fichier env.
  if [ "$(psql_admin "SELECT 1 FROM pg_roles WHERE rolname='trustcall'")" = 1 ] \
     && [ "$(psql_admin "SELECT 1 FROM pg_roles WHERE rolname='openhotline'")" != 1 ]; then
    psql_admin "ALTER ROLE trustcall RENAME TO openhotline"
  fi

  echo "    Utilisateur système : trustcall -> openhotline (même UID, les fichiers suivent)"
  if id trustcall >/dev/null 2>&1 && ! id openhotline >/dev/null 2>&1; then
    pkill -u trustcall >/dev/null 2>&1 || true
    # Relance après interruption : si la cible existe déjà, ne pas passer -m (usermod échouerait)
    if [ -e /var/lib/openhotline ]; then
      rmdir /var/lib/openhotline 2>/dev/null || echo "    [!] /var/lib/openhotline non vide : contenu conservé, ancien home non déplacé (à vérifier à la main)."
    fi
    if [ -e /var/lib/openhotline ]; then
      usermod -l openhotline -d /var/lib/openhotline trustcall
    else
      usermod -l openhotline -d /var/lib/openhotline -m trustcall
    fi
  fi
  if getent group trustcall >/dev/null && ! getent group openhotline >/dev/null; then
    groupmod -n openhotline trustcall
  fi

  echo "    Déplacement des dossiers (application, journaux, sauvegardes, messagerie, annonces)"
  local paire ancien nouveau
  for paire in "${TRUSTCALL_DOSSIERS[@]}"; do
    ancien=${paire%%:*} nouveau=${paire#*:}
    if [ -e "$ancien" ] && [ ! -e "$nouveau" ]; then
      mv "$ancien" "$nouveau"
    elif [ -e "$ancien" ]; then
      echo "    [!] $ancien et $nouveau existent tous les deux : $ancien laissé en place, à vérifier à la main."
    fi
  done
  # install.sh lancé depuis /srv/trustcall : le code est désormais dans /srv/openhotline
  [ "$REPO_DIR" != /srv/trustcall ] || REPO_DIR=$APP_DIR

  echo "    Suppression des anciens service, cron, logrotate et site nginx"
  rm -f /etc/systemd/system/trustcall-api.service /etc/cron.daily/trustcall-backup /etc/logrotate.d/trustcall \
        /etc/nginx/sites-enabled/trustcall /etc/nginx/sites-available/trustcall
  systemctl daemon-reload

  echo "    Configuration : $TRUSTCALL_ENV -> $ENV_FILE"
  # Copie complète puis bascule en un seul renommage : /etc/openhotline n'apparaît qu'une fois prêt
  rm -rf "$CONF_DIR.migration"
  cp -a /etc/trustcall "$CONF_DIR.migration"
  mv "$CONF_DIR.migration/trustcall.env" "$CONF_DIR.migration/$(basename "$ENV_FILE")"
  migrer_env_trustcall "$CONF_DIR.migration/$(basename "$ENV_FILE")"
  mv "$CONF_DIR.migration" "$CONF_DIR"
  rm -rf /etc/trustcall

  echo "    Migration terminée. Les applis Windows et Android OpenHotline remplacent les anciennes"
  echo "    (nouvel identifiant) : installez-les puis désinstallez TrustCall sur chaque poste."
}

# Archive de sauvegarde TrustCall (trustcall-AAAA-MM-JJ.tar.gz) : chemins etc/trustcall/... Pour restore.sh,
# renvoie 0 et remplit TAR_CONVERSION (options --transform de tar vers les chemins OpenHotline) et
# PG_RESTORE_CONVERSION (objets recréés au nom du rôle openhotline : le rôle trustcall n'existe plus).
preparer_archive_trustcall() { # preparer_archive_trustcall <archive>
  tar -tzf "$1" | grep -qx "${TRUSTCALL_ENV#/}" || return 1
  TAR_CONVERSION=("--transform=s#^${TRUSTCALL_ENV#/}\$#etc/openhotline/openhotline.env#")
  local paire ancien nouveau
  for paire in "${TRUSTCALL_DOSSIERS[@]}"; do
    ancien=${paire%%:*} nouveau=${paire#*:}
    TAR_CONVERSION+=("--transform=s#^${ancien#/}#${nouveau#/}#")
  done
  PG_RESTORE_CONVERSION=(--no-owner --no-acl --role=openhotline)
}
