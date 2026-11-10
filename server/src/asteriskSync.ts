import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AmiClient } from './ami.js';
import { config } from './config.js';
import { pool } from './db.js';
import { moduleLog } from './log.js';

const log = moduleLog('asterisk');

/**
 * Les comptes SIP des agents sont générés à partir de la base :
 * ajouter un agent dans l'appli = il peut se connecter, sans manipuler de clé.
 */
export async function syncAgentsToAsterisk(ami: AmiClient) {
  const { rows } = await pool.query(
    'SELECT username, display_name, sip_password FROM agents WHERE active ORDER BY username',
  );
  const conf = rows
    .map(
      (a) => `
[${a.username}](agent-endpoint)
auth=${a.username}
aors=${a.username}
callerid="${a.display_name.replace(/"/g, '')}" <${a.username}>

[${a.username}](agent-auth)
username=${a.username}
password=${a.sip_password}

[${a.username}](agent-aor)
`,
    )
    .join('');

  await mkdir(config.asteriskGeneratedDir, { recursive: true });
  await writeFile(path.join(config.asteriskGeneratedDir, 'pjsip_agents.conf'), `; Généré par l'API OpenHotline - ne pas modifier\n${conf}`);

  if (ami.connected) {
    const res = await ami.action({ Action: 'Reload', Module: 'res_pjsip.so' });
    if (res.Response !== 'Success') log.error('Rechargement des comptes SIP échoué', { reason: res.Message });
    else log.info(`Comptes SIP des agents rechargés (${rows.length})`);
  }
}
