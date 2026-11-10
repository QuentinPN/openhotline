import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
const { pool } = await import('../db.js');
const { contactRoutes } = await import('./contacts.js');

const row = (id: number, name: string) => ({ id, name, phones: ['+33612345678'], company_name: null });

async function build() {
  const app = Fastify();
  app.decorate('auth', async (req: any) => {
    req.user = { id: 1 };
  });
  await app.register(contactRoutes);
  return app;
}

test('lookup : renvoie tous les contacts partageant le numéro (B38)', async () => {
  (pool as any).query = async (sql: string) =>
    sql.includes('FROM contacts c') ? { rows: [row(1, 'Ana'), row(2, 'Bob')] } : { rows: [] };
  const res = await (await build()).inject({ method: 'GET', url: '/contacts/lookup?number=0612345678' });
  assert.equal(res.json().contacts.length, 2);
});

test('création : numéro déjà utilisé accepté, contacts en conflit signalés', async () => {
  (pool as any).query = async (sql: string) => {
    if (sql.includes('INSERT')) return { rows: [{ id: 3 }] };
    if (sql.includes('phones &&')) return { rows: [row(1, 'Ana')] };
    return { rows: [row(3, 'Cy')] };
  };
  const res = await (await build()).inject({
    method: 'POST',
    url: '/contacts',
    payload: { name: 'Cy', phones: ['0612345678'] },
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json().conflicts.map((c: any) => c.name), ['Ana']);
});
