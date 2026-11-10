/**
 * Suivi d'un appel (« Je m'en occupe », « Rappelé ») : réservé aux appels entrants manqués et terminés
 * (messagerie vocale incluse). Condition SQL unique, appliquée dans le WHERE des UPDATE (atomique).
 */
export const FOLLOW_UP_SQL = `status = 'missed' AND ended_at IS NOT NULL AND direction = 'inbound'`;

export const FOLLOW_UP_ERROR = 'Seuls les appels entrants manqués et terminés peuvent être pris en charge ou marqués comme rappelés';
