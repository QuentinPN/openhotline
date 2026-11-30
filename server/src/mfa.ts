import { createHash, randomBytes, randomInt } from 'node:crypto';
import { verifySync } from 'otplib';
import { brandName } from './branding.js';
import { config } from './config.js';
import { pool } from './db.js';

/**
 * Code TOTP à 6 chiffres, fenêtre de ±1 pas de 30 s (dérive d'horloge du téléphone).
 * Anti-rejeu : le pas accepté est mémorisé (agents.totp_last_step), un pas déjà utilisé (ou antérieur) est refusé.
 */
export const verifyTotp = async (agentId: number, secret: string, code: unknown): Promise<boolean> => {
  const token = String(code ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(token)) return false;
  const epoch = Math.floor(Date.now() / 1000); // même instant pour la vérification et le calcul du pas
  const r = verifySync({ secret, token, epoch, epochTolerance: 30 });
  if (!r.valid) return false;
  const { rowCount } = await pool.query(
    'UPDATE agents SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)',
    [agentId, Math.floor(epoch / 30) + r.delta],
  );
  return !!rowCount;
};

/** Insensible à la casse et aux tirets/espaces. */
const normalizeRecovery = (code: unknown) => String(code ?? '').toLowerCase().replace(/[-\s]/g, '');
/** Codes aléatoires à forte entropie : un simple sha256 suffit (pas de bcrypt). */
const hashRecovery = (code: unknown) => createHash('sha256').update(normalizeRecovery(code)).digest('hex');

const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const recoveryCode = () => {
  const c = Array.from({ length: 8 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join('');
  return `${c.slice(0, 4)}-${c.slice(4)}`;
};

/** Remplace les codes de secours de l'agent par 10 nouveaux, renvoyés en clair (affichés une seule fois). */
export async function replaceRecoveryCodes(agentId: number): Promise<string[]> {
  const codes = Array.from({ length: 10 }, recoveryCode);
  await pool.query('DELETE FROM agent_recovery_codes WHERE agent_id = $1', [agentId]);
  await pool.query('INSERT INTO agent_recovery_codes (agent_id, code_hash) SELECT $1, unnest($2::text[])', [
    agentId,
    codes.map(hashRecovery),
  ]);
  return codes;
}

/** Consomme un code de secours non utilisé ; faux s'il est inconnu ou déjà utilisé. */
export async function consumeRecoveryCode(agentId: number, code: unknown): Promise<boolean> {
  const { rowCount } = await pool.query(
    'UPDATE agent_recovery_codes SET used_at = now() WHERE agent_id = $1 AND code_hash = $2 AND used_at IS NULL',
    [agentId, hashRecovery(code)],
  );
  return !!rowCount;
}

/** Efface le TOTP et les codes de secours d'un agent. */
export async function clearTotp(agentId: number) {
  await pool.query('UPDATE agents SET totp_secret = NULL, totp_pending_secret = NULL, totp_enabled = false, totp_last_step = NULL WHERE id = $1', [agentId]);
  await pool.query('DELETE FROM agent_recovery_codes WHERE agent_id = $1', [agentId]);
}

/** Efface TOTP, codes de secours et passkeys d'un agent. */
export async function clearMfa(agentId: number) {
  await clearTotp(agentId);
  await pool.query('DELETE FROM agent_passkeys WHERE agent_id = $1', [agentId]);
}

/** Challenges WebAuthn en mémoire : 5 minutes, usage unique, liés à l'agent connecté (null = connexion). */
const CHALLENGE_TTL_MS = 5 * 60_000;
const challenges = new Map<string, { challenge: string; agentId: number | null; exp: number }>();
const CHALLENGES_MAX = 10_000;
const purgeChallenges = () => {
  const now = Date.now();
  for (const [k, c] of challenges) if (c.exp < now) challenges.delete(k);
};
export function saveChallenge(challenge: string, agentId: number | null): string {
  if (challenges.size >= CHALLENGES_MAX) purgeChallenges();
  if (challenges.size >= CHALLENGES_MAX) throw Object.assign(new Error('Service saturé, réessayez plus tard'), { statusCode: 503 });
  const id = randomBytes(18).toString('base64url');
  challenges.set(id, { challenge, agentId, exp: Date.now() + CHALLENGE_TTL_MS });
  return id;
}
/** Retire le challenge (même s'il est refusé) ; null s'il est inconnu, expiré ou destiné à un autre agent. */
export function takeChallenge(id: unknown, agentId: number | null): string | null {
  const c = challenges.get(String(id));
  challenges.delete(String(id));
  return c && c.exp > Date.now() && c.agentId === agentId ? c.challenge : null;
}
setInterval(purgeChallenges, CHALLENGE_TTL_MS).unref();

export const webauthn = config.webauthn;
/** Nom présenté par l'application d'authentification et le gestionnaire de passkeys : WEBAUTHN_RP_NAME, sinon le nom affiché. */
export const rpName = async () => webauthn.rpName || (await brandName());
