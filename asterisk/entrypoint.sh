#!/bin/sh
# Génère la config Asterisk à partir des templates + variables d'environnement.
set -e

VARS='$OVH_SIP_USER $OVH_SIP_PASSWORD $OVH_SIP_DOMAIN $OVH_NUMBER $AMI_USER $AMI_PASSWORD $INTERNAL_TOKEN $API_INTERNAL_URL'
for f in /opt/openhotline/config/*.conf; do
  envsubst "$VARS" < "$f" > "/etc/asterisk/$(basename "$f")"
done

GEN=/etc/asterisk/generated
mkdir -p "$GEN"
# Fichier des agents : écrit par l'API (volume partagé). Vide au premier démarrage.
[ -f "$GEN/pjsip_agents.conf" ] || touch "$GEN/pjsip_agents.conf"

# NAT : Asterisk tourne dans un conteneur, on annonce l'IP publique.
: > "$GEN/nat.conf"
: > "$GEN/rtp_ice.conf"
if [ -n "$PUBLIC_IP" ]; then
  cat > "$GEN/nat.conf" <<EOF
external_media_address=$PUBLIC_IP
external_signaling_address=$PUBLIC_IP
local_net=10.0.0.0/8
local_net=172.16.0.0/12
local_net=192.168.0.0/16
EOF
  CONTAINER_IP=$(hostname -i | awk '{print $1}')
  printf '[ice_host_candidates]\n%s => %s\n' "$CONTAINER_IP" "$PUBLIC_IP" > "$GEN/rtp_ice.conf"
fi

mkdir -p /var/spool/asterisk/openhotline-voicemail /var/lib/asterisk/sounds/openhotline
chown -R asterisk:asterisk /etc/asterisk /var/lib/asterisk /var/log/asterisk /var/spool/asterisk 2>/dev/null || true
exec asterisk -f -U asterisk -G asterisk -vvv
