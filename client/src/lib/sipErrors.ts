const MEDIA_ERRORS = ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'SecurityError', 'AbortError'];

/** Message d'erreur affiché à l'agent : micro refusé/absent, ou problème réseau/SIP (ne pas tout présenter comme un souci de micro). */
export function callErrorMessage(e: unknown): string {
  const text = `${(e as { name?: string })?.name ?? ''} ${(e as { message?: string })?.message ?? e}`;
  if (MEDIA_ERRORS.some((n) => text.includes(n)) || /getUserMedia|permission denied/i.test(text)) {
    return 'Micro inaccessible : autorisez le micro pour OpenHotline puis réessayez';
  }
  return 'Appel impossible : problème de connexion au serveur téléphonique';
}
