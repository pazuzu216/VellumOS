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

    function CocAppSDK() {
        var self = this;
        this._requestId = 0;
        this._pending = {};     // requestId -> { resolve, reject, timer }
        this._listeners = {};   // eventType -> [callback, ...]
        this._beforeCloseHandler = null;

        // Listen for host messages
        window.addEventListener('message', function (e) {
            var data = e.data;
            if (!data || typeof data !== 'object') return;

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
                    window.parent.postMessage({ type: 'coc-app-cancelClose' }, '*');
                }
            }

            // Handle theme changes
            if (data.type === 'coc-host-theme') {
                self._emit('theme', data.theme);
            }

            if (data.type === 'coc-host-startup-status') {
                self._emit('startupStatus', data.status || null);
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
        });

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
            read: function () {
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

    CocAppSDK.prototype._send = function (type, payload, timeout) {
        var self = this;
        if (window.parent === window) {
            return Promise.reject(new Error('Not running inside CoC OS host'));
        }
        var id = '__sdk_' + (++this._requestId);
        var msg = Object.assign({ type: type, requestId: id }, payload || {});

        return new Promise(function (resolve, reject) {
            var timer = setTimeout(function () {
                delete self._pending[id];
                reject(new Error('Request timeout: ' + type));
            }, timeout || (type === 'coc-app-dice-roll' ? 180000 : REQUEST_TIMEOUT));

            self._pending[id] = { resolve: resolve, reject: reject, timer: timer };
            window.parent.postMessage(msg, '*');
        });
    };

    CocAppSDK.prototype._sendFire = function (type, payload) {
        if (window.parent === window) return;
        var msg = Object.assign({ type: type }, payload || {});
        window.parent.postMessage(msg, '*');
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
