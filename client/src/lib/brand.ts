/** Nom de l'application affiché dans l'interface. Seul endroit où il est écrit côté client
 *  (hors fichiers statiques : index.html et manifest.webmanifest). */
export const APP_NAME = 'OpenHotline';

/** En-tête SIP posé par Asterisk sur l'appel à prendre (asterisk/config/extensions.conf : garder le même nom). */
export const CLAIM_HEADER = 'X-OpenHotline-Claim';

/** Livrables servis sur /telechargements/. Noms techniques et fixes, indépendants de APP_NAME ;
 *  ce sont ceux que produit scripts/build-livrables.sh. */
export const DOWNLOADS = {
  windows: '/telechargements/OpenHotline-Setup.exe',
  android: '/telechargements/OpenHotline.apk',
};
