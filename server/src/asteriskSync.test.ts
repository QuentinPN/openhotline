import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const dir = mkdtempSync(join(tmpdir(), 'openhotline-sync-'));
process.env.LOG_DIR = dir;
process.env.ASTERISK_GENERATED_DIR = join(dir, 'gen');
const { pool } = await import('./db.js');
const { syncAgentsToAsterisk } = await import('./asteriskSync.js');

const ami = { connected: false } as any;
const conf = () => readFile(join(dir, 'gen', 'pjsip_agents.conf'), 'utf8');

test('synchro concurrente : le dernier instantané lu est le dernier écrit (B13)', async () => {
  // 1re lecture lente (instantané périmé), les suivantes rapides et plus récentes
  const snapshots = [{ delay: 80, user: 'ancien' }, { delay: 0, user: 'recent' }];
  let n = 0;
  (pool as any).query = async () => {
    const s = snapshots[Math.min(n++, snapshots.length - 1)];
    await new Promise((r) => setTimeout(r, s.delay));
    return { rows: [{ username: s.user, display_name: 'X', sip_password: 'p' }] };
  };
  const p1 = syncAgentsToAsterisk(ami);
  await new Promise((r) => setTimeout(r, 10));
  await Promise.all([p1, syncAgentsToAsterisk(ami), syncAgentsToAsterisk(ami)]);
  assert.equal(n, 2); // une synchro en cours + une seule relance regroupée
  assert.match(await conf(), /\[recent\]/);
  assert.deepEqual(await readdir(join(dir, 'gen')), ['pjsip_agents.conf']); // pas de fichier tmp résiduel
});

test('display_name : pas d injection de lignes ni de commentaire (B40)', async () => {
  (pool as any).query = async () => ({ rows: [{ username: 'a1', display_name: 'Bob";\n[evil](x)\r\n', sip_password: 'p' }] });
  await syncAgentsToAsterisk(ami);
  const c = await conf();
  assert.ok(!c.includes('\n[evil]'));
  assert.ok(c.includes('callerid="Bob[evil](x)" <a1>'));
});

test('échec de la synchro : la promesse est rejetée puis la suivante repart (B15)', async () => {
  (pool as any).query = async () => {
    throw new Error('bd');
  };
  await assert.rejects(syncAgentsToAsterisk(ami), /bd/);
  (pool as any).query = async () => ({ rows: [] });
  await syncAgentsToAsterisk(ami);
});

test('rechargement AMI refusé : erreur remontée (B15)', async () => {
  (pool as any).query = async () => ({ rows: [] });
  const bad = { connected: true, action: async () => ({ Response: 'Error', Message: 'non' }) } as any;
  await assert.rejects(syncAgentsToAsterisk(bad), /non/);
});
