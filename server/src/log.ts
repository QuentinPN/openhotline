import { mkdirSync } from 'node:fs';
import path from 'node:path';
import pino from 'pino';
import { config } from './config.js';

/**
 * Journaux techniques, à la console (journalctl) et en fichiers JSON (une ligne par événement) :
 *   <LOG_DIR>/api.log      serveur : appels, Asterisk, ligne SIP, connexions, erreurs…
 *   <LOG_DIR>/clients.log  envoyés par les applis (web, Windows, Android) : SIP, sonneries, erreurs…
 * Rotation quotidienne par logrotate (deploy/debian/logrotate-openhotline), 30 jours.
 * Niveaux : trace < debug < info < warn < error. Le niveau se règle dans Réglages > Journaux.
 */
mkdirSync(config.logDir, { recursive: true });

export const LOG_FILES = {
  server: path.join(config.logDir, 'api.log'),
  clients: path.join(config.logDir, 'clients.log'),
} as const;

const file = (dest: string) => pino.destination({ dest, mkdir: true, sync: false });

export const logger = pino(
  { level: config.logLevel, base: undefined, timestamp: pino.stdTimeFunctions.isoTime },
  pino.multistream([
    { level: 'trace', stream: process.stdout },
    { level: 'trace', stream: file(LOG_FILES.server) },
  ]),
);

/** Journal des applis : niveau toujours « trace », le filtrage est fait côté appli. */
export const clientLogger = pino({ level: 'trace', base: undefined, timestamp: pino.stdTimeFunctions.isoTime }, file(LOG_FILES.clients));

type Fields = Record<string, unknown>;
const LEVELS = ['trace', 'debug', 'info', 'warn', 'error'] as const;

/**
 * Journal d'un module : log.info('Appel décroché', { linkedid, agent }).
 * (Pas de logger.child : un enfant garderait l'ancien niveau quand on le change dans Réglages.)
 */
export const moduleLog = (mod: string) =>
  Object.fromEntries(LEVELS.map((l) => [l, (msg: string, fields?: Fields) => logger[l]({ mod, ...fields }, msg)])) as Record<
    (typeof LEVELS)[number],
    (msg: string, fields?: Fields) => void
  >;

export function setLogLevel(level: string) {
  if (logger.level !== level) {
    logger.info({ mod: 'log' }, `Niveau des journaux : ${level}`);
    logger.level = level;
  }
}
