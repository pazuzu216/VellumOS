(function (root) {
  'use strict';

  var APP_VERSION = '0.1.5';
  var APP_TITLE = 'Vellum Amiga v' + APP_VERSION;
  var APP_ID = 'vellum-amiga';
  var ROM_DIR = 'home:/Applications Data/Amiga/ROMs';
  var MEDIA_DIR = 'home:/Applications Data/Amiga/Media';
  var ROM_EXTENSIONS = /\.(rom|bin)$/i;
  var MEDIA_EXTENSIONS = /\.(adf|adz|dms|hdf|hdz|lha|lzh|zip|vamiga|st)$/i;
  var VALID_ROM_SIZES = {
    262144: true,
    524288: true,
    1048576: true
  };
  var MACHINE_LABELS = {
    A1000: 'A1000',
    A500: 'A500',
    A500_PLUS: 'A500+',
    A600: 'A600',
    A2000: 'A2000',
    A1500: 'A1500',
    A2500: 'A2500',
    A3000: 'A3000'
  };
  var CHIP_RAM_LABELS = {
    auto: 'Model default',
    '256': '256 KB',
    '512': '512 KB',
    '1024': '1 MB',
    '2048': '2 MB'
  };
  var TRAPDOOR_RAM_LABELS = {
    auto: 'Model default',
    '0': 'None',
    '256': '256 KB',
    '512': '512 KB'
  };
  var FAST_RAM_LABELS = {
    auto: 'Model default',
    '0': 'None',
    '256': '256 KB',
    '512': '512 KB',
    '1024': '1 MB',
    '2048': '2 MB',
    '8192': '8 MB'
  };
  var CPU_LABELS = {
    auto: 'Model default',
    '0': '68000',
    '1': '68010',
    '2': '68020',
    '4': '68030 compatible'
  };
  var BOOT_RESTART_HINT = 'Use File > Boot / Restart to start the Amiga again with these settings. You do not need to reload VellumOS.';

  var state = null;
  var runtime = null;
  var ui = {};

  function byId(id) {
    return document.getElementById(id);
  }

  function basename(path) {
    var parts = String(path || '').replace(/\\+/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '').split('/');
    return parts[parts.length - 1] || '';
  }

  function safeFilename(name, fallback) {
    var base = basename(name || fallback || 'amiga-file.bin').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_').trim();
    return base || (fallback || 'amiga-file.bin');
  }

  function formatBytes(value) {
    var bytes = Number(value || 0);
    if (!isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
  }

  function formatMachine(value) {
    return MACHINE_LABELS[value] || MACHINE_LABELS.A500;
  }

  function currentExpansions() {
    state.expansions = root.AmigaConfigStore.normalizeExpansions(state.expansions);
    return state.expansions;
  }

  function formatExpansionSummary(expansions) {
    var extra = root.AmigaConfigStore.normalizeExpansions(expansions);
    var parts = [];
    if (extra.chipRam !== 'auto') parts.push('Chip ' + (CHIP_RAM_LABELS[extra.chipRam] || extra.chipRam));
    if (extra.trapdoorRam !== 'auto') parts.push('Trapdoor ' + (TRAPDOOR_RAM_LABELS[extra.trapdoorRam] || extra.trapdoorRam));
    if (extra.fastRam !== 'auto') parts.push('Fast ' + (FAST_RAM_LABELS[extra.fastRam] || extra.fastRam));
    if (extra.cpu !== 'auto') parts.push(CPU_LABELS[extra.cpu] || extra.cpu);
    return parts.length ? parts.join(', ') : 'Model defaults';
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function appendLog(level, message) {
    if (!ui.logOutput) return;
    var line = document.createElement('div');
    line.className = 'log-line' + (level ? ' ' + level : '');
    line.innerHTML = '<strong>[' + new Date().toLocaleTimeString() + ']</strong> ' + escapeHtml(message || '');
    ui.logOutput.prepend(line);
  }

  function setStatus(message) {
    var text = String(message || '').trim() || 'Idle';
    if (ui.menuStatus) ui.menuStatus.textContent = text;
  }

  function setOverlay(message, visible) {
    if (!ui.bootOverlay) return;
    if (!visible) {
      ui.bootOverlay.classList.add('hidden');
      ui.bootOverlay.innerHTML = '';
      return;
    }
    ui.bootOverlay.innerHTML = '<div><h2>Vellum Amiga</h2><p>' + escapeHtml(message || '') + '</p></div>';
    ui.bootOverlay.classList.remove('hidden');
  }

  function closeMenus() {
    document.querySelectorAll('.menu-dropdown').forEach(function (dropdown) {
      dropdown.classList.remove('show');
    });
    document.querySelectorAll('.menu-item').forEach(function (item) {
      item.classList.remove('active');
    });
  }

  function decodeDialogBytes(result) {
    if (result && result.bytes instanceof Uint8Array) return result.bytes;
    return root.AmigaHost.util.decodeBase64ToBytes(String(result && result.content || '').trim());
  }

  function dialogFilename(result, fallback) {
    return basename(result && (result.filename || result.name || result.path || result.canonicalPath) || fallback || 'file.bin');
  }

  function ensureDataDirs() {
    return root.AmigaHost.vfs.ensureDirectoryTree(ROM_DIR)
      .then(function () {
        return root.AmigaHost.vfs.ensureDirectoryTree(MEDIA_DIR);
      });
  }

  function saveState() {
    return root.AmigaConfigStore.save(state).then(function (next) {
      state = next;
      return state;
    }).catch(function (err) {
      appendLog('error', 'Could not save app state: ' + err.message);
      return state;
    });
  }

  function normalizeViewportMode(value) {
    return ['native', 'fit', 'wide'].indexOf(value) >= 0 ? value : 'fit';
  }

  function runtimeStatusText() {
    if (!runtime || !runtime.ready) return 'Idle';
    return runtime.status === 'booting' ? 'Booting' : 'Running';
  }

  function updateRomUi() {
    if (!state) return;
    var romText;
    var shortText;
    if (state.useAros) {
      romText = 'Using bundled free AROS replacement ROM. Compatibility can be better with a legal Kickstart import.';
      shortText = 'AROS';
    } else if (state.romPath) {
      romText = 'Using user-supplied Kickstart: ' + (state.romMeta && state.romMeta.filename || basename(state.romPath)) + ' (' + formatBytes(state.romMeta && state.romMeta.size) + ').';
      shortText = 'Kickstart';
    } else {
      romText = 'No ROM selected. Import a legal Kickstart ROM.';
      shortText = 'Missing';
    }
    if (ui.romStatusText) ui.romStatusText.textContent = romText;
    if (ui.romPathText) ui.romPathText.textContent = state.romPath || 'No user ROM selected.';
    if (ui.romShortLabel) ui.romShortLabel.textContent = shortText;
    if (ui.useArosToggle) ui.useArosToggle.checked = !!state.useAros;
  }

  function updateMediaUi() {
    var mediaName = state && state.mediaMeta && state.mediaMeta.filename || '';
    if (ui.mediaNameText) ui.mediaNameText.textContent = mediaName || 'None';
    if (ui.mediaMetaText) ui.mediaMetaText.textContent = state && state.mediaPath ? state.mediaPath + ' • ' + formatBytes(state.mediaMeta && state.mediaMeta.size) : 'ADF, ADZ, HDF, HDZ, LHA and ZIP are accepted.';
    if (ui.mediaShortLabel) ui.mediaShortLabel.textContent = mediaName || 'Empty';
  }

  function updateProfileSelect() {
    if (!ui.profileSelect || !state) return;
    var html = state.profiles.map(function (profile) {
      return '<option value="' + escapeHtml(profile.id) + '">' + escapeHtml(profile.name) + '</option>';
    }).join('');
    ui.profileSelect.innerHTML = html;
    ui.profileSelect.value = state.activeProfileId;
  }

  function updateUi() {
    if (!state) return;
    state.viewportMode = normalizeViewportMode(state.viewportMode);
    if (ui.appBody) {
      ui.appBody.classList.toggle('inspector-closed', state.inspectorOpen === false);
      ui.appBody.classList.toggle('log-closed', state.logOpen === false);
    }
    if (ui.runtimeHost) {
      ui.runtimeHost.classList.toggle('native', state.viewportMode === 'native');
      ui.runtimeHost.classList.toggle('wide', state.viewportMode === 'wide');
    }
    if (ui.machineSelect) ui.machineSelect.value = state.machine;
    var expansions = currentExpansions();
    if (ui.chipRamSelect) ui.chipRamSelect.value = expansions.chipRam;
    if (ui.trapdoorRamSelect) ui.trapdoorRamSelect.value = expansions.trapdoorRam;
    if (ui.fastRamSelect) ui.fastRamSelect.value = expansions.fastRam;
    if (ui.cpuSelect) ui.cpuSelect.value = expansions.cpu;
    if (ui.expansionSummaryText) ui.expansionSummaryText.textContent = formatExpansionSummary(expansions);
    if (ui.viewportSelect) ui.viewportSelect.value = state.viewportMode;
    if (ui.runtimeStatusLabel) ui.runtimeStatusLabel.textContent = runtimeStatusText();
    if (ui.machineLabel) ui.machineLabel.textContent = formatMachine(state.machine);
    updateRomUi();
    updateMediaUi();
    updateProfileSelect();
    document.querySelectorAll('[data-machine]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-machine') === state.machine);
    });
    document.querySelectorAll('[data-viewport-mode]').forEach(function (node) {
      node.classList.toggle('checked', node.getAttribute('data-viewport-mode') === state.viewportMode);
    });
    document.querySelectorAll('[data-action="toggle-inspector"]').forEach(function (node) {
      node.classList.toggle('checked', state.inspectorOpen !== false);
    });
    document.querySelectorAll('[data-action="toggle-log"]').forEach(function (node) {
      node.classList.toggle('checked', state.logOpen !== false);
    });
  }

  function createRuntime() {
    if (runtime) return runtime;
    runtime = new root.AmigaRuntime(ui.runtimeMount, {
      onLog: appendLog,
      onStatus: function (status, message) {
        setStatus(message || status);
        updateUi();
      }
    });
    return runtime;
  }

  function readCurrentRomBytes() {
    if (state.useAros || !state.romPath) return Promise.resolve(null);
    return root.AmigaHost.vfs.readBytes(state.romPath).then(function (result) {
      return result.bytes;
    });
  }

  function readCurrentMediaBytes() {
    if (!state.mediaPath) return Promise.resolve(null);
    return root.AmigaHost.vfs.readBytes(state.mediaPath).then(function (result) {
      return result.bytes;
    });
  }

  function boot() {
    closeMenus();
    setOverlay('Preparing ROM and media from VFS.', true);
    setStatus('Preparing Amiga boot...');
    return Promise.all([readCurrentRomBytes(), readCurrentMediaBytes()]).then(function (values) {
      var romBytes = values[0];
      var mediaBytes = values[1];
      if (!state.useAros && !romBytes) {
        throw new Error('No Kickstart ROM is available. Import a legal ROM.');
      }
      createRuntime().boot({
        machine: state.machine,
        expansions: currentExpansions(),
        useAros: state.useAros,
        romBytes: romBytes,
        mediaBytes: mediaBytes,
        mediaName: state.mediaMeta && state.mediaMeta.filename || basename(state.mediaPath),
        viewportMode: state.viewportMode
      });
      setOverlay('', false);
      appendLog('ok', 'Booted ' + formatMachine(state.machine) + ' (' + formatExpansionSummary(state.expansions) + ')' + (state.useAros ? ' with bundled AROS.' : ' with user Kickstart.'));
      if (mediaBytes) appendLog('ok', 'Loaded media into vAmigaWeb file slot: ' + (state.mediaMeta && state.mediaMeta.filename || basename(state.mediaPath)));
      updateUi();
    }).catch(function (err) {
      setOverlay(err.message, true);
      appendLog('error', err.message);
      setStatus('Boot failed.');
      updateUi();
    });
  }

  function stopRuntime() {
    closeMenus();
    if (runtime) {
      runtime.destroy();
      runtime = null;
    }
    setOverlay('', false);
    appendLog('warn', 'Emulator stopped.');
    updateUi();
  }

  function validateRom(filename, bytes) {
    if (!ROM_EXTENSIONS.test(filename)) {
      throw new Error('Kickstart import accepts .rom or .bin files.');
    }
    if (!(bytes instanceof Uint8Array) || !bytes.length) {
      throw new Error('The selected ROM file is empty.');
    }
    return {
      filename: safeFilename(filename, 'kickstart.rom'),
      size: bytes.length,
      importedAt: Date.now(),
      sizeWarning: !VALID_ROM_SIZES[bytes.length]
    };
  }

  function importRom() {
    closeMenus();
    return root.AmigaHost.fileDialog.openBinary({
      recentApp: APP_ID,
      title: 'Import Kickstart ROM',
      message: 'Choose your own legal Kickstart .rom/.bin file. No proprietary ROM is bundled with Vellum Amiga.',
      accept: '.rom,.bin,application/octet-stream'
    }).then(function (result) {
      var filename = dialogFilename(result, 'kickstart.rom');
      var bytes = decodeDialogBytes(result);
      var meta = validateRom(filename, bytes);
      var path = ROM_DIR + '/' + meta.filename;
      return ensureDataDirs().then(function () {
        return root.AmigaHost.vfs.writeBytes(path, bytes, 'application/octet-stream');
      }).then(function () {
        state.romPath = path;
        state.romMeta = meta;
        state.useAros = false;
        appendLog(meta.sizeWarning ? 'warn' : 'ok', 'Imported Kickstart ROM: ' + meta.filename + ' (' + formatBytes(meta.size) + ')' + (meta.sizeWarning ? '. Size is unusual; vAmigaWeb will validate it on boot.' : '.'));
        return saveState();
      }).then(updateUi);
    }).catch(function (err) {
      appendLog('error', err.message);
    });
  }

  function removeRom() {
    closeMenus();
    var oldPath = state.romPath;
    state.romPath = '';
    state.romMeta = null;
    state.useAros = false;
    var chain = oldPath ? root.AmigaHost.vfs.delete(oldPath).catch(function () { return true; }) : Promise.resolve();
    return chain.then(saveState).then(function () {
      appendLog('warn', 'Removed stored Kickstart reference. Import a ROM before booting.');
      updateUi();
    });
  }

  function validateMedia(filename, bytes) {
    if (!MEDIA_EXTENSIONS.test(filename)) {
      throw new Error('Supported media: .adf, .adz, .dms, .hdf, .hdz, .lha, .lzh, .zip, .vAmiga, .st');
    }
    if (!(bytes instanceof Uint8Array) || !bytes.length) {
      throw new Error('The selected media file is empty.');
    }
    return {
      filename: safeFilename(filename, 'disk.adf'),
      size: bytes.length,
      importedAt: Date.now()
    };
  }

  function storeMedia(filename, bytes) {
    var meta = validateMedia(filename, bytes);
    var path = MEDIA_DIR + '/' + Date.now() + '-' + meta.filename;
    return ensureDataDirs().then(function () {
      return root.AmigaHost.vfs.writeBytes(path, bytes, 'application/octet-stream');
    }).then(function () {
      state.mediaPath = path;
      state.mediaMeta = meta;
      state.recentMedia = [{ path: path, meta: meta }].concat(state.recentMedia || []).slice(0, 12);
      appendLog('ok', 'Imported media: ' + meta.filename + ' (' + formatBytes(meta.size) + ').');
      return saveState();
    }).then(updateUi);
  }

  function importMedia() {
    closeMenus();
    return root.AmigaHost.fileDialog.openBinary({
      recentApp: APP_ID,
      title: 'Import Amiga Media',
      message: 'Choose an Amiga disk, hard disk, workspace, or ZIP archive.',
      accept: '.adf,.adz,.dms,.hdf,.hdz,.lha,.lzh,.zip,.vAmiga,.st,application/zip,application/octet-stream'
    }).then(function (result) {
      return storeMedia(dialogFilename(result, 'disk.adf'), decodeDialogBytes(result));
    }).catch(function (err) {
      appendLog('error', err.message);
    });
  }

  function ejectMedia() {
    closeMenus();
    state.mediaPath = '';
    state.mediaMeta = null;
    return saveState().then(function () {
      appendLog('warn', 'Current media slot cleared. Running emulator state is unchanged until restart.');
      updateUi();
    });
  }

  function sendMediaToRuntime() {
    closeMenus();
    if (!runtime || !runtime.ready) {
      appendLog('warn', 'Boot the emulator before sending media to the runtime.');
      return Promise.resolve();
    }
    if (!state.mediaPath) {
      appendLog('warn', 'No current media selected.');
      return Promise.resolve();
    }
    return readCurrentMediaBytes().then(function (bytes) {
      runtime.postLoad(state.mediaMeta && state.mediaMeta.filename || basename(state.mediaPath), bytes);
      appendLog('ok', 'Sent media to vAmigaWeb file slot: ' + (state.mediaMeta && state.mediaMeta.filename || basename(state.mediaPath)));
    }).catch(function (err) {
      appendLog('error', err.message);
    });
  }

  function saveProfile(name) {
    var now = Date.now();
    var profileName = String(name || 'Amiga Profile').trim() || 'Amiga Profile';
    var id = state.activeProfileId || ('profile-' + now);
    var profile = root.AmigaConfigStore.normalizeProfile({
      id: id,
      name: profileName,
      machine: state.machine,
      expansions: currentExpansions(),
      useAros: state.useAros,
      romPath: state.romPath,
      mediaPath: state.mediaPath,
      viewportMode: state.viewportMode,
      createdAt: now,
      updatedAt: now
    });
    var existing = state.profiles.findIndex(function (item) { return item.id === id; });
    if (existing >= 0) {
      profile.createdAt = state.profiles[existing].createdAt || now;
      state.profiles[existing] = profile;
    } else {
      state.profiles.push(profile);
    }
    state.activeProfileId = profile.id;
    return saveState().then(function () {
      appendLog('ok', 'Saved profile: ' + profile.name);
      updateUi();
    });
  }

  function showSaveProfileDialog() {
    closeMenus();
    var profile = state.profiles.find(function (item) { return item.id === state.activeProfileId; }) || state.profiles[0];
    ui.profileNameInput.value = profile && profile.name || 'Default A500';
    if (typeof ui.profileDialog.showModal === 'function') {
      ui.profileDialog.showModal();
    }
  }

  function applyProfile(id) {
    var profile = state.profiles.find(function (item) { return item.id === id; });
    if (!profile) return;
    state.activeProfileId = profile.id;
    state.machine = profile.machine;
    state.expansions = root.AmigaConfigStore.normalizeExpansions(profile.expansions);
    state.useAros = false;
    state.romPath = profile.romPath || state.romPath;
    state.mediaPath = profile.mediaPath || '';
    state.viewportMode = normalizeViewportMode(profile.viewportMode);
    appendLog('ok', 'Applied profile: ' + profile.name);
    saveState().then(updateUi);
  }

  function deleteProfile() {
    closeMenus();
    if (state.profiles.length <= 1) {
      appendLog('warn', 'The last profile cannot be deleted.');
      return;
    }
    var id = state.activeProfileId;
    state.profiles = state.profiles.filter(function (profile) {
      return profile.id !== id;
    });
    state.activeProfileId = state.profiles[0].id;
    saveState().then(function () {
      appendLog('warn', 'Deleted profile.');
      updateUi();
    });
  }

  function exportProfile() {
    closeMenus();
    var payload = {
      type: 'vellum-amiga-profile',
      version: 1,
      exportedAt: new Date().toISOString(),
      profile: {
        machine: state.machine,
        expansions: currentExpansions(),
        useAros: state.useAros,
        romPath: state.romPath,
        mediaPath: state.mediaPath,
        viewportMode: state.viewportMode
      }
    };
    return root.AmigaHost.fileDialog.saveText(JSON.stringify(payload, null, 2), 'vellum-amiga-profile.json', {
      recentApp: APP_ID,
      title: 'Export Amiga Profile'
    }).catch(function (err) {
      appendLog('error', err.message);
    });
  }

  function importProfile() {
    closeMenus();
    return root.AmigaHost.fileDialog.openText({
      recentApp: APP_ID,
      title: 'Import Amiga Profile',
      accept: '.json,application/json'
    }).then(function (result) {
      var text = String(result && result.content || '');
      var parsed = JSON.parse(text);
      if (!parsed || parsed.type !== 'vellum-amiga-profile') {
        throw new Error('This is not a Vellum Amiga profile.');
      }
      var now = Date.now();
      var profile = root.AmigaConfigStore.normalizeProfile(Object.assign({}, parsed.profile || {}, {
        id: 'profile-' + now,
        name: basename(result.filename || result.name || 'Imported Profile').replace(/\.json$/i, '') || 'Imported Profile',
        createdAt: now,
        updatedAt: now
      }));
      state.profiles.push(profile);
      state.activeProfileId = profile.id;
      applyProfile(profile.id);
      appendLog('ok', 'Imported profile: ' + profile.name);
    }).catch(function (err) {
      appendLog('error', err.message);
    });
  }

  function toggleAros() {
    closeMenus();
    state.useAros = !state.useAros;
    appendLog('info', state.useAros ? 'AROS replacement ROM enabled.' : 'AROS disabled; user Kickstart ROM is required.');
    saveState().then(updateUi);
  }

  function setMachine(value) {
    closeMenus();
    state.machine = value;
    saveState().then(function () {
      appendLog('info', 'Machine set to ' + formatMachine(value) + '. ' + BOOT_RESTART_HINT);
      updateUi();
    });
  }

  function setExpansion(key, value) {
    state.expansions = currentExpansions();
    state.expansions[key] = String(value || 'auto');
    state.expansions = root.AmigaConfigStore.normalizeExpansions(state.expansions);
    saveState().then(function () {
      appendLog('info', 'Expansion set: ' + formatExpansionSummary(state.expansions) + '. ' + BOOT_RESTART_HINT);
      updateUi();
    });
  }

  function resetExpansions() {
    closeMenus();
    state.expansions = root.AmigaConfigStore.normalizeExpansions();
    saveState().then(function () {
      appendLog('info', 'Expansion settings reset to model defaults. ' + BOOT_RESTART_HINT);
      updateUi();
    });
  }

  function setViewport(value) {
    closeMenus();
    state.viewportMode = normalizeViewportMode(value);
    saveState().then(function () {
      updateUi();
      appendLog('info', 'Viewport set to ' + state.viewportMode + '.');
    });
  }

  function showHelp(kind) {
    closeMenus();
    var title = 'Help';
    var body = '';
    if (kind === 'keyboard') {
      title = 'Keyboard Tips';
      body = '<ul><li>Click <code>Input -&gt; Focus Emulator</code> after using menus.</li><li>Use <code>Input -&gt; Virtual Keyboard</code> for tricky Amiga keys on touch screens.</li><li>The emulator canvas is hosted directly in the Vellum stage. Use the Vellum menus for run/pause, reset, warp, audio, media and snapshots.</li></ul>';
    } else if (kind === 'roms') {
      title = 'ROM Policy';
      body = '<p>Vellum Amiga does not bundle proprietary Commodore Kickstart ROMs. Import your own Kickstart ROM before booting.</p><p>Imported ROMs are stored in <code>' + escapeHtml(ROM_DIR) + '</code>.</p>';
    } else {
      title = 'About Vellum Amiga';
      body = '<p>Vellum Amiga wraps the GPL vAmigaWeb browser emulator in a VellumOS launcher with VFS ROM/media import and profile management.</p><p>The machine menu uses vAmigaWeb hardware profiles built from the exposed OCS/ECS chipset, CPU and RAM controls. The Expansion controls can override chip RAM, trapdoor slow RAM, fast RAM and CPU revision per profile.</p><p>This build does not expose AGA/CD32-class hardware, so A1200, A4000, CDTV and CD32 are not listed as working profiles.</p>';
    }
    ui.helpTitle.textContent = title;
    ui.helpBody.innerHTML = body;
    if (typeof ui.helpDialog.showModal === 'function') ui.helpDialog.showModal();
  }

  function handleAction(action) {
    switch (action) {
      case 'boot': return boot();
      case 'stop': return stopRuntime();
      case 'import-rom': return importRom();
      case 'remove-rom': return removeRom();
      case 'import-media': return importMedia();
      case 'eject-media': return ejectMedia();
      case 'send-media': return sendMediaToRuntime();
      case 'toggle-aros': return toggleAros();
      case 'reset-expansions': return resetExpansions();
      case 'toggle-inspector':
        state.inspectorOpen = state.inspectorOpen === false;
        return saveState().then(updateUi);
      case 'toggle-log':
        state.logOpen = state.logOpen === false;
        return saveState().then(updateUi);
      case 'focus-emulator':
        closeMenus();
        if (runtime && runtime.focus()) appendLog('info', 'Focused emulator frame.');
        return;
      case 'toggle-keyboard':
        closeMenus();
        if (runtime) runtime.toggleKeyboard();
        return;
      case 'toggle-audio':
        closeMenus();
        if (runtime) runtime.toggleAudio();
        return;
      case 'toggle-warp':
        closeMenus();
        if (runtime) runtime.toggleWarp();
        return;
      case 'reset-emulator':
        closeMenus();
        if (runtime) runtime.reset();
        return;
      case 'run-pause':
        closeMenus();
        if (runtime) runtime.runPause();
        return;
      case 'open-zip':
        closeMenus();
        if (runtime) runtime.openZip();
        return;
      case 'open-snapshot-tools':
        closeMenus();
        if (runtime && runtime.openSnapshotTools()) appendLog('info', 'Opened vAmigaWeb snapshot/workspace tools.');
        else appendLog('warn', 'Boot the emulator before opening snapshot tools.');
        return;
      case 'export-profile': return exportProfile();
      case 'import-profile': return importProfile();
      case 'close-window':
        closeMenus();
        return root.AmigaHost.window.close();
      case 'help-keyboard': return showHelp('keyboard');
      case 'help-roms': return showHelp('roms');
      case 'help-about': return showHelp('about');
      default:
        closeMenus();
        return;
    }
  }

  function handleOpenFile(file) {
    if (!file) return;
    try {
      var name = dialogFilename(file, 'amiga-file.bin');
      var bytes = file.content ? root.AmigaHost.util.decodeBase64ToBytes(file.content) : null;
      if (!bytes || !bytes.length) {
        appendLog('warn', 'Open-with did not include file bytes for ' + name + '. Use File - Import Media.');
        return;
      }
      if (ROM_EXTENSIONS.test(name)) {
        var meta = validateRom(name, bytes);
        var path = ROM_DIR + '/' + meta.filename;
        ensureDataDirs().then(function () {
          return root.AmigaHost.vfs.writeBytes(path, bytes, 'application/octet-stream');
        }).then(function () {
          state.romPath = path;
          state.romMeta = meta;
          state.useAros = false;
          appendLog('ok', 'Open-with imported Kickstart ROM: ' + meta.filename);
          return saveState();
        }).then(updateUi);
        return;
      }
      if (MEDIA_EXTENSIONS.test(name)) {
        storeMedia(name, bytes).then(function () {
          appendLog('info', 'Open-with loaded media. Press Boot / Restart to launch it.');
        });
      }
    } catch (err) {
      appendLog('error', err.message);
    }
  }

  function bindUi() {
    ui.appBody = byId('appBody');
    ui.menuStatus = byId('menuStatus');
    ui.runtimeHost = byId('runtimeHost');
    ui.runtimeMount = byId('runtimeMount');
    ui.bootOverlay = byId('bootOverlay');
    ui.logOutput = byId('logOutput');
    ui.romStatusText = byId('romStatusText');
    ui.romPathText = byId('romPathText');
    ui.romShortLabel = byId('romShortLabel');
    ui.mediaNameText = byId('mediaNameText');
    ui.mediaMetaText = byId('mediaMetaText');
    ui.mediaShortLabel = byId('mediaShortLabel');
    ui.machineLabel = byId('machineLabel');
    ui.expansionSummaryText = byId('expansionSummaryText');
    ui.runtimeStatusLabel = byId('runtimeStatusLabel');
    ui.machineSelect = byId('machineSelect');
    ui.chipRamSelect = byId('chipRamSelect');
    ui.trapdoorRamSelect = byId('trapdoorRamSelect');
    ui.fastRamSelect = byId('fastRamSelect');
    ui.cpuSelect = byId('cpuSelect');
    ui.viewportSelect = byId('viewportSelect');
    ui.profileSelect = byId('profileSelect');
    ui.useArosToggle = byId('useArosToggle');
    ui.profileDialog = byId('profileDialog');
    ui.profileNameInput = byId('profileNameInput');
    ui.helpDialog = byId('helpDialog');
    ui.helpTitle = byId('helpTitle');
    ui.helpBody = byId('helpBody');

    document.querySelectorAll('.menu-trigger').forEach(function (button) {
      button.addEventListener('click', function (event) {
        event.stopPropagation();
        var item = button.closest('.menu-item');
        var dropdown = item.querySelector('.menu-dropdown');
        var isOpen = dropdown.classList.contains('show');
        closeMenus();
        if (!isOpen) {
          item.classList.add('active');
          dropdown.classList.add('show');
        }
      });
    });

    document.addEventListener('click', closeMenus);
    document.querySelectorAll('[data-action]').forEach(function (button) {
      button.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        handleAction(button.getAttribute('data-action'));
      });
    });
    document.querySelectorAll('[data-machine]').forEach(function (button) {
      button.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        setMachine(button.getAttribute('data-machine'));
      });
    });
    document.querySelectorAll('[data-viewport-mode]').forEach(function (button) {
      button.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        setViewport(button.getAttribute('data-viewport-mode'));
      });
    });

    byId('bootButton').addEventListener('click', boot);
    byId('importRomButton').addEventListener('click', importRom);
    byId('removeRomButton').addEventListener('click', removeRom);
    byId('importMediaButton').addEventListener('click', importMedia);
    byId('sendMediaButton').addEventListener('click', sendMediaToRuntime);
    byId('ejectMediaButton').addEventListener('click', ejectMedia);
    byId('snapshotToolsButton').addEventListener('click', function () { handleAction('open-snapshot-tools'); });
    byId('inspectorCloseBtn').addEventListener('click', function () {
      state.inspectorOpen = false;
      saveState().then(updateUi);
    });
    byId('clearLogBtn').addEventListener('click', function () {
      ui.logOutput.innerHTML = '';
    });
    byId('saveProfileButton').addEventListener('click', showSaveProfileDialog);
    byId('deleteProfileButton').addEventListener('click', deleteProfile);
    ui.machineSelect.addEventListener('change', function () {
      setMachine(ui.machineSelect.value);
    });
    ui.chipRamSelect.addEventListener('change', function () {
      setExpansion('chipRam', ui.chipRamSelect.value);
    });
    ui.trapdoorRamSelect.addEventListener('change', function () {
      setExpansion('trapdoorRam', ui.trapdoorRamSelect.value);
    });
    ui.fastRamSelect.addEventListener('change', function () {
      setExpansion('fastRam', ui.fastRamSelect.value);
    });
    ui.cpuSelect.addEventListener('change', function () {
      setExpansion('cpu', ui.cpuSelect.value);
    });
    ui.viewportSelect.addEventListener('change', function () {
      setViewport(ui.viewportSelect.value);
    });
    ui.profileSelect.addEventListener('change', function () {
      applyProfile(ui.profileSelect.value);
    });
    ui.useArosToggle.addEventListener('change', function () {
      state.useAros = ui.useArosToggle.checked;
      saveState().then(updateUi);
    });
    ui.profileDialog.addEventListener('close', function () {
      if (ui.profileDialog.returnValue === 'save') {
        saveProfile(ui.profileNameInput.value);
      }
    });
    document.addEventListener('vellum-amiga-boot-request', boot);
  }

  function init() {
    bindUi();
    root.AmigaHost.window.setTitle(APP_TITLE).catch(function () {});
    root.AmigaConfigStore.load().then(function (loaded) {
      state = loaded;
      updateUi();
      setStatus('Ready.');
      appendLog('ok', 'Vellum Amiga loaded. vAmigaWeb is vendored locally; no Kickstart ROM is bundled.');
      if (root.AmigaHost.sdk && typeof root.AmigaHost.sdk.on === 'function') {
        root.AmigaHost.sdk.on('openFile', handleOpenFile);
        root.AmigaHost.sdk.on('fileDrop', function (files) {
          if (files && files[0]) handleOpenFile(files[0]);
        });
      }
    }).catch(function (err) {
      setStatus('Startup failed.');
      appendLog('error', err.message);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
