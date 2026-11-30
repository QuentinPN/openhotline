import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';

process.env.LOG_DIR = mkdtempSync(path.join(os.tmpdir(), 'openhotline-test-'));
const { AmiClient } = await import('./ami.js');

it('action sans réponse d’Asterisk : erreur « timeout » au lieu d’attendre indéfiniment', async () => {
  const ami = new AmiClient({ host: 'x', port: 0, user: 'u', password: 'p', actionTimeoutMs: 20 });
  (ami as any).socket = { destroyed: false, write: () => true };
  const res = await ami.action({ Action: 'Status', Channel: 'PJSIP/trunk-1' });
  assert.deepEqual(res, { Response: 'Error', Message: 'timeout' });
  assert.equal((ami as any).pending.size, 0);
});
