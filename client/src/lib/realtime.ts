import { apiBase } from './api';

export type RealtimeMessage = { type: 'call' | 'presence' | 'contacts' | 'settings'; data: any };

/** WebSocket vers l'API, avec reconnexion automatique. Retourne une fonction de fermeture. */
export function connectRealtime(token: string, onMessage: (m: RealtimeMessage) => void, onStatus: (up: boolean) => void) {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry: number | undefined;

  const open = () => {
    ws = new WebSocket(`${apiBase.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(token)}`);
    ws.onopen = () => onStatus(true);
    ws.onmessage = (e) => {
      try {
        onMessage(JSON.parse(e.data));
      } catch {
        /* message ignoré */
      }
    };
    ws.onclose = () => {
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
