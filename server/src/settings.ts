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
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Nettoie des réglages reçus du client ; lève une erreur lisible si invalides. */
export function validateSettings(input: any): HotlineSettings {
  const s = { ...DEFAULT_SETTINGS, ...input } as HotlineSettings;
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
  return {
    mode: s.mode,
    timezone: s.timezone,
    week,
    closedDates: [...new Set((s.closedDates ?? []).filter((x) => DATE.test(x)))].sort(),
    ringSeconds,
    voicemail: !!s.voicemail,
  };
}

export async function getSettings(): Promise<HotlineSettings> {
  const { rows } = await pool.query(`SELECT value FROM settings WHERE key = 'hotline'`);
  return rows[0] ? { ...DEFAULT_SETTINGS, ...rows[0].value } : DEFAULT_SETTINGS;
}

export async function saveSettings(s: HotlineSettings) {
  await pool.query(
    `INSERT INTO settings (key, value) VALUES ('hotline', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [s],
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
