/** Identifiant SQL valide dans une URL (entier positif, tient dans un int Postgres) ou null. */
export const parseId = (v: string | undefined) => (v !== undefined && /^\d{1,9}$/.test(v) ? Number(v) : null);
