import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { clientLogger, LOG_FILES } from '../log.js';

const LEVEL_NUM: Record<string, number> = { trace: 10, debug: 20, info: 30, warn: 40, error: 50 };
const LEVEL_NAME: Record<number, string> = { 10: 'trace', 20: 'debug', 30: 'info', 40: 'warn', 50: 'error', 60: 'fatal' };

const MAX_ENTRIES = 500; // plafond par requête (le client envoie des lots de 300 max)
const MAX_DATA_CHARS = 4000;
const MAX_TIME_CHARS = 40; // horodatage client (ISO) : au-delà, tronqué

type ClientEntry = { t: string; level: string; msg: string; data?: Record<string, unknown> };

/** Données libres du client : isolées dans `data` (aucun champ serveur écrasable) et tronquées. */
function clientData(d: unknown) {
  if (!d || typeof d !== 'object') return undefined;
  const json = JSON.stringify(d);
  return json.length > MAX_DATA_CHARS ? json.slice(0, MAX_DATA_CHARS) + '…' : d;
}

/** Lit la fin d'un fichier de journal (les derniers Mo suffisent pour un diagnostic). */
async function tail(file: string, bytes = 3 * 1024 * 1024) {
  try {
    const { size } = await stat(file);
    const fh = await open(file, 'r');
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    await fh.close();
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift(); // première ligne probablement tronquée
    return lines.filter(Boolean);
  } catch {
    return [];
  }
}

export async function logRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.auth);

  /** Journaux envoyés par les applis (web, Windows, Android) : écrits dans clients.log. */
  app.post<{ Body: { source?: string; device?: string; entries?: ClientEntry[] } }>('/logs/client', async (req, reply) => {
    const { source = 'web', device = '', entries = [] } = req.body ?? {};
    if (!Array.isArray(entries)) return reply.code(400).send({ error: 'entries doit être un tableau' });
    for (const e of entries.slice(0, MAX_ENTRIES)) {
      if (!e || typeof e !== 'object') continue;
      const level = typeof e.level === 'string' && Object.hasOwn(LEVEL_NUM, e.level) ? e.level : 'info';
      (clientLogger as any)[level](
        { agent: req.user.username, source: String(source).slice(0, 20), device: String(device).slice(0, 200), clientTime: typeof e.t === 'string' ? e.t.slice(0, MAX_TIME_CHARS) : undefined, data: clientData(e.data) },
        String(e.msg ?? '').slice(0, 2000),
      );
    }
    return { ok: true };
  });

  /** Consultation (administrateurs) : derniers événements, filtrés. */
  app.get<{ Querystring: { file?: 'server' | 'clients'; level?: string; q?: string; agent?: string; limit?: string } }>(
    '/logs',
    { preHandler: app.adminOnly },
    async (req) => {
      const file = req.query.file === 'clients' ? LOG_FILES.clients : LOG_FILES.server;
      const min = LEVEL_NUM[req.query.level ?? 'info'] ?? 30;
      const q = (req.query.q ?? '').toLowerCase();
      const agent = req.query.agent ?? '';
      const limit = Math.min(Number(req.query.limit) || 300, 2000);
      const out: Record<string, unknown>[] = [];
      const lines = await tail(file);
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        let e: Record<string, any>;
        try {
          e = JSON.parse(lines[i]);
        } catch {
          continue;
        }
        if ((e.level ?? 30) < min) continue;
        if (agent && e.agent !== agent) continue;
        if (q && !lines[i].toLowerCase().includes(q)) continue;
        const { time, level, msg, ...rest } = e;
        out.push({ time, level: LEVEL_NAME[level] ?? level, msg, ...rest });
      }
      return out;
    },
  );

  app.get<{ Querystring: { file?: 'server' | 'clients' } }>('/logs/download', { preHandler: app.adminOnly }, async (req, reply) => {
    const name = req.query.file === 'clients' ? 'clients' : 'server';
    return reply
      .type('application/x-ndjson')
      .header('Content-Disposition', `attachment; filename="openhotline-${name}.log"`)
      .send(createReadStream(LOG_FILES[name]));
  });
}
