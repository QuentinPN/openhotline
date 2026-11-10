<p align="center">
  <img src="desktop/src-tauri/icons/128x128.png" width="88" alt="Logo OpenHotline">
</p>

<h1 align="center">OpenHotline</h1>

<p align="center">
  <strong>Toute votre équipe sur une seule ligne. Sans limite d'agents.</strong><br>
  Le standard téléphonique de votre hotline, sur PC, sur mobile et dans le navigateur. Libre, auto-hébergé.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-MIT-0f766e" alt="Licence MIT"></a>
  <img src="https://img.shields.io/badge/web%20%C2%B7%20Windows%20%C2%B7%20Android-0f766e" alt="Web, Windows, Android">
  <img src="https://img.shields.io/badge/auto--h%C3%A9berg%C3%A9-Docker%20%C2%B7%20Debian-0f766e" alt="Auto-hébergé : Docker ou Debian">
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>Français</strong>
</p>

<p align="center">
  <img src="docs/captures/appel-entrant.webp" alt="Appel entrant : la fiche de l'appelant s'affiche avant même de décrocher">
</p>

---

OpenHotline s'inscrit **une seule fois** sur votre ligne téléphonique SIP et fait sonner **autant d'agents que vous voulez**, où qu'ils soient. Chacun ouvre l'appli et prend les appels, sans le moindre réglage SIP.

- **Décrochez en sachant à qui vous parlez** : nom, société, dernier appel et dernière note s'affichent dès la sonnerie.
- **Aucun appel ne se perd** : appels manqués suivis jusqu'au rappel, messagerie vocale, file d'attente en musique.
- **Pilotez votre hotline en direct** : qui attend, qui parle à qui, qui est en pause.
- **Prouvez la qualité de service** : statistiques détaillées et rapports mensuels envoyés tout seuls à vos clients.
- **Chez vous, à vous** : code ouvert (MIT), vos données sur votre serveur, aucun abonnement par poste.

## Décrocher, noter, passer au suivant

Tous les agents disponibles sonnent en même temps, le premier qui décroche prend l'appel. Pendant la conversation : muet, attente, clavier, **transfert vers un collègue**, motif de l'appel en un clic et une note enregistrée automatiquement en fin d'appel.

<p align="center">
  <img src="docs/captures/en-communication.webp" alt="En communication : motif de l'appel, note et commandes d'appel">
</p>

## Un historique qui travaille pour vous

Chaque appel est tracé : qui a décroché, quand, combien de temps l'appelant a attendu, la durée, la note. Les appels manqués restent en rouge jusqu'au rappel. Un clic sur *Je m'en occupe* et vos collègues savent que c'est pris en charge. Les messages vocaux s'écoutent directement dans la liste.

<p align="center">
  <img src="docs/captures/historique.webp" alt="Historique des appels avec filtres, appels manqués et messages vocaux">
</p>

## La supervision en direct

Un écran (affichable en plein écran sur une télé) montre les appelants en attente et depuis combien de temps, les conversations en cours et l'état de chaque agent. Les **clients prioritaires** passent devant dans la file, avec une sonnerie distincte.

<p align="center">
  <img src="docs/captures/supervision.webp" alt="Supervision : appelants en attente, conversations en cours, état de l'équipe">
</p>

## Des chiffres, et des rapports qui partent tout seuls

Taux de décroché, attente moyenne, délai de rappel, heures d'affluence, appels par agent et par motif, clients qui appellent le plus : sur 7 jours ou 12 mois. Chaque groupe client reçoit **son rapport mensuel par e-mail le 1er du mois**, filiales comprises (aussi en PDF et Excel).

<table>
  <tr>
    <td><img src="docs/captures/statistiques.webp" alt="Tableau de bord des statistiques"></td>
    <td><img src="docs/captures/rapports.webp" alt="Rapports mensuels par société mère"></td>
  </tr>
</table>

## Vos clients, bien rangés

Un carnet partagé par toute l'équipe : contacts avec plusieurs numéros, sociétés mères et filiales, standards. À la sonnerie, l'appli affiche « Durand Lyon · groupe Durand ». Import depuis Excel (CSV) avec aperçu.

<p align="center">
  <img src="docs/captures/societes.webp" alt="Sociétés mères, filiales et clients prioritaires">
</p>

## Partout où sont vos agents

- **Navigateur** : rien à installer, Chrome ou Edge suffisent.
- **Windows** : une vraie appli qui se loge près de l'horloge, démarre avec le PC, passe au premier plan à chaque appel et répond aux raccourcis F9 / F8 même en arrière-plan.
- **Android** : le téléphone sonne **même verrouillé, sans Google ni Firebase**. Votre serveur sert lui-même de serveur de notifications.

<p align="center">
  <img src="docs/captures/mobile.webp" alt="Appli mobile : appel entrant, historique, mode sombre">
</p>

## À vos couleurs

Nom, logo et thème (cinq préréglages ou votre propre couleur) se changent depuis l'appli et s'appliquent à chaud pour toute l'équipe. Chaque agent choisit son mode clair ou sombre. Les applis Windows et Android se compilent aussi à votre marque.

<table>
  <tr>
    <td><img src="docs/captures/apparence.webp" alt="Réglages d'apparence : nom, thème, logo"></td>
    <td><img src="docs/captures/historique-sombre.webp" alt="L'appli en mode sombre"></td>
  </tr>
</table>

## Et aussi

| | |
|---|---|
| **Horaires** | Plusieurs plages par jour, jours fériés français en un clic, fermetures exceptionnelles, mode *Forcer ouverte / fermée*. |
| **Annonces vocales** | *Hotline fermée* et *Personne de disponible* enregistrées au micro, directement depuis l'appli. |
| **Après-appel** | Quelques secondes sans sonnerie après chaque appel pour finir sa note. |
| **Alerte ligne** | Bandeau rouge pour tous et e-mail aux responsables si la ligne téléphonique tombe. |
| **Raccourcis clavier** | F9 décrocher, F8 raccrocher, Ctrl+M muet, numérotation au clavier. |
| **Sécurité** | Double authentification (application ou passkey), blocage après 5 erreurs, appels sortants limités aux numéros français non surtaxés. |
| **RGPD** | Effacement automatique des anciennes données, à la durée de votre choix. |

## Comment ça marche

```
  Appelants ──► Ligne SIP ──► votre serveur OpenHotline ──► tous vos agents
                (1 seule      Asterisk + API + PostgreSQL     navigateur · Windows · Android
                inscription)
```

Seul votre serveur est inscrit auprès de l'opérateur : les agents se connectent à lui, pas à l'opérateur. Leur nombre n'est donc plus limité par votre ligne. Un administrateur crée un agent avec un nom et un mot de passe ; le compte téléphonique est généré tout seul.

## Démarrer

Il vous faut un petit serveur **Debian 12 ou 13** avec une IP publique (un VPS d'entrée de gamme suffit), un nom de domaine et les identifiants de votre ligne SIP (testé avec OVH).

```bash
git clone https://github.com/QuentinPN/openhotline.git && cd openhotline
sudo bash deploy/debian/install.sh
```

Le script pose quelques questions, puis installe tout : téléphonie, base de données, HTTPS, pare-feu, sauvegardes quotidiennes. Comptez une vingtaine de minutes. Docker est aussi possible.

| Documentation | |
|---|---|
| [Mise en service pas à pas](docs/MISE-EN-SERVICE.md) | Pour la personne qui installe, de la ligne téléphonique au premier appel. |
| [Guide de l'agent](docs/GUIDE-AGENT.md) | Prendre en main l'appli en 5 minutes. |
| [Installation et exploitation](docs/INSTALLATION.md) | Docker, Debian, sauvegardes, marque, mises à jour, développement. |
| [Appli Android](mobile/README.md) | Installation et compilation de l'appli mobile. |

## Licence

OpenHotline est un logiciel libre, distribué sous [licence MIT](LICENSE).
