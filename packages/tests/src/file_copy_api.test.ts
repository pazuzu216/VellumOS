process.env.TSIM_SKIP_AUTO_START = 'true';

import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { createApp } from '@tsim/server/index';
import { CardService, FortuneStore, RngService, SessionStore } from '@shared/index';

jest.setTimeout(30_000);

function createTestApp(root: string) {
  const dataRoot = path.join(root, 'data');
  const usersRoot = path.join(root, 'users');
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(usersRoot, { recursive: true });
  fs.writeFileSync(path.join(dataRoot, 'users.json'), '[]');
  fs.writeFileSync(path.join(dataRoot, 'games.json'), '{}');

  const sessionStore = new SessionStore();
  const rngService = new RngService();
  rngService.setEntropyRequired(false);
  const cardService = new CardService();
  const fortuneStore = new FortuneStore();
  const tokenSnapshotStore = {
    list: () => [],
    latestByType: () => undefined,
    record: () => {},
  } as any;
  const broadcastStore = {
    isEnabled: () => false,
    setEnabled: () => {},
  } as any;

  return {
    app: createApp({
      gmMode: false, gmPassword: 'SyntheticSL42!',
      legacyRoot: '.',
      legacyIndex: 'index.html',
      legacySlIndex: 'sl.html',
      dataRoot,
      usersRoot,
      broadcastStore,
      tokenSnapshotStore,
      shared: {
        sessionStore,
        cardService,
        rngService,
        fortuneStore,
        tokenSnapshotStore,
      },
    }),
    usersRoot,
  };
}

describe('server-side file copy API', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tsim-file-copy-api-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('bootstraps an empty data store without false data-loss alarms', () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      createTestApp(root);

      const errors = error.mock.calls.flat().map(String);
      const warnings = warn.mock.calls.flat().map(String);
      expect(errors).not.toContain('[auth] REFUSING to save 0 users — this would wipe all accounts. Keeping existing file.');
      expect(warnings).not.toContain('[game] Active-game state was unavailable; refusing to infer a game from membership order');
    } finally {
      error.mockRestore();
      warn.mockRestore();
    }
  });

  it('copies and atomically overwrites a file without browser upload', async () => {
    const { app, usersRoot } = createTestApp(root);
    const sl = request.agent(app);
    const login = await sl.post('/terning.html?kom=LOGIN').send({
      username: 'SL',
      password: 'SyntheticSL42!',
    });
    expect(login.status).toBe(200);

    const documents = path.join(usersRoot, 'SL', 'Documents');
    fs.mkdirSync(documents, { recursive: true });
    fs.writeFileSync(path.join(documents, 'source.txt'), 'first version');

    const copied = await sl.get('/terning.html').query({
      kom: 'FCP',
      navn: 'SL',
      src: 'Documents/source.txt',
      dst: 'Documents/copy.txt',
    });
    expect(copied.status).toBe(200);
    expect(fs.readFileSync(path.join(documents, 'copy.txt'), 'utf8')).toBe('first version');

    fs.writeFileSync(path.join(documents, 'source.txt'), 'second version');
    const conflict = await sl.get('/terning.html').query({
      kom: 'FCP',
      navn: 'SL',
      src: 'Documents/source.txt',
      dst: 'Documents/copy.txt',
    });
    expect(conflict.status).toBe(409);
    expect(fs.readFileSync(path.join(documents, 'copy.txt'), 'utf8')).toBe('first version');

    const overwritten = await sl.get('/terning.html').query({
      kom: 'FCP',
      navn: 'SL',
      src: 'Documents/source.txt',
      dst: 'Documents/copy.txt',
      overwrite: '1',
    });
    expect(overwritten.status).toBe(200);
    expect(fs.readFileSync(path.join(documents, 'copy.txt'), 'utf8')).toBe('second version');
  });
});
