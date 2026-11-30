# OpenHotline : installation et exploitation

Guide technique : test en local, installation en production (Debian ou Docker), sauvegardes, applis des agents, personnalisation de la marque et publication. Pour une première installation pas à pas, voir aussi le [guide de mise en service](MISE-EN-SERVICE.md).

## Démarrage rapide (test en local)

Prérequis : Docker Desktop et Node 22 ou plus.

```bash
cp .env.example .env
```

Remplissez `.env` (ligne SIP, secrets, `PUBLIC_IP=127.0.0.1` pour un test local), puis :

```bash
docker compose up -d --build
```

Ouvrez http://localhost:8080 et connectez-vous avec `ADMIN_USERNAME` / `ADMIN_PASSWORD`. Ensuite, créez les agents dans *Équipe*.

### Développement (rechargement à chaud)

```bash
docker compose up -d db asterisk
```

```bash
cd server && npm install && npm run dev
```

```bash
cd client && npm install && npm run dev
```

L'appli de dev est sur http://localhost:5173. Pour que l'API locale écrive la config des agents là où Asterisk la lit, lancez Asterisk avec un *bind mount* sur `server/asterisk-generated` (voir `ASTERISK_GENERATED_DIR`), ou travaillez avec la stack complète.

### Tests de bout en bout

Prérequis : Docker Desktop (moteur Linux) avec Docker Compose 2.24 ou plus, et Node 22 ou plus. Aucune ligne SIP ni `.env` nécessaire.

```bash
cd e2e && npm ci && npm run test:e2e
```

La commande construit et démarre une pile Docker isolée (projet `openhotline-e2e` : Asterisk, API, PostgreSQL, client web derrière Caddy sur http://localhost:18080, secrets de test générés à chaque lancement), attend ses healthchecks, lance les tests puis supprime la pile et ses volumes, même en cas d'échec. `E2E_GARDER_PILE=1` la laisse en place pour examiner un échec (`docker compose -p openhotline-e2e logs`).

- **Appelants** : [SIPp](https://github.com/SIPp/sipp) tient lieu de ligne de l'opérateur. Son adresse IP sert d'`OVH_SIP_DOMAIN`, donc ses appels entrent par `[from-ovh]` comme en production, sans changer la configuration d'Asterisk (scénarios dans `e2e/sipp/`).
- **Agents** : le vrai client web (SIP.js, WebRTC) dans Chromium headless, micro simulé, piloté par Playwright.
- **Couvert** (`e2e/tests/appels.spec.ts`) : appel décroché puis raccroché par l'appelant ; transfert d'un agent à un autre (l'agent qui transfère est libéré, y compris vers un collègue dont l'identifiant contient des chiffres) ; agent coupé du réseau sans désinscription (un collègue prend l'appel, ou l'appel part sur l'annonce s'il était seul) ; appelant qui raccroche pendant la sonnerie. L'état de l'interface et l'historique (décroché, manqué, transféré) sont vérifiés.
- **Limites** : SIPp n'envoie pas de son, les tests portent sur la signalisation et l'interface. La connexion WebRTC (ICE) s'établit bien entre Chromium et Asterisk sous Docker Desktop, mais le son n'est pas vérifié. Les tests jouent un appel à la fois (tous les agents disponibles sonnent). La pile utilise le réseau Docker `172.30.99.0/24` et le port 18080 de l'hôte.

## Installation native sur Debian (recommandée en production)

Sur un serveur **Debian 12 ou 13** neuf avec une IP publique, en root :

```bash
git clone <votre-dépôt> openhotline && cd openhotline
```

```bash
sudo bash deploy/debian/install.sh
```

Le script pose quelques questions (ligne SIP, domaine, mot de passe admin), puis :
- installe PostgreSQL, Node.js 22, nginx avec un certificat HTTPS Let's Encrypt (renouvelé automatiquement) et fail2ban ;
- **compile Asterisk 22**, avec les sons en français. Asterisk n'est plus dans les dépôts Debian ; compter 10 à 20 minutes ;
- copie l'appli dans `/srv/openhotline`, la compile et crée les services `asterisk` et `openhotline-api` (démarrage automatique) ;
- applique le pare-feu (nftables) et la protection contre les attaques SIP (fail2ban).

| Quoi | Où |
|---|---|
| Configuration | `/etc/openhotline/openhotline.env`, puis relancer `install.sh` |
| Applis Windows et Android | Liens « Installer l'appli » de la page de connexion (`/api/telechargements/windows`, `/api/telechargements/android`) : fichiers de `livrables/` du dossier cloné s'il y en a (copiés par `install.sh`, ex. applis à la marque), sinon dernière release GitHub. Voir [Applis des agents](#applis-des-agents-windows-et-android). |
| Mise à jour de l'appli | `git pull`, puis relancer `install.sh`. Depuis cette version, l'API refuse de démarrer en production avec des secrets faibles ou par défaut (ex. `change-moi`, `AMI_PASSWORD=openhotline`, secrets de moins de 16 caractères, mot de passe admin de moins de 8) : les remplacer dans `/etc/openhotline/openhotline.env` avant de mettre à jour. |
| Site nginx | `/etc/nginx/sites-available/openhotline` (régénéré par `install.sh`) |
| Journaux API | `journalctl -u openhotline-api -f` |
| Console Asterisk | `asterisk -rvvv` (`pjsip show registrations` pour la ligne SIP) |

### Sauvegarde et restauration

**Natif.** Une sauvegarde quotidienne (cron, 14 jours) est écrite dans `/var/backups/openhotline/openhotline-AAAA-MM-JJ.tar.gz` (droits 600, dossier 700) : base, messages vocaux, annonces, `openhotline.env` et `/etc/asterisk/generated`. Elle contient des secrets et reste sur le même disque : activez la copie hors machine en ajoutant dans `/etc/openhotline/openhotline.env` :

```bash
BACKUP_REMOTE='utilisateur@hote:/chemin/'
```

Après chaque sauvegarde, le dossier est copié par `rsync` (succès ou échec : `journalctl -t openhotline-backup`). Prévoyez une clé SSH sans phrase de passe pour root (`ssh-keygen`, puis `ssh-copy-id utilisateur@hote`). `rsync` ne supprime rien : la rétention côté cible est à gérer sur la cible. Pour restaurer, sur un serveur où `install.sh` a déjà tourné **avec le même domaine et la même IP** (nginx et la config générée par `DOMAIN` / `PUBLIC_IP` ne sont pas réappliqués) :

```bash
sudo bash /srv/openhotline/deploy/debian/restore.sh /var/backups/openhotline/openhotline-AAAA-MM-JJ.tar.gz
```

`restore.sh` n'efface pas les fichiers présents sur le serveur mais absents de l'archive. Les archives de l'ancien format (`base-*.dump`, `audio-*.tar.gz`) ne sont pas restaurables par `restore.sh` : restaurez-les à la main avec `pg_restore` et `tar`.

**Docker.** Aucune sauvegarde automatique. Sauvegardez régulièrement, hors machine :

```bash
docker compose exec -T db pg_dump -U openhotline -Fc openhotline > base-$(date +%F).dump
```

ainsi que le fichier `.env` (secrets) et les volumes Docker `openhotline_voicemail` et `openhotline_greetings` (messages vocaux et annonces).

> **Windows Server** : Asterisk ne tourne pas sous Windows. Il faudrait une VM Linux ou WSL2 ; un petit VPS Debian est plus simple et plus fiable.

## Mise en production avec Docker

1. Prenez un **VPS Linux avec une IP publique** (un petit VPS d'entrée de gamme suffit). Le NAT d'un réseau de bureau complique beaucoup la voix.
2. Faites pointer un DNS (`hotline.example.com`) vers le VPS.
3. Dans `.env`, renseignez `PUBLIC_IP`, `DOMAIN` et les URLs de production (en commentaire dans `.env.example`).
4. Lancez la stack :

```bash
docker compose --profile prod up -d --build
```

5. Pare-feu : ouvrez 80/443 TCP, 5060/udp **uniquement pour les IP de votre opérateur SIP** et 10000-10099/udp. Les ports 3000, 8080 et 8088 n'écoutent que sur 127.0.0.1 par défaut (Caddy passe par le réseau Docker) : ne définissez pas `BIND_ADDR=0.0.0.0` en production, Docker contourne UFW.
6. Côté opérateur, gardez la ligne en mode SIP classique (inscription par identifiant et mot de passe). L'identifiant, le mot de passe et le serveur SIP (registrar) se trouvent dans son espace client.

> Le WebRTC exige **HTTPS** (micro), sauf sur `localhost`. Caddy fournit le certificat automatiquement.

### Applis des agents (Windows et Android)

- **PC** : installeur `OpenHotline-Setup.exe` (code dans `desktop/`). L'appli web dans Chrome ou Edge fonctionne aussi, onglet ouvert.
- **Android** : `OpenHotline.apk` (code dans `mobile/android`), sonne même téléphone verrouillé, sans Firebase (voir [mobile/README.md](../mobile/README.md)). **iPhone** : la page web installée fonctionne tant qu'elle est ouverte ; une appli iOS native demanderait un compte Apple Developer et les notifications Apple (PushKit).

Les deux applis se téléchargent depuis la page de connexion (*Installer l'appli*), par l'API : `https://VOTRE-DOMAINE/api/telechargements/windows` et `.../android`. Elles ne sont pas dans le dépôt Git :

- si le dossier `livrables/` du serveur contient le fichier (applis compilées avec `scripts/build-livrables.sh`, par exemple à la marque), le serveur le sert ;
- sinon, il redirige vers la dernière release GitHub (`https://github.com/quentinpn/openhotline/releases/latest/download/…`). `RELEASES_URL` (`.env` ou `/etc/openhotline/openhotline.env`) change cette adresse, par exemple pour un fork.

Dossier `livrables/` : celui du dossier cloné (copié dans `/srv/openhotline` à chaque `install.sh`) en natif, monté en lecture seule dans le conteneur `api` (`/data/livrables`) avec Docker. Autre dossier : `DOWNLOADS_DIR`.

## Personnaliser la marque

**Dans l'appli, sans rien recompiler** : *Réglages > Apparence* (administrateurs).

- **Nom affiché** (1 à 40 caractères) : écran de connexion, en-tête, titre de l'onglet, appli installée (manifeste PWA),
  e-mails envoyés (expéditeur si `SMTP_FROM` est vide, objet des alertes et des rapports), noms des fichiers CSV, nom
  présenté par les applications d'authentification et les passkeys (sauf si `WEBAUTHN_RP_NAME` est défini).
- **Thème** : *Neutre* (par défaut), *Océan*, *Forêt*, *Ambre* ou *Prune*, chacun en version claire et sombre, plus une
  **couleur d'accent** libre facultative. Les couleurs qui en dérivent (survol, texte posé sur l'accent, version sombre)
  sont ajustées automatiquement pour rester lisibles (contraste WCAG AA).
- **Logo** : PNG, JPEG, WebP ou SVG, 512 Ko maximum, carré de préférence. Le type réel est vérifié ; le logo est servi
  avec une politique de sécurité qui bloque tout script (SVG) et toujours affiché comme une image. *Revenir au logo par
  défaut* le supprime. Il est enregistré à côté des annonces vocales (`BRANDING_DIR`, par défaut `GREETINGS_DIR`), donc
  compris dans les sauvegardes.

Les agents connectés voient le changement immédiatement ; l'écran de connexion le lit sur une route publique
(`GET /api/branding`, qui transmet aussi les palettes des thèmes, définies une seule fois dans `server/src/themes.ts`).
Chaque appareil garde la dernière marque reçue ; au tout premier chargement, la page reste vide le temps de la lire
(3 s au plus, puis nom et couleurs par défaut si le serveur ne répond pas) : le nom et le logo par défaut n'apparaissent
jamais à la place des vôtres. Le manifeste de l'appli installée (`/manifest.webmanifest`) est servi par l'API ; le proxy
(Caddy, nginx) lui indique le chemin public de l'API par l'en-tête `X-Forwarded-Prefix: /api`, qui sert à l'URL du logo.
Le **mode clair / sombre** est un choix de chaque agent : *Mon compte > Affichage* (Système,
Clair ou Sombre, mémorisé sur l'appareil).

**Applis Windows et Android** : elles affichent l'appli web, donc son nom, son logo et ses couleurs. Seuls leur nom et
leur icône d'appli installée se règlent au build :

```bash
BRAND_NAME="Hotline Dupont" BRAND_ICON=chemin/logo.svg bash scripts/build-livrables.sh
```

`BRAND_ICON` : SVG ou PNG carré de 1024 px (icônes Windows et Android générées par `tauri icon`). Les variables
sont facultatives. Le script prépare un dossier temporaire (configuration Tauri passée par `--config`, ressources et
identifiant Android passés à Gradle par `-PbrandDir` et `-PbrandId`) : aucun fichier du dépôt n'est modifié. Les
livrables gardent leurs noms techniques (`OpenHotline-Setup.exe`, `OpenHotline.apk`, dans `livrables/`, d'où le
serveur les sert).

**Identifiant d'appli** : une appli à la marque porte son propre identifiant, pour s'installer **à côté** de l'appli
standard au lieu de la remplacer (réglages, dossiers de données et mises à jour séparés).

```bash
BRAND_NAME="Hotline Dupont" BRAND_ID=fr.dupont.hotline bash scripts/build-livrables.sh
```

- `BRAND_ID` : identifiant inversé, segments en minuscules `[a-z][a-z0-9_]*` séparés par des points, au moins deux,
  sans mot réservé Java (`new`, `class`…). Android : `applicationId` (le package Java ne change pas). Windows :
  `<BRAND_ID>.desktop`, « _ » remplacés par « - » (dossiers de données, instance unique).
- Sans `BRAND_ID`, un `BRAND_NAME` différent de « OpenHotline » donne `io.github.quentinpn.openhotline.<nom simplifié>`
  (ex. `…openhotline.hotline_dupont`), affiché pendant le build. Gardez le même d'un build à l'autre : changer
  d'identifiant crée une autre appli, les postes ne se mettent pas à jour.
- `BRAND_ID` exige un `BRAND_NAME` différent : l'installeur Windows (dossier d'installation, entrée des applications
  installées) est nommé d'après lui. `BRAND_ICON` seul garde l'identifiant standard.
- Passkeys dans l'appli Android à la marque : `ANDROID_PACKAGE` = son identifiant (voir `.env.example`).

## Publier une version

Les applis Windows et Android standard sont publiées dans les [releases GitHub](https://github.com/quentinpn/openhotline/releases), d'où les serveurs sans livrables locaux les proposent. Sur le PC de build (prérequis de `scripts/build-livrables.sh`, plus la [GitHub CLI](https://cli.github.com/) connectée par `gh auth login` et la clé de signature Android du projet) :

1. Mettez à jour la version des applis (`version` de `desktop/src-tauri/tauri.conf.json`, `versionCode` et `versionName` de `mobile/android/app/build.gradle.kts`), committez et poussez.
2. Lancez :

```bash
bash scripts/publier-release.sh 1.2.3
```

Le script vérifie que l'arbre de travail est propre, que le tag `v1.2.3` n'existe pas encore, que le commit est poussé et que la clé de signature Android est présente. Il construit les applis standard (sans marque), vérifie leur présence dans `livrables/`, puis crée la release `v1.2.3` sur ce commit avec `OpenHotline-Setup.exe`, `OpenHotline.apk` et des notes générées depuis les commits (`gh release create … --generate-notes`).


## Structure

```
asterisk/   Config Asterisk (trunk SIP, WebRTC, horaires, messagerie) + image Docker
server/     API Node/TypeScript (Fastify, PostgreSQL, AMI, WebSocket)
  src/callTracker.ts   événements Asterisk -> journal d'appels
  src/asteriskSync.ts  agents en base -> comptes SIP Asterisk
client/     Appli React + SIP.js
  src/lib/softphone.ts toute la logique téléphonique
desktop/    Appli Windows (Tauri) : affiche l'appli web du serveur
mobile/     Appli Android (Java) : WebView + service de notifications auto-hébergé
deploy/     Installation Debian (deploy/debian/install.sh), Caddyfile pour Docker
livrables/  Applis compilées (non suivies par Git), servies sur /api/telechargements/
scripts/    build-livrables.sh : recompile les deux applis ; publier-release.sh : release GitHub
e2e/        Tests de bout en bout (pile Docker isolée, SIPp, Playwright)
```

## Sécurité, à faire avant la prod

- Des secrets longs et aléatoires dans `.env`, et un mot de passe admin fort.
- **fail2ban** sur les logs Asterisk et 5060 filtré sur les IP de l'opérateur : les serveurs SIP exposés sont scannés en permanence.
- Les appels sortants sont filtrés par une liste blanche dans `asterisk/config/extensions.conf` (`[from-agents]` : fixes et mobiles 01-07 et 09, gratuits 0800-0805, urgences ; tout le reste refusé, dont surtaxés et international) et plafonnés à 1 appel simultané par agent et `MAX_SORTANTS` au total (`[globals]`, urgences exclues). Gardez aussi le plafond de consommation dans l'espace client de l'opérateur.
- Le **RGPD** s'applique au carnet, aux notes et à un futur enregistrement des appels (information des appelants, durée de conservation).

