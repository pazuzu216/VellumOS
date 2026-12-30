(function (root) {
    'use strict';

    if (!root || (root.VellumStorageBootstrap && root.VellumStorageBootstrap.version)) return;

    var VERSION = '1.4.0';
    var PROBE_KEY = '__vellumos_local_storage_probe_v1__';
    var RESERVE_PROBE_CHARS = 128 * 1024;
    var FAIL_OPEN_DELAY_MS = 5000;
    var EMERGENCY_CACHE_LIMIT_BYTES = 512 * 1024 * 1024;
    var SAFE_EXACT_KEYS = {
        '__vellumos_mirror_mount_trace__': true,
        '__vellumos_settings_mirror_debug_trace__': true,
        '__vellumos_rooms_debug_trace__': true,
        '__vellumos_server_files_trace__': true,
        '__vellumos_roaming_trace__': true,
        '__vellumos_ui_settings_flow_trace__': true,
        '__vellumos_trace_v1': true,
        'coc_reload_block_trace_v1': true
    };
    var status = {
        checkedAt: 0,
        available: false,
        writable: false,
        quotaExceeded: false,
        recovered: false,
        trimmedKeys: [],
        reclaimedBytes: 0,
        errorName: '',
        errorMessage: '',
        failOpenReleased: false,
        forcedVolatile: false,
        reserveProbeBytes: RESERVE_PROBE_CHARS * 2,
        entryCount: 0,
        estimatedBytes: 0,
        largestEntries: []
    };

    function clone(value) {
        try { return JSON.parse(JSON.stringify(value)); } catch (_) { return value; }
    }

    function describeError(error) {
        return {
            name: String(error && error.name || '').trim(),
            message: String(error && error.message || error || '').trim()
        };
    }

    function isQuotaError(error) {
        var info = describeError(error);
        var text = (info.name + ' ' + info.message).toLowerCase();
        return text.indexOf('quota') !== -1 ||
            text.indexOf('storage') !== -1 && text.indexOf('full') !== -1 ||
            Number(error && error.code) === 22 ||
            Number(error && error.code) === 1014;
    }

    function isSafeRegenerableKey(key) {
        var normalized = String(key || '');
        if (SAFE_EXACT_KEYS[normalized]) return true;
        return /^__vellumos_.*trace/i.test(normalized) ||
            /^(?:coc|tsim|vellum)[._:-].*trace/i.test(normalized);
    }

    function entryBytes(key, value) {
        return (String(key || '').length + String(value || '').length) * 2;
    }

    function sanitizeKey(key) {
        return String(key || '').replace(/[^a-zA-Z0-9._:/-]+/g, '?').slice(0, 100);
    }

    function inspectUsage(storage) {
        var entries = [];
        var total = 0;
        try {
            for (var index = 0; index < storage.length; index += 1) {
                var key = storage.key(index);
                var value = '';
                try { value = storage.getItem(key) || ''; } catch (_) {}
                var bytes = entryBytes(key, value);
                total += bytes;
                entries.push({ key: sanitizeKey(key), bytes: bytes });
            }
        } catch (_) {}
        entries.sort(function (left, right) { return right.bytes - left.bytes; });
        return {
            entryCount: entries.length,
            estimatedBytes: total,
            largestEntries: entries.slice(0, 8)
        };
    }

    function inspectServerLinkedHandouts(storage) {
        var ids = Object.create(null);
        var lists = [];
        ['coc_keeper_handouts', 'coc_player_handouts'].forEach(function (listKey) {
            var raw = '';
            var parsed = null;
            try {
                raw = storage.getItem(listKey) || '';
                parsed = raw ? JSON.parse(raw) : null;
            } catch (_) {
                parsed = null;
            }
            if (!Array.isArray(parsed)) return;
            var changed = false;
            var compacted = parsed.map(function (entry) {
                if (!entry || typeof entry !== 'object') return entry;
                var mode = String(entry.storageMode || '').toLowerCase();
                var hasRemoteSource = !!(entry.serverPath || entry.filePath || entry.fileUrl || entry.publicUrl || entry.serverUrl);
                if (mode.indexOf('server-') !== 0 || !hasRemoteSource || !entry.id) return entry;
                ids[String(entry.id)] = true;
                if (!entry.imageData && !entry.inlineData) return entry;
                var copy = Object.assign({}, entry, { imageData: '', inlineData: '' });
                changed = true;
                return copy;
            });
            lists.push({ key: listKey, raw: raw, value: changed ? JSON.stringify(compacted) : '' });
        });
        return { ids: ids, lists: lists };
    }

    function trimServerLinkedHandoutPreviews(storage) {
        var candidates = [];
        var serverHandouts = inspectServerLinkedHandouts(storage);
        try {
            for (var index = 0; index < storage.length; index += 1) {
                var key = storage.key(index);
                var handoutMatch = String(key || '').match(/^coc_handout_(?:img|data)_(.+)$/);
                var isServerHandoutPreview = !!(handoutMatch && serverHandouts.ids[handoutMatch[1]]);
                if (!isServerHandoutPreview) continue;
                var value = '';
                try { value = storage.getItem(key) || ''; } catch (_) {}
                candidates.push({ key: key, bytes: entryBytes(key, value) });
            }
        } catch (_) {
            return { keys: [], bytes: 0 };
        }
        candidates.sort(function (left, right) { return right.bytes - left.bytes; });
        var removed = [];
        var reclaimed = 0;
        candidates.forEach(function (candidate) {
            try {
                storage.removeItem(candidate.key);
                removed.push(candidate.key);
                reclaimed += candidate.bytes;
            } catch (_) {}
        });
        serverHandouts.lists.forEach(function (list) {
            if (!list.value || list.value.length >= list.raw.length) return;
            try {
                storage.setItem(list.key, list.value);
                reclaimed += (list.raw.length - list.value.length) * 2;
            } catch (_) {}
        });
        return { keys: removed, bytes: reclaimed };
    }

    function trimRegenerableEntries(storage) {
        var serverTrim = trimServerLinkedHandoutPreviews(storage);
        var candidates = [];
        try {
            for (var index = 0; index < storage.length; index += 1) {
                var key = storage.key(index);
                if (!isSafeRegenerableKey(key)) continue;
                var value = '';
                try { value = storage.getItem(key) || ''; } catch (_) {}
                candidates.push({ key: key, bytes: entryBytes(key, value) });
            }
        } catch (_) {
            return serverTrim;
        }
        candidates.sort(function (left, right) { return right.bytes - left.bytes; });
        var removed = serverTrim.keys.slice();
        var reclaimed = serverTrim.bytes;
        candidates.forEach(function (candidate) {
            try {
                storage.removeItem(candidate.key);
                removed.push(candidate.key);
                reclaimed += candidate.bytes;
            } catch (_) {}
        });
        return { keys: removed, bytes: reclaimed };
    }

    function testWrite(storage) {
        var prefix = String(Date.now()) + ':' + Math.random().toString(36).slice(2) + ':';
        var value = prefix + new Array(Math.max(1, RESERVE_PROBE_CHARS - prefix.length + 1)).join('r');
        try {
            storage.setItem(PROBE_KEY, value);
        } finally {
            try { storage.removeItem(PROBE_KEY); } catch (_) {}
        }
    }

    function isForcedVolatileMode() {
        try {
            return new URL(root.location.href).searchParams.get('vellumos_storage_mode') === 'volatile';
        } catch (_) {
            return false;
        }
    }

    function emit() {
        var blocked = !!(status.quotaExceeded && !status.writable);
        root.__vellumDisableLocalStorageDiagnostics = blocked || status.forcedVolatile;
        root.__vellumStorageFailOpen = blocked || status.forcedVolatile;
        root.__vellumLocalStoragePressure = clone(status);
        try {
            root.dispatchEvent(new root.CustomEvent('vellumLocalStoragePressure', {
                detail: clone(status)
            }));
        } catch (_) {}
    }

    function check() {
        var storage = null;
        status.checkedAt = Date.now();
        status.trimmedKeys = [];
        status.reclaimedBytes = 0;
        status.recovered = false;
        status.errorName = '';
        status.errorMessage = '';
        status.forcedVolatile = isForcedVolatileMode();
        status.entryCount = 0;
        status.estimatedBytes = 0;
        status.largestEntries = [];
        try { storage = root.localStorage || null; } catch (accessError) {
            var accessInfo = describeError(accessError);
            status.available = false;
            status.writable = false;
            status.quotaExceeded = isQuotaError(accessError);
            status.errorName = accessInfo.name;
            status.errorMessage = accessInfo.message;
            emit();
            return clone(status);
        }
        if (!storage) {
            status.available = false;
            status.writable = false;
            status.quotaExceeded = false;
            emit();
            return clone(status);
        }
        status.available = true;
        var proactiveTrim = trimServerLinkedHandoutPreviews(storage);
        status.trimmedKeys = proactiveTrim.keys;
        status.reclaimedBytes = proactiveTrim.bytes;
        status.recovered = proactiveTrim.keys.length > 0 || proactiveTrim.bytes > 0;
        try {
            testWrite(storage);
            status.writable = true;
            status.quotaExceeded = false;
            emit();
            return clone(status);
        } catch (firstError) {
            var firstInfo = describeError(firstError);
            status.writable = false;
            status.quotaExceeded = isQuotaError(firstError);
            status.errorName = firstInfo.name;
            status.errorMessage = firstInfo.message;
            if (!status.quotaExceeded) {
                emit();
                return clone(status);
        }
    }

        var trimmed = trimRegenerableEntries(storage);
        status.trimmedKeys = status.trimmedKeys.concat(trimmed.keys);
        status.reclaimedBytes += trimmed.bytes;
        try {
            testWrite(storage);
            status.writable = true;
            status.recovered = true;
            status.errorName = '';
            status.errorMessage = '';
        } catch (retryError) {
            var retryInfo = describeError(retryError);
            status.writable = false;
            status.quotaExceeded = status.quotaExceeded || isQuotaError(retryError);
            status.errorName = retryInfo.name;
            status.errorMessage = retryInfo.message;
        }
        if (!status.writable) {
            var usage = inspectUsage(storage);
            status.entryCount = usage.entryCount;
            status.estimatedBytes = usage.estimatedBytes;
            status.largestEntries = usage.largestEntries;
        }
        emit();
        return clone(status);
    }

    function storageEstimate() {
        try {
            if (root.navigator && root.navigator.storage && typeof root.navigator.storage.estimate === 'function') {
                return root.navigator.storage.estimate().catch(function () { return null; });
            }
        } catch (_) {}
        return Promise.resolve(null);
    }

    function cacheBytesFromEstimate(estimate) {
        var details = estimate && estimate.usageDetails;
        var bytes = details && Number(details.caches);
        return isFinite(bytes) && bytes >= 0 ? bytes : null;
    }

    function reportEmergencyCacheRecovery(result) {
        try {
            if (typeof root.fetch !== 'function' || !root.location || root.location.protocol === 'file:') return;
            var journeyId = 'storage_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12);
            root.fetch('/api/vellumos/journey-event', {
                method: 'POST',
                credentials: 'same-origin',
                keepalive: true,
                headers: { 'X-TSim-Request': '1', 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    journeyId: journeyId,
                    stage: 'browser-storage-cleanup-completed',
                    outcome: result && result.failed ? 'failed' : 'ok',
                    code: result && result.failed ? 'BROWSER_CACHE_CLEANUP_FAILED' : 'BROWSER_CACHE_CLEANUP_COMPLETED',
                    detail: JSON.stringify({
                        cacheBytesBefore: result && result.cacheBytesBefore,
                        cacheBytesAfter: result && result.cacheBytesAfter,
                        deletedCount: result && result.deletedCount,
                        failedCount: result && result.failedCount,
                        enumerationError: result && result.enumerationError || ''
                    })
                })
            }).catch(function () {});
        } catch (_) {}
    }

    function startEmergencyCacheRecovery() {
        var result = {
            checkedAt: Date.now(),
            triggered: false,
            cacheBytesBefore: null,
            cacheBytesAfter: null,
            deletedCount: 0,
            failedCount: 0,
            enumerationError: '',
            failed: false
        };
        return storageEstimate().then(function (before) {
            result.cacheBytesBefore = cacheBytesFromEstimate(before);
            if (result.cacheBytesBefore === null || result.cacheBytesBefore <= EMERGENCY_CACHE_LIMIT_BYTES) {
                return result;
            }
            result.triggered = true;
            if (!root.caches || typeof root.caches.keys !== 'function' || typeof root.caches.delete !== 'function') {
                result.failed = true;
                result.enumerationError = 'CacheStorage unavailable';
                return result;
            }
            return root.caches.keys().catch(function (error) {
                result.enumerationError = String(error && error.message || error || 'Cache enumeration failed');
                return [];
            }).then(function (names) {
                return Promise.all((names || []).map(function (name) {
                    return root.caches.delete(name).then(function (deleted) {
                        if (deleted) result.deletedCount += 1;
                        else result.failedCount += 1;
                    }).catch(function () {
                        result.failedCount += 1;
                    });
                }));
            }).then(function () {
                return new Promise(function (resolve) { root.setTimeout(resolve, 250); });
            }).then(storageEstimate).then(function (after) {
                result.cacheBytesAfter = cacheBytesFromEstimate(after);
                result.failed = !!result.enumerationError || result.failedCount > 0 ||
                    (result.cacheBytesAfter !== null && result.cacheBytesAfter >= result.cacheBytesBefore);
                return result;
            });
        }).catch(function (error) {
            result.failed = true;
            result.enumerationError = String(error && error.message || error || 'Emergency cache cleanup failed');
            return result;
        }).then(function (finalResult) {
            root.__vellumEmergencyCacheRecoveryStatus = clone(finalResult);
            if (finalResult.triggered && root.VellumStorageBootstrap && typeof root.VellumStorageBootstrap.retry === 'function') {
                try { root.VellumStorageBootstrap.retry(); } catch (_) {}
            }
            if (finalResult.triggered) reportEmergencyCacheRecovery(finalResult);
            try {
                root.dispatchEvent(new root.CustomEvent('vellumEmergencyCacheRecoveryCompleted', {
                    detail: clone(finalResult)
                }));
            } catch (_) {}
            return finalResult;
        });
    }

    function scheduleFailOpen() {
        if (!status.quotaExceeded || status.writable || typeof root.setTimeout !== 'function') return;
        root.setTimeout(function () {
            if (!status.quotaExceeded || status.writable || !root.document) return;
            var splash = root.document.getElementById('splash-screen');
            if (!splash || splash.style.display === 'none') return;
            status.failOpenReleased = true;
            root.__vellumStorageFailOpen = true;
            try {
                splash.classList.add('fade-out');
                root.setTimeout(function () { splash.style.display = 'none'; }, 250);
            } catch (_) {
                splash.style.display = 'none';
            }
            emit();
        }, FAIL_OPEN_DELAY_MS);
    }

    root.VellumStorageBootstrap = Object.freeze({
        version: VERSION,
        getStatus: function () { return clone(status); },
        retry: function () {
            var next = check();
            scheduleFailOpen();
            return next;
        },
        isQuotaError: isQuotaError,
        isSafeRegenerableKey: isSafeRegenerableKey,
        trimRegenerableEntries: trimRegenerableEntries,
        inspectUsage: function () {
            try { return clone(inspectUsage(root.localStorage)); } catch (_) {
                return { entryCount: 0, estimatedBytes: 0, largestEntries: [] };
            }
        }
    });

    check();
    root.__vellumEmergencyCacheRecovery = startEmergencyCacheRecovery();
    scheduleFailOpen();
})(typeof window !== 'undefined' ? window : self);
