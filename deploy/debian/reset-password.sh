#!/usr/bin/env bash
# Réinitialise le mot de passe d'un compte OpenHotline (ex. admin oublié).
#   sudo bash /srv/openhotline/deploy/debian/reset-password.sh admin
set -euo pipefail
USERNAME=${1:?Usage : reset-password.sh <identifiant>}
read -r -s -p "Nouveau mot de passe pour $USERNAME (8 caractères min.) : " PASSWORD </dev/tty; echo
[ ${#PASSWORD} -ge 8 ] || { echo "Trop court."; exit 1; }

HASH=$(cd /srv/openhotline/server && PASSWORD="$PASSWORD" node -e \
  "require('bcryptjs').hash(process.env.PASSWORD, 10).then((h) => process.stdout.write(h))")
COUNT=$(runuser -u postgres -- psql -tA openhotline -v hash="$HASH" -v user="$USERNAME" \
  -c "UPDATE agents SET password_hash = :'hash', active = true WHERE username = :'user' RETURNING id" | grep -c . || true)
[ "$COUNT" -gt 0 ] && echo "Mot de passe de $USERNAME modifié." || { echo "Compte $USERNAME introuvable."; exit 1; }
