#!/usr/bin/env bash
# =====================================================================
#  OpenHotline - installation native sur Debian 12 / 13
#
#  Usage (en root, depuis le dossier du projet) :
#      sudo bash deploy/debian/install.sh
#
#  Relançable sans risque : sert aussi à mettre à jour l'application.
#  Asterisk n'est compilé qu'une fois (variable FORCE_ASTERISK=1 pour forcer).
# =====================================================================
set -euo pipefail

ASTERISK_MAJOR=22                      # version LTS
APP_DIR=/srv/openhotline
CONF_DIR=/etc/openhotline
ENV_FILE=$CONF_DIR/openhotline.env
REPO_DIR=$(cd "$(dirname "$0")/../.." && pwd)
SRC_DIR=/usr/local/src

log()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m[!] %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31m[x] %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "À lancer en root (sudo)."
. /etc/os-release
[ "$ID" = "debian" ] || die "Ce script est prévu pour Debian (détecté : $ID)."
case "$VERSION_ID" in 12|13) ;; *) warn "Debian $VERSION_ID non testée, on continue." ;; esac

# ------------------------------------------------------------------ Ancienne installation (TrustCall)
. "$REPO_DIR/deploy/debian/migration-trustcall.sh"
migrer_depuis_trustcall

# ------------------------------------------------------------------ Configuration
ask() { # ask VAR "Question" "défaut"
  local var=$1 q=$2 def=${3:-} val
  read -r -p "$q${def:+ [$def]} : " val </dev/tty
  printf -v "$var" '%s' "${val:-$def}"
}
secret() { openssl rand -hex 24; }

apt-get update -qq
apt-get install -y -qq openssl curl ca-certificates gnupg rsync gettext-base >/dev/null

if [ ! -f "$ENV_FILE" ]; then
  log "Configuration initiale"
  echo "Infos de la ligne : Manager OVH > Télécom > VoIP > votre ligne > Informations."
  ask OVH_SIP_USER     "Identifiant SIP OVH (ex : 0033123456789)"
  ask OVH_SIP_PASSWORD "Mot de passe SIP OVH"
  ask OVH_SIP_DOMAIN   "Registrar OVH" "sip3.ovh.fr"
  ask OVH_NUMBER       "Numéro présenté en sortant" "$OVH_SIP_USER"
  ask DOMAIN           "Nom de domaine de l'appli (ou IP du serveur pour un test)" "$(hostname -f)"
  ask PUBLIC_IP        "IP publique du serveur" "$(curl -fsS4 --max-time 5 https://api.ipify.org || true)"
  ask ADMIN_PASSWORD   "Mot de passe du compte admin de l'appli" "$(openssl rand -base64 12)"
  while [ "${#ADMIN_PASSWORD}" -lt 8 ]; do # l'API refuse de démarrer en production sous 8 caractères
    warn "Mot de passe admin trop court (8 caractères minimum)."
    ask ADMIN_PASSWORD "Mot de passe du compte admin de l'appli" "$(openssl rand -base64 12)"
  done
  ask LETSENCRYPT_EMAIL "E-mail pour le certificat HTTPS (alertes d'expiration, facultatif)"

  install -d -m 750 "$CONF_DIR"
  DB_PASSWORD=$(secret)
  cat > "$ENV_FILE" <<EOF
# OpenHotline - configuration (générée le $(date +%F)).
# Après modification : sudo bash $APP_DIR/deploy/debian/install.sh
OVH_SIP_USER='$OVH_SIP_USER'
OVH_SIP_PASSWORD='$OVH_SIP_PASSWORD'
OVH_SIP_DOMAIN='$OVH_SIP_DOMAIN'
OVH_NUMBER='$OVH_NUMBER'
DOMAIN='$DOMAIN'
PUBLIC_IP='$PUBLIC_IP'
LETSENCRYPT_EMAIL='$LETSENCRYPT_EMAIL'

ADMIN_USERNAME='admin'
ADMIN_PASSWORD='$ADMIN_PASSWORD'

PORT=3000
DB_PASSWORD='$DB_PASSWORD'
DATABASE_URL='postgres://openhotline:$DB_PASSWORD@127.0.0.1:5432/openhotline'
JWT_SECRET='$(secret)'
INTERNAL_TOKEN='$(secret)'
AMI_HOST=127.0.0.1
AMI_USER=openhotline
AMI_PASSWORD='$(secret)'
API_INTERNAL_URL=http://127.0.0.1:3000
ASTERISK_GENERATED_DIR=/etc/asterisk/generated
SIP_WS_URL='wss://$DOMAIN/sip'
SIP_DOMAIN='$DOMAIN'
CORS_ORIGIN='https://$DOMAIN'
WEBAUTHN_RP_ID='$DOMAIN'
WEBAUTHN_ORIGIN='https://$DOMAIN'

# Passkeys dans l'app Android (facultatif) : applicationId et empreinte(s) SHA-256 du certificat de signature
# (séparées par des virgules). Empreinte : keytool -list -v -keystore <keystore>, ou console Play
# (Intégrité de l'appli > Signature d'appli) pour la signature Play.
# ANDROID_PACKAGE=''
# ANDROID_CERT_SHA256='AA:BB:...'

# Envoi des rapports mensuels par e-mail (facultatif) : décommenter et compléter
# SMTP_HOST='ssl0.ovh.net'
# SMTP_PORT='465'
# SMTP_USER='hotline@votresociete.fr'
# SMTP_PASSWORD='...'
# SMTP_FROM='Hotline <hotline@votresociete.fr>'

# Copie hors machine de la sauvegarde quotidienne (facultatif) : cible rsync, clé SSH de root à prévoir
# (ssh-keygen puis ssh-copy-id utilisateur@hote). Erreurs : journalctl -t openhotline-backup
# BACKUP_REMOTE='utilisateur@hote:/chemin/'
EOF
  chmod 640 "$ENV_FILE"
fi
set -a; . "$ENV_FILE"; set +a

# ------------------------------------------------------------------ Utilisateurs
id openhotline >/dev/null 2>&1 || useradd --system --home-dir /var/lib/openhotline --create-home --shell /usr/sbin/nologin openhotline
id asterisk  >/dev/null 2>&1 || useradd --system --home-dir /var/lib/asterisk --shell /usr/sbin/nologin asterisk
chown root:openhotline "$ENV_FILE"

# ------------------------------------------------------------------ Paquets
log "Installation des paquets (PostgreSQL, Node.js 22, nginx, certbot, fail2ban)"
install -d -m 755 /etc/apt/keyrings
if [ ! -f /etc/apt/sources.list.d/nodesource.list ]; then
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
fi
apt-get update -qq
apt-get install -y -qq postgresql nodejs nginx certbot ssl-cert ffmpeg fail2ban python3-systemd nftables \
  build-essential wget libcurl4-openssl-dev >/dev/null

# ------------------------------------------------------------------ Asterisk (compilé : absent des dépôts Debian)
if [ "${FORCE_ASTERISK:-0}" = 1 ] || ! /usr/sbin/asterisk -V 2>/dev/null | grep -q "Asterisk $ASTERISK_MAJOR\."; then
  log "Compilation d'Asterisk $ASTERISK_MAJOR (10 à 20 minutes)"
  cd "$SRC_DIR"
  wget -q -O asterisk.tar.gz "https://downloads.asterisk.org/pub/telephony/asterisk/asterisk-$ASTERISK_MAJOR-current.tar.gz"
  rm -rf asterisk-src && mkdir asterisk-src && tar -xzf asterisk.tar.gz -C asterisk-src --strip-components=1
  cd asterisk-src
  # Renvoie 1 quand tout est déjà installé : non bloquant (configure vérifie les dépendances)
  DEBIAN_FRONTEND=noninteractive contrib/scripts/install_prereq install </dev/null >/dev/null || true
  ./configure --prefix=/usr --libdir=/usr/lib --sysconfdir=/etc --localstatedir=/var \
    --with-pjproject-bundled --with-jansson-bundled >/dev/null
  make menuselect.makeopts >/dev/null
  # Sons en français + fonction CURL (utilisée par le plan de numérotation)
  menuselect/menuselect --enable CORE-SOUNDS-FR-GSM --enable MOH-OPSOUND-WAV --enable func_curl --enable res_curl menuselect.makeopts
  make -j"$(nproc)" >/dev/null
  make install >/dev/null
  [ -f /etc/asterisk/asterisk.conf ] || make samples >/dev/null
  ldconfig
else
  log "Asterisk $ASTERISK_MAJOR déjà installé"
fi

# ------------------------------------------------------------------ Base de données
log "Base de données"
systemctl enable --now postgresql >/dev/null
if ! runuser -u postgres -- psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='openhotline'" | grep -q 1; then
  runuser -u postgres -- psql -q -c "CREATE ROLE openhotline LOGIN PASSWORD '$DB_PASSWORD'"
  runuser -u postgres -- psql -q -c "CREATE DATABASE openhotline OWNER openhotline"
else
  runuser -u postgres -- psql -q -c "ALTER ROLE openhotline PASSWORD '$DB_PASSWORD'"
fi

# ------------------------------------------------------------------ Application
log "Application (API + interface)"
if [ "$REPO_DIR" != "$APP_DIR" ]; then
  rsync -a --delete --exclude node_modules --exclude dist --exclude .env --exclude server/asterisk-generated \
    "$REPO_DIR"/ "$APP_DIR"/
fi
chown -R openhotline:openhotline "$APP_DIR"
as_app() { runuser -u openhotline -- env HOME=/var/lib/openhotline "$@"; }
( cd "$APP_DIR/server" && as_app npm ci --no-fund --no-audit --loglevel=error && as_app npm run build --silent )
( cd "$APP_DIR/client" && as_app npm ci --no-fund --no-audit --loglevel=error \
  && as_app env VITE_API_URL="https://$DOMAIN/api" npm run build --silent )

# ------------------------------------------------------------------ Config Asterisk
log "Configuration d'Asterisk"
bash "$APP_DIR/deploy/debian/render-asterisk-config.sh"

# ------------------------------------------------------------------ nginx (HTTPS)
log "Serveur web nginx (HTTPS)"
NGINX_SITE=/etc/nginx/sites-available/openhotline
install -d -m 755 /var/www/certbot
render_nginx() { # render_nginx <certificat> <clé>
  DOMAIN=$DOMAIN APP_DIR=$APP_DIR SSL_CERT=$1 SSL_KEY=$2     envsubst '$DOMAIN $APP_DIR $SSL_CERT $SSL_KEY' < "$APP_DIR/deploy/debian/nginx-openhotline.conf" > "$NGINX_SITE"
  ln -sf "$NGINX_SITE" /etc/nginx/sites-enabled/openhotline
  nginx -t -q || die "Configuration nginx invalide ($NGINX_SITE)."
  systemctl enable nginx >/dev/null 2>&1
  systemctl reload-or-restart nginx
}

if [[ "$DOMAIN" =~ ^[0-9.]+$ ]] || [[ "$DOMAIN" != *.* ]]; then
  # Pas de vrai nom de domaine : certificat auto-signé (le navigateur affichera un avertissement)
  SELF=$CONF_DIR/ssl
  if [ ! -f "$SELF/cert.pem" ]; then
    install -d -m 750 "$SELF"
    SAN=DNS; [[ "$DOMAIN" =~ ^[0-9.]+$ ]] && SAN=IP
    openssl req -x509 -nodes -newkey rsa:2048 -days 3650 -subj "/CN=$DOMAIN" -addext "subjectAltName=$SAN:$DOMAIN"       -keyout "$SELF/key.pem" -out "$SELF/cert.pem" 2>/dev/null
  fi
  render_nginx "$SELF/cert.pem" "$SELF/key.pem"
else
  LE_DIR=/etc/letsencrypt/live/$DOMAIN
  if [ ! -f "$LE_DIR/fullchain.pem" ]; then
    # nginx démarre avec un certificat provisoire, le temps que Let's Encrypt valide le domaine
    render_nginx /etc/ssl/certs/ssl-cert-snakeoil.pem /etc/ssl/private/ssl-cert-snakeoil.key
    EMAIL_ARGS=(--register-unsafely-without-email)
    [ -n "${LETSENCRYPT_EMAIL:-}" ] && EMAIL_ARGS=(-m "$LETSENCRYPT_EMAIL")
    certbot certonly --webroot -w /var/www/certbot -d "$DOMAIN" --non-interactive --agree-tos "${EMAIL_ARGS[@]}"       --deploy-hook "systemctl reload nginx"       || warn "Certificat Let's Encrypt non obtenu : le DNS de $DOMAIN pointe-t-il vers ce serveur ? Relancez le script ensuite."
  fi
  # Le renouvellement est automatique (certbot.timer)
  if [ -f "$LE_DIR/fullchain.pem" ]; then render_nginx "$LE_DIR/fullchain.pem" "$LE_DIR/privkey.pem"; fi
fi

# ------------------------------------------------------------------ Sécurité
log "Pare-feu et fail2ban"
# Port SSH de la session en cours (pour ne pas se couper l'accès), sinon port écouté par sshd
SSH_PORT=$(echo "${SSH_CONNECTION:-}" | awk '{print $4}')
[ -n "$SSH_PORT" ] || SSH_PORT=$(ss -tlnpH 2>/dev/null | awk '/sshd/ {n=split($4,a,":"); print a[n]; exit}')
SSH_PORT=${SSH_PORT:-22}
FW_SERVICE=nftables
if command -v docker >/dev/null 2>&1; then
  FW_SERVICE=""
  warn "Docker est présent : le pare-feu n'est pas appliqué (il effacerait ses règles). À configurer à la main."
else
  SSH_PORT=$SSH_PORT envsubst '$SSH_PORT' < "$APP_DIR/deploy/debian/nftables.conf" > /etc/nftables.conf
  echo "Pare-feu : SSH ($SSH_PORT), 80/443, SIP 5060/udp, RTP 10000-10099/udp."
fi
install -m 644 "$APP_DIR/deploy/debian/fail2ban-asterisk.conf" /etc/fail2ban/jail.d/asterisk.conf
touch /var/log/asterisk/messages.log /var/log/asterisk/security.log
chown asterisk:asterisk /var/log/asterisk/*.log

# ------------------------------------------------------------------ Journaux techniques
install -d -o openhotline -g openhotline -m 750 /var/log/openhotline
install -m 644 "$APP_DIR/deploy/debian/logrotate-openhotline" /etc/logrotate.d/openhotline

# ------------------------------------------------------------------ Sauvegarde quotidienne
log "Sauvegarde quotidienne (base, audio, configuration et secrets, 14 jours)"
cat > /etc/cron.daily/openhotline-backup <<'EOF'
#!/bin/sh
# Sauvegarde OpenHotline : /var/backups/openhotline/openhotline-AAAA-MM-JJ.tar.gz (14 jours).
# Contient openhotline.env (secrets) : archive en 600, dossier en 700. Restauration : restore.sh.
# Copie hors machine : définir BACKUP_REMOTE (cible rsync) dans /etc/openhotline/openhotline.env.
set -e
cd /
umask 077
DIR=/var/backups/openhotline
DAY=$(date +%F)
mkdir -p "$DIR" && chmod 700 "$DIR"
STAGE=$(mktemp -d -p "$DIR")
trap 'rm -rf "$STAGE"' EXIT
runuser -u postgres -- pg_dump -Fc openhotline > "$STAGE/base.dump"
# Seuls les chemins existants sont archivés (relatifs à /)
PATHS=""
for P in etc/openhotline/openhotline.env etc/asterisk/generated var/spool/asterisk/openhotline-voicemail var/lib/asterisk/sounds/openhotline; do
  [ -e "/$P" ] && PATHS="$PATHS $P"
done
# tar code 1 = fichier modifié pendant la lecture (messagerie vocale) : toléré ; >= 2 : échec
tar -czf "$STAGE/archive.tgz" -C / $PATHS -C "$STAGE" base.dump || [ $? -eq 1 ]
chmod 600 "$STAGE/archive.tgz"
mv "$STAGE/archive.tgz" "$DIR/openhotline-$DAY.tar.gz"
# Le dump en clair ne doit pas partir dans la copie hors machine ; on purge aussi d'éventuels dossiers orphelins
rm -rf "$STAGE"
find "$DIR" -type f -mtime +14 -delete
find "$DIR" -mindepth 1 -maxdepth 1 -type d -name 'tmp.*' -mtime +1 -exec rm -rf {} +

# Copie hors machine facultative : un échec est journalisé sans faire échouer la sauvegarde locale
BACKUP_REMOTE=$(. /etc/openhotline/openhotline.env; printf '%s' "${BACKUP_REMOTE:-}") || true
if [ -n "$BACKUP_REMOTE" ]; then
  if timeout 3600 rsync -a -e "ssh -o BatchMode=yes -o ConnectTimeout=20" "$DIR/" "$BACKUP_REMOTE"; then
    logger -t openhotline-backup "Copie hors machine réussie vers $BACKUP_REMOTE"
  else
    logger -t openhotline-backup -p user.err "ECHEC de la copie hors machine vers $BACKUP_REMOTE"
  fi
fi
EOF
chmod 755 /etc/cron.daily/openhotline-backup

# ------------------------------------------------------------------ Services
log "Démarrage des services"
install -m 644 "$APP_DIR/deploy/debian/asterisk.service" /etc/systemd/system/asterisk.service
install -m 644 "$APP_DIR/deploy/debian/openhotline-api.service" /etc/systemd/system/openhotline-api.service
systemctl daemon-reload
systemctl enable $FW_SERVICE asterisk openhotline-api fail2ban >/dev/null 2>&1
systemctl restart $FW_SERVICE asterisk openhotline-api fail2ban

sleep 3
systemctl is-active --quiet openhotline-api || warn "L'API ne démarre pas : journalctl -u openhotline-api -n 50"
REG=$(/usr/sbin/asterisk -rx "pjsip show registrations" 2>/dev/null | grep -c Registered || true)

cat <<EOF

======================================================================
 OpenHotline est installé.

   Application   : https://$DOMAIN
   Connexion     : admin / $ADMIN_PASSWORD
   Ligne OVH     : $( [ "$REG" -gt 0 ] && echo "inscrite" || echo "pas encore inscrite (vérifier dans 1 min : asterisk -rx 'pjsip show registrations')" )

   Configuration : $ENV_FILE   (puis relancer ce script)
   Journaux      : journalctl -u openhotline-api -f
                   asterisk -rvvv
======================================================================
EOF
