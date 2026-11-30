// Thèmes de l'interface : couleurs dérivées d'un préréglage (palettes claire et sombre, reçues du serveur) et de l'accent.
// Les couleurs d'état (succès, danger, attention…) ne dépendent pas du thème : cf. styles.css.
import { HEX_COLOR, adjustUntil, contrast, mix, readableOn, shiftLightness } from './color';

export type Scheme = 'light' | 'dark';
/** Choix de chaque utilisateur : suivre le système ou forcer un mode. */
export type ColorMode = 'system' | Scheme;

type Palette = { bg: string; surface: string; surface2: string; border: string; text: string; muted: string; accent: string };
/** Préréglage proposé dans Réglages > Apparence : défini par le serveur (server/src/themes.ts), reçu avec la marque. */
export type Preset = { id: string; label: string; light: Palette; dark: Palette };

/** Contraste minimal d'un texte (WCAG AA, texte normal). */
export const MIN_TEXT_CONTRAST = 4.5;

/** Préréglage d'après son identifiant, sinon le premier (thème par défaut) ; undefined si la liste est vide. */
export const presetById = (presets: readonly Preset[], id: string): Preset | undefined => presets.find((p) => p.id === id) ?? presets[0];

/**
 * Variables CSS du thème pour un mode : palette du préréglage, accent libre éventuel à la place du sien.
 * L'accent est assombri (clair) ou éclairci (sombre) jusqu'à être lisible comme texte sur les fonds et sur sa
 * version douce ; le texte posé sur l'accent est le plus lisible entre blanc et le fond sombre du préréglage.
 */
export function themeVars(preset: Preset, customAccent: string | null, scheme: Scheme): Record<string, string> {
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
