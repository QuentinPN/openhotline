/** Libellé d'un appelant quand plusieurs contacts peuvent partager le même numéro (B38). */
export function callerLabel(matches: number, name: string | null, sharedCompany: string | null = null): string | null {
  if (matches <= 1) return name;
  return sharedCompany ?? `${matches} contacts possibles`;
}

/** Nom affiché pour un appel des listes (la société commune n'y est pas connue). */
export const callContactLabel = (c: { contact_name: string | null; contact_matches: number }) =>
  callerLabel(c.contact_matches, c.contact_name);

/** Idem à partir de la liste complète des contacts trouvés (société commune -> nom de la société). */
export function lookupLabel(contacts: { name: string; company_name: string | null }[]): string | null {
  const company = contacts[0]?.company_name ?? null;
  const same = !!company && contacts.every((c) => c.company_name === company);
  return callerLabel(contacts.length, contacts[0]?.name ?? null, same ? company : null);
}
