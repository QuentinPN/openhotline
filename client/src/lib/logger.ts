import { apiBase, getSession } from './api';
import { ANDROID_BRIDGE } from './native';

/**
 * Journal technique de l'appli : console du navigateur + envoi au serveur (fichier clients.log),
 * pour comprendre après coup ce qui s'est passé sur le poste d'un agent (ex. « ça n'a pas sonné »).
 * Le niveau (info, debug, trace) suit Réglages > Journaux ; avertissements et erreurs partent toujours.
 */
export type Level = 'trace' | 'debug' | 'info' | 'warn' | 'error';
type Entry = { t: string; level: Level; msg: string; data?: Record<string, unknown> };

const ORDER: Record<Level, number> = { trace: 10, debug: 20, info: 30, warn: 40, error: 50 };
const SOURCE =
  ANDROID_BRIDGE in window ? 'android' : '__TAURI__' in window ? 'windows' : 'web';

let minLevel: Level = 'info';
const queue: Entry[] = [];
let timer: number | undefined;

export function setClientLogLevel(level: Level) {
  if (ORDER[level]) minLevel = level;
}

async function flush() {
  timer = undefined;
  const session = getSession();
  if (!session || queue.length === 0) return;
  const entries = queue.splice(0, 300);
  try {
    const res = await fetch(`${apiBase}/logs/client`, {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` },
      body: JSON.stringify({ source: SOURCE, device: navigator.userAgent, entries }),
    });
    if (!res.ok) throw new Error(String(res.status));
  } catch {
    // Serveur injoignable : on garde les plus récents pour le prochain envoi
    queue.unshift(...entries.slice(-200));
    queue.splice(1000);
  }
  if (queue.length) schedule(10_000);
}

function schedule(ms: number) {
  if (timer === undefined) timer = window.setTimeout(() => void flush(), ms);
}

function write(level: Level, msg: string, data?: Record<string, unknown>) {
  const consoleFn = level === 'error' ? console.error : level === 'warn' ? console.warn : level === 'info' ? console.info : console.debug;
  consoleFn(`[${level}] ${msg}`, data ?? '');
  if (ORDER[level] < ORDER[minLevel]) return;
  queue.push({ t: new Date().toISOString(), level, msg, data });
  if (queue.length > 2000) queue.splice(0, queue.length - 2000);
  schedule(ORDER[level] >= ORDER.warn ? 1000 : 10_000);
}

export const logger = {
  trace: (msg: string, data?: Record<string, unknown>) => write('trace', msg, data),
  debug: (msg: string, data?: Record<string, unknown>) => write('debug', msg, data),
  info: (msg: string, data?: Record<string, unknown>) => write('info', msg, data),
  warn: (msg: string, data?: Record<string, unknown>) => write('warn', msg, data),
  error: (msg: string, data?: Record<string, unknown>) => write('error', msg, data),
};

// Erreurs JavaScript non prévues : toujours journalisées
window.addEventListener('error', (e) => logger.error('Erreur JavaScript', { message: e.message, source: `${e.filename}:${e.lineno}` }));
window.addEventListener('unhandledrejection', (e) => logger.error('Promesse rejetée', { reason: String(e.reason?.stack ?? e.reason) }));
window.addEventListener('pagehide', () => void flush());
