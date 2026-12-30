import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';

const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '../../server/legacy/sheet/4/coc/225');
const manager = fs.readFileSync(path.join(root, 'js/ui/window-manager.js'), 'utf8');
const rooms = fs.readFileSync(path.join(root, 'js/modules/rooms.js'), 'utf8');

function section(source: string, start: string, end: string) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  if (from < 0 || to < from) throw new Error(`Missing ${start}`);
  return source.slice(from, to);
}

function startupHarness() {
  let user = 'testkeeper', room = 'room-a';
  const data = new Map<string, string>();
  const calls: string[] = [];
  const key = (base: string) => `${base}__room__${room}`;
  const storage = {
    getUser: () => user,
    getItem: (name: string) => data.get(`${user}/${name}`) || null,
    setItem: (name: string, value: string) => data.set(`${user}/${name}`, value),
  };
  const sandbox: any = {
    window: { rooms: { getActiveId: () => room }, VELLUM_BUILD: { id: 'test' } },
    appStorage: storage, Map, JSON, Promise,
    WINDOW_STATE_KEY_BASE: 'coc_window_states', APP_HOST_INSTANCES_KEY_BASE: 'coc_app_host_instances',
    getWindowStateStorageKey: () => key('coc_window_states'),
    getAppHostInstancesStorageKey: () => key('coc_app_host_instances'),
    getStartupApps: () => ['app:default', 'chatPanel'],
    _getRoomStartupPlan: (entries: any) => ({ entries, policy: { enabled: true, maxItems: 48 } }),
    _dedupeStartupEntries: (entries: any) => entries,
    _resolveStartupEntryTarget: (entry: string) => entry.startsWith('app:')
      ? { type: 'app', appId: entry.slice(4) } : { type: 'panel', panelId: entry },
    _startupRunGeneration: 0, reportStartupJourney: () => undefined,
    getStartupWindowStateForEntry: () => 'normal',
    _findStartupAppPanel: () => null,
    document: { getElementById: () => null },
    _runStartupEntryWithRetry: (entry: string) => { calls.push(entry); return Promise.resolve(true); },
  };
  const helper = manager.includes('var _savedRoomWindowLayouts = new Map();')
    ? section(manager, 'var _savedRoomWindowLayouts = new Map();', '// Save window state for a single panel') : '';
  vm.runInNewContext(helper + section(manager, 'function runStartupApps()', 'function renderStartupManagerList()'), sandbox);
  return { sandbox, calls, storage, key, data,
    user: (value: string) => { user = value; }, room: (value: string) => { room = value; } };
}

describe('Room-specific window memory', () => {
  it('uses manifest defaults for a new room', async () => {
    const h = startupHarness();
    await h.sandbox.runStartupApps();
    expect(h.calls).toEqual(['app:default', 'chatPanel']);
  });

  it('keeps the last visible default in front even when an earlier app finishes later', async () => {
    const h = startupHarness();
    const dom = new JSDOM('<div id="sheet" class="open panel-maximized"></div><div id="rolls" class="open"></div>');
    try {
      let finishSheet: () => void = () => undefined;
      const sheetReady = new Promise<boolean>(resolve => { finishSheet = () => resolve(true); });
      const focused: string[] = [];
      h.sandbox.document = dom.window.document;
      h.sandbox.getStartupApps = () => ['app:sheet', 'app:rolls', 'chatPanel'];
      h.sandbox.getStartupWindowStateForEntry = (entry: string) =>
        entry === 'chatPanel' ? 'minimized' : entry === 'app:sheet' ? 'maximized' : 'normal';
      h.sandbox._findStartupAppPanel = (target: any) => dom.window.document.getElementById(target.appId);
      h.sandbox.bringToFront = (panel: any) => focused.push(panel.id);
      h.sandbox._runStartupEntryWithRetry = (entry: string) => {
        if (entry === 'app:sheet') return sheetReady.then(ok => { focused.push('sheet'); return ok; });
        if (entry === 'app:rolls') focused.push('rolls');
        return Promise.resolve(true);
      };
      const startup = h.sandbox.runStartupApps();
      finishSheet();
      await startup;
      expect(focused).toEqual(['rolls', 'sheet', 'rolls']);
      expect(dom.window.document.getElementById('sheet')!.classList.contains('panel-maximized')).toBe(true);
    } finally { dom.window.close(); }
  });

  it('keeps maximized app controls inside the usable viewport as desktop chrome changes', () => {
    const dom = new JSDOM('<div class="app-host-panel panel-maximized"></div>');
    try {
      let safeTop = 38;
      const sandbox = { window: dom.window, document: dom.window.document };
      vm.runInNewContext(fs.readFileSync(path.join(root, 'js/ui/window-manager/viewport-recovery.js'), 'utf8'), sandbox);
      const api = (dom.window as any).VellumWindowModules.viewportRecovery.install({
        panelIds: [], getWindowManagerZoomScale: () => 1, getPanelSafeTop: () => safeTop,
      });
      api.recoverAll();
      const style = dom.window.document.documentElement.style;
      expect(style.getPropertyValue('--vellum-app-maximized-top')).toBe('38px');
      expect(style.getPropertyValue('--vellum-app-maximized-height')).toBe(`${dom.window.innerHeight - 38}px`);
      const writes = jest.spyOn(style, 'setProperty');
      api.recoverAll();
      expect(writes).not.toHaveBeenCalled();
      safeTop = 64;
      api.recoverAll();
      expect(style.getPropertyValue('--vellum-app-maximized-top')).toBe('64px');
      expect(style.getPropertyValue('--vellum-app-maximized-height')).toBe(`${dom.window.innerHeight - 64}px`);
    } finally { dom.window.close(); }
  });

  it('does not reopen a closed default app or override a saved panel', async () => {
    const h = startupHarness();
    h.storage.setItem(h.key('coc_app_host_instances'), JSON.stringify({ instances: [], timestamp: 1 }));
    h.storage.setItem(h.key('coc_window_states'), JSON.stringify({ chatPanel: { isOpen: false } }));
    await h.sandbox.runStartupApps();
    expect(h.calls).toEqual([]);
  });

  it('keeps saved non-default app windows without reapplying manifest window states', async () => {
    const h = startupHarness();
    h.storage.setItem(h.key('coc_app_host_instances'), JSON.stringify({
      instances: [{ appId: 'other', left: '90px', top: '120px', minimized: true }], timestamp: 1,
    }));
    await h.sandbox.runStartupApps();
    expect(h.calls).toEqual(['chatPanel']);
  });

  it('does not borrow a different room or account layout', async () => {
    const h = startupHarness();
    h.storage.setItem(h.key('coc_app_host_instances'), JSON.stringify({ instances: [] }));
    await h.sandbox.runStartupApps();
    expect(h.calls).toEqual(['chatPanel']);
    h.calls.length = 0; h.room('room-b');
    await h.sandbox.runStartupApps();
    expect(h.calls).toEqual(['app:default', 'chatPanel']);
    h.calls.length = 0; h.room('room-a'); h.user('player1');
    await h.sandbox.runStartupApps();
    expect(h.calls).toEqual(['app:default', 'chatPanel']);
  });

  it('falls back to defaults when saved instance data is corrupt', async () => {
    const h = startupHarness();
    h.storage.setItem(h.key('coc_app_host_instances'), '{broken');
    await h.sandbox.runStartupApps();
    expect(h.calls).toEqual(['app:default', 'chatPanel']);
  });

  it('does not treat a pre-startup empty snapshot as an intentional user layout', async () => {
    const h = startupHarness();
    h.storage.setItem(h.key('coc_app_host_instances'), JSON.stringify({ instances: [], roomInitialized: false }));
    h.storage.setItem(h.key('coc_window_states'), JSON.stringify({ chatPanel: { isOpen: false } }));
    await h.sandbox.runStartupApps();
    expect(h.calls).toEqual(['app:default', 'chatPanel']);
  });

  it('persists maximized state with the normal-sized restoration rectangle', async () => {
    const dom = new JSDOM('<div id="appHostPanel_1" class="open panel-maximized" style="z-index:3001"></div>');
    try {
      const panel = dom.window.document.getElementById('appHostPanel_1');
      let stored: any;
      const sandbox: any = {
        window: dom.window, document: dom.window.document,
        appHostInstances: new Map([['apphost_1', { appId: 'app-a' }]]),
        getAppHostPanelByInstanceId: () => panel, _lastFocusedAppInstanceId: 'apphost_1',
        originalPanelStates: new Map([['appHostPanel_1', { left: '75px', top: '95px', width: '640px', height: '480px' }]]),
        _workspaceAssignments: {}, currentWorkspace: 1, appHostInstanceCounter: 1,
        _initializedRoomWindowLayouts: new Set(['room-a']), readSavedRoomWindowLayout: () => ({ scope: 'room-a' }),
        getAppHostInstancesStorageKey: () => 'instances',
        appStorage: { setItem: (_key: string, value: string) => { stored = JSON.parse(value); } },
      };
      vm.runInNewContext(section(manager, 'function saveAppHostInstances()', 'async function restoreAppHostInstances()'), sandbox);
      sandbox.saveAppHostInstances();
      expect(stored.instances[0]).toMatchObject({
        appId: 'app-a', maximized: true, left: '75px', top: '95px', width: '640px', height: '480px',
      });
    } finally { dom.window.close(); }
  });

  it('does not overwrite a saved layout with an unfinished startup snapshot', () => {
    const dom = new JSDOM('<div id="chatPanel" style="display:none"></div>');
    try {
      const writes: string[] = [];
      const sandbox: any = {
        window: dom.window, document: dom.window.document, appHostInstances: new Map(),
        _initializedRoomWindowLayouts: new Set(), readSavedRoomWindowLayout: () => ({ scope: 'room-a' }),
        appStorage: { getItem: () => '{}', setItem: (key: string) => writes.push(key) },
        getWindowStateStorageKey: () => 'windows__room_a', getAppHostInstancesStorageKey: () => 'apps__room_a',
        appHostInstanceCounter: 0, _workspaceAssignments: {}, currentWorkspace: 1,
      };
      vm.runInNewContext(section(manager, 'function saveWindowState(', '// Save all window states') +
        section(manager, 'function saveAppHostInstances()', 'async function restoreAppHostInstances()'), sandbox);
      sandbox.saveWindowState('chatPanel');
      sandbox.saveAppHostInstances();
      expect(writes).toEqual([]);
    } finally { dom.window.close(); }
  });

  it('keeps a live map subscribed while suspended but permits hibernation after leaving', () => {
    let verified = true;
    let tick!: () => void;
    const state = { appId: 'ttrpg-map', lifecycleState: 'suspended' };
    const slept: string[] = [];
    const sandbox: any = {
      window: { setTimeout: (callback: () => void) => { tick = callback; return 1; } },
      appHostInstances: new Map([['map', state]]), clearAppHostHibernateTimer: () => undefined,
      getAppHostPanelByInstanceId: () => ({}), getAppHostIframeByInstanceId: () => ({}),
      getCanonicalAppHostAppId: (app: any) => app.appId,
      getAppHostActiveGameState: () => ({ verified }), getAppHostActiveGameName: () => verified ? 'game' : '',
      hasLiveAppHostOperation: () => false, hibernateAppHostInstance: (id: string) => slept.push(id),
    };
    vm.runInNewContext(section(manager, 'function scheduleAppHostHibernate(', 'function reconcileConstrainedAppHostForeground('), sandbox);
    const schedule = () => sandbox.scheduleAppHostHibernate('map', { hibernateWhenHidden: true });
    schedule();
    const initial = tick;
    tick();
    expect(slept).toEqual([]);
    expect(tick).not.toBe(initial);
    verified = false;
    tick();
    expect(slept).toEqual(['map']);
    verified = true;
    state.appId = 'video';
    schedule();
    tick();
    expect(slept).toEqual(['map', 'map']);
  });

  it('waits for the newer registry when a background refresh supersedes startup', async () => {
    const reads: Array<(room: any) => void> = [];
    const sandbox: any = {
      _roomsById: new Map(), _roomRegistryLoadSequence: 0, _pendingRoomSaves: new WeakSet(),
      getRoomsUserName: () => 'tester', readRoomsDeleteTombstones: () => ({}),
      sanitizeRoomId: String, readFallbackRoom: () => null,
      readJsonFromVfs: () => new Promise(resolve => reads.push(resolve)),
      normalizeRoomPayload: (value: any) => value, applyFallbackRoomAppsIfNewer: (value: any) => value,
      applyFallbackRoomStartupIfNewer: (value: any) => value, buildDebugSafeClone: () => null,
      writeLastBrandingDebugSnapshot: () => undefined,
    };
    vm.runInNewContext(section(rooms, 'async function loadRoomsFromRegistry(', 'function withRoomsRegistryWriteLock('), sandbox);
    const registry = { rooms: [{ id: 'target', file: 'target.json' }] };
    const first = sandbox.loadRoomsFromRegistry(registry).then(() => sandbox._roomsById.get('target'));
    const latest = sandbox.loadRoomsFromRegistry(registry);
    reads[0]({ id: 'target', version: 1 });
    await new Promise(resolve => setImmediate(resolve));
    reads[1]({ id: 'target', version: 2 });
    await latest;
    expect(await first).toEqual({ id: 'target', version: 2 });
  });

  it('does not open an old room window after the async launch check changes scope', async () => {
    let scope = 'room-a';
    const launches: string[] = [];
    const sandbox: any = {
      window: {}, appHostInstances: new Map(), appHostInstanceCounter: 0,
      readSavedRoomWindowLayout: () => ({ scope }),
      getAppHostInstancesStorageKey: () => scope,
      appStorage: { getItem: () => JSON.stringify({ instances: [{ appId: 'player' }] }) },
      getAppHostPiWindowPolicy: () => ({}),
      getInstalledApps: () => [{ id: 'player' }],
      isInstalledAppVisible: () => true,
      createAppHostInstance: () => { launches.push(scope); return null; },
    };
    vm.runInNewContext(section(manager, 'async function restoreAppHostInstances()', '// Save hooks'), sandbox);
    const restore = sandbox.restoreAppHostInstances();
    scope = 'room-b';
    await restore;
    expect(launches).toEqual([]);
    await sandbox.restoreAppHostInstances();
    expect(launches).toEqual(['room-b']);
  });

  it('saves the departing room before changing the storage scope', async () => {
    let active = 'room-a';
    const saves: string[] = [];
    const reloadOrder: string[] = [];
    const markers = new Map<string, string>();
    const sandbox: any = {
      window: { saveAllDesktopState: () => saves.push(active), setTimeout: () => reloadOrder.push('reload'),
        VELLUM_BUILD: { id: 'same-build' }, sessionStorage: { setItem: (key: string, value: string) => markers.set(key, value) } },
      _roomsById: new Map([['room-a', { id: 'room-a' }], ['room-b', { id: 'room-b', compatSystemId: 'coc' }]]),
      _roomAutoSaveTimer: null, _roomAutoSaveQueued: false,
      assertRoomSessionEpoch: () => undefined, ensureLoaded: async () => undefined,
      sanitizeRoomId: (id: string) => id, getActiveRoomId: () => active,
      isActionAllowed: () => true, setActiveRoomId: (id: string) => { active = id; },
      removeStoredItem: () => undefined, setStoredItem: () => undefined,
      flushSharedRoomSelectionNow: async () => undefined, ROOMS_PENDING_APPLY_KEY: 'pending',
      getStorage: () => null,
      consumeRoomManifestStartupUrl: () => undefined,
      roomRequiredFlushInstalledRegistry: async () => { reloadOrder.push('app-registry-flushed'); },
      PENDING_REQUESTED_ROOM_KEY: 'requested', console,
    };
    vm.runInNewContext(section(rooms, 'async function apply(roomId, options)', 'async function saveRoom('), sandbox);
    await sandbox.apply('room-b', { fullReload: true, showProgress: false, persistCurrentBeforeSwitch: false });
    expect(saves).toEqual(['room-a']);
    expect(active).toBe('room-b');
    expect(reloadOrder).toEqual(['app-registry-flushed', 'reload']);
    expect(JSON.parse(markers.get('vellum_update_reload_v1') || 'null')).toMatchObject({
      buildId: 'same-build', reason: 'room-switch',
    });
  });

  it('waits for a fresh settings snapshot instead of returning while an older flush is in flight', async () => {
    const mirror = fs.readFileSync(path.join(root, 'js/modules/settings-mirror.js'), 'utf8');
    let active = 'room-a', release: any, started: any;
    const blocked = new Promise(resolve => { release = resolve; });
    const writing = new Promise(resolve => { started = resolve; });
    const written: string[] = [];
    const sandbox: any = {
      _flushInFlight: false, _flushQueued: false, _flushCompletion: null,
      ensureSettingsDirAndMirror: async () => undefined,
      collectMirroredSettings: () => ({ room: active }),
      mergeSharedRoomSelection: async (value: any) => value,
      recordDebug: () => undefined, getLocalDirtyInfo: () => null, summarizeValues: (value: any) => value,
      SETTINGS_SCHEMA: 'test', getSettingsMirrorUserName: () => 'testkeeper', clearLocalDirty: () => undefined,
      scheduleSettingsFlush: () => undefined,
      writeSettingsPayloadToVfs: async (payload: any) => {
        written.push(payload.values.room);
        if (written.length === 1) { started(); await blocked; }
        return true;
      },
    };
    vm.runInNewContext(section(mirror, 'async function flushSettingsNow(', 'async function refreshFromServer('), sandbox);
    const first = sandbox.flushSettingsNow('older');
    await writing;
    active = 'room-b';
    let settled = false;
    const second = sandbox.flushSettingsNow('room-switch', { awaitQueued: true }).then((value: any) => {
      settled = true; return value;
    });
    await Promise.resolve(); await Promise.resolve();
    const completedBeforeWrite = settled;
    release();
    await first; await second;
    expect(completedBeforeWrite).toBe(false);
    expect(written).toEqual(['room-a', 'room-b']);
  });
});
