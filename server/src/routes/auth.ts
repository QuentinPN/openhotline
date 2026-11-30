import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { generateSecret, generateURI } from 'otplib';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { pool } from '../db.js';
import { clearTotp, consumeRecoveryCode, replaceRecoveryCodes, saveChallenge, takeChallenge, rpName, verifyTotp, webauthn } from '../mfa.js';
import { realtime, type Presence } from '../realtime.js';

export const randomSecret = () => randomBytes(18).toString('base64url');
export const hashPassword = (password: string) => bcrypt.hash(password, 10);

/**
 * Agent actif tel qu'en base (droits à jour), ou null s'il est désactivé / inconnu
 * ou si la version du jeton (`tv`, 0 pour un ancien jeton) n'est plus celle de la base (mot de passe changé),
 * ou si le jeton est à usage limité (`purpose`, ex. « mfa » : étape intermédiaire de connexion, jamais une session).
 */
export async function activeAgent(id: number, tv = 0, purpose?: string): Promise<{ id: number; username: string; isAdmin: boolean } | null> {
  if (purpose) return null;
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
const TOO_MANY = 'Trop d’essais incorrects. Réessayez dans 15 minutes.';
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
/** Contrôle + comptage d'une tentative. Null si bloqué (429 déjà envoyé), sinon la fonction à appeler en cas de réussite. */
function beginAttempt(req: FastifyRequest, reply: FastifyReply, login: string, userMax = 5): (() => void) | null {
  const userKey = `${req.ip}|${login}`;
  const ipKey = req.ip;
  if (isLocked(userKey) || isLocked(ipKey)) {
    reply.code(429).send({ error: TOO_MANY });
    return null;
  }
  recordFailure(userKey, userMax);
  recordFailure(ipKey, 30);
  return () => {
    failures.delete(userKey);
    releaseAttempt(ipKey);
  };
}

/**
 * Confirmation du mot de passe actuel de l'agent connecté, avant une action sensible (une session volée ne suffit pas).
 * Même limiteur que le login : empêche le bruteforce du mot de passe. Renvoie false si refusé (réponse 401/429 déjà envoyée).
 */
export async function confirmPassword(req: FastifyRequest, reply: FastifyReply, password: unknown): Promise<boolean> {
  // Une seule clé par agent pour toutes les confirmations : pas de quota d'essais multiplié par le nombre d'actions
  const succeed = beginAttempt(req, reply, `confirm:${req.user.id}`);
  if (!succeed) return false;
  const { rows } = await pool.query('SELECT password_hash FROM agents WHERE id = $1', [req.user.id]);
  if (!rows[0] || !(await bcrypt.compare(String(password ?? ''), rows[0].password_hash))) {
    reply.code(401).send({ error: 'Mot de passe incorrect' });
    return false;
  }
  succeed();
  return true;
}

/** Réponse de connexion complète, commune au mot de passe, au TOTP et aux passkeys. */
function sessionResponse(app: FastifyInstance, agent: any) {
  return {
    token: app.jwt.sign({ id: agent.id, username: agent.username, isAdmin: agent.is_admin, tv: agent.token_version }),
    agent: { id: agent.id, username: agent.username, display_name: agent.display_name, is_admin: agent.is_admin },
    // Le client n'a jamais à saisir de paramètres SIP : tout vient d'ici.
    sip: {
      wsUrl: config.sip.wsUrl,
      domain: config.sip.domain,
      username: agent.username,
      password: agent.sip_password,
    },
  };
}

/** Passkeys désactivées (aucun identifiant de site déductible de la configuration) : 503. */
const passkeysConfigured = async (_req: FastifyRequest, reply: FastifyReply) => {
  if (!webauthn.rpId) return reply.code(503).send({ error: 'Passkeys non configurées sur ce serveur' });
};

const PASSKEY_COLUMNS = 'id, name, created_at AS "createdAt", last_used_at AS "lastUsedAt"';

setInterval(() => {
  const now = Date.now();
  for (const [k, f] of failures) if (now - f.first > WINDOW_MS && f.lockedUntil < now) failures.delete(k);
}, WINDOW_MS).unref();

export async function authRoutes(app: FastifyInstance) {
  // Liaison site <-> app Android (passkeys / Credential Manager), seulement si configurée
  if (config.android.package && config.android.certSha256.length) {
    app.get('/.well-known/assetlinks.json', async (_req, reply) =>
      reply.type('application/json').send([
        {
          relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
          target: { namespace: 'android_app', package_name: config.android.package, sha256_cert_fingerprints: config.android.certSha256 },
        },
      ]),
    );
  }

  app.post<{ Body: { username: string; password: string } }>('/auth/login', async (req, reply) => {
    const { username, password } = req.body ?? {};
    const login = String(username ?? '').trim().toLowerCase();
    const succeed = beginAttempt(req, reply, login);
    if (!succeed) return;
    const { rows } = await pool.query('SELECT * FROM agents WHERE username = $1 AND active', [login]);
    const agent = rows[0];
    if (!agent || !(await bcrypt.compare(String(password ?? ''), agent.password_hash))) {
      req.log.warn(`Connexion refusée pour "${login}" depuis ${req.ip}`);
      return reply.code(401).send({ error: 'Identifiant ou mot de passe incorrect' });
    }
    succeed();
    // 2FA active : le mot de passe ne suffit pas, jeton intermédiaire de 5 minutes (refusé par app.auth)
    if (agent.totp_enabled) {
      const mfaToken = app.jwt.sign(
        { id: agent.id, username: agent.username, isAdmin: agent.is_admin, tv: agent.token_version, purpose: 'mfa' as const },
        { expiresIn: '5m' },
      );
      return { mfaRequired: true, mfaToken };
    }
    req.log.info({ mod: 'auth', agent: agent.username, ip: req.ip, ua: req.headers['user-agent'] }, 'Connexion à l’appli');
    return sessionResponse(app, agent);
  });

  /** Seconde étape : code TOTP ou code de secours (consommé), même anti-devinette que le mot de passe. */
  app.post<{ Body: { mfaToken: string; code: string } }>('/auth/login/totp', async (req, reply) => {
    const invalid = () => reply.code(401).send({ error: 'Code invalide' });
    let payload: { id: number; tv?: number; purpose?: string };
    try {
      payload = app.jwt.verify(String(req.body?.mfaToken ?? ''));
    } catch {
      return invalid();
    }
    if (payload.purpose !== 'mfa') return invalid();
    const succeed = beginAttempt(req, reply, `mfa:${payload.id}`);
    if (!succeed) return;
    const { rows } = await pool.query('SELECT * FROM agents WHERE id = $1 AND active AND totp_enabled', [payload.id]);
    const agent = rows[0];
    // token_version changé (mot de passe modifié, 2FA retirée par un admin) : le jeton intermédiaire est caduc
    if (!agent || agent.token_version !== (payload.tv ?? 0)) return invalid();
    const code = req.body?.code;
    if (!((await verifyTotp(agent.id, agent.totp_secret, code)) || (await consumeRecoveryCode(agent.id, code)))) {
      req.log.warn(`Code 2FA refusé pour "${agent.username}" depuis ${req.ip}`);
      return invalid();
    }
    succeed();
    req.log.info({ mod: 'auth', agent: agent.username, ip: req.ip, ua: req.headers['user-agent'], mfa: 'totp' }, 'Connexion à l’appli');
    return sessionResponse(app, agent);
  });

  /** Connexion par passkey (identifiants découvrables) : un facteur fort, pas de TOTP en plus. */
  app.post('/auth/passkey/options', { onRequest: passkeysConfigured }, async (req, reply) => {
    // Plafond par adresse (la route est publique et alimente la mémoire) ; compteur propre, sans lien avec les échecs de connexion
    const key = `passkey-options|${req.ip}`;
    if (isLocked(key)) return reply.code(429).send({ error: TOO_MANY });
    recordFailure(key, 60);
    const options = await generateAuthenticationOptions({ rpID: webauthn.rpId, userVerification: 'required' });
    return { challengeId: saveChallenge(options.challenge, null), options };
  });

  app.post<{ Body: { challengeId: string; response: any } }>('/auth/passkey/verify', { onRequest: passkeysConfigured }, async (req, reply) => {
    const refused = () => reply.code(401).send({ error: 'Passkey refusée' });
    // Identifiant inconnu avant la vérification : seuil par adresse (30) plutôt que par identifiant (5)
    const succeed = beginAttempt(req, reply, 'passkey', 30);
    if (!succeed) return;
    const expectedChallenge = takeChallenge(req.body?.challengeId, null);
    const response = req.body?.response;
    if (!expectedChallenge || typeof response?.id !== 'string') return refused();
    const { rows } = await pool.query(
      `SELECT a.*, p.public_key, p.counter, p.transports FROM agent_passkeys p JOIN agents a ON a.id = p.agent_id
       WHERE p.id = $1 AND a.active`,
      [response.id],
    );
    const agent = rows[0];
    if (!agent) return refused();
    try {
      const v = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: webauthn.origins,
        expectedRPID: webauthn.rpId,
        requireUserVerification: true,
        credential: {
          id: response.id,
          publicKey: new Uint8Array(agent.public_key),
          counter: Number(agent.counter),
          transports: agent.transports ?? undefined,
        },
      });
      if (!v.verified) return refused();
      await pool.query('UPDATE agent_passkeys SET counter = $2, last_used_at = now() WHERE id = $1', [
        response.id,
        v.authenticationInfo.newCounter,
      ]);
    } catch (e) {
      req.log.warn(`Passkey refusée depuis ${req.ip} : ${(e as Error).message}`);
      return refused();
    }
    succeed();
    req.log.info({ mod: 'auth', agent: agent.username, ip: req.ip, ua: req.headers['user-agent'], mfa: 'passkey' }, 'Connexion à l’appli');
    return sessionResponse(app, agent);
  });

  /** État de la sécurité du compte connecté. */
  app.get('/auth/security', { preHandler: app.auth }, async (req) => {
    const id = req.user.id;
    const [{ rows: a }, { rows: c }, { rows: p }] = await Promise.all([
      pool.query('SELECT totp_enabled FROM agents WHERE id = $1', [id]),
      pool.query('SELECT count(*)::int AS n FROM agent_recovery_codes WHERE agent_id = $1 AND used_at IS NULL', [id]),
      pool.query(`SELECT ${PASSKEY_COLUMNS} FROM agent_passkeys WHERE agent_id = $1 ORDER BY created_at`, [id]),
    ]);
    return { totpEnabled: a[0].totp_enabled, recoveryCodesLeft: c[0].n, passkeys: p };
  });

  /** Démarre l'activation du TOTP : le secret reste « en attente » tant qu'un code valide n'a pas été saisi. */
  app.post<{ Body: { password: string } }>('/auth/totp/setup', { preHandler: app.auth }, async (req, reply) => {
    if (!(await confirmPassword(req, reply, req.body?.password))) return;
    const { rows } = await pool.query('SELECT totp_enabled FROM agents WHERE id = $1', [req.user.id]);
    if (rows[0].totp_enabled) return reply.code(409).send({ error: 'La double authentification est déjà active' });
    const secret = generateSecret();
    await pool.query('UPDATE agents SET totp_pending_secret = $2 WHERE id = $1', [req.user.id, secret]);
    return { secret, otpauthUrl: generateURI({ issuer: await rpName(), label: req.user.username, secret }) };
  });

  app.post<{ Body: { code: string } }>('/auth/totp/enable', { preHandler: app.auth }, async (req, reply) => {
    const { rows } = await pool.query('SELECT totp_pending_secret FROM agents WHERE id = $1 AND NOT totp_enabled', [req.user.id]);
    const pending = rows[0]?.totp_pending_secret;
    if (!pending || !(await verifyTotp(req.user.id, pending, req.body?.code))) return reply.code(400).send({ error: 'Code invalide' });
    await pool.query('UPDATE agents SET totp_secret = totp_pending_secret, totp_pending_secret = NULL, totp_enabled = true WHERE id = $1', [req.user.id]);
    return { recoveryCodes: await replaceRecoveryCodes(req.user.id) };
  });

  app.post<{ Body: { password: string } }>('/auth/totp/disable', { preHandler: app.auth }, async (req, reply) => {
    if (!(await confirmPassword(req, reply, req.body?.password))) return;
    await clearTotp(req.user.id);
    return { ok: true };
  });

  app.post<{ Body: { code: string } }>('/auth/totp/recovery-codes', { preHandler: app.auth }, async (req, reply) => {
    const { rows } = await pool.query('SELECT totp_secret FROM agents WHERE id = $1 AND totp_enabled', [req.user.id]);
    if (!rows[0] || !(await verifyTotp(req.user.id, rows[0].totp_secret, req.body?.code))) return reply.code(400).send({ error: 'Code invalide' });
    return { recoveryCodes: await replaceRecoveryCodes(req.user.id) };
  });

  // Mot de passe exigé ici : le défi créé par cette étape est indispensable à /register/verify (takeChallenge)
  app.post<{ Body: { password: string } }>('/auth/passkeys/register/options', { onRequest: passkeysConfigured, preHandler: app.auth }, async (req, reply) => {
    if (!(await confirmPassword(req, reply, req.body?.password))) return;
    const { rows } = await pool.query('SELECT id, transports FROM agent_passkeys WHERE agent_id = $1', [req.user.id]);
    const options = await generateRegistrationOptions({
      rpName: await rpName(),
      rpID: webauthn.rpId,
      userName: req.user.username,
      userID: new TextEncoder().encode(String(req.user.id)),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: rows.map((p) => ({ id: p.id, transports: p.transports ?? undefined })),
    });
    return { challengeId: saveChallenge(options.challenge, req.user.id), options };
  });

  app.post<{ Body: { challengeId: string; name?: string; response: any } }>(
    '/auth/passkeys/register/verify',
    { onRequest: passkeysConfigured, preHandler: app.auth },
    async (req, reply) => {
      const name = String(req.body?.name ?? '').trim() || 'Passkey';
      if (name.length > 60) return reply.code(400).send({ error: 'Nom de 60 caractères maximum' });
      const expectedChallenge = takeChallenge(req.body?.challengeId, req.user.id);
      if (!expectedChallenge) return reply.code(400).send({ error: 'Demande expirée, recommencez' });
      try {
        const v = await verifyRegistrationResponse({
          response: req.body.response,
          expectedChallenge,
          expectedOrigin: webauthn.origins,
          expectedRPID: webauthn.rpId,
          requireUserVerification: true,
        });
        if (!v.verified) throw new Error('non vérifiée');
        const c = v.registrationInfo.credential;
        const { rows } = await pool.query(
          `INSERT INTO agent_passkeys (id, agent_id, public_key, counter, transports, name) VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING ${PASSKEY_COLUMNS}`,
          [c.id, req.user.id, Buffer.from(c.publicKey), c.counter, c.transports ?? null, name],
        );
        return rows[0];
      } catch (e) {
        req.log.warn(`Enregistrement de passkey refusé : ${(e as Error).message}`);
        return reply.code(400).send({ error: 'Passkey refusée' });
      }
    },
  );

  app.delete<{ Params: { id: string }; Body: { password: string } }>('/auth/passkeys/:id', { preHandler: app.auth }, async (req, reply) => {
    if (!(await confirmPassword(req, reply, req.body?.password))) return;
    const { rowCount } = await pool.query('DELETE FROM agent_passkeys WHERE id = $1 AND agent_id = $2', [req.params.id, req.user.id]);
    return rowCount ? { ok: true } : reply.code(404).send({ error: 'Passkey introuvable' });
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
