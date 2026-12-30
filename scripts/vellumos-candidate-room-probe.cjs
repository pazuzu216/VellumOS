'use strict';

const assert = require('node:assert/strict');
const { desktopReady, switchRoom } = require('./vellumos-candidate-general-lifecycle.cjs');

module.exports = async function roomProbe({ page, expect, checkpoint, report }) {
  let appId;
  await checkpoint('room probe: install shipped app through App Store', async () => {
    await page.locator('#fileManagerPanel .btn-close').click();
    await page.locator('#desktopIcons .desktop-icon[data-action-id="toggleAppStorePanel"]').dblclick();
    const row = page.locator('#asAppList .am-app-row').filter({ has: page.locator('.am-app-name', { hasText: 'Audiobook Player for Vellum' }) });
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.getByRole('button', { name: 'Install', exact: true }).click();
    await page.getByRole('button', { name: 'Install and Allow', exact: true }).click();
    await expect(row.getByRole('button', { name: 'Reinstall', exact: true })).toBeVisible({ timeout: 30_000 });
    appId = await page.evaluate(() => window.getInstalledApps().find(app => String(app.manifestUrl || '').includes('/audiobook-player-vellum/manifest.json'))?.id);
    assert.ok(appId);
    await page.locator('#appStorePanel .btn-close').click();
    return { appId };
  });
  await checkpoint('room probe: save two independent rooms', async () => {
    await page.evaluate(async id => {
      await window.rooms.ready;
      const startupPolicy = { enabled: true, staggerMs: 0, maxRetries: 0, itemTimeoutMs: 12000, maxItems: 48 };
      for (const room of [
        { id: 'probe-a', startupList: ['app:' + id], states: { ['app:' + id]: 'maximized' } },
        { id: 'probe-b', startupList: ['fileManagerPanel'], states: { fileManagerPanel: 'minimized' } }
      ]) await window.rooms.saveRoom({ id: room.id, name: room.id, compatSystemId: 'vellumos-general',
        startupList: room.startupList, startupPolicy: { ...startupPolicy, windowStates: room.states },
        apps: { enabledManifestUrls: [], requiredManifestUrls: [] }, lock: { mode: 'off' } });
      await window.appStorage.flush();
    }, appId);
  });
  for (const [index, roomId] of ['probe-a', 'probe-b', 'probe-a', 'probe-b', 'probe-a'].entries()) {
    await checkpoint('room probe: switch ' + (index + 1) + ' to ' + roomId, async () => {
      const start = report.browserLifecycle.length;
      await switchRoom(page, expect, roomId);
      const documents = report.browserLifecycle.slice(start).filter(event => event.type === 'document-navigation');
      assert.equal(documents.length, 1, 'One room command must cause exactly one main-document navigation');
      if (roomId === 'probe-a') {
        await expect(page.locator('.app-host-panel')).toHaveCount(1, { timeout: 15_000 });
        await expect(page.locator('.app-host-panel')).toHaveClass(/panel-maximized/);
      } else {
        await expect(page.locator('.app-host-panel')).toHaveCount(0);
        await expect(page.locator('#fileManagerPanel')).toHaveClass(/minimized/, { timeout: 15_000 });
      }
      return { roomId, documentNavigations: documents.length };
    });
  }
  await checkpoint('room probe: same-room reload retains selection', async () => {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await desktopReady(page, expect, 'probe-a');
    await expect(page.locator('.app-host-panel')).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator('.app-host-panel')).toHaveClass(/panel-maximized/);
  });
};
