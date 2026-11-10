/** Délai d'attente (ms) avant la tentative n° `attempt` (0 = première) : double à chaque échec, plafonné. */
export const backoffDelay = (attempt: number, base = 1000, cap = 30000) => Math.min(cap, base * 2 ** attempt);

/** Compteur de tentatives : next() donne le délai suivant, reset() repart de zéro après un succès. */
export function createBackoff(base = 1000, cap = 30000) {
  let attempt = 0;
  return {
    next: () => backoffDelay(attempt++, base, cap),
    reset: () => {
      attempt = 0;
    },
  };
}
