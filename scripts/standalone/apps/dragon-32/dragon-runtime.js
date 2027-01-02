(function (root) {
  'use strict';

  var LOAD_TYPES = {
    load: 0,
    run: 1,
    tape: 2,
    disk: 3,
    text: 4,
    hd: 5
  };

  var RUNTIME_JS = new URL('vendor/xroar/xroar.js', root.location.href).href;
  var RUNTIME_PREFIX = new URL('vendor/xroar/', root.location.href).href;
  var callbacksInstalled = false;

  function safeUtf8(ptr) {
    if (!ptr) return '';
    if (typeof root.UTF8ToString === 'function') {
      try {
        return root.UTF8ToString(ptr);
      } catch (err) {}
    }
    return '';
  }

  function installCallbacks() {
    if (callbacksInstalled) return;
    callbacksInstalled = true;

    function getRuntime() {
      return root.__Dragon32ActiveRuntime || null;
    }

    root.ui_menu_clear = function () {};
    root.ui_menu_add = function () {};
    root.ui_menu_add_str = function () {};
    root.ui_menu_select = function () {};
    root.ui_menu_select_str = function () {};
    root.ui_set_html = function () {};
    root.ui_set_checkbox = function () {};
    root.ui_set_value = function () {};
    root.ui_update_disk_info = function () {};
    root.ui_update_hd_filename = function () {};
    root.ui_update_ccr = function () {};

    root.ui_update_tape_input_filename = function (fnp) {
      var runtime = getRuntime();
      if (!runtime) return;
      runtime.currentTapeName = safeUtf8(fnp);
      runtime._emitMediaState();
    };

    root.ui_update_tape_playing = function (value) {
      var runtime = getRuntime();
      if (!runtime) return;
      runtime.tapePlaying = !!value;
      runtime._emitMediaState();
      runtime._emitStatus(runtime.tapePlaying ? 'Tape playing.' : 'Tape paused.');
    };

    root.ui_set_fullscreen = function () {
      var runtime = getRuntime();
      if (!runtime) return;
      runtime.resize();
    };

    root.ui_done_initialising = function () {
      var runtime = getRuntime();
      if (!runtime) return;
      runtime._finishInitialisation();
    };
  }

  function ensureRuntimeScript() {
    if (root.Module && root.Module.__dragon32Loaded) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var existing = document.querySelector('script[data-dragon32-xroar="1"]');
      if (existing) {
        existing.addEventListener('load', function () { resolve(); }, { once: true });
        existing.addEventListener('error', function () { reject(new Error('Failed to load XRoar runtime.')); }, { once: true });
        return;
      }
      var script = document.createElement('script');
      script.src = RUNTIME_JS;
      script.async = true;
      script.setAttribute('data-dragon32-xroar', '1');
      script.onload = function () { resolve(); };
      script.onerror = function () { reject(new Error('Failed to load XRoar runtime.')); };
      document.head.appendChild(script);
    });
  }

  function Runtime(canvas, container, callbacks) {
    this.canvas = canvas;
    this.container = container;
    this.callbacks = callbacks || {};
    this.module = null;
    this.api = null;
    this.bootPromise = null;
    this.ready = false;
    this.viewportMode = 'fit';
    this.currentTapeName = '';
    this.currentSnapshotName = '';
    this.tapePlaying = false;
    this._resizeBound = this.resize.bind(this);
  }

  Runtime.prototype._emitLog = function (level, message) {
    if (this.callbacks && typeof this.callbacks.onLog === 'function') {
      this.callbacks.onLog(level || '', message || '');
    }
  };

  Runtime.prototype._emitStatus = function (message) {
    if (this.callbacks && typeof this.callbacks.onStatus === 'function') {
      this.callbacks.onStatus(message || '');
    }
  };

  Runtime.prototype._emitMediaState = function () {
    if (this.callbacks && typeof this.callbacks.onMediaState === 'function') {
      this.callbacks.onMediaState({
        tapeName: this.currentTapeName || '',
        snapshotName: this.currentSnapshotName || '',
        tapePlaying: this.tapePlaying
      });
    }
  };

  Runtime.prototype._installAudioResume = function () {
    var self = this;
    function resumeAudio() {
      var module = self.module;
      if (!module || !module.SDL2 || !module.SDL2.audioContext) return;
      if (module.SDL2.audioContext.state === 'suspended') {
        module.SDL2.audioContext.resume().catch(function () {});
      }
      if (module.SDL2.audioContext.state === 'running') {
        self.canvas.removeEventListener('click', resumeAudio);
        document.removeEventListener('keydown', resumeAudio);
      }
    }
    self.canvas.addEventListener('click', resumeAudio);
    document.addEventListener('keydown', resumeAudio);
  };

  Runtime.prototype._prepareModule = function (romBytes) {
    var self = this;
    var romData = romBytes instanceof Uint8Array ? romBytes : new Uint8Array(romBytes || []);
    var romAliases = [
      'd32',
      'd32.rom',
      'dragon32',
      'd32rom',
      'Dragon Data Ltd - Dragon 32 - IC17'
    ];

    root.Module = {
      __dragon32Loaded: false,
      canvas: self.canvas,
      initial_resize: 0,
      is_fullscreen: 0,
      arguments: ['-machine', 'dragon32', '-no-machine-cart', '-ao-fragments', '3', '-no-disk-auto-os9'],
      locateFile: function (path) {
        return new URL(path, RUNTIME_PREFIX).href;
      },
      preRun: [function () {
        var fs = root.Module.FS || root.FS;
        if (!fs) return;
        romAliases.forEach(function (alias) {
          try {
            fs.writeFile(alias, romData);
          } catch (err) {}
        });
      }],
      setStatus: function (text) {
        if (text) self._emitStatus(text);
      },
      onAbort: function (msg) {
        self._emitLog('error', String(msg || 'XRoar aborted.'));
      },
      onRuntimeInitialized: function () {
        var module = root.Module;
        module.__dragon32Loaded = true;
        self.module = module;
        self.api = {
          loadFile: module.cwrap('wasm_load_file', null, ['string', 'number', 'number']),
          softReset: function () { module.ccall('xroar_soft_reset', null, [], []); },
          hardReset: function () { module.ccall('xroar_hard_reset', null, [], []); },
          setInt: function (name, value) { module.ccall('wasm_set_int', null, ['string', 'number'], [name, value]); },
          setFloat: function (name, value) { module.ccall('wasm_set_float', null, ['string', 'number'], [name, value]); },
          setMachineCart: function (machine, cart, rom1, rom2) {
            module.ccall('wasm_set_machine_cart', null, ['string', 'string', 'string', 'string'], [machine || null, cart || null, rom1 || null, rom2 || null]);
          },
          resize: function (width, height) { module.ccall('wasm_resize', null, ['number', 'number'], [width, height]); },
          writeSnapshot: function (name) { module.ccall('write_snapshot', null, ['string'], [name]); },
          ejectTape: function () { module.ccall('xroar_eject_input_tape', null, [], []); }
        };
        self._installAudioResume();
      }
    };
  };

  Runtime.prototype._finishInitialisation = function () {
    if (this.ready || !this.api) return;
    try {
      this.api.setMachineCart('dragon32', null, null, null);
    } catch (err) {}
    this.ready = true;
    this.resize();
    root.addEventListener('resize', this._resizeBound);
    this._emitStatus('Dragon 32 ready.');
    this._emitLog('', 'XRoar initialised in Dragon 32 mode.');
    this._emitMediaState();
    if (this.callbacks && typeof this.callbacks.onReady === 'function') {
      this.callbacks.onReady();
    }
  };

  Runtime.prototype.boot = function (romBytes) {
    var self = this;
    if (self.ready) return Promise.resolve(self);
    if (self.bootPromise) return self.bootPromise;
    self._emitStatus('Booting XRoar...');
    installCallbacks();
    root.__Dragon32ActiveRuntime = self;
    self._prepareModule(romBytes);
    self.bootPromise = ensureRuntimeScript().then(function () {
      return new Promise(function (resolve, reject) {
        var start = Date.now();
        function poll() {
          if (self.ready) {
            resolve(self);
            return;
          }
          if (Date.now() - start > 15000) {
            reject(new Error('XRoar initialisation timed out.'));
            return;
          }
          setTimeout(poll, 50);
        }
        poll();
      });
    }).catch(function (err) {
      self._emitLog('error', err.message || 'Failed to start XRoar.');
      throw err;
    });
    return self.bootPromise;
  };

  Runtime.prototype.focus = function () {
    if (this.canvas) this.canvas.focus();
  };

  Runtime.prototype.setViewportMode = function (mode) {
    var normalized = String(mode || '').toLowerCase();
    if (normalized === 'native') {
      this.viewportMode = 'native';
    } else if (normalized === 'fill') {
      this.viewportMode = 'fill';
    } else {
      this.viewportMode = 'fit';
    }
    this.resize();
  };

  Runtime.prototype.resize = function () {
    if (!this.canvas || !this.container) return;
    var nativeWidth = 640;
    var nativeHeight = 480;
    var cssWidth = nativeWidth;
    var cssHeight = nativeHeight;
    var renderWidth = nativeWidth;
    var renderHeight = nativeHeight;
    if (this.viewportMode !== 'native') {
      var rect = this.container.getBoundingClientRect();
      var availableWidth = Math.max(320, Math.floor(rect.width - 24));
      var availableHeight = Math.max(240, Math.floor(rect.height - 24));
      if (this.viewportMode === 'fill') {
        cssWidth = availableWidth;
        cssHeight = availableHeight;
        renderWidth = nativeWidth;
        renderHeight = nativeHeight;
      } else {
        var scale = Math.max(0.5, Math.min(availableWidth / nativeWidth, availableHeight / nativeHeight));
        cssWidth = Math.max(320, Math.floor(nativeWidth * scale));
        cssHeight = Math.max(240, Math.floor(nativeHeight * scale));
        renderWidth = cssWidth;
        renderHeight = cssHeight;
      }
    }
    var dpr = root.VellumAppLifecycle && typeof root.VellumAppLifecycle.resolveDevicePixelRatio === 'function'
      ? root.VellumAppLifecycle.resolveDevicePixelRatio(root.devicePixelRatio)
      : (root.devicePixelRatio || 1);
    this.canvas.style.width = cssWidth + 'px';
    this.canvas.style.height = cssHeight + 'px';
    this.canvas.width = Math.max(320, Math.round(renderWidth * dpr));
    this.canvas.height = Math.max(240, Math.round(renderHeight * dpr));
    if (this.api && typeof this.api.resize === 'function') {
      this.api.resize(this.canvas.width, this.canvas.height);
    }
  };

  Runtime.prototype._writeMemFile = function (filename, bytes) {
    if (!this.module || !this.module.FS) throw new Error('XRoar filesystem is not ready.');
    try {
      this.module.FS.unlink(filename);
    } catch (err) {}
    this.module.FS.writeFile(filename, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []));
  };

  Runtime.prototype.loadCassette = function (filename, bytes) {
    if (!this.api) return Promise.reject(new Error('Machine is not booted.'));
    var safeName = String(filename || 'tape.cas').replace(/^.*[\\/]/, '');
    this._writeMemFile(safeName, bytes);
    this.api.loadFile(safeName, LOAD_TYPES.tape, 0);
    this.currentTapeName = safeName;
    this.tapePlaying = false;
    this._emitMediaState();
    this._emitLog('', 'Cassette loaded: ' + safeName + '.');
    this.focus();
    return Promise.resolve();
  };

  Runtime.prototype.playTape = function () {
    if (!this.api) return Promise.reject(new Error('Machine is not booted.'));
    this.api.setInt('tape_playing', 1);
    this.focus();
    return Promise.resolve();
  };

  Runtime.prototype.pauseTape = function () {
    if (!this.api) return Promise.reject(new Error('Machine is not booted.'));
    this.api.setInt('tape_playing', 0);
    this.focus();
    return Promise.resolve();
  };

  Runtime.prototype.ejectTape = function () {
    if (!this.api) return Promise.reject(new Error('Machine is not booted.'));
    this.api.ejectTape();
    this.currentTapeName = '';
    this.tapePlaying = false;
    this._emitMediaState();
    this._emitLog('', 'Cassette ejected.');
    this.focus();
    return Promise.resolve();
  };

  Runtime.prototype.loadSnapshot = function (filename, bytes) {
    if (!this.api) return Promise.reject(new Error('Machine is not booted.'));
    var safeName = String(filename || 'dragon32.sna').replace(/^.*[\\/]/, '');
    this._writeMemFile(safeName, bytes);
    this.api.loadFile(safeName, LOAD_TYPES.load, 0);
    this.currentSnapshotName = safeName;
    this._emitMediaState();
    this._emitLog('', 'Snapshot loaded: ' + safeName + '.');
    this.focus();
    return Promise.resolve();
  };

  Runtime.prototype.saveSnapshot = function (filename) {
    if (!this.api || !this.module || !this.module.FS) {
      return Promise.reject(new Error('Machine is not booted.'));
    }
    var safeName = String(filename || 'dragon32.sna').replace(/^.*[\\/]/, '');
    this.api.writeSnapshot(safeName);
    var bytes = this.module.FS.readFile(safeName);
    try {
      this.module.FS.unlink(safeName);
    } catch (err) {}
    this.currentSnapshotName = safeName;
    this._emitMediaState();
    return Promise.resolve({ filename: safeName, bytes: bytes });
  };

  Runtime.prototype.reset = function () {
    if (!this.api) return Promise.reject(new Error('Machine is not booted.'));
    this.api.softReset();
    this._emitLog('', 'Soft reset sent to Dragon 32.');
    this.focus();
    return Promise.resolve();
  };

  Runtime.prototype.destroy = function () {
    root.removeEventListener('resize', this._resizeBound);
    if (root.__Dragon32ActiveRuntime === this) {
      root.__Dragon32ActiveRuntime = null;
    }
  };

  root.Dragon32Runtime = Runtime;
})(window);
