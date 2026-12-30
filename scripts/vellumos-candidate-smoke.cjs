#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const readline = require('node:readline');
const assert = require('node:assert/strict');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).map(arg => {
    const match = arg.match(/^--(root|report|profile|channel|checks)=(.+)$/);
    if (!match) throw new Error('Expected --root=<clean-clone> --profile=general|vtt --report=<new-file> [--channel=msedge]');
    return [match[1], match[2]];
  }));
  assert.ok(args.root && args.report && ['general', 'vtt'].includes(args.profile));
  assert.ok(args.channel === undefined || args.channel === 'msedge', 'Supported channel: msedge; omit for Chromium');
  const soak = args.checks === 'vtt-soak';
  if (soak) {
    assert.ok(args.profile === 'vtt');
    args.checks = 'vtt-baseline';
  }
  assert.ok(args.checks === undefined ||
    (['general', 'general-lifecycle', 'general-updates', 'general-navigation'].includes(args.checks) && args.profile === 'general') ||
    (['vtt-session', 'vtt-isolated-sdk', 'vtt-baseline'].includes(args.checks) && args.profile === 'vtt'));
  const root = fs.realpathSync(args.root), reportPath = path.resolve(args.report);
  assert.ok(!fs.existsSync(reportPath), 'Never overwrite an earlier report');
  assert.ok(path.relative(root, reportPath).startsWith('..' + path.sep), 'Keep qualification artifacts outside the candidate');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'vellumos-release.json'), 'utf8'));
  assert.ok((manifest.visibility === 'public' && manifest.distribution === 'public-preview'));
  function checkBytes() {
    for (const [file, digest] of Object.entries(manifest.files)) {
      assert.equal(hash(fs.readFileSync(path.join(root, file))), digest, 'Candidate changed: ' + file);
    }
  }
  checkBytes();
  const serverRoot = path.join(root, 'packages/server');
  const runtime = fs.mkdtempSync(path.join(path.dirname(reportPath), 'candidate-' + args.profile + '-'));
  const configPath = path.join(runtime, 'config.json');
  const playerPort = await freePort();
  let gmPort = await freePort();
  while (gmPort === playerPort) gmPort = await freePort();
  const password = 'Aa1-' + crypto.randomBytes(24).toString('hex');
  const controlToken = crypto.randomBytes(24).toString('hex');
  execFileSync(process.execPath, [path.join(root, 'scripts/setup-tsim.cjs'),
    '--config=' + configPath, '--profile=' + args.profile, '--player-port=' + playerPort, '--gm-port=' + gmPort,
    '--non-interactive', '--gm-password-env=VELLUMOS_CANDIDATE_PASSWORD'], {
    cwd: root, env: { ...process.env, VELLUMOS_CANDIDATE_PASSWORD: password }, stdio: 'pipe', windowsHide: true
  });
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  config.legacyRoot = path.relative(runtime, path.join(serverRoot, 'legacy'));
  if (['vtt-session', 'vtt-isolated-sdk', 'vtt-baseline'].includes(args.checks)) require('./vellumos-candidate-vtt.cjs').configure(config);
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
  for (const key of ['legacyRoot', 'dataRoot', 'usersRoot']) {
    assert.equal(path.isAbsolute(config[key]), false, key + ' must remain relative');
    const resolved = path.resolve(runtime, config[key]);
    if (key === 'legacyRoot') assert.equal(resolved, path.join(serverRoot, 'legacy'));
    else assert.ok(!path.relative(runtime, resolved).startsWith('..'), key + ' escaped isolated runtime storage');
  }
  const requireCandidate = createRequire(path.join(root, 'package.json'));
  const { chromium, request, expect } = requireCandidate('playwright/test');
  const report = { schema: 'vellumos-candidate-smoke-v1', profile: args.profile,
    versions: manifest.versions, toolSha256: hash(fs.readFileSync(__filename)), node: process.version,
    browserChannel: args.channel || 'chromium',
    observedClients: 0, checkpoints: [], status: 'running', fullQualification: false,
    missingCoverage: ['file copy/persistence', 'media playback', 'layout/update/recovery',
      'five-client VTT session', 'remote machine', 'physical mobile and Raspberry Pi'] };
  const captureTrace = process.env.VELLUMOS_CANDIDATE_TRACE === '1';
  const captureCpu = process.env.VELLUMOS_CANDIDATE_CPU_PROFILE === '1';
  const clientCpuRate = Number(process.env.VELLUMOS_CANDIDATE_CLIENT_CPU_RATE || 1);
  assert.ok([1, 4].includes(clientCpuRate), 'Supported client CPU rates: 1 and 4');
  assert.ok(clientCpuRate === 1 || ['general-navigation', 'general-lifecycle'].includes(args.checks));
  report.manifestSha256 = hash(fs.readFileSync(path.join(root, 'vellumos-release.json')));
  report.diagnostics = { trace: captureTrace, cpuProfile: captureCpu, clientCpuRate };
  report.browserLifecycle = [];
  report.healthSamples = [];
  let phase = 'setup';
  const checkModules = ['general', 'general-lifecycle'].includes(args.checks) ? ['vellumos-candidate-general.cjs'] : [];
  if (args.checks === 'general-lifecycle') checkModules.push('vellumos-candidate-general-lifecycle.cjs');
  if (args.checks === 'general-updates') checkModules.push('vellumos-candidate-update-fixture.cjs', 'vellumos-candidate-general-updates.cjs');
  if (args.checks === 'general-navigation') checkModules.push('vellumos-candidate-room-probe.cjs', 'vellumos-candidate-general-lifecycle.cjs');
  if (['vtt-session', 'vtt-isolated-sdk'].includes(args.checks)) checkModules.push('vellumos-candidate-vtt.cjs');
  if (args.checks === 'vtt-baseline') checkModules.push('vellumos-baseline-vtt.cjs', 'vellumos-candidate-vtt.cjs');
  report.checkModuleHashes = Object.fromEntries(checkModules.map(file => [file, hash(fs.readFileSync(path.join(__dirname, file)))]));
  if (['vtt-session', 'vtt-isolated-sdk'].includes(args.checks)) require('./vellumos-candidate-vtt.cjs').prepare({ runtime });
  if (args.checks === 'vtt-baseline') require('./vellumos-baseline-vtt.cjs').prepare({ runtime });
  const log = fs.createWriteStream(reportPath + '.server.log', { flags: 'wx' });
  let server, browser, admin, page, context;
  const servers = [];
  function startServer() {
    const profileArgs = captureCpu ? ['--cpu-prof', '--cpu-prof-dir=' + runtime, '--cpu-prof-name=server-' + servers.length + '.cpuprofile'] : [];
    const child = spawn(process.execPath, [...profileArgs, '-r', './room-manifest-overwrite-shim.cjs',
      '-r', 'ts-node/register/transpile-only', '-r', 'tsconfig-paths/register', 'src/index.ts'], {
      cwd: serverRoot, env: { ...process.env, TSIM_CONFIG_PATH: configPath,
        TSIM_DUAL_PORT_MODE: 'true', TSIM_CONTROL_TOKEN: controlToken, TSIM_SKIP_AUTO_START: 'false' },
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    });
    const instance = { child, exited: false, exitCode: null };
    child.on('exit', code => { instance.exited = true; instance.exitCode = code; });
    child.on('error', error => { instance.exited = true; instance.exitCode = error.message; });
    instance.readers = [child.stdout, child.stderr].map(input => readline.createInterface({ input }));
    for (const reader of instance.readers) reader.on('line', line => {
      log.write(line.replace(/sessionID=[^,\s]+/gi, 'sessionID=[redacted]') + '\n');
    });
    servers.push(instance);
    return instance;
  }
  server = startServer();
  async function checkpoint(name, fn) {
    const start = Date.now();
    phase = name;
    console.log('[candidate] started: ' + name);
    try { const details = await fn(); report.checkpoints.push({ name, status: 'passed', durationMs: Date.now() - start, details }); }
    catch (error) { report.checkpoints.push({ name, status: 'failed', durationMs: Date.now() - start, error: error.message, stack: error.stack?.slice(0, 6000) }); throw error; }
    console.log('[candidate] passed: ' + name);
  }
  const backendURL = 'http://127.0.0.1:' + playerPort;
  let updateFixture;
  const baseURL = backendURL;
  async function sampleHealth(label) {
    try {
      const response = await fetch(baseURL + '/healthz/deep', { signal: AbortSignal.timeout(5000) });
      const health = await response.json();
      report.healthSamples.push({ label, at: Date.now(), processId: health.processId,
        startedAt: health.startedAt, status: health.status, reasons: health.reasons,
        eventLoop: health.checks?.eventLoop });
      return health;
    } catch (error) { report.healthSamples.push({ label, at: Date.now(), error: error.message }); }
  }
  async function waitForServer() {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (server.exited) throw new Error('Candidate server exited during startup: ' + server.exitCode);
      try { if ((await fetch(baseURL + '/healthz', { signal: AbortSignal.timeout(1000) })).ok) return; } catch (_) {}
      await pause(200);
    }
    throw new Error('Candidate startup exceeded 90 seconds');
  }
  async function stopServer(reason) {
    assert.equal(server.exited, false, 'Test server exited before controlled shutdown');
    const response = await fetch(baseURL + '/api/internal/graceful-shutdown', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-tsim-control-token': controlToken },
      body: JSON.stringify({ reason }), signal: AbortSignal.timeout(5000)
    });
    assert.equal(response.status, 202);
    const deadline = Date.now() + 15_000;
    while (!server.exited && Date.now() < deadline) await pause(100);
    assert.ok(server.exited, 'Test server did not exit after graceful shutdown');
    assert.equal(server.exitCode, 0);
    return server.child.pid;
  }
  async function restartServer() {
    const oldPid = await stopServer('private-release-restart-control');
    server = startServer();
    assert.notEqual(server.child.pid, oldPid);
    await waitForServer();
    await sampleHealth('immediately after restart');
    return { oldPid, newPid: server.child.pid, gracefulStatus: 202, oldExitCode: 0 };
  }
  try {
    await checkpoint('http startup', waitForServer);
    await checkpoint('actual deployment profile', async () => {
      const response = await fetch(baseURL + '/api/vellumos/runtime-profile');
      assert.equal(response.status, 200);
      const profile = await response.json();
      assert.equal(profile.id, args.profile);
      assert.equal(profile.features.vtt, args.profile === 'vtt');
      return { id: profile.id };
    });
    await checkpoint('deep health endpoint availability', async () => {
      const response = await fetch(baseURL + '/healthz/deep', { signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200);
      const health = await response.json();
      return { status: health.status, reasons: health.reasons };
    });
    admin = await request.newContext({ baseURL: 'http://127.0.0.1:' + gmPort });
    await checkpoint('administrator login and distinct ordinary account', async () => {
      const auth = await admin.post('/terning.html?kom=LOGIN', { data: { username: 'SL', password } });
      assert.ok(auth.ok(), 'Administrator login failed: ' + auth.status());
      const add = await admin.post('/terning.html?kom=USERADD&navn=SL', { data: { username: 'candidate-user', password, role: 'PLAYER' } });
      assert.ok(add.ok(), 'User creation failed: ' + add.status());
    });
    if (args.checks === 'general-updates') {
      updateFixture = await require('./vellumos-candidate-update-fixture.cjs')({ root, runtime, backendURL });
    }
    browser = await chromium.launch({ headless: true, ...(args.channel ? { channel: args.channel } : {}) });
    report.browserVersion = browser.version();
    if (args.profile === 'vtt' && !args.checks) {
      await checkpoint('ordinary VTT login reaches the lobby', async () => {
        const lobby = await browser.newContext({ baseURL });
        try {
          const tab = await lobby.newPage();
          await tab.goto('/login.html?launch=vtt');
          await tab.locator('#loginUsername').fill('candidate-user');
          await tab.locator('#loginPassword').fill(password);
          await tab.locator('input[name="launchTarget"][value="vtt"]').check();
          await tab.getByRole('button', { name: 'Log in', exact: true }).click();
          await expect(tab).toHaveURL(/\/lobby(?:\?|$)/, { timeout: 90000 });
          assert.ok((await lobby.request.get('/lobby', { maxRedirects: 0 })).ok());
        } finally { await lobby.close(); }
      });
    }
    context = await browser.newContext({ baseURL: updateFixture?.origin || baseURL, viewport: { width: 1440, height: 900 } });
    if (captureTrace) await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    page = await context.newPage();
    const lifecycleEvent = (type, detail) => {
      if (report.browserLifecycle.length < 160) report.browserLifecycle.push({ at: Date.now(), phase, type, ...detail });
    };
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) lifecycleEvent('navigation', { path: new URL(frame.url()).pathname });
    });
    page.on('domcontentloaded', () => lifecycleEvent('domcontentloaded', {}));
    page.on('pageerror', error => lifecycleEvent('pageerror', { message: error.message.slice(0, 1200) }));
    page.on('console', message => {
      if (message.type() === 'error' || message.text().startsWith('[candidate-room')) {
        lifecycleEvent('console', { message: message.text().slice(0, 1200) });
      }
    });
    report.browserErrors = [];
    const diagnostics = await context.newCDPSession(page);
    await diagnostics.send('Log.enable');
    let mainDocumentFrameId;
    diagnostics.on('Page.frameNavigated', ({ frame }) => {
      if (frame.parentId) return;
      mainDocumentFrameId = frame.id;
      lifecycleEvent('document-navigation', { path: new URL(frame.url).pathname, documentId: frame.loaderId });
    });
    diagnostics.on('Page.navigatedWithinDocument', ({ frameId, url, navigationType }) => {
      if (frameId === mainDocumentFrameId) lifecycleEvent('same-document-navigation', { path: new URL(url).pathname, navigationType });
    });
    await diagnostics.send('Page.enable');
    if (clientCpuRate !== 1) await diagnostics.send('Emulation.setCPUThrottlingRate', { rate: clientCpuRate });
    diagnostics.on('Log.entryAdded', ({ entry }) => {
      if (['error', 'warning'].includes(entry.level) && report.browserErrors.length < 80) {
        report.browserErrors.push({ source: entry.source, level: entry.level, text: entry.text.slice(0, 1200) });
      }
    });
    page.on('requestfailed', request => {
      if (report.browserErrors.length < 80) report.browserErrors.push({ source: 'network',
        path: new URL(request.url()).pathname, error: request.failure()?.errorText });
    });
    page.on('request', request => {
      if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/vellumos/journey-event') return;
      try {
        const event = request.postDataJSON();
        if (/^ROOM_STARTUP_/.test(event?.code || '')) lifecycleEvent('room-startup', {
          code: event.code, detail: String(event.detail || '').slice(0, 600)
        });
      } catch (_) { /* Other journey payloads are not part of this diagnostic. */ }
    });
    await checkpoint('interactive user login and desktop readiness', async () => {
      await page.goto('/login.html?launch=vellumos');
      await page.locator('#loginUsername').fill('candidate-user');
      await page.locator('#loginPassword').fill(password);
      await page.getByRole('button', { name: 'Log in', exact: true }).click();
      await page.waitForURL(/\/sheet\/4\/coc\/225\//, { timeout: 90_000 });
      await page.waitForFunction(() => window.systemInitializationComplete === true && typeof window.installApp === 'function', null, { timeout: 90_000 });
      await expect(page.locator('html')).toHaveAttribute('data-deployment-profile', args.profile);
      await expect(page.locator('#loginUsername')).not.toBeVisible();
      await expect(page.locator('#splash-screen')).toBeHidden({ timeout: 10_000 });
      await page.locator('#desktopIcons .desktop-icon[data-action-id="toggleFileManager"]').dblclick({ timeout: 10_000 });
      await expect(page.locator('#fileManagerPanel')).toBeVisible({ timeout: 10_000 });
      report.observedClients = 1;
      const build = await page.evaluate(() => window.VELLUM_BUILD
        ? { id: window.VELLUM_BUILD.id, version: window.VELLUM_BUILD.version } : null);
      assert.equal(build?.id, manifest.versions.vellumosBuild);
      await page.screenshot({ path: reportPath + '.desktop.png' });
      return { build };
    });
    const catalogCheck = () => checkpoint('served catalog manifests exist', async () => {
      const response = await context.request.get('/apps/catalog.json');
      assert.ok(response.ok());
      const catalog = await response.json();
      assert.ok(catalog.apps.length > 0);
      for (const app of catalog.apps) {
        const manifestResponse = await context.request.get(app.manifestUrl);
        assert.ok(manifestResponse.ok(), app.manifestUrl + ' did not load');
        const appManifest = await manifestResponse.json();
        assert.equal(appManifest.version, app.version);
      }
      return { apps: catalog.apps.length };
    });
    await catalogCheck();
    if (args.checks === 'vtt-isolated-sdk') {
      await require('./vellumos-candidate-vtt.cjs').probe({ page, context, admin, password, expect, checkpoint, report });
    } else if (args.checks === 'vtt-session') {
      await context.close();
      await require('./vellumos-candidate-vtt.cjs').run({ browser, admin, password, baseURL,
        root, runtime, reportPath, expect, checkpoint, report, restartServer });
    } else if (args.checks === 'vtt-baseline') {
      await context.close();
      await require('./vellumos-baseline-vtt.cjs').run({ browser, admin, password, baseURL,
        root, runtime, reportPath, expect, checkpoint, report, soak, serverPid: server.child.pid });
    } else if (args.checks === 'general-navigation') {
      await require('./vellumos-candidate-room-probe.cjs')({ page, expect, checkpoint, report });
    } else if (args.checks === 'general-updates') {
      await require('./vellumos-candidate-general-updates.cjs')({ page, expect, checkpoint, report, updateFixture });
    } else if (args.checks) {
      const generalState = await require('./vellumos-candidate-general.cjs')({ page, context, expect, checkpoint, runtime, report,
        root });
      if (args.checks === 'general-lifecycle') {
        await require('./vellumos-candidate-general-lifecycle.cjs')({
          page, context, expect, checkpoint, runtime, report, generalState, restartServer
        });
      }
    }
    await checkpoint('healthy after foreground activity', async () => {
      const response = await fetch(baseURL + '/healthz/deep', { signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200);
      const health = await response.json();
      report.healthSamples.push({ label: 'final assertion', at: Date.now(), ...health });
      assert.equal(health.status, 'ok', JSON.stringify({ reasons: health.reasons }));
      return { status: health.status };
    });
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.primaryFailure = error.message; process.exitCode = 1;
    await sampleHealth('at failure');
    if (page && !page.isClosed()) {
      report.desktopAtFailure = await page.evaluate(() => {
        const room = window.rooms?.getActiveId();
        let stored;
        try { stored = JSON.parse(window.appStorage?.getItem(window.rooms?.getScopedStorageKey('coc_app_host_instances')) || 'null'); } catch (_) {}
        const cached = typeof readSavedRoomWindowLayout === 'function' ? readSavedRoomWindowLayout() : null;
        const entries = items => Array.isArray(items) ? items.map(item => ({ appId: item.appId, minimized: item.minimized, maximized: item.maximized })).slice(0, 48) : null;
        return { path: location.pathname, room, initialized: !!window.systemInitializationComplete,
          startupPhase: window.VellumSafeStartup?.getSnapshot()?.phase, build: window.VELLUM_BUILD?.id,
          bootRecovery: !!window.__vellumBootLoopRecovery?.active,
          installedApps: window.getInstalledApps?.().map(app => app.id).slice(0, 48),
          savedLayout: { cached: entries(cached?.instances), stored: entries(stored?.instances), initialized: stored?.roomInitialized } };
      }).catch(error => ({ error: error.message }));
      await page.screenshot({ path: reportPath + '.failed.png' }).catch(() => {});
      report.visibleDialogs = await page.locator('.custom-dialog-overlay:visible').allTextContents()
        .then(items => items.slice(0, 5).map(text => text.slice(0, 2048))).catch(() => []);
      report.workerCaches = [];
      for (const worker of page.context().serviceWorkers()) {
        const details = await worker.evaluate(async () => {
          const entries = [];
          for (const name of (await caches.keys()).slice(0, 12)) {
            const cache = await caches.open(name);
            for (const request of (await cache.keys()).filter(req => /\/index\.html(?:[?#]|$)/.test(req.url)).slice(0, 4)) {
              const response = await cache.match(request);
              entries.push({ name, path: new URL(request.url).pathname,
                status: response.status, type: response.type, redirected: response.redirected,
                responsePath: response.url ? new URL(response.url).pathname : '' });
            }
          }
          return entries;
        }).catch(error => ({ error: error.message }));
        report.workerCaches.push(details);
      }
    }
  }
  finally {
    if (captureTrace && context) {
      try { await context.tracing.stop({ path: reportPath + '.trace.zip' }); }
      catch (error) { report.traceFailure = error.message; }
    }
    try { if (browser) await browser.close(); }
    catch (error) { report.status = 'failed'; report.browserCloseFailure = error.message; process.exitCode = 1; }
    try { if (admin) await admin.dispose(); }
    catch (error) { report.status = 'failed'; report.requestCloseFailure = error.message; process.exitCode = 1; }
    try { if (updateFixture) await updateFixture.close(); }
    catch (error) { report.status = 'failed'; report.fixtureCloseFailure = error.message; process.exitCode = 1; }
    {
      try {
        await checkpoint('controlled test-server shutdown', () => stopServer('private-release-smoke'));
      } catch (error) {
        report.status = 'failed'; report.shutdownFailure = error.message; process.exitCode = 1;
        if (!server.exited) {
          const stopped = new Promise(resolve => server.child.once('exit', resolve));
          server.child.kill();
          await stopped;
        }
      }
    }
    for (const instance of servers) for (const reader of instance.readers) reader.close();
    await new Promise(resolve => log.end(resolve));
    if (captureCpu) {
      report.cpuProfiles = servers.map((instance, index) => {
        const file = 'server-' + index + '.cpuprofile';
        const target = path.join(runtime, file);
        return { file: path.join(path.basename(runtime), file), pid: instance.child.pid,
          available: fs.existsSync(target), bytes: fs.existsSync(target) ? fs.statSync(target).size : 0 };
      });
    }
    try {
      checkBytes();
      assert.equal(hash(fs.readFileSync(__filename)), report.toolSha256, 'Boot harness changed during execution');
      for (const [file, digest] of Object.entries(report.checkModuleHashes)) {
        assert.equal(hash(fs.readFileSync(path.join(__dirname, file))), digest, 'Check module changed during execution');
      }
      report.sourceChangedDuringRun = false;
    }
    catch (error) { report.sourceChangedDuringRun = true; report.status = 'invalid'; report.primaryFailure = error.message; process.exitCode = 1; }
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ status: report.status, profile: args.profile,
      checkpoints: report.checkpoints, report: reportPath, fullQualification: false }, null, 2));
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
