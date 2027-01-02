(function (root) {
  'use strict';

  var STORAGE_KEY = 'dosMachineStateV1';

  var defaults = {
    presetId: 'dos-app',
    sharedDir: 'home:/Documents/DOS Shared',
    sharedDirRef: {
      source: 'home',
      canonicalPath: 'home:/Documents/DOS Shared',
      backendPath: '',
      displayPath: 'home:/Documents/DOS Shared'
    },
    programDir: '',
    programDirRef: null,
    launchCommand: '',
    runtimeSource: 'Bundled local js-dos runtime',
    scaleMode: 'pixelated',
    viewportMode: 'native',
    mouseMode: 'desktop',
    gamepadMode: 'off',
    keyboardPadEnabled: false,
    keyboardPadMap: {
      up: 'KeyW',
      down: 'KeyS',
      left: 'KeyA',
      right: 'KeyD',
      a: 'KeyJ',
      b: 'KeyK',
      x: 'KeyU',
      y: 'KeyI',
      l: 'KeyQ',
      r: 'KeyE'
    },
    aspectCorrection: false,
    renderOutput: 'surface',
    renderScaler: 'none',
    cpuPreset: 'auto',
    cpuCore: 'auto',
    xms: true,
    ems: true,
    umb: true,
    audioEnabled: true,
    sbType: 'sb16',
    gus: false,
    pcSpeaker: true,
    mpu401: 'intelligent',
    graphicsMachine: 'svga_s3',
    frameskip: 0,
    ipxEnabled: false,
    ipxBackendName: 'netherlands',
    ipxBackendHost: 'wss://netherlands.dos.zone',
    ipxRoom: 'vellum',
    crtOverlay: true,
    crtMode: 'overlay',
    focusView: false,
    inspectorOpen: false,
    inspectorSection: 'program',
    logOpen: false,
    lastImportAt: 0,
    lastSyncAt: 0,
    lastImportSummary: '',
    lastSyncSummary: '',
    activeRecentProfileId: '',
    recentPrograms: []
  };

  function cloneDefaults() {
    return JSON.parse(JSON.stringify(defaults));
  }

  var api = {
    defaults: defaults,
    load: function () {
      return root.DosMachineHost.storage.get(STORAGE_KEY).then(function (saved) {
        if (!saved || typeof saved !== 'object') return cloneDefaults();
        return Object.assign(cloneDefaults(), saved);
      }).catch(function () {
        return cloneDefaults();
      });
    },
    save: function (state) {
      var next = Object.assign(cloneDefaults(), state || {});
      return root.DosMachineHost.storage.set(STORAGE_KEY, next).then(function () {
        return next;
      });
    }
  };

  root.DosMachineConfigStore = api;
})(window);
