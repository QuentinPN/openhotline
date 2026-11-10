import type { FastifyInstance } from 'fastify';
import type { CallTracker } from '../callTracker.js';
import { config } from '../config.js';
import { pool } from '../db.js';
import { realtime } from '../realtime.js';
import { getSettings, isOpen } from '../settings.js';

/** Routes appelées par Asterisk (CURL dans extensions.conf). */
export async function internalRoutes(app: FastifyInstance, { tracker }: { tracker: CallTracker }) {
  app.addHook('onRequest', async (req, reply) => {
    if ((req.query as { token?: string }).token !== config.internalToken) return reply.code(403).send('');
  });

  /** Ouvert ou fermé ? Réponse "open-25-1" : état, secondes de sonnerie, messagerie (1/0). */
  app.get<{ Querystring: { linkedid?: string } }>('/internal/route', async (req, reply) => {
    const s = await getSettings();
    const open = isOpen(s);
    if (!open && req.query.linkedid) await tracker.markAfterHours(req.query.linkedid);
    reply.type('text/plain');
    return `${open ? 'open' : 'closed'}-${s.ringSeconds}-${s.voicemail ? 1 : 0}`;
  });

  /** L'appel part sur l'annonce et la messagerie (personne n'a décroché, ou hotline fermée). */
  app.get<{ Querystring: { linkedid?: string } }>('/internal/message', async (req, reply) => {
    if (req.query.linkedid) await tracker.toMessage(req.query.linkedid);
    reply.type('text/plain');
    return 'ok';
  });

  /** Agents à faire sonner : connectés, disponibles et pas déjà en ligne. Ex : "alice,bob" */
  app.get('/internal/ring-targets', async (_req, reply) => {
    const busy = tracker.busyAgents();
    const { rows } = await pool.query('SELECT id, username FROM agents WHERE active');
    const targets = rows
      .filter((a) => realtime.isOnline(a.id) && realtime.getPresence(a.id) === 'available' && !busy.has(a.id))
      .map((a) => a.username);
    reply.type('text/plain');
    return targets.join(',');
  });
}
