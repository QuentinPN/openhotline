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
    return 'Micro inaccessible : autorisez le micro pour OpenHotline puis réessayez';
  }
  return 'Appel impossible : problème de connexion au serveur téléphonique';
}
