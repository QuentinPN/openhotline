import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDuration, plural, pluralize } from './format';

test('durées : secondes sous 1 min, minutes et secondes sous 10 min, minutes seules au-delà', () => {
  assert.equal(formatDuration(null), '–');
  assert.equal(formatDuration(42), '42 s');
  assert.equal(formatDuration(245), '4 min 05 s');
  assert.equal(formatDuration(38 * 60), '38 min');
  assert.equal(formatDuration(3900), '1 h 05');
});

test('accord du pluriel', () => {
  assert.equal(pluralize(1, 'disponible'), 'disponible');
  assert.equal(pluralize(0, 'disponible'), 'disponible');
  assert.equal(pluralize(2, 'disponible'), 'disponibles');
  assert.equal(plural(3, 'appel'), '3 appels');
});
