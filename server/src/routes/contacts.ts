import type { FastifyInstance } from 'fastify';
import { pool } from '../db.js';
import { normalizeNumber } from '../phone.js';
import { realtime } from '../realtime.js';

type ContactBody = { name: string; company_id?: number | null; phones: string[]; email?: string; notes?: string };

const clean = (b: ContactBody) => ({
  name: String(b?.name ?? '').trim(),
  company_id: b?.company_id ? Number(b.company_id) : null,
  phones: [...new Set((b?.phones ?? []).map(normalizeNumber).filter((p): p is string => !!p))],
  email: b?.email?.trim() || null,
  notes: b?.notes?.trim() || null,
});

/** Contact avec le nom de sa société et de la société mère. */
const CONTACT_SELECT = `
  SELECT c.id, c.name, c.phones, c.email, c.notes, c.company_id,
         co.name AS company_name, par.id AS parent_id, par.name AS parent_name,
         COALESCE(co.priority OR par.priority, false) AS priority
  FROM contacts c
  LEFT JOIN companies co ON co.id = c.company_id
  LEFT JOIN companies par ON par.id = co.parent_id`;

/** Autres contacts partageant au moins un des numéros (autorisé, signalé à l'agent). */
async function conflictsOf(phones: string[], exceptId: number | string | null) {
  const { rows } = await pool.query(
    `${CONTACT_SELECT} WHERE c.phones && $1::text[] AND ($2::int IS NULL OR c.id <> $2) ORDER BY c.name, c.id`,
    [phones, exceptId],
  );
  return rows;
}

export async function contactRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.auth);

  app.get<{ Querystring: { q?: string; company?: string } }>('/contacts', async (req) => {
    const q = (req.query.q ?? '').trim();
    // "06 12" -> "612" : comparé à la partie nationale des numéros +33...
    const digits = q.replace(/\D/g, '').replace(/^0+/, '');
    const { rows } = await pool.query(
      `${CONTACT_SELECT}
       WHERE ($3::int IS NULL OR co.id = $3 OR par.id = $3)
         AND ($1 = '' OR c.name ILIKE '%' || $1 || '%' OR co.name ILIKE '%' || $1 || '%' OR par.name ILIKE '%' || $1 || '%'
              OR ($2::text IS NOT NULL AND array_to_string(c.phones, ' ') LIKE '%' || $2 || '%'))
       ORDER BY c.name LIMIT 500`,
      [q, digits.length >= 3 ? digits : null, req.query.company ? Number(req.query.company) : null],
    );
    return rows;
  });

  /** Qui appelle ? Utilisé à chaque appel entrant : contact, sinon standard d'une société. */
  app.get<{ Querystring: { number: string } }>('/contacts/lookup', async (req) => {
    const number = normalizeNumber(req.query.number);
    if (!number) return null;
    const { rows } = await pool.query(`${CONTACT_SELECT} WHERE $1 = ANY(c.phones) ORDER BY c.name, c.id`, [number]);
    const contacts = rows; // plusieurs contacts peuvent partager un numéro (B38)
    const { rows: comp } = contacts.length
      ? { rows: [] }
      : await pool.query(
          `SELECT co.id, co.name, par.name AS parent_name, COALESCE(co.priority OR par.priority, false) AS priority FROM companies co
           LEFT JOIN companies par ON par.id = co.parent_id WHERE $1 = ANY(co.phones) ORDER BY co.id LIMIT 1`,
          [number],
        );
    const { rows: last } = await pool.query(
      `SELECT c.started_at, c.status, a.display_name AS agent_name,
              (SELECT body FROM call_notes n WHERE n.call_id = c.id ORDER BY n.created_at DESC LIMIT 1) AS last_note
       FROM calls c LEFT JOIN agents a ON a.id = c.agent_id
       WHERE c.number = $1 AND c.ended_at IS NOT NULL ORDER BY c.started_at DESC LIMIT 1`,
      [number],
    );
    return { number, contacts, company: comp[0] ?? null, lastCall: last[0] ?? null };
  });

  app.post<{ Body: ContactBody }>('/contacts', async (req, reply) => {
    const c = clean(req.body);
    if (!c.name || c.phones.length === 0) return reply.code(400).send({ error: 'Nom et au moins un numéro requis' });
    const conflicts = await conflictsOf(c.phones, null);
    const { rows } = await pool.query(
      `INSERT INTO contacts (name, company_id, phones, email, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [c.name, c.company_id, c.phones, c.email, c.notes, req.user.id],
    );
    realtime.broadcast('contacts', null);
    return { ...(await pool.query(`${CONTACT_SELECT} WHERE c.id = $1`, [rows[0].id])).rows[0], conflicts };
  });

  app.put<{ Params: { id: string }; Body: ContactBody }>('/contacts/:id', async (req, reply) => {
    const c = clean(req.body);
    if (!c.name || c.phones.length === 0) return reply.code(400).send({ error: 'Nom et au moins un numéro requis' });
    const conflicts = await conflictsOf(c.phones, req.params.id);
    const { rowCount } = await pool.query(
      `UPDATE contacts SET name = $2, company_id = $3, phones = $4, email = $5, notes = $6, updated_at = now()
       WHERE id = $1`,
      [req.params.id, c.name, c.company_id, c.phones, c.email, c.notes],
    );
    if (!rowCount) return reply.code(404).send({ error: 'Contact introuvable' });
    realtime.broadcast('contacts', null);
    return { ...(await pool.query(`${CONTACT_SELECT} WHERE c.id = $1`, [req.params.id])).rows[0], conflicts };
  });

  app.delete<{ Params: { id: string } }>('/contacts/:id', async (req) => {
    await pool.query('DELETE FROM contacts WHERE id = $1', [req.params.id]);
    realtime.broadcast('contacts', null);
    return { ok: true };
  });
}
