(function () {
    'use strict';

    var DB_NAME = 'coc_mirror_mounts';
    var DB_VERSION = 1;
    var STORE_ROOTS = 'roots';
    var STORE_MANIFEST = 'manifest';
    var STORE_DIRTY = 'dirty';
    var CACHE_BASE = '.mirror-cache/mounts';
    var MANAGER_APP_ID = 'mirror-mount';
    var FLUSH_DEBOUNCE_MS = 1200;
    var MANIFEST_REVALIDATE_INTERVAL_MS = 3000;
    var BULK_FILE_THRESHOLD_BYTES = 8 * 1024 * 1024;
    var AGE_BOOST_INTERVAL_MS = 15000;
    var AGE_BOOST_BYTES = 2 * 1024 * 1024;
    var DEFAULT_GLOBAL_CACHE_BUDGET_BYTES = 512 * 1024 * 1024;
    var DEFAULT_RESERVED_FREE_BYTES = 128 * 1024 * 1024;
    var FAILED_RETRY_DELAY_MS = 20000;
    var DEBUG_TRACE_KEY = '__vellumos_mirror_mount_trace__';
    var DEBUG_TRACE_LIMIT = 240;
    var ROOT_PRIORITY_LEVELS = [
        { value: 20, label: 'Background' },
        { value: 50, label: 'Normal' },
        { value: 80, label: 'High' },
        { value: 100, label: 'Critical' }
    ];

    var _db = null;
    var _roots = {};
    var _refreshPromises = {};
    var _flushPromises = {};
    var _scheduledFlushes = {};
    var _flushSchedulerTimer = null;
    var _flushSchedulerRunning = false;
    var _flushSchedulerActiveRoot = '';
    var _providersRegistered = {};
    var _bootPromise = null;
    var _activeDownloadCount = 0;
    var _activeUploadCount = 0;
    var _lastActivityAt = 0;
    var _remoteFirstMode = false;
    var _remoteFirstReason = '';

    function normalizePath(path) {
        if (!path || typeof path !== 'string') return '';
        var normalized = path.replace(/\\/g, '/').replace(/\/+/g, '/');
        if (normalized.charAt(0) === '/') normalized = normalized.substring(1);
        if (normalized.length > 0 && normalized.charAt(normalized.length - 1) === '/') {
            normalized = normalized.substring(0, normalized.length - 1);
        }
        return normalized;
    }

    function rootToCacheId(rootPath) {
        return normalizePath(rootPath).replace(/[^a-zA-Z0-9._-]+/g, '_');
    }

    function parentPath(path) {
        var normalized = normalizePath(path);
        if (!normalized) return '';
        var idx = normalized.lastIndexOf('/');
        return idx >= 0 ? normalized.slice(0, idx) : '';
    }

    function fileName(path) {
        var normalized = normalizePath(path);
        if (!normalized) return '';
        var idx = normalized.lastIndexOf('/');
        return idx >= 0 ? normalized.slice(idx + 1) : normalized;
    }

    function startsWithPath(path, prefix) {
        var normalizedPath = normalizePath(path);
        var normalizedPrefix = normalizePath(prefix);
        if (!normalizedPath || !normalizedPrefix) return false;
        return normalizedPath === normalizedPrefix || normalizedPath.indexOf(normalizedPrefix + '/') === 0;
    }

    function relativePathFromRoot(rootPath, fullPath) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedPath = normalizePath(fullPath);
        if (!normalizedRoot || !normalizedPath) return '';
        if (normalizedPath === normalizedRoot) return '';
        if (normalizedPath.indexOf(normalizedRoot + '/') !== 0) return '';
        return normalizedPath.slice(normalizedRoot.length + 1);
    }

    function compareRoots(a, b) {
        return String(b || '').length - String(a || '').length;
    }

    function inferMimeType(path) {
        var name = fileName(path).toLowerCase();
        var dot = name.lastIndexOf('.');
        var ext = dot >= 0 ? name.slice(dot) : '';
        switch (ext) {
            case '.txt': return 'text/plain';
            case '.json': return 'application/json';
            case '.js':
            case '.mjs':
            case '.cjs': return 'application/javascript';
            case '.css': return 'text/css';
            case '.html':
            case '.htm': return 'text/html';
            case '.svg': return 'image/svg+xml';
            case '.png': return 'image/png';
            case '.jpg':
            case '.jpeg': return 'image/jpeg';
            case '.gif': return 'image/gif';
            case '.webp': return 'image/webp';
            case '.md': return 'text/markdown';
            case '.xml': return 'application/xml';
            case '.csv': return 'text/csv';
            default: return 'application/octet-stream';
        }
    }

    function toUiStoragePath(vfsPath) {
        var normalized = normalizePath(vfsPath);
        var canonical = '';
        try {
            if (window.storagePaths && typeof window.storagePaths.canonicalizeVfsPath === 'function') {
                canonical = window.storagePaths.canonicalizeVfsPath(normalized, { allowHidden: true }) || '';
            }
        } catch (e) {
            canonical = '';
        }
        var display = canonical || normalized;
        return String(display || '')
            .replace(/^home:\//i, 'main:/')
            .replace(/^server:\//i, 'remote:/');
    }

    function nowIso() {
        return new Date().toISOString();
    }

    function readTrace() {
        try {
            var raw = window.localStorage ? window.localStorage.getItem(DEBUG_TRACE_KEY) : '';
            if (!raw) return [];
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    }

    function writeTrace(entries) {
        try {
            if (!window.localStorage) return;
            window.localStorage.setItem(DEBUG_TRACE_KEY, JSON.stringify((entries || []).slice(-DEBUG_TRACE_LIMIT)));
        } catch (e) {
            // ignore
        }
    }

    function trace(stage, details) {
        try {
            if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
                window.__vellumTrace.push('mirror-mount', stage, details || {});
            }
        } catch (e) {
            // ignore
        }
        var entry = {
            ts: Date.now(),
            iso: nowIso(),
            stage: String(stage || '').trim() || 'unknown'
        };
        if (details && typeof details === 'object') {
            Object.keys(details).forEach(function (key) {
                entry[key] = details[key];
            });
        }
        var entries = readTrace();
        entries.push(entry);
        writeTrace(entries);
        return entry;
    }

    function emitMirrorStatusChanged(reason, details) {
        try {
            window.dispatchEvent(new CustomEvent('mirrorStatusChanged', {
                detail: Object.assign({
                    ts: Date.now(),
                    reason: String(reason || '').trim() || 'update',
                    activeDownloads: _activeDownloadCount,
                    activeUploads: _activeUploadCount,
                    lastActivityAt: _lastActivityAt
                }, details || {})
            }));
        } catch (e) {
            // ignore
        }
    }

    function isRemoteFirstMode() {
        if (_remoteFirstMode) return true;
        try {
            return !!(window.storageHealth && typeof window.storageHealth.isLowStorageMode === 'function' && window.storageHealth.isLowStorageMode());
        } catch (e) {
            return false;
        }
    }

    function getRemoteFirstReason() {
        if (_remoteFirstReason) return _remoteFirstReason;
        try {
            var status = window.storageHealth && typeof window.storageHealth.getStatus === 'function'
                ? window.storageHealth.getStatus()
                : null;
            if (status && status.reason) return String(status.reason);
        } catch (e) {
            // ignore
        }
        return '';
    }

    function setRemoteFirstMode(enabled, reason) {
        var next = !!enabled;
        var previous = _remoteFirstMode;
        _remoteFirstMode = next;
        _remoteFirstReason = next ? (String(reason || 'remote-first').trim() || 'remote-first') : '';
        if (previous !== next) {
            trace('remote-first:set', {
                enabled: next,
                reason: _remoteFirstReason
            });
            emitMirrorStatusChanged('remote-first', {
                remoteFirst: next,
                remoteFirstReason: _remoteFirstReason
            });
        }
        return {
            enabled: _remoteFirstMode,
            reason: _remoteFirstReason
        };
    }

    function bumpMirrorActivity(kind, delta, details) {
        var normalizedKind = String(kind || '').trim().toLowerCase();
        var nextDelta = Number(delta) || 0;
        if (!nextDelta) return;
        if (normalizedKind === 'download') {
            _activeDownloadCount = Math.max(0, _activeDownloadCount + nextDelta);
        } else if (normalizedKind === 'upload') {
            _activeUploadCount = Math.max(0, _activeUploadCount + nextDelta);
        } else {
            return;
        }
        _lastActivityAt = Date.now();
        emitMirrorStatusChanged(normalizedKind + ':' + (nextDelta > 0 ? 'start' : 'done'), details);
    }

    function openDb() {
        if (_db) return Promise.resolve(_db);
        return new Promise(function (resolve, reject) {
            var req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = function (event) {
                var db = event.target.result;
                if (!db.objectStoreNames.contains(STORE_ROOTS)) {
                    db.createObjectStore(STORE_ROOTS, { keyPath: 'rootPath' });
                }
                if (!db.objectStoreNames.contains(STORE_MANIFEST)) {
                    var manifestStore = db.createObjectStore(STORE_MANIFEST, { keyPath: 'id' });
                    manifestStore.createIndex('byRootPath', 'rootPath', { unique: false });
                    manifestStore.createIndex('byParentKey', 'parentKey', { unique: false });
                }
                if (!db.objectStoreNames.contains(STORE_DIRTY)) {
                    var dirtyStore = db.createObjectStore(STORE_DIRTY, { keyPath: 'id', autoIncrement: true });
                    dirtyStore.createIndex('byRootPath', 'rootPath', { unique: false });
                    dirtyStore.createIndex('byRootStatus', ['rootPath', 'status'], { unique: false });
                }
            };
            req.onsuccess = function (event) {
                _db = event.target.result;
                resolve(_db);
            };
            req.onerror = function () {
                reject(new Error('Failed to open mirror mount database'));
            };
        });
    }

    function runTransaction(storeNames, mode, worker) {
        return openDb().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(storeNames, mode);
                var result;
                try {
                    result = worker(tx);
                } catch (error) {
                    reject(error);
                    return;
                }
                tx.oncomplete = function () {
                    resolve(result);
                };
                tx.onerror = function () {
                    reject(new Error('Mirror mount database transaction failed'));
                };
                tx.onabort = function () {
                    reject(new Error('Mirror mount database transaction aborted'));
                };
            });
        });
    }

    function cacheRootPath(rootPath) {
        return CACHE_BASE + '/' + rootToCacheId(rootPath);
    }

    function cachePathFor(rootPath, relPath) {
        var base = cacheRootPath(rootPath);
        var rel = normalizePath(relPath);
        return rel ? (base + '/' + rel) : base;
    }

    function getServerMirrorPath(rootPath) {
        var normalized = normalizePath(rootPath);
        if (!normalized) return '';
        return 'appdata/coc/mirror/d/' + normalized;
    }

    function isDeprecatedPublicHtmlMirrorRoot(rootPath) {
        return /^home\/[^/]+\/public_html(?:\/|$)/i.test(normalizePath(rootPath));
    }

    function defaultPinnedFiles(rootPath) {
        var normalized = normalizePath(rootPath);
        if (normalized === 'system/etc') return ['users.json', 'shadow.json', 'groups.json'];
        if (normalized === 'system/settings') return ['_appsettings.json'];
        if (normalized === 'system/rooms') return ['_registry.json'];
        if (normalized === 'system/app-store') return ['_registry.json'];
        return [];
    }

    function shouldAutoFlush(mode, autoSync) {
        var normalizedMode = String(mode || '').trim().toLowerCase();
        return normalizedMode === 'push' || normalizedMode === 'bidirectional';
    }

    function isPushCapableRoot(root) {
        if (!root) return false;
        return shouldAutoFlush(root.mode, root.autoSync);
    }

    function defaultRootPriority(rootPath) {
        var normalizedRoot = normalizePath(rootPath);
        if (normalizedRoot === 'system/settings') return 100;
        if (normalizedRoot === 'system/etc') return 90;
        if (normalizedRoot === 'system/rooms') return 85;
        if (normalizedRoot === 'system/app-store') return 75;
        if (/^home\/[^/]+\/\.config(?:\/|$)/i.test(normalizedRoot)) return 70;
        if (/^home\/[^/]+\/Desktop(?:\/|$)/i.test(normalizedRoot)) return 50;
        if (/^home\/[^/]+\/Documents(?:\/|$)/i.test(normalizedRoot)) return 45;
        if (/^home\/[^/]+\/Downloads(?:\/|$)/i.test(normalizedRoot)) return 40;
        if (/^home\/[^/]+\/Music(?:\/|$)/i.test(normalizedRoot)) return 40;
        if (/^home\/[^/]+\/Pictures(?:\/|$)/i.test(normalizedRoot)) return 40;
        if (/^home\/[^/]+\/Videos(?:\/|$)/i.test(normalizedRoot)) return 35;
        return 50;
    }

    function defaultRootCacheBudget(rootPath) {
        var normalizedRoot = normalizePath(rootPath);
        if (/^system\/(?:settings|etc|rooms|app-store)(?:\/|$)/i.test(normalizedRoot)) return 64 * 1024 * 1024;
        if (/^home\/[^/]+\/\.config(?:\/|$)/i.test(normalizedRoot)) return 96 * 1024 * 1024;
        if (/^home\/[^/]+\/(?:Desktop|Documents|Downloads)(?:\/|$)/i.test(normalizedRoot)) return 128 * 1024 * 1024;
        if (/^home\/[^/]+\/(?:Music|Pictures|Videos)(?:\/|$)/i.test(normalizedRoot)) return 192 * 1024 * 1024;
        return 96 * 1024 * 1024;
    }

    function defaultMaxAutoCacheFileBytes(rootPath) {
        var normalizedRoot = normalizePath(rootPath);
        if (/^system\/(?:settings|etc|rooms|app-store)(?:\/|$)/i.test(normalizedRoot)) return 8 * 1024 * 1024;
        if (/^home\/[^/]+\/\.config(?:\/|$)/i.test(normalizedRoot)) return 16 * 1024 * 1024;
        if (/^home\/[^/]+\/(?:Desktop|Documents|Downloads)(?:\/|$)/i.test(normalizedRoot)) return 24 * 1024 * 1024;
        if (/^home\/[^/]+\/(?:Music|Pictures|Videos)(?:\/|$)/i.test(normalizedRoot)) return 8 * 1024 * 1024;
        return 16 * 1024 * 1024;
    }

    function normalizePriority(value, rootPath, fallbackValue) {
        var fallback = Number(fallbackValue);
        if (!isFinite(fallback)) fallback = defaultRootPriority(rootPath);
        var numeric = Number(value);
        if (!isFinite(numeric)) return fallback;
        numeric = Math.round(numeric);
        if (numeric < 0) numeric = 0;
        if (numeric > 100) numeric = 100;
        return numeric;
    }

    function getPriorityLabel(value) {
        var numeric = normalizePriority(value, '', 50);
        if (numeric >= 90) return 'Critical';
        if (numeric >= 70) return 'High';
        if (numeric >= 40) return 'Normal';
        return 'Background';
    }

    function getNextPriorityValue(value) {
        var numeric = normalizePriority(value, '', 50);
        for (var i = 0; i < ROOT_PRIORITY_LEVELS.length; i += 1) {
            if (ROOT_PRIORITY_LEVELS[i].value === numeric) {
                return ROOT_PRIORITY_LEVELS[(i + 1) % ROOT_PRIORITY_LEVELS.length].value;
            }
        }
        for (var j = 0; j < ROOT_PRIORITY_LEVELS.length; j += 1) {
            if (numeric < ROOT_PRIORITY_LEVELS[j].value) {
                return ROOT_PRIORITY_LEVELS[j].value;
            }
        }
        return ROOT_PRIORITY_LEVELS[0].value;
    }

    function normalizeRootConfig(rootPath, options, existing) {
        var normalizedRoot = normalizePath(rootPath);
        var opts = options || {};
        var current = existing || _roots[normalizedRoot] || null;
        var mode = String(opts.mode || (current && current.mode) || 'pull').trim().toLowerCase();
        var autoSync = typeof opts.autoSync === 'boolean' ? opts.autoSync : !!(current && current.autoSync);
        var allowPush = shouldAutoFlush(mode, autoSync);
        var requestedAutoFlush = typeof opts.autoFlush === 'boolean' ? opts.autoFlush : (current ? !!current.autoFlush : allowPush);
        var autoFlush = allowPush ? requestedAutoFlush : false;
        var priority = normalizePriority(
            opts.priority,
            normalizedRoot,
            current && current.priority
        );
        var cacheBudgetBytes = Number(opts.cacheBudgetBytes);
        if (!isFinite(cacheBudgetBytes) || cacheBudgetBytes <= 0) {
            cacheBudgetBytes = Number(current && current.cacheBudgetBytes) || defaultRootCacheBudget(normalizedRoot);
        }
        var maxAutoCacheFileBytes = Number(opts.maxAutoCacheFileBytes);
        if (!isFinite(maxAutoCacheFileBytes) || maxAutoCacheFileBytes <= 0) {
            maxAutoCacheFileBytes = Number(current && current.maxAutoCacheFileBytes) || defaultMaxAutoCacheFileBytes(normalizedRoot);
        }
        return {
            rootPath: normalizedRoot,
            enabled: true,
            mode: mode,
            autoSync: autoSync,
            autoFlush: autoFlush,
            priority: priority,
            cacheBudgetBytes: cacheBudgetBytes,
            maxAutoCacheFileBytes: maxAutoCacheFileBytes,
            remoteAuthoritative: true,
            serverPath: getServerMirrorPath(normalizedRoot),
            excludes: Array.isArray(opts.excludes) ? opts.excludes.slice() : (current && Array.isArray(current.excludes) ? current.excludes.slice() : []),
            pinnedFiles: Array.isArray(opts.pinnedFiles) ? opts.pinnedFiles.slice() : (current && Array.isArray(current.pinnedFiles) && current.pinnedFiles.length ? current.pinnedFiles.slice() : defaultPinnedFiles(normalizedRoot)),
            manifestRevision: Number(opts.manifestRevision || (current && current.manifestRevision) || 0) || 0,
            lastRefreshAt: Number((current && current.lastRefreshAt) || 0) || 0,
            lastFlushAt: Number((current && current.lastFlushAt) || 0) || 0,
            lastSync: Number((current && current.lastSync) || 0) || 0,
            lastError: String((opts.lastError !== undefined ? opts.lastError : (current && current.lastError)) || ''),
            subscribed: !!(current && current.subscribed)
        };
    }

    function buildMirrorConfig(root) {
        return {
            enabled: true,
            serverPath: root.serverPath || getServerMirrorPath(root.rootPath),
            lastSync: Number(root.lastSync) || 0,
            mode: root.mode || 'pull',
            autoSync: !!root.autoSync,
            autoFlush: !!root.autoFlush,
            priority: normalizePriority(root.priority, root.rootPath, defaultRootPriority(root.rootPath)),
            priorityLabel: getPriorityLabel(root.priority),
            cacheBudgetBytes: Number(root.cacheBudgetBytes) || defaultRootCacheBudget(root.rootPath),
            maxAutoCacheFileBytes: Number(root.maxAutoCacheFileBytes) || defaultMaxAutoCacheFileBytes(root.rootPath),
            globalCacheBudgetBytes: DEFAULT_GLOBAL_CACHE_BUDGET_BYTES,
            reservedFreeBytes: DEFAULT_RESERVED_FREE_BYTES,
            remoteAuthoritative: true,
            remoteFirst: isRemoteFirstMode(),
            remoteFirstReason: getRemoteFirstReason()
        };
    }

    function getRoot(rootPath) {
        return _roots[normalizePath(rootPath)] || null;
    }

    function shouldRevalidateManifest(root) {
        if (!root || !root.enabled || !root.remoteAuthoritative) return false;
        var mode = String(root.mode || 'pull').trim().toLowerCase();
        if (mode !== 'pull' && mode !== 'bidirectional' && !root.autoSync) return false;
        var lastRefreshAt = Number(root.lastRefreshAt) || 0;
        if (!lastRefreshAt) return true;
        return (Date.now() - lastRefreshAt) >= MANIFEST_REVALIDATE_INTERVAL_MS;
    }

    function putRootRecord(root) {
        var normalizedRoot = normalizePath(root && root.rootPath);
        if (!normalizedRoot) return Promise.resolve(false);
        var record = Object.assign({}, root, { rootPath: normalizedRoot });
        _roots[normalizedRoot] = record;
        return runTransaction([STORE_ROOTS], 'readwrite', function (tx) {
            tx.objectStore(STORE_ROOTS).put(record);
            return true;
        });
    }

    function deleteRootRecord(rootPath) {
        var normalizedRoot = normalizePath(rootPath);
        delete _roots[normalizedRoot];
        return runTransaction([STORE_ROOTS], 'readwrite', function (tx) {
            tx.objectStore(STORE_ROOTS).delete(normalizedRoot);
            return true;
        });
    }

    function loadAllRoots() {
        return runTransaction([STORE_ROOTS], 'readonly', function (tx) {
            var req = tx.objectStore(STORE_ROOTS).getAll();
            return new Promise(function (resolve) {
                req.onsuccess = function () { resolve(req.result || []); };
                req.onerror = function () { resolve([]); };
            });
        }).then(function (result) {
            return Promise.resolve(result);
        });
    }

    function manifestId(rootPath, relPath) {
        return normalizePath(rootPath) + '::' + normalizePath(relPath);
    }

    function parentKey(rootPath, parentRelPath) {
        return normalizePath(rootPath) + '::' + normalizePath(parentRelPath || '');
    }

    function isPinnedFile(rootPath, relPath) {
        var root = getRoot(rootPath);
        var normalizedRel = normalizePath(relPath);
        return !!(root && Array.isArray(root.pinnedFiles) && root.pinnedFiles.indexOf(normalizedRel) >= 0);
    }

    function deriveCacheState(rootPath, relPath, entry) {
        var normalizedState = String(entry && entry.cacheState || '').trim().toLowerCase();
        var failed = !!(entry && entry.failed) || normalizedState === 'failed';
        var dirty = !!(entry && entry.dirty) || normalizedState === 'dirty';
        var remoteOnly = !!(entry && entry.remoteOnly) || normalizedState === 'remote-only';
        var cached = !!(entry && entry.cached) || normalizedState === 'cached' || normalizedState === 'pinned';
        var pinned = isPinnedFile(rootPath, relPath);
        if (failed) return 'failed';
        if (dirty) return 'dirty';
        if (pinned && cached) return 'pinned';
        if (remoteOnly) return 'remote-only';
        if (cached) return 'cached';
        return 'manifest-only';
    }

    function normalizeManifestEntry(rootPath, entry) {
        var normalizedRoot = normalizePath(rootPath);
        var relPath = normalizePath(entry && entry.relPath || '');
        var normalized = {
            id: manifestId(normalizedRoot, relPath),
            rootPath: normalizedRoot,
            relPath: relPath,
            parentKey: parentKey(normalizedRoot, parentPath(relPath)),
            name: String(entry && entry.name || fileName(relPath) || '').trim(),
            isDir: !!(entry && entry.isDir),
            size: Number(entry && entry.size || 0) || 0,
            modified: Number(entry && entry.modified || 0) || 0,
            lastAccessed: Number(entry && entry.lastAccessed || entry && entry.modified || 0) || 0,
            mimeType: String(entry && entry.mimeType || inferMimeType(relPath)).trim() || 'application/octet-stream',
            cached: !!(entry && entry.cached),
            dirty: !!(entry && entry.dirty),
            failed: !!(entry && entry.failed),
            remoteOnly: !!(entry && entry.remoteOnly),
            cacheManifestRevision: Number(entry && entry.cacheManifestRevision || 0) || 0
        };
        normalized.cacheState = deriveCacheState(normalizedRoot, relPath, normalized);
        return normalized;
    }

    function buildEntryMap(entries) {
        var map = {};
        (entries || []).forEach(function (entry) {
            if (!entry || !entry.relPath) return;
            map[normalizePath(entry.relPath)] = normalizeManifestEntry(entry.rootPath || '', entry);
        });
        return map;
    }

    function mergeIncomingManifestEntry(rootPath, incomingEntry, existingEntry, dirtyEntry, incomingManifestRevision) {
        var normalizedRoot = normalizePath(rootPath);
        var relPath = normalizePath(incomingEntry && incomingEntry.relPath);
        if (dirtyEntry && String(dirtyEntry.op || 'put').trim().toLowerCase() === 'delete') {
            return null;
        }
        var next = Object.assign({}, incomingEntry || {});
        var nextManifestRevision = Number(incomingManifestRevision || 0) || 0;
        var preserveCached = !!(existingEntry &&
            existingEntry.cached &&
            Number(existingEntry.modified || 0) === Number(next.modified || 0) &&
            Number(existingEntry.size || 0) === Number(next.size || 0) &&
            (!nextManifestRevision || Number(existingEntry.cacheManifestRevision || 0) === nextManifestRevision));
        next.cached = preserveCached;
        next.remoteOnly = !!(existingEntry && existingEntry.remoteOnly);
        next.cacheManifestRevision = preserveCached ? nextManifestRevision : 0;
        next.lastAccessed = Number(existingEntry && existingEntry.lastAccessed || next.lastAccessed || next.modified || 0) || 0;
        next.dirty = false;
        next.failed = false;
        if (dirtyEntry) {
            next.dirty = true;
            next.failed = String(dirtyEntry.status || 'pending') === 'failed';
            next.cached = true;
            next.remoteOnly = false;
            next.cacheManifestRevision = 0;
            next.lastAccessed = Date.now();
            if (dirtyEntry.meta && typeof dirtyEntry.meta === 'object') {
                if (dirtyEntry.meta.mimeType) next.mimeType = String(dirtyEntry.meta.mimeType).trim() || next.mimeType;
                if (typeof dirtyEntry.meta.modified !== 'undefined') next.modified = Number(dirtyEntry.meta.modified) || next.modified;
                if (typeof dirtyEntry.meta.size !== 'undefined') next.size = Number(dirtyEntry.meta.size) || 0;
                if (typeof dirtyEntry.meta.isDir === 'boolean') next.isDir = dirtyEntry.meta.isDir;
            }
        }
        return normalizeManifestEntry(normalizedRoot, next);
    }

    function buildManifestEntryFromDirty(rootPath, dirtyEntry, existingEntry) {
        var normalizedRoot = normalizePath(rootPath);
        if (!dirtyEntry || String(dirtyEntry.op || 'put').trim().toLowerCase() === 'delete') return null;
        var relPath = normalizePath(dirtyEntry.relPath);
        var next = {
            rootPath: normalizedRoot,
            relPath: relPath,
            name: fileName(relPath),
            isDir: !!(dirtyEntry.meta && dirtyEntry.meta.isDir) || !!(existingEntry && existingEntry.isDir),
            size: Number(dirtyEntry.meta && dirtyEntry.meta.size || (existingEntry && existingEntry.size) || 0) || 0,
            modified: Number(dirtyEntry.meta && dirtyEntry.meta.modified || (existingEntry && existingEntry.modified) || Date.now()) || Date.now(),
            lastAccessed: Date.now(),
            mimeType: String(dirtyEntry.meta && dirtyEntry.meta.mimeType || (existingEntry && existingEntry.mimeType) || inferMimeType(relPath)).trim() || 'application/octet-stream',
            cached: true,
            dirty: true,
            failed: String(dirtyEntry.status || 'pending') === 'failed',
            remoteOnly: false
        };
        return normalizeManifestEntry(normalizedRoot, next);
    }

    function isHiddenByDeleteOverlay(relPath, dirtyMap) {
        var normalizedRel = normalizePath(relPath);
        return Object.keys(dirtyMap || {}).some(function (key) {
            var dirtyEntry = dirtyMap[key];
            if (!dirtyEntry || String(dirtyEntry.op || 'put').trim().toLowerCase() !== 'delete') return false;
            var normalizedDelete = normalizePath(dirtyEntry.relPath);
            if (!normalizedDelete) return false;
            return normalizedRel === normalizedDelete || normalizedRel.indexOf(normalizedDelete + '/') === 0;
        });
    }

    function mergeManifestEntries(rootPath, incomingEntries, existingEntries, dirtyEntries, incomingManifestRevision) {
        var normalizedRoot = normalizePath(rootPath);
        var existingMap = buildEntryMap(existingEntries || []);
        var dirtyMap = {};
        coalesceDirtyEntries(dirtyEntries || [], { includeFailed: true }).forEach(function (entry) {
            dirtyMap[normalizePath(entry.relPath)] = entry;
        });
        var mergedMap = {};
        (incomingEntries || []).forEach(function (entry) {
            var normalizedIncoming = normalizeManifestEntry(normalizedRoot, entry || {});
            var relPath = normalizePath(normalizedIncoming.relPath);
            if (!relPath) return;
            if (isHiddenByDeleteOverlay(relPath, dirtyMap)) return;
            var merged = mergeIncomingManifestEntry(normalizedRoot, normalizedIncoming, existingMap[relPath] || null, dirtyMap[relPath] || null, incomingManifestRevision);
            if (merged) mergedMap[relPath] = merged;
        });
        Object.keys(dirtyMap).forEach(function (relPath) {
            if (mergedMap[relPath]) return;
            var overlayEntry = buildManifestEntryFromDirty(normalizedRoot, dirtyMap[relPath], existingMap[relPath] || null);
            if (overlayEntry) mergedMap[relPath] = overlayEntry;
        });
        return Object.keys(mergedMap).map(function (relPath) {
            return mergedMap[relPath];
        });
    }

    function replaceManifest(rootPath, entries, options) {
        var normalizedRoot = normalizePath(rootPath);
        var opts = options || {};
        var incomingManifestRevision = Number(opts.manifestRevision || 0) || 0;
        return Promise.all([
            getAllManifestEntries(normalizedRoot),
            getDirtyEntries(normalizedRoot)
        ]).then(function (parts) {
            var list = mergeManifestEntries(normalizedRoot, Array.isArray(entries) ? entries : [], parts[0] || [], parts[1] || [], incomingManifestRevision);
            return runTransaction([STORE_MANIFEST], 'readwrite', function (tx) {
            var store = tx.objectStore(STORE_MANIFEST);
            var index = store.index('byRootPath');
            var cursorReq = index.openCursor(normalizedRoot);
            cursorReq.onsuccess = function (event) {
                var cursor = event.target.result;
                if (cursor) {
                    cursor.delete();
                    cursor.continue();
                } else {
                    for (var i = 0; i < list.length; i += 1) {
                        store.put(list[i]);
                    }
                }
            };
            return list;
        });
        });
    }

    function getManifestEntriesForParent(rootPath, parentRelPath) {
        var normalizedRoot = normalizePath(rootPath);
        var key = parentKey(normalizedRoot, parentRelPath || '');
        return runTransaction([STORE_MANIFEST], 'readonly', function (tx) {
            var req = tx.objectStore(STORE_MANIFEST).index('byParentKey').getAll(key);
            return new Promise(function (resolve) {
                req.onsuccess = function () { resolve(req.result || []); };
                req.onerror = function () { resolve([]); };
            });
        }).then(function (result) {
            return Promise.resolve(result);
        });
    }

    function getAllManifestEntries(rootPath) {
        var normalizedRoot = normalizePath(rootPath);
        return runTransaction([STORE_MANIFEST], 'readonly', function (tx) {
            var req = tx.objectStore(STORE_MANIFEST).index('byRootPath').getAll(normalizedRoot);
            return new Promise(function (resolve) {
                req.onsuccess = function () { resolve(req.result || []); };
                req.onerror = function () { resolve([]); };
            });
        }).then(function (result) {
            return Promise.resolve(result);
        });
    }

    function getManifestEntry(rootPath, relPath) {
        var id = manifestId(rootPath, relPath);
        return runTransaction([STORE_MANIFEST], 'readonly', function (tx) {
            var req = tx.objectStore(STORE_MANIFEST).get(id);
            return new Promise(function (resolve) {
                req.onsuccess = function () { resolve(req.result || null); };
                req.onerror = function () { resolve(null); };
            });
        }).then(function (result) {
            return Promise.resolve(result);
        });
    }

    function putManifestEntry(rootPath, entry) {
        var normalized = normalizeManifestEntry(rootPath, entry || {});
        return runTransaction([STORE_MANIFEST], 'readwrite', function (tx) {
            tx.objectStore(STORE_MANIFEST).put(normalized);
            return normalized;
        });
    }

    function deleteManifestEntry(rootPath, relPath) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        return runTransaction([STORE_MANIFEST], 'readwrite', function (tx) {
            var store = tx.objectStore(STORE_MANIFEST);
            store.delete(manifestId(normalizedRoot, normalizedRel));
            var prefix = normalizedRel ? (normalizedRel + '/') : '';
            var indexReq = store.index('byRootPath').openCursor(normalizedRoot);
            indexReq.onsuccess = function (event) {
                var cursor = event.target.result;
                if (!cursor) return;
                var value = cursor.value || {};
                var rel = String(value.relPath || '');
                if (prefix && rel.indexOf(prefix) === 0) {
                    cursor.delete();
                }
                cursor.continue();
            };
            return true;
        });
    }

    function getDirtyEntries(rootPath) {
        var normalizedRoot = normalizePath(rootPath);
        return runTransaction([STORE_DIRTY], 'readonly', function (tx) {
            var req = tx.objectStore(STORE_DIRTY).index('byRootPath').getAll(normalizedRoot);
            return new Promise(function (resolve) {
                req.onsuccess = function () { resolve(req.result || []); };
                req.onerror = function () { resolve([]); };
            });
        }).then(function (result) {
            return Promise.resolve(result);
        });
    }

    function addDirtyEntry(rootPath, op, relPath, meta) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        return runTransaction([STORE_DIRTY], 'readwrite', function (tx) {
            tx.objectStore(STORE_DIRTY).add({
                rootPath: normalizedRoot,
                op: String(op || 'put').trim().toLowerCase(),
                relPath: normalizedRel,
                meta: meta && typeof meta === 'object' ? meta : {},
                status: 'pending',
                createdAt: Date.now(),
                updatedAt: Date.now()
            });
            return true;
        }).then(function () {
            return compactDirtyEntries(normalizedRoot, normalizedRel);
        }).then(function () {
            return true;
        });
    }

    function clearDirtyEntries(rootPath, ids) {
        var normalizedRoot = normalizePath(rootPath);
        var idList = Array.isArray(ids) ? ids.slice() : [];
        return runTransaction([STORE_DIRTY], 'readwrite', function (tx) {
            var store = tx.objectStore(STORE_DIRTY);
            if (idList.length) {
                for (var i = 0; i < idList.length; i += 1) {
                    store.delete(idList[i]);
                }
                return true;
            }
            var req = store.index('byRootPath').openCursor(normalizedRoot);
            req.onsuccess = function (event) {
                var cursor = event.target.result;
                if (cursor) {
                    cursor.delete();
                    cursor.continue();
                }
            };
            return true;
        });
    }

    function setDirtyEntriesStatus(rootPath, ids, status, errorMessage) {
        var normalizedRoot = normalizePath(rootPath);
        var idList = Array.isArray(ids) ? ids.slice() : [];
        if (!normalizedRoot || !idList.length) return Promise.resolve(false);
        return runTransaction([STORE_DIRTY], 'readwrite', function (tx) {
            var store = tx.objectStore(STORE_DIRTY);
            idList.forEach(function (id) {
                var req = store.get(id);
                req.onsuccess = function () {
                    var record = req.result;
                    if (!record || normalizePath(record.rootPath) !== normalizedRoot) return;
                    record.status = String(status || 'pending').trim().toLowerCase() || 'pending';
                    record.updatedAt = Date.now();
                    if (typeof errorMessage === 'string' && errorMessage.trim()) {
                        record.lastError = errorMessage.trim();
                    } else if (record.lastError) {
                        delete record.lastError;
                    }
                    store.put(record);
                };
            });
            return true;
        });
    }

    function compactDirtyEntries(rootPath, relPath) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        if (!normalizedRoot) return Promise.resolve(0);
        return getDirtyEntries(normalizedRoot).then(function (entries) {
            var buckets = {};
            var deleteIds = [];
            (entries || []).slice().sort(function (a, b) {
                return (Number(a && a.updatedAt) || Number(a && a.createdAt) || 0) - (Number(b && b.updatedAt) || Number(b && b.createdAt) || 0);
            }).forEach(function (entry) {
                if (!entry) return;
                var entryRel = normalizePath(entry.relPath);
                if (!entryRel) return;
                if (normalizedRel && entryRel !== normalizedRel) return;
                if (!buckets[entryRel]) {
                    buckets[entryRel] = {
                        syncing: null,
                        nonSyncing: null
                    };
                }
                var bucket = buckets[entryRel];
                var isSyncing = String(entry.status || 'pending') === 'syncing';
                var slot = isSyncing ? 'syncing' : 'nonSyncing';
                if (bucket[slot] && bucket[slot].id !== undefined && bucket[slot].id !== null) {
                    deleteIds.push(bucket[slot].id);
                }
                bucket[slot] = entry;
            });
            deleteIds = deleteIds.filter(function (id, index, list) {
                return id !== undefined && id !== null && list.indexOf(id) === index;
            });
            if (!deleteIds.length) return 0;
            return clearDirtyEntries(normalizedRoot, deleteIds).then(function () {
                trace('dirty:compact', {
                    rootPath: normalizedRoot,
                    relPath: normalizedRel || '',
                    deleted: deleteIds.length
                });
                return deleteIds.length;
            });
        });
    }

    function ensureDirRaw(path) {
        var normalized = normalizePath(path);
        if (!normalized) return Promise.resolve(true);
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.mkdir !== 'function') return Promise.resolve(false);
        var parts = normalized.split('/').filter(Boolean);
        var chain = Promise.resolve();
        var current = '';
        parts.forEach(function (part) {
            current = current ? (current + '/' + part) : part;
            chain = chain.then(function () {
                return raw.mkdir(current, MANAGER_APP_ID, { skipMirrorSync: true }).catch(function () {
                    return true;
                });
            });
        });
        return chain.then(function () { return true; });
    }

    function ensureVisibleRoot(rootPath) {
        var normalized = normalizePath(rootPath);
        if (!normalized) return Promise.resolve(false);
        return ensureDirRaw(parentPath(normalized)).then(function () {
            var raw = window.virtualFS && window.virtualFS.raw;
            if (!raw || typeof raw.mkdir !== 'function') return false;
            return raw.mkdir(normalized, MANAGER_APP_ID, { skipMirrorSync: true }).catch(function () {
                return true;
            }).then(function () {
                return raw.getMetadata(normalized).catch(function () { return null; }).then(function (meta) {
                    if (!meta || typeof raw.updateMetadata !== 'function') return true;
                    return raw.updateMetadata(normalized, {
                        appId: meta.appId || MANAGER_APP_ID,
                        modified: meta.modified || Date.now()
                    }).catch(function () { return true; });
                });
            });
        });
    }

    function getWs() {
        return window.TSimWebSocket || null;
    }

    function waitForWs(timeoutMs) {
        var ws = getWs();
        if (!ws || typeof ws.waitForFullySubscribed !== 'function') {
            return Promise.reject(new Error('MIRROR_WS_UNAVAILABLE'));
        }
        return ws.waitForFullySubscribed(timeoutMs || 10000).then(function () { return ws; });
    }

    function subscribeRoot(rootPath) {
        var root = getRoot(rootPath);
        if (!root) return Promise.resolve(false);
        var ws = getWs();
        if (!ws || typeof ws.mirrorSubscribe !== 'function') return Promise.resolve(false);
        return waitForWs(5000).then(function () {
            return ws.mirrorSubscribe(root.rootPath).then(function () {
                return updateRoot(root.rootPath, { subscribed: true }).catch(function () { return true; });
            });
        }).catch(function () {
            return false;
        });
    }

    function updateRoot(rootPath, updates) {
        var current = getRoot(rootPath);
        if (!current) return Promise.resolve(null);
        var next = Object.assign({}, current, updates || {});
        if (!shouldAutoFlush(next.mode, next.autoSync)) {
            next.autoFlush = false;
        }
        return putRootRecord(next).then(function () { return next; });
    }

    function buildListEntry(rootPath, entry) {
        var fullPath = entry.relPath ? (normalizePath(rootPath) + '/' + entry.relPath) : normalizePath(rootPath);
        var cacheState = deriveCacheState(rootPath, entry.relPath, entry);
        return {
            name: entry.name,
            path: fullPath,
            size: entry.size || 0,
            mimeType: entry.mimeType || (entry.isDir ? '' : 'application/octet-stream'),
            isDir: !!entry.isDir,
            created: entry.modified || 0,
            modified: entry.modified || 0,
            appId: MANAGER_APP_ID,
            owner: (window.virtualFS && typeof window.virtualFS.getCurrentUser === 'function') ? window.virtualFS.getCurrentUser() : 'user',
            group: 'users',
            mode: entry.isDir ? 493 : 420,
            perms: entry.isDir ? 'drwxr-xr-x' : '-rw-r--r--',
            mirrorMounted: true,
            cached: !!entry.cached,
            dirty: !!entry.dirty,
            failed: !!entry.failed,
            remoteOnly: !!entry.remoteOnly,
            cacheState: cacheState
        };
    }

    function buildProviderMetaFromRaw(rootPath, relPath, rawMeta, overrides) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        var fullPath = normalizedRel ? (normalizedRoot + '/' + normalizedRel) : normalizedRoot;
        var source = rawMeta ? Object.assign({}, rawMeta) : {};
        var extra = overrides || {};
        var isDir = typeof extra.isDir === 'boolean' ? extra.isDir : !!source.isDir;
        var mode = source.mode !== undefined ? source.mode : (isDir ? 493 : 420);
        return Object.assign({}, source, extra, {
            path: fullPath,
            name: fileName(fullPath),
            parentPath: parentPath(fullPath),
            size: Number(extra.size !== undefined ? extra.size : source.size || 0) || 0,
            mimeType: String(extra.mimeType !== undefined ? extra.mimeType : (source.mimeType || (isDir ? '' : inferMimeType(normalizedRel)))).trim() || (isDir ? '' : 'application/octet-stream'),
            isDir: isDir,
            created: Number(extra.created !== undefined ? extra.created : source.created || source.modified || Date.now()) || Date.now(),
            modified: Number(extra.modified !== undefined ? extra.modified : source.modified || source.created || Date.now()) || Date.now(),
            appId: extra.appId || source.appId || MANAGER_APP_ID,
            owner: source.owner || ((window.virtualFS && typeof window.virtualFS.getCurrentUser === 'function') ? window.virtualFS.getCurrentUser() : 'user'),
            group: source.group || 'users',
            mode: mode,
            perms: source.perms || (isDir ? 'drwxr-xr-x' : '-rw-r--r--'),
            mirrorMounted: true
        });
    }

    function buildManifestEntryFromRaw(rootPath, rawEntry) {
        var normalizedRoot = normalizePath(rootPath);
        var sourcePath = normalizePath(rawEntry && rawEntry.path || '');
        var prefix = normalizedRoot ? (normalizedRoot + '/') : '';
        var relPath = '';
        if (sourcePath === normalizedRoot) relPath = '';
        else if (prefix && sourcePath.indexOf(prefix) === 0) relPath = sourcePath.slice(prefix.length);
        else relPath = normalizePath(rawEntry && (rawEntry.relPath || rawEntry.name) || '');
        return normalizeManifestEntry(normalizedRoot, {
            relPath: relPath,
            name: String(rawEntry && rawEntry.name || fileName(relPath) || '').trim(),
            isDir: !!(rawEntry && rawEntry.isDir),
            size: Number(rawEntry && rawEntry.size || 0) || 0,
            modified: Number(rawEntry && rawEntry.modified || rawEntry && rawEntry.created || 0) || 0,
            lastAccessed: Number(rawEntry && rawEntry.modified || rawEntry && rawEntry.created || 0) || 0,
            mimeType: String(rawEntry && rawEntry.mimeType || inferMimeType(relPath)).trim() || 'application/octet-stream',
            cached: true,
            dirty: false,
            failed: false,
            remoteOnly: false
        });
    }

    function listUnderlyingEntries(rootPath, relPath) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        var fullPath = normalizedRel ? (normalizedRoot + '/' + normalizedRel) : normalizedRoot;
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.list !== 'function') return Promise.resolve([]);
        return raw.list(fullPath).then(function (entries) {
            return (entries || []).map(function (entry) {
                return buildManifestEntryFromRaw(normalizedRoot, entry);
            });
        }).catch(function () {
            return [];
        });
    }

    function getUnderlyingMetadata(rootPath, relPath) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        var fullPath = normalizedRel ? (normalizedRoot + '/' + normalizedRel) : normalizedRoot;
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.getMetadata !== 'function') return Promise.resolve(null);
        return raw.getMetadata(fullPath).catch(function () { return null; });
    }

    function getRootMeta(rootPath) {
        var root = getRoot(rootPath);
        if (!root) return Promise.resolve(null);
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.getMetadata !== 'function') {
            return Promise.resolve({
                path: root.rootPath,
                name: fileName(root.rootPath),
                parentPath: parentPath(root.rootPath),
                size: 0,
                mimeType: '',
                created: root.lastRefreshAt || Date.now(),
                modified: root.lastRefreshAt || Date.now(),
                appId: MANAGER_APP_ID,
                isDir: true,
                owner: 'user',
                group: 'users',
                mode: 493,
                perms: 'drwxr-xr-x',
                mirrorConfig: buildMirrorConfig(root)
            });
        }
        return raw.getMetadata(root.rootPath).catch(function () { return null; }).then(function (meta) {
            var base = meta || {
                path: root.rootPath,
                name: fileName(root.rootPath),
                parentPath: parentPath(root.rootPath),
                size: 0,
                mimeType: '',
                created: root.lastRefreshAt || Date.now(),
                modified: root.lastRefreshAt || Date.now(),
                appId: MANAGER_APP_ID,
                isDir: true,
                owner: 'user',
                group: 'users',
                mode: 493,
                perms: 'drwxr-xr-x'
            };
            base.mirrorConfig = buildMirrorConfig(root);
            base.mirrorMounted = true;
            return base;
        });
    }

    function materializeFileResult(rootPath, relPath, rawResult) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        var fullPath = normalizedRel ? (normalizedRoot + '/' + normalizedRel) : normalizedRoot;
        var metadata = rawResult && rawResult.metadata ? Object.assign({}, rawResult.metadata) : null;
        if (metadata) {
            metadata.path = fullPath;
            metadata.name = fileName(fullPath);
            metadata.parentPath = parentPath(fullPath);
            metadata.mirrorMounted = true;
        }
        return {
            metadata: metadata,
            data: rawResult ? rawResult.data : null
        };
    }

    function ensureManifestAncestors(rootPath, relPath) {
        var normalizedRel = normalizePath(relPath);
        if (!normalizedRel) return Promise.resolve(true);
        var parts = normalizedRel.split('/');
        if (parts.length < 2) return Promise.resolve(true);
        var chain = Promise.resolve();
        var current = '';
        for (var i = 0; i < parts.length - 1; i += 1) {
            current = current ? (current + '/' + parts[i]) : parts[i];
            (function (dirRel) {
                chain = chain.then(function () {
                    return putManifestEntry(rootPath, {
                        relPath: dirRel,
                        name: fileName(dirRel),
                        isDir: true,
                        size: 0,
                        modified: Date.now(),
                        mimeType: ''
                    });
                });
            })(current);
        }
        return chain.then(function () { return true; });
    }

    function shouldExclude(root, relPath) {
        if (!root || !Array.isArray(root.excludes) || !root.excludes.length) return false;
        var normalizedRel = normalizePath(relPath);
        return root.excludes.some(function (rule) {
            var normalizedRule = normalizePath(rule);
            if (!normalizedRule) return false;
            return normalizedRel === normalizedRule || normalizedRel.indexOf(normalizedRule + '/') === 0;
        });
    }

    function getScheduledFlush(rootPath) {
        return _scheduledFlushes[normalizePath(rootPath)] || null;
    }

    function clearScheduledFlush(rootPath, reason) {
        var normalizedRoot = normalizePath(rootPath);
        if (!normalizedRoot || !_scheduledFlushes[normalizedRoot]) return false;
        delete _scheduledFlushes[normalizedRoot];
        trace('scheduler:clear', {
            rootPath: normalizedRoot,
            reason: String(reason || '').trim()
        });
        emitMirrorStatusChanged('scheduler:clear', {
            rootPath: normalizedRoot
        });
        return true;
    }

    function getNextScheduledDelay() {
        var minDueAt = 0;
        Object.keys(_scheduledFlushes).forEach(function (rootPath) {
            var entry = _scheduledFlushes[rootPath];
            var dueAt = Number(entry && entry.dueAt) || 0;
            if (!dueAt) return;
            if (!minDueAt || dueAt < minDueAt) minDueAt = dueAt;
        });
        if (!minDueAt) return null;
        return Math.max(0, minDueAt - Date.now());
    }

    function hasActiveFlushes() {
        return Object.keys(_flushPromises).length > 0;
    }

    function pickNextScheduledFlush() {
        var now = Date.now();
        var ready = [];
        Object.keys(_scheduledFlushes).forEach(function (rootPath) {
            var entry = _scheduledFlushes[rootPath];
            var root = getRoot(rootPath);
            if (!entry || !root || !root.autoFlush) {
                delete _scheduledFlushes[rootPath];
                return;
            }
            if ((Number(entry.dueAt) || 0) > now) return;
            ready.push({
                rootPath: rootPath,
                reason: String(entry.reason || '').trim() || 'scheduled',
                requestedAt: Number(entry.requestedAt) || now,
                dueAt: Number(entry.dueAt) || now,
                priority: normalizePriority(root.priority, rootPath, defaultRootPriority(rootPath))
            });
        });
        ready.sort(function (a, b) {
            if (b.priority !== a.priority) return b.priority - a.priority;
            if (a.requestedAt !== b.requestedAt) return a.requestedAt - b.requestedAt;
            return compareRoots(a.rootPath, b.rootPath);
        });
        return ready.length ? ready[0] : null;
    }

    function scheduleFlushRunner() {
        if (_flushSchedulerTimer) {
            clearTimeout(_flushSchedulerTimer);
            _flushSchedulerTimer = null;
        }
        if (_flushSchedulerActiveRoot || _flushSchedulerRunning || hasActiveFlushes()) return;
        var nextReady = pickNextScheduledFlush();
        if (nextReady) {
            _flushSchedulerTimer = setTimeout(runScheduledFlushes, 0);
            return;
        }
        var delay = getNextScheduledDelay();
        if (delay === null) return;
        _flushSchedulerTimer = setTimeout(runScheduledFlushes, delay);
    }

    function runScheduledFlushes() {
        if (_flushSchedulerTimer) {
            clearTimeout(_flushSchedulerTimer);
            _flushSchedulerTimer = null;
        }
        if (_flushSchedulerActiveRoot || _flushSchedulerRunning || hasActiveFlushes()) return;
        var next = pickNextScheduledFlush();
        if (!next) {
            scheduleFlushRunner();
            return;
        }
        delete _scheduledFlushes[next.rootPath];
        _flushSchedulerRunning = true;
        _flushSchedulerActiveRoot = next.rootPath;
        trace('scheduler:pick', {
            rootPath: next.rootPath,
            reason: next.reason,
            priority: next.priority,
            priorityLabel: getPriorityLabel(next.priority),
            queuedRoots: Object.keys(_scheduledFlushes).length
        });
        var includeFailed = String(next.reason || '').trim().toLowerCase().indexOf('retry-failed') === 0;
        flushDirty(next.rootPath, {
            reason: next.reason,
            scheduled: true,
            includeFailed: includeFailed,
            maxEntries: 1
        }).catch(function () {
            return false;
        }).finally(function () {
            trace('scheduler:done', {
                rootPath: next.rootPath,
                queuedRoots: Object.keys(_scheduledFlushes).length
            });
            _flushSchedulerActiveRoot = '';
            _flushSchedulerRunning = false;
            scheduleFlushRunner();
        });
    }

    function queueFlush(rootPath, reason) {
        var root = getRoot(rootPath);
        if (!root || !root.autoFlush) return;
        var normalizedRoot = normalizePath(rootPath);
        var now = Date.now();
        var existing = _scheduledFlushes[normalizedRoot] || null;
        _scheduledFlushes[normalizedRoot] = {
            rootPath: normalizedRoot,
            reason: String(reason || (existing && existing.reason) || 'debounced').trim() || 'debounced',
            requestedAt: existing ? (Number(existing.requestedAt) || now) : now,
            dueAt: now + FLUSH_DEBOUNCE_MS
        };
        trace('scheduler:enqueue', {
            rootPath: normalizedRoot,
            reason: String(reason || '').trim() || 'debounced',
            priority: normalizePriority(root.priority, normalizedRoot, defaultRootPriority(normalizedRoot)),
            priorityLabel: getPriorityLabel(root.priority),
            queuedRoots: Object.keys(_scheduledFlushes).length
        });
        emitMirrorStatusChanged('scheduler:enqueue', {
            rootPath: normalizedRoot
        });
        scheduleFlushRunner();
    }

    function queueFailedRetry(rootPath, delayMs, reason) {
        var root = getRoot(rootPath);
        if (!root || !root.autoFlush) return;
        var normalizedRoot = normalizePath(rootPath);
        var now = Date.now();
        var waitMs = Math.max(1000, Number(delayMs) || FAILED_RETRY_DELAY_MS);
        var existing = _scheduledFlushes[normalizedRoot] || null;
        var nextDueAt = now + waitMs;
        if (existing && Number(existing.dueAt) && Number(existing.dueAt) <= nextDueAt) return;
        _scheduledFlushes[normalizedRoot] = {
            rootPath: normalizedRoot,
            reason: String(reason || 'retry-failed').trim() || 'retry-failed',
            requestedAt: existing ? (Number(existing.requestedAt) || now) : now,
            dueAt: nextDueAt
        };
        trace('scheduler:enqueue-retry', {
            rootPath: normalizedRoot,
            reason: String(reason || 'retry-failed').trim() || 'retry-failed',
            waitMs: waitMs,
            queuedRoots: Object.keys(_scheduledFlushes).length
        });
        emitMirrorStatusChanged('scheduler:enqueue-retry', {
            rootPath: normalizedRoot,
            waitMs: waitMs
        });
        scheduleFlushRunner();
    }

    function coalesceDirtyEntries(entries, options) {
        var opts = options || {};
        var includeFailed = !!opts.includeFailed;
        var out = {};
        (entries || []).sort(function (a, b) {
            return (Number(a.updatedAt) || Number(a.createdAt) || 0) - (Number(b.updatedAt) || Number(b.createdAt) || 0);
        }).forEach(function (entry) {
            if (!entry) return;
            var key = normalizePath(entry.relPath);
            if (!key) return;
            var nextEntry = Object.assign({}, entry);
            var mergedIds = [];
            if (out[key] && Array.isArray(out[key]._coalescedIds) && out[key]._coalescedIds.length) {
                mergedIds = out[key]._coalescedIds.slice();
            } else if (out[key] && out[key].id !== undefined && out[key].id !== null) {
                mergedIds = [out[key].id];
            }
            if (nextEntry.id !== undefined && nextEntry.id !== null) {
                mergedIds.push(nextEntry.id);
            }
            nextEntry._coalescedIds = mergedIds.filter(function (id, index, list) {
                return list.indexOf(id) === index;
            });
            out[key] = nextEntry;
        });
        return Object.keys(out).map(function (key) { return out[key]; }).filter(function (entry) {
            return includeFailed || String(entry && entry.status || 'pending') !== 'failed';
        });
    }

    function buildManifestEntryMap(entries) {
        var map = {};
        (entries || []).forEach(function (entry) {
            if (!entry || !entry.relPath) return;
            map[normalizePath(entry.relPath)] = entry;
        });
        return map;
    }

    function getDirtyEntryClassification(root, entry, manifestEntry) {
        var relPath = normalizePath(entry && entry.relPath);
        var name = fileName(relPath);
        var isPinned = !!(root && Array.isArray(root.pinnedFiles) && root.pinnedFiles.indexOf(relPath) >= 0);
        var isDelete = String(entry && entry.op || 'put').trim().toLowerCase() === 'delete';
        var isDir = !!(entry && entry.meta && entry.meta.isDir) || !!(manifestEntry && manifestEntry.isDir);
        var size = Number(entry && entry.meta && entry.meta.size);
        if (!isFinite(size) || size < 0) size = Number(manifestEntry && manifestEntry.size);
        if (!isFinite(size) || size < 0) size = 0;
        var controlLike = isPinned || isDelete || isDir || /^_/.test(name);
        var className = controlLike ? 'critical' : (size >= BULK_FILE_THRESHOLD_BYTES ? 'bulk' : 'normal');
        var classRank = className === 'critical' ? 0 : (className === 'normal' ? 1 : 2);
        return {
            name: className,
            rank: classRank,
            size: size,
            isPinned: isPinned,
            isDelete: isDelete,
            isDir: isDir
        };
    }

    function rankDirtyEntries(rootPath, entries, manifestEntries) {
        var normalizedRoot = normalizePath(rootPath);
        var root = getRoot(normalizedRoot);
        var now = Date.now();
        var manifestMap = buildManifestEntryMap(manifestEntries);
        return (entries || []).map(function (entry) {
            var relPath = normalizePath(entry && entry.relPath);
            var manifestEntry = manifestMap[relPath] || null;
            var classification = getDirtyEntryClassification(root, entry, manifestEntry);
            var waitMs = Math.max(0, now - (Number(entry && entry.updatedAt) || Number(entry && entry.createdAt) || now));
            var ageBoost = Math.floor(waitMs / AGE_BOOST_INTERVAL_MS) * AGE_BOOST_BYTES;
            var effectiveSize = Math.max(0, classification.size - ageBoost);
            return {
                entry: entry,
                manifestEntry: manifestEntry,
                relPath: relPath,
                className: classification.name,
                classRank: classification.rank,
                rawSize: classification.size,
                effectiveSize: effectiveSize,
                waitMs: waitMs,
                isPinned: classification.isPinned,
                isDelete: classification.isDelete,
                isDir: classification.isDir
            };
        }).sort(function (a, b) {
            if (a.classRank !== b.classRank) return a.classRank - b.classRank;
            if (a.effectiveSize !== b.effectiveSize) return a.effectiveSize - b.effectiveSize;
            if (a.waitMs !== b.waitMs) return b.waitMs - a.waitMs;
            var aUpdated = Number(a.entry && a.entry.updatedAt) || Number(a.entry && a.entry.createdAt) || 0;
            var bUpdated = Number(b.entry && b.entry.updatedAt) || Number(b.entry && b.entry.createdAt) || 0;
            if (aUpdated !== bUpdated) return aUpdated - bUpdated;
            return String(a.relPath || '').localeCompare(String(b.relPath || ''));
        });
    }

    function listFlushCandidates(rootPath, options) {
        var normalizedRoot = normalizePath(rootPath);
        var root = getRoot(normalizedRoot);
        if (!root || !isPushCapableRoot(root)) return Promise.resolve([]);
        var opts = options || {};
        return Promise.all([
            getDirtyEntries(normalizedRoot),
            getAllManifestEntries(normalizedRoot)
        ]).then(function (parts) {
            var dirtyEntries = coalesceDirtyEntries(parts[0] || [], { includeFailed: !!opts.includeFailed }).filter(function (entry) {
                return !shouldExclude(root, entry.relPath);
            });
            return rankDirtyEntries(normalizedRoot, dirtyEntries, parts[1] || []);
        });
    }

    function countDirtyQueueEntries(rootPath, entries, options) {
        var normalizedRoot = normalizePath(rootPath);
        var root = getRoot(normalizedRoot);
        var opts = options || {};
        var includeFailed = opts.includeFailed !== false;
        var list = Array.isArray(entries) ? entries.slice() : [];
        if (opts.coalesce) {
            list = coalesceDirtyEntries(list, { includeFailed: includeFailed });
        } else if (!includeFailed) {
            list = list.filter(function (entry) {
                return String(entry && entry.status || 'pending') !== 'failed';
            });
        }
        if (opts.syncableOnly && root) {
            list = list.filter(function (entry) {
                return !shouldExclude(root, entry && entry.relPath);
            });
        }
        return list.reduce(function (stats, entry) {
            var status = String(entry && entry.status || 'pending');
            if (stats[status] === undefined) stats[status] = 0;
            stats[status] += 1;
            return stats;
        }, { pending: 0, syncing: 0, failed: 0 });
    }

    function queueFlushImmediate(rootPath, reason) {
        var root = getRoot(rootPath);
        if (!root || !root.autoFlush) return;
        var normalizedRoot = normalizePath(rootPath);
        var now = Date.now();
        var existing = _scheduledFlushes[normalizedRoot] || null;
        _scheduledFlushes[normalizedRoot] = {
            rootPath: normalizedRoot,
            reason: String(reason || (existing && existing.reason) || 'scheduled').trim() || 'scheduled',
            requestedAt: existing ? (Number(existing.requestedAt) || now) : now,
            dueAt: now
        };
        trace('scheduler:enqueue-immediate', {
            rootPath: normalizedRoot,
            reason: String(reason || '').trim() || 'scheduled',
            queuedRoots: Object.keys(_scheduledFlushes).length
        });
        scheduleFlushRunner();
    }

    function markManifestEntrySynced(rootPath, relPath) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        if (!normalizedRel) return Promise.resolve(true);
        return getManifestEntry(normalizedRoot, normalizedRel).then(function (entry) {
            if (!entry) return true;
            var next = Object.assign({}, entry, {
                cached: true,
                dirty: false,
                failed: false,
                remoteOnly: false,
                lastAccessed: Date.now()
            });
            return putManifestEntry(normalizedRoot, next).then(function () { return true; });
        });
    }

    function markManifestEntryCached(rootPath, relPath, updates) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        if (!normalizedRel) return Promise.resolve(true);
        return getManifestEntry(normalizedRoot, normalizedRel).then(function (entry) {
            var base = entry || {
                rootPath: normalizedRoot,
                relPath: normalizedRel,
                name: fileName(normalizedRel),
                isDir: false,
                size: 0,
                modified: Date.now(),
                mimeType: inferMimeType(normalizedRel)
            };
            var next = Object.assign({}, base, updates || {}, {
                cached: true,
                remoteOnly: false,
                cacheManifestRevision: Number(updates && updates.cacheManifestRevision || base.cacheManifestRevision || 0) || 0,
                lastAccessed: Number(updates && updates.lastAccessed || Date.now()) || Date.now()
            });
            return putManifestEntry(normalizedRoot, next).then(function () { return true; });
        });
    }

    function markManifestEntryRemoteOnly(rootPath, relPath, updates) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        if (!normalizedRel) return Promise.resolve(true);
        return getManifestEntry(normalizedRoot, normalizedRel).then(function (entry) {
            var base = entry || {
                rootPath: normalizedRoot,
                relPath: normalizedRel,
                name: fileName(normalizedRel),
                isDir: false,
                size: 0,
                modified: Date.now(),
                mimeType: inferMimeType(normalizedRel)
            };
            var next = Object.assign({}, base, updates || {}, {
                cached: false,
                dirty: false,
                failed: false,
                remoteOnly: true,
                cacheManifestRevision: 0,
                lastAccessed: Number(updates && updates.lastAccessed || entry && entry.lastAccessed || Date.now()) || Date.now()
            });
            return putManifestEntry(normalizedRoot, next).then(function () { return true; });
        });
    }

    function getStorageEstimate() {
        try {
            if (navigator.storage && typeof navigator.storage.estimate === 'function') {
                return navigator.storage.estimate().catch(function () { return null; });
            }
        } catch (e) {
            return Promise.resolve(null);
        }
        return Promise.resolve(null);
    }

    function getCacheUsageSummary(rootPath) {
        var normalizedRoot = normalizePath(rootPath);
        var rootKeys = Object.keys(_roots);
        return Promise.all(rootKeys.map(function (key) {
            return getAllManifestEntries(key).catch(function () { return []; });
        })).then(function (lists) {
            var globalBytes = 0;
            var rootBytes = 0;
            lists.forEach(function (entries, index) {
                var bytes = 0;
                (entries || []).forEach(function (entry) {
                    if (!entry || entry.isDir) return;
                    var state = deriveCacheState(rootKeys[index], entry.relPath, entry);
                    if (state === 'cached' || state === 'pinned' || state === 'dirty') {
                        bytes += Number(entry.size || 0) || 0;
                    }
                });
                globalBytes += bytes;
                if (rootKeys[index] === normalizedRoot) rootBytes = bytes;
            });
            return {
                globalBytes: globalBytes,
                rootBytes: rootBytes
            };
        });
    }

    function listEvictableCacheEntries(rootPath, options) {
        var normalizedRoot = normalizePath(rootPath);
        var opts = options || {};
        var scope = String(opts.scope || 'global').trim().toLowerCase();
        var rootKeys = scope === 'root' && normalizedRoot
            ? [normalizedRoot]
            : Object.keys(_roots).sort(compareRoots);
        return Promise.all(rootKeys.map(function (key) {
            return getAllManifestEntries(key).catch(function () { return []; });
        })).then(function (lists) {
            var candidates = [];
            lists.forEach(function (entries, index) {
                var candidateRoot = rootKeys[index];
                (entries || []).forEach(function (entry) {
                    if (!entry || entry.isDir) return;
                    var relPath = normalizePath(entry.relPath);
                    var state = deriveCacheState(candidateRoot, relPath, entry);
                    if (state !== 'cached') return;
                    if (isPinnedFile(candidateRoot, relPath)) return;
                    candidates.push({
                        rootPath: candidateRoot,
                        relPath: relPath,
                        size: Number(entry.size || 0) || 0,
                        lastAccessed: Number(entry.lastAccessed || entry.modified || 0) || 0
                    });
                });
            });
            candidates.sort(function (a, b) {
                var aPreferred = normalizedRoot && a.rootPath === normalizedRoot ? 0 : 1;
                var bPreferred = normalizedRoot && b.rootPath === normalizedRoot ? 0 : 1;
                if (aPreferred !== bPreferred) return aPreferred - bPreferred;
                if (a.lastAccessed !== b.lastAccessed) return a.lastAccessed - b.lastAccessed;
                if (a.size !== b.size) return b.size - a.size;
                if (a.rootPath !== b.rootPath) return compareRoots(a.rootPath, b.rootPath);
                return String(a.relPath || '').localeCompare(String(b.relPath || ''));
            });
            return candidates;
        });
    }

    function clearManifestCacheState(rootPath, relPath, updates) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        if (!normalizedRel) return Promise.resolve(true);
        return getManifestEntry(normalizedRoot, normalizedRel).then(function (entry) {
            if (!entry) return true;
            var next = Object.assign({}, entry, updates || {}, {
                cached: false,
                remoteOnly: false,
                dirty: false,
                failed: false
            });
            return putManifestEntry(normalizedRoot, next).then(function () { return true; });
        });
    }

    function evictCacheEntries(rootPath, requiredBytes, options) {
        var normalizedRoot = normalizePath(rootPath);
        var targetBytes = Math.max(0, Number(requiredBytes) || 0);
        var opts = options || {};
        if (!targetBytes) {
            return Promise.resolve({
                freedBytes: 0,
                evictedCount: 0,
                entries: []
            });
        }
        var raw = window.virtualFS && window.virtualFS.raw;
        return listEvictableCacheEntries(normalizedRoot, {
            scope: opts.scope || 'global'
        }).then(function (candidates) {
            if (!candidates.length) {
                trace('cache:evict-none', {
                    rootPath: normalizedRoot,
                    requiredBytes: targetBytes,
                    scope: String(opts.scope || 'global')
                });
                return {
                    freedBytes: 0,
                    evictedCount: 0,
                    entries: []
                };
            }
            var freedBytes = 0;
            var evictedEntries = [];
            var chain = Promise.resolve();
            candidates.forEach(function (candidate) {
                chain = chain.then(function () {
                    if (freedBytes >= targetBytes) return true;
                    var cachePath = cachePathFor(candidate.rootPath, candidate.relPath);
                    var removePromise = Promise.resolve(true);
                    if (raw && typeof raw.deleteFile === 'function') {
                        removePromise = raw.deleteFile(cachePath, {
                            skipMirrorSync: true,
                            safeCacheCleanup: true
                        }).catch(function () { return false; });
                    }
                    return removePromise.then(function () {
                        return clearManifestCacheState(candidate.rootPath, candidate.relPath, {
                            lastAccessed: candidate.lastAccessed
                        });
                    }).then(function () {
                        freedBytes += candidate.size;
                        evictedEntries.push(candidate);
                        trace('cache:evict', {
                            rootPath: candidate.rootPath,
                            relPath: candidate.relPath,
                            size: candidate.size,
                            requiredBytes: targetBytes,
                            scope: String(opts.scope || 'global'),
                            reason: String(opts.reason || '').trim() || 'budget'
                        });
                    });
                });
            });
            return chain.then(function () {
                emitMirrorStatusChanged('cache:evict', {
                    rootPath: normalizedRoot,
                    freedBytes: freedBytes,
                    evictedCount: evictedEntries.length
                });
                return {
                    freedBytes: freedBytes,
                    evictedCount: evictedEntries.length,
                    entries: evictedEntries
                };
            });
        });
    }

    function shouldCacheRemoteBody(rootPath, relPath, size, options) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        var root = getRoot(normalizedRoot);
        var fileSize = Math.max(0, Number(size) || 0);
        var opts = options || {};
        var pinned = isPinnedFile(normalizedRoot, normalizedRel);
        var forceCache = !!opts.forceCache || pinned;
        var rootBudgetBytes = Number(root && root.cacheBudgetBytes) || defaultRootCacheBudget(normalizedRoot);
        var maxAutoCacheFileBytes = Number(root && root.maxAutoCacheFileBytes) || defaultMaxAutoCacheFileBytes(normalizedRoot);
        if (!forceCache && isRemoteFirstMode()) {
            return Promise.resolve({
                allowCache: false,
                reason: 'remote-first',
                estimate: null,
                usage: null,
                neededBytes: fileSize,
                scope: 'global'
            });
        }
        if (!forceCache && fileSize > maxAutoCacheFileBytes) {
            return Promise.resolve({
                allowCache: false,
                reason: 'file-too-large',
                estimate: null,
                usage: null,
                neededBytes: fileSize,
                scope: 'root'
            });
        }
        return Promise.all([
            getCacheUsageSummary(normalizedRoot),
            getStorageEstimate()
        ]).then(function (parts) {
            var usage = parts[0] || { globalBytes: 0, rootBytes: 0 };
            var estimate = parts[1] || null;
            var rootShortfall = Math.max(0, (usage.rootBytes + fileSize) - rootBudgetBytes);
            var globalShortfall = Math.max(0, (usage.globalBytes + fileSize) - DEFAULT_GLOBAL_CACHE_BUDGET_BYTES);
            var reserveShortfall = 0;
            if (estimate && isFinite(Number(estimate.quota)) && isFinite(Number(estimate.usage))) {
                var freeBytes = Number(estimate.quota) - Number(estimate.usage);
                reserveShortfall = Math.max(0, DEFAULT_RESERVED_FREE_BYTES - (freeBytes - fileSize));
            }
            if (rootShortfall > 0) {
                return {
                    allowCache: false,
                    reason: 'root-budget',
                    estimate: estimate,
                    usage: usage,
                    neededBytes: rootShortfall,
                    scope: 'root'
                };
            }
            if (globalShortfall > 0) {
                return {
                    allowCache: false,
                    reason: 'global-budget',
                    estimate: estimate,
                    usage: usage,
                    neededBytes: globalShortfall,
                    scope: 'global'
                };
            }
            if (reserveShortfall > 0) {
                return {
                    allowCache: false,
                    reason: 'reserved-headroom',
                    estimate: estimate,
                    usage: usage,
                    neededBytes: reserveShortfall,
                    scope: 'global'
                };
            }
            return {
                allowCache: true,
                reason: forceCache ? 'pinned' : 'within-budget',
                estimate: estimate,
                usage: usage,
                neededBytes: 0,
                scope: 'global'
            };
        });
    }

    function ensureCacheAdmission(rootPath, relPath, size, options) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        return shouldCacheRemoteBody(normalizedRoot, normalizedRel, size, options).then(function (decision) {
            if (decision && decision.allowCache) return decision;
            if (!decision || decision.reason === 'file-too-large') return decision;
            if (decision.reason === 'remote-first') return decision;
            return evictCacheEntries(normalizedRoot, Number(decision.neededBytes || size) || 0, {
                scope: decision.scope || 'global',
                reason: decision.reason
            }).then(function (eviction) {
                if (!eviction || !eviction.evictedCount) {
                    return Object.assign({}, decision, { eviction: eviction || null });
                }
                return shouldCacheRemoteBody(normalizedRoot, normalizedRel, size, options).then(function (recheck) {
                    if (recheck && recheck.allowCache) {
                        return Object.assign({}, recheck, {
                            reason: 'evicted-' + decision.reason,
                            eviction: eviction
                        });
                    }
                    if (
                        recheck &&
                        recheck.reason === 'reserved-headroom' &&
                        Number(eviction.freedBytes || 0) >= Number(decision.neededBytes || 0)
                    ) {
                        return Object.assign({}, recheck, {
                            allowCache: true,
                            reason: 'evicted-reserved-headroom',
                            eviction: eviction
                        });
                    }
                    return Object.assign({}, recheck || decision, {
                        eviction: eviction
                    });
                });
            });
        });
    }

    function materializeRemoteOnlyResult(rootPath, relPath, response) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        var fullPath = normalizedRel ? (normalizedRoot + '/' + normalizedRel) : normalizedRoot;
        var metadata = {
            path: fullPath,
            name: fileName(fullPath),
            parentPath: parentPath(fullPath),
            size: Number(response && response.size || 0) || 0,
            mimeType: String(response && response.mimeType || inferMimeType(normalizedRel)).trim() || 'application/octet-stream',
            isDir: !!(response && response.isDir),
            created: Number(response && response.modified || Date.now()) || Date.now(),
            modified: Number(response && response.modified || Date.now()) || Date.now(),
            appId: MANAGER_APP_ID,
            owner: (window.virtualFS && typeof window.virtualFS.getCurrentUser === 'function') ? window.virtualFS.getCurrentUser() : 'user',
            group: 'users',
            mode: response && response.isDir ? 493 : 420,
            perms: response && response.isDir ? 'drwxr-xr-x' : '-rw-r--r--',
            mirrorMounted: true,
            cached: false,
            dirty: false,
            remoteOnly: true,
            cacheState: 'remote-only'
        };
        var data = '';
        if (response && response.data instanceof ArrayBuffer) {
            data = response.data;
        } else if (response && response.contentBase64) {
            data = Uint8Array.from(atob(response.contentBase64), function (ch) { return ch.charCodeAt(0); }).buffer;
        }
        return {
            metadata: metadata,
            data: data
        };
    }

    function toBinaryBytes(data) {
        if (typeof data === 'string') {
            return new TextEncoder().encode(data);
        }
        if (data instanceof ArrayBuffer) {
            return new Uint8Array(data);
        }
        if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(data)) {
            return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength || 0);
        }
        return new TextEncoder().encode(String(data || ''));
    }

    function toBinaryArrayBuffer(data) {
        var bytes = toBinaryBytes(data);
        return bytes.buffer.slice(bytes.byteOffset || 0, (bytes.byteOffset || 0) + (bytes.byteLength || 0));
    }

    function toBase64FromBytes(bytes) {
        var binary = '';
        for (var i = 0; i < bytes.length; i += 1) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
    }

    function readResponseBuffer(response) {
        if (response && response.data instanceof ArrayBuffer) return response.data;
        if (response && response.contentBase64) {
            return Uint8Array.from(atob(response.contentBase64), function (ch) { return ch.charCodeAt(0); }).buffer;
        }
        return new ArrayBuffer(0);
    }

    function getContentSize(content) {
        if (typeof content === 'string') return content.length;
        if (typeof Blob !== 'undefined' && content instanceof Blob) return content.size || 0;
        if (content instanceof ArrayBuffer) return content.byteLength || 0;
        if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(content)) return content.byteLength || 0;
        return String(content || '').length;
    }

    function contentToArrayBuffer(content) {
        if (typeof Blob !== 'undefined' && content instanceof Blob && typeof content.arrayBuffer === 'function') {
            return content.arrayBuffer();
        }
        return Promise.resolve(toBinaryArrayBuffer(content));
    }

    function writeRemoteFileDirect(rootPath, relPath, content, mimeType, modified) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        var effectiveMimeType = String(mimeType || inferMimeType(normalizedRel)).trim() || 'application/octet-stream';
        var effectiveModified = Number(modified || Date.now()) || Date.now();
        bumpMirrorActivity('upload', 1, {
            rootPath: normalizedRoot,
            relPath: normalizedRel,
            op: 'remote-first-put'
        });
        return waitForWs(15000).then(function (ws) {
            if (!ws || (typeof ws.mirrorFilePutRaw !== 'function' && typeof ws.mirrorFilePut !== 'function')) {
                throw new Error('MIRROR_WS_UNAVAILABLE');
            }
            return contentToArrayBuffer(content).then(function (buffer) {
                if (ws && typeof ws.mirrorFilePutRaw === 'function') {
                    return ws.mirrorFilePutRaw(normalizedRoot, normalizedRel, buffer, {
                        mimeType: effectiveMimeType,
                        modified: effectiveModified
                    });
                }
                return ws.mirrorFilePut(normalizedRoot, normalizedRel, {
                    isDir: false,
                    mimeType: effectiveMimeType,
                    modified: effectiveModified,
                    contentBase64: toBase64FromBytes(new Uint8Array(buffer))
                });
            });
        }).finally(function () {
            bumpMirrorActivity('upload', -1, {
                rootPath: normalizedRoot,
                relPath: normalizedRel,
                op: 'remote-first-put'
            });
        });
    }

    function executeFlushJob(ws, rootPath, candidate) {
        var normalizedRoot = normalizePath(rootPath);
        var entry = candidate && candidate.entry ? candidate.entry : null;
        if (!entry) return Promise.resolve(false);
        if (candidate.isDelete) {
            return ws.mirrorFileDelete(normalizedRoot, candidate.relPath, entry.meta || {});
        }
        if (candidate.isDir) {
            return ws.mirrorFilePut(normalizedRoot, candidate.relPath, {
                isDir: true,
                mimeType: '',
                modified: Number(entry.meta && entry.meta.modified || Date.now()) || Date.now()
            });
        }
        var cachePath = cachePathFor(normalizedRoot, candidate.relPath);
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.readBlob !== 'function') {
            return Promise.reject(new Error('MIRROR_RAW_VFS_UNAVAILABLE'));
        }
        return raw.readBlob(cachePath).then(function (result) {
            var blob = result && result.blob instanceof Blob
                ? result.blob
                : new Blob([result && result.blob ? result.blob : []], {
                    type: String(entry.meta && entry.meta.mimeType || inferMimeType(candidate.relPath)).trim() || 'application/octet-stream'
                });
            var mimeType = String(entry.meta && entry.meta.mimeType || (result && result.metadata && result.metadata.mimeType) || blob.type || inferMimeType(candidate.relPath)).trim() || 'application/octet-stream';
            var modified = Number(entry.meta && entry.meta.modified || (result && result.metadata && result.metadata.modified) || Date.now()) || Date.now();
            if (ws && typeof ws.mirrorFilePutRaw === 'function') {
                trace('file:upload-chunked-start', {
                    rootPath: normalizedRoot,
                    relPath: candidate.relPath,
                    size: blob.size || 0
                });
                return blob.arrayBuffer().then(function (buffer) {
                    return ws.mirrorFilePutRaw(normalizedRoot, candidate.relPath, buffer, {
                        mimeType: mimeType,
                        modified: modified
                    });
                }).then(function (response) {
                    trace('file:upload-chunked-done', {
                        rootPath: normalizedRoot,
                        relPath: candidate.relPath,
                        size: blob.size || 0
                    });
                    return response;
                });
            }
            return blob.arrayBuffer().then(function (buffer) {
                var bytes = new Uint8Array(buffer);
            return ws.mirrorFilePut(normalizedRoot, candidate.relPath, {
                isDir: false,
                mimeType: mimeType,
                modified: modified,
                contentBase64: toBase64FromBytes(bytes)
            });
            });
        });
    }

    function ensureCachedFile(rootPath, relPath, options) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        var cachePath = cachePathFor(normalizedRoot, normalizedRel);
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.read !== 'function') {
            return Promise.reject(new Error('MIRROR_RAW_VFS_UNAVAILABLE'));
        }
        var opts = options || {};
        return Promise.all([
            getManifestEntry(normalizedRoot, normalizedRel),
            raw.getMetadata(cachePath).catch(function () { return null; })
        ]).then(function (parts) {
            var manifest = parts[0];
            var cacheMeta = parts[1];
            var root = getRoot(normalizedRoot);
            var activeManifestRevision = Number(root && root.manifestRevision || 0) || 0;
            var cacheRevisionMatches = !activeManifestRevision || !manifest || Number(cacheMeta && cacheMeta.cacheManifestRevision || 0) === activeManifestRevision;
            var cacheFresh = !!cacheMeta && (!!opts.preferCache || !manifest || (cacheRevisionMatches && (Number(cacheMeta.modified) || 0) >= (Number(manifest.modified) || 0) && Number(cacheMeta.size || 0) === Number(manifest.size || 0)));
            if (cacheFresh) {
                trace('file:cache-hit', {
                    rootPath: normalizedRoot,
                    relPath: normalizedRel
                });
                return markManifestEntryCached(normalizedRoot, normalizedRel, {
                    modified: Number(cacheMeta && cacheMeta.modified || (manifest && manifest.modified) || Date.now()) || Date.now(),
                    size: Number(cacheMeta && cacheMeta.size || (manifest && manifest.size) || 0) || 0,
                    mimeType: String(cacheMeta && cacheMeta.mimeType || (manifest && manifest.mimeType) || inferMimeType(normalizedRel)).trim() || 'application/octet-stream',
                    cacheManifestRevision: Number(cacheMeta && cacheMeta.cacheManifestRevision || activeManifestRevision || 0) || 0
                }).then(function () {
                    return raw.read(cachePath);
                }).then(function (result) {
                    return materializeFileResult(normalizedRoot, normalizedRel, result);
                });
            }
            trace('file:fetch-start', {
                rootPath: normalizedRoot,
                relPath: normalizedRel,
                preferCache: !!opts.preferCache
            });
            bumpMirrorActivity('download', 1, {
                rootPath: normalizedRoot,
                relPath: normalizedRel
            });
            return waitForWs(15000).then(function (ws) {
                if (!ws || typeof ws.mirrorFileGet !== 'function') {
                    throw new Error('MIRROR_WS_UNAVAILABLE');
                }
                var expectedSize = Number(manifest && manifest.size || 0) || 0;
                var useChunkedFetch = typeof ws.mirrorFileGetRaw === 'function';
                if (useChunkedFetch) {
                    trace('file:fetch-chunked-start', {
                        rootPath: normalizedRoot,
                        relPath: normalizedRel,
                        size: expectedSize
                    });
                }
                var fetchPromise = useChunkedFetch
                    ? ws.mirrorFileGetRaw(normalizedRoot, normalizedRel, { responseType: 'arrayBuffer' })
                    : ws.mirrorFileGet(normalizedRoot, normalizedRel);
                return fetchPromise.then(function (response) {
                    var mimeType = String(response && response.mimeType || (manifest && manifest.mimeType) || inferMimeType(normalizedRel)).trim() || 'application/octet-stream';
                    var isDir = !!(response && response.isDir);
                    if (isDir) {
                return ensureDirRaw(cachePath).then(function () {
                    return { metadata: { path: cachePath, isDir: true }, data: null };
                });
            }
                    var data = readResponseBuffer(response);
                    var fileSize = Number(response && response.size || (data && data.byteLength) || 0) || 0;
                    return ensureCacheAdmission(normalizedRoot, normalizedRel, fileSize, {
                        forceCache: !!opts.forceCache
                    }).then(function (decision) {
                        if (!decision || !decision.allowCache) {
                            trace('cache-policy:deny', {
                                rootPath: normalizedRoot,
                                relPath: normalizedRel,
                                size: fileSize,
                                reason: decision && decision.reason ? decision.reason : 'policy',
                                evictedBytes: Number(decision && decision.eviction && decision.eviction.freedBytes || 0) || 0
                            });
                            return markManifestEntryRemoteOnly(normalizedRoot, normalizedRel, {
                                modified: Number(response && response.modified || (manifest && manifest.modified) || Date.now()) || Date.now(),
                                size: fileSize,
                                mimeType: mimeType,
                                lastAccessed: Date.now()
                            }).then(function () {
                                trace('file:remote-only-fetch', {
                                    rootPath: normalizedRoot,
                                    relPath: normalizedRel,
                                    mimeType: mimeType,
                                    reason: decision && decision.reason ? decision.reason : 'policy'
                                });
                                return materializeRemoteOnlyResult(normalizedRoot, normalizedRel, {
                                    data: data,
                                    size: fileSize,
                                    mimeType: mimeType,
                                    modified: Number(response && response.modified || (manifest && manifest.modified) || Date.now()) || Date.now(),
                                    isDir: false
                                });
                            });
                        }
                        trace('cache-policy:admit', {
                            rootPath: normalizedRoot,
                            relPath: normalizedRel,
                            size: fileSize,
                            reason: decision.reason || 'within-budget',
                            evictedBytes: Number(decision && decision.eviction && decision.eviction.freedBytes || 0) || 0
                        });
                        var currentManifestRevision = Number(getRoot(normalizedRoot) && getRoot(normalizedRoot).manifestRevision || 0) || 0;
                        return ensureDirRaw(parentPath(cachePath)).then(function () {
                            return raw.write(cachePath, data, MANAGER_APP_ID, mimeType, { skipMirrorSync: true, skipVersioning: true });
                        }).then(function () {
                            if (typeof raw.updateMetadata === 'function') {
                                return raw.updateMetadata(cachePath, {
                                    modified: Number(response && response.modified || (manifest && manifest.modified) || Date.now()) || Date.now(),
                                    mimeType: mimeType,
                                    size: fileSize,
                                    cacheManifestRevision: currentManifestRevision
                                }).catch(function () { return true; });
                            }
                            return true;
                        }).then(function () {
                            return markManifestEntryCached(normalizedRoot, normalizedRel, {
                                modified: Number(response && response.modified || (manifest && manifest.modified) || Date.now()) || Date.now(),
                                size: fileSize,
                                mimeType: mimeType,
                                cacheManifestRevision: currentManifestRevision,
                                lastAccessed: Date.now()
                            });
                        }).then(function () {
                            trace(useChunkedFetch ? 'file:fetch-chunked-done' : 'file:fetch-done', {
                                rootPath: normalizedRoot,
                                relPath: normalizedRel,
                                mimeType: mimeType,
                                size: fileSize
                            });
                            return raw.read(cachePath);
                        }).then(function (result) {
                            return materializeFileResult(normalizedRoot, normalizedRel, result);
                        });
                    });
                });
            }).catch(function (error) {
                if (cacheMeta) {
                    trace('file:cache-fallback', {
                        rootPath: normalizedRoot,
                        relPath: normalizedRel,
                        error: error && error.message ? error.message : String(error || 'unknown')
                    });
                    return markManifestEntryCached(normalizedRoot, normalizedRel, {
                        modified: Number(cacheMeta.modified || (manifest && manifest.modified) || Date.now()) || Date.now(),
                        size: Number(cacheMeta.size || (manifest && manifest.size) || 0) || 0,
                        mimeType: String(cacheMeta.mimeType || (manifest && manifest.mimeType) || inferMimeType(normalizedRel)).trim() || 'application/octet-stream'
                    }).then(function () {
                        return raw.read(cachePath);
                    }).then(function (result) {
                        return materializeFileResult(normalizedRoot, normalizedRel, result);
                    });
                }
                if (manifest && manifest.remoteOnly) {
                    throw new Error('MIRROR_REMOTE_ONLY_OFFLINE');
                }
                trace('file:cache-miss', {
                    rootPath: normalizedRoot,
                    relPath: normalizedRel,
                    error: error && error.message ? error.message : String(error || 'unknown')
                });
                throw error && error.message ? error : new Error('MIRROR_CACHE_MISS_OFFLINE');
            }).finally(function () {
                bumpMirrorActivity('download', -1, {
                    rootPath: normalizedRoot,
                    relPath: normalizedRel
                });
            });
        });
    }

    function hydratePinnedFiles(rootPath) {
        var root = getRoot(rootPath);
        if (!root || !Array.isArray(root.pinnedFiles) || !root.pinnedFiles.length) return Promise.resolve(true);
        var chain = Promise.resolve();
        root.pinnedFiles.forEach(function (relPath) {
            chain = chain.then(function () {
                return ensureCachedFile(root.rootPath, relPath).catch(function () { return false; });
            });
        });
        return chain.then(function () { return true; });
    }

    function refreshManifest(rootPath, options) {
        var normalizedRoot = normalizePath(rootPath);
        var root = getRoot(normalizedRoot);
        if (!root) return Promise.reject(new Error('Mirror root not registered: ' + normalizedRoot));
        if (_refreshPromises[normalizedRoot]) return _refreshPromises[normalizedRoot];
        var opts = options || {};
        trace('refresh:start', {
            rootPath: normalizedRoot,
            hydratePinned: opts.hydratePinned !== false,
            reason: String(opts.reason || '').trim()
        });
        _refreshPromises[normalizedRoot] = waitForWs(10000).then(function (ws) {
            if (!ws || typeof ws.mirrorManifestGet !== 'function') throw new Error('MIRROR_WS_UNAVAILABLE');
            return subscribeRoot(normalizedRoot).catch(function () { return false; }).then(function () {
                return ws.mirrorManifestGet(normalizedRoot);
            });
        }).then(function (result) {
            var entries = Array.isArray(result && result.entries) ? result.entries : [];
            var incomingManifestRevision = Number(result && result.revision || Date.now()) || Date.now();
            return replaceManifest(normalizedRoot, entries, {
                manifestRevision: incomingManifestRevision
            }).then(function () {
                return updateRoot(normalizedRoot, {
                    manifestRevision: incomingManifestRevision,
                    lastRefreshAt: Date.now(),
                    lastError: ''
                });
            }).then(function () {
                if (opts.hydratePinned === false) return true;
                return hydratePinnedFiles(normalizedRoot);
            }).then(function () {
                trace('refresh:done', {
                    rootPath: normalizedRoot,
                    entryCount: entries.length
                });
                return getRootStatus(normalizedRoot);
            });
        }).catch(function (error) {
            return updateRoot(normalizedRoot, {
                lastError: error && error.message ? error.message : String(error || 'unknown')
            }).catch(function () { return null; }).then(function () {
                trace('refresh:error', {
                    rootPath: normalizedRoot,
                    error: error && error.message ? error.message : String(error || 'unknown')
                });
                throw error;
            });
        }).finally(function () {
            delete _refreshPromises[normalizedRoot];
        });
        return _refreshPromises[normalizedRoot];
    }

    function flushDirty(rootPath, options) {
        var normalizedRoot = normalizePath(rootPath);
        var root = getRoot(normalizedRoot);
        if (!root) return Promise.reject(new Error('Mirror root not registered: ' + normalizedRoot));
        if (!isPushCapableRoot(root)) {
            clearScheduledFlush(normalizedRoot, 'pull-only-root');
            return clearDirtyEntries(normalizedRoot).catch(function () { return false; }).then(function () {
                return updateRoot(normalizedRoot, {
                    lastError: '',
                    lastFlushAt: Date.now()
                }).catch(function () { return root; });
            }).then(function () {
                return getRootStatus(normalizedRoot);
            });
        }
        clearScheduledFlush(normalizedRoot, 'flush-start');
        if (_flushPromises[normalizedRoot]) return _flushPromises[normalizedRoot];
        var opts = options || {};
        var includeFailed = typeof opts.includeFailed === 'boolean' ? opts.includeFailed : !opts.scheduled;
        var maxEntries = Number(opts.maxEntries) > 0 ? Math.max(1, Math.floor(Number(opts.maxEntries))) : 0;
        trace('flush:start', {
            rootPath: normalizedRoot,
            reason: String(opts.reason || '').trim(),
            includeFailed: includeFailed,
            maxEntries: maxEntries || 0
        });
        _flushPromises[normalizedRoot] = listFlushCandidates(normalizedRoot, {
            includeFailed: includeFailed
        }).then(function (candidates) {
            if (!candidates.length) {
                return updateRoot(normalizedRoot, {
                    lastError: '',
                    lastFlushAt: Date.now(),
                    lastSync: Date.now()
                }).then(function () { return getRootStatus(normalizedRoot); });
            }
            var selected = maxEntries ? candidates.slice(0, maxEntries) : candidates.slice();
            return waitForWs(15000).then(function (ws) {
                if (!ws) throw new Error('MIRROR_WS_UNAVAILABLE');
                var processedCount = 0;
                var successCount = 0;
                var failedCount = 0;
                var lastErrorMessage = '';
                var chain = Promise.resolve();
                selected.forEach(function (candidate) {
                    chain = chain.then(function () {
                        var candidateIds = Array.isArray(candidate.entry && candidate.entry._coalescedIds) && candidate.entry._coalescedIds.length
                            ? candidate.entry._coalescedIds.slice()
                            : [candidate.entry.id];
                        processedCount += 1;
                        trace('job:pick', {
                            rootPath: normalizedRoot,
                            relPath: candidate.relPath,
                            op: String(candidate.entry && candidate.entry.op || 'put'),
                            className: candidate.className,
                            rawSize: candidate.rawSize,
                            effectiveSize: candidate.effectiveSize,
                            waitMs: candidate.waitMs
                        });
                        return setDirtyEntriesStatus(normalizedRoot, candidateIds, 'syncing').then(function () {
                            bumpMirrorActivity('upload', 1, {
                                rootPath: normalizedRoot,
                                relPath: candidate.relPath,
                                op: String(candidate.entry && candidate.entry.op || 'put')
                            });
                            return executeFlushJob(ws, normalizedRoot, candidate).finally(function () {
                                bumpMirrorActivity('upload', -1, {
                                    rootPath: normalizedRoot,
                                    relPath: candidate.relPath,
                                    op: String(candidate.entry && candidate.entry.op || 'put')
                                });
                            });
                        }).then(function (result) {
                            var afterSuccess = Promise.resolve(true);
                            if (!candidate.isDelete) {
                                afterSuccess = afterSuccess.then(function () {
                                    return markManifestEntrySynced(normalizedRoot, candidate.relPath);
                                });
                            }
                            return afterSuccess.then(function () {
                                return clearDirtyEntries(normalizedRoot, candidateIds);
                            }).then(function () {
                                successCount += 1;
                                trace('job:done', {
                                    rootPath: normalizedRoot,
                                    relPath: candidate.relPath,
                                    op: String(candidate.entry && candidate.entry.op || 'put'),
                                    className: candidate.className,
                                    rawSize: candidate.rawSize,
                                    absolutePath: result && result.absolutePath ? String(result.absolutePath) : ''
                                });
                            });
                        }).catch(function (error) {
                            failedCount += 1;
                            lastErrorMessage = error && error.message ? error.message : String(error || 'unknown');
                            return setDirtyEntriesStatus(normalizedRoot, candidateIds, 'failed', lastErrorMessage).then(function () {
                                trace('job:error', {
                                    rootPath: normalizedRoot,
                                    relPath: candidate.relPath,
                                    op: String(candidate.entry && candidate.entry.op || 'put'),
                                    className: candidate.className,
                                    error: lastErrorMessage
                                });
                                return false;
                            });
                        });
                    });
                });
                return chain.then(function () {
                    var now = Date.now();
                    return updateRoot(normalizedRoot, {
                        lastFlushAt: now,
                        lastSync: successCount > 0 ? now : root.lastSync,
                        lastError: failedCount > 0 ? lastErrorMessage : ''
                    }).then(function () {
                        return listFlushCandidates(normalizedRoot, {
                            includeFailed: false
                        });
                    }).then(function (remaining) {
                        if (maxEntries && remaining.length && root.autoFlush) {
                            queueFlushImmediate(normalizedRoot, 'scheduled-continue');
                        }
                        trace('flush:done', {
                            rootPath: normalizedRoot,
                            processed: processedCount,
                            flushed: successCount,
                            failed: failedCount,
                            remaining: remaining.length
                        });
                        if (failedCount > 0 && root.autoFlush) {
                            queueFailedRetry(normalizedRoot, FAILED_RETRY_DELAY_MS, 'retry-failed');
                        }
                        if (failedCount > 0) {
                            throw new Error(lastErrorMessage || 'One or more mirror jobs failed');
                        }
                        return getRootStatus(normalizedRoot);
                    });
                });
            });
        }).catch(function (error) {
            return updateRoot(normalizedRoot, {
                lastError: error && error.message ? error.message : String(error || 'unknown')
            }).catch(function () { return null; }).then(function () {
                trace('flush:error', {
                    rootPath: normalizedRoot,
                    error: error && error.message ? error.message : String(error || 'unknown')
                });
                throw error;
            });
        }).finally(function () {
            delete _flushPromises[normalizedRoot];
            scheduleFlushRunner();
        });
        return _flushPromises[normalizedRoot];
    }

    function registerProvider(rootPath) {
        var normalizedRoot = normalizePath(rootPath);
        if (!normalizedRoot || _providersRegistered[normalizedRoot]) return true;
        if (!window.virtualFS || typeof window.virtualFS.registerProvider !== 'function') return false;
        window.virtualFS.registerProvider(normalizedRoot, {
            read: function (_path, context) {
                var rel = normalizePath(context.relativePath);
                var fullPath = rel ? (normalizedRoot + '/' + rel) : normalizedRoot;
                var raw = window.virtualFS && window.virtualFS.raw;
                return ensureCachedFile(normalizedRoot, rel, { preferCache: true }).catch(function () {
                    if (!raw || typeof raw.read !== 'function') throw new Error('MIRROR_FILE_NOT_FOUND');
                    return raw.read(fullPath);
                });
            },
            readBlob: function (_path, context) {
                var rel = normalizePath(context.relativePath);
                var cachePath = cachePathFor(normalizedRoot, rel);
                var raw = window.virtualFS && window.virtualFS.raw;
                var fullPath = rel ? (normalizedRoot + '/' + rel) : normalizedRoot;
                var buildBlobResult = function (blobResult) {
                    var blob = blobResult && blobResult.blob instanceof Blob
                        ? blobResult.blob
                        : new Blob([blobResult && blobResult.blob ? blobResult.blob : []], {
                            type: String(blobResult && blobResult.metadata && blobResult.metadata.mimeType || inferMimeType(rel)).trim() || 'application/octet-stream'
                        });
                    var metadata = blobResult && blobResult.metadata ? Object.assign({}, blobResult.metadata) : {
                        path: fullPath,
                        name: fileName(fullPath),
                        parentPath: parentPath(fullPath),
                        size: blob.size || 0,
                        mimeType: blob.type || inferMimeType(rel) || 'application/octet-stream',
                        created: Date.now(),
                        modified: Date.now(),
                        appId: MANAGER_APP_ID,
                        isDir: false,
                        owner: (window.virtualFS && typeof window.virtualFS.getCurrentUser === 'function') ? window.virtualFS.getCurrentUser() : 'user',
                        group: 'users',
                        mode: 420,
                        perms: '-rw-r--r--'
                    };
                    metadata.path = fullPath;
                    metadata.name = fileName(fullPath);
                    metadata.parentPath = parentPath(fullPath);
                    metadata.size = Number(metadata.size || blob.size || 0) || 0;
                    metadata.mimeType = String(metadata.mimeType || blob.type || inferMimeType(rel)).trim() || 'application/octet-stream';
                    metadata.mirrorMounted = true;
                    return {
                        metadata: metadata,
                        blob: blob
                    };
                };
                if (raw && typeof raw.readBlob === 'function') {
                    return raw.readBlob(cachePath).then(buildBlobResult).catch(function () {
                        return ensureCachedFile(normalizedRoot, rel, { preferCache: true }).then(function (remoteResult) {
                            if (remoteResult && remoteResult.metadata && remoteResult.metadata.remoteOnly) {
                                var remoteMimeType = String(remoteResult.metadata.mimeType || inferMimeType(rel)).trim() || 'application/octet-stream';
                                return {
                                    metadata: remoteResult.metadata,
                                    blob: remoteResult.data instanceof Blob
                                        ? remoteResult.data
                                        : new Blob([remoteResult.data == null ? '' : remoteResult.data], { type: remoteMimeType })
                                };
                            }
                            return raw.readBlob(cachePath).then(buildBlobResult);
                        }).catch(function () {
                            return raw.readBlob(fullPath).then(buildBlobResult);
                        });
                    });
                }
                return ensureCachedFile(normalizedRoot, rel, { preferCache: true }).then(function (result) {
                    var metadata = result && result.metadata ? result.metadata : null;
                    var mimeType = String(metadata && metadata.mimeType || inferMimeType(rel)).trim() || 'application/octet-stream';
                    var data = result ? result.data : null;
                    var blob = data instanceof Blob
                        ? data
                        : new Blob([data == null ? '' : data], { type: mimeType });
                    return {
                        metadata: metadata,
                        blob: blob
                    };
                });
            },
            write: function (_path, content, appId, mimeType, options, context) {
                var rel = normalizePath(context.relativePath);
                var cachePath = cachePathFor(normalizedRoot, rel);
                var fullPath = rel ? (normalizedRoot + '/' + rel) : normalizedRoot;
                var raw = window.virtualFS && window.virtualFS.raw;
                var canPush = isPushCapableRoot(getRoot(normalizedRoot));
                if (!raw || typeof raw.write !== 'function') {
                    return Promise.reject(new Error('MIRROR_RAW_VFS_UNAVAILABLE'));
                }
                var now = Date.now();
                var size = 0;
                var effectiveMimeType = mimeType || inferMimeType(rel);
                if (isRemoteFirstMode() && canPush) {
                    size = getContentSize(content);
                    trace('remote-first:write-start', {
                        rootPath: normalizedRoot,
                        relPath: rel,
                        size: size,
                        reason: getRemoteFirstReason()
                    });
                    return writeRemoteFileDirect(normalizedRoot, rel, content, effectiveMimeType, now).then(function () {
                        var cacheLocal = isPinnedFile(normalizedRoot, rel);
                        var localWrite = Promise.resolve({ cacheOk: false });
                        if (cacheLocal) {
                            localWrite = ensureDirRaw(parentPath(cachePath)).then(function () {
                                return raw.write(cachePath, content, appId || MANAGER_APP_ID, effectiveMimeType, {
                                    skipMirrorSync: true,
                                    skipVersioning: true
                                });
                            }).then(function () {
                                return { cacheOk: true };
                            }).catch(function () {
                                return { cacheOk: false };
                            });
                        }
                        return localWrite.then(function (writeState) {
                            return ensureManifestAncestors(normalizedRoot, rel).then(function () {
                                return putManifestEntry(normalizedRoot, {
                                    relPath: rel,
                                    name: fileName(rel),
                                    isDir: false,
                                    size: size,
                                    modified: now,
                                    lastAccessed: now,
                                    mimeType: effectiveMimeType,
                                    cached: !!writeState.cacheOk,
                                    dirty: false,
                                    remoteOnly: !writeState.cacheOk,
                                    remoteBacked: true
                                });
                            }).then(function () {
                                trace('remote-first:write-done', {
                                    rootPath: normalizedRoot,
                                    relPath: rel,
                                    cached: !!writeState.cacheOk
                                });
                                if (typeof raw.getMetadata === 'function' && writeState.cacheOk) {
                                    return raw.getMetadata(cachePath).catch(function () { return null; }).then(function (meta) {
                                        return buildProviderMetaFromRaw(normalizedRoot, rel, meta, {
                                            size: size,
                                            mimeType: effectiveMimeType,
                                            modified: now,
                                            created: meta && meta.created ? meta.created : now,
                                            appId: appId || MANAGER_APP_ID,
                                            isDir: false
                                        });
                                    });
                                }
                                return buildProviderMetaFromRaw(normalizedRoot, rel, null, {
                                    size: size,
                                    mimeType: effectiveMimeType,
                                    modified: now,
                                    created: now,
                                    appId: appId || MANAGER_APP_ID,
                                    isDir: false,
                                    remoteOnly: true
                                });
                            });
                        });
                    }).catch(function (error) {
                        trace('remote-first:write-error', {
                            rootPath: normalizedRoot,
                            relPath: rel,
                            error: error && error.message ? error.message : String(error || 'unknown')
                        });
                        throw error;
                    });
                }
                return Promise.allSettled([
                    ensureDirRaw(parentPath(cachePath)).then(function () {
                        return raw.write(cachePath, content, appId || MANAGER_APP_ID, effectiveMimeType, {
                            skipMirrorSync: true,
                            skipVersioning: !!(options && options.skipVersioning)
                        });
                    }),
                    ensureDirRaw(parentPath(fullPath)).then(function () {
                        return raw.write(fullPath, content, appId || MANAGER_APP_ID, effectiveMimeType, {
                            skipMirrorSync: true,
                            skipVersioning: !!(options && options.skipVersioning)
                        });
                    })
                ]).then(function (writeResults) {
                    var cacheOk = writeResults[0] && writeResults[0].status === 'fulfilled';
                    var localOk = writeResults[1] && writeResults[1].status === 'fulfilled';
                    if (!cacheOk && !localOk) {
                        var firstError = (writeResults[0] && writeResults[0].reason) || (writeResults[1] && writeResults[1].reason) || new Error('MIRROR_WRITE_FAILED');
                        throw firstError;
                    }
                    return {
                        cacheOk: cacheOk,
                        localOk: localOk
                    };
                }).then(function (writeState) {
                    return ensureManifestAncestors(normalizedRoot, rel).then(function () {
                        return writeState;
                    });
                }).then(function (writeState) {
                    if (typeof content === 'string') size = content.length;
                    else if (typeof Blob !== 'undefined' && content instanceof Blob) size = content.size || 0;
                    else if (content instanceof ArrayBuffer) size = content.byteLength || 0;
                    else if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(content)) size = content.byteLength || 0;
                    else size = String(content || '').length;
                    return putManifestEntry(normalizedRoot, {
                        relPath: rel,
                        name: fileName(rel),
                        isDir: false,
                        size: size,
                        modified: now,
                        lastAccessed: now,
                        mimeType: effectiveMimeType,
                        cached: true,
                        dirty: !!writeState.cacheOk && canPush,
                        remoteOnly: false
                    }).then(function () {
                        return writeState;
                    });
                }).then(function (writeState) {
                    if (!writeState.cacheOk || !canPush) return false;
                    return addDirtyEntry(normalizedRoot, 'put', rel, {
                        mimeType: effectiveMimeType,
                        modified: now,
                        size: size
                    }).then(function () {
                        return writeState;
                    });
                }).then(function (writeState) {
                    if (writeState.cacheOk && canPush) queueFlush(normalizedRoot, 'write');
                    if (typeof raw.getMetadata === 'function') {
                        return raw.getMetadata(fullPath).catch(function () { return null; }).then(function (meta) {
                            return buildProviderMetaFromRaw(normalizedRoot, rel, meta, {
                                size: size,
                                mimeType: effectiveMimeType,
                                modified: now,
                                created: meta && meta.created ? meta.created : now,
                                appId: appId || MANAGER_APP_ID,
                                isDir: false
                            });
                        });
                    }
                    return buildProviderMetaFromRaw(normalizedRoot, rel, null, {
                        size: size,
                        mimeType: effectiveMimeType,
                        modified: now,
                        created: now,
                        appId: appId || MANAGER_APP_ID,
                        isDir: false
                    });
                });
            },
            deleteFile: function (_path, _options, context) {
                var rel = normalizePath(context.relativePath);
                var raw = window.virtualFS && window.virtualFS.raw;
                var cachePath = cachePathFor(normalizedRoot, rel);
                var fullPath = rel ? (normalizedRoot + '/' + rel) : normalizedRoot;
                var canPush = isPushCapableRoot(getRoot(normalizedRoot));
                var work = Promise.resolve(true);
                if (isRemoteFirstMode() && canPush) {
                    trace('remote-first:delete-start', {
                        rootPath: normalizedRoot,
                        relPath: rel,
                        reason: getRemoteFirstReason()
                    });
                    return waitForWs(15000).then(function (ws) {
                        if (!ws || typeof ws.mirrorFileDelete !== 'function') throw new Error('MIRROR_WS_UNAVAILABLE');
                        return ws.mirrorFileDelete(normalizedRoot, rel, { modified: Date.now() });
                    }).then(function () {
                        if (raw && typeof raw.deleteFile === 'function') {
                            return Promise.allSettled([
                                raw.deleteFile(cachePath, { skipMirrorSync: true, safeCacheCleanup: true }).catch(function () { return false; }),
                                raw.deleteFile(fullPath, { skipMirrorSync: true, safeCacheCleanup: true }).catch(function () { return false; })
                            ]);
                        }
                        return true;
                    }).then(function () {
                        return deleteManifestEntry(normalizedRoot, rel);
                    }).then(function () {
                        trace('remote-first:delete-done', {
                            rootPath: normalizedRoot,
                            relPath: rel
                        });
                        return true;
                    }).catch(function (error) {
                        trace('remote-first:delete-error', {
                            rootPath: normalizedRoot,
                            relPath: rel,
                            error: error && error.message ? error.message : String(error || 'unknown')
                        });
                        throw error;
                    });
                }
                if (raw && typeof raw.deleteFile === 'function') {
                    work = Promise.allSettled([
                        raw.deleteFile(cachePath, { skipMirrorSync: true }).catch(function () { return false; }),
                        raw.deleteFile(fullPath, { skipMirrorSync: true }).catch(function () { return false; })
                    ]).then(function () { return true; });
                }
                return work.then(function () {
                    return deleteManifestEntry(normalizedRoot, rel);
                }).then(function () {
                    if (!canPush) return true;
                    return addDirtyEntry(normalizedRoot, 'delete', rel, { modified: Date.now() });
                }).then(function () {
                    if (canPush) queueFlush(normalizedRoot, 'delete');
                    return true;
                });
            },
            list: function (_path, context) {
                var rel = normalizePath(context.relativePath);
                return Promise.all([
                    getManifestEntriesForParent(normalizedRoot, rel),
                    listUnderlyingEntries(normalizedRoot, rel)
                ]).then(function (parts) {
                    var entryMap = {};
                    (parts[0] || []).forEach(function (entry) {
                        var normalizedEntry = normalizeManifestEntry(normalizedRoot, entry);
                        entryMap[normalizedEntry.relPath] = normalizedEntry;
                    });
                    (parts[1] || []).forEach(function (entry) {
                        if (!entry || !entry.relPath) return;
                        var existing = entryMap[entry.relPath];
                        if (!existing) {
                            entryMap[entry.relPath] = entry;
                            return;
                        }
                        entryMap[entry.relPath] = normalizeManifestEntry(normalizedRoot, Object.assign({}, existing, {
                            name: entry.name || existing.name,
                            isDir: !!entry.isDir,
                            size: Number(entry.size || existing.size || 0) || 0,
                            modified: Number(entry.modified || existing.modified || 0) || 0,
                            mimeType: entry.mimeType || existing.mimeType,
                            cached: true,
                            remoteOnly: false
                        }));
                    });
                    var entries = Object.keys(entryMap).map(function (key) { return entryMap[key]; });
                    var root = getRoot(normalizedRoot);
                    if (shouldRevalidateManifest(root)) {
                        trace('list:revalidate', {
                            rootPath: normalizedRoot,
                            relPath: rel,
                            reason: root && root.lastRefreshAt ? 'stale-manifest' : 'initial-manifest'
                        });
                        refreshManifest(normalizedRoot, {
                            hydratePinned: true,
                            reason: root && root.lastRefreshAt ? 'provider-list-stale' : 'provider-list'
                        }).catch(function () {
                            return false;
                        });
                    }
                    return entries.slice().sort(function (a, b) {
                        if (!!a.isDir !== !!b.isDir) return a.isDir ? -1 : 1;
                        return String(a.name || '').localeCompare(String(b.name || ''));
                    }).map(function (entry) {
                        return buildListEntry(normalizedRoot, entry);
                    });
                });
            },
            mkdir: function (_path, appId, _options, context) {
                var rel = normalizePath(context.relativePath);
                var cachePath = cachePathFor(normalizedRoot, rel);
                var fullPath = rel ? (normalizedRoot + '/' + rel) : normalizedRoot;
                var now = Date.now();
                var canPush = isPushCapableRoot(getRoot(normalizedRoot));
                if (isRemoteFirstMode() && canPush) {
                    trace('remote-first:mkdir-start', {
                        rootPath: normalizedRoot,
                        relPath: rel,
                        reason: getRemoteFirstReason()
                    });
                    return waitForWs(15000).then(function (ws) {
                        if (!ws || typeof ws.mirrorFilePut !== 'function') throw new Error('MIRROR_WS_UNAVAILABLE');
                        return ws.mirrorFilePut(normalizedRoot, rel, {
                            isDir: true,
                            mimeType: '',
                            modified: now
                        });
                    }).then(function () {
                        return ensureManifestAncestors(normalizedRoot, rel);
                    }).then(function () {
                        return putManifestEntry(normalizedRoot, {
                            relPath: rel,
                            name: fileName(rel),
                            isDir: true,
                            size: 0,
                            modified: now,
                            mimeType: '',
                            cached: false,
                            dirty: false,
                            remoteOnly: true,
                            remoteBacked: true
                        });
                    }).then(function () {
                        trace('remote-first:mkdir-done', {
                            rootPath: normalizedRoot,
                            relPath: rel
                        });
                        return true;
                    }).catch(function (error) {
                        trace('remote-first:mkdir-error', {
                            rootPath: normalizedRoot,
                            relPath: rel,
                            error: error && error.message ? error.message : String(error || 'unknown')
                        });
                        throw error;
                    });
                }
                return Promise.allSettled([
                    ensureDirRaw(cachePath),
                    ensureDirRaw(fullPath)
                ]).then(function (mkdirResults) {
                    var cacheOk = mkdirResults[0] && mkdirResults[0].status === 'fulfilled';
                    var localOk = mkdirResults[1] && mkdirResults[1].status === 'fulfilled';
                    if (!cacheOk && !localOk) {
                        var firstError = (mkdirResults[0] && mkdirResults[0].reason) || (mkdirResults[1] && mkdirResults[1].reason) || new Error('MIRROR_MKDIR_FAILED');
                        throw firstError;
                    }
                    return {
                        cacheOk: cacheOk,
                        localOk: localOk
                    };
                }).then(function (mkdirState) {
                    return ensureManifestAncestors(normalizedRoot, rel).then(function () {
                        return mkdirState;
                    });
                }).then(function (mkdirState) {
                    return putManifestEntry(normalizedRoot, {
                        relPath: rel,
                        name: fileName(rel),
                        isDir: true,
                        size: 0,
                        modified: now,
                        mimeType: '',
                        cached: true,
                        dirty: !!mkdirState.cacheOk && canPush,
                        remoteOnly: false
                    }).then(function () {
                        return mkdirState;
                    });
                }).then(function (mkdirState) {
                    if (!mkdirState.cacheOk || !canPush) return false;
                    return addDirtyEntry(normalizedRoot, 'put', rel, {
                        isDir: true,
                        modified: now,
                        appId: appId || MANAGER_APP_ID
                    }).then(function () {
                        return mkdirState;
                    });
                }).then(function (mkdirState) {
                    if (mkdirState.cacheOk && canPush) queueFlush(normalizedRoot, 'mkdir');
                    return true;
                });
            },
            getMetadata: function (_path, context) {
                var rel = normalizePath(context.relativePath);
                if (!rel) return getRootMeta(normalizedRoot);
                return getManifestEntry(normalizedRoot, rel).then(function (entry) {
                    if (entry) return buildListEntry(normalizedRoot, entry);
                    return getUnderlyingMetadata(normalizedRoot, rel).then(function (meta) {
                        if (!meta) return null;
                        return buildProviderMetaFromRaw(normalizedRoot, rel, meta, {
                            isDir: !!meta.isDir
                        });
                    });
                });
            },
            updateMetadata: function (_path, updates, context) {
                var rel = normalizePath(context.relativePath);
                if (!rel) {
                    var root = getRoot(normalizedRoot);
                    if (!root) return null;
                    var merged = Object.assign({}, root, {});
                    if (updates && updates.mirrorConfig && typeof updates.mirrorConfig === 'object') {
                        if (updates.mirrorConfig.mode) merged.mode = String(updates.mirrorConfig.mode).trim().toLowerCase();
                        if (typeof updates.mirrorConfig.autoSync === 'boolean') merged.autoSync = updates.mirrorConfig.autoSync;
                        if (typeof updates.mirrorConfig.autoFlush === 'boolean') merged.autoFlush = updates.mirrorConfig.autoFlush;
                        if (typeof updates.mirrorConfig.priority !== 'undefined') merged.priority = normalizePriority(updates.mirrorConfig.priority, normalizedRoot, merged.priority);
                        if (typeof updates.mirrorConfig.lastSync !== 'undefined') merged.lastSync = Number(updates.mirrorConfig.lastSync) || 0;
                    }
                    if (typeof updates.lastError === 'string') merged.lastError = updates.lastError;
                    return putRootRecord(merged).then(function () { return getRootMeta(normalizedRoot); });
                }
                return getManifestEntry(normalizedRoot, rel).then(function (entry) {
                    if (!entry) return null;
                    var next = Object.assign({}, entry, updates || {});
                    return putManifestEntry(normalizedRoot, next).then(function () {
                        return buildListEntry(normalizedRoot, next);
                    });
                });
            }
        });
        _providersRegistered[normalizedRoot] = true;
        return true;
    }

    function registerRoot(rootPath, options) {
        var normalizedRoot = normalizePath(rootPath);
        if (!normalizedRoot) return Promise.reject(new Error('Invalid mirror root path'));
        if (isDeprecatedPublicHtmlMirrorRoot(normalizedRoot)) {
            return Promise.reject(new Error('public_html is remote-only and cannot be registered as a mirror root'));
        }
        var config = normalizeRootConfig(normalizedRoot, options, getRoot(normalizedRoot));
        return ensureVisibleRoot(normalizedRoot).then(function () {
            registerProvider(normalizedRoot);
            return putRootRecord(config);
        }).then(function () {
            return compactDirtyEntries(normalizedRoot).catch(function () { return 0; });
        }).then(function () {
            if (isPushCapableRoot(config)) return false;
            clearScheduledFlush(normalizedRoot, 'pull-only-root');
            return clearDirtyEntries(normalizedRoot).catch(function () { return false; }).then(function () {
                return updateRoot(normalizedRoot, { lastError: '' }).catch(function () { return config; });
            });
        }).then(function () {
            subscribeRoot(normalizedRoot).catch(function () { return false; });
            trace('registerRoot', {
                rootPath: normalizedRoot,
                mode: config.mode,
                autoSync: !!config.autoSync,
                autoFlush: !!config.autoFlush,
                priority: config.priority,
                priorityLabel: getPriorityLabel(config.priority)
            });
            if (config.enabled && config.remoteAuthoritative && (config.mode === 'pull' || config.mode === 'bidirectional' || config.autoSync)) {
                refreshManifest(normalizedRoot, {
                    hydratePinned: true,
                    reason: 'register-root'
                }).catch(function () {
                    return false;
                });
            }
            return config;
        });
    }

    function unregisterRoot(rootPath) {
        var normalizedRoot = normalizePath(rootPath);
        if (!normalizedRoot) return Promise.resolve(false);
        if (window.virtualFS && typeof window.virtualFS.unregisterProvider === 'function') {
            try {
                window.virtualFS.unregisterProvider(normalizedRoot);
            } catch (e) {
                // ignore
            }
        }
        delete _providersRegistered[normalizedRoot];
        clearScheduledFlush(normalizedRoot, 'unregister-root');
        return deleteRootRecord(normalizedRoot).then(function () {
            return clearDirtyEntries(normalizedRoot).catch(function () { return false; }).then(function () {
                return true;
            });
        });
    }

    function findMirroredDirForPath(path) {
        var normalizedPath = normalizePath(path);
        if (!normalizedPath) return Promise.resolve(null);
        var roots = Object.keys(_roots).sort(compareRoots);
        for (var i = 0; i < roots.length; i += 1) {
            if (startsWithPath(normalizedPath, roots[i])) {
                return Promise.resolve({
                    path: roots[i],
                    config: buildMirrorConfig(_roots[roots[i]])
                });
            }
        }
        return Promise.resolve(null);
    }

    function listMirroredDirs() {
        return Promise.resolve(Object.keys(_roots).sort(compareRoots).map(function (rootPath) {
            return {
                path: rootPath,
                config: buildMirrorConfig(_roots[rootPath])
            };
        }));
    }

    function buildRootStatus(rootPath, options) {
        var normalizedRoot = normalizePath(rootPath);
        var root = getRoot(normalizedRoot);
        var opts = options && typeof options === 'object' ? options : {};
        var includeDebug = !!opts.debug;
        if (!root) {
            return Promise.resolve({
                path: normalizedRoot,
                displayPath: toUiStoragePath(normalizedRoot),
                enabled: false,
                queueStats: { pending: 0, syncing: 0, failed: 0 },
                conflictCount: 0,
                conflictFiles: [],
                fileCount: 0
            });
        }
        return Promise.all([
            getAllManifestEntries(normalizedRoot),
            getDirtyEntries(normalizedRoot),
            getCacheUsageSummary(normalizedRoot).catch(function () {
                return { globalBytes: 0, rootBytes: 0 };
            }),
            listEvictableCacheEntries(normalizedRoot, { scope: 'root' }).catch(function () {
                return [];
            })
        ]).then(function (parts) {
            var manifestEntries = parts[0] || [];
            var dirtyEntries = parts[1] || [];
            var cacheUsage = parts[2] || { globalBytes: 0, rootBytes: 0 };
            var evictableEntries = parts[3] || [];
            var rawQueueStats = countDirtyQueueEntries(normalizedRoot, dirtyEntries, {
                includeFailed: true,
                coalesce: false,
                syncableOnly: false
            });
            var queueStats = countDirtyQueueEntries(normalizedRoot, dirtyEntries, {
                includeFailed: true,
                coalesce: true,
                syncableOnly: true
            });
            var cacheStats = { manifestOnly: 0, cached: 0, pinned: 0, dirty: 0, remoteOnly: 0, failed: 0 };
            manifestEntries.forEach(function (entry) {
                if (!entry || entry.isDir) return;
                var state = deriveCacheState(normalizedRoot, entry.relPath, entry);
                if (state === 'cached') cacheStats.cached += 1;
                else if (state === 'pinned') cacheStats.pinned += 1;
                else if (state === 'dirty') cacheStats.dirty += 1;
                else if (state === 'remote-only') cacheStats.remoteOnly += 1;
                else if (state === 'failed') cacheStats.failed += 1;
                else cacheStats.manifestOnly += 1;
            });
            return {
                path: normalizedRoot,
                displayPath: toUiStoragePath(normalizedRoot),
                enabled: true,
                serverPath: root.serverPath,
                mode: root.mode,
                autoSync: !!root.autoSync,
                autoFlush: !!root.autoFlush,
                priority: normalizePriority(root.priority, normalizedRoot, defaultRootPriority(normalizedRoot)),
                priorityLabel: getPriorityLabel(root.priority),
                cacheBudgetBytes: Number(root.cacheBudgetBytes) || defaultRootCacheBudget(normalizedRoot),
                maxAutoCacheFileBytes: Number(root.maxAutoCacheFileBytes) || defaultMaxAutoCacheFileBytes(normalizedRoot),
                globalCacheBudgetBytes: DEFAULT_GLOBAL_CACHE_BUDGET_BYTES,
                reservedFreeBytes: DEFAULT_RESERVED_FREE_BYTES,
                cacheUsageBytes: Number(cacheUsage.rootBytes) || 0,
                globalCacheUsageBytes: Number(cacheUsage.globalBytes) || 0,
                evictableCacheBytes: evictableEntries.reduce(function (sum, entry) {
                    return sum + (Number(entry && entry.size || 0) || 0);
                }, 0),
                cachePressure: (Number(cacheUsage.rootBytes) || 0) > (Number(root.cacheBudgetBytes) || defaultRootCacheBudget(normalizedRoot)),
                remoteAuthoritative: !!root.remoteAuthoritative,
                remoteFirst: isRemoteFirstMode(),
                remoteFirstReason: getRemoteFirstReason(),
                lastSync: Number(root.lastSync) || 0,
                lastFlushAt: Number(root.lastFlushAt) || 0,
                manifestRevision: Number(root.manifestRevision) || 0,
                scheduledFlush: !!getScheduledFlush(normalizedRoot),
                nextFlushAt: Number(getScheduledFlush(normalizedRoot) && getScheduledFlush(normalizedRoot).dueAt || 0) || 0,
                activeFlush: _flushSchedulerActiveRoot === normalizedRoot || !!_flushPromises[normalizedRoot],
                queueStats: queueStats,
                cacheStats: cacheStats,
                lastError: String(root.lastError || ''),
                conflictCount: 0,
                conflictFiles: [],
                fileCount: manifestEntries.filter(function (entry) { return entry && !entry.isDir; }).length,
                pinnedFiles: Array.isArray(root.pinnedFiles) ? root.pinnedFiles.slice() : [],
                excludes: Array.isArray(root.excludes) ? root.excludes.slice() : [],
                excludedCount: Array.isArray(root.excludes) ? root.excludes.length : 0,
                _rawQueueStats: rawQueueStats
            };
        }).then(function (status) {
            var rawQueueStats = status && status._rawQueueStats ? status._rawQueueStats : { pending: 0, syncing: 0, failed: 0 };
            if (status && status._rawQueueStats) {
                delete status._rawQueueStats;
            }
            if (includeDebug) {
                status.rawQueueStats = rawQueueStats;
            }
            return status;
        });
    }

    function getRootStatus(rootPath) {
        return buildRootStatus(rootPath, { debug: false });
    }

    function getRootDebugStatus(rootPath) {
        return buildRootStatus(rootPath, { debug: true });
    }

    function getActivityStatus() {
        var ws = getWs();
        var connected = !!(ws && typeof ws.isConnected === 'function' && ws.isConnected());
        return listMirrorDiagnostics().then(function (diagnostics) {
            var transfer = ws && typeof ws.getTransferLimitStatus === 'function'
                ? ws.getTransferLimitStatus()
                : null;
            var summary = {
                roots: diagnostics.length,
                connected: connected,
                downloading: _activeDownloadCount,
                uploading: _activeUploadCount,
                pending: 0,
                syncing: 0,
                failed: 0,
                dirty: 0,
                localOnly: 0,
                remoteOnly: 0,
                activeRoots: 0,
                scheduledRoots: 0,
                cachePressureRoots: 0,
                cachePressureBytes: 0,
                remoteFirst: isRemoteFirstMode(),
                remoteFirstReason: getRemoteFirstReason(),
                state: diagnostics.length ? 'ready' : 'idle',
                label: diagnostics.length ? 'Ready' : 'No mirrors enabled',
                badgeCount: 0,
                lastActivityAt: _lastActivityAt,
                transfer: transfer
            };
            (diagnostics || []).forEach(function (diag) {
                summary.pending += Number(diag && diag.queueStats && diag.queueStats.pending || 0) || 0;
                summary.syncing += Number(diag && diag.queueStats && diag.queueStats.syncing || 0) || 0;
                summary.failed += Number(diag && diag.queueStats && diag.queueStats.failed || 0) || 0;
                summary.dirty += Number(diag && diag.cacheStats && diag.cacheStats.dirty || 0) || 0;
                summary.localOnly += Number(diag && diag.excludedCount || 0) || 0;
                summary.remoteOnly += Number(diag && diag.cacheStats && diag.cacheStats.remoteOnly || 0) || 0;
                if (diag && diag.activeFlush) summary.activeRoots += 1;
                if (diag && diag.scheduledFlush) summary.scheduledRoots += 1;
                var usedBytes = Number(diag && diag.cacheUsageBytes || 0) || 0;
                var budgetBytes = Number(diag && diag.cacheBudgetBytes || 0) || 0;
                if ((diag && diag.cachePressure) || (budgetBytes > 0 && usedBytes >= Math.floor(budgetBytes * 0.85))) {
                    summary.cachePressureRoots += 1;
                    summary.cachePressureBytes += usedBytes;
                }
            });
            if (summary.roots && !summary.connected) {
                summary.state = 'offline';
                summary.label = 'Mirror offline';
                summary.badgeCount = Math.max(1, summary.failed || summary.pending || summary.dirty || 0);
            } else if (summary.failed > 0) {
                summary.state = 'failed';
                summary.label = 'Mirror failures';
                summary.badgeCount = summary.failed;
            } else if (summary.uploading > 0 && summary.downloading > 0) {
                summary.state = 'busy';
                summary.label = 'Uploading and downloading';
                summary.badgeCount = summary.uploading + summary.downloading;
            } else if (summary.uploading > 0 || summary.syncing > 0) {
                summary.state = 'uploading';
                summary.label = 'Uploading';
                summary.badgeCount = summary.uploading + summary.syncing;
            } else if (summary.downloading > 0) {
                summary.state = 'downloading';
                summary.label = 'Downloading';
                summary.badgeCount = summary.downloading;
            } else if (summary.dirty > 0 || summary.pending > 0) {
                summary.state = 'unsynced';
                summary.label = 'Unsynced changes';
                summary.badgeCount = summary.dirty + summary.pending;
            } else if (summary.localOnly > 0) {
                summary.state = 'local-only';
                summary.label = 'Local-only items';
                summary.badgeCount = summary.localOnly;
            } else if (summary.cachePressureRoots > 0) {
                summary.state = 'pressure';
                summary.label = 'Cache pressure';
                summary.badgeCount = summary.cachePressureRoots;
            } else if (summary.remoteFirst) {
                summary.state = 'remote-first';
                summary.label = 'Remote-first storage';
                summary.badgeCount = 0;
            } else if (summary.remoteOnly > 0) {
                summary.state = 'remote-only';
                summary.label = 'Remote-only files';
                summary.badgeCount = 0;
            }
            return summary;
        });
    }

    function trimCache(rootPath, options) {
        var normalizedRoot = normalizePath(rootPath);
        var opts = options || {};
        var scope = normalizedRoot ? 'root' : String(opts.scope || 'global').trim().toLowerCase();
        if (scope === 'root' && !normalizedRoot) {
            return Promise.reject(new Error('Mirror root not specified for root trim'));
        }
        if (scope === 'root') {
            return getRootStatus(normalizedRoot).then(function (status) {
                var targetBytes = Number(opts.bytes);
                if (!isFinite(targetBytes) || targetBytes <= 0) {
                    targetBytes = Math.max(0, (Number(status.cacheUsageBytes || 0) || 0) - (Number(status.cacheBudgetBytes || 0) || 0));
                    if (!targetBytes && opts.aggressive) {
                        targetBytes = Number(status.evictableCacheBytes || 0) || 0;
                    }
                }
                return evictCacheEntries(normalizedRoot, targetBytes, {
                    scope: 'root',
                    reason: opts.reason || 'manual-trim'
                }).then(function (eviction) {
                    return getRootStatus(normalizedRoot).then(function (nextStatus) {
                        nextStatus.eviction = eviction;
                        return nextStatus;
                    });
                });
            });
        }
        return getActivityStatus().then(function (summary) {
            return getCacheUsageSummary('').then(function (usage) {
                var targetBytes = Number(opts.bytes);
                if (!isFinite(targetBytes) || targetBytes <= 0) {
                    targetBytes = Math.max(0, (Number(usage && usage.globalBytes || 0) || 0) - DEFAULT_GLOBAL_CACHE_BUDGET_BYTES);
                    if (!targetBytes && opts.aggressive) {
                        targetBytes = Number(usage && usage.globalBytes || 0) || 0;
                    }
                }
                return evictCacheEntries('', targetBytes || 0, {
                    scope: 'global',
                    reason: opts.reason || 'manual-trim'
                });
            });
        });
    }

    function listMirrorDiagnostics() {
        return Promise.all(Object.keys(_roots).sort(compareRoots).map(function (rootPath) {
            return getRootStatus(rootPath).catch(function () { return null; });
        })).then(function (entries) {
            return (entries || []).filter(Boolean);
        });
    }

    function setExcluded(rootPath, relPath, excluded) {
        var root = getRoot(rootPath);
        if (!root) return Promise.reject(new Error('Mirror root not registered'));
        var rule = normalizePath(relPath);
        var nextExcludes = Array.isArray(root.excludes) ? root.excludes.slice() : [];
        var idx = nextExcludes.indexOf(rule);
        if (excluded && idx < 0) nextExcludes.push(rule);
        if (!excluded && idx >= 0) nextExcludes.splice(idx, 1);
        return updateRoot(root.rootPath, { excludes: nextExcludes }).then(function (nextRoot) {
            var ws = getWs();
            if (ws && typeof ws.mirrorExcludeSet === 'function') {
                ws.mirrorExcludeSet(nextRoot.rootPath, nextExcludes).catch(function () { return false; });
            }
            return compactDirtyEntries(nextRoot.rootPath, rule).catch(function () { return 0; }).then(function () {
                trace('exclude:set', {
                    rootPath: nextRoot.rootPath,
                    relPath: rule,
                    excluded: !!excluded
                });
                return nextRoot;
            });
        });
    }

    function resolveManagedPath(path) {
        var normalizedPath = normalizePath(path);
        if (!normalizedPath) return Promise.resolve(null);
        return findMirroredDirForPath(normalizedPath).then(function (found) {
            if (!found || !found.path) return null;
            var rootPath = normalizePath(found.path);
            return {
                fullPath: normalizedPath,
                rootPath: rootPath,
                relPath: relativePathFromRoot(rootPath, normalizedPath),
                root: getRoot(rootPath)
            };
        });
    }

    function setPinned(rootPath, relPath, pinned) {
        var normalizedRoot = normalizePath(rootPath);
        var normalizedRel = normalizePath(relPath);
        var root = getRoot(normalizedRoot);
        if (!root) return Promise.reject(new Error('Mirror root not registered'));
        if (!normalizedRel) return Promise.reject(new Error('Mirror pin requires a file path'));
        var nextPinnedFiles = Array.isArray(root.pinnedFiles) ? root.pinnedFiles.slice() : [];
        var idx = nextPinnedFiles.indexOf(normalizedRel);
        if (pinned && idx < 0) nextPinnedFiles.push(normalizedRel);
        if (!pinned && idx >= 0) nextPinnedFiles.splice(idx, 1);
        nextPinnedFiles = nextPinnedFiles.filter(Boolean).sort();
        return updateRoot(normalizedRoot, { pinnedFiles: nextPinnedFiles }).then(function () {
            trace('pin:set', {
                rootPath: normalizedRoot,
                relPath: normalizedRel,
                pinned: !!pinned
            });
            if (pinned) {
                return ensureCachedFile(normalizedRoot, normalizedRel, {
                    preferCache: false,
                    forceCache: true
                }).catch(function () { return false; }).then(function () {
                    return getPathStatus(normalizedRoot + '/' + normalizedRel);
                });
            }
            return getPathStatus(normalizedRoot + '/' + normalizedRel);
        });
    }

    function setPinnedPath(path, pinned) {
        return resolveManagedPath(path).then(function (resolved) {
            if (!resolved || !resolved.rootPath) throw new Error('Path is not mirrored');
            if (!resolved.relPath) throw new Error('Mirror root itself cannot be pinned');
            return getPathStatus(resolved.fullPath).then(function (status) {
                if (status && status.isDir) throw new Error('Directory pinning is not supported');
                return setPinned(resolved.rootPath, resolved.relPath, pinned);
            });
        });
    }

    function downloadPath(path, options) {
        return resolveManagedPath(path).then(function (resolved) {
            if (!resolved || !resolved.rootPath) throw new Error('Path is not mirrored');
            if (!resolved.relPath) throw new Error('Mirror root itself cannot be downloaded');
            return getPathStatus(resolved.fullPath).then(function (status) {
                if (status && status.isDir) throw new Error('Directory download is not supported');
                trace('download-now', {
                    rootPath: resolved.rootPath,
                    relPath: resolved.relPath
                });
                return ensureCachedFile(resolved.rootPath, resolved.relPath, Object.assign({
                    preferCache: false,
                    forceCache: true
                }, options || {})).then(function () {
                    return getPathStatus(resolved.fullPath);
                });
            });
        });
    }

    function setRemoteOnlyPath(path, remoteOnly) {
        return resolveManagedPath(path).then(function (resolved) {
            if (!resolved || !resolved.rootPath) throw new Error('Path is not mirrored');
            if (!resolved.relPath) throw new Error('Mirror root itself cannot be set remote-only');
            return getPathStatus(resolved.fullPath).then(function (status) {
                if (status && status.isDir) throw new Error('Directory remote-only mode is not supported');
                if (remoteOnly && status && status.dirty) {
                    throw new Error('Dirty file cannot be forced remote-only');
                }
                var raw = window.virtualFS && window.virtualFS.raw;
                var cachePath = cachePathFor(resolved.rootPath, resolved.relPath);
                var removeCached = Promise.resolve(true);
                if (remoteOnly && raw && typeof raw.deleteFile === 'function') {
                    removeCached = raw.deleteFile(cachePath, { skipMirrorSync: true }).catch(function () { return false; });
                }
                return removeCached.then(function () {
                    if (remoteOnly) {
                        return markManifestEntryRemoteOnly(resolved.rootPath, resolved.relPath, {
                            lastAccessed: Date.now()
                        });
                    }
                    return getManifestEntry(resolved.rootPath, resolved.relPath).then(function (entry) {
                        if (!entry) return true;
                        var next = Object.assign({}, entry, {
                            cached: false,
                            remoteOnly: false,
                            lastAccessed: Date.now()
                        });
                        return putManifestEntry(resolved.rootPath, next).then(function () { return true; });
                    });
                }).then(function () {
                    trace('remote-only:set', {
                        rootPath: resolved.rootPath,
                        relPath: resolved.relPath,
                        remoteOnly: !!remoteOnly
                    });
                    return getPathStatus(resolved.fullPath);
                });
            });
        });
    }

    function setRootOptions(rootPath, options) {
        var root = getRoot(rootPath);
        if (!root) return Promise.reject(new Error('Mirror root not registered'));
        var opts = options && typeof options === 'object' ? options : {};
        var updates = {};
        if (typeof opts.autoFlush === 'boolean') updates.autoFlush = opts.autoFlush;
        if (typeof opts.autoSync === 'boolean') updates.autoSync = opts.autoSync;
        if (typeof opts.mode === 'string' && opts.mode.trim()) updates.mode = opts.mode.trim().toLowerCase();
        if (typeof opts.priority !== 'undefined') updates.priority = normalizePriority(opts.priority, root.rootPath, root.priority);
        if (typeof opts.cacheBudgetBytes !== 'undefined') {
            var budgetBytes = Number(opts.cacheBudgetBytes);
            if (!isFinite(budgetBytes) || budgetBytes <= 0) {
                throw new Error('Cache budget must be a positive number of bytes');
            }
            updates.cacheBudgetBytes = Math.round(budgetBytes);
        }
        if (typeof opts.maxAutoCacheFileBytes !== 'undefined') {
            var capBytes = Number(opts.maxAutoCacheFileBytes);
            if (!isFinite(capBytes) || capBytes <= 0) {
                throw new Error('Auto-cache cap must be a positive number of bytes');
            }
            updates.maxAutoCacheFileBytes = Math.round(capBytes);
        }
        return updateRoot(root.rootPath, updates).then(function (nextRoot) {
            if (!isPushCapableRoot(nextRoot || root)) {
                clearScheduledFlush(root.rootPath, 'pull-only-root');
                return clearDirtyEntries(root.rootPath).catch(function () { return false; }).then(function () {
                    return updateRoot(root.rootPath, { lastError: '' }).catch(function () { return nextRoot; });
                }).then(function () {
                    return getRootStatus(root.rootPath);
                });
            }
            if (updates.autoFlush === false) {
                clearScheduledFlush(root.rootPath, 'auto-flush-disabled');
            } else if (updates.autoFlush === true || typeof updates.priority !== 'undefined') {
                scheduleFlushRunner();
            }
            trace('root-options:set', {
                rootPath: root.rootPath,
                autoFlush: typeof updates.autoFlush === 'boolean' ? updates.autoFlush : root.autoFlush,
                autoSync: typeof updates.autoSync === 'boolean' ? updates.autoSync : root.autoSync,
                mode: updates.mode || root.mode,
                priority: typeof updates.priority !== 'undefined' ? updates.priority : root.priority,
                priorityLabel: getPriorityLabel(typeof updates.priority !== 'undefined' ? updates.priority : root.priority),
                cacheBudgetBytes: typeof updates.cacheBudgetBytes !== 'undefined' ? updates.cacheBudgetBytes : root.cacheBudgetBytes,
                maxAutoCacheFileBytes: typeof updates.maxAutoCacheFileBytes !== 'undefined' ? updates.maxAutoCacheFileBytes : root.maxAutoCacheFileBytes
            });
            if (updates.autoFlush === true) {
                return getDirtyEntries(root.rootPath).then(function (entries) {
                    var pending = coalesceDirtyEntries(entries).filter(function (entry) {
                        return !shouldExclude(nextRoot || root, entry.relPath);
                    });
                    if (pending.length) {
                        queueFlush(root.rootPath, 'auto-flush-resumed');
                    }
                    return getRootStatus(root.rootPath);
                });
            }
            return getRootStatus(root.rootPath);
        });
    }

    function cycleRootPriority(rootPath) {
        var root = getRoot(rootPath);
        if (!root) return Promise.reject(new Error('Mirror root not registered'));
        return setRootOptions(rootPath, {
            priority: getNextPriorityValue(root.priority)
        });
    }

    function getPathStatus(path) {
        var normalizedPath = normalizePath(path);
        if (!normalizedPath) return Promise.resolve(null);
        return findMirroredDirForPath(normalizedPath).then(function (found) {
            if (!found || !found.path) return null;
            var rootPath = normalizePath(found.path);
            var relPath = relativePathFromRoot(rootPath, normalizedPath);
            var root = getRoot(rootPath);
            return Promise.all([
                getManifestEntry(rootPath, relPath),
                getDirtyEntries(rootPath)
            ]).then(function (parts) {
                var entry = parts[0];
                var dirtyEntries = coalesceDirtyEntries(parts[1] || [], { includeFailed: true });
                var dirtyEntry = dirtyEntries.find(function (item) {
                    return normalizePath(item && item.relPath) === relPath;
                }) || null;
                var dirty = !!dirtyEntry;
                var failed = String(dirtyEntry && dirtyEntry.status || 'pending') === 'failed';
                return {
                    rootPath: rootPath,
                    relPath: relPath,
                    displayPath: toUiStoragePath(normalizedPath),
                    isRoot: !relPath,
                    excluded: !!shouldExclude(root, relPath),
                    cached: !!(entry && entry.cached),
                    dirty: !!dirty || !!(entry && entry.dirty),
                    failed: !!failed,
                    pinned: !!isPinnedFile(rootPath, relPath),
                    remoteOnly: !!(entry && entry.remoteOnly),
                    cacheState: entry ? deriveCacheState(rootPath, relPath, Object.assign({}, entry, {
                        dirty: !!dirty || !!(entry && entry.dirty),
                        failed: !!failed
                    })) : 'manifest-only',
                    isDir: !!(entry && entry.isDir),
                    manifestEntry: entry || null
                };
            });
        });
    }

    function handleRootChanged(event) {
        var detail = event && event.detail && typeof event.detail === 'object' ? event.detail : {};
        var rootPath = normalizePath(detail.rootPath || '');
        if (!rootPath || !_roots[rootPath]) return;
        refreshManifest(rootPath, {
            hydratePinned: true,
            reason: 'ws-root-changed'
        }).catch(function () {
            return false;
        });
    }

    function restorePersistedRoots() {
        if (_bootPromise) return _bootPromise;
        _bootPromise = loadAllRoots().then(function (records) {
            var cleanupChain = Promise.resolve();
            (records || []).forEach(function (record) {
                if (!record || !record.rootPath) return;
                var normalizedRoot = normalizePath(record.rootPath);
                if (!normalizedRoot) return;
                if (isDeprecatedPublicHtmlMirrorRoot(normalizedRoot)) {
                    cleanupChain = cleanupChain.then(function () {
                        clearScheduledFlush(normalizedRoot, 'deprecated-public_html-root');
                        trace('root:drop-deprecated-public_html', { rootPath: normalizedRoot });
                        return deleteRootRecord(normalizedRoot).catch(function () { return false; }).then(function () {
                            return clearDirtyEntries(normalizedRoot).catch(function () { return false; });
                        });
                    });
                    return;
                }
                _roots[normalizedRoot] = normalizeRootConfig(normalizedRoot, record, record);
            });
            var chain = cleanupChain.then(function () {
                return Promise.resolve();
            });
            Object.keys(_roots).sort(compareRoots).forEach(function (rootPath) {
                chain = chain.then(function () {
                    return ensureVisibleRoot(rootPath).then(function () {
                        registerProvider(rootPath);
                        return compactDirtyEntries(rootPath).catch(function () { return 0; }).then(function () {
                            var root = getRoot(rootPath);
                            if (!isPushCapableRoot(root)) {
                                clearScheduledFlush(rootPath, 'pull-only-root');
                                return clearDirtyEntries(rootPath).catch(function () { return false; }).then(function () {
                                    return updateRoot(rootPath, { lastError: '' }).catch(function () { return root; });
                                }).then(function () {
                                    return subscribeRoot(rootPath).catch(function () { return false; });
                                });
                            }
                            return subscribeRoot(rootPath).catch(function () { return false; });
                        });
                    });
                });
            });
            return chain.then(function () {
                var resumeChain = Promise.resolve();
                Object.keys(_roots).sort(compareRoots).forEach(function (rootPath) {
                    resumeChain = resumeChain.then(function () {
                        var root = getRoot(rootPath);
                        if (!root || !root.autoFlush) return false;
                        return getDirtyEntries(rootPath).then(function (entries) {
                            var pending = coalesceDirtyEntries(entries).filter(function (entry) {
                                return !shouldExclude(root, entry.relPath);
                            });
                            if (!pending.length) return false;
                            queueFlush(rootPath, 'boot-resume');
                            return true;
                        }).catch(function () { return false; });
                    });
                });
                return resumeChain;
            });
        });
        return _bootPromise;
    }

    window.addEventListener('mirrorRootChanged', handleRootChanged);
    window.addEventListener('wsFullySubscribed', function () {
        Object.keys(_roots).forEach(function (rootPath) {
            subscribeRoot(rootPath).catch(function () { return false; });
            var root = getRoot(rootPath);
            if (!root || !root.enabled || !root.remoteAuthoritative) return;
            if (String(root.mode || 'pull').trim().toLowerCase() !== 'pull' &&
                String(root.mode || 'pull').trim().toLowerCase() !== 'bidirectional' &&
                !root.autoSync) {
                return;
            }
            refreshManifest(rootPath, {
                hydratePinned: true,
                reason: 'wsFullySubscribed'
            }).catch(function () {
                return false;
            });
        });
    });

    window.mirrorMountManager = {
        ready: restorePersistedRoots(),
        registerRoot: registerRoot,
        unregisterRoot: unregisterRoot,
        refreshManifest: refreshManifest,
        flushDirty: flushDirty,
        setExcluded: setExcluded,
        setRootOptions: setRootOptions,
        getRootStatus: getRootStatus,
        getRootDebugStatus: getRootDebugStatus,
        getActivityStatus: getActivityStatus,
        setRemoteFirstMode: setRemoteFirstMode,
        isRemoteFirstMode: isRemoteFirstMode,
        getPathStatus: getPathStatus,
        trimCache: trimCache,
        setPinned: setPinned,
        setPinnedPath: setPinnedPath,
        downloadPath: downloadPath,
        setRemoteOnlyPath: setRemoteOnlyPath,
        listRootStatuses: listMirrorDiagnostics,
        subscribeRoot: subscribeRoot,
        listRoots: listMirroredDirs,
        findRootForPath: findMirroredDirForPath,
        getServerMirrorPath: getServerMirrorPath,
        cycleRootPriority: cycleRootPriority,
        getPriorityLevels: function () { return ROOT_PRIORITY_LEVELS.slice(); },
        getPriorityLabel: getPriorityLabel,
        getTrace: function () { return readTrace(); },
        clearTrace: function () { writeTrace([]); return true; }
    };
})();

