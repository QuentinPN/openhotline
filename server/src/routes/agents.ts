import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import type { AmiClient } from '../ami.js';
import { syncAgentsToAsterisk } from '../asteriskSync.js';
import { pool } from '../db.js';
import { realtime } from '../realtime.js';
import { randomSecret } from './auth.js';

const RESERVED = new Set(['ovh', 'admin-api', 's']);

export async function agentRoutes(app: FastifyInstance, { ami }: { ami: AmiClient }) {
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
        await syncAgentsToAsterisk(ami);
        return rows[0];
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
      if (Number(req.params.id) === req.user.id) return reply.code(400).send({ error: 'Impossible de vous supprimer' });
      // Désactivation (et non suppression) pour garder l'historique des appels
      await pool.query('UPDATE agents SET active = false WHERE id = $1', [req.params.id]);
      // Coupe immédiatement les connexions temps réel de l'agent désactivé
      realtime.disconnectAgent(Number(req.params.id));
      await syncAgentsToAsterisk(ami);
      return { ok: true };
    },
  );

  /** Changer son propre mot de passe, ou celui d'un agent (administrateur). */
  app.put<{ Params: { id: string }; Body: { password: string } }>(
    '/agents/:id/password',
    { preHandler: app.auth },
    async (req, reply) => {
      const id = Number(req.params.id);
      if (id !== req.user.id && !req.user.isAdmin) return reply.code(403).send({ error: 'Réservé aux administrateurs' });
      const password = String(req.body?.password ?? '');
      if (password.length < 8) return reply.code(400).send({ error: 'Mot de passe de 8 caractères minimum' });
      await pool.query('UPDATE agents SET password_hash = $2 WHERE id = $1', [id, await bcrypt.hash(password, 10)]);
      return { ok: true };
    },
  );
}
