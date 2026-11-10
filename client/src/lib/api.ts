const BASE = import.meta.env.VITE_API_URL ?? 'http://localhost:3000';
const STORAGE_KEY = 'openhotline.session';

export type Me = { id: number; username: string; display_name: string; is_admin: boolean };
export type SipConfig = { wsUrl: string; domain: string; username: string; password: string };
export type AuthSession = { token: string; agent: Me; sip: SipConfig };

export type Agent = Me & { online: boolean; status: Presence };
export type Presence = 'available' | 'pause';

export type Call = {
  id: number;
  direction: 'inbound' | 'outbound';
  number: string | null;
  agent_id: number | null;
  agent_name: string | null;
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
  notes_count: number;
  after_hours: boolean;
  voicemail_sec: number | null;
};
export type Note = { id: number; body: string; agent_name: string | null; created_at: string };
export type CallDetail = Call & { notes: Note[] };

export type Contact = {
  id: number;
  name: string;
  company: string | null;
  phones: string[];
  email: string | null;
  notes: string | null;
};
export type Lookup = {
  number: string;
  contact: Contact | null;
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
export type GreetingKind = 'closed' | 'unavailable';
export type HotlineSettings = {
  mode: 'auto' | 'open' | 'closed';
  timezone: string;
  week: Record<Weekday, Range[]>;
  closedDates: string[];
  ringSeconds: number;
  voicemail: boolean;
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
export const apiBase = BASE;

export function setSession(s: AuthSession | null) {
  session = s;
  try {
    if (s) localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* stockage indisponible : la session reste en mémoire */
  }
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(BASE + path, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: {
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(session ? { Authorization: `Bearer ${session.token}` } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401 && session) {
    setSession(null);
    location.reload();
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `Erreur ${res.status}`);
  return data as T;
}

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

/** Récupère un fichier protégé (audio) et renvoie une URL locale lisible par <audio>. */
export async function apiObjectUrl(path: string): Promise<string> {
  const res = await fetch(BASE + path, { headers: { Authorization: `Bearer ${session?.token}` } });
  if (!res.ok) throw new Error('Fichier introuvable');
  return URL.createObjectURL(await res.blob());
}
