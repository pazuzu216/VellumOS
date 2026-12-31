import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { webcrypto } from 'crypto';
import * as ts from 'typescript';
const { JSDOM } = require('jsdom');

const filename = path.join(__dirname, '../../server/legacy/sheet/4/coc/225/js/ui/window-manager.js');
const source = fs.readFileSync(filename, 'utf8');
const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const renderBoundaries = new Set(['renderWebBrowserManagerPanel', 'updateWebBrowserNavButtons', 'rebuildWebBrowserHomeIfVisible']);
const declarations = ast.statements.filter(node => {
  if (ts.isFunctionDeclaration(node)) return /[Ww]ebBrowser/.test(node.name?.text || '') && !renderBoundaries.has(node.name?.text || '');
  return ts.isVariableStatement(node) && node.declarationList.declarations.some(d => /^(WEB_BROWSER_|webBrowserState$)/.test(d.name.getText(ast)));
}).map(node => node.getText(ast)).join('\n');
const init = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'initWebBrowserPanel') as ts.FunctionDeclaration;
const fallback = init.body!.statements.find(node => ts.isIfStatement(node) && node.expression.getText(ast) === '!loadWebBrowserState()')!;
const now = 1800000001000;
const oldTime = now - 1000;
const profilePath = (user: string) => `home/${user}/.config/VellumOS/browser/browser-profile.enc.json`;
const savedSnapshot = () => ({
  version: 1, history: ['coc:home', 'https://example.invalid/previous'], index: 1,
  bookmarks: [{ url: 'https://example.invalid/saved', title: 'Saved bookmark', addedAt: oldTime - 1 }],
  profileVfsPath: profilePath('synthetic'), updatedAt: oldTime
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function harness() {
  const dom = new JSDOM('<body><section id="webBrowserPanel"><div class="web-browser-content"><input id="webBrowserAddress"></div></section></body>');
  let identity: { username: string; seed: string } | null = { username: 'synthetic', seed: 'synthetic-test-key' };
  let providerReady = true;
  let readHook: (() => Promise<void>) | null = null;
  let encryptHook: (() => Promise<void>) | null = null;
  let readError: Error | null = null;
  let writeError: Error | null = null;
  const files = new Map<string, string>();
  const local = new Map<string, string>();
  const reads: string[] = [];
  const writes: string[] = [];
  const timers = new Map<number, () => void>();
  const notification = jest.fn();
  let serial = 0;
  const subtle = new Proxy(webcrypto.subtle, { get(target, name) {
    if (name === 'encrypt') return async (...args: any[]) => {
      if (encryptHook) await encryptHook();
      return (target.encrypt as any)(...args);
    };
    const value = (target as any)[name];
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const context: any = {
    window: {
      crypto: { subtle, getRandomValues: webcrypto.getRandomValues.bind(webcrypto) },
      loginManager: { getChatE2eeSeed: () => identity },
      showExperienceNotification: notification,
      virtualFS: {
        isProviderPath: () => providerReady,
        mkdir: async () => {},
        read: async (file: string) => {
          reads.push(file);
          if (readHook) await readHook();
          if (readError) throw readError;
          if (!files.has(file)) throw new Error('FILE_NOT_FOUND');
          return { data: files.get(file) };
        },
        write: async (file: string, content: string) => {
          if (writeError) throw writeError;
          files.set(file, content); writes.push(file);
        }
      }
    },
    document: dom.window.document, URL, Uint8Array, TextEncoder, TextDecoder,
    btoa: (value: string) => Buffer.from(value, 'binary').toString('base64'),
    atob: (value: string) => Buffer.from(value, 'base64').toString('binary'),
    Date: class extends Date { static now() { return now; } },
    setTimeout: (callback: () => void) => { const id = ++serial; timers.set(id, callback); return id; },
    clearTimeout: (id: number) => timers.delete(id),
    appStorage: { getItem: (key: string) => local.get(key) || null, setItem: (key: string, value: string) => local.set(key, value) },
    resolveCanonicalStoragePath: () => identity ? { backend: 'vfs', backendPath: profilePath(identity.username) } : null,
    getNonInteractiveVfsOptions: (_origin: string, options: any) => options,
    renderWebBrowserManagerPanel: () => {}, updateWebBrowserNavButtons: () => {}, rebuildWebBrowserHomeIfVisible: () => {}
  };
  vm.createContext(context); vm.runInContext(declarations, context, { filename });
  const api: any = vm.runInContext(`({ state: webBrowserState, load: loadWebBrowserStateFromVfs,
    save: saveWebBrowserState, flush: flushWebBrowserProfileToVfs, remember: rememberWebBrowserUrl,
    encrypt: encryptWebBrowserProfilePayload, decrypt: decryptWebBrowserProfilePayload,
    setStatus: setWebBrowserStatus, toggleBookmark: toggleWebBrowserCurrentBookmark })`, context);
  const seed = () => identity!.seed;
  return {
    api, files, local, reads, writes, timers, notification, close: () => dom.window.close(),
    initialize: () => vm.runInContext(fallback.getText(ast), context),
    status: () => dom.window.document.getElementById('webBrowserStatus')?.textContent || '',
    warningVisible: () => {
      const element = dom.window.document.getElementById('webBrowserStatus');
      return !!element && element.getAttribute('role') === 'status' && !element.parentElement.hidden;
    },
    setProvider: (ready: boolean) => { providerReady = ready; },
    setReadHook: (hook: (() => Promise<void>) | null) => { readHook = hook; },
    setEncryptHook: (hook: (() => Promise<void>) | null) => { encryptHook = hook; },
    setReadError: (error: Error | null) => { readError = error; },
    setWriteError: (error: Error | null) => { writeError = error; },
    setIdentity: (next: typeof identity) => { identity = next; },
    seedFile: async (snapshot: any = savedSnapshot(), withSeed: string = seed()) => {
      const payload = await api.encrypt(JSON.stringify(snapshot), withSeed);
      const content = JSON.stringify({ version: 1, kind: 'vellumos-web-browser-profile', user: identity!.username, savedAt: snapshot.updatedAt, payload });
      files.set(profilePath(identity!.username), content); return content;
    },
    decoded: async () => JSON.parse(await api.decrypt(JSON.parse(files.get(profilePath(identity!.username))!).payload, seed()))
  };
}

const open: ReturnType<typeof harness>[] = [];
function setup() { const h = harness(); open.push(h); return h; }
afterEach(() => { open.splice(0).forEach(h => h.close()); });

function edit(h: ReturnType<typeof harness>) {
  h.api.state.bookmarks.push({ url: 'https://example.invalid/new', title: 'New bookmark', addedAt: now });
  h.api.save();
}

it('restoring a cached page does not make it newer than the remote bookmarks', async () => {
  const h = setup();
  await h.seedFile();
  Object.assign(h.api.state, savedSnapshot(), { bookmarks: [], updatedAt: oldTime - 100 });
  h.api.remember(h.api.state.history[1], { pushHistory: false, restore: true });
  expect(h.timers.size).toBe(0);
  expect(h.api.state.updatedAt).toBe(oldTime - 100);
  await expect(h.api.load()).resolves.toBe(true);
  expect(h.api.state.bookmarks).toEqual(savedSnapshot().bookmarks);
  expect(h.writes).toHaveLength(0);
});

it('loads old history and bookmarks after the actual fresh-start fallback', async () => {
  const h = setup(); await h.seedFile(); h.initialize();
  expect(h.api.state.updatedAt).toBe(0);
  await expect(h.api.load()).resolves.toBe(true);
  expect(h.api.state.history).toEqual(savedSnapshot().history);
  expect(h.api.state.bookmarks).toEqual(savedSnapshot().bookmarks);
  expect(h.api.state.index).toBe(1);
  await expect(h.api.flush()).resolves.toBe(true);
  expect(h.writes).toHaveLength(0);
});

it('preserves a known profile through edit, encrypted save and a fresh session', async () => {
  const h = setup(); await h.seedFile();
  await expect(h.api.load()).resolves.toBe(true); edit(h);
  await expect(h.api.flush()).resolves.toBe(true);
  const stored = await h.decoded();
  expect(stored.history).toEqual(savedSnapshot().history);
  expect(stored.bookmarks.map((b: any) => b.title)).toEqual(['Saved bookmark', 'New bookmark']);
  const next = setup(); next.files.set(profilePath('synthetic'), h.files.get(profilePath('synthetic'))!); next.initialize();
  await expect(next.api.load()).resolves.toBe(true);
  expect(next.api.state.bookmarks).toEqual(stored.bookmarks);
  expect(next.api.state.history).toEqual(stored.history);
});

it('does not overwrite an existing profile with a different session key', async () => {
  const h = setup(); const original = await h.seedFile(undefined, 'different-original-session-key'); h.initialize();
  await expect(h.api.load()).resolves.toBe(false); edit(h);
  await expect(h.api.flush()).resolves.toBe(false);
  expect(h.files.get(profilePath('synthetic'))).toBe(original);
  expect(h.writes).toHaveLength(0);
  h.api.setStatus('Ready.');
  expect(h.status()).toContain('existing file');
  expect(h.notification).toHaveBeenCalledTimes(1);
});

it.each(['', '{broken', '{}'])('does not replace malformed encrypted content: %j', async content => {
  const h = setup(); h.files.set(profilePath('synthetic'), content); h.initialize(); edit(h);
  await expect(h.api.flush()).resolves.toBe(false);
  expect(h.files.get(profilePath('synthetic'))).toBe(content);
  expect(h.writes).toHaveLength(0);
});

it('does not replace a decryptable but invalid snapshot', async () => {
  const h = setup(); const original = await h.seedFile({ version: 2, updatedAt: oldTime }); edit(h);
  await expect(h.api.flush()).resolves.toBe(false);
  expect(h.files.get(profilePath('synthetic'))).toBe(original);
  expect(h.writes).toHaveLength(0);
});

it.each(['PERMISSION_DENIED', 'NETWORK_TIMEOUT', 'File not found: local-only-cache'])('does not infer server absence from %s', async message => {
  const h = setup(); const original = await h.seedFile(); h.setReadError(new Error(message)); edit(h);
  await expect(h.api.flush()).resolves.toBe(false);
  expect(h.files.get(profilePath('synthetic'))).toBe(original);
  expect(h.writes).toHaveLength(0);
});

it('waits for the remote home provider instead of creating from an empty local cache', async () => {
  const h = setup(); await h.seedFile(); h.setProvider(false); h.initialize();
  await expect(h.api.load()).resolves.toBe(false);
  await expect(h.api.flush()).resolves.toBe(false);
  expect(h.reads).toHaveLength(0); expect(h.writes).toHaveLength(0);
  h.setProvider(true); await expect(h.api.load()).resolves.toBe(true);
  expect(h.api.state.bookmarks).toEqual(savedSnapshot().bookmarks);
});

it.each(['FILE_NOT_FOUND', 'DIR_NOT_FOUND'])('creates a new profile only after explicit remote %s', async code => {
  const h = setup(); h.setReadError(new Error(code)); h.initialize(); edit(h);
  await expect(h.api.flush()).resolves.toBe(true);
  expect(h.reads.length).toBeGreaterThan(0); expect(h.writes).toHaveLength(1);
  expect((await h.decoded()).bookmarks[0].title).toBe('New bookmark');
});

it('does not lose local edits or overwrite the old file when the first read is delayed', async () => {
  const h = setup(); const original = await h.seedFile(); h.initialize();
  const gate = deferred<void>(); const entered = deferred<void>();
  h.setReadHook(() => { entered.resolve(); return gate.promise; });
  const loading = h.api.load(); await entered.promise; edit(h);
  const saving = h.api.flush(); gate.resolve();
  await expect(loading).resolves.toBe(false); await expect(saving).resolves.toBe(false);
  expect(h.api.state.bookmarks[0].title).toBe('New bookmark');
  expect(h.files.get(profilePath('synthetic'))).toBe(original);
  expect(h.writes).toHaveLength(0); expect(h.reads).toHaveLength(1);
  expect(h.local.get('coc_web_browser_state')).toContain('New bookmark');
});

it('allows retry after a failed read without discarding the stored profile', async () => {
  const h = setup(); await h.seedFile(); h.initialize(); h.setReadError(new Error('NETWORK_TIMEOUT'));
  await expect(h.api.load()).resolves.toBe(false);
  h.setReadError(null); await expect(h.api.load()).resolves.toBe(true); edit(h);
  await expect(h.api.flush()).resolves.toBe(true);
  expect((await h.decoded()).bookmarks).toHaveLength(2);
});

it('does not overwrite newer local edits with an older snapshot after a successful load', async () => {
  const h = setup(); await h.seedFile(); await h.api.load(); edit(h);
  await expect(h.api.load()).resolves.toBe(false);
  expect(h.api.state.bookmarks).toHaveLength(2);
  await expect(h.api.flush()).resolves.toBe(true);
  expect((await h.decoded()).bookmarks).toHaveLength(2);
});

it('retries a failed write without claiming that it was saved', async () => {
  const h = setup(); const original = await h.seedFile(); await h.api.load(); edit(h);
  h.setWriteError(new Error('DISK_FULL'));
  await expect(h.api.flush()).rejects.toThrow('DISK_FULL');
  expect(h.files.get(profilePath('synthetic'))).toBe(original);
  h.setWriteError(null); await expect(h.api.flush()).resolves.toBe(true);
  expect((await h.decoded()).bookmarks).toHaveLength(2);
});

it.each(['logout', 'other-user', 'other-key', 'provider'])('does not write if context changes during encryption: %s', async change => {
  const h = setup(); const original = await h.seedFile(); await h.api.load(); edit(h);
  const gate = deferred<void>(); const entered = deferred<void>();
  h.setEncryptHook(() => { entered.resolve(); return gate.promise; });
  const saving = h.api.flush(); await entered.promise;
  if (change === 'provider') h.setProvider(false);
  else h.setIdentity(change === 'logout' ? null : { username: change === 'other-user' ? 'other' : 'synthetic', seed: 'changed-key' });
  gate.resolve(); await expect(saving).resolves.toBe(false);
  expect(h.files.get(profilePath('synthetic'))).toBe(original); expect(h.writes).toHaveLength(0);
});

it('ignores an old account read that completes after identity changed', async () => {
  const h = setup(); const original = await h.seedFile();
  const gate = deferred<void>(); const entered = deferred<void>();
  h.setReadHook(() => { entered.resolve(); return gate.promise; });
  const loading = h.api.load(); await entered.promise;
  h.setIdentity({ username: 'other', seed: 'other-key' }); gate.resolve();
  await expect(loading).resolves.toBe(false);
  expect(h.api.state.bookmarks).toHaveLength(0);
  expect(h.files.get(profilePath('synthetic'))).toBe(original); expect(h.writes).toHaveLength(0);
});

it('keeps edits made during a refresh of the already loaded remote version', async () => {
  const h = setup(); await h.seedFile(); await h.api.load();
  const gate = deferred<void>(); const entered = deferred<void>();
  h.setReadHook(() => { entered.resolve(); return gate.promise; });
  const refreshing = h.api.load(); await entered.promise; edit(h); gate.resolve();
  await expect(refreshing).resolves.toBe(false);
  h.setReadHook(null); await expect(h.api.flush()).resolves.toBe(true);
  expect((await h.decoded()).bookmarks).toHaveLength(2);
});

it('does not silently overwrite a different remote edit with pending local changes', async () => {
  const h = setup(); await h.seedFile(); await h.api.load(); edit(h);
  const remote = savedSnapshot(); remote.bookmarks[0].title = 'Other client edit';
  const otherBytes = await h.seedFile(remote);
  await expect(h.api.load()).resolves.toBe(false);
  await expect(h.api.flush()).resolves.toBe(false);
  expect(h.files.get(profilePath('synthetic'))).toBe(otherBytes);
  expect(h.api.state.bookmarks.map((b: any) => b.title)).toEqual(['Saved bookmark', 'New bookmark']);
  expect(h.writes).toHaveLength(0);
});

it('does not copy the previous account bookmarks into a new account profile', async () => {
  const h = setup(); const original = await h.seedFile(); await h.api.load();
  h.setIdentity({ username: 'other', seed: 'other-key' });
  await expect(h.api.load()).resolves.toBe(false);
  expect(h.api.state.bookmarks).toHaveLength(0); edit(h);
  await expect(h.api.flush()).resolves.toBe(true);
  expect((await h.decoded()).bookmarks.map((b: any) => b.title)).toEqual(['New bookmark']);
  expect(h.files.get(profilePath('synthetic'))).toBe(original);
  expect(h.writes).toEqual([profilePath('other')]);
});

it('can load the untouched old file when its actual key becomes available again', async () => {
  const h = setup(); const original = await h.seedFile(); h.initialize();
  h.setIdentity({ username: 'synthetic', seed: 'wrong-key' });
  await expect(h.api.load()).resolves.toBe(false);
  await expect(h.api.flush()).resolves.toBe(false);
  h.setIdentity({ username: 'synthetic', seed: 'synthetic-test-key' });
  await expect(h.api.load()).resolves.toBe(true);
  expect(h.api.state.bookmarks).toEqual(savedSnapshot().bookmarks);
  expect(h.files.get(profilePath('synthetic'))).toBe(original); expect(h.writes).toHaveLength(0);
});

it('does not fall back to a local-only write when the remote provider disappears', async () => {
  const h = setup(); const original = await h.seedFile(); await h.api.load(); edit(h);
  h.setProvider(false); await expect(h.api.flush()).resolves.toBe(false);
  expect(h.files.get(profilePath('synthetic'))).toBe(original); expect(h.writes).toHaveLength(0);
  h.setProvider(true); await expect(h.api.flush()).resolves.toBe(true);
  expect((await h.decoded()).bookmarks).toHaveLength(2);
  expect(h.status()).not.toContain('not saved');
});

it('can retry pending local edits after a failed refresh of the known remote version', async () => {
  const h = setup(); await h.seedFile(); await h.api.load(); edit(h);
  h.setReadError(new Error('NETWORK_TIMEOUT')); await expect(h.api.load()).resolves.toBe(false);
  await expect(h.api.flush()).resolves.toBe(false);
  h.setReadError(null); await expect(h.api.flush()).resolves.toBe(true);
  expect((await h.decoded()).bookmarks).toHaveLength(2);
  expect(h.status()).not.toContain('not saved');
});

it('clears the blocked status when a retry confirms that a new profile is absent', async () => {
  const h = setup(); h.initialize(); edit(h); h.setReadError(new Error('NETWORK_TIMEOUT'));
  await expect(h.api.flush()).resolves.toBe(false);
  expect(h.status()).toContain('not saved');
  h.setReadError(new Error('FILE_NOT_FOUND')); await expect(h.api.flush()).resolves.toBe(true);
  expect(h.writes).toHaveLength(1); expect(h.status()).not.toContain('not saved');
});

it('creates a persistent warning in the real status-less browser markup and hides it after recovery', async () => {
  const h = setup(); await h.seedFile(); h.initialize();
  h.setIdentity({ username: 'synthetic', seed: 'wrong-key' });
  await expect(h.api.flush()).resolves.toBe(false);
  expect(h.warningVisible()).toBe(true); expect(h.status()).toContain('existing file');
  h.setIdentity({ username: 'synthetic', seed: 'synthetic-test-key' });
  await expect(h.api.load()).resolves.toBe(true);
  expect(h.warningVisible()).toBe(false); expect(h.writes).toHaveLength(0);
});

it('does not re-activate the parent browser after opening the bookmark manager', () => {
  const dom = new JSDOM('<section id="browser"><button id="manage">Manage</button></section>');
  try {
    const events: string[] = [];
    const manage = dom.window.document.getElementById('manage');
    const statement = init.body!.statements.find(node => ts.isIfStatement(node) && node.expression.getText(ast) === 'elements.manage')!;
    const sandbox = { elements: { manage }, openWebBrowserManagerPanel: () => events.push('manager-open'), closeWebBrowserActionsMenu: () => {} };
    vm.createContext(sandbox); vm.runInContext(statement.getText(ast), sandbox);
    dom.window.document.getElementById('browser').addEventListener('click', () => events.push('parent-activated'));
    manage.click();
    expect(events).toEqual(['manager-open']);
  } finally { dom.window.close(); }
});

it.each(['mousedown', 'touchstart'])('does not queue deferred parent activation from the manager command: %s', eventType => {
  const dom = new JSDOM('<section id="browser"><button id="manage">Manage</button></section>');
  try {
    const events: string[] = [], pending: Array<() => void> = [];
    const panel = dom.window.document.getElementById('browser'), manage = dom.window.document.getElementById('manage');
    const binding = init.body!.statements.find(node => ts.isIfStatement(node) && node.expression.getText(ast) === 'elements.manage')!;
    const draggable = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'makePanelDraggable') as ts.FunctionDeclaration;
    const name = eventType === 'mousedown' ? 'bringPanelToFront' : 'bringTouchedPanelToFront';
    const activation = draggable.body!.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)!;
    const sandbox: any = { panel, elements: { manage }, setTimeout: (callback: () => void) => pending.push(callback),
      bringToFront: () => events.push('parent-activated'), openWebBrowserManagerPanel: () => events.push('manager-open'), closeWebBrowserActionsMenu: () => {} };
    vm.createContext(sandbox); vm.runInContext(activation.getText(ast) + '\n' + binding.getText(ast), sandbox);
    panel.addEventListener(eventType, sandbox[name]);
    manage.dispatchEvent(new dom.window.Event(eventType, { bubbles: true })); manage.click();
    pending.forEach(callback => callback());
    expect(events).toEqual(['manager-open']);
  } finally { dom.window.close(); }
});

it('does not claim that a new bookmark was saved when the stored profile is unreadable', async () => {
  const h = setup(); const original = await h.seedFile(undefined, 'unavailable-original-key'); h.initialize();
  await expect(h.api.load()).resolves.toBe(false);
  h.api.state.history.push('https://example.invalid/new'); h.api.state.index = 1;
  h.api.toggleBookmark();
  expect(h.notification.mock.calls[0][0]).toBe('Bookmark added.');
  await expect(h.api.flush()).resolves.toBe(false);
  expect(h.files.get(profilePath('synthetic'))).toBe(original);
});
