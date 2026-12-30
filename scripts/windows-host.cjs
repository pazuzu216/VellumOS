'use strict';
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { execFileSync } = require('node:child_process');
const local = '127.0.0.1';

function verify(file) {
  const users = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(users) || users.some(u => !u.username || !u.passwordHash) ||
      new Set(users.map(u => u.username.toLowerCase())).size !== users.length ||
      !users.some(u => u.username === 'SL' && u.isSL === true && /^\$2[ab]\$\d\d\$[./A-Za-z0-9]{53}$/.test(u.passwordHash)))
    throw Error('Invalid account store. Restore a verified backup.');
}

function account(file, config, existing) {
  const dir = path.resolve(path.dirname(file), config.dataRoot);
  const store = path.join(dir, 'users.json');
  if (existing) return verify(store);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw Error('Refusing to initialize existing data');
  const passwordHash = require('bcrypt').hashSync(config.gmPassword, 10);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(store, JSON.stringify([{ username:'SL', displayName:'SL', isGM:true, isSL:true, passwordHash }]),
    { flag:'wx', mode:0o600 });
  verify(store);
  config.accountStore = true;
}

function available(host, port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', e => reject(Error(host + ':' + port + ' unavailable: ' + e.code)));
    server.listen({ host, port, exclusive:true }, () => server.close(resolve));
  });
}

async function chooseNetwork(args, config, rl) {
  const ask = async (key, label, fallback) => {
    if (args[key] === undefined) args[key] = (await rl.question(label + ' [' + fallback + ']: ')).trim() || fallback;
  };
  const old = config.network || {};
  await ask('network', 'Network: local, lan, caddy or custom', old.mode || 'local');
  if (args.network === 'lan' && !args['player-host']) {
    const choices = [];
    for (const [name, list] of Object.entries(require('node:os').networkInterfaces())) {
      for (const ip of list.filter(x => x.family === 'IPv4' && !x.internal)) {
        const type = /virtual|vmnet|vpn|tunnel|wsl|vethernet|tap|wireguard/i.test(name) ? 'possible virtual/VPN' :
          /ethernet|wi-fi/i.test(name) ? 'possible physical' : 'unknown';
        console.log(choices.push(ip.address), name, ip.address, type);
      }
    }
    await ask('player-host','LAN adapter number or local IPv4',choices.includes(old.playerHost) ? old.playerHost : '');
    const choice = args['player-host'];
    if (/^\d+$/.test(choice)) args['player-host'] = choices[Number(choice)-1];
    if (!choices.includes(args['player-host'])) throw Error('Choose a listed LAN address');
  }
  if (args.network === 'custom') await ask('player-host', 'Player IPv4 address', old.playerHost || '');
  if (args.network === 'custom') await ask('admin-host', 'Admin IPv4 address', old.adminHost || local);
  if (args.network === 'caddy') {
    try {
      console.log('Caddy on PATH:',execFileSync('where.exe',['caddy.exe'],{encoding:'utf8',stdio:'pipe'}).trim());
    } catch { console.log('No Caddy on PATH. Use external or supply an executable path.'); }
    try {
      if (/caddy\.exe/i.test(execFileSync('tasklist.exe',['/fi','imagename eq caddy.exe'],{encoding:'utf8',stdio:'pipe'})))
        console.warn('Caddy is already running. Prefer external to keep it separate.');
    } catch {}
    if (!old.mode) { config.playerPort = 18081; config.gmPort = 18082; }
    await ask('player-url', 'Player HTTPS URL including optional port', old.playerUrl || '');
    await ask('admin-url', 'Remote admin HTTPS URL or local', old.adminUrl || 'local');
    await ask('caddy', 'Caddy: external (proposal only) or managed (new dedicated instance)', old.caddy || 'external');
    if (args.caddy === 'managed') await ask('caddy-exe', 'Caddy executable', old.exe || 'caddy.exe');
  }
  await ask('watchdog', 'Automatic restart watchdog: yes or no', old.watchdog ? 'yes' : 'no');
}

function origin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !/^[a-z0-9.-]+$/.test(url.hostname) || url.port === '80') throw Error('Expected HTTPS origin only');
  return url.origin;
}

function proposal(n, config) {
  const site = (url, port) => url + ' {\n  @private path /api/internal/* /api/debug/* /healthz/deep\n' +
    '  respond @private 404\n  reverse_proxy 127.0.0.1:' + port + '\n}\n';
  return (n.caddy === 'managed' ? '{\n  admin off\n  skip_install_trust\n}\n' : '') +
    site(n.playerUrl, config.playerPort) + (n.adminUrl ? site(n.adminUrl, config.gmPort) : '');
}

async function network(args, config, file) {
  const old = config.network || {};
  const mode = args.network || old.mode || 'local';
  if (!['local','lan','custom','caddy'].includes(mode)) throw Error('Invalid network mode');
  const watchdog = args.watchdog ?? (old.watchdog ? 'yes' : 'no');
  if (!['yes','no'].includes(watchdog)) throw Error('Expected watchdog yes or no');
  const n = { mode, playerHost:local, adminHost:local, watchdog:watchdog === 'yes' };
  if (mode === 'lan' || mode === 'custom') n.playerHost = args['player-host'] || old.playerHost;
  if (mode === 'custom') n.adminHost = args['admin-host'] || old.adminHost;
  if (![n.playerHost,n.adminHost].every(net.isIPv4) || (mode === 'lan' && /^(0\.|127\.)/.test(n.playerHost)))
    throw Error('Choose a specific local IPv4 address for LAN');
  if (config.playerPort === config.gmPort) throw Error('Choose different player and administrator ports');
  await available(n.playerHost, config.playerPort);
  await available(n.adminHost, config.gmPort);
  if (mode === 'caddy') {
    n.playerUrl = origin(args['player-url'] || old.playerUrl);
    const admin = args['admin-url'] ?? old.adminUrl;
    if (admin && admin !== 'local') n.adminUrl = origin(admin);
    if (n.adminUrl === n.playerUrl) throw Error('Use distinct HTTPS addresses');
    n.caddy = args.caddy || old.caddy || 'external';
    if (!['external','managed'].includes(n.caddy)) throw Error('Invalid Caddy selection');
    const dir = path.join(path.dirname(file), '.tsim-private');
    const name = 'Caddyfile.' + require('node:crypto').randomUUID();
    const target = path.join(dir, name);
    if (n.caddy === 'managed') {
      const exe = args['caddy-exe'] || old.exe || 'caddy.exe';
      n.exe = path.isAbsolute(exe) ? exe : execFileSync('where.exe', [exe], {encoding:'utf8'}).split(/\r?\n/)[0];
      for (const port of new Set([80,...[n.playerUrl,n.adminUrl].filter(Boolean).map(url => Number(new URL(url).port || 443))])) {
        if ([config.playerPort, config.gmPort].includes(port)) throw Error('Proxy port overlaps backend');
        await available('0.0.0.0', port);
      }
    } else console.log('External Caddy: review and include the proposal manually. No existing server was changed.');
    const created = fs.mkdirSync(dir, { recursive:true });
    fs.writeFileSync(target, proposal(n, config), { flag:'wx', mode:0o600 });
    n.file = name;
    if (n.caddy === 'managed') {
      try { validate(n,dir); } catch (error) {
        fs.unlinkSync(target);
        if (created && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
        throw error;
      }
    }
    console.log('Generated Caddy configuration:', target);
  }
  config.network = n;
}

function caddyEnv(dir) {
  return { ...process.env, APPDATA:dir, XDG_CONFIG_HOME:dir, XDG_DATA_HOME:dir };
}
function validate(n, dir) {
  execFileSync(n.exe, ['validate','--adapter','caddyfile','--config',path.join(dir,n.file)],
    { windowsHide:true, env:caddyEnv(dir), timeout:30000 });
}

async function offline(config) {
  await available(config.network?.playerHost || '0.0.0.0',config.playerPort);
  await available(config.network?.adminHost || '0.0.0.0',config.gmPort);
}

function inventory(source, files = new Map()) {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) throw Error('Review linked storage manually');
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(source)) inventory(path.join(source,name), files);
  } else if (stat.isFile()) files.set(source,stat.size);
  else throw Error('Unsupported storage entry');
  return files;
}

async function digest(file) {
  const hash = require('node:crypto').createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function migrate(file, config, destination, args) {
  if (!args.network) throw Error('Migration requires an explicit --network choice');
  if (config.accountStore) throw Error('Already migrated');
  await offline(config);
  const root = path.dirname(file);
  const out = path.join(fs.realpathSync(path.dirname(path.resolve(destination))),path.basename(path.resolve(destination)));
  if (fs.existsSync(out)) throw Error('Use a new private backup directory outside the installation');
  const sources = ['dataRoot','usersRoot'].map(k => path.resolve(root, config[k]));
  for (const source of [path.resolve(__dirname,'..'),root,...sources]) {
    const relative = path.relative(fs.realpathSync(source),out);
    if (!path.isAbsolute(relative) && !relative.startsWith('..' + path.sep)) throw Error('Backup must be separate');
  }
  verify(path.join(sources[0], 'users.json'));
  const safe = { ...config, accountStore:true };
  delete safe.gmPassword;
  const trees = [file,...sources].map(source => inventory(source));
  const bytes = trees.reduce((sum,tree) => sum + [...tree.values()].reduce((a,b)=>a+b,0),0);
  const disk = fs.statfsSync(path.dirname(out));
  if (disk.bavail * disk.bsize < bytes + 16777216) throw Error('Insufficient backup space');
  fs.accessSync(path.dirname(out), fs.constants.W_OK);
  await network(args,safe,file);
  fs.mkdirSync(out, { mode:0o700 });
  fs.copyFileSync(file, path.join(out,'config.json'), fs.constants.COPYFILE_EXCL);
  for (const [i,name] of ['data','users'].entries()) {
    fs.cpSync(sources[i], path.join(out,name), { recursive:true, force:false, errorOnExist:true,
      filter: p => { if (fs.lstatSync(p).isSymbolicLink()) throw Error('Review linked storage manually'); return true; } });
  }
  verify(path.join(out,'data','users.json'));
  for (const [i,name] of ['config.json','data','users'].entries()) {
    const base = [file,...sources][i];
    for (const [src,size] of trees[i]) {
      const copy = path.join(out,name,path.relative(base,src));
      if (fs.statSync(copy).size !== size || await digest(copy) !== await digest(src))
        throw Error('Backup verification failed. Configuration unchanged.');
    }
  }
  await offline(config);
  const tmp = file + '.setup-' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(safe,null,2), {flag:'wx',mode:0o600});
  fs.renameSync(tmp,file);
  console.log('Migration complete. Protect the backup: it contains the previous configuration. Review network mode before starting.');
}
module.exports = { account, available, chooseNetwork, network, migrate, proposal, validate, caddyEnv, offline };
