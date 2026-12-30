process.env.TSIM_SKIP_AUTO_START = 'true';
import request from 'supertest';
import { createApp } from '@tsim/server/index';
import { SessionStore, CardService, RngService, FortuneStore } from '@shared/index';

describe('smoke', () => {
  let app: any;

  beforeAll(() => {
    const sessionStore = new SessionStore();
    const cardService = new CardService();
    const rngService = new RngService();
    const fortuneStore = new FortuneStore();
    const tokenSnapshotStore = {
      list: () => [],
      latestByType: () => undefined,
      record: () => { },
    } as any;
    const broadcastStore = {
      isEnabled: () => false,
      setEnabled: () => { },
    } as any;

    app = createApp({
      gmMode: false,
      legacyRoot: '.',
      legacyIndex: 'index.html',
      legacySlIndex: 'sl.html',
      broadcastStore,
      tokenSnapshotStore,
      shared: {
        sessionStore,
        cardService,
        rngService,
        fortuneStore,
        tokenSnapshotStore,
      },
    });
  });

  it('responds on /healthz', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      shared: 2,
      processId: process.pid,
      startedAt: expect.any(Number),
    });
  });
});
