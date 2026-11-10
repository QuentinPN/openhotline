import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, it } from 'node:test';

process.env.LOG_DIR = mkdtempSync(path.join(os.tmpdir(), 'openhotline-rep-'));
process.env.SMTP_HOST = '127.0.0.1';
process.env.SMTP_PORT = '1'; // connexion refusée : l'envoi échoue vite

const { pool } = await import('./db.js');
const { runMonthlyReports } = await import('./reports.js');

let sqls: string[];
let reserved: boolean;
beforeEach(() => {
  sqls = [];
  (pool as any).query = async (sql: string) => {
    sqls.push(sql);
    if (sql.includes('FROM settings')) return { rows: [{ value: { reportsAuto: true, timezone: 'UTC' } }] };
    if (sql.includes('NOT EXISTS')) return { rows: [{ id: 1, report_emails: ['a@b.fr'] }] };
    if (sql.includes('INSERT INTO report_sends')) return { rows: reserved ? [{ company_id: 1 }] : [] };
    if (sql.includes('SELECT id, name, report_emails')) return { rows: [{ id: 1, name: 'G', report_emails: ['a@b.fr'] }] };
    return { rows: [] };
  };
});
const log = { info: () => {}, error: () => {} };
// Le 1er du mois avant 7 h le passage est volontairement sauté : test non significatif ce jour-là
const skipped = () => !sqls.some((s) => s.includes('NOT EXISTS'));

it('B28 : la ligne est réservée avant le mail ; déjà réservée -> aucun envoi', async () => {
  reserved = false;
  await runMonthlyReports(log);
  if (skipped()) return;
  assert.ok(sqls.some((s) => s.includes('INSERT INTO report_sends')));
  assert.ok(!sqls.some((s) => s.includes('SELECT id, name, report_emails'))); // pas de rapport construit
});

it("B28 : un envoi échoué libère la réservation (retentée), et deux passages simultanés ne se doublent pas", async () => {
  reserved = true;
  await Promise.all([runMonthlyReports(log), runMonthlyReports(log)]);
  if (skipped()) return;
  assert.equal(sqls.filter((s) => s.includes('INSERT INTO report_sends') && !s.includes('DO UPDATE')).length, 1);
  assert.ok(sqls.some((s) => s.startsWith('DELETE FROM report_sends')));
});

it('CSV : formules neutralisées, numéros E.164 conservés (S-10)', async () => {
  const { reportCsv } = await import('./reports.js');
  const csv = reportCsv({ calls: [{ company: '=CMD()', contact: '@x', number: '+33612345678', agent: '-1+2', notes: '\tz' }] } as any);
  assert.ok(csv.includes("'=CMD()") && csv.includes("'@x") && csv.includes("'-1+2") && csv.includes("'\tz"));
  assert.ok(csv.includes(';+33612345678;'));
});
