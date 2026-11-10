import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import type { AmiClient } from '../ami.js';
import { syncAgentsToAsterisk } from '../asteriskSync.js';
import { pool } from '../db.js';
import { parseId } from '../ids.js';
import { realtime } from '../realtime.js';
import { clearMfa } from '../mfa.js';
import { confirmPassword, hashPassword, randomSecret } from './auth.js';

const RESERVED = new Set(['ovh', 'admin-api', 's']);

/** Règle commune des mots de passe (création, changement, réactivation). */
const PASSWORD_ERROR = 'Mot de passe de 8 caractères minimum';
const validPassword = (v: unknown) => String(v ?? '').length >= 8;

/** Condition SQL « un autre administrateur actif existe » (paramètre $1 = agent concerné). */
const OTHER_ACTIVE_ADMIN = 'EXISTS (SELECT 1 FROM agents WHERE is_admin AND active AND id <> $1)';

/**
 * Transaction sous verrou consultatif : deux changements parallèles (désactivation, rétrogradation)
 * ne peuvent pas retirer ensemble le dernier administrateur actif.
 */
async function withAdminLock<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(41)');
    const result = await fn(db);
    await db.query('COMMIT');
    return result;
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    db.release();
  }
}

export async function agentRoutes(app: FastifyInstance, { ami }: { ami: AmiClient }) {
  /** Synchro Asterisk après un changement déjà enregistré en base : un échec est signalé (syncError), pas une erreur 500. */
  const trySync = (log: FastifyInstance['log']) =>
    syncAgentsToAsterisk(ami).then(
      () => false,
      (e) => {
        log.error(e);
        return true;
      },
    );

  app.get<{ Querystring: { all?: string } }>('/agents', { preHandler: app.auth }, async (req) => {
    // ?all=1 (administrateurs uniquement) : inclut les agents désactivés, pour l'écran Équipe
    const all = req.query.all === '1' && req.user.isAdmin;
    const { rows } = await pool.query(
      `SELECT id, username, display_name, is_admin, (totp_enabled OR EXISTS (SELECT 1 FROM agent_passkeys p WHERE p.agent_id = agents.id)) AS "mfaEnabled"${all ? ', active' : ''} FROM agents ${all ? '' : 'WHERE active'} ORDER BY display_name`,
    );
    return rows.map((a) => ({ ...a, online: realtime.isOnline(a.id), status: realtime.getPresence(a.id) }));
  });

  app.post<{ Body: { username: string; display_name: string; password: string; is_admin?: boolean } }>(
    '/agents',
    { preHandler: [app.auth, app.adminOnly] },
    async (req, reply) => {
      const username = String(req.body?.username ?? '').trim().toLowerCase();
      const displayName = String(req.body?.display_name ?? '').trim();
      const password = String(req.body?.password ?? '');
      // Doit commencer par une lettre minuscule : c'est aussi le numéro interne (cf. extensions.conf)
      if (!/^[a-z][a-z0-9]{1,30}$/.test(username) || RESERVED.has(username)) {
        return reply.code(400).send({ error: 'Identifiant : lettres minuscules et chiffres, commence par une lettre' });
      }
      if (!displayName || !validPassword(password)) {
        return reply.code(400).send({ error: 'Nom requis et mot de passe de 8 caractères minimum' });
      }
      try {
        const { rows } = await pool.query(
          `INSERT INTO agents (username, display_name, password_hash, sip_password, is_admin)
           VALUES ($1, $2, $3, $4, $5) RETURNING id, username, display_name, is_admin`,
          [username, displayName, await hashPassword(password), randomSecret(), !!req.body.is_admin],
        );
        // L'agent existe déjà en base : un échec de synchro ne doit ni renvoyer 500 ni pousser au réessai (409)
        return (await trySync(req.log)) ? { ...rows[0], syncError: true } : rows[0];
      } catch (e: any) {
        if (e.code === '23505') {
          // Les identifiants ne sont jamais réutilisés : un agent désactivé se réactive, il ne se recrée pas
          const { rows } = await pool.query('SELECT 1 FROM agents WHERE username = $1 AND NOT active', [username]);
          return reply.code(409).send({
            error: rows.length ? "Identifiant d'un agent désactivé : réactivez-le depuis l'équipe" : 'Identifiant déjà utilisé',
          });
        }
        throw e;
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/agents/:id',
    { preHandler: [app.auth, app.adminOnly] },
    async (req, reply) => {
      const id = parseId(req.params.id);
      if (id === null) return reply.code(400).send({ error: 'Identifiant invalide' });
      if (id === req.user.id) return reply.code(400).send({ error: 'Impossible de vous supprimer' });
      // Désactivation (et non suppression) pour garder l'historique des appels.
      const rowCount = await withAdminLock(
        async (db) =>
          (
            await db.query(`UPDATE agents SET active = false WHERE id = $1 AND active AND (NOT is_admin OR ${OTHER_ACTIVE_ADMIN})`, [id])
          ).rowCount,
      );
      if (!rowCount) return reply.code(404).send({ error: 'Agent introuvable, déjà désactivé ou dernier administrateur' });
      // Coupe immédiatement les connexions temps réel de l'agent désactivé
      realtime.disconnectAgent(id);
      return (await trySync(req.log)) ? { ok: true, syncError: true } : { ok: true };
    },
  );

  /** Nomme ou retire un administrateur (jamais soi-même, jamais le dernier administrateur actif). */
  app.put<{ Params: { id: string }; Body: { is_admin: boolean } }>(
    '/agents/:id/admin',
    { preHandler: [app.auth, app.adminOnly] },
    async (req, reply) => {
      const id = parseId(req.params.id);
      if (id === null) return reply.code(400).send({ error: 'Identifiant invalide' });
      if (typeof req.body?.is_admin !== 'boolean') return reply.code(400).send({ error: 'is_admin booléen requis' });
      if (id === req.user.id) return reply.code(400).send({ error: 'Impossible de modifier vos propres droits' });
      const isAdmin = req.body.is_admin;
      const agent = await withAdminLock(async (db) => {
        const { rows } = await db.query(
          `UPDATE agents SET is_admin = $2 WHERE id = $1 AND active AND ($2 OR NOT is_admin OR ${OTHER_ACTIVE_ADMIN})
           RETURNING id, username, display_name, is_admin`,
          [id, isAdmin],
        );
        if (rows[0]) return rows[0];
        const { rowCount } = await db.query('SELECT 1 FROM agents WHERE id = $1 AND active', [id]);
        return rowCount ? 'last' : null;
      });
      if (!agent) return reply.code(404).send({ error: 'Agent introuvable ou désactivé' });
      if (agent === 'last') return reply.code(409).send({ error: 'Il doit rester au moins un administrateur actif' });
      // Les droits sont relus en base à chaque requête (cf. index.ts) : pas besoin d'invalider les jetons
      return agent;
    },
  );

  /** Changer son propre mot de passe (ancien exigé), ou celui d'un agent (administrateur, sans l'ancien). */
  app.put<{ Params: { id: string }; Body: { password: string; currentPassword?: string } }>(
    '/agents/:id/password',
    { preHandler: app.auth },
    async (req, reply) => {
      const id = parseId(req.params.id);
      if (id === null) return reply.code(400).send({ error: 'Identifiant invalide' });
      if (id !== req.user.id && !req.user.isAdmin) return reply.code(403).send({ error: 'Réservé aux administrateurs' });
      const password = String(req.body?.password ?? '');
      if (!validPassword(password)) return reply.code(400).send({ error: PASSWORD_ERROR });
      if (id === req.user.id && !(await confirmPassword(req, reply, req.body?.currentPassword))) return;
      // token_version + 1 : les jetons déjà émis (session, appareil) cessent d'être valides
      const { rowCount } = await pool.query(
        'UPDATE agents SET password_hash = $2, token_version = token_version + 1 WHERE id = $1 AND active',
        [id, await hashPassword(password)],
      );
      if (!rowCount) return reply.code(404).send({ error: 'Agent introuvable' });
      return { ok: true };
    },
  );

  /** Administrateur : retire la 2FA et les passkeys d'un agent (téléphone perdu) ; ses sessions sont invalidées. */
  app.delete<{ Params: { id: string } }>('/agents/:id/mfa', { preHandler: [app.auth, app.adminOnly] }, async (req, reply) => {
    const id = parseId(req.params.id);
    if (id === null) return reply.code(400).send({ error: 'Identifiant invalide' });
    // Sa propre 2FA se retire depuis « Sécurité », avec le mot de passe : un jeton admin volé ne suffit pas
    if (id === req.user.id) return reply.code(400).send({ error: 'Retirez votre propre 2FA depuis Mon compte > Sécurité du compte' });
    const { rowCount } = await pool.query('UPDATE agents SET token_version = token_version + 1 WHERE id = $1', [id]);
    if (!rowCount) return reply.code(404).send({ error: 'Agent introuvable' });
    await clearMfa(id);
    realtime.disconnectAgent(id);
    return { ok: true };
  });

  /** Réactive un agent désactivé avec un nouveau mot de passe ; les anciennes sessions sont invalidées. */
  app.post<{ Params: { id: string }; Body: { password: string } }>(
    '/agents/:id/reactivate',
    { preHandler: [app.auth, app.adminOnly] },
    async (req, reply) => {
      const id = parseId(req.params.id);
      if (id === null) return reply.code(400).send({ error: 'Identifiant invalide' });
      const password = String(req.body?.password ?? '');
      if (!validPassword(password)) return reply.code(400).send({ error: PASSWORD_ERROR });
      const { rowCount } = await pool.query(
        'UPDATE agents SET active = true, password_hash = $2, token_version = token_version + 1 WHERE id = $1 AND NOT active',
        [id, await hashPassword(password)],
      );
      if (!rowCount) {
        const { rows } = await pool.query('SELECT 1 FROM agents WHERE id = $1', [id]);
        return rows.length
          ? reply.code(409).send({ error: 'Agent déjà actif' })
          : reply.code(404).send({ error: 'Agent introuvable' });
      }
      // La présence a déjà été remise à zéro à la désactivation (realtime.disconnectAgent)
      return (await trySync(req.log)) ? { ok: true, syncError: true } : { ok: true };
    },
  );
}
