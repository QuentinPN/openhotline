/** Textes nettoyés d'une liste : espaces retirés, vides et doublons ignorés. */
export const uniqueTrimmed = (raws: unknown[]): string[] => [...new Set(raws.map((e) => String(e).trim()).filter(Boolean))];

/** Nettoie une liste d'adresses (voir uniqueTrimmed) ; lève une erreur si l'une est invalide. */
export function cleanEmails(raws: unknown[]): string[] {
  const emails = uniqueTrimmed(raws);
  const bad = emails.find((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  if (bad) throw new Error(`Adresse e-mail invalide : ${bad}`);
  return emails;
}
