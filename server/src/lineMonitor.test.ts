import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
process.env.LINE_INITIAL_CHECK_SEC = '0.02';
const { pool } = await import('./db.js');
const { realtime } = await import('./realtime.js');
const { LineMonitor } = await import('./lineMonitor.js');

(realtime as any).broadcast = () => {};
(pool as any).query = async () => ({ rows: [{ value: { alertEmails: ['a@b.fr'] } }] });

const make = () => {
  const ami: any = Object.assign(new EventEmitter(), { connected: false, action: async () => ({}) });
  const logs: string[] = [];
  const log = { info: (m: string) => logs.push(m), error: (m: string) => logs.push(m), debug: () => {} };
  const line = new LineMonitor(ami, log);
  return { ami, line, logs };
};

test('B32a : Asterisk jamais joignable : la ligne passe en panne au lieu de rester inconnue', async () => {
  const { line } = make();
  line.start();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(line.state.ok, false);
});

test('B32c : le motif change alors que la ligne reste en panne', () => {
  const { ami, line } = make();
  line.start();
  ami.emit('event', { Event: 'Registry', ChannelType: 'PJSIP', Status: 'Rejected' });
  const since = line.state.since;
  ami.emit('event', { Event: 'Registry', ChannelType: 'PJSIP', Status: 'Unregistered' });
  assert.match(line.state.detail, /pas de réponse/);
  assert.equal(line.state.since, since);
});

test('B32b : e-mail « coupée » périmé si la ligne est rétablie pendant l attente', async () => {
  const { line, logs } = make();
  (line as any).state = { ok: true, since: new Date().toISOString(), detail: '' };
  await (line as any).notify(false);
  assert.ok(!logs.some((m) => m.startsWith('Alerte ligne')));
});
