import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, describe, it } from 'node:test';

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
  if (sql.includes('FROM agents')) return { rows: [{ id: 7 }] };
  if (sql.includes(`status = 'answered', answered_at = now()`)) {
    await sleep(delays.answer);
    Object.assign(row, { status: 'answered', answered_at: new Date(), agent_id: params[1] });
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

const newchannel = { Event: 'Newchannel', Uniqueid: 'L1', Linkedid: 'L1', Channel: 'PJSIP/ovh-0000001a', ChannelStateDesc: 'Ring', CallerIDNum: '0102030405' };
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
});
