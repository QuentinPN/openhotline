// Thèmes de l'interface : préréglages proposés dans Réglages > Apparence, palettes claire et sombre.
// Seule définition : le serveur valide le préréglage choisi, en tire les couleurs du manifeste PWA et transmet la liste
// aux clients avec la marque publique (GET /branding) ; le client en dérive les variables CSS (client/src/lib/theme.ts).
// Module sans dépendance (relu tel quel par les tests du client).

export type Palette = { bg: string; surface: string; surface2: string; border: string; text: string; muted: string; accent: string };
export type Preset = { id: string; label: string; light: Palette; dark: Palette };

/** Le premier est le thème par défaut. */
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

/** Préréglage d'après son identifiant ; undefined si inconnu. */
export const findPreset = (id: unknown) => PRESETS.find((p) => p.id === id);
