import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
const { config } = await import('./config.js');

/** Adresse vue par l'API (req.ip) selon l'émetteur de la connexion et son X-Forwarded-For. */
const ipVue = async (remoteAddress: string, xff: string) => {
  const app = Fastify({ trustProxy: config.trustProxy });
  app.get('/ip', async (req) => req.ip);
  const r = await app.inject({ method: 'GET', url: '/ip', remoteAddress, headers: { 'x-forwarded-for': xff } });
  await app.close();
  return r.body;
};

test('client direct : X-Forwarded-For ignoré (S-03)', async () => {
  assert.equal(await ipVue('203.0.113.5', '1.2.3.4'), '203.0.113.5');
});

test('proxy local : X-Forwarded-For cru', async () => {
  assert.equal(await ipVue('127.0.0.1', '1.2.3.4'), '1.2.3.4');
});

test('proxy du réseau privé : première adresse non approuvée en partant de la droite', async () => {
  assert.equal(await ipVue('172.18.0.3', '6.6.6.6, 198.51.100.7'), '198.51.100.7');
});
