// system-sounds.js — Web Audio API tones for OS events
// No external sound files needed

(function () {
    'use strict';

    var STORAGE_KEY = 'coc_system_sounds';
    var ROOM_SOUND_PACK_KEY = 'coc_room_sound_pack_active';
    var _ctx = null;
    var _lastError = '';
    var _lastErrorAt = 0;
    var _roomSoundPack = null;
    var _settings = {
        enabled: false,
        volume: 0.3,
        events: {
            notification: true,
            error: true,
            appLaunch: true,
            workspaceSwitch: true,
            lock: true,
            unlock: true,
            login: true,
            logout: true,
            shutdown: true,
            startup: true
        }
    };

    function getCtx() {
        if (_ctx && _ctx.state === 'closed') _ctx = null;
        if (!_ctx) {
            try {
                var AudioContextClass = window.AudioContext || window.webkitAudioContext;
                if (!AudioContextClass) throw new Error('Web Audio is not supported');
                _ctx = new AudioContextClass();
                _lastError = '';
                _lastErrorAt = 0;
            } catch (e) {
                _lastError = String(e && e.message || e || 'AudioContext initialization failed');
                _lastErrorAt = Date.now();
                return null;
            }
        }
        if (_ctx.state === 'suspended' && typeof _ctx.resume === 'function') {
            try {
                var resumeResult = _ctx.resume();
                if (resumeResult && typeof resumeResult.catch === 'function') {
                    resumeResult.catch(function (error) {
                        _lastError = String(error && error.message || error || 'AudioContext resume failed');
                        _lastErrorAt = Date.now();
                    });
                }
            } catch (error) {
                _lastError = String(error && error.message || error || 'AudioContext resume failed');
                _lastErrorAt = Date.now();
            }
        }
        return _ctx;
    }

    function getSettingsStorageKey() {
        try {
            if (window.rooms && typeof window.rooms.getScopedStorageKey === 'function') {
                return window.rooms.getScopedStorageKey(STORAGE_KEY);
            }
        } catch (e) {
            // ignore
        }
        return STORAGE_KEY;
    }

    function getRoomPackStorageKey() {
        try {
            if (window.rooms && typeof window.rooms.getScopedStorageKey === 'function') {
                return window.rooms.getScopedStorageKey(ROOM_SOUND_PACK_KEY);
            }
        } catch (e) {
            // ignore
        }
        return ROOM_SOUND_PACK_KEY;
    }

    function load() {
        try {
            var raw = appStorage.getItem(getSettingsStorageKey());
            if (raw) {
                var parsed = JSON.parse(raw);
                if (parsed.enabled !== undefined) _settings.enabled = !!parsed.enabled;
                if (typeof parsed.volume === 'number') _settings.volume = Math.max(0, Math.min(1, parsed.volume));
                if (parsed.events) {
                    for (var k in _settings.events) {
                        if (parsed.events[k] !== undefined) _settings.events[k] = !!parsed.events[k];
                    }
                }
            }
            var roomPackRaw = appStorage.getItem(getRoomPackStorageKey());
            _roomSoundPack = roomPackRaw ? JSON.parse(roomPackRaw) : null;
        } catch (e) { /* use defaults */ }
    }

    function save() {
        try { appStorage.setItem(getSettingsStorageKey(), JSON.stringify(_settings)); }
        catch (e) { /* quota */ }
    }

    function saveRoomSoundPack() {
        try {
            if (_roomSoundPack && typeof _roomSoundPack === 'object') {
                appStorage.setItem(getRoomPackStorageKey(), JSON.stringify(_roomSoundPack));
            } else {
                appStorage.removeItem(getRoomPackStorageKey());
            }
        } catch (e) {
            // ignore
        }
    }

    // --- Tone generators ---

    function playTone(freq, type, duration, gain) {
        var ctx = getCtx();
        if (!ctx) return;
        try {
            var osc = ctx.createOscillator();
            var g = ctx.createGain();
            osc.type = type || 'sine';
            osc.frequency.value = freq;
            g.gain.value = (gain !== undefined ? gain : 1) * _settings.volume;
            osc.connect(g);
            g.connect(ctx.destination);
            osc.start(ctx.currentTime);
            g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
            osc.stop(ctx.currentTime + duration + 0.05);
            _lastError = '';
            _lastErrorAt = 0;
        } catch (error) {
            _lastError = String(error && error.message || error || 'Audio playback failed');
            _lastErrorAt = Date.now();
        }
    }

    function getDiagnostics() {
        return {
            supported: !!(window.AudioContext || window.webkitAudioContext),
            enabled: !!_settings.enabled,
            contextCreated: !!_ctx,
            contextState: _ctx && _ctx.state || 'not-created',
            userGestureRequired: !!(_ctx && _ctx.state === 'suspended'),
            lastError: _lastError,
            lastErrorAt: _lastErrorAt
        };
    }

    function retryAudio() {
        var ctx = getCtx();
        if (!ctx) return Promise.resolve(getDiagnostics());
        if (ctx.state !== 'suspended' || typeof ctx.resume !== 'function') {
            _lastError = '';
            _lastErrorAt = 0;
            return Promise.resolve(getDiagnostics());
        }
        try {
            return Promise.resolve(ctx.resume()).then(function () {
                _lastError = '';
                _lastErrorAt = 0;
                return getDiagnostics();
            }).catch(function (error) {
                _lastError = String(error && error.message || error || 'AudioContext resume failed');
                _lastErrorAt = Date.now();
                return getDiagnostics();
            });
        } catch (error) {
            _lastError = String(error && error.message || error || 'AudioContext resume failed');
            _lastErrorAt = Date.now();
            return Promise.resolve(getDiagnostics());
        }
    }

    function resumeAfterSuspension() {
        if (!_ctx) {
            return Promise.resolve({
                status: 'skipped',
                message: 'No audio context has been created.',
                details: getDiagnostics()
            });
        }
        if (_ctx.state !== 'suspended') {
            return Promise.resolve({
                status: _ctx.state === 'closed' ? 'degraded' : 'ok',
                message: _ctx.state === 'closed'
                    ? 'The audio context is closed.'
                    : 'Audio is already available.',
                details: getDiagnostics()
            });
        }
        return retryAudio().then(function (diagnostics) {
            var ready = diagnostics.contextState === 'running';
            return {
                status: ready ? 'ok' : 'degraded',
                message: ready
                    ? 'Audio resumed after suspension.'
                    : 'Audio still requires a browser gesture.',
                details: diagnostics
            };
        });
    }

    function playChord(freqs, type, duration) {
        for (var i = 0; i < freqs.length; i++) {
            playTone(freqs[i], type, duration, 0.5);
        }
    }

    var sounds = {
        notification: function () { playTone(880, 'sine', 0.15); setTimeout(function () { playTone(1100, 'sine', 0.2); }, 120); },
        error: function () { playTone(200, 'square', 0.3, 0.4); },
        appLaunch: function () { playChord([523, 659], 'triangle', 0.2); },
        workspaceSwitch: function () { playTone(440, 'sine', 0.08); setTimeout(function () { playTone(550, 'sine', 0.08); }, 60); },
        lock: function () { playTone(660, 'sine', 0.15); setTimeout(function () { playTone(440, 'sine', 0.25); }, 130); },
        unlock: function () { playTone(440, 'sine', 0.15); setTimeout(function () { playTone(660, 'sine', 0.2); }, 130); },
        login: function () { playChord([392, 494, 587], 'triangle', 0.25); },
        logout: function () { playTone(523, 'sine', 0.15); setTimeout(function () { playTone(392, 'sine', 0.2); }, 120); setTimeout(function () { playTone(330, 'sine', 0.3); }, 240); },
        shutdown: function () { playTone(440, 'sine', 0.2); setTimeout(function () { playTone(330, 'sine', 0.25); }, 150); setTimeout(function () { playTone(220, 'sine', 0.4); }, 300); },
        startup: function () { playChord([523, 659], 'triangle', 0.15); setTimeout(function () { playChord([659, 784], 'triangle', 0.2); }, 150); setTimeout(function () { playChord([784, 1047], 'triangle', 0.3); }, 300); }
    };

    function getRoomSoundEventPath(eventName) {
        if (!_roomSoundPack || typeof _roomSoundPack !== 'object') return '';
        var events = (_roomSoundPack.events && typeof _roomSoundPack.events === 'object') ? _roomSoundPack.events : {};
        var path = String(events[eventName] || '').trim();
        return path;
    }

    function playRoomSoundAsset(eventName, fallbackFn) {
        var assetPath = getRoomSoundEventPath(eventName);
        if (!assetPath) return false;

        var audio = null;
        try {
            audio = new Audio(assetPath);
        } catch (e) {
            return false;
        }
        if (!audio) return false;

        audio.volume = Math.max(0, Math.min(1, _settings.volume));
        var fallbackCalled = false;
        var callFallback = function () {
            if (fallbackCalled) return;
            fallbackCalled = true;
            if (typeof fallbackFn === 'function') fallbackFn();
        };
        audio.onerror = callFallback;
        try {
            var playPromise = audio.play();
            if (playPromise && typeof playPromise.catch === 'function') {
                playPromise.catch(callFallback);
            }
        } catch (err) {
            callFallback();
        }
        return true;
    }

    function play(eventName) {
        if (!_settings.enabled) return false;
        if (!_settings.events[eventName]) return false;
        if (window.VellumInstanceCoordinator && typeof window.VellumInstanceCoordinator.owns === 'function' &&
            !window.VellumInstanceCoordinator.owns('audio')) return false;
        var fallback = function () {
            if (sounds[eventName]) sounds[eventName]();
        };
        if (playRoomSoundAsset(eventName, fallback)) return true;
        fallback();
        return true;
    }

    function sanitizeRoomSoundPack(packInput) {
        if (!packInput || typeof packInput !== 'object') return null;
        var events = {};
        var source = (packInput.events && typeof packInput.events === 'object') ? packInput.events : {};
        Object.keys(source).forEach(function (name) {
            var value = String(source[name] || '').trim();
            if (!value) return;
            events[name] = value;
        });
        return { events: events };
    }

    function applyRoomSoundPack(packInput) {
        _roomSoundPack = sanitizeRoomSoundPack(packInput);
        saveRoomSoundPack();
    }

    function exportRoomSoundPack() {
        return _roomSoundPack ? JSON.parse(JSON.stringify(_roomSoundPack)) : null;
    }

    // --- Panel ---

    function toggleSoundSettingsPanel() {
        var panel = document.getElementById('soundSettingsPanel');
        if (!panel) return;
        var isOpen = panel.classList.contains('open');
        if (!isOpen) {
            panel.classList.add('open');
            panel.classList.remove('minimized');
            if (panel._minimizeState) panel._minimizeState.isMinimized = false;
            panel.style.removeProperty('display');
            if (!panel.style.left || panel.style.left === '') {
                panel.style.left = '260px';
                panel.style.top = '100px';
            }
            refreshSoundSettingsUI();
            if (window.bringToFront) window.bringToFront(panel);
            if (window.updateTaskbarEntry) window.updateTaskbarEntry('soundSettingsPanel', false);
        } else {
            if (window.closePanel) window.closePanel(panel);
        }
    }

    function refreshSoundSettingsUI() {
        var enableCb = document.getElementById('ssEnableToggle');
        if (enableCb) enableCb.checked = _settings.enabled;
        var volSlider = document.getElementById('ssVolumeSlider');
        if (volSlider) volSlider.value = Math.round(_settings.volume * 100);
        var volLabel = document.getElementById('ssVolumeLabel');
        if (volLabel) volLabel.textContent = Math.round(_settings.volume * 100) + '%';
        for (var k in _settings.events) {
            var cb = document.getElementById('ssEvent_' + k);
            if (cb) cb.checked = _settings.events[k];
        }
    }

    function init() {
        load();

        var enableCb = document.getElementById('ssEnableToggle');
        if (enableCb) {
            enableCb.addEventListener('change', function () {
                _settings.enabled = this.checked;
                save();
            });
        }

        var volSlider = document.getElementById('ssVolumeSlider');
        if (volSlider) {
            volSlider.addEventListener('input', function () {
                _settings.volume = parseInt(this.value, 10) / 100;
                var lbl = document.getElementById('ssVolumeLabel');
                if (lbl) lbl.textContent = Math.round(_settings.volume * 100) + '%';
                save();
            });
        }

        var eventNames = ['notification', 'error', 'appLaunch', 'workspaceSwitch', 'lock', 'unlock', 'login', 'logout', 'shutdown', 'startup'];
        eventNames.forEach(function (name) {
            var cb = document.getElementById('ssEvent_' + name);
            if (cb) {
                cb.addEventListener('change', function () {
                    _settings.events[name] = this.checked;
                    save();
                });
            }
        });

        var testBtn = document.getElementById('ssTestBtn');
        if (testBtn) {
            testBtn.addEventListener('click', function () {
                if (window.VellumInstanceCoordinator && typeof window.VellumInstanceCoordinator.claim === 'function') {
                    window.VellumInstanceCoordinator.claim('audio', 'sound-settings-test', 'system-sounds');
                }
                var wasEnabled = _settings.enabled;
                _settings.enabled = true;
                sounds.notification();
                _settings.enabled = wasEnabled;
            });
        }

        var closeBtn = document.getElementById('closeSoundSettings');
        if (closeBtn) {
            closeBtn.addEventListener('click', function () {
                var panel = document.getElementById('soundSettingsPanel');
                if (panel && window.closePanel) window.closePanel(panel);
            });
        }

        var toggleBtn = document.getElementById('toggleSoundSettings');
        if (toggleBtn) toggleBtn.addEventListener('click', toggleSoundSettingsPanel);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.systemSounds = {
        play: play,
        toggle: toggleSoundSettingsPanel,
        getSettings: function () { return JSON.parse(JSON.stringify(_settings)); },
        getDiagnostics: getDiagnostics,
        retry: retryAudio,
        resumeAfterSuspension: resumeAfterSuspension,
        applyRoomSoundPack: applyRoomSoundPack,
        exportRoomSoundPack: exportRoomSoundPack
    };
})();
