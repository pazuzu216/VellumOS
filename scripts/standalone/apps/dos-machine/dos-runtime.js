(function (root) {
  'use strict';

  var RUNTIME_CSS = new URL('vendor/js-dos/js-dos.css', root.location.href).href;
  var RUNTIME_JS = new URL('vendor/js-dos/js-dos.js', root.location.href).href;
  var RUNTIME_PREFIX = new URL('vendor/js-dos/', root.location.href).href;
  var assetsPromise = null;

  function ensureStylesheet() {
    var existing = document.querySelector('link[data-jsdos-runtime="1"]');
    if (existing) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = RUNTIME_CSS;
      link.setAttribute('data-jsdos-runtime', '1');
      link.onload = function () { resolve(); };
      link.onerror = function () { reject(new Error('Failed to load js-dos CSS.')); };
      document.head.appendChild(link);
    });
  }

  function ensureScript() {
    if (typeof root.Dos === 'function') return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = RUNTIME_JS;
      script.async = true;
      script.setAttribute('data-jsdos-runtime', '1');
      script.onload = function () {
        if (typeof root.Dos !== 'function') {
          reject(new Error('js-dos script loaded, but Dos() was not exported.'));
          return;
        }
        resolve();
      };
      script.onerror = function () { reject(new Error('Failed to load js-dos runtime.')); };
      document.head.appendChild(script);
    });
  }

  function ensureRuntimeAssets() {
    if (!assetsPromise) {
      assetsPromise = ensureStylesheet().then(ensureScript).then(function () {
        if (root.emulators) {
          root.emulators.pathPrefix = RUNTIME_PREFIX;
        }
        if (!root.JSZip) {
          throw new Error('Bundled JSZip runtime is not available.');
        }
      });
    }
    return assetsPromise;
  }

  function normalizeBundlePath(path) {
    return String(path || '').replace(/\\/g, '/').replace(/^\/+/, '');
  }

  function dedupeBundleDirs(paths) {
    var seen = Object.create(null);
    return (Array.isArray(paths) ? paths : []).map(function (path) {
      return normalizeBundlePath(path).replace(/\/+$/, '');
    }).filter(function (path) {
      if (!path || seen[path] || path.indexOf('.jsdos/') === 0) return false;
      seen[path] = true;
      return true;
    }).sort(function (a, b) {
      return a.length - b.length || a.localeCompare(b);
    });
  }

  function toUint8Array(contents) {
    if (contents instanceof Uint8Array) return contents;
    if (contents instanceof ArrayBuffer) return new Uint8Array(contents);
    if (typeof contents === 'string') return new TextEncoder().encode(contents);
    return new Uint8Array(0);
  }

  function revokeObjectUrl(url) {
    if (!url || !root.URL || typeof root.URL.revokeObjectURL !== 'function') return;
    try {
      root.URL.revokeObjectURL(url);
    } catch (err) {}
  }

  function normalizeIpxBackendHost(value) {
    var text = String(value || '').trim();
    if (!text) return 'wss://netherlands.dos.zone';
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
      text = 'wss://' + text;
    }
    text = text.replace(/\/+$/, '');
    return text || 'wss://netherlands.dos.zone';
  }

  function normalizeIpxRoom(value) {
    var text = String(value || '').trim();
    return text || 'vellum';
  }

  function deriveIpxBackendName(hostValue) {
    var host = normalizeIpxBackendHost(hostValue);
    try {
      var url = new URL(host);
      return String((url.hostname || 'ipx') + (url.port ? ('-' + url.port) : ''))
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'ipx';
    } catch (err) {
      return String(host || 'ipx')
        .trim()
        .toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'ipx';
    }
  }

  function normalizeViewportMode(value) {
    var text = String(value || '').trim().toLowerCase();
    if (text === 'fit' || text === 'fill') return text;
    return 'native';
  }

  function normalizeGamepadMode(value) {
    var text = String(value || '').trim().toLowerCase();
    if (text === 'keys' || text === 'mouse') return text;
    return 'off';
  }

  var KEYBOARD_PAD_DEFAULT_MAP = {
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
  };

  var KEYBOARD_PAD_TO_DOS_KEY = {
    up: 'ArrowUp',
    down: 'ArrowDown',
    left: 'ArrowLeft',
    right: 'ArrowRight',
    a: 'Enter',
    b: 'Esc',
    x: 'Space',
    y: 'Ctrl',
    l: 'Alt',
    r: 'Shift'
  };

  function cloneDefaultKeyboardPadMap() {
    return Object.assign({}, KEYBOARD_PAD_DEFAULT_MAP);
  }

  function normalizeKeyboardPadBinding(value) {
    var text = String(value || '').trim();
    if (!text) return '';
    return text.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
  }

  function normalizeKeyboardPadMap(source) {
    var input = source && typeof source === 'object' ? source : {};
    var map = cloneDefaultKeyboardPadMap();
    Object.keys(map).forEach(function (controlId) {
      if (Object.prototype.hasOwnProperty.call(input, controlId)) {
        map[controlId] = normalizeKeyboardPadBinding(input[controlId]);
      }
    });
    return map;
  }

  function Runtime(stageEl, overlayEl) {
    this.stageEl = stageEl;
    this.overlayEl = overlayEl;
    this.screenEl = stageEl.querySelector('#dosScreen') || stageEl;
    this.ci = null;
    this.isRunning = false;
    this.state = 'idle';
    this._currentBoot = null;
    this.props = null;
    this.bundleUrl = null;
    this._resizeTick = 0;
    this.rootEl = null;
    this._focusHandler = null;
    this._pointerDownHandler = null;
    this._pointerMoveHandler = null;
    this._pointerUpHandler = null;
    this._pointerCancelHandler = null;
    this._activePointerId = null;
    this._surfacePollTimer = null;
    this._surfacePollStartedAt = 0;
    this._lastSurfaceSignature = '';
    this._surfaceReadyLogged = false;
    this._eventSink = null;
    this.viewportMode = 'native';
    this.mouseMode = 'desktop';
    this.gamepadMode = 'off';
    this.keyboardPadEnabled = false;
    this.keyboardPadMap = cloneDefaultKeyboardPadMap();
    this._gamepadFrame = 0;
    this._gamepadKeyState = Object.create(null);
    this._gamepadMouseButtonState = Object.create(null);
    this._gamepadActiveIndex = -1;
    this._gamepadActiveId = '';
    this._gamepadSupportLogged = false;
    this._virtualKeySources = Object.create(null);
    this._keyboardPadKeyDownHandler = null;
    this._keyboardPadKeyUpHandler = null;
    this._keyboardPadBlurHandler = null;
    this._keyboardPadHostState = Object.create(null);
  }

  Runtime.prototype._setOverlay = function (visible) {
    if (!this.overlayEl) return;
    this.overlayEl.classList.toggle('hidden', !visible);
  };

  Runtime.prototype._applyViewportSizing = function () {
    var stage = this.screenEl;
    if (!stage) return;
    var rootEl = this.rootEl || stage.querySelector('.jsdos-root') || stage.firstElementChild;
    if (!rootEl) return;
    this.rootEl = rootEl;

    try {
      if (!rootEl.style.width) rootEl.style.width = '100%';
      if (!rootEl.style.height) rootEl.style.height = '100%';
    } catch (err) {}
  };

  Runtime.prototype._lockNativeSurfaceSize = function (emit) {
    var rootEl = this.rootEl;
    if (!rootEl) return;
    var stageRect = this.screenEl && this.screenEl.getBoundingClientRect ? this.screenEl.getBoundingClientRect() : { width: 0, height: 0 };
    var canvas = rootEl.querySelector('canvas, .emulator-canvas');
    var video = rootEl.querySelector('video, .emulator-video');

    try {
      rootEl.style.display = 'block';
      rootEl.style.position = 'relative';
      rootEl.style.overflow = 'hidden';
    } catch (err) {}

    function applyViewportSize(node, nativeWidth, nativeHeight, mode, availableWidth, availableHeight) {
      var width = nativeWidth;
      var height = nativeHeight;
      var scaleX = availableWidth > 0 ? (availableWidth / nativeWidth) : 1;
      var scaleY = availableHeight > 0 ? (availableHeight / nativeHeight) : 1;
      var scale = 1;
      if (mode === 'fit') {
        scale = Math.min(scaleX, scaleY);
      } else if (mode === 'fill') {
        width = Math.max(1, Math.round(availableWidth || nativeWidth));
        height = Math.max(1, Math.round(availableHeight || nativeHeight));
        scale = null;
      }
      if (scale !== null && (!isFinite(scale) || scale <= 0)) scale = 1;
      if (mode !== 'native' && scale !== null) {
        width = Math.max(1, Math.round(nativeWidth * scale));
        height = Math.max(1, Math.round(nativeHeight * scale));
      }
      node.style.width = width + 'px';
      node.style.height = height + 'px';
      node.style.maxWidth = 'none';
      node.style.maxHeight = 'none';
      node.style.flex = '0 0 auto';
      node.style.margin = '0';
      if (mode === 'native') {
        node.style.position = 'relative';
        node.style.left = '0';
        node.style.top = '0';
        node.style.transform = 'none';
      } else {
        node.style.position = 'absolute';
        node.style.left = '50%';
        node.style.top = '50%';
        node.style.transform = 'translate(-50%, -50%)';
      }
    }

    if (canvas && canvas.width && canvas.height) {
      try {
        applyViewportSize(canvas, canvas.width, canvas.height, this.viewportMode, Math.round(stageRect.width || 0), Math.round(stageRect.height || 0));
      } catch (err) {}
      if (typeof emit === 'function') {
        emit('diag:native-surface-lock canvas=' + canvas.width + 'x' + canvas.height);
      }
    }

    if (video && video.videoWidth && video.videoHeight) {
      try {
        applyViewportSize(video, video.videoWidth, video.videoHeight, this.viewportMode, Math.round(stageRect.width || 0), Math.round(stageRect.height || 0));
      } catch (err) {}
      if (typeof emit === 'function') {
        emit('diag:native-surface-lock video=' + video.videoWidth + 'x' + video.videoHeight);
      }
    }
  };

  Runtime.prototype._queueViewportSizing = function () {
    var self = this;
    self._resizeTick += 1;
    var tick = self._resizeTick;
    root.requestAnimationFrame(function () {
      if (tick !== self._resizeTick) return;
      self._applyViewportSizing();
      self._lockNativeSurfaceSize();
      root.setTimeout(function () {
        self._applyViewportSizing();
        self._lockNativeSurfaceSize();
      }, 40);
    });
  };

  Runtime.prototype._stopSurfaceDiagnostics = function () {
    if (this._surfacePollTimer) {
      clearInterval(this._surfacePollTimer);
    }
    this._surfacePollTimer = null;
    this._surfacePollStartedAt = 0;
    this._lastSurfaceSignature = '';
    this._surfaceReadyLogged = false;
  };

  Runtime.prototype._startSurfaceDiagnostics = function (emit) {
    var self = this;
    self._stopSurfaceDiagnostics();
    self._surfacePollStartedAt = Date.now();
    self._surfacePollTimer = setInterval(function () {
      var rootEl = self.rootEl;
      if (!rootEl) return;
      var rect = rootEl.getBoundingClientRect ? rootEl.getBoundingClientRect() : { width: 0, height: 0 };
      var canvas = rootEl.querySelector('canvas, .emulator-canvas');
      var video = rootEl.querySelector('video, .emulator-video');
      var canvasDisplay = canvas ? root.getComputedStyle(canvas).display : 'none';
      var videoDisplay = video ? root.getComputedStyle(video).display : 'none';
      var canvasInfo = canvas ? [canvas.width || 0, canvas.height || 0, Math.round(canvas.clientWidth || 0), Math.round(canvas.clientHeight || 0), canvasDisplay].join('x') : 'none';
      var videoInfo = video ? [Math.round(video.videoWidth || 0), Math.round(video.videoHeight || 0), video.readyState || 0, Number(video.currentTime || 0).toFixed(2), videoDisplay].join('x') : 'none';
      var sig = [Math.round(rect.width || 0), Math.round(rect.height || 0), canvasInfo, videoInfo].join('|');
      var elapsed = Date.now() - self._surfacePollStartedAt;
      if (sig !== self._lastSurfaceSignature) {
        self._lastSurfaceSignature = sig;
        emit('diag:surface +' + elapsed + 'ms root=' + Math.round(rect.width || 0) + 'x' + Math.round(rect.height || 0) + ' canvas=' + canvasInfo + ' video=' + videoInfo);
      }
      if (!self._surfaceReadyLogged) {
        var canvasReady = !!(canvas && canvas.width > 0 && canvas.height > 0 && rect.width > 0 && rect.height > 0);
        var videoReady = !!(video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0);
        if (canvasReady || videoReady) {
          self._surfaceReadyLogged = true;
          emit('diag:first-surface-ready +' + elapsed + 'ms');
        }
      }
      if (elapsed >= 240000) {
        self._stopSurfaceDiagnostics();
      }
    }, 1000);
  };

  Runtime.prototype._emitDomDiagnostics = function (emit) {
    var rootEl = this.rootEl;
    if (!rootEl || typeof emit !== 'function') return;
    var nodes = rootEl.querySelectorAll('canvas, video, input, textarea, [contenteditable]');
    emit('diag:dom count=' + nodes.length);
    Array.prototype.slice.call(nodes, 0, 8).forEach(function (node, index) {
      var rect = node.getBoundingClientRect ? node.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      var style = root.getComputedStyle ? root.getComputedStyle(node) : null;
      emit(
        'diag:dom[' + index + '] ' +
        node.tagName.toLowerCase() +
        ' class=' + JSON.stringify(node.className || '') +
        ' rect=' + Math.round(rect.left || 0) + ',' + Math.round(rect.top || 0) + ',' + Math.round(rect.width || 0) + 'x' + Math.round(rect.height || 0) +
        ' display=' + (style ? style.display : 'n/a') +
        ' position=' + (style ? style.position : 'n/a') +
        ' opacity=' + (style ? style.opacity : 'n/a')
      );
    });
  };

  Runtime.prototype._getSurfaceMetrics = function () {
    var rootEl = this.rootEl;
    if (!rootEl) return null;
    var surface = rootEl.querySelector('canvas, .emulator-canvas, video, .emulator-video');
    if (!surface || !surface.getBoundingClientRect) return null;
    var rect = surface.getBoundingClientRect();
    var nativeWidth = 0;
    var nativeHeight = 0;
    if (surface.tagName && surface.tagName.toLowerCase() === 'video') {
      nativeWidth = Number(surface.videoWidth || 0);
      nativeHeight = Number(surface.videoHeight || 0);
    } else {
      nativeWidth = Number(surface.width || surface.videoWidth || 0);
      nativeHeight = Number(surface.height || surface.videoHeight || 0);
    }
    if (!nativeWidth || !nativeHeight || !rect.width || !rect.height) return null;
    return {
      rect: rect,
      nativeWidth: nativeWidth,
      nativeHeight: nativeHeight
    };
  };

  Runtime.prototype._mapPointerToDos = function (event) {
    var metrics = this._getSurfaceMetrics();
    if (!metrics) return null;
    var relX = (Number(event.clientX || 0) - metrics.rect.left) / metrics.rect.width;
    var relY = (Number(event.clientY || 0) - metrics.rect.top) / metrics.rect.height;
    relX = Math.max(0, Math.min(0.9999, relX));
    relY = Math.max(0, Math.min(0.9999, relY));
    return {
      x: Math.max(0, Math.min(metrics.nativeWidth - 1, Math.round(relX * (metrics.nativeWidth - 1)))),
      y: Math.max(0, Math.min(metrics.nativeHeight - 1, Math.round(relY * (metrics.nativeHeight - 1))))
    };
  };

  Runtime.prototype._sendTouchscreenMotion = function (event) {
    if (!this.ci || typeof this.ci.sendMouseMotion !== 'function') return false;
    var point = this._mapPointerToDos(event);
    if (!point) return false;
    this.ci.sendMouseMotion(point.x, point.y);
    return true;
  };

  Runtime.prototype._sendTouchscreenButton = function (pressed) {
    if (this.ci && typeof this.ci.sendMouseButton === 'function') {
      this.ci.sendMouseButton(0, pressed === true);
    }
  };

  Runtime.prototype._sendTouchscreenSync = function () {
    if (this.ci && typeof this.ci.sendMouseSync === 'function') {
      this.ci.sendMouseSync();
    }
  };

  Runtime.prototype._emitRuntimeEvent = function (message) {
    if (typeof this._eventSink === 'function') {
      try {
        this._eventSink(message);
      } catch (err) {}
    }
  };

  Runtime.prototype._sendVirtualKeyEvent = function (key, pressed) {
    if (!this.ci) return false;
    if (typeof this.ci.sendKeyEvent === 'function') {
      this.ci.sendKeyEvent(key, pressed === true);
      return true;
    }
    if (typeof this.ci.sendKey === 'function') {
      this.ci.sendKey(key, pressed === true);
      return true;
    }
    return false;
  };

  Runtime.prototype._virtualKeyHasActiveSource = function (sources) {
    var name;
    for (name in sources) {
      if (Object.prototype.hasOwnProperty.call(sources, name) && sources[name]) {
        return true;
      }
    }
    return false;
  };

  Runtime.prototype._setVirtualKeySource = function (key, source, pressed) {
    var sourceKey = String(source || '');
    var sources = this._virtualKeySources[key] || {};
    var wasActive = this._virtualKeyHasActiveSource(sources);
    var isActive;

    if (pressed === true) {
      sources[sourceKey] = true;
    } else {
      delete sources[sourceKey];
    }

    isActive = this._virtualKeyHasActiveSource(sources);
    if (isActive) {
      this._virtualKeySources[key] = sources;
    } else {
      delete this._virtualKeySources[key];
    }

    if (wasActive !== isActive) {
      this._sendVirtualKeyEvent(key, isActive);
    }
  };

  Runtime.prototype._clearVirtualKeySource = function (source) {
    var self = this;
    var sourceKey = String(source || '');
    Object.keys(self._virtualKeySources).forEach(function (key) {
      var sources = self._virtualKeySources[key];
      var wasActive;
      var isActive;
      if (!sources || !Object.prototype.hasOwnProperty.call(sources, sourceKey)) return;
      wasActive = self._virtualKeyHasActiveSource(sources);
      delete sources[sourceKey];
      isActive = self._virtualKeyHasActiveSource(sources);
      if (isActive) {
        self._virtualKeySources[key] = sources;
      } else {
        delete self._virtualKeySources[key];
      }
      if (wasActive !== isActive) {
        self._sendVirtualKeyEvent(key, isActive);
      }
    });
  };

  Runtime.prototype._setVirtualKey = function (key, pressed) {
    var nextPressed = pressed === true;
    if (!!this._gamepadKeyState[key] === nextPressed) return;
    this._gamepadKeyState[key] = nextPressed;
    if (!nextPressed) {
      delete this._gamepadKeyState[key];
    }
    this._setVirtualKeySource(key, 'gamepad', nextPressed);
  };

  Runtime.prototype._setGamepadMouseButton = function (button, pressed) {
    var nextPressed = pressed === true;
    var key = String(button);
    if (!!this._gamepadMouseButtonState[key] === nextPressed) return;
    if (this.ci && typeof this.ci.sendMouseButton === 'function') {
      this.ci.sendMouseButton(button, nextPressed);
      this._gamepadMouseButtonState[key] = nextPressed;
    } else if (!nextPressed) {
      delete this._gamepadMouseButtonState[key];
    }
  };

  Runtime.prototype._sendGamepadRelativeMotion = function (dx, dy) {
    if (!this.ci || typeof this.ci.sendMouseRelativeMotion !== 'function') return false;
    if (!dx && !dy) return true;
    this.ci.sendMouseRelativeMotion(dx, dy);
    return true;
  };

  Runtime.prototype._releaseGamepadInputs = function () {
    var self = this;
    self._clearVirtualKeySource('gamepad');
    Object.keys(self._gamepadMouseButtonState).forEach(function (button) {
      if (self._gamepadMouseButtonState[button] && self.ci && typeof self.ci.sendMouseButton === 'function') {
        self.ci.sendMouseButton(Number(button), false);
      }
    });
    self._gamepadKeyState = Object.create(null);
    self._gamepadMouseButtonState = Object.create(null);
  };

  Runtime.prototype._findKeyboardPadControlByCode = function (code) {
    var map = this.keyboardPadMap || {};
    var controlId;
    var normalizedCode = normalizeKeyboardPadBinding(code);
    if (!normalizedCode) return '';
    for (controlId in KEYBOARD_PAD_TO_DOS_KEY) {
      if (Object.prototype.hasOwnProperty.call(KEYBOARD_PAD_TO_DOS_KEY, controlId) && map[controlId] === normalizedCode) {
        return controlId;
      }
    }
    return '';
  };

  Runtime.prototype._releaseKeyboardPadInputs = function () {
    var controlId;
    for (controlId in KEYBOARD_PAD_TO_DOS_KEY) {
      if (Object.prototype.hasOwnProperty.call(KEYBOARD_PAD_TO_DOS_KEY, controlId)) {
        this._setVirtualKeySource(KEYBOARD_PAD_TO_DOS_KEY[controlId], 'keyboardPad:' + controlId, false);
      }
    }
    this._keyboardPadHostState = Object.create(null);
  };

  Runtime.prototype._handleKeyboardPadEvent = function (event, pressed) {
    var code;
    var controlId;
    var dosKey;
    if (!this.keyboardPadEnabled) return;
    code = normalizeKeyboardPadBinding(event && event.code);
    if (!code) return;
    controlId = this._findKeyboardPadControlByCode(code);
    if (!controlId) return;
    dosKey = KEYBOARD_PAD_TO_DOS_KEY[controlId];
    if (!dosKey) return;
    event.preventDefault();
    if (typeof event.stopImmediatePropagation === 'function') {
      event.stopImmediatePropagation();
    } else if (typeof event.stopPropagation === 'function') {
      event.stopPropagation();
    }
    if (pressed) {
      if (event.repeat && this._keyboardPadHostState[code]) return;
      this._keyboardPadHostState[code] = true;
    } else {
      delete this._keyboardPadHostState[code];
    }
    this._setVirtualKeySource(dosKey, 'keyboardPad:' + controlId, pressed === true);
  };

  Runtime.prototype._getPrimaryGamepad = function () {
    var pads;
    var i;
    if (!root.navigator || typeof root.navigator.getGamepads !== 'function') return null;
    pads = root.navigator.getGamepads();
    if (!pads || !pads.length) return null;
    for (i = 0; i < pads.length; i += 1) {
      if (pads[i] && pads[i].connected) return pads[i];
    }
    return null;
  };

  Runtime.prototype._pollGamepad = function () {
    var pad = this._getPrimaryGamepad();
    var padIndex = pad ? Number(pad.index) : -1;
    var padId = pad ? String(pad.id || ('gamepad-' + padIndex)) : '';
    var buttons;
    var axes;
    var xAxis;
    var yAxis;
    var left;
    var right;
    var up;
    var down;
    var anyInput;
    var speed;
    var dx;
    var dy;

    if (!this._gamepadSupportLogged) {
      this._gamepadSupportLogged = true;
      if (!root.navigator || typeof root.navigator.getGamepads !== 'function') {
        this._emitRuntimeEvent('gamepad:not-supported');
      }
    }

    if (padIndex !== this._gamepadActiveIndex || padId !== this._gamepadActiveId) {
      if (this._gamepadActiveIndex !== -1 && !pad) {
        this._emitRuntimeEvent('gamepad:disconnected');
      } else if (pad) {
        this._emitRuntimeEvent('gamepad:connected ' + padId);
      }
      this._gamepadActiveIndex = padIndex;
      this._gamepadActiveId = padId;
    }

    if (!pad) {
      this._releaseGamepadInputs();
      return;
    }

    buttons = pad.buttons || [];
    axes = pad.axes || [];
    xAxis = Number(axes[0] || 0);
    yAxis = Number(axes[1] || 0);
    if (Math.abs(xAxis) < 0.35) xAxis = 0;
    if (Math.abs(yAxis) < 0.35) yAxis = 0;

    left = (!!buttons[14] && buttons[14].pressed) || xAxis < 0;
    right = (!!buttons[15] && buttons[15].pressed) || xAxis > 0;
    up = (!!buttons[12] && buttons[12].pressed) || yAxis < 0;
    down = (!!buttons[13] && buttons[13].pressed) || yAxis > 0;

    if (left && right) {
      left = false;
      right = false;
    }
    if (up && down) {
      up = false;
      down = false;
    }

    anyInput = left || right || up || down || buttons.some(function (button) {
      return !!(button && button.pressed);
    });
    if (anyInput) {
      this._focusKeyboardHost();
    }

    if (this.gamepadMode === 'mouse') {
      speed = 10;
      dx = Math.round((((left ? -1 : 0) + (right ? 1 : 0)) || xAxis) * speed);
      dy = Math.round((((up ? -1 : 0) + (down ? 1 : 0)) || yAxis) * speed);
      this._setVirtualKey('ArrowLeft', false);
      this._setVirtualKey('ArrowRight', false);
      this._setVirtualKey('ArrowUp', false);
      this._setVirtualKey('ArrowDown', false);
      this._setGamepadMouseButton(0, !!(buttons[0] && buttons[0].pressed));
      this._setGamepadMouseButton(2, !!(buttons[1] && buttons[1].pressed));
      this._setVirtualKey('Enter', !!(buttons[2] && buttons[2].pressed));
      this._setVirtualKey('Esc', !!(buttons[3] && buttons[3].pressed));
      this._setVirtualKey('Ctrl', !!(buttons[4] && buttons[4].pressed));
      this._setVirtualKey('Alt', !!(buttons[5] && buttons[5].pressed));
      this._setVirtualKey('Shift', false);
      this._setVirtualKey('Space', false);
      this._sendGamepadRelativeMotion(dx, dy);
      return;
    }

    this._setGamepadMouseButton(0, false);
    this._setGamepadMouseButton(2, false);
    this._setVirtualKey('ArrowLeft', left);
    this._setVirtualKey('ArrowRight', right);
    this._setVirtualKey('ArrowUp', up);
    this._setVirtualKey('ArrowDown', down);
    this._setVirtualKey('Enter', !!(buttons[0] && buttons[0].pressed));
    this._setVirtualKey('Esc', !!(buttons[1] && buttons[1].pressed));
    this._setVirtualKey('Space', !!(buttons[2] && buttons[2].pressed));
    this._setVirtualKey('Ctrl', !!(buttons[3] && buttons[3].pressed));
    this._setVirtualKey('Alt', !!(buttons[4] && buttons[4].pressed));
    this._setVirtualKey('Shift', !!(buttons[5] && buttons[5].pressed));
  };

  Runtime.prototype._ensureGamepadLoop = function () {
    var self = this;
    if (self._gamepadFrame || self.gamepadMode === 'off') return;
    if (!root.navigator || typeof root.navigator.getGamepads !== 'function') {
      self._emitRuntimeEvent('gamepad:not-supported');
      return;
    }
    function tick() {
      self._gamepadFrame = 0;
      if (!self.isRunning || self.gamepadMode === 'off') {
        self._releaseGamepadInputs();
        return;
      }
      self._pollGamepad();
      self._gamepadFrame = root.requestAnimationFrame(tick);
    }
    self._gamepadFrame = root.requestAnimationFrame(tick);
  };

  Runtime.prototype._stopGamepadLoop = function () {
    if (this._gamepadFrame) {
      root.cancelAnimationFrame(this._gamepadFrame);
    }
    this._gamepadFrame = 0;
    this._releaseGamepadInputs();
    this._gamepadActiveIndex = -1;
    this._gamepadActiveId = '';
  };

  Runtime.prototype._focusKeyboardHost = function () {
    var target = this.rootEl || this.screenEl || this.stageEl;
    if (target && typeof target.tabIndex !== 'number') {
      target.tabIndex = 0;
    }
    if (target && target.style) {
      target.style.outline = 'none';
    }
    try {
      target.focus();
    } catch (err) {}
  };

  Runtime.prototype._bindFocusRelay = function () {
    var self = this;
    self._unbindFocusRelay();
    self._focusHandler = function () {
      self._focusKeyboardHost();
    };
    self.stageEl.addEventListener('pointerdown', self._focusHandler, true);
    self._bindPointerInput();
    self._bindKeyboardPadInput();
  };

  Runtime.prototype._unbindFocusRelay = function () {
    this._unbindPointerInput();
    this._unbindKeyboardPadInput();
    if (this._focusHandler) {
      try {
        this.stageEl.removeEventListener('pointerdown', this._focusHandler, true);
      } catch (err) {}
    }
    this._focusHandler = null;
  };

  Runtime.prototype._bindPointerInput = function () {
    var self = this;
    self._unbindPointerInput();
    self._pointerDownHandler = function (event) {
      if (self.mouseMode !== 'touchscreen') return;
      if (event.isPrimary === false) return;
      if (event.pointerType === 'mouse' && Number(event.button) !== 0) return;
      event.preventDefault();
      self._activePointerId = event.pointerId;
      try {
        if (self.stageEl && typeof self.stageEl.setPointerCapture === 'function') {
          self.stageEl.setPointerCapture(event.pointerId);
        }
      } catch (err) {}
      self._sendTouchscreenMotion(event);
      self._sendTouchscreenSync();
      self._sendTouchscreenButton(true);
    };
    self._pointerMoveHandler = function (event) {
      if (self.mouseMode !== 'touchscreen') return;
      if (self._activePointerId == null || event.pointerId !== self._activePointerId) return;
      event.preventDefault();
      self._sendTouchscreenMotion(event);
    };
    self._pointerUpHandler = function (event) {
      if (self.mouseMode !== 'touchscreen') return;
      if (self._activePointerId == null || event.pointerId !== self._activePointerId) return;
      event.preventDefault();
      self._sendTouchscreenMotion(event);
      self._sendTouchscreenButton(false);
      self._sendTouchscreenSync();
      try {
        if (self.stageEl && typeof self.stageEl.releasePointerCapture === 'function') {
          self.stageEl.releasePointerCapture(event.pointerId);
        }
      } catch (err) {}
      self._activePointerId = null;
    };
    self._pointerCancelHandler = function (event) {
      if (self._activePointerId == null || event.pointerId !== self._activePointerId) return;
      self._sendTouchscreenButton(false);
      self._activePointerId = null;
    };
    self.stageEl.addEventListener('pointerdown', self._pointerDownHandler, true);
    self.stageEl.addEventListener('pointermove', self._pointerMoveHandler, true);
    self.stageEl.addEventListener('pointerup', self._pointerUpHandler, true);
    self.stageEl.addEventListener('pointercancel', self._pointerCancelHandler, true);
  };

  Runtime.prototype._unbindPointerInput = function () {
    if (this._pointerDownHandler) {
      try { this.stageEl.removeEventListener('pointerdown', this._pointerDownHandler, true); } catch (err) {}
    }
    if (this._pointerMoveHandler) {
      try { this.stageEl.removeEventListener('pointermove', this._pointerMoveHandler, true); } catch (err) {}
    }
    if (this._pointerUpHandler) {
      try { this.stageEl.removeEventListener('pointerup', this._pointerUpHandler, true); } catch (err) {}
    }
    if (this._pointerCancelHandler) {
      try { this.stageEl.removeEventListener('pointercancel', this._pointerCancelHandler, true); } catch (err) {}
    }
    this._pointerDownHandler = null;
    this._pointerMoveHandler = null;
    this._pointerUpHandler = null;
    this._pointerCancelHandler = null;
    this._activePointerId = null;
  };

  Runtime.prototype._bindKeyboardPadInput = function () {
    var self = this;
    var target = self.stageEl;
    self._unbindKeyboardPadInput();
    if (!target) return;
    self._keyboardPadKeyDownHandler = function (event) {
      self._handleKeyboardPadEvent(event, true);
    };
    self._keyboardPadKeyUpHandler = function (event) {
      self._handleKeyboardPadEvent(event, false);
    };
    self._keyboardPadBlurHandler = function () {
      self._releaseKeyboardPadInputs();
    };
    target.addEventListener('keydown', self._keyboardPadKeyDownHandler, true);
    target.addEventListener('keyup', self._keyboardPadKeyUpHandler, true);
    target.addEventListener('blur', self._keyboardPadBlurHandler, true);
    root.addEventListener('blur', self._keyboardPadBlurHandler);
  };

  Runtime.prototype._unbindKeyboardPadInput = function () {
    var target = this.stageEl;
    if (target && this._keyboardPadKeyDownHandler) {
      try { target.removeEventListener('keydown', this._keyboardPadKeyDownHandler, true); } catch (err) {}
    }
    if (target && this._keyboardPadKeyUpHandler) {
      try { target.removeEventListener('keyup', this._keyboardPadKeyUpHandler, true); } catch (err) {}
    }
    if (target && this._keyboardPadBlurHandler) {
      try { target.removeEventListener('blur', this._keyboardPadBlurHandler, true); } catch (err) {}
    }
    if (this._keyboardPadBlurHandler) {
      try { root.removeEventListener('blur', this._keyboardPadBlurHandler); } catch (err) {}
    }
    this._keyboardPadKeyDownHandler = null;
    this._keyboardPadKeyUpHandler = null;
    this._keyboardPadBlurHandler = null;
    this._releaseKeyboardPadInputs();
  };

  Runtime.prototype._destroyHiddenHosts = function () {
    this._unbindFocusRelay();
    this._stopSurfaceDiagnostics();
    this._stopGamepadLoop();
  };

  Runtime.prototype.start = function (options) {
    var self = this;
    var stage = this.screenEl;
    return this.stop().catch(function () {}).then(function () {
      self._setOverlay(false);
      stage.innerHTML = '';
      self.ci = null;
      self.props = null;
      self.rootEl = null;
      self._destroyHiddenHosts();
      revokeObjectUrl(self.bundleUrl);
      self.bundleUrl = null;
      self.isRunning = false;
      self.state = 'loading-runtime';
      self._eventSink = options && typeof options.onEvent === 'function' ? options.onEvent : null;
      return ensureRuntimeAssets();
    }).then(function () {
      self.state = 'building-bundle';
      if (options && typeof options.onEvent === 'function') {
        options.onEvent('bundle:building');
      }
      var zip = new root.JSZip();
      var dirs = dedupeBundleDirs(options && options.initDirs);
      var files = Array.isArray(options && options.initFs) ? options.initFs : [];
      zip.file('.jsdos/dosbox.conf', String((options && options.dosboxConf) || ''));
      zip.file('.jsdos/jsdos.json', JSON.stringify({
        app: 'Vellum DOS Machine',
        version: '0.10.5'
      }, null, 2));
      dirs.forEach(function (dirPath) {
        zip.folder(dirPath);
      });
      files.forEach(function (file) {
        var path = normalizeBundlePath(file && file.path);
        if (!path || path.indexOf('.jsdos/') === 0) return;
        zip.file(path, toUint8Array(file && file.contents));
      });
      return zip.generateAsync({
        type: 'blob',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 }
      }).then(function (blob) {
        self.bundleUrl = root.URL.createObjectURL(blob);
      });
    }).then(function () {
      self.state = 'booting';
      return new Promise(function (resolve, reject) {
        var resolved = false;
        var rootEl = document.createElement('div');
        rootEl.className = 'jsdos-root';
        rootEl.style.width = '100%';
        rootEl.style.height = '100%';
        rootEl.style.position = 'relative';
        rootEl.style.overflow = 'hidden';
        stage.innerHTML = '';
        stage.appendChild(rootEl);
        self.rootEl = rootEl;
        self.rootEl.tabIndex = 0;
        self.rootEl.style.outline = 'none';
        self._bindFocusRelay();

        try {
          self._surfacePollStartedAt = Date.now();
          self.props = root.Dos(rootEl, {
            style: 'none',
            pathPrefix: RUNTIME_PREFIX,
            backend: 'dosbox',
            emulatorFunction: (options && options.workerThread === false) ? 'dosboxDirect' : 'dosboxWorker',
            workerThread: !(options && options.workerThread === false),
            renderBackend: 'canvas',
            imageRendering: 'pixelated',
            kiosk: true,
            noCloud: true,
            noNetworking: !(options && options.ipxEnabled),
            ipx: (options && options.ipxEnabled) ? [{
              name: deriveIpxBackendName(options.ipxBackendHost || options.ipxBackendName),
              host: normalizeIpxBackendHost(options.ipxBackendHost)
            }] : undefined,
            ipxBackend: (options && options.ipxEnabled) ? deriveIpxBackendName(options.ipxBackendHost || options.ipxBackendName) : undefined,
            room: (options && options.ipxEnabled) ? normalizeIpxRoom(options.ipxRoom) : undefined
          });
          if (!self.props || typeof self.props.stop !== 'function' || typeof self.props.run !== 'function') {
            throw new Error('js-dos runtime did not expose run()/stop().');
          }
          self._currentBoot = self.props;
          if (options && typeof options.onEvent === 'function') {
            self._startSurfaceDiagnostics(options.onEvent);
            options.onEvent('bundle:ready');
            options.onEvent('diag:renderer raw-none canvas worker');
            options.onEvent('run:starting');
          }
          Promise.resolve(self.props.run(self.bundleUrl)).then(function (ci) {
            self.ci = ci || null;
            self.isRunning = true;
            self.state = 'running';
            self._queueViewportSizing();
            self.setKeyboardPadConfig(options && options.keyboardPadEnabled, options && options.keyboardPadMap);
            self._ensureGamepadLoop();
            if (options && typeof options.onEvent === 'function') {
              options.onEvent('diag:run-resolved +' + (Date.now() - self._surfacePollStartedAt) + 'ms');
            }
            root.setTimeout(function () {
              self._lockNativeSurfaceSize(options && options.onEvent);
            }, 0);
            root.setTimeout(function () {
              self._lockNativeSurfaceSize(options && options.onEvent);
            }, 120);
            root.setTimeout(function () { self._focusKeyboardHost(); }, 0);
            root.setTimeout(function () { self._focusKeyboardHost(); }, 120);
            root.setTimeout(function () { self._focusKeyboardHost(); }, 500);
            root.setTimeout(function () {
              if (options && typeof options.onEvent === 'function') {
                self._emitDomDiagnostics(options.onEvent);
              }
            }, 250);
            if (!resolved) {
              resolved = true;
              resolve(self.ci);
            }
          }).catch(function (err) {
            self.state = 'error';
            if (!resolved) {
              resolved = true;
              reject(err);
            }
          });
        } catch (err) {
          self.state = 'error';
          reject(err);
        }

        setTimeout(function () {
          if (!resolved && !self.ci) {
            resolved = true;
            reject(new Error('Timed out waiting for js-dos to become ready.'));
          }
        }, 30000);
      });
    }).catch(function (err) {
      self.state = 'error';
      try {
        if (self.props && typeof self.props.stop === 'function') {
          self.props.stop();
        }
      } catch (stopErr) {}
      revokeObjectUrl(self.bundleUrl);
      self.bundleUrl = null;
      self.screenEl.innerHTML = '';
      self._setOverlay(true);
      self.ci = null;
      self.props = null;
      self.rootEl = null;
      self._destroyHiddenHosts();
      self._eventSink = null;
      self.isRunning = false;
      throw err;
    });
  };

  Runtime.prototype.stop = function () {
    var self = this;
    if (!this.ci || typeof this.ci.exit !== 'function') {
      if (this.props && typeof this.props.stop === 'function') {
        try { this.props.stop(); } catch (e) {}
      }
      revokeObjectUrl(this.bundleUrl);
      this.bundleUrl = null;
      this.screenEl.innerHTML = '';
      this._setOverlay(true);
      this.ci = null;
      this.props = null;
      this.rootEl = null;
      this._destroyHiddenHosts();
      this._eventSink = null;
      this.isRunning = false;
      this.state = 'idle';
      return Promise.resolve();
    }
    return this.ci.exit().catch(function () {}).then(function () {
      revokeObjectUrl(self.bundleUrl);
      self.bundleUrl = null;
      self.screenEl.innerHTML = '';
      self._setOverlay(true);
      self.ci = null;
      self.props = null;
      self.rootEl = null;
      self._destroyHiddenHosts();
      self._eventSink = null;
      self.isRunning = false;
      self.state = 'idle';
    });
  };

  Runtime.prototype.pause = function () {
    if (this.ci && typeof this.ci.pause === 'function') {
      this.ci.pause();
      this.state = 'paused';
    }
  };

  Runtime.prototype.resume = function () {
    if (this.ci && typeof this.ci.resume === 'function') {
      this.ci.resume();
      this.state = 'running';
      this._queueViewportSizing();
    }
  };

  Runtime.prototype.focus = function () {
    this._focusKeyboardHost();
  };

  Runtime.prototype.setViewportMode = function (mode) {
    this.viewportMode = normalizeViewportMode(mode);
    this._queueViewportSizing();
  };

  Runtime.prototype.setMouseMode = function (mode) {
    this.mouseMode = String(mode || '').toLowerCase() === 'touchscreen' ? 'touchscreen' : 'desktop';
    if (this.stageEl && this.stageEl.style) {
      this.stageEl.style.touchAction = this.mouseMode === 'touchscreen' ? 'none' : '';
    }
    this._activePointerId = null;
  };

  Runtime.prototype.setGamepadMode = function (mode) {
    var nextMode = normalizeGamepadMode(mode);
    if (this.gamepadMode === nextMode) return;
    this.gamepadMode = nextMode;
    if (this.gamepadMode === 'off') {
      this._stopGamepadLoop();
    } else if (this.isRunning) {
      this._ensureGamepadLoop();
    }
  };

  Runtime.prototype.setKeyboardPadConfig = function (enabled, map) {
    var nextEnabled = enabled === true;
    var nextMap = normalizeKeyboardPadMap(map);
    var changed = this.keyboardPadEnabled !== nextEnabled;
    var controlId;
    if (!changed) {
      for (controlId in KEYBOARD_PAD_TO_DOS_KEY) {
        if (Object.prototype.hasOwnProperty.call(KEYBOARD_PAD_TO_DOS_KEY, controlId) && this.keyboardPadMap[controlId] !== nextMap[controlId]) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    this.keyboardPadEnabled = nextEnabled;
    this.keyboardPadMap = nextMap;
    this._releaseKeyboardPadInputs();
  };

  root.addEventListener('resize', function () {
    if (root.__dosMachineRuntimeInstance && typeof root.__dosMachineRuntimeInstance._queueViewportSizing === 'function') {
      root.__dosMachineRuntimeInstance._queueViewportSizing();
    }
  });

  var OriginalRuntime = Runtime;
  root.DosMachineRuntime = function DosMachineRuntime(stageEl, overlayEl) {
    var instance = new OriginalRuntime(stageEl, overlayEl);
    root.__dosMachineRuntimeInstance = instance;
    return instance;
  };
  root.DosMachineRuntime.prototype = OriginalRuntime.prototype;
})(window);
