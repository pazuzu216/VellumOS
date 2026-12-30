/**
 * CoC OS App SDK v1.0
 *
 * Provides a clean async API for apps hosted in the CoC OS App Hosting system.
 * Apps include this script, then use the SDK instead of raw postMessage calls.
 *
 * Usage:
 *   <script src="coc-app-sdk.js"></script>
 *   <script>
 *     const sdk = new CocAppSDK();
 *     await sdk.setTitle('My App');
 *     await sdk.storage.set('key', 'value');
 *     const roll = await sdk.dice.roll('2D6+3');
 *     sdk.on('focus', () => console.log('focused!'));
 *     sdk.on('beforeClose', () => false); // return false to cancel close
 *   </script>
 */
(function (root) {
    'use strict';

    var REQUEST_TIMEOUT = 30000; // 30 seconds

    function _readBootstrapParams() {
        try {
            var params = new URLSearchParams(window.location.search || '');
            return {
                tier: String(params.get('__cocTier') || '').trim(),
                instanceId: String(params.get('__cocAppInstance') || '').trim(),
                launchToken: String(params.get('__cocLaunchToken') || '').trim(),
                appId: String(params.get('__cocAppId') || '').trim()
            };
        } catch (e) {
            return { tier: '', instanceId: '', launchToken: '', appId: '' };
        }
    }

    function _base64ToArrayBuffer(base64) {
        var text = String(base64 || '').replace(/\s+/g, '');
        var binary = window.atob(text);
        var length = binary.length;
        var bytes = new Uint8Array(length);
        for (var i = 0; i < length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes.buffer;
    }

    function _arrayBufferToBase64(buffer) {
        var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
        var chunkSize = 0x8000;
        var binary = '';
        for (var i = 0; i < bytes.length; i += chunkSize) {
            var chunk = bytes.subarray(i, i + chunkSize);
            binary += String.fromCharCode.apply(null, chunk);
        }
        return window.btoa(binary);
    }

    function _blobToBase64(blob) {
        return new Promise(function (resolve, reject) {
            if (!(blob instanceof Blob)) {
                reject(new Error('Expected Blob payload.'));
                return;
            }
            var reader = new FileReader();
            reader.onload = function () {
                var result = String(reader.result || '');
                var marker = result.indexOf('base64,');
                resolve(marker === -1 ? result : result.substring(marker + 7));
            };
            reader.onerror = function () {
                reject(new Error('Failed to read blob payload.'));
            };
            reader.readAsDataURL(blob);
        });
    }

    function _isPopoutMode() {
        try {
            return new URLSearchParams(window.location.search || '').get('popout') === '1';
        } catch (e) {
            return false;
        }
    }

    function _getSameOriginPopoutOpener() {
        if (!_isPopoutMode()) return null;
        try {
            var opener = window.opener;
            if (!opener || opener.closed) return null;
            if (!opener.location || opener.location.origin !== window.location.origin) return null;
            return opener;
        } catch (e) {
            return null;
        }
    }

    function _getMessageHostWindow() {
        try {
            if (window.parent && window.parent !== window) return window.parent;
        } catch (e) { /* ignore */ }
        try {
            if (window.top && window.top !== window) return window.top;
        } catch (e2) { /* ignore */ }
        return _getSameOriginPopoutOpener();
    }

    function _getParentOrigin() {
        try {
            var hostWindow = _getMessageHostWindow();
            if (hostWindow && hostWindow.location && hostWindow.location.origin) {
                return hostWindow.location.origin;
            }
        } catch (e) { /* ignore */ }
        try {
            if (document.referrer) {
                return new URL(document.referrer).origin;
            }
        } catch (e2) { /* ignore */ }
        return window.location.origin;
    }

    function _getSharedStore() {
        try {
            if (window.appStorage && typeof window.appStorage.getItem === 'function') {
                return window.appStorage;
            }
        } catch (e) { /* ignore */ }
        try {
            if (window.localStorage && typeof window.localStorage.getItem === 'function') {
                return window.localStorage;
            }
        } catch (e2) { /* ignore */ }
        return null;
    }

    function _readSharedValue(key) {
        try {
            var store = _getSharedStore();
            if (!store) return '';
            return String(store.getItem(String(key || '')) || '');
        } catch (e) {
            return '';
        }
    }

    function _readParentSharedValue(key) {
        var k = String(key || '');
        if (!k) return '';
        var hostWindow = _getMessageHostWindow();
        try {
            if (hostWindow && hostWindow.appStorage && typeof hostWindow.appStorage.getItem === 'function') {
                return String(hostWindow.appStorage.getItem(k) || '');
            }
        } catch (e) { /* ignore */ }
        try {
            if (hostWindow && hostWindow.localStorage && typeof hostWindow.localStorage.getItem === 'function') {
                return String(hostWindow.localStorage.getItem(k) || '');
            }
        } catch (e2) { /* ignore */ }
        return '';
    }

    function _sanitizeScopedSegment(value, fallback) {
        var safe = String(value || '').trim().toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '');
        if (!safe && fallback) {
            safe = String(fallback || '').trim().toLowerCase()
                .replace(/[^a-z0-9_-]+/g, '-')
                .replace(/-+/g, '-')
                .replace(/^-|-$/g, '');
        }
        return safe || '';
    }

    function _readCurrentGameName() {
        return String(_readSharedValue('coc_broadcast_game') || _readParentSharedValue('coc_broadcast_game') || '').trim();
    }

    function _getCurrentGameId() {
        return _sanitizeScopedSegment(_readCurrentGameName(), '');
    }

    function _getServerBaseURL() {
        var protocol = window.location.protocol;
        var host = window.location.hostname;
        var port = window.location.port;
        return port ? protocol + '//' + host + ':' + port + '/terning.html' : protocol + '//' + host + '/terning.html';
    }

    function _getBaseOrigin() {
        var protocol = window.location.protocol;
        var host = window.location.hostname;
        var port = window.location.port;
        return port ? protocol + '//' + host + ':' + port : protocol + '//' + host;
    }

    function _getHostServerFiles() {
        var hostWindow = _getMessageHostWindow();
        try {
            if (hostWindow && hostWindow.serverFiles) {
                return hostWindow.serverFiles;
            }
        } catch (e) { /* ignore */ }
        try {
            if (window.serverFiles) return window.serverFiles;
        } catch (e2) { /* ignore */ }
        return null;
    }

    function _getHostWindow() {
        return _getMessageHostWindow() || window;
    }

    function _guessExtensionFromMimeType(mimeType) {
        var mime = String(mimeType || '').trim().toLowerCase();
        if (!mime) return '';
        if (mime === 'image/png') return '.png';
        if (mime === 'image/jpeg') return '.jpg';
        if (mime === 'image/webp') return '.webp';
        if (mime === 'image/gif') return '.gif';
        if (mime === 'image/svg+xml') return '.svg';
        if (mime === 'video/mp4') return '.mp4';
        if (mime === 'video/webm') return '.webm';
        if (mime === 'video/ogg') return '.ogv';
        if (mime === 'application/json') return '.json';
        return '';
    }

    function _guessExtensionFromFilename(filename) {
        var raw = String(filename || '').trim();
        var idx = raw.lastIndexOf('.');
        if (idx === -1) return '';
        return raw.substring(idx).replace(/[^a-z0-9.]+/gi, '').toLowerCase();
    }

    function _resolveSdkAppId(self) {
        var fromBootstrap = String(self && self._bootstrap && self._bootstrap.appId || '').trim();
        if (fromBootstrap) return fromBootstrap;
        var match = String(window.location.pathname || '').match(/\/apps\/([^\/?#]+)/i);
        return match ? String(match[1] || '').trim() : '';
    }

    function _buildServerDownloadUrl(filePath, loginUsername, options) {
        var opts = options || {};
        var rawParam = opts.raw ? '&raw=1' : '';
        var viewParam = opts.view ? '&view=1' : '';
        var decompressParam = opts.decompress ? '&decompress=1' : '';
        return _getServerBaseURL() +
            '?kom=FDOWNLOAD' +
            rawParam +
            viewParam +
            '&path=' + encodeURIComponent(String(filePath || '')) +
            decompressParam +
            '&navn=' + encodeURIComponent(String(loginUsername || 'unknown')) +
            '&tid=' + Date.now();
    }

    function _normalizeUploadPayload(filename, content, mimeType) {
        var uploadName = String(filename || '').trim() || 'upload.bin';
        var octet = 'application/octet-stream';
        if (typeof File !== 'undefined' && content instanceof File) {
            return { blob: content, filename: uploadName || content.name || 'upload.bin' };
        }
        if (typeof Blob !== 'undefined' && content instanceof Blob) {
            return { blob: content, filename: uploadName };
        }
        if (content instanceof Uint8Array) {
            return { blob: new Blob([content], { type: mimeType || octet }), filename: uploadName };
        }
        if (content instanceof ArrayBuffer) {
            return { blob: new Blob([new Uint8Array(content)], { type: mimeType || octet }), filename: uploadName };
        }
        if (typeof content === 'string') {
            return { blob: new Blob([content], { type: mimeType || 'text/plain' }), filename: uploadName };
        }
        throw new Error('UNSUPPORTED_UPLOAD_CONTENT');
    }

    function _createUploadHttpError(status, raw) {
        if (status === 401) return new Error('NOT_LOGGED_IN');
        if (status === 507) return new Error('QUOTA_EXCEEDED');
        if (status === 413) return new Error('Upload too large for server limit.');
        var compact = String(raw || '')
            .replace(/<br\s*\/?>/gi, ' ')
            .replace(/<[^>]*>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (/upload\s*too\s*large|payload\s*too\s*large|too\s*large/i.test(compact)) {
            return new Error('Upload too large for server limit.');
        }
        return new Error(compact || ('UPLOAD_FAILED_' + status));
    }

    function _copyUploadPayloadToHostRealm(payload) {
        var hostWindow = _getHostWindow();
        if (!hostWindow) return Promise.resolve(payload.blob);
        if (!payload || !(payload.blob instanceof Blob)) {
            return Promise.reject(new Error('INVALID_UPLOAD_PAYLOAD'));
        }
        return payload.blob.arrayBuffer().then(function (buffer) {
            var sourceBytes = new Uint8Array(buffer);
            try {
                if (hostWindow.Uint8Array) {
                    var hostBytes = new hostWindow.Uint8Array(sourceBytes.length);
                    hostBytes.set(sourceBytes);
                    return hostBytes;
                }
            } catch (e) { /* ignore */ }
            return sourceBytes;
        });
    }

    function _loadExternalScript(src) {
        return new Promise(function (resolve, reject) {
            var url = String(src || '').trim();
            if (!url) {
                reject(new Error('Missing script URL.'));
                return;
            }
            var scripts = document.querySelectorAll('script[data-coc-sdk-external]');
            var existing = null;
            for (var si = 0; si < scripts.length; si++) {
                if (scripts[si].dataset.cocSdkExternal === url) {
                    existing = scripts[si];
                    break;
                }
            }
            if (existing && existing.dataset.loaded === 'true') {
                resolve(true);
                return;
            }
            if (existing) {
                existing.addEventListener('load', function onLoad() {
                    existing.removeEventListener('load', onLoad);
                    resolve(true);
                });
                existing.addEventListener('error', function onError() {
                    existing.removeEventListener('error', onError);
                    reject(new Error('Failed to load script: ' + url));
                });
                return;
            }
            var script = document.createElement('script');
            script.src = url;
            script.async = true;
            script.dataset.cocSdkExternal = url;
            script.onload = function () {
                script.dataset.loaded = 'true';
                resolve(true);
            };
            script.onerror = function () {
                reject(new Error('Failed to load script: ' + url));
            };
            document.head.appendChild(script);
        });
    }

    function _mergeGraphicsCapabilities(hostCaps, localCaps) {
        var host = hostCaps && typeof hostCaps === 'object' ? hostCaps : {};
        var local = localCaps && typeof localCaps === 'object' ? localCaps : {};
        return {
            capability: host.capability || 'graphics.render',
            declared: !!host.declared,
            allowed: !!host.allowed,
            deniedByPolicy: !!host.deniedByPolicy,
            deniedByRoomPolicy: !!host.deniedByRoomPolicy,
            deniedForSession: !!host.deniedForSession,
            persistent: !!host.persistent,
            secureContext: typeof local.secureContext === 'boolean' ? local.secureContext : !!host.secureContext,
            availableBackends: Array.isArray(local.availableBackends) ? local.availableBackends.slice() : (Array.isArray(host.availableBackends) ? host.availableBackends.slice() : []),
            preferredBackend: local.preferredBackend || host.preferredBackend || null,
            reason: host.reason || local.reason || '',
            moduleVersion: local.moduleVersion || host.moduleVersion || '',
            moduleUrl: host.moduleUrl || '',
            backends: {
                webgpu: local.webgpu || (host.backends && host.backends.webgpu) || { supported: false, reason: 'Unavailable.' },
                webgl2: local.webgl2 || (host.backends && host.backends.webgl2) || { supported: false, reason: 'Unavailable.' },
                canvas2d: local.canvas2d || (host.backends && host.backends.canvas2d) || { supported: false, reason: 'Unavailable.' }
            }
        };
    }

    function _mergeGraphicsEffectCapabilities(hostCaps, localCaps) {
        var host = hostCaps && typeof hostCaps === 'object' ? hostCaps : {};
        var local = localCaps && typeof localCaps === 'object' ? localCaps : {};
        return {
            capability: host.capability || 'graphics.render',
            declared: !!host.declared,
            allowed: !!host.allowed,
            deniedByPolicy: !!host.deniedByPolicy,
            deniedByRoomPolicy: !!host.deniedByRoomPolicy,
            deniedForSession: !!host.deniedForSession,
            persistent: !!host.persistent,
            secureContext: typeof local.secureContext === 'boolean' ? local.secureContext : !!host.secureContext,
            availableBackends: Array.isArray(host.availableBackends) ? host.availableBackends.slice() : [],
            preferredBackend: host.preferredBackend || null,
            moduleUrl: host.moduleUrl || '',
            effectModuleUrl: host.effectModuleUrl || '',
            moduleVersion: local.moduleVersion || host.moduleVersion || '',
            reason: host.reason || local.reason || '',
            schema: local.schema || '',
            shaderLanguage: local.shaderLanguage || '',
            supported: typeof local.supported === 'boolean' ? local.supported : !!host.allowed,
            maxPasses: Number(local.maxPasses) || 0,
            customPacksSupported: !!local.customPacksSupported,
            builtInPresets: Array.isArray(local.builtInPresets) ? local.builtInPresets.slice() : [],
            availableEffectBackends: Array.isArray(local.availableEffectBackends) ? local.availableEffectBackends.slice() : [],
            preferredEffectBackend: local.preferredEffectBackend || null,
            effectBackends: {
                webgl2: local.effectBackends && local.effectBackends.webgl2 ? local.effectBackends.webgl2 : { supported: false, reason: 'Unavailable.' },
                canvas2d: local.effectBackends && local.effectBackends.canvas2d ? local.effectBackends.canvas2d : { supported: false, reason: 'Unavailable.' }
            }
        };
    }

    function CocAppSDK() {
        var self = this;
        this._requestId = 0;
        this._pending = {};     // requestId -> { resolve, reject, timer }
        this._listeners = {};   // eventType -> [callback, ...]
        this._beforeCloseHandler = null;
        this._bootstrap = _readBootstrapParams();
        this._isIsolated = this._bootstrap.tier === 'isolated';
        this._hostWindow = _getMessageHostWindow();
        this._parentOrigin = _getParentOrigin();
        this._port = null;
        this._lastUserInfo = null;
        this._gameSyncSubscriptions = {};
        this._graphicsLayerPromise = null;
        this._transportReady = this._isIsolated
            ? new Promise(function (resolve, reject) {
                self._resolveTransportReady = resolve;
                self._rejectTransportReady = reject;
            })
            : Promise.resolve(true);

        function handleHostMessage(data) {
            if (!data || typeof data !== 'object') return;

            if (data.type === 'coc-host-bootstrap-channel' && self._isIsolated) {
                if (!data.instanceId || data.instanceId !== self._bootstrap.instanceId) return;
                return;
            }

            // Handle request/response correlation
            if (data.requestId && self._pending[data.requestId]) {
                var p = self._pending[data.requestId];
                clearTimeout(p.timer);
                delete self._pending[data.requestId];
                if (data.error) {
                    p.reject(new Error(data.error));
                } else {
                    p.resolve(data);
                }
                return;
            }

            // Handle lifecycle events
            if (data.type === 'coc-host-focus') {
                self._emit('focus');
            }
            if (data.type === 'coc-host-blur') {
                self._emit('blur');
            }
            if (data.type === 'coc-host-beforeClose') {
                var cancel = false;
                if (typeof self._beforeCloseHandler === 'function') {
                    var result = self._beforeCloseHandler();
                    if (result === false) cancel = true;
                }
                // Also check regular listeners
                var handlers = self._listeners['beforeClose'] || [];
                for (var i = 0; i < handlers.length; i++) {
                    if (handlers[i]() === false) cancel = true;
                }
                if (cancel) {
                    self._sendFire('coc-app-cancelClose');
                }
            }

            // Handle theme changes
            if (data.type === 'coc-host-theme') {
                self._emit('theme', data.theme);
            }

            if (data.type === 'coc-host-startup-status') {
                self._emit('startupStatus', data.status || null);
            }

            if (data.type === 'coc-host-roomsync-message') {
                self._emit('roomSyncMessage', {
                    channel: data.channel || '',
                    message: data.message || null
                });
            }

            // Handle IPC messages
            if (data.type === 'coc-host-app-message') {
                self._emit('message', {
                    from: data.fromInstanceId,
                    fromName: data.fromName,
                    payload: data.payload
                });
            }

            // Handle notifications (showNotification response)
            if (data.type === 'coc-host-notification') {
                // handled via requestId above
            }

            // Handle file open requests (from File Manager "Open with...")
            if (data.type === 'coc-host-openFile') {
                self._emit('openFile', {
                    path: data.path,
                    name: data.name,
                    content: data.content,
                    mimeType: data.mimeType
                });
            }

            // Handle file drops (drag & drop from File Manager or desktop)
            if (data.type === 'coc-host-fileDrop') {
                self._emit('fileDrop', data.files || []);
            }

            // Tier 7: IPC channel messages
            if (data.type === 'coc-host-ipc-channel-message') {
                self._emit('channel', { channel: data.channel, data: data.data, senderId: data.senderId });
            }

            if (data.type === 'coc-host-relay-message') {
                self._emit('relay', {
                    channel: data.channel || '',
                    from: data.from || '',
                    fromLogin: data.fromLogin || '',
                    payload: typeof data.payload === 'undefined' ? null : data.payload,
                    reliability: data.reliability || null
                });
            }

            if (data.type === 'coc-host-relay-gap') {
                self._emit('relayGap', data.detail || null);
            }

            if (data.type === 'coc-host-sync-message') {
                self._emit('syncMessage', {
                    channel: data.channel || '',
                    from: data.from || '',
                    fromLogin: data.fromLogin || '',
                    payload: typeof data.payload === 'undefined' ? null : data.payload,
                    reliability: data.reliability || null
                });
            }

            if (data.type === 'coc-host-sync-status') {
                self._emit('syncStatus', data);
            }

            if (data.type === 'coc-host-sync-gap') {
                self._emit('syncGap', data.detail || null);
            }

            // Tier 7: Keyboard shortcuts
            if (data.type === 'coc-host-shortcut') {
                self._emit('shortcut', { keys: data.keys, action: data.action });
            }

            // Tier 7: Intents
            if (data.type === 'coc-host-intent') {
                self._emit('intent', { action: data.action, data: data.data, senderId: data.senderId });
            }

            // Tier 7: Service requests (for service providers)
            if (data.type === 'coc-host-service-request') {
                self._emit('service-request', { callId: data.callId, operation: data.operation, data: data.data, callerId: data.callerId });
            }

            // Tier 7: Extension triggers
            if (data.type === 'coc-host-extension-trigger') {
                self._emit('extension-trigger', { data: data.data, callerId: data.callerId });
            }

            // Title bar button actions
            if (data.type === 'coc-host-titlebar-action') {
                self._emit('titlebar-action', { id: data.id });
            }
        }

        // Listen for host messages
        window.addEventListener('message', function (e) {
            var data = e.data;
            if (!data || typeof data !== 'object') return;
            if (data.type === 'coc-host-bootstrap-channel' && self._isIsolated) {
                if (!data.instanceId || data.instanceId !== self._bootstrap.instanceId) return;
                var port = e.ports && e.ports[0];
                if (!port) {
                    if (self._rejectTransportReady) self._rejectTransportReady(new Error('Isolated app bootstrap missing MessagePort'));
                    return;
                }
                self._port = port;
                self._port.onmessage = function (portEvent) {
                    handleHostMessage(portEvent.data);
                };
                if (typeof self._port.start === 'function') self._port.start();
                if (self._resolveTransportReady) self._resolveTransportReady(true);
                return;
            }
            handleHostMessage(data);
        });

        if (this._isIsolated) {
            setTimeout(function () {
                if (!self._port && self._rejectTransportReady) {
                    self._rejectTransportReady(new Error('Isolated app bootstrap timed out'));
                }
            }, 5000);
            if (this._hostWindow) {
                this._hostWindow.postMessage({
                    type: 'coc-app-bootstrap',
                    instanceId: this._bootstrap.instanceId,
                    token: this._bootstrap.launchToken
                }, this._parentOrigin);
            } else if (self._rejectTransportReady) {
                self._rejectTransportReady(new Error('CoC OS host window is unavailable'));
            }
        }

        // Auto-detect theme on load
        setTimeout(function () {
            self._send('coc-app-getTheme').then(function (data) {
                if (data && data.theme) {
                    self._emit('theme', data.theme);
                }
            }).catch(function () {});
        }, 200);

        // --- Namespace factories ---

        this.storage = {
            get: function (key) {
                return self._send('coc-app-storage-get', { key: key }).then(function (d) { return d.value; });
            },
            set: function (key, value) {
                return self._send('coc-app-storage-set', { key: key, value: value }).then(function () { return true; });
            },
            remove: function (key) {
                return self._send('coc-app-storage-remove', { key: key }).then(function () { return true; });
            },
            keys: function () {
                return self._send('coc-app-storage-keys').then(function (d) { return d.keys; });
            }
        };

        this.fs = {
            read: function (path) {
                return self._send('coc-app-fs-read', { path: path }).then(function (d) { return d.content; });
            },
            write: function (path, content) {
                return self._send('coc-app-fs-write', { path: path, content: content }).then(function () { return true; });
            },
            delete: function (path) {
                return self._send('coc-app-fs-delete', { path: path }).then(function () { return true; });
            },
            list: function (path) {
                return self._send('coc-app-fs-list', { path: path }).then(function (d) { return d.files; });
            }
        };

        this.window = {
            setTitle: function (title) {
                return self._send('coc-app-setTitle', { title: title });
            },
            resize: function (width, height) {
                return self._send('coc-app-resize', { width: width, height: height });
            },
            getInfo: function () {
                return self._send('coc-app-getInfo');
            },
            close: function () {
                self._sendFire('coc-app-requestClose');
            },
            setBadge: function (count) {
                self._sendFire('coc-app-setBadge', { count: count });
            }
        };

        this.dice = {
            roll: function (formula) {
                return self._send('coc-app-dice-roll', { formula: formula });
            },
            skillCheck: function (skillName, skillValue) {
                return self._send('coc-app-dice-skillcheck', { skillName: skillName, skillValue: skillValue });
            },
            history: function (limit) {
                return self._send('coc-app-dice-history', { limit: limit || 50 }).then(function (d) { return d.history || []; });
            },
            replayHistory: function () {
                return self._send('coc-app-replay-roll-history');
            }
        };

        this.system = {
            getStartupStatus: function () {
                return self._send('coc-app-system-startup-status').then(function (d) {
                    return d.status || null;
                });
            },
            onStartupStatusChanged: function (handler) {
                self.on('startupStatus', handler);
                return function () {
                    self.off('startupStatus', handler);
                };
            },
            getBackendStatus: function (options) {
                var o = options || {};
                return self._send('coc-app-system-backend-status', {
                    backend: o.backend || ''
                }).then(function (d) {
                    return d.status || null;
                });
            },
            waitForBackendReady: function (options) {
                var o = options || {};
                return self._send('coc-app-system-wait-backend-ready', {
                    backend: o.backend || '',
                    timeoutMs: Number(o.timeoutMs) || 8000
                }, Math.max(10000, Number(o.timeoutMs) || 8000) + 2000).then(function (d) {
                    return d.status || null;
                });
            },
            getStorageStatus: function (options) {
                return this.getBackendStatus(options);
            },
            waitForStorageReady: function (options) {
                return this.waitForBackendReady(options);
            }
        };

        this.user = {
            getInfo: function () {
                return self._send('coc-app-get-user-info').then(function (d) {
                    var info = {
                        isGM: !!d.isGM,
                        isSL: !!d.isSL,
                        isGameGM: !!d.isGameGM,
                        role: String(d.role || '').trim(),
                        playerName: String(d.playerName || '').trim(),
                        loginUsername: String(d.loginUsername || '').trim(),
                        sessionName: String(d.sessionName || '').trim(),
                        gameName: String(d.gameName || d.campaign || '').trim(),
                        campaign: String(d.campaign || d.gameName || '').trim(),
                        activeGameVerified: d.activeGameVerified === true,
                        activeGameVerifiedAt: Number(d.activeGameVerifiedAt || 0) || 0,
                        activeGameSource: String(d.activeGameSource || '').trim()
                    };
                    self._lastUserInfo = info;
                    return info;
                });
            }
        };

        this.player = {
            getInfo: function () {
                return self._send('coc-app-player-info').then(function (d) {
                    return {
                        alias: d.alias,
                        serverIdentity: d.serverIdentity,
                        characterName: d.characterName,
                        isConnected: d.isConnected,
                        isGM: d.isGM,
                        isKeeper: d.isKeeper
                    };
                });
            }
        };

        this.character = {
            get: function () {
                return self._send('coc-app-character-get').then(function (d) { return d.data; });
            },
            getField: function (fieldId) {
                return self._send('coc-app-character-getField', { fieldId: fieldId }).then(function (d) { return d.value; });
            }
        };

        this.ipc = {
            discover: function () {
                return self._send('coc-app-discover').then(function (d) { return d.apps; });
            },
            send: function (targetInstanceId, payload) {
                return self._send('coc-app-send', { targetInstanceId: targetInstanceId, payload: payload });
            }
        };

        this.clipboard = {
            write: function (text) {
                return self._send('coc-app-clipboard-write', { text: text }).then(function () { return true; });
            },
            writeText: function (text) {
                return self._send('coc-app-clipboard-write', { text: text }).then(function () { return true; });
            },
            read: function () {
                return self._send('coc-app-clipboard-read').then(function (d) { return d.text; });
            },
            readText: function () {
                return self._send('coc-app-clipboard-read').then(function (d) { return d.text; });
            }
        };

        // --- VFS (Virtual Filesystem) namespace ---
        this.vfs = {
            read: function (path) {
                return self._send('coc-app-vfs-read', { path: path }).then(function (d) {
                    return { data: d.data, metadata: d.metadata };
                });
            },
            getSource: function (path) {
                return self._send('coc-app-vfs-getSource', { path: path }).then(function (d) {
                    return d.source || null;
                });
            },
            write: function (path, content, options) {
                var payload = { path: path, content: content };
                if (options && options.mimeType) payload.mimeType = options.mimeType;
                return self._send('coc-app-vfs-write', payload).then(function (d) {
                    return d.metadata;
                });
            },
            delete: function (path) {
                return self._send('coc-app-vfs-delete', { path: path }).then(function () { return true; });
            },
            list: function (path) {
                return self._send('coc-app-vfs-list', { path: path || '' }).then(function (d) {
                    return d.entries || [];
                });
            },
            mkdir: function (path) {
                return self._send('coc-app-vfs-mkdir', { path: path }).then(function () { return true; });
            },
            quota: function () {
                return self._send('coc-app-vfs-quota').then(function (d) {
                    return { used: d.used, limit: d.limit, available: d.available };
                });
            }
        };

        // --- Notifications namespace ---
        this.notifications = {
            send: function (title, body, type) {
                return self._send('coc-app-notify', { title: title, body: body, notifType: type || 'info' }).then(function (d) {
                    return { id: d.id };
                });
            }
        };

        // --- Worker Pool namespace ---
        this.worker = {
            run: function (operation, data) {
                return self._send('coc-app-worker-run', { operation: operation, data: data }).then(function (d) {
                    return d.result;
                });
            }
        };

        // --- Enhanced IPC namespace (Tier 7) ---
        this.ipc.subscribe = function (channel) {
            return self._send('coc-app-ipc-subscribe', { channel: channel });
        };
        this.ipc.publish = function (channel, data) {
            return self._send('coc-app-ipc-publish', { channel: channel, data: data });
        };
        this.ipc.unsubscribe = function (channel) {
            return self._send('coc-app-ipc-unsubscribe', { channel: channel });
        };

        this.relay = {
            send: function (recipient, payload, options) {
                var o = options || {};
                return self._send('coc-app-relay-send', {
                    recipient: recipient || '',
                    channel: o.channel || '',
                    reliable: o.reliable === true,
                    messageVersion: o.messageVersion == null
                        ? undefined
                        : Math.max(1, Math.floor(Number(o.messageVersion) || 1)),
                    payload: typeof payload === 'undefined' ? null : payload
                }).then(function (d) { return !!(d && d.success); });
            }
        };
        this.consistency = {
            report: function (options) {
                var o = options || {};
                return self._send('coc-app-consistency-report', {
                    channel: o.channel || 'default',
                    scopeId: o.scopeId || '',
                    hash: o.hash || '',
                    checkpoints: Array.isArray(o.checkpoints) ? o.checkpoints.slice(-16) : [],
                    authoritative: o.authoritative === true,
                    sequence: o.sequence == null
                        ? undefined
                        : Math.max(0, Math.floor(Number(o.sequence) || 0)),
                    repairAfterSequence: Math.max(0, Math.floor(Number(o.repairAfterSequence) || 0))
                }, Math.max(15000, Number(o.timeoutMs) || 0)).then(function (d) {
                    return d && d.result ? d.result : d;
                });
            }
        };
        this.ipc.sendIntent = function (action, data) {
            return self._send('coc-app-ipc-intent', { action: action, data: data });
        };

        // --- Shared Services namespace (Tier 7) ---
        this.services = {
            register: function (name, operations) {
                return self._send('coc-app-service-register', { name: name, operations: operations || [] });
            },
            call: function (name, operation, data) {
                return self._send('coc-app-service-call', { name: name, operation: operation, data: data }).then(function (d) { return d.result; });
            },
            list: function () {
                return self._send('coc-app-service-list').then(function (d) { return d.services; });
            },
            respond: function (callId, result) {
                self._sendFire('coc-app-service-respond', { callId: callId, result: result });
            }
        };

        // --- Extensions namespace (Tier 7) ---
        this.extensions = {
            getFor: function (point) {
                return self._send('coc-app-getExtensions', { point: point }).then(function (d) { return d.extensions; });
            },
            trigger: function (appId, data) {
                return self._send('coc-app-triggerExtension', { appId: appId, data: data });
            }
        };

        // --- Keyboard Shortcuts namespace (Tier 7) ---
        this.shortcuts = {
            register: function (keys, action) {
                return self._send('coc-app-registerShortcut', { keys: keys, action: action });
            }
        };

        // --- Widget namespace (Tier 7) ---
        this.widget = {
            update: function (html) {
                return self._send('coc-app-widget-update', { html: html });
            }
        };

        // --- Backup namespace ---
        this.backup = {
            getSettings: function () {
                return self._send('coc-app-sheet-backup-get-settings')
                    .then(function (d) { return d.settings || {}; });
            },
            saveSettings: function (settings) {
                return self._send('coc-app-sheet-backup-save-settings', { settings: settings });
            },
            backupNow: function () {
                return self._send('coc-app-sheet-backup-now')
                    .then(function (d) { return d.success; });
            }
        };

        // --- Sync namespace ---
        this.sync = {
            sendToKeeper: function (sheetData) {
                self._sendFire('coc-app-sheet-sync', { sheetData: sheetData });
            },
            subscribe: function (channel) {
                return self._send('coc-app-sync-subscribe', { channel: channel || 'default' })
                    .then(function (d) { return !!(d && d.success); });
            },
            unsubscribe: function (channel) {
                return self._send('coc-app-sync-unsubscribe', { channel: channel || 'default' })
                    .then(function (d) { return !!(d && d.success); });
            },
            publish: function (channel, payload, options) {
                var o = options || {};
                return self._send('coc-app-sync-publish', {
                    channel: channel || 'default',
                    recipient: o.recipient || '',
                    recipients: Array.isArray(o.recipients) ? o.recipients : undefined,
                    reliable: o.reliable === true,
                    messageVersion: o.messageVersion == null ? undefined : Math.max(1, Math.floor(Number(o.messageVersion) || 1)),
                    messageId: o.messageId || undefined,
                    coalesceKey: o.coalesceKey || undefined,
                    coalesceMs: Math.max(0, Number(o.coalesceMs) || 0),
                    ttlMs: Math.max(0, Number(o.ttlMs) || 0),
                    fallback: o.fallback === 'room' ? 'room' : undefined,
                    payload: typeof payload === 'undefined' ? null : payload
                }, Math.max(20000, Number(o.timeoutMs) || 0)).then(function (d) { return d; });
            },
            flush: function () {
                return self._send('coc-app-sync-flush').then(function (d) { return d.status || null; });
            },
            getStatus: function () {
                return self._send('coc-app-sync-status').then(function (d) { return d.status || null; });
            }
        };

        this.roomState = {
            get: function () {
                return self._send('coc-app-room-state-get').then(function (d) {
                    return d.data || {};
                });
            },
            set: function (data) {
                return self._send('coc-app-room-state-set', {
                    data: data || {}
                }).then(function () { return true; });
            }
        };

        this.roomSync = {
            subscribe: function (channel) {
                return self._send('coc-app-room-sync-subscribe', {
                    channel: channel
                }).then(function () { return true; });
            },
            unsubscribe: function (channel) {
                return self._send('coc-app-room-sync-unsubscribe', {
                    channel: channel
                }).then(function () { return true; });
            },
            publish: function (channel, message) {
                return self._send('coc-app-room-sync-publish', {
                    channel: channel,
                    message: message || null
                }).then(function (d) { return d.message || null; });
            }
        };

        this.roomAssets = {
            list: function () {
                return self._send('coc-app-room-assets-list').then(function (d) {
                    return d.assets || [];
                });
            },
            upload: function (content, options) {
                var o = options || {};
                var mimeType = o.mimeType || (content && content.type) || 'application/octet-stream';
                var filename = o.filename || (content && content.name) || 'asset';
                var toPayload = null;

                if (content instanceof Blob) {
                    toPayload = _blobToBase64(content).then(function (base64) {
                        return {
                            filename: filename,
                            mimeType: mimeType,
                            contentBase64: base64,
                            assetType: o.assetType || '',
                            label: o.label || '',
                            meta: o.meta || {}
                        };
                    });
                } else if (content instanceof ArrayBuffer) {
                    toPayload = Promise.resolve({
                        filename: filename,
                        mimeType: mimeType,
                        contentBase64: _arrayBufferToBase64(content),
                        assetType: o.assetType || '',
                        label: o.label || '',
                        meta: o.meta || {}
                    });
                } else if (ArrayBuffer.isView(content)) {
                    toPayload = Promise.resolve({
                        filename: filename,
                        mimeType: mimeType,
                        contentBase64: _arrayBufferToBase64(new Uint8Array(content.buffer, content.byteOffset, content.byteLength)),
                        assetType: o.assetType || '',
                        label: o.label || '',
                        meta: o.meta || {}
                    });
                } else if (typeof content === 'string') {
                    toPayload = Promise.resolve({
                        filename: filename,
                        mimeType: mimeType || 'text/plain',
                        text: content,
                        assetType: o.assetType || '',
                        label: o.label || '',
                        meta: o.meta || {}
                    });
                } else {
                    return Promise.reject(new Error('Unsupported room asset payload.'));
                }

                return toPayload.then(function (payload) {
                    return self._send('coc-app-room-assets-upload', payload, Math.max(REQUEST_TIMEOUT, Number(o.timeoutMs) || 0)).then(function (d) {
                        return d.asset || null;
                    });
                });
            },
            delete: function (asset) {
                return self._send('coc-app-room-assets-delete', {
                    asset: asset || null
                }).then(function () { return true; });
            }
        };

        function ensureActiveGame() {
            var gameName = _readCurrentGameName();
            var gameId = _getCurrentGameId();
            if (!gameName || !gameId) {
                return Promise.reject(new Error('NO_ACTIVE_GAME'));
            }
            return Promise.resolve({
                gameName: gameName,
                gameId: gameId,
                appId: _resolveSdkAppId(self)
            });
        }

        function getCachedLoginUsername() {
            var direct = String(_readSharedValue('coc_login_username') || '').trim();
            if (direct) return direct;
            var parentValue = String(_readParentSharedValue('coc_login_username') || '').trim();
            if (parentValue) return parentValue;
            var hostWindow = _getHostWindow();
            try {
                if (hostWindow && hostWindow !== window && hostWindow.loginManager && typeof hostWindow.loginManager.getUsername === 'function') {
                    var hostLogin = String(hostWindow.loginManager.getUsername() || '').trim();
                    if (hostLogin) return hostLogin;
                }
            } catch (e) { /* ignore */ }
            if (self._lastUserInfo && self._lastUserInfo.loginUsername) {
                return String(self._lastUserInfo.loginUsername || '').trim();
            }
            return '';
        }

        function getLoginUsername() {
            var cached = getCachedLoginUsername();
            if (cached) return Promise.resolve(cached);
            return self.user.getInfo().then(function (info) {
                var login = String(info && info.loginUsername || '').trim();
                if (!login) login = String(info && (info.playerName || info.sessionName) || '').trim();
                if (!login) throw new Error('LOGIN_USERNAME_UNAVAILABLE');
                return login;
            });
        }

        function fetchWithTimeout(url, options, timeoutMs) {
            var ms = Math.max(1000, Number(timeoutMs) || 0);
            if (typeof AbortController === 'undefined' || !ms) {
                return fetch(url, options);
            }
            var controller = new AbortController();
            var timer = setTimeout(function () {
                try { controller.abort(); } catch (e) { /* ignore */ }
            }, ms);
            var requestOptions = Object.assign({}, options || {}, { signal: controller.signal });
            return fetch(url, requestOptions).finally(function () {
                clearTimeout(timer);
            });
        }

        function serverListDir(dirPath, showAll, options) {
            var opts = options || {};
            var hostServerFiles = opts.directHttp ? null : _getHostServerFiles();
            if (hostServerFiles && typeof hostServerFiles.listDir === 'function') {
                return hostServerFiles.listDir(String(dirPath || ''), !!showAll);
            }
            return getLoginUsername().then(function (login) {
                var url = _getServerBaseURL() +
                    '?kom=FLS&path=' + encodeURIComponent(String(dirPath || '')) +
                    '&showall=' + (showAll ? '1' : '0') +
                    '&navn=' + encodeURIComponent(login) +
                    '&tid=' + Date.now();
                return fetchWithTimeout(url, { method: 'GET', mode: 'cors', credentials: 'include' }, opts.timeoutMs || 5000).then(function (response) {
                    if (response.status === 401) throw new Error('NOT_LOGGED_IN');
                    if (response.status === 404) throw new Error('DIR_NOT_FOUND');
                    if (!response.ok) return response.text().then(function (text) { throw new Error(text || 'LIST_FAILED'); });
                    return response.json();
                }).catch(function (error) {
                    if (error && error.name === 'AbortError') throw new Error('LIST_TIMEOUT');
                    throw error;
                });
            });
        }

        function serverMkdir(dirPath) {
            var hostServerFiles = _getHostServerFiles();
            if (hostServerFiles && typeof hostServerFiles.mkdir === 'function') {
                return hostServerFiles.mkdir(String(dirPath || ''));
            }
            return getLoginUsername().then(function (login) {
                var url = _getServerBaseURL() +
                    '?kom=FMKDIR&path=' + encodeURIComponent(String(dirPath || '')) +
                    '&navn=' + encodeURIComponent(login) +
                    '&tid=' + Date.now();
                return fetch(url, { method: 'GET', mode: 'cors', credentials: 'include' }).then(function (response) {
                    if (response.status === 401) throw new Error('NOT_LOGGED_IN');
                    if (response.status === 409) throw new Error('ALREADY_EXISTS');
                    if (!response.ok) return response.text().then(function (text) { throw new Error(text || 'MKDIR_FAILED'); });
                    return response.text();
                });
            });
        }

        function serverDeleteFile(filePath) {
            var hostServerFiles = _getHostServerFiles();
            if (hostServerFiles && typeof hostServerFiles.deleteFile === 'function') {
                return hostServerFiles.deleteFile(String(filePath || ''));
            }
            return getLoginUsername().then(function (login) {
                var url = _getServerBaseURL() +
                    '?kom=FRM&path=' + encodeURIComponent(String(filePath || '')) +
                    '&navn=' + encodeURIComponent(login) +
                    '&tid=' + Date.now();
                return fetch(url, { method: 'POST', headers: { 'X-TSim-Request': '1' }, mode: 'cors', credentials: 'include' }).then(function (response) {
                    if (response.status === 401) throw new Error('NOT_LOGGED_IN');
                    if (!response.ok) return response.text().then(function (text) { throw new Error(text || 'DELETE_FAILED'); });
                    return response.text();
                });
            });
        }

        function serverDownloadText(filePath, options) {
            var opts = options || {};
            var hostServerFiles = opts.directHttp ? null : _getHostServerFiles();
            if (hostServerFiles && typeof hostServerFiles.downloadFile === 'function') {
                return hostServerFiles.downloadFile(String(filePath || '')).then(function (result) {
                    return window.atob(String(result && result.content || ''));
                });
            }
            return getLoginUsername().then(function (login) {
                return fetchWithTimeout(_buildServerDownloadUrl(filePath, login), {
                    method: 'GET',
                    mode: 'cors',
                    credentials: 'include'
                }, opts.timeoutMs || 5000).then(function (response) {
                    if (response.status === 401) throw new Error('NOT_LOGGED_IN');
                    if (response.status === 404) throw new Error('FILE_NOT_FOUND');
                    if (!response.ok) return response.text().then(function (text) { throw new Error(text || 'DOWNLOAD_FAILED'); });
                    return response.json();
                }).then(function (result) {
                    return window.atob(String(result && result.content || ''));
                }).catch(function (error) {
                    if (error && error.name === 'AbortError') throw new Error('DOWNLOAD_TIMEOUT');
                    throw error;
                });
            });
        }

        function serverUpload(filename, content, dirPath, options) {
            var payload = _normalizeUploadPayload(filename, content, options && options.mimeType);
            var hostServerFiles = _getHostServerFiles();
            if (hostServerFiles && typeof hostServerFiles.uploadFile === 'function') {
                return _copyUploadPayloadToHostRealm(payload).then(function (hostPayload) {
                    return hostServerFiles.uploadFile(payload.filename, hostPayload, dirPath, {
                        compressed: !!(options && (options.compressed === true || options.compressed === '1' || options.compressed === 'true')),
                        forceHttp: !!(options && options.forceHttp),
                        allowHttpFallback: !(options && options.allowHttpFallback === false),
                        wsTimeoutMs: options && options.wsTimeoutMs ? options.wsTimeoutMs : 15000,
                        onProgress: (options && typeof options.onProgress === 'function') ? options.onProgress : function () {}
                    });
                });
            }
            return getLoginUsername().then(function (login) {
                var formData = new FormData();
                formData.append('file', payload.blob, payload.filename);
                if (String(dirPath || '').trim()) {
                    formData.append('path', String(dirPath || '').trim());
                }
                if (options && (options.compressed === true || options.compressed === '1' || options.compressed === 'true')) {
                    formData.append('compressed', '1');
                }
                var uploadUrl = _getBaseOrigin() + '/api/fupload?navn=' + encodeURIComponent(login);
                var onProgress = options && typeof options.onProgress === 'function' ? options.onProgress : null;
                if (typeof XMLHttpRequest !== 'undefined') {
                    return new Promise(function (resolve, reject) {
                        var xhr = new XMLHttpRequest();
                        xhr.open('POST', uploadUrl, true);
                        xhr.withCredentials = true;
                        xhr.timeout = Math.max(10000, Number(options && options.timeoutMs) || 120000);
                        xhr.upload.onprogress = function (event) {
                            if (!onProgress) return;
                            try {
                                onProgress({
                                    loaded: Math.max(0, Number(event.loaded) || 0),
                                    total: event.lengthComputable ? Math.max(0, Number(event.total) || 0) : ((payload.blob && payload.blob.size) || 0),
                                    filename: payload.filename,
                                    state: 'uploading'
                                });
                            } catch (e) { /* ignore */ }
                        };
                        xhr.onerror = function () {
                            reject(new Error('UPLOAD_FAILED_NETWORK'));
                        };
                        xhr.onabort = function () {
                            reject(new Error('UPLOAD_ABORTED'));
                        };
                        xhr.ontimeout = function () {
                            reject(new Error('UPLOAD_TIMEOUT'));
                        };
                        xhr.onload = function () {
                            if (xhr.status >= 200 && xhr.status < 300) {
                                if (onProgress) {
                                    try {
                                        onProgress({
                                            loaded: (payload.blob && payload.blob.size) || 0,
                                            total: (payload.blob && payload.blob.size) || 0,
                                            filename: payload.filename,
                                            state: 'done'
                                        });
                                    } catch (e) { /* ignore */ }
                                }
                                resolve(xhr.responseText || 'OK');
                                return;
                            }
                            reject(_createUploadHttpError(xhr.status, xhr.responseText || ''));
                        };
                        xhr.send(formData);
                    });
                }
                return fetch(uploadUrl, {
                    method: 'POST',
                    headers: { 'X-TSim-Request': '1' },
                    mode: 'cors',
                    credentials: 'include',
                    body: formData
                }).then(function (response) {
                    if (!response.ok) return response.text().then(function (text) { throw _createUploadHttpError(response.status, text); });
                    return response.text();
                });
            });
        }

        function ensureServerDirRecursive(dirPath) {
            var normalized = String(dirPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            if (!normalized) return Promise.resolve(true);
            var parts = normalized.split('/').filter(Boolean);
            var current = '';
            var promise = Promise.resolve(true);
            parts.forEach(function (part) {
                current = current ? (current + '/' + part) : part;
                promise = promise.then(function () {
                    return serverMkdir(current).catch(function (error) {
                        var message = String(error && error.message || '').toUpperCase();
                        if (message.indexOf('ALREADY_EXISTS') !== -1) return true;
                        return true;
                    });
                });
            });
            return promise;
        }

        function getGameStateFilename() {
            return ensureActiveGame().then(function (ctx) {
                return 'appstate__game_' + ctx.gameId + '.json';
            });
        }

        function getGameSyncChannelDir(channel) {
            return ensureActiveGame().then(function (ctx) {
                return 'apps/' + ctx.appId + '/game-sync__game_' + ctx.gameId + '/' + _sanitizeScopedSegment(channel, 'main');
            });
        }

        function getGameAssetsDir() {
            return ensureActiveGame().then(function (ctx) {
                return 'apps/' + ctx.appId + '/game-assets__game_' + ctx.gameId;
            });
        }

        function getGameAssetMetaFilename(assetId) {
            return _sanitizeScopedSegment(assetId, 'asset') + '.meta.json';
        }

        function getClientInstanceId() {
            return _sanitizeScopedSegment(self._bootstrap.instanceId || ('client_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)), 'client');
        }

        function buildGameAssetUrl(backendPath) {
            var login = getCachedLoginUsername() || 'unknown';
            return _buildServerDownloadUrl(backendPath, login, { raw: true, view: true });
        }

        function emitGameSyncMessage(channel, message) {
            self._emit('gameSyncMessage', {
                channel: String(channel || ''),
                message: message || null
            });
        }

        function pollGameSyncSubscription(subscription) {
            if (!subscription || subscription.polling) return Promise.resolve(true);
            subscription.polling = true;
            return serverListDir(subscription.dirPath, false, { directHttp: true, timeoutMs: 4000 }).catch(function () {
                return [];
            }).then(function (entries) {
                var files = Array.isArray(entries) ? entries : [];
                var tasks = Promise.resolve();
                files.forEach(function (entry) {
                    var name = String(entry && entry.name || '');
                    if (entry && entry.isDir) return;
                    if (!/\.json$/i.test(name)) return;
                    tasks = tasks.then(function () {
                        return serverDownloadText(subscription.dirPath + '/' + name, { directHttp: true, timeoutMs: 4000 }).then(function (text) {
                            var parsed = JSON.parse(String(text || '{}'));
                            var messages = Array.isArray(parsed && parsed.messages) ? parsed.messages.slice() : [];
                            messages.sort(function (a, b) {
                                return Number(a && a.seq || 0) - Number(b && b.seq || 0);
                            });
                            var senderKey = String(parsed && parsed.senderId || name.replace(/\.json$/i, ''));
                            var lastSeen = Number(subscription.lastSeqBySender[senderKey] || 0);
                            for (var i = 0; i < messages.length; i += 1) {
                                var message = messages[i];
                                var seq = Number(message && message.seq || 0);
                                if (!(seq > lastSeen)) continue;
                                lastSeen = seq;
                                subscription.lastSeqBySender[senderKey] = seq;
                                if (String(message && message.senderInstanceId || '') === subscription.instanceId) continue;
                                emitGameSyncMessage(subscription.channel, message);
                            }
                        }).catch(function () { return true; });
                    });
                });
                return tasks;
            }).finally(function () {
                subscription.polling = false;
            });
        }

        function ensureGameSyncSubscription(channel, options) {
            var opts = options || {};
            var key = _sanitizeScopedSegment(channel, 'main');
            if (self._gameSyncSubscriptions[key]) return Promise.resolve(self._gameSyncSubscriptions[key]);
            return getGameSyncChannelDir(key).then(function (dirPath) {
                var subscription = {
                    key: key,
                    channel: key,
                    dirPath: dirPath,
                    instanceId: getClientInstanceId(),
                    lastSeqBySender: {},
                    timer: null,
                    polling: false
                };
                self._gameSyncSubscriptions[key] = subscription;
                return ensureServerDirRecursive(dirPath).then(function () {
                    var pollIntervalMs = Number(opts.pollIntervalMs);
                    if (pollIntervalMs > 0) {
                        subscription.timer = setInterval(function () {
                            pollGameSyncSubscription(subscription).catch(function () { });
                        }, Math.max(5000, pollIntervalMs));
                    }
                    return pollGameSyncSubscription(subscription).then(function () {
                        return subscription;
                    });
                });
            });
        }

        this.gameState = {
            get: function () {
                return ensureActiveGame().then(function (ctx) {
                    return getGameStateFilename().then(function (filename) {
                        return serverDownloadText('apps/' + ctx.appId + '/' + filename, { directHttp: true, timeoutMs: 4000 })
                            .then(function (text) {
                                try {
                                    return JSON.parse(String(text || '{}'));
                                } catch (e) {
                                    return {};
                                }
                            })
                            .catch(function () { return {}; });
                    });
                });
            },
            set: function (data) {
                return ensureActiveGame().then(function (ctx) {
                    return getGameStateFilename().then(function (filename) {
                        return ensureServerDirRecursive('apps/' + ctx.appId).then(function () {
                            return serverUpload(filename, JSON.stringify(data || {}, null, 2), 'apps/' + ctx.appId, {
                                mimeType: 'application/json',
                                directHttp: true
                            });
                        }).then(function () { return true; });
                    });
                });
            }
        };

        this.gameSync = {
            subscribe: function (channel, options) {
                return ensureGameSyncSubscription(channel || 'main', options || {}).then(function () { return true; });
            },
            unsubscribe: function (channel) {
                var key = _sanitizeScopedSegment(channel || 'main', 'main');
                var subscription = self._gameSyncSubscriptions[key];
                if (!subscription) return Promise.resolve(true);
                if (subscription.timer) clearInterval(subscription.timer);
                delete self._gameSyncSubscriptions[key];
                return Promise.resolve(true);
            },
            poll: function (channel) {
                return ensureGameSyncSubscription(channel || 'main', { pollIntervalMs: 0 }).then(function (subscription) {
                    return pollGameSyncSubscription(subscription).then(function () { return true; });
                });
            },
            publish: function (channel, payload) {
                return ensureActiveGame().then(function (ctx) {
                    return ensureGameSyncSubscription(channel || 'main', { pollIntervalMs: 0 }).then(function (subscription) {
                        var senderId = subscription.instanceId;
                        var senderFilename = senderId + '.json';
                        var senderPath = subscription.dirPath + '/' + senderFilename;
                        return getLoginUsername().then(function (login) {
                            return serverDownloadText(senderPath).then(function (text) {
                                try { return JSON.parse(String(text || '{}')); } catch (e) { return {}; }
                            }).catch(function () { return {}; }).then(function (senderState) {
                                var messages = Array.isArray(senderState && senderState.messages) ? senderState.messages.slice() : [];
                                var lastSeq = 0;
                                for (var i = 0; i < messages.length; i += 1) {
                                    lastSeq = Math.max(lastSeq, Number(messages[i] && messages[i].seq || 0));
                                }
                                var message = {
                                    id: 'gsm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10),
                                    seq: lastSeq + 1,
                                    sentAt: Date.now(),
                                    gameId: ctx.gameId,
                                    gameName: ctx.gameName,
                                    channel: subscription.channel,
                                    appId: ctx.appId,
                                    senderId: senderId,
                                    senderInstanceId: senderId,
                                    actorLogin: login,
                                    payload: payload || null
                                };
                                messages.push(message);
                                if (messages.length > 64) {
                                    messages = messages.slice(messages.length - 64);
                                }
                                senderState.version = 1;
                                senderState.appId = ctx.appId;
                                senderState.gameId = ctx.gameId;
                                senderState.gameName = ctx.gameName;
                                senderState.channel = subscription.channel;
                                senderState.senderId = senderId;
                                senderState.senderInstanceId = senderId;
                                senderState.updatedAt = Date.now();
                                senderState.messages = messages;
                                return serverUpload(senderFilename, JSON.stringify(senderState), subscription.dirPath, {
                                    mimeType: 'application/json',
                                    directHttp: true
                                }).then(function () {
                                    subscription.lastSeqBySender[senderId] = Number(message.seq || 0);
                                    return message;
                                });
                            });
                        });
                    });
                });
            }
        };

        this.gameAssets = {
            list: function () {
                return ensureActiveGame().then(function (ctx) {
                    return getGameAssetsDir().then(function (dirPath) {
                        return serverListDir(dirPath, false, { directHttp: true, timeoutMs: 4000 }).catch(function () { return []; }).then(function (entries) {
                            var metaEntries = (Array.isArray(entries) ? entries : []).filter(function (entry) {
                                var name = String(entry && entry.name || '');
                                return !(entry && entry.isDir) && /\.meta\.json$/i.test(name);
                            });
                            var chain = Promise.resolve([]);
                            metaEntries.forEach(function (entry) {
                                chain = chain.then(function (assets) {
                                    return serverDownloadText(dirPath + '/' + String(entry.name || ''), { directHttp: true, timeoutMs: 4000 }).then(function (text) {
                                        var parsed = JSON.parse(String(text || '{}'));
                                        parsed.gameId = parsed.gameId || ctx.gameId;
                                        parsed.gameName = parsed.gameName || ctx.gameName;
                                        if (parsed.backendPath && !parsed.url) parsed.url = buildGameAssetUrl(parsed.backendPath);
                                        assets.push(parsed);
                                        return assets;
                                    }).catch(function () { return assets; });
                                });
                            });
                            return chain.then(function (assets) {
                                assets.sort(function (a, b) {
                                    return Number(b && b.uploadedAt || 0) - Number(a && a.uploadedAt || 0);
                                });
                                return assets;
                            });
                        });
                    });
                });
            },
            upload: function (content, options) {
                var o = options || {};
                var mimeType = o.mimeType || (content && content.type) || 'application/octet-stream';
                var filename = o.filename || (content && content.name) || 'asset';
                return ensureActiveGame().then(function (ctx) {
                    return getGameAssetsDir().then(function (dirPath) {
                        return ensureServerDirRecursive(dirPath).then(function () {
                            var ext = _guessExtensionFromFilename(filename) || _guessExtensionFromMimeType(mimeType) || '';
                            var assetId = 'asset_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
                            var storedFilename = assetId + ext;
                            return getLoginUsername().then(function (login) {
                                if (typeof o.onStage === 'function') {
                                    try { o.onStage('upload-binary'); } catch (e0) { /* ignore */ }
                                }
                                return serverUpload(storedFilename, content, dirPath, {
                                    mimeType: mimeType,
                                    onProgress: typeof o.onProgress === 'function' ? o.onProgress : null
                                }).then(function () {
                                    var backendPath = dirPath + '/' + storedFilename;
                                    var meta = {
                                        id: assetId,
                                        name: filename,
                                        label: String(o.label || filename).trim() || filename,
                                        assetType: String(o.assetType || '').trim() || (mimeType.indexOf('video/') === 0 ? 'video' : (mimeType.indexOf('image/') === 0 ? 'image' : 'file')),
                                        mimeType: mimeType,
                                        size: Number(content && content.size || 0) || 0,
                                        backendPath: backendPath,
                                        url: _buildServerDownloadUrl(backendPath, login, { raw: true, view: true }),
                                        ownerLogin: login,
                                        gameId: ctx.gameId,
                                        gameName: ctx.gameName,
                                        uploadedAt: Date.now(),
                                        meta: o.meta && typeof o.meta === 'object' ? o.meta : {}
                                    };
                                    if (typeof o.onStage === 'function') {
                                        try { o.onStage('write-meta'); } catch (e1) { /* ignore */ }
                                    }
                                    return serverUpload(getGameAssetMetaFilename(assetId), JSON.stringify(meta, null, 2), dirPath, {
                                        mimeType: 'application/json',
                                        directHttp: true
                                    }).then(function () { return meta; });
                                });
                            });
                        });
                    });
                });
            },
            delete: function (asset) {
                return getGameAssetsDir().then(function (dirPath) {
                    var assetInfo = asset || {};
                    var assetId = _sanitizeScopedSegment(assetInfo.id, 'asset');
                    var backendPath = String(assetInfo.backendPath || '').trim();
                    var chain = Promise.resolve(true);
                    if (backendPath) {
                        chain = chain.then(function () {
                            return serverDeleteFile(backendPath).catch(function () { return true; });
                        });
                    }
                    return chain.then(function () {
                        return serverDeleteFile(dirPath + '/' + getGameAssetMetaFilename(assetId)).catch(function () { return true; });
                    }).then(function () { return true; });
                });
            }
        };

        // --- File Dialog namespace ---
        // Host-rendered file dialogs (escape iframe, draggable anywhere)
        this.fileDialog = {
            /** Combined save: show selector + file browser + save. Returns {saved,dest,path,filename,compress} or null */
            save: function (content, defaultFilename, options) {
                var o = options || {};
                return self._send('coc-app-file-save', {
                    content: content,
                    defaultFilename: defaultFilename || 'file.json',
                    canCompress: !!o.canCompress,
                    extraFields: o.extraFields || '',
                    recentApp: o.recentApp || '',
                    title: o.title || '',
                    message: o.message || '',
                    rawText: !!o.rawText,
                    noCompress: !!o.noCompress,
                    mimeType: o.mimeType || '',
                    allowFile: o.allowFile,
                    allowHome: o.allowHome,
                    allowServer: o.allowServer,
                    allowDownload: o.allowDownload
                }, 300000);
            },
            /** Combined open: show selector + file browser/picker + read. Returns {loaded,content,filename,source} or null */
            open: function (options) {
                var o = options || {};
                return self._send('coc-app-file-open', {
                    recentApp: o.recentApp || '',
                    title: o.title || '',
                    message: o.message || '',
                    accept: o.accept || '',
                    binary: !!o.binary,
                    rawBinary: !!o.rawBinary,
                    multiple: !!o.multiple,
                    referenceOnly: !!o.referenceOnly,
                    loadContent: o.loadContent,
                    allowReferenceFallback: !!o.allowReferenceFallback,
                    maxTextBytes: Number(o.maxTextBytes) || 0,
                    maxBinaryBytes: Number(o.maxBinaryBytes) || 0,
                    allowFile: o.allowFile,
                    allowHome: o.allowHome,
                    allowServer: o.allowServer
                }, 300000);
            },
            openReference: function (options) {
                var o = Object.assign({}, options || {}, {
                    referenceOnly: true,
                    loadContent: false
                });
                return this.open(o);
            },
            /** Combined directory picker: local folder, Home, or Server. */
            pickDirectory: function (options) {
                var o = options || {};
                return self._send('coc-app-pick-storage-directory', {
                    backend: o.backend || '',
                    recentApp: o.recentApp || '',
                    title: o.title || '',
                    message: o.message || '',
                    accept: o.accept || '',
                    directory: o.directory !== false,
                    multiple: o.multiple !== false,
                    pickLocalFiles: !!o.pickLocalFiles,
                    allowHome: o.allowHome,
                    allowServer: o.allowServer,
                    kindLabel: o.kindLabel || ''
                }, 300000);
            },
            /** VFS save browser only. Returns {saved,path} or null */
            saveToVfs: function (content, defaultFilename, options) {
                var o = options || {};
                return self._send('coc-app-vfs-save-dialog', {
                    content: content,
                    defaultFilename: defaultFilename || 'file.json',
                    recentApp: o.recentApp || '',
                    mimeType: o.mimeType || 'application/json'
                }, 300000);
            },
            /** VFS open browser only. Returns {loaded,content,filename,path} or null */
            openFromVfs: function (options) {
                var o = options || {};
                return self._send('coc-app-vfs-open-dialog', {
                    recentApp: o.recentApp || ''
                }, 300000);
            },
            /** Server save browser only. Returns {saved,path} or null */
            saveToServer: function (content, defaultFilename, options) {
                var o = options || {};
                return self._send('coc-app-server-save-dialog', {
                    content: content,
                    defaultFilename: defaultFilename || 'file.json',
                    recentApp: o.recentApp || ''
                }, 300000);
            },
            /** Server open browser only. Returns {loaded,content,filename,path} or null */
            openFromServer: function (options) {
                var o = options || {};
                return self._send('coc-app-server-open-dialog', {
                    recentApp: o.recentApp || ''
                }, 300000);
            }
        };

        this.security = {
            requestPermission: function (capability) {
                return self._send('coc-app-requestPermission', {
                    capability: capability
                }).then(function (d) {
                    return {
                        capability: d.capability,
                        granted: !!d.granted,
                        persistent: !!d.persistent,
                        decisionCode: d.decisionCode || '',
                        deniedReason: d.deniedReason || '',
                        deniedByPolicy: !!d.deniedByPolicy,
                        deniedByRoomPolicy: !!d.deniedByRoomPolicy,
                        deniedForSession: !!d.deniedForSession
                    };
                });
            }
        };

        this.handles = {
            pickFile: function (options) {
                return self._send('coc-app-pickFile', options || {}).then(function (d) { return d.handle || null; });
            },
            pickDirectory: function (options) {
                return self._send('coc-app-pickDirectory', options || {}).then(function (d) { return d.handle || null; });
            },
            list: function (handleId, relativePath) {
                return self._send('coc-app-handle-list', {
                    handleId: handleId,
                    relativePath: relativePath || ''
                }).then(function (d) { return d.entries || []; });
            },
            stat: function (handleId, relativePath) {
                return self._send('coc-app-handle-stat', {
                    handleId: handleId,
                    relativePath: relativePath || ''
                }).then(function (d) { return d.entry || null; });
            },
            read: function (handleId, options) {
                var o = options || {};
                return self._send('coc-app-handle-read', {
                    handleId: handleId,
                    relativePath: o.relativePath || '',
                    offset: Number(o.offset) || 0,
                    length: Number(o.length) || 0,
                    as: o.as || 'text'
                }, o.timeout || 300000).then(function (d) {
                    if (d.contentBase64 || d.base64) {
                        var payload = d.contentBase64 || d.base64 || '';
                        return {
                            data: payload,
                            base64: payload,
                            byteLength: Number(d.byteLength) || 0,
                            arrayBuffer: function () { return Promise.resolve(_base64ToArrayBuffer(payload)); }
                        };
                    }
                    return {
                        data: d.text || d.data,
                        text: d.text || d.data,
                        mimeType: d.mimeType || '',
                        byteLength: Number(d.byteLength) || String(d.text || d.data || '').length
                    };
                });
            },
            write: function (handleId, options) {
                var o = options || {};
                var payload = {
                    handleId: handleId,
                    relativePath: o.relativePath || '',
                    mimeType: o.mimeType || '',
                    encoding: o.encoding || ''
                };
                if (typeof o.content === 'string' && (!o.encoding || o.encoding === 'text')) {
                    payload.text = o.content;
                    payload.encoding = 'text';
                } else if (o.content instanceof ArrayBuffer) {
                    payload.contentBase64 = _arrayBufferToBase64(o.content);
                    payload.encoding = o.encoding || 'base64';
                } else if (ArrayBuffer.isView(o.content)) {
                    payload.contentBase64 = _arrayBufferToBase64(new Uint8Array(o.content.buffer, o.content.byteOffset, o.content.byteLength));
                    payload.encoding = o.encoding || 'base64';
                } else {
                    payload.content = o.content;
                }
                return self._send('coc-app-handle-write', payload, o.timeout || 300000).then(function (d) {
                    return d.entry || (d.path ? { path: d.path } : null);
                });
            },
            closeHandle: function (handleId) {
                return self._send('coc-app-handle-close', {
                    handleId: handleId
                }).then(function () { return true; });
            }
        };

        this.network = {
            request: function (options) {
                var o = options || {};
                return self._send('coc-app-network-request', {
                    url: o.url,
                    method: o.method || 'GET',
                    headers: o.headers || {},
                    body: o.body,
                    responseType: o.responseType || 'json'
                }, o.timeout || 60000).then(function (d) {
                    return {
                        status: d.status,
                        ok: !!d.ok,
                        headers: d.headers || {},
                        body: typeof d.json !== 'undefined' ? d.json : (typeof d.text !== 'undefined' ? d.text : null),
                        json: d.json,
                        text: d.text,
                        base64: d.contentBase64 || d.base64 || '',
                    responseType: typeof d.json !== 'undefined' ? 'json' : (typeof d.text !== 'undefined' ? 'text' : 'binary')
                };
            });
        }
        };

        this.graphics = {
            getCapabilities: function (forceRefresh) {
                return self._send('coc-app-graphics-getCapabilities', {
                    forceRefresh: !!forceRefresh
                }).then(function (d) {
                    var hostCaps = {
                        capability: d.capability || 'graphics.render',
                        declared: !!d.declared,
                        allowed: !!d.allowed,
                        deniedByPolicy: !!d.deniedByPolicy,
                        deniedByRoomPolicy: !!d.deniedByRoomPolicy,
                        deniedForSession: !!d.deniedForSession,
                        persistent: !!d.persistent,
                        secureContext: !!d.secureContext,
                        availableBackends: Array.isArray(d.availableBackends) ? d.availableBackends : [],
                        preferredBackend: d.preferredBackend || null,
                        reason: d.reason || '',
                        moduleVersion: d.moduleVersion || '',
                        moduleUrl: d.moduleUrl || '',
                        effectModuleUrl: d.effectModuleUrl || '',
                        backends: {
                            webgpu: d.backends && d.backends.webgpu ? d.backends.webgpu : { supported: false, reason: 'Unavailable.' },
                            webgl2: d.backends && d.backends.webgl2 ? d.backends.webgl2 : { supported: false, reason: 'Unavailable.' },
                            canvas2d: d.backends && d.backends.canvas2d ? d.backends.canvas2d : { supported: false, reason: 'Unavailable.' }
                        }
                    };
                    if (!hostCaps.allowed || !hostCaps.moduleUrl) {
                        return hostCaps;
                    }
                    return self._ensureGraphicsLayer(hostCaps.moduleUrl, hostCaps.effectModuleUrl).then(function (layer) {
                        if (!layer || typeof layer.getGraphicsCapabilities !== 'function') {
                            return hostCaps;
                        }
                        return layer.getGraphicsCapabilities({
                            forceRefresh: !!forceRefresh
                        }).then(function (localCaps) {
                            return _mergeGraphicsCapabilities(hostCaps, localCaps);
                        }).catch(function () {
                            return hostCaps;
                        });
                    });
                });
            },
            createRenderer: function (options) {
                var opts = options || {};
                return this.getCapabilities(!!opts.forceRefresh).then(function (caps) {
                    if (!caps.declared) {
                        throw new Error(caps.reason || 'graphics.render is not declared by this app.');
                    }
                    if (!caps.allowed) {
                        throw new Error(caps.reason || 'graphics.render is blocked.');
                    }
                    if (!Array.isArray(caps.availableBackends) || !caps.availableBackends.length) {
                        throw new Error(caps.reason || 'No supported graphics backends are available in this context.');
                    }
                    return self._ensureGraphicsLayer(caps.moduleUrl, caps.effectModuleUrl).then(function (layer) {
                        if (!layer || typeof layer.createRenderer !== 'function') {
                            throw new Error('Graphics renderer module is unavailable.');
                        }
                        return layer.createRenderer(opts);
                    });
                });
            },
            getEffectCapabilities: function (forceRefresh) {
                return this.getCapabilities(!!forceRefresh).then(function (caps) {
                    if (!caps.allowed || !caps.moduleUrl) {
                        return _mergeGraphicsEffectCapabilities(caps, {
                            supported: false,
                            reason: caps.reason || 'graphics.render is blocked.'
                        });
                    }
                    return self._ensureGraphicsLayer(caps.moduleUrl, caps.effectModuleUrl).then(function (layer) {
                        if (!layer || typeof layer.getGraphicsEffectCapabilities !== 'function') {
                            return _mergeGraphicsEffectCapabilities(caps, {
                                supported: false,
                                reason: 'Graphics effects layer is unavailable.'
                            });
                        }
                        return layer.getGraphicsEffectCapabilities({
                            forceRefresh: !!forceRefresh
                        }).then(function (localCaps) {
                            return _mergeGraphicsEffectCapabilities(caps, localCaps);
                        }).catch(function (error) {
                            return _mergeGraphicsEffectCapabilities(caps, {
                                supported: false,
                                reason: error && error.message ? error.message : 'Graphics effect capability query failed.'
                            });
                        });
                    });
                });
            },
            createEffectRenderer: function (options) {
                var opts = options || {};
                return this.getCapabilities(!!opts.forceRefresh).then(function (caps) {
                    if (!caps.declared) {
                        throw new Error(caps.reason || 'graphics.render is not declared by this app.');
                    }
                    if (!caps.allowed) {
                        throw new Error(caps.reason || 'graphics.render is blocked.');
                    }
                    return self._ensureGraphicsLayer(caps.moduleUrl, caps.effectModuleUrl).then(function (layer) {
                        if (!layer || typeof layer.createEffectRenderer !== 'function') {
                            throw new Error('Graphics effect renderer module is unavailable.');
                        }
                        if (self._isIsolated) {
                            window.__vellumGraphicsResourceLoader = self._getGraphicsResourceLoader();
                        }
                        return layer.createEffectRenderer(opts);
                    });
                });
            }
        };

        // --- Dialogs (host-rendered) ---
        this.prompt = function (title, message, defaultValue, options) {
            var opts = options || {};
            return self._send('coc-app-prompt', {
                title: title || 'Input',
                message: message || '',
                defaultValue: defaultValue == null ? '' : String(defaultValue),
                placeholder: opts.placeholder || '',
                confirmText: opts.confirmText || 'OK',
                cancelText: opts.cancelText || 'Cancel',
                dialogType: opts.type || 'info'
            }, 60000).then(function (d) { return d.value; });
        };
        this.confirm = function (title, message, options) {
            var opts = options || {};
            return self._send('coc-app-confirm', {
                title: title || 'Confirm',
                message: message || '',
                confirmText: opts.confirmText || 'OK',
                cancelText: opts.cancelText || 'Cancel',
                confirmDanger: opts.confirmDanger === true,
                dialogType: opts.type || 'warning'
            }, 60000).then(function (d) { return d.confirmed === true; });
        };
    }

    // --- Core methods ---

    CocAppSDK.prototype._ensureTransportReady = function () {
        if (!this._isIsolated) return Promise.resolve(true);
        return this._transportReady;
    };

    CocAppSDK.prototype._send = function (type, payload, timeout) {
        var self = this;
        var hostWindow = this._hostWindow || _getMessageHostWindow();
        if (!hostWindow) {
            return Promise.reject(new Error('Not running inside CoC OS host'));
        }
        this._hostWindow = hostWindow;
        var id = '__sdk_' + (++this._requestId);
        var msg = Object.assign({ type: type, requestId: id }, payload || {});

        return this._ensureTransportReady().then(function () {
            return new Promise(function (resolve, reject) {
                var timer = setTimeout(function () {
                    delete self._pending[id];
                    reject(new Error('Request timeout: ' + type));
            }, timeout || (type === 'coc-app-dice-roll' ? 180000 : REQUEST_TIMEOUT));

                self._pending[id] = { resolve: resolve, reject: reject, timer: timer };
                if (self._isIsolated && self._port) {
                    self._port.postMessage(msg);
                } else {
                    self._hostWindow.postMessage(msg, self._parentOrigin);
                }
            });
        });
    };

    CocAppSDK.prototype._sendFire = function (type, payload) {
        var hostWindow = this._hostWindow || _getMessageHostWindow();
        if (!hostWindow) return;
        this._hostWindow = hostWindow;
        var msg = Object.assign({ type: type }, payload || {});
        if (this._isIsolated && this._port) {
            this._port.postMessage(msg);
            return;
        }
        hostWindow.postMessage(msg, this._parentOrigin);
    };

    CocAppSDK.prototype._ensureGraphicsLayer = function (moduleUrl, effectModuleUrl) {
        var self = this;
        if (window.vellumGraphics &&
            typeof window.vellumGraphics.createRenderer === 'function' &&
            (!effectModuleUrl || typeof window.vellumGraphics.createEffectRenderer === 'function')) {
            return Promise.resolve(window.vellumGraphics);
        }
        if (this._graphicsLayerPromise) return this._graphicsLayerPromise;
        this._graphicsLayerPromise = _loadExternalScript(moduleUrl).then(function () {
            if (effectModuleUrl) {
                return _loadExternalScript(effectModuleUrl);
            }
            return true;
        }).then(function () {
            if (!window.vellumGraphics || typeof window.vellumGraphics.createRenderer !== 'function') {
                throw new Error('Graphics layer did not initialize.');
            }
            if (effectModuleUrl && typeof window.vellumGraphics.createEffectRenderer !== 'function') {
                throw new Error('Graphics effects layer did not initialize.');
            }
            return window.vellumGraphics;
        }).catch(function (error) {
            self._graphicsLayerPromise = null;
            throw error;
        });
        return this._graphicsLayerPromise;
    };

    CocAppSDK.prototype._getGraphicsResourceLoader = function () {
        var self = this;
        if (this._graphicsResourceLoader) return this._graphicsResourceLoader;
        this._graphicsResourceLoader = {
            loadText: function (url) {
                return self._send('coc-app-graphics-resource-read', {
                    url: String(url || ''),
                    responseType: 'text'
                }).then(function (d) {
                    return String((d && d.text) || '');
                });
            },
            loadJson: function (url) {
                return self._send('coc-app-graphics-resource-read', {
                    url: String(url || ''),
                    responseType: 'json'
                }).then(function (d) {
                    if (d && d.json && typeof d.json === 'object') return d.json;
                    return JSON.parse(String((d && d.text) || 'null'));
                });
            },
            loadImage: function (url) {
                return self._send('coc-app-graphics-resource-read', {
                    url: String(url || ''),
                    responseType: 'binary'
                }).then(function (d) {
                    var mimeType = String((d && d.mimeType) || 'application/octet-stream');
                    var buffer = _base64ToArrayBuffer(String((d && d.base64) || ''));
                    var blob = new Blob([buffer], { type: mimeType });
                    var objectUrl = window.URL.createObjectURL(blob);
                    return new Promise(function (resolve, reject) {
                        var image = new Image();
                        image.onload = function () {
                            try { window.URL.revokeObjectURL(objectUrl); } catch (e) { /* ignore */ }
                            resolve(image);
                        };
                        image.onerror = function () {
                            try { window.URL.revokeObjectURL(objectUrl); } catch (e) { /* ignore */ }
                            reject(new Error('Failed to decode app graphics resource: ' + url));
                        };
                        image.src = objectUrl;
                    });
                });
            }
        };
        return this._graphicsResourceLoader;
    };

    CocAppSDK.prototype._emit = function (event) {
        var args = Array.prototype.slice.call(arguments, 1);
        var handlers = this._listeners[event] || [];
        for (var i = 0; i < handlers.length; i++) {
            try { handlers[i].apply(null, args); } catch (e) { /* ignore */ }
        }
    };

    // --- Public event API ---

    CocAppSDK.prototype.on = function (event, callback) {
        if (!this._listeners[event]) this._listeners[event] = [];
        this._listeners[event].push(callback);
        return this;
    };

    CocAppSDK.prototype.off = function (event, callback) {
        if (!this._listeners[event]) return this;
        this._listeners[event] = this._listeners[event].filter(function (cb) { return cb !== callback; });
        return this;
    };

    // --- Convenience top-level methods ---

    CocAppSDK.prototype.setTitle = function (title) {
        return this.window.setTitle(title);
    };

    CocAppSDK.prototype.toast = function (message) {
        this._sendFire('coc-app-toast', { message: message });
    };

    CocAppSDK.prototype.notify = function (message, options) {
        return this._send('coc-app-showNotification', Object.assign({ message: message }, options || {}));
    };

    CocAppSDK.prototype.getTheme = function () {
        return this._send('coc-app-getTheme').then(function (d) { return d.theme; });
    };

    CocAppSDK.prototype.setBadge = function (count) {
        this.window.setBadge(count);
    };

    CocAppSDK.prototype.getWindowAppearance = function () {
        return this._send('coc-app-getAppearance').then(function (d) { return d.appearance; });
    };

    // Expose
    root.CocAppSDK = CocAppSDK;

})(typeof window !== 'undefined' ? window : this);


