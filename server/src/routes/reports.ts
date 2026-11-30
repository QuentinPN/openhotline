import type { FastifyInstance } from 'fastify';
import { brandName } from '../branding.js';
import { CALL_SELECT, pool } from '../db.js';
import { MONTH, buildReport, monthLabel, previousMonth, reportCsv, reportFileName, sendReport, smtpConfigured } from '../reports.js';
import { getSettings } from '../settings.js';

type MonthQuery = { month?: string; notes?: string };

/** Mois demandé, sinon le mois précédent (fuseau de la hotline). */
const monthOf = async (query: MonthQuery) => query.month ?? previousMonth((await getSettings()).timezone);

export async function reportRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.auth);

  /** Vue d'ensemble du mois : chaque société mère, ses appels et l'état de l'envoi. */
  app.get<{ Querystring: MonthQuery }>('/reports', async (req, reply) => {
    const { timezone, reportsAuto } = await getSettings();
    const month = req.query.month ?? previousMonth(timezone);
    if (!MONTH.test(month)) return reply.code(400).send({ error: 'Mois invalide (AAAA-MM)' });
    const { rows } = await pool.query(
      `WITH m AS (
         SELECT x.group_id,
                count(*) FILTER (WHERE x.direction = 'inbound')::int AS inbound,
                count(*) FILTER (WHERE x.direction = 'inbound' AND x.status = 'answered')::int AS answered,
                count(*) FILTER (WHERE x.direction = 'inbound' AND x.status = 'missed')::int AS missed
         FROM (${CALL_SELECT}
               WHERE c.started_at >= ($1::timestamp AT TIME ZONE $2)
                 AND c.started_at < (($1::timestamp + interval '1 month') AT TIME ZONE $2)) x
         WHERE x.group_id IS NOT NULL GROUP BY x.group_id)
       SELECT g.id, g.name, g.report_emails,
              (SELECT count(*)::int FROM companies ch WHERE ch.parent_id = g.id) AS children_count,
              COALESCE(m.inbound, 0) AS inbound, COALESCE(m.answered, 0) AS answered, COALESCE(m.missed, 0) AS missed,
              rs.sent_at, rs.recipients
       FROM companies g
       LEFT JOIN m ON m.group_id = g.id
       LEFT JOIN report_sends rs ON rs.company_id = g.id AND rs.month = $3
       WHERE g.parent_id IS NULL
       ORDER BY COALESCE(m.inbound, 0) DESC, lower(g.name)`,
      [`${month}-01`, timezone, month],
    );
    return { month, label: monthLabel(month), smtp: smtpConfigured(), reportsAuto, groups: rows };
  });

  app.get<{ Params: { id: string }; Querystring: MonthQuery }>('/reports/:id', async (req, reply) => {
    try {
      const month = await monthOf(req.query);
      return await buildReport(Number(req.params.id), month, { notes: req.query.notes === '1' });
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  app.get<{ Params: { id: string }; Querystring: MonthQuery }>('/reports/:id/csv', async (req, reply) => {
    try {
      const month = await monthOf(req.query);
      const r = await buildReport(Number(req.params.id), month, { notes: req.query.notes === '1' });
      return reply
        .type('text/csv; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="${reportFileName(r, await brandName())}"`)
        .send(reportCsv(r));
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  /** Envoi immédiat aux destinataires de la société mère (sans les notes internes). */
  app.post<{ Params: { id: string }; Querystring: MonthQuery }>('/reports/:id/send', { preHandler: app.adminOnly }, async (req, reply) => {
    try {
      const month = await monthOf(req.query);
      const r = await buildReport(Number(req.params.id), month);
      await sendReport(r, r.group.report_emails);
      return { ok: true, recipients: r.group.report_emails };
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });
}
