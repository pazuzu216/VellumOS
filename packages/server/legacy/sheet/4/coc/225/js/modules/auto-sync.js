/**
 * auto-sync.js — Automatic server sync for encrypted vaults.
 *
 * Debounces writes and auto-pushes to server after 5 seconds of inactivity.
 * Queues operations in IDB for offline resilience.
 * On reconnect, flushes pending operations.
 *
 * MUST load AFTER: virtual-fs.js, secure-vfs.js, vault-sync.js
 */
(function () {
    'use strict';

    var DEBOUNCE_MS = 5000;
    var INITIAL_RETRY_MS = 10000;
    var MAX_RETRY_MS = 300000; // 5 minutes
    var RECONNECT_DELAY_MS = 2000;
    var LIVE_PLAY_QUIET_MS = 15000;

    var _debounceTimers = {}; // vaultId → timeout
    var _processing = false;
    var _retryTimer = null;
    var _livePlayTimer = null;
    var _enabled = true;

    function getLivePlayBackoffMs() {
        try {
            var embeddedCount = parseInt(window.__embeddedAppDiceRollCount || '0', 10) || 0;
            if (embeddedCount > 0) return 4000;
            var lastTs = parseInt(window.lastDiceActivityTs || '0', 10) || 0;
            if (!lastTs) return 0;
            var ageMs = Date.now() - lastTs;
            if (ageMs < LIVE_PLAY_QUIET_MS) return Math.max(250, LIVE_PLAY_QUIET_MS - ageMs);
        } catch (e) {}
        return 0;
    }

    function scheduleLivePlayRetry(delayMs) {
        var waitMs = Math.max(500, Number(delayMs) || 0);
        if (_livePlayTimer) clearTimeout(_livePlayTimer);
        _livePlayTimer = setTimeout(function () {
            _livePlayTimer = null;
            processQueue();
        }, waitMs);
    }

    /**
     * Called after a vault file write. Enqueues the op and debounces sync.
     */
    function onVfsWrite(vaultId, fileId) {
        if (!_enabled) return;
        var vfs = window.virtualFS;
        if (!vfs || typeof vfs.enqueueSyncOp !== 'function') return;
        vfs.enqueueSyncOp(vaultId, 'write', fileId).catch(function () {});
        _debounce(vaultId);
    }

    /**
     * Called after a vault file delete. Enqueues the op and debounces sync.
     */
    function onVfsDelete(vaultId, fileId) {
        if (!_enabled) return;
        var vfs = window.virtualFS;
        if (!vfs || typeof vfs.enqueueSyncOp !== 'function') return;
        vfs.enqueueSyncOp(vaultId, 'delete', fileId).catch(function () {});
        _debounce(vaultId);
    }

    function _debounce(vaultId) {
        if (_debounceTimers[vaultId]) clearTimeout(_debounceTimers[vaultId]);
        _debounceTimers[vaultId] = setTimeout(function () {
            delete _debounceTimers[vaultId];
            processQueue();
        }, DEBOUNCE_MS);
    }

    /**
     * Check if we can reach the server.
     */
    function isOnline() {
        if (typeof window.loginManager !== 'undefined') {
            if (typeof window.loginManager.isLoggedIn === 'function' && !window.loginManager.isLoggedIn()) return false;
        }
        if (typeof window.TSimWebSocket !== 'undefined' && typeof window.TSimWebSocket.isConnected === 'function') {
            return window.TSimWebSocket.isConnected();
        }
        return navigator.onLine;
    }

    /**
     * Process the sync queue: push pending vault changes to server.
     * Coalesces: one pushVault() per vault per cycle.
     */
    function processQueue() {
        if (_processing) return Promise.resolve();
        if (!isOnline()) return Promise.resolve();
        if (!window.vaultSync || typeof window.vaultSync.pushVault !== 'function') return Promise.resolve();
        var vfs = window.virtualFS;
        if (!vfs || typeof vfs.getSyncQueue !== 'function') return Promise.resolve();
        var livePlayBackoff = getLivePlayBackoffMs();
        if (livePlayBackoff > 0) {
            scheduleLivePlayRetry(livePlayBackoff);
            return Promise.resolve();
        }

        _processing = true;

        return vfs.getSyncQueue().then(function (entries) {
            // Group by vaultId, only pending
            var pending = entries.filter(function (e) { return e.status === 'pending'; });
            if (pending.length === 0) {
                _processing = false;
                return;
            }

            var vaultIds = {};
            for (var i = 0; i < pending.length; i++) {
                vaultIds[pending[i].vaultId] = true;
            }

            var pushPromises = Object.keys(vaultIds).map(function (vid) {
                // Mark entries as syncing
                var vaultEntries = pending.filter(function (e) { return e.vaultId === vid; });
                var markPromises = vaultEntries.map(function (e) {
                    return vfs.updateSyncQueueEntry(e.id, { status: 'syncing' });
                });

                return Promise.all(markPromises).then(function () {
                    // Check vault is unlocked
                    if (!window.vaultManager || !window.vaultManager.isUnlocked(vid)) {
                        // Can't sync locked vault — mark failed
                        return Promise.all(vaultEntries.map(function (e) {
                            return vfs.updateSyncQueueEntry(e.id, {
                                status: 'failed',
                                lastError: 'Vault locked',
                                retryCount: (e.retryCount || 0) + 1
                            });
                        }));
                    }

                    return window.vaultSync.pushVault(vid).then(function () {
                        // Success: clear these entries
                        return Promise.all(vaultEntries.map(function (e) {
                            return vfs.updateSyncQueueEntry(e.id, { status: 'completed' }).catch(function () {});
                        })).then(function () {
                            // Clean completed entries
                            return vfs.clearSyncQueue(vid);
                        });
                    }).catch(function (err) {
                        // Failed: mark with backoff
                        return Promise.all(vaultEntries.map(function (e) {
                            var retries = (e.retryCount || 0) + 1;
                            return vfs.updateSyncQueueEntry(e.id, {
                                status: 'failed',
                                lastError: err.message || 'Sync failed',
                                retryCount: retries
                            });
                        })).then(function () {
                            // Schedule retry with exponential backoff
                            var backoffMs = Math.min(INITIAL_RETRY_MS * Math.pow(2, (vaultEntries[0].retryCount || 0)), MAX_RETRY_MS);
                            if (_retryTimer) clearTimeout(_retryTimer);
                            _retryTimer = setTimeout(function () {
                                _retryTimer = null;
                                processQueue();
                            }, backoffMs);
                        });
                    });
                });
            });

            return Promise.all(pushPromises).then(function () {
                _processing = false;
            });
        }).catch(function () {
            _processing = false;
        });
    }

    /**
     * Get stats about the sync queue.
     */
    function getQueueStats() {
        var vfs = window.virtualFS;
        if (!vfs || typeof vfs.getSyncQueueStats !== 'function') {
            return Promise.resolve({ pending: 0, syncing: 0, failed: 0 });
        }
        return vfs.getSyncQueueStats();
    }

    /**
     * Clear the sync queue for a specific vault or all vaults.
     */
    function clearQueue(vaultId) {
        var vfs = window.virtualFS;
        if (!vfs || typeof vfs.clearSyncQueue !== 'function') return Promise.resolve(false);
        return vfs.clearSyncQueue(vaultId);
    }

    /**
     * Enable or disable auto-sync.
     */
    function setEnabled(enabled) {
        _enabled = !!enabled;
    }

    function isEnabled() {
        return _enabled;
    }

    // Auto-flush on reconnect
    function _onReconnect() {
        if (!_enabled) return;
        setTimeout(function () {
            processQueue();
        }, RECONNECT_DELAY_MS);
    }

    // Listen for WebSocket reconnect event
    window.addEventListener('wsFullySubscribed', _onReconnect);
    // Also listen for online event
    window.addEventListener('online', _onReconnect);

    window.autoSync = {
        onVfsWrite: onVfsWrite,
        onVfsDelete: onVfsDelete,
        processQueue: processQueue,
        getQueueStats: getQueueStats,
        clearQueue: clearQueue,
        setEnabled: setEnabled,
        isEnabled: isEnabled
    };
})();
