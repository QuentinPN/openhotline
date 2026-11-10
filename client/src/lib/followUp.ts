import type { Call } from './api';

/** « Je m'en occupe » / « Rappelé » : réservés aux appels entrants manqués et terminés (règle miroir du serveur). */
export const canFollowUp = (c: Pick<Call, 'status' | 'direction' | 'ended_at'>) =>
  c.status === 'missed' && c.direction === 'inbound' && c.ended_at !== null;
