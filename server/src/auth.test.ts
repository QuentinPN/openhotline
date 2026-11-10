import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.LOG_DIR = mkdtempSync(join(tmpdir(), 'openhotline-test-'));
const { pool } = await import('./db.js');
const { activeAgent } = await import('./routes/auth.js');

const fakeDb = (agents: Record<number, { username: string; is_admin: boolean; active: boolean; token_version?: number }>) => {
  (pool as any).query = async (_sql: string, [id]: [number]) => ({
    rows: agents[id]?.active ? [{ id, token_version: 0, ...agents[id] }] : [],
  });
};

test('activeAgent : null si agent inactif ou inconnu', async () => {
  fakeDb({ 1: { username: 'a', is_admin: false, active: false } });
  assert.equal(await activeAgent(1), null);
  assert.equal(await activeAgent(99), null);
});

test('activeAgent : renvoie les droits actuels de la base', async () => {
  fakeDb({ 2: { username: 'b', is_admin: false, active: true } });
  assert.deepEqual(await activeAgent(2), { id: 2, username: 'b', isAdmin: false });
});

test('activeAgent : null si la version du jeton ne correspond plus (mot de passe changé, B03)', async () => {
  fakeDb({ 3: { username: 'c', is_admin: false, active: true, token_version: 1 } });
  assert.equal(await activeAgent(3, 0), null);
  assert.equal(await activeAgent(3), null);
  assert.deepEqual(await activeAgent(3, 1), { id: 3, username: 'c', isAdmin: false });
});
