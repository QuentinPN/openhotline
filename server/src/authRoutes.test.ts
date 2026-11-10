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
