'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const request = require('supertest');

test('server diagnostics require the SL account, not account GM or active game GM', async t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'diagnostic-roles-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true,maxRetries:4}));
  const at = name => path.join(root,name);
  process.env.TSIM_SKIP_AUTO_START = 'true';
  process.env.TSIM_CONFIG_PATH = at('config.json');
  fs.writeFileSync(process.env.TSIM_CONFIG_PATH,JSON.stringify({deploymentProfile:'vtt',
    dataRoot:at('data'),usersRoot:at('users'),legacyRoot:at('legacy'),udpRng:{enabled:false}}));
  fs.mkdirSync(at('legacy'));
  const {createApp} = require('../packages/server/dist/packages/server/src/index.js');
  const {RngService,SessionStore,CardService,FortuneStore} = require('../packages/server/dist/packages/shared/src/index.js');
  const password = 'Aa1!' + randomUUID();
  const rngService = new RngService();
  rngService.setEntropyRequired(false);
  const tokenSnapshotStore = {list:()=>[],latestByType:()=>undefined,record:()=>{}};
  const app = createApp({gmMode:false,gmPassword:password,defaultGmName:'SL',
    legacyRoot:at('legacy'),dataRoot:at('data'),usersRoot:at('users'),tokenSnapshotStore,
    broadcastStore:{isEnabled:()=>false,setEnabled:()=>{}},
    shared:{sessionStore:new SessionStore(),cardService:new CardService(),fortuneStore:new FortuneStore(),rngService,tokenSnapshotStore}});
  async function login(username) {
    const agent = request.agent(app);
    await agent.post('/terning.html?kom=LOGIN').send({username,password}).expect(200);
    return agent;
  }
  const sl = await login('SL');
  async function denied(agent,status) {
    for (const name of ['ws-state','startup-status','journey-audit','production-timeline',
      'reproducible-event-log','connection-report/example']) {
      await agent.get('/api/debug/'+name).expect(status);
    }
    await agent.post('/api/debug/vfs-integrity/run').send({}).expect(status);
  }
  await denied(request(app),401);
  const log = await sl.get('/api/debug/reproducible-event-log').expect(200);
  assert.equal(log.body.sanitized,true);
  await sl.get('/api/debug/ws-state').expect(200);
  for (const [username,role] of [['Operator','GM'],['Keeper','PLAYER']]) {
    await sl.post('/terning.html?kom=USERADD&navn=SL').send({username,password,role}).expect(200);
    const agent = await login(username);
    await denied(agent,403);
    if (role === 'PLAYER') {
      for (const kom of ['GAMECREATE','GAMEENTER']) {
        await agent.get('/terning.html').query({kom,navn:username,name:'RoleTest',system:'9'}).expect(200);
      }
      const session = await agent.get('/terning.html?kom=CHECKSESSION').expect(200);
      assert.match(session.text,/\|GM\|0\|Keeper$/i);
      await denied(agent,403);
    }
  }
});
