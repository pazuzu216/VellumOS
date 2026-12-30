'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { startupBudget, boundedMapRead, countBackgroundPixels, assertSessionIdentity } = require('./vellumos-candidate-vtt.cjs');

const GAME = 'release-baseline';
const ROOM = 'release-baseline-room';
const LOGINS = ['testkeeper', 'player1', 'player2', 'player3', 'player4'];
const APPS = ['/apps/ttrpg-map/manifest.json', '/apps/player-rolls/manifest.json'];
const MANIFEST = '/~testkeeper/rooms/' + ROOM + '/room-manifest.json';
const SHEET = '/sheet/4/coc/225/?room_manifest=' + encodeURIComponent(MANIFEST);

function prepare({ runtime }) {
  const directory = path.join(runtime, 'users/testkeeper/public_html/rooms', ROOM);
  fs.mkdirSync(directory, { recursive: true });
  const startupList = APPS.map(url => 'appmanifest:' + url);
  const room = { type: 'room', schema: 'room.v1', id: ROOM, name: 'Release Baseline', version: '1.0.0',
    compatSystemId: 'general', sourceManifestUrl: MANIFEST, lock: { mode: 'off' },
    apps: { enabledManifestUrls: APPS, requiredManifestUrls: APPS }, startupList,
    startupPolicy: { enabled: true, staggerMs: 500, maxRetries: 0, itemTimeoutMs: 12000, maxItems: 48,
      order: startupList, windowStates: { [startupList[0]]: 'maximized', [startupList[1]]: 'minimized' } } };
  fs.writeFileSync(path.join(directory, 'room-manifest.json'),
    JSON.stringify({ type: 'room', schema: 'room.v1', room, requiredManifestUrls: APPS }), { flag: 'wx' });
}

function assertRollRows(rows) {
  assert.equal(rows.length, 5, 'All five authenticated clients must see the roll');
  assert.match(rows[0], /=\s*[-+]?\d/, 'A numeric dice result must be displayed');
  for (const row of rows) assert.equal(row, rows[0], 'Distributed results must match');
}

async function readStartingMap(read) {
  try {
    return await read();
  } catch (error) {
    // The initial about:blank document can disappear during locator.evaluate.
    // Only the existing startup poll may retry, within its original deadline.
    if (/^locator\.evaluate: Execution context was destroyed, most likely because of a navigation\.?($|\r?\n)/.test(error?.message)) return null;
    throw error;
  }
}

async function run({ browser, admin, password, baseURL, root, runtime, reportPath, expect, checkpoint, report, soak, serverPid }) {
  const clients = [], permissionTasks = [];
  const contract = report.testContract = { expectedClients: 5, expectedGameGM: 'testkeeper', expectedPlayers: LOGINS.slice(1),
    observedClients: [], checkpoints: [], scenario: 'ordinary room, bundled Maps/Player Rolls and real TSim terminal',
    automaticScenarioRetries: 0, transport: 'direct loopback HTTP/WebSocket; no production Caddy',
    entropy: 'Identical isolated crypto-only configuration; native microphone/hardware not qualified',
    syntheticSdkFixture: false };
  const step = async (name, fn) => {
    await checkpoint('baseline-vtt: ' + name, fn);
    contract.checkpoints.push(name);
  };
  const panel = (client, id) => client.page.locator('.app-host-panel[data-app-id="' + id + '"]');
  async function show(client, id) {
    const target = panel(client, id);
    await expect(target).toHaveCount(1, { timeout: 10000 });
    await target.evaluate(element => {
      if (element.classList.contains('minimized')) element.querySelector('.btn-minimize').click();
      window.bringToFront(element);
    });
    await expect(target).toBeVisible({ timeout: 10000 });
    return target.frameLocator('iframe.app-host-frame');
  }
  const map = client => panel(client, 'ttrpg-map').frameLocator('iframe.app-host-frame');
  async function snapshot(client) {
    return boundedMapRead(async () => {
      return map(client).locator('body').evaluate(() => window.TtrpgMapDebug?.consistency?.() || null);
    });
  }
  async function ready(client, start) {
    await expect.poll(() => client.page.evaluate(() => ({ room: window.rooms?.getActiveId(),
      ready: !!window.systemInitializationComplete })), { timeout: startupBudget(start) }).toEqual({ room: ROOM, ready: true });
    for (const id of ['ttrpg-map', 'player-rolls']) await expect(panel(client, id)).toHaveCount(1, { timeout: startupBudget(start) });
    await expect.poll(() => client.page.evaluate(() => window.TSimWebSocket?.isFullySubscribed()), { timeout: 10000 }).toBe(true);
    await expect.poll(() => readStartingMap(() => snapshot(client)), { timeout: startupBudget(start) }).toMatchObject({ ready: true, gameName: GAME,
      isGameGM: client.login === 'testkeeper', identity: { login: client.login, gmLogin: 'testkeeper' } });
    const identity = await client.page.evaluate(() => window.loginManager.getSessionState());
    assertSessionIdentity(identity, client.login);
    assert.equal(identity.accountGM, '0');
    assert.equal(identity.isGameGM, client.login === 'testkeeper');
    const account = JSON.parse(fs.readFileSync(path.join(runtime, 'data/users.json'))).find(user => user.username === client.login);
    assert.equal(account.isGM, false); assert.equal(account.isSL, false);
    const installed = await client.page.evaluate(() => window.getInstalledApps().map(({ id, version }) => ({ id, version })));
    for (const id of ['ttrpg-map', 'player-rolls']) assert.equal(installed.find(app => app.id === id)?.version,
      JSON.parse(fs.readFileSync(path.join(root, 'packages/server/legacy/apps', id, 'manifest.json'))).version);
    startupBudget(start);
    client.mapOrigin = await map(client).locator('body').evaluate(() => performance.timeOrigin);
    client.desktopOrigin = await client.page.evaluate(() => performance.timeOrigin);
    client.mapNavigations = 0;
    client.desktopNavigations = 0;
    return { login: client.login, displayName: identity.displayName, gameGM: identity.isGameGM, installed, startupMs: Date.now() - start };
  }
  try {
    await step('five PLAYER accounts and interactive login', async () => {
      for (const login of LOGINS) {
        const created = await admin.post('/terning.html?kom=USERADD&navn=SL', { data: { username: login, password, role: 'PLAYER' } });
        assert.equal(created.status(), 200);
        const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 1000 } });
        const page = await context.newPage(); page.setDefaultTimeout(10000);
        const client = { login, page, context }; clients.push(client);
        page.on('framenavigated', frame => {
          if (!client.desktopOrigin) return;
          if (frame === page.mainFrame()) client.desktopNavigations++;
          else if (frame.url().includes('ttrpg-map') || frame.url().includes('/apps/maps/')) client.mapNavigations++;
        });
        if (soak) await page.addInitScript(() => {
          window.WebSocket = class extends WebSocket {
            constructor(...args) {
              super(...args);
              (window.testSockets ||= new Set()).add(this);
              this.addEventListener('close', () => window.testSockets.delete(this));
            }
          };
        });
        page.on('pageerror', error => { (report.baselineBrowserErrors ||= []).push({ login, error: error.message.slice(0, 500) }); });
        const task = { stopped: false };
        task.promise = (async () => {
          while (!task.stopped && !page.isClosed()) {
            const dialog = page.locator('.custom-dialog-overlay:not([style*="fadeOut"])').filter({
              has: page.locator('.custom-dialog-header h3').filter({ hasText: /^(App Permission|Install App Permissions|Install Required Apps)$/ }) });
            if (await dialog.isVisible()) {
              const title = await dialog.locator('.custom-dialog-header h3').textContent();
              await dialog.getByRole('button', { name: title === 'App Permission' ? 'Allow' : 'Install', exact: true }).click();
            }
            await new Promise(resolve => setTimeout(resolve, 50));
          }
        })().catch(error => { if (!task.stopped) task.error = error.message; });
        permissionTasks.push(task);
        await page.goto('/login.html?launch=vtt', { waitUntil: 'domcontentloaded' });
        await page.locator('#loginUsername').fill(login); await page.locator('#loginPassword').fill(password);
        await page.locator('input[name="launchTarget"][value="vtt"]').check(); await page.locator('#rememberDevice').uncheck();
        await page.getByRole('button', { name: 'Log in', exact: true }).click();
        await expect(page).toHaveURL(/\/lobby(?:\?|$)/, { timeout: 90000 });
        const rename = await context.request.get('/terning.html?kom=CHANGENAME&navn=' + login + '&newname=' + encodeURIComponent('VTT ' + login));
        assert.equal(await rename.text(), 'OK');
        await page.reload({ waitUntil: 'domcontentloaded' });
      }
      assert.equal(clients.length, 5); report.observedClients = 5;
    });
    const gm = clients[0];
    await step('create, invite and enter the ordinary room', async () => {
      await gm.page.locator('#newGameName').fill(GAME); await gm.page.locator('#newGameSystem').selectOption('0');
      await gm.page.locator('#createGameForm').getByRole('button', { name: 'Create', exact: true }).click();
      const row = gm.page.locator('.game-row').filter({ hasText: GAME }); await expect(row).toBeVisible();
      await row.getByRole('button', { name: 'Sheet', exact: true }).click();
      await gm.page.locator('#customSheet_release_baseline').fill(SHEET);
      await gm.page.getByRole('button', { name: 'Set link', exact: true }).click(); await expect(row).toContainText('[sheet]');
      for (const client of clients.slice(1)) {
        await row.getByRole('button', { name: 'Invite', exact: true }).click();
        await gm.page.locator('#invitePlayer_' + GAME).fill(client.login);
        const sent = gm.page.waitForResponse(response => new URL(response.url()).searchParams.get('kom') === 'GAMEINVITE' &&
          new URL(response.url()).searchParams.get('player') === client.login);
        await gm.page.locator('.invite-row').getByRole('button', { name: 'Send', exact: true }).click(); assert.equal((await sent).status(), 200);
        await client.page.reload({ waitUntil: 'domcontentloaded' });
        await client.page.locator('.game-row').filter({ hasText: GAME }).getByRole('button', { name: 'Accept', exact: true }).click();
      }
      for (const client of clients) {
        const start = Date.now(); await client.page.locator('[data-game-enter="' + GAME + '"]').click();
        await expect(client.page).toHaveURL(/\/sheet\/4\/coc\/225\//, { timeout: 90000 });
        contract.observedClients.push(await ready(client, start));
      }
    });
    await step('game-GM is not a global administrator', async () => {
      for (const client of clients) {
        assert.equal((await client.context.request.get('/api/debug/ws-state')).status(), 403);
        assert.equal((await client.context.request.post('/terning.html?kom=USERADD&navn=' + client.login,
          { data: { username: 'forbidden', password, role: 'GM' } })).status(), 403);
      }
      assert.equal((await admin.get('/api/debug/ws-state')).status(), 200);
    });
    async function chat() {
      await gm.page.evaluate(() => {
        const panel = document.getElementById('chatPanel');
        if (!panel.classList.contains('open')) window.toggleChat();
        window.bringToFront(panel);
      });
      const message = 'Baseline chat ' + crypto.randomUUID();
      await gm.page.locator('#chatRecipient').fill('all'); await gm.page.locator('#chatMessage').fill(message);
      await gm.page.locator('#chatMessage').press('Enter');
      for (const client of clients) {
        await expect(client.page.locator('#chatMessagesLog')).toContainText(message, { timeout: 10000 });
        assert.equal((await client.page.locator('#chatMessagesLog').textContent()).split(message).length - 1, 1);
      }
    }
    await step('public chat arrives exactly once', async () => {
      for (const client of clients) await client.page.evaluate(() => window.toggleChat());
      await chat();
    });
    async function roll(client, background = false) {
        const diagnostic = report.rollDiagnostics = { sender: clients.indexOf(client), stage: 'terminal', response: null };
        await client.page.evaluate(() => window.toggleRawCommand());
        const terminal = client.page.frameLocator('#rawCommandIframe');
        await expect(terminal.locator('#terning')).toBeVisible();
        // The player page renders the input before dawn() clears its loading value.
        await expect(terminal.locator('#terning')).not.toHaveValue('loading...', { timeout: 10000 });
        await expect(terminal.locator('#terning')).toBeEditable();
        if (!(await terminal.locator('#navn').inputValue())) {
          await terminal.locator('#navn').fill('VTT ' + client.login); await terminal.locator('#navn').press('Tab');
        }
        const marker = 'Baseline-' + client.login + '-' + crypto.randomUUID().slice(0, 8);
        await terminal.locator('#terning').fill('"' + marker + '"2d6+3');
        diagnostic.stage = 'dispatch';
        const observe = response => {
          if (response.url().includes(marker)) diagnostic.response = response.status();
        };
        client.page.on('response', observe);
        try {
          await terminal.locator('#terning').press('Enter');
          diagnostic.stage = 'feed';
          const rows = [];
          for (const receiver of clients) {
            // During sustained play inspect the feed without hibernating the active map.
            const feed = background ? panel(receiver, 'player-rolls').frameLocator('iframe.app-host-frame')
              : await show(receiver, 'player-rolls');
            diagnostic.receiver = clients.indexOf(receiver);
            const row = feed.locator('.keeper-roll-item').filter({ hasText: marker });
            await expect(row).toHaveCount(1, { timeout: 10000 });
            const text = (await row.textContent()).replace(/\s+/g, ' ').trim(); rows.push(text.slice(text.indexOf(marker) + marker.length));
          }
          diagnostic.stage = 'compare';
          assertRollRows(rows); report.baselineRolls.push({ sender: client.login, rows });
          delete report.rollDiagnostics;
        } catch (error) {
          diagnostic.clients = await Promise.all(clients.map(async receiver => {
            const host = await receiver.page.evaluate(value => ({
              matches: (window.diceRollHistory || []).filter(item => JSON.stringify(item).includes(value)).length,
              error: !!window.getPlayerRollsFeedStatus?.().lastError
            }), marker).catch(() => ({ unavailable: true }));
            const rows = await panel(receiver, 'player-rolls').frameLocator('iframe.app-host-frame')
              .locator('.keeper-roll-item').filter({ hasText: marker }).count().catch(() => null);
            return { ...host, rows };
          }));
          throw error;
        } finally {
          client.page.off('response', observe);
        }
        await client.page.evaluate(() => {
          window.bringToFront(document.getElementById('rawCommandPanel'));
          window.toggleRawCommand();
        });
    }
    await step('actual terminal dice are distributed to Player Rolls', async () => {
      report.baselineRolls = [];
      for (const client of clients) await roll(client);
    });
    await step('publish a map and draw its background on five clients', async () => {
      report.mapPhase = 'foreground';
      await Promise.all(clients.map(async client => {
        await show(client, 'ttrpg-map');
        await expect.poll(() => snapshot(client), { timeout: 15000 }).toMatchObject({
          ready: true, gameName: GAME, identity: { login: client.login }
        });
      }));
      const frame = map(gm);
      const base64 = await gm.page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 560;
        const ctx = canvas.getContext('2d'); ctx.fillStyle = '#349785'; ctx.fillRect(0, 0, 800, 560);
        return canvas.toDataURL('image/png').split(',')[1];
      });
      await frame.locator('#mapUploadInput').setInputFiles({ name: 'baseline-map.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') });
      report.mapPhase = 'image';
      await expect.poll(() => frame.locator('body').evaluate(countBackgroundPixels, [52, 151, 133]), { timeout: 90000 }).toBeGreaterThanOrEqual(3);
      await frame.locator('#uploadTokenBtn').click(); await expect(frame.locator('#cropperModal')).toHaveClass(/\bopen\b/);
      await frame.locator('#cropperLabelInput').fill('Owned baseline token'); await frame.locator('#saveCropperBtn').click();
      await expect(frame.locator('#cropperModal')).not.toHaveClass(/\bopen\b/, { timeout: 90000 });
      if (!await frame.locator('#selectedOwnerLoginInput').isVisible()) {
        await frame.locator('[data-menu="window"] .menu-trigger').click(); await frame.locator('[data-menu-window="selection"]').click();
      }
      await frame.locator('#selectedOwnerLoginInput').selectOption('player3');
      report.mapPhase = 'owner';
      await expect.poll(() => snapshot(gm), { timeout: 30000 }).toMatchObject({
        settled: true, tokens: [{ ownerLogin: 'player3' }], persistence: { lastError: '' }
      });
      const draft = await snapshot(gm);
      const { id, x, y, ownerLogin } = draft.tokens[0];
      const publish = frame.locator('#publishSceneBtn[aria-busy="false"]').filter({ hasText: 'Publish Live' });
      await expect(publish).toBeEnabled();
      report.mapPhase = 'publish';
      // Capture short-lived success before another UI notification replaces it.
      await frame.locator('#statusText').evaluate(element => {
        window.testPublished = false;
        const observer = new MutationObserver(records => {
          if (records.some(r => [...r.addedNodes].some(n => n.textContent.includes('Published live scene')))) {
            window.testPublished = true;
            observer.disconnect();
          }
        });
        observer.observe(element, { childList: true });
      });
      report.mapPhase = 'subscribers';
      await Promise.all(clients.map(async client => {
        await expect.poll(async () => {
          const s = await snapshot(client);
          return s?.ready && s.gameName === GAME && s.identity.login === client.login &&
            await client.page.evaluate(() => !!window.TSimWebSocket?.isFullySubscribed());
        }, { timeout: 15000 }).toBe(true);
      }));
      report.mapPhase = 'publish';
      await publish.click();
      await expect.poll(async () => {
        const s = await snapshot(gm);
        return s.settled && s.publishedRevision > 0 && s.publishedRevision >= draft.projectRevision &&
          s.publishedRevision === s.projectRevision && !s.persistence.lastError &&
          await frame.locator('body').evaluate(() => window.testPublished);
      }, { timeout: 90000 }).toBe(true);
      report.mapPhase = 'replication';
      for (const client of clients) {
        await show(client, 'ttrpg-map');
        await expect.poll(() => map(client).locator('body').evaluate(countBackgroundPixels, [52, 151, 133]), { timeout: 90000 }).toBeGreaterThanOrEqual(3);
        await expect.poll(() => snapshot(client), { timeout: 10000 }).toMatchObject({ tokens: [{ id, x, y, ownerLogin }] });
      }
      report.mapPhase = 'movement';
    });
    async function move(direction) {
      const player = clients[3]; await show(player, 'ttrpg-map');
      const before = (await snapshot(player)).tokens.find(token => token.ownerLogin === 'player3'); assert.ok(before);
      const box = await map(player).locator('#boardCanvas').boundingBox(); assert.ok(box);
      await player.page.mouse.move(box.x + before.screen.x, box.y + before.screen.y); await player.page.mouse.down();
      await player.page.mouse.move(box.x + before.screen.x + direction * 45, box.y + before.screen.y + direction * 30, { steps: 6 }); await player.page.mouse.up();
      await expect.poll(async () => (await snapshot(player)).tokens.find(token => token.id === before.id), { timeout: 10000 }).not.toMatchObject({ x: before.x, y: before.y });
      const moved = (await snapshot(player)).tokens.find(token => token.id === before.id);
      const expected = { id: moved.id, ownerLogin: 'player3', x: moved.x, y: moved.y };
      for (const client of clients) await expect.poll(async () => (await snapshot(client)).tokens.find(token => token.id === before.id), { timeout: 10000 }).toMatchObject(expected);
      await expect.poll(() => snapshot(gm), { timeout: 30000 }).toMatchObject({ settled: true, persistence: { lastError: '' } });
      return expected;
    }
    await step('mouse movement reaches every client and survives reopening', async () => {
      const expected = await move(1);
      for (const client of [gm, clients[4]]) {
        const start = Date.now(); await client.page.reload({ waitUntil: 'domcontentloaded' }); await ready(client, start);
        await expect.poll(async () => (await snapshot(client)).tokens.find(token => token.id === expected.id), { timeout: 10000 }).toMatchObject(expected);
      }
      report.savedToken = expected;
    });
    if (soak) await step('30 minutes with five clients', async () => {
      for (const client of clients) {
        await show(client, 'player-rolls');
        await show(client, 'ttrpg-map');
      }
      if (!await gm.page.locator('#chatMessage').isVisible()) await gm.page.evaluate(() => window.toggleChat());
      await runSoak({ clients, baseURL, serverPid, report, expect, chat, roll, move });
    });
    assert.equal(contract.observedClients.length, 5); assert.equal(contract.observedClients.filter(c => c.gameGM).length, 1);
    for (const task of permissionTasks) assert.equal(task.error, undefined);
    report.missingCoverage.push('Baseline comparison excludes synthetic SDK, microphone, Caddy, long sessions, remote clients and fault injection');
  } catch (error) {
    report.baselineAtFailure = [];
    report.mapDiagnostics = await Promise.all(clients.map(async client => {
      const host = await client.page.evaluate(origin => ({
          desktopReloaded: origin !== performance.timeOrigin,
          subscribed: !!window.TSimWebSocket?.isFullySubscribed(),
          roomMatches: window.rooms?.getActiveId() === 'release-baseline-room',
          panels: document.querySelectorAll('.app-host-panel[data-app-id="ttrpg-map"]').length,
          hibernated: !!document.querySelector('[data-app-id="ttrpg-map"][data-vellum-profile-hibernated="true"]'),
          frames: document.querySelectorAll('[data-app-id="ttrpg-map"] iframe.app-host-frame').length
        }), client.desktopOrigin).catch(() => ({ desktopUnavailable: true }));
      try {
        const s = await snapshot(client);
        const ui = await map(client).locator('body').evaluate((body, origin) => ({
          reloaded: origin !== performance.timeOrigin,
          busy: document.querySelector('#publishSceneBtn')?.getAttribute('aria-busy') === 'true',
          successSeen: !!window.testPublished,
          failed: /fail|cancel/i.test(document.querySelector('#statusText')?.textContent || '')
        }), client.mapOrigin);
        return { ...ui, ...host, mapNavigations: client.mapNavigations, desktopNavigations: client.desktopNavigations,
          inGame: s.gameName === GAME, gmOnline: s.transport.gmOnline,
          ready: s.ready, revision: s.projectRevision, published: s.publishedRevision,
          saved: s.persistence.saved, requested: s.persistence.requested, error: !!s.persistence.lastError,
          settled: s.settled, tokens: s.tokens.length, pending: s.transport.pendingObjectPatches };
      } catch (error) {
        return { ...host, ready: false, mapNavigations: client.mapNavigations, desktopNavigations: client.desktopNavigations,
          timeout: /timeout|exceeded/i.test(error.message), ambiguous: /strict mode/i.test(error.message) };
      }
    }));
    for (const client of clients) {
      report.baselineAtFailure.push({ login: client.login, state: await client.page.evaluate(() => ({
        path: location.pathname, room: window.rooms?.getActiveId(), notice: document.querySelector('#notice')?.textContent,
        installed: window.getInstalledApps?.().map(({ id, version }) => ({ id, version }))
      })).catch(e => ({ error: e.message })) });
      await client.page.screenshot({ path: reportPath + '.' + client.login + '.failed.png' }).catch(() => {});
    }
    throw error;
  } finally {
    for (const task of permissionTasks) task.stopped = true;
    for (const task of permissionTasks) await task.promise;
    for (const client of clients) await client.context.close();
  }
}

async function runSoak({ clients, baseURL, serverPid, report, expect, chat, roll, move }) {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const data = report.soak = { samples: [], events: [], serverPid };
  data.startedAt = Date.now();
  // Independent of the browser round trips, which may outlast a sample interval.
  let heartbeat = elapsed(), maxHarnessDelay = 0;
  const clock = setInterval(() => {
    const now = elapsed();
    maxHarnessDelay = Math.max(maxHarnessDelay, now - heartbeat - 100);
    heartbeat = now;
  }, 100);
  let pending, failure;
  async function sample() {
    const at = elapsed();
    const res = await fetch(baseURL + '/healthz/deep', { signal: AbortSignal.timeout(5000) });
    const health = await res.json();
    const latency = elapsed() - at;
    const sockets = await Promise.all(clients.map(c => c.page.evaluate(() =>
      [...window.testSockets].filter(s => s.readyState === WebSocket.OPEN).length)));
    const finished = elapsed();
    data.samples.push({ at, latency, sockets, delay: health.checks.eventLoop.maxDelayMs, status: health.status,
      harnessDelayMs: maxHarnessDelay, browserProbeMs: finished - at - latency,
      wallClockDriftMs: Date.now() - data.startedAt - finished });
    maxHarnessDelay = 0;
    assert.equal(health.processId, serverPid);
    assert.notEqual(health.status, 'failed', JSON.stringify(health.reasons));
  }
  const timer = setInterval(() => {
    if (!pending) pending = sample().catch(e => { failure ||= e; }).finally(() => { pending = null; });
  }, 2000);
  async function measure(name, fn) {
    const at = elapsed();
    await fn();
    data.events.push({ name, at, duration: elapsed() - at });
  }
  try {
    for (let tick = 0; tick < 1800; tick += 5) {
      await new Promise(resolve => setTimeout(resolve, Math.max(0, tick * 1000 - elapsed())));
      if (failure) throw failure;
      assert.ok(elapsed() - tick * 1000 < 30000, 'Load generator fell behind');
      if (tick === 600 || tick === 1200) await measure('reconnect', async () => {
        const { page, context } = clients[tick / 600];
        await context.setOffline(true);
        try {
          await page.evaluate(() => window.testSockets.forEach(s => s.close()));
          await page.waitForFunction(() => !window.TSimWebSocket.isFullySubscribed(), null, { timeout: 5000 });
        } finally { await context.setOffline(false); }
        await page.waitForFunction(() => window.TSimWebSocket.isFullySubscribed(), null, { timeout: 30000 });
      });
      if (tick % 10 === 0) await measure('move', () => move(tick % 20 ? 1 : -1));
      if (tick % 15 === 0) await measure('roll', () => roll(clients[(tick / 15) % 5], true));
      if (tick % 30 === 0) await measure('chat', chat);
      if (tick % 120 === 0) await measure('transfer', async () => {
        const { context, login } = clients[4];
        const buffer = crypto.randomBytes(33054), name = 'neutral-' + tick + '.bin';
        const upload = await context.request.post('/api/fupload?navn=' + login, {
          multipart: { path: 'Documents', file: { name, buffer, mimeType: 'application/octet-stream' } }
        });
        assert.ok(upload.ok());
        const download = await context.request.get('/terning.html?kom=FDOWNLOAD&raw=1&navn=' + login + '&path=Documents/' + name);
        assert.ok(download.ok() && buffer.equals(await download.body()));
      });
    }
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 1800000 - elapsed())));
  } finally {
    clearInterval(timer);
    clearInterval(clock);
    await pending;
    data.duration = elapsed();
  }
  if (failure) throw failure;
  assert.ok(data.samples.length >= 850);
  for (const [name, count] of Object.entries({ move: 180, roll: 120, chat: 60, transfer: 15, reconnect: 2 }))
    assert.equal(data.events.filter(e => e.name === name).length, count, name);
  for (const c of clients) assert.ok(await c.page.evaluate(() => window.TSimWebSocket.isFullySubscribed()));
  const summarize = rows => {
    const times = rows.map(r => r.latency).sort((a,b) => a-b);
    return { p95: times[Math.floor(times.length * 0.95)], maxDelay: Math.max(...rows.map(r => r.delay)),
      sockets: rows.at(-1).sockets };
  };
  data.first = summarize(data.samples.filter(r => r.at < 300000));
  data.last = summarize(data.samples.filter(r => r.at >= 1500000));
  assert.deepEqual(data.first.sockets, data.last.sockets);
  assert.ok(data.last.p95 <= Math.max(100, data.first.p95 * 2), 'Investigate rising latency');
}

module.exports = { prepare, run, assertRollRows, readStartingMap };
