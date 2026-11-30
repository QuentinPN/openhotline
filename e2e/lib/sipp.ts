// Appelants simulés : scénarios SIPp joués dans le conteneur « sipp », qui tient lieu de ligne SIP.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOTLINE_NUMBER, compose } from '../stack';

const SCENARIOS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sipp');

type Scenario = 'appel-repondu' | 'appel-abandonne';
type CallOptions = {
  /** Numéro de l'appelant (unique par test : sert à retrouver l'appel dans l'historique) */
  caller: string;
  /** appel-repondu : durée en ligne avant que l'appelant raccroche ; appel-abandonne : durée de sonnerie avant l'abandon */
  durationMs: number;
  /** Attente maximale du décroché (appel-repondu) ou de la sonnerie (appel-abandonne) */
  ringMaxMs?: number;
};

/** Numéro de mobile aléatoire. */
export const randomCaller = () => `06${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

export type SippCall = {
  /** Résout quand le scénario s'est déroulé jusqu'au bout ; rejette sinon, avec la sortie de SIPp */
  done: Promise<string>;
  /** Scénario terminé : l'appelant n'est plus en ligne */
  readonly ended: boolean;
};

/** Lance un appel entrant ; on pilote les agents pendant qu'il se déroule, puis on attend `done`. */
export function incomingCall(scenario: Scenario, { caller, durationMs, ringMaxMs = 60_000 }: CallOptions): SippCall {
  const xml = readFileSync(path.join(SCENARIOS, `${scenario}.xml`), 'utf8')
    .replaceAll('{{APPELANT}}', caller)
    .replaceAll('{{DUREE_MS}}', String(durationMs))
    .replaceAll('{{SONNERIE_MAX_MS}}', String(ringMaxMs));
  const file = `/tmp/${scenario}-${caller}.xml`;
  const timeoutSec = Math.ceil((ringMaxMs + durationMs) / 1000) + 30;
  // Sans -p, port local libre choisi par le système : plusieurs SIPp peuvent tourner (Asterisk reconnaît la ligne à l'IP seule)
  const sipp = `sipp asterisk:5060 -sf ${file} -m 1 -s ${HOTLINE_NUMBER} -nostdin -timeout ${timeoutSec}s -timeout_error -trace_err -error_file /dev/stderr`;
  const done = compose(['exec', '-T', 'sipp', 'sh', '-c', `cat > ${file} && exec ${sipp}`], xml);
  let ended = false;
  // Aussi le garde-fou d'un test interrompu avant d'attendre `done` : pas de rejet non géré (`await done` lève toujours l'erreur)
  done.catch(() => {}).finally(() => (ended = true));
  return {
    done,
    get ended() {
      return ended;
    },
  };
}

/** Fin de tous les appels (entre deux tests) : Asterisk raccroche ses canaux, puis les SIPp restants sont arrêtés. */
export async function endAllCalls() {
  await compose(['exec', '-T', 'asterisk', 'asterisk', '-rx', 'channel request hangup all']);
  await compose(['exec', '-T', 'sipp', 'sh', '-c', 'pkill sipp || true']);
}
