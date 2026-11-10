#!/usr/bin/env bash
# Génère /etc/asterisk/*.conf à partir de asterisk/config/ et de /etc/openhotline/openhotline.env.
# Appelé par install.sh ; peut être relancé seul après modification du .env :
#   sudo bash /srv/openhotline/deploy/debian/render-asterisk-config.sh && sudo systemctl restart asterisk
set -euo pipefail

APP_DIR=$(cd "$(dirname "$0")/../.." && pwd)
set -a; . /etc/openhotline/openhotline.env; set +a

VARS='$OVH_SIP_USER $OVH_SIP_PASSWORD $OVH_SIP_DOMAIN $OVH_NUMBER $AMI_USER $AMI_PASSWORD $INTERNAL_TOKEN $API_INTERNAL_URL'
for f in "$APP_DIR"/asterisk/config/*.conf; do
  envsubst "$VARS" < "$f" > "/etc/asterisk/$(basename "$f")"
done

# En natif, HTTP (WebSocket SIP) et AMI n'écoutent qu'en local : nginx et l'API sont sur la même machine.
sed -i 's/^bindaddr=0\.0\.0\.0/bindaddr=127.0.0.1/' /etc/asterisk/http.conf /etc/asterisk/manager.conf

GEN=/etc/asterisk/generated
install -d -o openhotline -g asterisk -m 2750 "$GEN"
[ -f "$GEN/pjsip_agents.conf" ] || install -o openhotline -g asterisk -m 640 /dev/null "$GEN/pjsip_agents.conf"

# Serveur derrière un NAT (IP privée sur l'interface) : on annonce l'IP publique.
: > "$GEN/nat.conf"
: > "$GEN/rtp_ice.conf"
if [ -n "${PUBLIC_IP:-}" ] && ! ip -4 addr show | grep -qw "inet $PUBLIC_IP"; then
  cat > "$GEN/nat.conf" <<EOF
external_media_address=$PUBLIC_IP
external_signaling_address=$PUBLIC_IP
local_net=10.0.0.0/8
local_net=172.16.0.0/12
local_net=192.168.0.0/16
EOF
fi
chown root:asterisk "$GEN/nat.conf" "$GEN/rtp_ice.conf"
chmod 640 "$GEN/nat.conf" "$GEN/rtp_ice.conf"

chown -R asterisk:asterisk /var/lib/asterisk /var/log/asterisk /var/spool/asterisk

# Dossiers partagés avec l'API (après le chown -R ci-dessus)
chmod 755 /var/lib/asterisk /var/lib/asterisk/sounds /var/spool/asterisk
install -d -o asterisk -g openhotline -m 2770 /var/spool/asterisk/openhotline-voicemail   # messages vocaux : écrits par Asterisk, effacés par l'API (conservation)
install -d -o openhotline -g asterisk -m 2750 /var/lib/asterisk/sounds/openhotline        # annonces : écrites par l'API
chown -R openhotline:asterisk /var/lib/asterisk/sounds/openhotline
find /etc/asterisk -maxdepth 1 -type f -exec chown root:asterisk {} + -exec chmod 640 {} +
# 751 : l'API (utilisateur openhotline) doit traverser le dossier pour atteindre generated/ ; les fichiers restent en 640
chmod 751 /etc/asterisk && chown root:asterisk /etc/asterisk
