/** Règle commune des mots de passe (création, changement, réactivation, compte admin en production). */
export const PASSWORD_ERROR = 'Mot de passe de 8 caractères minimum';
export const validPassword = (v: unknown) => String(v ?? '').length >= 8;
