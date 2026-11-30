// Marque affichée (nom, thème, logo), réglée par l'administrateur : clé « branding » de la table settings.
import { APP_NAME } from './brand.js';
import { pool } from './db.js';

/**
 * Préréglages de thème : identifiants, accent et fond en mode clair (validation et manifeste PWA).
 * Repris de client/src/lib/theme.ts (PRESETS, palettes complètes) : à modifier ensemble, branding.test.ts vérifie qu'ils concordent.
 */
export const PRESETS = {
  neutre: { accent: '#0f6e6e', bg: '#f4f6f7' },
  ocean: { accent: '#1d5fb8', bg: '#f3f6fa' },
  foret: { accent: '#2f6b35', bg: '#f4f7f3' },
  ambre: { accent: '#94500a', bg: '#f8f6f2' },
  prune: { accent: '#7d2e7d', bg: '#f7f4f7' },
} as const;
export type PresetId = keyof typeof PRESETS;

export const NAME_MAX_LENGTH = 40;
/** Logo : 512 Ko au plus (un logo n'a pas besoin de plus, et il est servi sans authentification). */
export const LOGO_MAX_BYTES = 512 * 1024;
/** Logo par défaut, servi par l'appli web (client/public/icon.svg) : relatif au manifeste, publié à la racine du site. */
const DEFAULT_ICON = { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' };

export type LogoType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/svg+xml';
/** `v` : empreinte du fichier, mise dans l'URL (cache du navigateur invalidé à chaque nouveau logo). */
export type Logo = { type: LogoType; v: string; sizes: string };
export type Branding = { name: string; preset: PresetId; accent: string | null; logo: Logo | null };

export const DEFAULT_BRANDING: Branding = { name: APP_NAME, preset: 'neutre', accent: null, logo: null };

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Nom, préréglage et accent reçus du client (champs absents repris de `base`) ; lève une erreur lisible si invalides. */
export function validateBranding(input: any, base: Branding = DEFAULT_BRANDING): Branding {
  const s = { ...base, ...(input && typeof input === 'object' ? input : {}) };
  const name = typeof s.name === 'string' ? s.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > NAME_MAX_LENGTH || CONTROL_CHARS.test(name)) {
    throw new Error(`Nom affiché : entre 1 et ${NAME_MAX_LENGTH} caractères`);
  }
  if (typeof s.preset !== 'string' || !Object.hasOwn(PRESETS, s.preset)) throw new Error('Thème inconnu');
  if (s.accent !== null && !(typeof s.accent === 'string' && HEX_COLOR.test(s.accent))) {
    throw new Error("Couleur d'accent invalide (format #rrggbb)");
  }
  return { name, preset: s.preset as PresetId, accent: s.accent?.toLowerCase() ?? null, logo: base.logo };
}

const validLogo = (l: any): Logo | null =>
  l && typeof l.v === 'string' && typeof l.sizes === 'string' && ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'].includes(l.type) ? l : null;

/** Marque en vigueur ; une valeur stockée invalide (modifiée à la main) retombe sur la marque par défaut. */
export async function getBranding(): Promise<Branding> {
  const { rows } = await pool.query(`SELECT value FROM settings WHERE key = 'branding'`);
  const v = rows[0]?.value;
  if (!v) return DEFAULT_BRANDING;
  try {
    return validateBranding(v, { ...DEFAULT_BRANDING, logo: validLogo(v.logo) });
  } catch {
    return DEFAULT_BRANDING;
  }
}

/** Nom affiché en vigueur (e-mails, fichiers générés). */
export const brandName = async () => (await getBranding()).name;

/** Enregistre les champs fournis (fusion jsonb : le logo et le reste de la marque s'écrivent séparément sans s'écraser). */
export async function saveBranding(patch: Partial<Branding>) {
  await pool.query(
    `INSERT INTO settings (key, value) VALUES ('branding', $1)
     ON CONFLICT (key) DO UPDATE SET value = settings.value || EXCLUDED.value, updated_at = now()`,
    [patch],
  );
}

/** Nom utilisable dans un nom de fichier : ASCII, minuscules, tirets ; « openhotline » si rien ne reste. */
export function fileSlug(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return slug || fileSlug(APP_NAME);
}

/** URL du logo, relative à l'API ; l'empreinte change à chaque logo (cache du navigateur). */
const logoUrl = (logo: Logo) => `/branding/logo?v=${logo.v}`;

/** Ce que voient les clients, connectés ou non (écran de connexion) : `logoUrl` null = logo par défaut. */
export function publicBranding(b: Branding) {
  return { name: b.name, slug: fileSlug(b.name), preset: b.preset, accent: b.accent, logoUrl: b.logo ? logoUrl(b.logo) : null };
}

/** Segment d'URL sûr (pas de « // », ni de schéma, ni de caractère spécial). */
const PATH_PREFIX = /^(\/[\w.~-]+)*$/;

/**
 * Chemin public de l'API d'après l'en-tête X-Forwarded-Prefix posé par le proxy sur le manifeste (« /api » pour
 * deploy/Caddyfile et deploy/debian/nginx-openhotline.conf). Absent ou invalide : API servie à la racine (accès direct).
 */
export function apiPrefix(header: unknown): string {
  const v = typeof header === 'string' ? header.trim().replace(/\/+$/, '') : '';
  return PATH_PREFIX.test(v) ? v : '';
}

/**
 * Manifeste PWA, publié à la racine du site (nom et icône de l'appli installée, couleurs de la barre et de l'écran de
 * lancement). URL relatives au manifeste, sauf le logo, servi par l'API sous `prefix` (cf. apiPrefix).
 */
export function webManifest(b: Branding, prefix: string) {
  const preset = PRESETS[b.preset];
  return {
    name: b.name,
    short_name: b.name.length <= 12 ? b.name : b.name.slice(0, 12).trim(),
    start_url: './',
    scope: './',
    display: 'standalone',
    background_color: preset.bg,
    theme_color: b.accent ?? preset.accent,
    icons: [b.logo ? { src: prefix + logoUrl(b.logo), sizes: b.logo.sizes, type: b.logo.type } : DEFAULT_ICON],
  };
}

/**
 * Type réel d'une image d'après son contenu (le Content-Type annoncé n'est pas fiable) et dimensions pour le manifeste
 * (« any » pour le SVG ou si illisibles). Null si ce n'est ni PNG, ni JPEG, ni WebP, ni SVG.
 */
export function sniffImage(buf: Buffer): { type: LogoType; sizes: string } | null {
  const size = (w: number, h: number) => (w > 0 && h > 0 ? `${w}x${h}` : 'any');
  if (buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { type: 'image/png', sizes: size(buf.readUInt32BE(16), buf.readUInt32BE(20)) };
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    // Dimensions dans le premier segment SOF (C0 à CF, sauf C4 DHT, C8 JPG et CC DAC)
    for (let i = 2; i + 9 < buf.length; ) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { type: 'image/jpeg', sizes: size(buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)) };
      }
      i += 2 + buf.readUInt16BE(i + 2);
    }
    return { type: 'image/jpeg', sizes: 'any' };
  }
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    const sizes =
      chunk === 'VP8 ' ? size(buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff)
      : chunk === 'VP8L' ? size(1 + (((buf[22] & 0x3f) << 8) | buf[21]), 1 + (((buf[24] & 0x0f) << 10) | (buf[23] << 2) | ((buf[22] & 0xc0) >> 6)))
      : chunk === 'VP8X' ? size(1 + buf.readUIntLE(24, 3), 1 + buf.readUIntLE(27, 3))
      : 'any';
    return { type: 'image/webp', sizes };
  }
  // SVG : texte commençant (après prologue XML, commentaires et DOCTYPE éventuels) par la balise <svg
  const head = buf.toString('utf8', 0, 2048).replace(/^\uFEFF/, '');
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)) {
    return { type: 'image/svg+xml', sizes: 'any' };
  }
  return null;
}
