import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import type { CallTracker } from '../callTracker.js';
import { CALL_SELECT, getCall, pool } from '../db.js';
import { realtime } from '../realtime.js';

type ListQuery = { filter?: 'all' | 'missed' | 'voicemail' | 'inbound' | 'outbound' | 'callback'; q?: string; limit?: string; before?: string };

export async function callRoutes(app: FastifyInstance, { tracker }: { tracker: CallTracker }) {
  app.addHook('preHandler', app.auth);

  app.get<{ Querystring: ListQuery }>('/calls', async (req) => {
    const { filter = 'all', q = '', before } = req.query;
    const where: string[] = [];
    const params: unknown[] = [];
    const p = (v: unknown) => (params.push(v), `$${params.length}`);

    if (filter === 'missed') where.push(`c.status = 'missed'`);
    if (filter === 'voicemail') where.push(`c.voicemail_sec IS NOT NULL`);
    if (filter === 'callback') where.push(`c.status = 'missed' AND c.callback_at IS NULL`);
    if (filter === 'inbound' || filter === 'outbound') where.push(`c.direction = ${p(filter)}`);
    if (q.trim()) where.push(`(c.number LIKE ${p(`%${q.replace(/\D/g, '').replace(/^0/, '')}%`)} OR ct.name ILIKE ${p(`%${q.trim()}%`)})`);
    if (before) where.push(`c.started_at < ${p(before)}`);

    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const { rows } = await pool.query(
      `${CALL_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.started_at DESC LIMIT ${limit}`,
      params,
    );
    return rows;
  });

  /** Appels en cours (au chargement de l'appli, avant les événements temps réel). */
  app.get('/calls/live', async () => {
    const ids = tracker.liveCallIds();
    if (!ids.length) return [];
    const { rows } = await pool.query(`${CALL_SELECT} WHERE c.id = ANY($1)`, [ids]);
    return rows;
  });

  app.get('/calls/stats', async () => {
    const { rows } = await pool.query(`
      SELECT count(*) FILTER (WHERE direction = 'inbound')::int                          AS inbound,
             count(*) FILTER (WHERE direction = 'inbound' AND status = 'answered')::int  AS answered,
             count(*) FILTER (WHERE status = 'missed')::int                              AS missed,
             count(*) FILTER (WHERE status = 'missed' AND callback_at IS NULL)::int      AS to_callback,
             count(*) FILTER (WHERE voicemail_sec IS NOT NULL)::int                      AS voicemails,
             COALESCE(round(avg(wait_sec) FILTER (WHERE status = 'answered' AND direction = 'inbound')), 0)::int AS avg_wait,
             COALESCE(round(avg(duration_sec) FILTER (WHERE status = 'answered')), 0)::int AS avg_duration
      FROM calls WHERE started_at >= date_trunc('day', now())`);
    return rows[0];
  });

  app.get<{ Params: { id: string } }>('/calls/:id', async (req, reply) => {
    const call = await getCall(Number(req.params.id));
    if (!call) return reply.code(404).send({ error: 'Appel introuvable' });
    const { rows: notes } = await pool.query(
      `SELECT n.*, a.display_name AS agent_name FROM call_notes n
       LEFT JOIN agents a ON a.id = n.agent_id WHERE n.call_id = $1 ORDER BY n.created_at`,
      [call.id],
    );
    return { ...call, notes };
  });

  app.post<{ Params: { id: string }; Body: { body: string } }>('/calls/:id/notes', async (req, reply) => {
    const body = String(req.body?.body ?? '').trim();
    if (!body) return reply.code(400).send({ error: 'Note vide' });
    await pool.query('INSERT INTO call_notes (call_id, agent_id, body) VALUES ($1, $2, $3)', [
      req.params.id,
      req.user.id,
      body,
    ]);
    const call = await getCall(Number(req.params.id));
    realtime.broadcast('call', call);
    return call;
  });

  /** Appli Android : prendre l'appel qui sonne (après "Décrocher" dans la notification). */
  app.post<{ Body: { linkedid: string } }>('/calls/claim', async (req, reply) => {
    const result = await tracker.claim(String(req.body?.linkedid ?? ''), req.user.username);
    if (result === 'taken') return reply.code(409).send({ error: 'Un collègue a déjà décroché' });
    if (result === 'gone') return reply.code(410).send({ error: "L'appelant a raccroché" });
    if (result === 'voicemail') return reply.code(410).send({ error: "L'appelant est déjà sur la messagerie" });
    return { ok: true };
  });

  /** Écoute du message vocal laissé par l'appelant. */
  app.get<{ Params: { id: string } }>('/calls/:id/voicemail', async (req, reply) => {
    const call = await getCall(Number(req.params.id));
    const file = call && path.join(config.voicemailDir, `${call.linkedid}.wav`);
    if (!file || !call.voicemail_sec || !(await stat(file).then(() => true, () => false))) {
      return reply.code(404).send({ error: 'Aucun message vocal' });
    }
    return reply.type('audio/wav').send(createReadStream(file));
  });

  /** Appel manqué : "je m'en occupe / c'est rappelé". */
  app.post<{ Params: { id: string } }>('/calls/:id/callback', async (req) => {
    await pool.query(
      `UPDATE calls SET callback_by = CASE WHEN callback_at IS NULL THEN $2::int END,
                        callback_at = CASE WHEN callback_at IS NULL THEN now() END
       WHERE id = $1`,
      [req.params.id, req.user.id],
    );
    const call = await getCall(Number(req.params.id));
    realtime.broadcast('call', call);
    return call;
  });
}
