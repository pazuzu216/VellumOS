(function (root) {
  'use strict';

  var APP_VERSION = '0.2.5';
  var APP_TITLE = 'Vellum Dragon 32 v' + APP_VERSION;
  var APP_ID = 'dragon-32';
  var ROM_PATH = 'home:/Applications Data/Dragon/ROMs/d32.rom';
  var ROM_DIR = 'home:/Applications Data/Dragon/ROMs';
  var ROM_SIZE = 16384;

  var state = null;
  var runtime = null;
  var shaderDisplay = null;
  var currentMedia = {
    tapeName: '',
    snapshotName: '',
    tapePlaying: false
  };
  var ui = {};

  function byId(id) {
    return document.getElementById(id);
  }

  function basename(path) {
    var parts = String(path || '').replace(/\\+/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '').split('/');
    return parts[parts.length - 1] || '';
  }

  function formatBytes(value) {
    var bytes = Number(value || 0);
    if (!isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeViewportMode(value) {
    var normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'native') return 'native';
    if (normalized === 'fill') return 'fill';
    return 'fit';
  }

  function normalizeCrtMode(value) {
    return String(value || '').trim().toLowerCase() === 'aliens-shader' ? 'aliens-shader' : 'plain';
  }

  function appendLog(level, message) {
    if (!ui.logOutput) return;
    var line = document.createElement('div');
    line.className = 'dragon-log-line' + (level ? ' ' + level : '');
    line.innerHTML = '<strong>[' + new Date().toLocaleTimeString() + ']</strong> ' + escapeHtml(message || '');
    ui.logOutput.prepend(line);
  }

  function closeMenus() {
    document.querySelectorAll('.menu-dropdown').forEach(function (dropdown) {
      dropdown.classList.remove('show');
    });
    document.querySelectorAll('.menu-item').forEach(function (item) {
      item.classList.remove('active');
    });
  }

  function showDialog(dialog) {
    closeMenus();
    if (!dialog) return;
    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    }
  }

  function setStatus(message) {
    var text = String(message || '').trim() || 'Idle';
    if (ui.statusLine) ui.statusLine.textContent = text;
    if (ui.menuStatus) ui.menuStatus.textContent = text;
  }

  function setOverlay(message, visible) {
    if (!ui.bootOverlay) return;
    if (!visible) {
      ui.bootOverlay.classList.add('hidden');
      ui.bootOverlay.innerHTML = '';
      return;
    }
    ui.bootOverlay.innerHTML = '<div><h2>Dragon 32</h2><p>' + escapeHtml(message || '') + '</p></div>';
    ui.bootOverlay.classList.remove('hidden');
  }

  function updateRomStatus(meta, valid, reason) {
    if (!ui.romStatusText) return;
    if (valid) {
      ui.romStatusText.textContent = 'ROM ready: ' + (meta && meta.filename ? meta.filename : 'd32.rom') + ' (' + formatBytes(meta && meta.size || ROM_SIZE) + ').';
      return;
    }
    ui.romStatusText.textContent = reason || 'Dragon 32 ROM is missing.';
  }

  function updateCurrentMediaUi() {
    if (ui.currentTapeLabel) ui.currentTapeLabel.textContent = currentMedia.tapeName || 'None';
    if (ui.tapeStateLabel) ui.tapeStateLabel.textContent = currentMedia.tapeName ? 'Inserted' : 'Empty';
  }

  function updatePersistentMediaUi() {
    if (ui.lastCassetteLabel) ui.lastCassetteLabel.textContent = state && state.lastCassetteSource ? state.lastCassetteSource : 'None';
    if (ui.lastSnapshotLabel) ui.lastSnapshotLabel.textContent = state && state.lastSnapshotSource ? state.lastSnapshotSource : 'None';
  }

  function updateRuntimeUi() {
    var text = 'Waiting for ROM';
    if (runtime && runtime.ready) {
      text = 'Running';
    } else if (state && state.romReady) {
      text = 'ROM Ready';
    }
    if (ui.runtimeStatusLabel) ui.runtimeStatusLabel.textContent = text;
  }

  function saveState() {
    return root.Dragon32ConfigStore.save(state).catch(function () {});
  }

  function decodeDialogBytes(result) {
    return root.Dragon32Host.util.decodeBase64ToBytes(String(result && result.content || '').trim());
  }

  function validateImportedRom(filename, bytes) {
    var name = String(filename || '').trim();
    if (!/\.rom$/i.test(name)) {
      throw new Error('Dragon 32 ROM import only accepts .rom files.');
    }
    if (!(bytes instanceof Uint8Array) || bytes.length !== ROM_SIZE) {
      throw new Error('Dragon 32 ROM must be exactly 16384 bytes.');
    }
    return {
      filename: basename(name),
      size: bytes.length,
      importedAt: Date.now()
    };
  }

  function validateStoredRom(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length !== ROM_SIZE) {
      throw new Error('Stored Dragon 32 ROM is not 16384 bytes.');
    }
    return {
      filename: 'd32.rom',
      size: bytes.length,
      importedAt: Date.now()
    };
  }

  function discardRuntime() {
    if (runtime && typeof runtime.destroy === 'function') {
      runtime.destroy();
    }
    runtime = null;
    currentMedia = {
      tapeName: '',
      snapshotName: '',
      tapePlaying: false
    };
    updateCurrentMediaUi();
    updateRuntimeUi();
  }

  function updateUi() {
    if (!state) return;
    state.viewportMode = normalizeViewportMode(state.viewportMode);
    state.crtMode = normalizeCrtMode(state.crtMode);
    if (ui.appBody) {
      ui.appBody.classList.toggle('inspector-closed', state.inspectorOpen === false);
      ui.appBody.classList.toggle('log-closed', state.logOpen === false);
    }
    if (ui.viewportLabel) ui.viewportLabel.textContent = getViewportLabel(state.viewportMode);
    if (ui.crtModeLabel) ui.crtModeLabel.textContent = state.crtMode === 'aliens-shader' ? 'Aliens Shader' : 'Plain';
    updateCurrentMediaUi();
    updatePersistentMediaUi();
    updateRuntimeUi();

    document.querySelectorAll('[data-viewport-mode]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-viewport-mode') === state.viewportMode);
    });
    document.querySelectorAll('[data-crt-mode]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-crt-mode') === state.crtMode);
    });
    document.querySelectorAll('[data-action="toggle-inspector"]').forEach(function (node) {
      node.classList.toggle('checked', state.inspectorOpen !== false);
    });
    document.querySelectorAll('[data-action="toggle-log"]').forEach(function (node) {
      node.classList.toggle('checked', state.logOpen !== false);
    });

    if (runtime) {
      runtime.setViewportMode(state.viewportMode);
    }
    if (shaderDisplay) {
      shaderDisplay.setEnabled(state.crtMode === 'aliens-shader');
    }
  }

  function buildRuntime() {
    runtime = new root.Dragon32Runtime(ui.canvas, ui.stageFrame, {
      onLog: appendLog,
      onStatus: setStatus,
      onMediaState: function (data) {
        currentMedia = Object.assign({
          tapeName: '',
          snapshotName: '',
          tapePlaying: false
        }, data || {});
        updateCurrentMediaUi();
      },
      onReady: function () {
        setOverlay('', false);
        setStatus('Dragon 32 ready.');
        updateRuntimeUi();
      }
    });
    runtime.setViewportMode(state.viewportMode);
    updateRuntimeUi();
    return runtime;
  }

  function bootWithCurrentRom() {
    setStatus('Checking ROM...');
    setOverlay('Checking fixed ROM path.', true);
    return root.Dragon32Host.vfs.readBytes(ROM_PATH).then(function (result) {
      var meta = validateStoredRom(result.bytes);
      meta.filename = basename(ROM_PATH);
      state.romReady = true;
      state.lastRomMeta = meta;
      updateRomStatus(meta, true);
      return saveState().then(function () {
        if (!runtime) buildRuntime();
        setStatus('Booting XRoar...');
        setOverlay('Booting Dragon 32 from the fixed ROM path.', true);
        return runtime.boot(result.bytes).then(function () {
          updateUi();
          setOverlay('', false);
          appendLog('', 'Dragon 32 booted from ' + ROM_PATH + '.');
          return true;
        });
      });
    }).catch(function (err) {
      discardRuntime();
      state.romReady = false;
      updateRomStatus(null, false, err && err.message ? err.message : 'Dragon 32 ROM is missing.');
      setStatus('ROM required before boot.');
      setOverlay('Import a valid Dragon 32 BASIC ROM to ' + ROM_PATH + ' before booting.', true);
      appendLog('warn', err && err.message ? err.message : 'Dragon 32 ROM is missing.');
      updateUi();
      return saveState().then(function () {
        return false;
      });
    });
  }

  function importRom() {
    closeMenus();
    setStatus('Choosing ROM...');
    return root.Dragon32Host.fileDialog.openBinary({
      recentApp: APP_ID,
      title: 'Import Dragon 32 ROM',
      message: 'Choose a Dragon 32 BASIC ROM from This Device or Home.',
      accept: '.rom,application/octet-stream',
      allowFile: true,
      allowHome: true,
      allowServer: false
    }).then(function (result) {
      var meta;
      var bytes;
      if (!result || result.success === false || !result.loaded) {
        setStatus('ROM import cancelled.');
        return null;
      }
      bytes = decodeDialogBytes(result);
      meta = validateImportedRom(result.filename || 'd32.rom', bytes);
      return root.Dragon32Host.vfs.ensureDirectoryTree(ROM_DIR).then(function () {
        return root.Dragon32Host.vfs.writeBytes(ROM_PATH, bytes, 'application/octet-stream');
      }).then(function () {
        state.romReady = true;
        state.lastRomMeta = meta;
        updateRomStatus(meta, true);
        appendLog('', 'ROM imported to ' + ROM_PATH + '.');
        return saveState().then(function () {
          if (!runtime || !runtime.ready) {
            discardRuntime();
            return bootWithCurrentRom();
          }
          setOverlay('ROM stored. Reopen the app to boot with the new ROM.', true);
          appendLog('warn', 'ROM updated while emulator was already running. Reopen the app to use the new ROM.');
          updateUi();
          return true;
        });
      });
    }).catch(function (err) {
      setStatus('ROM import failed.');
      appendLog('error', err.message || 'ROM import failed.');
    });
  }

  function ensureBooted() {
    if (runtime && runtime.ready) return Promise.resolve(runtime);
    return Promise.reject(new Error('Dragon 32 is not booted yet. Import a ROM first.'));
  }

  function loadCassette() {
    closeMenus();
    return ensureBooted().then(function () {
      return root.Dragon32Host.fileDialog.openBinary({
        recentApp: APP_ID,
        title: 'Load Cassette',
        message: 'Choose a cassette image from This Device or Home.',
        accept: '.cas,.c10,.wav,audio/wav,application/octet-stream',
        allowFile: true,
        allowHome: true,
        allowServer: false
      });
    }).then(function (result) {
      var bytes;
      if (!result || result.success === false || !result.loaded) return;
      bytes = decodeDialogBytes(result);
      if (!bytes.length) throw new Error('Cassette file was empty.');
      state.lastCassetteSource = basename(result.filename || 'tape.cas');
      return runtime.loadCassette(state.lastCassetteSource, bytes).then(function () {
        updateUi();
        return saveState();
      });
    }).catch(function (err) {
      appendLog('error', err.message || 'Cassette load failed.');
      setStatus(err.message || 'Cassette load failed.');
    });
  }

  function ejectTape() {
    closeMenus();
    return ensureBooted().then(function () {
      return runtime.ejectTape();
    }).then(function () {
      currentMedia.tapeName = '';
      currentMedia.tapePlaying = false;
      updateCurrentMediaUi();
      updateUi();
      return saveState();
    }).catch(function (err) {
      appendLog('error', err.message || 'Tape eject failed.');
      setStatus(err.message || 'Tape eject failed.');
    });
  }

  function loadSnapshot() {
    closeMenus();
    return ensureBooted().then(function () {
      return root.Dragon32Host.fileDialog.openBinary({
        recentApp: APP_ID,
        title: 'Load Snapshot',
        message: 'Choose a .sna snapshot from This Device or Home.',
        accept: '.sna,application/octet-stream',
        allowFile: true,
        allowHome: true,
        allowServer: false
      });
    }).then(function (result) {
      var bytes;
      if (!result || result.success === false || !result.loaded) return;
      bytes = decodeDialogBytes(result);
      if (!bytes.length) throw new Error('Snapshot file was empty.');
      state.lastSnapshotSource = basename(result.filename || 'dragon32.sna');
      return runtime.loadSnapshot(state.lastSnapshotSource, bytes).then(function () {
        updateUi();
        return saveState();
      });
    }).catch(function (err) {
      appendLog('error', err.message || 'Snapshot load failed.');
      setStatus(err.message || 'Snapshot load failed.');
    });
  }

  function saveSnapshot() {
    closeMenus();
    return ensureBooted().then(function () {
      return runtime.saveSnapshot('dragon32.sna');
    }).then(function (snapshot) {
      return root.Dragon32Host.fileDialog.saveBinary(snapshot.bytes, snapshot.filename, {
        recentApp: APP_ID,
        title: 'Save Dragon 32 Snapshot',
        message: 'Choose where to save the Dragon 32 snapshot.',
        mimeType: 'application/octet-stream',
        allowDownload: true,
        allowHome: true,
        allowServer: false
      });
    }).then(function (result) {
      if (!result || result.saved === false) {
        appendLog('warn', 'Snapshot save cancelled.');
        return;
      }
      appendLog('', 'Snapshot saved as ' + (result.filename || 'dragon32.sna') + '.');
      setStatus('Snapshot saved.');
    }).catch(function (err) {
      appendLog('error', err.message || 'Snapshot save failed.');
      setStatus(err.message || 'Snapshot save failed.');
    });
  }

  function resetMachine() {
    closeMenus();
    return ensureBooted().then(function () {
      return runtime.reset();
    }).catch(function (err) {
      appendLog('error', err.message || 'Reset failed.');
      setStatus(err.message || 'Reset failed.');
    });
  }

  function focusEmulator() {
    closeMenus();
    if (runtime) runtime.focus();
    setStatus('Emulator focused.');
  }

  function setViewportMode(mode) {
    closeMenus();
    if (!state) return;
    state.viewportMode = normalizeViewportMode(mode);
    updateUi();
    saveState();
    setStatus(getViewportLabel(state.viewportMode) + ' selected.');
  }

  function setCrtMode(mode) {
    closeMenus();
    if (!state) return;
    state.crtMode = normalizeCrtMode(mode);
    updateUi();
    saveState();
    appendLog('', 'Display mode changed to ' + (state.crtMode === 'aliens-shader' ? 'Aliens Shader.' : 'Plain.') );
  }

  function toggleInspector() {
    closeMenus();
    state.inspectorOpen = state.inspectorOpen === false;
    updateUi();
    saveState();
  }

  function toggleLog() {
    closeMenus();
    state.logOpen = state.logOpen === false;
    updateUi();
    saveState();
  }

  function handleMenuAction(actionName) {
    switch (actionName) {
      case 'import-rom':
        importRom();
        break;
      case 'load-cassette':
        loadCassette();
        break;
      case 'eject-cassette':
        ejectTape();
        break;
      case 'load-snapshot':
        loadSnapshot();
        break;
      case 'save-snapshot':
        saveSnapshot();
        break;
      case 'reset':
        resetMachine();
        break;
      case 'close-window':
        root.Dragon32Host.window.close();
        break;
      case 'toggle-inspector':
        toggleInspector();
        break;
      case 'toggle-log':
        toggleLog();
        break;
      case 'focus-emulator':
        focusEmulator();
        break;
      case 'viewport-native':
        setViewportMode('native');
        break;
      case 'viewport-fit':
        setViewportMode('fit');
        break;
      case 'viewport-fill':
        setViewportMode('fill');
        break;
      case 'crt-mode-plain':
        setCrtMode('plain');
        break;
      case 'crt-mode-aliens-shader':
        setCrtMode('aliens-shader');
        break;
      case 'help-keyboard':
        showDialog(byId('helpDialog'));
        break;
      case 'help-about':
        showDialog(byId('aboutDialog'));
        break;
    }
  }

  function bindMenuActionButtons(scope) {
    scope.querySelectorAll('.menu-action[data-action]').forEach(function (button) {
      button.addEventListener('click', function (event) {
        event.stopPropagation();
        handleMenuAction(button.getAttribute('data-action'));
      });
    });
  }

  function setupMenuBar() {
    var activeMenu = null;

    document.querySelectorAll('.menu-item').forEach(function (item) {
      item.addEventListener('click', function (event) {
        var dropdown = item.querySelector('.menu-dropdown');
        if (!dropdown) return;
        event.stopPropagation();
        if (activeMenu === dropdown) {
          closeMenus();
          activeMenu = null;
          return;
        }
        closeMenus();
        dropdown.classList.add('show');
        item.classList.add('active');
        activeMenu = dropdown;
      });

      item.addEventListener('mouseenter', function () {
        var dropdown;
        if (!activeMenu) return;
        dropdown = item.querySelector('.menu-dropdown');
        if (!dropdown || dropdown === activeMenu) return;
        closeMenus();
        dropdown.classList.add('show');
        item.classList.add('active');
        activeMenu = dropdown;
      });
    });

    document.addEventListener('click', function () {
      closeMenus();
      activeMenu = null;
    });

    bindMenuActionButtons(document);
  }

  function bindUi() {
    ui.appBody = byId('appBody');
    ui.stageFrame = byId('dragonStage');
    ui.screen = byId('dragonScreen');
    ui.canvas = byId('dragonCanvas');
    ui.effectCanvas = byId('dragonEffectScreen');
    ui.bootOverlay = byId('bootOverlay');
    ui.statusLine = byId('statusLine');
    ui.menuStatus = byId('menuStatus');
    ui.romStatusText = byId('romStatusText');
    ui.viewportLabel = byId('viewportLabel');
    ui.crtModeLabel = byId('crtModeLabel');
    ui.currentTapeLabel = byId('currentTapeLabel');
    ui.tapeStateLabel = byId('tapeStateLabel');
    ui.lastCassetteLabel = byId('lastCassetteLabel');
    ui.lastSnapshotLabel = byId('lastSnapshotLabel');
    ui.runtimeStatusLabel = byId('runtimeStatusLabel');
    ui.logOutput = byId('logOutput');

    byId('importRomButton').addEventListener('click', importRom);
    byId('retryBootButton').addEventListener('click', function () {
      closeMenus();
      discardRuntime();
      bootWithCurrentRom();
    });
    byId('inspectorCloseBtn').addEventListener('click', function () {
      state.inspectorOpen = false;
      updateUi();
      saveState();
    });
    byId('clearLogBtn').addEventListener('click', function () {
      if (ui.logOutput) ui.logOutput.innerHTML = '';
    });

    setupMenuBar();
  }

  function init() {
    bindUi();
    root.Dragon32Host.window.setTitle(APP_TITLE).catch(function () {});
    if (typeof root.Dragon32AliensCrtDisplay === 'function') {
      shaderDisplay = new root.Dragon32AliensCrtDisplay({
        stageEl: ui.stageFrame,
        screenEl: ui.screen,
        outputCanvas: ui.effectCanvas,
        onReady: function () {
          appendLog('', 'Aliens shader active.');
        },
        onError: function (message) {
          appendLog('warn', 'Aliens shader disabled: ' + String(message || 'unknown error'));
          if (state && state.crtMode === 'aliens-shader') {
            state.crtMode = 'plain';
            updateUi();
            saveState();
          }
        }
      });
    }
    root.Dragon32ConfigStore.load().then(function (loaded) {
      state = loaded;
      state.viewportMode = normalizeViewportMode(state.viewportMode);
      state.crtMode = normalizeCrtMode(state.crtMode);
      appendLog('', 'App initialised.');
      updateUi();
      return bootWithCurrentRom();
    }).catch(function (err) {
      appendLog('error', err.message || 'Failed to initialise app state.');
      setStatus('Initialisation failed.');
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
  function getViewportLabel(mode) {
    if (mode === 'native') return 'Native Size';
    if (mode === 'fill') return 'Fill Window';
    return 'Fit Window';
  }
