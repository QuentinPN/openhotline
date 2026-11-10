import type { FastifyInstance } from 'fastify';
import { assertValidParent } from '../companyTree.js';
import { pool } from '../db.js';
import { normalizeNumber } from '../phone.js';
import { realtime } from '../realtime.js';

/**
 * Import d'un fichier CSV (Excel « Enregistrer sous… CSV ») de sociétés et de contacts.
 * Colonnes reconnues (ordre libre, en-tête obligatoire) :
 *   Société mère ; Société ; Contact ; Téléphones ; E-mail ; Notes
 * - ligne avec un Contact : crée ou met à jour le contact (reconnu par l'un de ses numéros) ;
 * - ligne sans Contact mais avec des Téléphones : ce sont les standards de la Société.
 * Avec ?dryRun=1, tout est simulé puis annulé : on obtient l'aperçu exact de ce qui sera fait.
 */

type Row = { line: number; parent: string; company: string; contact: string; phones: string[]; email: string; notes: string };
type Result = {
  rows: number;
  companiesCreated: number;
  companiesUpdated: number;
  contactsCreated: number;
  contactsUpdated: number;
  standardsAdded: number;
  errors: { line: number; message: string }[];
};

const strip = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');

const COLUMNS: Record<string, keyof Omit<Row, 'line'>> = {
  societemere: 'parent', groupe: 'parent', maison: 'parent', mere: 'parent',
  societe: 'company', entreprise: 'company', client: 'company', filiale: 'company',
  contact: 'contact', nom: 'contact', interlocuteur: 'contact', nomcomplet: 'contact',
  telephones: 'phones', telephone: 'phones', tel: 'phones', numeros: 'phones', numero: 'phones', portable: 'phones', mobile: 'phones',
  email: 'email', mail: 'email', courriel: 'email', adressemail: 'email',
  notes: 'notes', note: 'notes', remarques: 'notes', commentaire: 'notes', commentaires: 'notes',
};

/** Décode le fichier : UTF-8, ou Windows-1252 (CSV enregistré par Excel). */
function decode(buf: Buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

/** Lecteur CSV : guillemets, retours à la ligne dans les cellules, séparateur ; , ou tabulation. */
function parseCsv(text: string): string[][] {
  const firstLine = text.slice(0, text.indexOf('\n') >>> 0);
  const sep = [';', '\t', ','].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

function toRows(text: string): Row[] {
  const [header, ...data] = parseCsv(text);
  if (!header) throw new Error('Fichier vide');
  const keys = header.map((h) => COLUMNS[strip(h)]);
  if (!keys.includes('company') && !keys.includes('contact')) {
    throw new Error('En-tête non reconnu : il faut au moins une colonne « Société » ou « Contact » (voir le modèle)');
  }
  return data.map((cells, i) => {
    const r: Row = { line: i + 2, parent: '', company: '', contact: '', phones: [], email: '', notes: '' };
    cells.forEach((v, j) => {
      const k = keys[j];
      if (!k) return;
      if (k === 'phones') r.phones.push(...v.split(/[\/,;|\n]+/).map((p) => p.trim()).filter(Boolean));
      else r[k] = v.trim();
    });
    return r;
  });
}

export async function importRoutes(app: FastifyInstance) {
  app.addHook('preHandler', app.auth);
  app.addContentTypeParser(/^(text\/csv|text\/plain|application\/vnd\.ms-excel|application\/octet-stream)/, { parseAs: 'buffer', bodyLimit: 5 * 1024 * 1024 }, (_req, body, done) =>
    done(null, body),
  );

  app.post<{ Querystring: { dryRun?: string } }>('/import/contacts', { preHandler: app.adminOnly }, async (req, reply) => {
    let rows: Row[];
    try {
      rows = toRows(decode(req.body as Buffer));
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    if (rows.length > 5000) return reply.code(400).send({ error: '5000 lignes maximum par import' });

    const res: Result = { rows: rows.length, companiesCreated: 0, companiesUpdated: 0, contactsCreated: 0, contactsUpdated: 0, standardsAdded: 0, errors: [] };
    const db = await pool.connect();
    try {
      await db.query('BEGIN');

      /** Trouve ou crée une société ; vérifie la cohérence société mère / filiale. */
      const company = async (name: string, parentId: number | null): Promise<number> => {
        const { rows: found } = await db.query('SELECT id, parent_id FROM companies WHERE lower(name) = lower($1)', [name]);
        const c = found[0];
        if (!c) {
          if (parentId) await assertValidParent(db, null, parentId);
          const { rows: created } = await db.query('INSERT INTO companies (name, parent_id) VALUES ($1, $2) RETURNING id', [name, parentId]);
          res.companiesCreated++;
          return created[0].id;
        }
        if (parentId && c.parent_id !== parentId) {
          if (c.parent_id) throw new Error(`« ${name} » est déjà la filiale d'une autre société mère`);
          await assertValidParent(db, c.id, parentId); // auto-parent, cycle, 3 niveaux
          await db.query('UPDATE companies SET parent_id = $2, updated_at = now() WHERE id = $1', [c.id, parentId]);
          res.companiesUpdated++;
        }
        return c.id;
      };

      for (const r of rows) {
        await db.query('SAVEPOINT r');
        const before = { ...res };
        try {
          const phones = [...new Set(r.phones.map(normalizeNumber).filter((p): p is string => !!p))];
          if (r.phones.length && !phones.length) throw new Error(`numéro illisible : ${r.phones.join(' ')}`);

          let parentId: number | null = null;
          if (r.parent) {
            parentId = await company(r.parent, null);
            const { rows: p } = await db.query('SELECT parent_id FROM companies WHERE id = $1', [parentId]);
            if (p[0].parent_id) throw new Error(`« ${r.parent} » est une filiale, pas une société mère`);
          }
          const companyId = r.company ? await company(r.company, parentId) : parentId;

          if (!r.contact) {
            if (!companyId) throw new Error('ni contact ni société');
            if (phones.length) {
              const { rows: u } = await db.query(
                `UPDATE companies SET phones = ARRAY(SELECT DISTINCT unnest(phones || $2::text[])), updated_at = now()
                 WHERE id = $1 AND NOT (phones @> $2::text[]) RETURNING id`,
                [companyId, phones],
              );
              if (u[0]) res.standardsAdded++;
            }
          } else {
            if (!phones.length) throw new Error(`aucun numéro pour « ${r.contact} »`);
            const { rows: existing } = await db.query('SELECT id FROM contacts WHERE phones && $1::text[] ORDER BY id LIMIT 1', [phones]);
            if (existing[0]) {
              await db.query(
                `UPDATE contacts SET name = $2, company_id = COALESCE($3, company_id),
                   phones = ARRAY(SELECT DISTINCT unnest(phones || $4::text[])),
                   email = COALESCE(NULLIF($5, ''), email), notes = COALESCE(NULLIF($6, ''), notes), updated_at = now()
                 WHERE id = $1`,
                [existing[0].id, r.contact, companyId, phones, r.email, r.notes],
              );
              res.contactsUpdated++;
            } else {
              await db.query(
                `INSERT INTO contacts (name, company_id, phones, email, notes, created_by) VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, ''), $6)`,
                [r.contact, companyId, phones, r.email, r.notes, req.user.id],
              );
              res.contactsCreated++;
            }
          }
          await db.query('RELEASE SAVEPOINT r');
        } catch (e) {
          await db.query('ROLLBACK TO SAVEPOINT r');
          Object.assign(res, before, { errors: res.errors }); // la ligne est annulée : ses compteurs aussi
          res.errors.push({ line: r.line, message: (e as Error).message });
        }
      }

      await db.query(req.query.dryRun === '1' ? 'ROLLBACK' : 'COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    } finally {
      db.release();
    }
    if (req.query.dryRun !== '1') realtime.broadcast('contacts', null);
    return res;
  });
}
