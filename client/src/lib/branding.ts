// Marque en vigueur (nom, thème, logo : Réglages > Apparence) et mode clair/sombre de l'utilisateur.
// Seule source du nom affiché et du logo dans l'interface : useBranding() dans les composants, appName() ailleurs.
import { useSyncExternalStore } from 'react';
import { apiBase } from './apiBase';
import { APP_NAME } from './brand';
import { PRESETS, themeVars, type ColorMode, type Scheme } from './theme';

/** Marque publique (GET /branding, cf. server/src/branding.ts publicBranding) ; `logoUrl` relatif à l'API, null = logo par défaut. */
export type Branding = { name: string; slug: string; preset: string; accent: string | null; logoUrl: string | null };

export const DEFAULT_BRANDING: Branding = { name: APP_NAME, slug: APP_NAME.toLowerCase(), preset: PRESETS[0].id, accent: null, logoUrl: null };
/** Logo par défaut, fourni avec l'appli web (public/icon.svg). */
const DEFAULT_LOGO = '/icon.svg';

// Dernière marque connue (affichée tout de suite au prochain lancement, sans attendre le serveur) et mode choisi
const BRANDING_KEY = 'openhotline.branding';
const MODE_KEY = 'openhotline.colorMode';

function readStored<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}
function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* stockage indisponible : valable jusqu'au rechargement */
  }
}

const storedMode = readStored<ColorMode>(MODE_KEY);
/** Marque stockée utilisable telle quelle (forme vérifiée) ; sinon ignorée. */
const isBranding = (b: unknown): b is Branding => {
  const o = b as Record<string, unknown> | null;
  return (
    !!o && typeof o === 'object' &&
    typeof o.name === 'string' && !!o.name && typeof o.slug === 'string' && typeof o.preset === 'string' &&
    (o.accent === null || typeof o.accent === 'string') && (o.logoUrl === null || typeof o.logoUrl === 'string')
  );
};
const storedBranding = readStored<unknown>(BRANDING_KEY);
let branding: Branding = isBranding(storedBranding) ? storedBranding : DEFAULT_BRANDING;
let mode: ColorMode = storedMode === 'light' || storedMode === 'dark' ? storedMode : 'system';

const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const changed = () => {
  apply();
  listeners.forEach((l) => l());
};

export const useBranding = () => useSyncExternalStore(subscribe, () => branding);
export const useColorMode = () => useSyncExternalStore(subscribe, () => mode);

/** Nom affiché en vigueur, hors composants React (messages, titres). */
export const appName = () => branding.name;
/** Nom de fichier généré par l'appli, préfixé du nom affiché (ex. « hotline-dupont-codes-de-secours.txt »). */
export const brandFileName = (suffix: string) => `${branding.slug}-${suffix}`;
export const logoSrc = (b: Branding) => (b.logoUrl ? apiBase + b.logoUrl : DEFAULT_LOGO);

export function setBranding(b: Branding) {
  branding = b;
  store(BRANDING_KEY, b);
  changed();
}

export function setColorMode(m: ColorMode) {
  mode = m;
  store(MODE_KEY, m);
  changed();
}

/** Marque à jour depuis le serveur (route publique : aussi sur l'écran de connexion). Hors ligne : on garde la dernière connue. */
export const loadBranding = () =>
  fetch(`${apiBase}/branding`)
    .then((r) => (r.ok ? (r.json() as Promise<Branding>) : Promise.reject(new Error(`Erreur ${r.status}`))))
    .then(setBranding)
    .catch(() => {});

const systemDark = () => matchMedia('(prefers-color-scheme: dark)');

/** Mode effectif : celui de l'utilisateur, ou celui du système. */
const currentScheme = (): Scheme => (mode === 'system' ? (systemDark().matches ? 'dark' : 'light') : mode);

/** Thème, icône de l'onglet et couleur de la barre du navigateur. */
function apply() {
  const scheme = currentScheme();
  const vars = themeVars(branding.preset, branding.accent, scheme);
  const root = document.documentElement;
  let style = document.getElementById('theme');
  if (!style) {
    style = document.createElement('style');
    style.id = 'theme';
    document.head.append(style);
  }
  // :where() : spécificité nulle, la feuille d'impression (styles.css) garde la main
  style.textContent = `:where(:root){${Object.entries(vars).map(([k, v]) => `${k}:${v}`).join(';')};color-scheme:${scheme}}`;
  root.dataset.scheme = scheme;
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (icon) {
    icon.href = logoSrc(branding);
    icon.removeAttribute('type');
  }
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', vars['--accent']);
}

/** Au démarrage, avant le premier affichage : dernière marque connue, puis celle du serveur ; suit le mode du système. */
export function startBranding() {
  apply();
  systemDark().addEventListener('change', () => mode === 'system' && apply());
  void loadBranding();
}
