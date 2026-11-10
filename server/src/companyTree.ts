/** Hiérarchie des sociétés (deux niveaux) : contrôle unique partagé par l'API et l'import. */

type Queryable = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

/** Règle pure : message d'erreur si `id` (null = nouvelle société) ne peut pas avoir cette société mère. */
export function parentError(id: number | null, parentId: number, parent: { parent_id: number | null } | undefined, hasChildren: boolean) {
  if (parentId === id) return 'Une société ne peut pas être sa propre société mère';
  if (!parent) return 'Société mère introuvable';
  if (parent.parent_id) return 'La société mère choisie est elle-même une filiale';
  if (hasChildren) return 'Cette société a des filiales : elle ne peut pas devenir elle-même une filiale';
  return null;
}

/**
 * Verrou global (jusqu'à la fin de la transaction) sur les changements de hiérarchie :
 * évite que deux modifications concurrentes valides isolément créent un cycle ou 3 niveaux.
 * À appeler dans une transaction (`db` = client), avant les lectures du contrôle.
 */
export const lockHierarchy = (db: Queryable) => db.query('SELECT pg_advisory_xact_lock(8026)');

/** Vérifie (sous verrou) qu'`id` peut devenir fille de `parentId` ; lève une Error sinon. */
export async function assertValidParent(db: Queryable, id: number | null, parentId: number) {
  await lockHierarchy(db);
  const { rows } = await db.query('SELECT parent_id FROM companies WHERE id = $1', [parentId]);
  const { rows: ch } = id ? await db.query('SELECT 1 FROM companies WHERE parent_id = $1 LIMIT 1', [id]) : { rows: [] };
  const msg = parentError(id, parentId, rows[0], !!ch[0]);
  if (msg) throw new Error(msg);
}
