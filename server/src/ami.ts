import { EventEmitter } from 'node:events';
import net from 'node:net';
import { moduleLog } from './log.js';

const log = moduleLog('ami');

/** Intervalle des Ping de vérification de la connexion */
const PING_INTERVAL_MS = 30_000;

export type AmiMessage = Record<string, string>;

/**
 * Client AMI (Asterisk Manager Interface) minimal, sans dépendance.
 * Émet 'event' pour chaque événement Asterisk et 'connected' après login.
 */
export class AmiClient extends EventEmitter {
  private socket?: net.Socket;
  private buffer = '';
  private actionId = 0;
  private pending = new Map<string, (msg: AmiMessage) => void>();
  private pingTimer?: NodeJS.Timeout;
  connected = false;

  constructor(private opts: { host: string; port: number; user: string; password: string; actionTimeoutMs?: number }) {
    super();
  }

  start() {
    const socket = net.connect(this.opts.port, this.opts.host);
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.setKeepAlive(true, 30_000);
    socket.on('connect', async () => {
      const res = await this.action({ Action: 'Login', Username: this.opts.user, Secret: this.opts.password });
      if (res.Response !== 'Success') {
        log.error('Connexion à Asterisk refusée (identifiants AMI)', { reason: res.Message });
        socket.destroy();
        return;
      }
      this.connected = true;
      // Socket demi-ouverte (pas de « close ») : un Ping sans réponse détruit la socket, ce qui déclenche la reconnexion
      this.pingTimer = setInterval(async () => {
        const pong = await this.action({ Action: 'Ping' });
        if (pong.Response !== 'Success' && !socket.destroyed) {
          log.warn('Asterisk ne répond plus au Ping, connexion fermée', { reason: pong.Message });
          socket.destroy();
        }
      }, PING_INTERVAL_MS);
      log.info('Connecté à Asterisk');
      this.emit('connected');
    });
    socket.on('data', (chunk: string) => this.onData(chunk));
    socket.on('error', (err) => log.warn('Erreur de connexion à Asterisk', { error: err.message }));
    socket.on('close', () => {
      clearInterval(this.pingTimer);
      if (this.connected) {
        log.error('Connexion à Asterisk perdue, nouvelle tentative dans 3 s');
        this.emit('disconnected');
      }
      this.connected = false;
      this.buffer = '';
      for (const resolve of this.pending.values()) resolve({ Response: 'Error', Message: 'disconnected' });
      this.pending.clear();
      setTimeout(() => this.start(), 3000);
    });
  }

  action(fields: AmiMessage): Promise<AmiMessage> {
    return new Promise((resolve) => {
      if (!this.socket || this.socket.destroyed) return resolve({ Response: 'Error', Message: 'not connected' });
      const id = String(++this.actionId);
      if (fields.Action !== 'Login') log.debug(`Action ${fields.Action}`, { fields });
      // Sans réponse d'Asterisk, on n'attend pas indéfiniment (la file d'événements de CallTracker en dépend)
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) resolve({ Response: 'Error', Message: 'timeout' });
      }, this.opts.actionTimeoutMs ?? 10_000);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      const payload = Object.entries({ ...fields, ActionID: id })
        .map(([k, v]) => `${k}: ${v}`)
        .join('\r\n');
      this.socket.write(payload + '\r\n\r\n');
    });
  }

  private onData(chunk: string) {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\r\n\r\n')) !== -1) {
      const block = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 4);
      const msg: AmiMessage = {};
      for (const line of block.split('\r\n')) {
        const sep = line.indexOf(': ');
        if (sep > 0) msg[line.slice(0, sep)] = line.slice(sep + 2);
      }
      if (msg.Response && msg.ActionID && this.pending.has(msg.ActionID)) {
        this.pending.get(msg.ActionID)!(msg);
        this.pending.delete(msg.ActionID);
      } else if (msg.Event) {
        log.trace(`Événement ${msg.Event}`, { event: msg });
        this.emit('event', msg);
      }
    }
  }
}
