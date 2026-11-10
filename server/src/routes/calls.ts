import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import type { CallTracker } from '../callTracker.js';
import { CALL_SELECT, getCall, pool } from '../db.js';
import { FOLLOW_UP_ERROR, FOLLOW_UP_SQL } from '../followUp.js';
import { parseId } from '../ids.js';
import { realtime } from '../realtime.js';
import { getSettings } from '../settings.js';

type ListQuery = {
  filter?: 'all' | 'missed' | 'voicemail' | 'inbound' | 'outbound' | 'callback' | 'mine';
  q?: string;
  category?: string;
  limit?: string;
  before?: string;
};

/** Distingue « appel non éligible » d'un conflit de prise en charge après un UPDATE sans effet. */
async function isFollowUpEligible(id: number) {
  const { rows } = await pool.query(`SELECT 1 FROM calls WHERE id = $1 AND ${FOLLOW_UP_SQL}`, [id]);
  return !!rows[0];
}

/** Appel à jour, diffusé aux autres clients puis renvoyé. */
async function publishCall(id: number) {
  const call = await getCall(id);
  realtime.broadcast('call', call);
  return call;
}

export async function callRoutes(app: FastifyInstance, { tracker }: { tracker: CallTracker }) {
  app.addHook('preHandler', app.auth);
  // Identifiant d'appel non numérique : 404 plutôt qu'une erreur SQL (500)
  app.addHook('preHandler', async (req, reply) => {
    const id = (req.params as { id?: string } | undefined)?.id;
    if (id !== undefined && parseId(id) === null) return reply.code(404).send({ error: 'Appel introuvable' });
  });

  app.get<{ Querystring: ListQuery }>('/calls', async (req) => {
    const { filter = 'all', q = '', before } = req.query;
    const where: string[] = [];
    const params: unknown[] = [];
    const p = (v: unknown) => (params.push(v), `$${params.length}`);

    if (filter === 'missed') where.push(`c.status = 'missed'`);
    if (filter === 'voicemail') where.push(`c.voicemail_sec IS NOT NULL`);
    if (filter === 'callback') where.push(`c.status = 'missed' AND c.callback_at IS NULL`);
    if (filter === 'mine') where.push(`c.assigned_to = ${p(req.user.id)} AND c.callback_at IS NULL`);
    if (req.query.category) where.push(`c.category = ${p(req.query.category)}`);
    if (filter === 'inbound' || filter === 'outbound') where.push(`c.direction = ${p(filter)}`);
    if (q.trim()) {
      const digits = q.replace(/\D/g, '').replace(/^0/, '');
      const text = p(`%${q.trim()}%`);
      where.push(`(${digits.length >= 3 ? `c.number LIKE ${p(`%${digits}%`)} OR ` : ''}ct.name ILIKE ${text} OR co.name ILIKE ${text}
        OR EXISTS (SELECT 1 FROM call_notes n WHERE n.call_id = c.id AND n.body ILIKE ${text}))`);
    }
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
    const { timezone } = await getSettings();
    const { rows } = await pool.query(`
      SELECT count(*) FILTER (WHERE direction = 'inbound')::int                          AS inbound,
             count(*) FILTER (WHERE direction = 'inbound' AND status = 'answered')::int  AS answered,
             count(*) FILTER (WHERE status = 'missed')::int                              AS missed,
             count(*) FILTER (WHERE status = 'missed' AND callback_at IS NULL)::int      AS to_callback,
             count(*) FILTER (WHERE voicemail_sec IS NOT NULL)::int                      AS voicemails,
             COALESCE(round(avg(wait_sec) FILTER (WHERE status = 'answered' AND direction = 'inbound')), 0)::int AS avg_wait,
             COALESCE(round(avg(duration_sec) FILTER (WHERE status = 'answered')), 0)::int AS avg_duration
      FROM calls WHERE started_at >= date_trunc('day', now() AT TIME ZONE $1) AT TIME ZONE $1`, [timezone]);
    return rows[0];
  });

  /** Tableau de bord : indicateurs sur une période (jours glissants, fuseau de la hotline). */
  app.get<{ Querystring: { days?: string } }>('/stats', async (req) => {
    const { timezone } = await getSettings();
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 366);
    const range = [timezone, days];
    const scope = `c.started_at >= (date_trunc('day', now() AT TIME ZONE $1) - ($2::int - 1) * interval '1 day') AT TIME ZONE $1`;

    // Appels entrants rattachés à une société (contact ou standard), pour « qui appelle le plus »
    const callers = `(${CALL_SELECT} WHERE c.direction = 'inbound' AND ${scope}) x`;
    const [kpis, byDay, byHour, byAgent, byCategory, topGroups, topCompanies, topContacts] = await Promise.all([
      pool.query(
        `SELECT count(*) FILTER (WHERE direction = 'inbound')::int                                   AS inbound,
                count(*) FILTER (WHERE direction = 'inbound' AND status = 'answered')::int           AS answered,
                count(*) FILTER (WHERE direction = 'inbound' AND status = 'missed' AND NOT after_hours)::int AS missed,
                count(*) FILTER (WHERE after_hours)::int                                             AS after_hours,
                count(*) FILTER (WHERE voicemail_sec IS NOT NULL)::int                               AS voicemails,
                count(*) FILTER (WHERE direction = 'outbound')::int                                  AS outbound,
                count(*) FILTER (WHERE status = 'missed' AND callback_at IS NULL)::int               AS to_callback,
                COALESCE(round(avg(wait_sec) FILTER (WHERE direction = 'inbound' AND status = 'answered')), 0)::int AS avg_wait,
                COALESCE(round(avg(duration_sec) FILTER (WHERE status = 'answered')), 0)::int        AS avg_duration,
                COALESCE(round(avg(EXTRACT(EPOCH FROM callback_at - started_at) / 60)
                  FILTER (WHERE callback_at IS NOT NULL)), 0)::int                                   AS avg_callback_min
         FROM calls c WHERE ${scope}`,
        range,
      ),
      pool.query(
        `SELECT to_char(d, 'YYYY-MM-DD') AS day,
                count(c.id) FILTER (WHERE c.direction = 'inbound' AND c.status = 'answered')::int AS answered,
                count(c.id) FILTER (WHERE c.direction = 'inbound' AND c.status = 'missed')::int   AS missed
         FROM generate_series(date_trunc('day', now() AT TIME ZONE $1) - ($2::int - 1) * interval '1 day',
                              date_trunc('day', now() AT TIME ZONE $1), interval '1 day') d
         LEFT JOIN calls c ON date_trunc('day', c.started_at AT TIME ZONE $1) = d
         GROUP BY d ORDER BY d`,
        range,
      ),
      pool.query(
        `SELECT EXTRACT(HOUR FROM c.started_at AT TIME ZONE $1)::int AS hour,
                count(*) FILTER (WHERE c.status = 'answered')::int AS answered,
                count(*) FILTER (WHERE c.status = 'missed')::int   AS missed
         FROM calls c WHERE c.direction = 'inbound' AND ${scope}
         GROUP BY 1 ORDER BY 1`,
        range,
      ),
      pool.query(
        `SELECT a.id, a.display_name AS name,
                count(*) FILTER (WHERE c.direction = 'inbound')::int  AS inbound,
                count(*) FILTER (WHERE c.direction = 'outbound')::int AS outbound,
                COALESCE(sum(c.duration_sec), 0)::int                  AS talk_sec,
                COALESCE(round(avg(c.duration_sec) FILTER (WHERE c.status = 'answered')), 0)::int AS avg_sec
         FROM calls c JOIN agents a ON a.id = c.agent_id
         WHERE c.status = 'answered' AND ${scope}
         GROUP BY a.id ORDER BY inbound DESC, talk_sec DESC`,
        range,
      ),
      pool.query(
        `SELECT COALESCE(c.category, 'Sans catégorie') AS category, count(*)::int AS count
         FROM calls c WHERE c.status = 'answered' AND ${scope}
         GROUP BY 1 ORDER BY 2 DESC`,
        range,
      ),
      pool.query(
        `SELECT x.group_id AS id, COALESCE(x.parent_name, x.contact_company) AS name, NULL AS detail, count(*)::int AS count
         FROM ${callers} WHERE x.group_id IS NOT NULL GROUP BY 1, 2 ORDER BY 4 DESC LIMIT 10`,
        range,
      ),
      pool.query(
        `SELECT x.company_id AS id, x.contact_company AS name, x.parent_name AS detail, count(*)::int AS count
         FROM ${callers} WHERE x.company_id IS NOT NULL GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT 10`,
        range,
      ),
      pool.query(
        `SELECT COALESCE(x.contact_id::text, x.number) AS id, COALESCE(x.contact_name, x.number, 'Numéro masqué') AS name,
                x.contact_company AS detail, count(*)::int AS count
         FROM ${callers} GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT 10`,
        range,
      ),
    ]);
    return {
      days,
      kpis: kpis.rows[0],
      byDay: byDay.rows,
      byHour: byHour.rows,
      byAgent: byAgent.rows,
      byCategory: byCategory.rows,
      top: { groups: topGroups.rows, companies: topCompanies.rows, contacts: topContacts.rows },
    };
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
    if (!(await getCall(Number(req.params.id)))) return reply.code(404).send({ error: 'Appel introuvable' });
    await pool.query('INSERT INTO call_notes (call_id, agent_id, body) VALUES ($1, $2, $3)', [
      req.params.id,
      req.user.id,
      body,
    ]);
    return publishCall(Number(req.params.id));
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

  /**
   * Appel manqué : "Je m'en occupe". Évite que deux collègues rappellent le même client.
   * Si un autre agent l'a déjà pris en charge, il faut confirmer (force) pour le reprendre.
   */
  app.post<{ Params: { id: string }; Body: { assign?: boolean; force?: boolean } }>('/calls/:id/assign', async (req, reply) => {
    const id = Number(req.params.id);
    if (!(await getCall(id))) return reply.code(404).send({ error: 'Appel introuvable' });
    const unassign = req.body?.assign === false;
    const { rows } = await pool.query(
      `UPDATE calls SET assigned_to = CASE WHEN $4 THEN NULL ELSE $2::int END, assigned_at = CASE WHEN $4 THEN NULL ELSE now() END
       WHERE id = $1 AND ${FOLLOW_UP_SQL} AND (assigned_to IS NULL OR assigned_to = $2 OR $3) RETURNING id`,
      [id, req.user.id, !!req.body?.force, unassign],
    );
    if (!rows[0]) {
      const call = await getCall(id);
      if (!(await isFollowUpEligible(id))) return reply.code(409).send({ error: FOLLOW_UP_ERROR });
      return reply.code(409).send({ error: `${call?.assigned_name ?? 'Un collègue'} s'en occupe déjà`, assigned_name: call?.assigned_name });
    }
    return publishCall(id);
  });

  /** Catégorie de l'appel (liste définie dans Réglages), ou null pour l'enlever. */
  app.put<{ Params: { id: string }; Body: { category: string | null } }>('/calls/:id/category', async (req, reply) => {
    const category = req.body?.category ?? null;
    if (category !== null && !(await getSettings()).categories.includes(category)) {
      return reply.code(400).send({ error: 'Catégorie inconnue' });
    }
    await pool.query('UPDATE calls SET category = $2 WHERE id = $1', [req.params.id, category]);
    const call = await getCall(Number(req.params.id));
    if (!call) return reply.code(404).send({ error: 'Appel introuvable' });
    realtime.broadcast('call', call);
    return call;
  });

  /** Appel manqué : « c'est rappelé » (done=true, défaut) ou annulation (done=false) ; idempotent. */
  app.post<{ Params: { id: string }; Body: { done?: boolean } | undefined }>('/calls/:id/callback', async (req, reply) => {
    const done = req.body?.done !== false;
    const { rows } = await pool.query(
      `UPDATE calls SET callback_by = CASE WHEN $3::boolean THEN COALESCE(callback_by, $2::int) END,
                        callback_at = CASE WHEN $3::boolean THEN COALESCE(callback_at, now()) END
       WHERE id = $1 AND ${FOLLOW_UP_SQL} RETURNING id`,
      [req.params.id, req.user.id, done],
    );
    if (!rows[0]) {
      if (!(await getCall(Number(req.params.id)))) return reply.code(404).send({ error: 'Appel introuvable' });
      return reply.code(409).send({ error: FOLLOW_UP_ERROR });
    }
    return publishCall(Number(req.params.id));
  });
}
