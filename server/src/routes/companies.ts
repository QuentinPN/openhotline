import type { FastifyInstance } from 'fastify';
import { assertValidParent, lockHierarchy } from '../companyTree.js';
import { pool } from '../db.js';
import { cleanEmails } from '../emails.js';
import { normalizeNumbers } from '../phone.js';
import { realtime } from '../realtime.js';

type CompanyBody = { name: string; parent_id?: number | null; phones?: string[]; report_emails?: string[]; notes?: string; priority?: boolean };

type Queryable = Parameters<typeof assertValidParent>[0];

/** Sociétés clientes : sociétés mères et leurs filiales (deux niveaux). */
export async function companyRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.auth);

  app.get('/companies', async () => {
    const { rows } = await pool.query(`
      SELECT co.*, par.name AS parent_name, COALESCE(par.priority, false) AS parent_priority,
             (SELECT count(*)::int FROM contacts c WHERE c.company_id = co.id) AS contacts_count,
             (SELECT count(*)::int FROM companies ch WHERE ch.parent_id = co.id) AS children_count
      FROM companies co LEFT JOIN companies par ON par.id = co.parent_id
      ORDER BY lower(COALESCE(par.name, co.name)), co.parent_id NULLS FIRST, lower(co.name)`);
    return rows;
  });

  const validate = async (db: Queryable, b: CompanyBody, id: number | null) => {
    const name = String(b?.name ?? '').trim();
    if (!name) throw new Error('Nom requis');
    const parentId = b?.parent_id ? Number(b.parent_id) : null;
    if (parentId) await assertValidParent(db, id, parentId);
    const emails = cleanEmails(b?.report_emails ?? []);
    return {
      name,
      parentId,
      phones: normalizeNumbers(b?.phones ?? []),
      emails: parentId ? [] : emails, // les rapports sont adressés aux sociétés mères
      notes: b?.notes?.trim() || null,
      priority: !!b?.priority,
    };
  };

  const save = async (id: number | null, body: CompanyBody, isAdmin: boolean) => {
    const db = await pool.connect();
    try {
      await db.query('BEGIN'); // validation et écriture sous le même verrou de hiérarchie
      if (!isAdmin) {
        // seuls les administrateurs choisissent les destinataires du rapport : on garde l'existant
        // FOR UPDATE : une modification concurrente d'un administrateur n'est pas écrasée
        const cur = id ? (await db.query('SELECT report_emails FROM companies WHERE id = $1 FOR UPDATE', [id])).rows[0] : null;
        // devenir filiale effacerait les destinataires (validate) : réservé aux administrateurs
        if (cur?.report_emails?.length && body?.parent_id) {
          throw new Error('Cette société reçoit des rapports : seul un administrateur peut la rattacher à une société mère');
        }
        body = { ...body, report_emails: cur?.report_emails ?? [] };
      }
      const c = await validate(db, body, id);
      const { rows } = id
        ? await db.query(
            `UPDATE companies SET name = $2, parent_id = $3, phones = $4, report_emails = $5, notes = $6, priority = $7, updated_at = now()
             WHERE id = $1 RETURNING *`,
            [id, c.name, c.parentId, c.phones, c.emails, c.notes, c.priority],
          )
        : await db.query(
            `INSERT INTO companies (name, parent_id, phones, report_emails, notes, priority) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
            [c.name, c.parentId, c.phones, c.emails, c.notes, c.priority],
          );
      await db.query('COMMIT');
      realtime.broadcast('contacts', null);
      return rows[0];
    } catch (e: any) {
      await db.query('ROLLBACK');
      if (e.code === '23505') throw new Error('Une société porte déjà ce nom');
      throw e;
    } finally {
      db.release();
    }
  };

  app.post<{ Body: CompanyBody }>('/companies', async (req, reply) => {
    try {
      return await save(null, req.body, req.user.isAdmin);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  app.put<{ Params: { id: string }; Body: CompanyBody }>('/companies/:id', async (req, reply) => {
    try {
      return (await save(Number(req.params.id), req.body, req.user.isAdmin)) ?? reply.code(404).send({ error: 'Société introuvable' });
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
  });

  app.delete<{ Params: { id: string } }>('/companies/:id', { preHandler: app.adminOnly }, async (req, reply) => {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      await lockHierarchy(db); // pas de filiale insérée entre le contrôle et la suppression
      const { rows } = await db.query('SELECT 1 FROM companies WHERE parent_id = $1 LIMIT 1', [req.params.id]);
      if (rows[0]) {
        await db.query('ROLLBACK');
        return reply.code(400).send({ error: "Supprimez ou déplacez d'abord ses filiales" });
      }
      await db.query('DELETE FROM companies WHERE id = $1', [req.params.id]);
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    } finally {
      db.release();
    }
    realtime.broadcast('contacts', null);
    return { ok: true };
  });
}
