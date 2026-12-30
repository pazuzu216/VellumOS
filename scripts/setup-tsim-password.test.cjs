'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const script = path.join(__dirname, 'setup-tsim.cjs');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vellumos-setup-test-'));
  t.after(() => {
    const target = fs.realpathSync(root);
    assert.equal(path.dirname(target), fs.realpathSync(os.tmpdir()));
    assert.ok(path.basename(target).startsWith('vellumos-setup-test-'));
    fs.rmSync(target, { recursive: true, force: true });
  });
  const config = path.join(root, 'config.json');
  return { config, run(args = [], env = {}) { return spawnSync(process.execPath,
    [script, '--non-interactive', '--profile=general', '--config=' + config, ...args],
    { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true }); } };
}
test('Caddy proposal keeps admin local and duplicate ports fail', t => {
  const f = fixture(t);
  const env = { SECRET: 'temporary-test-account' };
  const args = ['--gm-password-env=SECRET','--player-port=38921','--gm-port=38922'];
  assert.equal(f.run([...args,'--gm-port=38921'],env).status,1);
  assert.equal(fs.existsSync(f.config),false);
  assert.equal(f.run([...args,'--network=caddy','--player-url=https://play.example.org'],env).status,0);
  const {network} = JSON.parse(fs.readFileSync(f.config));
  const proposal = fs.readFileSync(path.join(path.dirname(f.config),'.tsim-private',network.file),'utf8');
  assert.match(proposal,/127\.0\.0\.1:38921/);
  assert.doesNotMatch(proposal,/38922/);
});
test('upgrade preserves changed credentials and backs up the old data', t => {
  const f = fixture(t), root = path.dirname(f.config);
  const backup = path.join(root,'private');
  const folder = path.join(root,'source');
  fs.mkdirSync(folder);
  const file = path.join(folder,'config.json');
  const args = ['--config='+file,'--player-port=38923','--gm-port=38924'];
  assert.equal(f.run([...args,'--gm-password-env=SECRET'],{SECRET:'current-test-password'}).status,0);
  fs.mkdirSync(path.join(folder,'users'));
  const c = JSON.parse(fs.readFileSync(file));
  delete c.accountStore; delete c.network;
  c.gmPassword = 'obsolete-test-password';
  fs.writeFileSync(file,JSON.stringify(c));
  assert.equal(f.run([...args,'--migrate-to='+backup]).status,1);
  assert.equal(fs.existsSync(backup),false);
  assert.equal(f.run([...args,'--network=local','--migrate-to='+path.join(folder,'users','nested')]).status,1);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),c);
  const result = f.run([...args,'--network=local','--migrate-to='+backup]);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(fs.readFileSync(file)).network.adminHost,'127.0.0.1');
  assert.ok(!fs.readFileSync(file,'utf8').includes(c.gmPassword));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(backup,'config.json'))),c);
  const store = fs.readFileSync(path.join(folder,'data','users.json'));
  assert.deepEqual(store,fs.readFileSync(path.join(backup,'data','users.json')));
  assert.ok(require('bcrypt').compareSync('current-test-password',JSON.parse(store)[0].passwordHash));
});
test('LAN rejects loopback and setup cannot move a busy installation', async t => {
  const f = fixture(t);
  const env = {SECRET:'temporary-test-secret'};
  const args = ['--gm-password-env=SECRET','--player-port=38925','--gm-port=38926'];
  assert.equal(f.run([...args,'--network=lan','--player-host=127.0.0.1'],env).status,1);
  assert.equal(f.run(args,env).status,0);
  const before = fs.readFileSync(f.config);
  const listener = require('node:net').createServer().listen(38925,'127.0.0.1');
  t.after(()=>listener.close());
  await require('node:events').once(listener,'listening');
  assert.equal(f.run(['--player-port=38927']).status,1);
  assert.deepEqual(fs.readFileSync(f.config),before);
});
test('server restart: only a confirmed invalid session triggers refresh', async () => {
  const code = fs.readFileSync(path.join(__dirname,'../packages/server/legacy/sheet/4/coc/225/js/modules/login.js'),'utf8');
  const extract = (name, next) => code.slice(code.indexOf('async function '+name+'('), code.indexOf(next, code.indexOf('async function '+name+'(')));
  const context = { window:{}, trace(){}, getLoginServerURL:()=>'', refreshSession:()=>({ invalid:true }) };
  const reconnect = require('node:vm').runInNewContext(
    extract('checkSession','function parseGameInfoResponse') +
    extract('ensureSessionForReconnect','async function reconcileRememberedDeviceAfterInvalidRefresh') +
    'ensureSessionForReconnect', context);
  for (const status of [0,503,401,403]) {
    context.fetch = async () => {
      if (!status) throw Error('server restarting');
      return {ok:false,status};
    };
    assert.equal((await reconnect()).invalid, status === 401 || status === 403);
  }
});
test('first unattended setup refuses a default password before writing config', t => {
  const f = fixture(t), result = f.run();
  assert.notEqual(result.status, 0); assert.equal(fs.existsSync(f.config), false);
});
test('legacy settings require a separate offline migration', t => {
  const f = fixture(t);
  fs.writeFileSync(f.config, JSON.stringify({ deploymentProfile: 'vtt', gmPassword: 'existing-private-test-password', dataRoot: './keep-data', usersRoot: './keep-users', playerPort: 18081, gmPort: 18082 }));
  assert.notEqual(f.run().status, 0);
  const saved = JSON.parse(fs.readFileSync(f.config, 'utf8'));
  assert.equal(saved.gmPassword, 'existing-private-test-password');
  assert.equal(saved.dataRoot, './keep-data'); assert.equal(saved.usersRoot, './keep-users');
});
test('first setup accepts a private password from an environment variable without printing it', t => {
  const f = fixture(t), secret = 'synthetic-setup-password';
  const result = f.run(['--gm-password-env=VELLUMOS_SETUP_TEST_PASSWORD'], { VELLUMOS_SETUP_TEST_PASSWORD: secret });
  assert.equal(result.status, 0);
  assert.equal(fs.readFileSync(f.config, 'utf8').includes(secret), false);
  const store = path.join(path.dirname(f.config),'data','users.json');
  assert.ok(require('bcrypt').compareSync(secret, JSON.parse(fs.readFileSync(store))[0].passwordHash));
  assert.equal(f.run().status, 0);
  assert.equal((result.stdout + result.stderr).includes(secret), false);
});
test('first setup rejects short or blank environment passwords without creating config', t => {
  for (const value of ['tiny', ' '.repeat(15), ' admin        ', ' changeme-local-only', 'CHANGE-THIS-PASSWORD']) {
    const f = fixture(t);
    const result = f.run(['--gm-password-env=VELLUMOS_SETUP_TEST_PASSWORD'], { VELLUMOS_SETUP_TEST_PASSWORD: value });
    assert.notEqual(result.status, 0); assert.equal(fs.existsSync(f.config), false);
  }
});
