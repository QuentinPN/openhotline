import { apiBase, expireSession } from './api';
import { createBackoff } from './backoff';
import { logger } from './logger';

export type RealtimeMessage = { type: 'call' | 'presence' | 'contacts' | 'settings' | 'line' | 'branding'; data: any };

/** Code de fermeture envoyé par le serveur quand le jeton est invalide/expiré ou l'agent désactivé. */
const CLOSE_UNAUTHORIZED = 4001;

/**
 * WebSocket vers l'API, avec reconnexion automatique (délai croissant).
 * `onConnect` est appelé à chaque (re)connexion : l'appelant y recharge ses données.
 * Retourne une fonction de fermeture.
 */
export function connectRealtime(token: string, onMessage: (m: RealtimeMessage) => void, onStatus: (up: boolean) => void, onConnect: () => void) {
  const backoff = createBackoff();
  let ws: WebSocket | null = null;
  let closed = false;
  let retry: number | undefined;

  const open = () => {
    retry = undefined;
    ws = new WebSocket(`${apiBase.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(token)}`);
    ws.onopen = () => {
      logger.info('Connecté au serveur (temps réel)');
      backoff.reset();
      onStatus(true);
      onConnect();
    };
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(e.data) as RealtimeMessage;
        logger.trace(`Temps réel : ${m.type}`, m.type === 'call' ? { id: m.data?.id, status: m.data?.status, agent: m.data?.agent_name } : undefined);
        onMessage(m);
      } catch (err) {
        logger.warn('Message temps réel illisible', { error: String(err) });
      }
    };
    ws.onclose = (e) => {
      onStatus(false);
      if (closed) return;
      if (e.code === CLOSE_UNAUTHORIZED) {
        logger.warn('Session refusée par le serveur (temps réel) : déconnexion');
        expireSession();
        return;
      }
      const delay = backoff.next();
      logger.warn(`Déconnecté du serveur (temps réel), reconnexion dans ${Math.round(delay / 1000)} s`, { code: e.code });
      retry = window.setTimeout(open, delay);
    };
  };
  open();

  // Retour du réseau : on n’attend pas la fin du délai de reconnexion
  const onOnline = () => {
    if (closed || retry === undefined) return;
    window.clearTimeout(retry);
    backoff.reset();
    open();
  };
  window.addEventListener('online', onOnline);

  return () => {
    closed = true;
    window.removeEventListener('online', onOnline);
    window.clearTimeout(retry);
    ws?.close();
  };
}
