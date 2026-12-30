#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { spawn, execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const assert = require('node:assert/strict');

const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const manager = 'packages/server/legacy/sheet/4/coc/225/js/ui/window-manager.js';
const errorText = error => String(error.message || error).replace(/\u001b\[[0-9;]*m/g, '')
  .replace(/^.*(?:cookie:|authorization:|x-tsim-control-token:).*$/gim, '[redacted credential header]');
async function freePort() {
  // This host's OS-assigned range includes Fetch-forbidden ports such as NFS 2049.
  for (let attempt = 0; attempt < 32; attempt++) {
    const server = net.createServer();
    try {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(crypto.randomInt(20000, 60000), '127.0.0.1', resolve); });
      const port = server.address().port;
      await new Promise(resolve => server.close(resolve));
      return port;
    } catch (error) { if (error.code !== 'EADDRINUSE') throw error; }
  }
  throw new Error('No unused high test port found');
}

async function main() {
  const options = {};
  for (const argument of process.argv.slice(2)) {
    const match = argument.match(/^--(root|legacy-root|report|channel)=(.+)$/);
    assert.ok(match && !Object.hasOwn(options, match[1]), 'Unknown or duplicate option');
    options[match[1]] = match[2];
  }
  assert.ok(options.root && options.report, 'Use --root=<installed-source> --report=<new-external-file>');
  assert.ok(!options.channel || options.channel === 'msedge');
  const root = fs.realpathSync(options.root), reportFile = path.resolve(options.report);
  const legacyRoot = fs.realpathSync(options['legacy-root'] || path.join(root, 'packages/server/legacy'));
  const clientRoot = path.resolve(legacyRoot, '../../..');
  const clientManifestFile = path.join(clientRoot, 'vellumos-release.json');
  assert.ok(fs.existsSync(clientManifestFile), 'Use an exported client with a matching integrity manifest, not stale generated source assets');
  const clientManifest = JSON.parse(fs.readFileSync(clientManifestFile));
  assert.ok(path.relative(root, reportFile).startsWith('..' + path.sep), 'Keep test artifacts outside the input checkout');
  assert.equal(fs.existsSync(reportFile), false, 'Never overwrite evidence');
  const stat = fs.statfsSync(root);
  assert.ok(stat.bavail * stat.bsize > 5 * 1024 ** 3, 'Keep the 5 GiB disk reserve');
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  const runtime = fs.mkdtempSync(path.join(path.dirname(reportFile), 'browser-runtime-'));
  const managerFile = path.join(clientRoot, manager);
  const source = fs.readFileSync(managerFile);
  assert.equal(digest(source), clientManifest.files[manager], 'Client manager differs from its export');
  const toolHash = digest(fs.readFileSync(__filename));
  const playerPort = await freePort();
  let gmPort = await freePort();
  while (gmPort === playerPort) gmPort = await freePort();
  const password = 'Aa1-' + crypto.randomBytes(24).toString('hex');
  const controlToken = crypto.randomBytes(24).toString('hex');
  const configFile = path.join(runtime, 'config.json');
  execFileSync(process.execPath, [path.join(root, 'scripts/setup-tsim.cjs'), '--config=' + configFile,
    '--profile=general', '--player-port=' + playerPort, '--gm-port=' + gmPort,
    '--non-interactive', '--gm-password-env=PROFILE_TEST_PASSWORD'], {
    cwd: root, env: { ...process.env, PROFILE_TEST_PASSWORD: password }, stdio: 'pipe', windowsHide: true
  });
  const config = JSON.parse(fs.readFileSync(configFile));
  config.legacyRoot = path.relative(runtime, legacyRoot);
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n');
  for (const name of ['dataRoot', 'usersRoot']) {
    assert.ok(!path.relative(runtime, path.resolve(runtime, config[name])).startsWith('..'), 'Runtime path escaped: ' + name);
  }
  const profileFile = path.resolve(runtime, config.usersRoot, 'candidate-user/.config/VellumOS/browser/browser-profile.enc.json');
  const localRequire = createRequire(path.join(root, 'package.json'));
  const { chromium, request, expect } = localRequire('playwright/test');
  const report = { schema: 'vellumos-browser-profile-ui-v1', status: 'running', node: process.version,
    testPorts: { playerPort, gmPort },
    browserChannel: options.channel || 'chromium', managerSha256: digest(source),
    clientBuild: clientManifest.versions.vellumosBuild, toolSha256: toolHash,
    checkpoints: [], clientEvents: [], observedBrowserContexts: 0, maximumSimultaneousBrowserClients: 1,
    missingCoverage: ['historical unavailable-key contents', 'physical remote/mobile/Pi clients'] };
  const log = fs.createWriteStream(reportFile + '.server.log', { flags: 'wx' });
  const child = spawn(process.execPath, ['-r', './room-manifest-overwrite-shim.cjs', '-r', 'ts-node/register/transpile-only',
    '-r', 'tsconfig-paths/register', 'src/index.ts'], {
    cwd: path.join(root, 'packages/server'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, TSIM_CONFIG_PATH: configFile, TSIM_DUAL_PORT_MODE: 'true', TSIM_CONTROL_TOKEN: controlToken, TSIM_SKIP_AUTO_START: 'false' }
  });
  let exited = false, exitCode, browser, context, page, admin, phase = 'startup';
  child.once('exit', code => { exited = true; exitCode = code; });
  child.once('error', error => { exited = true; exitCode = error.message; });
  const readers = [child.stdout, child.stderr].map(input => readline.createInterface({ input }));
  for (const reader of readers) reader.on('line', line => log.write(line.replace(/sessionID=[^,\s]+/gi, 'sessionID=[redacted]') + '\n'));
  const origin = 'http://127.0.0.1:' + playerPort;
  async function checkpoint(name, action, deadline = 60000) {
    phase = name;
    const start = performance.now(); let timer;
    try {
      const detail = await Promise.race([action(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(name + ' exceeded ' + deadline + 'ms')), deadline); })]);
      report.checkpoints.push({ name, status: 'passed', durationMs: Math.round(performance.now() - start), detail });
      console.log('[browser-profile] passed: ' + name);
      return detail;
    } catch (error) {
      report.checkpoints.push({ name, status: 'failed', durationMs: Math.round(performance.now() - start), error: errorText(error).slice(0, 2000) });
      throw error;
    } finally { clearTimeout(timer); }
  }
  async function newContext() {
    context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 1000 } });
    report.observedBrowserContexts++;
    context.setDefaultTimeout(10000);
    page = await context.newPage();
    const client = report.observedBrowserContexts;
    page.on('crash', () => report.clientEvents.push({ client, event: 'crash' }));
    page.on('pageerror', error => { if (report.clientEvents.length < 40) report.clientEvents.push({ client, event: 'pageerror', message: errorText(error).slice(0, 600) }); });
    let managerSeen = false;
    page.on('response', response => {
      if (new URL(response.url()).pathname.endsWith('/js/ui/window-manager.js')) managerSeen = true;
    });
    await page.goto('/login.html?launch=vellumos');
    await page.locator('#loginUsername').fill('candidate-user');
    await page.locator('#loginPassword').fill(password);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await page.waitForURL(/\/sheet\/4\/coc\/225\//, { timeout: 90000 });
    await page.waitForFunction(() => window.systemInitializationComplete === true && !!window.loginManager?.getChatE2eeSeed(), null, { timeout: 90000 });
    await expect(page.locator('#splash-screen')).toBeHidden();
    assert.equal(managerSeen, true);
    assert.equal(await page.evaluate(() => window.VELLUM_BUILD?.id), clientManifest.versions.vellumosBuild);
    const served = await context.request.get('/sheet/4/coc/225/js/ui/window-manager.js', { headers: { 'accept-encoding': 'identity' } });
    assert.equal(digest(await served.body()), digest(source));
  }
  async function openBrowser() {
    if (!await page.locator('#webBrowserPanel').isVisible()) await page.keyboard.press('Control+Shift+B');
    await expect(page.locator('#webBrowserPanel')).toBeVisible();
  }
  async function addBookmark(url) {
    await page.locator('#webBrowserAddress').fill(url);
    await page.locator('#webBrowserAddress').press('Enter');
    await page.locator('#webBrowserActionsToggle').click();
    await page.locator('#webBrowserBookmarkToggle').click();
  }
  async function idle() {
    await page.waitForFunction(() => !webBrowserState.profileSaveTimer && !webBrowserState.profileSaveInFlight, null, { timeout: 10000 });
  }
  const semantic = value => JSON.stringify({ version: value.version, history: value.history,
    index: value.index, bookmarks: value.bookmarks, profileVfsPath: value.profileVfsPath });
  try {
    await checkpoint('isolated General server and ordinary account', async () => {
      const start = Date.now();
      while (Date.now() - start < 90000) {
        assert.equal(exited, false, 'Test server exited: ' + exitCode);
        try { if ((await fetch(origin + '/healthz', { signal: AbortSignal.timeout(1000) })).ok) break; } catch (_) {}
        await pause(200);
      }
      assert.ok((await fetch(origin + '/healthz')).ok);
      admin = await request.newContext({ baseURL: 'http://127.0.0.1:' + gmPort });
      assert.ok((await admin.post('/terning.html?kom=LOGIN', { data: { username: 'SL', password } })).ok());
      assert.ok((await admin.post('/terning.html?kom=USERADD&navn=SL', { data: { username: 'candidate-user', password, role: 'PLAYER' } })).ok());
      const profile = await (await fetch(origin + '/api/vellumos/runtime-profile')).json();
      assert.equal(profile.id, 'general');
      return { profile: profile.id, ordinaryAccountRole: 'PLAYER' };
    }, 90000);
    browser = await chromium.launch({ headless: true, ...(options.channel ? { channel: options.channel } : {}) });
    let expected, originalCipher, originalSeedHash;
    await checkpoint('create known bookmarks through the real UI and HTTP storage', async () => {
      await newContext(); await openBrowser();
      await addBookmark('about:blank#profile-first');
      await addBookmark('about:blank#profile-second');
      await expect.poll(() => fs.existsSync(profileFile)).toBe(true); await idle();
      const encrypted = JSON.parse(fs.readFileSync(profileFile, 'utf8'));
      expected = await page.evaluate(async payload => JSON.parse(await decryptWebBrowserProfilePayload(payload, getWebBrowserProfileSeedInfo().seed)), encrypted.payload);
      assert.equal(expected.bookmarks.length, 2);
      assert.ok(expected.history.includes('about:blank#profile-first') && expected.history.includes('about:blank#profile-second'));
      originalSeedHash = await page.evaluate(async () => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(getWebBrowserProfileSeedInfo().seed)))).join(','));
      originalCipher = fs.readFileSync(profileFile);
      return { bookmarks: expected.bookmarks.length, history: expected.history.length, savedBytes: originalCipher.length };
    });
    await checkpoint('restore stored contents after cold local profile-cache reload', async () => {
      // Only the synthetic profile's local cache is evicted; its login/key state stays.
      await page.evaluate(async () => { appStorage.removeItem('coc_web_browser_state'); await appStorage.flush(); });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.systemInitializationComplete === true && !!window.loginManager?.getChatE2eeSeed(), null, { timeout: 90000 });
      await expect(page.locator('#splash-screen')).toBeHidden(); await openBrowser();
      const reloadedSeedHash = await page.evaluate(async () => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(getWebBrowserProfileSeedInfo().seed)))).join(','));
      assert.equal(reloadedSeedHash, originalSeedHash, 'A different key cannot prove same-key profile restoration');
      await expect.poll(() => page.evaluate(() => webBrowserState.bookmarks.length), { timeout: 10000 }).toBe(2);
      const restored = await page.evaluate(() => buildWebBrowserProfileSnapshot());
      assert.equal(semantic(restored), semantic(expected), 'Stored profile contents did not survive cold cache');
      await idle(); assert.equal(digest(fs.readFileSync(profileFile)), digest(originalCipher), 'An unchanged profile should not be rewritten');
      await page.locator('#webBrowserActionsToggle').click(); await page.locator('#webBrowserManageProfile').click();
      await expect(page.locator('#webBrowserManagerBookmarkList .wbm-item')).toHaveCount(2);
      await page.screenshot({ path: reportFile + '.restored.png' });
      await page.locator('#closeWebBrowserManager').click();
      return { semanticMatch: true, encryptedFileUnchanged: true, sameKey: true };
    });
    let wrongCipher, wrongPayload;
    await checkpoint('prepare isolated unavailable-key fixture', async () => {
      const fixture = await page.evaluate(async snapshot => ({ version: 1, kind: 'vellumos-web-browser-profile', user: 'candidate-user',
        savedAt: snapshot.updatedAt, payload: await encryptWebBrowserProfilePayload(JSON.stringify(snapshot), 'synthetic-unavailable-key-' + crypto.randomUUID()) }), expected);
      await context.close();
      assert.ok(profileFile.startsWith(runtime + path.sep), 'Fixture must be inside this test runtime');
      wrongCipher = Buffer.from(JSON.stringify(fixture)); fs.writeFileSync(profileFile, wrongCipher);
      wrongPayload = fixture.payload;
      return { syntheticFixtureOnly: true, bytes: wrongCipher.length };
    });
    await checkpoint('wrong key preserves server bytes after an actual UI edit', async () => {
      await newContext(); await openBrowser();
      const rejected = await page.evaluate(async payload => {
        try { await decryptWebBrowserProfilePayload(payload, getWebBrowserProfileSeedInfo().seed); return false; }
        catch (_) { return true; }
      }, wrongPayload);
      assert.equal(rejected, true, 'The negative fixture must actually have an unavailable key');
      await addBookmark('about:blank#unsaved-local-change');
      await expect(page.locator('#webBrowserStatus')).toContainText('existing file', { timeout: 10000 });
      await idle();
      assert.equal(digest(fs.readFileSync(profileFile)), digest(wrongCipher), 'Wrong-key edit overwrote the existing profile');
      await expect(page.locator('#webBrowserStatus')).toContainText('not saved');
      await page.screenshot({ path: reportFile + '.blocked.png' });
      return { serverBytesUnchanged: true, visibleSaveWarning: true, unavailableKeyConfirmed: true };
    });
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.primaryFailure = { phase, message: errorText(error).slice(0, 3000) }; process.exitCode = 1;
    report.finalPage = page ? { closed: page.isClosed(), path: new URL(page.url()).pathname } : null;
    if (page && !page.isClosed()) {
      report.profileAtFailure = await page.evaluate(() => ({
        namespace: appStorage.getUser(), status: webBrowserState.profileAccess?.status,
        providerReady: virtualFS.isProviderPath(webBrowserState.profileVfsPath),
        timerPending: !!webBrowserState.profileSaveTimer, writePending: !!webBrowserState.profileSaveInFlight,
        bookmarks: webBrowserState.bookmarks.length, history: webBrowserState.history.length,
        warning: !!webBrowserState.profileSaveWarning
      })).catch(() => null);
      await page.screenshot({ path: reportFile + '.failed.png' }).catch(() => {});
      report.visibleDialogs = await page.locator('.custom-dialog-overlay:visible').allTextContents().catch(() => []);
    }
  } finally {
    try { if (browser) await browser.close(); if (admin) await admin.dispose(); }
    catch (error) { report.status = 'failed'; report.closeFailure = error.message; process.exitCode = 1; }
    try {
      await checkpoint('controlled test-server shutdown', async () => {
        const response = await fetch(origin + '/api/internal/graceful-shutdown', { method: 'POST',
          headers: { 'content-type': 'application/json', 'x-tsim-control-token': controlToken }, body: JSON.stringify({ reason: 'browser-profile-control' }), signal: AbortSignal.timeout(5000) });
        assert.equal(response.status, 202);
        const start = Date.now(); while (!exited && Date.now() - start < 15000) await pause(100);
        assert.equal(exited, true); assert.equal(exitCode, 0); return { accepted: 202, processExited: true };
      }, 20000);
    } catch (error) {
      report.status = 'failed'; report.shutdownFailure = error.message; process.exitCode = 1;
      if (!exited) { const done = new Promise(resolve => child.once('exit', resolve)); child.kill(); await done; }
    }
    for (const reader of readers) reader.close(); await new Promise(resolve => log.end(resolve));
    report.sourceChangedDuringRun = digest(fs.readFileSync(managerFile)) !== digest(source) || digest(fs.readFileSync(__filename)) !== toolHash;
    if (report.sourceChangedDuringRun) { report.status = 'invalid'; process.exitCode = 1; }
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ status: report.status, clientSourceCommit: report.clientSourceCommit, checkpoints: report.checkpoints,
      primaryFailure: report.primaryFailure, report: reportFile }, null, 2));
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
