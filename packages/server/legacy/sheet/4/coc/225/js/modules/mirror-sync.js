/**
 * mirror-sync.js — Automatic queued server sync for plain mirrored VFS directories.
 *
 * Debounces local writes and pushes mirrored directories to the server after
 * inactivity. Uses an IDB-backed queue for offline resilience and retries on
 * reconnect. Only mirrors configured for push/bidirectional auto-sync are
 * processed here; pull-only mirrors keep their explicit push flows.
 *
 * MUST load AFTER: virtual-fs.js, secure-vfs.js, dir-mirror.js
 */
(function () {
    'use strict';

    var DEBOUNCE_MS = 5000;
    var INITIAL_RETRY_MS = 10000;
    var MAX_RETRY_MS = 300000;
    var RECONNECT_DELAY_MS = 2000;

    var _debounceTimers = {};
    var _processing = false;
    var _retryTimer = null;
    var _enabled = true;

    function normalizePath(p) {
        if (!p || typeof p !== 'string') return '';
        var n = p.replace(/\\/g, '/').replace(/\/+/g, '/');
        if (n.charAt(0) === '/') n = n.substring(1);
        if (n.length > 0 && n.charAt(n.length - 1) === '/') n = n.substring(0, n.length - 1);
        return n;
    }

    function isOnline() {
        if (typeof window.loginManager !== 'undefined') {
            if (typeof window.loginManager.isLoggedIn === 'function' && !window.loginManager.isLoggedIn()) return false;
        }
        if (typeof window.TSimWebSocket !== 'undefined' && typeof window.TSimWebSocket.isConnected === 'function') {
            return window.TSimWebSocket.isConnected();
        }
        return navigator.onLine;
    }

    function isPushCapableMirror(config) {
        var mode = String((config && config.mode) || '').toLowerCase();
        return mode === 'push' || mode === 'bidirectional' || !!(config && config.autoSync);
    }

    function _debounce(dirPath) {
        var normalized = normalizePath(dirPath);
        if (!normalized) return;
        if (_debounceTimers[normalized]) clearTimeout(_debounceTimers[normalized]);
        _debounceTimers[normalized] = setTimeout(function () {
            delete _debounceTimers[normalized];
            processQueue();
        }, DEBOUNCE_MS);
    }

    function _scheduleRetry(delayMs) {
        var delay = Math.max(1000, Math.min(Number(delayMs) || INITIAL_RETRY_MS, MAX_RETRY_MS));
        if (_retryTimer) clearTimeout(_retryTimer);
        _retryTimer = setTimeout(function () {
            _retryTimer = null;
            processQueue();
        }, delay);
    }

    function onVfsChange(path, operation) {
        if (!_enabled) return;
        if (!window.virtualFS || typeof window.virtualFS.enqueueMirrorSyncDir !== 'function') return;
        if (!window.dirMirror || typeof window.dirMirror.findMirroredDirForPath !== 'function') return;

        var normalizedPath = normalizePath(path);
        if (!normalizedPath) return;
        var op = String(operation || 'write').toLowerCase();
        var needsDeleteSweep = (op === 'delete');

        window.dirMirror.findMirroredDirForPath(normalizedPath).then(function (mirrorEntry) {
            if (!mirrorEntry || !mirrorEntry.path || !isPushCapableMirror(mirrorEntry.config)) return false;
            return window.virtualFS.enqueueMirrorSyncDir(
                mirrorEntry.path,
                op,
                normalizedPath,
                { needsDeleteSweep: needsDeleteSweep }
            ).then(function () {
                _debounce(mirrorEntry.path);
                return true;
            });
        }).catch(function () {
            // best-effort
        });
    }

    function processQueue() {
        if (_processing) return Promise.resolve();
        if (!_enabled) return Promise.resolve();
        if (!isOnline()) return Promise.resolve();
        if (!window.virtualFS || typeof window.virtualFS.getMirrorSyncQueue !== 'function') return Promise.resolve();
        if (!window.dirMirror || typeof window.dirMirror.pushMirror !== 'function') return Promise.resolve();

        _processing = true;

        return window.virtualFS.getMirrorSyncQueue().then(function (entries) {
            var pending = (entries || []).filter(function (entry) {
                return entry && (entry.status === 'pending' || entry.status === 'failed');
            });
            if (pending.length === 0) {
                _processing = false;
                return;
            }

            var grouped = {};
            for (var i = 0; i < pending.length; i++) {
                var entry = pending[i];
                var dirPath = normalizePath(entry.dirPath);
                if (!dirPath) continue;
                if (!grouped[dirPath]) {
                    grouped[dirPath] = {
                        dirPath: dirPath,
                        entries: [],
                        needsDeleteSweep: false
                    };
                }
                grouped[dirPath].entries.push(entry);
                if (entry.needsDeleteSweep) grouped[dirPath].needsDeleteSweep = true;
            }

            var retryDelay = null;
            var tasks = Object.keys(grouped).map(function (dirPath) {
                var group = grouped[dirPath];
                var entriesForDir = group.entries;
                return Promise.all(entriesForDir.map(function (entry) {
                    return window.virtualFS.updateMirrorSyncQueueEntry(entry.id, { status: 'syncing' });
                })).then(function () {
                    return window.dirMirror.pushMirror(dirPath, {
                        deleteStale: !!group.needsDeleteSweep
                    }).then(function () {
                        return window.virtualFS.clearMirrorSyncQueue(dirPath);
                    }).catch(function (err) {
                        var baseRetry = entriesForDir[0] && entriesForDir[0].retryCount ? entriesForDir[0].retryCount : 0;
                        var retries = baseRetry + 1;
                        var backoffMs = Math.min(INITIAL_RETRY_MS * Math.pow(2, retries - 1), MAX_RETRY_MS);
                        if (retryDelay === null || backoffMs < retryDelay) retryDelay = backoffMs;
                        return Promise.all(entriesForDir.map(function (entry) {
                            return window.virtualFS.updateMirrorSyncQueueEntry(entry.id, {
                                status: 'failed',
                                lastError: err && err.message ? err.message : 'Mirror sync failed',
                                retryCount: retries
                            });
                        }));
                    });
                });
            });

            return Promise.all(tasks).then(function () {
                _processing = false;
                if (retryDelay !== null) {
                    _scheduleRetry(retryDelay);
                }
            });
        }).catch(function () {
            _processing = false;
        });
    }

    function getQueueStats() {
        if (!window.virtualFS || typeof window.virtualFS.getMirrorSyncQueueStats !== 'function') {
            return Promise.resolve({ pending: 0, syncing: 0, failed: 0 });
        }
        return window.virtualFS.getMirrorSyncQueueStats();
    }

    function clearQueue(dirPath) {
        if (!window.virtualFS || typeof window.virtualFS.clearMirrorSyncQueue !== 'function') {
            return Promise.resolve(false);
        }
        return window.virtualFS.clearMirrorSyncQueue(dirPath);
    }

    function flushDir(dirPath, options) {
        var normalized = normalizePath(dirPath);
        if (!normalized) return Promise.resolve(false);
        if (!window.dirMirror || typeof window.dirMirror.pushMirror !== 'function') return Promise.resolve(false);
        var opts = options || {};
        return window.dirMirror.pushMirror(normalized, {
            deleteStale: !!opts.deleteStale,
            force: !!opts.force
        });
    }

    function setEnabled(enabled) {
        _enabled = !!enabled;
    }

    function isEnabled() {
        return _enabled;
    }

    function _onReconnect() {
        if (!_enabled) return;
        setTimeout(function () {
            processQueue();
        }, RECONNECT_DELAY_MS);
    }

    window.addEventListener('wsFullySubscribed', _onReconnect);
    window.addEventListener('online', _onReconnect);
    window.addEventListener('loginStateChanged', function (event) {
        var detail = (event && event.detail && typeof event.detail === 'object') ? event.detail : {};
        if (!detail.loggedIn || detail.offline) return;
        _onReconnect();
    });

    window.mirrorSync = {
        onVfsChange: onVfsChange,
        processQueue: processQueue,
        getQueueStats: getQueueStats,
        clearQueue: clearQueue,
        flushDir: flushDir,
        setEnabled: setEnabled,
        isEnabled: isEnabled
    };
})();
