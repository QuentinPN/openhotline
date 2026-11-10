import { confirmDialog } from './dialogs';

// Description des modifications en cours non enregistrées (une seule page de saisie à la fois)
let pending: string | null = null;

/** À appeler par une page de saisie : texte à afficher si l'on quitte, ou null quand tout est enregistré. */
export const setUnsaved = (what: string | null) => {
  pending = what;
};

/** Avant de changer de page : true si rien n'est en attente ou si l'utilisateur accepte de perdre ses modifications. */
export async function confirmLeave(): Promise<boolean> {
  if (!pending) return true;
  const ok = await confirmDialog({ title: 'Quitter sans enregistrer ?', message: pending, confirmLabel: 'Quitter sans enregistrer', danger: true });
  if (ok) pending = null;
  return ok;
}
