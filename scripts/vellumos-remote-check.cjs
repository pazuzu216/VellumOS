'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline/promises');
const manifest = require('../vellumos-release.json');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const manifestSha256 = digest(fs.readFileSync(require.resolve('../vellumos-release.json')));
let browser;
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

async function connect(profile) {
  const origin = new URL(await rl.question(profile + ' test HTTPS player origin: '));
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ||
      process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error();
  const res = await fetch(new URL('/healthz', origin), { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw Error();
  const health = await res.json();
  if (health.status !== 'ok' || health.gm || health.recoveryOnly || health.deploymentProfile?.id !== profile ||
      health.startup?.ready === false || health.startup?.acceptingTraffic === false) throw Error();
  const ctx = await browser.newContext();
  const tab = await ctx.newPage();
  const sockets = new Set();
  tab.on('websocket', ws => {
    if (ws.url().startsWith('wss://' + origin.host + '/')) {
      sockets.add(ws);
      ws.on('close', () => sockets.delete(ws));
    }
  });
  await tab.goto(new URL('/login.html?launch=' + (profile === 'general' ? 'vellumos' : 'vtt'), origin).href);
  if (new URL(tab.url()).origin !== origin.origin) throw Error();
  await rl.question('Sign in with a test player in Edge, then press Enter: ');
  if (profile === 'general') {
    await tab.waitForFunction(id => window.VELLUM_BUILD?.id === id && window.TSimWebSocket?.isFullySubscribed(),
      manifest.versions.vellumosBuild, { timeout: 30000 });
    if (!sockets.size) throw Error();
  } else await tab.waitForURL(/\/lobby(?:\?|$)/, { timeout: 30000 });
  if (new URL(tab.url()).origin !== origin.origin) throw Error();
  return ctx;
}

async function check() {
  for (const [file, hash] of Object.entries(manifest.files)) {
    if (digest(fs.readFileSync(path.resolve(__dirname, '..', file))) !== hash) throw Error();
  }
  if (process.argv[2] === '--server') {
    console.log(JSON.stringify({ manifestSha256, build: manifest.versions.vellumosBuild, files: Object.keys(manifest.files).length }));
    return;
  }
  if ((await rl.question('Test server manifestSha256: ')).trim() !== manifestSha256) throw Error();
  browser = await require('playwright').chromium.launch({ channel: 'msedge', headless: false });
  const general = await connect('general');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vellum-check-')), 'neutral.bin');
  const bytes = crypto.randomBytes(33054);
  fs.writeFileSync(file, bytes, { flag: 'wx' });
  console.log('Upload and download in General:', file);
  const copy = path.resolve((await rl.question('Downloaded file path: ')).trim().replace(/^"|"$/g, ''));
  const stat = fs.statSync(copy);
  if (!stat.isFile() || stat.ino === fs.statSync(file).ino || stat.size !== bytes.length || !bytes.equals(fs.readFileSync(copy))) throw Error();
  const result = { build: manifest.versions.vellumosBuild, manifestSha256, httpsHealth: true, websocket: true, fileSHA256: digest(bytes), manual: {} };
  for (const key of ['audioSeekAndReopen']) {
    const answer = await rl.question(key + ' (pass/fail/untested): ');
    result.manual[key] = ['pass', 'fail'].includes(answer) ? answer : 'untested';
    if (answer !== 'pass') process.exitCode = 1;
  }
  await general.close();
  await connect('vtt');
  console.log(JSON.stringify({ time: new Date().toISOString(), ...result, lobby: true }));
}
check().catch(() => { console.error('Remote verification incomplete or failed'); process.exitCode = 1; })
  .finally(async () => { rl.close(); await browser?.close(); });
