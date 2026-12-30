(function () {
    'use strict';

    if (window.VellumLazyFeatures) return;

    var VERSION = '1.0.0';
    var currentScript = document.currentScript;
    var moduleBaseUrl = currentScript && currentScript.src
        ? new URL('.', currentScript.src)
        : new URL('js/modules/', window.location.href);
    var appBaseUrl = new URL('../../', moduleBaseUrl);
    var remoteMessagePattern = /REMOTE_(REQUEST|APPROVED|READY|INPUT|FRAME|DISCONNECT):/;
    var proxyByName = Object.create(null);
    var records = Object.create(null);
    var screensaverBootstrapTimer = 0;
    var screensaverBootstrapLastActivity = Date.now();
    var screensaverBootstrapInstalled = false;
    var screensaverOpenButton = null;
    var paintShortcutInstalled = false;
    var remoteServerGateTimer = 0;
    var remoteServerGateAttempts = 0;
    var transportChannelSequence = 0;
    var transportSocketSequence = 0;
    var transportChannels = new Map();
    var transportSockets = new Map();

    function installCanvasContextRegistry() {
        var proto = window.HTMLCanvasElement && window.HTMLCanvasElement.prototype;
        if (!proto || typeof proto.getContext !== 'function') return;
        if (window.VellumCanvasContextRegistry) return;
        var records = new WeakMap();
        var originalGetContext = proto.getContext;
        proto.getContext = function (type) {
            var context = originalGetContext.apply(this, arguments);
            if (context) {
                var record = records.get(this);
                if (!record) {
                    record = { contexts: Object.create(null) };
                    records.set(this, record);
                }
                record.contexts[String(type || '').toLowerCase()] = context;
            }
            return context;
        };
        proto.getContext.__vellumCanvasRegistryWrapped = true;
        proto.getContext.__vellumOriginal = originalGetContext;
        window.VellumCanvasContextRegistry = {
            version: '1.0.0',
            getRecord: function (canvas) { return records.get(canvas) || null; }
        };
    }

    function transportByteLength(value) {
        try {
            if (value == null) return 0;
            if (typeof value === 'string') return value.length * 2;
            if (typeof Blob !== 'undefined' && value instanceof Blob) return value.size || 0;
            if (value instanceof ArrayBuffer) return value.byteLength || 0;
            if (ArrayBuffer.isView(value)) return value.byteLength || 0;
            return JSON.stringify(value).length * 2;
        } catch (_) {
            return 0;
        }
    }

    function transportOwnerFromStack() {
        try {
            var stack = String((new Error()).stack || '');
            var lines = stack.split('\n').slice(2, 9);
            for (var i = 0; i < lines.length; i += 1) {
                var match = lines[i].match(/(?:\/|\\)(js\/[^):]+\.js)/i);
                if (match && !/vellum-(?:lazy-features|diagnostics)\.js/i.test(match[1])) return match[1];
            }
        } catch (_) { }
        return 'unknown';
    }

    function transportReadyState(value) {
        if (value === 0) return 'connecting';
        if (value === 1) return 'open';
        if (value === 2) return 'closing';
        if (value === 3) return 'closed';
        return String(value);
    }

    function copyTransportRecords(records) {
        return Array.from(records.values()).map(function (record) {
            var copy = {};
            Object.keys(record).forEach(function (key) {
                if (key !== '_transport') copy[key] = record[key];
            });
            if (record._transport && typeof record._transport.readyState === 'number') {
                copy.readyState = transportReadyState(record._transport.readyState);
            }
            return copy;
        });
    }

    function installTransportRegistry() {
        var OriginalBroadcastChannel = window.BroadcastChannel;
        if (typeof OriginalBroadcastChannel === 'function' && !OriginalBroadcastChannel.__vellumDiagnosticsWrapped) {
            function TrackedBroadcastChannel(name) {
                var channel = new OriginalBroadcastChannel(name);
                var id = 'bc-' + (++transportChannelSequence);
                var record = {
                    id: id,
                    name: String(name || ''),
                    owner: transportOwnerFromStack(),
                    createdAt: Date.now(),
                    closedAt: 0,
                    state: 'open',
                    sentMessages: 0,
                    receivedMessages: 0,
                    sentBytes: 0,
                    receivedBytes: 0,
                    lastSentAt: 0,
                    lastReceivedAt: 0,
                    lastError: '',
                    _transport: channel
                };
                transportChannels.set(id, record);

                var originalPost = channel.postMessage && channel.postMessage.bind(channel);
                if (originalPost) {
                    channel.postMessage = function (message) {
                        record.sentMessages += 1;
                        record.sentBytes += transportByteLength(message);
                        record.lastSentAt = Date.now();
                        return originalPost(message);
                    };
                }
                try {
                    channel.addEventListener('message', function (event) {
                        record.receivedMessages += 1;
                        record.receivedBytes += transportByteLength(event && event.data);
                        record.lastReceivedAt = Date.now();
                    });
                    channel.addEventListener('messageerror', function () {
                        record.lastError = 'messageerror';
                    });
                } catch (_) { }
                var originalClose = channel.close && channel.close.bind(channel);
                if (originalClose) {
                    channel.close = function () {
                        record.state = 'closed';
                        record.closedAt = Date.now();
                        return originalClose();
                    };
                }
                return channel;
            }
            TrackedBroadcastChannel.prototype = OriginalBroadcastChannel.prototype;
            Object.keys(OriginalBroadcastChannel).forEach(function (key) {
                try { TrackedBroadcastChannel[key] = OriginalBroadcastChannel[key]; } catch (_) { }
            });
            TrackedBroadcastChannel.__vellumDiagnosticsWrapped = true;
            TrackedBroadcastChannel.__vellumTransportRegistryWrapped = true;
            TrackedBroadcastChannel.__vellumOriginal = OriginalBroadcastChannel;
            window.BroadcastChannel = TrackedBroadcastChannel;
        }

        var OriginalWebSocket = window.WebSocket;
        if (typeof OriginalWebSocket === 'function' && !OriginalWebSocket.__vellumDiagnosticsWrapped) {
            function TrackedWebSocket(url, protocols) {
                var socket = protocols !== undefined ? new OriginalWebSocket(url, protocols) : new OriginalWebSocket(url);
                var id = 'ws-' + (++transportSocketSequence);
                var record = {
                    id: id,
                    url: String(url || ''),
                    owner: transportOwnerFromStack(),
                    createdAt: Date.now(),
                    closedAt: 0,
                    readyState: transportReadyState(socket.readyState),
                    sentMessages: 0,
                    receivedMessages: 0,
                    sentBytes: 0,
                    receivedBytes: 0,
                    lastSentAt: 0,
                    lastReceivedAt: 0,
                    closeCode: '',
                    closeReason: '',
                    errorCount: 0,
                    _transport: socket
                };
                transportSockets.set(id, record);

                socket.addEventListener('open', function () {
                    record.readyState = 'open';
                });
                socket.addEventListener('message', function (event) {
                    record.readyState = transportReadyState(socket.readyState);
                    record.receivedMessages += 1;
                    record.receivedBytes += transportByteLength(event && event.data);
                    record.lastReceivedAt = Date.now();
                });
                socket.addEventListener('error', function () {
                    record.errorCount += 1;
                    record.readyState = transportReadyState(socket.readyState);
                });
                socket.addEventListener('close', function (event) {
                    record.readyState = 'closed';
                    record.closedAt = Date.now();
                    record.closeCode = event && event.code !== undefined ? String(event.code) : '';
                    record.closeReason = event && event.reason ? String(event.reason) : '';
                });
                var originalSend = socket.send && socket.send.bind(socket);
                if (originalSend) {
                    socket.send = function (data) {
                        record.sentMessages += 1;
                        record.sentBytes += transportByteLength(data);
                        record.lastSentAt = Date.now();
                        record.readyState = transportReadyState(socket.readyState);
                        return originalSend(data);
                    };
                }
                return socket;
            }
            TrackedWebSocket.prototype = OriginalWebSocket.prototype;
            ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (key) {
                try { TrackedWebSocket[key] = OriginalWebSocket[key]; } catch (_) { }
            });
            TrackedWebSocket.__vellumDiagnosticsWrapped = true;
            TrackedWebSocket.__vellumTransportRegistryWrapped = true;
            TrackedWebSocket.__vellumOriginal = OriginalWebSocket;
            window.WebSocket = TrackedWebSocket;
        }

        window.VellumTransportDiagnostics = {
            version: '1.0.0',
            getBroadcastChannels: function () { return copyTransportRecords(transportChannels); },
            getWebSockets: function () { return copyTransportRecords(transportSockets); }
        };
    }

    function defineFeature(name, relativeUrl, apiNames) {
        var assetPath = (name === 'diagnostics' ? 'js/modules/' : 'js/features/') + relativeUrl;
        var versionedPath = window.VELLUM_BUILD && typeof window.VELLUM_BUILD.assetUrl === 'function'
            ? window.VELLUM_BUILD.assetUrl(assetPath)
            : assetPath;
        records[name] = {
            name: name,
            url: new URL(versionedPath, appBaseUrl).href,
            apiNames: apiNames || [],
            state: 'idle',
            exports: null,
            error: null,
            promise: null,
            script: null,
            bindingsBeforeLoad: null,
            requestedAt: 0,
            loadedAt: 0
        };
    }

    defineFeature('screensaver', 'vellum-screensaver.js', [
        'toggleScreensaverSettingsPanel',
        'startScreensaver',
        'stopScreensaver',
        'resetIdleTimer',
        'loadScreensaverSettings'
    ]);
    defineFeature('pdf', 'vellum-pdf-reader.js', [
        'togglePdfReaderPanel',
        'openPdfReaderFromFile',
        'openPdfReaderUrl',
        'openPdfReaderFromBase64'
    ]);
    defineFeature('paint', 'vellum-paint.js', [
        'togglePaintPanel',
        'createPaintInstance',
        'saveAllPaintInstances',
        'paintLoadBase64Image'
    ]);
    defineFeature('notepad', 'vellum-notepad.js', [
        'toggleNotepadPanel',
        'createNotepadInstance',
        'saveAllNotepadInstances',
        'notepadApplyOpenedContent'
    ]);
    defineFeature('remote', 'vellum-remote-desktop.js', [
        'toggleRemoteDesktopViewerPanel',
        'openRemoteDesktopViewerPanel',
        'toggleRemoteDesktopSettingsPanel',
        'openRemoteDesktopSettingsPanel',
        'disconnectRemoteFromPlayer'
    ]);
    defineFeature('diagnostics', 'vellum-diagnostics.js', []);

    function emitState(record) {
        try {
            window.dispatchEvent(new CustomEvent('vellum-lazy-feature-state', {
                detail: {
                    name: record.name,
                    state: record.state,
                    url: record.url,
                    error: record.error ? String(record.error.message || record.error) : '',
                    requestedAt: record.requestedAt,
                    loadedAt: record.loadedAt
                }
            }));
        } catch (_) { }
    }

    function setState(record, state, error) {
        record.state = state;
        record.error = error || null;
        if (state === 'loading') record.requestedAt = Date.now();
        if (state === 'loaded') record.loadedAt = Date.now();
        emitState(record);
    }

    function notifyLoadFailure(record, error) {
        var message = 'Could not load ' + record.name + '.';
        if (window.showExperienceNotification) {
            window.showExperienceNotification(message, '#b3261e', 'white', 3200);
        }
        if (window.console && console.error) {
            console.error('[VellumLazyFeatures] ' + message, error);
        }
    }

    function restorePublicBindings(record) {
        record.apiNames.forEach(function (apiName) {
            var previous = record.bindingsBeforeLoad && record.bindingsBeforeLoad[apiName];
            window[apiName] = typeof previous === 'function' ? previous : proxyByName[apiName];
        });
    }

    function register(name, featureExports) {
        var record = records[name];
        if (!record) throw new Error('Unknown VellumOS lazy feature: ' + name);
        record.exports = featureExports || {};
        restorePublicBindings(record);
        setState(record, 'loaded');

        if (name === 'screensaver') teardownScreensaverBootstrap();
        if (name === 'paint') teardownPaintShortcut();

        return record.exports;
    }

    function load(name) {
        var record = records[name];
        if (!record) return Promise.reject(new Error('Unknown VellumOS lazy feature: ' + name));
        if (record.state === 'loaded') return Promise.resolve(record.exports);
        if (record.state === 'loading' && record.promise) return record.promise;

        if (record.script && record.script.parentNode) record.script.parentNode.removeChild(record.script);
        record.script = null;
        record.bindingsBeforeLoad = Object.create(null);
        record.apiNames.forEach(function (apiName) {
            record.bindingsBeforeLoad[apiName] = window[apiName];
        });
        setState(record, 'loading');

        record.promise = new Promise(function (resolve, reject) {
            var script = document.createElement('script');
            record.script = script;
            script.src = record.url;
            script.async = true;
            script.dataset.vellumLazyFeature = name;
            script.onload = function () {
                if (record.state !== 'loaded') {
                    var missingRegistration = new Error('Feature did not register after loading: ' + name);
                    setState(record, 'error', missingRegistration);
                    record.promise = null;
                    restorePublicBindings(record);
                    notifyLoadFailure(record, missingRegistration);
                    reject(missingRegistration);
                    return;
                }
                resolve(record.exports);
            };
            script.onerror = function () {
                var loadError = new Error('Failed to load ' + record.url);
                setState(record, 'error', loadError);
                record.promise = null;
                restorePublicBindings(record);
                notifyLoadFailure(record, loadError);
                reject(loadError);
            };
            var hostReady = whenFeatureHostReady();
            if (name === 'notepad') hostReady = Promise.all([hostReady, whenStorageReady()]);
            hostReady.then(function () {
                document.head.appendChild(script);
            });
        });

        return record.promise;
    }

    function invoke(name, method, args, options) {
        var record = records[name];
        var opts = options || {};
        if (record && record.state === 'loaded') {
            var loadedMethod = record.exports && record.exports[method];
            return typeof loadedMethod === 'function'
                ? loadedMethod.apply(window, args || [])
                : opts.fallback;
        }
        if (opts.load === false) {
            return typeof opts.beforeLoad === 'function'
                ? opts.beforeLoad.apply(window, args || [])
                : opts.fallback;
        }
        return load(name).then(function (featureExports) {
            var loadedMethod = featureExports && featureExports[method];
            if (typeof loadedMethod !== 'function') return opts.fallback;
            return loadedMethod.apply(window, args || []);
        }).catch(function () {
            return opts.fallback;
        });
    }

    function installProxy(globalName, featureName, methodName, options) {
        var proxy = function () {
            return invoke(featureName, methodName || globalName, Array.prototype.slice.call(arguments), options);
        };
        proxy._vellumLazyProxy = true;
        proxy._vellumLazyFeature = featureName;
        proxyByName[globalName] = proxy;
        window[globalName] = proxy;
    }

    function readStoredJson(key) {
        try {
            var storage = window.appStorage;
            var raw = storage && typeof storage.getItem === 'function' ? storage.getItem(key) : null;
            return raw ? JSON.parse(raw) : null;
        } catch (_) {
            return null;
        }
    }

    function getScreensaverBootstrapSettings() {
        var stored = typeof window.getEffectiveScreensaverSettings === 'function'
            ? window.getEffectiveScreensaverSettings()
            : (readStoredJson('coc_screensaver_settings') || {});
        var wait = Number(stored.wait);
        return {
            type: typeof stored.type === 'string' ? stored.type : 'none',
            wait: isFinite(wait) && wait >= 5 ? wait : 300
        };
    }

    function resetScreensaverBootstrapTimer() {
        if (screensaverBootstrapTimer) {
            clearTimeout(screensaverBootstrapTimer);
            screensaverBootstrapTimer = 0;
        }
        if (records.screensaver.state === 'loaded') return;
        var settings = getScreensaverBootstrapSettings();
        if (settings.type === 'none' || document.hidden) return;
        var remaining = Math.max(0, (settings.wait * 1000) - (Date.now() - screensaverBootstrapLastActivity));
        screensaverBootstrapTimer = window.setTimeout(function () {
            screensaverBootstrapTimer = 0;
            load('screensaver').then(function () {
                return invoke('screensaver', 'startScreensaver', []);
            }).catch(function () { });
        }, Math.min(remaining, 2147483647));
    }

    window.addEventListener('roomApplied', handleScreensaverBootstrapActivity);
    document.addEventListener('visibilitychange', resetScreensaverBootstrapTimer);

    function handleScreensaverBootstrapActivity() {
        screensaverBootstrapLastActivity = Date.now();
        resetScreensaverBootstrapTimer();
    }

    function handleScreensaverSettingsOpen(event) {
        if (event) event.preventDefault();
        invoke('screensaver', 'toggleScreensaverSettingsPanel', []);
    }

    function setupScreensaverBootstrap() {
        if (screensaverBootstrapInstalled || records.screensaver.state === 'loaded') return;
        screensaverBootstrapInstalled = true;
        ['mousedown', 'mousemove', 'keydown', 'scroll', 'touchstart', 'click'].forEach(function (eventName) {
            document.addEventListener(eventName, handleScreensaverBootstrapActivity, { passive: true });
        });
        screensaverOpenButton = document.getElementById('openScreensaverSettings');
        if (screensaverOpenButton) {
            screensaverOpenButton.addEventListener('click', handleScreensaverSettingsOpen);
        }
        resetScreensaverBootstrapTimer();
    }

    function teardownScreensaverBootstrap() {
        if (screensaverBootstrapTimer) clearTimeout(screensaverBootstrapTimer);
        screensaverBootstrapTimer = 0;
        if (screensaverOpenButton) {
            screensaverOpenButton.removeEventListener('click', handleScreensaverSettingsOpen);
            screensaverOpenButton = null;
        }
        if (!screensaverBootstrapInstalled) return;
        screensaverBootstrapInstalled = false;
        ['mousedown', 'mousemove', 'keydown', 'scroll', 'touchstart', 'click'].forEach(function (eventName) {
            document.removeEventListener(eventName, handleScreensaverBootstrapActivity);
        });
    }

    function handlePaintShortcut(event) {
        if (!(event.ctrlKey && event.shiftKey && String(event.key || '').toLowerCase() === 'p')) return;
        event.preventDefault();
        invoke('paint', 'togglePaintPanel', []);
    }

    function setupPaintShortcut() {
        if (paintShortcutInstalled || records.paint.state === 'loaded') return;
        paintShortcutInstalled = true;
        document.addEventListener('keydown', handlePaintShortcut);
    }

    function teardownPaintShortcut() {
        if (!paintShortcutInstalled) return;
        paintShortcutInstalled = false;
        document.removeEventListener('keydown', handlePaintShortcut);
    }

    function dispatchAppRelay(from, payload, fromLogin, reliability) {
        try {
            var envelope = JSON.parse(payload.substring('COC_APP_RELAY:'.length));
            var envelopeReliability = envelope && envelope.reliability && typeof envelope.reliability === 'object'
                ? envelope.reliability
                : null;
            var relayReliability = envelopeReliability || reliability
                ? Object.assign({}, envelopeReliability || {}, reliability || {})
                : null;
            var syncResult = null;
            if (window.VellumSyncService && typeof window.VellumSyncService.handleInbound === 'function') {
                syncResult = window.VellumSyncService.handleInbound({
                    appId: envelope && envelope.appId ? envelope.appId : '',
                    manifestUrl: envelope && envelope.manifestUrl ? envelope.manifestUrl : '',
                    from: from || '',
                    fromLogin: fromLogin || '',
                    channel: envelope && envelope.channel ? envelope.channel : '',
                    payload: envelope ? envelope.payload : null,
                    reliability: relayReliability
                });
            }
            if (typeof window.dispatchRelayToAppInstances === 'function') {
                window.dispatchRelayToAppInstances(
                    envelope && envelope.appId ? envelope.appId : '',
                    envelope && envelope.manifestUrl ? envelope.manifestUrl : '',
                    from || '',
                    envelope && envelope.channel ? envelope.channel : '',
                    envelope ? envelope.payload : null,
                    fromLogin || '',
                    relayReliability,
                    syncResult && syncResult.instanceIds || []
                );
            }
        } catch (error) {
            console.error('[VellumLazyFeatures] Invalid app relay payload.', error);
        }
    }

    function installWebSocketRelayRouter() {
        var previousHandler = typeof window.onWebSocketRelay === 'function' ? window.onWebSocketRelay : null;
        window.onWebSocketRelay = function (from, payload, fromLogin, reliability) {
            if (!payload || typeof payload !== 'string') {
                if (previousHandler) return previousHandler.apply(window, arguments);
                return;
            }
            if (payload.indexOf('COC_APP_RELAY:') === 0) {
                dispatchAppRelay(from, payload, fromLogin, reliability);
                return;
            }
            if (remoteMessagePattern.test(payload)) {
                load('remote').then(function (featureExports) {
                    if (featureExports && typeof featureExports.handleRemoteDesktopRelay === 'function') {
                        featureExports.handleRemoteDesktopRelay(from, payload, fromLogin);
                    }
                }).catch(function () { });
                return;
            }
            if (previousHandler) return previousHandler.apply(window, arguments);
        };
        window.onWebSocketRelay._vellumLazyRelayRouter = true;
    }

    function installRemoteServerResponseGate() {
        if (remoteServerGateTimer) {
            clearTimeout(remoteServerGateTimer);
            remoteServerGateTimer = 0;
        }
        var original = window.processServerResponse;
        if (typeof original !== 'function') {
            remoteServerGateAttempts += 1;
            if (remoteServerGateAttempts < 200) {
                remoteServerGateTimer = window.setTimeout(installRemoteServerResponseGate, 50);
            }
            return;
        }
        remoteServerGateAttempts = 0;
        if (original._vellumLazyRemoteGate || original._remoteDesktopWrapped) return;

        var gate = function (text, isHistory) {
            if (typeof text === 'string' && remoteMessagePattern.test(text) && records.remote.state !== 'loaded') {
                load('remote').then(function () {
                    var current = window.processServerResponse;
                    if (typeof current === 'function' && current !== gate) current(text, isHistory);
                    else original(text, isHistory);
                }).catch(function () { });
                return;
            }
            return original.apply(this, arguments);
        };
        gate._vellumLazyRemoteGate = true;
        window.processServerResponse = gate;
    }

    function whenDomReady() {
        if (document.readyState !== 'loading') return Promise.resolve();
        return new Promise(function (resolve) {
            document.addEventListener('DOMContentLoaded', resolve, { once: true });
        });
    }

    function whenFeatureHostReady() {
        return whenDomReady().then(function () {
            if (window.__vellumWindowManagerReady) return true;
            var ready = window.VellumWindowManagerReady;
            return ready && typeof ready.then === 'function' ? ready : true;
        });
    }

    function whenStorageReady() {
        var ready = window.appStorage && window.appStorage.ready;
        return ready && typeof ready.then === 'function' ? ready.catch(function () { }) : Promise.resolve();
    }

    function restorePersistedOptionalFeatures() {
        var notepadData = readStoredJson('coc_notepad_instances');
        if (notepadData && Array.isArray(notepadData.instances) && notepadData.instances.length) {
            load('notepad').catch(function () { });
        }
        var paintData = readStoredJson('coc_paint_instances');
        if (paintData && Array.isArray(paintData.instances) && paintData.instances.length) {
            load('paint').catch(function () { });
        }
        var remoteSettings = readStoredJson('coc_remote_desktop_settings');
        if (remoteSettings && remoteSettings.enabled === true) {
            load('remote').catch(function () { });
        }
    }

    installProxy('toggleScreensaverSettingsPanel', 'screensaver');
    installProxy('startScreensaver', 'screensaver');
    installProxy('stopScreensaver', 'screensaver', null, { load: false, fallback: false });
    installProxy('resetIdleTimer', 'screensaver', null, {
        load: false,
        beforeLoad: resetScreensaverBootstrapTimer
    });
    installProxy('loadScreensaverSettings', 'screensaver', null, {
        load: false,
        beforeLoad: resetScreensaverBootstrapTimer
    });

    installProxy('togglePdfReaderPanel', 'pdf');
    installProxy('openPdfReaderFromFile', 'pdf');
    installProxy('openPdfReaderUrl', 'pdf');
    installProxy('openPdfReaderFromBase64', 'pdf');

    installProxy('togglePaintPanel', 'paint');
    installProxy('createPaintInstance', 'paint');
    installProxy('saveAllPaintInstances', 'paint', null, { load: false });
    installProxy('paintLoadBase64Image', 'paint');

    installProxy('toggleNotepadPanel', 'notepad');
    installProxy('createNotepadInstance', 'notepad');
    installProxy('saveAllNotepadInstances', 'notepad', null, { load: false });
    installProxy('notepadApplyOpenedContent', 'notepad');
    document.addEventListener('keydown', function (event) {
        if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key === 'N') {
            event.preventDefault();
            invoke('notepad', 'toggleNotepadPanel', []);
        }
    });

    installProxy('toggleRemoteDesktopViewerPanel', 'remote');
    installProxy('openRemoteDesktopViewerPanel', 'remote');
    installProxy('toggleRemoteDesktopSettingsPanel', 'remote');
    installProxy('openRemoteDesktopSettingsPanel', 'remote');
    installProxy('disconnectRemoteFromPlayer', 'remote', null, { load: false, fallback: false });

    window.VellumLazyFeatures = {
        version: VERSION,
        load: load,
        register: register,
        invoke: invoke,
        isLoaded: function (name) {
            return !!records[name] && records[name].state === 'loaded';
        },
        getState: function (name) {
            return records[name] ? records[name].state : 'unknown';
        },
        getSnapshot: function () {
            var snapshot = {};
            Object.keys(records).forEach(function (name) {
                var record = records[name];
                snapshot[name] = {
                    state: record.state,
                    url: record.url,
                    error: record.error ? String(record.error.message || record.error) : '',
                    requestedAt: record.requestedAt,
                    loadedAt: record.loadedAt
                };
            });
            return snapshot;
        }
    };

    installCanvasContextRegistry();
    installTransportRegistry();
    installWebSocketRelayRouter();
    setupPaintShortcut();

    Promise.all([whenFeatureHostReady(), whenStorageReady()]).then(function () {
        setupScreensaverBootstrap();
        restorePersistedOptionalFeatures();
        installRemoteServerResponseGate();
    });
})();
