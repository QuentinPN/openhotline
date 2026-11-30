// Thèmes de l'interface : préréglages (palettes claire et sombre) et couleurs dérivées de l'accent.
// Les couleurs d'état (succès, danger, attention…) ne dépendent pas du thème : cf. styles.css.
import { HEX_COLOR, adjustUntil, contrast, mix, readableOn, shiftLightness } from './color';

export type Scheme = 'light' | 'dark';
/** Choix de chaque utilisateur : suivre le système ou forcer un mode. */
export type ColorMode = 'system' | Scheme;

type Palette = { bg: string; surface: string; surface2: string; border: string; text: string; muted: string; accent: string };
export type Preset = { id: string; label: string; light: Palette; dark: Palette };

/** Contraste minimal d'un texte (WCAG AA, texte normal). */
export const MIN_TEXT_CONTRAST = 4.5;

/**
 * Préréglages proposés dans Réglages > Apparence, le premier est le thème par défaut.
 * Identifiants, accent et fond clairs repris par le serveur (server/src/branding.ts, PRESETS : validation et manifeste) :
 * à modifier ensemble, server/src/branding.test.ts vérifie qu'ils concordent.
 */
export const PRESETS = [
  {
    id: 'neutre',
    label: 'Neutre',
    light: { bg: '#f4f6f7', surface: '#ffffff', surface2: '#eef1f2', border: '#dde2e5', text: '#182426', muted: '#5f6e72', accent: '#0f6e6e' },
    dark: { bg: '#101718', surface: '#172122', surface2: '#1f2b2c', border: '#2c3a3c', text: '#e6eeee', muted: '#93a4a6', accent: '#3fb5ad' },
  },
  {
    id: 'ocean',
    label: 'Océan',
    light: { bg: '#f3f6fa', surface: '#ffffff', surface2: '#eaf0f7', border: '#d6e0ec', text: '#15202e', muted: '#556579', accent: '#1d5fb8' },
    dark: { bg: '#0d1420', surface: '#141d2b', surface2: '#1b2637', border: '#2a3850', text: '#e5ecf5', muted: '#93a3b8', accent: '#6aa7f0' },
  },
  {
    id: 'foret',
    label: 'Forêt',
    light: { bg: '#f4f7f3', surface: '#ffffff', surface2: '#ecf1ea', border: '#d9e2d6', text: '#18241a', muted: '#5a6b5c', accent: '#2f6b35' },
    dark: { bg: '#0f1610', surface: '#162018', surface2: '#1e2a20', border: '#2c3b2e', text: '#e5eee5', muted: '#94a796', accent: '#6cc074' },
  },
  {
    id: 'ambre',
    label: 'Ambre',
    light: { bg: '#f8f6f2', surface: '#ffffff', surface2: '#f2eee6', border: '#e5ded1', text: '#2a2118', muted: '#6e6253', accent: '#94500a' },
    dark: { bg: '#17130e', surface: '#201a13', surface2: '#2a231a', border: '#3c3226', text: '#f1ebe2', muted: '#ab9f8f', accent: '#eaa54a' },
  },
  {
    id: 'prune',
    label: 'Prune',
    light: { bg: '#f7f4f7', surface: '#ffffff', surface2: '#f0eaf0', border: '#e2d8e2', text: '#251a26', muted: '#6a5b6b', accent: '#7d2e7d' },
    dark: { bg: '#161017', surface: '#1f1720', surface2: '#291f2a', border: '#3b2e3c', text: '#f0e8f0', muted: '#ab9cac', accent: '#d28bd3' },
  },
] as const satisfies readonly Preset[];

export type PresetId = (typeof PRESETS)[number]['id'];

export const presetById = (id: string): Preset => PRESETS.find((p) => p.id === id) ?? PRESETS[0];

/**
 * Variables CSS du thème pour un mode : palette du préréglage, accent libre éventuel à la place du sien.
 * L'accent est assombri (clair) ou éclairci (sombre) jusqu'à être lisible comme texte sur les fonds et sur sa
 * version douce ; le texte posé sur l'accent est le plus lisible entre blanc et le fond sombre du préréglage.
 */
export function themeVars(presetId: string, customAccent: string | null, scheme: Scheme): Record<string, string> {
  const preset = presetById(presetId);
  const p = preset[scheme];
  const light = scheme === 'light';
  const soft = (a: string) => mix(a, p.surface, light ? 0.12 : 0.2);
  const base = customAccent && HEX_COLOR.test(customAccent) ? customAccent : p.accent;
  const accent = adjustUntil(base, light, (c) => [p.bg, p.surface, soft(c)].every((bg) => contrast(c, bg) >= MIN_TEXT_CONTRAST));
  let onAccent = readableOn(accent, ['#ffffff', preset.dark.bg]);
  if (contrast(onAccent, accent) < MIN_TEXT_CONTRAST) onAccent = readableOn(accent, ['#ffffff', '#000000']);
  // Survol : on s'éloigne du texte posé dessus, le contraste ne fait qu'augmenter
  const hover = shiftLightness(accent, luminanceIsLight(onAccent) ? -0.06 : 0.06);
  return {
    '--bg': p.bg,
    '--surface': p.surface,
    '--surface-2': p.surface2,
    '--border': p.border,
    '--text': p.text,
    '--muted': p.muted,
    '--accent': accent,
    '--accent-soft': soft(accent),
    '--accent-hover': hover,
    '--on-accent': onAccent,
  };
}

const luminanceIsLight = (hex: string) => contrast(hex, '#000000') > contrast(hex, '#ffffff');
