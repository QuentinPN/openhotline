import assert from 'node:assert/strict';
import { it } from 'node:test';
import { parseId } from './ids.js';

it('parseId : accepte un entier positif, refuse le reste', () => {
  assert.equal(parseId('42'), 42);
  assert.equal(parseId('d'), null);
  assert.equal(parseId('4a'), null);
  assert.equal(parseId('-1'), null);
  assert.equal(parseId('9999999999'), null);
  assert.equal(parseId(undefined), null);
});
