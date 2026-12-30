'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

function wave() {
  const samples = 8000 * 3, bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36);
  bytes.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) bytes.writeInt16LE(Math.round(4000 * Math.sin(2 * Math.PI * 440 * i / 8000)), 44 + i * 2);
  return bytes;
}

function fixtureBytes(name, length, seed) {
  return seed ? crypto.createHash('shake256', { outputLength: length }).update(seed + '\0' + name).digest()
    : crypto.randomBytes(length);
}

module.exports = async function generalChecks({ page, context, expect, checkpoint, runtime, report, root, fixtureSeed }) {
  const manifest = path.join(root, 'packages/server/legacy/apps/audiobook-player-vellum/manifest.json');
  const expectedVersion = JSON.parse(fs.readFileSync(manifest, 'utf8').replace(/^\uFEFF/, '')).version;
  if (!expectedVersion) throw new Error('Missing audiobook version in candidate manifest');
  const audio = wave();
  const payloads = [
    { name: 'neutral-small.bin', mimeType: 'application/octet-stream', buffer: fixtureBytes('small', 33054, fixtureSeed) },
    { name: 'neutral-large.bin', mimeType: 'application/octet-stream', buffer: fixtureBytes('large', 2 * 1024 ** 2, fixtureSeed) },
    { name: 'neutral-tone.wav', mimeType: 'audio/wav', buffer: audio }
  ];
  report.generalFixtures = payloads.map(file => ({ name: file.name, bytes: file.buffer.length,
    sha256: crypto.createHash('sha256').update(file.buffer).digest('hex') }));
  await checkpoint('general: Device to Remote copy through File Manager', async () => {
    await page.waitForFunction(() => !!window.serverFiles && !!window.fileManager);
    await page.evaluate(() => window.serverFiles.mkdir('release-media'));
    await page.locator('.fm-pane[data-pane="left"]').click();
    await page.locator('.fm-pane-mode[data-pane="left"]').selectOption('local');
    await page.locator('.fm-pane-mode[data-pane="right"]').selectOption('server');
    const folder = page.locator('.fm-pane[data-pane="right"] .fm-pane-entries').getByText('release-media', { exact: true });
    await folder.dblclick();
    await page.locator('.fm-pane[data-pane="left"]').click();
    await page.locator('.fm-file-input').setInputFiles(payloads);
    for (const payload of payloads) await expect(page.locator('.fm-pane[data-pane="left"] .fm-pane-entries')).toContainText(payload.name);
    const requests = [], responses = [];
    page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/fupload') requests.push(request); });
    page.on('response', response => { if (response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/fupload') responses.push(response); });
    await page.locator('.fm-fn[data-fn="5"]').click();
    await expect.poll(() => responses.length, { timeout: 15_000 }).toBe(payloads.length);
    await expect(page.locator('.fm-progress-overlay')).toBeHidden({ timeout: 15_000 });
    assert.equal(requests.length, payloads.length, 'No hidden retry or duplicate upload');
    for (const response of responses) assert.equal(response.status(), 200);
    const origin = new URL(page.url()).origin;
    for (const request of requests) assert.equal(new URL(request.url()).origin, origin);
    for (const payload of payloads) {
      const saved = path.join(runtime, 'users/candidate-user/release-media', payload.name);
      await expect.poll(() => fs.existsSync(saved), { timeout: 10_000 }).toBe(true);
      assert.deepEqual(fs.readFileSync(saved), payload.buffer, 'Uploaded bytes differ: ' + payload.name);
    }
    report.missingCoverage = report.missingCoverage.filter(item => item !== 'file copy/persistence');
    report.missingCoverage.push('file persistence after server restart');
    return { files: payloads.map(file => ({ name: file.name, bytes: file.buffer.length })), sameOrigin: true };
  });

  let appId, frame;
  await checkpoint('general: install Audiobook Player from App Store', async () => {
    await page.locator('#fileManagerPanel .btn-close').click();
    await expect(page.locator('#fileManagerPanel')).toBeHidden();
    await page.locator('#desktopIcons .desktop-icon[data-action-id="toggleAppStorePanel"]').dblclick();
    const row = page.locator('#asAppList .am-app-row').filter({ has: page.locator('.am-app-name', { hasText: 'Audiobook Player for Vellum' }) });
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row.getByRole('button', { name: 'Install', exact: true }).click();
    await page.getByRole('button', { name: 'Install and Allow', exact: true }).click();
    await expect(row.getByRole('button', { name: 'Reinstall', exact: true })).toBeVisible({ timeout: 30_000 });
    appId = await page.evaluate(async version => {
      const app = window.getInstalledApps().find(item => String(item.manifestUrl || '').includes('/audiobook-player-vellum/manifest.json'));
      if (!app) throw new Error('Audiobook app is absent after UI installation');
      if (app.version !== version) throw new Error('Installed audiobook version differs from candidate');
      await window.launchInstalledApp({ id: app.id });
      return app.id;
    }, expectedVersion);
    const iframe = page.locator('.app-host-panel').filter({ has: page.locator('iframe.app-host-frame') }).filter({ hasText: 'Audiobook' }).last().locator('iframe.app-host-frame');
    await expect(iframe).toBeVisible({ timeout: 30_000 });
    frame = await (await iframe.elementHandle()).contentFrame();
    await expect(frame.locator('#selectDirectoryBtn')).toBeVisible({ timeout: 10_000 });
    return { appId };
  });

  await checkpoint('general: actual server audio playback and byte ranges', async () => {
    await frame.locator('#selectDirectoryBtn').click();
    await page.getByRole('radio', { name: /Open from VellumOS/ }).check();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    const dialog = page.locator('.vellum-storage-dialog').last();
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await dialog.locator('[data-mount-id="server"]').click();
    const location = dialog.locator('.server-file-location-path');
    for (let depth = 0; depth < 4 && !/^[^:]+:\/$/.test(await location.inputValue()); depth++) {
      const before = await location.inputValue();
      await dialog.locator('.server-file-btn-up').click();
      await expect(location).not.toHaveValue(before);
    }
    await expect(location).toHaveValue(/^[^:]+:\/$/);
    await dialog.locator('.server-file-row[data-raw-name="release-media/"]').dblclick();
    await expect(dialog.locator('.server-file-entries')).toContainText('neutral-tone.wav', { timeout: 10_000 });
    await dialog.getByRole('button', { name: 'Select', exact: true }).click();
    await expect(frame.locator('#fileList')).toContainText('neutral-tone.wav', { timeout: 10_000 });
    await frame.waitForFunction(() => document.querySelector('#audioPlayer').readyState >= 1, null, { timeout: 10_000 });
    if (await frame.locator('#audioPlayer').evaluate(audio => audio.paused)) await frame.locator('#playPauseBtn').click();
    await expect.poll(() => frame.locator('#audioPlayer').evaluate(audio => audio.currentTime), { timeout: 10_000 }).toBeGreaterThan(0.1);
    const src = await frame.locator('#audioPlayer').evaluate(audio => audio.currentSrc);
    assert.equal(new URL(src).origin, new URL(page.url()).origin, 'Audio must stream, not use Blob/base64');
    const range = await context.request.get(src, { headers: { Range: 'bytes=64-127' } });
    assert.equal(range.status(), 206);
    assert.equal(range.headers()['content-range'], 'bytes 64-127/' + audio.length);
    assert.match(range.headers()['content-type'], /^audio\/wav\b/);
    assert.deepEqual(await range.body(), audio.subarray(64, 128));
    await frame.locator('#audioPlayer').evaluate(audio => audio.pause());
    report.missingCoverage = report.missingCoverage.filter(item => item !== 'media playback');
    return { rangeStatus: range.status(), bytes: audio.length, streaming: true };
  });

  await checkpoint('general: installed app and saved settings survive desktop reload', async () => {
    await frame.locator('[data-skip-preset="5"]').click();
    const stateFile = path.join(runtime, 'users/candidate-user/release-media/.audiobook-player-vellum.json');
    await expect.poll(() => {
      try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')).skipTime; } catch (_) { return null; }
    }, { timeout: 10_000 }).toBe(5);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.systemInitializationComplete === true && typeof window.launchInstalledApp === 'function', null, { timeout: 90_000 });
    await expect(page.locator('#splash-screen')).toBeHidden({ timeout: 10_000 });
    await page.evaluate(async ({ id, version }) => {
      const app = window.getInstalledApps().find(app => app.id === id);
      if (!app || app.version !== version) throw new Error('Installed audiobook app was lost or changed');
      await window.launchInstalledApp({ id });
    }, { id: appId, version: expectedVersion });
    const iframe = page.locator(`.app-host-panel[data-app-id="${appId}"] iframe.app-host-frame`).last();
    await expect(iframe).toBeVisible({ timeout: 30_000 });
    const reopened = await (await iframe.elementHandle()).contentFrame();
    await expect(reopened.locator('#skipTimeInput')).toHaveValue('5', { timeout: 10_000 });
    await expect(reopened.locator('#fileList')).toContainText('neutral-tone.wav', { timeout: 10_000 });
    return { appId, skipMinutes: 5, reauthenticated: false };
  });
  return { appId, payloads };
};
module.exports.fixtureBytes = fixtureBytes;
