import { rm } from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { pool } from './db.js';
import { getSettings } from './settings.js';

/**
 * Durée de conservation (RGPD) : efface les messages vocaux, puis les appels et leurs notes,
 * au-delà des durées réglées dans Réglages (0 = conservation illimitée). Tourne une fois par jour.
 */
export async function purgeOldData(log: { info: (m: string) => void; error: (m: string) => void }) {
  const s = await getSettings();
  if (!s.retentionEnabled) return;
  /** Efface les fichiers ; ne renvoie que les linkedid dont le fichier a bien disparu (les autres seront retentés). */
  const removeFiles = async (linkedids: string[]) => {
    const done: string[] = [];
    for (const linkedid of linkedids) {
      try {
        await rm(path.join(config.voicemailDir, `${linkedid}.wav`), { force: true });
        done.push(linkedid);
      } catch (e) {
        log.error(`Conservation : message vocal ${linkedid} non effacé (${(e as Error).message})`);
      }
    }
    return done;
  };

  // Fichier d'abord, base ensuite : un échec d'effacement laisse la ligne en place pour le prochain passage
  if (s.retentionVoicemailMonths > 0) {
    const { rows } = await pool.query(
      `SELECT linkedid FROM calls WHERE voicemail_sec IS NOT NULL AND started_at < now() - make_interval(months => $1)`,
      [s.retentionVoicemailMonths],
    );
    const done = await removeFiles(rows.map((r) => r.linkedid));
    if (done.length) await pool.query('UPDATE calls SET voicemail_sec = NULL WHERE linkedid = ANY($1::text[])', [done]);
    if (done.length) log.info(`Conservation : ${done.length} message(s) vocal(aux) effacé(s)`);
  }

  if (s.retentionCallsMonths > 0) {
    const { rows } = await pool.query(
      `SELECT linkedid FROM calls WHERE started_at < now() - make_interval(months => $1)`,
      [s.retentionCallsMonths],
    );
    const done = await removeFiles(rows.map((r) => r.linkedid));
    if (done.length) await pool.query('DELETE FROM calls WHERE linkedid = ANY($1::text[])', [done]);
    if (done.length) log.info(`Conservation : ${done.length} appel(s) de plus de ${s.retentionCallsMonths} mois effacé(s)`);
  }
}
