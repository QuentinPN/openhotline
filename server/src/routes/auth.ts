import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { pool } from '../db.js';
import { realtime, type Presence } from '../realtime.js';

export const randomSecret = () => randomBytes(18).toString('base64url');

export async function authRoutes(app: FastifyInstance) {
  app.post<{ Body: { username: string; password: string } }>('/auth/login', async (req, reply) => {
    const { username, password } = req.body ?? {};
    const { rows } = await pool.query('SELECT * FROM agents WHERE username = $1 AND active', [
      String(username ?? '').trim().toLowerCase(),
    ]);
    const agent = rows[0];
    if (!agent || !(await bcrypt.compare(String(password ?? ''), agent.password_hash))) {
      return reply.code(401).send({ error: 'Identifiant ou mot de passe incorrect' });
    }
    const token = app.jwt.sign({ id: agent.id, username: agent.username, isAdmin: agent.is_admin });
    return {
      token,
      agent: { id: agent.id, username: agent.username, display_name: agent.display_name, is_admin: agent.is_admin },
      // Le client n'a jamais à saisir de paramètres SIP : tout vient d'ici.
      sip: {
        wsUrl: config.sip.wsUrl,
        domain: config.sip.domain,
        username: agent.username,
        password: agent.sip_password,
      },
    };
  });

  /**
   * Jeton longue durée pour le service Android qui reste connecté en arrière-plan
   * (le jeton de session expire au bout de 12 h). Renouvelé à chaque ouverture de l'appli.
   */
  app.post('/auth/device-token', { preHandler: app.auth }, async (req) => {
    const { id, username, isAdmin } = req.user;
    return { token: app.jwt.sign({ id, username, isAdmin }, { expiresIn: '30d' }) };
  });

  app.put<{ Body: { status: Presence } }>('/presence', { preHandler: app.auth }, async (req, reply) => {
    const status = req.body?.status;
    if (status !== 'available' && status !== 'pause') return reply.code(400).send({ error: 'Statut invalide' });
    realtime.setPresence(req.user.id, status);
    return { ok: true };
  });
}
