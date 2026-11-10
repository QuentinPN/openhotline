import type { FastifyInstance } from 'fastify';
import type { CallTracker } from '../callTracker.js';
import { config } from '../config.js';
import { pool } from '../db.js';
import { moduleLog } from '../log.js';
import { realtime } from '../realtime.js';
import { getSettings, isOpen } from '../settings.js';

/** Routes appelées par Asterisk (CURL dans extensions.conf). */
const log = moduleLog('routing');

/** Appels qui patientent pour laisser passer un appel prioritaire ou plus ancien. */
const yieldingCalls = new Set<string>();

export async function internalRoutes(app: FastifyInstance, { tracker }: { tracker: CallTracker }) {
  app.addHook('onRequest', async (req, reply) => {
    if ((req.query as { token?: string }).token !== config.internalToken) return reply.code(403).send('');
  });

  /** Ouvert ou fermé ? Réponse "open-25-1-120" : état, secondes de sonnerie, messagerie (1/0), attente max en file. */
  app.get<{ Querystring: { linkedid?: string } }>('/internal/route', async (req, reply) => {
    const s = await getSettings();
    const open = isOpen(s);
    if (!open && req.query.linkedid) await tracker.markAfterHours(req.query.linkedid);
    log.info(`Routage : hotline ${open ? 'ouverte' : 'fermée'}`, { linkedid: req.query.linkedid, mode: s.mode, ringSeconds: s.ringSeconds, queueSeconds: s.queueSeconds });
    reply.type('text/plain');
    return `${open ? 'open' : 'closed'}-${s.ringSeconds}-${s.voicemail ? 1 : 0}-${s.queueSeconds}`;
  });

  /** L'appel part sur l'annonce et la messagerie (personne n'a décroché, ou hotline fermée). */
  app.get<{ Querystring: { linkedid?: string } }>('/internal/message', async (req, reply) => {
    if (req.query.linkedid) await tracker.toMessage(req.query.linkedid);
    reply.type('text/plain');
    return 'ok';
  });

  /** Nombre d'agents disponibles mais en communication : s'il y en a, l'appelant patiente en file. */
  app.get<{ Querystring: { linkedid?: string } }>('/internal/busy-count', async (req, reply) => {
    const { rows } = await pool.query('SELECT id FROM agents WHERE active');
    const busy = tracker.busyAgents(rows.map((a) => a.id));
    const n = rows.filter((a) => busy.has(a.id) && realtime.isOnline(a.id) && realtime.getPresence(a.id) === 'available').length;
    // Un appel qui laisse passer un client prioritaire (ou plus ancien) reste en file même si un agent est libre
    const yielding = req.query.linkedid && yieldingCalls.has(req.query.linkedid) ? 1 : 0;
    log.debug('File d’attente : agents occupés', { linkedid: req.query.linkedid, busy: n, yielding: !!yielding });
    reply.type('text/plain');
    return String(n + yielding);
  });

  /** Agents à faire sonner : connectés, disponibles et pas déjà en ligne. Ex : "alice,bob" */
  app.get<{ Querystring: { linkedid?: string } }>('/internal/ring-targets', async (req, reply) => {
    const { rows } = await pool.query('SELECT id, username FROM agents WHERE active');
    const busy = tracker.busyAgents(rows.map((a) => a.id));
    const targets = rows
      .filter((a) => realtime.isOnline(a.id) && realtime.getPresence(a.id) === 'available' && !busy.has(a.id))
      .map((a) => a.username);
    reply.type('text/plain');
    const linkedid = req.query.linkedid;
    if (linkedid && tracker.mustWait(linkedid, targets.length)) {
      yieldingCalls.add(linkedid);
      log.info('Agents à faire sonner : aucun (laisse passer un appel prioritaire ou plus ancien)', { linkedid, free: targets });
      return '';
    }
    if (linkedid) yieldingCalls.delete(linkedid);
    // Diagnostic : pourquoi chaque agent sonne ou non
    log.info(`Agents à faire sonner : ${targets.join(', ') || 'aucun'}`, {
      linkedid,
      agents: rows.map((a) => ({
        agent: a.username,
        connecte: realtime.isOnline(a.id),
        statut: realtime.getPresence(a.id),
        occupe: busy.has(a.id),
        apresAppel: realtime.inWrapUp(a.id),
      })),
    });
    return targets.join(',');
  });
}
