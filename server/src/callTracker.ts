import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { AmiClient, AmiMessage } from './ami.js';
import { config } from './config.js';
import { getCall, pool } from './db.js';
import { normalizeNumber } from './phone.js';
import { realtime } from './realtime.js';
import { moduleLog } from './log.js';
import { getSettings } from './settings.js';

const log = moduleLog('calls');

type LiveCall = {
  id: number;
  direction: 'inbound' | 'outbound';
  /** Agent qui tient l'appel en ce moment (celui qui a décroché, puis le destinataire d'un transfert) */
  agentId: number | null;
  answered: boolean;
  /** L'appelant écoute l'annonce / laisse un message : plus personne ne sonne */
  inMessage?: boolean;
  /** Un « Décrocher » mobile est en cours (Redirect envoyé) : les suivants sont refusés */
  claiming?: boolean;
  /** Canal Asterisk de l'appelant (pour le rediriger vers un mobile qui décroche) */
  channel: string;
  /** Client prioritaire (société ou société mère marquée « prioritaire ») */
  priority: boolean;
  startedAt: number;
};

/** Délais (ms) des nouvelles vérifications du message vocal si le fichier n'est pas encore là */
const VOICEMAIL_RETRY_MS = [5_000, 20_000];

/** Intervalle de la nouvelle tentative des fins d'appel dont l'écriture en base a échoué (l'appel resterait suivi sinon) */
const FINALIZE_RETRY_MS = 5 * 60_000;

/** "PJSIP/alice-0000001a" -> "alice" */
const endpointOf = (channel = '') => /^PJSIP\/(.+)-[0-9a-f]+$/.exec(channel)?.[1] ?? null;

/**
 * Transforme les événements AMI en journal d'appels :
 *  - entrant : Newchannel sur le trunk SIP -> DialEnd ANSWER (qui a décroché) -> Hangup
 *  - sortant : DialBegin vers "...@trunk" -> DialEnd ANSWER                   -> Hangup
 * Un appel est identifié par le Linkedid Asterisk (stable même après transfert).
 */
export class CallTracker {
  private live = new Map<string, LiveCall>();
  /** Appels qui patientent pour laisser passer un appel prioritaire ou plus ancien (purgés à la fin de l'appel). */
  readonly yielding = new Set<string>();
  /** Appels vus par CoreShowChannels après une (re)connexion AMI ; null hors restauration. */
  private restoring: Set<string> | null = null;
  /** Appels arrivés hors horaires (signalés par /internal/route, parfois avant leur création). */
  private afterHours = new Set<string>();
  /** Appels dont finalize a échoué (erreur DB) : retentés périodiquement tant qu'ils sont dans `live`. */
  private finalizeFailed = new Set<string>();
  private retryTimer?: NodeJS.Timeout;

  constructor(private ami: AmiClient) {}

  /** File d'exécution : les événements AMI sont traités strictement dans l'ordre (pas de courses entre eux). */
  private queue: Promise<void> = Promise.resolve();

  start() {
    this.ami.on('event', (e: AmiMessage) => {
      this.enqueue(() => this.handle(e), { event: e.Event, linkedid: e.Linkedid });
    });
    // Après une coupure AMI, des Hangup ont pu être manqués : on resynchronise les appels en cours
    this.ami.on('connected', () => this.enqueue(() => this.reconcile(), { event: 'reconcile' }));
    // Un finalize échoué (erreur DB) laisse l'appel dans `live` : on le retente périodiquement, via la file
    // (pas de reconcile ici : `call.channel` n'est pas mis à jour après un transfert, un appel en cours serait terminé à tort)
    this.retryTimer = setInterval(() => this.enqueue(() => this.retryFinalize(), { event: 'finalize-retry' }), FINALIZE_RETRY_MS);
    this.retryTimer.unref();
  }

  stop() {
    clearInterval(this.retryTimer);
  }

  private enqueue(task: () => Promise<void>, ctx: Record<string, unknown>) {
    this.queue = this.queue.then(task).catch((err) => log.error('Erreur de suivi d’appel', { error: String(err?.stack ?? err), ...ctx }));
  }

  /** Résolu quand tous les événements en file ont été traités (tests). */
  idle() {
    return this.queue;
  }

  /** Après reconnexion AMI : termine les appels dont le canal n'existe plus (pas sur une simple erreur de transport). */
  private async reconcile() {
    this.restoring = new Set();
    await this.ami.action({ Action: 'CoreShowChannels' }); // les canaux arrivent en événements CoreShowChannel
    for (const [linkedid, call] of [...this.live.entries()]) {
      const res = await this.ami.action({ Action: 'Status', Channel: call.channel });
      if (res.Response === 'Error' && /no such channel/i.test(res.Message ?? '')) {
        log.warn('Appel fantôme terminé après reconnexion AMI', { linkedid, callId: call.id });
        await this.finalize(linkedid, call);
      }
    }
  }

  /** Retente les finalize échoués pour les appels encore suivis (l'UPDATE de fin est rejouable sans effet de bord). */
  private async retryFinalize() {
    for (const linkedid of [...this.finalizeFailed]) {
      const call = this.live.get(linkedid);
      try {
        if (call) await this.finalize(linkedid, call);
        this.finalizeFailed.delete(linkedid);
      } catch (err) {
        // reste dans finalizeFailed (retenté au prochain tick) ; les appels suivants sont traités
        log.error('Échec de la finalisation retentée', { error: String((err as Error)?.stack ?? err), linkedid });
      }
    }
  }

  /** Agents en communication ou en temps après appel (exclus de la sonnerie hotline). */
  busyAgents(agentIds: number[] = []): Set<number> {
    const set = new Set<number>(agentIds.filter((id) => realtime.inWrapUp(id)));
    // Appel sortant : l'agent est occupé dès qu'il compose, avant même le décroché
    for (const c of this.live.values()) if ((c.answered || c.direction === 'outbound') && c.agentId) set.add(c.agentId);
    return set;
  }

  /**
   * Transfert : `username` (agent) devient le détenteur de l'appel (last_agent_id) ; agent_id reste le premier à avoir décroché.
   * Destinataire inconnu (externe, trunk) ou appel non décroché : ignoré.
   */
  private async transferTo(linkedid: string | undefined, username: string | null) {
    const call = linkedid ? this.live.get(linkedid) : undefined;
    if (!call || !call.answered) return;
    const agentId = await this.agentId(username);
    if (!agentId || agentId === call.agentId) return;
    await pool.query('UPDATE calls SET last_agent_id = $2 WHERE id = $1', [call.id, agentId]);
    log.info('Appel transféré', { linkedid, callId: call.id, from: call.agentId, to: agentId });
    call.agentId = agentId;
    realtime.broadcast('call', await getCall(call.id));
  }

  /** Appels entrants qui attendent un agent (sonnerie ou file d'attente). */
  private waiting() {
    return [...this.live.entries()].filter(([, c]) => c.direction === 'inbound' && !c.answered && !c.inMessage);
  }

  /**
   * File d'attente équitable : un appel laisse passer ceux qui sont devant lui (clients prioritaires,
   * puis les plus anciens) tant qu'il n'y a pas assez d'agents libres pour tout le monde.
   */
  mustWait(linkedid: string, freeAgents: number) {
    const me = this.live.get(linkedid);
    if (!me || freeAgents === 0) return false;
    const ahead = this.waiting().filter(
      ([id, c]) => id !== linkedid && ((c.priority && !me.priority) || (c.priority === me.priority && c.startedAt < me.startedAt)),
    ).length;
    return ahead >= freeAgents;
  }

  async markAfterHours(linkedid: string) {
    const call = this.live.get(linkedid);
    if (!call) {
      this.afterHours.add(linkedid);
      setTimeout(() => this.afterHours.delete(linkedid), 60_000);
      return;
    }
    await pool.query('UPDATE calls SET after_hours = true WHERE id = $1', [call.id]);
    log.info('Appel hors horaires', { linkedid, callId: call.id });
    realtime.broadcast('call', await getCall(call.id));
  }

  /** Asterisk passe l'appel sur l'annonce et la messagerie : il est manqué, même s'il n'est pas encore raccroché. */
  async toMessage(linkedid: string) {
    const call = this.live.get(linkedid);
    if (!call || call.answered || call.inMessage) return;
    call.inMessage = true;
    log.info('Appel envoyé sur l’annonce / la messagerie (personne n’a décroché)', { linkedid, callId: call.id });
    await pool.query(`UPDATE calls SET status = 'missed' WHERE id = $1 AND status = 'ringing'`, [call.id]);
    realtime.broadcast('call', await getCall(call.id));
  }

  /** Message vocal enregistré par Asterisk (Record) : <voicemailDir>/<linkedid>.wav */
  private async checkVoicemail(callId: number, linkedid: string, attempt = 0) {
    try {
      const { size } = await stat(path.join(config.voicemailDir, `${linkedid}.wav`));
      const seconds = Math.round((size - 44) / 16000); // WAV 8 kHz, 16 bits, mono
      if (seconds < 1) throw new Error('fichier vide'); // en cours de finalisation, ou raccroché au bip
      log.info('Message vocal enregistré', { linkedid, callId, seconds });
      await pool.query('UPDATE calls SET voicemail_sec = $2 WHERE id = $1', [callId, seconds]);
      realtime.broadcast('call', await getCall(callId));
    } catch {
      // Fichier absent ou pas encore finalisé : on retente quelques fois (sinon message invisible et jamais purgé)
      if (attempt < VOICEMAIL_RETRY_MS.length) {
        setTimeout(() => void this.checkVoicemail(callId, linkedid, attempt + 1), VOICEMAIL_RETRY_MS[attempt]);
      }
    }
  }

  liveCallIds() {
    return [...this.live.values()].map((c) => c.id);
  }

  /** Pas de cache : un agent recréé / base restaurée donnerait un id périmé (violation de clé étrangère). */
  private async agentId(username: string | null) {
    if (!username) return null;
    const { rows } = await pool.query('SELECT id FROM agents WHERE username = $1', [username]);
    return rows[0]?.id ?? null;
  }

  /**
   * Appli Android : l'agent a appuyé sur "Décrocher" dans la notification et son appli vient
   * de se connecter. On redirige l'appelant vers lui (contexte [claim] d'extensions.conf).
   */
  async claim(linkedid: string, username: string): Promise<'ok' | 'gone' | 'taken' | 'voicemail'> {
    const call = this.live.get(linkedid);
    if (!call || call.direction !== 'inbound') return 'gone';
    if (call.answered) return 'taken';
    if (call.inMessage) return 'voicemail';
    if (call.claiming) return 'taken'; // un autre agent est déjà en train de décrocher : un seul Redirect
    call.claiming = true;
    const res = await this.ami.action({ Action: 'Redirect', Channel: call.channel, Context: 'claim', Exten: username, Priority: '1' });
    if (res.Response !== 'Success') call.claiming = false;
    log.info('Appel pris depuis le mobile', { linkedid, agent: username, result: res.Response, reason: res.Message });
    return res.Response === 'Success' ? 'ok' : 'gone';
  }

  private async create(linkedid: string, direction: LiveCall['direction'], number: string | null, agentId: number | null, channel: string) {
    const { rows } = await pool.query(
      `INSERT INTO calls (linkedid, direction, number, agent_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (linkedid) DO NOTHING RETURNING id`,
      [linkedid, direction, number, agentId],
    );
    if (!rows[0]) return;
    if (this.afterHours.delete(linkedid)) {
      await pool.query('UPDATE calls SET after_hours = true WHERE id = $1', [rows[0].id]);
    }
    const call = await getCall(rows[0].id);
    this.live.set(linkedid, { id: rows[0].id, direction, agentId, answered: false, channel, priority: !!call?.priority, startedAt: Date.now() });
    log.info(direction === 'inbound' ? 'Appel entrant' : 'Appel sortant', {
      linkedid, callId: rows[0].id, number, agentId, channel, priority: !!call?.priority, contact: call?.contact_name, company: call?.contact_company,
    });
    realtime.broadcast('call', call);
  }

  /** Clôt la ligne en base (durée, statut) : partagé par la fin d'appel et les appels orphelins d'avant un redémarrage. */
  private closeRow(id: number) {
    return pool.query(
      `UPDATE calls SET ended_at = now(),
         status = CASE WHEN answered_at IS NOT NULL THEN 'answered'
                       WHEN direction = 'inbound' THEN 'missed' ELSE 'failed' END,
         wait_sec = COALESCE(wait_sec, EXTRACT(EPOCH FROM now() - started_at)::int),
         duration_sec = CASE WHEN answered_at IS NOT NULL
                             THEN EXTRACT(EPOCH FROM now() - answered_at)::int ELSE 0 END
       WHERE id = $1`,
      [id],
    );
  }

  /**
   * Après (re)démarrage : réintègre un appel encore présent dans Asterisk (canal de l'appelant) dont la ligne est ouverte en base,
   * pour suivre sa fin et garder l'agent occupé.
   */
  private async restoreChannel(e: AmiMessage) {
    this.restoring?.add(e.Linkedid);
    if (e.Uniqueid !== e.Linkedid || this.live.has(e.Linkedid)) return;
    const { rows } = await pool.query(
      'SELECT id, direction, agent_id, last_agent_id, answered_at FROM calls WHERE linkedid = $1 AND ended_at IS NULL',
      [e.Linkedid],
    );
    const row = rows[0];
    if (!row) return;
    const full = await getCall(row.id);
    this.live.set(e.Linkedid, {
      id: row.id, direction: row.direction, agentId: row.last_agent_id ?? row.agent_id, answered: row.answered_at !== null,
      channel: e.Channel, priority: !!full?.priority, startedAt: Date.now(),
    });
    log.info('Appel en cours retrouvé après redémarrage', { linkedid: e.Linkedid, callId: row.id });
  }

  /** Fin de CoreShowChannels : les lignes ouvertes dont le canal a disparu sont closes (durée calculée). */
  private async closeOrphans() {
    const seen = this.restoring;
    this.restoring = null;
    if (!seen) return;
    const { rows } = await pool.query('SELECT id, linkedid FROM calls WHERE ended_at IS NULL');
    for (const r of rows) {
      if (seen.has(r.linkedid) || this.live.has(r.linkedid)) continue;
      log.warn('Appel orphelin clos après redémarrage', { linkedid: r.linkedid, callId: r.id });
      await this.closeRow(r.id);
      realtime.broadcast('call', await getCall(r.id));
    }
  }

  /** Fin d'un appel (Hangup ou reconcile) : mise à jour en base, temps après appel, message vocal. */
  private async finalize(linkedid: string, call: LiveCall, e: AmiMessage = {}) {
    log.info('Fin d’appel', { linkedid, callId: call.id, answered: call.answered, cause: e.Cause, causeText: e['Cause-txt'] });
    // Tout ce qui est asynchrone passe avant le retrait de `live` : l'agent reste « occupé » sans trou,
    // et si la base échoue l'appel reste suivi (repris à la reconnexion AMI) au lieu d'être perdu
    let wrapUp = 0;
    try {
      if (call.answered && call.agentId) wrapUp = (await getSettings()).wrapUpSeconds;
      await this.closeRow(call.id);
    } catch (err) {
      this.finalizeFailed.add(linkedid); // retenté par le timer (retryFinalize)
      throw err;
    }
    this.live.delete(linkedid);
    this.yielding.delete(linkedid);
    // Temps après appel : l'agent ne sonne pas tout de suite, le temps de finir sa note
    if (call.answered && call.agentId) realtime.setWrapUp(call.agentId, wrapUp);
    realtime.broadcast('call', await getCall(call.id));
    // Laisse à Asterisk le temps de finaliser le fichier enregistré
    if (call.direction === 'inbound' && !call.answered) {
      setTimeout(() => void this.checkVoicemail(call.id, linkedid), 1500);
    }
  }

  private async handle(e: AmiMessage) {
    switch (e.Event) {
      case 'Newchannel': {
        // Premier canal d'un appel arrivant par le trunk SIP
        // Appel arrivant de la ligne (état "Ring"), pas un appel lancé par Asterisk vers l'opérateur
        if (e.Uniqueid === e.Linkedid && endpointOf(e.Channel) === 'trunk' && e.ChannelStateDesc === 'Ring') {
          await this.create(e.Linkedid, 'inbound', normalizeNumber(e.CallerIDNum), null, e.Channel);
        }
        break;
      }
      case 'DialBegin': {
        if (this.live.has(e.Linkedid)) log.info(`Sonnerie envoyée à ${e.DestChannel}`, { linkedid: e.Linkedid, dest: e.DestChannel, dialString: e.DialString });
        const m = /^(.+)@trunk$/.exec(e.DialString ?? '');
        // Sans canal appelant (appel lancé par Asterisk lui-même) : pas un appel d'agent
        if (m && e.Channel && e.Linkedid && !this.live.has(e.Linkedid)) {
          const agentId = await this.agentId(endpointOf(e.Channel));
          await this.create(e.Linkedid, 'outbound', normalizeNumber(m[1]), agentId, e.Channel);
        }
        break;
      }
      case 'DialEnd': {
        const call = this.live.get(e.Linkedid);
        // Résultat de la sonnerie sur chaque appareil : ANSWER, NOANSWER, BUSY, CHANUNAVAIL, CANCEL…
        // (diagnostic « ça a sonné chez moi ? » : à rapprocher des journaux de l'appli)
        if (call) log.info(`Sonnerie terminée sur ${e.DestChannel} : ${e.DialStatus}`, { linkedid: e.Linkedid, dest: e.DestChannel, status: e.DialStatus });
        if (call?.answered && e.DialStatus === 'ANSWER') {
          // Déjà décroché : un autre agent qui répond sur le même appel en est le nouveau détenteur (transfert)
          await this.transferTo(e.Linkedid, endpointOf(e.DestChannel));
          break;
        }
        if (!call || call.answered || e.DialStatus !== 'ANSWER') break;
        // L'agent est résolu avant de marquer l'appel décroché (pas de fenêtre « répondu sans agent »)
        const agentId = call.direction === 'inbound' ? await this.agentId(endpointOf(e.DestChannel)) : call.agentId;
        const previous = call.agentId;
        call.answered = true;
        call.agentId = agentId ?? previous;
        try {
          // COALESCE : un destinataire non résolu (transfert externe…) n'efface pas l'agent déjà connu
          await pool.query(
            `UPDATE calls SET status = 'answered', answered_at = now(), agent_id = COALESCE($2, agent_id), last_agent_id = COALESCE($2, agent_id),
               wait_sec = EXTRACT(EPOCH FROM now() - started_at)::int
             WHERE id = $1`,
            [call.id, call.agentId],
          );
        } catch (err) {
          // La base est restée « sonnerie » : la mémoire ne doit pas dire « décroché »
          call.answered = false;
          call.agentId = previous;
          throw err;
        }
        log.info('Appel décroché', { linkedid: e.Linkedid, callId: call.id, agentId: call.agentId, by: e.DestChannel });
        realtime.broadcast('call', await getCall(call.id));
        break;
      }
      // Transferts (Asterisk 18+) : à l'aveugle vers une extension (= nom d'agent), ou accompagné vers le canal de l'agent consulté
      case 'BlindTransfer': {
        if (e.Result === 'Success') await this.transferTo(e.TransfereeLinkedid, e.Extension ?? null);
        break;
      }
      case 'AttendedTransfer': {
        if (e.Result === 'Success') await this.transferTo(e.TransfereeLinkedid, endpointOf(e.TransferTargetChannel));
        break;
      }
      case 'ContactStatus': {
        // Appareil d'un agent qui se connecte / se déconnecte de la ligne (navigateur, appli Windows, mobile)
        log.info(`Ligne de ${e.AOR} : ${e.ContactStatus}`, { aor: e.AOR, status: e.ContactStatus, uri: e.URI, userAgent: e.UserAgent });
        break;
      }
      case 'CoreShowChannel':
        await this.restoreChannel(e);
        break;
      case 'CoreShowChannelsComplete':
        await this.closeOrphans();
        break;
      case 'Hangup': {
        const call = this.live.get(e.Linkedid);
        if (!call || e.Uniqueid !== e.Linkedid) break;
        await this.finalize(e.Linkedid, call, e);
        break;
      }
    }
  }
}
