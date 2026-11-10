import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { pool } from '../db.js';
import { realtime, type Presence } from '../realtime.js';

export const randomSecret = () => randomBytes(18).toString('base64url');
export const hashPassword = (password: string) => bcrypt.hash(password, 10);

/**
 * Agent actif tel qu'en base (droits à jour), ou null s'il est désactivé / inconnu
 * ou si la version du jeton (`tv`, 0 pour un ancien jeton) n'est plus celle de la base (mot de passe changé).
 */
export async function activeAgent(id: number, tv = 0): Promise<{ id: number; username: string; isAdmin: boolean } | null> {
  const { rows } = await pool.query('SELECT id, username, is_admin, token_version FROM agents WHERE id = $1 AND active', [id]);
  return rows[0] && rows[0].token_version === tv
    ? { id: rows[0].id, username: rows[0].username, isAdmin: rows[0].is_admin }
    : null;
}

/**
 * Anti-devinette de mot de passe : 5 échecs pour un même compte depuis une même adresse,
 * ou 30 échecs depuis une même adresse, en 15 minutes => blocage 15 minutes.
 */
const WINDOW_MS = 15 * 60_000;
const failures = new Map<string, { count: number; first: number; lockedUntil: number }>();
const isLocked = (key: string) => (failures.get(key)?.lockedUntil ?? 0) > Date.now();
/** Compte une tentative AVANT le bcrypt asynchrone : des requêtes parallèles ne passent pas toutes le contrôle. */
function recordFailure(key: string, max: number) {
  const now = Date.now();
  const f = failures.get(key);
  if (!f || now - f.first > WINDOW_MS) {
    failures.set(key, { count: 1, first: now, lockedUntil: 0 });
    return;
  }
  f.count++;
  if (f.count >= max) f.lockedUntil = now + WINDOW_MS;
}
/** Tentative réussie : elle n'est plus un échec pour l'adresse (le verrou éventuel reste). */
function releaseAttempt(key: string) {
  const f = failures.get(key);
  if (f && f.count > 0) f.count--;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, f] of failures) if (now - f.first > WINDOW_MS && f.lockedUntil < now) failures.delete(k);
}, WINDOW_MS).unref();

export async function authRoutes(app: FastifyInstance) {
  app.post<{ Body: { username: string; password: string } }>('/auth/login', async (req, reply) => {
    const { username, password } = req.body ?? {};
    const login = String(username ?? '').trim().toLowerCase();
    const userKey = `${req.ip}|${login}`;
    const ipKey = req.ip;
    if (isLocked(userKey) || isLocked(ipKey)) {
      return reply.code(429).send({ error: 'Trop d’essais incorrects. Réessayez dans 15 minutes.' });
    }
    recordFailure(userKey, 5);
    recordFailure(ipKey, 30);
    const { rows } = await pool.query('SELECT * FROM agents WHERE username = $1 AND active', [login]);
    const agent = rows[0];
    if (!agent || !(await bcrypt.compare(String(password ?? ''), agent.password_hash))) {
      req.log.warn(`Connexion refusée pour "${login}" depuis ${req.ip}`);
      return reply.code(401).send({ error: 'Identifiant ou mot de passe incorrect' });
    }
    failures.delete(userKey);
    releaseAttempt(ipKey);
    req.log.info({ mod: 'auth', agent: agent.username, ip: req.ip, ua: req.headers['user-agent'] }, 'Connexion à l’appli');
    const token = app.jwt.sign({ id: agent.id, username: agent.username, isAdmin: agent.is_admin, tv: agent.token_version });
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
    const { id, username, isAdmin, tv } = req.user;
    return { token: app.jwt.sign({ id, username, isAdmin, tv }, { expiresIn: '30d' }) };
  });

  app.put<{ Body: { status: Presence } }>('/presence', { preHandler: app.auth }, async (req, reply) => {
    const status = req.body?.status;
    if (status !== 'available' && status !== 'pause') return reply.code(400).send({ error: 'Statut invalide' });
    realtime.setPresence(req.user.id, status);
    return { ok: true };
  });

  /** Fin anticipée du temps après appel : « Je suis prêt ». */
  app.post('/presence/ready', { preHandler: app.auth }, async (req) => {
    realtime.setWrapUp(req.user.id, 0);
    return { ok: true };
  });
}
