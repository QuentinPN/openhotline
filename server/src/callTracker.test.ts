import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, describe, it, mock } from 'node:test';

// LOG_DIR doit être défini avant l'import des modules (le journal crée ses fichiers à l'import)
process.env.LOG_DIR = mkdtempSync(path.join(os.tmpdir(), 'openhotline-test-'));

const { pool } = await import('./db.js');
const { realtime } = await import('./realtime.js');
const { CallTracker } = await import('./callTracker.js');

type Row = Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Mini base en mémoire : une seule ligne `calls`, requêtes reconnues par sous-chaîne
let row: Row;
let delays: { insert: number; answer: number };
const fakeQuery: any = async (sql: string, params: any[] = []) => {
  if (sql.includes('INSERT INTO calls')) {
    await sleep(delays.insert);
    row = { id: 1, linkedid: params[0], direction: params[1], status: 'ringing', answered_at: null, ended_at: null, duration_sec: null };
    return { rows: [{ id: 1 }] };
  }
  if (sql.includes('WHERE c.id = $1')) return { rows: [{ ...row }] };
  if (sql.includes('FROM agents')) return { rows: [{ id: params[0] === 'bob' ? 8 : 7 }] };
  if (sql.includes('SET last_agent_id')) {
    row.last_agent_id = params[1];
    return { rows: [] };
  }
  if (sql.includes(`status = 'answered', answered_at = now()`)) {
    await sleep(delays.answer);
    Object.assign(row, { status: 'answered', answered_at: new Date(), agent_id: params[1], last_agent_id: params[1] });
    return { rows: [] };
  }
  if (sql.includes('SET ended_at = now()')) {
    // Statut calculé par la fin d'appel elle-même : faux si elle passe avant le décroché
    const answered = row.answered_at !== null;
    const status = answered ? 'answered' : 'missed';
    Object.assign(row, { ended_at: new Date(), status, end_status: status });
    return { rows: [] };
  }
  return { rows: [] }; // settings, etc.
};

const newchannel = { Event: 'Newchannel', Uniqueid: 'L1', Linkedid: 'L1', Channel: 'PJSIP/trunk-0000001a', ChannelStateDesc: 'Ring', CallerIDNum: '0102030405' };
const dialEnd = { Event: 'DialEnd', Linkedid: 'L1', DestChannel: 'PJSIP/alice-0000001b', DialStatus: 'ANSWER' };
const hangup = { Event: 'Hangup', Uniqueid: 'L1', Linkedid: 'L1' };

describe('CallTracker', () => {
  let ami: EventEmitter & { action: (f: Record<string, string>) => Promise<Record<string, string>> };
  let tracker: InstanceType<typeof CallTracker>;
  let actionResult: Record<string, string>;

  before(() => {
    (pool as any).query = fakeQuery;
    (realtime as any).broadcast = () => {};
    (realtime as any).setWrapUp = () => {};
  });

  beforeEach(() => {
    delays = { insert: 0, answer: 0 };
    row = {};
    actionResult = { Response: 'Success' };
    ami = Object.assign(new EventEmitter(), { action: async () => actionResult });
    tracker = new CallTracker(ami as any);
    tracker.start();
  });

  it('DialEnd puis Hangup rapprochés : l’appel reste décroché et terminé', async () => {
    delays.answer = 20;
    ami.emit('event', newchannel);
    await tracker.idle();
    ami.emit('event', dialEnd);
    ami.emit('event', hangup);
    await tracker.idle();
    assert.equal(row.status, 'answered');
    assert.equal(row.end_status, 'answered', 'la fin d’appel doit voir le décroché (durée calculée)');
    assert.ok(row.answered_at);
    assert.ok(row.ended_at);
    assert.deepEqual(tracker.liveCallIds(), []);
  });

  it('Hangup pendant la création : l’appel ne reste pas en cours', async () => {
    delays.insert = 20;
    ami.emit('event', newchannel);
    ami.emit('event', hangup);
    await tracker.idle();
    assert.deepEqual(tracker.liveCallIds(), []);
    assert.ok(row.ended_at);
  });

  it('finalize échoué : retenté au tick suivant, sans reconcile (un appel transféré en cours n’est pas terminé)', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    const ok = (pool as any).query;
    try {
      const t = new CallTracker(ami as any);
      t.start();
      ami.emit('event', newchannel);
      ami.emit('event', dialEnd);
      await t.idle();
      (pool as any).query = async (sql: string, p: any[]) => {
        if (sql.includes('SET ended_at = now()')) throw new Error('db down');
        return ok(sql, p);
      };
      ami.emit('event', hangup);
      await t.idle();
      assert.deepEqual(t.liveCallIds(), [1]);
      mock.timers.tick(5 * 60_000);
      await t.idle();
      assert.deepEqual(t.liveCallIds(), [1], 'base toujours en panne : l’appel reste suivi');
      (pool as any).query = ok;
      actionResult = { Response: 'Error', Message: 'No such channel' };
      mock.timers.tick(5 * 60_000);
      await t.idle();
      assert.deepEqual(t.liveCallIds(), []);
      assert.ok(!t.busyAgents().has(7));
      assert.ok(row.ended_at);
      t.stop();
    } finally {
      (pool as any).query = ok;
      mock.timers.reset();
    }
  });

  it('retryFinalize : l’échec d’un appel n’interrompt pas les suivants', async () => {
    const t = new CallTracker(ami as any) as any;
    t.live.set('A', { id: 1 });
    t.live.set('B', { id: 2 });
    t.finalizeFailed.add('A');
    t.finalizeFailed.add('B');
    const vus: string[] = [];
    t.finalize = async (id: string) => {
      vus.push(id);
      if (id === 'A') throw new Error('db down');
    };
    await t.retryFinalize();
    assert.deepEqual(vus, ['A', 'B']);
  });

  it('timer périodique : un appel en cours jamais finalisé en échec n’est pas terminé', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    try {
      const t = new CallTracker(ami as any);
      t.start();
      ami.emit('event', newchannel);
      await t.idle();
      actionResult = { Response: 'Error', Message: 'No such channel' };
      (ami as any).connected = true;
      mock.timers.tick(5 * 60_000);
      await t.idle();
      assert.deepEqual(t.liveCallIds(), [1]);
      t.stop();
    } finally {
      mock.timers.reset();
    }
  });

  it('reconnexion AMI : un canal disparu est terminé, une erreur de transport est ignorée', async () => {
    ami.emit('event', newchannel);
    ami.emit('event', dialEnd);
    await tracker.idle();
    assert.ok(tracker.busyAgents().has(7));

    actionResult = { Response: 'Error', Message: 'disconnected' };
    ami.emit('connected');
    await tracker.idle();
    assert.deepEqual(tracker.liveCallIds(), [1]);

    actionResult = { Response: 'Error', Message: 'No such channel' };
    ami.emit('connected');
    await tracker.idle();
    assert.deepEqual(tracker.liveCallIds(), []);
    assert.ok(!tracker.busyAgents().has(7));
    assert.ok(row.ended_at);
  });

  it('B20 : échec de l’UPDATE du décroché : la mémoire ne dit pas « décroché »', async () => {
    ami.emit('event', newchannel);
    await tracker.idle();
    const ok = (pool as any).query;
    (pool as any).query = async (sql: string, p: any[]) => {
      if (sql.includes(`status = 'answered', answered_at = now()`)) throw new Error('db down');
      return ok(sql, p);
    };
    ami.emit('event', dialEnd);
    await tracker.idle();
    (pool as any).query = ok;
    assert.ok(!tracker.busyAgents().has(7));
  });

  it('B20 : échec de l’UPDATE de fin : l’appel reste suivi', async () => {
    ami.emit('event', newchannel);
    ami.emit('event', dialEnd);
    await tracker.idle();
    const ok = (pool as any).query;
    (pool as any).query = async (sql: string, p: any[]) => {
      if (sql.includes('SET ended_at = now()')) throw new Error('db down');
      return ok(sql, p);
    };
    ami.emit('event', hangup);
    await tracker.idle();
    (pool as any).query = ok;
    assert.deepEqual(tracker.liveCallIds(), [1]);
  });

  it('B19 : agent occupé pendant la clôture, puis après appel ; appel sortant = occupé', async () => {
    const wraps: number[] = [];
    (realtime as any).setWrapUp = (id: number) => wraps.push(id);
    ami.emit('event', newchannel);
    ami.emit('event', dialEnd);
    await tracker.idle();
    let busyDuringUpdate: boolean | undefined;
    const ok = (pool as any).query;
    (pool as any).query = async (sql: string, p: any[]) => {
      if (sql.includes('SET ended_at = now()')) busyDuringUpdate = tracker.busyAgents().has(7);
      return ok(sql, p);
    };
    ami.emit('event', hangup);
    await tracker.idle();
    (pool as any).query = ok;
    (realtime as any).setWrapUp = () => {};
    assert.equal(busyDuringUpdate, true);
    assert.deepEqual(wraps, [7]);

    ami.emit('event', { Event: 'DialBegin', Linkedid: 'L2', Channel: 'PJSIP/alice-0000002a', DialString: '0102030405@trunk' });
    await tracker.idle();
    assert.ok(tracker.busyAgents().has(7), 'appel sortant non décroché : agent occupé');
  });

  it('B18 : deux « Décrocher » simultanés : un seul Redirect', async () => {
    ami.emit('event', newchannel);
    await tracker.idle();
    let redirects = 0;
    (ami as any).action = async () => {
      redirects++;
      await sleep(10);
      return { Response: 'Success' };
    };
    const [a, b] = await Promise.all([tracker.claim('L1', 'alice'), tracker.claim('L1', 'bob')]);
    assert.deepEqual([a, b], ['ok', 'taken']);
    assert.equal(redirects, 1);
  });

  it('B35 : yielding est purgé à la fin de l’appel', async () => {
    ami.emit('event', newchannel);
    await tracker.idle();
    tracker.yielding.add('L1');
    ami.emit('event', hangup);
    await tracker.idle();
    assert.equal(tracker.yielding.has('L1'), false);
  });

  it('B10 : redémarrage : appel retrouvé dans Asterisk réintégré, appel disparu clos', async () => {
    const ok = (pool as any).query;
    const closed: number[] = [];
    (pool as any).query = async (sql: string, p: any[]) => {
      if (sql.includes('AND ended_at IS NULL')) return { rows: [{ id: 5, direction: 'inbound', agent_id: 7, answered_at: new Date() }] };
      if (sql.includes('WHERE ended_at IS NULL')) return { rows: [{ id: 5, linkedid: 'L1' }, { id: 6, linkedid: 'L9' }] };
      if (sql.includes('SET ended_at = now()')) {
        closed.push(p[0]);
        return { rows: [] };
      }
      return ok(sql, p);
    };
    ami.emit('connected');
    ami.emit('event', { Event: 'CoreShowChannel', Uniqueid: 'L1', Linkedid: 'L1', Channel: 'PJSIP/trunk-0000001a' });
    ami.emit('event', { Event: 'CoreShowChannelsComplete' });
    await tracker.idle();
    (pool as any).query = ok;
    assert.deepEqual(closed, [6]);
    assert.deepEqual(tracker.liveCallIds(), [5]);
    assert.ok(tracker.busyAgents().has(7));
  });

  it('B37 : sans transfert, last_agent reste l’agent qui a décroché', async () => {
    ami.emit('event', newchannel);
    ami.emit('event', dialEnd);
    await tracker.idle();
    assert.equal(row.agent_id, 7);
    assert.equal(row.last_agent_id, 7);
  });

  it('B37 : transfert (aveugle, accompagné, DialEnd) : le détenteur change, agent_id reste', async () => {
    for (const ev of [
      { Event: 'BlindTransfer', Result: 'Success', TransfereeLinkedid: 'L1', Extension: 'bob' },
      { Event: 'AttendedTransfer', Result: 'Success', TransfereeLinkedid: 'L1', TransferTargetChannel: 'PJSIP/bob-0000001c' },
      { Event: 'DialEnd', Linkedid: 'L1', DestChannel: 'PJSIP/bob-0000001c', DialStatus: 'ANSWER' },
    ]) {
      ami.emit('event', newchannel);
      ami.emit('event', dialEnd);
      ami.emit('event', ev);
      await tracker.idle();
      assert.equal(row.agent_id, 7, ev.Event);
      assert.equal(row.last_agent_id, 8, ev.Event);
      assert.ok(tracker.busyAgents().has(8));
      assert.ok(!tracker.busyAgents().has(7));
      ami.emit('event', hangup);
      await tracker.idle();
    }
  });

  it('B37 : le temps après appel s’applique au détenteur final', async () => {
    const wraps: number[] = [];
    (realtime as any).setWrapUp = (id: number) => wraps.push(id);
    ami.emit('event', newchannel);
    ami.emit('event', dialEnd);
    ami.emit('event', { Event: 'BlindTransfer', Result: 'Success', TransfereeLinkedid: 'L1', Extension: 'bob' });
    ami.emit('event', hangup);
    await tracker.idle();
    (realtime as any).setWrapUp = () => {};
    assert.deepEqual(wraps, [8]);
  });
});
