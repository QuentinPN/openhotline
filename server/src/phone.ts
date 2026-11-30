import { config } from './config.js';

/**
 * Normalise un numéro au format E.164 pour pouvoir le retrouver dans le carnet,
 * quel que soit le format envoyé par l'opérateur (0033..., +33..., 06...).
 */
export function normalizeNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let n = raw.replace(/[^\d+]/g, '');
  if (!n) return null;
  if (n.startsWith('00')) n = '+' + n.slice(2);
  else if (n.startsWith('0') && n.length === 10) n = `+${config.defaultCountryCode}${n.slice(1)}`;
  return n;
}

/** Normalise une liste de numéros : valeurs vides ignorées, doublons retirés. */
export const normalizeNumbers = (raws: (string | null | undefined)[]): string[] => [
  ...new Set(raws.map(normalizeNumber).filter((p): p is string => !!p)),
];
