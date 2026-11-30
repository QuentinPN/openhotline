import { appName } from './branding';

const MEDIA_ERRORS = ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'SecurityError', 'AbortError'];

/** Messages lisibles par code de réponse SIP d'un appel sortant refusé (un seul mapping). */
const SIP_STATUS_MESSAGES: Record<number, string> = {
  403: 'Numéro non autorisé',
  486: 'Occupé',
  600: 'Occupé',
  404: 'Numéro inexistant',
  484: 'Numéro inexistant',
  480: 'Pas de réponse',
  408: 'Pas de réponse',
  603: 'Appel refusé',
};

export const sipStatusMessage = (code: number): string => SIP_STATUS_MESSAGES[code] ?? `Appel impossible (${code})`;

/** Message d'erreur affiché à l'agent : micro refusé/absent, ou problème réseau/SIP (ne pas tout présenter comme un souci de micro). */
export function callErrorMessage(e: unknown): string {
  const text = `${(e as { name?: string })?.name ?? ''} ${(e as { message?: string })?.message ?? e}`;
  if (MEDIA_ERRORS.some((n) => text.includes(n)) || /getUserMedia|permission denied/i.test(text)) {
    return `Micro inaccessible : autorisez le micro pour ${appName()} puis réessayez`;
  }
  return 'Appel impossible : problème de connexion au serveur téléphonique';
}

/**
 * Issue d'un transfert d'après le corps « message/sipfrag » des NOTIFY qui suivent le REFER (RFC 3515) :
 * « SIP/2.0 100 Trying » = en cours, 2xx = le correspondant a repris l'appel, 3xx et plus = échec.
 */
export function transferOutcome(sipfrag: string): 'pending' | 'done' | 'failed' {
  const code = Number(/^SIP\/2\.0\s+(\d{3})/.exec(sipfrag.trim())?.[1]);
  if (code >= 200 && code < 300) return 'done';
  return code >= 300 ? 'failed' : 'pending';
}
