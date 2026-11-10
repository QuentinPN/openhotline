import { EventEmitter } from 'node:events';
import net from 'node:net';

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
  connected = false;

  constructor(private opts: { host: string; port: number; user: string; password: string }) {
    super();
  }

  start() {
    const socket = net.connect(this.opts.port, this.opts.host);
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.on('connect', async () => {
      const res = await this.action({ Action: 'Login', Username: this.opts.user, Secret: this.opts.password });
      if (res.Response !== 'Success') {
        console.error('[AMI] login refusé :', res.Message);
        socket.destroy();
        return;
      }
      this.connected = true;
      console.log('[AMI] connecté');
      this.emit('connected');
    });
    socket.on('data', (chunk: string) => this.onData(chunk));
    socket.on('error', (err) => console.error('[AMI] erreur :', err.message));
    socket.on('close', () => {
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
      this.pending.set(id, resolve);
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
        this.emit('event', msg);
      }
    }
  }
}
