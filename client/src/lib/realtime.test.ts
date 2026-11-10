import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// Faux WebSocket et faux window : suffisant pour tester la logique de reconnexion
class FakeWS {
  static all: FakeWS[] = [];
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(public url: string) {
    FakeWS.all.push(this);
  }
  close() {}
}
const timers: { fn: () => void; ms: number; id: number }[] = [];
let nextId = 1;
// Reconnexions planifiées (le minuteur d'envoi du logger est ignoré)
const retries = () => timers.filter((t) => !String(t.fn).includes('flush')).map((t) => t.ms);
const g = globalThis as any;

beforeEach(() => {
  FakeWS.all = [];
  timers.length = 0;
  g.WebSocket = FakeWS;
  g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  g.location = { reload() {}, href: 'http://localhost/' };
  g.window = {
    addEventListener() {},
    removeEventListener() {},
    setTimeout: (fn: () => void, ms: number) => (timers.push({ fn, ms, id: nextId }), nextId++),
    clearTimeout: (id: number) => {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
  };
});
afterEach(() => {
  delete g.WebSocket;
  delete g.window;
});

test('fermeture ordinaire : reconnexion planifiée avec délai croissant', async () => {
  const { connectRealtime } = await import('./realtime');
  timers.length = 0; // timers éventuels du logger à l'import
  connectRealtime('t', () => {}, () => {}, () => {});
  FakeWS.all[0].onclose?.({ code: 1006 });
  assert.deepEqual(retries(), [1000]);
  timers.splice(timers.findIndex((t) => t.ms === 1000 && !String(t.fn).includes('flush')), 1)[0].fn();
  FakeWS.all[1].onclose?.({ code: 1006 });
  assert.deepEqual(retries(), [2000]);
});

test('code 4001 : aucune reconnexion', async () => {
  const { connectRealtime } = await import('./realtime');
  timers.length = 0; // timers éventuels du logger à l'import
  connectRealtime('t', () => {}, () => {}, () => {});
  FakeWS.all[0].onclose?.({ code: 4001 });
  assert.deepEqual(retries(), []);
});

test('ouverture : le délai repart de zéro et le hook de (re)connexion est appelé', async () => {
  const { connectRealtime } = await import('./realtime');
  timers.length = 0; // timers éventuels du logger à l'import
  let connects = 0;
  connectRealtime('t', () => {}, () => {}, () => connects++);
  FakeWS.all[0].onclose?.({ code: 1006 });
  timers.splice(timers.findIndex((t) => t.ms === 1000 && !String(t.fn).includes('flush')), 1)[0].fn();
  FakeWS.all[1].onopen?.();
  assert.equal(connects, 1);
  FakeWS.all[1].onclose?.({ code: 1006 });
  assert.deepEqual(retries(), [1000]);
});
