import { apiBase } from './api';
import { logger } from './logger';

export type RealtimeMessage = { type: 'call' | 'presence' | 'contacts' | 'settings' | 'line'; data: any };

/** WebSocket vers l'API, avec reconnexion automatique. Retourne une fonction de fermeture. */
export function connectRealtime(token: string, onMessage: (m: RealtimeMessage) => void, onStatus: (up: boolean) => void) {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry: number | undefined;

  const open = () => {
    ws = new WebSocket(`${apiBase.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(token)}`);
    ws.onopen = () => {
      logger.info('Connecté au serveur (temps réel)');
      onStatus(true);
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
      logger.warn('Déconnecté du serveur (temps réel), reconnexion dans 3 s', { code: e.code });
      onStatus(false);
      if (!closed) retry = window.setTimeout(open, 3000);
    };
  };
  open();

  return () => {
    closed = true;
    window.clearTimeout(retry);
    ws?.close();
  };
}
