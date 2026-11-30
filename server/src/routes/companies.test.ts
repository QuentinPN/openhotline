import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
const { pool } = await import('../db.js');
const { companyRoutes } = await import('./companies.js');

/** App de test : agent non administrateur ; adminOnly refuse comme en production. */
async function build(sqls: { sql: string; params?: any[] }[]) {
  const db = {
    query: async (sql: string, params?: any[]) => {
      sqls.push({ sql, params });
      if (sql.startsWith('SELECT report_emails')) return { rows: [{ report_emails: ['a@x.fr'] }] };
      return { rows: [{ id: 1 }] };
    },
    release: () => {},
  };
  (pool as any).connect = async () => db;
  const app = Fastify();
  app.decorate('auth', async (req: any) => {
    req.user = { id: 2, username: 'agent', isAdmin: false };
  });
  app.decorate('adminOnly', async (_req: any, reply: any) => reply.code(403).send({ error: 'Réservé aux administrateurs' }));
  await app.register(companyRoutes);
  return app;
}

test('modification par un agent : les destinataires du rapport existants sont conservés (S-05)', async () => {
  const sqls: { sql: string; params?: any[] }[] = [];
  const r = await (await build(sqls)).inject({
    method: 'PUT',
    url: '/companies/1',
    payload: { name: 'Acme', report_emails: ['pirate@evil.fr'] },
  });
  assert.equal(r.statusCode, 200);
  const up = sqls.find((c) => c.sql.startsWith('UPDATE companies'))!;
  assert.deepEqual(up.params![4], ['a@x.fr']);
});

test('suppression par un agent : refusée (S-05)', async () => {
  const sqls: { sql: string; params?: any[] }[] = [];
  const r = await (await build(sqls)).inject({ method: 'DELETE', url: '/companies/1' });
  assert.equal(r.statusCode, 403);
  assert.equal(sqls.length, 0);
});
