import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertValidParent, parentError } from './companyTree.js';

describe('hiérarchie des sociétés (B26)', () => {
  it('refuse une société qui serait sa propre mère (import « Société mère = Société »)', () => {
    assert.match(parentError(5, 5, { parent_id: null }, false)!, /propre société mère/);
  });
  it('refuse un cycle A -> B -> A et les 3 niveaux', () => {
    assert.ok(parentError(1, 2, { parent_id: 1 }, true)); // B est déjà fille de A
    assert.ok(parentError(1, 2, { parent_id: null }, true)); // A a des filiales
  });
  it('accepte une filiale simple, nouvelle ou existante', () => {
    assert.equal(parentError(null, 2, { parent_id: null }, false), null);
    assert.equal(parentError(1, 2, { parent_id: null }, false), null);
  });
  it('assertValidParent prend le verrou avant de lire, puis lève', async () => {
    const sqls: string[] = [];
    const db = {
      query: async (sql: string) => {
        sqls.push(sql);
        return { rows: sql.includes('SELECT parent_id') ? [{ parent_id: null }] : [] };
      },
    };
    await assert.rejects(assertValidParent(db, 7, 7), /propre société mère/);
    assert.match(sqls[0], /pg_advisory_xact_lock/);
    await assertValidParent(db, null, 2);
  });
});
