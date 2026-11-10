import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { config } from './config.js';
import { moduleLog } from './log.js';

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  connectionTimeoutMillis: 5000, // base injoignable : erreur au bout de 5 s au lieu d'attendre indéfiniment (/health, requêtes)
});
// Erreur sur un client inactif (ex. redémarrage de PostgreSQL) : sans écouteur, elle ferait planter le processus
pool.on('error', (err) => moduleLog('db').error('Erreur sur une connexion PostgreSQL inactive', { error: err.message }));

export async function migrate() {
  const sql = await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
  await pool.query(sql);
  // Appels restés « en cours » si l'API a été coupée : réconciliés avec Asterisk à la connexion AMI (CallTracker.restore)
}

/**
 * Un appel avec le nom du contact, de sa société (et société mère) et de l'agent, tel qu'envoyé aux clients.
 * La société est retrouvée par le numéro : celle du contact, sinon celle dont c'est le standard.
 * Alias utilisables dans un WHERE : c (appel), ct (contact), co (société), par (société mère).
 */
export const CALL_SELECT = `
  SELECT c.*, a.display_name AS agent_name, la.display_name AS last_agent_name, cb.display_name AS callback_name, asg.display_name AS assigned_name,
         ct.id AS contact_id, ct.name AS contact_name,
         co.id AS company_id, co.name AS contact_company, par.id AS parent_id, par.name AS parent_name,
         COALESCE(par.id, co.id) AS group_id,
         COALESCE(co.priority OR par.priority, false) AS priority,
         (SELECT count(*)::int FROM contacts m WHERE c.number = ANY(m.phones)) AS contact_matches,
         (SELECT count(*)::int FROM call_notes n WHERE n.call_id = c.id) AS notes_count
  FROM calls c
  LEFT JOIN agents a  ON a.id = c.agent_id
  LEFT JOIN agents la ON la.id = c.last_agent_id
  LEFT JOIN agents cb ON cb.id = c.callback_by
  LEFT JOIN agents asg ON asg.id = c.assigned_to
  LEFT JOIN LATERAL (
    SELECT id, name, company_id FROM contacts WHERE c.number = ANY(phones) ORDER BY id LIMIT 1
  ) ct ON true
  LEFT JOIN LATERAL (
    SELECT id, name, parent_id, priority FROM companies
    WHERE id = ct.company_id OR (ct.company_id IS NULL AND c.number = ANY(phones))
    ORDER BY id LIMIT 1
  ) co ON true
  LEFT JOIN companies par ON par.id = co.parent_id`;

export async function getCall(id: number) {
  if (!Number.isSafeInteger(id)) return null; // id non numérique : introuvable plutôt qu'une erreur SQL
  const { rows } = await pool.query(`${CALL_SELECT} WHERE c.id = $1`, [id]);
  return rows[0] ?? null;
}
