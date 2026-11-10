import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl });

export async function migrate() {
  const sql = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
  await pool.query(sql);
  // Appels restés "en cours" si l'API a été coupée pendant un appel
  await pool.query(`
    UPDATE calls SET ended_at = now(),
      status = CASE WHEN status = 'ringing' THEN 'missed' ELSE status END
    WHERE ended_at IS NULL`);
}

/** Un appel avec le nom du contact et de l'agent, tel qu'envoyé aux clients. */
export const CALL_SELECT = `
  SELECT c.*, a.display_name AS agent_name, cb.display_name AS callback_name, asg.display_name AS assigned_name,
         ct.id AS contact_id, ct.name AS contact_name, ct.company AS contact_company,
         (SELECT count(*)::int FROM call_notes n WHERE n.call_id = c.id) AS notes_count
  FROM calls c
  LEFT JOIN agents a  ON a.id = c.agent_id
  LEFT JOIN agents cb ON cb.id = c.callback_by
  LEFT JOIN agents asg ON asg.id = c.assigned_to
  LEFT JOIN LATERAL (
    SELECT id, name, company FROM contacts WHERE c.number = ANY(phones) LIMIT 1
  ) ct ON true`;

export async function getCall(id: number) {
  const { rows } = await pool.query(`${CALL_SELECT} WHERE c.id = $1`, [id]);
  return rows[0] ?? null;
}
