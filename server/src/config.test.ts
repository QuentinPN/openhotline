import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

/** Charge config.ts dans un processus à part (le module lit l'environnement à l'import). */
const load = (env: Record<string, string>) => {
  const e: Record<string, string | undefined> = { ...process.env, ...env };
  for (const k of ['JWT_SECRET', 'INTERNAL_TOKEN', 'ADMIN_PASSWORD', 'NODE_ENV']) if (!(k in env)) delete e[k];
  return spawnSync(
    process.execPath,
    ['--import', 'tsx', '-e', "import('./src/config.js').then(m => console.log(m.isInternalToken('a'), m.isInternalToken('b')))"],
    { env: e as NodeJS.ProcessEnv, encoding: 'utf8' },
  );
};

test('production : refuse les secrets par défaut (B04)', () => {
  const r = load({ NODE_ENV: 'production' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /JWT_SECRET doit être défini/);
});

test('production avec secrets définis ; jeton interne comparé (B04)', () => {
  const r = load({ NODE_ENV: 'production', JWT_SECRET: 's', INTERNAL_TOKEN: 'a', ADMIN_PASSWORD: 'p' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'true false');
});

test('sans WEBAUTHN_RP_ID et avec CORS_ORIGIN non-URL : le démarrage ne plante pas, passkeys désactivées', () => {
  const r = load({ CORS_ORIGIN: '*', WEBAUTHN_RP_ID: '', JWT_SECRET: 's', INTERNAL_TOKEN: 'a', ADMIN_PASSWORD: 'p' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /Passkeys désactivées/);
});
