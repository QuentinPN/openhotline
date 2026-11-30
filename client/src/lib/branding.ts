// Marque en vigueur (nom, thème, logo : Réglages > Apparence) et mode clair/sombre de l'utilisateur.
// Seule source du nom affiché et du logo dans l'interface : useBranding() dans les composants, appName() ailleurs.
import { useSyncExternalStore } from 'react';
import { apiBase } from './apiBase';
import { APP_NAME } from './brand';
import { presetById, themeVars, type ColorMode, type Preset, type Scheme } from './theme';

/**
 * Marque publique (GET /branding, cf. server/src/branding.ts publicBranding) ; `logoUrl` relatif à l'API, null = logo
 * par défaut ; `presets` : préréglages proposés (le premier est celui par défaut), définis par le serveur seul.
 */
export type Branding = { name: string; slug: string; preset: string; accent: string | null; logoUrl: string | null; presets: Preset[] };

/** Repli si le serveur ne répond pas à temps et qu'aucune marque n'est en cache : nom par défaut, couleurs du système. */
const FALLBACK_BRANDING: Branding = { name: APP_NAME, slug: APP_NAME.toLowerCase(), preset: '', accent: null, logoUrl: null, presets: [] };
/** Attente maximale de la marque au premier lancement sur un appareil, avant d'afficher le repli. */
const BRANDING_WAIT_MS = 3000;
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
/** Marque stockée utilisable telle quelle (forme vérifiée, préréglages compris) ; sinon ignorée. */
const isBranding = (b: unknown): b is Branding => {
  const o = b as Record<string, unknown> | null;
  return (
    !!o && typeof o === 'object' &&
    typeof o.name === 'string' && !!o.name && typeof o.slug === 'string' && typeof o.preset === 'string' &&
    (o.accent === null || typeof o.accent === 'string') && (o.logoUrl === null || typeof o.logoUrl === 'string') &&
    Array.isArray(o.presets) && o.presets.length > 0
  );
};
const storedBranding = readStored<unknown>(BRANDING_KEY);
/** `known` : marque en cache ou reçue du serveur (ou attente dépassée) ; avant, ni nom ni logo ne sont affichés. */
let known = isBranding(storedBranding);
let branding: Branding = known ? (storedBranding as Branding) : FALLBACK_BRANDING;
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
/** Faux tant que la marque n'est pas connue : l'interface attend (cf. App), pour ne jamais montrer le nom par défaut. */
export const useBrandingKnown = () => useSyncExternalStore(subscribe, () => known);
export const useColorMode = () => useSyncExternalStore(subscribe, () => mode);

/** Nom affiché en vigueur, hors composants React (messages, titres). */
export const appName = () => branding.name;
/** Nom de fichier généré par l'appli, préfixé du nom affiché (ex. « hotline-dupont-codes-de-secours.txt »). */
export const brandFileName = (suffix: string) => `${branding.slug}-${suffix}`;
export const logoSrc = (b: Branding) => (b.logoUrl ? apiBase + b.logoUrl : DEFAULT_LOGO);

export function setBranding(b: Branding) {
  if (!isBranding(b)) return;
  branding = b;
  known = true;
  store(BRANDING_KEY, b);
  changed();
}

/** Marque inconnue après l'attente ou une erreur : on affiche le repli (remplacé dès que le serveur répond). */
function giveUpWaiting() {
  if (known) return;
  known = true;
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
    .catch(giveUpWaiting);

const systemDark = () => matchMedia('(prefers-color-scheme: dark)');

/** Mode effectif : celui de l'utilisateur, ou celui du système. */
const currentScheme = (): Scheme => (mode === 'system' ? (systemDark().matches ? 'dark' : 'light') : mode);

/** Élément du <head> désigné par `selector`, créé s'il manque (index.html n'en contient pas : rien par défaut). */
function headElement<K extends 'link' | 'meta' | 'style'>(tag: K, selector: string, attrs: Record<string, string>): HTMLElementTagNameMap[K] {
  let el = document.head.querySelector<HTMLElementTagNameMap[K]>(selector);
  if (!el) {
    el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    document.head.append(el);
  }
  return el;
}

/** Thème, icône de l'onglet et couleur de la barre du navigateur. */
function apply() {
  const scheme = currentScheme();
  const preset = presetById(branding.presets, branding.preset);
  // Sans préréglage connu (repli) : couleurs du système (styles.css)
  const vars = preset ? themeVars(preset, branding.accent, scheme) : {};
  const style = headElement('style', '#theme', { id: 'theme' });
  // :where() : spécificité nulle, la feuille d'impression (styles.css) garde la main
  style.textContent = `:where(:root){${[...Object.entries(vars).map(([k, v]) => `${k}:${v}`), `color-scheme:${scheme}`].join(';')}}`;
  document.documentElement.dataset.scheme = scheme;
  // Ni logo ni couleur par défaut tant que la marque n'est pas connue
  if (!known) return;
  headElement('link', 'link[rel="icon"]', { rel: 'icon' }).href = logoSrc(branding);
  const themeColor = headElement('meta', 'meta[name="theme-color"]', { name: 'theme-color' });
  if (vars['--accent']) themeColor.content = vars['--accent'];
  else themeColor.remove();
}

/**
 * Au démarrage, avant le premier affichage : dernière marque connue, puis celle du serveur ; suit le mode du système.
 * Sans marque en cache, l'interface attend la réponse du serveur, au plus BRANDING_WAIT_MS.
 */
export function startBranding() {
  apply();
  systemDark().addEventListener('change', () => mode === 'system' && apply());
  if (!known) setTimeout(giveUpWaiting, BRANDING_WAIT_MS);
  void loadBranding();
}
