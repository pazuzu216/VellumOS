(function (root) {
  'use strict';

  var FRAME_URL = 'vendor/vamigaweb/vellum-embed.html';
  var COMMAND_TYPE = 'vellum-amiga-command';
  var EVENT_TYPE = 'vellum-amiga-event';
  var MACHINE_PRESETS = {
    A1000: {
      agnus: 'OCS_OLD',
      denise: 'OCS',
      chipRam: '512',
      slowRam: '0',
      fastRam: '0',
      cpu: 0
    },
    A500: {
      agnus: 'OCS',
      denise: 'OCS',
      chipRam: '512',
      slowRam: '512',
      fastRam: '0',
      cpu: 0
    },
    'A500_PLUS': {
      agnus: 'ECS_2MB',
      denise: 'ECS',
      chipRam: '1024',
      slowRam: '0',
      fastRam: '0',
      cpu: 0
    },
    A600: {
      agnus: 'ECS_2MB',
      denise: 'ECS',
      chipRam: '2048',
      slowRam: '0',
      fastRam: '0',
      cpu: 0
    },
    A2000: {
      agnus: 'ECS_1MB',
      denise: 'OCS',
      chipRam: '1024',
      slowRam: '0',
      fastRam: '2048',
      cpu: 0
    },
    A1500: {
      agnus: 'ECS_1MB',
      denise: 'OCS',
      chipRam: '1024',
      slowRam: '0',
      fastRam: '2048',
      cpu: 0
    },
    A2500: {
      agnus: 'ECS_1MB',
      denise: 'OCS',
      chipRam: '1024',
      slowRam: '0',
      fastRam: '8192',
      cpu: 2
    },
    A3000: {
      agnus: 'ECS_2MB',
      denise: 'ECS',
      chipRam: '2048',
      slowRam: '0',
      fastRam: '8192',
      cpu: 2
    }
  };

  function noop() {}

  function exactBuffer(bytes) {
    if (!(bytes instanceof Uint8Array)) return null;
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }

  function resolveMachinePreset(machine, expansions) {
    var base = Object.assign({}, MACHINE_PRESETS[machine] || MACHINE_PRESETS.A500);
    var extra = expansions || {};
    if (extra.chipRam && extra.chipRam !== 'auto') base.chipRam = String(extra.chipRam);
    if (extra.trapdoorRam && extra.trapdoorRam !== 'auto') base.slowRam = String(extra.trapdoorRam);
    if (extra.fastRam && extra.fastRam !== 'auto') base.fastRam = String(extra.fastRam);
    if (extra.cpu && extra.cpu !== 'auto') base.cpu = Number(extra.cpu);
    return base;
  }

  function AmigaRuntime(mount, options) {
    this.mount = mount;
    this.options = options || {};
    this.ready = false;
    this.status = 'idle';
    this.frame = null;
    this.bootPayload = null;
    this.bootAccepted = false;
    this.messageHandler = this.handleMessage.bind(this);
  }

  AmigaRuntime.prototype.log = function (level, message) {
    var fn = this.options.onLog || noop;
    fn(level || 'info', message || '');
  };

  AmigaRuntime.prototype.setStatus = function (status, message) {
    this.status = status || 'idle';
    var fn = this.options.onStatus || noop;
    fn(this.status, message || '');
  };

  AmigaRuntime.prototype.renderIdle = function () {
    if (!this.mount) return;
    this.mount.innerHTML = [
      '<div class="runtime-card">',
      '<img src="vendor/vamigaweb/img/icon_borderless_x413.png" alt="" class="runtime-logo">',
      '<h1>Vellum Amiga</h1>',
      '<p>Import your own Kickstart ROM to boot.</p>',
      '<button class="primary-btn" id="amigaRuntimeBootButton" type="button">Boot Amiga</button>',
      '</div>'
    ].join('');
    var bootButton = document.getElementById('amigaRuntimeBootButton');
    if (bootButton) {
      bootButton.addEventListener('click', function () {
        document.dispatchEvent(new CustomEvent('vellum-amiga-boot-request'));
      });
    }
  };

  AmigaRuntime.prototype.destroy = function () {
    root.removeEventListener('message', this.messageHandler);
    this.frame = null;
    this.bootPayload = null;
    this.bootAccepted = false;
    this.ready = false;
    this.renderIdle();
    this.setStatus('idle', 'Stopped.');
  };

  AmigaRuntime.prototype.frameConfig = function (opts) {
    return {
      AROS: opts.useAros !== false && !opts.romBytes,
      dialog_on_missing_roms: false,
      wait_for_kickstart_injection: !!opts.romBytes,
      navbar: false,
      wide: opts.viewportMode === 'wide',
      border: opts.viewportMode === 'native' ? 0 : 0.14,
      port2: true,
      dark: true,
      touch: false,
      machine: opts.machine || 'A500'
    };
  };

  AmigaRuntime.prototype.createFrame = function (config) {
    var frame = document.createElement('iframe');
    frame.id = 'vAmigaWeb';
    frame.className = 'amiga-frame';
    frame.title = 'vAmigaWeb Amiga Emulator';
    frame.setAttribute('allow', 'autoplay; fullscreen; gamepad');
    frame.setAttribute('src', FRAME_URL + '#' + encodeURIComponent(JSON.stringify(config)));
    this.mount.innerHTML = '';
    this.mount.appendChild(frame);
    this.frame = frame;

    var self = this;
    frame.addEventListener('load', function () {
      self.setStatus('booting', 'vAmigaWeb frame loaded.');
      self.flushBootPayloadSoon();
    });
  };

  AmigaRuntime.prototype.boot = function (bootOptions) {
    var opts = bootOptions || {};
    this.destroy();
    root.addEventListener('message', this.messageHandler);
    this.bootPayload = {
      romBytes: opts.romBytes instanceof Uint8Array ? opts.romBytes : null,
      mediaBytes: opts.mediaBytes instanceof Uint8Array ? opts.mediaBytes : null,
      mediaName: opts.mediaName || '',
      machine: MACHINE_PRESETS[opts.machine] ? opts.machine : 'A500',
      expansions: opts.expansions || null,
      useAros: opts.useAros !== false
    };
    this.bootAccepted = false;
    this.setStatus('booting', 'Booting local vAmigaWeb runtime.');
    this.createFrame(this.frameConfig(opts));
    this.ready = true;
    return Promise.resolve(true);
  };

  AmigaRuntime.prototype.flushBootPayloadSoon = function () {
    var self = this;
    [0, 150, 500, 1200].forEach(function (delay) {
      root.setTimeout(function () {
        self.flushBootPayload();
      }, delay);
    });
  };

  AmigaRuntime.prototype.flushBootPayload = function () {
    if (!this.bootPayload || !this.frame || !this.frame.contentWindow) return false;
    if (this.bootAccepted) return false;
    return this.postCommand('boot', {
      romBytes: this.bootPayload.romBytes,
      mediaBytes: this.bootPayload.mediaBytes,
      mediaName: this.bootPayload.mediaName,
      machine: this.bootPayload.machine,
      machinePreset: resolveMachinePreset(this.bootPayload.machine, this.bootPayload.expansions)
    });
  };

  AmigaRuntime.prototype.postCommand = function (cmd, data) {
    if (!this.frame || !this.frame.contentWindow) {
      throw new Error('The emulator frame is not running.');
    }
    var payload = Object.assign({ type: COMMAND_TYPE, cmd: cmd }, data || {});
    var transfers = [];
    if (payload.romBytes instanceof Uint8Array) {
      payload.romBuffer = exactBuffer(payload.romBytes);
      delete payload.romBytes;
      if (payload.romBuffer) transfers.push(payload.romBuffer);
    }
    if (payload.extRomBytes instanceof Uint8Array) {
      payload.extRomBuffer = exactBuffer(payload.extRomBytes);
      delete payload.extRomBytes;
      if (payload.extRomBuffer) transfers.push(payload.extRomBuffer);
    }
    if (payload.mediaBytes instanceof Uint8Array) {
      payload.mediaBuffer = exactBuffer(payload.mediaBytes);
      delete payload.mediaBytes;
      if (payload.mediaBuffer) transfers.push(payload.mediaBuffer);
    }
    this.frame.contentWindow.postMessage(payload, location.origin, transfers);
    return true;
  };

  AmigaRuntime.prototype.handleMessage = function (event) {
    if (!this.frame || event.source !== this.frame.contentWindow || event.origin !== location.origin || !event.data || event.data.type !== EVENT_TYPE) return;
    var data = event.data;
    if (data.event === 'bridgeReady') {
      this.setStatus('booting', 'vAmigaWeb bridge ready.');
      this.flushBootPayloadSoon();
      return;
    }
    if (data.event === 'ready') {
      this.setStatus('running', this.bootPayload && this.bootPayload.useAros && !(this.bootPayload.romBytes) ? 'Running with bundled AROS replacement ROM.' : 'Running with user Kickstart ROM.');
      this.flushBootPayload();
      return;
    }
    if (data.event === 'bootCommandAccepted') {
      this.bootAccepted = true;
      this.log('ok', 'vAmigaWeb boot command accepted.');
      return;
    }
    if (data.event === 'state') {
      this.setStatus(data.running ? 'running' : 'paused', data.running ? 'Running.' : 'Paused.');
      return;
    }
    if (data.event === 'audio') {
      this.log('info', 'Audio state: ' + (data.audio || 'unknown') + '.');
      return;
    }
    if (data.event === 'mediaCommandAccepted') {
      this.log('ok', 'Media command accepted: ' + (data.mediaName || 'media') + '.');
      return;
    }
    if (data.event === 'queued') {
      this.log('info', 'Queued emulator command: ' + data.cmd + '.');
      return;
    }
    if (data.event === 'error') {
      this.log('error', data.message || 'vAmigaWeb reported an error.');
    }
  };

  AmigaRuntime.prototype.postLoad = function (name, bytes, romBytes) {
    return this.postCommand('loadMedia', {
      mediaName: name,
      mediaBytes: bytes,
      romBytes: romBytes
    });
  };

  AmigaRuntime.prototype.toggleKeyboard = function () {
    return this.postCommand('keyboard');
  };

  AmigaRuntime.prototype.toggleAudio = function () {
    return this.postCommand('audio');
  };

  AmigaRuntime.prototype.toggleWarp = function () {
    return this.postCommand('warp');
  };

  AmigaRuntime.prototype.openZip = function () {
    return this.postCommand('openZip');
  };

  AmigaRuntime.prototype.openSnapshotTools = function () {
    return this.postCommand('snapshotTools');
  };

  AmigaRuntime.prototype.focus = function () {
    if (this.frame) {
      this.frame.focus();
      this.postCommand('focus');
      return true;
    }
    return false;
  };

  AmigaRuntime.prototype.reset = function () {
    return this.postCommand('reset');
  };

  AmigaRuntime.prototype.runPause = function () {
    return this.postCommand('runPause');
  };

  root.AmigaRuntime = AmigaRuntime;
})(window);
