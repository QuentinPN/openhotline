// Accès direct à l'API de la pile (préparation des données et vérification de l'historique).
import { randomBytes } from 'node:crypto';
import { ADMIN_USERNAME, API_URL } from '../stack';

export type Agent = { username: string; password: string; displayName: string };
/** Ligne de l'historique (sous-ensemble utile aux tests, cf. client/src/lib/api.ts) */
export type CallRow = {
  number: string | null;
  status: 'ringing' | 'answered' | 'missed' | 'failed';
  agent_name: string | null;
  last_agent_name: string | null;
  duration_sec: number | null;
};

async function request<T>(path: string, token: string | null, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(API_URL + path, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: { ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} : ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

let adminToken: Promise<string> | null = null;
/** Jeton administrateur (mot de passe généré par global-setup.ts pour la pile en cours). */
const admin = () => {
  const password = process.env.E2E_ADMIN_PASSWORD;
  if (!password) throw new Error('E2E_ADMIN_PASSWORD absent : lancer les tests par « npm run test:e2e »');
  adminToken ??= request<{ token: string }>('/auth/login', null, { body: { username: ADMIN_USERNAME, password } }).then((r) => r.token);
  return adminToken;
};

/** Réglages du banc : hotline ouverte quelle que soit l'heure, sans après-appel ni file d'attente (routage déterministe). */
export async function configureHotline() {
  await request('/settings', await admin(), { method: 'PUT', body: { mode: 'open', wrapUpSeconds: 0, queueSeconds: 0, ringSeconds: 20 } });
}

/** Agent à créer : nom affiché seul (identifiant aléatoire) ou identifiant imposé */
export type AgentSpec = string | { displayName: string; username: string };

/** Identifiant aléatoire en lettres seules (les chiffres d'un identifiant gênent le transfert, cf. tests/appels.spec.ts) */
const randomUsername = () => 'agent' + [...randomBytes(8)].map((b) => String.fromCharCode(97 + (b % 26))).join('');

/** Nouvel agent (sans 2FA ni passkey) : identifiant unique par test, compte SIP généré par l'API. */
export async function createAgent(spec: AgentSpec): Promise<Agent> {
  const { displayName, username } = typeof spec === 'string' ? { displayName: spec, username: randomUsername() } : spec;
  const agent = { username, password: randomBytes(12).toString('hex'), displayName };
  await request('/agents', await admin(), { body: { username: agent.username, display_name: displayName, password: agent.password } });
  return agent;
}

/** Appels de l'historique pour ce numéro d'appelant. */
export async function callsFrom(number: string): Promise<CallRow[]> {
  const rows = await request<CallRow[]>(`/calls?q=${encodeURIComponent(number)}`, await admin());
  return rows.filter((c) => c.number?.replace(/\D/g, '').endsWith(number.slice(1)));
}
