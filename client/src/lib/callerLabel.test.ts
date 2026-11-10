import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callerLabel, lookupLabel } from './callerLabel';

const c = (name: string, company_name: string | null) => ({ name, company_name });

test('un seul contact : son nom', () => {
  assert.equal(lookupLabel([c('Ana', 'ACME')]), 'Ana');
  assert.equal(callerLabel(1, 'Ana'), 'Ana');
  assert.equal(callerLabel(0, null), null);
});
test('plusieurs contacts de la même société : la société', () => {
  assert.equal(lookupLabel([c('Ana', 'ACME'), c('Bob', 'ACME')]), 'ACME');
});
test('plusieurs contacts de sociétés différentes : N contacts possibles', () => {
  assert.equal(lookupLabel([c('Ana', 'ACME'), c('Bob', 'Foo')]), '2 contacts possibles');
  assert.equal(lookupLabel([c('Ana', null), c('Bob', null)]), '2 contacts possibles');
  assert.equal(callerLabel(3, 'Ana'), '3 contacts possibles');
});
