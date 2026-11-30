// Marque personnalisée (Réglages > Apparence) : appliquée sans rebuild, jusqu'à l'écran de connexion des autres navigateurs.
import { expect, test } from '@playwright/test';
import { login } from '../lib/agents';
import { adminAccount, resetBranding } from '../lib/api';
import { BASE_URL } from '../stack';

const NAME = 'Hotline Dupont';
/** Accent clair du préréglage Forêt (server/src/themes.ts) */
const FORET_ACCENT = '#2f6b35';
const LOGO_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="#2f6b35"/></svg>';

test.afterEach(resetBranding);

/**
 * Script injecté avant tout chargement : note chaque apparition du nom ou du logo par défaut (titre, texte, images,
 * icône de l'onglet), y compris pendant l'analyse d'index.html et avant la réponse de GET /branding.
 */
function watchDefaults(defaultName: string) {
  const seen: string[] = [];
  (window as unknown as { defaultsSeen: string[] }).defaultsSeen = seen;
  const check = () => {
    if (document.title.includes(defaultName)) seen.push(`titre : ${document.title}`);
    if (document.body?.textContent?.includes(defaultName)) seen.push('texte de la page');
    if (document.querySelector('img[src$="/icon.svg"], link[rel="icon"][href$="/icon.svg"]')) seen.push('logo par défaut');
  };
  new MutationObserver(check).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
}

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

  // Autre navigateur, jamais connecté (rien en cache) : la marque est lue par la route publique
  const visitorContext = await browser.newContext({ baseURL: BASE_URL, colorScheme: 'light' });
  await visitorContext.addInitScript(watchDefaults, 'OpenHotline');
  const visitor = await visitorContext.newPage();
  await visitor.goto('/');
  await expect(visitor.getByRole('heading', { name: NAME })).toBeVisible();
  // Jamais de nom ni de logo par défaut, même pendant le chargement
  expect(await visitor.evaluate(() => (window as unknown as { defaultsSeen: string[] }).defaultsSeen)).toEqual([]);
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
