# OpenHotline : guide de mise en service

Ce guide s'adresse à la personne qui installe OpenHotline et qui a accès à l'espace client de l'opérateur téléphonique. Comptez environ 1 h, dont 20 minutes d'installation automatique.

---

## 1. Ce qu'il faut avant de commencer

| | |
|---|---|
| **Serveur** | Un VPS **Debian 12 ou 13** avec une **IP publique**. Un petit VPS d'entrée de gamme suffit (2 vCPU, 2 Go de RAM), chez l'hébergeur de votre choix. Accès SSH en root ou en sudo. |
| **Nom de domaine** | Un sous-domaine, par exemple `hotline.votresociete.fr`, avec un enregistrement DNS **A** qui pointe vers l'IP du VPS. Il est obligatoire pour le HTTPS, sans lequel le micro ne fonctionne pas. |
| **Ligne SIP** | Une ligne téléphonique SIP (trunk) chez l'opérateur de votre choix. Dans son espace client, relevez l'**identifiant SIP**, le **mot de passe SIP** et le **serveur SIP** (aussi appelé *registrar* ou *proxy*). Si vous ne connaissez pas le mot de passe SIP, régénérez-le depuis l'espace client. |

### Côté opérateur

- **Déconnectez de la ligne les téléphones et softphones déjà configurés**, ou désinstallez-les. OpenHotline devient le seul appareil inscrit. Sinon, les appels risquent de sonner à deux endroits ou d'être refusés.
- Si l'espace client le propose pour votre ligne, **limitez l'accès SIP à l'IP du VPS** (restriction IP). C'est une protection forte contre le piratage.
- Vérifiez le **plafond de consommation** et **bloquez les destinations surtaxées et internationales** si vous n'en avez pas besoin.

## 2. Installation

Sur le VPS :

```bash
sudo apt-get install -y git
```

```bash
git clone <ADRESSE-DU-DÉPÔT> openhotline && cd openhotline
```

```bash
sudo bash deploy/debian/install.sh
```

Le script pose quelques questions :

| Question | Réponse |
|---|---|
| Identifiant SIP | fourni par l'opérateur, ex. `0033123456789` |
| Mot de passe SIP | celui de l'espace client (sans apostrophe `'`) |
| Serveur SIP (registrar) | fourni par l'opérateur, ex. `sip.operateur.fr` |
| Numéro présenté en sortant | en général l'identifiant SIP |
| Nom de domaine | `hotline.votresociete.fr` |
| IP publique | proposée automatiquement |
| Mot de passe admin | à noter : c'est le premier compte de l'appli |
| E-mail | pour les alertes d'expiration du certificat HTTPS (facultatif) |

Ensuite, tout est automatique :
- compilation d'Asterisk, 10 à 20 minutes ;
- base de données ;
- certificat HTTPS ;
- pare-feu et fail2ban ;
- sauvegarde quotidienne.

À la fin, le script affiche l'adresse de l'appli et l'état de la ligne téléphonique.

### Envoi des rapports par e-mail (facultatif)

Pour que l'appli envoie les rapports mensuels, ajoutez les paramètres d'une boîte mail d'envoi à la fin de `/etc/openhotline/openhotline.env`. Exemple (remplacez le serveur par celui de votre fournisseur de messagerie) :

```
SMTP_HOST='smtp.votrefournisseur.fr'
SMTP_PORT='465'
SMTP_USER='hotline@votresociete.fr'
SMTP_PASSWORD='...'
SMTP_FROM='Hotline <hotline@votresociete.fr>'
```

Puis `sudo systemctl restart openhotline-api`. Sans ces paramètres, les rapports restent disponibles dans l'appli (impression, Excel) mais ne partent pas par e-mail.

> Les réponses sont enregistrées dans `/etc/openhotline/openhotline.env`. Pour en changer une, modifiez ce fichier puis relancez `sudo bash deploy/debian/install.sh`.

## 3. Vérifications : la recette

Cochez chaque point dans l'ordre. En cas d'échec, voyez la section **Dépannage**.

### Serveur

- [ ] `https://hotline.votresociete.fr` affiche la page de connexion, avec le cadenas dans le navigateur.
- [ ] La ligne SIP est inscrite. `sudo asterisk -rx "pjsip show registrations"` doit afficher **Registered**.

### Premier paramétrage (connecté en `admin`)

- [ ] **Équipe** : changer le mot de passe admin (icône clé), puis créer un compte par agent.
- [ ] **Réglages** :
  - vérifier les horaires (lundi au vendredi, 9 h–12 h 30 et 13 h 30–18 h par défaut) ;
  - cliquer **Fériés** pour l'année en cours et la suivante ;
  - régler la durée de sonnerie.
- [ ] **Réglages** : adapter la liste des **motifs d'appel** et la **file d'attente** (2 minutes par défaut).
- [ ] **Contacts > Sociétés** : créer les sociétés mères, puis leurs filiales (bouton **+** sur la ligne de la société mère). Indiquer dans chaque société mère les **destinataires du rapport mensuel**, et le standard des sociétés si elles appellent depuis un numéro général.
- [ ] **Contacts** : rattacher chaque contact à sa société, ou tout importer d'un coup : **Contacts > Sociétés > Importer (Excel)** (un modèle est proposé, avec un aperçu avant l'import).
- [ ] **Réglages > Alerte si la ligne est coupée** : indiquer l'adresse e-mail des responsables (nécessite le SMTP, voir plus haut).
- [ ] **Réglages > Conservation des données** : décider d'une durée de conservation (RGPD) et l'activer si besoin. Elle est **désactivée** par défaut.
- [ ] **Contacts > Sociétés** : cocher **Client prioritaire** pour les clients à servir en premier.
- [ ] **Statistiques > Rapports mensuels** : ouvrir le rapport d'une société mère, essayer *Imprimer / PDF* et *Excel*. Si le SMTP est configuré, *Envoyer par e-mail* vers votre propre adresse pour vérifier, puis activer l'**envoi automatique** dans *Réglages*.
- [ ] **Réglages > Annonces vocales** : enregistrer au micro les trois annonces, *Hotline fermée*, *Personne de disponible* et *Attente en file*. Un texte suggéré est fourni ; remplacez `[nom de la société]` par le vrai nom.

### Appels (avec deux agents connectés sur deux PC, ou un PC et un mobile)

- [ ] **Appel entrant** : depuis un portable, appelez le numéro de la hotline. Les deux agents sonnent, et la fiche de l'appelant s'affiche.
- [ ] **Décroché** : un agent décroche, l'autre arrête de sonner. Le **son passe dans les deux sens**.
- [ ] **Journal** : dans *Appels*, la ligne indique « Pris par … » avec la durée.
- [ ] **Note** : ajoutez une note pendant l'appel. Elle apparaît dans le détail de l'appel.
- [ ] **Appel sortant** : composez un numéro de portable. Le portable affiche le numéro de la hotline.
- [ ] **Numéro surtaxé refusé** : composez un 0899… ; l'appel est rejeté.
- [ ] **Transfert** : pendant un appel, *Transférer* vers un collègue.
- [ ] **File d'attente** : un agent seul *Disponible* est déjà en ligne ; un deuxième appel entend l'annonce puis la musique, et l'agent sonne dès qu'il raccroche le premier appel.
- [ ] **Messagerie** : passez les deux agents *En pause* et appelez. Vous devez entendre l'annonce, laisser un message, puis le retrouver dans *Appels > Messages vocaux*, où il s'écoute.
- [ ] **Fermeture** : dans *Réglages*, choisissez *Forcer fermée* et appelez. Vous devez entendre l'annonce « fermée ». Remettez ensuite *Selon les horaires*.
- [ ] **4G** : refaites un appel avec un agent sur mobile en 4G, sans Wi-Fi.
- [ ] **Android verrouillé** : verrouillez le téléphone Android et appelez. Il doit sonner en plein écran ; appuyez sur *Décrocher*.
- [ ] **Sauvegarde** : vérifiez qu'une archive existe dans `/var/backups/openhotline` et que la copie hors machine (`BACKUP_REMOTE`) fonctionne, puis **testez une restauration** (`restore.sh`) sur un serveur de test. Voir la section « Sauvegarde et restauration » du [guide d'installation](INSTALLATION.md#sauvegarde-et-restauration).

## 4. Installer les applis des agents

Les liens se trouvent sur la page de connexion de l'appli (*Installer l'appli : Windows · Android*). Le serveur sert les applis déposées dans son dossier `livrables/` (ex. applis à la marque), sinon celles de la dernière release GitHub (voir [Applis des agents](INSTALLATION.md#applis-des-agents-windows-et-android) dans le guide d'installation).

### Windows

1. Télécharger `OpenHotline-Setup.exe`.
2. Si Windows affiche « Windows a protégé votre ordinateur », cliquer **Informations complémentaires**, puis **Exécuter quand même**. L'installeur n'est pas signé.
3. Au premier lancement, saisir l'adresse `hotline.votresociete.fr`, puis se connecter.

L'appli démarre avec Windows et se range près de l'horloge : fermer la fenêtre ne coupe pas la ligne. **F9** décroche et **F8** raccroche, même quand une autre appli est au premier plan. Ces deux raccourcis peuvent être désactivés depuis l'icône près de l'horloge.

### Android

Voir [mobile/README.md](../mobile/README.md), section « Installation sur un téléphone ». Retenez surtout qu'il faut **accepter toutes les autorisations demandées**, sinon le téléphone ne sonnera pas quand il est verrouillé.

### Sans installation

L'appli fonctionne aussi dans Chrome ou Edge. Dans ce cas, il faut garder l'onglet ouvert pour recevoir les appels.

## 5. Dépannage

| Problème | Piste |
|---|---|
| Ligne SIP **non inscrite** | Vérifier l'identifiant, le mot de passe et le registrar dans `/etc/openhotline/openhotline.env`, puis relancer `install.sh`. Les messages d'erreur s'affichent avec `sudo asterisk -rvvv`. Vérifier aussi que l'opérateur n'a pas une restriction IP qui exclut le VPS. |
| **Pas de son**, ou son dans un seul sens | Le paramètre `PUBLIC_IP` de `/etc/openhotline/openhotline.env` doit contenir l'IP publique du VPS. Le pare-feu du fournisseur, s'il existe, doit laisser passer les ports UDP 10000 à 10099. |
| Personne ne sonne | Les agents doivent être *Disponible* et non *En pause*, et l'indicateur « Ligne connectée » doit être vert. Vérifier aussi les horaires dans *Réglages*. |
| « Serveur hors ligne » dans l'appli | Voir `sudo systemctl status openhotline-api` et `sudo journalctl -u openhotline-api -n 50`. |
| Un appel a sonné mais l'appli n'a rien affiché (ou l'inverse) | **Réglages > Journaux techniques**. Côté *Serveur* : « Agents à faire sonner » indique pour chaque agent s'il était connecté, disponible, occupé ou en après-appel ; « Sonnerie envoyée / terminée » donne le résultat sur chaque appareil (ANSWER, NOANSWER, CHANUNAVAIL…). Côté *Applis des agents* : « Appel reçu par l'appli (INVITE) », « Sonnerie affichée », erreurs. Pour un diagnostic fin, passer temporairement le niveau à *Détaillé* dans Réglages. |
| Android ne sonne pas verrouillé | La notification « Prêt à recevoir les appels » doit être affichée. Vérifier l'optimisation de batterie (*Paramètres > Applis > OpenHotline > Batterie > Non restreinte*) et https://dontkillmyapp.com pour la marque du téléphone. |
| Certificat HTTPS refusé | Le DNS doit pointer vers le VPS et le port 80 doit être ouvert. Relancer ensuite `install.sh`. |

## 6. Exploitation

| | |
|---|---|
| **Mise à jour** | `cd openhotline && git pull && sudo bash deploy/debian/install.sh` |
| **Sauvegardes** | Automatiques chaque nuit dans `/var/backups/openhotline`, conservées 14 jours. Base, messages vocaux et annonces y sont inclus. **Copiez-les aussi hors du serveur**, par exemple avec la sauvegarde proposée par l'hébergeur du VPS. |
| **Restaurer la base** | `sudo -u postgres pg_restore --clean -d openhotline /var/backups/openhotline/base-AAAA-MM-JJ.dump` |
| **Journaux** | Dans l'appli : *Réglages > Journaux techniques* (serveur et applis, téléchargeables). Sur le serveur : `/var/log/openhotline/api.log` et `clients.log` (une ligne JSON par événement, 30 jours), `/var/log/asterisk/full.log` (déroulé de chaque appel), `journalctl -u openhotline-api -f`. Appli Windows : `%LOCALAPPDATA%\io.github.quentinpn.openhotline.desktop\logs\`. |
| **Mot de passe oublié** | Un administrateur peut le changer dans *Équipe* (icône clé). Pour le compte admin lui-même : `sudo bash /srv/openhotline/deploy/debian/reset-password.sh admin` |
| **RGPD** | Le carnet, les notes et les messages vocaux sont des données personnelles. Les rapports envoyés aux sociétés mères contiennent les noms des interlocuteurs de leurs filiales (jamais les notes internes) : à prévoir dans vos contrats. Définissez une durée de conservation et informez les appelants dans l'annonce si besoin. |
