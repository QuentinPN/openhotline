import type { FastifyInstance } from 'fastify';
import { pool } from '../db.js';
import { normalizeNumber } from '../phone.js';
import { realtime } from '../realtime.js';

type ContactBody = { name: string; company?: string; phones: string[]; email?: string; notes?: string };

const clean = (b: ContactBody) => ({
  name: String(b?.name ?? '').trim(),
  company: b?.company?.trim() || null,
  phones: [...new Set((b?.phones ?? []).map(normalizeNumber).filter((p): p is string => !!p))],
  email: b?.email?.trim() || null,
  notes: b?.notes?.trim() || null,
});

export async function contactRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.auth);

  app.get<{ Querystring: { q?: string } }>('/contacts', async (req) => {
    const q = (req.query.q ?? '').trim();
    // "06 12" -> "612" : comparé à la partie nationale des numéros +33...
    const digits = q.replace(/\D/g, '').replace(/^0+/, '');
    const { rows } = await pool.query(
      `SELECT * FROM contacts
       WHERE $1 = '' OR name ILIKE '%' || $1 || '%' OR company ILIKE '%' || $1 || '%'
          OR ($2::text IS NOT NULL AND array_to_string(phones, ' ') LIKE '%' || $2 || '%')
       ORDER BY name LIMIT 500`,
      [q, digits.length >= 3 ? digits : null],
    );
    return rows;
  });

  /** Qui appelle ? Utilisé à chaque appel entrant. */
  app.get<{ Querystring: { number: string } }>('/contacts/lookup', async (req) => {
    const number = normalizeNumber(req.query.number);
    if (!number) return null;
    const { rows } = await pool.query('SELECT * FROM contacts WHERE $1 = ANY(phones) LIMIT 1', [number]);
    const { rows: last } = await pool.query(
      `SELECT c.started_at, c.status, a.display_name AS agent_name,
              (SELECT body FROM call_notes n WHERE n.call_id = c.id ORDER BY n.created_at DESC LIMIT 1) AS last_note
       FROM calls c LEFT JOIN agents a ON a.id = c.agent_id
       WHERE c.number = $1 AND c.ended_at IS NOT NULL ORDER BY c.started_at DESC LIMIT 1`,
      [number],
    );
    return { number, contact: rows[0] ?? null, lastCall: last[0] ?? null };
  });

  app.post<{ Body: ContactBody }>('/contacts', async (req, reply) => {
    const c = clean(req.body);
    if (!c.name || c.phones.length === 0) return reply.code(400).send({ error: 'Nom et au moins un numéro requis' });
    const { rows } = await pool.query(
      `INSERT INTO contacts (name, company, phones, email, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [c.name, c.company, c.phones, c.email, c.notes, req.user.id],
    );
    realtime.broadcast('contacts', null);
    return rows[0];
  });

  app.put<{ Params: { id: string }; Body: ContactBody }>('/contacts/:id', async (req, reply) => {
    const c = clean(req.body);
    if (!c.name || c.phones.length === 0) return reply.code(400).send({ error: 'Nom et au moins un numéro requis' });
    const { rows } = await pool.query(
      `UPDATE contacts SET name = $2, company = $3, phones = $4, email = $5, notes = $6, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [req.params.id, c.name, c.company, c.phones, c.email, c.notes],
    );
    realtime.broadcast('contacts', null);
    return rows[0] ?? reply.code(404).send({ error: 'Contact introuvable' });
  });

  app.delete<{ Params: { id: string } }>('/contacts/:id', async (req) => {
    await pool.query('DELETE FROM contacts WHERE id = $1', [req.params.id]);
    realtime.broadcast('contacts', null);
    return { ok: true };
  });
}
