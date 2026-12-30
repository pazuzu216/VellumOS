process.env.TSIM_SKIP_AUTO_START = 'true';
import fs from 'fs';
import path from 'path';
import os from 'os';
import request from 'supertest';
import { createApp } from '@tsim/server/index';
import { SessionStore, RngService, CardService, FortuneStore } from '@shared/index';

test('opening a terminal replays its history without invalidating other clients or acknowledging pending rolls', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-delivery-'));
  try {
    const password = 'SyntheticLogin42!', username = 'alice', navn = 'Alice Character';
    const dataRoot = path.join(root, 'data'), usersRoot = path.join(root, 'users');
    fs.mkdirSync(dataRoot);
    fs.mkdirSync(usersRoot);
    fs.writeFileSync(path.join(dataRoot, 'users.json'), '[]');
    fs.writeFileSync(path.join(dataRoot, 'games.json'), '{}');
    const tokenSnapshotStore = { list: () => [], latestByType: () => undefined, record: () => {} } as any;
    const sessionStore = new SessionStore();
    const app = createApp({
      gmMode: false, gmPassword: password, dataRoot, usersRoot,
      legacyRoot: root, legacyIndex: 'index.html', legacySlIndex: 'sl.html',
      broadcastStore: { isEnabled: () => false, setEnabled: () => {} } as any, tokenSnapshotStore,
      shared: { tokenSnapshotStore, sessionStore, rngService: new RngService(),
        cardService: new CardService(), fortuneStore: new FortuneStore() }
    });
    const admin = request.agent(app), client = request.agent(app);
    const route = '/terning.html?kom=';
    await admin.post(route + 'LOGIN').send({ username: 'SL', password }).expect(200);
    await admin.post(route + 'USERADD&navn=SL').send({ username, password, role: 'PLAYER' }).expect(200);
    await client.post(route + 'LOGIN').send({ username, password }).expect(200);
    await client.get(route + 'CHANGENAME').query({ navn: username, newname: navn }).expect(200);
    const tag = 'terminal';
    const reset = (browsertag?: string) => client.get(route + 'R').query({ navn, browsertag }).expect(200, 'OK');
    await reset(tag);
    const session = sessionStore.getOrCreate(navn);
    session.queue.length = 0;
    for (let i = 0; i < 100; i++) sessionStore.enqueueWithoutLogging(navn, 'roll-' + i);
    const history = sessionStore.drain(navn);
    expect(sessionStore.drain(navn, tag)).toBe(history);
    expect(sessionStore.drain(navn, 'desktop')).toBe(history);
    expect(sessionStore.drain(navn, 'other-device')).toBe(history);
    sessionStore.enqueueWithoutLogging(navn, 'pending');
    const pending = session.queue[session.queue.length - 1];
    sessionStore.markMessageDeliveredByIdForLogin(username, pending.messageId, 'other-device');
    for (let i = 0; i < 5; i++) {
      await reset(tag);
      expect(sessionStore.getUndeliveredMessagesForLogin(username, 'desktop').map(m => m.payload)).toEqual(['pending']);
      expect(sessionStore.getUndeliveredMessagesForLogin(username, 'other-device')).toHaveLength(0);
      expect(sessionStore.getPendingCount(navn)).toBe(0);
      const poll = await client.get(route + 'T').query({ navn, browsertag: tag }).timeout(3000).expect(200);
      expect(poll.text).toBe(history + '\r\npending');
    }
    expect(sessionStore.drain(navn)).toBe('pending');
    await reset();
    expect(sessionStore.drain(navn)).toBe(history + '\r\npending');
    expect(sessionStore.drain(navn, tag)).toBe('OK');
    expect(sessionStore.drain(navn, 'other-device')).toBe('OK');
    expect(sessionStore.drain(navn, 'desktop')).toBe('pending');
    expect(sessionStore.drain(navn, 'desktop')).toBe('OK');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 20000);
