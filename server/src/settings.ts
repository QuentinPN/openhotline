import { pool } from './db.js';

export type Range = { from: string; to: string };
/** Jours ISO : 1 = lundi ... 7 = dimanche */
export type Weekday = '1' | '2' | '3' | '4' | '5' | '6' | '7';

export type HotlineSettings = {
  mode: 'auto' | 'open' | 'closed'; // auto = selon les horaires
  timezone: string;
  week: Record<Weekday, Range[]>;
  closedDates: string[]; // jours fériés / fermetures exceptionnelles (AAAA-MM-JJ)
  ringSeconds: number; // durée de sonnerie avant la messagerie
  voicemail: boolean;
  /** Tous les agents disponibles sont en ligne : l'appelant patiente en musique jusqu'à N secondes (0 = pas de file) */
  queueSeconds: number;
  /** Catégories proposées en fin d'appel (statistiques) */
  categories: string[];
  /** Rapport du mois écoulé envoyé automatiquement à chaque société mère, le 1er du mois */
  reportsAuto: boolean;
  /** Secondes sans sonnerie après chaque appel, pour finir la note (0 = aucune) */
  wrapUpSeconds: number;
  /** Prévenus par e-mail si la ligne OVH tombe */
  alertEmails: string[];
  /** Niveau des journaux techniques : info (normal), debug (détaillé), trace (tout) */
  logLevel: 'info' | 'debug' | 'trace';
  /** Effacement automatique des anciennes données (désactivé par défaut) */
  retentionEnabled: boolean;
  /** Conservation (mois, 0 = illimitée) : messages vocaux, puis historique des appels et notes */
  retentionVoicemailMonths: number;
  retentionCallsMonths: number;
};

const WORKDAY: Range[] = [
  { from: '09:00', to: '12:30' },
  { from: '13:30', to: '18:00' },
];

export const DEFAULT_SETTINGS: HotlineSettings = {
  mode: 'auto',
  timezone: 'Europe/Paris',
  week: { '1': WORKDAY, '2': WORKDAY, '3': WORKDAY, '4': WORKDAY, '5': WORKDAY, '6': [], '7': [] },
  closedDates: [],
  ringSeconds: 25,
  voicemail: true,
  queueSeconds: 120,
  categories: ['Panne / incident', 'Question', 'Facturation', 'Commercial', 'Autre'],
  reportsAuto: false,
  wrapUpSeconds: 10,
  alertEmails: [],
  logLevel: 'info',
  retentionEnabled: false,
  retentionVoicemailMonths: 6,
  retentionCallsMonths: 24,
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Nettoie des réglages reçus du client (champs absents repris de `base`) ; lève une erreur lisible si invalides. */
export function validateSettings(input: any, base: HotlineSettings = DEFAULT_SETTINGS): HotlineSettings {
  const s = { ...base, ...input } as HotlineSettings;
  if (!['auto', 'open', 'closed'].includes(s.mode)) throw new Error('Mode invalide');
  try {
    new Intl.DateTimeFormat('fr-FR', { timeZone: s.timezone });
  } catch {
    throw new Error('Fuseau horaire invalide');
  }
  const week = {} as HotlineSettings['week'];
  for (const d of ['1', '2', '3', '4', '5', '6', '7'] as Weekday[]) {
    const ranges: Range[] = Array.isArray(s.week?.[d]) ? s.week[d] : [];
    for (const r of ranges) {
      if (!TIME.test(r.from) || !TIME.test(r.to) || r.from >= r.to) {
        throw new Error(`Horaire invalide : ${r.from} – ${r.to}`);
      }
    }
    week[d] = ranges.map((r) => ({ from: r.from, to: r.to })).sort((a, b) => a.from.localeCompare(b.from));
  }
  const ringSeconds = Math.round(Number(s.ringSeconds));
  if (!(ringSeconds >= 10 && ringSeconds <= 120)) throw new Error('Durée de sonnerie : entre 10 et 120 secondes');
  const queueSeconds = Math.round(Number(s.queueSeconds));
  if (!(queueSeconds >= 0 && queueSeconds <= 600)) throw new Error("Durée d'attente : entre 0 et 600 secondes");
  const categories = [...new Set((Array.isArray(s.categories) ? s.categories : []).map((c) => String(c).trim()).filter(Boolean))];
  if (categories.length > 15 || categories.some((c) => c.length > 40)) throw new Error('15 catégories maximum, de 40 caractères chacune');
  const wrapUpSeconds = Math.round(Number(s.wrapUpSeconds));
  if (!(wrapUpSeconds >= 0 && wrapUpSeconds <= 120)) throw new Error("Temps après appel : entre 0 et 120 secondes");
  const alertEmails = [...new Set((s.alertEmails ?? []).map((e) => String(e).trim()).filter(Boolean))];
  const badEmail = alertEmails.find((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  if (badEmail) throw new Error(`Adresse e-mail invalide : ${badEmail}`);
  const months = (v: unknown, label: string) => {
    const n = Math.round(Number(v));
    if (!(n >= 0 && n <= 120)) throw new Error(`${label} : entre 0 (illimité) et 120 mois`);
    return n;
  };
  const retentionVoicemailMonths = months(s.retentionVoicemailMonths, 'Conservation des messages vocaux');
  const retentionCallsMonths = months(s.retentionCallsMonths, "Conservation de l'historique");
  return {
    mode: s.mode,
    timezone: s.timezone,
    week,
    closedDates: [...new Set((s.closedDates ?? []).filter((x) => DATE.test(x)))].sort(),
    ringSeconds,
    voicemail: !!s.voicemail,
    queueSeconds,
    categories,
    reportsAuto: !!s.reportsAuto,
    wrapUpSeconds,
    alertEmails,
    logLevel: (['info', 'debug', 'trace'] as const).includes(s.logLevel) ? s.logLevel : 'info',
    retentionEnabled: !!s.retentionEnabled,
    retentionVoicemailMonths,
    retentionCallsMonths,
  };
}

export async function getSettings(): Promise<HotlineSettings> {
  const { rows } = await pool.query(`SELECT value FROM settings WHERE key = 'hotline'`);
  return rows[0] ? { ...DEFAULT_SETTINGS, ...rows[0].value } : DEFAULT_SETTINGS;
}

/**
 * Enregistre seulement les champs fournis (fusion jsonb en un seul UPDATE) : un PUT partiel
 * ne remet pas les autres champs aux défauts et deux écritures concurrentes ne s'écrasent pas.
 */
export async function saveSettings(input: any) {
  const base = await getSettings();
  const s = validateSettings(input, base);
  const patch = Object.fromEntries(Object.entries(s).filter(([k]) => input && typeof input === 'object' && k in input));
  await pool.query(
    `INSERT INTO settings (key, value) VALUES ('hotline', $1)
     ON CONFLICT (key) DO UPDATE SET value = settings.value || EXCLUDED.value, updated_at = now()`,
    [patch],
  );
}

/** Date, jour et heure locaux dans le fuseau de la hotline. */
function localNow(timezone: string, now: Date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const weekday = String(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday) + 1) as Weekday;
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, weekday };
}

export function isOpen(s: HotlineSettings, now = new Date()): boolean {
  if (s.mode !== 'auto') return s.mode === 'open';
  const { date, time, weekday } = localNow(s.timezone, now);
  if (s.closedDates.includes(date)) return false;
  return (s.week[weekday] ?? []).some((r) => time >= r.from && time < r.to);
}
