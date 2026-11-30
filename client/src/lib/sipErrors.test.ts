import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callErrorMessage, sipStatusMessage } from './sipErrors';

test('refus du micro : message micro', () => {
  const e = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
  assert.match(callErrorMessage(e), /^Micro inaccessible/);
});

test('erreur réseau/SIP : pas de message micro', () => {
  assert.match(callErrorMessage(new Error('Transport not connected')), /^Appel impossible/);
});

test('code SIP : message lisible par code, défaut avec le code', () => {
  assert.equal(sipStatusMessage(403), 'Numéro non autorisé');
  assert.equal(sipStatusMessage(486), 'Occupé');
  assert.equal(sipStatusMessage(600), 'Occupé');
  assert.equal(sipStatusMessage(404), 'Numéro inexistant');
  assert.equal(sipStatusMessage(484), 'Numéro inexistant');
  assert.equal(sipStatusMessage(480), 'Pas de réponse');
  assert.equal(sipStatusMessage(408), 'Pas de réponse');
  assert.equal(sipStatusMessage(603), 'Appel refusé');
  assert.equal(sipStatusMessage(500), 'Appel impossible (500)');
});
