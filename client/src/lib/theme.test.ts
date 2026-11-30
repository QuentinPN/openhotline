import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contrast } from './color';
import { MIN_TEXT_CONTRAST, themeVars, type Scheme } from './theme';
// Préréglages réels, définis par le serveur et reçus avec la marque (GET /branding)
import { PRESETS, findPreset } from '../../../server/src/themes';

const SCHEMES: Scheme[] = ['light', 'dark'];
/** Accents libres couvrant tout l'espace RGB (6 niveaux par composante), plus « pas d'accent libre ». */
const LEVELS = ['00', '33', '66', '99', 'cc', 'ff'];
const ACCENTS = [null, ...LEVELS.flatMap((r) => LEVELS.flatMap((g) => LEVELS.map((b) => `#${r}${g}${b}`)))];

test('WCAG AA quel que soit le préréglage, le mode et l’accent libre : texte sur accent (et survol), accent sur les fonds', () => {
  for (const preset of PRESETS) {
    for (const scheme of SCHEMES) {
      for (const accent of ACCENTS) {
        const v = themeVars(preset, accent, scheme);
        const where = `${preset.id} / ${scheme} / ${accent}`;
        for (const [fg, bg] of [
          ['--on-accent', '--accent'],
          ['--on-accent', '--accent-hover'],
          ['--accent', '--surface'],
          ['--accent', '--bg'],
          ['--accent', '--accent-soft'],
        ]) {
          assert.ok(contrast(v[fg], v[bg]) >= MIN_TEXT_CONTRAST, `${where} : ${fg} sur ${bg} = ${contrast(v[fg], v[bg]).toFixed(2)}`);
        }
      }
    }
  }
});

test('palettes des préréglages : texte et texte secondaire lisibles sur tous les fonds', () => {
  for (const preset of PRESETS) {
    for (const scheme of SCHEMES) {
      const v = themeVars(preset, null, scheme);
      for (const fg of ['--text', '--muted']) {
        for (const bg of ['--bg', '--surface', '--surface-2']) {
          assert.ok(contrast(v[fg], v[bg]) >= MIN_TEXT_CONTRAST, `${preset.id} / ${scheme} : ${fg} sur ${bg}`);
        }
      }
    }
  }
});

test('accent libre déjà lisible : conservé tel quel ; trop clair en mode clair : assombri en gardant sa teinte', () => {
  const neutre = findPreset('neutre')!;
  assert.equal(themeVars(neutre, '#1d5fb8', 'light')['--accent'], '#1d5fb8');
  const yellow = themeVars(neutre, '#ffff00', 'light')['--accent'];
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(yellow.slice(i, i + 2), 16));
  assert.ok(r === g && b === 0 && r < 0xff, `jaune assombri attendu, obtenu ${yellow}`);
});
