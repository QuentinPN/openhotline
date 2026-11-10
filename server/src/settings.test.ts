import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
const { pool } = await import('./db.js');
const { saveSettings } = await import('./settings.js');

test('PUT partiel : seuls les champs fournis sont écrits, fusion jsonb côté SQL (B29)', async () => {
  const writes: { sql: string; params: any[] }[] = [];
  (pool as any).query = async (sql: string, params: any[]) => {
    if (/^\s*SELECT/i.test(sql)) return { rows: [{ value: { ringSeconds: 40, retentionEnabled: true } }] };
    writes.push({ sql, params });
    return { rows: [] };
  };
  await saveSettings({ mode: 'closed' });
  assert.equal(writes.length, 1);
  assert.match(writes[0].sql, /settings\.value \|\| EXCLUDED\.value/);
  assert.deepEqual(writes[0].params[0], { mode: 'closed' });
  await assert.rejects(saveSettings({ ringSeconds: 5 }), /sonnerie/);
});
