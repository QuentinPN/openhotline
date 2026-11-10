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
  agentId: number | null;
  answered: boolean;
  /** L'appelant écoute l'annonce / laisse un message : plus personne ne sonne */
  inMessage?: boolean;
  /** Canal Asterisk de l'appelant (pour le rediriger vers un mobile qui décroche) */
  channel: string;
  /** Client prioritaire (société ou société mère marquée « prioritaire ») */
  priority: boolean;
  startedAt: number;
};

/** "PJSIP/alice-0000001a" -> "alice" */
const endpointOf = (channel = '') => /^PJSIP\/(.+)-[0-9a-f]+$/.exec(channel)?.[1] ?? null;

/**
 * Transforme les événements AMI en journal d'appels :
 *  - entrant : Newchannel sur le trunk OVH -> DialEnd ANSWER (qui a décroché) -> Hangup
 *  - sortant : DialBegin vers "...@ovh"   -> DialEnd ANSWER                   -> Hangup
 * Un appel est identifié par le Linkedid Asterisk (stable même après transfert).
 */
export class CallTracker {
  private live = new Map<string, LiveCall>();
  private agentIds = new Map<string, number>();
  /** Appels arrivés hors horaires (signalés par /internal/route, parfois avant leur création). */
  private afterHours = new Set<string>();

  constructor(private ami: AmiClient) {}

  /** File d'exécution : les événements AMI sont traités strictement dans l'ordre (pas de courses entre eux). */
  private queue: Promise<void> = Promise.resolve();

  start() {
    this.ami.on('event', (e: AmiMessage) => {
      this.enqueue(() => this.handle(e), { event: e.Event, linkedid: e.Linkedid });
    });
    // Après une coupure AMI, des Hangup ont pu être manqués : on resynchronise les appels en cours
    this.ami.on('connected', () => this.enqueue(() => this.reconcile(), { event: 'reconcile' }));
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
    for (const [linkedid, call] of [...this.live.entries()]) {
      const res = await this.ami.action({ Action: 'Status', Channel: call.channel });
      if (res.Response === 'Error' && /no such channel/i.test(res.Message ?? '')) {
        log.warn('Appel fantôme terminé après reconnexion AMI', { linkedid, callId: call.id });
        await this.finalize(linkedid, call);
      }
    }
  }

  /** Agents en communication ou en temps après appel (exclus de la sonnerie hotline). */
  busyAgents(agentIds: number[] = []): Set<number> {
    const set = new Set<number>(agentIds.filter((id) => realtime.inWrapUp(id)));
    for (const c of this.live.values()) if (c.answered && c.agentId) set.add(c.agentId);
    return set;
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
  private async checkVoicemail(callId: number, linkedid: string) {
    try {
      const { size } = await stat(path.join(config.voicemailDir, `${linkedid}.wav`));
      const seconds = Math.round((size - 44) / 16000); // WAV 8 kHz, 16 bits, mono
      if (seconds < 1) return; // raccroché au bip
      log.info('Message vocal enregistré', { linkedid, callId, seconds });
      await pool.query('UPDATE calls SET voicemail_sec = $2 WHERE id = $1', [callId, seconds]);
      realtime.broadcast('call', await getCall(callId));
    } catch {
      /* pas de message */
    }
  }

  liveCallIds() {
    return [...this.live.values()].map((c) => c.id);
  }

  private async agentId(username: string | null) {
    if (!username) return null;
    if (this.agentIds.has(username)) return this.agentIds.get(username)!;
    const { rows } = await pool.query('SELECT id FROM agents WHERE username = $1', [username]);
    if (rows[0]) this.agentIds.set(username, rows[0].id);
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
    const res = await this.ami.action({ Action: 'Redirect', Channel: call.channel, Context: 'claim', Exten: username, Priority: '1' });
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

  /** Fin d'un appel (Hangup ou reconcile) : mise à jour en base, temps après appel, message vocal. */
  private async finalize(linkedid: string, call: LiveCall, e: AmiMessage = {}) {
    this.live.delete(linkedid);
    log.info('Fin d’appel', { linkedid, callId: call.id, answered: call.answered, cause: e.Cause, causeText: e['Cause-txt'] });
    await pool.query(
      `UPDATE calls SET ended_at = now(),
         status = CASE WHEN answered_at IS NOT NULL THEN 'answered'
                       WHEN direction = 'inbound' THEN 'missed' ELSE 'failed' END,
         wait_sec = COALESCE(wait_sec, EXTRACT(EPOCH FROM now() - started_at)::int),
         duration_sec = CASE WHEN answered_at IS NOT NULL
                             THEN EXTRACT(EPOCH FROM now() - answered_at)::int ELSE 0 END
       WHERE id = $1`,
      [call.id],
    );
    realtime.broadcast('call', await getCall(call.id));
    // Temps après appel : l'agent ne sonne pas tout de suite, le temps de finir sa note
    if (call.answered && call.agentId) {
      realtime.setWrapUp(call.agentId, (await getSettings()).wrapUpSeconds);
    }
    // Laisse à Asterisk le temps de finaliser le fichier enregistré
    if (call.direction === 'inbound' && !call.answered) {
      setTimeout(() => void this.checkVoicemail(call.id, linkedid), 1500);
    }
  }

  private async handle(e: AmiMessage) {
    switch (e.Event) {
      case 'Newchannel': {
        // Premier canal d'un appel arrivant par le trunk OVH
        // Appel arrivant de la ligne (état "Ring"), pas un appel lancé par Asterisk vers OVH
        if (e.Uniqueid === e.Linkedid && endpointOf(e.Channel) === 'ovh' && e.ChannelStateDesc === 'Ring') {
          await this.create(e.Linkedid, 'inbound', normalizeNumber(e.CallerIDNum), null, e.Channel);
        }
        break;
      }
      case 'DialBegin': {
        if (this.live.has(e.Linkedid)) log.info(`Sonnerie envoyée à ${e.DestChannel}`, { linkedid: e.Linkedid, dest: e.DestChannel, dialString: e.DialString });
        const m = /^(.+)@ovh$/.exec(e.DialString ?? '');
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
        if (!call || call.answered || e.DialStatus !== 'ANSWER') break;
        call.answered = true;
        if (call.direction === 'inbound') {
          call.agentId = await this.agentId(endpointOf(e.DestChannel));
        }
        await pool.query(
          `UPDATE calls SET status = 'answered', answered_at = now(), agent_id = $2,
             wait_sec = EXTRACT(EPOCH FROM now() - started_at)::int
           WHERE id = $1`,
          [call.id, call.agentId],
        );
        log.info('Appel décroché', { linkedid: e.Linkedid, callId: call.id, agentId: call.agentId, by: e.DestChannel });
        realtime.broadcast('call', await getCall(call.id));
        break;
      }
      case 'ContactStatus': {
        // Appareil d'un agent qui se connecte / se déconnecte de la ligne (navigateur, appli Windows, mobile)
        log.info(`Ligne de ${e.AOR} : ${e.ContactStatus}`, { aor: e.AOR, status: e.ContactStatus, uri: e.URI, userAgent: e.UserAgent });
        break;
      }
      case 'Hangup': {
        const call = this.live.get(e.Linkedid);
        if (!call || e.Uniqueid !== e.Linkedid) break;
        await this.finalize(e.Linkedid, call, e);
        break;
      }
    }
  }
}
