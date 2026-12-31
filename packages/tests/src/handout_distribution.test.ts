import fs from 'fs';
import path from 'path';
import vm from 'vm';
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '../../server/legacy/sheet/4/coc/225/js/modules/handouts.js'), 'utf8');
const start = source.indexOf('    let batch = null;');
const html = fs.readFileSync(path.join(__dirname, '../../server/legacy/sheet/4/coc/225/index.html'), 'utf8');
const markup = html.slice(html.indexOf('<div class="modal-overlay" id="handoutDistributionModal">'), html.indexOf('<!-- Send Sheet to Player Modal -->'));
const globals = { window: {}, nameContext: () => null, clearTimeout, getHandoutScopeLabel: () => 'Test' };
const code = source.slice(start, source.indexOf('    // Refresh player list', start));
it('resolves an app-supplied handout ID before displaying and distributing it', async () => {
  const dom = new JSDOM(markup);
  const handout = { id: 'handout-one', name: 'Secret Note', imageData: 'data:image/png;base64,AAAA' };
  const context: any = { ...globals, document: dom.window.document, loadHandouts: () => [handout], KEEPER_HANDOUTS_KEY: 'keeper',
    currentHandoutForDistribution: null, manualRecipients: [], refreshHandoutPlayerList: async () => {},
    isImageMime: () => true, isGeneratedPlaceholderDataUrl: () => false, resolveHandoutAssetUrl: () => '',
    buildMediaPlaceholderDataUrl: () => 'data:image/svg+xml,placeholder', getHandoutScopeLabel: () => 'Test' };
  try {
    vm.createContext(context); vm.runInContext(code, context);
    await context.showHandoutDistributionModal('handout-one');
    expect(dom.window.document.getElementById('handoutNameInput').value).toBe('Secret Note');
    expect(context.currentHandoutForDistribution).toBe(handout);
    await expect(context.showHandoutDistributionModal('missing')).rejects.toThrow('HANDOUT_NOT_FOUND');
  } finally { dom.window.close(); }
});

it('previews a server-backed image instead of its generic storage placeholder', async () => {
  const dom = new JSDOM(markup);
  const handout = { id: 'server-image', name: 'Image', mimeType: 'image/png', imageData: 'data:image/svg+xml,placeholder', fileUrl: 'http://localhost/~gisle/image.png' };
  const context: any = { ...globals, document: dom.window.document, currentHandoutForDistribution: null, manualRecipients: [],
    isImageMime: () => true, isGeneratedPlaceholderDataUrl: () => true, resolveHandoutAssetUrl: () => handout.fileUrl,
    refreshHandoutPlayerList: async () => {}, buildMediaPlaceholderDataUrl: () => handout.imageData };
  try {
    vm.createContext(context); vm.runInContext(code, context);
    await context.showHandoutDistributionModal(handout);
    expect(dom.window.document.getElementById('handoutPreviewImg').src).toBe(handout.fileUrl);
  } finally { dom.window.close(); }
});

it('queues two selected files for verified accounts and retries only the unsuccessful transfer', async () => {
  const dom = new JSDOM(markup);
  const ctx = { keeper: true, game: 'Example', gm: 'host' };
  const files = ['one','two'].map(id => ({ id, name: id, serverPath: id, distributedLogins: [], distributedTo: [] }));
  const send = jest.fn(async (file, login) => {
    if (file.id === 'two' && login === 'second' && send.mock.calls.length === 4) throw new Error('Transfer unavailable');
  });
  const roster = ['first', 'second'].map(login => ({ login, online: true }));
  const context: any = {
    document: dom.window.document, clearTimeout, window: { TSimWebSocket: {
      sheetRoster: async () => ({ game: ctx.game, rows: roster }), isConnected: () => true
    } },
    sameContext: () => true, matchesOwner: () => true,
    sendHandoutToPlayer: send, appStorage: { getItem: () => JSON.stringify(files), setItem: jest.fn() },
    KEEPER_HANDOUTS_KEY: 'keeper', nameRequest: async () => {}, archiveChange: () => ({}),
    refreshKeeperHandoutsList: jest.fn(), broadcastKeeperHandoutsChannel: jest.fn(),
    selection: { files, completed: jest.fn() }, ctx, roster
  };
  try {
    vm.createContext(context);
    const queue = source.slice(source.indexOf('    function recordBatchAccess('), source.indexOf('    async function sendSelectedHandouts('));
    vm.runInContext(code + queue + 'batch = selection; rosterContext = ctx; roster.forEach(row => chosen.set(row.login, identity(row)));', context);
    await context.sendBatch(ctx);
    expect(send).toHaveBeenCalledTimes(4);
    expect(context.document.getElementById('handoutBatchStatus').textContent).toContain('Failed or pending: 1');
    await context.sendBatch(ctx);
    expect(send).toHaveBeenCalledTimes(5);
    expect(send.mock.calls[4].slice(0,2)).toEqual([files[1], 'second']);
    expect(context.document.getElementById('handoutBatchStatus').textContent).toContain('Sent: 4');
  } finally { dom.window.close(); }
});
