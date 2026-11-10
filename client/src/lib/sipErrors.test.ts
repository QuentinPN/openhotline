import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callErrorMessage } from './sipErrors';

test('refus du micro : message micro', () => {
  const e = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
  assert.match(callErrorMessage(e), /^Micro inaccessible/);
});

test('erreur réseau/SIP : pas de message micro', () => {
  assert.match(callErrorMessage(new Error('Transport not connected')), /^Appel impossible/);
});
