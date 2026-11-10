# OpenHotline : machines à états, invariants et bugs associés

## 1. Introduction

**Périmètre.** Toutes les machines à états de OpenHotline, explicites (colonne CHECK, enum, variable d'état nommée) ou implicites (combinaison de booléens, de `Map` en mémoire, de drapeaux) : `server/` (API, suivi d'appels, AMI, temps réel), `asterisk/config/` (dialplan), `client/` (React + SIP.js), `mobile/android/` (Java) et `desktop/` (Tauri/Rust).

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
| M-CALL | Ligne `calls` en base | Explicite | `calls.status` CHECK {ringing, answered, missed, failed} + `answered_at`, `ended_at`, `after_hours`, `voicemail_sec`, `callback_at`, `assigned_to` (`S/db/schema.sql`) | Serveur/DB |
| M-LIVE | Appel suivi en mémoire | Implicite | `CallTracker.live: Map<linkedid, LiveCall>` avec `answered`, `inMessage` (`S/callTracker.ts`) | Serveur |
| M-AMI | Connexion AMI | Explicite | `connected` + socket (`S/ami.ts`) | Serveur |
| M-LINE | Surveillance ligne OVH | Explicite | `state.ok` {null,true,false}, `alerted`, `alertTimer` (`S/lineMonitor.ts`) | Serveur |
| M-PRES | Présence agent (en ligne / pause / après-appel / occupé) | Implicite (3 variables + dérivé) | `sockets`, `presence`, `wrap`/`wrapTimers` (`S/realtime.ts`) + `CallTracker.busyAgents` | Serveur (+ affichage `C/components/Team.tsx`) |
| M-ACC | Compte agent | Explicite | `agents.active`, `is_admin` (`S/routes/agents.ts`) | Serveur/DB |
| M-TOK | Session, jetons, anti-bruteforce | Implicite | JWT 12 h / jeton appareil 30 j, `Map` de throttle (`S/index.ts`, `S/routes/auth.ts`) | Serveur |
| M-SET | Réglages « hotline » + messages d'accueil | Explicite | ligne JSONB `settings`, fichiers `closed/unavailable/queue.wav` (`S/settings.ts`, `S/routes/settings.ts`) | Serveur |
| M-SYNC | Synchro agents vers PJSIP | Implicite | BD -> `pjsip_agents.conf` -> mémoire Asterisk (`S/asteriskSync.ts`) | Serveur/Asterisk |
| M-RET | Purge de rétention | Explicite | `retentionEnabled`, `lastPurge` mémoire (`S/retention.ts`, planificateur `S/index.ts`) | Serveur |
| M-IMP | Import de contacts | Explicite | BEGIN / SAVEPOINT par ligne / COMMIT-ROLLBACK (`S/routes/import.ts`) | Serveur |
| M-REP | Rapports mensuels | Explicite | table `report_sends` PK (company_id, month) (`S/reports.ts`) | Serveur |
| M-DIAL | Routage d'appel | Explicite (dialplan) | `[hotline]` et `[claim]` (`asterisk/config/extensions.conf`) | Asterisk |
| C-SIP | UserAgent / enregistrement SIP | Implicite | `ua`, `registerer`, `state.registered`, `stopped` (`C/lib/softphone.ts`) | Client |
| C-SESS | Session d'appel côté client | Implicite | `session`, `state.call.state` {incoming, calling, active} ou `null` (`C/lib/softphone.ts`, `C/components/PhonePanel.tsx`) | Client |
| C-RING | Sonnerie web | Implicite | `timer`, `ctx` (`C/lib/ringtone.ts`) | Client |
| C-WS | WebSocket temps réel | Implicite | `ws`, `closed`, `retry`, `online` (`C/lib/realtime.ts`, effet de `C/components/Workspace.tsx`) | Client |
| C-AUTH | Session client | Explicite | `session` module + localStorage (`C/lib/api.ts`, `C/App.tsx`) | Client |
| C-NAT | Pont natif (jeton, claim) | Implicite | `C/lib/native.ts`, `takeClaim()` | Client/natif |
| A-CFG | Configuration URL serveur Android | Explicite | `Prefs.server` (`A/Prefs.java`, `A/WebBridge.java`) | Android |
| A-SVC | Service de premier plan | Explicite | `socket`, `connected`, `stopped`, `retryDelay` (`A/CallService.java`) | Android |
| A-NOTIF | Sonnerie/notification d'appel | Implicite | `ringingLinkedId`, `pendingLinkedId`, `IncomingCallActivity.current`, `MainActivity.inForeground` (`A/CallNotifications.java`) | Android |
| A-WV | WebView | Implicite | `loadApp` setup/serveur (`A/MainActivity.java`) | Android |
| D-DESK | Config, fenêtre, tray, autostart | Explicite | `Config.server`, `global_shortcuts` (`desktop/src-tauri/src/lib.rs`) | Desktop |

### 2.2 Interactions : le cycle d'un appel

```mermaid
flowchart LR
  OVH[Trunk OVH] --> DP["Dialplan Asterisk<br/>M-DIAL"]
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

Couplages clés : `M-LIVE` pilote la disponibilité (`busyAgents`, `waiting()`), donc le routage (`M-DIAL` via `/internal/ring-targets`) ; `M-AMI` prévient `M-LIVE` à chaque (re)connexion (`connected` -> `reconcile()`, correctif de B05) mais pas à la coupure, et les événements AMI sont traités en file (`enqueue`) ; `M-PRES` dépend de `C-WS` (en ligne = WebSocket ouvert, pas SIP enregistré) ; `A-NOTIF` n'a pour source que le flux WebSocket (aucun rejeu après coupure).

---

## 3. Machines à états

### 3.1 M-CALL : ligne `calls` en base

**États.** `ringing`, `answered`, `missed`, `failed` (`calls.status`, CHECK). Champs orthogonaux : `answered_at`, `ended_at`, `duration_sec`, `after_hours` (aussi `afterHours` Set mémoire si l'appel n'existe pas encore), `voicemail_sec` (`checkVoicemail`, 1,5 s après Hangup), `callback_at/by`, `assigned_to`.

**Invariants.**
- INV-CALL-1 : `ended_at IS NULL` <=> appel en cours <=> présent dans `CallTracker.live`.
- INV-CALL-2 : `answered_at != NULL` => `status = answered`.
- INV-CALL-3 : `duration_sec` renseigné ssi `ended_at` ET `answered_at` posés, et > 0 pour un appel répondu.
- INV-CALL-4 : `status = missed/failed` => `callback_at` / `assigned_to` n'ont de sens que pour `missed` (non vérifié par l'API).
- INV-CALL-5 : `callback_at` ne change que sur action explicite (idempotente). Appliqué (issue #4) : `POST /calls/:id/callback` prend `{done}` (défaut `true`) ; `done=true` conserve `callback_at`/`callback_by` déjà posés, `done=false` les efface (`routes/calls.ts`).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| (aucun) | Newchannel trunk `ovh`, Ring, Uniqueid = Linkedid | `ringing` (inbound) | `callTracker.ts` : `handle()` / création d'appel |
| (aucun) | DialBegin `...@ovh` sans `live` | `ringing` (outbound) | `callTracker.ts` : `handle()` |
| `ringing` | `GET /internal/message` (`toMessage`) | `missed` (conditionnel `AND status='ringing'`) | `callTracker.ts` : `toMessage()` |
| `ringing`/autre | DialEnd ANSWER | `answered` (UPDATE **inconditionnel**, mais exécuté dans l'ordre de la file : jamais après le Hangup du même appel) | `callTracker.ts` : `enqueue()` -> `handle()` DialEnd |
| tout | Hangup du canal Uniqueid = Linkedid | `answered` si `answered_at`, sinon `missed` (inbound) / `failed` (outbound) ; `ended_at = now` | `callTracker.ts` : `handle()` Hangup -> `finalize()` |
| tout (suivi en mémoire) | AMI `connected`, puis `Status` du canal répond « No such channel » | idem Hangup (appel fantôme terminé) | `callTracker.ts` : `reconcile()` -> `finalize()` |
| tout (non terminé) | démarrage API | `ended_at = now` ; `ringing` -> `missed` (les `answered` gardent `duration_sec` NULL) | `S/db.ts` : `migrate()` |
| `missed` (et tout autre) | rappel / assignation / catégorie / notes | statut inchangé (champs orthogonaux) | `S/routes/calls.ts` |

**Transitions/états invalides atteignables.**
- `answered` + `answered_at = now` + `duration_sec = 0` : DialEnd et Hangup réordonnés (B06, **corrigé** : file d'événements).
- Ligne `ringing` sans `ended_at` indéfiniment : événements ignorés pendant l'INSERT, ou perte AMI (B05, B06, **corrigés** : événements en file, `reconcile()` à la reconnexion AMI ; reste possible si l'AMI ne se reconnecte pas, section 7.2).
- `ringing` côté DB alors que l'appel est répondu en mémoire, puis `missed` au Hangup : erreur DB dans DialEnd (B20, **non corrigé** : la file garde l'ordre mais ne rejoue pas l'événement en échec).
- Appel `answered` à `duration_sec NULL` après redémarrage de l'API (B10, **non corrigé**, hors issue #1).
- `agent_id` NULL sur appel répondu si `endpointOf(DestChannel)` est null (B37).
- `callback_at` effacé par un second POST (B21, **corrigé** : `{done}` idempotent) ; assignation retirée sans `force` (B34).

### 3.2 M-LIVE : appel suivi en mémoire (`CallTracker.live`)

**États** (encodés par `answered` et `inMessage`) : ABSENT (pas dans la map) ; WAITING (inbound, `!answered`, `!inMessage`) ; MESSAGE (`inMessage`) ; ANSWERED (`answered`). Les appels sortants sont `answered=false` jusqu'à DialEnd ANSWER et ne comptent pas dans `waiting()`.

**Invariants.**
- INV-LIVE-1 : toute entrée est supprimée par un Hangup, ou par `reconcile()` après reconnexion AMI (uniquement si Asterisk répond « No such channel » ; une erreur de transport ne termine rien). Pas de TTL.
- INV-LIVE-2 : `live` ⊆ appels dont `calls.ended_at IS NULL` (cohérence mémoire/base).
- INV-LIVE-3 : `handle()` traite les événements d'un même linkedid dans l'ordre de réception. Garanti (issue #1) : tout événement AMI et tout `reconcile()` passent par la file `enqueue()` (promesse chaînée, une tâche à la fois, tous linkedid confondus) ; une tâche en erreur est journalisée sans bloquer la suivante.
- INV-LIVE-4 : un agent est occupé ssi une entrée `answered && agentId` existe ou `inWrapUp`.
- INV-LIVE-5 : au plus un claim (Redirect) effectif par appel.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| ABSENT | Newchannel / DialBegin (après 2-3 `await` ; les événements suivants attendent dans la file) | WAITING | `callTracker.ts` : `live.set` dans `handle()` |
| WAITING | `/internal/message` | MESSAGE | `callTracker.ts` : `toMessage()` |
| WAITING/MESSAGE | DialEnd ANSWER | ANSWERED (drapeau posé avant l'`await` UPDATE) | `callTracker.ts` : `handle()` DialEnd |
| WAITING | `/calls/claim` -> Redirect AMI | aucun changement mémoire | `callTracker.ts` : `claim()` |
| tout | Hangup (canal Uniqueid = Linkedid) | ABSENT (`live.delete` avant l'UPDATE) | `callTracker.ts` : `handle()` Hangup -> `finalize()` |
| tout | AMI `connected` : `Status` du canal -> « No such channel » | ABSENT (`finalize()`) ; autre réponse ou erreur de transport : entrée conservée | `callTracker.ts` : `reconcile()` |
| tout | **rien d'autre** : ni TTL, ni purge, ni resynchro au démarrage de l'API | (aucune) | (absence) |

Hors file : `markAfterHours`, `toMessage` et `claim` s'exécutent encore en dehors de `enqueue()`.

Annexes : `afterHours` (purge 60 s, correct) ; `agentIds` (cache username -> id jamais invalidé, B36) ; `yieldingCalls` (`S/routes/internal.ts`, B35).

**Transitions/états invalides atteignables.**
- Entrée fantôme ANSWERED/WAITING après perte AMI : agent occupé à vie, file bloquée (B05, **corrigé** à la reconnexion AMI ; subsiste sans reconnexion, section 7.2).
- `handle()` concurrents : événements ignorés tant que `live.set` n'a pas eu lieu, fantôme créé après un Hangup déjà passé (B06, **corrigé** : file).
- Mémoire ANSWERED / base `ringing` si l'UPDATE échoue ; mémoire ABSENT / base sans `ended_at` si l'UPDATE du Hangup échoue (B20, **non corrigé**).
- Redémarrage API : `live` vide alors que l'appel continue (B10, **non corrigé** : `reconcile()` ne part que de `live`, vide au démarrage).
- Double claim : deux Redirect (B18).
- Agent ni occupé ni en après-appel entre `live.delete` et `setWrapUp` ; agent sortant ringable (B19).

### 3.3 M-AMI : connexion AMI

**États.** DISCONNECTED -> CONNECTING (socket ouvert, Login envoyé) -> CONNECTED.

**Invariants.**
- INV-AMI-1 : un seul socket actif ; `pending` vidé à la fermeture.
- INV-AMI-2 : toute action AMI aboutit ou échoue en temps borné. Appliqué (issue #1) : `action()` se résout en `{Response:'Error', Message:'timeout'}` après 10 s (`actionTimeoutMs`) et retire l'entrée de `pending`, pour que la file de `CallTracker` ne reste pas bloquée.
- INV-AMI-3 : après (re)connexion, l'état suivi par les consommateurs est réconcilié avec Asterisk. Appliqué pour `CallTracker` (`reconcile()`) et `syncAgentsToAsterisk`.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| DISCONNECTED | `start()` | CONNECTING | `S/ami.ts` : `start()` |
| CONNECTING | Login Success | CONNECTED + émet `connected` (écouté par `CallTracker` : `reconcile()`) | `ami.ts` |
| tout | `action()` sans réponse après 10 s | résolue en `Error`/`timeout`, `pending` nettoyé | `ami.ts` : `action()` |
| CONNECTING | Login refusé | destruction -> `close` | `ami.ts` |
| tout | `close` | DISCONNECTED, rejette `pending`, `setTimeout(start, 3000)`, émet `disconnected` **seulement si** CONNECTED | `ami.ts` |

Consommateurs : `syncAgentsToAsterisk` (`S/index.ts`) et `LineMonitor` écoutent `connected`/`disconnected` ; `CallTracker` écoute `event` et `connected`.

**Transitions/états invalides atteignables.** Pas de notification du tracker à la coupure (seulement à la reconnexion : `reconcile()`, B05 **corrigé**) ; timeout d'action ajouté (B15, **partiel**), mais toujours pas de keepalive ; jamais connecté au démarrage : `disconnected` jamais émis (B32).

### 3.4 M-LINE : LineMonitor

**États.** `state.ok` ∈ {null (inconnu), true, false} ; `alerted` ; `alertTimer` (180 s).

**Invariants.**
- INV-LINE-1 : `alerted` = vrai ssi un e-mail « coupée » a été envoyé et pas encore compensé par « rétablie ».
- INV-LINE-2 : un e-mail « coupée » n'est jamais envoyé après le rétablissement.
- INV-LINE-3 : `ok = null` ne persiste pas quand l'AMI est injoignable.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| null / true | Registry != Registered, OutboundRegistrationDetail(ovh-reg) != Registered, ou AMI `disconnected` | false, timer 180 s -> `notify(false)` | `S/lineMonitor.ts` : `update()` |
| false / null | Registered | true, `clearTimeout`, `notify(true)` si `alerted` | `lineMonitor.ts` : `update()` |
| tout | même `ok` | rien (motif/détail non mis à jour) | `lineMonitor.ts` : `update()` |

**Transitions/états invalides atteignables.** Bandeau « Vérification… » perpétuel et aucun e-mail si l'AMI ne se connecte jamais ; e-mail « coupée » tardif après rétablissement avec `alerted = true` à tort ; motif ignoré si `ok` inchangé ; `notify(true)` sans destinataire ne remet pas `alerted` à faux (B32).

### 3.5 M-PRES : présence agent (fusion serveur + agents + client)

**États.** Trois variables indépendantes, aucune ne stocke la combinaison :
- `sockets: Map<agentId, Set<WebSocket>>` : en ligne ssi ensemble non vide.
- `presence: Map` : `available` (défaut) | `pause`, jamais purgée, perdue au redémarrage.
- `wrap: Map` + `wrapTimers` : après-appel (`wrapUpSeconds`).
- Occupé : dérivé de `CallTracker.busyAgents`.
- Libellé client (`presenceLabel`, `C/components/Team.tsx`) : hors ligne > occupé > après-appel > pause > disponible. Routage serveur : `online && presence === 'available' && !busy` (`S/routes/internal.ts`, `ring-targets`).

**Invariants.**
- INV-PRES-1 : un agent n'est sonné que s'il est joignable (WebSocket vivant ET softphone enregistré), disponible, hors appel et hors après-appel.
- INV-PRES-2 : l'état de pause survit à une reconnexion et à un redémarrage.
- INV-PRES-3 : « disponible » a une seule définition (routage, comptage de file `busy-count`, UI).
- INV-PRES-4 : un agent désactivé n'est ni en ligne ni sonné.
- INV-PRES-5 : un agent sans activité réseau cesse d'être « en ligne » en temps borné (heartbeat).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| hors ligne | `/ws` avec JWT valide **et agent actif** (`activeAgent()` ; socket ignorée si fermée pendant la vérification) | en ligne ; `presence := available` seulement si aucune entrée | `S/realtime.ts` : `add()`, `S/index.ts` route `/ws`, `S/routes/auth.ts` : `activeAgent()` |
| en ligne | fermeture du dernier socket | hors ligne (présence et wrap conservés) | `realtime.ts` |
| en ligne | `DELETE /agents/:id` | hors ligne : sockets fermées en 4001, présence et après-appel oubliés, présence rediffusée | `realtime.ts` : `disconnectAgent()`, `routes/agents.ts` |
| tout | `PUT /presence` | présence posée (même hors ligne) | `S/routes/auth.ts`, `realtime.ts` |
| tout | DialEnd ANSWER | occupé | `callTracker.ts` : `handle()` |
| occupé | Hangup (canal propriétaire) | libre puis après-appel | `callTracker.ts` : `handle()` -> `setWrapUp` |
| après-appel | timer / `POST /presence/ready` | prêt (wrap supprimé) | `realtime.ts` : `setWrapUp`, `auth.ts` |
| tout | redémarrage du processus | **tout remis à zéro** (hors ligne, pause perdue) | mémoire |

**Transitions/états invalides atteignables.** Socket semi-ouverte comptée disponible et sonnée (B12) ; pause perdue silencieusement, client affichant « disponible » (B17) ; fenêtre non occupé/non après-appel après Hangup et agent sortant sonnable (B19) ; fantômes M-LIVE => occupé à vie (B05, **corrigé** à la reconnexion AMI) ; appel en cours après redémarrage API => agent sonné (B10) ; « en ligne » = WebSocket, pas SIP enregistré (B12) ; agent désactivé encore en ligne (B02, **corrigé** : `disconnectAgent()`) ; `wrapTimers` non purgés (mineur, B52) ; échec d'écriture de présence sans retour UI (B46).

### 3.6 M-ACC : compte agent

**États.** `active` | `inactive` (« supprimé »). `is_admin` copié dans le JWT au login, mais relu en base à chaque requête (`app.auth`, `activeAgent()`).

**Invariants.**
- INV-ACC-1 : un agent inactif ne peut ni se connecter, ni utiliser l'API, ni garder un socket, ni être sonné, ni posséder de compte SIP Asterisk. Appliqué (issue #2) pour le login, l'API, le renouvellement de jeton et les sockets.
- INV-ACC-2 : il existe toujours au moins un administrateur actif.
- INV-ACC-3 : les identifiants sont uniques, y compris inactifs (UNIQUE `username`).
- INV-ACC-4 : un changement de mot de passe coupe les accès existants.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| (aucun) | premier démarrage, `count(*) = 0` | `active` admin | `S/index.ts` |
| (aucun) | `POST /agents` (admin) | `active` + synchro Asterisk | `S/routes/agents.ts` |
| `active` | `DELETE /agents/:id` (admin, id != soi) | `inactive` + `realtime.disconnectAgent()` (sockets fermées en 4001) + synchro | `agents.ts` |
| `inactive` | aucune route, aucun SQL | **terminal** | (absence) |
| tout | `PUT /agents/:id/password` | même état, nouveau hash (jetons non invalidés) | `agents.ts` |

**Transitions/états invalides atteignables.** Inactif avec accès API/WS complet et renouvelable (B01, B02, **corrigés**) ; mot de passe changé, jetons actifs (B03) ; zéro admin actif par deux désactivations parallèles, nom d'utilisateur brûlé, id inexistant/non numérique (B41) ; injection de configuration par `display_name` (B40).

### 3.7 M-TOK : session, jetons, anti-bruteforce

**États.** Absent -> valide (JWT 12 h) -> expiré ; valide (12 h ou 30 j) -> `POST /auth/device-token` -> valide 30 j, renouvelable sans limite. Le jeton ne suffit plus (issue #2) : `activeAgent()` relit l'agent en base (actif, `is_admin`) à chaque requête authentifiée (`app.auth`, y compris `POST /auth/device-token`) et à l'ouverture d'un `/ws`. Toujours aucune version de jeton : pas de révocation au changement de mot de passe (B03). Throttle de login par clé : aucun -> comptage -> verrouillé (>= 5 par ip|login, 30 par ip) -> expiré par fenêtre (`Map` locale au processus).

**Invariants.**
- INV-TOK-1 : un jeton n'est accepté que si l'agent existe et est actif. Appliqué (issue #2).
- INV-TOK-2 : un jeton révoqué (désactivation, changement de mot de passe) est refusé immédiatement. Vrai pour la désactivation (issue #2), pas pour le changement de mot de passe (B03).
- INV-TOK-3 : l'expiration est appliquée aux sockets ouvertes. Non appliqué : le jeton n'est vérifié qu'à l'upgrade `/ws` (seule la désactivation ferme les sockets).
- INV-TOK-4 : le renouvellement d'un jeton exige un jeton valide ET un agent actif. Appliqué (issue #2).
- INV-TOK-5 : au plus N tentatives de login échouées par fenêtre, même en parallèle.
- INV-TOK-6 : aucun secret par défaut en production (JWT_SECRET, ADMIN_PASSWORD, INTERNAL_TOKEN).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| absent | `POST /auth/login` valide (`AND active`) | JWT 12 h | `S/routes/auth.ts` |
| valide | `POST /auth/device-token` | JWT 30 j (agent actif exigé par `app.auth`) | `auth.ts` |
| valide | agent désactivé | 401 à la requête suivante ; `/ws` refusé en 4001 | `S/index.ts` : `app.auth`, `/ws` ; `S/routes/auth.ts` : `activeAgent()` |
| valide | expiration | expiré (non appliqué aux WebSocket ouvertes) | `S/index.ts` : `app.auth` |
| aucun/comptage | échec de login (enregistré après `await bcrypt.compare`) | comptage / verrouillé | `auth.ts` : throttle |

**Transitions/états invalides atteignables.** Agent désactivé valide à vie via renouvellement du jeton appareil (B01, **corrigé**) ; socket survivant à la désactivation (B02, **corrigé**) mais pas à l'expiration du JWT (non appliquée) ; jeton survivant au changement de mot de passe (B03) ; secrets par défaut, comparaison du jeton interne non constante (B04) ; contournement du verrouillage par requêtes parallèles, remise à zéro au redémarrage, énumération par timing (B30).

### 3.8 M-SET : réglages et messages d'accueil

**États.** Une ligne JSONB `settings['hotline']` (pas de cache : `getSettings()` interroge la BD à chaque appel) ; absente => défauts. Messages d'accueil : fichier absent <-> présent (écriture atomique ffmpeg -> temporaire -> `rename`). Copies de processus : niveau de log (`setLogLevel`) et état client (alimenté par le broadcast `settings`).

**Invariants.**
- INV-SET-1 : un `PUT` partiel ne modifie que les clés fournies.
- INV-SET-2 : deux administrateurs concurrents ne s'écrasent pas silencieusement.
- INV-SET-3 : toute modification (réglages, accueil) est diffusée aux clients dans l'ordre.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| aucune ligne | lecture | défauts (objet partagé par référence) | `S/settings.ts` : `getSettings()` |
| tout | `PUT /settings` (admin) | `validateSettings` (fusion sur `DEFAULT_SETTINGS`) -> `saveSettings` upsert -> `setLogLevel` -> broadcast | `S/routes/settings.ts` |
| absent/présent | POST/DELETE greeting | fichier modifié, **pas de broadcast** | `routes/settings.ts` |

**Transitions/états invalides atteignables.** Clés absentes remises aux défauts (rétention, catégories, `ringSeconds`) ; dernier écrivain gagnant avec formulaire périmé (B29) ; indicateur « greetings » périmé chez les autres clients (B52).

### 3.9 M-SYNC : synchro agents -> PJSIP

**États.** BD (vérité) -> fichier `pjsip_agents.conf` -> mémoire Asterisk (`Reload res_pjsip.so` via AMI). Déclencheurs : démarrage, événement AMI `connected`, `POST /agents`, `DELETE /agents/:id`. Pas déclenché sur changement de mot de passe ni sur échec de reload.

**Invariants.**
- INV-SYNC-1 : le fichier reflète le dernier état de la BD (dernier instantané en dernier).
- INV-SYNC-2 : écriture atomique (aucune lecture d'un fichier tronqué).
- INV-SYNC-3 : succès de la mutation BD <=> succès rapporté ; une panne de synchro est rattrapée.
- INV-SYNC-4 : le contenu écrit est inerte (pas d'injection depuis `display_name`).
- INV-SYNC-5 : le démarrage de l'API ne dépend pas de la synchro.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| tout | appel de `syncAgentsToAsterisk` | lit BD -> `mkdir` -> `writeFile` direct -> reload | `S/asteriskSync.ts` |
| fichier écrit | AMI non connecté | pas de reload ; rattrapage au prochain `connected` | `asteriskSync.ts` |
| fichier écrit | `Response !== 'Success'` | simplement journalisé, pas de retry | `asteriskSync.ts` |

**Transitions/états invalides atteignables.** Instantané périmé écrit en dernier (compte supprimé conservé / nouveau compte absent) et fichier tronqué lisible par Asterisk (B13) ; agent créé/désactivé en BD mais 500 renvoyé, 409 au réessai, reload sans effet (B15) ; plantage au démarrage si le dossier est non inscriptible (B15) ; injection de lignes via `display_name` (B40).

### 3.10 M-RET : purge de rétention

**États.** Désactivée (défaut) / inactive / en cours. Planificateur `reportsTick` toutes les 30 min, purge si > 24 h depuis `lastPurge` (mémoire, posé **avant** l'exécution). Étape 1 : `voicemail_sec := NULL` puis suppression des fichiers. Étape 2 : `DELETE FROM calls` (cascade notes) puis suppression des fichiers.

**Invariants.**
- INV-RET-1 : `voicemail_sec IS NOT NULL` <=> fichier `<linkedid>.wav` existant.
- INV-RET-2 : aucune donnée personnelle ne survit à la fenêtre de rétention (RGPD).
- INV-RET-3 : une purge en échec est retentée.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| inactive | `now - lastPurge > 24 h` | en cours (`lastPurge` posé tout de suite) | `S/index.ts` : `reportsTick` |
| en cours | UPDATE/DELETE BD puis `rm` fichiers | inactive (erreur de `rm` seulement journalisée) | `S/retention.ts` |

**Transitions/états invalides atteignables.** Fichiers orphelins après échec de `rm` ou plantage (BD déjà modifiée) ; message vocal invisible et jamais purgé si `checkVoicemail` a vu un fichier absent/< 1 s ; purge échouée non retentée pendant 24 h (B27).

### 3.11 M-IMP : import de contacts

**États.** parse -> (> 5000 lignes : rejet) -> BEGIN (client dédié) -> par ligne SAVEPOINT ok/annulé -> COMMIT ou ROLLBACK (`dryRun=1`) -> broadcast `contacts` si import réel. Un import réel valide partiellement par conception.

**Invariants.**
- INV-IMP-1 : hiérarchie de sociétés sur 2 niveaux, sans auto-parent ni cycle.
- INV-IMP-2 : un numéro n'identifie qu'un contact (ou le choix est déterministe).
- INV-IMP-3 : deux imports/créations concurrents ne dupliquent pas.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| BEGIN | ligne valide | `RELEASE SAVEPOINT` | `S/routes/import.ts` |
| BEGIN | ligne en erreur | `ROLLBACK TO SAVEPOINT`, compteurs restaurés | `import.ts` |
| BEGIN | fin | COMMIT ou ROLLBACK (dry run) | `import.ts` |

**Transitions/états invalides atteignables.** Société auto-parente via import (`Société mère` = `Société`), cycles/3 niveaux par TOCTOU, DELETE avec enfant concurrent (B26) ; doublons de contacts/numéros et identification d'appelant non déterministe (`LIMIT 1` sans `ORDER BY`) (B38) ; ré-création de sociétés supprimées par la migration héritée (B39).

### 3.12 M-REP : rapports mensuels

**États.** Par (société mère, mois) : non envoyé -> envoyé (ligne `report_sends`). Envoi manuel `POST /reports/:id/send` ou automatique `runMonthlyReports` (garde `reportsAuto && smtpConfigured`, pas avant 07:00 le 1er). L'écriture de la ligne se fait **après** l'envoi du mail.

**Invariants.**
- INV-REP-1 : au plus un e-mail par (société, mois, destinataires).
- INV-REP-2 : `runMonthlyReports` est non ré-entrant.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| non envoyé | `sendMail` puis `INSERT report_sends` | envoyé | `S/reports.ts` : `runMonthlyReports()` |
| non envoyé | `POST /reports/:id/send` | envoyé (upsert, annule l'auto du mois) | `S/routes/reports.ts` |

**Transitions/états invalides atteignables.** Mail envoyé mais ligne absente (échec INSERT/crash) => renvoi toutes les 30 min ; passage concurrent manuel/auto ou run > 30 min (B28) ; `GET /reports?month=garbage` => 500 (B52).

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

**Transitions/états invalides atteignables.** Cibles vides à cause de fantômes (B05) ; agent sonné alors que non joignable (B12) ; double Redirect (B18). Comportement voulu, non bug : `QUEUEMAX=0` envoie à la messagerie l'appelant qui laisse passer ; l'échec du claim retourne en messagerie sans re-sonner.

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
- INV-SESS-4 : toute action d'appel (transfert, attente) ne s'exécute qu'une fois à la fois, avec retour d'erreur fidèle.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| idle | INVITE entrant | incoming (muted/held remis à false) | `softphone.ts` : delegate `onInvite` |
| occupé | INVITE entrant | rejet 486, état inchangé | `softphone.ts` |
| idle | `dial()` | calling | `softphone.ts` : `dial()` |
| incoming | `answer()` -> Established | active (`answeredAt`) ; no-op si la session n'est plus `Initial` (double clic, F9 répété, claim automatique) | `softphone.ts` : `answer()` |
| calling | Established | active | `softphone.ts` |
| active | `toggleMute` | muted inversé (local) | `softphone.ts` |
| active | `toggleHold` -> re-INVITE OK | held inversé | `softphone.ts` |
| active | `transfer` -> REFER | aucun changement local | `softphone.ts` |
| tout | `hangup()` | BYE/CANCEL/reject ; état changé seulement à Terminated | `softphone.ts` : `hangup()` |
| tout | Terminated | `end()` -> `call = null`, `session = null` | `softphone.ts` |

**Transitions/états invalides atteignables.** Deuxième `answer()` pendant Establishing => « Micro inaccessible » trompeur (B22, **corrigé**) ; erreur d'`invite()` présentée comme micro (B43) ; transfert/attente sans garde (B45) ; note de fin d'appel perdue (B31) ; fiche `lookup` d'un appel antérieur (B42) ; déconnexion en appel sans raccrochage (B44) ; `end()` inconditionnel et session zombie après coupure (section 6).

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

**États C-AUTH.** `session` (module + localStorage + `useState`) : loggedOut/loggedIn. Login OK -> `setSession`; bouton Déconnexion -> `android.onLogout()` + `onLogout()` ; tout 401 -> `setSession(null)` + `location.reload()`. Aucune vérification d'expiration côté client.

**États C-NAT.** Pas de session native / session native (jeton appareil envoyé via `onSession`) ; claim en attente (`takeClaim()` ou événement `openhotline-claim`) -> `POST /calls/claim` -> INVITE `X-OpenHotline-Claim` -> `answer()` automatique.

**Invariants.** INV-AUTH-1 : toute sortie de session (bouton, 401, expiration) appelle `android.onLogout()` et raccroche proprement. INV-AUTH-2 : jeton natif actif <=> utilisateur connecté.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| loggedIn | bouton Déconnexion | loggedOut + `onLogout` natif | `C/components/Workspace.tsx` |
| loggedIn | 401 | `expireSession()` : loggedOut + **reload** (sans `onLogout`, sans raccrocher) ; même chemin que le code 4001 du WebSocket | `C/lib/api.ts` : `api()`, `expireSession()` |
| (montage) | `/auth/device-token` résolu | `onSession` natif (même après un `onLogout` tardif) | `Workspace.tsx` |
| en appel | transition appel -> aucun appel (effet `inCall`/`wasInCall`, pas au démarrage) | `android.onCallEnded?.()` (méthode optionnelle, absente des anciennes appli) | `Workspace.tsx`, `C/lib/native.ts` |

**Transitions/états invalides atteignables.** Appel coupé et service natif toujours actif pour un agent « déconnecté » (B24, **non corrigé** : `expireSession()` ne raccroche pas et n'appelle pas `onLogout`) ; `onSession` tardif après `onLogout` (section 6).

### 3.19 A-CFG : configuration de l'URL serveur Android

**États.** `Prefs.server` null = UNCONFIGURED (setup.html) ; non null = CONFIGURED. `WebBridge.setServer` (URL non vide, host non vide, schéma `https` sensible à la casse) ; `changeServer` -> UNCONFIGURED (jamais appelé par le client).

**Invariants.**
- INV-CFG-1 : `server == null` <=> pas de session native (jeton, apiBase) <=> service arrêté.
- INV-CFG-2 : l'utilisateur peut toujours sortir d'un serveur mal saisi.
- INV-CFG-3 : une seule règle de validation d'URL pour Android et Desktop.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| UNCONFIGURED | `setServer` valide | CONFIGURED + `loadApp` | `A/WebBridge.java` : `setServer` |
| CONFIGURED | `changeServer` | UNCONFIGURED (session et service intacts) | `WebBridge.java` : `changeServer` |
| CONFIGURED | `onLogout` | session effacée, service arrêté | `WebBridge.java` : `onLogout` |

**Transitions/états invalides atteignables.** UNCONFIGURED + service CONNECTED ; impossible de quitter un serveur erroné (B25) ; règles Android/Desktop divergentes (B49).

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
- INV-NOTIF-2 : l'activité affichée correspond à `ringingLinkedId` et disparaît avec la notification.
- INV-NOTIF-3 : un appel donné n'est affiché/sonné qu'une fois (dédup par linkedid).
- INV-NOTIF-4 : écran de verrouillage : `showWhenLocked`/`turnScreenOn` limités à l'appel. Appliqué (issue #5) : posés au claim, remis à false à la fin de l'appel.

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| IDLE | `call` ringing inbound, non after_hours, appli hors premier plan, `myStatus = available` | PENDING | `A/CallService.java` : traitement des messages `call` |
| PENDING | `call` non ringing, même linkedid | IDLE | `CallService.java` |
| PENDING | timer 800 ms | SHOWN | `A/CallNotifications.java` : `showIncoming()` |
| SHOWN | `call` non ringing, id = `ringingLinkedId` | IDLE (`cancelIncoming`) | `CallService.java` |
| SHOWN | Décrocher (notif ou activité) | `cancelIncoming`, `pendingClaim = id`, `showOverLockScreen(true)` | `A/MainActivity.java` : `handleIntent`, `showOverLockScreen()` |
| (appel décroché) | fin d'appel côté client (`onCallEnded`) | `showOverLockScreen(false)` (`setShowWhenLocked`/`setTurnScreenOn` à false) | `A/WebBridge.java` : `onCallEnded()` -> `MainActivity.showOverLockScreen()` |
| VISIBLE | nouvel intent (second appel, `singleInstance`) | écran reconstruit pour le nouvel appel (appelant, détail, linkedid revendiqué) | `A/IncomingCallActivity.java` : `onNewIntent()` -> `bind()` |
| SHOWN | Refuser | `cancelIncoming` (refuse « l'appel courant ») | `A/DeclineReceiver.java`, `A/IncomingCallActivity.java` |
| SHOWN | `MainActivity.onResume` / service `onDestroy` | `cancelIncoming` | `MainActivity.java`, `CallService.java` |
| SHOWN | timeout 90 s | notification retirée, **aucune autre transition** | `CallNotifications.java` |

**Transitions/états invalides atteignables.** `showWhenLocked`/`turnScreenOn` jamais remis à false (B14, **corrigé** ; résiduel : si le claim échoue et qu'aucun appel n'est établi, le drapeau reste jusqu'à la fin d'un prochain appel) ; activité périmée, sans `onNewIntent` (B23, **corrigé** : `onNewIntent`/`bind`), qui survit encore au timeout 90 s ou à une fin d'appel perdue (non traité) ; slot unique écrasé par un second appel (B33) ; ré-affichage d'un appel refusé (`pendingLinkedId` jamais remis à null) (B47) ; atomicité de `pendingClaim` (B48) ; course lancement/annulation et recréation de `MainActivity` (section 6).

### 3.22 A-WV : WebView Android

**États.** LOADING (setup | serveur) via `loadApp`. Pas de `onReceivedError`, WebView jamais détruite. Pont `OpenHotlineAndroid` ajouté avant le premier `loadUrl`. `inForeground` suit `onResume/onPause` (déclenché aussi par les dialogues système).

**Invariants.** INV-WV-1 : une erreur de chargement offre une sortie (réessayer / changer de serveur) ; INV-WV-2 : `inForeground` reflète la visibilité réelle de l'appli.

**Transitions/états invalides atteignables.** Page blanche sans issue (B25) ; `inForeground = false` sur tout `onPause` : doublon notification + sonnerie web ; l'inverse n'est pas détecté après l'arrivée de l'appel (B50).

### 3.23 D-DESK : Desktop (Tauri)

**États.** Config : `Config.server` (None => page setup), `global_shortcuts` (None = premier lancement => Some(true) + autostart activé). Fenêtre : HIDDEN (démarrage `--minimized` avec serveur configuré, `CloseRequested` => hide) <-> VISIBLE (tray, F9, single-instance). Quitter = `app.exit(0)` via tray uniquement.

**Invariants.** INV-DESK-1 : `load_config` ne perd pas la configuration ; INV-DESK-2 : l'autostart choisi par l'utilisateur persiste ; INV-DESK-3 : `normalize_server` est la règle unique (voir INV-CFG-3).

| De | Déclencheur | Vers | Code |
|---|---|---|---|
| premier lancement | `global_shortcuts == None` | `Some(true)` + autostart | `desktop/src-tauri/src/lib.rs` : `setup` |
| tout | `set_server` | sauvegarde + `window.navigate` | `lib.rs` : `set_server` |
| tout | tray « Changer de serveur » | `server = None` + `app.restart()` | `lib.rs` |

**Transitions/états invalides atteignables.** JSON corrompu => `Default` => autostart ré-activé de force et serveur oublié ; `save_config` non atomique (B51).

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
- **Statut.** Ouvert, non corrigé (issue #14).

#### B04 : Secrets par défaut et comparaison non constante du jeton interne (C, dépend du déploiement)
- **Scénario.** `INTERNAL_TOKEN`, `JWT_SECRET` ou `ADMIN_PASSWORD` non définis en production : valeurs par défaut utilisées silencieusement ; `/internal/*` accessible avec `dev-internal-token`.
- **Preuve.** `server/src/config.ts` : `'dev-secret-a-changer'`, `'admin'`, `'dev-internal-token'` ; vérification interne par `!==`.
- **Impact.** Forge de JWT, accès aux routes internes (route/claim/message).
- **Statut.** Issue #14 (Ouvert, non corrigé).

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
- **Statut.** Ouvert, non corrigé. Sorti de l'issue #1 : rattaché provisoirement à l'issue #11 (suivi d'appels, à confirmer). `reconcile()` ne couvre que les appels déjà dans `live`, vide après un redémarrage de l'API.

#### B11 : Boucle de reconnexion WebSocket toutes les 3 s avec jeton expiré, sans backoff (C)
- **Scénario.** Appli ouverte > 12 h puis coupure WS : chaque reconnexion est refusée en `4001` et retentée à 3 s fixes, par tous les clients (troupeau après redémarrage serveur également).
- **Preuve.** `client/src/lib/realtime.ts` — `onclose` reconnecte à délai fixe sans lire `e.code` ; `server/src/index.ts` ferme en `4001 unauthorized` ; jeton figé dans la closure de `connectRealtime`.
- **Impact.** Tempête de requêtes, agent « hors ligne » côté serveur bien que SIP enregistré (effet routage non vérifié), pas de retour au login tant qu'aucun 401 API.
- **Statut.** Corrigé (issue #3, tests `client/src/lib/realtime.test.ts` : 4001 sans reconnexion, backoff, remise à zéro) : 4001 -> `expireSession()`.

#### B12 : Pas de heartbeat WebSocket serveur ; « en ligne » = WebSocket, pas SIP enregistré (C code, P scénario)
- **Scénario.** Mobile sans réseau ou poste en veille : socket semi-ouverte jusqu'au timeout TCP, agent « en ligne » et « disponible » donc sonné et compté ; si toutes les cibles n'ont aucun contact SIP, l'appelant entend la sonnerie pendant tout le délai au lieu de l'annonce « indisponible ». Un agent avec WS mais softphone non enregistré compte aussi disponible (`ContactStatus` seulement journalisé).
- **Preuve.** `server/src/realtime.ts` : aucune occurrence de ping/heartbeat/isAlive ; `routes/internal.ts` — `ring-targets`/`busy-count` : `online && presence==='available' && !busy`.
- **Impact.** Appels sonnés dans le vide, file mal dimensionnée.
- **Statut.** Issue #6 (Ouvert, non corrigé).

#### B13 : Deux `syncAgentsToAsterisk` concurrents écrivent un instantané périmé ; écriture non atomique (C course, probabilité faible pour le fichier tronqué)
- **Scénario.** Admin 1 supprime X (sync lit sans X) ; admin 2 crée Y dont la lecture précède mais l'écriture suit : le dernier écrivain gagne avec l'ancien instantané. Chevauchements aussi entre `await sync` au démarrage et handler AMI `connected`. `Reload res_pjsip` peut lire le fichier entre troncature et écriture.
- **Preuve.** `server/src/asteriskSync.ts` : lecture, `await mkdir`, `writeFile` direct (pas de tmp + `rename`, contrairement aux messages d'accueil), aucun verrou.
- **Impact.** Agent désactivé qui garde son enregistrement SIP, nouvel agent qui ne peut pas s'enregistrer ; endpoints manquants, agents enregistrés éjectés.
- **Statut.** Issue #7 (Ouvert, non corrigé).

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
- **Statut.** Partiel : timeout de 10 s sur `AmiClient.action()` (issue #1, test `server/src/ami.test.ts`). Le reste (atomicité BD/Asterisk, échecs mal rapportés, crash au démarrage) reste ouvert, issue #7.

#### B16 : Pas de resynchronisation après reconnexion du WebSocket client (C)
- **Scénario.** Coupure WS de 10 s pendant la fin d'un appel : l'événement `ended_at` est perdu.
- **Preuve.** `client/src/lib/realtime.ts` : à la reconnexion, seul `onStatus(true)` ; chargements `/agents`, `/calls/live`, `/line`, `/settings`, `/calls/stats` seulement au montage de `Workspace.tsx` ; le serveur ne renvoie que la présence à la connexion.
- **Impact.** `liveCalls` garde un appel terminé : collègue « occupé » à tort, `myCall` périmé, note de fin d'appel envoyée sur le mauvais `callId`, bandeau ligne et catégories périmés.
- **Statut.** Corrigé (issue #3, pas de test dédié à `loadAll` ; l'appel de `onConnect` à chaque connexion est couvert par `realtime.test.ts`).

#### B17 : Présence en mémoire : pause perdue au redémarrage (C)
- **Scénario.** Agent en « pause » ; redémarrage de l'API ; reconnexion : `add` donne `available` par défaut. L'agent est de nouveau sonné ; le client affiche « disponible » du snapshot, sans aucun signal de la perte.
- **Preuve.** `server/src/realtime.ts` : `presence` est une `Map` simple ; défaut `'available'` à l'ajout.
- **Impact.** Appels sur un agent qui avait choisi de ne pas en recevoir.
- **Statut.** Issue #6 (Ouvert, non corrigé).

#### B18 : Claim concurrent : double Redirect (C)
- **Scénario.** Deux agents appuient « Décrocher » dans la même fenêtre : la garde (`answered`/`inMessage`) passe pour les deux, car rien n'est posé avant `await ami.action(Redirect)` ; deux Redirect successifs annulent le premier Dial `[claim]` (premier mobile coupé), les deux reçoivent `{ok:true}`. Aucun contrôle que l'agent est actif/disponible/hors communication.
- **Preuve.** `callTracker.ts` — `claim()` ; `routes/calls.ts` — `POST /calls/claim`.
- **Impact.** Appelant mal connecté ou coupé ; deux agents persuadés d'avoir l'appel.
- **Statut.** Issue #11 (Ouvert, non corrigé).

#### B19 : Fenêtres où un agent est sonnable à tort (C d'après l'ordre du code)
- **Scénario.** (a) Au Hangup : `live.delete` -> `await UPDATE` -> `getCall`+broadcast -> `getSettings()` -> `setWrapUp` : pendant ces `await`, l'agent n'est ni occupé ni en après-appel et peut être sonné. (b) `busyAgents` ne compte que les `answered` : un agent en appel sortant (`answered=false`) reste cible. (c) Dans DialEnd, `answered=true` précède la résolution de `agentId` (`await`) : fenêtre `answered && agentId == null`.
- **Preuve.** `callTracker.ts` — `handle()` Hangup/DialEnd ; `busyAgents`.
- **Impact.** Après-appel contourné, appel entrant pendant un appel sortant.
- **Statut.** Issue #6 (Ouvert, non corrigé).

#### B20 : Erreur BD dans DialEnd/Hangup : mémoire et base divergent (C)
- **Scénario.** DialEnd : `answered = true` posé avant l'UPDATE ; si l'UPDATE échoue (BD coupée, FK cf. B36), ligne `ringing`, appel ANSWERED en mémoire, puis `missed` au Hangup pour un appel répondu. Hangup : `live.delete` précède l'UPDATE ; s'il échoue, ligne sans `ended_at`, plus aucun suivi, `setWrapUp` non exécuté.
- **Preuve.** `callTracker.ts` — `handle()` : exception seulement journalisée par le listener `event`.
- **Impact.** Appels répondus comptés manqués, lignes ouvertes, pas d'après-appel.
- **Statut.** Partiel / ouvert (issue #1) : non corrigé. La file conserve l'ordre des événements mais ne rejoue ni n'annule un événement dont la requête BD a échoué ; `answered = true` est toujours posé avant l'UPDATE de DialEnd.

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
- **Statut.** Partiel (issue #5, pas de test automatisé : compilation `javac` seulement) : `onNewIntent` + `bind()` réaffichent le bon appel. La survie de l'activité au timeout de 90 s ou à une fin d'appel perdue n'est pas traitée.

#### B24 : Un 401 recharge la page en pleine communication (C)
- **Scénario.** JWT expiré : `location.reload()` sur tout 401 (plusieurs requêtes parallèles = plusieurs rechargements), sans raccrocher ni `android.onLogout()`.
- **Preuve.** `client/src/lib/api.ts` — gestion 401 ; `Workspace.tsx` — `onLogout` natif seulement via le bouton.
- **Impact.** Média WebRTC coupé sans BYE ; jeton natif Android (30 j) toujours actif : le service continue de faire sonner pour un agent « déconnecté ».
- **Statut.** Issue #12 (Ouvert, non corrigé).

#### B25 : `changeServer` Android n'efface pas la session et n'est appelé par personne (C)
- **Scénario.** Serveur mal saisi mais valide ou injoignable : pas de `onReceivedError`, `onBackPressed` -> `moveTaskToBack`, aucun menu (alors que `setup.html` le promet) : sortie seulement par effacement des données de l'appli. Si `changeServer` était branché : UNCONFIGURED + service CONNECTED à l'ancien apiBase/jeton.
- **Preuve.** `WebBridge.java` — `changeServer` (`Prefs.setServer(null)` seulement) vs `onLogout` ; client : seule occurrence = déclaration dans `client/src/lib/native.ts`.
- **Impact.** Appli inutilisable sans réinstallation après une faute de frappe.
- **Statut.** Issue #13 (Ouvert, non corrigé).

#### B26 : Intégrité de la hiérarchie des sociétés (import auto-parent, courses) (C)
- **Scénario.** Ligne d'import `Société mère = X`, `Société = X` : `company('X', null)` crée X, puis `company('X', parentId = X.id)` fait `UPDATE companies SET parent_id = $2 WHERE id = $1` avec `$1 == $2` : X devient son propre parent ; il disparaît de `buildReport` (`parent_id IS NULL`) et de `/reports`. Deux admins rendant A fils de B et B fils de A en parallèle passent tous deux la validation (lecture puis écriture sans transaction). `DELETE` d'une société avec enfant inséré entre-temps : 500 (FK RESTRICT).
- **Preuve.** `routes/import.ts` — `company()` sans contrôle `id === parentId` (cf. `routes/companies.ts` — `validate`) ; pas de CHECK en `schema.sql`.
- **Impact.** Sociétés absentes des rapports, cycles et 3 niveaux.
- **Statut.** Issue #8 (Ouvert, non corrigé).

#### B27 : Rétention : fichiers vocaux orphelins (RGPD) (C a,b ; spéculatif c voir section 6)
- **Scénario.** (a) BD d'abord, fichier ensuite : si `rm` échoue (EACCES), `voicemail_sec` est déjà NULL / la ligne supprimée et le fichier n'est jamais retenté. (b) `checkVoicemail` ne s'exécute qu'une fois, 1,5 s après le Hangup : fichier absent ou < 1 s à ce moment -> `voicemail_sec` reste NULL, message invisible dans l'UI et jamais purgé. (d) `lastPurge` posé avant l'exécution : purge échouée non retentée pendant 24 h ; aucune confirmation avant suppression irréversible (ex. 1 mois).
- **Preuve.** `server/src/retention.ts` (UPDATE/DELETE puis `rm`, erreurs journalisées) ; `callTracker.ts` — `checkVoicemail()` ; `index.ts` — `reportsTick`.
- **Impact.** Données personnelles conservées au-delà de la rétention.
- **Statut.** Issue #10 (Ouvert, non corrigé).

#### B28 : Rapports mensuels : doublons d'envoi, pas de garde de ré-entrance (C a ; b spéculatif voir section 6)
- **Scénario.** `sendMail` puis `INSERT report_sends` : si l'INSERT échoue ou le processus meurt entre les deux, le mail est parti et la société reste « non envoyée » ; `runMonthlyReports` renvoie toutes les 30 min jusqu'à réussite de l'INSERT. Activer `reportsAuto` un jour >= 2 envoie immédiatement le rapport du mois précédent à toutes les mères ; un envoi manuel annule l'automatique du mois même avec d'autres destinataires.
- **Preuve.** `server/src/reports.ts` — `runMonthlyReports()` (envoi puis écriture) ; `index.ts` — `reportsTick` sans drapeau d'exécution.
- **Impact.** Clients qui reçoivent le même rapport en boucle.
- **Statut.** Issue #10 (Ouvert, non corrigé).

#### B29 : Réglages : dernier écrivain gagne ; `PUT` partiel remet les défauts (C)
- **Scénario.** A enregistre, puis B enregistre un formulaire périmé : les changements de A sont perdus (y compris `retentionEnabled`, catégories). Un `PUT {mode:'closed'}` d'un script ou d'un ancien client Android/Desktop remet `ringSeconds`, catégories, rétention aux défauts.
- **Preuve.** `server/src/settings.ts` — `validateSettings` : `{ ...DEFAULT_SETTINGS, ...input }` ; `saveSettings` écrase le document entier ; `updated_at` sans verrou optimiste.
- **Impact.** Perte silencieuse de configuration, rétention modifiée à l'insu des admins.
- **Statut.** Issue #9 (Ouvert, non corrigé).

#### B30 : Anti-bruteforce : contournement par requêtes parallèles ; compteurs en mémoire (C)
- **Scénario.** N tentatives simultanées de login passent toutes le contrôle de verrouillage avant que le premier échec soit enregistré. Remise à zéro au redémarrage. Utilisateur inconnu : retour avant `bcrypt` => énumération par timing. `req.ip` repose sur `trustProxy: true` : si l'API est joignable sans le proxy, `X-Forwarded-For` falsifié change la clé (spéculatif, déploiement).
- **Preuve.** `server/src/routes/auth.ts` — `isLocked` avant `await bcrypt.compare`, échec enregistré après ; `Map` locale.
- **Impact.** Bruteforce de mots de passe non limité.
- **Statut.** Issue #9 (Ouvert, non corrigé).

#### B31 : Note d'appel perdue silencieusement (C)
- **Scénario.** Fin d'appel : la note est envoyée en `void api(...)` sans gestion d'échec puis `setNote('')` ; si `callIdRef` est null (événement WS `call` pas encore arrivé ou perdu), la note est effacée sans envoi. Pas de sauvegarde au démontage.
- **Preuve.** `client/src/components/PhonePanel.tsx` — gestion de fin d'appel.
- **Impact.** Texte saisi par l'agent perdu.
- **Statut.** Issue #12 (Ouvert, non corrigé).

#### B32 : LineMonitor : état inconnu perpétuel, e-mail tardif, motif ignoré (C)
- **Scénario.** (a) AMI jamais connectée au démarrage : `disconnected` jamais émis (garde `if (this.connected)`), `state.ok` reste `null`, aucun bandeau ni e-mail. (b) `notify(false)` du timer peut finir **après** le rétablissement : e-mail « coupée » avec les `since/detail` du rétablissement, `alerted = true`, alors que « rétablie » n'a pas été envoyé (fenêtre étroite). (c) `update()` ignore les changements de motif si `ok` est inchangé ; tout statut Registry != `Registered` bascule en rouge (P pour les statuts transitoires). (d) `notify(true)` sans destinataire ne remet pas `alerted` à faux.
- **Preuve.** `server/src/ami.ts` — `close` ; `server/src/lineMonitor.ts` — `update()`, `notify()`.
- **Impact.** Panne OVH non signalée, alertes trompeuses.
- **Statut.** Issue #11 (Ouvert, non corrigé).

### P3 : mineur

| ID | Titre | Conf. | Scénario et preuve | Impact | Issue |
|---|---|---|---|---|---|
| B33 | Slot de sonnerie Android unique | C | `CallNotifications.ringingLinkedId` + notification `ID_CALL` uniques : B écrase A ; si B se termine, `cancelIncoming` coupe tout alors que A sonne encore ; la fin de A ne fait rien (id != ringing) | Appel manqué sur mobile, faible probabilité | #13 |
| B34 | Désaffectation sans contrôle, id inexistant | C | `routes/calls.ts` : `assign:false` UPDATE inconditionnel (contourne le 409 sans `force`) ; assign/callback/category/notes acceptés sur tout statut ; id inexistant : `getCall` = null -> `broadcast('call', null)` ; notes -> violation FK = 500 ; id non numérique = 500 | Désaffectation du collègue, 500 | #8 |
| B35 | Fuite `yieldingCalls` | C | `routes/internal.ts` : linkedid retiré seulement si `ring-targets` est rappelé ; appelant qui raccroche pendant l'attente n'est jamais retiré, pas nettoyé au Hangup | Croissance mémoire non bornée | #11 |
| B36 | Cache `agentIds` jamais invalidé | C code, P scénario | `callTracker.ts` : cache username -> id ; base restaurée/agent recréé à la main => UPDATE `agent_id` en violation de FK (cf. B20) | Divergence BD/mémoire | #11 |
| B37 | Transferts : agent attribué et canal propriétaire | C (`agent_id` NULL) / P (transfert, dépend du Linkedid) | `endpointOf(DestChannel)` null => `agent_id` NULL écrit, agent jamais marqué occupé ; transfert aveugle externe : pas de nouvelle ligne, l'agent reste occupé et déclenche son après-appel pendant la conversation externe ; Hangup n'agit que sur le canal Uniqueid = Linkedid : ligne clôturée trop tôt | Statistiques et disponibilité faussées | #11 |
| B38 | Doublons contacts/numéros, identification non déterministe | C | `contacts.phones` indexé GIN sans unicité ; `POST /contacts` sans vérification ; import SELECT-puis-INSERT sans verrou ; `CALL_SELECT` et `/contacts/lookup` : `LIMIT 1` sans `ORDER BY` | Fiche affichée arbitraire, rapports attribués à un doublon aléatoire | #8 |
| B39 | Migration héritée ressuscite les sociétés supprimées | C | `schema.sql`, à chaque démarrage : `INSERT INTO companies ... SELECT DISTINCT trim(company) FROM contacts WHERE company_id IS NULL AND company <> ''` ; supprimer une société, redémarrer : recréée et re-liée | Suppression sans effet durable | #8 |
| B40 | Injection de configuration via `display_name` | C mécanisme (admin) | `routes/agents.ts` : seulement non vide ; `asteriskSync.ts` : écrit dans `callerid="..."` après avoir retiré les `"` ; un saut de ligne ou `;` injecte/tronque des lignes | Config PJSIP corrompue (droits admin requis) | #7 |
| B41 | Désactivation terminale, nom brûlé, zéro admin actif | C | Aucune route ne remet `active = true` ; UNIQUE `username` inclut les inactifs (409) ; bootstrap sur `count(*)` incl. inactifs ; deux admins se désactivant en parallèle passent `id !== req.user.id` ; DELETE/PUT d'un id inexistant renvoie `{ok:true}`, non numérique = 500 | Verrouillage sans SQL | #14 |
| B42 | Course sans annulation sur `lookup` | C code | `PhonePanel.tsx` : réponse d'un appel précédent écrase `lookup` ; la sonnerie prioritaire en dépend | Mauvaise fiche/sonnerie sur deux appels rapprochés | #12 |
| B43 | Toute erreur d'`invite()` présentée comme micro | C | `softphone.ts` : appel hors ligne via F9 ou `callBack` (`Workspace.tsx`) sans le garde `registered` du bouton | Diagnostic trompeur | #12 |
| B44 | Déconnexion/démontage pendant un appel sans raccrochage | C absence de traitement | `Workspace.tsx` : `void sp.stop()` ; `stop()` ne raccroche pas ni ne rejette un appel entrant ; le `setTimeout` de reconnexion teste `stopped` à l'armement | Correspondant en attente (effet SIP partiellement non vérifié) | #12 |
| B45 | Contrôles d'appel sans garde (transfert, attente) | C (transfert) | `softphone.ts` : `void this.session.refer(uri)` sans catch, double clic = plusieurs REFER ; attente : deux `invite()` simultanés, le 2e avalé | Transferts doublés sans retour UI | #12 |
| B46 | Présence sans retour d'erreur | C | `Workspace.tsx` : `void api('/presence')`, pas de mise à jour optimiste ni d'erreur visible ; présence réinitialisée à « available » après redémarrage serveur sans signal | Bouton qui semble inopérant | #6 |
| B47 | Android : pas de dédup par linkedid, Refuser sans mémoire | code C, déclencheur spéculatif | `DeclineReceiver` ignore `EXTRA_CLAIM` (refuse « l'appel courant ») ; `pendingLinkedId` jamais remis à null : un nouveau `call` ringing du même linkedid (collègue qui change catégorie/assignation, re-broadcast) reprogramme `showIncoming` | Ré-affichage d'un appel refusé | #13 |
| B48 | Android : `pendingClaim` non atomique et sans expiration | C | `WebBridge.takeClaim` lit puis met à null (thread JS) pendant que `handleIntent` écrit (thread UI) : un claim peut être perdu ; claim posé hors session consommé plus tard (appel terminé, erreur 6 s) | Prise d'appel perdue/périmée | #13 |
| B49 | Validation d'URL serveur divergente Android/Desktop (DRY) | C | Desktop `normalize_server` : `Url::parse`, http pour localhost, URL normalisée ; Android `setServer` : https exigé et sensible à la casse (« HTTPS:// » refusé), chaîne brute stockée | Comportements différents selon la plateforme | #13 |
| B50 | Android divers | C (code) | `inForeground` repasse à false sur tout `onPause` (dialogue, multi-fenêtre) : doublon ; pas de notification si appli mise en arrière-plan pendant une sonnerie web ; `pendingMicRequest` écrasé (1re `getUserMedia` jamais résolue ; `REQ_PERMS=1` partagé) ; `shouldOverrideUrlLoading` sans try/catch sur `ACTION_VIEW`, `file:` toujours autorisé ; BootReceiver exporté | Doublons, crash possible | #13 |
| B51 | Desktop : config corrompue, écriture non atomique | C code | `load_config` renvoie `Default` si JSON corrompu ; `save_config` non atomique : `global_shortcuts == None` => autostart ré-activé de force, serveur oublié ; lecture-modification-écriture de `config.json` non verrouillée ; serveur injoignable sans page d'erreur, `--minimized` : fenêtre invisible | Réglages utilisateur perdus | #13 |
| B52 | Divers API | C | `routes/settings.ts` : POST/DELETE greeting sans broadcast (indicateur périmé) ; `GET /reports?month=garbage` : `$1::timestamp` -> 500 alors que `buildReport` valide ; `wrapTimers`/présence d'agents désactivés jamais purgés | UX mineure, fuite négligeable | #8 |

---

## 5. Issues

| Issue | Titre | Bugs | Statut |
|---|---|---|---|
| #1 | Suivi d'appels : appels fantômes et courses AMI (`handle()` sérialisé, réconciliation à la reconnexion AMI) | B05, B06, B20 | Corrigé (B20 non corrigé ; B10 reporté dans #11) |
| #2 | Agent désactivé garde l'accès (API, device-token, WebSocket) | B01, B02 | Corrigé |
| #3 | Client : ligne SIP et temps réel ne se rétablissent pas (reconnexion unique, drapeau `registered`, boucle WS 4001 + backoff, pas de resynchro) | B07, B08, B11, B16 | Corrigé |
| #4 | Actions doublées non idempotentes (double « Décrocher » -> faux « Micro inaccessible », POST callback qui bascule) | B21, B22 | Corrigé |
| #5 | Android : notification fantôme après déconnexion, écran verrouillé, `IncomingCallActivity` sans `onNewIntent` | B09, B14, B23 | Corrigé (B23 partiel) |
| #6 | Présence en mémoire, pas de heartbeat WS, fenêtres de sonnerie à tort | B12, B17, B19, B46 | Ouvert, non corrigé |
| #7 | Synchro Asterisk non atomique et concurrente | B13, B15, B40 | Ouvert, non corrigé |
| #8 | Intégrité des données : import, sociétés, contacts, API appels | B26, B34, B38, B39, B52 | Ouvert, non corrigé |
| #9 | Anti-bruteforce et réglages `PUT` partiel | B29, B30 | Ouvert, non corrigé |
| #10 | Rétention RGPD et rapports mensuels | B27, B28 | Ouvert, non corrigé |
| #11 | Claim double Redirect, `yieldingCalls`, LineMonitor, cache agents, transferts, appels en cours au redémarrage de l'API | B10, B18, B32, B35, B36, B37 | Ouvert, non corrigé |
| #12 | Client : robustesse en appel (401 -> reload, note perdue, `lookup`, `invite`, déconnexion, contrôles d'appel) | B24, B31, B42, B43, B44, B45 | Ouvert, non corrigé |
| #13 | Android/Desktop : `changeServer`, slot de sonnerie, dédup, `pendingClaim`, validation d'URL, divers | B25, B33, B47, B48, B49, B50, B51 | Ouvert, non corrigé |
| #14 | Révocation des jetons au changement de mot de passe, secrets par défaut (`INTERNAL_TOKEN`...), comptes | B03, B04, B41 | Ouvert, non corrigé |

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

### 7.2 Limites restantes

- **B10** : redémarrage de l'API en cours d'appel : `live` vide, appels déjà dans Asterisk non suivis. `reconcile()` ne part que des entrées de `live` ; rattaché provisoirement à l'issue #11.
- **B20** : une erreur BD dans DialEnd/Hangup laisse mémoire et base divergentes ; la file garde l'ordre mais ne rejoue rien.
- **File** : `markAfterHours`, `toMessage` et `claim` restent hors de la file `enqueue`.
- **Réconciliation** : déclenchée seulement par l'événement AMI `connected` ; elle ne termine un appel que sur « No such channel » (pas sur une erreur de transport ni un timeout) ; pas de TTL ; un Hangup perdu sans coupure AMI n'est pas rattrapé.
- **B15** : seul le timeout d'action AMI est corrigé ; atomicité BD/Asterisk et crash au démarrage restent ouverts (issue #7).
- **B03** : les jetons survivent toujours au changement de mot de passe (issue #14) ; l'expiration du JWT n'est pas appliquée aux sockets `/ws` déjà ouvertes.
- **B24** : un 401 ou un 4001 recharge toujours la page (`expireSession`) sans raccrocher ni appeler `android.onLogout()` (issue #12).
- **B14** : si le claim échoue (aucun appel établi), le drapeau d'affichage sur l'écran verrouillé reste jusqu'à la fin d'un prochain appel.
- **B23** : l'activité d'appel entrant survit toujours au timeout de 90 s ou à une fin d'appel perdue.
- **Tests** : pas de test automatisé pour `softphone.ts`, `loadAll`, B21/B22 ni le code Android.
