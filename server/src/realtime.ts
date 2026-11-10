import type { WebSocket } from 'ws';
import { moduleLog } from './log.js';

const log = moduleLog('realtime');

export type Presence = 'available' | 'pause';

/** Clients connectés (WebSocket) + présence des agents, en mémoire. */
class Realtime {
  private sockets = new Map<number, Set<WebSocket>>();
  private presence = new Map<number, Presence>();
  /** Fin du temps après appel (ms) : l'agent ne sonne pas, le temps de finir sa note */
  private wrap = new Map<number, number>();
  private wrapTimers = new Map<number, NodeJS.Timeout>();

  add(agentId: number, socket: WebSocket, info: Record<string, unknown> = {}) {
    if (!this.sockets.has(agentId)) this.sockets.set(agentId, new Set());
    this.sockets.get(agentId)!.add(socket);
    log.info('Appli connectée (temps réel)', { agentId, connexions: this.sockets.get(agentId)!.size, ...info });
    if (!this.presence.has(agentId)) this.presence.set(agentId, 'available');
    socket.on('close', (code: number) => {
      const set = this.sockets.get(agentId);
      set?.delete(socket);
      log.info('Appli déconnectée (temps réel)', { agentId, code, restantes: set?.size ?? 0, ...info });
      if (set && set.size === 0) this.sockets.delete(agentId);
      this.broadcastPresence();
    });
    this.broadcastPresence();
  }

  /** Ferme toutes les connexions d'un agent (désactivé) et oublie sa présence / son temps après appel. */
  disconnectAgent(agentId: number) {
    const set = this.sockets.get(agentId);
    this.sockets.delete(agentId);
    this.presence.delete(agentId);
    this.setWrapUp(agentId, 0);
    for (const s of set ?? []) s.close(4001, 'unauthorized');
    this.broadcastPresence();
  }

  setPresence(agentId: number, status: Presence) {
    log.info(`Statut : ${status === 'available' ? 'disponible' : 'en pause'}`, { agentId });
    this.presence.set(agentId, status);
    this.broadcastPresence();
  }

  setWrapUp(agentId: number, seconds: number) {
    clearTimeout(this.wrapTimers.get(agentId));
    if (seconds <= 0) {
      if (this.wrap.delete(agentId)) this.broadcastPresence();
      return;
    }
    this.wrap.set(agentId, Date.now() + seconds * 1000);
    this.wrapTimers.set(agentId, setTimeout(() => this.setWrapUp(agentId, 0), seconds * 1000));
    this.broadcastPresence();
  }

  inWrapUp(agentId: number) {
    return (this.wrap.get(agentId) ?? 0) > Date.now();
  }

  isOnline(agentId: number) {
    return this.sockets.has(agentId);
  }

  getPresence(agentId: number): Presence {
    return this.presence.get(agentId) ?? 'available';
  }

  snapshot() {
    return [...this.sockets.keys()].map((id) => ({
      agentId: id,
      status: this.getPresence(id),
      wrapUntil: this.inWrapUp(id) ? new Date(this.wrap.get(id)!).toISOString() : null,
    }));
  }

  broadcast(type: string, data: unknown) {
    const msg = JSON.stringify({ type, data });
    log.trace(`Diffusion ${type}`, { clients: [...this.sockets.values()].reduce((n, s) => n + s.size, 0) });
    for (const set of this.sockets.values()) for (const s of set) if (s.readyState === s.OPEN) s.send(msg);
  }

  private broadcastPresence() {
    this.broadcast('presence', this.snapshot());
  }
}

export const realtime = new Realtime();
