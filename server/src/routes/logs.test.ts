import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
const { clientLogger } = await import('../log.js');
const { logRoutes } = await import('./logs.js');

async function build() {
  const app = Fastify();
  app.decorate('auth', async (req: any) => {
    req.user = { username: 'ana' };
  });
  await app.register(logRoutes);
  return app;
}

test('logs client : agent non écrasable, entrées invalides ignorées, entries non tableau refusé (S-11)', async () => {
  const calls: any[] = [];
  (clientLogger as any).info = (obj: any) => calls.push(obj);
  const app = await build();
  const res = await app.inject({
    method: 'POST',
    url: '/logs/client',
    payload: { entries: [null, 'x', { t: '1', level: 'info', msg: 'm', data: { agent: 'bob' } }] },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].agent, 'ana');
  assert.deepEqual(calls[0].data, { agent: 'bob' });
  const bad = await app.inject({ method: 'POST', url: '/logs/client', payload: { entries: 'x' } });
  assert.equal(bad.statusCode, 400);
});

test('logs client : niveau hérité (__proto__) ignoré, clientTime borné et typé', async () => {
  const calls: any[] = [];
  (clientLogger as any).info = (obj: any) => calls.push(obj);
  const app = await build();
  const res = await app.inject({
    method: 'POST',
    url: '/logs/client',
    payload: { entries: [{ t: 'x'.repeat(500), level: '__proto__', msg: 'a' }, { t: { a: 1 }, level: 'constructor', msg: 'b' }] },
  });
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].clientTime.length, 40);
  assert.equal(calls[1].clientTime, undefined);
});
