'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { validate, available, caddyEnv } = require('./windows-host.cjs');
const root = path.resolve(__dirname, '../packages/server');
const file = path.join(root, 'config.json');
const config = JSON.parse(fs.readFileSync(file));
const n = config.network;
if (!config.accountStore || !n) throw Error('Run setup or the offline migration first');
const dir = path.join(root,'.tsim-private');
fs.mkdirSync(dir, { recursive:true });
const address = (host, port) => 'http://' + (host === '0.0.0.0' ? '127.0.0.1' : host) + ':' + port;
const player = address(n.playerHost,config.playerPort);
const admin = address(n.adminHost,config.gmPort);
const token = randomBytes(32).toString('hex');
const managed = n.mode === 'caddy' && n.caddy === 'managed';
const children = new Map();
const history = { server:[], proxy:[] };
let stopping = false;
function start(key) {
  if (stopping || children.has(key)) throw Error('Already running or stopping');
  const proxy = key === 'proxy';
  if (proxy) validate(n,dir);
  const child = spawn(proxy ? n.exe : process.execPath, proxy ?
    ['run','--adapter','caddyfile','--config',path.join(dir,n.file)] :
    ['-r','./room-manifest-overwrite-shim.cjs','-r','ts-node/register/transpile-only','-r','tsconfig-paths/register','src/index.ts'],
    { cwd:proxy ? dir : root, stdio:'inherit', windowsHide:true,
      env:proxy ? caddyEnv(dir) : { ...process.env, TSIM_CONFIG_PATH:file, TSIM_DUAL_PORT_MODE:'true',
        PORT:'', TSIM_SKIP_AUTO_START:'false', TSIM_CONTROL_TOKEN:token } });
  children.set(key,child);
  child.on('error',e => console.error(key,e.message));
  child.once('close',code => { children.delete(key); console.log(key,'exited',code); });
}
async function stop(key) {
  const child = children.get(key);
  if (!child) return;
  const exited = new Promise(resolve => child.once('close',resolve));
  if (key === 'server' && children.get(key) === child) {
    try {
      const control = [admin,player].find(url => url.startsWith('http://127.0.0.1:'));
      if (control && child.pid && (await health(control)).processId === child.pid && children.get(key) === child) {
        const response = await fetch(control+'/api/internal/graceful-shutdown',{method:'POST', redirect:'error',
          headers:{'X-TSim-Control-Token':token},signal:AbortSignal.timeout(5000)});
        if (response.ok) await Promise.race([exited,delay(100000,null,{ref:false})]);
      }
    } catch {}
  }
  if (children.get(key) === child) child.kill();
  await exited;
}
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await stop('proxy');
  await stop('server');
}
process.on('SIGINT',shutdown);
process.on('SIGTERM',shutdown);
async function health(base, route='/healthz') {
  const r = await fetch(base+route,{redirect:'error',signal:AbortSignal.timeout(5000)});
  if (!r.ok) throw Error('HTTP '+r.status);
  return r.json();
}
async function check() {
  const [p,a,d] = await Promise.all([health(player),health(admin),health(player,'/healthz/deep')]);
  const pid = children.get('server')?.pid;
  if (!pid || p.processId !== pid || a.processId !== pid || p.gm || !a.gm) throw Error('Listener identity mismatch');
  if ([p,a].some(x => x.status === 'blocked')) return 'blocked';
  if (d.status === 'failed' && d.restartable) return 'restart';
  return [p,a,d].every(x => x.status === 'ok' && x.startup?.ready !== false) ? 'ok' : 'degraded';
}
async function boot() {
  await available(n.playerHost,config.playerPort);
  await available(n.adminHost,config.gmPort);
  start('server');
  const deadline = Date.now()+180000;
  while (!stopping && children.has('server') && Date.now()<deadline) {
    const status = await check().catch(() => 'starting');
    if (status === 'ok') {
      console.log('READY (local) - both ports and deep health OK\nPlayer:',player,'\nAdministrator:',admin,
        '\nHealth:',player + '/healthz/deep');
      return;
    }
    if (status === 'blocked') break;
    await delay(1000);
  }
  if (!stopping) throw Error('NOT READY. Check configuration, ports and logs.');
}
async function restart(key) {
  const now = Date.now();
  const recent = history[key] = history[key].filter(t => now-t < 900000);
  if (recent.length >= 2) throw Error('Repeated failures: automatic restart stopped');
  if (recent.length && now-recent.at(-1)<300000) return;
  recent.push(now);
  console.warn('Watchdog restarting',key);
  await stop(key);
  if (stopping) return;
  if (key === 'server') await boot();
  else start(key);
}
async function main() {
  console.log('Wait for READY. Ctrl+C stops this installation. Watchdog:',n.watchdog);
  await boot();
  if (stopping) return;
  let proxyDisabled = false;
  async function ensureProxy(initial) {
    if (!managed || proxyDisabled || children.has('proxy')) return;
    try {
      if (initial) start('proxy');
      else if (n.watchdog) await restart('proxy');
      else throw Error('Caddy stopped; watchdog is disabled');
    } catch (error) {
      proxyDisabled = !n.watchdog || history.proxy.length >= 2;
      console.error('Caddy:',error.message,proxyDisabled ? 'Proxy retries stopped.' : 'Will retry.', 'TSim remains available locally.');
    }
  }
  await ensureProxy(true);
  let failures = 0;
  let httpsReady = false;
  while (!stopping) {
    if (!children.has('server') && !n.watchdog) throw Error('Server stopped');
    await ensureProxy(false);
    if (n.mode === 'caddy') {
      const ok = await Promise.all([n.playerUrl,n.adminUrl].filter(Boolean).map(async (url,i) => {
        const h = await health(url).catch(() => null);
        return h?.status === 'ok' && !!h.gm === !!i && h.processId === children.get('server')?.pid;
      }));
      if (!ok.every(Boolean)) {
        console.warn('HTTPS not verified. Check DNS, certificate, proxy and HTTPS ports. Local server unaffected.');
        httpsReady = false;
      } else if (!httpsReady) {
        console.log('HTTPS verified from this host:',n.playerUrl,n.adminUrl || 'Local administration');
        httpsReady = true;
      }
    }
    await delay(10000,null,{ref:!!n.watchdog});
    if (!n.watchdog || stopping) continue;
    const status = await check().catch(() => 'restart');
    failures = status === 'restart' ? failures+1 : 0;
    if (failures >= 3) { await restart('server'); failures = 0; }
  }
}
main().catch(async e => { console.error(e.message); process.exitCode = 1; await shutdown(); });
