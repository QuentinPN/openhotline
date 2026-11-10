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
  const removeFile = async (linkedid: string) => {
    try {
      await rm(path.join(config.voicemailDir, `${linkedid}.wav`), { force: true });
    } catch (e) {
      log.error(`Conservation : message vocal ${linkedid} non effacé (${(e as Error).message})`);
    }
  };

  if (s.retentionVoicemailMonths > 0) {
    const { rows } = await pool.query(
      `UPDATE calls SET voicemail_sec = NULL
       WHERE voicemail_sec IS NOT NULL AND started_at < now() - make_interval(months => $1)
       RETURNING linkedid`,
      [s.retentionVoicemailMonths],
    );
    for (const r of rows) await removeFile(r.linkedid);
    if (rows.length) log.info(`Conservation : ${rows.length} message(s) vocal(aux) effacé(s)`);
  }

  if (s.retentionCallsMonths > 0) {
    const { rows } = await pool.query(
      `DELETE FROM calls WHERE started_at < now() - make_interval(months => $1) RETURNING linkedid`,
      [s.retentionCallsMonths],
    );
    for (const r of rows) await removeFile(r.linkedid);
    if (rows.length) log.info(`Conservation : ${rows.length} appel(s) de plus de ${s.retentionCallsMonths} mois effacé(s)`);
  }
}
