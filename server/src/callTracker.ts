import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { AmiClient, AmiMessage } from './ami.js';
import { config } from './config.js';
import { getCall, pool } from './db.js';
import { normalizeNumber } from './phone.js';
import { realtime } from './realtime.js';

type LiveCall = {
  id: number;
  direction: 'inbound' | 'outbound';
  agentId: number | null;
  answered: boolean;
  /** L'appelant écoute l'annonce / laisse un message : plus personne ne sonne */
  inMessage?: boolean;
  /** Canal Asterisk de l'appelant (pour le rediriger vers un mobile qui décroche) */
  channel: string;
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

  start() {
    this.ami.on('event', (e: AmiMessage) => {
      this.handle(e).catch((err) => console.error('[calls]', err));
    });
  }

  /** Agents actuellement en communication (exclus de la sonnerie hotline). */
  busyAgents(): Set<number> {
    const set = new Set<number>();
    for (const c of this.live.values()) if (c.answered && c.agentId) set.add(c.agentId);
    return set;
  }

  async markAfterHours(linkedid: string) {
    const call = this.live.get(linkedid);
    if (!call) {
      this.afterHours.add(linkedid);
      setTimeout(() => this.afterHours.delete(linkedid), 60_000);
      return;
    }
    await pool.query('UPDATE calls SET after_hours = true WHERE id = $1', [call.id]);
    realtime.broadcast('call', await getCall(call.id));
  }

  /** Asterisk passe l'appel sur l'annonce et la messagerie : il est manqué, même s'il n'est pas encore raccroché. */
  async toMessage(linkedid: string) {
    const call = this.live.get(linkedid);
    if (!call || call.answered || call.inMessage) return;
    call.inMessage = true;
    await pool.query(`UPDATE calls SET status = 'missed' WHERE id = $1 AND status = 'ringing'`, [call.id]);
    realtime.broadcast('call', await getCall(call.id));
  }

  /** Message vocal enregistré par Asterisk (Record) : <voicemailDir>/<linkedid>.wav */
  private async checkVoicemail(callId: number, linkedid: string) {
    try {
      const { size } = await stat(path.join(config.voicemailDir, `${linkedid}.wav`));
      const seconds = Math.round((size - 44) / 16000); // WAV 8 kHz, 16 bits, mono
      if (seconds < 1) return; // raccroché au bip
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
    return res.Response === 'Success' ? 'ok' : 'gone';
  }

  private async create(linkedid: string, direction: LiveCall['direction'], number: string | null, agentId: number | null, channel: string) {
    const { rows } = await pool.query(
      `INSERT INTO calls (linkedid, direction, number, agent_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (linkedid) DO NOTHING RETURNING id`,
      [linkedid, direction, number, agentId],
    );
    if (!rows[0]) return;
    this.live.set(linkedid, { id: rows[0].id, direction, agentId, answered: false, channel });
    if (this.afterHours.delete(linkedid)) {
      await pool.query('UPDATE calls SET after_hours = true WHERE id = $1', [rows[0].id]);
    }
    realtime.broadcast('call', await getCall(rows[0].id));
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
        realtime.broadcast('call', await getCall(call.id));
        break;
      }
      case 'Hangup': {
        const call = this.live.get(e.Linkedid);
        if (!call || e.Uniqueid !== e.Linkedid) break;
        this.live.delete(e.Linkedid);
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
        // Laisse à Asterisk le temps de finaliser le fichier enregistré
        if (call.direction === 'inbound' && !call.answered) {
          setTimeout(() => void this.checkVoicemail(call.id, e.Linkedid), 1500);
        }
        break;
      }
    }
  }
}
