import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';

// Variables d'environnement avant l'import des modules
const dir = mkdtempSync(path.join(os.tmpdir(), 'openhotline-ret-'));
process.env.LOG_DIR = dir;
process.env.VOICEMAIL_DIR = dir;

const { pool } = await import('./db.js');
const { purgeOldData } = await import('./retention.js');

it("B27 : la ligne n'est purgée qu'une fois le fichier effacé ; un échec est retenté", async () => {
  writeFileSync(path.join(dir, 'OK.wav'), 'x');
  mkdirSync(path.join(dir, 'KO.wav')); // rm sans recursive échoue sur un dossier
  writeFileSync(path.join(dir, 'KO.wav', 'f'), 'x');
  const written: { sql: string; ids: string[] }[] = [];
  (pool as any).query = async (sql: string, params: any[] = []) => {
    if (sql.includes('FROM settings')) return { rows: [{ value: { retentionEnabled: true, retentionVoicemailMonths: 1, retentionCallsMonths: 1 } }] };
    if (sql.startsWith('SELECT linkedid')) return { rows: [{ linkedid: 'OK' }, { linkedid: 'KO' }] };
    written.push({ sql, ids: params[0] });
    return { rows: [] };
  };
  await purgeOldData({ info: () => {}, error: () => {} });
  assert.equal(existsSync(path.join(dir, 'OK.wav')), false);
  assert.equal(written.length, 2);
  for (const w of written) assert.deepEqual(w.ids, ['OK']); // KO reste en base
});
