import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const g = globalThis as any;
let reloads = 0;
let logouts = 0;
beforeEach(() => {
  reloads = 0;
  logouts = 0;
  g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  g.location = { reload: () => reloads++, href: 'http://localhost/' };
  g.window = { OpenHotlineAndroid: { onLogout: () => logouts++ }, addEventListener() {}, setTimeout() { return 0; }, clearTimeout() {} };
});

test('401 hors appel : une seule déconnexion même avec plusieurs requêtes, et onLogout natif', async () => {
  const { expireSession, setCallActive } = await import('./api');
  setCallActive(false);
  expireSession();
  expireSession();
  assert.equal(reloads, 1);
  assert.equal(logouts, 1);
});

test('401 pendant un appel : différé jusqu\'à la fin de l\'appel', async () => {
  const { expireSession, setCallActive } = await import('./api');
  setCallActive(true);
  expireSession();
  expireSession();
  assert.equal(reloads, 0);
  setCallActive(false);
  assert.equal(reloads, 1);
});
