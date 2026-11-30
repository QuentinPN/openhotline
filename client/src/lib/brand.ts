/** Nom par défaut de l'application (hors fichier statique index.html). Le nom affiché est celui choisi dans
 *  Réglages > Apparence : appName() / useBranding() de lib/branding.ts. */
export const APP_NAME = 'OpenHotline';

/** En-tête SIP posé par Asterisk sur l'appel à prendre (asterisk/config/extensions.conf : garder le même nom). */
export const CLAIM_HEADER = 'X-OpenHotline-Claim';

/** Livrables servis sur /telechargements/. Noms techniques et fixes, indépendants de APP_NAME ;
 *  ce sont ceux que produit scripts/build-livrables.sh. */
export const DOWNLOADS = {
  windows: '/telechargements/OpenHotline-Setup.exe',
  android: '/telechargements/OpenHotline.apk',
};
