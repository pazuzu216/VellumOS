(function () {
    'use strict';

    var VERSION = '2.4.0';
    var WARNING_BYTES = 256 * 1024 * 1024;
    var CRITICAL_BYTES = 64 * 1024 * 1024;
    var WARNING_RATIO = 0.10;
    var CRITICAL_RATIO = 0.03;
    var INVENTORY_CACHE_MS = 5 * 60 * 1000;
    var EVENT_CHECK_DELAY_MS = 750;
    var DEFERRED_INVENTORY_DELAY_MS = 15000;
    var AUTO_CLEANUP_COOLDOWN_MS = 5 * 60 * 1000;
    var PERSIST_RETRY_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
    var LOCAL_STORAGE_REPAIR_TIMEOUT_MS = 5000;
    var SAFE_CLEANUP_STEP_TIMEOUT_MS = 8000;
    var BANNER_ID = 'vellumosStorageHealthBanner';
    var PROTECTED_SENTINEL_PATH = 'system/storage-health/protected-sentinel.json';
    var SENTINEL_LEDGER_KEY = '__vellumos_storage_sentinel_v1__';
    var CACHE_LEDGER_KEY = '__vellumos_storage_cache_ledger_v1__';
    var PERSIST_ATTEMPT_KEY = '__vellumos_storage_persist_attempt_v1__';
    var SAFE_VFS_PREFIXES = [
        '.mirror-cache/',
        'system/app-store/cache/',
        'tmp/trace/',
        'tmp/debug-cache/'
    ];
    var SAFE_TRACE_KEYS = [
        '__vellumos_mirror_mount_trace__',
        '__vellumos_settings_mirror_debug_trace__',
        '__vellumos_rooms_debug_trace__',
        '__vellumos_server_files_trace__',
        '__vellumos_roaming_trace__',
        '__vellumos_ui_settings_flow_trace__',
        '__vellumos_trace_v1',
        'coc_reload_block_trace_v1'
    ];

    var _status = {
        state: 'unknown',
        mode: 'normal',
        readOnly: false,
        lowStorage: false,
        reason: '',
        estimate: null,
        usageBytes: null,
        quotaBytes: null,
        usageDetails: null,
        availableBytes: null,
        availableRatio: null,
        remoteAvailable: false,
        appStorage: null,
        localStorage: null,
        clientProfile: null,
        inventory: null,
        inventoryCheckedAt: 0,
        lastCleanup: null,
        eviction: {
            detected: false,
            kind: '',
            detectedAt: 0,
            recovery: '',
            details: null
        },
        lastWriteError: null,
        lastCheckedAt: 0,
        persistent: null
    };
    var _checkPromise = null;
    var _checkIncludesInventory = false;
    var _inventoryPromise = null;
    var _inventoryCheckedAt = 0;
    var _inventoryRefreshTimer = 0;
    var _eventCheckTimer = 0;
    var _pendingEventCheckReason = '';
    var _cleanupPromise = null;
    var _cleanupInProgress = false;
    var _evictionCheckPromise = null;
    var _appStorageRecoveryPromise = null;
    var _lastAutoCleanupAt = 0;
    var _lastJourneyPressureReportAt = 0;
    var _lastJourneyPressureSignature = '';
    var _forcedLowReason = '';
    var _bannerShown = false;
    var _vfsWrapped = false;

    function clone(value) {
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (e) {
            return value;
        }
    }

    function getClientProfile() {
        try {
            if (window.VellumClientProfile && typeof window.VellumClientProfile.getSnapshot === 'function') {
                return window.VellumClientProfile.getSnapshot();
            }
        } catch (_) {}
        return {
            mode: 'standard',
            constrained: false,
            reasons: [],
            budgets: {
                inventoryMode: 'deferred',
                inventoryCacheMs: INVENTORY_CACHE_MS,
                eventCheckDelayMs: EVENT_CHECK_DELAY_MS
            }
        };
    }

    function getClientBudgets() {
        var profile = getClientProfile();
        return profile && profile.budgets && typeof profile.budgets === 'object'
            ? profile.budgets
            : {};
    }

    function getBootstrapLocalStorageStatus() {
        try {
            if (window.VellumStorageBootstrap && typeof window.VellumStorageBootstrap.getStatus === 'function') {
                return window.VellumStorageBootstrap.getStatus();
            }
        } catch (_) {}
        return null;
    }

    function isLocalStorageBlocked(statusInput) {
        var localStatus = statusInput || _status.localStorage || getBootstrapLocalStorageStatus();
        return !!window.__vellumStorageFailOpen ||
            !!(localStatus && (localStatus.forcedVolatile || (localStatus.quotaExceeded && !localStatus.writable)));
    }

    function isConstrainedClient() {
        var profile = getClientProfile();
        return !!(profile && (profile.constrained || profile.mode === 'constrained'));
    }

    function reportClientPressure(kind, details) {
        try {
            if (window.VellumClientProfile && typeof window.VellumClientProfile.reportPressure === 'function') {
                return window.VellumClientProfile.reportPressure(kind, details || {});
            }
        } catch (_) {}
        return null;
    }

    function reportStorageErrorPressure(error, fallbackKind) {
        var message = String(error && error.message || error || '').toLowerCase();
        var name = String(error && error.name || '').toLowerCase();
        var kind = message.indexOf('operation too large') !== -1
            ? 'cache-operation-too-large'
            : ((message + ' ' + name).indexOf('quota') !== -1
                ? 'storage-quota-error'
                : String(fallbackKind || ''));
        if (kind) reportClientPressure(kind, {
            name: String(error && error.name || ''),
            message: String(error && error.message || error || '').slice(0, 500)
        });
    }

    function notify(message, color) {
        try {
            if (window.showExperienceNotification) {
                window.showExperienceNotification(String(message || ''), color || '#607d8b', 'white', 3200);
                return;
            }
        } catch (e) {
            // ignore
        }
        try { console.warn('[storage-health]', message); } catch (e2) { /* ignore */ }
    }

    function dispatch(name, detail) {
        try {
            window.dispatchEvent(new CustomEvent(name, {
                detail: Object.assign({
                    ts: Date.now()
                }, detail || {})
            }));
        } catch (e) {
            // ignore
        }
    }

    function compactNumericDetails(value) {
        var result = {};
        if (!value || typeof value !== 'object') return result;
        Object.keys(value).sort().forEach(function (key) {
            var number = Number(value[key]);
            if (!isFinite(number) || number < 0) return;
            result[String(key).slice(0, 40)] = Math.round(number);
        });
        return result;
    }

    function reportJourneyStoragePressure(status) {
        if (!status || (status.state !== 'warning' && status.state !== 'critical')) return;
        var reason = String(status.reason || 'browser-storage-pressure').slice(0, 100);
        var signature = status.state + ':' + reason + ':' + Math.round(Number(status.usageBytes || 0) / (1024 * 1024));
        if (
            signature === _lastJourneyPressureSignature &&
            Date.now() - _lastJourneyPressureReportAt < 5 * 60 * 1000
        ) return;
        _lastJourneyPressureSignature = signature;
        _lastJourneyPressureReportAt = Date.now();

        var localStatus = status.localStorage || getBootstrapLocalStorageStatus() || {};
        var detail = JSON.stringify({
            reason: reason,
            usage: Math.round(Number(status.usageBytes || 0)),
            quota: Math.round(Number(status.quotaBytes || 0)),
            free: Math.round(Number(status.availableBytes || 0)),
            usageDetails: compactNumericDetails(status.usageDetails),
            localStorageBytes: Math.round(Number(localStatus.estimatedBytes || 0)),
            localStorageEntries: Math.round(Number(localStatus.entryCount || 0)),
            appStorageError: String(status.lastWriteError && status.lastWriteError.name || '').slice(0, 40),
            appStorageMessage: String(status.lastWriteError && status.lastWriteError.message || '').slice(0, 100),
            appStorageOperation: String(status.lastWriteError && status.lastWriteError.operation || '').slice(0, 30),
            appStorageKey: String(status.lastWriteError && status.lastWriteError.key || '').slice(0, 60)
        }).slice(0, 300);
        var outcome = status.state === 'critical' ? 'failed' : 'progress';
        var code = status.state === 'critical' ? 'BROWSER_STORAGE_CRITICAL' : 'BROWSER_STORAGE_LOW';
        setTimeout(function () {
            try {
                if (
                    window.loginManager &&
                    typeof window.loginManager.getJourneyId === 'function' &&
                    window.loginManager.getJourneyId() &&
                    typeof window.loginManager.reportJourneyEvent === 'function'
                ) {
                    window.loginManager.reportJourneyEvent('failed', {
                        outcome: outcome,
                        code: code,
                        detail: detail
                    });
                    return;
                }
            } catch (_) {}
            if (typeof window.fetch !== 'function') return;
            var journeyId = 'j_storage_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12);
            window.fetch('/api/vellumos/journey-event', {
                method: 'POST',
                credentials: 'include',
                cache: 'no-store',
                keepalive: true,
                headers: { 'X-TSim-Request': '1', 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    journeyId: journeyId,
                    stage: 'failed',
                    outcome: outcome,
                    code: code,
                    detail: detail
                })
            }).catch(function () { return false; });
        }, 0);
    }

    function getEstimate() {
        try {
            if (navigator.storage && typeof navigator.storage.estimate === 'function') {
                return navigator.storage.estimate().catch(function () { return null; });
            }
        } catch (e) {
            return Promise.resolve(null);
        }
        return Promise.resolve(null);
    }

    function getPersistentState() {
        try {
            if (navigator.storage && typeof navigator.storage.persisted === 'function') {
                return navigator.storage.persisted().catch(function () { return null; });
            }
        } catch (e) {
            return Promise.resolve(null);
        }
        return Promise.resolve(null);
    }

    function getAppStorageDiagnostics() {
        try {
            if (window.appStorage && typeof window.appStorage.getDiagnostics === 'function') {
                return window.appStorage.getDiagnostics();
            }
        } catch (e) {
            return null;
        }
        return null;
    }

    function normalizeVfsPath(path) {
        return String(path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    }

    function classifyVfsPath(path) {
        var normalized = normalizeVfsPath(path);
        var regenerable = SAFE_VFS_PREFIXES.some(function (prefix) {
            return normalized.indexOf(prefix) === 0;
        });
        return {
            path: normalized,
            kind: regenerable ? 'regenerable-cache' : 'protected',
            regenerable: regenerable,
            protected: !regenerable
        };
    }

    function getVfsInventory() {
        var vfs = window.virtualFS || null;
        var startedAt = Date.now();
        if (!vfs || typeof vfs.getAllMetadataForPrefix !== 'function') {
            return Promise.resolve({
                available: false,
                protectedCount: 0,
                protectedBytes: 0,
                regenerableCount: 0,
                regenerableBytes: 0
            });
        }
        return vfs.getAllMetadataForPrefix('').then(function (entries) {
            var durationMs = Date.now() - startedAt;
            if (durationMs >= 1500) reportClientPressure('slow-storage-operation', {
                operation: 'vfs-inventory',
                durationMs: durationMs,
                entries: Array.isArray(entries) ? entries.length : 0
            });
            var inventory = {
                available: true,
                protectedCount: 0,
                protectedBytes: 0,
                regenerableCount: 0,
                regenerableBytes: 0
            };
            (entries || []).forEach(function (entry) {
                if (!entry || entry.isDir) return;
                var size = Math.max(0, Number(entry.size || 0) || 0);
                var classification = classifyVfsPath(entry.path);
                if (classification.regenerable) {
                    inventory.regenerableCount += 1;
                    inventory.regenerableBytes += size;
                } else {
                    inventory.protectedCount += 1;
                    inventory.protectedBytes += size;
                }
            });
            return inventory;
        }).catch(function (error) {
            reportStorageErrorPressure(error, 'indexeddb-operation-error');
            return {
                available: false,
                error: String(error && error.message || error || 'VFS inventory failed'),
                protectedCount: 0,
                protectedBytes: 0,
                regenerableCount: 0,
                regenerableBytes: 0
            };
        });
    }

    function getAssetInventory() {
        var store = null;
        try {
            if (window.VellumAssetStore && typeof window.VellumAssetStore.getStats === 'function') {
                return window.VellumAssetStore.getStats().catch(function (error) {
                    reportStorageErrorPressure(error, 'indexeddb-operation-error');
                    return {
                        available: false,
                        error: String(error && error.message || error || 'Asset inventory failed')
                    };
                }).then(function (stats) {
                    return Object.assign({ available: stats && stats.available !== false }, stats || {});
                });
            }
            store = window.virtualFS && (
                window.virtualFS.contentStore ||
                window.virtualFS.raw && window.virtualFS.raw.contentStore
            );
            if (store && typeof store.getStats === 'function') {
                return store.getStats().then(function (stats) {
                    return Object.assign({ available: true }, stats || {});
                }).then(function (result) {
                    if (
                        window.__vellumBootLoopRecovery &&
                        window.__vellumBootLoopRecovery.active &&
                        typeof window.recoverVellumBootLoop === 'function'
                    ) {
                        window.recoverVellumBootLoop('recovery-center-clean-cache');
                    }
                    return result;
                }).catch(function (error) {
                    reportStorageErrorPressure(error, '');
                    return {
                        available: false,
                        error: String(error && error.message || error || 'Asset inventory failed')
                    };
                });
            }
        } catch (e) {
            reportStorageErrorPressure(e, '');
            return Promise.resolve({
                available: false,
                error: String(e && e.message || e || 'Asset inventory failed')
            });
        }
        return Promise.resolve({ available: false });
    }

    function getCacheInventory() {
        try {
            if (window.caches && typeof window.caches.keys === 'function') {
                return window.caches.keys().then(function (names) {
                    return {
                        available: true,
                        names: (names || []).map(String),
                        count: (names || []).length
                    };
                }).then(function (result) {
                    if (
                        window.__vellumBootLoopRecovery &&
                        window.__vellumBootLoopRecovery.active &&
                        typeof window.recoverVellumBootLoop === 'function'
                    ) {
                        window.recoverVellumBootLoop('storage-banner-clean-cache');
                    }
                    return result;
                }).catch(function (error) {
                    reportStorageErrorPressure(error, '');
                    return {
                        available: false,
                        names: [],
                        count: 0,
                        error: String(error && error.message || error || 'Cache inventory failed')
                    };
                });
            }
        } catch (e) {
            reportStorageErrorPressure(e, '');
            return Promise.resolve({
                available: false,
                names: [],
                count: 0,
                error: String(e && e.message || e || 'Cache inventory failed')
            });
        }
        return Promise.resolve({ available: false, names: [], count: 0 });
    }

    function scanStorageInventory() {
        return Promise.all([
            getVfsInventory(),
            getAssetInventory(),
            getCacheInventory()
        ]).then(function (parts) {
            return {
                vfs: parts[0],
                assets: parts[1],
                caches: parts[2],
                protected: {
                    count: Number(parts[0] && parts[0].protectedCount || 0) || 0,
                    bytes: Number(parts[0] && parts[0].protectedBytes || 0) || 0
                },
                regenerable: {
                    vfsCount: Number(parts[0] && parts[0].regenerableCount || 0) || 0,
                    vfsBytes: Number(parts[0] && parts[0].regenerableBytes || 0) || 0,
                    partialDownloadCount: Number(parts[1] && parts[1].partialDownloadCount || 0) || 0,
                    partialChunkCount: Number(parts[1] && parts[1].partialChunkCount || 0) || 0,
                    partialBytes: Number(parts[1] && parts[1].partialBytes || 0) || 0
                }
            };
        });
    }

    function getStorageInventory(options) {
        var opts = options || {};
        if (
            !opts.force &&
            _status.inventory &&
            _inventoryCheckedAt > 0 &&
            Date.now() - _inventoryCheckedAt < Math.max(
                INVENTORY_CACHE_MS,
                Number(getClientBudgets().inventoryCacheMs) || 0
            )
        ) {
            return Promise.resolve(clone(_status.inventory));
        }
        if (_inventoryPromise) return _inventoryPromise.then(clone);
        _inventoryPromise = scanStorageInventory().then(function (inventory) {
            _inventoryCheckedAt = Date.now();
            _status.inventory = clone(inventory);
            _status.inventoryCheckedAt = _inventoryCheckedAt;
            return inventory;
        }).finally(function () {
            _inventoryPromise = null;
        });
        return _inventoryPromise.then(clone);
    }

    function readLocalJson(key) {
        try {
            var raw = window.localStorage && window.localStorage.getItem(key);
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            return null;
        }
    }

    function writeLocalJson(key, value) {
        try {
            if (window.localStorage) {
                window.localStorage.setItem(key, JSON.stringify(value));
                return true;
            }
        } catch (e) {
            return false;
        }
        return false;
    }

    function isMissingVfsError(error) {
        var message = String(error && error.message || error || '').toLowerCase();
        return message.indexOf('not found') !== -1 ||
            message.indexOf('missing') !== -1 ||
            message.indexOf('no such') !== -1;
    }

    function parseVfsData(result) {
        var value = result && result.data !== undefined ? result.data :
            (result && result.content !== undefined ? result.content : result);
        if (typeof value !== 'string') return value && typeof value === 'object' ? value : null;
        try { return JSON.parse(value); } catch (e) { return null; }
    }

    function createSentinel() {
        return {
            schema: 1,
            id: 'storage-' + Date.now().toString(36) + '-' +
                Math.floor(Math.random() * 0x1000000).toString(36),
            createdAt: Date.now()
        };
    }

    function writeProtectedSentinel(sentinel) {
        var vfs = window.virtualFS || null;
        if (!vfs || typeof vfs.write !== 'function') {
            return Promise.resolve({ ok: false, unavailable: true });
        }
        return vfs.write(
            PROTECTED_SENTINEL_PATH,
            JSON.stringify(sentinel),
            'storage-health',
            'application/json',
            {
                allowReadOnlyWrite: true,
                skipMirrorSync: true,
                storageSentinel: true
            }
        ).then(function () {
            writeLocalJson(SENTINEL_LEDGER_KEY, sentinel);
            return { ok: true, sentinel: sentinel };
        });
    }

    function recoverRegenerableCacheEviction() {
        try {
            if (navigator.serviceWorker && typeof navigator.serviceWorker.getRegistration === 'function') {
                return navigator.serviceWorker.getRegistration().then(function (registration) {
                    if (registration && typeof registration.update === 'function') {
                        return registration.update().then(function () {
                            return 'service-worker-update-requested';
                        });
                    }
                    return 'service-worker-unavailable';
                }).catch(function () {
                    return 'service-worker-update-failed';
                });
            }
        } catch (e) {
            return Promise.resolve('service-worker-update-failed');
        }
        return Promise.resolve('service-worker-unavailable');
    }

    function recordEviction(kind, details, recovery) {
        var incident = {
            detected: true,
            kind: String(kind || 'storage-eviction'),
            detectedAt: Date.now(),
            recovery: String(recovery || ''),
            details: clone(details || null)
        };
        _status.eviction = incident;
        dispatch('vellumStorageEvictionDetected', clone(incident));
        renderRecoveryStorageStatus();
        return incident;
    }

    function checkEviction(inventoryInput) {
        if (_evictionCheckPromise) return _evictionCheckPromise;
        _evictionCheckPromise = Promise.resolve().then(function () {
            var vfs = window.virtualFS || null;
            var ledger = readLocalJson(SENTINEL_LEDGER_KEY);
            var sentinelRead = vfs && typeof vfs.read === 'function'
                ? vfs.read(PROTECTED_SENTINEL_PATH, null)
                : Promise.reject(new Error('VFS unavailable'));
            return sentinelRead.then(function (result) {
                var stored = parseVfsData(result);
                if (!stored || !stored.id) throw new Error('Storage sentinel is invalid');
                if (!ledger) {
                    writeLocalJson(SENTINEL_LEDGER_KEY, stored);
                } else if (String(ledger.id || '') !== String(stored.id || '')) {
                    recordEviction('protected-storage-replaced', {
                        expectedSentinelId: String(ledger.id || ''),
                        actualSentinelId: String(stored.id || '')
                    }, 'protected-data-left-untouched');
                    writeLocalJson(SENTINEL_LEDGER_KEY, stored);
                }
                return { sentinel: stored, protectedMissing: false };
            }).catch(function (error) {
                if (!vfs || typeof vfs.write !== 'function') {
                    return {
                        unavailable: true,
                        error: String(error && error.message || error || 'VFS unavailable')
                    };
                }
                if (ledger && isMissingVfsError(error)) {
                    var replacement = createSentinel();
                    return writeProtectedSentinel(replacement).then(function () {
                        recordEviction('protected-storage-evicted', {
                            sentinelPath: PROTECTED_SENTINEL_PATH,
                            protectedInventory: inventoryInput && inventoryInput.protected || null
                        }, 'sentinel-restored-protected-data-not-deleted');
                        return { sentinel: replacement, protectedMissing: true };
                    });
                }
                if (ledger) {
                    return {
                        unavailable: true,
                        error: String(error && error.message || error || 'Storage sentinel read failed')
                    };
                }
                var initial = createSentinel();
                return writeProtectedSentinel(initial).then(function () {
                    return { sentinel: initial, initialized: true, protectedMissing: false };
                });
            });
        }).then(function (sentinelResult) {
            var inventory = inventoryInput || {};
            var cacheNames = inventory.caches && Array.isArray(inventory.caches.names)
                ? inventory.caches.names
                : [];
            var status = window.__vellumServiceWorkerUpgradeStatus || null;
            var activeCacheName = String(status && status.activeCacheName || '');
            var cacheLedger = readLocalJson(CACHE_LEDGER_KEY);
            if (
                activeCacheName &&
                cacheLedger &&
                cacheLedger.activeCacheName === activeCacheName &&
                cacheLedger.observed === true &&
                cacheNames.indexOf(activeCacheName) === -1
            ) {
                return recoverRegenerableCacheEviction().then(function (recovery) {
                    recordEviction('regenerable-cache-evicted', {
                        cacheName: activeCacheName
                    }, recovery);
                    return sentinelResult;
                });
            }
            if (activeCacheName && cacheNames.indexOf(activeCacheName) !== -1) {
                writeLocalJson(CACHE_LEDGER_KEY, {
                    activeCacheName: activeCacheName,
                    observed: true,
                    observedAt: Date.now()
                });
            }
            return sentinelResult;
        }).finally(function () {
            _evictionCheckPromise = null;
        });
        return _evictionCheckPromise;
    }

    function isQuotaLike(error) {
        var name = String(error && error.name || '').toLowerCase();
        var message = String(error && error.message || error || '').toLowerCase();
        return name.indexOf('quota') !== -1 ||
            message.indexOf('quota') !== -1 ||
            message.indexOf('disk') !== -1 ||
            message.indexOf('unknownerror') !== -1 ||
            message.indexOf('vfs write error') !== -1 ||
            message.indexOf('vfs write abort') !== -1 ||
            message.indexOf('indexeddb') !== -1;
    }

    function getRemoteAvailable() {
        var loggedIn = true;
        try {
            if (window.loginManager && typeof window.loginManager.isLoggedIn === 'function') {
                loggedIn = !!window.loginManager.isLoggedIn();
                if (typeof window.loginManager.isOffline === 'function' && window.loginManager.isOffline()) {
                    return false;
                }
            }
        } catch (e) {
            loggedIn = false;
        }
        if (!loggedIn) return false;
        try {
            var ws = window.TSimWebSocket || null;
            if (ws && typeof ws.isConnected === 'function' && ws.isConnected()) return true;
            if (ws && typeof ws.waitForFullySubscribed === 'function') return true;
        } catch (eWs) {
            // ignore
        }
        return !!(window.serverFiles &&
            typeof window.serverFiles.downloadFile === 'function' &&
            typeof window.serverFiles.uploadFile === 'function');
    }

    function setMirrorRemoteFirst(enabled, reason) {
        try {
            if (window.mirrorMountManager && typeof window.mirrorMountManager.setRemoteFirstMode === 'function') {
                window.mirrorMountManager.setRemoteFirstMode(!!enabled, reason || 'storage-health');
            }
        } catch (e) {
            // ignore
        }
    }

    function computeState(estimate, appDiag, localStorageStatus) {
        var availableBytes = null;
        var availableRatio = null;
        var warningReserveBytes = null;
        var criticalReserveBytes = null;
        var reasons = [];
        var state = 'healthy';

        if (estimate && isFinite(Number(estimate.quota)) && isFinite(Number(estimate.usage))) {
            var quotaBytes = Math.max(0, Number(estimate.quota));
            availableBytes = Math.max(0, quotaBytes - Number(estimate.usage));
            availableRatio = quotaBytes > 0 ? (availableBytes / quotaBytes) : null;
            criticalReserveBytes = Math.min(CRITICAL_BYTES, quotaBytes * 0.05);
            warningReserveBytes = Math.min(WARNING_BYTES, quotaBytes * 0.20);
            if (availableBytes < criticalReserveBytes) reasons.push('free-below-critical-reserve');
            if (availableRatio !== null && availableRatio < CRITICAL_RATIO) reasons.push('free-below-3pct');
            if (!reasons.length && availableBytes < warningReserveBytes) reasons.push('free-below-warning-reserve');
            if (!reasons.length && availableRatio !== null && availableRatio < WARNING_RATIO) reasons.push('free-below-10pct');
        }

        if (appDiag && appDiag.lastWriteError) {
            reasons.push(appDiag.lastWriteError.quota ? 'appstorage-quota' : 'appstorage-write-failed');
        }

        if (localStorageStatus && localStorageStatus.quotaExceeded && !localStorageStatus.writable) {
            reasons.push('localstorage-quota');
        }

        if (_forcedLowReason) {
            reasons.push(_forcedLowReason);
        }

        if (reasons.indexOf('free-below-critical-reserve') !== -1 ||
            reasons.indexOf('free-below-3pct') !== -1 ||
            reasons.indexOf('appstorage-quota') !== -1 ||
            reasons.indexOf('localstorage-quota') !== -1 ||
            reasons.indexOf('vfs-quota') !== -1) {
            state = 'critical';
        } else if (reasons.length) {
            state = 'warning';
        }

        return {
            state: state,
            reason: reasons.join(','),
            availableBytes: availableBytes,
            availableRatio: availableRatio,
            warningReserveBytes: warningReserveBytes,
            criticalReserveBytes: criticalReserveBytes
        };
    }

    function applyStatus(next, reason) {
        var previousMode = _status.mode;
        var previousState = _status.state;
        _status = Object.assign({}, _status, next || {}, {
            lowStorage: !!(next && (next.state === 'warning' || next.state === 'critical' || next.lowStorage) || _forcedLowReason),
            lastCheckedAt: Date.now()
        });
        if (_status.readOnly) {
            _status.mode = 'read-only';
        } else if (_status.lowStorage || _status.state === 'warning' || _status.state === 'critical') {
            _status.mode = 'low-storage';
        } else {
            _status.mode = 'normal';
        }
        if (_status.mode === 'low-storage' || _status.mode === 'read-only') {
            setMirrorRemoteFirst(true, reason || _status.reason || 'storage-health');
        } else {
            setMirrorRemoteFirst(false, reason || 'storage-health');
        }
        dispatch('storageHealthChanged', clone(_status));
        if (previousMode !== _status.mode) {
            dispatch('storageModeChanged', clone(_status));
        }
        if (previousState !== _status.state && _status.state === 'critical') {
            notify('Local storage is critically low. Remote-first storage is active when remote is available.', '#d84315');
        }
        if (_status.state === 'critical') {
            showCriticalBanner();
        } else {
            hideCriticalBanner();
        }
        reportJourneyStoragePressure(_status);
        renderRecoveryStorageStatus();
        return clone(_status);
    }

    function shouldIncludeInventory(reason, options) {
        var opts = options || {};
        if (opts.includeInventory === true) return true;
        if (opts.lightweight === true) return false;
        if (isConstrainedClient()) return false;
        return [
            'startup',
            'safe-startup',
            'online',
            'offline',
            'wsFullySubscribed',
            'localUserLogin',
            'serverLoginStateChanged',
            'focus',
            'visibility'
        ].indexOf(String(reason || '')) === -1;
    }

    function checkNow(reason, options) {
        var opts = options || {};
        var includeInventory = shouldIncludeInventory(reason, opts);
        if (_checkPromise) {
            if (!includeInventory || _checkIncludesInventory) return _checkPromise;
            return _checkPromise.then(function () {
                return checkNow(reason, opts);
            });
        }
        _checkIncludesInventory = includeInventory;
        _checkPromise = Promise.all([
            getEstimate(),
            getPersistentState(),
            includeInventory
                ? getStorageInventory({ force: !!opts.forceInventory })
                : Promise.resolve(_status.inventory)
        ]).then(function (parts) {
            var estimate = parts[0] || null;
            var persistent = parts[1];
            var inventory = parts[2] || null;
            var appDiag = getAppStorageDiagnostics();
            var localStorageStatus = getBootstrapLocalStorageStatus();
            var computed = computeState(estimate, appDiag, localStorageStatus);
            var status = applyStatus({
                state: computed.state,
                reason: computed.reason || String(reason || '').trim(),
                estimate: estimate,
                usageBytes: estimate && isFinite(Number(estimate.usage))
                    ? Number(estimate.usage)
                    : null,
                quotaBytes: estimate && isFinite(Number(estimate.quota))
                    ? Number(estimate.quota)
                    : null,
                usageDetails: estimate && estimate.usageDetails
                    ? clone(estimate.usageDetails)
                    : null,
                availableBytes: computed.availableBytes,
                availableRatio: computed.availableRatio,
                warningReserveBytes: computed.warningReserveBytes,
                criticalReserveBytes: computed.criticalReserveBytes,
                persistent: persistent,
                remoteAvailable: getRemoteAvailable(),
                appStorage: appDiag,
                localStorage: localStorageStatus,
                clientProfile: getClientProfile(),
                inventory: inventory || _status.inventory,
                inventoryCheckedAt: _inventoryCheckedAt || _status.inventoryCheckedAt || 0,
                lastWriteError: appDiag && appDiag.lastWriteError ? clone(appDiag.lastWriteError) : _status.lastWriteError
            }, reason || 'check');
            if (!includeInventory || !inventory) return status;
            return checkEviction(inventory).catch(function () {
                return null;
            }).then(function () {
                return Object.assign(status, {
                    eviction: clone(_status.eviction)
                });
            });
        }).then(function (status) {
            if (
                (status.state === 'critical' || (
                    status.state === 'warning' &&
                    String(status.reason || '').indexOf('free-below-') !== -1
                )) &&
                !_cleanupPromise &&
                Date.now() - _lastAutoCleanupAt >= AUTO_CLEANUP_COOLDOWN_MS
            ) {
                _lastAutoCleanupAt = Date.now();
                var localStoragePressure = String(status.reason || '').indexOf('localstorage-quota') !== -1;
                setTimeout(function () {
                    trimSafeCaches({
                        aggressive: status.state === 'critical',
                        automatic: true,
                        silent: true,
                        localStorageOnly: localStoragePressure,
                        skipInventory: localStoragePressure || isConstrainedClient(),
                        reason: localStoragePressure
                            ? 'localstorage-quota'
                            : (status.state === 'critical'
                                ? 'critical-storage-pressure'
                                : 'low-storage-pressure')
                    }).catch(function () { return false; });
                }, 0);
            }
            return status;
        }).finally(function () {
            _checkPromise = null;
            _checkIncludesInventory = false;
        });
        return _checkPromise;
    }

    function enterLowStorageMode(reason) {
        _forcedLowReason = String(reason || 'manual').trim() || 'manual';
        return Promise.resolve(applyStatus({
            state: _status.state === 'critical' ? 'critical' : 'warning',
            reason: _forcedLowReason,
            lowStorage: true,
            remoteAvailable: getRemoteAvailable()
        }, _forcedLowReason));
    }

    function setReadOnlyMode(enabled, reason) {
        _status.readOnly = !!enabled;
        _status.reason = String(reason || (enabled ? 'read-only' : 'read-write')).trim();
        if (!enabled && _status.state !== 'warning' && _status.state !== 'critical') {
            _forcedLowReason = '';
            _status.lowStorage = false;
        }
        return applyStatus({
            readOnly: !!enabled,
            reason: _status.reason,
            remoteAvailable: getRemoteAvailable()
        }, reason || 'read-only');
    }

    function isLowStorageMode() {
        return !!(_status.lowStorage || _status.mode === 'low-storage' || _status.mode === 'read-only');
    }

    function requestPersistentStorage() {
        try {
            if (navigator.storage && typeof navigator.storage.persist === 'function') {
                return navigator.storage.persist().then(function (ok) {
                    writeLocalJson(PERSIST_ATTEMPT_KEY, {
                        attemptedAt: Date.now(),
                        granted: !!ok
                    });
                    return checkNow('persistent-storage').then(function (status) {
                        status.persistentGranted = !!ok;
                        return status;
                    });
                });
            }
        } catch (e) {
            return Promise.resolve(false);
        }
        return Promise.resolve(false);
    }

    function requestPersistenceWhenUseful() {
        var previous = readLocalJson(PERSIST_ATTEMPT_KEY);
        if (
            previous &&
            Number(previous.attemptedAt || 0) > Date.now() - PERSIST_RETRY_COOLDOWN_MS
        ) {
            return Promise.resolve(!!previous.granted);
        }
        return getPersistentState().then(function (persistent) {
            if (persistent === true) {
                writeLocalJson(PERSIST_ATTEMPT_KEY, {
                    attemptedAt: Date.now(),
                    granted: true
                });
                return true;
            }
            return requestPersistentStorage();
        }).catch(function () {
            return false;
        });
    }

    function trimBrowserCaches() {
        var out = {
            deletedCaches: 0,
            deletedTraceKeys: 0,
            reclaimedBytes: 0,
            safeOnly: true,
            localStorage: null
        };
        var bootstrap = window.VellumStorageBootstrap || null;
        var removed = [];
        if (bootstrap && typeof bootstrap.trimRegenerableEntries === 'function') {
            try {
                var trimmed = bootstrap.trimRegenerableEntries(window.localStorage);
                removed = trimmed && Array.isArray(trimmed.keys) ? trimmed.keys.slice() : [];
                out.reclaimedBytes = Number(trimmed && trimmed.bytes || 0) || 0;
            } catch (_) {}
        } else {
            SAFE_TRACE_KEYS.forEach(function (key) {
                try {
                    if (window.localStorage && window.localStorage.getItem(key) !== null) {
                        window.localStorage.removeItem(key);
                        removed.push(key);
                    }
                } catch (_) {}
            });
        }
        out.deletedTraceKeys = removed.length;
        if (bootstrap && typeof bootstrap.retry === 'function') {
            try { out.localStorage = bootstrap.retry(); } catch (_) {}
        }
        return Promise.resolve(out);
    }

    function withLocalStorageRepairTimeout(promise) {
        return new Promise(function (resolve, reject) {
            var settled = false;
            var timeoutId = setTimeout(function () {
                if (settled) return;
                settled = true;
                resolve({ unavailable: true, timedOut: true, reclaimedBytes: 0, removedKeys: [] });
            }, LOCAL_STORAGE_REPAIR_TIMEOUT_MS);
            Promise.resolve(promise).then(function (result) {
                if (settled) return;
                settled = true;
                clearTimeout(timeoutId);
                resolve(result);
            }, function (error) {
                if (settled) return;
                settled = true;
                clearTimeout(timeoutId);
                reject(error);
            });
        });
    }

    function settleCleanupStep(promise, label, fallback) {
        return new Promise(function (resolve) {
            var settled = false;
            var timeoutId = setTimeout(function () {
                if (settled) return;
                settled = true;
                resolve(Object.assign({}, fallback || {}, {
                    unavailable: true,
                    timedOut: true,
                    error: String(label || 'Cleanup step') + ' timed out.'
                }));
            }, SAFE_CLEANUP_STEP_TIMEOUT_MS);
            Promise.resolve(promise).then(function (result) {
                if (settled) return;
                settled = true;
                clearTimeout(timeoutId);
                resolve(result);
            }, function (error) {
                if (settled) return;
                settled = true;
                clearTimeout(timeoutId);
                resolve(Object.assign({}, fallback || {}, {
                    unavailable: true,
                    error: String(error && error.message || error || label || 'Cleanup step failed')
                }));
            });
        });
    }

    function repairLocalStorage(options) {
        var opts = options || {};
        var startedAt = Date.now();
        var browserResult = null;
        var releaseResult = null;

        return trimBrowserCaches().then(function (result) {
            browserResult = result;
            var current = result && result.localStorage || getBootstrapLocalStorageStatus();
            if (!current || current.writable || !current.quotaExceeded) return null;
            if (!window.appStorage || typeof window.appStorage.releaseBackedLocalStorageCopies !== 'function') {
                return { unavailable: true, reclaimedBytes: 0, removedKeys: [] };
            }
            return withLocalStorageRepairTimeout(window.appStorage.releaseBackedLocalStorageCopies({
                reason: String(opts.reason || 'storage-health-localstorage-repair'),
                minimumBytes: 1024,
                targetBytes: isConstrainedClient() ? 1024 * 1024 : 768 * 1024
            })).catch(function (error) {
                return {
                    unavailable: true,
                    reclaimedBytes: 0,
                    removedKeys: [],
                    error: String(error && error.message || error || 'localStorage backup release failed')
                };
            });
        }).then(function (release) {
            releaseResult = release;
            var bootstrap = window.VellumStorageBootstrap || null;
            var current = browserResult && browserResult.localStorage || getBootstrapLocalStorageStatus();
            if (release && bootstrap && typeof bootstrap.retry === 'function') {
                try { current = bootstrap.retry(); } catch (_) {}
            }
            var recovered = !!(current && current.writable);
            if (recovered && _forcedLowReason === 'localstorage-quota') _forcedLowReason = '';
            var result = {
                reason: String(opts.reason || 'localstorage-repair'),
                recovered: recovered,
                writable: current ? !!current.writable : null,
                quotaExceeded: current ? !!current.quotaExceeded : null,
                browser: browserResult,
                backedCopies: releaseResult,
                reclaimedBytes: Number(browserResult && browserResult.reclaimedBytes || 0) +
                    Number(releaseResult && releaseResult.reclaimedBytes || 0),
                protectedDataDeleted: 0,
                durationMs: Date.now() - startedAt
            };
            dispatch('localStorageRepairCompleted', clone(result));
            return result;
        });
    }

    function trimServiceWorkerCaches() {
        var runtimeCacheName = 'vellumos-runtime-v1';
        var directDelete = Promise.resolve(false);
        try {
            if (window.caches && typeof window.caches.delete === 'function') {
                directDelete = window.caches.delete(runtimeCacheName).catch(function () { return false; });
            }
        } catch (_) {}
        return directDelete.then(function (runtimeDeleted) {
            if (typeof window.trimVellumServiceWorkerCaches !== 'function') {
                return {
                    deletedCaches: runtimeDeleted ? [runtimeCacheName] : [],
                    keptCaches: [],
                    unavailable: !runtimeDeleted,
                    runtimeCacheDeleted: !!runtimeDeleted,
                    safeOnly: true
                };
            }
            return window.trimVellumServiceWorkerCaches().then(function (result) {
                var cleanup = result && result.cleanup ? result.cleanup : result || {};
                var deletedCaches = Array.isArray(cleanup.deletedCaches) ? cleanup.deletedCaches.slice() : [];
                if (runtimeDeleted && deletedCaches.indexOf(runtimeCacheName) === -1) deletedCaches.unshift(runtimeCacheName);
                return Object.assign({ safeOnly: true }, cleanup, {
                    deletedCaches: deletedCaches,
                    runtimeCacheDeleted: !!(runtimeDeleted || cleanup.runtimeCacheDeleted)
                });
            }).catch(function (error) {
                return {
                    deletedCaches: runtimeDeleted ? [runtimeCacheName] : [],
                    keptCaches: [],
                    unavailable: !runtimeDeleted,
                    runtimeCacheDeleted: !!runtimeDeleted,
                    safeOnly: true,
                    error: String(error && error.message || error || 'Service worker cache cleanup failed')
                };
            });
        });
    }

    function trimIncompleteAssetDownloads(aggressive) {
        if (
            window.VellumAssetStore &&
            typeof window.VellumAssetStore.trimRegenerableCache === 'function'
        ) {
            return window.VellumAssetStore.trimRegenerableCache({
                aggressive: !!aggressive
            }).catch(function (error) {
                return {
                    deletedDownloads: 0,
                    deletedChunks: 0,
                    freedBytes: 0,
                    error: String(error && error.message || error || 'Asset cleanup failed')
                };
            });
        }
        var store = window.virtualFS && (
            window.virtualFS.contentStore ||
            window.virtualFS.raw && window.virtualFS.raw.contentStore
        );
        if (store && typeof store.pruneIncompleteDownloads === 'function') {
            return store.pruneIncompleteDownloads({
                preserveIds: [],
                olderThanMs: aggressive ? 0 : 30 * 60 * 1000
            }).catch(function (error) {
                return {
                    deletedDownloads: 0,
                    deletedChunks: 0,
                    freedBytes: 0,
                    error: String(error && error.message || error || 'Asset cleanup failed')
                };
            });
        }
        return Promise.resolve({
            deletedDownloads: 0,
            deletedChunks: 0,
            freedBytes: 0,
            unavailable: true
        });
    }

    function trimMirrorCaches(aggressive) {
        var manager = window.mirrorMountManager || null;
        if (!manager || typeof manager.trimCache !== 'function') {
            return Promise.resolve({ roots: 0, freedBytes: 0, evictedCount: 0 });
        }
        var rootsPromise = typeof manager.listRoots === 'function'
            ? manager.listRoots().catch(function () { return []; })
            : Promise.resolve([]);
        return rootsPromise.then(function (roots) {
            var summary = { roots: 0, freedBytes: 0, evictedCount: 0 };
            var chain = Promise.resolve();
            (roots || []).forEach(function (root) {
                var rootPath = String(root && (root.path || root.rootPath) || '').trim();
                if (!rootPath) return;
                chain = chain.then(function () {
                    return manager.trimCache(rootPath, {
                        aggressive: !!aggressive,
                        reason: 'storage-health'
                    }).then(function (status) {
                        var eviction = status && status.eviction ? status.eviction : status;
                        summary.roots += 1;
                        summary.freedBytes += Number(eviction && eviction.freedBytes || 0) || 0;
                        summary.evictedCount += Number(eviction && eviction.evictedCount || 0) || 0;
                    }).catch(function () { return false; });
                });
            });
            return chain.then(function () { return summary; });
        });
    }

    function trimKnownVfsCaches() {
        var vfs = window.virtualFS || null;
        var prefixes = [
            'system/app-store/cache/',
            'tmp/trace/',
            'tmp/debug-cache/'
        ];
        var out = { deletedCount: 0 };
        if (!vfs || typeof vfs.getAllMetadataForPrefix !== 'function') {
            return Promise.resolve(out);
        }
        var deleteFn = typeof vfs.deletePermanently === 'function'
            ? vfs.deletePermanently.bind(vfs)
            : (typeof vfs.deleteFile === 'function' ? vfs.deleteFile.bind(vfs) : null);
        if (!deleteFn) return Promise.resolve(out);
        var chain = Promise.resolve();
        prefixes.forEach(function (prefix) {
            chain = chain.then(function () {
                return vfs.getAllMetadataForPrefix(prefix).then(function (entries) {
                    var inner = Promise.resolve();
                    (entries || []).forEach(function (entry) {
                        var path = String(entry && entry.path || '').trim();
                        if (!path || !isSafeCachePath(path) || entry.isDir) return;
                        inner = inner.then(function () {
                            return deleteFn(path, {
                                skipTrash: true,
                                safeCacheCleanup: true
                            }).then(function () {
                                out.deletedCount += 1;
                            }).catch(function () { return false; });
                        });
                    });
                    return inner;
                }).catch(function () { return false; });
            });
        });
        return chain.then(function () { return out; });
    }

    function trimSafeCaches(options) {
        if (_cleanupPromise) return _cleanupPromise;
        var opts = options || {};
        var startedAt = Date.now();
        var localStorageOnly = !!opts.localStorageOnly;
        var continueAfterLocalStorageRepair = localStorageOnly && !!opts.continueWithSafeCachesAfterRepair;
        var initialLocalStorageRepair = null;
        var skipped = { skipped: true, reason: 'localstorage-only' };
        _cleanupInProgress = true;
        _cleanupPromise = Promise.all([
            settleCleanupStep(getEstimate(), 'Storage estimate', null),
            settleCleanupStep(repairLocalStorage({ reason: opts.reason }), 'localStorage repair', { recovered: false }),
            localStorageOnly ? Promise.resolve(skipped) : settleCleanupStep(trimServiceWorkerCaches(), 'Service-worker cache cleanup', { deletedCaches: [], keptCaches: [] }),
            localStorageOnly ? Promise.resolve(skipped) : settleCleanupStep(trimMirrorCaches(!!opts.aggressive), 'Mirror cache cleanup', { roots: 0, freedBytes: 0, evictedCount: 0 }),
            localStorageOnly ? Promise.resolve(skipped) : settleCleanupStep(trimKnownVfsCaches(), 'VFS cache cleanup', { deletedCount: 0 }),
            localStorageOnly ? Promise.resolve(skipped) : settleCleanupStep(trimIncompleteAssetDownloads(!!opts.aggressive), 'Asset cache cleanup', { deletedDownloads: 0, deletedChunks: 0, freedBytes: 0 })
        ]).then(function (parts) {
            initialLocalStorageRepair = parts[1] || null;
            if (!continueAfterLocalStorageRepair) return parts;
            return Promise.all([
                settleCleanupStep(trimServiceWorkerCaches(), 'Service-worker cache cleanup', { deletedCaches: [], keptCaches: [] }),
                settleCleanupStep(trimMirrorCaches(!!opts.aggressive), 'Mirror cache cleanup', { roots: 0, freedBytes: 0, evictedCount: 0 }),
                opts.skipInventory ? Promise.resolve({ skipped: true, reason: 'bounded-recovery' }) : settleCleanupStep(trimKnownVfsCaches(), 'VFS cache cleanup', { deletedCount: 0 }),
                settleCleanupStep(trimIncompleteAssetDownloads(!!opts.aggressive), 'Asset cache cleanup', { deletedDownloads: 0, deletedChunks: 0, freedBytes: 0 })
            ]).then(function (cacheParts) {
                parts[2] = cacheParts[0];
                parts[3] = cacheParts[1];
                parts[4] = cacheParts[2];
                parts[5] = cacheParts[3];
                return settleCleanupStep(
                    repairLocalStorage({ reason: String(opts.reason || 'storage-cleanup') + '-after-cache' }),
                    'localStorage repair after cache cleanup',
                    parts[1] || { recovered: false }
                ).then(function (retryResult) {
                    parts[1] = retryResult || parts[1];
                    return parts;
                });
            });
        }).then(function (parts) {
            var skipInventory = localStorageOnly || !!opts.skipInventory || isConstrainedClient();
            return Promise.all([
                settleCleanupStep(getEstimate(), 'Storage estimate after cleanup', null),
                skipInventory
                    ? Promise.resolve(_status.inventory)
                    : settleCleanupStep(getStorageInventory({ force: true }), 'Storage inventory after cleanup', _status.inventory)
            ]).then(function (after) {
                var beforeEstimate = parts[0] || null;
                var afterEstimate = after[0] || null;
                var beforeUsage = beforeEstimate && isFinite(Number(beforeEstimate.usage))
                    ? Number(beforeEstimate.usage)
                    : null;
                var afterUsage = afterEstimate && isFinite(Number(afterEstimate.usage))
                    ? Number(afterEstimate.usage)
                    : null;
                var result = {
                    reason: String(opts.reason || (opts.automatic ? 'automatic' : 'manual')),
                    automatic: !!opts.automatic,
                    aggressive: !!opts.aggressive,
                    localStorageOnly: localStorageOnly,
                    continuedAfterLocalStorageRepair: continueAfterLocalStorageRepair && !!(parts[1] && parts[1].recovered),
                    localStorage: parts[1],
                    initialLocalStorage: initialLocalStorageRepair,
                    browser: parts[1] && parts[1].browser ? parts[1].browser : parts[1],
                    serviceWorker: parts[2],
                    mirror: parts[3],
                    vfsCaches: parts[4],
                    assets: parts[5],
                    safeOnly: true,
                    protectedDataDeleted: 0,
                    usageBefore: beforeUsage,
                    usageAfter: afterUsage,
                    estimatedFreedBytes: beforeUsage !== null && afterUsage !== null
                        ? Math.max(0, beforeUsage - afterUsage)
                        : null,
                    finishedAt: Date.now(),
                    durationMs: Date.now() - startedAt
                };
                _status.lastCleanup = clone(result);
                _status.inventory = after[1] || _status.inventory;
                dispatch('storageCleanupCompleted', clone(result));
                if (!opts.silent) {
                    notify(
                        localStorageOnly && !result.continuedAfterLocalStorageRepair
                            ? (parts[1] && parts[1].recovered
                                ? 'Browser local storage repaired.'
                                : 'Browser local storage is still full; VellumOS continues without local writes.')
                            : 'Safe cache cleanup complete.',
                        parts[1] && parts[1].recovered || !localStorageOnly ? '#2e7d32' : '#c2473e'
                    );
                }
                if (opts.skipCheck) return result;
                return settleCleanupStep(
                    checkNow('trim-safe-caches', { lightweight: true }),
                    'Storage health check after cleanup',
                    null
                ).then(function () {
                    return result;
                });
            });
        }).finally(function () {
            _cleanupInProgress = false;
            _cleanupPromise = null;
        });
        return _cleanupPromise;
    }

    function isSafeCachePath(path) {
        return classifyVfsPath(path).regenerable;
    }

    function canWriteVfs(path, options) {
        var opts = options || {};
        if (!_status.readOnly) return true;
        if (opts.allowReadOnlyWrite) return true;
        if (opts.safeCacheCleanup && isSafeCachePath(path)) return true;
        return false;
    }

    function recordVfsQuotaFailure(name, path, error, retry) {
        _status.lastWriteError = {
            operation: 'vfs.' + name,
            path: String(path || ''),
            message: String(error && error.message || error || 'unknown'),
            quota: true,
            retry: !!retry,
            ts: Date.now()
        };
        dispatch('vfsWriteFailed', clone(_status.lastWriteError));
        _forcedLowReason = 'vfs-quota';
        applyStatus({
            state: 'critical',
            reason: 'vfs-quota',
            lowStorage: true,
            remoteAvailable: getRemoteAvailable()
        }, 'vfs-quota');
    }

    function recoverVfsQuotaFailure(target, original, name, path, args, error) {
        recordVfsQuotaFailure(name, path, error, false);
        return trimSafeCaches({
            aggressive: true,
            automatic: true,
            silent: true,
            skipCheck: true,
            reason: 'vfs-quota-retry'
        }).then(function (cleanup) {
            return Promise.resolve(original.apply(target, args)).then(function (result) {
                var recovered = {
                    operation: 'vfs.' + name,
                    path: String(path || ''),
                    cleanup: cleanup,
                    ts: Date.now()
                };
                if (_forcedLowReason === 'vfs-quota') _forcedLowReason = '';
                _status.lastWriteError = null;
                dispatch('vfsWriteRecovered', recovered);
                setTimeout(function () {
                    checkNow('vfs-write-recovered').catch(function () { return false; });
                }, 0);
                return result;
            }).catch(function (retryError) {
                if (isQuotaLike(retryError)) {
                    recordVfsQuotaFailure(name, path, retryError, true);
                }
                throw retryError;
            });
        });
    }

    function wrapFunction(target, name, pathArgIndex, optionsArgIndex) {
        if (!target || typeof target[name] !== 'function' || target[name].__storageHealthWrapped) return;
        var original = target[name];
        var wrapped = function () {
            var args = Array.prototype.slice.call(arguments);
            var path = pathArgIndex >= 0 ? args[pathArgIndex] : '';
            var options = optionsArgIndex >= 0 ? args[optionsArgIndex] : null;
            if (!canWriteVfs(path, options)) {
                var error = new Error('READ_ONLY_STORAGE_MODE');
                notify('Read-only storage mode blocks local writes.', '#d84315');
                return Promise.reject(error);
            }
            try {
                var result = original.apply(this, args);
                if (result && typeof result.catch === 'function') {
                    var context = this;
                    return result.catch(function (error) {
                        if (
                            isQuotaLike(error) &&
                            !_cleanupInProgress &&
                            !(options && options.safeCacheCleanup)
                        ) {
                            return recoverVfsQuotaFailure(
                                context,
                                original,
                                name,
                                path,
                                args,
                                error
                            );
                        }
                        if (isQuotaLike(error)) recordVfsQuotaFailure(name, path, error, false);
                        throw error;
                    });
                }
                return result;
            } catch (error) {
                if (
                    isQuotaLike(error) &&
                    !_cleanupInProgress &&
                    !(options && options.safeCacheCleanup)
                ) {
                    return recoverVfsQuotaFailure(
                        this,
                        original,
                        name,
                        path,
                        args,
                        error
                    );
                }
                if (isQuotaLike(error)) recordVfsQuotaFailure(name, path, error, false);
                throw error;
            }
        };
        wrapped.__storageHealthWrapped = true;
        wrapped.__storageHealthOriginal = original;
        target[name] = wrapped;
    }

    function wrapVirtualFs() {
        if (_vfsWrapped || !window.virtualFS) return false;
        _vfsWrapped = true;
        wrapFunction(window.virtualFS, 'write', 0, 4);
        wrapFunction(window.virtualFS, 'mkdir', 0, 2);
        wrapFunction(window.virtualFS, 'deleteFile', 0, 1);
        wrapFunction(window.virtualFS, 'deletePermanently', 0, 1);
        wrapFunction(window.virtualFS, 'softDelete', 0, 1);
        wrapFunction(window.virtualFS, 'restoreFromTrash', 0, 1);
        wrapFunction(window.virtualFS, 'updateMetadata', 0, -1);
        wrapFunction(window.virtualFS, 'chmod', 0, -1);
        wrapFunction(window.virtualFS, 'chown', 0, -1);
        wrapFunction(window.virtualFS, 'chgrp', 0, -1);
        if (window.virtualFS.raw) {
            wrapFunction(window.virtualFS.raw, 'write', 0, 4);
            wrapFunction(window.virtualFS.raw, 'mkdir', 0, 2);
            wrapFunction(window.virtualFS.raw, 'deleteFile', 0, 1);
            wrapFunction(window.virtualFS.raw, 'deletePermanently', 0, 1);
            wrapFunction(window.virtualFS.raw, 'updateMetadata', 0, -1);
        }
        return true;
    }

    function openLogin() {
        try {
            if (window.loginManager && typeof window.loginManager.showLoginModal === 'function') {
                window.loginManager.showLoginModal();
                return;
            }
            if (typeof window.showLoginModal === 'function') {
                window.showLoginModal();
                return;
            }
            if (window.loginManager && typeof window.loginManager.initialize === 'function') {
                window.loginManager.initialize();
                return;
            }
        } catch (e) {
            // ignore
        }
        dispatch('storageHealthLoginRequested', clone(_status));
        notify('Open server login to use remote-first storage.', '#607d8b');
    }

    function formatStorageBytes(value) {
        var bytes = Math.max(0, Number(value || 0) || 0);
        if (bytes < 1024) return Math.round(bytes) + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        if (bytes < 1024 * 1024 * 1024) {
            return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
        }
        return (bytes / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
    }

    function renderRecoveryStorageStatus() {
        var target = document.getElementById('rcStorageStatus');
        var button = document.getElementById('rcStorageCleanupBtn');
        var localStorageBlocked = isLocalStorageBlocked();
        if (target) {
            var eviction = _status.eviction && _status.eviction.detected;
            var state = eviction ? 'eviction' : String(_status.state || 'unknown');
            var text = localStorageBlocked
                ? 'Browser localStorage is full'
                : (eviction
                ? ('Storage eviction: ' + (_status.eviction.kind || 'detected'))
                : (_status.availableBytes !== null
                    ? (formatStorageBytes(_status.availableBytes) + ' free' +
                        (_status.persistent === true ? ', protected' : ''))
                    : 'Storage estimate unavailable'));
            target.textContent = text;
            target.setAttribute('data-state', state);
            target.title = eviction
                ? 'Regenerable cache recovery was requested. Protected data was not deleted.'
                : 'Characters, maps, and other user data are protected from automatic cleanup.';
        }
        if (button && !button.disabled) {
            var buttonLabel = button.querySelector('span');
            if (buttonLabel) buttonLabel.textContent = localStorageBlocked ? 'Repair localStorage' : 'Repair storage';
            button.title = localStorageBlocked
                ? 'Free verified browser-local copies and regenerable cache data'
                : 'Repair browser storage without deleting protected files';
        }
        if (button && !button.__storageHealthBound) {
            button.__storageHealthBound = true;
            button.addEventListener('click', function () {
                var blockedNow = isLocalStorageBlocked();
                var buttonLabel = button.querySelector('span');
                button.disabled = true;
                if (buttonLabel) buttonLabel.textContent = 'Repairing...';
                trimSafeCaches({
                    aggressive: true,
                    localStorageOnly: blockedNow,
                    continueWithSafeCachesAfterRepair: blockedNow,
                    skipInventory: true,
                    reason: blockedNow ? 'recovery-center-localstorage' : 'recovery-center'
                }).catch(function (error) {
                    notify(
                        error && error.message ? error.message : 'Storage cleanup failed.',
                        '#c2473e'
                    );
                }).finally(function () {
                    button.disabled = false;
                    renderRecoveryStorageStatus();
                });
            });
        }
    }

    function ensureBannerStyles() {
        if (document.getElementById('vellumosStorageHealthStyles')) return;
        var style = document.createElement('style');
        style.id = 'vellumosStorageHealthStyles';
        style.textContent = [
            '#' + BANNER_ID + '{position:fixed;left:16px;right:16px;bottom:18px;z-index:999999;',
            'background:rgba(18,24,33,.96);color:#fff;border:1px solid rgba(255,193,7,.7);',
            'box-shadow:0 8px 28px rgba(0,0,0,.45);padding:12px 14px;border-radius:8px;',
            'display:flex;gap:12px;align-items:center;font:13px/1.35 system-ui,Segoe UI,sans-serif;}',
            '#' + BANNER_ID + ' .storage-health-text{flex:1;min-width:0;}',
            '#' + BANNER_ID + ' .storage-health-title{font-weight:700;color:#ffd54f;margin-bottom:2px;}',
            '#' + BANNER_ID + ' .storage-health-actions{display:flex;gap:8px;flex-wrap:wrap;}',
            '#' + BANNER_ID + ' button{border:1px solid rgba(255,255,255,.25);background:#263445;color:#fff;',
            'border-radius:5px;padding:6px 10px;cursor:pointer;font:12px system-ui,Segoe UI,sans-serif;}',
            '#' + BANNER_ID + ' button:hover{background:#34506a;}',
            '@media(max-width:720px){#' + BANNER_ID + '{flex-direction:column;align-items:stretch;}',
            '#' + BANNER_ID + ' .storage-health-actions{justify-content:flex-start;}}'
        ].join('');
        document.head.appendChild(style);
    }

    function hideCriticalBanner() {
        var banner = document.getElementById(BANNER_ID);
        if (banner && typeof banner.remove === 'function') banner.remove();
        _bannerShown = false;
    }

    function showCriticalBanner() {
        if (_bannerShown && document.getElementById(BANNER_ID)) return;
        if (!document.body) {
            setTimeout(showCriticalBanner, 50);
            return;
        }
        _bannerShown = true;
        ensureBannerStyles();
        var existing = document.getElementById(BANNER_ID);
        if (existing) existing.remove();
        var el = document.createElement('div');
        el.id = BANNER_ID;
        el.setAttribute('role', 'alert');
        var localStorageBlocked = isLocalStorageBlocked() ||
            String(_status.reason || '').indexOf('localstorage-quota') !== -1;
        var remoteText = _status.remoteAvailable
            ? 'Remote-first mirror is active where available.'
            : 'Remote is not available; use login, trim safe cache, or continue read-only.';
        el.innerHTML =
            '<div class="storage-health-text">' +
                '<div class="storage-health-title">' +
                    (localStorageBlocked ? 'Browser localStorage is full' : 'Low local storage') +
                '</div>' +
                '<div>' + (localStorageBlocked
                    ? 'VellumOS has paused persisted diagnostics. Repair removes traces and only data already verified in IndexedDB.'
                    : 'VellumOS has little browser storage left. ' + remoteText) + '</div>' +
            '</div>' +
            '<div class="storage-health-actions">' +
                '<button type="button" data-action="login">Logg inn</button>' +
                '<button type="button" data-action="trim">' +
                    (localStorageBlocked ? 'Reparer localStorage' : 'Rydd trygg cache') +
                '</button>' +
                '<button type="button" data-action="readonly">Apne read-only</button>' +
                '<button type="button" data-action="dismiss">Skjul</button>' +
            '</div>';
        el.addEventListener('click', function (event) {
            var action = event.target && event.target.getAttribute ? event.target.getAttribute('data-action') : '';
            if (!action) return;
            event.preventDefault();
            if (action === 'login') {
                openLogin();
            } else if (action === 'trim') {
                var button = event.target;
                var originalText = button.textContent;
                button.disabled = true;
                button.textContent = localStorageBlocked ? 'Reparerer...' : 'Rydder...';
                trimSafeCaches({
                    aggressive: true,
                    localStorageOnly: localStorageBlocked,
                    continueWithSafeCachesAfterRepair: localStorageBlocked,
                    skipInventory: true,
                    reason: localStorageBlocked ? 'banner-localstorage-repair' : 'banner-cache-cleanup'
                }).catch(function (error) {
                    notify(
                        error && error.message ? error.message : 'Storage cleanup failed.',
                        '#c2473e'
                    );
                }).finally(function () {
                    button.disabled = false;
                    button.textContent = originalText;
                });
            } else if (action === 'readonly') {
                setReadOnlyMode(true, 'user-selected-read-only');
            } else if (action === 'dismiss') {
                el.remove();
            }
        });
        document.body.appendChild(el);
    }

    function recoverAppStorageWrite(detail) {
        if (_appStorageRecoveryPromise) return _appStorageRecoveryPromise;
        if (!detail) return Promise.resolve({ recovered: false });
        if (
            !window.appStorage ||
            typeof window.appStorage.retryFailedWrites !== 'function'
        ) {
            return Promise.resolve({ recovered: false, unavailable: true });
        }
        var prepareRetry = detail.quota ? trimSafeCaches({
            aggressive: true,
            automatic: true,
            silent: true,
            skipCheck: true,
            reason: 'appstorage-quota-retry'
        }) : Promise.resolve(null);
        _appStorageRecoveryPromise = prepareRetry.then(function (cleanup) {
            return window.appStorage.retryFailedWrites().then(function (result) {
                if (!result || result.ok === false) return {
                    recovered: false,
                    cleanup: cleanup,
                    result: result || null
                };
                if (_forcedLowReason === 'appstorage-quota' || _forcedLowReason === 'appstorage-write-failed') {
                    _forcedLowReason = '';
                }
                _status.lastWriteError = null;
                dispatch('appStorageQuotaRecovered', {
                    cleanup: cleanup,
                    result: clone(result)
                });
                return checkNow('appstorage-write-recovered').then(function () {
                    return {
                        recovered: true,
                        cleanup: cleanup,
                        result: result
                    };
                });
            });
        }).catch(function (error) {
            return {
                recovered: false,
                error: String(error && error.message || error || 'App storage recovery failed')
            };
        }).finally(function () {
            _appStorageRecoveryPromise = null;
        });
        return _appStorageRecoveryPromise;
    }

    function refreshInventoryInBackground(reason) {
        return getStorageInventory({ force: true }).then(function (inventory) {
            return checkEviction(inventory).catch(function () {
                return null;
            }).then(function () {
                dispatch('storageInventoryRefreshed', {
                    reason: String(reason || 'background'),
                    inventory: clone(inventory)
                });
                renderRecoveryStorageStatus();
                return inventory;
            });
        }).catch(function () {
            return null;
        });
    }

    function scheduleDeferredInventoryRefresh(reason) {
        if (_inventoryRefreshTimer || _inventoryPromise) return;
        if (String(getClientBudgets().inventoryMode || '') === 'manual') return;
        _inventoryRefreshTimer = setTimeout(function () {
            _inventoryRefreshTimer = 0;
            var run = function () { refreshInventoryInBackground(reason); };
            if (typeof window.requestIdleCallback === 'function') {
                window.requestIdleCallback(run, { timeout: 30000 });
            } else {
                run();
            }
        }, DEFERRED_INVENTORY_DELAY_MS);
    }

    function scheduleEventCheck(reason) {
        _pendingEventCheckReason = String(reason || 'event');
        if (_eventCheckTimer) return;
        var delayMs = Math.max(
            EVENT_CHECK_DELAY_MS,
            Number(getClientBudgets().eventCheckDelayMs) || 0
        );
        _eventCheckTimer = setTimeout(function () {
            var pendingReason = _pendingEventCheckReason || 'event';
            _eventCheckTimer = 0;
            _pendingEventCheckReason = '';
            checkNow(pendingReason, { lightweight: true }).catch(function () { return false; });
        }, delayMs);
    }

    function installListeners() {
        window.addEventListener('appStorageWriteFailed', function (event) {
            var detail = event && event.detail ? event.detail : {};
            reportClientPressure(detail.quota ? 'storage-quota-error' : 'indexeddb-write-error', detail);
            _status.lastWriteError = clone(detail);
            _forcedLowReason = detail.quota ? 'appstorage-quota' : 'appstorage-write-failed';
            applyStatus({
                state: detail.quota ? 'critical' : 'warning',
                reason: _forcedLowReason,
                lowStorage: true,
                remoteAvailable: getRemoteAvailable()
            }, _forcedLowReason);
            recoverAppStorageWrite(detail);
        });
        window.addEventListener('online', function () { scheduleEventCheck('online'); });
        window.addEventListener('offline', function () { scheduleEventCheck('offline'); });
        window.addEventListener('wsFullySubscribed', function () { scheduleEventCheck('wsFullySubscribed'); });
        window.addEventListener('localUserLogin', function () { scheduleEventCheck('localUserLogin'); });
        window.addEventListener('serverLoginStateChanged', function () { scheduleEventCheck('serverLoginStateChanged'); });
        window.addEventListener('focus', function () { scheduleEventCheck('focus'); });
        window.addEventListener('vellumClientProfileChanged', function () {
            _status.clientProfile = getClientProfile();
            scheduleEventCheck('client-profile');
        });
        window.addEventListener('vellumLocalStoragePressure', function () {
            scheduleEventCheck('localstorage-pressure');
        });
        try {
            if (navigator.serviceWorker && typeof navigator.serviceWorker.addEventListener === 'function') {
                navigator.serviceWorker.addEventListener('message', function (event) {
                    var data = event && event.data || {};
                    var detail = data.details && typeof data.details === 'object' ? data.details : {};
                    if (data.type !== 'vellumos-sw-diagnostic' || data.kind !== 'client-storage-pressure') return;
                    if (!detail.pressureKind) return;
                    reportClientPressure(detail.pressureKind, {
                        source: 'service-worker',
                        operation: String(detail.operation || ''),
                        name: String(detail.name || ''),
                        message: String(detail.message || '').slice(0, 500)
                    });
                });
            }
        } catch (_) {}
        document.addEventListener('visibilitychange', function () {
            if (!document.hidden) scheduleEventCheck('visibility');
        });
    }

    window.storageHealth = {
        version: VERSION,
        getStatus: function () { return clone(_status); },
        checkNow: checkNow,
        getStorageInventory: function (options) {
            var opts = Object.assign({}, options || {});
            if (opts.force === undefined) opts.force = true;
            return getStorageInventory(opts);
        },
        checkEviction: function () {
            return getStorageInventory({ force: true }).then(checkEviction).then(function () {
                return clone(_status.eviction);
            });
        },
        isLowStorageMode: isLowStorageMode,
        enterLowStorageMode: enterLowStorageMode,
        requestPersistentStorage: requestPersistentStorage,
        repairLocalStorage: repairLocalStorage,
        trimSafeCaches: trimSafeCaches,
        isLocalStorageBlocked: isLocalStorageBlocked,
        isReadOnlyMode: function () { return !!_status.readOnly; },
        setReadOnlyMode: setReadOnlyMode,
        canWriteVfs: canWriteVfs,
        classifyVfsPath: classifyVfsPath,
        _test: {
            isQuotaLike: isQuotaLike,
            isLocalStorageBlocked: isLocalStorageBlocked,
            isConstrainedClient: isConstrainedClient,
            getClientProfile: getClientProfile,
            recoverAppStorageWrite: recoverAppStorageWrite,
            protectedSentinelPath: PROTECTED_SENTINEL_PATH,
            safeVfsPrefixes: SAFE_VFS_PREFIXES.slice()
        }
    };

    wrapVirtualFs();
    installListeners();
    if (window.__vellumStorageFailOpen) {
        setReadOnlyMode(true, 'localstorage-fail-open');
    }
    setTimeout(function () {
        renderRecoveryStorageStatus();
        wrapVirtualFs();
        checkNow('startup', { lightweight: true }).then(function () {
            scheduleDeferredInventoryRefresh('startup-idle');
            return requestPersistenceWhenUseful();
        }).catch(function () { return false; });
    }, 250);
})();
