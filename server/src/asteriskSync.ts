import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AmiClient } from './ami.js';
import { APP_NAME } from './brand.js';
import { config } from './config.js';
import { pool } from './db.js';
import { moduleLog } from './log.js';

const log = moduleLog('asterisk');

/** Retire guillemets, antislash, « ; » (commentaire) et caractères de contrôle : pas d'injection de lignes dans la config. */
const confSafe = (v: string) => v.replace(/["\\;\x00-\x1f\x7f]/g, '');

let current: Promise<void> | null = null;
let next: Promise<void> | null = null;

/**
 * Les comptes SIP des agents sont générés à partir de la base :
 * ajouter un agent dans l'appli = il peut se connecter, sans manipuler de clé.
 * Sérialisé : une synchro à la fois ; les demandes pendant une synchro se regroupent en une seule relance
 * (lue après leur changement), pour qu'un instantané périmé n'écrase jamais un plus récent.
 */
export function syncAgentsToAsterisk(ami: AmiClient): Promise<void> {
  if (!current) {
    current = doSync(ami).finally(() => {
      current = null;
    });
    return current;
  }
  next ??= current
    .catch(() => {})
    .then(() => {
      next = null;
      return syncAgentsToAsterisk(ami);
    });
  return next;
}

async function doSync(ami: AmiClient) {
  const { rows } = await pool.query(
    'SELECT username, display_name, sip_password FROM agents WHERE active ORDER BY username',
  );
  const conf = rows
    .map(
      (a) => `
[${a.username}](agent-endpoint)
auth=${a.username}
aors=${a.username}
callerid="${confSafe(a.display_name)}" <${a.username}>

[${a.username}](agent-auth)
username=${a.username}
password=${a.sip_password}

[${a.username}](agent-aor)
`,
    )
    .join('');

  await mkdir(config.asteriskGeneratedDir, { recursive: true });
  // Écriture atomique (tmp + rename) : Asterisk ne lit jamais un fichier tronqué
  const file = path.join(config.asteriskGeneratedDir, 'pjsip_agents.conf');
  await writeFile(`${file}.tmp`, `; Généré par l'API ${APP_NAME} - ne pas modifier\n${conf}`);
  await rename(`${file}.tmp`, file);

  if (ami.connected) {
    const res = await ami.action({ Action: 'Reload', Module: 'res_pjsip.so' });
    if (res.Response !== 'Success') {
      log.error('Rechargement des comptes SIP échoué', { reason: res.Message });
      throw new Error(`Rechargement des comptes SIP échoué : ${res.Message}`);
    }
    log.info(`Comptes SIP des agents rechargés (${rows.length})`);
  }
}
