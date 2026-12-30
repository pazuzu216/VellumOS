(function (root) {
    'use strict';

    if (!root || (root.VellumMobileCapabilities && root.VellumMobileCapabilities.version)) return;

    var VERSION = '1.1.0';
    var SETTINGS_KEY = 'coc_mobile_capabilities';
    var SHAKE_EFFORT_STORAGE_KEY = 'tsim_shake_entropy_effort_v1';
    var SHARE_QUERY_KEY = 'vellum_mobile_share';
    var SHARE_ERROR_QUERY_KEY = 'vellum_mobile_share_error';
    var SHARE_CACHE_PATH = './__mobile-share/';
    var MAX_IMAGE_BYTES = 12 * 1024 * 1024;
    var MAX_TOTAL_IMAGE_BYTES = 24 * 1024 * 1024;
    var DEFAULT_SHAKE_EFFORT = 3;
    var SHAKE_COOLDOWN_MS = 1800;
    var SHAKE_REVERSAL_MIN_GAP_MS = 35;
    var SHAKE_REVERSAL_MAX_GAP_MS = 650;
    var SHAKE_REVERSAL_DOT = -0.08;
    var SHAKE_EFFORT_PROFILES = Object.freeze({
        1: Object.freeze({ level: 1, label: 'Sv\u00e6rt lett', acceleration: 0.65, reversals: 1, durationMs: 180, energy: 2 }),
        2: Object.freeze({ level: 2, label: 'Lett', acceleration: 0.72, reversals: 1, durationMs: 180, energy: 2 }),
        3: Object.freeze({ level: 3, label: 'Normal', acceleration: 0.8, reversals: 2, durationMs: 180, energy: 2 }),
        4: Object.freeze({ level: 4, label: 'Fast', acceleration: 0.95, reversals: 3, durationMs: 260, energy: 3 }),
        5: Object.freeze({ level: 5, label: 'Sv\u00e6rt fast', acceleration: 1.1, reversals: 4, durationMs: 360, energy: 4 })
    });
    var DEFAULT_SETTINGS = Object.freeze({
        shakeToRoll: false,
        vibrateOwnTurn: true,
        vibrateNextTurn: false,
        backgroundTurnNotifications: true,
        keepScreenAwake: false,
        compressSharedImages: true
    });

    var settings = loadSettings();
    var shakeEffort = loadShakeEffort();
    var turnStates = new Map();
    var wakeLock = null;
    var wakeLockRequest = null;
    var selectedFiles = [];
    var selectedFileUrls = [];
    var initialized = false;
    var lastStatus = '';
    var lastFocusedPanelId = '';
    var motionState = {
        supported: typeof root.DeviceMotionEvent !== 'undefined',
        armed: false,
        listenerInstalled: false,
        permission: typeof root.DeviceMotionEvent === 'undefined' ? 'unsupported' : 'unknown',
        previousGravity: null,
        gesture: createShakeGesture(),
        lastTriggeredAt: null,
        sequence: 0
    };

    function cleanText(value, maxLength) {
        return String(value == null ? '' : value)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, maxLength || 500);
    }

    function finiteNumber(value, fallback) {
        value = Number(value);
        return isFinite(value) ? value : fallback;
    }

    function normalizeShakeEffort(value) {
        var level = Math.round(Number(value));
        return SHAKE_EFFORT_PROFILES[level] ? level : DEFAULT_SHAKE_EFFORT;
    }

    function getShakeEffortProfile(value) {
        return SHAKE_EFFORT_PROFILES[normalizeShakeEffort(value)];
    }

    function loadShakeEffort() {
        try {
            return normalizeShakeEffort(root.localStorage && root.localStorage.getItem(SHAKE_EFFORT_STORAGE_KEY));
        } catch (_) {
            return DEFAULT_SHAKE_EFFORT;
        }
    }

    function saveShakeEffort(value) {
        shakeEffort = normalizeShakeEffort(value);
        try {
            if (root.localStorage) root.localStorage.setItem(SHAKE_EFFORT_STORAGE_KEY, String(shakeEffort));
        } catch (_) {}
        resetShakeGesture();
        updatePanel();
        return shakeEffort;
    }

    function createShakeGesture() {
        return {
            startedAt: null,
            lastStrongAt: null,
            lastReversalAt: null,
            lastStrongDirection: null,
            reversals: 0,
            energy: 0,
            peak: 0
        };
    }

    function resetShakeGesture(options) {
        motionState.gesture = createShakeGesture();
        if (!(options && options.keepGravity)) motionState.previousGravity = null;
    }

    function vectorMagnitude(vector) {
        if (!vector) return 0;
        return Math.sqrt(vector.x * vector.x + vector.y * vector.y + vector.z * vector.z);
    }

    function normalizedVector(vector, magnitude) {
        var divisor = magnitude || vectorMagnitude(vector);
        if (!divisor) return null;
        return { x: vector.x / divisor, y: vector.y / divisor, z: vector.z / divisor };
    }

    function vectorDot(left, right) {
        if (!left || !right) return 0;
        return left.x * right.x + left.y * right.y + left.z * right.z;
    }

    function vectorFromMotion(event) {
        var direct = event && event.acceleration;
        if (direct && [direct.x, direct.y, direct.z].some(function (value) {
            return typeof value === 'number' && isFinite(value);
        })) {
            return {
                x: finiteNumber(direct.x, 0),
                y: finiteNumber(direct.y, 0),
                z: finiteNumber(direct.z, 0),
                direct: true
            };
        }
        var gravity = event && event.accelerationIncludingGravity;
        if (!gravity) return null;
        var current = {
            x: finiteNumber(gravity.x, 0),
            y: finiteNumber(gravity.y, 0),
            z: finiteNumber(gravity.z, 0)
        };
        var previous = motionState.previousGravity;
        motionState.previousGravity = current;
        if (!previous) return null;
        return {
            x: current.x - previous.x,
            y: current.y - previous.y,
            z: current.z - previous.z,
            direct: false
        };
    }

    function motionNow() {
        try {
            if (root.performance && typeof root.performance.now === 'function') return root.performance.now();
        } catch (_) {}
        return Date.now();
    }

    function activeShakePanel() {
        if (!root.document || root.document.hidden) return null;
        var panelId = '';
        try {
            if (root.VellumMobileShell && typeof root.VellumMobileShell.getActivePanelId === 'function') {
                panelId = cleanText(root.VellumMobileShell.getActivePanelId(), 160);
            }
        } catch (_) {}
        if (!panelId) panelId = lastFocusedPanelId;
        var panel = panelId ? root.document.getElementById(panelId) : null;
        if (!panel || panel.getAttribute('data-vellum-mobile-shake-roll') !== 'true') return null;
        if (panel.classList && panel.classList.contains('minimized')) return null;
        if (panel.style && panel.style.display === 'none') return null;
        return panel;
    }

    function routeShakeRoll(details) {
        var panel = activeShakePanel();
        if (!panel || typeof panel.querySelector !== 'function') {
            return { routed: false, reason: 'no-supported-app' };
        }
        var frame = panel.querySelector('.app-host-frame') || panel.querySelector('iframe');
        var target = frame && frame._popoutWindow && !frame._popoutWindow.closed
            ? frame._popoutWindow
            : frame && frame.contentWindow;
        if (!target || typeof target.postMessage !== 'function') {
            return { routed: false, reason: 'app-frame-unavailable' };
        }
        motionState.sequence += 1;
        var gestureId = 'mobile-shake-' + Date.now().toString(36) + '-' + motionState.sequence.toString(36);
        var message = {
            type: 'coc-host-shake-roll',
            version: 1,
            gestureId: gestureId,
            source: 'vellum-mobile',
            effort: shakeEffort,
            peak: Math.round(finiteNumber(details && details.peak, 0) * 1000) / 1000,
            reversals: Math.max(0, Math.floor(finiteNumber(details && details.reversals, 0))),
            timestamp: Date.now()
        };
        try {
            target.postMessage(message, '*');
        } catch (_) {
            return { routed: false, reason: 'post-message-failed' };
        }
        vibrate([45]);
        dispatch('vellum-mobile-shake-roll', {
            gestureId: gestureId,
            panelId: panel.id || '',
            appId: cleanText(panel.getAttribute('data-app-id') || '', 160)
        });
        return { routed: true, gestureId: gestureId, panelId: panel.id || '' };
    }

    function processMotionSample(event, nowValue) {
        if (!settings.shakeToRoll || !motionState.armed || !activeShakePanel()) {
            resetShakeGesture({ keepGravity: true });
            return { triggered: false, reason: 'inactive' };
        }
        var now = isFinite(Number(nowValue)) ? Number(nowValue) : motionNow();
        if (motionState.lastTriggeredAt !== null && now - motionState.lastTriggeredAt < SHAKE_COOLDOWN_MS) {
            resetShakeGesture({ keepGravity: true });
            return { triggered: false, reason: 'cooldown' };
        }
        var measured = vectorFromMotion(event);
        if (!measured) return { triggered: false, reason: 'no-vector' };
        var magnitude = vectorMagnitude(measured);
        var gesture = motionState.gesture;
        var profile = getShakeEffortProfile(shakeEffort);
        if (gesture.startedAt === null || now - gesture.startedAt > 1300) {
            resetShakeGesture({ keepGravity: true });
            gesture = motionState.gesture;
            gesture.startedAt = now;
        }
        gesture.peak = Math.max(gesture.peak, magnitude);
        gesture.energy += Math.max(0, magnitude - 0.2);
        if (magnitude >= profile.acceleration) {
            var direction = normalizedVector(measured, magnitude);
            var strongGap = gesture.lastStrongAt === null ? 0 : now - gesture.lastStrongAt;
            var reversalGap = gesture.lastReversalAt === null ? Number.POSITIVE_INFINITY : now - gesture.lastReversalAt;
            if (
                gesture.lastStrongDirection
                && strongGap <= SHAKE_REVERSAL_MAX_GAP_MS
                && reversalGap >= SHAKE_REVERSAL_MIN_GAP_MS
                && vectorDot(direction, gesture.lastStrongDirection) <= SHAKE_REVERSAL_DOT
            ) {
                gesture.reversals += 1;
                gesture.lastReversalAt = now;
            }
            gesture.lastStrongDirection = direction;
            gesture.lastStrongAt = now;
        }
        var elapsed = Math.max(0, now - gesture.startedAt);
        if (gesture.reversals < profile.reversals || elapsed < profile.durationMs || gesture.energy < profile.energy) {
            return {
                triggered: false,
                reason: 'collecting',
                reversals: gesture.reversals,
                peak: gesture.peak,
                elapsedMs: elapsed
            };
        }
        var result = routeShakeRoll({ peak: gesture.peak, reversals: gesture.reversals });
        if (result.routed) motionState.lastTriggeredAt = now;
        resetShakeGesture({ keepGravity: true });
        return Object.assign({ triggered: result.routed }, result);
    }

    function onDeviceMotion(event) {
        processMotionSample(event);
    }

    function motionPermissionRequiresGesture() {
        return !!(
            typeof root.DeviceMotionEvent !== 'undefined'
            && typeof root.DeviceMotionEvent.requestPermission === 'function'
        );
    }

    function disarmMotionSensor(reason) {
        if (motionState.listenerInstalled && typeof root.removeEventListener === 'function') {
            root.removeEventListener('devicemotion', onDeviceMotion);
        }
        motionState.listenerInstalled = false;
        motionState.armed = false;
        if (reason === 'disabled') motionState.permission = motionState.supported ? 'idle' : 'unsupported';
        resetShakeGesture();
        updatePanel();
        return false;
    }

    function syncMotionSensor(requestAccess) {
        motionState.supported = typeof root.DeviceMotionEvent !== 'undefined';
        if (!motionState.supported) {
            motionState.permission = 'unsupported';
            return Promise.resolve(disarmMotionSensor('unsupported'));
        }
        if (!settings.shakeToRoll) return Promise.resolve(disarmMotionSensor('disabled'));
        var permissionPromise = Promise.resolve('granted');
        if (motionPermissionRequiresGesture()) {
            if (!requestAccess && motionState.permission !== 'granted') {
                motionState.permission = 'required';
                updatePanel();
                return Promise.resolve(false);
            }
            if (requestAccess) {
                permissionPromise = Promise.resolve(root.DeviceMotionEvent.requestPermission());
            }
        }
        return permissionPromise.then(function (permission) {
            if (permission !== 'granted') throw new Error('MOTION_PERMISSION_DENIED');
            motionState.permission = 'granted';
            if (!motionState.listenerInstalled && typeof root.addEventListener === 'function') {
                root.addEventListener('devicemotion', onDeviceMotion, { passive: true });
                motionState.listenerInstalled = true;
            }
            motionState.armed = true;
            resetShakeGesture();
            setStatus('Risting for terningkast er aktiv.', 'success');
            updatePanel();
            return true;
        }).catch(function () {
            motionState.permission = 'denied';
            motionState.armed = false;
            setStatus('Bevegelsestilgang ble ikke aktivert.', 'warning');
            updatePanel();
            return false;
        });
    }

    function setShakeToRoll(enabled, requestAccess) {
        settings.shakeToRoll = enabled === true;
        persistSettings();
        return syncMotionSensor(requestAccess === true).then(function (armed) {
            if (settings.shakeToRoll && requestAccess === true && !armed) {
                settings.shakeToRoll = false;
                persistSettings();
            }
            return armed;
        });
    }

    function clone(value) {
        try { return JSON.parse(JSON.stringify(value)); }
        catch (_) { return null; }
    }

    function storage() {
        try { return root.appStorage || root.localStorage || null; }
        catch (_) { return null; }
    }

    function normalizeSettings(value) {
        var source = value && typeof value === 'object' ? value : {};
        var out = {};
        Object.keys(DEFAULT_SETTINGS).forEach(function (key) {
            out[key] = typeof source[key] === 'boolean' ? source[key] : DEFAULT_SETTINGS[key];
        });
        return out;
    }

    function loadSettings() {
        try {
            var target = storage();
            var raw = target && target.getItem(SETTINGS_KEY);
            return normalizeSettings(raw ? JSON.parse(raw) : null);
        } catch (_) {
            return normalizeSettings(null);
        }
    }

    function persistSettings() {
        try {
            var target = storage();
            if (target) target.setItem(SETTINGS_KEY, JSON.stringify(settings));
        } catch (_) {}
        updatePanel();
        syncWakeLock('settings');
        dispatch('vellum-mobile-settings-changed', { settings: clone(settings) });
    }

    function dispatch(type, detail) {
        try {
            if (typeof root.CustomEvent === 'function' && typeof root.dispatchEvent === 'function') {
                root.dispatchEvent(new root.CustomEvent(type, { detail: detail }));
            }
        } catch (_) {}
    }

    function setStatus(message, type) {
        lastStatus = cleanText(message, 300);
        var status = root.document && root.document.getElementById('mobileCapabilitiesStatus');
        if (status) {
            status.textContent = lastStatus;
            status.setAttribute('data-status-type', cleanText(type || 'info', 20));
        }
    }

    function showToast(message, type) {
        var text = cleanText(message, 300);
        if (!text) return;
        try {
            if (root.Toast && typeof root.Toast.show === 'function') {
                root.Toast.show(text, type || 'info', 4200);
                return;
            }
            if (typeof root.showExperienceNotification === 'function') {
                var color = type === 'error' ? '#b3261e' : type === 'warning' ? '#a65d00' : '#275d38';
                root.showExperienceNotification(text, color, 'white', 4200);
            }
        } catch (_) {}
    }

    function notificationPermission() {
        try {
            return root.Notification ? String(root.Notification.permission || 'default') : 'unsupported';
        } catch (_) {
            return 'unsupported';
        }
    }

    function requestNotificationPermission() {
        if (!root.Notification || typeof root.Notification.requestPermission !== 'function') {
            setStatus('Varsling st\u00f8ttes ikke av denne nettleseren.', 'warning');
            updatePanel();
            return Promise.resolve('unsupported');
        }
        return Promise.resolve(root.Notification.requestPermission()).then(function (permission) {
            setStatus(permission === 'granted' ? 'Varsling er aktivert.' : 'Varsling ble ikke aktivert.', permission === 'granted' ? 'success' : 'warning');
            updatePanel();
            return permission;
        }).catch(function () {
            setStatus('Kunne ikke be om varslingstillatelse.', 'error');
            updatePanel();
            return 'error';
        });
    }

    function vibrate(pattern) {
        if (!root.navigator || typeof root.navigator.vibrate !== 'function') return false;
        try {
            // Chromium rejects haptics until this document has received a user gesture.
            if (root.navigator.userActivation && root.navigator.userActivation.hasBeenActive === false) return false;
            return root.navigator.vibrate(pattern) !== false;
        }
        catch (_) { return false; }
    }

    function showTurnNotification(turn) {
        if (!settings.backgroundTurnNotifications || notificationPermission() !== 'granted') {
            return Promise.resolve(false);
        }
        var title = 'Din tur';
        var body = cleanText(turn.characterName || turn.activeName || '', 100);
        if (turn.sourceName) body = body ? body + ' - ' + turn.sourceName : turn.sourceName;
        var options = {
            body: body || 'Du er aktiv i initiativet.',
            tag: 'vellum-turn-' + cleanText(turn.appId || 'game', 60) + '-' + cleanText(turn.encounterId || 'current', 80),
            renotify: true,
            requireInteraction: true,
            icon: 'icon-192.png',
            badge: 'favicon-32x32.png',
            data: { url: String(root.location && root.location.href || './index.html') }
        };
        try {
            if (root.navigator && root.navigator.serviceWorker && root.navigator.serviceWorker.ready) {
                return root.navigator.serviceWorker.ready.then(function (registration) {
                    if (!registration || typeof registration.showNotification !== 'function') return false;
                    return registration.showNotification(title, options).then(function () { return true; });
                }).catch(function () { return false; });
            }
            var notice = new root.Notification(title, options);
            notice.onclick = function () {
                try { root.focus(); } catch (_) {}
                try { notice.close(); } catch (_) {}
            };
            return Promise.resolve(true);
        } catch (_) {
            return Promise.resolve(false);
        }
    }

    function normalizeTurnState(value, context) {
        var source = value && value.turn && typeof value.turn === 'object' ? value.turn : (value || {});
        var meta = context && typeof context === 'object' ? context : {};
        return {
            appId: cleanText(meta.appId || source.appId || source.sourceApp || 'game', 80).toLowerCase(),
            sourceName: cleanText(meta.appName || source.sourceName || '', 100),
            encounterId: cleanText(source.encounterId || 'current', 120),
            sequence: Math.max(0, Math.floor(finiteNumber(source.sequence, 0))),
            updatedAt: Math.max(0, Math.floor(finiteNumber(source.updatedAt, 0))),
            round: Math.max(0, Math.floor(finiteNumber(source.round, 0))),
            running: source.running === true,
            currentEntryId: cleanText(source.currentEntryId || '', 140),
            activeName: cleanText(source.activeName || '', 120),
            characterName: cleanText(source.characterName || '', 120),
            ownTurn: source.ownTurn === true,
            ownNext: source.ownNext === true,
            reason: cleanText(source.reason || '', 140)
        };
    }

    function turnStateKey(turn) {
        return turn.appId + '|' + turn.encounterId;
    }

    function isOlderTurnState(previous, next) {
        if (!previous) return false;
        if (next.sequence && previous.sequence && next.sequence < previous.sequence) return true;
        if (next.sequence === previous.sequence && next.updatedAt && previous.updatedAt && next.updatedAt < previous.updatedAt) return true;
        return false;
    }

    function handleTurnState(value, context) {
        var next = normalizeTurnState(value, context);
        var key = turnStateKey(next);
        var previous = turnStates.get(key) || null;
        if (isOlderTurnState(previous, next)) {
            return { accepted: false, reason: 'stale', turn: next };
        }
        turnStates.set(key, next);

        var activeChanged = !previous || previous.currentEntryId !== next.currentEntryId || previous.round !== next.round;
        var becameOwnTurn = next.running && next.ownTurn && (!previous || !previous.ownTurn || activeChanged);
        var becameNext = next.running && next.ownNext && (!previous || !previous.ownNext || activeChanged);

        if (becameOwnTurn) {
            if (settings.vibrateOwnTurn) vibrate([140, 70, 220]);
            if (root.document && root.document.hidden) showTurnNotification(next);
            dispatch('vellum-own-turn', clone(next));
        } else if (becameNext) {
            if (settings.vibrateNextTurn) vibrate([70]);
            dispatch('vellum-next-turn', clone(next));
        }
        dispatch('vellum-turn-state', clone(next));
        return { accepted: true, alerted: becameOwnTurn, nextAlerted: becameNext, turn: next };
    }

    function releaseWakeLock(reason) {
        var held = wakeLock;
        wakeLock = null;
        wakeLockRequest = null;
        if (!held || typeof held.release !== 'function') {
            updatePanel();
            return Promise.resolve(false);
        }
        return Promise.resolve(held.release()).catch(function () { return false; }).then(function () {
            setStatus(reason === 'hidden' ? 'Skjerml\u00e5s venter til VellumOS er synlig.' : 'Skjerml\u00e5s er sl\u00e5tt av.', 'info');
            updatePanel();
            return true;
        });
    }

    function shouldHoldWakeLock() {
        return settings.keepScreenAwake && root.document && !root.document.hidden;
    }

    function syncWakeLock(reason) {
        if (!shouldHoldWakeLock()) return releaseWakeLock(root.document && root.document.hidden ? 'hidden' : reason);
        if (wakeLock) return Promise.resolve(true);
        if (wakeLockRequest) return wakeLockRequest;
        if (!root.navigator || !root.navigator.wakeLock || typeof root.navigator.wakeLock.request !== 'function') {
            setStatus('Skjerml\u00e5s st\u00f8ttes ikke av denne nettleseren.', 'warning');
            updatePanel();
            return Promise.resolve(false);
        }
        wakeLockRequest = Promise.resolve(root.navigator.wakeLock.request('screen')).then(function (lock) {
            wakeLockRequest = null;
            wakeLock = lock || null;
            if (wakeLock && typeof wakeLock.addEventListener === 'function') {
                wakeLock.addEventListener('release', function () {
                    wakeLock = null;
                    updatePanel();
                }, { once: true });
            }
            setStatus('Skjermen holdes v\u00e5ken mens VellumOS er synlig.', 'success');
            updatePanel();
            return !!wakeLock;
        }).catch(function () {
            wakeLockRequest = null;
            setStatus('Skjermen kunne ikke holdes v\u00e5ken enn\u00e5.', 'warning');
            updatePanel();
            return false;
        });
        return wakeLockRequest;
    }

    function revokeSelectedFileUrls() {
        selectedFileUrls.forEach(function (url) {
            try { root.URL.revokeObjectURL(url); } catch (_) {}
        });
        selectedFileUrls = [];
    }

    function replaceExtension(name, extension) {
        var value = cleanText(name || 'mobile-image', 160) || 'mobile-image';
        return value.replace(/\.[^.]+$/, '') + extension;
    }

    function compressImageFile(file) {
        if (!settings.compressSharedImages || !file || !/^image\//i.test(file.type || '')) return Promise.resolve(file);
        if (!root.document || typeof root.createImageBitmap !== 'function') return Promise.resolve(file);
        return root.createImageBitmap(file).then(function (bitmap) {
            var width = Number(bitmap.width) || 0;
            var height = Number(bitmap.height) || 0;
            if (!width || !height) return file;
            var ratio = Math.min(1, 2048 / Math.max(width, height));
            var canvas = root.document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(width * ratio));
            canvas.height = Math.max(1, Math.round(height * ratio));
            var context = canvas.getContext('2d');
            if (!context) return file;
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            if (bitmap && typeof bitmap.close === 'function') bitmap.close();
            return new Promise(function (resolve) {
                canvas.toBlob(function (blob) {
                    if (!blob || blob.size >= file.size) {
                        resolve(file);
                        return;
                    }
                    try {
                        resolve(new root.File([blob], replaceExtension(file.name, '.webp'), {
                            type: 'image/webp',
                            lastModified: Date.now()
                        }));
                    } catch (_) {
                        blob.name = replaceExtension(file.name, '.webp');
                        resolve(blob);
                    }
                }, 'image/webp', 0.82);
            });
        }).catch(function () { return file; });
    }

    function normalizeIncomingFiles(files) {
        var source = Array.prototype.slice.call(files || []).filter(function (file) {
            return file && /^image\//i.test(file.type || '') && Number(file.size || 0) <= MAX_IMAGE_BYTES;
        });
        var total = 0;
        source = source.filter(function (file) {
            total += Number(file.size || 0);
            return total <= MAX_TOTAL_IMAGE_BYTES;
        });
        return Promise.all(source.map(compressImageFile));
    }

    function addFiles(files) {
        return normalizeIncomingFiles(files).then(function (normalized) {
            selectedFiles = selectedFiles.concat(normalized).slice(0, 8);
            renderSelectedFiles();
            if (normalized.length) setStatus(normalized.length + ' bilde(r) klare.', 'success');
            else setStatus('Ingen st\u00f8ttede bilder ble lagt til.', 'warning');
            return normalized.length;
        });
    }

    function clearInbox() {
        selectedFiles = [];
        revokeSelectedFileUrls();
        var textInput = root.document && root.document.getElementById('mobileShareText');
        if (textInput) textInput.value = '';
        renderSelectedFiles();
    }

    function renderSelectedFiles() {
        if (!root.document) return;
        var list = root.document.getElementById('mobileShareFiles');
        if (!list) return;
        revokeSelectedFileUrls();
        list.textContent = '';
        selectedFiles.forEach(function (file, index) {
            var row = root.document.createElement('div');
            row.className = 'mobile-share-file';
            var image = root.document.createElement('img');
            var url = root.URL.createObjectURL(file);
            selectedFileUrls.push(url);
            image.src = url;
            image.alt = '';
            var name = root.document.createElement('span');
            name.textContent = cleanText(file.name || 'bilde', 100);
            var remove = root.document.createElement('button');
            remove.type = 'button';
            remove.setAttribute('aria-label', 'Fjern bilde');
            remove.title = 'Fjern';
            remove.textContent = '\u00d7';
            remove.addEventListener('click', function () {
                selectedFiles.splice(index, 1);
                renderSelectedFiles();
            });
            row.appendChild(image);
            row.appendChild(name);
            row.appendChild(remove);
            list.appendChild(row);
        });
        list.hidden = selectedFiles.length === 0;
    }

    function sendInboxToChat() {
        var textInput = root.document.getElementById('mobileShareText');
        var recipientInput = root.document.getElementById('mobileShareRecipient');
        var message = cleanText(textInput && textInput.value || '', 4000);
        var recipient = cleanText(recipientInput && recipientInput.value || 'ALL', 100) || 'ALL';
        if (!message && !selectedFiles.length) {
            setStatus('Legg til tekst eller bilde f\u00f8rst.', 'warning');
            return Promise.resolve(false);
        }
        var attachmentApi = root.VellumChatAttachments;
        if (selectedFiles.length && (!attachmentApi || typeof attachmentApi.queueFiles !== 'function')) {
            setStatus('Chatvedlegg er ikke klare enn\u00e5.', 'warning');
            return Promise.resolve(false);
        }
        var chatMessage = root.document.getElementById('chatMessage');
        var chatRecipient = root.document.getElementById('chatRecipient');
        if (chatMessage) chatMessage.value = message;
        if (chatRecipient) chatRecipient.value = recipient;
        if (selectedFiles.length) attachmentApi.queueFiles(selectedFiles);
        if (typeof root.sendChatMessage !== 'function') {
            setStatus('Chat er ikke tilgjengelig.', 'error');
            return Promise.resolve(false);
        }
        setStatus('Sender til chat...', 'info');
        return Promise.resolve(root.sendChatMessage()).then(function () {
            clearInbox();
            setStatus('Delt til ' + recipient + '.', 'success');
            return true;
        }).catch(function (error) {
            setStatus(cleanText(error && error.message || 'Deling mislyktes.', 240), 'error');
            return false;
        });
    }

    function saveInboxToHandouts() {
        if (!selectedFiles.length) {
            setStatus('Legg til minst ett bilde f\u00f8rst.', 'warning');
            return Promise.resolve(false);
        }
        var isGm = false;
        try {
            isGm = !!((root.loginManager && root.loginManager.isGM && root.loginManager.isGM()) ||
                (typeof root.isKeeperMode === 'function' && root.isKeeperMode()));
        } catch (_) {}
        var handler = isGm ? root.handleHandoutFileSelection : root.handlePlayerHandoutFileSelection;
        if (typeof handler !== 'function') {
            setStatus('H\u00e5ndouts er ikke tilgjengelig.', 'error');
            return Promise.resolve(false);
        }
        var eventLike = { target: { files: selectedFiles.slice(), value: '' } };
        setStatus('Lagrer i h\u00e5ndouts...', 'info');
        return Promise.resolve(handler(eventLike)).then(function () {
            selectedFiles = [];
            renderSelectedFiles();
            setStatus(isGm ? 'Lagt i SLs h\u00e5ndoutarkiv.' : 'Lagt i lokale h\u00e5ndouts.', 'success');
            return true;
        }).catch(function (error) {
            setStatus(cleanText(error && error.message || 'Kunne ikke lagre h\u00e5ndout.', 240), 'error');
            return false;
        });
    }

    function shareManifestUrl(shareId) {
        return SHARE_CACHE_PATH + encodeURIComponent(shareId) + '/manifest.json';
    }

    function cleanupSharedCache(shareId, fileCount) {
        try {
            if (!root.navigator || !root.navigator.serviceWorker || !root.navigator.serviceWorker.controller) return;
            root.navigator.serviceWorker.controller.postMessage({
                type: 'DELETE_MOBILE_SHARE',
                shareId: shareId,
                fileCount: fileCount
            });
        } catch (_) {}
    }

    function consumeShareTarget() {
        var url;
        try { url = new URL(root.location.href); }
        catch (_) { return Promise.resolve(false); }
        var shareId = cleanText(url.searchParams.get(SHARE_QUERY_KEY) || '', 120);
        var shareError = url.searchParams.has(SHARE_ERROR_QUERY_KEY);
        if (!shareId && !shareError) return Promise.resolve(false);
        url.searchParams.delete(SHARE_QUERY_KEY);
        url.searchParams.delete(SHARE_ERROR_QUERY_KEY);
        try { root.history.replaceState(root.history.state, '', url.toString()); } catch (_) {}
        if (!shareId) {
            openPanel();
            setStatus('Delt innhold kunne ikke leses. Kontroller bildestørrelse og ledig lagring.', 'error');
            return Promise.resolve(false);
        }

        return root.fetch(shareManifestUrl(shareId), { cache: 'no-store' }).then(function (response) {
            if (!response.ok) throw new Error('Delt innhold ble ikke funnet.');
            return response.json();
        }).then(function (manifest) {
            var textParts = [manifest.title, manifest.text, manifest.url].map(function (part) {
                return cleanText(part || '', 3000);
            }).filter(Boolean);
            var textInput = root.document.getElementById('mobileShareText');
            if (textInput) textInput.value = textParts.join('\n');
            var files = Array.isArray(manifest.files) ? manifest.files.slice(0, 8) : [];
            return Promise.all(files.map(function (entry, index) {
                return root.fetch(SHARE_CACHE_PATH + encodeURIComponent(shareId) + '/file-' + index, { cache: 'no-store' })
                    .then(function (response) {
                        if (!response.ok) return null;
                        return response.blob();
                    }).then(function (blob) {
                        if (!blob) return null;
                        try {
                            return new root.File([blob], cleanText(entry.name || 'shared-image', 160), {
                                type: cleanText(entry.type || blob.type || 'application/octet-stream', 100),
                                lastModified: finiteNumber(entry.lastModified, Date.now())
                            });
                        } catch (_) {
                            blob.name = cleanText(entry.name || 'shared-image', 160);
                            return blob;
                        }
                    });
            })).then(function (loadedFiles) {
                cleanupSharedCache(shareId, files.length);
                return addFiles(loadedFiles.filter(Boolean));
            });
        }).then(function () {
            openPanel();
            setStatus('Delt innhold er klart.', 'success');
            return true;
        }).catch(function (error) {
            cleanupSharedCache(shareId, 8);
            openPanel();
            setStatus(cleanText(error && error.message || 'Kunne ikke lese delt innhold.', 240), 'error');
            return false;
        });
    }

    function updatePanel() {
        if (!root.document) return;
        Object.keys(DEFAULT_SETTINGS).forEach(function (key) {
            var input = root.document.querySelector('[data-mobile-setting="' + key + '"]');
            if (input) input.checked = !!settings[key];
        });
        var notification = root.document.getElementById('mobileNotificationPermission');
        if (notification) notification.textContent = notificationPermission();
        var wake = root.document.getElementById('mobileWakeLockState');
        if (wake) wake.textContent = wakeLock ? 'aktiv' : (settings.keepScreenAwake ? 'venter' : 'av');
        var vibration = root.document.getElementById('mobileVibrationState');
        if (vibration) vibration.textContent = root.navigator && typeof root.navigator.vibrate === 'function' ? 'klar' : 'ikke st\u00f8ttet';
        var motion = root.document.getElementById('mobileMotionState');
        if (motion) {
            motion.textContent = !motionState.supported
                ? 'ikke st\u00f8ttet'
                : motionState.armed
                    ? 'aktiv'
                    : motionState.permission === 'required'
                        ? 'trenger tilgang'
                        : motionState.permission === 'denied'
                            ? 'avvist'
                            : settings.shakeToRoll ? 'venter' : 'av';
        }
        var effort = root.document.getElementById('mobileShakeEffort');
        var effortValue = root.document.getElementById('mobileShakeEffortValue');
        var effortProfile = getShakeEffortProfile(shakeEffort);
        if (effort) {
            effort.value = String(effortProfile.level);
            effort.setAttribute('aria-valuetext', effortProfile.label);
        }
        if (effortValue) effortValue.textContent = effortProfile.label;
        var enableMotion = root.document.getElementById('mobileEnableMotion');
        if (enableMotion) enableMotion.disabled = !motionState.supported;
        var status = root.document.getElementById('mobileCapabilitiesStatus');
        if (status && lastStatus) status.textContent = lastStatus;
    }

    function createPanel() {
        if (!root.document || root.document.getElementById('mobileSettingsPanel')) return;
        var panel = root.document.createElement('section');
        panel.id = 'mobileSettingsPanel';
        panel.className = 'am-panel vellum-mobile-settings-panel';
        panel.style.cssText = 'width:430px;height:620px;display:none;';
        panel.innerHTML =
            '<div class="am-header mobile-capabilities-header">' +
                '<h3><img class="panel-title-icon" src="icons/menu/settings.svg" alt="">Mobil</h3>' +
                '<div class="panel-controls">' +
                    '<button class="btn-minimize" title="Minimer">&minus;</button>' +
                    '<button class="btn-maximize" title="Maksimer">&#9723;</button>' +
                    '<button class="btn-close" id="closeMobileSettings" title="Lukk">&times;</button>' +
                '</div>' +
            '</div>' +
            '<div class="am-content mobile-capabilities-content">' +
                '<section class="mobile-capabilities-section" aria-labelledby="mobileDiceHeading">' +
                    '<h4 id="mobileDiceHeading">Terninger</h4>' +
                    '<label><input type="checkbox" data-mobile-setting="shakeToRoll"> Rist for \u00e5 sl\u00e5 i aktivt formular</label>' +
                    '<label class="mobile-shake-effort"><span>Ristestyrke</span><input id="mobileShakeEffort" type="range" min="1" max="5" step="1"><output id="mobileShakeEffortValue"></output></label>' +
                    '<div class="mobile-capabilities-state"><span>Bevegelsessensor</span><b id="mobileMotionState"></b></div>' +
                    '<div class="mobile-capabilities-actions">' +
                        '<button type="button" class="taskbar-settings-btn" id="mobileEnableMotion">Aktiver bevegelse</button>' +
                    '</div>' +
                '</section>' +
                '<section class="mobile-capabilities-section" aria-labelledby="mobileAlertsHeading">' +
                    '<h4 id="mobileAlertsHeading">Turvarsler</h4>' +
                    '<label><input type="checkbox" data-mobile-setting="vibrateOwnTurn"> Vibrer ved egen tur</label>' +
                    '<label><input type="checkbox" data-mobile-setting="vibrateNextTurn"> Kort vibrasjon n\u00e5r du er neste</label>' +
                    '<label><input type="checkbox" data-mobile-setting="backgroundTurnNotifications"> Nettleservarsel i bakgrunnen</label>' +
                    '<div class="mobile-capabilities-state"><span>Vibrasjon</span><b id="mobileVibrationState"></b></div>' +
                    '<div class="mobile-capabilities-state"><span>Varsling</span><b id="mobileNotificationPermission"></b></div>' +
                    '<div class="mobile-capabilities-actions">' +
                        '<button type="button" class="taskbar-settings-btn" id="mobileEnableNotifications">Aktiver varsling</button>' +
                        '<button type="button" class="taskbar-settings-btn taskbar-settings-btn-secondary" id="mobileTestVibration">Test vibrasjon</button>' +
                    '</div>' +
                '</section>' +
                '<section class="mobile-capabilities-section" aria-labelledby="mobileDisplayHeading">' +
                    '<h4 id="mobileDisplayHeading">Skjerm</h4>' +
                    '<label><input type="checkbox" data-mobile-setting="keepScreenAwake"> Hold skjermen v\u00e5ken</label>' +
                    '<div class="mobile-capabilities-state"><span>Skjerml\u00e5s</span><b id="mobileWakeLockState"></b></div>' +
                '</section>' +
                '<section class="mobile-capabilities-section mobile-share-section" aria-labelledby="mobileShareHeading">' +
                    '<h4 id="mobileShareHeading">Del til spillet</h4>' +
                    '<textarea id="mobileShareText" rows="3" maxlength="4000" placeholder="Tekst eller lenke"></textarea>' +
                    '<input id="mobileShareRecipient" type="text" value="ALL" maxlength="100" aria-label="Mottaker" placeholder="ALL, SL eller spiller">' +
                    '<label><input type="checkbox" data-mobile-setting="compressSharedImages"> Komprimer store bilder</label>' +
                    '<div class="mobile-capabilities-actions">' +
                        '<button type="button" class="taskbar-settings-btn" id="mobileCaptureImage" title="Kamera">Kamera</button>' +
                        '<button type="button" class="taskbar-settings-btn taskbar-settings-btn-secondary" id="mobileChooseImages" title="Velg bilder">Bilder</button>' +
                    '</div>' +
                    '<input id="mobileCameraInput" type="file" accept="image/*" capture="environment" hidden>' +
                    '<input id="mobileImagesInput" type="file" accept="image/*" multiple hidden>' +
                    '<div id="mobileShareFiles" class="mobile-share-files" hidden></div>' +
                    '<div class="mobile-capabilities-actions">' +
                        '<button type="button" class="taskbar-settings-btn" id="mobileSendToChat">Send i chat</button>' +
                        '<button type="button" class="taskbar-settings-btn taskbar-settings-btn-secondary" id="mobileSaveToHandouts">H\u00e5ndouts</button>' +
                        '<button type="button" class="mobile-icon-button" id="mobileClearShare" aria-label="T\u00f8m" title="T\u00f8m">&times;</button>' +
                    '</div>' +
                '</section>' +
                '<div id="mobileCapabilitiesStatus" class="mobile-capabilities-status" role="status" aria-live="polite"></div>' +
            '</div>';
        root.document.body.appendChild(panel);

        panel.querySelectorAll('[data-mobile-setting]').forEach(function (input) {
            input.addEventListener('change', function () {
                var key = input.getAttribute('data-mobile-setting');
                if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)) return;
                if (key === 'shakeToRoll') {
                    setShakeToRoll(!!input.checked, !!input.checked).then(function () {
                        updatePanel();
                    });
                    return;
                }
                settings[key] = !!input.checked;
                persistSettings();
            });
        });
        panel.querySelector('#closeMobileSettings').addEventListener('click', function () { closePanel(); });
        panel.querySelector('#mobileEnableMotion').addEventListener('click', function () {
            setShakeToRoll(true, true).then(function () { updatePanel(); });
        });
        panel.querySelector('#mobileShakeEffort').addEventListener('input', function (event) {
            var profile = getShakeEffortProfile(event.target.value);
            var output = panel.querySelector('#mobileShakeEffortValue');
            if (output) output.textContent = profile.label;
        });
        panel.querySelector('#mobileShakeEffort').addEventListener('change', function (event) {
            saveShakeEffort(event.target.value);
        });
        panel.querySelector('#mobileEnableNotifications').addEventListener('click', requestNotificationPermission);
        panel.querySelector('#mobileTestVibration').addEventListener('click', function () {
            setStatus(vibrate([80, 50, 120]) ? 'Vibrasjon sendt.' : 'Vibrasjon er ikke tilgjengelig.', 'info');
        });
        panel.querySelector('#mobileCaptureImage').addEventListener('click', function () {
            panel.querySelector('#mobileCameraInput').click();
        });
        panel.querySelector('#mobileChooseImages').addEventListener('click', function () {
            panel.querySelector('#mobileImagesInput').click();
        });
        panel.querySelector('#mobileCameraInput').addEventListener('change', function (event) {
            addFiles(event.target.files).then(function () { event.target.value = ''; });
        });
        panel.querySelector('#mobileImagesInput').addEventListener('change', function (event) {
            addFiles(event.target.files).then(function () { event.target.value = ''; });
        });
        panel.querySelector('#mobileSendToChat').addEventListener('click', sendInboxToChat);
        panel.querySelector('#mobileSaveToHandouts').addEventListener('click', saveInboxToHandouts);
        panel.querySelector('#mobileClearShare').addEventListener('click', clearInbox);
        updatePanel();
    }

    function openPanel() {
        createPanel();
        var panel = root.document && root.document.getElementById('mobileSettingsPanel');
        if (!panel) return false;
        panel.classList.add('open');
        panel.classList.remove('minimized');
        panel.style.setProperty('display', 'flex', 'important');
        if (typeof root.bringToFront === 'function') root.bringToFront(panel);
        if (root.VellumMobileShell && root.VellumMobileShell.isEnabled && root.VellumMobileShell.isEnabled()) {
            root.setTimeout(function () {
                if (root.VellumMobileShell && root.VellumMobileShell.activatePanel) {
                    root.VellumMobileShell.activatePanel(panel.id);
                }
            }, 0);
        }
        updatePanel();
        return true;
    }

    function closePanel() {
        var panel = root.document && root.document.getElementById('mobileSettingsPanel');
        if (!panel) return false;
        if (typeof root.closePanel === 'function') root.closePanel(panel);
        else {
            panel.classList.remove('open', 'minimized');
            panel.style.setProperty('display', 'none', 'important');
        }
        return true;
    }

    function bind() {
        if (initialized || !root.document) return;
        initialized = true;
        createPanel();
        var openButton = root.document.getElementById('openMobileSettings');
        if (openButton) openButton.addEventListener('click', function (event) {
            event.preventDefault();
            openPanel();
        });
        root.document.addEventListener('visibilitychange', function () {
            if (root.document.hidden) resetShakeGesture();
            syncWakeLock(root.document.hidden ? 'hidden' : 'visible');
        });
        root.addEventListener('pageshow', function () { syncWakeLock('pageshow'); });
        root.addEventListener('online', function () { syncWakeLock('online'); });
        root.addEventListener('vellum-resume-complete', function () { syncWakeLock('resume'); });
        root.addEventListener('vellumWindowFocused', function (event) {
            lastFocusedPanelId = cleanText(event && event.detail && event.detail.panelId || '', 160);
            resetShakeGesture();
        });
        root.document.addEventListener('pointerdown', function () {
            if (settings.keepScreenAwake && !wakeLock) syncWakeLock('user-gesture');
        }, { passive: true });
        syncMotionSensor(false);
        consumeShareTarget();
    }

    root.VellumMobileCapabilities = Object.freeze({
        version: VERSION,
        handleTurnState: handleTurnState,
        setShakeToRoll: setShakeToRoll,
        syncMotionSensor: syncMotionSensor,
        routeShakeRoll: routeShakeRoll,
        requestNotificationPermission: requestNotificationPermission,
        syncWakeLock: syncWakeLock,
        openSettings: openPanel,
        closeSettings: closePanel,
        addFiles: addFiles,
        clearInbox: clearInbox,
        sendInboxToChat: sendInboxToChat,
        saveInboxToHandouts: saveInboxToHandouts,
        getSettings: function () { return clone(settings); },
        setSettings: function (next) {
            settings = normalizeSettings(Object.assign({}, settings, next || {}));
            persistSettings();
            syncMotionSensor(false);
            return clone(settings);
        },
        getSnapshot: function () {
            return {
                version: VERSION,
                settings: clone(settings),
                notificationPermission: notificationPermission(),
                vibrationSupported: !!(root.navigator && typeof root.navigator.vibrate === 'function'),
                motionSupported: motionState.supported,
                motionArmed: motionState.armed,
                motionPermission: motionState.permission,
                shakeEffort: shakeEffort,
                activeShakePanelId: activeShakePanel() && activeShakePanel().id || '',
                wakeLockSupported: !!(root.navigator && root.navigator.wakeLock),
                wakeLockActive: !!wakeLock,
                selectedFiles: selectedFiles.map(function (file) {
                    return { name: cleanText(file.name, 160), type: cleanText(file.type, 100), size: Number(file.size || 0) };
                }),
                turnStates: Array.from(turnStates.values()).map(clone),
                lastStatus: lastStatus
            };
        },
        __test: Object.freeze({
            normalizeSettings: normalizeSettings,
            normalizeTurnState: normalizeTurnState,
            isOlderTurnState: isOlderTurnState,
            turnStateKey: turnStateKey,
            normalizeShakeEffort: normalizeShakeEffort,
            getShakeEffortProfile: getShakeEffortProfile,
            processMotionSample: processMotionSample,
            resetShakeGesture: resetShakeGesture,
            activeShakePanel: activeShakePanel,
            resetTurnStates: function () { turnStates.clear(); }
        })
    });
    root.toggleMobileSettingsPanel = openPanel;
    root.openMobileSettingsPanel = openPanel;

    if (root.document && root.document.readyState === 'loading') {
        root.document.addEventListener('DOMContentLoaded', bind, { once: true });
    } else {
        bind();
    }
})(typeof window !== 'undefined' ? window : this);
