import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canFollowUp } from './followUp';

const base = { status: 'missed', direction: 'inbound', ended_at: '2026-01-01T10:00:00Z' } as const;

test('canFollowUp : appel entrant manqué et terminé uniquement', () => {
  assert.equal(canFollowUp(base), true);
  assert.equal(canFollowUp({ ...base, direction: 'outbound' }), false);
  assert.equal(canFollowUp({ ...base, ended_at: null }), false);
  assert.equal(canFollowUp({ ...base, status: 'answered' }), false);
  assert.equal(canFollowUp({ ...base, status: 'ringing' }), false);
});
