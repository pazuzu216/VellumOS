'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startupBudget, boundedMapRead, configure, countBackgroundPixels } = require('./vellumos-candidate-vtt.cjs');
const { installNetworkFaultRoute, interruptTestNetwork } = require('./vellumos-candidate-vtt.cjs');
const { assertSessionIdentity } = require('./vellumos-candidate-vtt.cjs');

test('identity proof requires canonical login and the separately configured display name', () => {
  const valid = { loggedIn: true, username: 'alice', loginUsername: 'alice', displayName: 'VTT alice' };
  assertSessionIdentity(valid, 'alice');
  assert.throws(() => assertSessionIdentity({ ...valid, loginUsername: 'someone-else' }, 'alice'));
  assert.throws(() => assertSessionIdentity({ ...valid, username: 'VTT alice' }, 'alice'));
  assert.throws(() => assertSessionIdentity({ ...valid, displayName: 'alice' }, 'alice'));
  assert.throws(() => assertSessionIdentity({ ...valid, loggedIn: false }, 'alice'));
});

test('network fault uses real upstream WebSockets and actually closes both ends', async () => {
  let handler; let upstreamConnections = 0; let clientCloses = 0; let serverCloses = 0; let offline = false;
  const client = { context: {
    routeWebSocket: async (_, fn) => { handler = fn; }, setOffline: async value => { offline = value; },
  } };
  await installNetworkFaultRoute(client);
  const route = { connectToServer: () => { upstreamConnections++; return { close: async () => { serverCloses++; } }; },
    close: async () => { clientCloses++; } };
  handler(route); assert.equal(upstreamConnections, 1);
  const fault = await interruptTestNetwork(client);
  assert.equal(fault.serverConnections, 1); assert.equal(clientCloses, 1); assert.equal(serverCloses, 1); assert.equal(offline, true);
  handler(route); assert.equal(upstreamConnections, 1); assert.equal(clientCloses, 2);
});

test('native interruption closes only open sockets and rejects an empty cut', async () => {
  let offline = false;
  const socket = { readyState: 1, close() { assert.ok(offline); this.readyState = 3; } };
  const closed = { readyState: 3, close() { assert.fail('already closed'); } };
  const client = {
    context: { setOffline: async value => { offline = value; } },
    page: { evaluate: async fn => require('node:vm').runInNewContext('(' + fn + ')()', {
      window: { testSockets: new Set([socket, closed]) }, WebSocket: { OPEN: 1 }
    }) }
  };
  assert.equal((await interruptTestNetwork(client)).serverConnections, 1);
  assert.equal(socket.readyState, 3);
  await assert.rejects(interruptTestNetwork(client), /must target a real server connection/);
});

test('network fault cannot pass without an actual upstream connection', async () => {
  const client = { testSocketLinks: [], context: {} };
  await assert.rejects(interruptTestNetwork(client), /must target a real server connection/);
});

for (const [label, pixel, expectedCount] of [
  ['correct background', [52, 151, 133, 255], 9],
  ['blank canvas', [0, 0, 0, 0], 0],
  ['incorrect or old background', [200, 100, 100, 255], 0],
]) test('canvas proof distinguishes ' + label, () => {
  const canvas = { width: 800, height: 560,
    getContext: () => ({ getImageData: () => ({ data: pixel }) }) };
  const body = { ownerDocument: { querySelector: selector => {
    assert.equal(selector, '#boardCanvas'); return canvas;
  } } };
  assert.equal(countBackgroundPixels(body, [52, 151, 133]), expectedCount);
});

test('room shell, app launch and Maps readiness share one 90-second startup budget', () => {
  const start = 1000;
  assert.equal(startupBudget(start, start), 90000);
  assert.equal(startupBudget(start, start + 40000), 50000);
  assert.equal(startupBudget(start, start + 89999), 1);
  assert.throws(() => startupBudget(start, start + 90000), /exceeded 90 seconds/);
  assert.throws(() => startupBudget(start, start + 120000), /exceeded 90 seconds/);
});

test('an unresponsive Maps observation still fails after ten seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = boundedMapRead(() => new Promise(() => {}));
  const failure = assert.rejects(pending, /Map observation exceeded 10000 ms/);
  t.mock.timers.tick(10000);
  await failure;
});

test('a missing Maps debug hook is not a successful ready state', async () => {
  const observation = await boundedMapRead(async () => null);
  assert.notDeepEqual(observation, { ready: true, gameName: 'release-vtt' });
});

test('VTT qualification uses an explicit real crypto source without changing storage, ports or admin credentials', () => {
  const config = { dataRoot: './data', usersRoot: './users', playerPort: 12345, gmPort: 12346,
    gmPassword: 'synthetic-only', audioEntropy: { autoStart: false }, udpRng: { enabled: false } };
  configure(config);
  assert.equal(config.gmPassword, 'synthetic-only');
  assert.equal(config.dataRoot, './data');
  assert.equal(config.usersRoot, './users');
  assert.equal(config.playerPort, 12345);
  assert.equal(config.gmPort, 12346);
  assert.equal(config.audioEntropy.autoStart, false);
  assert.equal(config.udpRng.enabled, false);
  assert.equal(config.verifiableEntropy.required, true);
  assert.equal(config.verifiableEntropy.serverSeedSourceMode, 'crypto-only');
  assert.equal(config.verifiableEntropy.minExternalSources, 0);
});
