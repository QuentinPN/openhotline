import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, test } from 'node:test';
import nodemailer from 'nodemailer';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
process.env.SMTP_HOST = 'smtp.invalid';
const { pool } = await import('./db.js');
const { realtime } = await import('./realtime.js');
const { PRESETS } = await import('./branding.js');
const { sendReport } = await import('./reports.js');
const { LineMonitor } = await import('./lineMonitor.js');

test('préréglages identiques côté serveur et côté client (identifiants, accent et fond clairs)', async () => {
  const client = await import(pathToFileURL(join(import.meta.dirname, '../../client/src/lib/theme.ts')).href);
  assert.deepEqual(
    PRESETS,
    Object.fromEntries(client.PRESETS.map((p: any) => [p.id, { accent: p.light.accent, bg: p.light.bg }])),
  );
});

// --- E-mails : nom affiché en vigueur (envoi SMTP simulé)
let sent: any[];
beforeEach(() => {
  sent = [];
  (nodemailer as any).createTransport = () => ({ sendMail: async (m: any) => void sent.push(m) });
  (realtime as any).broadcast = () => {};
  (pool as any).query = async (sql: string) => {
    if (sql.includes(`key = 'branding'`)) return { rows: [{ value: { name: 'Hotline Dupont', preset: 'ambre', accent: null } }] };
    if (sql.includes(`key = 'hotline'`)) return { rows: [{ value: { alertEmails: ['it@dupont.fr'] } }] };
    return { rows: [] };
  };
});

test('rapport mensuel par e-mail : expéditeur, objet et pièce jointe CSV au nom affiché', async () => {
  const report: any = {
    group: { id: 1, name: 'Groupe A', report_emails: ['a@b.fr'] },
    month: '2026-10',
    label: 'octobre 2026',
    totals: { inbound: 0, answered: 0, missed: 0, talk_sec: 0 },
    byCompany: [],
    byCategory: [],
    calls: [],
  };
  await sendReport(report, ['a@b.fr']);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].from, { name: 'Hotline Dupont', address: 'hotline@localhost' });
  assert.match(sent[0].subject, /Hotline Dupont/);
  assert.equal(sent[0].attachments[0].filename, 'hotline-dupont-appels-Groupe-A-2026-10.csv');
});

test('alerte de ligne coupée : objet au nom affiché', async () => {
  const ami: any = Object.assign(new EventEmitter(), { connected: false, action: async () => ({}) });
  const line = new LineMonitor(ami, { info: () => {}, error: () => {}, debug: () => {} } as any);
  (line as any).state = { ok: false, since: new Date().toISOString(), detail: 'test' };
  await (line as any).notify(false);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /Hotline Dupont/);
});
