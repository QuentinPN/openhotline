import type { WebSocket } from 'ws';

export type Presence = 'available' | 'pause';

/** Clients connectés (WebSocket) + présence des agents, en mémoire. */
class Realtime {
  private sockets = new Map<number, Set<WebSocket>>();
  private presence = new Map<number, Presence>();

  add(agentId: number, socket: WebSocket) {
    if (!this.sockets.has(agentId)) this.sockets.set(agentId, new Set());
    this.sockets.get(agentId)!.add(socket);
    if (!this.presence.has(agentId)) this.presence.set(agentId, 'available');
    socket.on('close', () => {
      const set = this.sockets.get(agentId);
      set?.delete(socket);
      if (set && set.size === 0) this.sockets.delete(agentId);
      this.broadcastPresence();
    });
    this.broadcastPresence();
  }

  setPresence(agentId: number, status: Presence) {
    this.presence.set(agentId, status);
    this.broadcastPresence();
  }

  isOnline(agentId: number) {
    return this.sockets.has(agentId);
  }

  getPresence(agentId: number): Presence {
    return this.presence.get(agentId) ?? 'available';
  }

  snapshot() {
    return [...this.sockets.keys()].map((id) => ({ agentId: id, status: this.getPresence(id) }));
  }

  broadcast(type: string, data: unknown) {
    const msg = JSON.stringify({ type, data });
    for (const set of this.sockets.values()) for (const s of set) if (s.readyState === s.OPEN) s.send(msg);
  }

  private broadcastPresence() {
    this.broadcast('presence', this.snapshot());
  }
}

export const realtime = new Realtime();
