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

    function _getParentOrigin() {
        try {
            if (document.referrer) {
                return new URL(document.referrer).origin;
            }
        } catch (e) { /* ignore */ }
        return window.location.origin;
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
        this._parentOrigin = _getParentOrigin();
        this._port = null;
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
            window.parent.postMessage({
                type: 'coc-app-bootstrap',
                instanceId: this._bootstrap.instanceId,
                token: this._bootstrap.launchToken
            }, this._parentOrigin);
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

        // --- Prompt (host-rendered) ---
        this.prompt = function (title, message, defaultValue) {
            return self._send('coc-app-prompt', {
                title: title || 'Input',
                message: message || '',
                defaultValue: defaultValue || ''
            }, 60000).then(function (d) { return d.value; });
        };
    }

    // --- Core methods ---

    CocAppSDK.prototype._ensureTransportReady = function () {
        if (!this._isIsolated) return Promise.resolve(true);
        return this._transportReady;
    };

    CocAppSDK.prototype._send = function (type, payload, timeout) {
        var self = this;
        if (window.parent === window) {
            return Promise.reject(new Error('Not running inside CoC OS host'));
        }
        var id = '__sdk_' + (++this._requestId);
        var msg = Object.assign({ type: type, requestId: id }, payload || {});

        return this._ensureTransportReady().then(function () {
            return new Promise(function (resolve, reject) {
                var timer = setTimeout(function () {
                    delete self._pending[id];
                    reject(new Error('Request timeout: ' + type));
                }, timeout || REQUEST_TIMEOUT);

                self._pending[id] = { resolve: resolve, reject: reject, timer: timer };
                if (self._isIsolated && self._port) {
                    self._port.postMessage(msg);
                } else {
                    window.parent.postMessage(msg, self._parentOrigin);
                }
            });
        });
    };

    CocAppSDK.prototype._sendFire = function (type, payload) {
        if (window.parent === window) return;
        var msg = Object.assign({ type: type }, payload || {});
        if (type === 'coc-app-cancelClose') {
            try { window.parent.postMessage(msg, this._parentOrigin); } catch (e) { /* ignore */ }
        }
        if (this._isIsolated && this._port) {
            this._port.postMessage(msg);
            return;
        }
        window.parent.postMessage(msg, this._parentOrigin);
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
