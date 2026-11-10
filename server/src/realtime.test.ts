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
