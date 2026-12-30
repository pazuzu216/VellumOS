'use strict';

const assert = require('node:assert/strict');

module.exports = async function updates({ page, expect, checkpoint, report, updateFixture }) {
  const previous = await page.evaluate(() => window.VELLUM_BUILD.id);
  const note = 'User note must survive both a valid update and an invalid candidate';
  await checkpoint('general: existing service-worker cache and protected data', async () => {
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 30_000 });
    await expect.poll(() => page.evaluate(async () => (await window.getVellumServiceWorkerUpgradeStatus()).activeBuildId), { timeout: 30_000 }).toBe(previous);
    await page.evaluate(async note => {
      window.appStorage.setItem('general-update-protected-note', note);
      await window.appStorage.flush();
      const cache = await caches.open('general-update-protected-cache');
      await cache.put('/general-update-note', new Response(note));
    }, note);
    return { build: previous };
  });
  const accepted = updateFixture.variants[0], rejected = updateFixture.variants[1];
  report.updateFixtures = updateFixture.variants;
  await checkpoint('general: verified update with existing cache and same login', async () => {
    updateFixture.next();
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
    const ready = page.locator('#vellumUpdateReady');
    await expect(ready).toHaveAttribute('data-build-id', accepted.id, { timeout: 30_000 });
    await ready.locator('.vellum-update-apply').click();
    await page.waitForFunction(id => window.VELLUM_BUILD?.id === id && window.systemInitializationComplete, accepted.id, { timeout: 30_000 });
    await expect(page.locator('html')).toHaveAttribute('data-release-fixture', 'accepted');
    await expect(page.locator('#loginUsername')).not.toBeVisible();
    const status = await page.evaluate(() => window.getVellumServiceWorkerUpgradeStatus());
    assert.equal(status.activeBuildId, accepted.id);
    assert.equal(status.currentWorkerBuildId, accepted.id);
    assert.equal(status.verifiedAssets, status.totalAssets);
    assert.ok(status.totalAssets > 0);
    await expect(page.locator('#vellumUpgradeIncident')).toHaveCount(0);
    return { previous, active: accepted.id, verifiedAssets: status.verifiedAssets, reauthenticated: false };
  });
  await checkpoint('general: corrupt candidate is rejected while working build stays active', async () => {
    updateFixture.next();
    // Browser update() may reject when the real worker rejects installation.
    // Only an observed integrity failure below counts as the expected result.
    await page.evaluate(async () => {
      try { await (await navigator.serviceWorker.getRegistration()).update(); }
      catch (error) { window.__releaseRejectedUpdateError = String(error.message || error); }
    });
    await expect.poll(() => page.evaluate(async () => {
      const status = await window.getVellumServiceWorkerUpgradeStatus();
      return { failed: status.failedBuildId, code: status.lastError?.code, asset: status.lastError?.asset };
    }), { timeout: 30_000 }).toEqual({ failed: rejected.id, code: 'INTEGRITY_MISMATCH', asset: 'index.html' });
    assert.ok(updateFixture.rejectedRequests() > 0, 'Negative control must reach the corrupted candidate asset');
    const status = await page.evaluate(() => window.getVellumServiceWorkerUpgradeStatus());
    assert.equal(status.activeBuildId, accepted.id);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.systemInitializationComplete, null, { timeout: 30_000 });
    assert.equal(await page.evaluate(() => window.VELLUM_BUILD.id), accepted.id);
    await expect(page.locator('html')).toHaveAttribute('data-release-fixture', 'accepted');
    await expect(page.locator('#loginUsername')).not.toBeVisible();
    const preserved = await page.evaluate(async () => ({
      note: window.appStorage.getItem('general-update-protected-note'),
      cached: await (await (await caches.open('general-update-protected-cache')).match('/general-update-note')).text()
    }));
    assert.deepEqual(preserved, { note, cached: note });
    return { rejected: rejected.id, active: accepted.id, corruptRequests: updateFixture.rejectedRequests(), protectedDataPreserved: true };
  });
  report.missingCoverage = report.missingCoverage.filter(item => item !== 'layout/update/recovery');
  report.missingCoverage.push('layout and recovery in this update-only run');
};
