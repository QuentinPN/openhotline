import { apiBase } from './apiBase';

/** Nom par défaut de l'application (hors fichier statique index.html). Le nom affiché est celui choisi dans
 *  Réglages > Apparence : appName() / useBranding() de lib/branding.ts. */
export const APP_NAME = 'OpenHotline';

/** En-tête SIP posé par Asterisk sur l'appel à prendre (asterisk/config/extensions.conf : garder le même nom). */
export const CLAIM_HEADER = 'X-OpenHotline-Claim';

/** Applis à installer, servies par l'API (server/src/routes/downloads.ts) : livrables du serveur s'il en a,
 *  sinon redirection vers la dernière release publiée. */
export const DOWNLOADS = {
  windows: `${apiBase}/telechargements/windows`,
  android: `${apiBase}/telechargements/android`,
};
