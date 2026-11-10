import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import type { AmiClient } from '../ami.js';
import { syncAgentsToAsterisk } from '../asteriskSync.js';
import { pool } from '../db.js';
import { parseId } from '../ids.js';
import { realtime } from '../realtime.js';
import { randomSecret } from './auth.js';

const RESERVED = new Set(['ovh', 'admin-api', 's']);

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

  app.get('/agents', { preHandler: app.auth }, async () => {
    const { rows } = await pool.query(
      'SELECT id, username, display_name, is_admin FROM agents WHERE active ORDER BY display_name',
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
      if (!displayName || password.length < 8) {
        return reply.code(400).send({ error: 'Nom requis et mot de passe de 8 caractères minimum' });
      }
      try {
        const { rows } = await pool.query(
          `INSERT INTO agents (username, display_name, password_hash, sip_password, is_admin)
           VALUES ($1, $2, $3, $4, $5) RETURNING id, username, display_name, is_admin`,
          [username, displayName, await bcrypt.hash(password, 10), randomSecret(), !!req.body.is_admin],
        );
        // L'agent existe déjà en base : un échec de synchro ne doit ni renvoyer 500 ni pousser au réessai (409)
        return (await trySync(req.log)) ? { ...rows[0], syncError: true } : rows[0];
      } catch (e: any) {
        if (e.code === '23505') return reply.code(409).send({ error: 'Identifiant déjà utilisé' });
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
      // Verrou transactionnel : deux désactivations parallèles ne peuvent pas retirer le dernier administrateur.
      const db = await pool.connect();
      let rowCount: number | null;
      try {
        await db.query('BEGIN');
        await db.query('SELECT pg_advisory_xact_lock(41)');
        ({ rowCount } = await db.query(
          `UPDATE agents SET active = false WHERE id = $1 AND active
           AND (NOT is_admin OR EXISTS (SELECT 1 FROM agents WHERE is_admin AND active AND id <> $1))`,
          [id],
        ));
        await db.query('COMMIT');
      } catch (e) {
        await db.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        db.release();
      }
      if (!rowCount) return reply.code(404).send({ error: 'Agent introuvable, déjà désactivé ou dernier administrateur' });
      // Coupe immédiatement les connexions temps réel de l'agent désactivé
      realtime.disconnectAgent(id);
      return (await trySync(req.log)) ? { ok: true, syncError: true } : { ok: true };
    },
  );

  /** Changer son propre mot de passe, ou celui d'un agent (administrateur). */
  app.put<{ Params: { id: string }; Body: { password: string } }>(
    '/agents/:id/password',
    { preHandler: app.auth },
    async (req, reply) => {
      const id = parseId(req.params.id);
      if (id === null) return reply.code(400).send({ error: 'Identifiant invalide' });
      if (id !== req.user.id && !req.user.isAdmin) return reply.code(403).send({ error: 'Réservé aux administrateurs' });
      const password = String(req.body?.password ?? '');
      if (password.length < 8) return reply.code(400).send({ error: 'Mot de passe de 8 caractères minimum' });
      // token_version + 1 : les jetons déjà émis (session, appareil) cessent d'être valides
      const { rowCount } = await pool.query(
        'UPDATE agents SET password_hash = $2, token_version = token_version + 1 WHERE id = $1 AND active',
        [id, await bcrypt.hash(password, 10)],
      );
      if (!rowCount) return reply.code(404).send({ error: 'Agent introuvable' });
      return { ok: true };
    },
  );
}
