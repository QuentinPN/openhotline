import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import bcrypt from 'bcryptjs';
import Fastify from 'fastify';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
const { pool } = await import('./db.js');
const { authRoutes } = await import('./routes/auth.js');

test('login : des requêtes parallèles ne contournent pas le verrouillage (B30)', async () => {
  const hash = await bcrypt.hash('bon-mot-de-passe', 4);
  (pool as any).query = async () => ({ rows: [{ id: 1, username: 'a', password_hash: hash, token_version: 0 }] });
  const app = Fastify();
  await app.register((await import('@fastify/jwt')).default, { secret: 'x' });
  await app.register(authRoutes);
  const codes = await Promise.all(
    Array.from({ length: 12 }, () =>
      app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'a', password: 'faux' } }).then((r) => r.statusCode),
    ),
  );
  assert.equal(codes.filter((c) => c === 401).length, 5);
  assert.equal(codes.filter((c) => c === 429).length, 7);
});

test('login avec TOTP actif : mfaRequired, jeton intermédiaire refusé comme session, code TOTP accepté', async () => {
  const { generateSecret, generateSync } = await import('otplib');
  const hash = await bcrypt.hash('bon-mot-de-passe', 4);
  const secret = generateSecret();
  const agent = { id: 7, username: 'b', password_hash: hash, token_version: 0, totp_enabled: true, totp_secret: secret, sip_password: 'x' };
  let lastStep = -1; // simule agents.totp_last_step (anti-rejeu)
  (pool as any).query = async (sql: string, params: any[] = []) => {
    if (sql.startsWith('UPDATE agents SET totp_last_step')) {
      if (params[1] <= lastStep) return { rowCount: 0, rows: [] };
      lastStep = params[1];
      return { rowCount: 1, rows: [] };
    }
    return { rows: sql.includes('FROM agents') ? [agent] : [] };
  };
  const app = Fastify();
  await app.register((await import('@fastify/jwt')).default, { secret: 'x' });
  await app.register(authRoutes);
  const login = await app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'b', password: 'bon-mot-de-passe' } });
  const body = login.json();
  assert.equal(body.mfaRequired, true);
  assert.equal(body.token, undefined);
  // Le jeton intermédiaire ne doit jamais ouvrir une session (app.auth, /ws, device-token passent par activeAgent)
  const { activeAgent } = await import('./routes/auth.js');
  assert.equal(await activeAgent(7, 0, app.jwt.decode<any>(body.mfaToken).purpose), null);
  assert.deepEqual((await activeAgent(7, 0))?.id, 7);
  const bad = await app.inject({ method: 'POST', url: '/auth/login/totp', payload: { mfaToken: body.mfaToken, code: '000000' } });
  assert.equal(bad.statusCode, 401);
  const ok = await app.inject({ method: 'POST', url: '/auth/login/totp', payload: { mfaToken: body.mfaToken, code: generateSync({ secret }) } });
  assert.equal(ok.statusCode, 200);
  assert.ok(ok.json().token);
  // Anti-rejeu : le même code, dans le même pas de 30 s, est refusé
  const login2 = await app.inject({ method: 'POST', url: '/auth/login', payload: { username: 'b', password: 'bon-mot-de-passe' } });
  const replay = await app.inject({ method: 'POST', url: '/auth/login/totp', payload: { mfaToken: login2.json().mfaToken, code: generateSync({ secret }) } });
  assert.equal(replay.statusCode, 401);
  // Un jeton de session normal n'est pas un jeton intermédiaire
  const session = await app.inject({ method: 'POST', url: '/auth/login/totp', payload: { mfaToken: ok.json().token, code: generateSync({ secret }) } });
  assert.equal(session.statusCode, 401);
});

test('TOTP, passkeys : activation et suppression exigent le mot de passe actuel', async () => {
  const hash = await bcrypt.hash('bon-mot-de-passe', 4);
  const calls: string[] = [];
  (pool as any).query = async (sql: string) => {
    calls.push(sql);
    return { rows: sql.includes('password_hash') ? [{ password_hash: hash }] : [{ totp_enabled: false }], rowCount: 1 };
  };
  const app = Fastify();
  app.decorate('auth', async (req: any) => {
    req.user = { id: 3, username: 'c', isAdmin: false };
  });
  await app.register((await import('@fastify/jwt')).default, { secret: 'x' });
  await app.register(authRoutes);
  const writes = () => calls.filter((s) => /^(UPDATE|DELETE)/.test(s)).length;
  const setup = (payload: object) => app.inject({ method: 'POST', url: '/auth/totp/setup', payload });
  const del = (payload: object) => app.inject({ method: 'DELETE', url: '/auth/passkeys/abc', payload });
  assert.equal((await setup({})).statusCode, 401);
  assert.equal((await setup({ password: 'faux' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'DELETE', url: '/auth/passkeys/abc' })).statusCode, 401);
  assert.equal((await del({ password: 'faux' })).statusCode, 401);
  assert.equal(writes(), 0);
  assert.equal((await setup({ password: 'bon-mot-de-passe' })).statusCode, 200);
  assert.equal((await del({ password: 'bon-mot-de-passe' })).statusCode, 200);
  assert.equal(writes(), 2);
});
