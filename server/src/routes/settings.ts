import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { realtime } from '../realtime.js';
import { setLogLevel } from '../log.js';
import { smtpConfigured } from '../reports.js';
import { getSettings, isOpen, saveSettings } from '../settings.js';

const run = promisify(execFile);

/** Annonces jouées par Asterisk : hors horaires, personne de disponible, attente en file. */
const KINDS = ['closed', 'unavailable', 'queue'] as const;
type Kind = (typeof KINDS)[number];
const greetingPath = (kind: Kind) => path.join(config.greetingsDir, `${kind}.wav`);
const exists = (p: string) => stat(p).then(() => true, () => false);

export async function settingsRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.auth);

  // Fichiers audio envoyés tels quels (enregistrement micro du navigateur ou fichier importé)
  app.addContentTypeParser(
    /^(audio\/|video\/webm|application\/octet-stream)/,
    { parseAs: 'buffer', bodyLimit: 20 * 1024 * 1024 },
    (_req, body, done) => done(null, body),
  );

  const snapshot = async () => {
    const s = await getSettings();
    const greetings = Object.fromEntries(await Promise.all(KINDS.map(async (k) => [k, await exists(greetingPath(k))])));
    return { ...s, openNow: isOpen(s), greetings, smtp: smtpConfigured() };
  };

  /** Réglages + indicateurs d'annonces, diffusés aux autres clients (sinon indicateur périmé) */
  const broadcastSnapshot = async () => {
    const s = await snapshot();
    realtime.broadcast('settings', s);
    return s;
  };

  app.get('/settings', snapshot);

  app.put('/settings', { preHandler: app.adminOnly }, async (req, reply) => {
    try {
      await saveSettings(req.body);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    const s = await broadcastSnapshot();
    setLogLevel(s.logLevel);
    req.log.info({ mod: 'settings', agent: req.user.username }, 'Réglages modifiés');
    return s;
  });

  app.post<{ Params: { kind: Kind } }>(
    '/settings/greetings/:kind',
    { preHandler: app.adminOnly },
    async (req, reply) => {
      const { kind } = req.params;
      if (!KINDS.includes(kind)) return reply.code(404).send({ error: 'Annonce inconnue' });
      if (!Buffer.isBuffer(req.body) || req.body.length < 1000) return reply.code(400).send({ error: 'Fichier audio vide' });

      // Conversion au format téléphonique (8 kHz mono) + volume normalisé
      const id = randomBytes(6).toString('hex');
      const input = path.join(tmpdir(), `greeting-${id}`);
      const output = path.join(config.greetingsDir, `.${kind}-${id}.wav`);
      await mkdir(config.greetingsDir, { recursive: true });
      await writeFile(input, req.body);
      try {
        await run(config.ffmpegPath, ['-y', '-i', input, '-af', 'loudnorm=I=-16:TP=-1.5', '-ar', '8000', '-ac', '1', '-c:a', 'pcm_s16le', output]);
        await rename(output, greetingPath(kind));
      } catch (e) {
        req.log.error(e);
        await rm(output, { force: true });
        return reply.code(400).send({ error: 'Format audio non reconnu (MP3, WAV, M4A, OGG acceptés)' });
      } finally {
        await rm(input, { force: true });
      }
      return broadcastSnapshot();
    },
  );

  app.get<{ Params: { kind: Kind } }>('/settings/greetings/:kind', async (req, reply) => {
    const { kind } = req.params;
    if (!KINDS.includes(kind) || !(await exists(greetingPath(kind)))) return reply.code(404).send({ error: 'Aucune annonce' });
    return reply.type('audio/wav').send(createReadStream(greetingPath(kind)));
  });

  app.delete<{ Params: { kind: Kind } }>(
    '/settings/greetings/:kind',
    { preHandler: app.adminOnly },
    async (req, reply) => {
      if (!KINDS.includes(req.params.kind)) return reply.code(404).send({ error: 'Annonce inconnue' });
      await rm(greetingPath(req.params.kind), { force: true });
      return broadcastSnapshot();
    },
  );
}
