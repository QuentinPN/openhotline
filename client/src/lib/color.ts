// Calculs de couleurs (sRGB) et de contraste WCAG 2.x, sans dépendance au navigateur.

/** Couleur « #rrggbb » (seul format accepté pour l'accent libre, comme côté serveur). */
export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

type Rgb = [number, number, number];

const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const toHex = (rgb: Rgb) => '#' + rgb.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, '0')).join('');

/** Luminance relative WCAG (0 = noir, 1 = blanc). */
export function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Rapport de contraste WCAG entre deux couleurs (1 à 21). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Mélange : `weight` de `a` sur `b` (0 = b, 1 = a). */
export function mix(a: string, b: string, weight: number): string {
  const [ra, rb] = [toRgb(a), toRgb(b)];
  return toHex(ra.map((c, i) => c * weight + rb[i] * (1 - weight)) as Rgb);
}

// --- Teinte / saturation / luminosité : on ne déplace que la luminosité pour garder la teinte choisie

function toHsl(hex: string): Rgb {
  const [r, g, b] = toRgb(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function fromHsl([h, s, l]: Rgb): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b]: Rgb = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return toHex([(r + m) * 255, (g + m) * 255, (b + m) * 255]);
}

/** Même teinte, luminosité décalée de `delta` (-1 à 1), bornée. */
export function shiftLightness(hex: string, delta: number): string {
  const [h, s, l] = toHsl(hex);
  return fromHsl([h, s, Math.min(1, Math.max(0, l + delta))]);
}

/**
 * Assombrit (`darker`) ou éclaircit `hex` par petits pas jusqu'à ce que `accept` soit vrai.
 * Toujours atteint : au bout du compte la couleur devient noire ou blanche.
 */
export function adjustUntil(hex: string, darker: boolean, accept: (candidate: string) => boolean): string {
  let c = hex.toLowerCase();
  for (let i = 0; i < 100 && !accept(c); i++) c = shiftLightness(c, darker ? -0.01 : 0.01);
  return accept(c) ? c : darker ? '#000000' : '#ffffff';
}

/** Texte posé sur `fill` : le candidat le plus lisible (le premier en cas d'égalité). */
export const readableOn = (fill: string, candidates: string[]) =>
  candidates.reduce((best, c) => (contrast(c, fill) > contrast(best, fill) ? c : best));
