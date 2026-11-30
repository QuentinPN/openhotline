import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import bcrypt from 'bcryptjs';
import Fastify from 'fastify';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
const { pool } = await import('./db.js');
const { agentRoutes } = await import('./routes/agents.js');

/** App de test : admin authentifié ; la synchro Asterisk échoue (AMI factice), ce qui est signalé sans casser la réponse. */
async function build(query: (sql: string, params?: any[]) => Promise<any>) {
  (pool as any).query = query;
  const app = Fastify();
  app.decorate('auth', async (req: any) => {
    req.user = { id: 1, username: 'admin', isAdmin: true };
  });
  app.decorate('adminOnly', async () => {});
  await app.register(agentRoutes, { ami: {} as any });
  return app;
}

const newAgent = { username: 'alice', display_name: 'Alice', password: 'motdepasse1' };
const dup = () => Object.assign(new Error('dup'), { code: '23505' });

test('réactivation : active, nouveau mot de passe et token_version + 1 (B41)', async () => {
  const calls: { sql: string; params?: any[] }[] = [];
  const app = await build(async (sql, params) => {
    calls.push({ sql, params });
    return { rows: [], rowCount: sql.startsWith('UPDATE agents') ? 1 : 0 };
  });
  const r = await app.inject({ method: 'POST', url: '/agents/5/reactivate', payload: { password: 'nouveau-mdp' } });
  assert.equal(r.statusCode, 200);
  const up = calls.find((c) => c.sql.startsWith('UPDATE agents'))!;
  assert.match(up.sql, /active = true/);
  assert.match(up.sql, /token_version = token_version \+ 1/);
  assert.equal(up.params![0], 5);
});

test('réactivation : 409 si déjà actif, 404 si inconnu, 400 si mot de passe court', async () => {
  let exists = true;
  const app = await build(async (sql) => ({ rows: sql.startsWith('SELECT 1') && exists ? [{}] : [], rowCount: 0 }));
  const url = '/agents/5/reactivate';
  assert.equal((await app.inject({ method: 'POST', url, payload: { password: 'longmotdepasse' } })).statusCode, 409);
  exists = false;
  assert.equal((await app.inject({ method: 'POST', url, payload: { password: 'longmotdepasse' } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url, payload: { password: 'court' } })).statusCode, 400);
});

test('création avec l identifiant d un agent désactivé : 409 spécifique (B41)', async () => {
  const app = await build(async (sql) => {
    if (sql.startsWith('INSERT')) throw dup();
    return { rows: [{ x: 1 }], rowCount: 1 };
  });
  const r = await app.inject({ method: 'POST', url: '/agents', payload: newAgent });
  assert.equal(r.statusCode, 409);
  assert.match(r.json().error, /réactivez/);
});

test('création avec l identifiant d un agent actif : 409 déjà utilisé', async () => {
  const app = await build(async (sql) => {
    if (sql.startsWith('INSERT')) throw dup();
    return { rows: [], rowCount: 0 };
  });
  const r = await app.inject({ method: 'POST', url: '/agents', payload: newAgent });
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().error, 'Identifiant déjà utilisé');
});

test('mot de passe : le sien exige l ancien, celui d un autre agent (admin) non', async () => {
  const hash = await bcrypt.hash('ancien-mdp-1', 4);
  const calls: { sql: string; params?: any[] }[] = [];
  const app = await build(async (sql, params) => {
    calls.push({ sql, params });
    return { rows: sql.includes('password_hash FROM') ? [{ password_hash: hash }] : [], rowCount: 1 };
  });
  const put = (id: number, payload: object) => app.inject({ method: 'PUT', url: `/agents/${id}/password`, payload });
  const updates = () => calls.filter((c) => c.sql.startsWith('UPDATE agents')).length;
  assert.equal((await put(1, { password: 'nouveau-mdp-1' })).statusCode, 401);
  assert.equal((await put(1, { password: 'nouveau-mdp-1', currentPassword: 'faux' })).statusCode, 401);
  assert.equal(updates(), 0);
  assert.equal((await put(1, { password: 'nouveau-mdp-1', currentPassword: 'ancien-mdp-1' })).statusCode, 200);
  assert.equal(updates(), 1);
  assert.equal((await put(2, { password: 'nouveau-mdp-2' })).statusCode, 200);
  assert.equal(updates(), 2);
});
