import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
const { realtime } = await import('./realtime.js');

class FakeSocket extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  closed?: { code: number; reason: string };
  send() {}
  pings = 0;
  ping() {
    this.pings++;
  }
  terminate() {
    this.readyState = 3;
    this.emit('close', 1006);
  }
  close(code: number, reason: string) {
    this.closed = { code, reason };
    this.readyState = 3;
    this.emit('close', code);
  }
}

test('disconnectAgent ferme les sockets de l\'agent (4001) sans toucher aux autres', () => {
  const a1 = new FakeSocket();
  const a2 = new FakeSocket();
  const b = new FakeSocket();
  realtime.add(10, a1 as any);
  realtime.add(10, a2 as any);
  realtime.add(11, b as any);
  realtime.disconnectAgent(10);
  assert.deepEqual(a1.closed, { code: 4001, reason: 'unauthorized' });
  assert.deepEqual(a2.closed, { code: 4001, reason: 'unauthorized' });
  assert.equal(realtime.isOnline(10), false);
  assert.equal(b.closed, undefined);
  assert.equal(realtime.isOnline(11), true);
});

test('B12 : heartbeat : une socket qui ne répond pas au ping est coupée au tour suivant', () => {
  const dead = new FakeSocket();
  const live = new FakeSocket();
  realtime.add(20, dead as any);
  realtime.add(21, live as any);
  realtime.heartbeat();
  assert.equal(dead.pings, 1);
  live.emit('pong');
  realtime.heartbeat();
  assert.equal(realtime.isOnline(20), false);
  assert.equal(realtime.isOnline(21), true);
  realtime.disconnectAgent(21);
});

test('B17 : la pause est persistée et rechargée au démarrage', async () => {
  const { pool } = await import('./db.js');
  const writes: unknown[][] = [];
  (pool as any).query = async (sql: string, p: unknown[]) => {
    if (sql.startsWith('UPDATE agents SET presence')) writes.push(p);
    return { rows: sql.includes("presence = 'pause'") ? [{ id: 30 }] : [] };
  };
  realtime.setPresence(31, 'pause');
  assert.deepEqual(writes, [[31, 'pause']]);
  await realtime.loadPresence();
  assert.equal(realtime.getPresence(30), 'pause');
});
