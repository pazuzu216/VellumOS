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

async function loginAsSl(app: ReturnType<typeof createApp>) {
  const sl = request.agent(app);
  await sl.post('/terning.html?kom=LOGIN').send({
    username: 'SL',
    password: 'SyntheticSL42!',
  }).expect(200);
  return sl;
}

function expectBinaryBody(response: request.Response, expected: Buffer) {
  expect(Buffer.isBuffer(response.body)).toBe(true);
  expect(response.body).toEqual(expected);
}

describe('audiobook raw streaming', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tsim-audiobook-streaming-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('serves every supported audiobook format with the correct MIME type', async () => {
    const { app, usersRoot } = createTestApp(root);
    const sl = await loginAsSl(app);
    const books = path.join(usersRoot, 'SL', 'Books');
    const payload = Buffer.from('audiobook-test');
    fs.mkdirSync(books, { recursive: true });
    const formats = [
      ['mp3', 'audio/mpeg'],
      ['m4b', 'audio/mp4'],
      ['aac', 'audio/aac'],
      ['mka', 'audio/x-matroska'],
      ['weba', 'audio/webm'],
      ['wav', 'audio/wav'],
      ['ogg', 'audio/ogg'],
      ['flac', 'audio/flac'],
      ['opus', 'audio/ogg'],
      ['m4a', 'audio/mp4'],
      ['wma', 'audio/x-ms-wma'],
    ] as const;

    for (const [extension, contentType] of formats) {
      fs.writeFileSync(path.join(books, `sample.${extension}`), payload);
      const response = await sl.get('/terning.html').query({
        kom: 'FDOWNLOAD',
        raw: '1',
        view: '1',
        navn: 'SL',
        path: `Books/sample.${extension}`,
      });

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toBe(contentType);
      expect(response.headers['accept-ranges']).toBe('bytes');
      expect(response.headers['content-length']).toBe(String(payload.length));
      expectBinaryBody(response, payload);
    }
  });

  it('returns seekable 206 responses with correct Content-Range', async () => {
    const { app, usersRoot } = createTestApp(root);
    const sl = await loginAsSl(app);
    const books = path.join(usersRoot, 'SL', 'Books');
    const payload = Buffer.from(Array.from({ length: 1024 }, (_, index) => index % 251));
    fs.mkdirSync(books, { recursive: true });
    fs.writeFileSync(path.join(books, 'seek.m4b'), payload);

    const download = () => sl.get('/terning.html').query({
      kom: 'FDOWNLOAD',
      raw: '1',
      view: '1',
      navn: 'SL',
      path: 'Books/seek.m4b',
    });

    const middle = await download().set('Range', 'bytes=100-199');
    expect(middle.status).toBe(206);
    expect(middle.headers['content-range']).toBe('bytes 100-199/1024');
    expect(middle.headers['content-length']).toBe('100');
    expectBinaryBody(middle, payload.subarray(100, 200));

    const openEnded = await download().set('Range', 'bytes=700-');
    expect(openEnded.status).toBe(206);
    expect(openEnded.headers['content-range']).toBe('bytes 700-1023/1024');
    expect(openEnded.headers['content-length']).toBe('324');
    expectBinaryBody(openEnded, payload.subarray(700));

    const suffix = await download().set('Range', 'bytes=-64');
    expect(suffix.status).toBe(206);
    expect(suffix.headers['content-range']).toBe('bytes 960-1023/1024');
    expect(suffix.headers['content-length']).toBe('64');
    expectBinaryBody(suffix, payload.subarray(960));

    const outsideFile = await download().set('Range', 'bytes=2048-');
    expect(outsideFile.status).toBe(416);
    expect(outsideFile.headers['content-range']).toBe('bytes */1024');
  });

  it('rejects an in-memory download before sending a file above maxBytes', async () => {
    const { app, usersRoot } = createTestApp(root);
    const sl = await loginAsSl(app);
    const books = path.join(usersRoot, 'SL', 'Books');
    const payload = Buffer.alloc(64, 7);
    fs.mkdirSync(books, { recursive: true });
    fs.writeFileSync(path.join(books, 'limited.m4b'), payload);

    const blocked = await sl.get('/terning.html').query({
      kom: 'FDOWNLOAD',
      raw: '1',
      view: '1',
      maxBytes: '32',
      navn: 'SL',
      path: 'Books/limited.m4b',
    });
    expect(blocked.status).toBe(413);

    const allowed = await sl.get('/terning.html').query({
      kom: 'FDOWNLOAD',
      raw: '1',
      view: '1',
      maxBytes: '64',
      navn: 'SL',
      path: 'Books/limited.m4b',
    });
    expect(allowed.status).toBe(200);
    expectBinaryBody(allowed, payload);
  });
});
