'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const GAME = 'release-vtt';
const ROOM = 'release-vtt-room';
const LOGINS = ['testkeeper', 'player1', 'player2', 'player3', 'player4'];
const BASE = '/~testkeeper/rooms/' + ROOM;
const MANIFEST = BASE + '/room-manifest.json';
const SHEET = '/sheet/4/coc/225/?room_manifest=' + encodeURIComponent(MANIFEST);
const ROLLER = BASE + '/roller-manifest.json';
const APP_URLS = ['/apps/ttrpg-map/manifest.json', '/apps/player-rolls/manifest.json', ROLLER];

function configure(config) {
  config.audioEntropy = { ...config.audioEntropy, autoStart: false };
  config.udpRng = { ...config.udpRng, enabled: false };
  config.verifiableEntropy = { ...config.verifiableEntropy, enabled: true, required: true,
    minSources: 1, minExternalSources: 0, allowCryptoOnlyFallback: true,
    serverSeedSourceMode: 'crypto-only', agents: [] };
}

function startupBudget(startedAt, now = Date.now()) {
  const remaining = 90000 - (now - startedAt);
  if (remaining <= 0) throw new Error('VTT room startup exceeded 90 seconds');
  return remaining;
}

function assertSessionIdentity(identity, login) {
  assert.equal(identity.loggedIn, true);
  assert.equal(identity.username, login);
  assert.equal(identity.loginUsername, login);
  assert.equal(identity.displayName, 'VTT ' + login);
  assert.notEqual(identity.displayName.toLowerCase(), login);
}

function countBackgroundPixels(body, expected) {
  const canvas = body.ownerDocument.querySelector('#boardCanvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const samples = [];
  for (const fy of [.3, .5, .7]) for (const fx of [.3, .5, .7]) {
    samples.push([...context.getImageData(Math.round(canvas.width * fx), Math.round(canvas.height * fy), 1, 1).data]);
  }
  return samples.filter(pixel => expected.every((value, index) => Math.abs(pixel[index] - value) <= 8)).length;
}

async function boundedMapRead(work) {
  let timer;
  try {
    return await Promise.race([work(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Map observation exceeded 10000 ms')), 10000);
    })]);
  } finally { clearTimeout(timer); }
}

async function installNetworkFaultRoute(client) {
  client.testSocketLinks = [];
  await client.context.routeWebSocket('**/*', route => {
    if (client.testNetworkOffline) {
      route.close({ code: 1013, reason: 'isolated test network interruption' });
      return;
    }
    client.testSocketLinks.push({ route, upstream: route.connectToServer() });
  });
}

async function interruptTestNetwork(client) {
  if (!client.testSocketLinks) {
    await client.context.setOffline(true);
    const count = await client.page.evaluate(() => {
      const open = [...window.testSockets].filter(s => s.readyState === WebSocket.OPEN);
      open.forEach(s => s.close());
      return open.length;
    });
    assert.ok(count > 0, 'Network fault must target a real server connection');
    return { mechanism: 'native socket close while offline', serverConnections: count };
  }
  assert.ok(client.testSocketLinks.length, 'Network fault must target a real server connection');
  client.testNetworkOffline = true;
  await client.context.setOffline(true);
  for (const { route, upstream } of client.testSocketLinks) {
    await route.close({ code: 1012, reason: 'isolated test network interruption' });
    await upstream.close({ code: 1012, reason: 'isolated test network interruption' });
  }
  return { mechanism: 'explicit socket cut plus blocked reconnect and offline HTTP',
    serverConnections: client.testSocketLinks.length };
}

function prepare({ runtime }) {
  const directory = path.join(runtime, 'users/testkeeper/public_html/rooms', ROOM);
  fs.mkdirSync(directory, { recursive: true });
  const write = (name, value) => fs.writeFileSync(path.join(directory, name), value, { flag: 'wx' });
  const startupList = APP_URLS.map(url => 'appmanifest:' + url);
  const room = { type: 'room', schema: 'room.v1', id: ROOM, name: 'Release VTT', version: '1.0.0',
    compatSystemId: 'general', sourceManifestUrl: MANIFEST, lock: { mode: 'off' },
    apps: { enabledManifestUrls: APP_URLS, requiredManifestUrls: APP_URLS }, startupList,
    startupPolicy: { enabled: true, staggerMs: 500, maxRetries: 0, itemTimeoutMs: 12000, maxItems: 48,
      order: startupList, windowStates: { [startupList[0]]: 'maximized',
        [startupList[1]]: 'minimized', [startupList[2]]: 'minimized' } } };
  write('room-manifest.json', JSON.stringify({ type: 'room', schema: 'room.v1', room, requiredManifestUrls: APP_URLS }));
  write('roller-manifest.json', JSON.stringify({ name: 'Release Roll Probe', id: 'release-roll-probe',
    version: '1.0.0', url: BASE + '/roller.html', permissions: ['dice'],
    windowPrefs: { width: 440, height: 280 }, license: 'Project-owned synthetic test fixture' }));
  // Published room HTML is sandboxed. Keep this as a negative control only.
  write('roller.html', '<!doctype html><title>Public HTML isolation</title>' +
    '<p id="isolation">checking</p><script src="/apps/ttrpg-map/coc-app-sdk.js"></script>' +
    '<script>document.querySelector("#isolation").textContent=typeof window.CocAppSDK;</script>');
}

async function sdkRoll(frame, marker) {
  const reply = await frame.locator('body').evaluate(async (_, formula) => {
    const client = new window.CocAppSDK();
    return client.dice.roll(formula);
  }, '"' + marker + '"2d6+3', { timeout: 15000 });
  assert.equal(reply.success, true);
  assert.ok(Number(reply.result) >= 5 && Number(reply.result) <= 15, 'Unexpected dice response: ' + JSON.stringify(reply).slice(0, 250));
  return reply.result;
}

async function probe({ page, admin, password, expect, checkpoint, report }) {
  report.testContract = { expectedClients: 1, observedClients: 1, scenario: 'public HTML isolation and bundled SDK' };
  await checkpoint('published HTML cannot load the external SDK', async () => {
    const created = await admin.post('/terning.html?kom=USERADD&navn=SL', { data: { username: 'testkeeper', password, role: 'PLAYER' } });
    assert.equal(created.status(), 200);
    await page.evaluate(async url => {
      const manifest = await (await fetch(url)).json();
      manifest.manifestUrl = url; manifest.source = 'url'; manifest._preGeneratedId = 'release-roll-probe';
      window.installApp(manifest);
      await window.launchInstalledApp({ id: 'release-roll-probe', manifestUrl: url });
    }, ROLLER);
    const outer = page.frameLocator('.app-host-panel[data-app-id="release-roll-probe"] iframe');
    await expect(outer.frameLocator('iframe').locator('#isolation')).toHaveText('undefined');
    assert.ok(report.browserErrors.some(e => e.path === '/apps/ttrpg-map/coc-app-sdk.js' && e.error === 'csp'));
  });
  await checkpoint('bundled SDK: granted dice request and Player Rolls feed', async () => {
    await page.evaluate(async url => {
      const manifest = await (await fetch(url)).json();
      manifest.manifestUrl = url; manifest.source = 'url'; manifest._preGeneratedId = 'player-rolls';
      window.installApp(manifest);
      await window.launchInstalledApp({ id: 'player-rolls', manifestUrl: url });
    }, APP_URLS[1]);
    const frame = page.frameLocator('.app-host-panel[data-app-id="player-rolls"] iframe');
    await expect(frame.locator('#emptyState')).toBeAttached();
    const result = await sdkRoll(frame, 'SDK-probe');
    await expect(frame.locator('.keeper-roll-item').filter({ hasText: 'SDK-probe' })).toHaveCount(1);
    return { result };
  });
}

async function run({ browser, admin, password, baseURL, root, runtime, reportPath, expect, checkpoint, report, restartServer }) {
  const clients = [];
  const permissionTasks = [];
  const contract = report.testContract = { expectedClients: 5, expectedGameGM: 'testkeeper',
    expectedPlayers: LOGINS.slice(1), observedClients: [], checkpoints: [], fixture: 'neutral-sdk-and-map',
    transport: 'direct loopback HTTP/WebSocket; Caddy not covered', automaticScenarioRetries: 0,
    entropy: 'Explicit isolated OS-crypto policy; no microphone, UDP or external entropy agents' };
  report.vttDiagnostics = [];
  report.vttStartup = [];
  const profilers = [];
  async function step(name, fn) {
    await checkpoint('vtt: ' + name, fn);
    contract.checkpoints.push(name);
  }
  function acceptPermissions(client) {
    const task = { client, stopped: false };
    task.promise = (async () => {
      while (!task.stopped && !client.page.isClosed()) {
        const dialog = client.page.locator('.custom-dialog-overlay:not([style*="fadeOut"])').filter({
          has: client.page.locator('.custom-dialog-header h3').filter({
            hasText: /^(App Permission|Install App Permissions|Install Required Apps)$/ }) });
        if (await dialog.isVisible()) {
          const title = await dialog.locator('.custom-dialog-header h3').textContent();
          await dialog.getByRole('button', { name: title === 'App Permission' ? 'Allow' : 'Install', exact: true }).click();
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    })().catch(error => {
      if (!task.stopped && !client.page.isClosed()) {
        task.error = error.message;
        report.vttDiagnostics.push({ login: client.login, phase: 'permission-responder', error: error.message });
        console.log('[vtt-permission-error] ' + client.login + ': ' + error.message);
      }
    });
    permissionTasks.push(task);
  }
  const panel = (client, id) => client.page.locator('.app-host-panel[data-app-id="' + id + '"]');
  async function show(client, id) {
    const target = panel(client, id);
    await expect(target).toHaveCount(1, { timeout: 10000 });
    await target.evaluate(element => {
      if (element.classList.contains('minimized')) element.querySelector('.btn-minimize').click();
      window.bringToFront(element);
    });
    await expect(target).toBeVisible({ timeout: 10000 });
    return target.frameLocator('iframe');
  }
  const map = client => panel(client, 'ttrpg-map').frameLocator('iframe');
  const snapshot = client => boundedMapRead(async () => {
    const element = await panel(client, 'ttrpg-map').locator('iframe').elementHandle();
    const frame = element ? await element.contentFrame() : null;
    if (!frame) return null;
    return frame.evaluate(() => window.TtrpgMapDebug?.consistency?.() || null);
  });
  async function ready(client, startedAt = Date.now()) {
    await expect.poll(() => client.page.evaluate(() => ({ room: window.rooms?.getActiveId(),
      ready: !!window.systemInitializationComplete })), { timeout: startupBudget(startedAt) }).toEqual({ room: ROOM, ready: true });
    await client.page.evaluate(() => window.VellumAppHostRestoreReady);
    await expect(client.page.locator('#splash-screen')).toBeHidden({ timeout: 10000 });
    await expect.poll(() => client.page.evaluate(() => window.TSimWebSocket?.isFullySubscribed()), { timeout: 10000 }).toBe(true);
    for (const id of ['ttrpg-map', 'player-rolls', 'release-roll-probe']) await expect(panel(client, id)).toHaveCount(1, { timeout: startupBudget(startedAt) });
    await expect.poll(() => snapshot(client), { timeout: startupBudget(startedAt) }).toMatchObject({ ready: true, gameName: GAME,
      isGameGM: client.login === 'testkeeper', identity: { login: client.login, gmLogin: 'testkeeper' } });
    const state = await snapshot(client);
    const identity = await client.page.evaluate(() => window.loginManager.getSessionState());
    assertSessionIdentity(identity, client.login);
    assert.equal(identity.isGameGM, client.login === 'testkeeper');
    assert.equal(identity.role, client.login === 'testkeeper' ? 'GM' : 'PLAYER');
    assert.equal(identity.accountGM, '0');
    const accounts = JSON.parse(fs.readFileSync(path.join(runtime, 'data/users.json')));
    const account = accounts.find(user => user.username === client.login);
    assert.equal(account.isGM, false);
    assert.equal(account.isSL, false);
    const versions = await client.page.evaluate(() => window.getInstalledApps().map(({ id, version }) => ({ id, version })));
    for (const id of ['ttrpg-map', 'player-rolls']) {
      const expected = JSON.parse(fs.readFileSync(path.join(root, 'packages/server/legacy/apps', id, 'manifest.json')));
      assert.equal(versions.find(app => app.id === id)?.version, expected.version);
    }
    client.versions = versions;
    startupBudget(startedAt);
    return state;
  }
  async function rendered(client, color) {
    await show(client, 'ttrpg-map');
    await expect.poll(() => map(client).locator('body').evaluate(countBackgroundPixels, color),
      { timeout: 90000, message: client.login + ' must draw the expected background pixels' }).toBeGreaterThanOrEqual(3);
    if (client.login !== 'testkeeper') await expect(map(client).locator('#statusText'))
      .not.toContainText('Waiting for GM', { timeout: 10000 });
  }
  async function converge(expected) {
    for (const client of clients) await expect.poll(async () => {
      const state = await snapshot(client);
      return state.tokens.find(token => token.id === expected.id);
    }, { timeout: 10000, message: client.login + ' token convergence' }).toMatchObject(expected);
  }
  try {
    await step('five distinct PLAYER accounts and interactive lobby login', async () => {
      for (const login of LOGINS) {
        const response = await admin.post('/terning.html?kom=USERADD&navn=SL', { data: { username: login, password, role: 'PLAYER' } });
        assert.ok(response.ok(), login + ' account creation: ' + response.status());
        const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 1000 } });
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        const client = { login, context, page }; clients.push(client);
        if (login === 'player1' && process.env.VELLUMOS_TEST_SOCKET_PROXY === '1') await installNetworkFaultRoute(client);
        else if (login === 'player1') await page.addInitScript(() => {
          window.WebSocket = class extends WebSocket {
            constructor(...args) {
              super(...args);
              (window.testSockets ||= new Set()).add(this);
              this.addEventListener('close', () => window.testSockets.delete(this));
            }
          };
        });
        if (process.env.VELLUMOS_CANDIDATE_CPU_PROFILE === '1') {
          const session = await context.newCDPSession(page);
          await session.send('Profiler.enable');
          await session.send('Profiler.start');
          profilers.push({ login, session });
        }
        page.on('pageerror', error => report.vttDiagnostics.push({ login, error: error.message.slice(0, 500) }));
        acceptPermissions(client);
        await page.goto('/login.html?launch=vtt', { waitUntil: 'domcontentloaded' });
        await page.locator('#loginUsername').fill(login);
        await page.locator('#loginPassword').fill(password);
        await page.locator('input[name="launchTarget"][value="vtt"]').check();
        await page.locator('#rememberDevice').uncheck();
        await page.getByRole('button', { name: 'Log in', exact: true }).click();
        await expect(page).toHaveURL(/\/lobby(?:\?|$)/, { timeout: 90000 });
        const rename = await context.request.get('/terning.html?kom=CHANGENAME&navn=' + login + '&newname=' + encodeURIComponent('VTT ' + login));
        assert.equal(await rename.text(), 'OK');
        await page.reload({ waitUntil: 'domcontentloaded' });
      }
      report.observedClients = clients.length;
      assert.equal(clients.length, 5);
    });
    const gm = clients[0];
    await step('create game and configure room through lobby UI', async () => {
      await gm.page.locator('#newGameName').fill(GAME);
      await gm.page.locator('#newGameSystem').selectOption('0');
      await gm.page.locator('#createGameForm').getByRole('button', { name: 'Create', exact: true }).click();
      const row = gm.page.locator('.game-row').filter({ hasText: GAME });
      await expect(row).toBeVisible();
      await row.getByRole('button', { name: 'Sheet', exact: true }).click();
      await gm.page.locator('#customSheet_release_vtt').fill(SHEET);
      await gm.page.getByRole('button', { name: 'Set link', exact: true }).click();
      await expect(row).toContainText('[sheet]');
    });
    await step('four invitations and acceptance through lobby UI', async () => {
      for (const client of clients.slice(1)) {
        await gm.page.locator('.game-row').filter({ hasText: GAME }).getByRole('button', { name: 'Invite', exact: true }).click();
        await gm.page.locator('#invitePlayer_' + GAME).fill(client.login);
        const sent = gm.page.waitForResponse(response => {
          const url = new URL(response.url());
          return url.searchParams.get('kom') === 'GAMEINVITE' && url.searchParams.get('player') === client.login;
        });
        await gm.page.locator('.invite-row').getByRole('button', { name: 'Send', exact: true }).click();
        assert.equal((await sent).status(), 200);
        await client.page.reload({ waitUntil: 'domcontentloaded' });
        const invitation = client.page.locator('.game-row').filter({ hasText: GAME });
        await invitation.getByRole('button', { name: 'Accept', exact: true }).click();
        await expect(invitation.getByRole('button', { name: 'Enter', exact: true })).toBeVisible();
      }
    });
    await step('five Enter operations and room authority', async () => {
      for (const client of clients) {
        const start = Date.now();
        report.vttStartup.push({ login: client.login, phase: 'enter-click', at: start });
        console.log('[vtt-client] enter: ' + client.login);
        await client.page.locator('[data-game-enter="' + GAME + '"]').click();
        await expect(client.page).toHaveURL(/\/sheet\/4\/coc\/225\//, { timeout: 90000 });
        const state = await ready(client, start);
        assert.ok(Date.now() - start <= 90000, client.login + ' room startup exceeded 90 seconds');
        contract.observedClients.push({ login: client.login, displayName: 'VTT ' + client.login, gameGM: state.isGameGM, sessionName: state.identity.sessionName,
          versions: client.versions, startupMs: Date.now() - start });
        console.log('[vtt-client] ready: ' + client.login + ' ' + (Date.now() - start) + ' ms');
      }
    });
    await step('game-GM and players cannot use global administration', async () => {
      for (const client of clients) {
        const response = await client.context.request.post('/terning.html?kom=USERADD&navn=' + client.login,
          { data: { username: 'must-not-be-created', password, role: 'GM' } });
        assert.equal(response.status(), 403, client.login + ' must not create global accounts');
        const debug = await client.context.request.get('/api/debug/ws-state');
        assert.equal(debug.status(), 403, client.login + ' must not read SL diagnostics');
      }
      assert.equal((await admin.get('/api/debug/ws-state')).status(), 200);
    });
    await step('public chat delivered once to all five clients', async () => {
      for (const client of clients) await client.page.evaluate(() => window.toggleChat());
      const text = 'Neutral VTT chat ' + crypto.randomUUID();
      await gm.page.locator('#chatRecipient').fill('all');
      await gm.page.locator('#chatMessage').fill(text);
      await gm.page.locator('#chatMessage').press('Enter');
      for (const client of clients) {
        const log = client.page.locator('#chatMessagesLog');
        await expect(log).toContainText(text, { timeout: 10000 });
        assert.equal((await log.textContent()).split(text).length - 1, 1, client.login + ' must receive one chat message');
      }
    });
    await step('SDK dice request and distributed Player Rolls results', async () => {
      report.vttRollProofs = [];
      for (const client of clients) {
        const roller = await show(client, 'player-rolls');
        const marker = 'VTT-' + client.login;
        const sdkResult = await sdkRoll(roller, marker);
        let expectedResult;
        for (const receiver of clients) {
          const feed = await show(receiver, 'player-rolls');
          const row = feed.locator('.keeper-roll-item').filter({ hasText: marker });
          await expect(row).toHaveCount(1, { timeout: 10000 });
          const text = (await row.textContent()).replace(/\s+/g, ' ').trim();
          const result = text.slice(text.indexOf(marker) + marker.length);
          assert.equal(Number(result.match(/=\s*(\d+)/)?.[1]), Number(sdkResult));
          assert.match(result, /=\s*[-+]?\d/, 'Dice result must include a numeric result');
          if (expectedResult !== undefined) assert.equal(result, expectedResult, receiver.login + ' must display the same dice result');
          expectedResult = result;
          report.vttRollProofs.push({ sender: client.login, receiver: receiver.login, result });
        }
      }
    });
    await step('Maps upload, four owned tokens and publication', async () => {
      const frame = await show(gm, 'ttrpg-map');
      const base64 = await gm.page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 560;
        const context = canvas.getContext('2d'); context.fillStyle = '#349785'; context.fillRect(0, 0, 800, 560);
        context.fillStyle = '#d44a62'; context.fillRect(0, 0, 70, 70);
        return canvas.toDataURL('image/png').split(',')[1];
      });
      await frame.locator('#mapUploadInput').setInputFiles({ name: 'neutral-map.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') });
      await expect(frame.locator('#statusText')).toContainText('map', { timeout: 90000, ignoreCase: true });
      for (const [index, player] of clients.slice(1).entries()) {
        await frame.locator('#uploadTokenBtn').click();
        await expect(frame.locator('#cropperModal')).toHaveClass(/\bopen\b/);
        await frame.locator('#cropperLabelInput').fill('Token ' + player.login);
        await frame.locator('#saveCropperBtn').click();
        await expect(frame.locator('#cropperModal')).not.toHaveClass(/\bopen\b/, { timeout: 90000 });
        if (!await frame.locator('#selectedOwnerLoginInput').isVisible()) {
          await frame.locator('[data-menu="window"] .menu-trigger').click();
          await frame.locator('[data-menu-window="selection"]').click();
        }
        await frame.locator('#selectedOwnerLoginInput').selectOption(player.login);
        const savedToken = fields => expect.poll(() => snapshot(gm), { timeout: 30000 }).toMatchObject({
          settled: true, persistence: { lastError: '' },
          tokens: expect.arrayContaining([expect.objectContaining({ ownerLogin: player.login, ...fields })])
        });
        await savedToken({});
        await frame.locator('#selectedXInput').fill(String(-180 + index * 120));
        await frame.locator('#selectedXInput').press('Tab');
        await savedToken({ x: -180 + index * 120 });
        await frame.locator('#selectedYInput').fill('0');
        await frame.locator('#selectedYInput').press('Tab');
        await savedToken({ x: -180 + index * 120, y: 0 });
      }
      const draft = await snapshot(gm);
      const expected = draft.tokens.map(({ id, ownerLogin, x, y }) => expect.objectContaining({ id, ownerLogin, x, y }));
      assert.equal(expected.length, 4);
      await frame.locator('#publishSceneBtn[aria-busy="false"]').click();
      for (const client of clients) {
        // The status label can already show a later background-loading notification.
        await expect.poll(async () => (await snapshot(client))?.publishedRevision, { timeout: 90000 })
          .toBeGreaterThanOrEqual(Math.max(1, draft.projectRevision));
        await rendered(client, [52, 151, 133]);
        await expect.poll(() => snapshot(client), { timeout: 10000 }).toMatchObject({ tokens: expect.arrayContaining(expected) });
        assert.equal((await snapshot(client)).tokens.length, 4);
      }
    });
    let expectedToken;
    await step('actual player mouse drag converges and is stored', async () => {
      const player = clients.find(client => client.login === 'player3');
      await show(player, 'ttrpg-map');
      const before = (await snapshot(player)).tokens.find(token => token.ownerLogin === player.login);
      assert.ok(before);
      const box = await map(player).locator('#boardCanvas').boundingBox(); assert.ok(box);
      const x = box.x + before.screen.x, y = box.y + before.screen.y;
      await player.page.mouse.move(x, y); await player.page.mouse.down();
      await player.page.mouse.move(x + 45, y + 30, { steps: 6 }); await player.page.mouse.up();
      await expect.poll(async () => (await snapshot(player)).tokens.find(token => token.id === before.id), { timeout: 10000 })
        .not.toMatchObject({ x: before.x, y: before.y });
      const after = (await snapshot(player)).tokens.find(token => token.id === before.id);
      expectedToken = { id: after.id, ownerLogin: player.login, x: after.x, y: after.y };
      await converge(expectedToken);
      await expect.poll(() => snapshot(gm), { timeout: 30000 }).toMatchObject({ settled: true, persistence: { lastError: '' } });
    });
    await step('reconnect and late Maps reopening preserve the saved position', async () => {
      const player = clients[1];
      try {
        report.networkInterruption = await interruptTestNetwork(player);
        await expect.poll(() => player.page.evaluate(() => window.TSimWebSocket?.isFullySubscribed()), { timeout: 10000 }).toBe(false);
      } finally {
        player.testNetworkOffline = false;
        await player.context.setOffline(false);
      }
      await expect.poll(() => player.page.evaluate(() => window.TSimWebSocket?.isFullySubscribed()), { timeout: 30000 }).toBe(true);
      const late = clients[4];
      await late.page.reload({ waitUntil: 'domcontentloaded' });
      await ready(late);
      await rendered(late, [52, 151, 133]);
      await converge(expectedToken);
      const lifecycle = await restartServer();
      const started = Date.now();
      report.reconnectSamples = [];
      await expect.poll(async () => {
        const states = await Promise.all(clients.map(client => client.page.evaluate(() => {
          const s = window.TSimWebSocket?.getConnectionStatus();
          if (!s) return null;
          const { connected, connecting, fullySubscribed, reconnectAttempts, reconnectScheduled,
            sessionRefreshPending, serverDraining, lastDisconnectAt, lastFullySubscribedAt } = s;
          return { connected, connecting, fullySubscribed, reconnectAttempts, reconnectScheduled,
            sessionRefreshPending, serverDraining, lastDisconnectAt, lastFullySubscribedAt };
        })));
        report.reconnectSamples.push({ ms:Date.now()-started, states });
        return states.every(s => s?.fullySubscribed);
      }, { timeout: 30000 }).toBe(true);
      await gm.page.reload({ waitUntil: 'domcontentloaded' }); await ready(gm);
      await converge(expectedToken);
      return lifecycle;
    });
    assert.equal(contract.observedClients.length, 5);
    assert.equal(contract.observedClients.filter(client => client.gameGM).length, 1);
    for (const task of permissionTasks) assert.equal(task.error, undefined);
    report.missingCoverage = report.missingCoverage.filter(item => item !== 'five-client VTT session');
    report.missingCoverage.push('VTT Caddy topology, cross-game leakage, full broadcast matrix, fog, new-member asset access and map switching');
  } catch (error) {
    report.vttAtFailure = [];
    report.permissionResponderErrors = permissionTasks.filter(task => task.error).map(task => ({ login: task.client.login, error: task.error }));
    for (const client of clients) {
      const state = await client.page.evaluate(() => ({ path: location.pathname, notice: document.querySelector('#notice')?.textContent,
        room: window.rooms?.getActiveId(), login: window.loginManager?.getUsername(),
        installed: window.getInstalledApps?.().map(({ id, version }) => ({ id, version })),
        dialogs: [...document.querySelectorAll('.custom-dialog-overlay')].map(dialog => dialog.textContent.slice(0, 800)) })).catch(e => ({ error: e.message }));
      report.vttAtFailure.push({ login: client.login, state });
      report.vttAtFailure.at(-1).sdk = await panel(client, 'player-rolls').frameLocator('iframe')
        .locator('body').evaluate(() => ({ sdk: typeof window.CocAppSDK }), null, { timeout: 1000 })
        .catch(error => ({ error: error.message }));
      const element = await panel(client, 'ttrpg-map').locator('iframe').elementHandle({ timeout: 1000 }).catch(() => null);
      const frame = element ? await element.contentFrame() : null;
      if (frame) {
        let timer;
        try {
          const observer = await Promise.race([frame.evaluate(() => ({ lastRead: window.__vttMapRead,
            state: window.TtrpgMapDebug?.consistency(), status: document.querySelector('#statusText')?.textContent,
            log: window.TtrpgMapDebug?.dump()?.slice(-20) })),
          new Promise(resolve => { timer = setTimeout(() => resolve({ error: 'diagnostic read exceeded 1000 ms' }), 1000); })]);
          report.vttAtFailure.at(-1).map = observer;
        } finally { clearTimeout(timer); }
      }
      await client.page.screenshot({ path: reportPath + '.' + client.login + '.failed.png' }).catch(() => {});
    }
    throw error;
  } finally {
    for (const { login, session } of profilers) {
      const profile = await session.send('Profiler.stop').catch(error => ({ error: error.message }));
      fs.writeFileSync(reportPath + '.' + login + '-renderer.cpuprofile', JSON.stringify(profile), { flag: 'wx' });
    }
    for (const task of permissionTasks) task.stopped = true;
    for (const task of permissionTasks) await task.promise;
    for (const client of clients) await client.context.close();
  }
}

module.exports = { prepare, run, probe, configure, startupBudget, boundedMapRead, countBackgroundPixels,
  installNetworkFaultRoute, interruptTestNetwork, assertSessionIdentity };
