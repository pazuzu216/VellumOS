'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

function sameBytes(actual, expected, label) {
  assert.equal(actual.length, expected.length, label + ': byte count');
  const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
  assert.equal(digest(actual), digest(expected), label + ': SHA-256');
}

async function desktopReady(page, expect, roomId) {
  await expect.poll(() => page.evaluate(() => ({
    room: window.rooms?.getActiveId(), ready: !!window.systemInitializationComplete
  })), { timeout: 30_000 }).toEqual({ room: roomId, ready: true });
  await page.evaluate(() => window.VellumAppHostRestoreReady);
  await expect(page.locator('#splash-screen')).toBeHidden({ timeout: 10_000 });
  await expect(page.locator('#loginUsername')).not.toBeVisible();
}

async function switchRoom(page, expect, roomId) {
  const navigation = page.waitForEvent('domcontentloaded', { timeout: 30_000 });
  await page.evaluate(id => {
    // Applying a room deliberately replaces this execution context. Observe
    // the navigation and the resulting room instead of awaiting the old page.
    window.rooms.apply(id, { fullReload: true, showProgress: false }).catch(error => {
      console.error('[candidate-room-apply]', error.message);
    });
  }, roomId);
  await navigation;
  await desktopReady(page, expect, roomId);
}

async function hostedState(page) {
  return page.evaluate(() => [...document.querySelectorAll('.app-host-panel')].map(panel => ({
    appId: panel.dataset.appId, minimized: panel.classList.contains('minimized'),
    maximized: panel.classList.contains('panel-maximized'),
    left: panel.style.left, top: panel.style.top, width: panel.style.width, height: panel.style.height
  })).sort((a, b) => Number(a.maximized) - Number(b.maximized)));
}

module.exports = async function lifecycle({ page, context, expect, checkpoint, runtime, report, generalState, restartServer }) {
  const { appId, payloads } = generalState;
  let savedLayout;
  await checkpoint('general: personal layout survives reload and separate rooms', async () => {
    await page.evaluate(async id => {
      await window.rooms.ready;
      const policy = { enabled: true, staggerMs: 0, maxRetries: 0, itemTimeoutMs: 12000, maxItems: 48 };
      await window.rooms.saveRoom({ id: 'general-layout-a', name: 'General layout A', compatSystemId: 'vellumos-general',
        startupList: ['app:' + id, 'chatPanel'],
        startupPolicy: { ...policy, windowStates: { ['app:' + id]: 'maximized', chatPanel: 'minimized' } },
        apps: { enabledManifestUrls: [], requiredManifestUrls: [] }, lock: { mode: 'off' }
      });
      await window.rooms.saveRoom({ id: 'general-layout-b', name: 'General layout B', compatSystemId: 'vellumos-general',
        startupList: ['fileManagerPanel'],
        startupPolicy: { ...policy, windowStates: { fileManagerPanel: 'minimized' } },
        apps: { enabledManifestUrls: [], requiredManifestUrls: [] }, lock: { mode: 'off' }
      });
      await window.appStorage.flush();
    }, appId);
    await switchRoom(page, expect, 'general-layout-a');
    const first = page.locator('.app-host-panel').first();
    await expect(first).toHaveClass(/panel-maximized/, { timeout: 15_000 });
    await expect(page.locator('#chatPanel')).toHaveClass(/minimized/);
    await first.locator('.btn-maximize').click();
    const header = await first.locator('.app-host-header').boundingBox();
    const beforeMove = await first.evaluate(panel => ({ left: panel.style.left, top: panel.style.top }));
    await page.mouse.move(header.x + 90, header.y + 14);
    await page.mouse.down();
    await page.mouse.move(header.x + 160, header.y + 64, { steps: 8 });
    await page.mouse.up();
    const moved = await first.evaluate(panel => ({ left: panel.style.left, top: panel.style.top }));
    assert.notDeepEqual(moved, beforeMove, 'Actual mouse drag must change the window position');
    // The tall audiobook window extends below this viewport after dragging.
    // Use its visible upper-left edge, not an off-screen lower-right handle.
    const resize = await first.locator('.resize-nw').boundingBox();
    const beforeResize = await first.evaluate(panel => ({ width: panel.style.width, height: panel.style.height }));
    await page.mouse.move(resize.x + resize.width / 2, resize.y + resize.height / 2);
    await page.mouse.down();
    await page.mouse.move(resize.x + resize.width / 2 + 60, resize.y + resize.height / 2 + 60, { steps: 8 });
    await page.mouse.up();
    assert.notDeepEqual(await first.evaluate(panel => ({ width: panel.style.width, height: panel.style.height })), beforeResize);
    await first.locator('.btn-minimize').click();
    await page.evaluate(id => {
      const app = window.getInstalledApps().find(app => app.id === id);
      window.createAppHostInstance(app);
    }, appId);
    const second = page.locator('.app-host-panel').last();
    await expect(second).toBeVisible({ timeout: 10_000 });
    await second.locator('.btn-maximize').click();
    await page.evaluate(async () => { window.saveAllDesktopState(); await window.appStorage.flush(); });
    savedLayout = await hostedState(page);
    assert.equal(savedLayout.length, 2);
    assert.equal(savedLayout[0].minimized, true);
    assert.equal(savedLayout[1].maximized, true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await desktopReady(page, expect, 'general-layout-a');
    await page.evaluate(() => window.runStartupApps());
    assert.deepEqual(await hostedState(page), savedLayout);
    for (let round = 1; round <= 10; round++) {
      await switchRoom(page, expect, 'general-layout-b');
      await expect(page.locator('#fileManagerPanel')).toHaveClass(/minimized/, { timeout: 15_000 });
      await expect(page.locator('.app-host-panel')).toHaveCount(0);
      await switchRoom(page, expect, 'general-layout-a');
      await page.evaluate(() => window.runStartupApps());
      assert.deepEqual(await hostedState(page), savedLayout);
    }
    return { rooms: 2, roundTrips: 10, windows: 2, mouseDrag: true, mouseResize: true, reload: true };
  });

  const protectedFiles = ['home/release/characters/hero.json', 'home/release/maps/map.json'];
  const protectedText = JSON.stringify({ userOwned: true, value: 'must survive recovery' });
  await checkpoint('general: Recovery Center repairs cache errors without deleting user files', async () => {
    await page.evaluate(async ({ protectedFiles, protectedText }) => {
      for (const name of protectedFiles) await window.virtualFS.write(name, protectedText, 'release-check', 'application/json');
      await window.virtualFS.write('tmp/debug-cache/general-recovery.json', 'regenerable', 'release-check', 'text/plain');
      window.appStorage.setItem('general-protected-note', protectedText);
      await window.appStorage.flush();
      const cache = await caches.open('general-protected-user-cache');
      await cache.put('/general-protected-note', new Response(protectedText));
      window.__releaseOriginalCacheKeys = Cache.prototype.keys;
      window.__releaseFailedCacheReads = 0;
      Cache.prototype.keys = function () {
        window.__releaseFailedCacheReads++;
        return Promise.reject(new DOMException('Operation too large.', 'OperationError'));
      };
      window.toggleRecoveryCenterPanel(true);
    }, { protectedFiles, protectedText });
    try {
      const cleanup = page.locator('#rcStorageCleanupBtn');
      await expect(cleanup).toBeVisible();
      await cleanup.click();
      await expect.poll(() => page.evaluate(() => window.storageHealth.getStatus().lastCleanup?.reason), { timeout: 30_000 }).toBe('recovery-center');
      await expect(cleanup).toBeEnabled({ timeout: 10_000 });
      assert.equal(await page.evaluate(() => window.storageHealth.getStatus().lastCleanup.protectedDataDeleted), 0);
      const content = await page.evaluate(async names => {
        const files = [];
        for (const name of names) {
          const file = await window.virtualFS.read(name, null);
          files.push(file.data !== undefined ? file.data : file.content);
        }
        return { files, note: window.appStorage.getItem('general-protected-note'),
          cached: await (await (await caches.open('general-protected-user-cache')).match('/general-protected-note')).text(),
          apps: window.getInstalledApps().map(app => app.id) };
      }, protectedFiles);
      assert.deepEqual(content.files, protectedFiles.map(() => protectedText));
      assert.equal(content.note, protectedText);
      assert.equal(content.cached, protectedText);
      assert.ok(content.apps.includes(appId));
      return { protectedFiles: protectedFiles.length, protectedDataDeleted: 0, cacheFault: 'OperationError', completed: true };
    } finally {
      await page.evaluate(() => {
        Cache.prototype.keys = window.__releaseOriginalCacheKeys;
        window.toggleRecoveryCenterPanel(false);
      });
    }
  });

  await checkpoint('general: Recovery Center repairs full localStorage and preserves inline data', async () => {
    const fill = await page.evaluate(() => {
      const original = 'inline image must remain';
      localStorage.setItem('coc_keeper_handouts', JSON.stringify([
        { id: 'release-server', storageMode: 'server-link', serverPath: 'public_html/handouts/library/release/image.png' },
        { id: 'release-inline', storageMode: 'legacy-inline' }
      ]));
      localStorage.setItem('coc_handout_img_release-inline', original);
      localStorage.setItem('coc_handout_img_release-server', 's'.repeat(2 * 1024 * 1024));
      const value = 'p'.repeat(64 * 1024);
      let count = 0, errorName;
      try {
        for (; count < 160; count++) localStorage.setItem('general-protected-fill-' + count, value);
      } catch (error) { errorName = error.name; }
      window.toggleRecoveryCenterPanel(true);
      return { count, errorName, previousCleanupAt: window.storageHealth.getStatus().lastCleanup?.finishedAt || 0 };
    });
    assert.equal(fill.errorName, 'QuotaExceededError', 'Negative control must actually exhaust this test origin');
    try {
      await page.locator('#rcStorageCleanupBtn').click();
      await expect.poll(() => page.evaluate(() => window.storageHealth.getStatus().lastCleanup?.finishedAt || 0), { timeout: 30_000 }).toBeGreaterThan(fill.previousCleanupAt);
      await expect(page.locator('#rcStorageCleanupBtn')).toBeEnabled({ timeout: 10_000 });
      const cleanup = await page.evaluate(() => window.storageHealth.getStatus().lastCleanup);
      assert.match(cleanup.reason, /^recovery-center(?:-localstorage)?$/);
      assert.equal(cleanup.localStorage.writable, true);
      assert.equal(cleanup.protectedDataDeleted, 0);
      const result = await page.evaluate(count => {
        localStorage.setItem('general-writable-probe', 'ok');
        const preserved = Array.from({ length: count }, (_, index) => localStorage.getItem('general-protected-fill-' + index));
        return { inline: localStorage.getItem('coc_handout_img_release-inline'),
          serverPreview: localStorage.getItem('coc_handout_img_release-server'), preserved,
          writable: localStorage.getItem('general-writable-probe'), note: window.appStorage.getItem('general-protected-note') };
      }, fill.count);
      assert.equal(result.inline, 'inline image must remain');
      assert.equal(result.serverPreview, null);
      assert.equal(result.preserved.length, fill.count);
      for (const value of result.preserved) assert.equal(value, 'p'.repeat(64 * 1024));
      assert.equal(result.writable, 'ok');
      assert.equal(result.note, protectedText);
      return { actualQuotaError: true, preservedEntries: fill.count, writable: true };
    } finally {
      // Remove only this run's synthetic pressure, never an entire storage area.
      await page.evaluate(count => {
        for (let i = 0; i < count; i++) localStorage.removeItem('general-protected-fill-' + i);
        window.toggleRecoveryCenterPanel(false);
      }, fill.count);
    }
  });

  await checkpoint('general: controlled server restart retains session, files and personal state', async () => {
    await page.waitForFunction(() => window.TSimWebSocket?.isFullySubscribed(), null, { timeout: 30_000 });
    const lifecycle = await restartServer();
    await page.waitForFunction(() => window.TSimWebSocket?.isFullySubscribed(), null, { timeout: 30_000 });
    await expect(page.locator('#loginUsername')).not.toBeVisible();
    for (const payload of payloads) {
      const response = await context.request.get('/terning.html?kom=FDOWNLOAD&raw=1&navn=candidate-user&path=' + encodeURIComponent('release-media/' + payload.name));
      assert.equal(response.status(), 200, 'Authenticated download status for ' + payload.name + ': ' + (response.ok() ? 'ok' : (await response.text()).slice(0, 160)));
      sameBytes(await response.body(), payload.buffer, 'Authenticated download ' + payload.name);
      sameBytes(fs.readFileSync(path.join(runtime, 'users/candidate-user/release-media', payload.name)), payload.buffer, 'Disk file ' + payload.name);
    }
    assert.equal(JSON.parse(fs.readFileSync(path.join(runtime, 'users/candidate-user/release-media/.audiobook-player-vellum.json'), 'utf8')).skipTime, 5);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await desktopReady(page, expect, 'general-layout-a');
    assert.deepEqual(await hostedState(page), savedLayout);
    assert.equal(await page.evaluate(() => window.appStorage.getUser()), 'candidate-user');
    assert.equal(await page.evaluate(() => window.appStorage.getItem('general-protected-note')), protectedText);
    return { ...lifecycle, files: payloads.length, reauthenticated: false, websocketReconnected: true };
  });
  report.missingCoverage = report.missingCoverage.filter(item => !['file persistence after server restart', 'layout/update/recovery'].includes(item));
  report.missingCoverage.push('candidate update with existing cache and rejected candidate integrity');
};

module.exports.sameBytes = sameBytes;
module.exports.desktopReady = desktopReady;
module.exports.switchRoom = switchRoom;
