# OpenHotline : machines à états, invariants et bugs associés

## 1. Introduction

**Périmètre.** Toutes les machines à états d'OpenHotline, explicites (colonne CHECK, enum, variable d'état nommée) ou implicites (combinaison de booléens, de `Map` en mémoire, de drapeaux) : `server/` (API, suivi d'appels, AMI, temps réel), `asterisk/config/` (dialplan), `client/` (React + SIP.js), `mobile/android/` (Java) et `desktop/` (Tauri/Rust).

**Méthode.** Lecture du code uniquement (aucune exécution), plus lecture du source de `sip.js` 0.21 pour le client. Quatre audits parallèles (serveur/appels, agents/auth/réglages/synchro, client, natif) ont été fusionnés ; les doublons entre rapports (présence/occupé, appels fantômes, agent désactivé, WebSocket) sont regroupés sous un seul ID de bug. Le code évoluant en parallèle, les références sont données par fichier + symbole, pas par numéro de ligne.

**Légende de confiance.**

| Niveau | Sens |
|---|---|
| **Confirmé** | Séquence atteignable démontrée par lecture du code (le nôtre et, si besoin, celui de sip.js). |
| **Probable** | Mécanisme présent dans le code, fréquence ou déclencheur dépendant d'Asterisk, du réseau ou d'un timing non vérifié. |
| **Spéculatif** | Dépend d'un comportement de bibliothèque/OS non vérifié ; listé en section 6 sans ID de bug. |

**Sévérités.** P0 critique/sécurité ; P1 perte de service ; P2 données/UX ; P3 mineur.

Chemins : `server/src/` abrégé `S/`, `client/src/` abrégé `C/`, `mobile/android/app/src/main/java/io/github/quentinpn/openhotline/` abrégé `A/`.

---

## 2. Vue d'ensemble

### 2.1 Table des machines à états

| Code | Machine | Nature | Encodage / emplacement | Couche |
|---|---|---|---|---|
| M-CALL | Ligne `calls` en base | Explicite | `calls.status` CHECK {ringing, answered, missed, failed} + `answered_at`, `ended_at`, `after_hours`, `voicemail_sec`, `callback_at`, `assigned_to`, `last_agent_id` (détenteur final, B37) (`S/db/schema.sql`) | Serveur/DB |
| M-LIVE | Appel suivi en mémoire | Implicite | `CallTracker.live: Map<linkedid, LiveCall>` avec `answered`, `inMessage`, `agentId` = détenteur courant (`S/callTracker.ts`) | Serveur |
| M-AMI | Connexion AMI | Explicite | `connected` + socket (`S/ami.ts`) | Serveur |
| M-LINE | Surveillance ligne SIP | Explicite | `state.ok` {null,true,false}, `alerted`, `alertTimer` (`S/lineMonitor.ts`) | Serveur |
| M-PRES | Présence agent (en ligne / pause / après-appel / occupé) | Implicite (3 variables + dérivé) | `sockets`, `presence` (persistée : `agents.presence`), `wrap`/`wrapTimers`, heartbeat (`S/realtime.ts`) + `CallTracker.busyAgents` | Serveur (+ affichage `C/components/Team.tsx`) |
| M-ACC | Compte agent | Explicite | `agents.active`, `is_admin`, `token_version` (`S/routes/agents.ts`) | Serveur/DB |
| M-TOK | Session, jetons, anti-bruteforce | Implicite | JWT 12 h / jeton appareil 30 j portant `tv` (`agents.token_version`), `Map` de throttle (`S/index.ts`, `S/routes/auth.ts`, `S/config.ts`) | Serveur |
| M-SET | Réglages « hotline » + messages d'accueil | Explicite | ligne JSONB `settings`, fichiers `closed/unavailable/queue.wav` (`S/settings.ts`, `S/routes/settings.ts`) | Serveur |
| M-SYNC | Synchro agents vers PJSIP | Implicite | BD -> `pjsip_agents.conf` (écriture atomique, synchro sérialisée) -> mémoire Asterisk (`S/asteriskSync.ts`) | Serveur/Asterisk |
| M-RET | Purge de rétention | Explicite | `retentionEnabled`, `lastPurge` mémoire posé après succès (`S/retention.ts`, planificateur `S/index.ts`) | Serveur |
| M-IMP | Import de contacts | Explicite | BEGIN / SAVEPOINT par ligne / COMMIT-ROLLBACK, contrôle de hiérarchie partagé (`S/routes/import.ts`, `S/companyTree.ts`) | Serveur |
| M-REP | Rapports mensuels | Explicite | table `report_sends` PK (company_id, month), réservée avant l'envoi, drapeau de ré-entrance (`S/reports.ts`) | Serveur |
| M-DIAL | Routage d'appel | Explicite (dialplan) | `[hotline]` et `[claim]` (`asterisk/config/extensions.conf`) | Asterisk |
| C-SIP | UserAgent / enregistrement SIP | Implicite | `ua`, `registerer`, `state.registered`, `stopped` (`C/lib/softphone.ts`) | Client |
| C-SESS | Session d'appel côté client | Implicite | `session`, `state.call.state` {incoming, calling, active} ou `null` (`C/lib/softphone.ts`, `C/components/PhonePanel.tsx`) | Client |
| C-RING | Sonnerie web | Implicite | `timer`, `ctx` (`C/lib/ringtone.ts`) | Client |
| C-WS | WebSocket temps réel | Implicite | `ws`, `closed`, `retry`, `online` (`C/lib/realtime.ts`, effet de `C/components/Workspace.tsx`) | Client |
| C-AUTH | Session client | Explicite | `session` module + localStorage (`C/lib/api.ts`, `C/App.tsx`) | Client |
| C-NAT | Pont natif (jeton, claim) | Implicite | `C/lib/native.ts`, `takeClaim()` | Client/natif |
| A-CFG | Configuration URL serveur Android | Explicite | `Prefs.server` (`A/Prefs.java`, `A/WebBridge.java`) | Android |
| A-SVC | Service de premier plan | Explicite | `socket`, `connected`, `stopped`, `retryDelay` (`A/CallService.java`) | Android |
| A-NOTIF | Sonnerie/notification d'appel | Implicite | `ringingLinkedId`, `pendingLinkedId`, `scheduledLinkedId`, `IncomingCallActivity.current`, `MainActivity.inForeground` (`A/CallNotifications.java`) | Android |
| A-WV | WebView | Implicite | `loadApp` setup/serveur (`A/MainActivity.java`) | Android |
| D-DESK | Config, fenêtre, tray, autostart | Explicite | `Config.server`, `global_shortcuts` (`desktop/src-tauri/src/lib.rs`) | Desktop |

### 2.2 Interactions : le cycle d'un appel

```mermaid
flowchart LR
  TRUNK[Trunk SIP] --> DP["Dialplan Asterisk<br/>M-DIAL"]
  DP -- "CURL /internal/route, /ring-targets, /message" --> API["Routes internal<br/>(S/routes/internal.ts)"]
  API -- "cibles = en ligne, disponible, non occupé" --> PRES["M-PRES"]
  DP -- "événements AMI: Newchannel, DialBegin, DialEnd, Hangup" --> AMI["M-AMI"]
  AMI --> CT["CallTracker<br/>M-LIVE"]
  CT --> DB[("calls<br/>M-CALL")]
  CT -- "broadcast 'call'" --> RT["WebSocket serveur<br/>realtime.ts"]
  RT --> CWS["C-WS"]
  DP -- "INVITE SIP (PJSIP, M-SYNC)" --> SIP["C-SIP / C-SESS"]
  SIP --> RING["C-RING"]
  CWS -- "tout 'call' ringing" --> AN["A-SVC (WS natif)"]
  AN --> NOTIF["A-NOTIF<br/>notification + plein écran"]
  NOTIF -- "Décrocher: pendingClaim" --> CNAT["C-NAT"]
  CNAT -- "POST /calls/claim" --> CT
  CT -- "AMI Redirect vers [claim]" --> DP
  CT -- "Hangup: setWrapUp" --> PRES
```

Couplages clés : `M-LIVE` pilote la disponibilité (`busyAgents`, `waiting()`), donc le routage (`M-DIAL` via `/internal/ring-targets`) ; `M-AMI` prévient `M-LIVE` à chaque (re)connexion (`connected` -> `reconcile()` pour les appels suivis, puis `CoreShowChannels` pour reprendre ceux d'avant un redémarrage de l'API ; correctifs de B05 et B10) mais pas à la coupure, et les événements AMI sont traités en file (`enqueue`) ; `M-PRES` dépend de `C-WS` (en ligne = WebSocket ouvert, pas SIP enregistré) ; `A-NOTIF` n'a pour source que le flux WebSocket (aucun rejeu après coupure).

---

## 3. Machines à états

### 3.1 M-CALL : ligne `calls` en base

**États.** `ringing`, `answered`, `missed`, `failed` (`calls.status`, CHECK). Champs orthogonaux : `answered_at`, `ended_at`, `duration_sec`, `after_hours` (aussi `afterHours` Set mémoire si l'appel n'existe pas encore), `voicemail_sec` (`checkVoicemail`, 1,5 s après Hangup, puis nouvelles tentatives à 5 s et 20 s si le fichier est absent ou vide), `callback_at/by`, `assigned_to`, `agent_id` (premier agent qui décroche) et `last_agent_id` (détenteur final après transfert).

**Invariants.**
- INV-CALL-1 : `ended_at IS NULL` <=> appel en cours <=> présent dans `CallTracker.live`.
- INV-CALL-2 : `answered_at != NULL` => `status = answered`.
- INV-CALL-3 : `duration_sec` renseigné ssi `ended_at` ET `answered_at` posés, et > 0 pour un appel répondu. Une seule requête de clôture (`closeRow`) sert la fin d'appel et les appels orphelins d'avant un redémarrage.
- INV-CALL-4 : `callback_at` / `assigned_to` ne sont posés que sur un appel entrant `missed` terminé. Appliqué (B34, décision produit n°2) : la condition unique `FOLLOW_UP_SQL` (`S/followUp.ts`) figure dans le WHERE des UPDATE de `POST /calls/:id/assign` et `/callback` (atomique) ; sinon 409 (`FOLLOW_UP_ERROR`). Catégorie et notes restent acceptées sur tout appel. Un identifiant d'appel non numérique ou inexistant renvoie 404 (`callRoutes`, `getCall`).
- INV-CALL-5 : `callback_at` ne change que sur action explicite (idempotente). Appliqué (issue #4) : `POST /calls/:id/callback` prend `{done}` (défaut `true`) ; `done=true` conserve `callback_at`/`callback_by` déjà posés, `done=false` les efface (`routes/calls.ts`).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| (aucun) | Newchannel trunk `trunk`, Ring, Uniqueid = Linkedid | `ringing` (inbound) | `callTracker.ts` : `handle()` / création d'appel |
| (aucun) | DialBegin `...@trunk` sans `live` | `ringing` (outbound) | `callTracker.ts` : `handle()` |
| `ringing` | `GET /internal/message` (`toMessage`) | `missed` (conditionnel `AND status='ringing'`) | `callTracker.ts` : `toMessage()` |
| `ringing`/autre | DialEnd ANSWER | `answered` (UPDATE **inconditionnel**, mais exécuté dans l'ordre de la file : jamais après le Hangup du même appel) | `callTracker.ts` : `enqueue()` -> `handle()` DialEnd |
| tout | Hangup du canal Uniqueid = Linkedid | `answered` si `answered_at`, sinon `missed` (inbound) / `failed` (outbound) ; `ended_at = now` | `callTracker.ts` : `handle()` Hangup -> `finalize()` |
| tout (suivi en mémoire) | AMI `connected`, puis `Status` du canal répond « No such channel » | idem Hangup (appel fantôme terminé) | `callTracker.ts` : `reconcile()` -> `finalize()` |
| tout (non terminé) | démarrage API | **rien** : `migrate()` ne clôt plus les lignes ouvertes (elles sont réconciliées avec Asterisk à la connexion AMI) | `S/db.ts` : `migrate()` |
| tout (ligne ouverte) | AMI `connected` -> `CoreShowChannels` : canal de l'appelant retrouvé | réintégrée dans `live` (reste ouverte, agent occupé si répondue) | `callTracker.ts` : `restoreChannel()` |
| tout (ligne ouverte) | `CoreShowChannelsComplete` : canal disparu | clôturée comme un Hangup (statut, `ended_at`, `duration_sec` calculée) | `callTracker.ts` : `closeOrphans()` -> `closeRow()` |
| `missed` entrant terminé | rappel / assignation (`FOLLOW_UP_SQL` dans le WHERE) | statut inchangé (champs orthogonaux) ; autre appel : 409 | `S/routes/calls.ts`, `S/followUp.ts` |
| tout | catégorie / notes | statut inchangé (aucune restriction) | `S/routes/calls.ts` |
| `answered` | DialEnd ANSWER d'un second agent, `BlindTransfer` (`Extension`) ou `AttendedTransfer` (`TransferTargetChannel`) réussis | `last_agent_id` = destinataire (résolu en agent) ; `agent_id` inchangé ; une seule ligne par appel ; destinataire externe/inconnu ignoré | `callTracker.ts` : `transferTo()` |

**Transitions/états invalides atteignables.**
- `answered` + `answered_at = now` + `duration_sec = 0` : DialEnd et Hangup réordonnés (B06, **corrigé** : file d'événements).
- Ligne `ringing` sans `ended_at` indéfiniment : événements ignorés pendant l'INSERT, ou perte AMI (B05, B06, **corrigés** : événements en file, `reconcile()` à la reconnexion AMI ; reste possible si l'AMI ne se reconnecte pas, section 7.2).
- `ringing` côté DB alors que l'appel est répondu en mémoire, puis `missed` au Hangup : erreur DB dans DialEnd (B20, **corrigé** : si l'UPDATE échoue, `answered` et `agentId` sont restaurés ; au Hangup, `finalize()` ne retire l'entrée de `live` qu'après la clôture en base, donc un échec laisse l'appel suivi, repris à la reconnexion AMI).
- Appel `answered` à `duration_sec NULL` après redémarrage de l'API (B10, **corrigé** tant que l'AMI se reconnecte ; sans reconnexion AMI les lignes restent ouvertes, section 7.2).
- `agent_id` NULL sur appel répondu si `endpointOf(DestChannel)` est null, transfert invisible (B37, **corrigé** : `COALESCE` conserve l'agent connu ; `last_agent_id` suit le détenteur final via `transferTo()`, décision produit n°4 ; `schema.sql` rattrape les appels décrochés existants).
- `callback_at` effacé par un second POST (B21, **corrigé** : `{done}` idempotent) ; assignation retirée sans `force` et actions de suivi sur tout statut (B34, **corrigé** : la désaffectation suit la règle `force` ; assignation et rappel réservés aux appels entrants manqués terminés, `FOLLOW_UP_SQL`, décision produit n°2).

### 3.2 M-LIVE : appel suivi en mémoire (`CallTracker.live`)

**États** (encodés par `answered` et `inMessage`) : ABSENT (pas dans la map) ; WAITING (inbound, `!answered`, `!inMessage`) ; MESSAGE (`inMessage`) ; ANSWERED (`answered`). Les appels sortants sont `answered=false` jusqu'à DialEnd ANSWER et ne comptent pas dans `waiting()`.

**Invariants.**
- INV-LIVE-1 : toute entrée est supprimée par un Hangup, ou par `reconcile()` après reconnexion AMI (uniquement si Asterisk répond « No such channel » ; une erreur de transport ne termine rien). Un `finalize()` échoué (erreur DB) est mémorisé (`finalizeFailed`) et retenté toutes les 5 min (`retryFinalize()`, via la file) ; ce timer n'appelle pas `reconcile()`, qui reste lié à la reconnexion AMI. Pas de TTL. Après un redémarrage de l'API, `live` est reconstruit par `CoreShowChannels` (`restoreChannel`).
- INV-LIVE-2 : `live` ⊆ appels dont `calls.ended_at IS NULL` (cohérence mémoire/base). Appliqué (B20) : `finalize()` clôt la ligne avant `live.delete` ; DialEnd annule son changement mémoire si l'UPDATE échoue.
- INV-LIVE-3 : `handle()` traite les événements d'un même linkedid dans l'ordre de réception. Garanti (issue #1) : tout événement AMI et tout `reconcile()` passent par la file `enqueue()` (promesse chaînée, une tâche à la fois, tous linkedid confondus) ; une tâche en erreur est journalisée sans bloquer la suivante.
- INV-LIVE-4 : un agent est occupé ssi une entrée `(answered || outbound) && agentId` existe ou `inWrapUp` (`busyAgents`). `agentId` désigne le détenteur courant : après un transfert (B37), occupation et après-appel suivent le destinataire (`transferTo()`). Appliqué (B19) : l'agent est résolu avant de poser `answered`, un appel sortant l'occupe dès la composition, et `finalize()` n'enlève l'entrée qu'après les `await` (pas de trou avant l'après-appel).
- INV-LIVE-5 : au plus un claim (Redirect) effectif par appel. Appliqué (B18) : `claiming` posé avant l'`await` du Redirect (remis à false si Asterisk refuse) ; un second « Décrocher » reçoit `taken`.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| ABSENT | Newchannel / DialBegin (après 2-3 `await` ; les événements suivants attendent dans la file) | WAITING | `callTracker.ts` : `live.set` dans `handle()` |
| WAITING | `/internal/message` | MESSAGE | `callTracker.ts` : `toMessage()` |
| WAITING/MESSAGE | DialEnd ANSWER | ANSWERED (drapeau posé avant l'`await` UPDATE) | `callTracker.ts` : `handle()` DialEnd |
| ANSWERED | DialEnd ANSWER d'un autre agent / `BlindTransfer` / `AttendedTransfer` réussi | reste ANSWERED ; `agentId` = nouveau détenteur, `last_agent_id` écrit en base, diffusion `call` (destinataire inconnu ou `agentId` identique : ignoré) | `callTracker.ts` : `transferTo()` |
| WAITING | `/calls/claim` -> Redirect AMI | `claiming = true` (second claim : `taken`) ; sinon aucun changement | `callTracker.ts` : `claim()` |
| tout | Hangup (canal Uniqueid = Linkedid) | ABSENT (`live.delete` et `yielding.delete` **après** `closeRow`) | `callTracker.ts` : `handle()` Hangup -> `finalize()` |
| tout | AMI `connected` : `Status` du canal -> « No such channel » | ABSENT (`finalize()`) ; autre réponse ou erreur de transport : entrée conservée | `callTracker.ts` : `reconcile()` |
| ABSENT | AMI `connected` : `CoreShowChannel` d'un appel dont la ligne est ouverte | WAITING/ANSWERED (selon `answered_at`) | `callTracker.ts` : `restoreChannel()` |
| tout | **rien d'autre** : ni TTL, ni purge ; sans connexion AMI, pas de resynchro | (aucune) | (absence) |

Hors file : `markAfterHours`, `toMessage` et `claim` s'exécutent encore en dehors de `enqueue()`.

Annexes : `afterHours` (purge 60 s, correct) ; `yielding` (ensemble porté par `CallTracker`, purgé au Hangup, B35 **corrigé**) ; le cache `agentIds` a été supprimé (B36 **corrigé** : une requête par résolution).

**Transitions/états invalides atteignables.**
- Entrée fantôme ANSWERED/WAITING après perte AMI : agent occupé à vie, file bloquée (B05, **corrigé** à la reconnexion AMI ; subsiste sans reconnexion, section 7.2).
- `handle()` concurrents : événements ignorés tant que `live.set` n'a pas eu lieu, fantôme créé après un Hangup déjà passé (B06, **corrigé** : file).
- Mémoire ANSWERED / base `ringing` si l'UPDATE échoue ; mémoire ABSENT / base sans `ended_at` si l'UPDATE du Hangup échoue (B20, **corrigé**).
- Redémarrage API : `live` vide alors que l'appel continue (B10, **corrigé** : `CoreShowChannels` à la connexion AMI ; reste ouvert si l'AMI ne se connecte jamais).
- Double claim : deux Redirect (B18, **corrigé** : `claiming`).
- Agent ni occupé ni en après-appel entre `live.delete` et `setWrapUp` ; agent sortant ringable (B19, **corrigé**).
- Transferts : l'agent d'origine restait occupé et déclenchait son après-appel, le destinataire n'était pas occupé (B37, **corrigé**, décision produit n°4 : `transferTo()`). Limites : `BlindTransfer` marque le destinataire avant qu'il décroche ; le rôle de `TransferTarget*` pour la fusion de bridges est déduit de la documentation Asterisk 20 (noms de champs `Extension`, `TransferTargetChannel` confirmés), à vérifier sur un Asterisk réel ; `restoreChannel` reprend `last_agent_id ?? agent_id`.

### 3.3 M-AMI : connexion AMI

**États.** DISCONNECTED -> CONNECTING (socket ouvert, Login envoyé) -> CONNECTED.

**Invariants.**
- INV-AMI-1 : un seul socket actif ; `pending` vidé à la fermeture.
- INV-AMI-2 : toute action AMI aboutit ou échoue en temps borné. Appliqué (issue #1) : `action()` se résout en `{Response:'Error', Message:'timeout'}` après 10 s (`actionTimeoutMs`) et retire l'entrée de `pending`, pour que la file de `CallTracker` ne reste pas bloquée.
- INV-AMI-3 : après (re)connexion, l'état suivi par les consommateurs est réconcilié avec Asterisk. Appliqué pour `CallTracker` (`reconcile()` puis `CoreShowChannels`, B10, reconnexion uniquement ; les `finalize()` échoués sont en plus retentés toutes les 5 min) et `syncAgentsToAsterisk`.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| DISCONNECTED | `start()` | CONNECTING | `S/ami.ts` : `start()` |
| CONNECTING | Login Success | CONNECTED + émet `connected` (écouté par `CallTracker` : `reconcile()` + `CoreShowChannels`, par `syncAgentsToAsterisk`, par `LineMonitor`) | `ami.ts`, `callTracker.ts` |
| tout | `action()` sans réponse après 10 s | résolue en `Error`/`timeout`, `pending` nettoyé | `ami.ts` : `action()` |
| CONNECTING | Login refusé | destruction -> `close` | `ami.ts` |
| tout | `close` | DISCONNECTED, rejette `pending`, `setTimeout(start, 3000)`, émet `disconnected` **seulement si** CONNECTED | `ami.ts` |

Consommateurs : `syncAgentsToAsterisk` (`S/index.ts`) et `LineMonitor` écoutent `connected`/`disconnected` ; `CallTracker` écoute `event` et `connected`.

**Transitions/états invalides atteignables.** Pas de notification du tracker à la coupure (seulement à la reconnexion : `reconcile()`, B05 **corrigé**) ; timeout d'action (B15, **corrigé**), mais toujours pas de keepalive ; jamais connecté au démarrage : `disconnected` jamais émis (B32, **corrigé** côté `LineMonitor` par un délai de vérification initiale) ; si l'AMI ne se connecte jamais après un redémarrage de l'API, les appels ouverts restent ouverts (section 7.2).

### 3.4 M-LINE : LineMonitor

**États.** `state.ok` ∈ {null (inconnu), true, false} ; `alerted` ; `alertTimer` (180 s).

**Invariants.**
- INV-LINE-1 : `alerted` = vrai ssi un e-mail « coupée » a été envoyé et pas encore compensé par « rétablie ».
- INV-LINE-2 : un e-mail « coupée » n'est jamais envoyé après le rétablissement.
- INV-LINE-3 : `ok = null` ne persiste pas quand l'AMI est injoignable. Appliqué (B32) : sans événement au bout de `INITIAL_CHECK_MS` (30 s, `LINE_INITIAL_CHECK_SEC`), `update(false, « Serveur téléphonique (Asterisk) injoignable »)`.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| null / true | Registry != Registered, OutboundRegistrationDetail(trunk-reg) != Registered, ou AMI `disconnected` | false, timer 180 s -> `notify(false)` | `S/lineMonitor.ts` : `update()` |
| false / null | Registered | true, `clearTimeout`, `notify(true)` si `alerted` | `lineMonitor.ts` : `update()` |
| tout | même `ok`, motif différent | `detail` mis à jour et rediffusé, sans relancer le délai d'alerte | `lineMonitor.ts` : `update()` |
| tout | timer 180 s échu alors que `ok` a changé | `notify(false)` abandonné (pas d'e-mail périmé) ; `notify(true)` remet `alerted` à false même sans destinataire | `lineMonitor.ts` : `notify()` |

**Transitions/états invalides atteignables.** Corrigés (B32) : bandeau « Vérification… » perpétuel si l'AMI ne se connecte jamais, e-mail « coupée » tardif après rétablissement, motif ignoré si `ok` inchangé, `alerted` jamais remis à faux. Reste : tout statut Registry != `Registered` bascule en rouge, y compris transitoire (probable, non traité).

### 3.5 M-PRES : présence agent (fusion serveur + agents + client)

**États.** Trois variables indépendantes, aucune ne stocke la combinaison :
- `sockets: Map<agentId, Set<WebSocket>>` : en ligne ssi ensemble non vide.
- `presence: Map` : `available` (défaut) | `pause`, persistée dans `agents.presence` (`setPresence` écrit en base, `loadPresence()` la recharge au démarrage), oubliée à la désactivation (`disconnectAgent`).
- `wrap: Map` + `wrapTimers` : après-appel (`wrapUpSeconds`) ; l'entrée de timer est supprimée à chaque `setWrapUp` (B52).
- Heartbeat : `startHeartbeat()` (30 s) envoie un ping à toutes les sockets ; celle qui n'a pas répondu (`pong`) depuis le tour précédent est `terminate()` (B12).
- Occupé : dérivé de `CallTracker.busyAgents`.
- Libellé client (`presenceLabel`, `C/components/Team.tsx`) : hors ligne > occupé > après-appel > pause > disponible. Routage serveur : `online && presence === 'available' && !busy` (`S/routes/internal.ts`, `ring-targets`).

**Invariants.**
- INV-PRES-1 : un agent n'est sonné que s'il est joignable (WebSocket vivant ET softphone enregistré), disponible, hors appel et hors après-appel. **Partiel** : « joignable » = WebSocket vivant (heartbeat) ; l'enregistrement SIP n'est pas contrôlé (B12, décision produit).
- INV-PRES-2 : l'état de pause survit à une reconnexion et à un redémarrage. Appliqué (B17) : `agents.presence` + `loadPresence()`.
- INV-PRES-3 : « disponible » a une seule définition (routage, comptage de file `busy-count`, UI).
- INV-PRES-4 : un agent désactivé n'est ni en ligne ni sonné.
- INV-PRES-5 : un agent sans activité réseau cesse d'être « en ligne » en temps borné (heartbeat). Appliqué (B12) : au plus deux périodes de 30 s.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| hors ligne | `/ws` avec JWT valide **et agent actif** (`activeAgent()` ; socket ignorée si fermée pendant la vérification) | en ligne ; `presence := available` seulement si aucune entrée | `S/realtime.ts` : `add()`, `S/index.ts` route `/ws`, `S/routes/auth.ts` : `activeAgent()` |
| en ligne | fermeture du dernier socket | hors ligne (présence et wrap conservés) | `realtime.ts` |
| en ligne | `DELETE /agents/:id` | hors ligne : sockets fermées en 4001, présence et après-appel oubliés, présence rediffusée | `realtime.ts` : `disconnectAgent()`, `routes/agents.ts` |
| tout | `PUT /presence` | présence posée (même hors ligne) et enregistrée en base ; côté client mise à jour optimiste avec retour arrière et message si l'appel échoue (B46) | `S/routes/auth.ts`, `realtime.ts` : `setPresence` ; `C/components/Workspace.tsx` |
| en ligne | socket sans `pong` pendant un tour de heartbeat | `terminate()` -> fermeture -> hors ligne | `realtime.ts` : `heartbeat()` |
| tout | DialEnd ANSWER | occupé | `callTracker.ts` : `handle()` |
| occupé | Hangup (canal propriétaire) | après-appel posé avant le retrait de l'entrée `live` (plus de trou) | `callTracker.ts` : `finalize()` -> `setWrapUp` |
| après-appel | timer / `POST /presence/ready` | prêt (wrap supprimé) | `realtime.ts` : `setWrapUp`, `auth.ts` |
| tout | redémarrage du processus | hors ligne ; **pause conservée** (rechargée depuis la base) ; appels en cours repris par `CoreShowChannels` | `realtime.ts` : `loadPresence()`, `callTracker.ts` |

**Transitions/états invalides atteignables.** Socket semi-ouverte comptée disponible et sonnée (B12, **corrigé** par le heartbeat) ; pause perdue au redémarrage (B17, **corrigé**) ; fenêtre non occupé/non après-appel après Hangup et agent sortant sonnable (B19, **corrigé**) ; fantômes M-LIVE => occupé à vie (B05, **corrigé** à la reconnexion AMI) ; appel en cours après redémarrage API => agent sonné (B10, **corrigé** si l'AMI se reconnecte) ; « en ligne » = WebSocket, pas SIP enregistré (B12, **partiel** : décision produit) ; agent désactivé encore en ligne (B02, **corrigé**) ; `wrapTimers` (B52, **corrigé**) ; échec d'écriture de présence sans retour UI (B46, **corrigé**). Reste : l'écriture en base de `setPresence` est « au mieux » (erreur journalisée, présence mémoire conservée).

### 3.6 M-ACC : compte agent

**États.** `active` <-> `inactive` (« désactivé ») : la réactivation est faite par un administrateur (décision produit n°3). `is_admin` copié dans le JWT au login, mais relu en base à chaque requête (`app.auth`, `activeAgent()`).

**Invariants.**
- INV-ACC-1 : un agent inactif ne peut ni se connecter, ni utiliser l'API, ni garder un socket, ni être sonné, ni posséder de compte SIP Asterisk. Appliqué (issue #2) pour le login, l'API, le renouvellement de jeton et les sockets.
- INV-ACC-2 : il existe toujours au moins un administrateur actif. Appliqué (B41) : `DELETE /agents/:id` sous `pg_advisory_xact_lock(41)`, l'UPDATE refuse de désactiver le dernier administrateur actif (404).
- INV-ACC-3 : les identifiants sont uniques, y compris inactifs (UNIQUE `username`), et ne sont jamais réutilisés (décision produit n°3, B41) : l'identifiant est aussi le numéro interne et figure dans l'historique. `POST /agents` sur un identifiant désactivé renvoie un 409 dédié (« réactivez-le depuis l'équipe »).
- INV-ACC-4 : un changement de mot de passe coupe les accès existants. Appliqué (B03) : `token_version + 1` ; les jetons émis avant la migration (sans `tv`, lu comme 0) restent valides jusqu'à leur expiration tant que le mot de passe n'a pas été changé.
- INV-ACC-6 : la réactivation exige un administrateur et un nouveau mot de passe valide (`validPassword`, règle partagée création/changement/réactivation) ; elle invalide les anciennes sessions (`token_version + 1`). `GET /agents?all=1` n'inclut les désactivés que pour un administrateur.
- INV-ACC-5 : un identifiant d'agent doit être un entier positif (`parseId` de `server/src/ids.ts`, partagé avec `routes/calls.ts` : 400 sinon, test `ids.test.ts`) ; un agent inexistant ou déjà inactif renvoie 404 (B41).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| (aucun) | premier démarrage, `count(*) = 0` | `active` admin | `S/index.ts` |
| (aucun) | `POST /agents` (admin) | `active` + synchro Asterisk | `S/routes/agents.ts` |
| `active` | `DELETE /agents/:id` (admin, id != soi) | `inactive` + `realtime.disconnectAgent()` (sockets fermées en 4001) + synchro | `agents.ts` |
| `inactive` | `POST /agents/:id/reactivate` (admin, `{password}`) | `active`, nouveau hash, `token_version + 1`, synchro Asterisk (`syncError` si échec) ; 409 si déjà actif, 404 si inconnu, 400 si mot de passe court | `agents.ts` ; `C/components/Team.tsx` (section « Désactivés », `reactivate`) |
| `active` | `PUT /agents/:id/password` | même état, nouveau hash, `token_version + 1` (anciens jetons refusés par `activeAgent`) ; 404 si inconnu/inactif | `agents.ts` |
| `active` | `POST` / `DELETE /agents` : synchro Asterisk en échec | l'écriture en base est conservée ; réponse avec `syncError: true` au lieu de 500 (et 409 au réessai) | `agents.ts` : `trySync()` |

**Transitions/états invalides atteignables.** Inactif avec accès API/WS complet et renouvelable (B01, B02, **corrigés**) ; mot de passe changé, jetons actifs (B03, **corrigé**) ; zéro admin actif par deux désactivations parallèles et id inexistant/non numérique (B41, **corrigé**) ; injection de configuration par `display_name` (B40, **corrigé**). Compte inactif terminal (B41, **corrigé** : réactivation par un administrateur, `GET /agents?all=1`, section « Désactivés » de `Team.tsx`). Conservé volontairement (décision produit n°3) : l'identifiant d'un agent désactivé n'est jamais réutilisé, et l'amorçage (`S/index.ts`) compte les agents inactifs (`count(*)`) : l'administrateur par défaut n'est créé que si la table est vide, pour ne pas recréer un administrateur au mot de passe par défaut. Un administrateur désactivé se réactive depuis l'équipe.

### 3.7 M-TOK : session, jetons, anti-bruteforce

**États.** Absent -> valide (JWT 12 h) -> expiré ; valide (12 h ou 30 j) -> `POST /auth/device-token` -> valide 30 j, renouvelable sans limite. Le jeton ne suffit plus (issue #2) : `activeAgent()` relit l'agent en base (actif, `is_admin`) à chaque requête authentifiée (`app.auth`, y compris `POST /auth/device-token`) et à l'ouverture d'un `/ws`. Le jeton porte `tv` (= `agents.token_version`) ; `activeAgent(id, tv)` le compare à la base, un changement de mot de passe invalide donc les jetons existants (B03) ; un jeton sans `tv` vaut 0 et reste valide tant que la version en base est 0 (jusqu'à expiration). Throttle de login par clé : aucun -> comptage -> verrouillé (>= 5 par ip|login, 30 par ip) -> expiré par fenêtre (`Map` locale au processus). La tentative est comptée **avant** `await bcrypt.compare` (`recordFailure`) puis rendue en cas de succès (`releaseAttempt`), pour que des requêtes parallèles ne passent pas toutes le contrôle (B30).

**Invariants.**
- INV-TOK-1 : un jeton n'est accepté que si l'agent existe et est actif. Appliqué (issue #2).
- INV-TOK-2 : un jeton révoqué (désactivation, changement de mot de passe) est refusé immédiatement. Appliqué : désactivation (issue #2) et changement de mot de passe (B03, `tv`).
- INV-TOK-3 : l'expiration est appliquée aux sockets ouvertes. Non appliqué : le jeton n'est vérifié qu'à l'upgrade `/ws` (seule la désactivation ferme les sockets).
- INV-TOK-4 : le renouvellement d'un jeton exige un jeton valide ET un agent actif. Appliqué (issue #2).
- INV-TOK-5 : au plus N tentatives de login échouées par fenêtre, même en parallèle. Appliqué (B30, test `authRoutes.test.ts`) ; restent la remise à zéro au redémarrage (compteurs en mémoire) et l'énumération par timing d'un utilisateur inconnu (`bcrypt` n'est pas exécuté).
- INV-TOK-6 : aucun secret par défaut en production (JWT_SECRET, ADMIN_PASSWORD, INTERNAL_TOKEN). Appliqué (B04, test `config.test.ts`) : `secret()` de `S/config.ts` lève une erreur si `NODE_ENV=production` et valeur par défaut ; `NODE_ENV=production` est déjà posé dans `openhotline-api.service` et le `Dockerfile`. Le jeton interne est comparé en temps constant (`isInternalToken`).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| absent | `POST /auth/login` valide (`AND active`) | JWT 12 h | `S/routes/auth.ts` |
| valide | `POST /auth/device-token` | JWT 30 j reportant `tv` (agent actif et version à jour exigés par `app.auth`) | `auth.ts` |
| valide | `PUT /agents/:id/password` | 401 aux requêtes suivantes (`tv` périmé) ; `/ws` refusé en 4001 à la reconnexion | `S/routes/auth.ts` : `activeAgent()` ; `routes/agents.ts` |
| valide | agent désactivé | 401 à la requête suivante ; `/ws` refusé en 4001 | `S/index.ts` : `app.auth`, `/ws` ; `S/routes/auth.ts` : `activeAgent()` |
| valide | expiration | expiré (non appliqué aux WebSocket ouvertes) | `S/index.ts` : `app.auth` |
| aucun/comptage | tentative de login (comptée avant `await bcrypt.compare`, rendue au succès) | comptage / verrouillé | `auth.ts` : throttle |

**Transitions/états invalides atteignables.** Agent désactivé valide à vie via renouvellement du jeton appareil (B01, **corrigé**) ; socket survivant à la désactivation (B02, **corrigé**) mais pas à l'expiration du JWT (non appliquée) ; jeton survivant au changement de mot de passe (B03, **corrigé**) ; secrets par défaut, comparaison du jeton interne non constante (B04, **corrigé**) ; contournement du verrouillage par requêtes parallèles (B30, **corrigé**) ; reste : remise à zéro au redémarrage, énumération par timing, jetons sans `tv` valides jusqu'à expiration.

### 3.8 M-SET : réglages et messages d'accueil

**États.** Une ligne JSONB `settings['hotline']` (pas de cache : `getSettings()` interroge la BD à chaque appel) ; absente => défauts. Messages d'accueil : fichier absent <-> présent (écriture atomique ffmpeg -> temporaire -> `rename`). Copies de processus : niveau de log (`setLogLevel`) et état client (alimenté par le broadcast `settings`).

**Invariants.**
- INV-SET-1 : un `PUT` partiel ne modifie que les clés fournies. Appliqué (B29, test `settings.test.ts`) : `saveSettings(input)` valide contre les réglages courants (`validateSettings(input, base)`) et fusionne en un seul UPDATE (`settings.value || patch`).
- INV-SET-2 : deux administrateurs concurrents ne s'écrasent pas silencieusement. Appliqué champ par champ (fusion jsonb atomique) ; un même champ modifié par deux formulaires périmés reste « dernier écrivain gagne ».
- INV-SET-3 : toute modification (réglages, accueil) est diffusée aux clients dans l'ordre. Appliqué en contenu (B52 : `broadcastSnapshot()` pour `PUT /settings` et POST/DELETE des annonces) ; l'ordre entre deux PUT concurrents n'est pas garanti (S-02).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| aucune ligne | lecture | défauts (objet partagé par référence) | `S/settings.ts` : `getSettings()` |
| tout | `PUT /settings` (admin) | `saveSettings` (validation sur l'état courant, fusion jsonb) -> `broadcastSnapshot()` -> `setLogLevel` | `S/routes/settings.ts`, `S/settings.ts` |
| absent/présent | POST/DELETE greeting | fichier modifié, `broadcastSnapshot()` (indicateur « greetings » à jour chez les autres clients) | `routes/settings.ts` |

**Transitions/états invalides atteignables.** Clés absentes remises aux défauts par un `PUT` partiel (B29, **corrigé**) ; indicateur « greetings » périmé (B52, **corrigé**). Reste : un même champ modifié depuis deux formulaires périmés (dernier écrivain gagne, pas de verrou optimiste).

### 3.9 M-SYNC : synchro agents -> PJSIP

**États.** BD (vérité) -> fichier `pjsip_agents.conf` -> mémoire Asterisk (`Reload res_pjsip.so` via AMI). Déclencheurs : démarrage (un échec ne bloque plus le démarrage), événement AMI `connected`, `POST /agents`, `DELETE /agents/:id`. Pas déclenché sur changement de mot de passe. `syncAgentsToAsterisk` est sérialisée : une synchro à la fois, les demandes arrivant pendant une synchro se regroupent en une seule relance.

**Invariants.**
- INV-SYNC-1 : le fichier reflète le dernier état de la BD (dernier instantané en dernier). Appliqué (B13, test `asteriskSync.test.ts`) : `current`/`next` dans `asteriskSync.ts`.
- INV-SYNC-2 : écriture atomique (aucune lecture d'un fichier tronqué). Appliqué (B13) : fichier temporaire puis `rename`.
- INV-SYNC-3 : succès de la mutation BD <=> succès rapporté ; une panne de synchro est rattrapée. Appliqué (B15) : une réponse AMI `Response !== 'Success'` lève une erreur ; `POST/DELETE /agents` répondent avec `syncError: true` sans 500 ni 409 au réessai ; rattrapage au prochain `connected`.
- INV-SYNC-4 : le contenu écrit est inerte (pas d'injection depuis `display_name`). Appliqué (B40) : `confSafe` retire guillemets, antislash, `;` et caractères de contrôle.
- INV-SYNC-5 : le démarrage de l'API ne dépend pas de la synchro. Appliqué (B15) : `.catch` journalisé dans `index.ts`.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| tout | appel de `syncAgentsToAsterisk` | file sérialisée : lit BD -> `mkdir` -> `writeFile` temporaire -> `rename` -> reload | `S/asteriskSync.ts` : `syncAgentsToAsterisk()`, `doSync()` |
| fichier écrit | AMI non connecté | pas de reload ; rattrapage au prochain `connected` | `asteriskSync.ts` |
| fichier écrit | `Response !== 'Success'` | journalisé **et** erreur levée (signalée par `syncError`), pas de retry automatique | `asteriskSync.ts`, `routes/agents.ts` : `trySync()` |

**Transitions/états invalides atteignables.** Instantané périmé et fichier tronqué (B13, **corrigé**) ; 500 puis 409 au réessai, reload sans effet, plantage au démarrage (B15, **corrigé**) ; injection de lignes via `display_name` (B40, **corrigé**). Reste : pas de retry automatique d'un reload échoué avant la prochaine reconnexion AMI ou le prochain changement d'agent.

### 3.10 M-RET : purge de rétention

**États.** Désactivée (défaut) / inactive / en cours. Planificateur `reportsTick` toutes les 30 min, purge si > 24 h depuis `lastPurge` (mémoire, posé **après** succès). Étape 1 : sélection des linkedid, suppression des fichiers, puis `voicemail_sec := NULL` pour ceux dont le fichier a disparu. Étape 2 : idem puis `DELETE FROM calls` (cascade notes) pour ceux dont le fichier a disparu (`removeFiles` ne renvoie que les réussites).

**Invariants.**
- INV-RET-1 : `voicemail_sec IS NOT NULL` <=> fichier `<linkedid>.wav` existant. Appliqué (B27 a, b ; test `retention.test.ts`) : fichier supprimé avant la ligne ; `checkVoicemail` retente à 5 s et 20 s.
- INV-RET-2 : aucune donnée personnelle ne survit à la fenêtre de rétention (RGPD). Un échec de `rm` laisse la ligne, retentée au prochain passage.
- INV-RET-3 : une purge en échec est retentée. Appliqué (B27 d) : `lastPurge` posé après succès, nouveau passage 30 min plus tard.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| inactive | `now - lastPurge > 24 h` | en cours | `S/index.ts` : `reportsTick` |
| en cours | `rm` fichiers puis UPDATE/DELETE BD des seuls fichiers effacés | inactive ; `lastPurge` posé si la promesse réussit, sinon retentée au prochain tick | `S/retention.ts`, `index.ts` |

**Transitions/états invalides atteignables.** Fichiers orphelins après échec de `rm`, message vocal invisible si `checkVoicemail` a vu un fichier absent/< 1 s, purge échouée non retentée (B27 a, b, d, **corrigés**). Restent : message vocal finalisé plus de 25 s après le Hangup (hors des tentatives) et absence de confirmation avant suppression irréversible (décision produit).

### 3.11 M-IMP : import de contacts

**États.** parse -> (> 5000 lignes : rejet) -> BEGIN (client dédié) -> par ligne SAVEPOINT ok/annulé -> COMMIT ou ROLLBACK (`dryRun=1`) -> broadcast `contacts` si import réel. Un import réel valide partiellement par conception.

**Invariants.**
- INV-IMP-1 : hiérarchie de sociétés sur 2 niveaux, sans auto-parent ni cycle. Appliqué (B26, test `companyTree.test.ts`) : règle unique `assertValidParent` / `parentError` (`S/companyTree.ts`) utilisée par `routes/companies.ts` et `routes/import.ts`, sous verrou `lockHierarchy` (`pg_advisory_xact_lock`) ; la suppression d'une société vérifie ses filiales sous le même verrou.
- INV-IMP-2 : un numéro peut appartenir à plusieurs contacts (décision produit n°5, B38), et l'identification ne choisit jamais arbitrairement. Appliqué : `/contacts/lookup` renvoie `contacts[]` (`ORDER BY c.name, c.id`) ; `CALL_SELECT` expose `contact_matches` (nombre de contacts), `contact_name` restant le premier contact (`ORDER BY id`) ; libellé partagé `C/lib/callerLabel.ts` (1 contact : son nom ; même société : la société ; sinon « N contacts possibles ») ; l'agent choisit dans `PhonePanel.tsx`.
- INV-IMP-3 : créer ou modifier un contact avec un numéro déjà connu est autorisé mais signalé : `POST`/`PUT /contacts` renvoient `conflicts` (`conflictsOf()`), affiché dans `ContactForm.tsx` sans bloquer. Les doublons ne sont donc plus une anomalie.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| BEGIN | ligne valide | `RELEASE SAVEPOINT` | `S/routes/import.ts` |
| BEGIN | ligne en erreur | `ROLLBACK TO SAVEPOINT`, compteurs restaurés | `import.ts` |
| BEGIN | fin | COMMIT ou ROLLBACK (dry run) | `import.ts` |

**Transitions/états invalides atteignables.** Société auto-parente, cycles/3 niveaux, DELETE avec enfant concurrent (B26, **corrigés**) ; identification d'appelant arbitraire (B38, **corrigé** : plusieurs contacts par numéro assumés, choix explicite, avertissement non bloquant ; résiduel : l'appli Android affiche `contact_name` sans « N contacts possibles », et société/priorité d'un appel viennent du premier contact) ; ré-création de sociétés supprimées par la migration héritée (B39, **corrigé** : `schema.sql` vide `contacts.company` une fois le contact rattaché).

### 3.12 M-REP : rapports mensuels

**États.** Par (société mère, mois) : non envoyé -> envoyé (ligne `report_sends`). Envoi manuel `POST /reports/:id/send` ou automatique `runMonthlyReports` (garde `reportsAuto && smtpConfigured`, pas avant 07:00 le 1er). La ligne est **réservée avant** l'envoi (`INSERT ... ON CONFLICT DO NOTHING RETURNING`) et supprimée si l'envoi échoue (retenté au passage suivant). `runMonthlyReports` est protégé par un drapeau de ré-entrance (`monthlyRunning`).

**Invariants.**
- INV-REP-1 : au plus un e-mail par (société, mois, destinataires). **Partiel** (B28, test `reports.test.ts`) : la réservation évite le renvoi en boucle et le doublon entre deux passages automatiques ; un envoi manuel (upsert) reste indépendant de l'automatique et annule celui du mois même avec d'autres destinataires (décision produit).
- INV-REP-2 : `runMonthlyReports` est non ré-entrant. Appliqué (B28, `monthlyRunning`).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| non envoyé | `INSERT report_sends` (réservation), puis `sendMail` ; échec d'envoi : `DELETE` de la réservation | envoyé / non envoyé (retenté) | `S/reports.ts` : `runMonthlyReports()` |
| non envoyé | `POST /reports/:id/send` | envoyé (upsert, annule l'auto du mois) | `S/routes/reports.ts` |

**Transitions/états invalides atteignables.** Renvoi toutes les 30 min après échec d'INSERT, run > 30 min (B28, **corrigés**) ; `GET /reports?month=garbage` => 400 (B52, **corrigé**, `MONTH` exporté). Restent (B28, décisions produit) : l'activation de `reportsAuto` un jour >= 2 envoie immédiatement le rapport du mois précédent à toutes les sociétés mères ; un envoi manuel annule l'automatique ; un crash entre la réservation et l'envoi laisse un mois « envoyé » sans mail (contrepartie de la réservation préalable).

### 3.13 M-DIAL : routage Asterisk (`[hotline]`, `[claim]`)

**États.** `route` (CURL `/internal/route`) : fermé -> `message` ; ouvert -> `ring` (CURL `ring-targets`) -> `dial` (DialEnd) | `queue` (`busy-count`, boucle 10 s, `QUEUEMAX`) | `unavailable` -> `message` (CURL `/internal/message` -> `toMessage`) -> Answer -> accueil -> Record -> Hangup. `[claim]` : Redirect AMI -> Dial mobile 20 s -> ANSWER sinon `Goto(hotline,s,unavailable)`.

**Invariants.**
- INV-DIAL-1 : l'appel passe devant ceux de rang antérieur (`mustWait`) ; les cibles sont les agents joignables et libres.
- INV-DIAL-2 : un claim réussi connecte un seul mobile.
- INV-DIAL-3 : l'état du dialplan reste cohérent avec M-LIVE (fantômes exclus).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| route | ouvert | ring | `extensions.conf` `[hotline]` |
| ring | cibles vides | queue (ou `unavailable` si `QUEUEMAX=0`) | `extensions.conf` |
| queue/unavailable | fin d'attente | message | `extensions.conf` + `/internal/message` |
| `[claim]` | pas de réponse mobile | `Goto(hotline,s,unavailable)` | `extensions.conf` |

**Transitions/états invalides atteignables.** Cibles vides à cause de fantômes (B05, **corrigé**) ; agent sonné alors que non joignable (B12, **partiel** : heartbeat, mais pas d'état SIP) ; double Redirect (B18, **corrigé**). Comportement voulu, non bug : `QUEUEMAX=0` envoie à la messagerie l'appelant qui laisse passer ; l'échec du claim retourne en messagerie sans re-sonner.

### 3.14 C-SIP : UserAgent / enregistrement SIP

**États.** `ua` (sip.js : Stopped/Started ; transport Disconnected/Connecting/Connected), `registerer` (Initial/Registered/Unregistered/Terminated), `state.registered` (miroir UI), `state.error`, `stopped`.

**Invariants.**
- INV-SIP-1 : `state.registered === (registerer.state === Registered)`.
- INV-SIP-2 : un seul UA par Workspace, et la ligne se rétablit toujours après une coupure (retry avec backoff). Appliqué (issue #3) : `scheduleReconnect()`, un seul timer (`retryTimer`) à la fois, délai 1 s -> 30 s (`createBackoff`, `C/lib/backoff.ts`).
- INV-SIP-3 : après `stop()`, plus de reconnexion.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| (aucun) | `new Softphone` + `start()` | transport Connecting | `C/components/Workspace.tsx`, `C/lib/softphone.ts` : `start()` |
| Connecting | échec de `ua.start()` | erreur UI + `scheduleReconnect()` (backoff) | `softphone.ts` : `start()` |
| Connecting | succès | `onConnect` -> `backoff.reset()` + `register({ requestDelegate: { onAccept } })` ; `onAccept` pose `registered = true` même si le registerer est déjà `Registered` | `softphone.ts` |
| Initial/Unregistered | 200 OK | Registered, `registered = true` | `softphone.ts` (`registerer.stateChange`) |
| Registered | transport coupé | `registered = false` + `scheduleReconnect()` ; si `reconnect()` échoue, nouvelle planification (boucle jusqu'au succès ou `stop()`) | `softphone.ts` : `onDisconnect`, `scheduleReconnect()` |
| Registered | `ua.stop()` | `stopped = true`, `clearTimeout(retryTimer)`, unregister | `softphone.ts` : `stop()` |

sip.js ré-enregistre seul à 99 % de `expires = 300` ; `reconnectionAttempts: 0` par défaut.

**Transitions/états invalides atteignables.** Plus aucune reconnexion après un 1er échec (B07, **corrigé**) ; `registered = false` alors que la ligne est enregistrée après coupure courte (B08, **corrigé** : `onAccept`) ; ancien UA en StrictMode (dev, section 6).

### 3.15 C-SESS : session d'appel (client)

**États.** `session` (Invitation/Inviter/null) et `call.state` ∈ {incoming, calling, active} ; « ended » = `call = null`. Variables : `muted`, `held`, `answeredAt`.

**Invariants.**
- INV-SESS-1 : `session !== null` <=> `call !== null`.
- INV-SESS-2 : `answer()` est idempotent (un seul `accept` par invitation). Appliqué (issue #4) : sans effet sauf si `session.state === Initial` et `call.state === 'incoming'`.
- INV-SESS-3 : `end()` ne touche que la session qu'il termine.
- INV-SESS-4 : toute action d'appel (transfert, attente) ne s'exécute qu'une fois à la fois, avec retour d'erreur fidèle. Appliqué (B43, B45) : `controlBusy` dans `softphone.ts` (relâché à l'issue du transfert : échec ou fin de session) ; transfert vers un collègue par son identifiant tel quel (`toDialable` ne sert qu'aux numéros saisis) ; messages d'erreur centralisés dans `C/lib/sipErrors.ts` (`callErrorMessage`, tests `sipErrors.test.ts`).
- INV-SESS-6 : l'affichage de l'appelant suit `lookup.contacts` (B38) : un contact -> sa fiche ; plusieurs -> libellé `lookupLabel` et boutons de choix (`pickedId`, remis à zéro à chaque appel) ; société et priorité du contact choisi, ou priorité si l'un d'eux est prioritaire (`PhonePanel.tsx`).
- INV-SESS-5 : la note de fin d'appel n'est pas perdue (B31) : `sendNote` conserve le texte et l'erreur, bouton « Réessayer » (`unsent`) ; la fiche `lookup` ignore les réponses d'un appel antérieur (B42) ; `stop()` raccroche l'appel en cours (B44).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| idle | INVITE entrant | incoming (muted/held remis à false) | `softphone.ts` : delegate `onInvite` |
| occupé | INVITE entrant | rejet 486, état inchangé | `softphone.ts` |
| idle | `dial()` | calling | `softphone.ts` : `dial()` |
| incoming | `answer()` -> Established | active (`answeredAt`) ; no-op si la session n'est plus `Initial` (double clic, F9 répété, claim automatique) | `softphone.ts` : `answer()` |
| calling | Established | active | `softphone.ts` |
| active | `toggleMute` | muted inversé (local) | `softphone.ts` |
| active | `toggleHold` -> re-INVITE OK | held inversé | `softphone.ts` |
| active | `transfer` -> REFER, puis NOTIFY sipfrag 2xx (`transferOutcome`) | BYE envoyé (`hangup()`), puis Terminated -> `end()` : l'agent est libre (Asterisk n'envoie pas de BYE après un transfert) | `softphone.ts` : `transfer()` |
| active | `transfer` -> REFER rejeté ou NOTIFY sipfrag >= 300 | reste active avec l'appelant, `controlBusy` relâché, erreur « Transfert impossible » | `softphone.ts` : `transfer()` |
| tout | `hangup()` | BYE/CANCEL/reject ; état changé seulement à Terminated | `softphone.ts` : `hangup()` |
| tout | Terminated | `end()` -> `call = null`, `session = null` | `softphone.ts` |

**Transitions/états invalides atteignables.** Deuxième `answer()` pendant Establishing => « Micro inaccessible » trompeur (B22, **corrigé**) ; erreur d'`invite()` présentée comme micro (B43, **corrigé** : `C/lib/sipErrors.ts`, garde `registered` dans `dial()`) ; transfert/attente sans garde (B45, **corrigé** : `controlBusy`) ; agent resté en ligne après un transfert abouti et transfert vers un identifiant à chiffres (**corrigés** : NOTIFY sipfrag 2xx, identifiant utilisé tel quel) ; note de fin d'appel perdue (B31, **corrigé**) ; fiche `lookup` d'un appel antérieur (B42, **corrigé**) ; déconnexion en appel sans raccrochage (B44, **corrigé**) ; `end()` inconditionnel et session zombie après coupure (section 6).

### 3.16 C-RING : sonnerie web

**États.** `timer` défini (sonne) / indéfini ; `ctx` AudioContext singleton. `startRingtone` fait toujours `stopRingtone()` d'abord (idempotent) ; arrêt par le cleanup de l'effet dépendant de `incoming` ; variante prioritaire 660/880 Hz une fois `lookup.priority` connu.

**Invariants.** INV-RING-1 : sonnerie active <=> `call.state === 'incoming'`. Vérifié sur toutes les sorties (décrochage, annulation, rejet, Terminated, démontage) : **aucun bug trouvé**. Seule dépendance fragile : la sonnerie prioritaire dépend de `lookup` (B42).

### 3.17 C-WS : WebSocket temps réel (client)

**États.** `ws`, `closed`, `retry`, `online`, `backoff` (`createBackoff`).

**Invariants.**
- INV-WS-1 : au plus un `ws` vivant par Workspace (respecté).
- INV-WS-2 : après chaque (re)connexion, l'état client est resynchronisé avec le serveur. Appliqué (issue #3) : `onConnect` = `loadAll` de `Workspace.tsx` (agents, stats, réglages, appels en cours, ligne ; incrémente `contactsVersion`), aussi appelé au montage.
- INV-WS-3 : reconnexion avec backoff ; un code 4001 mène au login ou au renouvellement du jeton, pas à une boucle. Appliqué (issue #3).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| fermé | `open()` | `onopen` -> `online = true`, `backoff.reset()`, `onConnect()` (`loadAll`) | `C/lib/realtime.ts` : `connectRealtime()` |
| ouvert | `onclose` (code != 4001) | `online = false` + `setTimeout(open, backoff.next())` si `!closed` (1 s -> 30 s) | `realtime.ts` |
| ouvert | `onclose` avec code 4001 (jeton invalide/expiré, agent désactivé) | `online = false`, **aucune reconnexion**, `expireSession()` (oubli de la session + rechargement, partagé avec le 401 de `api()`) | `realtime.ts`, `C/lib/api.ts` : `expireSession()` |
| tout | cleanup | `closed = true`, `clearTimeout`, `ws.close()` | `realtime.ts` |

**Transitions/états invalides atteignables.** Aucun rechargement de `/agents`, `/calls/live`, `/line`, `/settings`, `/calls/stats` après reconnexion (B16, **corrigé**) ; boucle 3 s sans backoff avec jeton expiré (B11, **corrigé**).

### 3.18 C-AUTH et C-NAT : session client et pont natif

**États C-AUTH.** `session` (module + localStorage + `useState`) : loggedOut/loggedIn. Login OK -> `setSession`; bouton Déconnexion -> `android.onLogout()` + `onLogout()` ; tout 401 -> `expireSession()`. Aucune vérification d'expiration côté client.

**États C-NAT.** Pas de session native / session native (jeton appareil envoyé via `onSession`) ; claim en attente (`takeClaim()` ou événement `openhotline-claim`) -> `POST /calls/claim` -> INVITE `X-OpenHotline-Claim` -> `answer()` automatique.

**Invariants.** INV-AUTH-1 : toute sortie de session (bouton, 401, expiration) appelle `android.onLogout()` et raccroche proprement. Appliqué (B24, test `api.test.ts`) : le bouton Déconnexion raccroche avant `onLogout` ; `expireSession()` (`C/lib/api.ts`) est différée tant qu'un appel est en cours (`setCallActive`, posé par `Workspace.tsx`), appelle `android.onLogout()`, et ne s'exécute qu'une fois même si plusieurs requêtes échouent. INV-AUTH-2 : jeton natif actif <=> utilisateur connecté.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| loggedIn | bouton Déconnexion | loggedOut + `onLogout` natif | `C/components/Workspace.tsx` |
| loggedIn | 401 ou code 4001 du WebSocket, hors appel | `expireSession()` (une seule fois) : `android.onLogout()`, session oubliée, rechargement | `C/lib/api.ts` : `api()`, `expireSession()` |
| en appel | 401 ou 4001 | expiration différée (`expiryPending`) ; appliquée à la fin de l'appel | `C/lib/api.ts` : `setCallActive()` ; `Workspace.tsx` |
| (montage) | `/auth/device-token` résolu | `onSession` natif (même après un `onLogout` tardif) | `Workspace.tsx` |
| en appel | transition appel -> aucun appel (effet `inCall`/`wasInCall`, pas au démarrage) | `android.onCallEnded?.()` (méthode optionnelle, absente des anciennes appli) | `Workspace.tsx`, `C/lib/native.ts` |

**Transitions/états invalides atteignables.** Appel coupé et service natif toujours actif pour un agent « déconnecté » (B24, **corrigé**). Limite : l'indicateur `callActive` de `api.ts` reste vrai si `Workspace` se démonte en pleine communication (l'expiration différée n'est alors jamais appliquée) ; `onSession` tardif après `onLogout` (section 6).

### 3.19 A-CFG : configuration de l'URL serveur Android

**États.** `Prefs.server` null = UNCONFIGURED (setup.html) ; non null = CONFIGURED. `WebBridge.setServer` (URL non vide, host non vide, schéma `https` sensible à la casse) ; `changeServer` -> UNCONFIGURED, appelé par le bouton « Changer de serveur » de `Login.tsx` (B25). La validation d'URL suit la même règle que le desktop (`normalize_server`) : schéma insensible à la casse, `http` accepté pour `localhost` / `127.0.0.1` seulement, adresse normalisée, commentaires croisés dans `WebBridge.java` et `lib.rs` (B49).

**Invariants.**
- INV-CFG-1 : `server == null` <=> pas de session native (jeton, apiBase) <=> service arrêté.
- INV-CFG-2 : l'utilisateur peut toujours sortir d'un serveur mal saisi.
- INV-CFG-3 : une seule règle de validation d'URL pour Android et Desktop.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| UNCONFIGURED | `setServer` valide | CONFIGURED + `loadApp` | `A/WebBridge.java` : `setServer` |
| CONFIGURED | `changeServer` (bouton de `Login.tsx`) | `onLogout()` (session et service arrêtés) puis UNCONFIGURED | `WebBridge.java` : `changeServer` ; `C/components/Login.tsx` |
| CONFIGURED | `onLogout` | session effacée, service arrêté | `WebBridge.java` : `onLogout` |

**Transitions/états invalides atteignables.** UNCONFIGURED + service CONNECTED et impossibilité de quitter un serveur erroné (B25, **corrigé**) ; règles Android/Desktop divergentes (B49, **corrigé**). Pas de `onReceivedError` : une page qui ne charge pas du tout reste vide, le bouton n'étant offert que sur l'écran de connexion.

### 3.20 A-SVC : service de premier plan (CallService)

**États.** ABSENT -> CREATED (`onCreate` -> `startForeground`) -> CONNECTING -> CONNECTED -> DISCONNECTED (backoff 2 s..60 s) -> EXPIRED (4001/401) ; `stop()`/`onDestroy` (`stopped = true`). Variables : `socket`, `connected`, `stopped`, `retryDelay`, `myStatus`, `pendingLinkedId`.

**Invariants.**
- INV-SVC-1 : une seule `startForeground` par instance (respecté).
- INV-SVC-2 : après `onDestroy`, plus aucune notification ni callback actif. Appliqué (issue #5).
- INV-SVC-3 : `socket` ne désigne que le socket courant (callbacks périmés ignorés). Appliqué (issue #5) y compris à l'arrêt.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| ABSENT | `start()` (onSession/BootReceiver) si jeton | CREATED | `A/CallService.java` |
| CREATED | `onStartCommand`, jeton null | `stopSelf`, `START_NOT_STICKY` | `CallService.java` |
| CREATED | `onStartCommand`, jeton ok | CONNECTING (`reconnectNow`), `START_STICKY` | `CallService.java` |
| CONNECTING | WS `onOpen` | CONNECTED | `CallService.java` |
| tout | `onClosed`/`onFailure` du socket courant | DISCONNECTED + backoff | `CallService.java` : `onDisconnected` |
| DISCONNECTED | code 4001/401 | EXPIRED (relance par `onAvailable` réseau ou nouvelle `onSession`) | `CallService.java` |
| tout | `stop()`/`stopSelf` | `onDestroy` : `stopped = true`, `socket = null` **avant** `close()` (callbacks de l'ancienne connexion ignorés) | `CallService.java` : `onDestroy` |

**Transitions/états invalides atteignables.** `onClosed` après `onDestroy` => `setStatusText("Reconnexion au serveur…")` => notification permanente fantôme avec l'ID du service (B09, **corrigé**).

### 3.21 A-NOTIF : sonnerie et notification d'appel (slot unique)

**États.** IDLE -> PENDING (délai 800 ms) -> SHOWN (`showIncoming` : notification + full-screen intent, `ringingLinkedId`) -> IDLE (`cancelIncoming`). `IncomingCallActivity` : INACTIVE -> VISIBLE -> `finish`. Notification ID_CALL unique, timeout 90 s (`setTimeoutAfter`).

**Invariants.**
- INV-NOTIF-1 : `ringingLinkedId` = l'appel réellement affiché.
- INV-NOTIF-2 : l'activité affichée correspond à `ringingLinkedId` et disparaît avec la notification. Appliqué (B23) : un minuteur `RING_TIMEOUT_MS` (le même que `setTimeoutAfter`) appelle `cancelIncoming`, qui ferme l'activité.
- INV-NOTIF-3 : un appel donné n'est affiché/sonné qu'une fois (dédup par linkedid). Appliqué (B47) : un linkedid déjà programmé, affiché ou refusé n'est pas reprogrammé.
- INV-NOTIF-5 : une seule sonnerie à la fois par téléphone (décision produit n°1, B33). Appliqué : `CallService.shouldRing(current, incoming)` avec `current = ringingLinkedId` ou, avant l'affichage, `scheduledLinkedId` (délai 800 ms) ; un autre appel pendant la sonnerie est ignoré (la file serveur le route vers un collègue libre), comme le softphone web qui répond 486.
- INV-NOTIF-4 : écran de verrouillage : `showWhenLocked`/`turnScreenOn` limités à l'appel. Appliqué (issue #5) : posés au claim, remis à false à la fin de l'appel.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| IDLE | `call` ringing inbound, non after_hours, appli hors premier plan, `myStatus = available`, aucune autre sonnerie (`shouldRing`) | PENDING (`scheduledLinkedId` posé) |
| PENDING/SHOWN | `call` ringing d'un autre linkedid | inchangé : appel ignoré et journalisé | `A/CallService.java` : `shouldRing()` | `A/CallService.java` : traitement des messages `call` |
| PENDING | `call` non ringing, même linkedid | IDLE (`pendingLinkedId` et `scheduledLinkedId` libérés) | `CallService.java` |
| PENDING | timer 800 ms | SHOWN | `A/CallNotifications.java` : `showIncoming()` |
| SHOWN | `call` non ringing, id = `ringingLinkedId` | IDLE (`cancelIncoming`) | `CallService.java` |
| SHOWN | Décrocher (notif ou activité) | `cancelIncoming`, `pendingClaim = id`, `showOverLockScreen(true)` | `A/MainActivity.java` : `handleIntent`, `showOverLockScreen()` |
| (appel décroché) | fin d'appel côté client (`onCallEnded`) | `showOverLockScreen(false)` (`setShowWhenLocked`/`setTurnScreenOn` à false) | `A/WebBridge.java` : `onCallEnded()` -> `MainActivity.showOverLockScreen()` |
| VISIBLE | nouvel intent (second appel, `singleInstance`) | écran reconstruit pour le nouvel appel (appelant, détail, linkedid revendiqué) | `A/IncomingCallActivity.java` : `onNewIntent()` -> `bind()` |
| SHOWN | Refuser | `cancelIncoming` seulement si le linkedid de l'extra est celui affiché (notification déjà remplacée : appel courant préservé, B33) | `A/DeclineReceiver.java`, `A/IncomingCallActivity.java` |
| SHOWN | `MainActivity.onResume` / service `onDestroy` | `cancelIncoming` | `MainActivity.java`, `CallService.java` |
| SHOWN | timeout 90 s (`RING_TIMEOUT_MS`, minuteur et `setTimeoutAfter`) | `cancelIncoming` : notification retirée, activité fermée, `ringingLinkedId` libéré (B23) | `CallNotifications.java` |

**Transitions/états invalides atteignables.** `showWhenLocked`/`turnScreenOn` jamais remis à false (B14, **corrigé** ; résiduel : si le claim échoue et qu'aucun appel n'est établi, le drapeau reste jusqu'à la fin d'un prochain appel) ; activité périmée (B23, **corrigé** : `onNewIntent`/`bind` et fermeture au timeout de 90 s) ; slot unique écrasé par un second appel (B33, **corrigé** : refus et annulation ciblent le linkedid, et un second appel pendant la sonnerie est ignoré par `shouldRing`, décision produit n°1 ; pas de test automatisé, `javac` seulement) ; ré-affichage d'un appel refusé (B47, **corrigé**) ; `pendingClaim` non atomique (B48, **corrigé** : `AtomicReference`) ; course lancement/annulation et recréation de `MainActivity` (section 6).

### 3.22 A-WV : WebView Android

**États.** LOADING (setup | serveur) via `loadApp`. Pas de `onReceivedError`, WebView jamais détruite. Pont `OpenHotlineAndroid` ajouté avant le premier `loadUrl`. `inForeground` suit `onResume/onPause` (déclenché aussi par les dialogues système).

**Invariants.** INV-WV-1 : une erreur de chargement offre une sortie (réessayer / changer de serveur) ; INV-WV-2 : `inForeground` reflète la visibilité réelle de l'appli.

**Correctifs (B50).** `inForeground` repasse à false dans `onStop` et non `onPause` (un dialogue système ou le multi-fenêtre ne le bascule plus) ; `shouldOverrideUrlLoading` limite `file:` à `file:///android_asset/` et protège `ACTION_VIEW` par `try/catch` ; une nouvelle demande de micro refuse la précédente (`pendingMicRequest.deny()`) avant de la remplacer ; `BootReceiver` n'est plus exporté et vérifie l'action reçue.

**Transitions/états invalides atteignables.** Page blanche sans issue (B25, **corrigé** via le bouton de `Login.tsx` tant que la page de connexion s'affiche) ; doublon notification + sonnerie web sur `onPause` (B50, **corrigé**) ; reste : l'inverse (appli mise en arrière-plan pendant une sonnerie web déjà en cours) n'est pas détecté.

### 3.23 D-DESK : Desktop (Tauri)

**États.** Config : `Config.server` (None => page setup), `global_shortcuts` (None = premier lancement => Some(true) + autostart activé). Fenêtre : HIDDEN (démarrage `--minimized` avec serveur configuré, `CloseRequested` => hide) <-> VISIBLE (tray, F9, single-instance). Quitter = `app.exit(0)` via tray uniquement.

**Invariants.** INV-DESK-1 : `load_config` ne perd pas la configuration (B51 : `parse_config` ; un JSON corrompu ne ré-active plus l'autostart de force, `global_shortcuts = Some(true)`), et `save_config` est atomique (fichier temporaire puis `rename`) ; INV-DESK-2 : l'autostart choisi par l'utilisateur persiste ; INV-DESK-3 : `normalize_server` est la règle unique (voir INV-CFG-3).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| premier lancement | `global_shortcuts == None` | `Some(true)` + autostart | `desktop/src-tauri/src/lib.rs` : `setup` |
| tout | `set_server` | sauvegarde + `window.navigate` | `lib.rs` : `set_server` |
| tout | tray « Changer de serveur » | `server = None` + `app.restart()` | `lib.rs` |

**Transitions/états invalides atteignables.** JSON corrompu => `Default` => autostart ré-activé de force (B51, **corrigé**, 2 tests `cargo test`) ; `save_config` non atomique (B51, **corrigé**). Restent : un JSON corrompu fait toujours oublier le serveur (retour à la page de configuration), lecture-modification-écriture de `config.json` non verrouillée, serveur injoignable sans page d'erreur.

---

## 4. Bugs confirmés

Tri par sévérité. Colonne « Conf. » : Confirmé (C) ou Probable (P). Le statut de chaque bug est indiqué ; les bugs corrigés (ou partiellement) renvoient au test ou à la vérification de la section 7.

### P0 : critique / sécurité

#### B01 : Agent désactivé garde l'accès API et peut le renouveler (C)
- **Scénario.** L'admin B se connecte (JWT 12 h), appelle `POST /auth/device-token` (30 j). L'admin A le supprime. B continue : `POST /agents`, `PUT /settings`, `/import/contacts`, `PUT /agents/:id/password`, `/calls/claim`, et renouvelle son jeton appareil indéfiniment. Un jeton volé se comporte pareil.
- **Preuve.** `server/src/index.ts` — `app.auth` : seul `req.jwtVerify()` ; `adminOnly` lit `req.user.isAdmin` du jeton. `server/src/routes/auth.ts` — `POST /auth/device-token` signe un jeton 30 j sans accès BD. `server/src/routes/agents.ts` — `DELETE /agents/:id` ne fait que `UPDATE agents SET active=false`. Seul `login` a `AND active`.
- **Impact.** « Supprimer l'agent » ne coupe aucun accès ; un ancien administrateur garde ses droits.
- **Statut.** Corrigé (issue #2, test `server/src/auth.test.ts`) : `activeAgent()` (`routes/auth.ts`) est appelé par `app.auth` ; un agent désactivé reçoit 401, y compris sur `POST /auth/device-token`, et `is_admin` est relu en base.

#### B02 : WebSocket d'un agent désactivé ou expiré continue de recevoir les diffusions (C)
- **Scénario.** Agent connecté ; l'admin le désactive (ou le JWT 12 h expire) : la socket reste ouverte et reçoit `call` (numéros, noms), `contacts`, `settings`, présence. Il reste aussi « en ligne » dans `snapshot()`.
- **Preuve.** `server/src/index.ts` — route `/ws` : jeton vérifié une seule fois à l'upgrade ; `server/src/realtime.ts` — `broadcast()` envoie à toutes les sockets ; `agents.ts` — `DELETE` ne ferme pas les sockets.
- **Impact.** Fuite de données après départ ; expiration non appliquée.
- **Statut.** Corrigé pour la désactivation (issue #2, tests `auth.test.ts`, `realtime.test.ts`) : `/ws` vérifie `activeAgent()` et `DELETE /agents/:id` appelle `realtime.disconnectAgent()` (fermeture 4001). L'expiration du JWT sur une socket déjà ouverte n'est toujours pas appliquée.

#### B03 : Les jetons survivent au changement de mot de passe (C)
- **Scénario.** Mot de passe d'un compte compromis réinitialisé : l'attaquant garde son JWT (12 h) ou son jeton appareil (30 j, renouvelable).
- **Preuve.** `server/src/routes/agents.ts` — `PUT /agents/:id/password` met à jour `password_hash` seulement ; aucun numéro de version de jeton ni `password_changed_at`.
- **Impact.** Réinitialisation inefficace après compromission.
- **Statut.** Corrigé (issue #14, tests `server/src/auth.test.ts` et `authRoutes.test.ts`) : `agents.token_version` ; `PUT /agents/:id/password` l'incrémente, les jetons portent `tv`, `activeAgent(id, tv)` refuse un `tv` périmé (HTTP et `/ws`). Limite : un jeton émis avant la migration (sans `tv`, lu comme 0) reste valide jusqu'à son expiration tant que le mot de passe n'a pas été changé.

#### B04 : Secrets par défaut et comparaison non constante du jeton interne (C, dépend du déploiement)
- **Scénario.** `INTERNAL_TOKEN`, `JWT_SECRET` ou `ADMIN_PASSWORD` non définis en production : valeurs par défaut utilisées silencieusement ; `/internal/*` accessible avec `dev-internal-token`.
- **Preuve.** `server/src/config.ts` : `'dev-secret-a-changer'`, `'admin'`, `'dev-internal-token'` ; vérification interne par `!==`.
- **Impact.** Forge de JWT, accès aux routes internes (route/claim/message).
- **Statut.** Corrigé (issue #14, test `server/src/config.test.ts`) : `secret()` de `S/config.ts` refuse les valeurs par défaut quand `NODE_ENV=production` (déjà posé dans `openhotline-api.service` et le `Dockerfile`) ; `isInternalToken` compare en temps constant (empreintes SHA-256 + `timingSafeEqual`).

### P1 : perte de service

#### B05 : Appels fantômes dans `live` après perte d'événements AMI (C)
- **Scénario.** Appel qui sonne ou en cours ; coupure de l'AMI (restart Asterisk, perte TCP) avant le Hangup : l'entrée reste jusqu'au redémarrage de l'API. Un fantôme `answered && agentId` marque l'agent occupé à vie (plus sonné, compté occupé en file) ; un fantôme WAITING passe « devant » tous les appels récents ; avec N fantômes >= agents libres, tous les nouveaux appels reçoivent une liste de cibles vide et partent en file/messagerie.
- **Preuve.** `callTracker.ts` — `handle()` : seule suppression `this.live.delete(e.Linkedid)` sur Hangup ; `ami.ts` — `close` n'informe pas le tracker (`disconnected` écouté seulement par LineMonitor) ; aucune purge/TTL. `routes/calls.ts` — `/calls/live` renvoie l'appel indéfiniment.
- **Impact.** Hotline silencieusement dégradée ou arrêtée jusqu'au redémarrage de l'API.
- **Statut.** Corrigé (issue #1, test `server/src/callTracker.test.ts`, cas reconcile) : `reconcile()` à l'événement AMI `connected` ; limites en section 7.2.

#### B06 : `handle()` non sérialisé : courses entre événements AMI (C mécanisme, P fréquence)
- **Scénario.** (a) DialEnd et Hangup rapprochés : si l'UPDATE du Hangup passe avant celui du DialEnd, on obtient `status = answered`, `answered_at = now`, `ended_at` posé, `duration_sec = 0`. (b) Entre Newchannel et `live.set` (INSERT, UPDATE, `getCall`), DialBegin/DialEnd/Hangup d'un appel très court sont ignorés (`!call`) ; si le Hangup est déjà passé, `live.set` crée un fantôme. (c) Deux `broadcast('call', await getCall())` concurrents arrivent inversés (P).
- **Preuve.** `callTracker.ts` — listener `event` lance `handle(e)` sans file ; chaque handler `await` la BD ; l'UPDATE DialEnd n'a pas `AND ended_at IS NULL`.
- **Impact.** Statistiques faussées (`avg_duration`, `talk_sec`), lignes `ringing` sans fin, fantômes.
- **Statut.** Corrigé (issue #1, test `callTracker.test.ts` : course DialEnd/Hangup et Hangup pendant la création) : événements AMI traités en file (`enqueue`). `markAfterHours`, `toMessage` et `claim` restent hors file.

#### B07 : Après une première reconnexion SIP ratée, le softphone ne retente plus jamais (C)
- **Scénario.** Couper le WS SIP plus de 3 s (redémarrage Asterisk, réseau, veille du poste) puis le rétablir : un seul `reconnect()` ; s'il échoue, plus rien. Même schéma pour `start()`.
- **Preuve.** `client/src/lib/softphone.ts` — `onDisconnect` programme un seul `ua.reconnect().catch(() => {})` ; sip.js `transport.js` n'appelle le délégué `onDisconnect` que si l'ancien état est `Connected` ; `reconnectionAttempts: 0` (`user-agent.js`).
- **Impact.** Ligne bloquée sur « Connexion à la ligne… », plus d'appels entrants jusqu'au rechargement de la page.
- **Statut.** Corrigé (issue #3, test `client/src/lib/backoff.test.ts` pour les délais ; boucle `scheduleReconnect()` de `softphone.ts` non testée unitairement).

#### B08 : `registered` reste à false après une reconnexion courte (C, non exécuté)
- **Scénario.** Coupure < ~300 s : `onDisconnect` pose `registered:false`, mais sip.js ne réémet pas de `stateChange` si le registerer est déjà `Registered`.
- **Preuve.** `softphone.ts` : retour à `true` uniquement via `registerer.stateChange` ; `sip.js registerer.js` `registered()` ne fait `stateTransition` que si `_state !== Registered`.
- **Impact.** Pastille rouge, bouton d'appel désactivé, effet claim Android bloqué (`phone.registered`) alors que la ligne est enregistrée.
- **Statut.** Corrigé (issue #3, pas de test automatisé) : `register()` avec `requestDelegate.onAccept` pose `registered = true`.

#### B09 : Notification « Reconnexion au serveur… » fantôme après arrêt du service Android (C)
- **Scénario.** Connecté -> « Se déconnecter » (`WebBridge.onLogout` -> `stop`) : le `close` du socket déclenche `onClosed` après `onDestroy`.
- **Preuve.** `CallService.java` — `onDestroy` : `stopped = true; ...; socket.close(1000,"stop")` sans `socket = null` ; `onClosed` -> `handler.post(() -> { if (ws == socket) onDisconnected(code); })` ; `onDisconnected` -> `setStatusText("Reconnexion au serveur…")` -> `notify(ID_SERVICE, ... setOngoing(true))`.
- **Impact.** Notification permanente fausse (ID du service) alors qu'aucun service ne tourne ; l'appli semble connectée.
- **Statut.** Corrigé (issue #5, pas de test automatisé : compilation `javac` seulement) : `socket = null` avant `close()` dans `CallService.onDestroy`.

#### B10 : Redémarrage de l'API en cours d'appel : appel non suivi, agent sonné pendant l'appel (C)
- **Scénario.** Agent en communication ; redémarrage de l'API : `migrate()` clôt les lignes ouvertes (ringing -> missed ; `answered` gardent `duration_sec NULL`), `live` est vide, le Hangup est ignoré.
- **Preuve.** `server/src/db.ts` — `migrate()` ; `callTracker.ts` : Hangup sans entrée `live` ignoré ; `busyAgents` n'inclut plus l'agent -> `/internal/ring-targets` le sonne.
- **Impact.** Durée jamais calculée, pas d'après-appel, agent sonné pendant sa communication, `/calls/live` vide.
- **Statut.** Corrigé (issue #11, tests `callTracker.test.ts`) : `migrate()` ne clôt plus les lignes ouvertes ; à la connexion AMI, `CoreShowChannels` réintègre dans `live` les appels encore présents (`restoreChannel`) et `closeOrphans()` clôt ceux dont le canal a disparu, avec leur durée (`closeRow`). Limites : si l'AMI ne se connecte jamais après un redémarrage de l'API, les lignes restent ouvertes et les agents occupés (pas de repli sans AMI) ; le comportement réel de `CoreShowChannels` d'Asterisk n'a pas été exercé.

#### B11 : Boucle de reconnexion WebSocket toutes les 3 s avec jeton expiré, sans backoff (C)
- **Scénario.** Appli ouverte > 12 h puis coupure WS : chaque reconnexion est refusée en `4001` et retentée à 3 s fixes, par tous les clients (troupeau après redémarrage serveur également).
- **Preuve.** `client/src/lib/realtime.ts` — `onclose` reconnecte à délai fixe sans lire `e.code` ; `server/src/index.ts` ferme en `4001 unauthorized` ; jeton figé dans la closure de `connectRealtime`.
- **Impact.** Tempête de requêtes, agent « hors ligne » côté serveur bien que SIP enregistré (effet routage non vérifié), pas de retour au login tant qu'aucun 401 API.
- **Statut.** Corrigé (issue #3, tests `client/src/lib/realtime.test.ts` : 4001 sans reconnexion, backoff, remise à zéro) : 4001 -> `expireSession()`.

#### B12 : Pas de heartbeat WebSocket serveur ; « en ligne » = WebSocket, pas SIP enregistré (C code, P scénario)
- **Scénario.** Mobile sans réseau ou poste en veille : socket semi-ouverte jusqu'au timeout TCP, agent « en ligne » et « disponible » donc sonné et compté ; si toutes les cibles n'ont aucun contact SIP, l'appelant entend la sonnerie pendant tout le délai au lieu de l'annonce « indisponible ». Un agent avec WS mais softphone non enregistré compte aussi disponible (`ContactStatus` seulement journalisé).
- **Preuve.** `server/src/realtime.ts` : aucune occurrence de ping/heartbeat/isAlive ; `routes/internal.ts` — `ring-targets`/`busy-count` : `online && presence==='available' && !busy`.
- **Impact.** Appels sonnés dans le vide, file mal dimensionnée.
- **Statut.** Partiel (issue #6, test `realtime.test.ts`) : heartbeat serveur (`startHeartbeat`, ping toutes les 30 s ; `terminate()` d'une socket muette au tour suivant). Reste, décision produit : « en ligne » = WebSocket ouvert, pas softphone SIP enregistré (`ContactStatus` n'est pas exploité pour le routage).

#### B13 : Deux `syncAgentsToAsterisk` concurrents écrivent un instantané périmé ; écriture non atomique (C course, probabilité faible pour le fichier tronqué)
- **Scénario.** Admin 1 supprime X (sync lit sans X) ; admin 2 crée Y dont la lecture précède mais l'écriture suit : le dernier écrivain gagne avec l'ancien instantané. Chevauchements aussi entre `await sync` au démarrage et handler AMI `connected`. `Reload res_pjsip` peut lire le fichier entre troncature et écriture.
- **Preuve.** `server/src/asteriskSync.ts` : lecture, `await mkdir`, `writeFile` direct (pas de tmp + `rename`, contrairement aux messages d'accueil), aucun verrou.
- **Impact.** Agent désactivé qui garde son enregistrement SIP, nouvel agent qui ne peut pas s'enregistrer ; endpoints manquants, agents enregistrés éjectés.
- **Statut.** Corrigé (issue #7, test `server/src/asteriskSync.test.ts`) : `syncAgentsToAsterisk` sérialisée (`current`/`next`, relance regroupée) et écriture atomique (fichier temporaire + `rename`).

#### B14 : `setShowWhenLocked(true)` / `setTurnScreenOn(true)` jamais réinitialisés (C)
- **Scénario.** Décrocher depuis l'écran verrouillé : l'appli (WebView avec session agent) reste ensuite affichable sur l'écran verrouillé et rallume l'écran tant que l'activité vit.
- **Preuve.** `MainActivity.java` — `handleIntent` : appels à `true`, aucun `false` ailleurs.
- **Impact.** Exposition de contacts et d'historique d'appels sur écran verrouillé.
- **Statut.** Corrigé (issue #5, pas de test automatisé : compilation `javac` seulement) : drapeaux remis à false à la fin d'appel via `WebBridge.onCallEnded()`. Résiduel : si le claim échoue (aucun appel établi), le drapeau reste jusqu'à la fin d'un prochain appel.

### P2 : données / UX

#### B15 : Écriture BD et reload Asterisk non atomiques ; échecs mal rapportés ; AMI sans timeout ; crash au démarrage (C)
- **Scénario.** `POST /agents` : INSERT validé puis sync qui échoue (dossier non inscriptible) -> 500 alors que l'agent existe ; le réessai renvoie `409 Identifiant déjà utilisé`, sans compte SIP. Idem DELETE (désactivé en BD, compte SIP conservé). `Response !== 'Success'` seulement journalisé. Asterisk qui accepte mais ne répond jamais : la requête HTTP reste bloquée et `pending` croît. Au démarrage, `await syncAgentsToAsterisk` non rattrapé : crash-loop si le dossier est non inscriptible.
- **Preuve.** `routes/agents.ts` (INSERT puis sync) ; `asteriskSync.ts` (journalisation seule) ; `ami.ts` — `action()` sans timeout ; `index.ts` — appel non rattrapé.
- **Impact.** Divergence BD/Asterisk, UI sans issue, API qui ne démarre plus.
- **Statut.** Corrigé (issue #7, tests `asteriskSync.test.ts`, `ami.test.ts`) : timeout de 10 s sur `AmiClient.action()` ; réponse AMI non `Success` => erreur ; `POST/DELETE /agents` répondent avec `syncError: true` au lieu d'un 500 suivi d'un 409 ; échec de la synchro au démarrage journalisé sans bloquer l'API. Pas de retry automatique d'un reload échoué.

#### B16 : Pas de resynchronisation après reconnexion du WebSocket client (C)
- **Scénario.** Coupure WS de 10 s pendant la fin d'un appel : l'événement `ended_at` est perdu.
- **Preuve.** `client/src/lib/realtime.ts` : à la reconnexion, seul `onStatus(true)` ; chargements `/agents`, `/calls/live`, `/line`, `/settings`, `/calls/stats` seulement au montage de `Workspace.tsx` ; le serveur ne renvoie que la présence à la connexion.
- **Impact.** `liveCalls` garde un appel terminé : collègue « occupé » à tort, `myCall` périmé, note de fin d'appel envoyée sur le mauvais `callId`, bandeau ligne et catégories périmés.
- **Statut.** Corrigé (issue #3, pas de test dédié à `loadAll` ; l'appel de `onConnect` à chaque connexion est couvert par `realtime.test.ts`).

#### B17 : Présence en mémoire : pause perdue au redémarrage (C)
- **Scénario.** Agent en « pause » ; redémarrage de l'API ; reconnexion : `add` donne `available` par défaut. L'agent est de nouveau sonné ; le client affiche « disponible » du snapshot, sans aucun signal de la perte.
- **Preuve.** `server/src/realtime.ts` : `presence` est une `Map` simple ; défaut `'available'` à l'ajout.
- **Impact.** Appels sur un agent qui avait choisi de ne pas en recevoir.
- **Statut.** Corrigé (issue #6) : `agents.presence` (colonne ajoutée dans `schema.sql`), `setPresence` écrit en base, `realtime.loadPresence()` recharge les pauses au démarrage. Écriture en base « au mieux » (erreur journalisée).

#### B18 : Claim concurrent : double Redirect (C)
- **Scénario.** Deux agents appuient « Décrocher » dans la même fenêtre : la garde (`answered`/`inMessage`) passe pour les deux, car rien n'est posé avant `await ami.action(Redirect)` ; deux Redirect successifs annulent le premier Dial `[claim]` (premier mobile coupé), les deux reçoivent `{ok:true}`. Aucun contrôle que l'agent est actif/disponible/hors communication.
- **Preuve.** `callTracker.ts` — `claim()` ; `routes/calls.ts` — `POST /calls/claim`.
- **Impact.** Appelant mal connecté ou coupé ; deux agents persuadés d'avoir l'appel.
- **Statut.** Corrigé (issue #11, test `callTracker.test.ts`) : drapeau `claiming` posé avant l'`await` du Redirect ; un second claim reçoit `taken`, remis à false si Asterisk refuse. Le contrôle que l'agent est disponible n'a pas été ajouté.

#### B19 : Fenêtres où un agent est sonnable à tort (C d'après l'ordre du code)
- **Scénario.** (a) Au Hangup : `live.delete` -> `await UPDATE` -> `getCall`+broadcast -> `getSettings()` -> `setWrapUp` : pendant ces `await`, l'agent n'est ni occupé ni en après-appel et peut être sonné. (b) `busyAgents` ne compte que les `answered` : un agent en appel sortant (`answered=false`) reste cible. (c) Dans DialEnd, `answered=true` précède la résolution de `agentId` (`await`) : fenêtre `answered && agentId == null`.
- **Preuve.** `callTracker.ts` — `handle()` Hangup/DialEnd ; `busyAgents`.
- **Impact.** Après-appel contourné, appel entrant pendant un appel sortant.
- **Statut.** Corrigé (issue #6, test `callTracker.test.ts`) : `finalize()` clôt la ligne et pose l'après-appel avant de retirer l'entrée de `live` ; `agentId` résolu avant `answered` dans DialEnd ; `busyAgents` compte aussi les appels sortants.

#### B20 : Erreur BD dans DialEnd/Hangup : mémoire et base divergent (C)
- **Scénario.** DialEnd : `answered = true` posé avant l'UPDATE ; si l'UPDATE échoue (BD coupée, FK cf. B36), ligne `ringing`, appel ANSWERED en mémoire, puis `missed` au Hangup pour un appel répondu. Hangup : `live.delete` précède l'UPDATE ; s'il échoue, ligne sans `ended_at`, plus aucun suivi, `setWrapUp` non exécuté.
- **Preuve.** `callTracker.ts` — `handle()` : exception seulement journalisée par le listener `event`.
- **Impact.** Appels répondus comptés manqués, lignes ouvertes, pas d'après-appel.
- **Statut.** Corrigé (issue #1) : si l'UPDATE de DialEnd échoue, `answered` et `agentId` sont restaurés ; `finalize()` ne retire l'appel de `live` qu'après `closeRow`, un échec laisse donc l'appel suivi (repris à la reconnexion AMI). Aucun rejeu automatique d'un événement en échec.

#### B21 : `POST /calls/:id/callback` bascule au lieu d'être idempotent (C)
- **Scénario.** Deux collègues cliquent « rappelé » ensemble, ou double clic/retry réseau : le second POST efface `callback_at` et `callback_by`, l'appel redevient « à rappeler ». Aucun contrôle que l'appel est `missed`.
- **Preuve.** `server/src/routes/calls.ts` — `callback_at = CASE WHEN callback_at IS NULL THEN now() END` (ELSE NULL) ; le commentaire évoque l'annulation mais l'API n'a pas de paramètre explicite.
- **Impact.** `to_callback` et `avg_callback_min` faussés, rappels oubliés.
- **Statut.** Corrigé (issue #4, pas de test automatisé) : `POST /calls/:id/callback` prend `{done}` (défaut `true`), idempotent ; `CallDetailPanel` envoie `done: !call.callback_at`.

#### B22 : Double « Décrocher » : faux message « Micro inaccessible » (C)
- **Scénario.** Double clic, auto-répétition F9/Entrée (sans test de `e.repeat`), ou clic manuel pendant la prise automatique `X-OpenHotline-Claim` : le second `answer()` arrive pendant Establishing et `Invitation.accept` rejette `Invalid session state Establishing`.
- **Preuve.** `softphone.ts` — `answer()` ne contrôle que `call.state === 'incoming'` (passe à `active` à Established) ; le `catch` affiche « Micro inaccessible » ; `PhonePanel.tsx` — gestionnaire clavier sans `e.repeat`.
- **Impact.** Message d'erreur micro persistant alors que l'appel est établi.
- **Statut.** Corrigé (issue #4, pas de test automatisé) : `answer()` sans effet sauf si la session est `Initial`. Le gestionnaire clavier de `PhonePanel.tsx` n'a pas été modifié (pas de test de `e.repeat`).

#### B23 : `IncomingCallActivity` périmée : pas d'`onNewIntent`, pas de fin au timeout (C code, scénario 2 appels plausible)
- **Scénario.** Appel B arrive pendant l'affichage de l'activité de A (`singleInstance`) : la notification est remplacée, le full-screen intent de B est livré à l'instance existante qui l'ignore ; l'écran affiche A, « Décrocher » revendique A (peut-être terminé : « Prise de l'appel impossible »). Timeout 90 s ou fin d'appel perdue (WS coupé, aucun rejeu) : la notification disparaît, personne n'appelle `cancelIncoming`, `ringingLinkedId` périmé, activité toujours affichée.
- **Preuve.** `IncomingCallActivity.java` — `linkedId` capturé dans `onCreate`, pas d'`onNewIntent` ; `CallNotifications.java` — `setTimeoutAfter` seul ; `AndroidManifest.xml` — `singleInstance`.
- **Impact.** Mauvais appel revendiqué, écran allumé sur verrouillé, B sans écran.
- **Statut.** Corrigé (issue #5, pas de test automatisé : compilation `javac` seulement) : `onNewIntent` + `bind()` réaffichent le bon appel ; un minuteur `RING_TIMEOUT_MS` appelle `cancelIncoming` (notification, activité et `ringingLinkedId`). Résiduel : une fin d'appel perdue avant le timeout n'est pas détectée avant les 90 s.

#### B24 : Un 401 recharge la page en pleine communication (C)
- **Scénario.** JWT expiré : `location.reload()` sur tout 401 (plusieurs requêtes parallèles = plusieurs rechargements), sans raccrocher ni `android.onLogout()`.
- **Preuve.** `client/src/lib/api.ts` — gestion 401 ; `Workspace.tsx` — `onLogout` natif seulement via le bouton.
- **Impact.** Média WebRTC coupé sans BYE ; jeton natif Android (30 j) toujours actif : le service continue de faire sonner pour un agent « déconnecté ».
- **Statut.** Corrigé (issue #12, test `client/src/lib/api.test.ts`) : `expireSession()` est différée pendant un appel (`setCallActive`), appelle `android.onLogout()`, ne s'exécute qu'une fois ; le bouton Déconnexion raccroche d'abord. Limite : `callActive` reste vrai si `Workspace` se démonte en pleine communication.

#### B25 : `changeServer` Android n'efface pas la session et n'est appelé par personne (C)
- **Scénario.** Serveur mal saisi mais valide ou injoignable : pas de `onReceivedError`, `onBackPressed` -> `moveTaskToBack`, aucun menu (alors que `setup.html` le promet) : sortie seulement par effacement des données de l'appli. Si `changeServer` était branché : UNCONFIGURED + service CONNECTED à l'ancien apiBase/jeton.
- **Preuve.** `WebBridge.java` — `changeServer` (`Prefs.setServer(null)` seulement) vs `onLogout` ; client : seule occurrence = déclaration dans `client/src/lib/native.ts`.
- **Impact.** Appli inutilisable sans réinstallation après une faute de frappe.
- **Statut.** Corrigé (issue #13, pas de test automatisé) : bouton « Changer de serveur » dans `Login.tsx` (Android seulement) ; `WebBridge.changeServer` appelle `onLogout()` (session et service arrêtés) avant de vider le serveur.

#### B26 : Intégrité de la hiérarchie des sociétés (import auto-parent, courses) (C)
- **Scénario.** Ligne d'import `Société mère = X`, `Société = X` : `company('X', null)` crée X, puis `company('X', parentId = X.id)` fait `UPDATE companies SET parent_id = $2 WHERE id = $1` avec `$1 == $2` : X devient son propre parent ; il disparaît de `buildReport` (`parent_id IS NULL`) et de `/reports`. Deux admins rendant A fils de B et B fils de A en parallèle passent tous deux la validation (lecture puis écriture sans transaction). `DELETE` d'une société avec enfant inséré entre-temps : 500 (FK RESTRICT).
- **Preuve.** `routes/import.ts` — `company()` sans contrôle `id === parentId` (cf. `routes/companies.ts` — `validate`) ; pas de CHECK en `schema.sql`.
- **Impact.** Sociétés absentes des rapports, cycles et 3 niveaux.
- **Statut.** Corrigé (issue #8, test `server/src/companyTree.test.ts`) : règle unique `assertValidParent` / `parentError` (`S/companyTree.ts`) partagée par `routes/companies.ts` et `routes/import.ts`, sous verrou consultatif `lockHierarchy` ; suppression d'une société vérifiée sous le même verrou.

#### B27 : Rétention : fichiers vocaux orphelins (RGPD) (C a,b ; spéculatif c voir section 6)
- **Scénario.** (a) BD d'abord, fichier ensuite : si `rm` échoue (EACCES), `voicemail_sec` est déjà NULL / la ligne supprimée et le fichier n'est jamais retenté. (b) `checkVoicemail` ne s'exécute qu'une fois, 1,5 s après le Hangup : fichier absent ou < 1 s à ce moment -> `voicemail_sec` reste NULL, message invisible dans l'UI et jamais purgé. (d) `lastPurge` posé avant l'exécution : purge échouée non retentée pendant 24 h ; aucune confirmation avant suppression irréversible (ex. 1 mois).
- **Preuve.** `server/src/retention.ts` (UPDATE/DELETE puis `rm`, erreurs journalisées) ; `callTracker.ts` — `checkVoicemail()` ; `index.ts` — `reportsTick`.
- **Impact.** Données personnelles conservées au-delà de la rétention.
- **Statut.** Corrigé pour a, b, d (issue #10, test `server/src/retention.test.ts`) : fichier supprimé avant la ligne, seuls les fichiers réellement effacés sont retirés de la base ; `checkVoicemail` retente à 5 s et 20 s ; `lastPurge` posé seulement après succès. Reste : aucune confirmation avant suppression irréversible (décision produit).

#### B28 : Rapports mensuels : doublons d'envoi, pas de garde de ré-entrance (C a ; b spéculatif voir section 6)
- **Scénario.** `sendMail` puis `INSERT report_sends` : si l'INSERT échoue ou le processus meurt entre les deux, le mail est parti et la société reste « non envoyée » ; `runMonthlyReports` renvoie toutes les 30 min jusqu'à réussite de l'INSERT. Activer `reportsAuto` un jour >= 2 envoie immédiatement le rapport du mois précédent à toutes les mères ; un envoi manuel annule l'automatique du mois même avec d'autres destinataires.
- **Preuve.** `server/src/reports.ts` — `runMonthlyReports()` (envoi puis écriture) ; `index.ts` — `reportsTick` sans drapeau d'exécution.
- **Impact.** Clients qui reçoivent le même rapport en boucle.
- **Statut.** Partiel (issue #10, test `server/src/reports.test.ts`) : ligne `report_sends` réservée avant l'envoi (supprimée si l'envoi échoue), drapeau de ré-entrance `monthlyRunning`. Restent, décisions produit : activation de `reportsAuto` un jour >= 2 qui envoie aussitôt le rapport du mois précédent ; envoi manuel qui annule l'automatique même avec d'autres destinataires ; un crash entre réservation et envoi laisse un mois « envoyé » sans mail.

#### B29 : Réglages : dernier écrivain gagne ; `PUT` partiel remet les défauts (C)
- **Scénario.** A enregistre, puis B enregistre un formulaire périmé : les changements de A sont perdus (y compris `retentionEnabled`, catégories). Un `PUT {mode:'closed'}` d'un script ou d'un ancien client Android/Desktop remet `ringSeconds`, catégories, rétention aux défauts.
- **Preuve.** `server/src/settings.ts` — `validateSettings` : `{ ...DEFAULT_SETTINGS, ...input }` ; `saveSettings` écrase le document entier ; `updated_at` sans verrou optimiste.
- **Impact.** Perte silencieuse de configuration, rétention modifiée à l'insu des admins.
- **Statut.** Corrigé (issue #9, test `server/src/settings.test.ts`) : `saveSettings(input)` valide contre les réglages courants et fusionne en un seul UPDATE jsonb ; un `PUT` partiel ne touche que les clés fournies, deux écritures concurrentes sur des champs différents ne s'écrasent plus. Reste : même champ, deux formulaires périmés (dernier écrivain gagne).

#### B30 : Anti-bruteforce : contournement par requêtes parallèles ; compteurs en mémoire (C)
- **Scénario.** N tentatives simultanées de login passent toutes le contrôle de verrouillage avant que le premier échec soit enregistré. Remise à zéro au redémarrage. Utilisateur inconnu : retour avant `bcrypt` => énumération par timing. `req.ip` repose sur `trustProxy: true` : si l'API est joignable sans le proxy, `X-Forwarded-For` falsifié change la clé (spéculatif, déploiement).
- **Preuve.** `server/src/routes/auth.ts` — `isLocked` avant `await bcrypt.compare`, échec enregistré après ; `Map` locale.
- **Impact.** Bruteforce de mots de passe non limité.
- **Statut.** Corrigé (issue #9, test `server/src/authRoutes.test.ts`) : la tentative est comptée avant `await bcrypt.compare` et rendue en cas de succès. Restent : compteurs en mémoire (remise à zéro au redémarrage), énumération par timing, `X-Forwarded-For` (S-06).

#### B31 : Note d'appel perdue silencieusement (C)
- **Scénario.** Fin d'appel : la note est envoyée en `void api(...)` sans gestion d'échec puis `setNote('')` ; si `callIdRef` est null (événement WS `call` pas encore arrivé ou perdu), la note est effacée sans envoi. Pas de sauvegarde au démontage.
- **Preuve.** `client/src/components/PhonePanel.tsx` — gestion de fin d'appel.
- **Impact.** Texte saisi par l'agent perdu.
- **Statut.** Corrigé (issue #12, pas de test automatisé) : `sendNote` conserve le texte et affiche l'erreur ; `unsent` + bouton « Réessayer d'enregistrer la note » ; la note n'est effacée qu'après succès.

#### B32 : LineMonitor : état inconnu perpétuel, e-mail tardif, motif ignoré (C)
- **Scénario.** (a) AMI jamais connectée au démarrage : `disconnected` jamais émis (garde `if (this.connected)`), `state.ok` reste `null`, aucun bandeau ni e-mail. (b) `notify(false)` du timer peut finir **après** le rétablissement : e-mail « coupée » avec les `since/detail` du rétablissement, `alerted = true`, alors que « rétablie » n'a pas été envoyé (fenêtre étroite). (c) `update()` ignore les changements de motif si `ok` est inchangé ; tout statut Registry != `Registered` bascule en rouge (P pour les statuts transitoires). (d) `notify(true)` sans destinataire ne remet pas `alerted` à faux.
- **Preuve.** `server/src/ami.ts` — `close` ; `server/src/lineMonitor.ts` — `update()`, `notify()`.
- **Impact.** Panne de la ligne SIP non signalée, alertes trompeuses.
- **Statut.** Corrigé (issue #11, test `server/src/lineMonitor.test.ts`) : délai de vérification initiale (`INITIAL_CHECK_MS`) ; motif rediffusé si `ok` inchangé ; `notify` abandonné si l'état a changé ; `alerted` remis à faux au rétablissement. Reste : statuts Registry transitoires comptés en panne.

### P3 : mineur

| ID | Titre | Conf. | Scénario et preuve | Impact | Issue, statut |
|---|---|---|---|---|---|
| B33 | Slot de sonnerie Android unique | C | `CallNotifications.ringingLinkedId` + notification `ID_CALL` uniques : B écrase A ; si B se termine, `cancelIncoming` coupe tout alors que A sonne encore ; la fin de A ne fait rien (id != ringing) | Appel manqué sur mobile, faible probabilité | #13, Corrigé : refus et annulation ciblent le linkedid ; un autre appel pendant la sonnerie est ignoré (`CallService.shouldRing`, `scheduledLinkedId`), la file serveur le route vers un collègue libre (décision produit n°1) |
| B34 | Désaffectation sans contrôle, id inexistant | C | `routes/calls.ts` : `assign:false` UPDATE inconditionnel (contourne le 409 sans `force`) ; assign/callback/category/notes acceptés sur tout statut ; id inexistant : `getCall` = null -> `broadcast('call', null)` ; notes -> violation FK = 500 ; id non numérique = 500 | Désaffectation du collègue, 500 | #8, Corrigé : 404/400 sur id inexistant/non numérique, désaffectation soumise à la règle `force` ; assignation et rappel réservés aux appels entrants manqués terminés (`S/followUp.ts`, 409 sinon, condition atomique dans l'UPDATE), catégorie et notes sur tout appel (décision produit n°2) |
| B35 | Fuite `yieldingCalls` | C | `routes/internal.ts` : linkedid retiré seulement si `ring-targets` est rappelé ; appelant qui raccroche pendant l'attente n'est jamais retiré, pas nettoyé au Hangup | Croissance mémoire non bornée | #11, Corrigé : ensemble `yielding` porté par `CallTracker`, purgé au Hangup |
| B36 | Cache `agentIds` jamais invalidé | C code, P scénario | `callTracker.ts` : cache username -> id ; base restaurée/agent recréé à la main => UPDATE `agent_id` en violation de FK (cf. B20) | Divergence BD/mémoire | #11, Corrigé : cache `agentIds` supprimé |
| B37 | Transferts : agent attribué et canal propriétaire | C (`agent_id` NULL) / P (transfert, dépend du Linkedid) | `endpointOf(DestChannel)` null => `agent_id` NULL écrit, agent jamais marqué occupé ; transfert aveugle externe : pas de nouvelle ligne, l'agent reste occupé et déclenche son après-appel pendant la conversation externe ; Hangup n'agit que sur le canal Uniqueid = Linkedid : ligne clôturée trop tôt | Statistiques et disponibilité faussées | #11, Corrigé : `COALESCE(agent_id)` ; `agent_id` = premier qui décroche, `last_agent_id` = détenteur final (`transferTo()` sur DialEnd, `BlindTransfer`, `AttendedTransfer`), occupation et après-appel suivent le détenteur, « Transféré à X » (décision produit n°4). À vérifier sur un Asterisk réel |
| B38 | Doublons contacts/numéros, identification non déterministe | C | `contacts.phones` indexé GIN sans unicité ; `POST /contacts` sans vérification ; import SELECT-puis-INSERT sans verrou ; `CALL_SELECT` et `/contacts/lookup` : `LIMIT 1` sans `ORDER BY` | Fiche affichée arbitraire, rapports attribués à un doublon aléatoire | #8, Corrigé : un numéro peut appartenir à plusieurs contacts ; `/contacts/lookup` renvoie `contacts[]`, `CALL_SELECT` expose `contact_matches`, libellé `callerLabel.ts`, avertissement non bloquant `conflicts` (décision produit n°5). Résiduel : Android affiche `contact_name` (premier contact) sans « N contacts possibles » |
| B39 | Migration héritée ressuscite les sociétés supprimées | C | `schema.sql`, à chaque démarrage : `INSERT INTO companies ... SELECT DISTINCT trim(company) FROM contacts WHERE company_id IS NULL AND company <> ''` ; supprimer une société, redémarrer : recréée et re-liée | Suppression sans effet durable | #8, Corrigé : `schema.sql` vide `contacts.company` une fois rattaché |
| B40 | Injection de configuration via `display_name` | C mécanisme (admin) | `routes/agents.ts` : seulement non vide ; `asteriskSync.ts` : écrit dans `callerid="..."` après avoir retiré les `"` ; un saut de ligne ou `;` injecte/tronque des lignes | Config PJSIP corrompue (droits admin requis) | #7, Corrigé : `confSafe` (test `asteriskSync.test.ts`) |
| B41 | Désactivation terminale, zéro admin actif (nom brûlé : voulu) | C | Aucune route ne remet `active = true` ; UNIQUE `username` inclut les inactifs (409) ; bootstrap sur `count(*)` incl. inactifs ; deux admins se désactivant en parallèle passent `id !== req.user.id` ; DELETE/PUT d'un id inexistant renvoie `{ok:true}`, non numérique = 500 | Verrouillage sans SQL | #14, Corrigé : 400/404, dernier administrateur protégé (verrou consultatif) ; réactivation par un administrateur (`POST /agents/:id/reactivate`, `GET /agents?all=1`, « Désactivés » dans `Team.tsx`) ; identifiant jamais réutilisé (409 dédié) et amorçage inchangé, par décision produit n°3 |
| B42 | Course sans annulation sur `lookup` | C code | `PhonePanel.tsx` : réponse d'un appel précédent écrase `lookup` ; la sonnerie prioritaire en dépend | Mauvaise fiche/sonnerie sur deux appels rapprochés | #12, Corrigé : réponse périmée ignorée |
| B43 | Toute erreur d'`invite()` présentée comme micro | C | `softphone.ts` : appel hors ligne via F9 ou `callBack` (`Workspace.tsx`) sans le garde `registered` du bouton | Diagnostic trompeur | #12, Corrigé : `sipErrors.ts` (tests `sipErrors.test.ts`), garde `registered` |
| B44 | Déconnexion/démontage pendant un appel sans raccrochage | C absence de traitement | `Workspace.tsx` : `void sp.stop()` ; `stop()` ne raccroche pas ni ne rejette un appel entrant ; le `setTimeout` de reconnexion teste `stopped` à l'armement | Correspondant en attente (effet SIP partiellement non vérifié) | #12, Corrigé : `stop()` raccroche |
| B45 | Contrôles d'appel sans garde (transfert, attente) | C (transfert) | `softphone.ts` : `void this.session.refer(uri)` sans catch, double clic = plusieurs REFER ; attente : deux `invite()` simultanés, le 2e avalé | Transferts doublés sans retour UI | #12, Corrigé : `controlBusy`, `refer` avec `catch` |
| B46 | Présence sans retour d'erreur | C | `Workspace.tsx` : `void api('/presence')`, pas de mise à jour optimiste ni d'erreur visible ; présence réinitialisée à « available » après redémarrage serveur sans signal | Bouton qui semble inopérant | #6, Corrigé : persistance + mise à jour optimiste avec retour arrière |
| B47 | Android : pas de dédup par linkedid, Refuser sans mémoire | code C, déclencheur spéculatif | `DeclineReceiver` ignore `EXTRA_CLAIM` (refuse « l'appel courant ») ; `pendingLinkedId` jamais remis à null : un nouveau `call` ringing du même linkedid (collègue qui change catégorie/assignation, re-broadcast) reprogramme `showIncoming` | Ré-affichage d'un appel refusé | #13, Corrigé : refus par linkedid, pas de reprogrammation d'un appel refusé |
| B48 | Android : `pendingClaim` non atomique et sans expiration | C | `WebBridge.takeClaim` lit puis met à null (thread JS) pendant que `handleIntent` écrit (thread UI) : un claim peut être perdu ; claim posé hors session consommé plus tard (appel terminé, erreur 6 s) | Prise d'appel perdue/périmée | #13, Corrigé : `AtomicReference` et `getAndSet(null)` |
| B49 | Validation d'URL serveur divergente Android/Desktop (DRY) | C | Desktop `normalize_server` : `Url::parse`, http pour localhost, URL normalisée ; Android `setServer` : https exigé et sensible à la casse (« HTTPS:// » refusé), chaîne brute stockée | Comportements différents selon la plateforme | #13, Corrigé : même règle qu'au desktop, commentaires croisés |
| B50 | Android divers | C (code) | `inForeground` repasse à false sur tout `onPause` (dialogue, multi-fenêtre) : doublon ; pas de notification si appli mise en arrière-plan pendant une sonnerie web ; `pendingMicRequest` écrasé (1re `getUserMedia` jamais résolue ; `REQ_PERMS=1` partagé) ; `shouldOverrideUrlLoading` sans try/catch sur `ACTION_VIEW`, `file:` toujours autorisé ; BootReceiver exporté | Doublons, crash possible | #13, Partiel : `file:` limité à `android_asset`, `BootReceiver` non exporté + action vérifiée, `inForeground` dans `onStop`, `ACTION_VIEW` protégé, ancienne demande de micro refusée ; reste : arrière-plan pendant une sonnerie web |
| B51 | Desktop : config corrompue, écriture non atomique | C code | `load_config` renvoie `Default` si JSON corrompu ; `save_config` non atomique : `global_shortcuts == None` => autostart ré-activé de force, serveur oublié ; lecture-modification-écriture de `config.json` non verrouillée ; serveur injoignable sans page d'erreur, `--minimized` : fenêtre invisible | Réglages utilisateur perdus | #13, Corrigé : `parse_config`, `save_config` atomique, 2 tests `cargo test` |
| B52 | Divers API | C | `routes/settings.ts` : POST/DELETE greeting sans broadcast (indicateur périmé) ; `GET /reports?month=garbage` : `$1::timestamp` -> 500 alors que `buildReport` valide ; `wrapTimers`/présence d'agents désactivés jamais purgés | UX mineure, fuite négligeable | #8, Corrigé : 400 sur mois invalide, `broadcastSnapshot()`, `wrapTimers` purgé |

---

## 5. Issues

| Issue | Titre | Bugs | Statut |
|---|---|---|---|
| #1 | Suivi d'appels : appels fantômes et courses AMI (`handle()` sérialisé, réconciliation à la reconnexion AMI) | B05, B06, B20 | Corrigé (B10 traité dans #11) |
| #2 | Agent désactivé garde l'accès (API, device-token, WebSocket) | B01, B02 | Corrigé |
| #3 | Client : ligne SIP et temps réel ne se rétablissent pas (reconnexion unique, drapeau `registered`, boucle WS 4001 + backoff, pas de resynchro) | B07, B08, B11, B16 | Corrigé |
| #4 | Actions doublées non idempotentes (double « Décrocher » -> faux « Micro inaccessible », POST callback qui bascule) | B21, B22 | Corrigé |
| #5 | Android : notification fantôme après déconnexion, écran verrouillé, `IncomingCallActivity` sans `onNewIntent` ni fin au timeout | B09, B14, B23 | Corrigé |
| #6 | Présence en mémoire, pas de heartbeat WS, fenêtres de sonnerie à tort | B12, B17, B19, B46 | Partiel (reste : B12 « en ligne » = WebSocket, pas SIP enregistré, décision produit encore ouverte) |
| #7 | Synchro Asterisk non atomique et concurrente | B13, B15, B40 | Corrigé |
| #8 | Intégrité des données : import, sociétés, contacts, API appels | B26, B34, B38, B39, B52 | Corrigé (décisions produit n°2 et n°5 ; résiduel Android sur les contacts multiples, section 7.2) |
| #9 | Anti-bruteforce et réglages `PUT` partiel | B29, B30 | Corrigé |
| #10 | Rétention RGPD et rapports mensuels | B27, B28 | Partiel (reste : B28 premier envoi à l'activation, envoi manuel vs automatique ; B27 confirmation avant suppression, décisions produit) |
| #11 | Claim double Redirect, `yielding`, LineMonitor, cache agents, transferts, appels en cours au redémarrage de l'API | B10, B18, B32, B35, B36, B37 | Corrigé (décision produit n°4 ; fusion de bridges `TransferTarget*` à vérifier sur un Asterisk réel) |
| #12 | Client : robustesse en appel (401 -> reload, note perdue, `lookup`, `invite`, déconnexion, contrôles d'appel) | B24, B31, B42, B43, B44, B45 | Corrigé (limite : `callActive` si `Workspace` se démonte en appel) |
| #13 | Android/Desktop : `changeServer`, slot de sonnerie, dédup, `pendingClaim`, validation d'URL, divers | B25, B33, B47, B48, B49, B50, B51 | Partiel (B33 corrigé, décision produit n°1 ; reste : B50 arrière-plan pendant sonnerie web) |
| #14 | Révocation des jetons au changement de mot de passe, secrets par défaut (`INTERNAL_TOKEN`...), comptes | B03, B04, B41 | Corrigé (décision produit n°3) |

Couverture : B01 à B52 sont chacun rattachés à une et une seule issue.

---

## 6. Points spéculatifs (non confirmés)

| Réf. | Point | Pourquoi spéculatif |
|---|---|---|
| S-01 | Diffusions `call` dans le désordre (deux `broadcast` concurrents : « en cours » écrase « terminé ») | Dépend du timing des `await` BD (relié à B06) |
| S-02 | Réglages : deux `PUT` diffusés dans le désordre (`Promise.all` de `stat`) laissent des clients sur l'ancienne valeur | Timing |
| S-03 | Pas de handler `'error'` sur les sockets serveur, `s.send` sans try/catch : une exception interromprait la diffusion aux clients suivants | Comportement de la lib `ws` non vérifié |
| S-04 | `reportsTick` sans drapeau d'exécution : deux passages si un run dépasse 30 min (SMTP lent), idem envoi manuel concurrent | Dépend de la lenteur SMTP |
| S-05 | Rétention : plantage entre UPDATE/DELETE et boucle `rm` laisse des fichiers sans référence | Fenêtre de crash |
| S-06 | Usurpation de `X-Forwarded-For` si l'API est joignable sans le proxy | Déploiement |
| S-07 | Client : `end()` inconditionnel (échec tardif d'`invite()` efface un appel entrant B) | Fenêtre très étroite |
| S-08 | Client : session « zombie » après coupure WS pendant un appel (BYE perdu, tous les INVITE suivants en 486, `dial` silencieux) | Comportement sip.js non vérifié |
| S-09 | Client : `hangup()` sur une Invitation en Establishing appelle `reject()` alors que le 200 OK est peut-être parti ; `held` ne reflète pas un hold distant | sip.js |
| S-10 | Client : double `Softphone`/`setOnline(false)` tardif en StrictMode (dev uniquement) | Sans effet en production |
| S-11 | Android : activité plein écran affichée sans notification (course `closeIfOpen` avant `onCreate`) | Fenêtre de quelques centaines de ms |
| S-12 | Android : recréation de `MainActivity` (configChanges incomplets, mort du processus) rejoue l'intent ANSWER avec un vieux linkedid | Fréquence inconnue |
| S-13 | Android : `onSession` tardif après `onLogout` (promesse `/auth/device-token` non annulée) ré-enregistre le jeton et relance le service | Timing |
| S-14 | Android : `startForeground` non protégé contre `ForegroundServiceStartNotAllowedException` au restart sticky Android 12+ | Version d'OS |
| S-15 | Android : pont `OpenHotlineAndroid` exposé à tous les frames ; BootReceiver exporté | Surface d'attaque non exploitée |
| S-16 | Desktop : `request_user_attention(Critical)` sans annulation en fin d'appel (Windows l'efface au focus) | Plateforme |
| S-17 | Serveur : impact exact de `broadcast('call', null)` côté clients (B34) | Non vérifié côté client |
| S-18 | Effet réel sur le routage d'un agent « hors ligne » côté serveur alors que SIP est enregistré (B11) | Non vérifié |

Vérifié et jugé correct (aucun bug) : arrêt de la sonnerie web sur tous les chemins terminaux ; rejet 486 d'un second appel simultané ; `answer()` re-vérifié après annulation distante ; mute/hold réinitialisés par appel ; un seul WS et un seul UA en production ; double soumission du login bloquée ; une seule `startForeground` par instance Android ; `app.exit(0)` ne passe pas par `CloseRequested` ; `set_server` non appelable depuis une page distante (pas de faille IPC).

---

## 7. Correctifs et tests de régression

Correctifs présents dans l'arbre de travail (non commités). Chemins abrégés comme en section 1.

### 7.1 Correctifs, tests, vérification

| Issue | Bugs | Fichiers | Test de régression | Vérification |
|---|---|---|---|---|
| #1 | B05, B06 ; B20 et B15 partiels | `S/callTracker.ts` (`enqueue`, `idle`, `reconcile`, `finalize`), `S/ami.ts` (`action()` : timeout 10 s, `actionTimeoutMs`) | `S/callTracker.test.ts` (3 : course DialEnd/Hangup, Hangup pendant la création, reconcile ; les 3 échouent sur l'ancien code), `S/ami.test.ts` (1 : timeout) | `npm test` dans `server/` : 7 réussis |
| #2 | B01, B02 | `S/routes/auth.ts` (`activeAgent`), `S/index.ts` (`app.auth`, route `/ws` asynchrone), `S/realtime.ts` (`disconnectAgent`), `S/routes/agents.ts` (`DELETE`) | `S/auth.test.ts` (2), `S/realtime.test.ts` (1) | `npm test` dans `server/` |
| #3 | B07, B08, B11, B16 | `C/lib/backoff.ts` (nouveau, 1 s -> 30 s), `C/lib/softphone.ts` (`scheduleReconnect`, `onAccept`), `C/lib/realtime.ts` (backoff, 4001, `onConnect`), `C/lib/api.ts` (`expireSession`), `C/components/Workspace.tsx` (`loadAll`) | `C/lib/backoff.test.ts`, `C/lib/realtime.test.ts` (4001 sans reconnexion, backoff, remise à zéro) | `npm test` dans `client/` : 5 réussis |
| #4 | B21, B22 | `C/lib/softphone.ts` (`answer()`), `S/routes/calls.ts` (`POST /calls/:id/callback` avec `{done}`), `C/components/CallDetailPanel.tsx` | aucun | à vérifier à la main |
| #5 | B09, B14, B23 (partiel) | `A/CallService.java` (`onDestroy`), `A/WebBridge.java` (`onCallEnded`), `A/MainActivity.java` (`showOverLockScreen`), `A/IncomingCallActivity.java` (`onNewIntent`, `bind`), `C/lib/native.ts` (`onCallEnded?`), `C/components/Workspace.tsx` (effet appel -> aucun appel) | aucun (pas d'infrastructure de test unitaire Android) | compilé avec `javac` contre android-37 et les dépendances en cache (pas avec Gradle) |
| #6 | B12 (partiel), B17, B19, B46 | `S/realtime.ts` (`loadPresence`, `startHeartbeat`, `heartbeat`, `setPresence`), `S/db/schema.sql` (`agents.presence`), `S/callTracker.ts` (`finalize`, `busyAgents`), `C/components/Workspace.tsx` (présence optimiste) | `S/realtime.test.ts` (heartbeat), `S/callTracker.test.ts` | `npm test` dans `server/` |
| #7 | B13, B15, B40 | `S/asteriskSync.ts` (file sérialisée, `rename`, `confSafe`, erreur si non `Success`), `S/routes/agents.ts` (`trySync`, `syncError`), `S/index.ts` | `S/asteriskSync.test.ts`, `S/ami.test.ts` | `npm test` dans `server/` |
| #8 | B26, B34, B38, B39, B52 | `S/companyTree.ts` (nouveau), `S/routes/companies.ts`, `S/routes/import.ts`, `S/routes/calls.ts` (404, désaffectation, `isFollowUpEligible`), `S/followUp.ts` (nouveau : `FOLLOW_UP_SQL`, `FOLLOW_UP_ERROR`), `C/lib/followUp.ts` (nouveau : `canFollowUp`, aussi dans `takeCallback` de `C/lib/api.ts`), `C/components/CallDetailPanel.tsx`, `C/components/CallHistory.tsx`, `S/routes/contacts.ts` (`contacts[]`, `conflictsOf`), `S/db.ts` (`contact_matches`), `C/lib/callerLabel.ts` (nouveau), `C/components/PhonePanel.tsx`, `C/components/ContactForm.tsx`, `S/routes/reports.ts` (`MONTH`), `S/routes/settings.ts` (`broadcastSnapshot`), `S/db/schema.sql` | `S/companyTree.test.ts`, `S/reports.test.ts`, `S/followUp.test.ts` (409 sur appel non éligible, condition dans l'UPDATE), `C/lib/followUp.test.ts`, `S/routes/contacts.test.ts` (lookup multiple, création avec conflits), `C/lib/callerLabel.test.ts` | `npm test` dans `server/` |
| #9 | B29, B30 | `S/settings.ts` (`saveSettings` fusion jsonb), `S/routes/auth.ts` (`recordFailure` avant `bcrypt`, `releaseAttempt`) | `S/settings.test.ts`, `S/authRoutes.test.ts` (échouent sans le correctif) | `npm test` dans `server/` |
| #10 | B27 ; B28 partiel | `S/retention.ts` (fichier avant ligne), `S/callTracker.ts` (`checkVoicemail` retente), `S/index.ts` (`lastPurge` après succès), `S/reports.ts` (réservation, `monthlyRunning`) | `S/retention.test.ts`, `S/reports.test.ts` | `npm test` dans `server/` |
| #11 | B10, B18, B32, B35, B36, B37 | `S/callTracker.ts` (`restoreChannel`, `closeOrphans`, `closeRow`, `claiming`, `yielding`, `transferTo`, cas `BlindTransfer` / `AttendedTransfer`), `S/db/schema.sql` (`calls.last_agent_id`, rattrapage des appels décrochés), `S/db.ts` (`migrate`, `last_agent_name`), `C/components/CallHistory.tsx` (`transferNote`), `S/lineMonitor.ts`, `S/routes/internal.ts` | `S/callTracker.test.ts` (dont 2 tests B37 : sans transfert ; transfert aveugle, accompagné, DialEnd), `S/lineMonitor.test.ts` | `npm test` dans `server/` |
| #12 | B24, B31, B42, B43, B44, B45 | `C/lib/api.ts` (`expireSession`, `setCallActive`), `C/lib/softphone.ts` (`controlBusy`, `stop`), `C/lib/sipErrors.ts` (nouveau), `C/components/PhonePanel.tsx`, `C/components/Workspace.tsx` | `C/lib/api.test.ts`, `C/lib/sipErrors.test.ts` | `npm test` dans `client/` : 9 réussis |
| #13 | B25, B33, B47, B48, B49, B51 ; B50 partiel | `C/components/Login.tsx`, `A/WebBridge.java`, `A/MainActivity.java`, `A/CallService.java` (`shouldRing`, `scheduledLinkedId`), `A/CallNotifications.java`, `A/DeclineReceiver.java`, `A/BootReceiver.java`, `AndroidManifest.xml`, `desktop/src-tauri/src/lib.rs` (`parse_config`, `save_config`, `normalize_server`) | `cargo test` (2 : config corrompue, normalisation) ; aucun test Android | `cargo test` dans `desktop/src-tauri/` : 2 réussis ; Android compilé avec `javac` seulement |
| #14 | B03, B04, B41 | `S/config.ts` (`secret`, `isInternalToken`), `S/routes/auth.ts` (`activeAgent(id, tv)`), `S/index.ts` (`tv`, amorçage), `S/routes/agents.ts` (`token_version`, dernier administrateur, `parseId`, `validPassword`, `POST /agents/:id/reactivate`, `GET /agents?all=1`, 409 dédié), `C/components/Team.tsx` (« Désactivés »), `S/db/schema.sql` (`token_version`) | `S/config.test.ts`, `S/auth.test.ts`, `S/authRoutes.test.ts`, `S/ids.test.ts`, `S/agentsRoutes.test.ts` (réactivation, 409, création sur identifiant désactivé) | `npm test` dans `server/` : 46 réussis |

Vérification d'ensemble de l'arbre de travail : `npm test` dans `server/` (46 réussis ; B18, B29 et B30 échouent avec le correctif retiré, B05 et B06 de même), `npm test` dans `client/` (13 réussis), `cargo test` dans `desktop/src-tauri/` (2 réussis). Android : `javac` seulement.

### 7.2 Limites restantes

**Décisions produit encore ouvertes**
- **B12** : « en ligne » signifie WebSocket ouvert, pas softphone SIP enregistré ; faut-il exiger l'enregistrement SIP pour être sonné ?
- **B28** : activation de `reportsAuto` un jour >= 2 (envoi immédiat du mois précédent) ; envoi manuel qui annule l'automatique du mois ; un crash entre la réservation et l'envoi laisse un mois « envoyé » sans mail.
- **B27** : confirmation avant une suppression de rétention irréversible.
- **B29** : verrou optimiste pour un même champ modifié depuis deux formulaires périmés.

Les décisions concernant B33, B34, B37, B38 et B41 sont tranchées et implémentées (section 8).

**Limites techniques connues**
- **Sans AMI** : si l'AMI ne se connecte jamais après un redémarrage de l'API, les lignes ouvertes le restent et les agents restent occupés (aucun repli sans AMI). La réconciliation n'est déclenchée que par l'événement `connected` ; elle ne termine un appel que sur « No such channel » ; pas de TTL ; un Hangup perdu sans coupure AMI n'est pas rattrapé. Le comportement réel de `CoreShowChannels` d'Asterisk n'a pas été exercé.
- **Hors file** : `markAfterHours`, `toMessage` et `claim` restent hors de la file `enqueue`. Aucun rejeu automatique d'un événement dont la requête BD a échoué (B20).
- **Jetons** : les jetons émis avant la migration (sans `tv`, lu comme 0) restent valides jusqu'à expiration tant que le mot de passe n'a pas été changé ; l'expiration du JWT n'est pas appliquée aux sockets `/ws` déjà ouvertes ; compteurs anti-bruteforce en mémoire (remise à zéro au redémarrage) et énumération par timing (B30).
- **Client** : `callActive` de `C/lib/api.ts` reste vrai si `Workspace` se démonte en pleine communication (expiration de session différée indéfiniment, B24).
- **Transferts (B37)** : `BlindTransfer` marque le destinataire avant qu'il décroche ; le rôle de `TransferTarget*` pour la fusion de bridges est déduit, non vérifié sur un Asterisk réel (champs `Extension` et `TransferTargetChannel` confirmés dans la documentation Asterisk 20).
- **Contacts (B38)** : l'appli Android affiche `contact_name` (premier contact) sans « N contacts possibles » ; société et priorité d'un appel viennent du premier contact.
- **Android** : B14 résiduel (claim échoué sans appel établi : le drapeau d'écran verrouillé reste jusqu'à la fin d'un prochain appel) ; arrière-plan pendant une sonnerie web non détecté (B50) ; aucun test automatisé (y compris `CallService.shouldRing`, B33), compilation `javac` seulement (pas Gradle).
- **Desktop** : un JSON de configuration corrompu fait oublier le serveur ; lecture-modification-écriture de `config.json` non verrouillée ; serveur injoignable sans page d'erreur (B51).
- **LineMonitor** : un statut Registry transitoire est compté comme panne (B32).
- **Tests** : pas de test automatisé pour `softphone.ts`, `loadAll`, B21/B22/B25/B31 ni le code Android.

---

## 8. Décisions produit

Cinq points, auparavant listés comme « décision produit » ouverte, sont tranchés et implémentés.

1. **Android : une seule sonnerie à la fois (B33).** Un second appel pendant la sonnerie est ignoré par le téléphone (`CallService.shouldRing` ; `scheduledLinkedId` couvre le délai de 800 ms avant l'affichage). *Raison :* la file serveur route cet appel vers un collègue libre, et le softphone web agit déjà ainsi (486). Pas de test automatisé Android (compilation `javac` seulement).
2. **Suivi d'appel réservé aux entrants manqués terminés (B34).** « Je m'en occupe » et « Rappelé » ne s'appliquent qu'aux appels entrants `missed` terminés ; sinon 409. La condition (`FOLLOW_UP_SQL`, `S/followUp.ts`) est dans le WHERE de l'UPDATE, donc atomique ; côté client `canFollowUp` (`C/lib/followUp.ts`, aussi utilisé par `takeCallback` de `C/lib/api.ts`) reprend la règle. Catégorie et notes restent possibles sur tout appel. *Raison :* un appel répondu ou sortant n'a rien à rappeler. Tests : `S/followUp.test.ts`, `C/lib/followUp.test.ts`.
3. **Agents : réactivation, identifiant jamais réutilisé (B41).** Un administrateur réactive un agent désactivé (`POST /agents/:id/reactivate` : nouveau mot de passe, `token_version + 1`, synchro Asterisk) depuis la section « Désactivés » de `Team.tsx` (liste `GET /agents?all=1`, administrateurs). L'identifiant n'est jamais réutilisé (409 dédié à la création) : c'est aussi le numéro interne et il figure dans l'historique. L'amorçage reste inchangé : l'administrateur par défaut n'est créé que si la table est vide, pour ne pas recréer un compte au mot de passe par défaut. Test : `S/agentsRoutes.test.ts`.
4. **Transferts : une ligne par appel, détenteur final (B37).** `agent_id` = premier agent qui décroche (statistiques de délai) ; nouveau `last_agent_id` = détenteur final (`BlindTransfer` `Extension`, `AttendedTransfer` `TransferTargetChannel`, ou DialEnd ANSWER d'un autre agent). `busyAgents` et le temps après appel suivent le détenteur ; l'historique affiche « Transféré à X ». Le rattrapage de `schema.sql` est limité aux appels décrochés. *Réserves :* noms de champs confirmés dans la documentation Asterisk 20 ; rôle de `TransferTarget*` pour la fusion de bridges déduit, à vérifier sur un Asterisk réel ; `BlindTransfer` marque le destinataire avant qu'il décroche. Tests : 2 cas B37 dans `S/callTracker.test.ts`.
5. **Contacts : un numéro, plusieurs contacts possibles (B38).** `/contacts/lookup` renvoie `contacts[]` ; libellé partagé `C/lib/callerLabel.ts` (1 contact : son nom ; même société : la société ; sinon « N contacts possibles » avec choix dans `PhonePanel.tsx`) ; avertissement non bloquant à l'enregistrement (`conflicts`) ; `CALL_SELECT` expose `contact_matches`. *Raison :* des collègues ou un standard partagent légitimement un numéro. *Résiduel :* l'appli Android affiche `contact_name` (premier contact) sans « N contacts possibles », et société/priorité de l'appel viennent du premier contact. Tests : `C/lib/callerLabel.test.ts`, `S/routes/contacts.test.ts`.
