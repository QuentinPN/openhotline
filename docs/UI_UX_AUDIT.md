# Audit UI/UX – client OpenHotline

*Audit du 10/11/2026, commit `e6ed382`. Périmètre : `client/` (React), qui sert aussi d'interface aux applis Windows (Tauri) et Android (WebView).*

## Méthode

- Lecture complète des 21 composants de `client/src/components/`, de `styles.css` (466 lignes) et des utilitaires d'affichage (`lib/format.ts`, `lib/api.ts`).
- Navigation réelle dans l'interface (navigateur intégré) avec un serveur factice fournissant des données de démo : écran de connexion, Appels, détail d'appel, Contacts, Sociétés, Statistiques (tableau de bord et rapports), Équipe, Réglages et annonces, en 1440×900 et en 390×844 (mobile), thème sombre.
- **Non vu en vrai, analysé dans le code seulement** : sonnerie entrante, appel en cours (pas de SIP dans le banc d'essai), formulaires de contact/société et import (code lu, modales non ouvertes), thème clair (contrastes calculés à partir des variables).

---

## 1. Diagnostic général

OpenHotline est **une application de travail sobre et bien pensée pour son cœur de métier** : décrocher, savoir qui appelle, noter, rappeler. Les choix de fond sont bons : un softphone toujours visible à droite, des raccourcis F8/F9, la fiche de l'appelant affichée à la sonnerie (contact, société, client prioritaire, dernier appel et sa note), l'enregistrement automatique de la note en fin d'appel, le bandeau rouge quand la ligne est coupée, des textes d'aide en français clair sous chaque réglage et des états vides souvent accompagnés de la marche à suivre.

Les faiblesses sont **localisées** et ne demandent aucune refonte :

1. **Gestion des superpositions** : le tiroir « Détail de l'appel » reste ouvert quand on change de page et masque le contenu, et aucune fenêtre ne se ferme avec Échap.
2. **Version mobile incomplète** : pas de déconnexion, heure des appels masquée dans l'historique, impossible de consulter un contact pendant un appel, pas de badge « à rappeler ».
3. **Retours d'erreur et de chargement inégaux** : plusieurs écrans restent sur « Chargement… » ou affichent une liste périmée sans rien dire quand une requête échoue, et 14 boîtes natives (`alert`, `confirm`, `prompt`) cohabitent avec les modales de l'appli.
4. **Petites incohérences de structure** : l'en-tête de page et les onglets changent de place d'un écran à l'autre, et un même style de « pilule » sert à quatre usages différents.
5. **Accessibilité** : lignes cliquables inaccessibles au clavier, contraste insuffisant des boutons pleins en thème sombre.

## 2. Évaluation indicative

| Critère | Note /10 | Commentaire |
|---|---|---|
| Clarté | **7,5** | Vocabulaire métier clair, aides contextuelles. Quelques libellés ambigus (« Connexion à la ligne… » en rouge, filtres qui se recoupent). |
| Ergonomie | **7** | Actions courantes en 1 ou 2 clics, raccourcis clavier. Pénalisé par le tiroir persistant, les dialogues natifs et le transfert sans confirmation. |
| Navigation | **7** | 5 entrées compréhensibles. Le mot de passe personnel est caché dans « Équipe », et des sous-onglets changent de place. |
| Cohérence visuelle | **7,5** | Variables CSS, une seule famille d'icônes (lucide), mêmes listes et cartes partout. Écarts : en-têtes de page, couleurs codées en dur, styles inline. |
| Accessibilité | **5,5** | Focus visible et `aria-label` sur les boutons-icônes, mais lignes non focalisables, pas d'Échap ni de piège à focus dans les modales, contrastes faibles en thème sombre. |
| Mobile | **5** | Mise en page adaptée (barre d'onglets) mais des fonctions manquent (voir P0). |

**Note globale indicative : 6,5/10.** Une base saine : les P0 et P1 suffiraient à dépasser 8.

---

## 3. Analyse détaillée par page

### 3.1 Connexion (`Login.tsx`)
- **Objectif** : se connecter. Compris immédiatement : logo, phrase d'accroche, deux champs, un bouton.
- **Points forts** : bouton désactivé tant qu'un champ est vide, « Connexion… » pendant l'envoi, champ identifiant prérempli par le navigateur (`autocomplete` correct).
- **Problèmes** :
  - Les liens « Installer l'appli : Windows / Android » sont visibles avant la connexion : pratique pour une première installation, mais ils figurent aussi en permanence dans la barre latérale (voir 3.2).
  - Le message d'erreur reprend le texte brut du serveur. À vérifier côté serveur : il doit dire quoi faire (« Identifiant ou mot de passe incorrect »).
- **Verdict** : rien de bloquant.

### 3.2 Cadre de l'application (`Workspace.tsx`)
Trois colonnes : navigation (220 px), contenu, téléphone et collègues (340 px).

| Constat | Gravité |
|---|---|
| **Le tiroir « Détail de l'appel » reste affiché quand on change de page** (`selectedCallId` n'est jamais remis à zéro). Constaté en vrai : en passant d'Appels à Contacts, le tiroir masque le bouton « Nouveau contact » et les onglets Contacts/Sociétés. | Élevée |
| **Barre d'état surchargée et alarmante** : au démarrage, « Connexion à la ligne… » s'affiche en rouge alors que c'est un état transitoire normal. En cas de panne, trois puces rouges s'enchaînent (« Connexion à la ligne… », « Serveur téléphonique injoignable », « Serveur hors ligne ») pour une seule cause. | Moyenne |
| Les liens de téléchargement des applis restent dans la barre latérale à chaque session : du bruit pour l'agent qui travaille tous les jours. | Faible |
| Le bouton clavier de la barre du haut fait doublon avec le lien « Raccourcis clavier (?) » du téléphone. | Faible |
| Aucun titre d'onglet par page (`document.title` vaut toujours « OpenHotline », sauf pendant la sonnerie). | Faible |

### 3.3 Appels (historique, `CallHistory.tsx`)
- **Objectif** : voir ce qui s'est passé et traiter les rappels. La page la plus utilisée.
- **Points forts** : compteurs du jour en tête, liseré rouge sur les manqués à rappeler, résumé lisible (« Manqué · attente 30 s · Paul Bernard s'en occupe »), actions rapides au survol (je m'en occupe, ajouter au carnet, rappeler), mise à jour en direct, recherche avec délai de frappe.
- **Problèmes** :
  - **7 filtres qui se recoupent** (Tous, À rappeler, Mes rappels, Messages vocaux, Manqués, Entrants, Sortants). « À rappeler », « Manqués » et « Messages vocaux » désignent en grande partie les mêmes appels. Pour un nouvel utilisateur, la différence n'est pas évidente.
  - **Pas d'état de chargement ni d'erreur** : au premier affichage, la liste est vide puis se remplit. Si la requête échoue, `load` n'a pas de `catch` : la liste reste périmée sans aucun message.
  - L'état vide « Aucun appel. » ne tient compte ni du filtre ni de la recherche (« Aucun appel à rappeler 🎉 » serait plus utile qu'un vide neutre ; « Aucun résultat pour “dupont” » quand on cherche).
  - « Je m'en occupe » (icône main) n'a ni libellé visible ni retour immédiat : la ligne ne change qu'à la réception de l'événement temps réel. En cas d'erreur, une boîte `alert()` s'affiche.
  - L'icône « Je m'en occupe » apparaît aussi pour un **numéro masqué**, qu'on ne peut pas rappeler (constaté en vrai).
  - Les compteurs du haut (« 23 reçus aujourd'hui »…) ne sont pas cliquables, alors que « 2 à rappeler » appelle naturellement un clic vers le filtre correspondant.
  - Le nombre de notes (icône + chiffre) n'est expliqué que par une infobulle.

### 3.4 Détail d'un appel (`CallDetailPanel.tsx`)
- **Objectif** : tout savoir sur un appel et agir dessus.
- **Points forts** : faits présentés en liste clé/valeur, message vocal écoutable, action principale « Rappeler » bien mise en avant, historique des notes.
- **Problèmes** :
  - **Ne se ferme pas avec Échap** et reste ouvert d'une page à l'autre (voir 3.2).
  - Lecteur du message vocal : si le fichier ne charge pas, « Chargement… » reste affiché indéfiniment (`catch(() => {})`). Constaté en vrai.
  - **Jusqu'à 4 boutons de même poids** sur deux lignes (Rappeler, Je m'en occupe, Marquer comme rappelé, Ajouter au carnet) : la hiérarchie entre « Je m'en occupe » et « Marquer comme rappelé » n'est pas claire.
  - « Ajouter la note » : pas d'indicateur pendant l'envoi ; en cas d'échec, l'erreur n'est pas affichée (promesse non interceptée) et le texte reste dans le champ sans explication.
  - Changer de catégorie ou de statut de rappel ne donne aucun retour en cas d'erreur.
  - Les lignes « Décroché par » et « Résultat » se recoupent (« Pris par Paul · 4 min 05 » puis « Décroché par : Paul »).

### 3.5 Téléphone (`PhonePanel.tsx`, colonne de droite)
- **Objectif** : composer, décrocher, gérer l'appel en cours.
- **Points forts (repos)** : grand clavier, saisie possible au clavier physique depuis n'importe où, Ctrl+K, bouton Appeler désactivé tant que la ligne n'est pas connectée, rappel « après-appel » avec compte à rebours et bouton « Je suis prêt ».
- **Points forts (sonnerie)** : nom, numéro, société, groupe, badge « Client prioritaire », dernier appel et sa note, choix du bon contact quand un numéro est partagé, gros boutons Refuser/Décrocher avec leur touche. Animation désactivée si l'utilisateur demande moins de mouvements. Excellent.
- **Points forts (en ligne)** : chronomètre, Muet/Attente/Clavier/Transférer, motif en un clic, note enregistrée automatiquement, et si l'envoi échoue, note conservée avec un bouton « Réessayer ».
- **Problèmes** :
  - **Transfert immédiat au premier clic** sur le nom d'un collègue, sans confirmation ni annulation. Un clic de travers fait perdre l'appel. Un collègue en pause reste proposé avec un simple « (pause) ».
  - Ordre des éléments pendant l'appel : le bouton Raccrocher se trouve **entre** les commandes et la saisie de note/motif. Les zones de travail (motif, note) sont donc sous le bouton le plus dangereux, et sur un petit écran il faut le dépasser en défilant.
  - Pendant la sonnerie, la fiche ne propose ni « Ouvrir le contact » ni lien vers l'historique de l'appelant : l'agent ne voit que le dernier appel.
  - « Enregistrer la note » + « enregistrée automatiquement en fin d'appel » : deux façons de faire, sans indicateur « enregistrée à HH:MM » une fois l'appel terminé.
  - Indices de raccourcis (F8, F9, « Raccourcis clavier (?) ») affichés aussi sur mobile, où ils ne servent à rien.
  - Le placeholder « Numéro à appeler » en 1,5 rem gris clair sert de seul libellé (l'`aria-label` existe, c'est correct pour l'accessibilité).

### 3.6 Collègues (`TeamStrip.tsx`)
- Très utile : qui est libre, qui est en ligne avec qui et depuis combien de temps.
- **Incohérence de comptage** : « Collègues · 0 disponible » (on s'exclut) alors que Supervision affiche « 1 disponibles » (on se compte) au même moment. Constaté en vrai.
- Les noms ne sont pas cliquables : on ne peut pas transférer ou appeler un collègue depuis là.

### 3.7 Contacts (`Contacts.tsx`, `ContactForm.tsx`)
- **Points forts** : recherche large (nom, société, numéro), numéros cliquables pour appeler, filtre par société avec lien « voir tous les contacts », message d'aide si un numéro est partagé.
- **Problèmes** :
  - **Supprimer un contact** : `confirm()` natif, puis aucun rafraîchissement local. La liste ne se met à jour qu'à l'arrivée de l'événement temps réel : si la connexion temps réel est coupée, le contact supprimé reste affiché.
  - Pas d'état de chargement ni d'erreur (pas de `catch`).
  - Un clic sur la ligne ne fait rien : il faut viser le crayon. Ouvrir la fiche (et voir l'historique des appels du contact) est une attente naturelle qui n'est pas couverte.
  - Le formulaire saisit les numéros dans une zone de texte « un par ligne » : peu intuitif, sans vérification du format avant l'envoi.
  - Après un enregistrement avec numéro partagé, le formulaire affiche à la fois « Annuler » et « Fermer » alors que le contact est déjà enregistré : « Annuler » laisse croire qu'on peut revenir en arrière.
  - L'avertissement du formulaire « Les sociétés se créent dans Contacts > Sociétés » oblige à fermer la modale, changer d'onglet, créer la société, revenir et ressaisir.

### 3.8 Sociétés (`Companies.tsx`, `ImportDialog.tsx`)
- **Points forts** : arborescence mère/filiales lisible, badge « prioritaire » hérité, nombre de contacts cliquable, phrase d'explication sur l'intérêt du rangement, import avec simulation avant import réel et modèle téléchargeable. Très bon parcours d'import.
- **Problèmes** :
  - L'action « Ajouter une filiale » est un **« + » seul** dans la ligne, sans libellé (infobulle uniquement), placé à côté de Modifier/Supprimer.
  - « Importer (Excel) » importe en réalité du **CSV**. Le libellé promet plus que ce qui est accepté ; les étapes de la modale le rattrapent, mais l'utilisateur a déjà cliqué.
  - Suppression et erreurs via `confirm()`/`alert()` natifs.
  - Pas de recherche dans les sociétés (gênant au-delà de quelques dizaines).

### 3.9 Statistiques : tableau de bord (`Dashboard.tsx`)
- **Points forts** : 6 indicateurs avec une ligne d'explication, graphiques empilés décrochés/manqués avec infobulle et repli par semaine au-delà de 3 mois, colonnes focalisables au clavier avec `aria-label`, tableau « jour par jour » repliable : l'équivalent accessible du graphique. Couleurs de séries distinctes et adaptées au thème sombre.
- **Problèmes** :
  - **Formats de durée ambigus** : « 38 min 00 » pour le délai de rappel. `formatDuration` produit « X min SS » : à une minute près, l'utilisateur hésite entre minutes et secondes.
  - La grille d'indicateurs tombe à 4 + 2 en 1440 px : la deuxième ligne laisse un vide.
  - Le sélecteur de période utilise le même style que les onglets « Tableau de bord / Rapports mensuels » placés juste au-dessus : deux rangées de pilules identiques aux rôles différents.
  - Les graphiques ne montrent pas de valeurs au toucher sur mobile (survol seulement).

### 3.10 Statistiques : rapports mensuels (`Reports.tsx`)
- **Points forts** : un rapport par société mère, état d'envoi visible, impression/PDF propre (styles `@media print`), export CSV, option « inclure les notes internes ».
- **Problèmes** :
  - Les lignes de la liste n'ont pas de chevron ni d'autre signe qu'on peut cliquer dessus.
  - « Envoyer par e-mail » désactivé : la raison n'est donnée que dans une infobulle. La phrase d'en-tête de la vue d'ensemble l'explique, mais pas la vue détaillée.
  - « Mois affiché : octobre 2026 » en bas de page fait doublon avec le sélecteur de mois.
  - Par défaut, le mois affiché est le mois écoulé (choix serveur), ce qui est logique mais n'est pas dit.

### 3.11 Équipe (`Team.tsx`, `Supervision.tsx`)
- **Points forts** : supervision en direct claire (compteurs, appelants en attente avec les prioritaires en tête, conversations en cours avec durée), mode plein écran pour un écran mural.
- **Problèmes** :
  - **Le titre de la page « Équipe » arrive après le bloc « En direct »** : c'est la seule page dont le titre n'est pas en haut.
  - **Mots de passe via `prompt()`** : saisie en clair, sans confirmation ni règle affichée avant l'erreur, et succès signalé par `alert()`. Ça vaut pour le changement de mot de passe comme pour la réactivation.
  - **Un agent non administrateur ne trouve pas où changer son mot de passe** : la seule entrée est l'icône clé sur sa propre ligne dans « Équipe ».
  - « Ajouter un agent » déplie un formulaire en ligne sans bouton Annuler (on referme en recliquant sur le bouton du haut). Aucun champ n'a le focus à l'ouverture.
  - Désactiver un agent utilise une icône **corbeille**, qui évoque une suppression définitive.
  - « 1 disponibles » : accord du pluriel incorrect dans les compteurs de supervision.

### 3.12 Réglages (`Settings.tsx`, `GreetingCard.tsx`) et journaux (`LogsViewer.tsx`)
- **Points forts** : état « Hotline ouverte en ce moment » en tête, chaque réglage expliqué en une phrase, barre « Enregistrer / Annuler » collante avec mention « Modifications non enregistrées », ajout des jours fériés en un clic, textes d'annonce suggérés reprenant les vrais horaires, enregistrement au micro intégré. Journaux filtrables et actualisés en direct.
- **Problèmes** :
  - **Page très longue** (9 sections + annonces) sans sommaire ni ancres.
  - **Deux modes d'enregistrement mélangés** : les sections du haut attendent « Enregistrer », les annonces vocales s'enregistrent immédiatement. La barre d'enregistrement est placée *entre* les deux. Le texte d'aide le dit, mais la frontière est visuellement faible.
  - Quitter la page avec des modifications non enregistrées les perd sans avertissement.
  - Pour un non-administrateur : toute la page s'affiche désactivée (≈ 40 champs grisés). Un résumé en lecture seule (horaires, fermetures à venir) serait plus lisible.
  - Le chargement initial n'a pas de `catch` : en cas d'erreur, « Chargement… » reste indéfiniment.
  - Champs numériques (sonnerie, attente, après-appel, conservation) : bornes `min`/`max` HTML, mais la valeur saisie n'est pas contrôlée avant l'envoi. Un champ vidé envoie `0`.
  - Journaux : lignes dépliables au clic mais ni focalisables ni signalées autrement que par « … ». Le champ « Agent » réutilise la classe `select` sur un `input`.

---

## 4. Parcours utilisateur

| Parcours | Étapes actuelles | Frictions | Simplification proposée |
|---|---|---|---|
| **Décrocher un appel** | Sonnerie → F9 / Entrée / clic | Aucune. Parcours exemplaire. | — |
| **Noter et qualifier l'appel** | En ligne : clic motif, saisie note, raccrocher (note auto) | Raccrocher placé avant la note | Placer motif et note **au-dessus** du bouton Raccrocher |
| **Transférer** | Transférer → clic sur un nom = transfert immédiat | Aucune confirmation, collègues en pause proposés au même niveau | Sélection puis bouton « Transférer à X » ; collègues disponibles en premier |
| **Traiter les rappels** | Badge Appels → filtre « À rappeler » (2 clics) → ligne → « Rappeler » | Le badge n'ouvre pas directement le filtre ; trois filtres proches | Clic sur le badge ou le compteur « à rappeler » = filtre appliqué (1 clic) |
| **Ajouter l'appelant au carnet** | Depuis l'appel, la ligne d'historique ou le détail : pré-rempli avec le numéro | Créer la société oblige à quitter la modale | Option « + Nouvelle société » dans la liste déroulante |
| **Retrouver l'historique d'un client** | Appels → recherche du nom | Rien depuis la fiche contact ni depuis la sonnerie | Lien « Voir ses appels » sur la fiche contact (filtre l'historique) |
| **Changer son mot de passe (agent)** | Équipe → repérer sa ligne → icône clé → `prompt` | Introuvable, saisie en clair | Entrée « Mon compte » près du nom, en bas de la barre latérale ; vraie modale à double saisie |
| **Fermer la hotline en urgence** | Réglages → Forcer fermée → descendre → Enregistrer | Bouton Enregistrer à chercher | Acceptable grâce à la barre collante. Option : appliquer le mode immédiatement, comme les annonces |
| **Préparer l'envoi d'un rapport** | Statistiques → Rapports mensuels → société → Envoyer | Lien vers les destinataires absent | Lien « Modifier les destinataires » vers la fiche société quand la liste est vide |
| **Mobile : consulter un contact pendant un appel** | Impossible | La vue téléphone est forcée pendant tout l'appel | Laisser naviguer ; barre « Appel en cours 02:14 » cliquable en haut |

**Cohérence entre pages** : l'emplacement des sous-onglets varie. Ils sont au-dessus du titre dans Statistiques et Réglages, à droite du titre dans Contacts, et le titre arrive en second dans Équipe. Un gabarit d'en-tête unique (titre à gauche, actions à droite, sous-onglets en dessous) réglerait tous ces cas.

---

## 5. Problèmes identifiés (liste complète)

Gravité : **C** critique · **É** élevée · **M** moyenne · **F** faible.

| # | Page / composant | Problème | Impact | Grav. | Amélioration | Bénéfice |
|---|---|---|---|---|---|---|
| 1 | Mobile – `Workspace` | Aucun bouton de déconnexion (il n'est que dans la barre latérale masquée) ni d'identité affichée | Sur un mobile partagé, impossible de changer d'agent dans le navigateur | **C** | Ajouter « Mon compte / Se déconnecter » (menu ou entrée de la barre d'onglets) | Sécurité, usage partagé |
| 2 | Mobile – `CallHistory` | L'heure des appels est masquée (`.list-row .nowrap { display:none }`) | On ne sait pas quand a eu lieu l'appel à rappeler | **C** | Afficher l'heure dans la sous-ligne en petit | Information clé rétablie |
| 3 | Mobile – `Workspace` | Pendant un appel, la vue téléphone est forcée : impossible de consulter contacts ou historique | L'agent ne peut pas chercher d'information pendant l'appel | **É** | Ne forcer la vue qu'à la sonnerie ; ensuite barre « Appel en cours » pour revenir | Usage réel du mobile en appel |
| 4 | `Workspace` / `CallDetailPanel` | Le tiroir reste ouvert au changement de page et masque le contenu | Boutons cachés, impression de bug | **É** | Remettre `selectedCallId` à `null` au changement de vue | Navigation prévisible |
| 5 | Modales et tiroir | Ni Échap, ni piège à focus, ni retour du focus ; `ContactForm`/`CompanyForm` sans `role="dialog"` | Clavier et lecteurs d'écran perdus ; fermeture uniquement à la souris | **É** | Composant `Modal` partagé : Échap, focus initial et retour, `aria-modal` | Accessibilité, rapidité au clavier |
| 6 | `PhonePanel` – transfert | Transfert immédiat au clic, sans confirmation | Appel perdu sur un clic de travers | **É** | Choisir puis confirmer (« Transférer à Paul ») ; disponibles en tête | Moins d'erreurs coûteuses |
| 7 | `CallHistory`, `Reports`, `LogsViewer` | Lignes cliquables en `<li onClick>` non focalisables | Détail d'appel ou rapport inaccessibles au clavier | **É** | Rendre la zone principale de la ligne en `<button>` ou lui donner `tabIndex` + Entrée | Accessibilité clavier |
| 8 | Thème sombre | Texte blanc sur `--accent` #3fb5ad (≈ 2,5:1), `--success` #2fae78 (≈ 2,8:1), `--pause` #e0a040 (≈ 2,3:1), badge `--danger` (≈ 3,4:1) | Boutons principaux, statut « Disponible » et badges peu lisibles | **É** | Texte foncé (`--text` du thème clair) sur ces fonds en sombre, ou couleurs pleines assombries | Conformité AA (4,5:1) |
| 9 | Partout | 14 `alert`/`confirm`/`prompt` natifs | Style hors charte, bloquant, mots de passe en clair | **É** | Remplacer par une modale de confirmation et une notification partagées | Cohérence, sécurité perçue |
| 10 | `Team` | Mot de passe (agent et réactivation) via `prompt()` | Saisie visible, pas de double saisie | **É** | Modale avec champ masqué, confirmation et règle affichée | Sécurité, moins d'erreurs |
| 11 | `CallHistory`, `Contacts`, `Companies`, `Settings`, `CallDetailPanel` (vocal, notes) | Pas d'état d'erreur (promesses sans `catch` ou `catch` vide) ; pas d'état de chargement pour les listes | Écran figé ou périmé sans explication | **É** | Petit motif commun : chargement, puis erreur avec « Réessayer » | Confiance, moins de support |
| 12 | Barre du haut | « Connexion à la ligne… » en rouge pendant un démarrage normal ; 3 puces rouges pour une même panne | Fausse alerte quotidienne, puis alerte confuse | **M** | Neutre (gris) pendant les 10 premières secondes ; une seule puce avec la cause principale | Signal d'alerte crédible |
| 13 | `Contacts` | Suppression sans mise à jour locale | Contact supprimé encore visible si le temps réel est coupé | **M** | Recharger ou retirer localement après succès | Retour immédiat |
| 14 | `Team` | Mot de passe personnel introuvable pour un agent | Demandes à l'admin | **M** | « Mon compte » sous le nom, en bas de la barre latérale | Autonomie |
| 15 | `CallHistory` | 7 filtres qui se recoupent ; compteurs non cliquables ; badge qui n'applique pas le filtre | Hésitation, clics superflus | **M** | Regrouper : Tous · À rappeler · Mes rappels · Messages vocaux, plus un menu « Sens » (entrants/sortants) ; compteurs et badge cliquables | Moins de charge cognitive |
| 16 | `PhonePanel` en ligne | Raccrocher placé avant motif et note | Risque de raccrocher en cherchant la note ; défilement | **M** | Ordre : commandes → motif → note → Raccrocher | Ergonomie |
| 17 | En-têtes de page | Titre et sous-onglets à des positions différentes selon la page | Repères instables | **M** | Gabarit unique : titre + actions sur une ligne, sous-onglets dessous | Cohérence |
| 18 | Styles des pilules (`.tabs`) | Même style pour navigation secondaire, filtres, période et bouton radio | On ne distingue pas « changer de page » de « filtrer » | **M** | Onglets soulignés pour la navigation, pilules pour les filtres | Hiérarchie lisible |
| 19 | `Settings` | Page longue sans repères ; enregistrement différé et immédiat mélangés ; perte silencieuse des modifications | Réglage oublié non enregistré | **M** | Sommaire d'ancres en tête ; annonces dans une carte séparée sous un titre « Enregistré immédiatement » ; avertissement en quittant | Moins d'erreurs |
| 20 | `Settings` (non admin) | ≈ 40 champs grisés | Bruit, rien à faire | **M** | Résumé en lecture seule | Lisibilité |
| 21 | `Supervision` / `TeamStrip` | « 1 disponibles » contre « 0 disponible » au même instant | Chiffres contradictoires | **M** | Même règle de comptage (préciser « dont vous ») et `plural()` | Fiabilité perçue |
| 22 | `format.ts` | « 38 min 00 » (minutes ou secondes ?) | Lecture ambiguë des KPI | **M** | « 38 min » à partir de 10 min, « 3 min 05 s » en dessous | Lecture immédiate |
| 23 | `CallDetailPanel` | 4 boutons de même poids ; « Résultat » et « Décroché par » redondants | Hiérarchie floue | **F** | « Rappeler » en principal, autres en secondaire ou lien ; fusionner les faits | Lisibilité |
| 24 | `CallHistory` | « Je m'en occupe » proposé pour un numéro masqué | Action sans suite | **F** | Masquer l'action si `!c.number` (côté client et serveur) | Moins de bruit |
| 25 | `CallHistory` | Vide générique « Aucun appel. » | Pas de contexte | **F** | Message selon filtre et recherche | Compréhension |
| 26 | `Companies` | « + » sans libellé pour « Ajouter une filiale » ; « Importer (Excel) » accepte du CSV | Fonction peu découvrable, attente déçue | **F** | Libellé visible ou menu « … » ; « Importer (CSV) » | Découvrabilité |
| 27 | `ContactForm` | Numéros « un par ligne » en zone de texte ; « Annuler » + « Fermer » après enregistrement | Saisie peu guidée, faux retour arrière | **F** | Champs numéro répétables (+ Ajouter un numéro) ; après enregistrement, un seul « Fermer » | Formulaire plus clair |
| 28 | `ContactForm` | Impossible de créer une société depuis le formulaire | Détour de 5 étapes | **F** | Option « + Nouvelle société… » dans la liste | Moins de détours |
| 29 | `Team` | Corbeille pour « Désactiver » ; formulaire d'ajout sans Annuler ni focus | Peur d'une suppression ; formulaire peu clair | **F** | Icône « utilisateur barré » + libellé ; bouton Annuler, focus sur le 1er champ | Clarté |
| 30 | `Team` | Titre « Équipe » sous le bloc supervision | Repère perdu | **F** | Titre en haut, supervision dessous | Cohérence |
| 31 | `Reports` | Lignes sans chevron ; raison de désactivation seulement en infobulle ; « Mois affiché » en doublon | Découvrabilité | **F** | Chevron ; texte d'aide sous le bouton ; retirer le doublon | Clarté |
| 32 | Mobile – `PhonePanel` | `<kbd>F9/F8</kbd>` et « Raccourcis clavier » affichés sur tactile | Bruit | **F** | Masquer sous 900 px ou sur écran tactile (`@media (hover: none)`) | Sobriété |
| 33 | Mobile – barre d'onglets | 6 entrées en 0,72 rem, pas de badge « à rappeler » | Lisibilité, alerte manquante | **F** | Ajouter le badge ; envisager « Réglages » dans « Mon compte » pour revenir à 5 entrées | Lisibilité |
| 34 | `Dashboard` | Indicateurs en 4 + 2 ; infobulles des graphiques au survol uniquement | Mise en page bancale, rien au toucher | **F** | Grille de 3 colonnes (ou 6 sur grand écran) ; afficher l'infobulle au toucher ou au focus | Finition |
| 35 | Barre latérale | Liens de téléchargement permanents ; bouton clavier en doublon | Bruit visuel | **F** | Déplacer les liens dans « Mon compte » ; un seul accès aux raccourcis | Sobriété |
| 36 | CSS | Couleur `#b26a00` codée en dur à 5 endroits (priorité) au lieu de `--warn` ; styles inline (`style={{ width: 'auto' }}`…) ; `.status-chips` défini deux fois | Thème sombre incohérent pour « prioritaire », dette | **F** | Variable `--prio` avec variante sombre ; classes utilitaires | Cohérence (règle DRY du projet) |
| 37 | Petites cibles | `.chips .icon-btn` 26 px, `.link` sans marge, `small-btn` | Difficile au doigt | **F** | 32 px min. sur bureau, 44 px sous 900 px | Confort tactile |
| 38 | `Workspace` | `document.title` fixe | Onglets du navigateur indistincts | **F** | « Appels – OpenHotline », et « (2) » pour les rappels en attente | Repérage |

---

## 6. Plan d'amélioration priorisé

### P0 – Critique
1. **Déconnexion et identité sur mobile** (#1).
2. **Heure des appels visible sur mobile** (#2).

### P1 – Important
3. Tiroir fermé au changement de page (#4).
4. Composant `Modal` partagé : Échap, focus, `aria-modal` (#5), qui sert aussi à remplacer les dialogues natifs (#9, #10).
5. Transfert avec confirmation (#6).
6. Navigation mobile pendant un appel (#3).
7. Lignes cliquables accessibles au clavier (#7).
8. Contrastes du thème sombre (#8).
9. États de chargement et d'erreur homogènes (#11).
10. Barre d'état : une seule alerte, pas de rouge au démarrage (#12).

### P2 – Confort
11. Filtres d'historique regroupés, compteurs et badge cliquables (#15).
12. Ordre des éléments pendant l'appel (#16).
13. Gabarit d'en-tête commun et distinction onglets/filtres (#17, #18, #30).
14. « Mon compte » (mot de passe personnel, téléchargements) (#14, #35).
15. Réglages : sommaire, séparation de l'enregistrement immédiat, avertissement avant de quitter, lecture seule pour les agents (#19, #20).
16. Comptages cohérents et formats de durée (#21, #22).
17. Mise à jour locale après suppression (#13).

### P3 – Facultatif
18. #23 à #29, #31 à #34, #36 à #38.

## 7. Quick wins (moins d'une heure chacun, sans risque)

| Correctif | Fichier | Effort |
|---|---|---|
| `setSelectedCallId(null)` au changement de vue | `Workspace.tsx` | 1 ligne |
| Échap ferme le tiroir et les modales (écouteur commun) | `Workspace.tsx` + modales | ~20 lignes |
| Ne plus masquer l'heure sur mobile (retirer `.list-row .nowrap { display:none }`, l'afficher dans `.sub`) | `styles.css`, `CallHistory.tsx` | 5 lignes |
| Bouton « Se déconnecter » dans la barre du haut sous 900 px | `Workspace.tsx`, `styles.css` | ~10 lignes |
| Puce « Connexion à la ligne… » neutre, pas rouge | `Workspace.tsx` | 1 ligne |
| Accord « disponible(s) » via `plural()` | `Supervision.tsx` | 1 ligne |
| Masquer « Je m'en occupe » si numéro masqué | `CallHistory.tsx` | 1 condition |
| `formatDuration` : « 38 min » au-delà de 10 min | `format.ts` (+ test) | 3 lignes |
| Badge « à rappeler » sur la barre d'onglets mobile | `Workspace.tsx` | 1 ligne |
| Masquer `<kbd>` et « Raccourcis clavier » sur tactile | `styles.css` | 1 règle |
| « Importer (CSV) » au lieu de « (Excel) » | `Contacts.tsx`, `Companies.tsx` | 2 lignes |
| Retirer « Mois affiché » (doublon) | `Reports.tsx` | 1 ligne |
| Après enregistrement avec conflit, retirer « Annuler » | `ContactForm.tsx` | 1 condition |
| Message de chargement du vocal remplacé par une erreur en cas d'échec | `CallDetailPanel.tsx` | 3 lignes |
| Variable `--prio` à la place des `#b26a00` en dur | `styles.css` | 6 lignes |

## 8. Recommandations générales

**Refonte partielle, ciblée :**
- **Trois composants partagés** pour factoriser les comportements aujourd'hui recopiés (conforme à la règle DRY du projet) : `Modal` (fond, en-tête, Échap, focus, utilisée par les 5 modales actuelles), `ConfirmDialog` / notification (remplace `alert`/`confirm`/`prompt`), `PageHeader` (titre, actions, sous-onglets). Le motif « onglets en pilules » est déjà recopié 7 fois dans `Workspace`, `CallHistory`, `Dashboard`, `LogsViewer`… : un composant `Tabs` le centraliserait.
- **Un petit hook de chargement** (`useLoad` : données, chargement, erreur, recharger) pour les listes, afin que chaque écran gère les trois états de la même façon.

**Structurel, à moyen terme :**
- **Mobile** : définir clairement le parcours « en appel » (barre d'appel persistante, navigation libre) et un menu « Mon compte ». C'est la plateforme la moins aboutie alors qu'elle sert d'appli Android.
- **Fiche contact** consultable (et pas seulement modifiable), avec l'historique de ses appels : c'est le chaînon manquant entre Contacts et Appels.
- **Thème** : vérifier systématiquement les paires texte/fond des deux thèmes (un script de contraste dans les tests serait suffisant).

**À conserver tel quel** : la colonne téléphone permanente, la fiche à la sonnerie, les raccourcis F8/F9, l'enregistrement automatique de la note, les aides contextuelles des Réglages, l'import avec simulation, la supervision plein écran, la sobriété générale (pas d'effets inutiles). Ces choix font la qualité de l'application et ne doivent pas être alourdis.
