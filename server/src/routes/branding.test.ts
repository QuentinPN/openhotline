import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import Fastify from 'fastify';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
process.env.BRANDING_DIR = mkdtempSync(join(tmpdir(), 'openhotline-branding-'));
const { pool } = await import('../db.js');
const { realtime } = await import('../realtime.js');
const { adminOnly } = await import('../guards.js');
const { brandingRoutes } = await import('./branding.js');

/** Table settings en mémoire : lecture de la clé « branding », écriture par fusion (comme jsonb ||). */
let stored: Record<string, any> | null;
let broadcasts: { type: string; data: any }[];
beforeEach(() => {
  stored = null;
  broadcasts = [];
  (pool as any).query = async (sql: string, params: any[] = []) => {
    if (/^\s*SELECT value FROM settings WHERE key = 'branding'/.test(sql)) return { rows: stored ? [{ value: stored }] : [] };
    if (/INSERT INTO settings[\s\S]*'branding'/.test(sql)) {
      stored = { ...stored, ...JSON.parse(JSON.stringify(params[0])) };
      return { rows: [] };
    }
    throw new Error(`requête inattendue : ${sql}`);
  };
  (realtime as any).broadcast = (type: string, data: any) => broadcasts.push({ type, data });
});

/** Authentification simulée (jeton + base) : en-tête x-role ; l'autorisation administrateur est la vraie. */
async function build() {
  const app = Fastify();
  app.decorate('auth', async (req: any, reply: any) => {
    const role = req.headers['x-role'];
    if (!role) return reply.code(401).send({ error: 'Non authentifié' });
    req.user = { id: 1, username: role, isAdmin: role === 'admin' };
  });
  app.decorate('adminOnly', adminOnly);
  await app.register(brandingRoutes);
  return app;
}

const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==',
  'base64',
);
const SVG = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><script>alert(1)</script></svg>');
const upload = (app: any, body: Buffer, contentType: string, role = 'admin') =>
  app.inject({ method: 'POST', url: '/branding/logo', headers: { 'x-role': role, 'content-type': contentType }, payload: body });

test('marque modifiée par un admin : lue sans être connecté et diffusée aux clients connectés', async () => {
  const app = await build();
  const put = await app.inject({ method: 'PUT', url: '/branding', headers: { 'x-role': 'admin' }, payload: { name: '  Hotline   Dupont ', preset: 'ocean', accent: '#AA3300' } });
  assert.equal(put.statusCode, 200);
  const pub = await app.inject({ method: 'GET', url: '/branding' });
  assert.equal(pub.statusCode, 200);
  const { presets, ...branding } = pub.json();
  assert.deepEqual(branding, { name: 'Hotline Dupont', slug: 'hotline-dupont', preset: 'ocean', accent: '#aa3300', logoUrl: null });
  // Palettes transmises avec la marque (le client n'en a pas de copie) ; la première est celle par défaut
  assert.equal(presets[0].id, 'neutre');
  assert.ok(presets.some((p: any) => p.id === 'ocean' && p.light.accent && p.dark.accent));
  assert.deepEqual(broadcasts, [{ type: 'branding', data: pub.json() }]);
});

test('écriture réservée aux administrateurs : 403 pour un agent, 401 sans connexion, rien de modifié', async () => {
  const app = await build();
  const writes = [
    { method: 'PUT', url: '/branding', payload: { name: 'Pirate' } },
    { method: 'POST', url: '/branding/logo', payload: PNG_1x1, headers: { 'content-type': 'image/png' } },
    { method: 'DELETE', url: '/branding/logo' },
  ];
  for (const w of writes) {
    for (const [role, code] of [['agent', 403], [undefined, 401]] as const) {
      const r = await app.inject({ ...w, headers: { ...w.headers, ...(role ? { 'x-role': role } : {}) } } as any);
      assert.equal(r.statusCode, code, `${w.method} ${w.url} (${role ?? 'anonyme'})`);
    }
  }
  assert.equal(stored, null);
  assert.deepEqual(broadcasts, []);
});

test('valeurs refusées : nom vide ou trop long, couleur hors #rrggbb, thème inconnu', async () => {
  const app = await build();
  for (const payload of [
    { name: '   ' },
    { name: 'x'.repeat(41) },
    { accent: 'red' },
    { accent: '#12345' },
    { preset: 'inconnu' },
    { preset: '__proto__' },
  ]) {
    const r = await app.inject({ method: 'PUT', url: '/branding', headers: { 'x-role': 'admin' }, payload });
    assert.equal(r.statusCode, 400, JSON.stringify(payload));
  }
  assert.equal(stored, null);
});

test('logo : type vérifié sur le contenu (GIF annoncé PNG refusé), au-delà de 512 Ko refusé', async () => {
  const app = await build();
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(100)]);
  assert.equal((await upload(app, gif, 'image/png')).statusCode, 400);
  const huge = Buffer.concat([PNG_1x1, Buffer.alloc(512 * 1024)]);
  assert.equal((await upload(app, huge, 'image/png')).statusCode, 413);
  assert.equal(stored, null);
  assert.equal((await app.inject({ method: 'GET', url: '/branding/logo' })).statusCode, 404);
});

test('logo SVG : servi en image, avec CSP bloquant tout script et sans devinette du type', async () => {
  const app = await build();
  const up = await upload(app, SVG, 'image/svg+xml');
  assert.equal(up.statusCode, 200);
  const { logoUrl } = up.json();
  assert.match(logoUrl, /^\/branding\/logo\?v=\w+$/);
  const r = await app.inject({ method: 'GET', url: logoUrl });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['content-type'], 'image/svg+xml');
  assert.equal(r.headers['content-security-policy'], "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.equal(r.body, SVG.toString());
});

test('nouveau logo : nouvelle URL (cache du navigateur invalidé) ; logo par défaut rétabli : fichier supprimé', async () => {
  const app = await build();
  const first = (await upload(app, SVG, 'image/svg+xml')).json().logoUrl;
  const second = (await upload(app, PNG_1x1, 'application/octet-stream')).json().logoUrl;
  assert.notEqual(second, first);
  assert.equal((await app.inject({ method: 'GET', url: second })).headers['content-type'], 'image/png');

  const del = await app.inject({ method: 'DELETE', url: '/branding/logo', headers: { 'x-role': 'admin' } });
  assert.equal(del.json().logoUrl, null);
  assert.equal((await app.inject({ method: 'GET', url: second })).statusCode, 404);
  assert.equal(existsSync(join(process.env.BRANDING_DIR!, 'logo')), false);
  assert.equal(broadcasts.at(-1)?.data.logoUrl, null);
});

test('manifeste PWA : nom, couleur et icône de la marque en vigueur, sans connexion ; URL relatives au manifeste', async () => {
  const app = await build();
  const before = await app.inject({ method: 'GET', url: '/manifest.webmanifest' });
  assert.equal(before.statusCode, 200);
  assert.match(String(before.headers['content-type']), /^application\/manifest\+json/);
  const m0 = before.json();
  assert.equal(m0.name, 'OpenHotline');
  // Résolues par le navigateur contre l'URL du manifeste (racine du site, éventuellement sous un chemin)
  const site = 'https://hotline.example/sous-chemin/';
  const manifestUrl = new URL('manifest.webmanifest', site);
  assert.equal(new URL(m0.start_url, manifestUrl).href, site);
  assert.equal(new URL(m0.scope, manifestUrl).href, site);
  assert.equal(new URL(m0.icons[0].src, manifestUrl).href, `${site}icon.svg`);

  await app.inject({ method: 'PUT', url: '/branding', headers: { 'x-role': 'admin' }, payload: { name: 'Support Dupont', preset: 'foret', accent: null } });
  await upload(app, PNG_1x1, 'image/png');
  const m = (await app.inject({ method: 'GET', url: '/manifest.webmanifest' })).json();
  assert.equal(m.name, 'Support Dupont');
  assert.equal(m.theme_color, '#2f6b35'); // accent clair du préréglage Forêt
  assert.equal(m.icons[0].type, 'image/png');
  assert.equal(m.icons[0].sizes, '1x1');
});

test('manifeste PWA : logo publié sous le chemin public de l’API indiqué par le proxy (X-Forwarded-Prefix)', async () => {
  const app = await build();
  const { logoUrl } = (await upload(app, PNG_1x1, 'image/png')).json();
  const iconFor = async (headers: Record<string, string>) =>
    (await app.inject({ method: 'GET', url: '/manifest.webmanifest', headers })).json().icons[0].src;

  assert.equal(await iconFor({ 'x-forwarded-prefix': '/api' }), `/api${logoUrl}`);
  assert.equal(await iconFor({ 'x-forwarded-prefix': '/hotline/api/' }), `/hotline/api${logoUrl}`);
  // Sans proxy, l'API est à la racine ; une valeur qui sortirait du site est ignorée
  assert.equal(await iconFor({}), logoUrl);
  assert.equal(await iconFor({ 'x-forwarded-prefix': '//autre.example' }), logoUrl);
  assert.equal(await iconFor({ 'x-forwarded-prefix': '/api/../..' }), logoUrl);
  assert.equal(await iconFor({ 'x-forwarded-prefix': '/./api' }), logoUrl);
});
