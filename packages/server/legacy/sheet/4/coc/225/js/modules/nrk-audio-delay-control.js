(function () {
  'use strict';

  var BUILD = '1.5.7';
  var MARKER = '__vellumNrkAudioDelayControl';
  var STORAGE_KEY = 'vellum_nrk_audio_delay_ms';
  var TEST_STORAGE_KEY = 'vellum_nrk_audio_drift_test';
  var VFS_APP_ID = 'nrk-tv';
  var VFS_APP_SETTINGS_DIR = 'apps/nrk-tv';
  var VFS_APP_SETTINGS_PATH = VFS_APP_SETTINGS_DIR + '/settings.json';
  var VFS_SETTINGS_FILE = 'audio-delay.json';
  var VFS_SAVE_DEBOUNCE_MS = 250;
  var STEP_MS = 50;
  var MIN_DELAY_MS = -2000;
  var MAX_DELAY_MS = 2000;
  var MAX_DRIFT_MS_PER_MINUTE = 1000;

  if (window[MARKER] && window[MARKER].build === BUILD) return;

  var state = window[MARKER] || {};
  state.build = BUILD;
  state.delayMs = typeof state.delayMs === 'number' ? clamp(state.delayMs) : loadDelay();
  state.test = state.test && typeof state.test === 'object' ? normalizeTestSettings(state.test) : loadTestSettings();
  state.testRunning = false;
  state.testStartedAt = 0;
  state.testTimer = 0;
  state.graphs = new WeakMap();
  state.graphVideos = [];
  state.activeVideoCount = 0;
  state.lastError = null;
  state.persistenceUser = '';
  state.persistenceStore = 'localStorage';
  state.persistenceLoaded = false;
  state.persistenceLoading = false;
  state.persistenceDirtyAt = 0;
  state.persistenceLoadStartedAt = 0;
  state.persistenceSaveTimer = 0;
  state.persistenceSavePromise = null;
  state.persistenceError = '';
  state.pendingVfsWrite = !!state.pendingVfsWrite;
  state.persistenceRetryTimer = state.persistenceRetryTimer || 0;
  window[MARKER] = state;

  function clamp(value) {
    var number = Number(value);
    if (!Number.isFinite(number)) number = 0;
    return Math.max(MIN_DELAY_MS, Math.min(MAX_DELAY_MS, Math.round(number)));
  }

  function clampDrift(value) {
    var number = Number(value);
    if (!Number.isFinite(number)) number = 0;
    return Math.max(-MAX_DRIFT_MS_PER_MINUTE, Math.min(MAX_DRIFT_MS_PER_MINUTE, Math.round(number)));
  }

  function loadDelay() {
    try {
      return clamp(localStorage.getItem(STORAGE_KEY) || 0);
    } catch (_) {
      return 0;
    }
  }

  function loadTestSettings() {
    try {
      var raw = JSON.parse(localStorage.getItem(TEST_STORAGE_KEY) || '{}');
      return normalizeTestSettings(raw);
    } catch (_) {
      return { startMs: 0, driftMsPerMinute: 0 };
    }
  }

  function firstPresentNumber(source, keys, fallback) {
    source = source || {};
    for (var i = 0; i < keys.length; i += 1) {
      var value = source[keys[i]];
      if (value !== undefined && value !== null && value !== '') return value;
    }
    return fallback;
  }

  function normalizeTestSettings(value) {
    value = value || {};
    return {
      startMs: clamp(firstPresentNumber(value, ['startMs', 'audioStartMs'], 0)),
      driftMsPerMinute: clampDrift(firstPresentNumber(value, ['driftMsPerMinute', 'audioDriftMsPerMinute'], 0))
    };
  }

  function hasPersistedAudioSettings(value) {
    var source = value && value.settings && typeof value.settings === 'object' ? value.settings : (value || {});
    if (source.delayMs !== undefined || source.audioDelayMs !== undefined ||
        source.audioOffsetMs !== undefined || source.audioDelayOffsetMs !== undefined) {
      return true;
    }
    var test = source.test || source.driftTest || source.audioDelayTest || source.audioDriftTest || {};
    return !!(test && typeof test === 'object' &&
      (test.startMs !== undefined || test.audioStartMs !== undefined ||
        test.driftMsPerMinute !== undefined || test.audioDriftMsPerMinute !== undefined));
  }

  function normalizePersistedSettings(value) {
    var source = value && value.settings && typeof value.settings === 'object' ? value.settings : (value || {});
    return {
      delayMs: clamp(firstPresentNumber(source, ['delayMs', 'audioDelayMs', 'audioOffsetMs', 'audioDelayOffsetMs'], 0)),
      test: normalizeTestSettings(source.test || source.driftTest || source.audioDelayTest || source.audioDriftTest || source)
    };
  }

  function settingsSnapshot() {
    return {
      delayMs: clamp(state.delayMs),
      test: normalizeTestSettings(state.test)
    };
  }

  function defaultPersistedSettings() {
    return {
      delayMs: 0,
      test: { startMs: 0, driftMsPerMinute: 0 }
    };
  }

  function isMissingVfsSettingsError(error) {
    return /file[_ -]?not[_ -]?found|enoent|settings file is empty|settings missing/i.test(String((error && error.message) || error || ''));
  }

  function saveLocalSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, String(clamp(state.delayMs)));
    } catch (_) {}
    try {
      localStorage.setItem(TEST_STORAGE_KEY, JSON.stringify(normalizeTestSettings(state.test)));
    } catch (_) {}
  }

  function saveTestSettings() {
    savePersistentSettings();
  }

  function getNonInteractiveOptions(source) {
    try {
      if (typeof window.getNonInteractiveVfsOptions === 'function') {
        return window.getNonInteractiveVfsOptions(source || 'nrk-audio-delay');
      }
    } catch (_) {}
    return {
      promptIfMissing: false,
      debugSource: source || 'nrk-audio-delay'
    };
  }

  function sanitizeUserName(value) {
    var text = String(value || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '');
    return text || 'user';
  }

  function currentVfsUser() {
    try {
      if (window.playerSession && typeof window.playerSession.getIdentityContext === 'function') {
        var context = window.playerSession.getIdentityContext() || {};
        var fromContext = context.localUsername || context.vellumUsername || context.vellumUser;
        if (fromContext) return sanitizeUserName(fromContext);
      }
    } catch (_) {}
    try {
      if (window.userManager && typeof window.userManager.getEffectiveIdentity === 'function') {
        var identity = window.userManager.getEffectiveIdentity() || {};
        if (identity.localUsername) return sanitizeUserName(identity.localUsername);
      }
    } catch (_) {}
    try {
      if (window.virtualFS && typeof window.virtualFS.getCurrentUser === 'function') {
        return sanitizeUserName(window.virtualFS.getCurrentUser());
      }
    } catch (_) {}
    try {
      if (window.userManager && typeof window.userManager.getCurrentUser === 'function') {
        return sanitizeUserName(window.userManager.getCurrentUser());
      }
    } catch (_) {}
    try {
      if (window.loginManager && typeof window.loginManager.getUsername === 'function') {
        return sanitizeUserName(window.loginManager.getUsername());
      }
    } catch (_) {}
    try {
      if (window.playerSession && typeof window.playerSession.getIdentityContext === 'function') {
        var fallbackContext = window.playerSession.getIdentityContext() || {};
        var onlineUser = fallbackContext.username || fallbackContext.tsimUsername || fallbackContext.loginUsername;
        if (onlineUser) return sanitizeUserName(onlineUser);
      }
    } catch (_) {}
    return 'user';
  }

  function vfsSettingsDir() {
    var user = currentVfsUser();
    state.persistenceUser = user;
    return 'home/' + user + '/.config/nrk-tv';
  }

  function vfsSettingsPath() {
    return vfsSettingsDir() + '/' + VFS_SETTINGS_FILE;
  }

  function hasVfs() {
    return !!(window.virtualFS &&
      typeof window.virtualFS.read === 'function' &&
      typeof window.virtualFS.write === 'function');
  }

  function decodeVfsData(data) {
    if (typeof data === 'string') return data;
    if (data instanceof ArrayBuffer && typeof TextDecoder === 'function') {
      return new TextDecoder('utf-8').decode(new Uint8Array(data));
    }
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(data) && typeof TextDecoder === 'function') {
      return new TextDecoder('utf-8').decode(new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength || 0));
    }
    return data === undefined || data === null ? '' : String(data);
  }

  function ensureVfsDirChain(dirPath) {
    if (!hasVfs() || typeof window.virtualFS.mkdir !== 'function') return Promise.resolve(false);
    var parts = String(dirPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    var current = '';
    var options = getNonInteractiveOptions('nrk-audio-delay:mkdir');
    var chain = Promise.resolve(true);
    parts.forEach(function (part) {
      current = current ? (current + '/' + part) : part;
      var path = current;
      chain = chain.then(function () {
        return window.virtualFS.mkdir(path, VFS_APP_ID, options).catch(function () {
          return true;
        });
      });
    });
    return chain;
  }

  function readVfsSettings() {
    if (!hasVfs()) return Promise.reject(new Error('VFS unavailable'));
    return readVfsJson(VFS_APP_SETTINGS_PATH).then(function (parsed) {
      if (!hasPersistedAudioSettings(parsed)) throw new Error('Audio delay settings missing from NRK settings');
      return normalizePersistedSettings(parsed);
    }).catch(function () {
      var path = vfsSettingsPath();
      return window.virtualFS.read(path).then(function (result) {
        var text = decodeVfsData(result && result.data);
        if (!text) throw new Error('Audio delay settings file is empty');
        return normalizePersistedSettings(JSON.parse(text));
      });
    });
  }

  function readVfsJson(path) {
    if (!hasVfs()) return Promise.reject(new Error('VFS unavailable'));
    return window.virtualFS.read(path).then(function (result) {
      var text = decodeVfsData(result && result.data);
      if (!text) throw new Error('Settings file is empty');
      return JSON.parse(text);
    });
  }

  function writeVfsSettings() {
    if (!hasVfs()) return Promise.resolve(false);
    var snapshot = settingsSnapshot();
    return ensureVfsDirChain(VFS_APP_SETTINGS_DIR).then(function () {
      return readVfsJson(VFS_APP_SETTINGS_PATH).catch(function () {
        return {
          version: 1,
          app: 'nrk-tv',
          settings: {}
        };
      });
    }).then(function (existing) {
      var payload = mergeAudioDelayIntoNrkSettings(existing, snapshot);
      return window.virtualFS.write(
        VFS_APP_SETTINGS_PATH,
        JSON.stringify(payload, null, 2),
        VFS_APP_ID,
        'application/json',
        getNonInteractiveOptions('nrk-audio-delay:write-settings')
      ).then(function () {
        writeLegacyVfsSettings(snapshot);
      });
    }).then(function () {
      state.persistenceStore = 'vfs';
      state.persistenceError = '';
      state.pendingVfsWrite = false;
      return true;
    }).catch(function (error) {
      state.persistenceStore = 'localStorage';
      state.persistenceError = String((error && error.message) || error || '');
      return false;
    });
  }

  function mergeAudioDelayIntoNrkSettings(existing, snapshot) {
    var payload = existing && typeof existing === 'object' ? existing : {};
    if (!payload || Array.isArray(payload)) payload = {};
    var rawSettings = null;
    if (!(payload.settings && typeof payload.settings === 'object')) {
      rawSettings = {};
      Object.keys(payload).forEach(function (key) {
        rawSettings[key] = payload[key];
      });
      payload = {
        version: 1,
        app: 'nrk-tv',
        settings: rawSettings
      };
    }
    payload.version = Number(payload.version) || 1;
    payload.app = payload.app || 'nrk-tv';
    payload.updatedAt = new Date().toISOString();
    payload.settings = payload.settings && typeof payload.settings === 'object' ? payload.settings : {};
    payload.settings.audioDelayMs = clamp(snapshot.delayMs);
    payload.settings.audioOffsetMs = clamp(snapshot.delayMs);
    payload.settings.audioDelayTest = normalizeTestSettings(snapshot.test);
    payload.settings.audioDriftTest = normalizeTestSettings(snapshot.test);
    return payload;
  }

  function writeLegacyVfsSettings(snapshot) {
    var dir = vfsSettingsDir();
    var path = dir + '/' + VFS_SETTINGS_FILE;
    var payload = JSON.stringify({
      version: 1,
      app: 'nrk-tv',
      module: 'nrk-audio-delay-control',
      updatedAt: new Date().toISOString(),
      user: state.persistenceUser || currentVfsUser(),
      settings: snapshot
    }, null, 2);
    return ensureVfsDirChain(dir).then(function () {
      return window.virtualFS.write(
        path,
        payload,
        VFS_APP_ID,
        'application/json',
        getNonInteractiveOptions('nrk-audio-delay:write-legacy')
      );
    }).catch(function () {
      return false;
    });
  }

  function savePersistentSettings(options) {
    options = options || {};
    state.persistenceDirtyAt = Date.now();
    saveLocalSettings();
    if (!hasVfs()) {
      state.persistenceStore = 'pending-vfs';
      state.pendingVfsWrite = true;
      schedulePersistenceRetry();
      return Promise.resolve(false);
    }
    if (state.persistenceSaveTimer) {
      clearTimeout(state.persistenceSaveTimer);
      state.persistenceSaveTimer = 0;
    }
    if (options.immediate) {
      state.persistenceSavePromise = writeVfsSettings();
      return state.persistenceSavePromise;
    }
    state.persistenceSaveTimer = setTimeout(function () {
      state.persistenceSaveTimer = 0;
      state.persistenceSavePromise = writeVfsSettings();
    }, VFS_SAVE_DEBOUNCE_MS);
    return Promise.resolve(true);
  }

  function schedulePersistenceRetry() {
    if (state.persistenceRetryTimer) return;
    state.persistenceRetryTimer = setTimeout(function () {
      state.persistenceRetryTimer = 0;
      ensureVfsPersistenceReady();
    }, 1000);
  }

  function ensureVfsPersistenceReady() {
    if (!hasVfs()) {
      if (state.pendingVfsWrite || state.persistenceStore === 'pending-vfs' || !state.persistenceLoaded) {
        schedulePersistenceRetry();
      }
      return;
    }
    if (state.pendingVfsWrite) {
      savePersistentSettings({ immediate: true });
      return;
    }
    if (!state.persistenceLoaded || (state.persistenceStore !== 'vfs' && state.persistenceStore !== 'vfs-default')) {
      loadPersistentSettings();
    }
  }

  function applyPersistedSettings(settings) {
    state.delayMs = clamp(settings.delayMs);
    state.test = normalizeTestSettings(settings.test);
    saveLocalSettings();
    updateLabel();
    updateTestInputs();
    if (state.delayMs !== 0) applyDelayToVideos();
  }

  function loadPersistentSettings(options) {
    options = options || {};
    if (!hasVfs()) {
      state.persistenceLoaded = false;
      state.persistenceStore = state.pendingVfsWrite ? 'pending-vfs' : 'localStorage';
      saveLocalSettings();
      schedulePersistenceRetry();
      return Promise.resolve(false);
    }
    if (state.persistenceLoading) return Promise.resolve(false);
    var startedAt = Date.now();
    state.persistenceLoading = true;
    state.persistenceLoadStartedAt = startedAt;
    return readVfsSettings().then(function (settings) {
      state.persistenceLoaded = true;
      state.persistenceLoading = false;
      state.persistenceStore = 'vfs';
      state.persistenceError = '';
      if (state.pendingVfsWrite || state.persistenceDirtyAt > startedAt) {
        return savePersistentSettings({ immediate: true });
      }
      applyPersistedSettings(settings);
      return true;
    }).catch(function (error) {
      state.persistenceLoaded = true;
      state.persistenceLoading = false;
      state.persistenceError = String((error && error.message) || error || '');
      if (isMissingVfsSettingsError(error)) {
        applyPersistedSettings(defaultPersistedSettings());
        state.persistenceStore = 'vfs-default';
        state.persistenceError = '';
        state.pendingVfsWrite = false;
        return true;
      }
      state.pendingVfsWrite = true;
      return savePersistentSettings({ immediate: true });
    });
  }

  function refreshPersistenceUserIfNeeded() {
    var previous = state.persistenceUser || '';
    var current = currentVfsUser();
    if (!previous) {
      state.persistenceUser = current;
      return;
    }
    if (current === previous || state.persistenceLoading) return;
    state.persistenceUser = current;
    state.persistenceLoaded = false;
    loadPersistentSettings({ resetIfMissing: true });
  }

  function setDelay(value, options) {
    options = options || {};
    var previousDelay = state.delayMs;
    state.delayMs = clamp(value);
    if (options.persist !== false) {
      savePersistentSettings();
    }
    updateLabel();
    if (state.delayMs === 0) {
      if (options.keepGraphOnZero) {
        applyDelayToExistingGraphs();
      } else if ((previousDelay !== 0 || (state.graphVideos || []).length) && options.resyncOnZero !== false) {
        resetDelayGraphs();
        requestNrkResync('audio-delay-reset');
      }
      return;
    }
    applyDelayToVideos();
  }

  function saveDelay(value) {
    stopDriftTest(false);
    setDelay(value);
  }

  function ensureBody(callback) {
    if (document.body) {
      callback();
      return;
    }
    document.addEventListener('DOMContentLoaded', callback, { once: true });
  }

  function createControl() {
    // The NRK app settings page owns the visible controls; host only applies delay.
    var existing = document.getElementById('nrk-audio-delay-control');
    if (existing) {
      existing.style.display = 'none';
      existing.setAttribute('aria-hidden', 'true');
    }
    state.controlVisible = false;
    return;
    if (document.getElementById('nrk-audio-delay-control')) return;

    var style = document.createElement('style');
    style.id = 'nrk-audio-delay-style';
    style.textContent = [
      '#nrk-audio-delay-control{position:fixed;right:14px;bottom:14px;z-index:2147483647;display:none;align-items:center;gap:6px;flex-wrap:wrap;max-width:390px;padding:7px 8px;background:rgba(12,16,22,.9);color:#fff;border:1px solid rgba(255,255,255,.22);border-radius:8px;box-shadow:0 8px 24px rgba(0,0,0,.28);font:12px/1.2 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}',
      '#nrk-audio-delay-control button{width:30px;height:30px;border:1px solid rgba(255,255,255,.24);border-radius:6px;background:rgba(255,255,255,.1);color:#fff;font:700 18px/1 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;cursor:pointer}',
      '#nrk-audio-delay-control button:hover{background:rgba(255,255,255,.18)}',
      '#nrk-audio-delay-control [data-nrk-audio-delay-label]{min-width:118px;text-align:center;font-variant-numeric:tabular-nums;white-space:nowrap}',
      '#nrk-audio-delay-control .nrk-audio-delay-test{display:flex;align-items:center;gap:4px;flex-wrap:wrap}',
      '#nrk-audio-delay-control .nrk-audio-delay-test span{opacity:.82;white-space:nowrap}',
      '#nrk-audio-delay-control .nrk-audio-delay-test input{width:62px;height:30px;box-sizing:border-box;border:1px solid rgba(255,255,255,.24);border-radius:6px;background:rgba(255,255,255,.08);color:#fff;font:12px/1.2 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;padding:3px 5px}',
      '#nrk-audio-delay-control .nrk-audio-delay-test button{width:auto;min-width:44px;padding:0 8px;font-size:12px;font-weight:700}'
    ].join('\n');
    document.head.appendChild(style);

    var panel = document.createElement('div');
    panel.id = 'nrk-audio-delay-control';
    panel.setAttribute('aria-hidden', 'true');

    var minus = document.createElement('button');
    minus.type = 'button';
    minus.textContent = '-';
    minus.title = 'Reduser lydforsinkelse';

    var label = document.createElement('span');
    label.setAttribute('data-nrk-audio-delay-label', '1');

    var plus = document.createElement('button');
    plus.type = 'button';
    plus.textContent = '+';
    plus.title = 'Øk lydforsinkelse';

    minus.addEventListener('click', function () {
      saveDelay(state.delayMs - STEP_MS);
      resumeAudio();
    });

    plus.addEventListener('click', function () {
      saveDelay(state.delayMs + STEP_MS);
      resumeAudio();
    });

    label.title = 'Dobbeltklikk for 0 ms';
    label.addEventListener('dblclick', function () {
      saveDelay(0);
      resumeAudio();
    });

    var testPanel = document.createElement('div');
    testPanel.className = 'nrk-audio-delay-test';

    var startText = document.createElement('span');
    startText.textContent = 'Start';

    var startInput = document.createElement('input');
    startInput.id = 'nrk-audio-delay-test-start';
    startInput.type = 'number';
    startInput.step = '1';
    startInput.min = String(MIN_DELAY_MS);
    startInput.max = String(MAX_DELAY_MS);
    startInput.value = String(state.test.startMs);
    startInput.title = 'Start offset i ms';

    var driftInput = document.createElement('input');
    driftInput.id = 'nrk-audio-delay-test-drift';
    driftInput.type = 'number';
    driftInput.step = '1';
    driftInput.min = String(-MAX_DRIFT_MS_PER_MINUTE);
    driftInput.max = String(MAX_DRIFT_MS_PER_MINUTE);
    driftInput.value = String(state.test.driftMsPerMinute);
    driftInput.title = 'Forskyvning i ms per minutt';

    var driftText = document.createElement('span');
    driftText.textContent = 'ms/min';

    var testButton = document.createElement('button');
    testButton.type = 'button';
    testButton.textContent = 'Test';
    testButton.title = 'Start drift-test';

    var stopButton = document.createElement('button');
    stopButton.type = 'button';
    stopButton.textContent = 'Stop';
    stopButton.title = 'Stopp drift-test';

    startInput.addEventListener('change', readTestInputs);
    driftInput.addEventListener('change', readTestInputs);
    testButton.addEventListener('click', startDriftTest);
    stopButton.addEventListener('click', function () {
      stopDriftTest(true);
    });

    testPanel.appendChild(startText);
    testPanel.appendChild(startInput);
    testPanel.appendChild(driftInput);
    testPanel.appendChild(driftText);
    testPanel.appendChild(testButton);
    testPanel.appendChild(stopButton);

    panel.appendChild(minus);
    panel.appendChild(label);
    panel.appendChild(plus);
    panel.appendChild(testPanel);
    document.body.appendChild(panel);
    updateLabel();
    updateTestButtons();
  }

  function updateLabel() {
    var label = document.querySelector('[data-nrk-audio-delay-label]');
    if (!label) return;
    var text = 'Lyd ' + Math.round(state.delayMs) + ' ms';
    if (state.testRunning) {
      text += ' test ' + signed(state.test.driftMsPerMinute) + '/min';
    }
    label.textContent = text;
  }

  function signed(value) {
    value = Math.round(Number(value) || 0);
    return (value > 0 ? '+' : '') + value + ' ms';
  }

  function updateTestInputs() {
    var startInput = document.getElementById('nrk-audio-delay-test-start');
    var driftInput = document.getElementById('nrk-audio-delay-test-drift');
    if (startInput) startInput.value = String(state.test.startMs);
    if (driftInput) driftInput.value = String(state.test.driftMsPerMinute);
    updateTestButtons();
  }

  function updateTestButtons() {
    var buttons = document.querySelectorAll('#nrk-audio-delay-control .nrk-audio-delay-test button');
    if (buttons[0]) buttons[0].disabled = !!state.testRunning;
    if (buttons[1]) buttons[1].disabled = !state.testRunning;
  }

  function readTestInputs() {
    var startInput = document.getElementById('nrk-audio-delay-test-start');
    var driftInput = document.getElementById('nrk-audio-delay-test-drift');
    state.test = {
      startMs: clamp(startInput ? startInput.value : state.test.startMs),
      driftMsPerMinute: clampDrift(driftInput ? driftInput.value : state.test.driftMsPerMinute)
    };
    if (startInput) startInput.value = String(state.test.startMs);
    if (driftInput) driftInput.value = String(state.test.driftMsPerMinute);
    saveTestSettings();
  }

  function startDriftTest() {
    readTestInputs();
    if (state.testTimer) {
      clearInterval(state.testTimer);
      state.testTimer = 0;
    }
    state.testRunning = true;
    state.testStartedAt = Date.now();
    updateTestButtons();
    tickDriftTest();
    state.testTimer = setInterval(tickDriftTest, 1000);
    resumeAudio();
  }

  function stopDriftTest(keepCurrentDelay) {
    if (state.testTimer) {
      clearInterval(state.testTimer);
      state.testTimer = 0;
    }
    if (!state.testRunning) return;
    state.testRunning = false;
    state.testStartedAt = 0;
    updateLabel();
    updateTestButtons();
    if (keepCurrentDelay) setDelay(state.delayMs);
  }

  function tickDriftTest() {
    if (!state.testRunning) return;
    var elapsedMinutes = Math.max(0, (Date.now() - state.testStartedAt) / 60000);
    var effectiveDelay = state.test.startMs + (elapsedMinutes * state.test.driftMsPerMinute);
    setDelay(effectiveDelay, {
      persist: false,
      resyncOnZero: false,
      keepGraphOnZero: true
    });
  }

  function accessibleDocuments() {
    var docs = [document];
    var frames = [];
    try {
      frames = Array.prototype.slice.call(document.querySelectorAll('iframe'));
    } catch (_) {}

    frames.forEach(function (frame) {
      try {
        if (frame.contentDocument) docs.push(frame.contentDocument);
      } catch (_) {
        // Cross-origin NRK iframes cannot be controlled from the host page.
      }
    });

    return docs;
  }

  function videos() {
    var found = [];
    accessibleDocuments().forEach(function (doc) {
      try {
        found = found.concat(Array.prototype.slice.call(doc.querySelectorAll('video')));
      } catch (_) {}
    });
    return found;
  }

  function mediaUrl(video) {
    try {
      var direct = video.currentSrc || video.src || '';
      if (direct) return direct;
      var source = video.querySelector && video.querySelector('source[src]');
      return source ? String(source.getAttribute('src') || '') : '';
    } catch (_) {
      return '';
    }
  }

  function matchesNrk(value) {
    var text = String(value || '').toLowerCase();
    if (!text) return false;
    return text.indexOf('nrk-tv') !== -1 ||
      text.indexOf('test-apps/nrk-tv') !== -1 ||
      text.indexOf('nrk.no') !== -1 ||
      text.indexOf('/nrk') !== -1 ||
      text.indexOf('nrk-') !== -1 ||
      text.indexOf('nrk_') !== -1;
  }

  function isClosedHost(el) {
    if (!el) return true;
    var className = String(el.className || '').toLowerCase();
    if (className.indexOf('closing') !== -1 || className.indexOf('closed') !== -1) return true;
    if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return true;
    if (el.style && String(el.style.display || '').toLowerCase() === 'none') return true;
    return false;
  }

  function hasNrkAppHost() {
    var selectors = [
      '.app-host-panel[data-app-id]',
      '.app-host-background[data-app-id]'
    ];
    for (var i = 0; i < selectors.length; i += 1) {
      var nodes = [];
      try {
        nodes = Array.prototype.slice.call(document.querySelectorAll(selectors[i]));
      } catch (_) {}
      for (var j = 0; j < nodes.length; j += 1) {
        var node = nodes[j];
        var appId = node && node.getAttribute ? node.getAttribute('data-app-id') : '';
        if (matchesNrk(appId) && !isClosedHost(node)) return true;
      }
    }
    return false;
  }

  function isNrkDocument(doc) {
    if (!doc) return false;
    try {
      if (doc.location && matchesNrk(doc.location.href)) return true;
    } catch (_) {}
    try {
      var frame = doc.defaultView && doc.defaultView.frameElement;
      if (frame && (matchesNrk(frame.getAttribute('src')) || matchesNrk(frame.getAttribute('data-app-id')))) return true;
    } catch (_) {}
    return false;
  }

  function isNrkVideo(video) {
    if (!video) return false;
    if (isNrkDocument(video.ownerDocument)) return true;
    if (matchesNrk(mediaUrl(video))) return true;
    return false;
  }

  function nrkVideos() {
    return videos().filter(isNrkVideo);
  }

  function setControlVisible(visible) {
    var panel = document.getElementById('nrk-audio-delay-control');
    if (!panel) {
      state.controlVisible = false;
      return;
    }
    panel.style.display = 'none';
    panel.setAttribute('aria-hidden', 'true');
    state.controlVisible = false;
  }

  function updateControlVisibility() {
    refreshPersistenceUserIfNeeded();
    ensureVfsPersistenceReady();
    var shouldShow = hasNrkAppHost() || nrkVideos().length > 0;
    setControlVisible(shouldShow);
    if (shouldShow && state.delayMs !== 0) applyDelayToVideos();
  }

  function scheduleVisibilityUpdate(delayMs) {
    if (state.visibilityUpdateTimer) {
      clearTimeout(state.visibilityUpdateTimer);
      state.visibilityUpdateTimer = 0;
    }
    state.visibilityUpdateTimer = setTimeout(updateControlVisibility, delayMs || 80);
  }

  function syncLeadClone(video, graph, force) {
    if (!graph || !graph.leadClone) return false;
    var leadSeconds = Math.abs(Math.min(0, state.delayMs)) / 1000;
    var targetTime = Math.max(0, video.currentTime + leadSeconds);

    try {
      if (force || Math.abs(graph.leadClone.currentTime - targetTime) > 0.18) {
        graph.leadClone.currentTime = targetTime;
      }
      graph.leadClone.playbackRate = video.playbackRate || 1;
      graph.leadClone.volume = video.volume;
      graph.leadClone.muted = video.muted;
      if (video.paused || video.ended) {
        graph.leadClone.pause();
      } else {
        void graph.leadClone.play();
      }
      return true;
    } catch (err) {
      state.lastError = String((err && err.message) || err || '');
      return false;
    }
  }

  function ensureLeadClone(video, graph) {
    if (graph.leadClone) return graph.leadClone;

    var url = mediaUrl(video);
    if (!url && !video.srcObject) {
      state.lastError = 'Kan ikke lage negativ delay: fant ikke media-kilde';
      return null;
    }

    var clone = video.ownerDocument.createElement('video');
    clone.preload = 'auto';
    clone.controls = false;
    clone.playsInline = true;
    clone.setAttribute('aria-hidden', 'true');
    clone.style.position = 'fixed';
    clone.style.left = '-99999px';
    clone.style.top = '-99999px';
    clone.style.width = '1px';
    clone.style.height = '1px';
    clone.style.opacity = '0';
    clone.style.pointerEvents = 'none';

    try {
      clone.crossOrigin = video.crossOrigin || '';
    } catch (_) {}

    try {
      if (video.srcObject) clone.srcObject = video.srcObject;
      else clone.src = url;
    } catch (err) {
      state.lastError = String((err && err.message) || err || '');
      return null;
    }

    try {
      video.ownerDocument.body.appendChild(clone);
    } catch (err) {
      state.lastError = String((err && err.message) || err || '');
      return null;
    }

    graph.leadClone = clone;
    ['play', 'pause', 'seeking', 'seeked', 'ratechange', 'volumechange', 'ended'].forEach(function (eventName) {
      video.addEventListener(eventName, function () {
        syncLeadClone(video, graph, true);
      });
    });

    return clone;
  }

  function stopLeadClone(graph) {
    if (!graph || !graph.leadClone) return;
    try {
      graph.leadClone.pause();
    } catch (_) {}
  }

  function destroyGraph(video, graph) {
    if (!graph) return;
    stopLeadClone(graph);
    try {
      if (graph.leadClone && graph.leadClone.parentNode) {
        graph.leadClone.parentNode.removeChild(graph.leadClone);
      }
    } catch (_) {}
    try {
      if (graph.source) graph.source.disconnect();
    } catch (_) {}
    try {
      if (graph.delay) graph.delay.disconnect();
    } catch (_) {}
    try {
      if (graph.gain) graph.gain.disconnect();
    } catch (_) {}
    try {
      if (graph.context && typeof graph.context.close === 'function') void graph.context.close();
    } catch (_) {}
    try {
      state.graphs.delete(video);
    } catch (_) {}
  }

  function resetDelayGraphs() {
    var list = (state.graphVideos || []).slice();
    list.forEach(function (video) {
      try {
        destroyGraph(video, state.graphs.get(video));
      } catch (err) {
        state.lastError = String((err && err.message) || err || '');
      }
    });
    state.graphs = new WeakMap();
    state.graphVideos = [];
    state.activeVideoCount = 0;
  }

  function nrkPlayerApis() {
    var apis = [];
    accessibleDocuments().forEach(function (doc) {
      try {
        var api = doc.defaultView && doc.defaultView.NrkTvPlayer;
        if (api && typeof api.resync === 'function' && apis.indexOf(api) === -1) {
          apis.push(api);
        }
      } catch (_) {}
    });
    return apis;
  }

  function requestNrkResync(reason) {
    var sent = false;
    nrkPlayerApis().forEach(function (api) {
      try {
        api.resync(reason || 'audio-delay-reset');
        sent = true;
      } catch (err) {
        state.lastError = String((err && err.message) || err || '');
      }
    });
    if (!sent) state.lastError = 'NRK resync API not available';
  }

  function ensureGraph(video) {
    var graph = state.graphs.get(video);
    if (graph) return graph;

    var win = video.ownerDocument.defaultView || window;
    var AudioContextCtor = win.AudioContext || win.webkitAudioContext || window.AudioContext || window.webkitAudioContext;
    if (!AudioContextCtor) throw new Error('AudioContext mangler');

    var context = new AudioContextCtor();
    var source = context.createMediaElementSource(video);
    var delay = context.createDelay((MAX_DELAY_MS / 1000) + 0.25);
    var gain = context.createGain();
    source.connect(delay);
    delay.connect(gain);
    gain.connect(context.destination);

    graph = { context: context, source: source, delay: delay, gain: gain, video: video, leadClone: null };
    state.graphs.set(video, graph);
    state.graphVideos.push(video);
    state.activeVideoCount += 1;
    return graph;
  }

  function applyDelay(graph) {
    var seconds = Math.max(0, state.delayMs) / 1000;
    try {
      graph.delay.delayTime.cancelScheduledValues(graph.context.currentTime);
      graph.delay.delayTime.setTargetAtTime(seconds, graph.context.currentTime, 0.015);
    } catch (_) {
      graph.delay.delayTime.value = seconds;
    }

    if (state.delayMs < 0) {
      var clone = ensureLeadClone(graph.video, graph);
      if (clone && syncLeadClone(graph.video, graph, true)) {
        graph.gain.gain.value = 0;
      } else {
        graph.gain.gain.value = 1;
      }
    } else {
      stopLeadClone(graph);
      graph.gain.gain.value = 1;
    }
  }

  function applyDelayToExistingGraphs() {
    (state.graphVideos || []).forEach(function (video) {
      var graph = state.graphs.get(video);
      if (!graph) return;
      try {
        applyDelay(graph);
      } catch (err) {
        state.lastError = String((err && err.message) || err || '');
      }
    });
  }

  function applyDelayToVideos() {
    if (state.delayMs === 0) return;
    var found = nrkVideos();
    if (!found.length) {
      state.lastError = 'Fant ingen tilgjengelig NRK-video';
      return;
    }

    found.forEach(function (video) {
      try {
        applyDelay(ensureGraph(video));
      } catch (err) {
        state.lastError = String((err && err.message) || err || '');
      }
    });
  }

  function resumeAudio() {
    if (state.delayMs === 0 && !state.testRunning) return;
    nrkVideos().forEach(function (video) {
      try {
        var graph = ensureGraph(video);
        if (graph.context.state === 'suspended') void graph.context.resume();
      } catch (err) {
        state.lastError = String((err && err.message) || err || '');
      }
    });
  }

  state.setDelay = saveDelay;
  state.getDelay = function () { return state.delayMs; };
  state.startDriftTest = startDriftTest;
  state.stopDriftTest = stopDriftTest;
  state.getDriftTest = function () {
    return {
      running: !!state.testRunning,
      startMs: state.test.startMs,
      driftMsPerMinute: state.test.driftMsPerMinute,
      startedAt: state.testStartedAt || 0,
      effectiveDelayMs: state.delayMs
    };
  };
  state.getPersistence = function () {
    return {
      store: state.persistenceStore || 'localStorage',
      user: state.persistenceUser || currentVfsUser(),
      path: hasVfs() ? VFS_APP_SETTINGS_PATH : '',
      legacyPath: hasVfs() ? vfsSettingsPath() : '',
      loaded: !!state.persistenceLoaded,
      loading: !!state.persistenceLoading,
      pendingVfsWrite: !!state.pendingVfsWrite,
      error: state.persistenceError || ''
    };
  };
  state.apply = applyDelayToVideos;
  state.resume = resumeAudio;
  state.flushSettings = function () { return savePersistentSettings({ immediate: true }); };
  state.reloadSettings = function () { return loadPersistentSettings({ force: true }); };

  ensureBody(function () {
    createControl();
    loadPersistentSettings().then(function () {
      updateControlVisibility();
    });
    ensureVfsPersistenceReady();
    updateControlVisibility();
    setTimeout(updateControlVisibility, 250);
    setTimeout(updateControlVisibility, 1500);
    if (state.visibilityInterval) clearInterval(state.visibilityInterval);
    state.visibilityInterval = setInterval(updateControlVisibility, 1000);
    if (state.visibilityObserver && typeof state.visibilityObserver.disconnect === 'function') {
      state.visibilityObserver.disconnect();
    }
    if (window.MutationObserver) {
      state.visibilityObserver = new MutationObserver(function () {
        scheduleVisibilityUpdate(80);
      });
      state.visibilityObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'src', 'data-app-id', 'aria-hidden']
      });
    }
  });
})();
