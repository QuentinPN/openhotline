import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

/** Charge config.ts dans un processus à part (le module lit l'environnement à l'import). */
const STRONG = 'x7Kp2mQ9vL4nR8wT3zY6';
const strongEnv = { NODE_ENV: 'production', JWT_SECRET: STRONG, INTERNAL_TOKEN: STRONG + '1', ADMIN_PASSWORD: STRONG, AMI_PASSWORD: STRONG + '2' };

const load = (env: Record<string, string>) => {
  const e: Record<string, string | undefined> = { ...process.env, ...env };
  for (const k of ['JWT_SECRET', 'INTERNAL_TOKEN', 'ADMIN_PASSWORD', 'AMI_PASSWORD', 'NODE_ENV']) if (!(k in env)) delete e[k];
  return spawnSync(
    process.execPath,
    ['--import', 'tsx', '-e', "import('./src/config.js').then(m => console.log(m.isInternalToken(process.env.INTERNAL_TOKEN ?? 'a'), m.isInternalToken('b')))"],
    { env: e as NodeJS.ProcessEnv, encoding: 'utf8' },
  );
};

test('production : refuse les secrets par défaut (B04)', () => {
  const r = load({ NODE_ENV: 'production' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /JWT_SECRET doit être défini/);
});

test('production avec secrets définis ; jeton interne comparé (B04)', () => {
  const r = load(strongEnv);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'true false');
});

test('sans WEBAUTHN_RP_ID et avec CORS_ORIGIN non-URL : le démarrage ne plante pas, passkeys désactivées', () => {
  const r = load({ CORS_ORIGIN: '*', WEBAUTHN_RP_ID: '', JWT_SECRET: 's', INTERNAL_TOKEN: 'a', ADMIN_PASSWORD: 'p' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /Passkeys désactivées/);
});

test('production : refuse les valeurs d exemple, insensible à la casse (S-02)', () => {
  for (const [k, v] of [['JWT_SECRET', ' Change-Moi '], ['INTERNAL_TOKEN', 'changeme'], ['ADMIN_PASSWORD', 'Password'], ['AMI_PASSWORD', 'openhotline']]) {
    const r = load({ ...strongEnv, [k]: v });
    assert.notEqual(r.status, 0, k);
    assert.match(r.stderr, new RegExp(`${k} doit être défini`));
  }
});

test('production : refuse les secrets trop courts (S-02)', () => {
  for (const k of ['JWT_SECRET', 'INTERNAL_TOKEN', 'AMI_PASSWORD']) {
    const r = load({ ...strongEnv, [k]: 'x7Kp2mQ9vL4nR8w' });
    assert.notEqual(r.status, 0, k);
    assert.match(r.stderr, new RegExp(`${k} trop faible`));
  }
  const r = load({ ...strongEnv, ADMIN_PASSWORD: 'x7Kp2m' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ADMIN_PASSWORD trop faible/);
});

test('hors production : valeurs de développement acceptées (S-02)', () => {
  const r = load({ CORS_ORIGIN: 'http://localhost:5173' });
  assert.equal(r.status, 0, r.stderr);
});
