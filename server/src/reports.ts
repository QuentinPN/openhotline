import { brandName, fileSlug } from './branding.js';
import { CALL_SELECT, pool } from './db.js';
import { sendMail, smtpConfigured } from './mailer.js';
import { getSettings } from './settings.js';

/**
 * Rapport mensuel d'une société mère : tous les appels d'elle-même et de ses filiales.
 * Les appels sont rattachés aux sociétés par le numéro (contact, ou standard de la société).
 */

export type ReportCall = {
  date: string;
  time: string;
  direction: 'Entrant' | 'Sortant';
  result: string;
  company: string;
  contact: string;
  number: string;
  agent: string;
  wait_sec: number | null;
  duration_sec: number | null;
  category: string;
  voicemail_sec: number | null;
  notes?: string;
};

export type Report = Awaited<ReturnType<typeof buildReport>>;

export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function monthLabel(month: string) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Mois précédent (AAAA-MM) dans le fuseau de la hotline. */
export function previousMonth(timezone: string, now = new Date()) {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit' })
    .format(now)
    .split('-')
    .map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

function resultLabel(c: any) {
  if (c.status === 'answered') return 'Décroché';
  if (c.status === 'failed') return 'Sans réponse';
  if (c.voicemail_sec) return 'Message vocal';
  return c.after_hours ? 'Hors horaires' : 'Manqué';
}

export async function buildReport(groupId: number, month: string, opts: { notes?: boolean } = {}) {
  if (!MONTH.test(month)) throw new Error('Mois invalide (AAAA-MM)');
  const { timezone } = await getSettings();
  const { rows: grp } = await pool.query('SELECT id, name, report_emails FROM companies WHERE id = $1 AND parent_id IS NULL', [groupId]);
  if (!grp[0]) throw new Error('Société mère introuvable');
  const { rows: children } = await pool.query('SELECT id, name FROM companies WHERE parent_id = $1 ORDER BY lower(name)', [groupId]);

  const { rows } = await pool.query(
    `${CALL_SELECT}
     WHERE COALESCE(par.id, co.id) = $1
       AND c.started_at >= ($2::timestamp AT TIME ZONE $3)
       AND c.started_at <  (($2::timestamp + interval '1 month') AT TIME ZONE $3)
     ORDER BY c.started_at`,
    [groupId, `${month}-01`, timezone],
  );

  let notes = new Map<number, string>();
  if (opts.notes && rows.length) {
    const { rows: n } = await pool.query(
      `SELECT call_id, string_agg(body, ' / ' ORDER BY created_at) AS notes FROM call_notes WHERE call_id = ANY($1) GROUP BY call_id`,
      [rows.map((r) => r.id)],
    );
    notes = new Map(n.map((x) => [x.call_id, x.notes]));
  }

  const fmtDate = new Intl.DateTimeFormat('fr-FR', { timeZone: timezone, day: '2-digit', month: '2-digit', year: 'numeric' });
  const fmtTime = new Intl.DateTimeFormat('fr-FR', { timeZone: timezone, hour: '2-digit', minute: '2-digit' });
  const calls: ReportCall[] = rows.map((r) => ({
    date: fmtDate.format(r.started_at),
    time: fmtTime.format(r.started_at),
    direction: r.direction === 'inbound' ? 'Entrant' : 'Sortant',
    result: resultLabel(r),
    company: r.contact_company ?? '',
    contact: r.contact_name ?? '',
    number: r.number ?? '',
    agent: r.agent_name ?? '',
    wait_sec: r.direction === 'inbound' ? r.wait_sec : null,
    duration_sec: r.duration_sec,
    category: r.category ?? '',
    voicemail_sec: r.voicemail_sec,
    ...(opts.notes ? { notes: notes.get(r.id) ?? '' } : {}),
  }));

  const inbound = rows.filter((r) => r.direction === 'inbound');
  const answered = inbound.filter((r) => r.status === 'answered');
  const sum = (xs: any[], k: string) => xs.reduce((a, x) => a + (x[k] ?? 0), 0);

  const companies = [{ id: grp[0].id, name: grp[0].name }, ...children];
  const byCompany = companies.map((co) => {
    const mine = rows.filter((r) => r.company_id === co.id);
    const inb = mine.filter((r) => r.direction === 'inbound');
    return {
      id: co.id,
      name: co.name,
      inbound: inb.length,
      answered: inb.filter((r) => r.status === 'answered').length,
      missed: inb.filter((r) => r.status === 'missed').length,
      outbound: mine.length - inb.length,
      talk_sec: sum(mine, 'duration_sec'),
    };
  });

  const count = (key: (r: any) => string | null) => {
    const m = new Map<string, number>();
    for (const r of inbound) {
      const k = key(r);
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m].sort((a, b) => b[1] - a[1]);
  };

  return {
    group: { id: grp[0].id, name: grp[0].name, report_emails: grp[0].report_emails as string[] },
    month,
    label: monthLabel(month),
    totals: {
      inbound: inbound.length,
      answered: answered.length,
      missed: inbound.filter((r) => r.status === 'missed').length,
      voicemails: inbound.filter((r) => r.voicemail_sec).length,
      outbound: rows.length - inbound.length,
      talk_sec: sum(rows, 'duration_sec'),
      avg_wait: answered.length ? Math.round(sum(answered, 'wait_sec') / answered.length) : 0,
    },
    byCompany,
    byCategory: count((r) => (r.status === 'answered' ? r.category ?? 'Sans motif' : null)).map(([category, n]) => ({ category, count: n })),
    topContacts: count((r) => (r.contact_name ? `${r.contact_name}|${r.contact_company ?? ''}` : null))
      .slice(0, 10)
      .map(([k, n]) => ({ name: k.split('|')[0], company: k.split('|')[1], count: n })),
    calls,
  };
}

// ------------------------------------------------------------------ exports

const dur = (s: number | null | undefined) => {
  if (!s) return '0 s';
  const m = Math.floor(s / 60);
  if (m >= 60) return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
  return m ? `${m} min ${String(s % 60).padStart(2, '0')}` : `${s} s`;
};

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** Nom du fichier CSV (téléchargement et pièce jointe), préfixé du nom affiché. */
export const reportFileName = (r: Report, brand: string) => `${fileSlug(brand)}-appels-${r.group.name.replace(/[^\w-]+/g, '-')}-${r.month}.csv`;

/** CSV pour Excel (séparateur « ; », BOM UTF-8). */
export function reportCsv(r: Report) {
  const withNotes = r.calls.some((c) => c.notes !== undefined);
  const head = ['Date', 'Heure', 'Sens', 'Résultat', 'Société', 'Contact', 'Numéro', 'Agent', 'Attente (s)', 'Durée (s)', 'Motif', 'Message vocal (s)', ...(withNotes ? ['Notes'] : [])];
  const cell = (v: unknown) => {
    let s = String(v ?? '');
    // Neutralise les formules Excel (= + - @ tab CR), sauf nombres/numéros E.164 légitimes (+33612345678, -5).
    if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+$/.test(s)) s = `'${s}`;
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = r.calls.map((c) =>
    [c.date, c.time, c.direction, c.result, c.company, c.contact, c.number, c.agent, c.wait_sec ?? '', c.duration_sec ?? '', c.category, c.voicemail_sec ?? '', ...(withNotes ? [c.notes] : [])]
      .map(cell)
      .join(';'),
  );
  return '﻿' + [head.join(';'), ...lines].join('\r\n') + '\r\n';
}

/** Version e-mail : synthèse (le détail des appels est joint en CSV). */
export function reportHtml(r: Report, brand: string) {
  const td = 'padding:6px 10px;border-bottom:1px solid #e3e7e8;';
  const th = `${td}text-align:left;color:#5f6e72;font-weight:600;`;
  const t = r.totals;
  const kpi = (label: string, value: string | number) =>
    `<td style="padding:10px 14px;border:1px solid #e3e7e8;border-radius:8px;"><div style="color:#5f6e72;font-size:12px;">${label}</div><div style="font-size:20px;font-weight:600;">${value}</div></td>`;
  return `<!doctype html><html lang="fr"><body style="margin:0;padding:24px;background:#f4f6f7;font-family:Segoe UI,Arial,sans-serif;color:#182426;">
<div style="max-width:720px;margin:auto;background:#fff;border-radius:12px;padding:24px;">
  <h1 style="margin:0 0 4px;font-size:20px;">Rapport des appels – ${esc(r.label)}</h1>
  <p style="margin:0 0 18px;color:#5f6e72;">${esc(r.group.name)} et ses filiales</p>
  <table style="border-collapse:separate;border-spacing:8px;margin:0 -8px 12px;"><tr>
    ${kpi('Appels reçus', t.inbound)}${kpi('Décrochés', t.answered)}${kpi('Manqués', t.missed)}${kpi('Temps passé', dur(t.talk_sec))}
  </tr></table>
  <h2 style="font-size:15px;margin:18px 0 6px;">Par société</h2>
  <table style="border-collapse:collapse;width:100%;font-size:14px;">
    <tr><th style="${th}">Société</th><th style="${th}">Reçus</th><th style="${th}">Décrochés</th><th style="${th}">Passés</th><th style="${th}">Temps passé</th></tr>
    ${r.byCompany.map((c) => `<tr><td style="${td}">${esc(c.name)}</td><td style="${td}">${c.inbound}</td><td style="${td}">${c.answered}</td><td style="${td}">${c.outbound}</td><td style="${td}">${dur(c.talk_sec)}</td></tr>`).join('')}
  </table>
  ${r.byCategory.length ? `<h2 style="font-size:15px;margin:18px 0 6px;">Motifs des appels</h2>
  <table style="border-collapse:collapse;width:100%;font-size:14px;">${r.byCategory.map((c) => `<tr><td style="${td}">${esc(c.category)}</td><td style="${td}text-align:right;">${c.count}</td></tr>`).join('')}</table>` : ''}
  <p style="margin:20px 0 0;color:#5f6e72;font-size:13px;">Le détail des ${r.calls.length} appels est joint à ce message (fichier CSV, ouvrable avec Excel).</p>
  <p style="margin:8px 0 0;color:#5f6e72;font-size:13px;">Envoyé par ${esc(brand)}.</p>
</div></body></html>`;
}

// ------------------------------------------------------------------ envoi

export { smtpConfigured };

export async function sendReport(r: Report, to: string[]) {
  if (!to.length) throw new Error('Aucun destinataire : ajoutez des adresses dans la fiche de la société mère');
  const brand = await brandName();
  await sendMail({
    to,
    subject: `${brand} – Rapport des appels – ${r.group.name} – ${r.label}`,
    html: reportHtml(r, brand),
    attachments: [{ filename: reportFileName(r, brand), content: reportCsv(r), contentType: 'text/csv; charset=utf-8' }],
  });
  await pool.query(
    `INSERT INTO report_sends (company_id, month, recipients) VALUES ($1, $2, $3)
     ON CONFLICT (company_id, month) DO UPDATE SET sent_at = now(), recipients = EXCLUDED.recipients`,
    [r.group.id, r.month, to],
  );
}

/**
 * Envoi automatique : à partir du 1er du mois à 7 h, chaque société mère ayant des destinataires
 * reçoit le rapport du mois écoulé (une seule fois, même si le serveur a été arrêté entre-temps).
 */
let monthlyRunning = false; // garde de ré-entrance : un passage plus long que 30 min ne doit pas être doublé

export async function runMonthlyReports(log: { info: (m: string) => void; error: (m: string) => void }) {
  if (monthlyRunning) return;
  monthlyRunning = true;
  try {
    await runMonthlyReportsOnce(log);
  } finally {
    monthlyRunning = false;
  }
}

async function runMonthlyReportsOnce(log: { info: (m: string) => void; error: (m: string) => void }) {
  const s = await getSettings();
  if (!s.reportsAuto || !smtpConfigured()) return;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: s.timezone, day: 'numeric', hour: 'numeric', hourCycle: 'h23' })
      .formatToParts(new Date())
      .map((p) => [p.type, Number(p.value)]),
  );
  if (parts.day === 1 && parts.hour < 7) return;
  const month = previousMonth(s.timezone);
  const { rows } = await pool.query(
    `SELECT id, report_emails FROM companies co
     WHERE parent_id IS NULL AND cardinality(report_emails) > 0
       AND NOT EXISTS (SELECT 1 FROM report_sends rs WHERE rs.company_id = co.id AND rs.month = $1)`,
    [month],
  );
  for (const g of rows) {
    // On réserve la ligne d'envoi AVANT le mail : un échec d'écriture ou un crash ne provoque plus de renvoi en boucle
    const { rows: reserved } = await pool.query(
      `INSERT INTO report_sends (company_id, month, recipients) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING company_id`,
      [g.id, month, g.report_emails],
    );
    if (!reserved[0]) continue; // déjà envoyé (ou en cours) par un autre passage ou manuellement
    try {
      await sendReport(await buildReport(g.id, month), g.report_emails);
      log.info(`Rapport ${month} envoyé (société ${g.id}) à ${g.report_emails.join(', ')}`);
    } catch (e) {
      log.error(`Rapport ${month} (société ${g.id}) non envoyé : ${(e as Error).message}`);
      await pool.query('DELETE FROM report_sends WHERE company_id = $1 AND month = $2', [g.id, month]).catch(() => {}); // sera retenté
    }
  }
}
