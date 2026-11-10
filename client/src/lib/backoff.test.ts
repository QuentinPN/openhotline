import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backoffDelay, createBackoff } from './backoff';

test('le délai double puis reste plafonné', () => {
  assert.deepEqual([0, 1, 2, 3].map((n) => backoffDelay(n)), [1000, 2000, 4000, 8000]);
  assert.equal(backoffDelay(10), 30000);
  assert.equal(backoffDelay(1000), 30000);
});

test('reset() repart du délai initial', () => {
  const b = createBackoff();
  assert.deepEqual([b.next(), b.next(), b.next()], [1000, 2000, 4000]);
  b.reset();
  assert.equal(b.next(), 1000);
});
