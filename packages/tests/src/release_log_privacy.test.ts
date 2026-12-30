process.env.TSIM_SKIP_AUTO_START = 'true';
import fs from 'fs';
import path from 'path';
import os from 'os';
import request from 'supertest';
import { createApp } from '@tsim/server/index';
import { loadSessionSecret, requireAdminPassword } from '@tsim/server/config';
import { RefreshTokenStore } from '@tsim/server/services/refreshTokenStore';
import { SessionStore, RngService, CardService, FortuneStore } from '@shared/index';

test('startup rejects absent and placeholder administrator credentials', () => {
  for (const value of [undefined, null, 123, '', '   ', ' ADMIN ', 'changeme', 'changeme-local-only', 'change-this-password']) {
    expect(() => requireAdminPassword(value)).toThrow(/setup:tsim/);
  }
  expect(() => requireAdminPassword('SyntheticLogin42!')).not.toThrow();
});

test('session signing keys persist per installation and corruption stops startup', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-signing-'));
  try {
    const first = loadSessionSecret(root);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(loadSessionSecret(root) === first).toBe(true);
    expect(loadSessionSecret(path.join(root, 'other')) === first).toBe(false);
    const file = path.join(root, 'auth', 'session-signing.key');
    fs.writeFileSync(file, 'broken');
    expect(() => loadSessionSecret(root)).toThrow(/Invalid session signing key/);
    expect(fs.readFileSync(file, 'utf8')).toBe('broken');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('login, denial, refresh and logout keep secrets and identities out of logs', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-private-'));
  const password = 'SyntheticLogin42!', username = 'privacysample';
  const logs: string[] = [];
  for (const level of ['warn','error','log'] as const) jest.spyOn(console, level).mockImplementation((...items) => { logs.push(items.join(' ')); });
  try {
    const dataRoot = path.join(root, 'data'), usersRoot = path.join(root, 'users');
    fs.mkdirSync(dataRoot); fs.mkdirSync(usersRoot);
    fs.writeFileSync(path.join(dataRoot, 'users.json'), '[]');
    fs.writeFileSync(path.join(dataRoot, 'games.json'), '{}');
    const tokenSnapshotStore = { list: () => [], latestByType: () => undefined, record: () => {} } as any;
    const rngService = new RngService();
    rngService.setEntropyRequired(false);
    const app = createApp({ gmMode: false, legacyRoot: root, legacyIndex: 'index.html', legacySlIndex: 'sl.html',
      gmPassword: password, dataRoot, usersRoot, refreshTokenStore: new RefreshTokenStore(path.join(dataRoot, 'refresh.json')),
      broadcastStore: { isEnabled: () => false, setEnabled: () => {} } as any, tokenSnapshotStore,
      shared: { tokenSnapshotStore, rngService, sessionStore: new SessionStore(), cardService: new CardService(), fortuneStore: new FortuneStore() } });
    const admin = request.agent(app), client = request.agent(app);
    const route = '/terning.html?kom=';
    await admin.post(route + 'LOGIN').send({ username: 'SL', password }).expect(200);
    await admin.post(route + 'USERADD&navn=SL').send({ username, password, role: 'PLAYER' }).expect(200);
    await client.post(route + 'LOGIN').send({ username, password: 'InvalidSecret01!' }).expect(401);
    const login = await client.post(route + 'LOGIN').send({ username, password, rememberDevice: true }).expect(200);
    const game = 'private-test-session';
    await client.get(route + 'GAMECREATE').query({ navn: username, name: game, system: '6' }).expect(200);
    await client.get(route + 'GAMEENTER').query({ navn: username, name: game }).expect(200, /Entered/);
    const cookie = ([] as string[]).concat(login.headers['set-cookie']).find(c => c.startsWith('tsim.rid='));
    expect(cookie).toBeDefined();
    await client.post(route + 'REFRESHSESSION').set('Cookie', cookie!.split(';')[0]).expect(200);
    await client.post(route + 'LOGOUT&navn=' + username).expect(200);
    const output = logs.join('\n');
    expect(output).toContain('Login failed');
    expect(output).toContain('[game] Game entered');
    for (const secret of [username, game, password, 'InvalidSecret01!', root, '127.0.0.1', 'tsim.sid=', 'tsim.rid=', cookie!.split(';')[0].slice(9)])
      expect(logs.filter(line => line.includes(secret)).map(line => line.match(/^\[[\w-]+\]/)?.[0] || 'unlabelled')).toEqual([]);
  } finally {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('startup and directory listing logs omit machine paths', () => {
  for (const file of ['config', 'services/whiteNoiseDetector', 'routes/terningRouter', 'services/websocketService']) {
    const source = fs.readFileSync(path.join(__dirname, '../../server/src', file + '.ts'), 'utf8');
    const lines = source.split('\n').filter(line => /console\.\w+\(.*\[(config|groups|white-noise|ws:fileList)\]/.test(line));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.filter(line => /searchPath|weightsPath|groupsJsonPath|absolutePath|DirectoryListError/.test(line))).toEqual([]);
  }
});

test('WebSocket console diagnostics do not include client identifiers or message bodies', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../server/src/services/websocketService.ts'), 'utf8');
  const lines = source.split('\n').filter(line => line.includes('[websocket]'));
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.filter(line => /userId|username|\.navn|payload\.substring|resp\.body|clientSummary/.test(line))).toEqual([]);
});
