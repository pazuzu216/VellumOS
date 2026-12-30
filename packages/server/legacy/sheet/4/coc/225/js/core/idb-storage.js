// ===== IDB-STORAGE: IndexedDB-backed localStorage replacement =====
// Write-through cache: synchronous reads from in-memory Map,
// async writes to IndexedDB. Drop-in replacement for localStorage API.
//
// Bootstrap: Sync phase copies localStorage into Map on script load.
// Async phase opens IndexedDB and syncs. On first run, migrates
// localStorage data into IDB. On subsequent runs, IDB is source of truth.
//
// Per-user namespacing: setUser(username) prefixes all non-global keys
// with "username/". getItem falls back to unprefixed key for migration.

(function () {
    'use strict';

    var DB_NAME = 'coc_app_storage';
    var DB_VERSION = 1;
    var STORE_NAME = 'kv';
    var MIGRATED_KEY = '__idb_migrated__';
    var IDB_WRITE_TIMEOUT_MS = 30000;
    var IDB_STARTUP_TIMEOUT_MS = 3000;

    // In-memory cache — seeded synchronously from localStorage
    var _cache = new Map();
    var _db = null;
    var _readyResolve = null;
    var _readyPromise = new Promise(function (resolve) { _readyResolve = resolve; });
    var _idbAvailable = true;
    var _pendingWrites = [];
    var _volatile = false;
    var _lastWriteError = null;
    var _lastWriteFailureAt = 0;
    var _writeFailureCount = 0;
    var _lastWriteRecoveryAt = 0;
    var _writeRecoveryCount = 0;
    var _retryFailedWritesPromise = null;
    var _failedWriteTargets = new Map();
    var _fullRecoveryRequired = false;
    var _clearRecoveryRequired = false;
    var _persistedKeys = new Set();
    var _lastLocalStorageRelease = null;
    var _failOpenAtInit = false;
    var _lastInitError = null;

    // --- Per-user namespace ---
    var _userPrefix = ''; // '' = global (no user logged in)

    // Keys with these prefixes are NEVER namespaced (always global)
    var GLOBAL_PREFIXES = [
        'coc_os_',            // OS user database and session
        'coc_login_',         // Server login credentials
        'coc_rooms_',         // Shared room definitions/registry fallback
        'coc_theme_',         // Shared theme/icon settings across browsers
        'coc_wallpaper_',     // Shared wallpaper settings across browsers
        'coc_installed_apps', // System-wide app registry
        'coc_app_store_',     // App store config/cache
        '__idb_'              // Internal migration flags
    ];

    var GLOBAL_EXACT_KEYS = [
        'coc_active_room_id',
        'coc_active_room_state',
        'coc_default_room_id',
        'coc_selected_system'
    ];

    // These keys are appStorage-owned but older builds may have left a full,
    // identical bootstrap copy in localStorage after migration to IndexedDB.
    var BACKED_LOCAL_STORAGE_PREFIXES = [
        'coc_os_',
        'coc_login_',
        'coc_rooms_',
        'coc_theme_',
        'coc_wallpaper_',
        'coc_installed_apps',
        'coc_app_store_'
    ];
    var PRESERVED_BOOTSTRAP_KEYS = {
        'coc_os_session': true,
        'coc_selected_system': true,
        'coc_theme_boot_branding_snapshot': true
    };

    function _isGlobalKey(key) {
        for (var j = 0; j < GLOBAL_EXACT_KEYS.length; j++) {
            if (key === GLOBAL_EXACT_KEYS[j]) return true;
        }
        for (var i = 0; i < GLOBAL_PREFIXES.length; i++) {
            if (key.indexOf(GLOBAL_PREFIXES[i]) === 0) return true;
        }
        return false;
    }

    function _resolveKey(key) {
        if (!_userPrefix || _isGlobalKey(key)) return key;
        return _userPrefix + key;
    }

    function _describeError(error) {
        if (!error) return { name: '', message: 'unknown', code: '' };
        return {
            name: String(error.name || '').trim(),
            message: String(error.message || error || 'unknown').trim(),
            code: error.code !== undefined ? String(error.code) : ''
        };
    }

    function _isQuotaError(error) {
        var info = _describeError(error);
        var haystack = (info.name + ' ' + info.message + ' ' + info.code).toLowerCase();
        return haystack.indexOf('quota') !== -1 ||
            haystack.indexOf('disk') !== -1 ||
            haystack.indexOf('unknownerror') !== -1;
    }

    function _recordWriteFailure(operation, key, error) {
        var info = _describeError(error);
        var normalizedOperation = String(operation || 'write').trim() || 'write';
        var normalizedKey = key === undefined || key === null ? '' : String(key);
        _volatile = true;
        _lastWriteFailureAt = Date.now();
        _writeFailureCount += 1;
        if (normalizedKey && normalizedKey !== '*' && normalizedOperation !== 'clear') {
            _failedWriteTargets.set(normalizedKey, normalizedOperation === 'delete' ? 'delete' : 'put');
        } else {
            _fullRecoveryRequired = true;
            if (normalizedOperation === 'clear') _clearRecoveryRequired = true;
        }
        _lastWriteError = {
            operation: normalizedOperation,
            key: normalizedKey,
            name: info.name,
            message: info.message,
            code: info.code,
            quota: _isQuotaError(error),
            ts: _lastWriteFailureAt
        };
        try {
            window.dispatchEvent(new CustomEvent('appStorageWriteFailed', {
                detail: Object.assign({}, _lastWriteError)
            }));
        } catch (e) {
            // ignore
        }
    }

    function _recordInitFailure(error) {
        var info = _describeError(error);
        _lastInitError = {
            name: info.name,
            message: info.message,
            code: info.code,
            quota: _isQuotaError(error),
            ts: Date.now()
        };
        try {
            window.dispatchEvent(new CustomEvent('appStorageInitFailed', {
                detail: Object.assign({}, _lastInitError)
            }));
        } catch (e) {
            // ignore
        }
    }

    function _isReadOnlyStorageMode() {
        try {
            return !!window.__vellumStorageFailOpen ||
                !!(window.storageHealth && typeof window.storageHealth.isReadOnlyMode === 'function' && window.storageHealth.isReadOnlyMode());
        } catch (e) {
            return !!window.__vellumStorageFailOpen;
        }
    }

    // --- Phase 1: Synchronous seed from localStorage ---
    // This runs immediately so IIFEs in later scripts get correct data.
    try {
        for (var i = 0; i < localStorage.length; i++) {
            var k = localStorage.key(i);
            if (k !== null) {
                _cache.set(k, localStorage.getItem(k));
            }
        }
    } catch (e) {
        // localStorage may be unavailable (private browsing, etc.)
    }

    // --- Bootstrap user prefix from saved session (sync) ---
    // Must happen BEFORE any other script reads settings.
    try {
        var _sessionRaw = _cache.get('coc_os_session');
        if (_sessionRaw) {
            var _sess = JSON.parse(_sessionRaw);
            if (_sess && _sess.username) {
                _userPrefix = _sess.username + '/';
            }
        }
    } catch (e) { /* no session or parse error — stay global */ }

    // --- IndexedDB helpers ---

    function _openDB() {
        return new Promise(function (resolve, reject) {
            if (!window.indexedDB) {
                _idbAvailable = false;
                _volatile = true;
                return reject(new Error('IndexedDB not available'));
            }
            var settled = false;
            var req = indexedDB.open(DB_NAME, DB_VERSION);
            var timeoutId = setTimeout(function () {
                if (settled) return;
                settled = true;
                reject(new Error('IndexedDB open timed out after ' + IDB_STARTUP_TIMEOUT_MS + 'ms'));
            }, IDB_STARTUP_TIMEOUT_MS);
            req.onupgradeneeded = function (e) {
                var db = e.target.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME, { keyPath: 'key' });
                }
            };
            req.onsuccess = function (e) {
                if (settled) {
                    try { e.target.result.close(); } catch (_) {}
                    return;
                }
                settled = true;
                clearTimeout(timeoutId);
                resolve(e.target.result);
            };
            req.onerror = function (e) {
                if (settled) return;
                settled = true;
                clearTimeout(timeoutId);
                _idbAvailable = false;
                _volatile = true;
                reject(e.target.error);
            };
            req.onblocked = function () {
                if (settled) return;
                settled = true;
                clearTimeout(timeoutId);
                reject(new Error('IndexedDB open was blocked'));
            };
        });
    }

    function _loadAll(db) {
        return new Promise(function (resolve, reject) {
            var tx = db.transaction(STORE_NAME, 'readonly');
            var store = tx.objectStore(STORE_NAME);
            var req = store.getAll();
            var settled = false;
            var timeoutId = setTimeout(function () {
                if (settled) return;
                settled = true;
                try { tx.abort(); } catch (_) {}
                reject(new Error('IndexedDB startup read timed out after ' + IDB_STARTUP_TIMEOUT_MS + 'ms'));
            }, IDB_STARTUP_TIMEOUT_MS);
            req.onsuccess = function () {
                if (settled) return;
                settled = true;
                clearTimeout(timeoutId);
                resolve(req.result || []);
            };
            req.onerror = function () {
                if (settled) return;
                settled = true;
                clearTimeout(timeoutId);
                reject(req.error);
            };
        });
    }

    function _trackTx(tx, meta) {
        var info = meta || {};
        var p = new Promise(function (resolve) {
            var settled = false;
            var timeoutId = setTimeout(function () {
                if (settled) return;
                var error = new Error('IndexedDB transaction timed out after ' + IDB_WRITE_TIMEOUT_MS + 'ms');
                _recordWriteFailure(info.operation || 'tx', info.key || '', error);
                finish(false);
                try { tx.abort(); } catch (e) { /* Transaction may already be inactive. */ }
            }, IDB_WRITE_TIMEOUT_MS);

            function finish(result) {
                if (settled) return;
                settled = true;
                clearTimeout(timeoutId);
                resolve(result);
            }

            tx.oncomplete = function () { finish(true); };
            tx.onerror = function (event) {
                if (settled) return;
                var error = (event && event.target && event.target.error) || tx.error || new Error('IndexedDB transaction error');
                _recordWriteFailure(info.operation || 'tx', info.key || '', error);
                finish(false);
            };
            tx.onabort = function (event) {
                if (settled) return;
                var error = (event && event.target && event.target.error) || tx.error || new Error('IndexedDB transaction aborted');
                _recordWriteFailure(info.operation || 'tx', info.key || '', error);
                finish(false);
            };
        });
        _pendingWrites.push(p);
        p.then(function () {
            var idx = _pendingWrites.indexOf(p);
            if (idx !== -1) _pendingWrites.splice(idx, 1);
        });
        return p;
    }

    function _putItem(key, value) {
        if (!_db) {
            if (!_idbAvailable) _recordWriteFailure('put', key, new Error('IndexedDB unavailable'));
            return;
        }
        try {
            var tx = _db.transaction(STORE_NAME, 'readwrite');
            var tracked = _trackTx(tx, { operation: 'put', key: key });
            tx.objectStore(STORE_NAME).put({ key: key, value: value });
            tracked.then(function (ok) {
                if (ok) _persistedKeys.add(key);
            });
            return tracked;
        } catch (e) {
            _recordWriteFailure('put', key, e);
        }
    }

    function _deleteItem(key) {
        if (!_db) {
            if (!_idbAvailable) _recordWriteFailure('delete', key, new Error('IndexedDB unavailable'));
            return;
        }
        try {
            var tx = _db.transaction(STORE_NAME, 'readwrite');
            var tracked = _trackTx(tx, { operation: 'delete', key: key });
            tx.objectStore(STORE_NAME).delete(key);
            tracked.then(function (ok) {
                if (ok) _persistedKeys.delete(key);
            });
        } catch (e) {
            _recordWriteFailure('delete', key, e);
        }
    }

    function _clearStore() {
        if (!_db) {
            if (!_idbAvailable) _recordWriteFailure('clear', '', new Error('IndexedDB unavailable'));
            return;
        }
        try {
            var tx = _db.transaction(STORE_NAME, 'readwrite');
            var tracked = _trackTx(tx, { operation: 'clear', key: '' });
            tx.objectStore(STORE_NAME).clear();
            tracked.then(function (ok) {
                if (ok) _persistedKeys.clear();
            });
        } catch (e) {
            _recordWriteFailure('clear', '', e);
        }
    }

    // --- One-time migration: move legacy unprefixed keys into user namespace ---
    function _migrateUnprefixedKeys() {
        var migKey = '__idb_user_ns_migrated__';
        if (_cache.get(migKey)) return; // already done
        if (!_userPrefix) return;       // no user logged in yet

        var keys = [];
        _cache.forEach(function (value, key) {
            if (_isGlobalKey(key)) return;     // skip system keys
            if (key.indexOf('/') !== -1) return; // already namespaced
            keys.push({ key: key, value: value });
        });

        for (var i = 0; i < keys.length; i++) {
            var nsKey = _userPrefix + keys[i].key;
            // Copy to user namespace if not already there
            if (!_cache.has(nsKey)) {
                _cache.set(nsKey, keys[i].value);
                _putItem(nsKey, keys[i].value);
            }
            // Remove unprefixed copy from cache, IDB, AND localStorage
            _cache.delete(keys[i].key);
            _deleteItem(keys[i].key);
            try { localStorage.removeItem(keys[i].key); } catch (e) {}
        }

        _cache.set(migKey, 'true');
        _putItem(migKey, 'true');
    }

    // --- One-time migration: move legacy user-namespaced shared keys to global ---
    function _migrateNamespacedSharedKeysToGlobal() {
        var migKey = '__idb_shared_global_migrated__';
        if (_cache.get(migKey)) return;

        var keysToMigrate = [];
        _cache.forEach(function (value, key) {
            var slash = key.indexOf('/');
            if (slash < 0) return;
            var tail = key.substring(slash + 1);
            if (!_isGlobalKey(tail)) return;
            keysToMigrate.push({ rawKey: key, globalKey: tail, value: value });
        });

        if (keysToMigrate.length === 0) {
            _cache.set(migKey, 'true');
            _putItem(migKey, 'true');
            return;
        }

        for (var i = 0; i < keysToMigrate.length; i++) {
            var entry = keysToMigrate[i];
            if (!_cache.has(entry.globalKey)) {
                _cache.set(entry.globalKey, entry.value);
                _putItem(entry.globalKey, entry.value);
            }
            _cache.delete(entry.rawKey);
            _deleteItem(entry.rawKey);
            try { localStorage.removeItem(entry.rawKey); } catch (eRemove) {}
        }

        _cache.set(migKey, 'true');
        _putItem(migKey, 'true');
    }

    // Purge stale unprefixed non-global keys from the in-memory cache.
    // On each page load the sync phase re-seeds cache from localStorage.
    // After migration, unprefixed copies were deleted from IDB but may
    // still linger in localStorage.  Without this purge the getItem
    // fallback returns stale values for users who have no saved settings.
    function _purgeStaleFromCache() {
        if (!_cache.get('__idb_user_ns_migrated__')) return;
        var stale = [];
        _cache.forEach(function (v, k) {
            if (!_isGlobalKey(k) && k.indexOf('/') === -1) stale.push(k);
        });
        for (var i = 0; i < stale.length; i++) {
            _cache.delete(stale[i]);
            try { localStorage.removeItem(stale[i]); } catch (e) {}
        }
    }

    // --- Phase 2: Async IndexedDB init ---

    function _initAsync() {
        var emergencyRecovery = window.__vellumEmergencyCacheRecovery;
        if (emergencyRecovery && typeof emergencyRecovery.then === 'function') {
            Promise.resolve(emergencyRecovery).catch(function () { return null; }).then(function () {
                var bootstrap = window.VellumStorageBootstrap;
                if (bootstrap && typeof bootstrap.retry === 'function') {
                    try { bootstrap.retry(); } catch (_) {}
                }
                _initAfterEmergencyRecovery();
            });
            return;
        }
        _initAfterEmergencyRecovery();
    }

    function _initAfterEmergencyRecovery() {
        // localStorage and IndexedDB have separate failure modes. Even when the
        // synchronous localStorage probe failed, IndexedDB may contain the only
        // persisted room and app registry, so it must still be opened.
        _failOpenAtInit = _isReadOnlyStorageMode();
        _openDB().then(function (db) {
            _db = db;
            return _loadAll(db);
        }).then(function (entries) {
            if (entries.length > 0) {
                // IDB has data — it is the source of truth.
                // Merge: IDB entries override localStorage-seeded cache.
                for (var i = 0; i < entries.length; i++) {
                    _persistedKeys.add(entries[i].key);
                    _cache.set(entries[i].key, entries[i].value);
                }
            } else if (_cache.size > 0) {
                // First run: IDB is empty, cache has localStorage data.
                // Bulk-copy cache into IDB (migration).
                _bulkWrite();
            }
            // Re-check user prefix now that IDB data is in cache
            // (sync bootstrap may have missed it if session was only in IDB)
            if (!_userPrefix) {
                try {
                    var sessRaw = _cache.get('coc_os_session');
                    if (sessRaw) {
                        var sess = JSON.parse(sessRaw);
                        if (sess && sess.username) {
                            _userPrefix = sess.username + '/';
                        }
                    }
                } catch (e) { /* ignore */ }
            }
            // One-time migration: move unprefixed non-global keys into
            // the current user's namespace so new users get clean defaults.
            _migrateUnprefixedKeys();
            // One-time migration: promote legacy shared keys from user namespace
            // into the global namespace now that these settings are shared.
            _migrateNamespacedSharedKeysToGlobal();
            // Purge stale unprefixed non-global keys from cache.
            _purgeStaleFromCache();

            _readyResolve();
            _scheduleLocalStoragePressureRecovery();
        }).catch(function (error) {
            // IDB failed — continue with in-memory cache (localStorage fallback)
            if (!_db) _idbAvailable = false;
            _volatile = true;
            _recordInitFailure(error || new Error('IndexedDB init failed'));
            _readyResolve();
        });
    }

    function _bulkWrite() {
        if (!_db) return;
        try {
            var tx = _db.transaction(STORE_NAME, 'readwrite');
            var keys = [];
            var tracked = _trackTx(tx, { operation: 'bulkWrite', key: '*' });
            var store = tx.objectStore(STORE_NAME);
            _cache.forEach(function (value, key) {
                keys.push(key);
                store.put({ key: key, value: value });
            });
            tracked.then(function (ok) {
                if (!ok) return;
                keys.forEach(function (key) { _persistedKeys.add(key); });
            });
        } catch (e) {
            _recordWriteFailure('bulkWrite', '*', e);
        }
    }

    function _isBackedLocalStorageKey(key) {
        if (PRESERVED_BOOTSTRAP_KEYS[key]) return false;
        for (var exactIndex = 0; exactIndex < GLOBAL_EXACT_KEYS.length; exactIndex++) {
            if (key === GLOBAL_EXACT_KEYS[exactIndex]) return true;
        }
        for (var prefixIndex = 0; prefixIndex < BACKED_LOCAL_STORAGE_PREFIXES.length; prefixIndex++) {
            if (key.indexOf(BACKED_LOCAL_STORAGE_PREFIXES[prefixIndex]) === 0) return true;
        }
        return false;
    }

    function _releaseBackedLocalStorageCopiesNow(options) {
        var opts = options || {};
        var minimumBytes = Math.max(0, Number(opts.minimumBytes || 1024) || 0);
        var targetBytes = Math.max(minimumBytes, Number(opts.targetBytes || (768 * 1024)) || 0);
        var candidates = [];
        var storage = null;
        var result = {
            reason: String(opts.reason || 'localstorage-pressure'),
            removedKeys: [],
            reclaimedBytes: 0,
            verifiedBackups: true,
            protectedDataDeleted: 0,
            unavailable: false
        };

        if (!_db || !_idbAvailable || !_persistedKeys.size) {
            result.unavailable = true;
            return result;
        }
        try { storage = window.localStorage || null; } catch (_) { storage = null; }
        if (!storage) {
            result.unavailable = true;
            return result;
        }

        try {
            for (var index = 0; index < storage.length; index++) {
                var key = storage.key(index);
                if (!key || !_persistedKeys.has(key) || !_isBackedLocalStorageKey(key)) continue;
                var localValue = storage.getItem(key);
                if (localValue === null || _cache.get(key) !== localValue) continue;
                var bytes = (String(key).length + String(localValue).length) * 2;
                if (bytes < minimumBytes) continue;
                candidates.push({ key: key, bytes: bytes });
            }
        } catch (_) {
            result.unavailable = true;
            return result;
        }

        candidates.sort(function (left, right) { return right.bytes - left.bytes; });
        for (var candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
            var candidate = candidates[candidateIndex];
            try {
                storage.removeItem(candidate.key);
                result.removedKeys.push(candidate.key);
                result.reclaimedBytes += candidate.bytes;
            } catch (_) {}
            if (result.reclaimedBytes >= targetBytes) break;
        }
        _lastLocalStorageRelease = Object.assign({ finishedAt: Date.now() }, result);
        return result;
    }

    function _releaseBackedLocalStorageCopies(options) {
        return _readyPromise.then(function () {
            return Promise.all(_pendingWrites.slice());
        }).then(function () {
            return _releaseBackedLocalStorageCopiesNow(options);
        });
    }

    function _scheduleLocalStoragePressureRecovery() {
        var bootstrap = window.VellumStorageBootstrap;
        if (!bootstrap || typeof bootstrap.getStatus !== 'function') return;
        var status = bootstrap.getStatus();
        if (!status || !status.quotaExceeded || status.writable) return;
        setTimeout(function () {
            _releaseBackedLocalStorageCopies({
                reason: 'idb-ready-localstorage-pressure',
                minimumBytes: 1024,
                targetBytes: 1024 * 1024
            }).then(function (release) {
                var next = typeof bootstrap.retry === 'function' ? bootstrap.retry() : status;
                try {
                    window.dispatchEvent(new CustomEvent('vellumLocalStorageBackupsReleased', {
                        detail: { release: release, status: next }
                    }));
                } catch (_) {}
            });
        }, 0);
    }

    function _retryFailedWrites() {
        if (_retryFailedWritesPromise) return _retryFailedWritesPromise;
        if (!_lastWriteError) {
            return Promise.resolve({ ok: true, retried: false, entries: 0 });
        }
        if (!_db || !_idbAvailable) {
            return Promise.resolve({
                ok: false,
                retried: false,
                entries: 0,
                error: 'IndexedDB unavailable'
            });
        }
        var targets = [];
        if (_fullRecoveryRequired) {
            if (_clearRecoveryRequired) targets.push({ key: '', operation: 'clear' });
            _cache.forEach(function (_value, key) {
                targets.push({ key: key, operation: 'put' });
            });
        } else {
            _failedWriteTargets.forEach(function (operation, key) {
                targets.push({
                    key: key,
                    operation: _cache.has(key) && operation !== 'delete' ? 'put' : 'delete'
                });
            });
        }
        if (!targets.length && _lastWriteError && _lastWriteError.key && _lastWriteError.key !== '*') {
            targets.push({
                key: _lastWriteError.key,
                operation: _cache.has(_lastWriteError.key) ? 'put' : 'delete'
            });
        }

        function retryTarget(target) {
            return new Promise(function (resolve, reject) {
                var tx;
                var settled = false;
                function fail(event, fallbackMessage) {
                    if (settled) return;
                    settled = true;
                    var error = event && event.target && event.target.error ||
                        tx && tx.error ||
                        new Error(fallbackMessage);
                    _recordWriteFailure(target.operation, target.key, error);
                    reject(error);
                }
                try {
                    tx = _db.transaction(STORE_NAME, 'readwrite');
                    var store = tx.objectStore(STORE_NAME);
                    if (target.operation === 'clear') store.clear();
                    else if (target.operation === 'delete') store.delete(target.key);
                    else store.put({ key: target.key, value: _cache.get(target.key) });
                } catch (error) {
                    _recordWriteFailure(target.operation, target.key, error);
                    reject(error);
                    return;
                }
                tx.oncomplete = function () {
                    if (settled) return;
                    settled = true;
                    _failedWriteTargets.delete(target.key);
                    resolve(true);
                };
                tx.onerror = function (event) {
                    fail(event, 'IndexedDB recovery transaction error for ' + target.key);
                };
                tx.onabort = function (event) {
                    fail(event, 'IndexedDB recovery transaction aborted for ' + target.key);
                };
            });
        }

        _retryFailedWritesPromise = targets.reduce(function (promise, target) {
            return promise.then(function () { return retryTarget(target); });
        }, Promise.resolve()).then(function () {
            _fullRecoveryRequired = false;
            _clearRecoveryRequired = false;
            _lastWriteError = null;
            _lastWriteRecoveryAt = Date.now();
            _writeRecoveryCount += 1;
            _volatile = false;
            try {
                window.dispatchEvent(new CustomEvent('appStorageWriteRecovered', {
                    detail: {
                        entries: targets.length,
                        ts: _lastWriteRecoveryAt
                    }
                }));
            } catch (e) {
                // ignore
            }
            return { ok: true, retried: true, entries: targets.length };
        }).finally(function () {
            _retryFailedWritesPromise = null;
        });
        return _retryFailedWritesPromise;
    }

    // Start async init immediately
    _initAsync();

    // --- Public API (localStorage-compatible + user namespacing) ---

    var appStorage = {
        getItem: function (key) {
            var resolved = _resolveKey(key);
            var val = _cache.get(resolved);
            // Fallback: if user-prefixed key not found, try unprefixed (migration/defaults)
            if (val === undefined && resolved !== key) {
                val = _cache.get(key);
            }
            return val !== undefined ? val : null;
        },

        setItem: function (key, value) {
            var resolved = _resolveKey(key);
            var str = String(value);
            _cache.set(resolved, str);
            if (_isReadOnlyStorageMode() || (!_db && !_idbAvailable)) {
                _volatile = true;
                return;
            }
            _putItem(resolved, str);
        },

        setItemDurable: function (key, value) {
            return _readyPromise.then(function () {
                if (_isReadOnlyStorageMode() || !_db || !_idbAvailable) throw new Error('STORAGE_NOT_DURABLE');
                var resolved = _resolveKey(key), str = String(value);
                _cache.set(resolved, str);
                return Promise.resolve(_putItem(resolved, str)).then(function (ok) {
                    if (ok !== true) throw new Error('STORAGE_NOT_DURABLE');
                    return true;
                });
            });
        },

        removeItem: function (key) {
            var resolved = _resolveKey(key);
            _cache.delete(resolved);
            if (_isReadOnlyStorageMode() || (!_db && !_idbAvailable)) {
                _volatile = true;
                return;
            }
            _deleteItem(resolved);
        },

        clear: function () {
            _cache.clear();
            if (_isReadOnlyStorageMode() || (!_db && !_idbAvailable)) {
                _volatile = true;
                return;
            }
            _clearStore();
        },

        key: function (index) {
            var keys = Array.from(_cache.keys());
            return index >= 0 && index < keys.length ? keys[index] : null;
        },

        get length() {
            return _cache.size;
        },

        // Async: resolves when IDB is fully initialized
        get ready() {
            return _readyPromise;
        },

        // Check if IDB backend is active
        get idbActive() {
            return _idbAvailable && _db !== null;
        },

        get volatile() {
            return !!_volatile;
        },

        getDiagnostics: function () {
            return {
                dbName: DB_NAME,
                storeName: STORE_NAME,
                idbActive: _idbAvailable && _db !== null,
                idbAvailable: !!_idbAvailable,
                volatile: !!_volatile,
                pendingWrites: _pendingWrites.length,
                cacheEntries: _cache.size,
                user: this.getUser(),
                lastWriteError: _lastWriteError ? Object.assign({}, _lastWriteError) : null,
                lastWriteFailureAt: _lastWriteFailureAt,
                writeFailureCount: _writeFailureCount,
                lastWriteRecoveryAt: _lastWriteRecoveryAt,
                writeRecoveryCount: _writeRecoveryCount,
                recoveryPending: !!_retryFailedWritesPromise,
                failOpenAtInit: !!_failOpenAtInit,
                lastInitError: _lastInitError ? Object.assign({}, _lastInitError) : null,
                backedLocalStorageKeys: _persistedKeys.size,
                lastLocalStorageRelease: _lastLocalStorageRelease
                    ? Object.assign({}, _lastLocalStorageRelease)
                    : null
            };
        },

        retryFailedWrites: _retryFailedWrites,
        releaseBackedLocalStorageCopies: _releaseBackedLocalStorageCopies,

        // --- User namespace API ---

        /**
         * Set the active user namespace. All non-global keys will be
         * prefixed with "username/". Pass '' or null to clear.
         */
        setUser: function (username) {
            _userPrefix = username ? (username + '/') : '';
        },

        /**
         * Get the current namespace username, or null if global.
         */
        getUser: function () {
            if (!_userPrefix) return null;
            return _userPrefix.slice(0, -1); // strip trailing '/'
        },

        /**
         * Wait for all pending IDB writes to complete.
         * Use before page reload to ensure data is persisted.
         */
        flush: function () {
            if (_pendingWrites.length === 0) return Promise.resolve();
            return Promise.all(_pendingWrites.slice());
        }
    };

    window.appStorage = appStorage;

    // Listen for user login/logout events to set namespace automatically
    window.addEventListener('localUserLogin', function (e) {
        if (e.detail && e.detail.username) {
            _userPrefix = e.detail.username + '/';
        }
    });
    window.addEventListener('localUserLogout', function () {
        _userPrefix = '';
    });
})();
