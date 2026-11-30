/** +33612345678 -> "06 12 34 56 78" ; les autres formats restent lisibles. */
export function formatNumber(n: string | null | undefined): string {
  if (!n) return 'Numéro masqué';
  if (/^\+33\d{9}$/.test(n)) return ('0' + n.slice(3)).replace(/(\d{2})(?=\d)/g, '$1 ');
  return n;
}

/** Saisie libre -> chaîne à composer (l'opérateur attend 0033... plutôt que +33...). */
export function toDialable(input: string): string {
  const n = input.replace(/[^\d+*#]/g, '');
  return n.startsWith('+') ? '00' + n.slice(1) : n;
}

export function formatDuration(sec: number | null | undefined): string {
  if (sec == null) return '–';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 60) return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
  // Au-delà de 10 min, les secondes n'apportent rien et rendent « 38 min 00 » ambigu
  if (m >= 10) return `${m} min`;
  return m ? `${m} min ${String(s).padStart(2, '0')} s` : `${s} s`;
}

export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  const time = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `Aujourd'hui ${time}`;
  if (d.toDateString() === yesterday.toDateString()) return `Hier ${time}`;
  return `${d.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' })} ${time}`;
}

/** Accord d'un mot seul : (1, 'filiale') -> "filiale", (2, 'filiale') -> "filiales" */
export const pluralize = (n: number, word: string) => `${word}${n > 1 ? 's' : ''}`;

/** 1 appel, 2 appels */
export const plural = (n: number, word: string) => `${n} ${pluralize(n, word)}`;

/** Jour AAAA-MM-JJ -> texte français (midi : pas de décalage de jour selon le fuseau). */
export const formatDay = (d: string, options: Intl.DateTimeFormatOptions) =>
  new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', options);

/** Saisie « un par ligne » (ou séparée par , ;) -> valeurs non vides. */
export const splitList = (s: string) => s.split(/[\n,;]/).map((x) => x.trim()).filter(Boolean);
