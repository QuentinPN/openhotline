import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';

const FP = 'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89';
const HASH = 'q83vASNFZ4mrze8BI0VniavN7wEjRWeJq83vASNFZ4k';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
process.env.ANDROID_PACKAGE = 'io.github.quentinpn.openhotline';
process.env.ANDROID_CERT_SHA256 = FP;
const { config, androidOrigin } = await import('./config.js');
const { authRoutes } = await import('./routes/auth.js');

test('origine android:apk-key-hash : base64url sans padding de l’empreinte', () => {
  assert.equal(androidOrigin(FP), `android:apk-key-hash:${HASH}`);
  assert.ok(config.webauthn.origins.includes(`android:apk-key-hash:${HASH}`));
});

test('assetlinks.json servi sans authentification', async () => {
  const app = Fastify();
  await app.register((await import('@fastify/jwt')).default, { secret: 'x' });
  await app.register(authRoutes);
  const r = await app.inject({ method: 'GET', url: '/.well-known/assetlinks.json' });
  assert.equal(r.statusCode, 200);
  assert.match(String(r.headers['content-type']), /application\/json/);
  assert.deepEqual(r.json(), [
    {
      relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
      target: { namespace: 'android_app', package_name: 'io.github.quentinpn.openhotline', sha256_cert_fingerprints: [FP] },
    },
  ]);
});
