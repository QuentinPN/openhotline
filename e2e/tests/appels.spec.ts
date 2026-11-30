// Appels entrants de bout en bout : SIPp (ligne OVH simulée) -> Asterisk -> vrais clients web (SIP.js / WebRTC).
import { expect, test, type AgentPage } from '../lib/agents';
import { callsFrom } from '../lib/api';
import { incomingCall, randomCaller, type SippCall } from '../lib/sipp';

/** Durée en ligne avant que l'appelant raccroche, assez longue pour les étapes jouées dans l'interface */
const CALL_MS = 10_000;

test('appel entrant décroché, puis raccroché par l’appelant : l’agent redevient libre, appel dans l’historique', async ({ connectAgents }) => {
  const [alice] = await connectAgents('Alice Repond');
  const caller = randomCaller();
  const call = incomingCall('appel-repondu', { caller, durationMs: CALL_MS });

  await expect(alice.ringing).toBeVisible();
  await alice.answer();
  await call.done;
  await expect(alice.idle).toBeVisible();

  // Décroché par Alice, et resté établi jusqu'au raccroché de l'appelant (pas de coupure côté agent)
  await expect
    .poll(() => callsFrom(caller))
    .toEqual([expect.objectContaining({ status: 'answered', agent_name: 'Alice Repond', duration_sec: expect.any(Number) })]);
  const [row] = await callsFrom(caller);
  expect(row.duration_sec).toBeGreaterThanOrEqual(CALL_MS / 1000 - 1);
});

/**
 * Appel décroché par A puis transféré à B par l'interface : B sonne et décroche.
 * Renvoie l'appel SIPp, dont l'appelant ne raccroche pas de lui-même.
 */
async function answerThenTransfer(alice: AgentPage, bruno: AgentPage, caller: string): Promise<SippCall> {
  const call = incomingCall('appel-repondu', { caller, durationMs: 90_000 });
  // Les deux agents disponibles sonnent ; dès qu'Alice décroche, Bruno ne sonne plus
  await expect(alice.ringing).toBeVisible();
  await expect(bruno.ringing).toBeVisible();
  await alice.answer();
  await expect(bruno.idle).toBeVisible();

  await alice.transferTo(bruno);
  await expect(bruno.ringing).toBeVisible();
  await bruno.answer();
  return call;
}

test('transfert : A décroche et transfère à B, B reprend l’appelant', async ({ connectAgents }) => {
  const [alice, bruno] = await connectAgents('Alice Transfert', 'Bruno Transfert');
  const caller = randomCaller();
  const call = await answerThenTransfer(alice, bruno, caller);
  expect(call.ended).toBe(false);

  // Bruno raccroche : l'appelant reçoit le BYE, preuve qu'il était bien en ligne avec lui
  await bruno.hangup();
  await call.done;
  await expect(bruno.idle).toBeVisible();
  await expect
    .poll(() => callsFrom(caller))
    .toEqual([expect.objectContaining({ status: 'answered', agent_name: 'Alice Transfert', last_agent_name: 'Bruno Transfert' })]);
});

// Écart constaté : après le REFER, Asterisk notifie le succès du transfert (NOTIFY « SIP/2.0 200 OK ») mais
// n'envoie pas de BYE à A, et le client ne raccroche pas de lui-même (client/src/lib/softphone.ts, transfer).
// A reste « En communication » sans correspondant, et son softphone refuse les appels suivants (486) tant qu'il
// n'a pas raccroché à la main.
test.fixme('transfert : A est libéré dès que B a repris l’appel', async ({ connectAgents }) => {
  const [alice, bruno] = await connectAgents('Alice Liberee', 'Bruno Liberee');
  const call = await answerThenTransfer(alice, bruno, randomCaller());
  await expect(alice.idle).toBeVisible();
  await bruno.hangup();
  await call.done;
});

// Écart constaté : le client compose la cible du transfert avec toDialable() (client/src/lib/softphone.ts, transfer),
// qui ne garde que les chiffres. Vers « bruno2 » (identifiant valide : lettres minuscules et chiffres), le REFER part
// vers « 2 » : extension inexistante, transfert refusé, Bruno ne sonne pas (Asterisk : « target does not exist »).
// Avec plusieurs chiffres (ex. « agent2030 »), [from-agents] le prend pour un numéro externe interdit (Hangup 21) :
// l'appelant est raccroché au lieu d'être transféré.
test.fixme('transfert vers un collègue dont l’identifiant contient des chiffres', async ({ connectAgents }) => {
  const [alice, bruno] = await connectAgents('Alice Chiffres', { displayName: 'Bruno Chiffres', username: 'bruno2' });
  const call = await answerThenTransfer(alice, bruno, randomCaller());
  expect(call.ended).toBe(false);
  await bruno.hangup();
  await call.done;
});

test.describe('agent sonné mais injoignable (réseau coupé sans désinscription)', () => {
  // Coupure brutale : le navigateur ne reçoit ni n'envoie plus rien, mais aucun WebSocket n'est fermé proprement.
  // Pour le serveur, l'agent reste « en ligne » jusqu'au heartbeat (30 à 60 s) et Asterisk garde son contact SIP
  // (docs/MACHINES-A-ETATS.md, B12) : il est sonné dans le vide, sans bloquer l'appel.

  test('un collègue joignable sonne aussi et prend l’appel', async ({ connectAgents }) => {
    const [alice, bruno] = await connectAgents('Alice Joignable', 'Bruno Coupe');
    await bruno.context.setOffline(true);
    const caller = randomCaller();
    const call = incomingCall('appel-repondu', { caller, durationMs: CALL_MS });

    await expect(alice.ringing).toBeVisible();
    await alice.answer();
    await call.done;
    await expect(alice.idle).toBeVisible();
    await expect.poll(() => callsFrom(caller)).toEqual([expect.objectContaining({ status: 'answered', agent_name: 'Alice Joignable' })]);
  });

  test('seul agent sonné : l’appel part sur l’annonce après la durée de sonnerie, appel manqué', async ({ connectAgents }) => {
    const [bruno] = await connectAgents('Bruno Seul');
    await bruno.context.setOffline(true);
    const caller = randomCaller();
    // Asterisk décroche lui-même pour l'annonce (« personne n'est disponible ») : le scénario reçoit le 200 OK
    const call = incomingCall('appel-repondu', { caller, durationMs: 3_000 });

    await call.done;
    await expect.poll(() => callsFrom(caller)).toEqual([expect.objectContaining({ status: 'missed', agent_name: null })]);
  });
});

test('appelant qui raccroche pendant la sonnerie : la sonnerie cesse, appel manqué', async ({ connectAgents }) => {
  const [alice] = await connectAgents('Alice Manque');
  const caller = randomCaller();
  const call = incomingCall('appel-abandonne', { caller, durationMs: 5_000 });

  await expect(alice.ringing).toBeVisible();
  await call.done;
  await expect(alice.idle).toBeVisible();
  await expect.poll(() => callsFrom(caller)).toEqual([expect.objectContaining({ status: 'missed', agent_name: null })]);
});
