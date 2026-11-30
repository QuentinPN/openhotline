import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { apiBase as BASE } from './apiBase';
import { confirmDialog } from './dialogs';
import { canFollowUp } from './followUp';
import { android } from './native';

const STORAGE_KEY = 'openhotline.session';

/** Longueur minimale d'un mot de passe d'agent (même règle que le serveur) */
export const PASSWORD_MIN_LENGTH = 8;

export type Me = { id: number; username: string; display_name: string; is_admin: boolean };
export type SipConfig = { wsUrl: string; domain: string; username: string; password: string };
export type AuthSession = { token: string; agent: Me; sip: SipConfig };

export type Agent = Me & { online: boolean; status: Presence; wrapUntil?: string | null; mfaEnabled?: boolean };
export type LineState = { ok: boolean | null; since: string; detail: string };
export type Presence = 'available' | 'pause';

export type Call = {
  id: number;
  direction: 'inbound' | 'outbound';
  number: string | null;
  agent_id: number | null;
  agent_name: string | null;
  last_agent_id: number | null;
  last_agent_name: string | null;
  /** Nombre de contacts ayant ce numéro (0, 1, 2…) */
  contact_matches: number;
  status: 'ringing' | 'answered' | 'missed' | 'failed';
  started_at: string;
  answered_at: string | null;
  ended_at: string | null;
  wait_sec: number | null;
  duration_sec: number | null;
  callback_name: string | null;
  callback_at: string | null;
  contact_id: number | null;
  contact_name: string | null;
  contact_company: string | null;
  company_id: number | null;
  parent_name: string | null;
  group_id: number | null;
  priority: boolean;
  notes_count: number;
  after_hours: boolean;
  voicemail_sec: number | null;
  assigned_to: number | null;
  assigned_name: string | null;
  category: string | null;
};
export type Note = { id: number; body: string; agent_name: string | null; created_at: string };
export type CallDetail = Call & { notes: Note[] };

export type Contact = {
  id: number;
  name: string;
  company_id: number | null;
  company_name: string | null;
  parent_id: number | null;
  parent_name: string | null;
  priority?: boolean;
  phones: string[];
  email: string | null;
  notes: string | null;
  /** Autres contacts ayant un même numéro (réponse de création/modification) */
  conflicts?: Contact[];
};
export type Lookup = {
  number: string;
  /** Tous les contacts ayant ce numéro (plusieurs possibles) */
  contacts: Contact[];
  /** Société dont c'est le standard (quand le numéro n'est pas celui d'un contact) */
  company: { id: number; name: string; parent_name: string | null; priority: boolean } | null;
  lastCall: { started_at: string; status: Call['status']; agent_name: string | null; last_note: string | null } | null;
} | null;

export type Stats = {
  inbound: number;
  answered: number;
  missed: number;
  to_callback: number;
  avg_wait: number;
  avg_duration: number;
  voicemails: number;
};

export type Range = { from: string; to: string };
export type Weekday = '1' | '2' | '3' | '4' | '5' | '6' | '7';
export type GreetingKind = 'closed' | 'unavailable' | 'queue';
export type HotlineSettings = {
  mode: 'auto' | 'open' | 'closed';
  timezone: string;
  week: Record<Weekday, Range[]>;
  closedDates: string[];
  ringSeconds: number;
  voicemail: boolean;
  queueSeconds: number;
  categories: string[];
  reportsAuto: boolean;
  wrapUpSeconds: number;
  alertEmails: string[];
  retentionEnabled: boolean;
  logLevel: 'info' | 'debug' | 'trace';
  retentionVoicemailMonths: number;
  retentionCallsMonths: number;
  smtp: boolean;
  openNow: boolean;
  greetings: Record<GreetingKind, boolean>;
};

let session: AuthSession | null = null;
try {
  session = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
} catch {
  session = null;
}

export const getSession = () => session;
export { apiBase } from './apiBase';

export function setSession(s: AuthSession | null) {
  session = s;
  try {
    if (s) localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* stockage indisponible : la session reste en mémoire */
  }
}

let callActive = false;
let expiryPending = false;

/** Session expirée ou refusée par le serveur : on l'oublie et on recharge (retour à l'écran de connexion).
 *  Pendant un appel, on diffère jusqu'à sa fin (pas de média coupé sans BYE) ; un seul passage même si plusieurs requêtes échouent. */
export function expireSession() {
  if (callActive) {
    expiryPending = true;
    return;
  }
  if (expiryPending) return;
  expiryPending = true;
  android?.onLogout(); // le service natif ne doit plus faire sonner un agent déconnecté
  setSession(null);
  location.reload();
}

/** Indique si un appel est en cours ; à sa fin, une expiration différée est appliquée. */
export function setCallActive(active: boolean) {
  callActive = active;
  if (!active && expiryPending) {
    expiryPending = false;
    expireSession();
  }
}

/** `keepSession` : un 401 est une erreur de saisie (mauvais code, mot de passe…), pas une session expirée. */
export async function api<T>(path: string, opts: { method?: string; body?: unknown; keepSession?: boolean } = {}): Promise<T> {
  const res = await fetch(BASE + path, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: {
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(session ? { Authorization: `Bearer ${session.token}` } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401 && session && !opts.keepSession) expireSession();
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    // Import dynamique : logger.ts dépend de ce module
    void import('./logger').then(({ logger }) => logger.warn(`API ${opts.method ?? (opts.body ? 'POST' : 'GET')} ${path} : ${res.status}`, { error: data?.error }));
    throw new Error(data?.error ?? `Erreur ${res.status}`);
  }
  return data as T;
}

// --- Connexion (2FA TOTP, passkeys) et sécurité du compte ---

export type LoginResult = AuthSession | { mfaRequired: true; mfaToken: string };
export type PasskeyInfo = { id: string; name: string; createdAt: string; lastUsedAt: string | null };
export type SecurityState = { totpEnabled: boolean; recoveryCodesLeft: number; passkeys: PasskeyInfo[] };
/** Défi WebAuthn : `options` est le JSON à passer à @simplewebauthn/browser */
export type WebAuthnChallenge<O> = { challengeId: string; options: O };

export const isMfaRequired = (r: LoginResult): r is { mfaRequired: true; mfaToken: string } => 'mfaRequired' in r;

export const login = (username: string, password: string) =>
  api<LoginResult>('/auth/login', { body: { username, password }, keepSession: true });
export const loginTotp = (mfaToken: string, code: string) =>
  api<AuthSession>('/auth/login/totp', { body: { mfaToken, code }, keepSession: true });
export const passkeyLoginOptions = () =>
  api<WebAuthnChallenge<PublicKeyCredentialRequestOptionsJSON>>('/auth/passkey/options', { body: {}, keepSession: true });
export const passkeyLoginVerify = (challengeId: string, response: unknown) =>
  api<AuthSession>('/auth/passkey/verify', { body: { challengeId, response }, keepSession: true });

export const getSecurity = () => api<SecurityState>('/auth/security');
export const totpSetup = (password: string) =>
  api<{ secret: string; otpauthUrl: string }>('/auth/totp/setup', { body: { password }, keepSession: true });
export const totpEnable = (code: string) => api<{ recoveryCodes: string[] }>('/auth/totp/enable', { body: { code } });
export const totpDisable = (password: string) =>
  api<{ ok: true }>('/auth/totp/disable', { body: { password }, keepSession: true });
export const totpRecoveryCodes = (code: string) =>
  api<{ recoveryCodes: string[] }>('/auth/totp/recovery-codes', { body: { code } });
export const passkeyRegisterOptions = (password: string) =>
  api<WebAuthnChallenge<PublicKeyCredentialCreationOptionsJSON>>('/auth/passkeys/register/options', { body: { password }, keepSession: true });
export const passkeyRegisterVerify = (challengeId: string, name: string, response: unknown) =>
  api<PasskeyInfo>('/auth/passkeys/register/verify', { body: { challengeId, name, response } });
export const deletePasskey = (id: string, password: string) =>
  api<{ ok: true }>(`/auth/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE', body: { password }, keepSession: true });
export const resetAgentMfa = (agentId: number) => api<{ ok: true }>(`/agents/${agentId}/mfa`, { method: 'DELETE' });

/** Envoi d'un fichier brut (audio) ; même gestion d'erreur que api(). */
export async function apiUpload<T>(path: string, blob: Blob): Promise<T> {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': blob.type || 'application/octet-stream', Authorization: `Bearer ${session?.token}` },
    body: blob,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `Erreur ${res.status}`);
  return data as T;
}

/** Propose `blob` au téléchargement sous le nom `name`. */
export function saveFile(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Télécharge un fichier protégé sous le nom choisi par le serveur (Content-Disposition), sinon `fallbackName`. */
export async function apiDownload(path: string, fallbackName: string) {
  const res = await fetch(BASE + path, { headers: { Authorization: `Bearer ${session?.token}` } });
  if (!res.ok) throw new Error('Fichier introuvable');
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? fallbackName;
  saveFile(await res.blob(), name);
}

/** Récupère un fichier protégé (audio) et renvoie une URL locale lisible par <audio>. */
export async function apiObjectUrl(path: string): Promise<string> {
  const res = await fetch(BASE + path, { headers: { Authorization: `Bearer ${session?.token}` } });
  if (!res.ok) throw new Error('Fichier introuvable');
  return URL.createObjectURL(await res.blob());
}

export type DashboardStats = {
  days: number;
  kpis: {
    inbound: number;
    answered: number;
    missed: number;
    after_hours: number;
    voicemails: number;
    outbound: number;
    to_callback: number;
    avg_wait: number;
    avg_duration: number;
    avg_callback_min: number;
  };
  byDay: { day: string; answered: number; missed: number }[];
  byHour: { hour: number; answered: number; missed: number }[];
  byAgent: { id: number; name: string; inbound: number; outbound: number; talk_sec: number; avg_sec: number }[];
  byCategory: { category: string; count: number }[];
  top: Record<'groups' | 'companies' | 'contacts', { id: string | number; name: string; detail: string | null; count: number }[]>;
};

export type Company = {
  id: number;
  name: string;
  parent_id: number | null;
  parent_name: string | null;
  phones: string[];
  report_emails: string[];
  notes: string | null;
  priority: boolean;
  parent_priority: boolean;
  contacts_count: number;
  children_count: number;
};

export type ReportsOverview = {
  month: string;
  label: string;
  smtp: boolean;
  reportsAuto: boolean;
  groups: {
    id: number;
    name: string;
    report_emails: string[];
    children_count: number;
    inbound: number;
    answered: number;
    missed: number;
    sent_at: string | null;
  }[];
};

export type Report = {
  group: { id: number; name: string; report_emails: string[] };
  month: string;
  label: string;
  totals: { inbound: number; answered: number; missed: number; voicemails: number; outbound: number; talk_sec: number; avg_wait: number };
  byCompany: { id: number; name: string; inbound: number; answered: number; missed: number; outbound: number; talk_sec: number }[];
  byCategory: { category: string; count: number }[];
  topContacts: { name: string; company: string; count: number }[];
  calls: {
    date: string;
    time: string;
    direction: string;
    result: string;
    company: string;
    contact: string;
    number: string;
    agent: string;
    duration_sec: number | null;
    category: string;
    notes?: string;
  }[];
};

/**
 * « Je m'en occupe » sur un appel manqué. Si un collègue s'en occupe déjà, propose de reprendre le rappel.
 * Renvoie false si l'utilisateur renonce.
 */
export async function claimCallback(callId: number, question: string, confirmLabel: string): Promise<boolean> {
  try {
    await api(`/calls/${callId}/assign`, { body: { assign: true } });
    return true;
  } catch (e) {
    const ok = await confirmDialog({ title: 'Rappel déjà pris en charge', message: `${(e as Error).message}. ${question}`, confirmLabel });
    if (!ok) return false;
    await api(`/calls/${callId}/assign`, { body: { assign: true, force: true } });
    return true;
  }
}

/**
 * Rappeler un client qui a appelé : prend le rappel en charge ("je m'en occupe") pour que les
 * collègues le voient. Si quelqu'un d'autre s'en occupe déjà, demande confirmation.
 * Renvoie false si l'utilisateur renonce.
 */
export async function takeCallback(call: Call, myId: number): Promise<boolean> {
  // Seuls les appels entrants manqués et terminés se prennent en charge (même règle que le serveur)
  if (!canFollowUp(call) || call.callback_at || call.assigned_to === myId) return true;
  // Si la reprise échoue, on rappelle quand même : le client attend
  return claimCallback(call.id, 'Rappeler quand même (et reprendre ce rappel) ?', 'Rappeler quand même').catch(() => true);
}
