import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';

const dir = mkdtempSync(join(tmpdir(), 'openhotline-livrables-'));
// Livrables standard : seul l'installeur Windows est présent sur ce serveur
writeFileSync(join(dir, 'OpenHotline-Setup.exe'), 'installeur à la marque');
// Fichier hors liste dans le dossier : jamais servi
writeFileSync(join(dir, 'secret.txt'), 'x');
process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
process.env.DOWNLOADS_DIR = dir;
process.env.RELEASES_URL = 'https://exemple.test/releases/latest/download/';
const { downloadRoutes } = await import('./downloads.js');

async function build() {
  const app = Fastify();
  await app.register(downloadRoutes);
  return app;
}

test('téléchargement : livrable présent sur le serveur servi en pièce jointe', async () => {
  const r = await (await build()).inject({ method: 'GET', url: '/telechargements/windows' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body, 'installeur à la marque');
  assert.match(String(r.headers['content-disposition']), /^attachment; filename="OpenHotline-Setup\.exe"$/);
});

test('téléchargement : livrable absent du serveur, redirection vers la release (RELEASES_URL)', async () => {
  const r = await (await build()).inject({ method: 'GET', url: '/telechargements/android' });
  assert.equal(r.statusCode, 302);
  assert.equal(r.headers.location, 'https://exemple.test/releases/latest/download/OpenHotline.apk');
});

test('téléchargement : seules les applis connues sont servies (ni chemin ni clé héritée)', async () => {
  const app = await build();
  for (const name of ['secret.txt', '..%2Fsecret.txt', '__proto__', 'toString']) {
    const r = await app.inject({ method: 'GET', url: `/telechargements/${name}` });
    assert.equal(r.statusCode, 404, name);
  }
});
