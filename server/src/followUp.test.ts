import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.LOG_DIR = mkdtempSync(path.join(os.tmpdir(), 'openhotline-test-'));

const { pool } = await import('./db.js');
const { callRoutes } = await import('./routes/calls.js');
const { FOLLOW_UP_SQL } = await import('./followUp.js');

// Mini Fastify : capture les gestionnaires de routes
const handlers: Record<string, any> = {};
const app: any = { addHook() {} };
for (const m of ['get', 'post', 'put', 'delete', 'patch']) app[m] = (url: string, h: any) => (handlers[`${m} ${url}`] = h);
await callRoutes(app, { tracker: {} as any });

const reply: any = { code(c: number) { this.status = c; return this; }, send(b: any) { this.body = b; return this; } };
const call = { id: 1, status: 'answered', direction: 'outbound' };

for (const url of ['/calls/:id/assign', '/calls/:id/callback']) {
  test(`${url} : 409 si l'appel n'est pas éligible, la condition est dans l'UPDATE`, async () => {
    const sqls: string[] = [];
    (pool as any).query = async (sql: string) => {
      sqls.push(sql);
      return { rows: sql.includes('UPDATE') || sql.includes('SELECT 1') ? [] : [call] };
    };
    const r: any = Object.create(reply);
    await handlers[`post ${url}`]({ params: { id: '1' }, body: {}, user: { id: 2 } }, r);
    assert.equal(r.status, 409);
    assert.match(r.body.error, /entrants manqués/);
    assert.ok(sqls.some((s) => s.includes('UPDATE') && s.includes(FOLLOW_UP_SQL)));
  });
}
