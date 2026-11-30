// Marque personnalisée (Réglages > Apparence) : appliquée sans rebuild, jusqu'à l'écran de connexion des autres navigateurs.
import { expect, test } from '@playwright/test';
import { login } from '../lib/agents';
import { adminAccount, resetBranding } from '../lib/api';
import { BASE_URL } from '../stack';

const NAME = 'Hotline Dupont';
/** Accent clair du préréglage Forêt (client/src/lib/theme.ts) */
const FORET_ACCENT = '#2f6b35';
const LOGO_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="#2f6b35"/></svg>';

test.afterEach(resetBranding);

test('l’admin change nom, thème et logo : l’écran de connexion d’un autre navigateur les affiche', async ({ browser }) => {
  const adminContext = await browser.newContext({ baseURL: BASE_URL, permissions: ['microphone'] });
  const admin = await adminContext.newPage();
  await admin.goto('/');
  await login(admin, adminAccount());
  await admin.getByRole('button', { name: 'Réglages', exact: true }).first().click();

  const appearance = admin.locator('section', { has: admin.getByRole('heading', { name: 'Apparence' }) });
  await appearance.locator('input[type="file"]').setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(LOGO_SVG) });
  await expect(appearance.getByText('Logo enregistré')).toBeVisible();
  await appearance.getByLabel('Nom affiché').fill(NAME);
  await appearance.getByRole('radio', { name: 'Forêt' }).click();
  await appearance.getByRole('button', { name: "Enregistrer l'apparence" }).click();
  await expect(appearance.getByText('Apparence enregistrée')).toBeVisible();
  await adminContext.close();

  // Autre navigateur, jamais connecté : la marque est lue par la route publique
  const visitorContext = await browser.newContext({ baseURL: BASE_URL, colorScheme: 'light' });
  const visitor = await visitorContext.newPage();
  await visitor.goto('/');
  await expect(visitor.getByRole('heading', { name: NAME })).toBeVisible();
  await expect(visitor).toHaveTitle(NAME);
  const logo = visitor.locator('.login-card img');
  await expect(logo).toHaveAttribute('src', /\/api\/branding\/logo\?v=\w+$/);
  await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  const accent = await visitor.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  expect(accent).toBe(FORET_ACCENT);

  // Manifeste PWA servi à la racine par le proxy : URL résolues contre la sienne, logo joignable (chemin public de l'API)
  const manifestUrl = `${BASE_URL}/manifest.webmanifest`;
  const manifest = await (await visitor.request.get(manifestUrl)).json();
  expect(manifest.name).toBe(NAME);
  expect(new URL(manifest.start_url, manifestUrl).href).toBe(`${BASE_URL}/`);
  const icon = await visitor.request.get(new URL(manifest.icons[0].src, manifestUrl).href);
  expect(icon.status()).toBe(200);
  expect(icon.headers()['content-type']).toBe('image/svg+xml');
  await visitorContext.close();
});
