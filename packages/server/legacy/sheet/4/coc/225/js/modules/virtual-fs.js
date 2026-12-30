(function () {
    'use strict';

    var DB_NAME = 'coc_vfs';
    var DB_VERSION = 6;
    var STORE_META = 'metadata';
    var STORE_BLOBS = 'blobs';
    var STORE_VAULTS = 'vaults';
    var STORE_WRAPPED_KEYS = 'wrapped_keys';
    var STORE_VERSIONS = 'versions';
    var STORE_SYNC_QUEUE = 'sync_queue';
    var STORE_MIRROR_SYNC_QUEUE = 'mirror_sync_queue';
    var CONTENT_DB_NAME = 'vellum_content_store';
    var CONTENT_DB_VERSION = 1;
    var STORE_CONTENT_BLOBS = 'content_blobs';
    var STORE_CONTENT_DOWNLOADS = 'asset_downloads';
    var STORE_CONTENT_CHUNKS = 'asset_chunks';
    var DEFAULT_QUOTA = 50 * 1024 * 1024; // 50 MB
    var VFS_LARGE_BINARY_BLOB_THRESHOLD = 8 * 1024 * 1024;
    var VFS_MAX_DIRECT_READ_BYTES = 64 * 1024 * 1024;
    var TRASH_DIR = '.trash';
    var TRASH_AUTO_PURGE_DAYS = 30;
    var MAX_VERSIONS_DEFAULT = 5;

    var _db = null;
    var _contentDb = null;
    var _purgeRan = false;
    var _providers = [];
    var _rawApi = null;

    // --- Permission helpers ---

    function modeToPerms(mode, isDir) {
        var bits = ['---', '--x', '-w-', '-wx', 'r--', 'r-x', 'rw-', 'rwx'];
        var owner = bits[(mode >> 6) & 7] || '---';
        var group = bits[(mode >> 3) & 7] || '---';
        var other = bits[mode & 7] || '---';
        return (isDir ? 'd' : '-') + owner + group + other;
    }

    function normalizeCurrentUserCandidate(value) {
        return String(value || '')
            .trim()
            .replace(/[\\\/]+/g, '')
            .toLowerCase();
    }

    function getDefaultOwner() {
        return getCurrentUser() || 'user';
    }

    function getCurrentUser() {
        var currentUser = '';
        try {
            if (window.userManager && window.userManager.isInitialized && window.userManager.isInitialized()) {
                if (typeof window.userManager.getEffectiveIdentity === 'function') {
                    var identity = window.userManager.getEffectiveIdentity();
                    currentUser = normalizeCurrentUserCandidate(identity && identity.localUsername);
                }
                if (!currentUser && typeof window.userManager.getCurrentUser === 'function') {
                    currentUser = normalizeCurrentUserCandidate(window.userManager.getCurrentUser());
                }
            }
        } catch (e) {}
        try {
            if (!currentUser) {
                var store = window.appStorage || window.localStorage || null;
                if (store && typeof store.getItem === 'function') {
                    var sessionRaw = store.getItem('coc_os_session');
                    if (sessionRaw) {
                        var session = JSON.parse(sessionRaw);
                        currentUser = normalizeCurrentUserCandidate(session && session.username);
                    }
                    if (!currentUser) {
                        currentUser = normalizeCurrentUserCandidate(store.getItem('coc_login_username'));
                    }
                }
            }
        } catch (e) {}
        try {
            if (!currentUser && typeof window.loginManager !== 'undefined' && window.loginManager && typeof window.loginManager.getUsername === 'function') {
                currentUser = normalizeCurrentUserCandidate(window.loginManager.getUsername());
            }
        } catch (e) {}
        try {
            if (!currentUser && typeof window.getPlayerName === 'function') {
                currentUser = normalizeCurrentUserCandidate(window.getPlayerName());
            }
        } catch (e) {}
        return currentUser || 'user';
    }

    function isRoot() {
        // Check local user manager first — admin = root
        if (window.userManager && window.userManager.isInitialized && window.userManager.isInitialized()) {
            if (typeof window.userManager.isEffectiveAdmin === 'function') {
                return window.userManager.isEffectiveAdmin();
            }
            return window.userManager.isAdmin();
        }
        // Fallback: server keeper mode
        if (typeof window.loginManager !== 'undefined' && typeof window.loginManager.isKeeper === 'function') {
            return window.loginManager.isKeeper();
        }
        try {
            if (typeof window.isTsimGmPort === 'function' && window.isTsimGmPort(window.location.port)) return true;
            if (window.location.port === '8082' || window.location.port === '18082') return true;
        } catch (e) {}
        return false;
    }

    function userInGroup(user, group) {
        // Check local user manager first
        if (window.userManager && window.userManager.isInitialized && window.userManager.isInitialized()) {
            return window.userManager.isUserInGroup(user, group);
        }
        // Fallback: everyone in 'users'
        if (group === 'users') return true;
        return false;
    }

    /**
     * Check permission on a metadata record.
     * @param {object} meta - File/dir metadata with owner, group, mode
     * @param {'read'|'write'|'exec'} perm - Permission to check
     * @returns {boolean}
     */
    function checkPermission(meta, perm) {
        if (isRoot()) return true; // root bypass
        if (!meta || meta.mode === undefined) return true; // no metadata = allow

        var user = getCurrentUser();
        var mode = meta.mode || 0o644;
        var permBit;

        if (perm === 'read') permBit = 4;
        else if (perm === 'write') permBit = 2;
        else if (perm === 'exec') permBit = 1;
        else return false;

        // Check owner
        if (meta.owner === user) {
            return !!((mode >> 6) & permBit);
        }
        // Check group
        if (userInGroup(user, meta.group || 'users')) {
            return !!((mode >> 3) & permBit);
        }
        // Other
        return !!(mode & permBit);
    }

    function openDB() {
        if (_db) return Promise.resolve(_db);
        return new Promise(function (resolve, reject) {
            var req = indexedDB.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = function (e) {
                var db = e.target.result;
                var oldVersion = e.oldVersion;
                if (!db.objectStoreNames.contains(STORE_META)) {
                    var meta = db.createObjectStore(STORE_META, { keyPath: 'path' });
                    meta.createIndex('byAppId', 'appId', { unique: false });
                    meta.createIndex('byParent', 'parentPath', { unique: false });
                    meta.createIndex('byOwner', 'owner', { unique: false });
                } else {
                    // Upgrade existing store: add byOwner index
                    var metaStore = e.target.transaction.objectStore(STORE_META);
                    if (!metaStore.indexNames.contains('byOwner')) {
                        metaStore.createIndex('byOwner', 'owner', { unique: false });
                    }
                }
                if (!db.objectStoreNames.contains(STORE_BLOBS)) {
                    db.createObjectStore(STORE_BLOBS, { keyPath: 'path' });
                }
                // v3: vault store
                if (!db.objectStoreNames.contains(STORE_VAULTS)) {
                    db.createObjectStore(STORE_VAULTS, { keyPath: 'id' });
                }
                // v4: wrapped_keys with id keyPath (opaque paths)
                // Drop v3 wrapped_keys (keyPath: 'path') and recreate with keyPath: 'id'
                if (db.objectStoreNames.contains(STORE_WRAPPED_KEYS) && oldVersion < 4) {
                    db.deleteObjectStore(STORE_WRAPPED_KEYS);
                }
                if (!db.objectStoreNames.contains(STORE_WRAPPED_KEYS)) {
                    var wkStore = db.createObjectStore(STORE_WRAPPED_KEYS, { keyPath: 'id' });
                    wkStore.createIndex('byVaultId', 'vaultId', { unique: false });
                    wkStore.createIndex('byStoragePath', 'storagePath', { unique: false });
                }
                // v5: byTrashedAt index on metadata, versions store, sync_queue store
                if (oldVersion < 5) {
                    var ms = e.target.transaction.objectStore(STORE_META);
                    if (!ms.indexNames.contains('byTrashedAt')) {
                        ms.createIndex('byTrashedAt', 'trashedAt', { unique: false });
                    }
                }
                if (!db.objectStoreNames.contains(STORE_VERSIONS)) {
                    var verStore = db.createObjectStore(STORE_VERSIONS, { keyPath: 'id' });
                    verStore.createIndex('byFilePath', 'filePath', { unique: false });
                    verStore.createIndex('byTimestamp', 'timestamp', { unique: false });
                }
                if (!db.objectStoreNames.contains(STORE_SYNC_QUEUE)) {
                    var sqStore = db.createObjectStore(STORE_SYNC_QUEUE, { keyPath: 'id', autoIncrement: true });
                    sqStore.createIndex('byVaultId', 'vaultId', { unique: false });
                    sqStore.createIndex('byStatus', 'status', { unique: false });
                }
                if (!db.objectStoreNames.contains(STORE_MIRROR_SYNC_QUEUE)) {
                    var msqStore = db.createObjectStore(STORE_MIRROR_SYNC_QUEUE, { keyPath: 'id', autoIncrement: true });
                    msqStore.createIndex('byDirPath', 'dirPath', { unique: false });
                    msqStore.createIndex('byStatus', 'status', { unique: false });
                }
            };
            req.onsuccess = function (e) {
                _db = e.target.result;
                // Auto-purge old trash entries (fire-and-forget)
                if (!_purgeRan) {
                    _purgeRan = true;
                    setTimeout(function () { autoPurgeTrash().catch(function () {}); }, 3000);
                }
                resolve(_db);
            };
            req.onerror = function () {
                reject(new Error('Failed to open VFS database'));
            };
        });
    }

    function normalizePath(p) {
        if (!p || typeof p !== 'string') return '';
        var n = p.replace(/\\/g, '/').replace(/\/+/g, '/');
        if (n.charAt(0) === '/') n = n.substring(1);
        if (n.length > 0 && n.charAt(n.length - 1) === '/') n = n.substring(0, n.length - 1);
        return n;
    }

    function getParentPath(p) {
        var idx = p.lastIndexOf('/');
        return idx > 0 ? p.substring(0, idx) : '';
    }

    function getFileName(p) {
        var idx = p.lastIndexOf('/');
        return idx >= 0 ? p.substring(idx + 1) : p;
    }

    function validatePath(path) {
        if (!path || typeof path !== 'string') return false;
        var n = normalizePath(path);
        if (n.indexOf('..') !== -1) return false;
        if (/^[a-zA-Z]:/.test(n)) return false;
        if (n === '') return false;
        return n;
    }

    function _compareProviderRoots(a, b) {
        return String(b.rootPath || '').length - String(a.rootPath || '').length;
    }

    function _matchesProviderRoot(rootPath, targetPath) {
        var root = normalizePath(rootPath);
        var target = normalizePath(targetPath);
        if (!root || !target) return false;
        return target === root || target.indexOf(root + '/') === 0;
    }

    function _findProvider(path) {
        var target = normalizePath(path);
        if (!target) return null;
        for (var i = 0; i < _providers.length; i++) {
            if (_matchesProviderRoot(_providers[i].rootPath, target)) {
                return _providers[i];
            }
        }
        return null;
    }

    function _buildProviderContext(match, path) {
        var rootPath = normalizePath(match && match.rootPath || '');
        var targetPath = normalizePath(path);
        var relativePath = targetPath === rootPath ? '' : targetPath.slice(rootPath.length + 1);
        return {
            path: targetPath,
            rootPath: rootPath,
            relativePath: relativePath,
            raw: _rawApi
        };
    }

    function registerProvider(rootPath, provider) {
        var normalized = validatePath(rootPath);
        if (!normalized) throw new Error('Invalid provider root path');
        if (!provider || typeof provider !== 'object') throw new Error('Provider object required');
        unregisterProvider(normalized);
        _providers.push({
            rootPath: normalized,
            provider: provider
        });
        _providers.sort(_compareProviderRoots);
        return true;
    }

    function unregisterProvider(rootPath) {
        var normalized = normalizePath(rootPath);
        if (!normalized) return false;
        var before = _providers.length;
        _providers = _providers.filter(function (entry) {
            return entry.rootPath !== normalized;
        });
        return _providers.length !== before;
    }

    function isProviderPath(path) {
        return !!_findProvider(path);
    }

    function _notifyMirrorSync(path, operation, options) {
        try {
            if (options && options.skipMirrorSync) return;
            if (!window.mirrorSync || typeof window.mirrorSync.onVfsChange !== 'function') return;
            var normalizedPath = normalizePath(path);
            if (!normalizedPath) return;
            window.mirrorSync.onVfsChange(normalizedPath, operation || 'write');
        } catch (e) {
            // mirror sync is best-effort
        }
    }

    // --- Core Operations ---

    function isBlobData(value) {
        return typeof Blob !== 'undefined' && value instanceof Blob;
    }

    function getStoredDataSize(value) {
        if (typeof value === 'string') return value.length;
        if (isBlobData(value)) return value.size || 0;
        if (value instanceof ArrayBuffer) return value.byteLength || 0;
        if (ArrayBuffer.isView(value)) return value.byteLength || 0;
        return 0;
    }

    function shouldStoreAsBlob(value) {
        if (isBlobData(value)) return true;
        if (value instanceof ArrayBuffer) return (value.byteLength || 0) >= VFS_LARGE_BINARY_BLOB_THRESHOLD;
        if (ArrayBuffer.isView(value)) return (value.byteLength || 0) >= VFS_LARGE_BINARY_BLOB_THRESHOLD;
        return false;
    }

    function coerceStoredDataToBlob(value, mimeType) {
        var type = (mimeType || 'application/octet-stream').toString().trim() || 'application/octet-stream';
        if (isBlobData(value)) {
            if (type && value.type !== type) {
                return value.slice(0, value.size, type);
            }
            return value;
        }
        if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
            return new Blob([value], { type: type });
        }
        if (typeof value === 'string') {
            return new Blob([value], { type: type });
        }
        if (value == null) {
            return new Blob([], { type: type });
        }
        return new Blob([String(value)], { type: type });
    }

    function normalizeContentHash(value) {
        var normalized = String(value || '').trim().toLowerCase();
        if (normalized.indexOf('sha256:') === 0) normalized = normalized.substring(7);
        if (!/^[a-f0-9]{64}$/.test(normalized)) return '';
        return 'sha256:' + normalized;
    }

    function mergeContentOwners(existingInput, ownerInput) {
        var owners = Array.isArray(existingInput) ? existingInput.slice(0, 255) : [];
        var owner = String(ownerInput || '').trim().substring(0, 240);
        if (owner && owners.indexOf(owner) === -1) owners.push(owner);
        return owners.slice(-256);
    }

    function getContentRecord(hashInput) {
        var hash = normalizeContentHash(hashInput);
        if (!hash) return Promise.reject(new Error('Invalid SHA-256 content hash'));
        return openContentDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_CONTENT_BLOBS, 'readonly');
                var req = tx.objectStore(STORE_CONTENT_BLOBS).get(hash);
                req.onsuccess = function () { resolve(req.result || null); };
                tx.onerror = function () { reject(new Error('Content store read error')); };
            });
        });
    }

    function putContentRecord(hashInput, content, mimeType, options) {
        var hash = normalizeContentHash(hashInput);
        if (!hash) return Promise.reject(new Error('Invalid SHA-256 content hash'));
        var opts = options || {};
        var blob = coerceStoredDataToBlob(content, mimeType);
        var now = Date.now();
        return openContentDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_CONTENT_BLOBS, 'readwrite');
                var store = tx.objectStore(STORE_CONTENT_BLOBS);
                var req = store.get(hash);
                var result = null;
                req.onsuccess = function () {
                    var existing = req.result || null;
                    if (existing && Number(existing.size || 0) !== Number(blob.size || 0)) {
                        try { tx.abort(); } catch (eAbort) {}
                        reject(new Error('Content hash collision or corrupt stored size for ' + hash));
                        return;
                    }
                    var record = existing || {
                        hash: hash,
                        created: now
                    };
                    record.data = existing && existing.data != null ? existing.data : blob;
                    record.size = Number(blob.size || 0);
                    record.mimeType = String(
                        existing && existing.mimeType && existing.mimeType !== 'application/octet-stream'
                            ? existing.mimeType
                            : (mimeType || blob.type || 'application/octet-stream')
                    );
                    record.lastAccessed = now;
                    record.owners = mergeContentOwners(existing && existing.owners, opts.owner);
                    store.put(record);
                    result = {
                        hash: hash,
                        size: record.size,
                        mimeType: record.mimeType,
                        data: record.data,
                        created: !existing,
                        owners: record.owners.slice()
                    };
                };
                tx.oncomplete = function () { resolve(result); };
                tx.onerror = function () {
                    reject(new Error('Content store write error'));
                };
                tx.onabort = function () {
                    if (!result) reject(new Error('Content store write aborted'));
                };
            });
        });
    }

    function resolveContentReferenceData(blobRecord, metadata) {
        var hash = normalizeContentHash(
            blobRecord && blobRecord.contentHash || metadata && metadata.contentHash
        );
        if (!hash) return Promise.resolve(blobRecord ? blobRecord.data : null);
        return getContentRecord(hash).then(function (record) {
            if (!record || record.data == null) {
                throw new Error('Content-addressed data is missing: ' + hash);
            }
            return record.data;
        });
    }

    function writeContentReference(path, hashInput, content, appId, mimeType, options) {
        var p = validatePath(path);
        var hash = normalizeContentHash(hashInput);
        if (!p) return Promise.reject(new Error('Invalid path'));
        if (!hash) return Promise.reject(new Error('Invalid SHA-256 content hash'));
        if (!appId) return Promise.reject(new Error('appId required'));
        var opts = options || {};
        var contentPromise = content === undefined || content === null
            ? getContentRecord(hash)
            : putContentRecord(hash, content, mimeType, opts);

        return contentPromise.then(function (contentRecord) {
            if (!contentRecord || contentRecord.data == null) {
                throw new Error('Content is not present for ' + hash);
            }
            return openDB().then(function (db) {
                return new Promise(function (resolve) {
                    var tx = db.transaction(STORE_META, 'readonly');
                    var req = tx.objectStore(STORE_META).get(p);
                    req.onsuccess = function () { resolve(req.result || null); };
                    tx.onerror = function () { resolve(null); };
                });
            }).then(function (existingMeta) {
                if (existingMeta && !checkPermission(existingMeta, 'write')) {
                    throw new Error('Permission denied: ' + p);
                }
                var now = Date.now();
                var mode = existingMeta && existingMeta.mode !== undefined ? existingMeta.mode : 0o644;
                var metadata = {
                    path: p,
                    name: getFileName(p),
                    parentPath: getParentPath(p),
                    size: Number(contentRecord.size || 0),
                    mimeType: String(mimeType || contentRecord.mimeType || 'application/octet-stream'),
                    created: existingMeta && existingMeta.created || now,
                    modified: now,
                    appId: appId,
                    isDir: false,
                    owner: existingMeta && existingMeta.owner || getDefaultOwner(),
                    group: existingMeta && existingMeta.group || 'users',
                    mode: mode,
                    perms: modeToPerms(mode, false),
                    contentHash: hash,
                    contentAddressed: true
                };
                return openDB().then(function (db) {
                    return new Promise(function (resolve, reject) {
                        var tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
                        tx.objectStore(STORE_META).put(metadata);
                        tx.objectStore(STORE_BLOBS).put({
                            path: p,
                            contentHash: hash
                        });
                        tx.oncomplete = function () {
                            _notifyMirrorSync(p, 'write', opts);
                            resolve(metadata);
                        };
                        tx.onerror = function () {
                            reject(new Error('VFS content reference write error'));
                        };
                        tx.onabort = function () {
                            reject(new Error('VFS content reference write aborted'));
                        };
                    });
                });
            });
        });
    }

    function getContentDownload(idInput) {
        var id = String(idInput || '').trim();
        if (!id) return Promise.reject(new Error('Download id required'));
        return openContentDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_CONTENT_DOWNLOADS, 'readonly');
                var req = tx.objectStore(STORE_CONTENT_DOWNLOADS).get(id);
                req.onsuccess = function () { resolve(req.result || null); };
                tx.onerror = function () { reject(new Error('Download journal read error')); };
            });
        });
    }

    function putContentDownload(recordInput) {
        var record = recordInput && typeof recordInput === 'object'
            ? Object.assign({}, recordInput)
            : null;
        if (!record || !String(record.id || '').trim()) {
            return Promise.reject(new Error('Download journal id required'));
        }
        record.id = String(record.id).trim();
        record.updatedAt = Date.now();
        return openContentDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_CONTENT_DOWNLOADS, 'readwrite');
                tx.objectStore(STORE_CONTENT_DOWNLOADS).put(record);
                tx.oncomplete = function () { resolve(record); };
                tx.onerror = function () { reject(new Error('Download journal write error')); };
            });
        });
    }

    function putContentChunk(downloadIdInput, indexInput, content, details) {
        var downloadId = String(downloadIdInput || '').trim();
        var index = Math.max(0, Math.floor(Number(indexInput) || 0));
        if (!downloadId) return Promise.reject(new Error('Download id required'));
        var info = details && typeof details === 'object' ? details : {};
        var blob = coerceStoredDataToBlob(content, info.mimeType || 'application/octet-stream');
        var record = {
            id: downloadId + ':' + String(index).padStart(8, '0'),
            downloadId: downloadId,
            index: index,
            start: Math.max(0, Number(info.start) || 0),
            end: Math.max(0, Number(info.end) || 0),
            size: Number(blob.size || 0),
            data: blob,
            updatedAt: Date.now()
        };
        return openContentDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_CONTENT_CHUNKS, 'readwrite');
                tx.objectStore(STORE_CONTENT_CHUNKS).put(record);
                tx.oncomplete = function () { resolve(record); };
                tx.onerror = function () { reject(new Error('Download chunk write error')); };
            });
        });
    }

    function getContentChunks(downloadIdInput) {
        var downloadId = String(downloadIdInput || '').trim();
        if (!downloadId) return Promise.reject(new Error('Download id required'));
        return openContentDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_CONTENT_CHUNKS, 'readonly');
                var index = tx.objectStore(STORE_CONTENT_CHUNKS).index('byDownloadId');
                var req = index.getAll(downloadId);
                req.onsuccess = function () {
                    var records = req.result || [];
                    records.sort(function (a, b) {
                        return Number(a.index || 0) - Number(b.index || 0);
                    });
                    resolve(records);
                };
                tx.onerror = function () { reject(new Error('Download chunks read error')); };
            });
        });
    }

    function clearContentDownload(downloadIdInput) {
        var downloadId = String(downloadIdInput || '').trim();
        if (!downloadId) return Promise.resolve(false);
        return openContentDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(
                    [STORE_CONTENT_DOWNLOADS, STORE_CONTENT_CHUNKS],
                    'readwrite'
                );
                tx.objectStore(STORE_CONTENT_DOWNLOADS).delete(downloadId);
                var index = tx.objectStore(STORE_CONTENT_CHUNKS).index('byDownloadId');
                var cursorReq = index.openCursor(downloadId);
                cursorReq.onsuccess = function (event) {
                    var cursor = event.target.result;
                    if (!cursor) return;
                    cursor.delete();
                    cursor.continue();
                };
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('Download cleanup error')); };
            });
        });
    }

    function pruneIncompleteContentDownloads(options) {
        var opts = options || {};
        var preserve = Object.create(null);
        (Array.isArray(opts.preserveIds) ? opts.preserveIds : []).forEach(function (id) {
            var normalized = String(id || '').trim();
            if (normalized) preserve[normalized] = true;
        });
        var olderThanMs = Math.max(0, Number(opts.olderThanMs || 0) || 0);
        var cutoff = olderThanMs > 0 ? Date.now() - olderThanMs : Infinity;
        return openContentDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(
                    [STORE_CONTENT_DOWNLOADS, STORE_CONTENT_CHUNKS],
                    'readwrite'
                );
                var downloadStore = tx.objectStore(STORE_CONTENT_DOWNLOADS);
                var chunkStore = tx.objectStore(STORE_CONTENT_CHUNKS);
                var summary = {
                    deletedDownloads: 0,
                    deletedChunks: 0,
                    freedBytes: 0,
                    preservedDownloads: Object.keys(preserve).length
                };

                // Never materialize chunk records with getAll(). A stalled download can
                // contain gigabytes of Blob data, which would freeze constrained clients.
                if (summary.preservedDownloads === 0 && olderThanMs === 0) {
                    var downloadCount = downloadStore.count();
                    var chunkCount = chunkStore.count();
                    downloadCount.onsuccess = function () {
                        summary.deletedDownloads = Number(downloadCount.result || 0) || 0;
                    };
                    chunkCount.onsuccess = function () {
                        summary.deletedChunks = Number(chunkCount.result || 0) || 0;
                    };
                    downloadStore.clear();
                    chunkStore.clear();
                } else {
                    var known = Object.create(null);
                    var selected = Object.create(null);
                    var downloadCursor = downloadStore.openCursor();
                    downloadCursor.onsuccess = function (event) {
                        var cursor = event.target.result;
                        if (!cursor) {
                            scanChunks();
                            return;
                        }
                        var record = cursor.value || {};
                        var id = String(record.id || '').trim();
                        if (id) {
                            known[id] = true;
                            var updatedAt = Number(record.updatedAt || record.createdAt || 0) || 0;
                            if (!preserve[id] && !(olderThanMs > 0 && updatedAt > cutoff)) {
                                selected[id] = true;
                                cursor.delete();
                                summary.deletedDownloads += 1;
                            }
                        }
                        cursor.continue();
                    };

                    function scanChunks() {
                        var chunkCursor = chunkStore.openCursor();
                        chunkCursor.onsuccess = function (event) {
                            var cursor = event.target.result;
                            if (!cursor) return;
                            var record = cursor.value || {};
                            var downloadId = String(record.downloadId || '').trim();
                            if (downloadId && !preserve[downloadId]) {
                                var updatedAt = Number(record.updatedAt || 0) || 0;
                                var staleOrphan = !known[downloadId] &&
                                    (olderThanMs === 0 || updatedAt <= cutoff);
                                if (selected[downloadId] || staleOrphan) {
                                    summary.deletedChunks += 1;
                                    summary.freedBytes += Number(record.size || 0) || 0;
                                    cursor.delete();
                                }
                            }
                            cursor.continue();
                        };
                    }
                }
                tx.oncomplete = function () { resolve(summary); };
                tx.onerror = function () {
                    reject(new Error('Incomplete download cleanup error'));
                };
                tx.onabort = function () {
                    reject(new Error('Incomplete download cleanup aborted'));
                };
            });
        });
    }

    function getContentStoreStats() {
        return openContentDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(
                    [STORE_CONTENT_BLOBS, STORE_CONTENT_DOWNLOADS, STORE_CONTENT_CHUNKS],
                    'readonly'
                );
                var downloadReq = tx.objectStore(STORE_CONTENT_DOWNLOADS).count();
                var contentCount = 0;
                var contentBytes = 0;
                var partialChunkCount = 0;
                var partialBytes = 0;
                var contentCursor = tx.objectStore(STORE_CONTENT_BLOBS).openCursor();
                contentCursor.onsuccess = function (event) {
                    var cursor = event.target.result;
                    if (!cursor) return;
                    contentCount += 1;
                    contentBytes += Number(cursor.value && cursor.value.size || 0) || 0;
                    cursor.continue();
                };
                var chunkCursor = tx.objectStore(STORE_CONTENT_CHUNKS).openCursor();
                chunkCursor.onsuccess = function (event) {
                    var cursor = event.target.result;
                    if (!cursor) return;
                    partialChunkCount += 1;
                    partialBytes += Number(cursor.value && cursor.value.size || 0) || 0;
                    cursor.continue();
                };
                tx.oncomplete = function () {
                    resolve({
                        contentCount: contentCount,
                        contentBytes: contentBytes,
                        partialDownloadCount: Number(downloadReq.result || 0),
                        partialChunkCount: partialChunkCount,
                        partialBytes: partialBytes
                    });
                };
                tx.onerror = function () { reject(new Error('Content store stats error')); };
            });
        });
    }

    function materializeStoredDataForRead(value) {
        if (!isBlobData(value)) return Promise.resolve(value);
        if (typeof value.arrayBuffer === 'function') {
            return value.arrayBuffer();
        }
        return Promise.resolve(new Blob([value])).then(function (blob) {
            return blob.arrayBuffer();
        });
    }

    function openContentDB() {
        if (_contentDb) return Promise.resolve(_contentDb);
        return new Promise(function (resolve, reject) {
            var req = indexedDB.open(CONTENT_DB_NAME, CONTENT_DB_VERSION);
            req.onupgradeneeded = function (event) {
                var db = event.target.result;
                if (!db.objectStoreNames.contains(STORE_CONTENT_BLOBS)) {
                    var contentStore = db.createObjectStore(STORE_CONTENT_BLOBS, { keyPath: 'hash' });
                    contentStore.createIndex('byLastAccessed', 'lastAccessed', { unique: false });
                }
                if (!db.objectStoreNames.contains(STORE_CONTENT_DOWNLOADS)) {
                    db.createObjectStore(STORE_CONTENT_DOWNLOADS, { keyPath: 'id' });
                }
                if (!db.objectStoreNames.contains(STORE_CONTENT_CHUNKS)) {
                    var chunkStore = db.createObjectStore(STORE_CONTENT_CHUNKS, { keyPath: 'id' });
                    chunkStore.createIndex('byDownloadId', 'downloadId', { unique: false });
                }
            };
            req.onsuccess = function (event) {
                _contentDb = event.target.result;
                _contentDb.onversionchange = function () {
                    try { _contentDb.close(); } catch (e) {}
                    _contentDb = null;
                };
                resolve(_contentDb);
            };
            req.onerror = function () {
                reject(new Error('Failed to open Vellum content database'));
            };
        });
    }

    function formatReadSize(bytes) {
        var value = Number(bytes || 0);
        if (!isFinite(value) || value <= 0) return '0 B';
        if (value < 1024) return value + ' B';
        if (value < 1024 * 1024) return (value / 1024).toFixed(value < 10 * 1024 ? 1 : 0) + ' KB';
        return (value / (1024 * 1024)).toFixed(value < 10 * 1024 * 1024 ? 1 : 0) + ' MB';
    }

    function shouldRejectDirectRead(meta, options) {
        var opts = options || {};
        if (opts && opts.allowLargeRead === true) return false;
        var limitBytes = Number(opts && opts.maxBytes || VFS_MAX_DIRECT_READ_BYTES) || VFS_MAX_DIRECT_READ_BYTES;
        var size = Number(meta && meta.size || 0) || 0;
        return size > limitBytes;
    }

    function buildLargeReadError(meta, options) {
        var opts = options || {};
        var limitBytes = Number(opts && opts.maxBytes || VFS_MAX_DIRECT_READ_BYTES) || VFS_MAX_DIRECT_READ_BYTES;
        var size = Number(meta && meta.size || 0) || 0;
        return new Error('File is too large to load into memory directly (' + formatReadSize(size) + '). Use readBlob(), a streaming URL, chunked handle reads, copy, or download workflow instead. Limit: ' + formatReadSize(limitBytes) + '.');
    }

    function getDirectUrl(path) {
        var p = validatePath(path);
        if (!p) return '';
        var parts = p.split('/');
        if (parts.length < 3 || parts[0] !== 'home' || !parts[1]) return '';
        var owner = parts[1];
        var encodedRel = parts.slice(2).map(function (segment) {
            return encodeURIComponent(segment);
        }).join('/');
        try {
            return new URL('_homeu/' + encodeURIComponent(owner) + '/' + encodedRel, location.href).pathname;
        } catch (e) {
            return '/_homeu/' + encodeURIComponent(owner) + '/' + encodedRel;
        }
    }

    function read(path, options) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction([STORE_META, STORE_BLOBS], 'readonly');
                var metaReq = tx.objectStore(STORE_META).get(p);
                var blobReq = tx.objectStore(STORE_BLOBS).get(p);
                tx.oncomplete = function () {
                    var meta = metaReq.result;
                    var blob = blobReq.result;
                    if (!meta) return reject(new Error('File not found: ' + p));
                    if (meta.isDir) return reject(new Error('Cannot read a directory'));
                    if (!checkPermission(meta, 'read')) return reject(new Error('Permission denied: ' + p));
                    if (shouldRejectDirectRead(meta, options)) {
                        return reject(buildLargeReadError(meta, options));
                    }
                    resolveContentReferenceData(blob, meta)
                        .then(materializeStoredDataForRead)
                        .then(function (materialized) {
                            resolve({
                                metadata: meta,
                                data: materialized
                            });
                        }).catch(function (error) {
                            reject(error && error.message
                                ? error
                                : new Error('VFS read error'));
                        });
                };
                tx.onerror = function () { reject(new Error('VFS read error')); };
            });
        });
    }

    function readBlob(path) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction([STORE_META, STORE_BLOBS], 'readonly');
                var metaReq = tx.objectStore(STORE_META).get(p);
                var blobReq = tx.objectStore(STORE_BLOBS).get(p);
                tx.oncomplete = function () {
                    var meta = metaReq.result;
                    var blob = blobReq.result;
                    if (!meta) return reject(new Error('File not found: ' + p));
                    if (meta.isDir) return reject(new Error('Cannot read a directory'));
                    if (!checkPermission(meta, 'read')) return reject(new Error('Permission denied: ' + p));
                    resolveContentReferenceData(blob, meta).then(function (storedData) {
                        resolve({
                            metadata: meta,
                            blob: coerceStoredDataToBlob(storedData, meta.mimeType)
                        });
                    }).catch(function (error) {
                        reject(error && error.message
                            ? error
                            : new Error('VFS read error'));
                    });
                };
                tx.onerror = function () { reject(new Error('VFS read error')); };
            });
        });
    }

    function write(path, content, appId, mimeType, options) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        if (!appId) return Promise.reject(new Error('appId required'));
        var opts = options || {};

        var data;
        if (typeof content === 'string') {
            data = content;
        } else if (isBlobData(content)) {
            data = content;
        } else if (content instanceof ArrayBuffer) {
            data = (!opts.preferArrayBuffer && shouldStoreAsBlob(content))
                ? new Blob([content], { type: mimeType || 'application/octet-stream' })
                : content;
        } else if (content instanceof Uint8Array) {
            var contentSlice = content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength);
            data = (!opts.preferArrayBuffer && shouldStoreAsBlob(content))
                ? new Blob([contentSlice], { type: mimeType || 'application/octet-stream' })
                : contentSlice;
        } else {
            data = String(content);
        }

        var size = getStoredDataSize(data);
        var now = Date.now();
        var parentPath = getParentPath(p);
        var name = getFileName(p);
        var defaultOwner = getDefaultOwner();

        var meta = {
            path: p,
            name: name,
            parentPath: parentPath,
            size: size,
            mimeType: mimeType || (isBlobData(content) && content.type) || 'application/octet-stream',
            created: now,
            modified: now,
            appId: appId,
            isDir: false,
            owner: defaultOwner,
            group: 'users',
            mode: 0o644,
            perms: modeToPerms(0o644, false)
        };

        // Check for existing file first (for versioning + metadata preservation)
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction([STORE_META, STORE_BLOBS], 'readonly');
                var metaReq = tx.objectStore(STORE_META).get(p);
                var blobReq = tx.objectStore(STORE_BLOBS).get(p);
                tx.oncomplete = function () {
                    resolve({ meta: metaReq.result || null, blob: blobReq.result || null });
                };
                tx.onerror = function () { resolve({ meta: null, blob: null }); };
            });
        }).then(function (existing) {
            // Permission check: write on file (overwrite) or write on parent dir (new)
            if (existing.meta) {
                if (!checkPermission(existing.meta, 'write')) {
                    return Promise.reject(new Error('Permission denied: ' + p));
                }
            }
            // If overwriting an existing file, save a version of the old data
            // Skip versioning when secureWrite handles it at the logical-path level
            var versionPromise = Promise.resolve();
            if (!opts.skipVersioning && existing.meta && !existing.meta.isDir && existing.blob && getMaxVersions() > 0) {
                versionPromise = saveVersion(p, existing.blob.data, existing.meta).catch(function () {
                    // Version save failure should not block the write
                });
            }

            return versionPromise.then(function () {
                if (existing.meta) {
                    meta.created = existing.meta.created || meta.created;
                    meta.owner = existing.meta.owner || meta.owner;
                    meta.group = existing.meta.group || meta.group;
                    meta.mode = existing.meta.mode !== undefined ? existing.meta.mode : meta.mode;
                    meta.perms = modeToPerms(meta.mode, false);
                }

                return openDB().then(function (db) {
                    return new Promise(function (resolve, reject) {
                        var tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
                        try {
                            tx.objectStore(STORE_META).put(meta);
                            tx.objectStore(STORE_BLOBS).put({ path: p, data: data });
                        } catch (putError) {
                            reject(new Error('VFS write error: ' + (putError && putError.message ? putError.message : String(putError || 'unknown'))));
                            return;
                        }
                        tx.oncomplete = function () {
                            _notifyMirrorSync(p, 'write', opts);
                            resolve(meta);
                        };
                        tx.onerror = function (event) {
                            var txError = (event && event.target && event.target.error) || tx.error;
                            var message = txError && txError.message ? txError.message : String(txError || 'unknown');
                            reject(new Error('VFS write error: ' + message));
                        };
                        tx.onabort = function (event) {
                            var txError = (event && event.target && event.target.error) || tx.error;
                            var message = txError && txError.message ? txError.message : String(txError || 'unknown');
                            reject(new Error('VFS write abort: ' + message));
                        };
                    });
                });
            });
        });
    }

    function deleteFile(path, options) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        var opts = options || {};
        // Check write permission before delete
        return getMetadata(p).then(function (meta) {
            if (meta && !checkPermission(meta, 'write')) {
                return Promise.reject(new Error('Permission denied: ' + p));
            }
            return openDB();
        }).then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
                tx.objectStore(STORE_META).delete(p);
                tx.objectStore(STORE_BLOBS).delete(p);
                tx.oncomplete = function () {
                    _notifyMirrorSync(p, 'delete', opts);
                    resolve(true);
                };
                tx.onerror = function () { reject(new Error('VFS delete error')); };
            });
        });
    }

    function list(dirPath) {
        var p = dirPath ? normalizePath(dirPath) : '';
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_META, 'readonly');
                var index = tx.objectStore(STORE_META).index('byParent');
                var req = index.getAll(p);
                req.onsuccess = function () {
                    var entries = (req.result || []).filter(function (m) {
                        // Hide trashed items and the .trash dir from normal listings
                        if (m.trashedAt) return false;
                        if (m.name === TRASH_DIR && p === '') return false;
                        // Filter by read permission
                        if (!checkPermission(m, 'read')) return false;
                        return true;
                    }).map(function (m) {
                        var mode = m.mode !== undefined ? m.mode : (m.isDir ? 0o755 : 0o644);
                        return {
                            name: m.name,
                            path: m.path,
                            size: m.size || 0,
                            mimeType: m.mimeType || '',
                            isDir: !!m.isDir,
                            created: m.created,
                            modified: m.modified,
                            appId: m.appId,
                            owner: m.owner || 'user',
                            group: m.group || 'users',
                            mode: mode,
                            perms: m.perms || modeToPerms(mode, !!m.isDir),
                            encryption: m.encryption || null,
                            compression: m.compression || null,
                            originalSize: m.originalSize || null,
                            vaultId: m.vaultId || null
                        };
                    });
                    resolve(entries);
                };
                tx.onerror = function () { reject(new Error('VFS list error')); };
            });
        });
    }

    function mkdir(path, appId, options) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        if (!appId) return Promise.reject(new Error('appId required'));
        var opts = options || {};
        var now = Date.now();
        var defaultOwner = getDefaultOwner();
        var meta = {
            path: p,
            name: getFileName(p),
            parentPath: getParentPath(p),
            size: 0,
            mimeType: '',
            created: now,
            modified: now,
            appId: appId,
            isDir: true,
            owner: defaultOwner,
            group: 'users',
            mode: 0o755,
            perms: modeToPerms(0o755, true)
        };
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_META, 'readwrite');
                tx.objectStore(STORE_META).put(meta);
                tx.oncomplete = function () {
                    _notifyMirrorSync(p, 'mkdir', opts);
                    resolve(true);
                };
                tx.onerror = function () { reject(new Error('VFS mkdir error')); };
            });
        });
    }

    // --- Permission Operations ---

    function chmod(path, modeStr) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        var modeNum = parseInt(String(modeStr).replace(/^0o?/, ''), 8);
        if (isNaN(modeNum)) return Promise.reject(new Error('Invalid mode'));
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_META, 'readwrite');
                var store = tx.objectStore(STORE_META);
                var getReq = store.get(p);
                getReq.onsuccess = function () {
                    var meta = getReq.result;
                    if (!meta) return reject(new Error('File not found: ' + p));
                    meta.mode = modeNum;
                    meta.perms = modeToPerms(modeNum, !!meta.isDir);
                    meta.modified = Date.now();
                    store.put(meta);
                };
                tx.oncomplete = function () { resolve('OK'); };
                tx.onerror = function () { reject(new Error('VFS chmod error')); };
            });
        });
    }

    function chown(path, ownerSpec) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        var parts = String(ownerSpec).split(':');
        var newOwner = parts[0] ? parts[0].trim() : null;
        var newGroup = parts[1] ? parts[1].trim() : null;
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_META, 'readwrite');
                var store = tx.objectStore(STORE_META);
                var getReq = store.get(p);
                getReq.onsuccess = function () {
                    var meta = getReq.result;
                    if (!meta) return reject(new Error('File not found: ' + p));
                    if (newOwner) meta.owner = newOwner;
                    if (newGroup) meta.group = newGroup;
                    meta.modified = Date.now();
                    store.put(meta);
                };
                tx.oncomplete = function () { resolve('OK'); };
                tx.onerror = function () { reject(new Error('VFS chown error')); };
            });
        });
    }

    function chgrp(path, group) {
        return chown(path, ':' + group);
    }

    function getUsageForApp(appId) {
        if (!appId) return Promise.resolve(0);
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_META, 'readonly');
                var index = tx.objectStore(STORE_META).index('byAppId');
                var req = index.getAll(appId);
                req.onsuccess = function () {
                    var total = 0;
                    (req.result || []).forEach(function (m) { total += m.size || 0; });
                    resolve(total);
                };
                tx.onerror = function () { reject(new Error('VFS quota check error')); };
            });
        });
    }

    function quota(appId) {
        return getUsageForApp(appId).then(function (used) {
            var limit = DEFAULT_QUOTA;
            if (window.getInstalledApps) {
                var apps = window.getInstalledApps();
                for (var i = 0; i < apps.length; i++) {
                    if (apps[i].id === appId && apps[i].vfsQuota) {
                        limit = apps[i].vfsQuota;
                        break;
                    }
                }
            }
            return { used: used, limit: limit, available: Math.max(0, limit - used) };
        });
    }

    // --- Vault record operations ---

    function getVault(id) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_VAULTS, 'readonly');
                var req = tx.objectStore(STORE_VAULTS).get(id);
                req.onsuccess = function () { resolve(req.result || null); };
                tx.onerror = function () { reject(new Error('VFS getVault error')); };
            });
        });
    }

    function putVault(vault) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_VAULTS, 'readwrite');
                tx.objectStore(STORE_VAULTS).put(vault);
                tx.oncomplete = function () { resolve(vault); };
                tx.onerror = function () { reject(new Error('VFS putVault error')); };
            });
        });
    }

    function deleteVaultRecord(id) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_VAULTS, 'readwrite');
                tx.objectStore(STORE_VAULTS).delete(id);
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS deleteVaultRecord error')); };
            });
        });
    }

    function listVaults() {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_VAULTS, 'readonly');
                var req = tx.objectStore(STORE_VAULTS).getAll();
                req.onsuccess = function () { resolve(req.result || []); };
                tx.onerror = function () { reject(new Error('VFS listVaults error')); };
            });
        });
    }

    // --- Wrapped key operations (v4: id-based keyPath) ---

    /**
     * Get wrapped key by its opaque ID (SHA256-based hash).
     */
    function getWrappedKey(id) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_WRAPPED_KEYS, 'readonly');
                var req = tx.objectStore(STORE_WRAPPED_KEYS).get(id);
                req.onsuccess = function () { resolve(req.result || null); };
                tx.onerror = function () { reject(new Error('VFS getWrappedKey error')); };
            });
        });
    }

    /**
     * Get wrapped key by its opaque storage path (_ev/{vaultId}/{hex}).
     */
    function getWrappedKeyByStorage(storagePath) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_WRAPPED_KEYS, 'readonly');
                var index = tx.objectStore(STORE_WRAPPED_KEYS).index('byStoragePath');
                var req = index.get(storagePath);
                req.onsuccess = function () { resolve(req.result || null); };
                tx.onerror = function () { reject(new Error('VFS getWrappedKeyByStorage error')); };
            });
        });
    }

    /**
     * Store or update a wrapped key entry (must have .id field).
     */
    function putWrappedKey(entry) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_WRAPPED_KEYS, 'readwrite');
                tx.objectStore(STORE_WRAPPED_KEYS).put(entry);
                tx.oncomplete = function () { resolve(entry); };
                tx.onerror = function () { reject(new Error('VFS putWrappedKey error')); };
            });
        });
    }

    /**
     * Delete a wrapped key by its opaque ID.
     */
    function deleteWrappedKey(id) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_WRAPPED_KEYS, 'readwrite');
                tx.objectStore(STORE_WRAPPED_KEYS).delete(id);
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS deleteWrappedKey error')); };
            });
        });
    }

    /**
     * Get all wrapped keys for a given vault ID.
     */
    function getWrappedKeysForVault(vaultId) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_WRAPPED_KEYS, 'readonly');
                var index = tx.objectStore(STORE_WRAPPED_KEYS).index('byVaultId');
                var req = index.getAll(vaultId);
                req.onsuccess = function () { resolve(req.result || []); };
                tx.onerror = function () { reject(new Error('VFS getWrappedKeysForVault error')); };
            });
        });
    }

    /**
     * Delete all wrapped keys for a given vault ID.
     */
    function deleteWrappedKeysByVault(vaultId) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_WRAPPED_KEYS, 'readwrite');
                var index = tx.objectStore(STORE_WRAPPED_KEYS).index('byVaultId');
                var cursorReq = index.openCursor(vaultId);
                cursorReq.onsuccess = function (e) {
                    var cursor = e.target.result;
                    if (cursor) {
                        cursor.delete();
                        cursor.continue();
                    }
                };
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS deleteWrappedKeysByVault error')); };
            });
        });
    }

    /**
     * Get all blob entries whose path starts with a given prefix.
     * Used to collect all blobs for a vault: prefix = "_ev/{vaultId}/"
     */
    function getAllBlobsForPrefix(prefix) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_BLOBS, 'readonly');
                var store = tx.objectStore(STORE_BLOBS);
                var results = [];
                var cursorReq = store.openCursor();
                cursorReq.onsuccess = function (e) {
                    var cursor = e.target.result;
                    if (cursor) {
                        if (cursor.key.indexOf(prefix) === 0) {
                            results.push(cursor.value);
                        }
                        cursor.continue();
                    }
                };
                tx.oncomplete = function () { resolve(results); };
                tx.onerror = function () { reject(new Error('VFS getAllBlobsForPrefix error')); };
            });
        });
    }

    /**
     * Get all metadata entries whose path starts with a given prefix.
     * Used to collect all metadata for a vault: prefix = "_ev/{vaultId}/"
     */
    function getAllMetadataForPrefix(prefix) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_META, 'readonly');
                var store = tx.objectStore(STORE_META);
                var results = [];
                var cursorReq = store.openCursor();
                cursorReq.onsuccess = function (e) {
                    var cursor = e.target.result;
                    if (cursor) {
                        if (cursor.key.indexOf(prefix) === 0) {
                            results.push(cursor.value);
                        }
                        cursor.continue();
                    }
                };
                tx.oncomplete = function () { resolve(results); };
                tx.onerror = function () { reject(new Error('VFS getAllMetadataForPrefix error')); };
            });
        });
    }

    // --- Metadata-only operations ---

    function getMetadata(path) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_META, 'readonly');
                var req = tx.objectStore(STORE_META).get(p);
                req.onsuccess = function () { resolve(req.result || null); };
                tx.onerror = function () { reject(new Error('VFS getMetadata error')); };
            });
        });
    }

    /**
     * Atomic vault write: stores wrapped key, blob, and metadata in a single IDB transaction.
     * Prevents keyRecord/blob desync if one transaction would fail independently.
     */
    function writeVaultAtomic(storagePath, data, appId, mimeType, keyRecord, extraMeta) {
        var p = validatePath(storagePath);
        if (!p) return Promise.reject(new Error('Invalid path'));
        if (!appId) return Promise.reject(new Error('appId required'));

        var blobData;
        if (typeof data === 'string') {
            blobData = data;
        } else if (data instanceof ArrayBuffer) {
            blobData = data;
        } else if (data instanceof Uint8Array) {
            blobData = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        } else {
            blobData = String(data);
        }

        var size = typeof blobData === 'string' ? blobData.length : (blobData.byteLength || 0);
        var now = Date.now();

        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction([STORE_META, STORE_BLOBS, STORE_WRAPPED_KEYS], 'readwrite');
                var metaStore = tx.objectStore(STORE_META);

                // Read existing meta first for preservation
                var getReq = metaStore.get(p);
                getReq.onsuccess = function () {
                    var existing = getReq.result;
                    var meta = {
                        path: p,
                        name: getFileName(p),
                        parentPath: getParentPath(p),
                        size: size,
                        mimeType: mimeType || 'application/octet-stream',
                        created: existing ? (existing.created || now) : now,
                        modified: now,
                        appId: appId,
                        isDir: false,
                        owner: existing ? (existing.owner || getDefaultOwner()) : getDefaultOwner(),
                        group: existing ? (existing.group || 'users') : 'users',
                        mode: existing && existing.mode !== undefined ? existing.mode : 0o644
                    };
                    meta.perms = modeToPerms(meta.mode, false);
                    // Merge vault-specific fields
                    if (extraMeta) {
                        var keys = Object.keys(extraMeta);
                        for (var i = 0; i < keys.length; i++) {
                            meta[keys[i]] = extraMeta[keys[i]];
                        }
                    }
                    metaStore.put(meta);
                    tx.objectStore(STORE_BLOBS).put({ path: p, data: blobData });
                    tx.objectStore(STORE_WRAPPED_KEYS).put(keyRecord);
                };

                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS atomic vault write error')); };
            });
        });
    }

    function updateMetadata(path, updates) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_META, 'readwrite');
                var store = tx.objectStore(STORE_META);
                var getReq = store.get(p);
                getReq.onsuccess = function () {
                    var meta = getReq.result;
                    if (!meta) return reject(new Error('File not found: ' + p));
                    var keys = Object.keys(updates);
                    for (var i = 0; i < keys.length; i++) {
                        meta[keys[i]] = updates[keys[i]];
                    }
                    meta.modified = Date.now();
                    store.put(meta);
                };
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS updateMetadata error')); };
            });
        });
    }

    // --- Trash / Soft Delete Operations ---

    function generateTrashId() {
        var chars = 'abcdef0123456789';
        var id = '';
        var arr = crypto.getRandomValues(new Uint8Array(6));
        for (var i = 0; i < arr.length; i++) id += chars[arr[i] & 0xf];
        return id;
    }

    function softDeleteFile(path, options) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        var opts = options || {};

        // First read the existing file
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction([STORE_META, STORE_BLOBS], 'readonly');
                var metaReq = tx.objectStore(STORE_META).get(p);
                var blobReq = tx.objectStore(STORE_BLOBS).get(p);
                tx.oncomplete = function () {
                    var meta = metaReq.result;
                    if (!meta) return reject(new Error('File not found: ' + p));
                    resolve({ meta: meta, blob: blobReq.result });
                };
                tx.onerror = function () { reject(new Error('VFS softDelete read error')); };
            });
        }).then(function (existing) {
            var now = Date.now();
            var trashName = existing.meta.name + '__' + now + '_' + generateTrashId();
            var trashPath = TRASH_DIR + '/' + trashName;

            // Update metadata with trash info and move to trash path
            var trashMeta = Object.assign({}, existing.meta, {
                path: trashPath,
                name: trashName,
                parentPath: TRASH_DIR,
                trashedAt: now,
                trashedFrom: p,
                modified: now
            });

            return openDB().then(function (db) {
                return new Promise(function (resolve, reject) {
                    var tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
                    var metaStore = tx.objectStore(STORE_META);
                    var blobStore = tx.objectStore(STORE_BLOBS);

                    // Remove original
                    metaStore.delete(p);
                    blobStore.delete(p);

                    // Write to trash location
                    metaStore.put(trashMeta);
                    if (existing.blob) {
                        blobStore.put(Object.assign({}, existing.blob, { path: trashPath }));
                    }

                    tx.oncomplete = function () {
                        _notifyMirrorSync(p, 'delete', opts);
                        resolve(trashMeta);
                    };
                    tx.onerror = function () { reject(new Error('VFS softDelete write error')); };
                });
            });
        });
    }

    function restoreFromTrash(trashPath, options) {
        var tp = validatePath(trashPath);
        if (!tp) return Promise.reject(new Error('Invalid trash path'));
        var opts = options || {};

        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction([STORE_META, STORE_BLOBS], 'readonly');
                var metaReq = tx.objectStore(STORE_META).get(tp);
                var blobReq = tx.objectStore(STORE_BLOBS).get(tp);
                tx.oncomplete = function () {
                    var meta = metaReq.result;
                    if (!meta) return reject(new Error('Trash entry not found'));
                    if (!meta.trashedFrom) return reject(new Error('Not a trashed file'));
                    resolve({ meta: meta, blob: blobReq.result });
                };
                tx.onerror = function () { reject(new Error('VFS restore read error')); };
            });
        }).then(function (existing) {
            var originalPath = existing.meta.trashedFrom;
            var restoredMeta = Object.assign({}, existing.meta, {
                path: originalPath,
                name: getFileName(originalPath),
                parentPath: getParentPath(originalPath),
                modified: Date.now()
            });
            delete restoredMeta.trashedAt;
            delete restoredMeta.trashedFrom;

            return openDB().then(function (db) {
                return new Promise(function (resolve, reject) {
                    var tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
                    var metaStore = tx.objectStore(STORE_META);
                    var blobStore = tx.objectStore(STORE_BLOBS);

                    // Remove from trash
                    metaStore.delete(tp);
                    blobStore.delete(tp);

                    // Restore to original location
                    metaStore.put(restoredMeta);
                    if (existing.blob) {
                        blobStore.put(Object.assign({}, existing.blob, { path: originalPath }));
                    }

                    tx.oncomplete = function () {
                        _notifyMirrorSync(originalPath, 'restore', opts);
                        resolve(restoredMeta);
                    };
                    tx.onerror = function () { reject(new Error('VFS restore write error')); };
                });
            });
        });
    }

    function listTrash() {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_META, 'readonly');
                var store = tx.objectStore(STORE_META);
                var index = store.index('byParent');
                var req = index.getAll(TRASH_DIR);
                req.onsuccess = function () {
                    var entries = (req.result || []).filter(function (m) {
                        return !!m.trashedAt;
                    }).map(function (m) {
                        return {
                            name: m.name,
                            path: m.path,
                            size: m.size || 0,
                            mimeType: m.mimeType || '',
                            isDir: !!m.isDir,
                            created: m.created,
                            modified: m.modified,
                            trashedAt: m.trashedAt,
                            trashedFrom: m.trashedFrom,
                            owner: m.owner || 'user',
                            group: m.group || 'users',
                            mode: m.mode || 0o644,
                            perms: m.perms || modeToPerms(m.mode || 0o644, !!m.isDir)
                        };
                    });
                    resolve(entries);
                };
                tx.onerror = function () { reject(new Error('VFS listTrash error')); };
            });
        });
    }

    function emptyTrash() {
        return listTrash().then(function (entries) {
            if (entries.length === 0) return 0;
            return openDB().then(function (db) {
                return new Promise(function (resolve, reject) {
                    var tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
                    var metaStore = tx.objectStore(STORE_META);
                    var blobStore = tx.objectStore(STORE_BLOBS);
                    for (var i = 0; i < entries.length; i++) {
                        metaStore.delete(entries[i].path);
                        blobStore.delete(entries[i].path);
                    }
                    tx.oncomplete = function () { resolve(entries.length); };
                    tx.onerror = function () { reject(new Error('VFS emptyTrash error')); };
                });
            });
        });
    }

    function getTrashStats() {
        return listTrash().then(function (entries) {
            var totalSize = 0;
            for (var i = 0; i < entries.length; i++) totalSize += entries[i].size || 0;
            return { count: entries.length, totalSize: totalSize };
        });
    }

    function autoPurgeTrash() {
        var cutoff = Date.now() - (TRASH_AUTO_PURGE_DAYS * 24 * 60 * 60 * 1000);
        return listTrash().then(function (entries) {
            var old = entries.filter(function (e) { return e.trashedAt < cutoff; });
            if (old.length === 0) return 0;
            return openDB().then(function (db) {
                return new Promise(function (resolve, reject) {
                    var tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
                    var metaStore = tx.objectStore(STORE_META);
                    var blobStore = tx.objectStore(STORE_BLOBS);
                    for (var i = 0; i < old.length; i++) {
                        metaStore.delete(old[i].path);
                        blobStore.delete(old[i].path);
                    }
                    tx.oncomplete = function () { resolve(old.length); };
                    tx.onerror = function () { reject(new Error('VFS autoPurge error')); };
                });
            });
        });
    }

    function deletePermanently(path, options) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        var opts = options || {};
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
                tx.objectStore(STORE_META).delete(p);
                tx.objectStore(STORE_BLOBS).delete(p);
                tx.oncomplete = function () {
                    _notifyMirrorSync(p, 'delete', opts);
                    resolve(true);
                };
                tx.onerror = function () { reject(new Error('VFS deletePermanently error')); };
            });
        });
    }

    // --- File Versioning Operations ---

    function getMaxVersions() {
        try {
            var val = parseInt((window.appStorage || localStorage).getItem('coc_vfs_max_versions'));
            return isNaN(val) ? MAX_VERSIONS_DEFAULT : val;
        } catch (e) {
            return MAX_VERSIONS_DEFAULT;
        }
    }

    function setMaxVersions(n) {
        (window.appStorage || localStorage).setItem('coc_vfs_max_versions', String(n));
    }

    function saveVersion(path, oldData, oldMeta) {
        var p = normalizePath(path);
        if (!p) return Promise.resolve(null);
        var now = Date.now();
        var versionId = p + '__v' + now;
        var record = {
            id: versionId,
            filePath: p,
            timestamp: now,
            size: oldMeta.size || 0,
            mimeType: oldMeta.mimeType || 'application/octet-stream',
            data: oldData
        };
        // If the old metadata had vault encryption info, store encryption keys for restore
        if (oldMeta.encryption === 'e2ee' || oldMeta.vaultId) {
            record.isEncrypted = true;
            record.vaultId = oldMeta.vaultId;
            record.wrappedDEK = oldMeta.wrappedDEK;
            record.dekIV = oldMeta.dekIV;
            record.contentIV = oldMeta.contentIV;
            record.compression = oldMeta.compression;
            record.originalSize = oldMeta.originalSize;
        }

        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_VERSIONS, 'readwrite');
                tx.objectStore(STORE_VERSIONS).put(record);
                tx.oncomplete = function () {
                    // Prune old versions
                    pruneVersions(p).then(function () { resolve(record); });
                };
                tx.onerror = function () { reject(new Error('VFS saveVersion error')); };
            });
        });
    }

    function pruneVersions(filePath) {
        var max = getMaxVersions();
        return getVersions(filePath).then(function (versions) {
            if (versions.length <= max) return;
            var toDelete = versions.slice(max); // versions sorted newest first
            return openDB().then(function (db) {
                return new Promise(function (resolve, reject) {
                    var tx = db.transaction(STORE_VERSIONS, 'readwrite');
                    var store = tx.objectStore(STORE_VERSIONS);
                    for (var i = 0; i < toDelete.length; i++) {
                        store.delete(toDelete[i].id);
                    }
                    tx.oncomplete = function () { resolve(); };
                    tx.onerror = function () { reject(new Error('VFS pruneVersions error')); };
                });
            });
        });
    }

    function getVersions(filePath) {
        var p = normalizePath(filePath);
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_VERSIONS, 'readonly');
                var index = tx.objectStore(STORE_VERSIONS).index('byFilePath');
                var req = index.getAll(p);
                req.onsuccess = function () {
                    var versions = req.result || [];
                    versions.sort(function (a, b) { return b.timestamp - a.timestamp; });
                    resolve(versions);
                };
                tx.onerror = function () { reject(new Error('VFS getVersions error')); };
            });
        });
    }

    function restoreVersion(versionId) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_VERSIONS, 'readonly');
                var req = tx.objectStore(STORE_VERSIONS).get(versionId);
                req.onsuccess = function () { resolve(req.result || null); };
                tx.onerror = function () { reject(new Error('VFS restoreVersion read error')); };
            });
        }).then(function (version) {
            if (!version) return Promise.reject(new Error('Version not found'));
            // The caller (secure-vfs or file-manager) is responsible for
            // writing the version data back to the file path.
            return version;
        });
    }

    function deleteVersion(versionId) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_VERSIONS, 'readwrite');
                tx.objectStore(STORE_VERSIONS).delete(versionId);
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS deleteVersion error')); };
            });
        });
    }

    function deleteAllVersions(filePath) {
        var p = normalizePath(filePath);
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_VERSIONS, 'readwrite');
                var index = tx.objectStore(STORE_VERSIONS).index('byFilePath');
                var cursorReq = index.openCursor(p);
                cursorReq.onsuccess = function (e) {
                    var cursor = e.target.result;
                    if (cursor) {
                        cursor.delete();
                        cursor.continue();
                    }
                };
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS deleteAllVersions error')); };
            });
        });
    }

    // --- Sync Queue Operations ---

    function enqueueSyncOp(vaultId, operation, fileId) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
                tx.objectStore(STORE_SYNC_QUEUE).add({
                    vaultId: vaultId,
                    operation: operation,
                    fileId: fileId,
                    timestamp: Date.now(),
                    status: 'pending',
                    retryCount: 0,
                    lastError: null
                });
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS enqueueSyncOp error')); };
            });
        });
    }

    function getSyncQueue(vaultId) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_SYNC_QUEUE, 'readonly');
                var store = tx.objectStore(STORE_SYNC_QUEUE);
                var req;
                if (vaultId) {
                    req = store.index('byVaultId').getAll(vaultId);
                } else {
                    req = store.getAll();
                }
                req.onsuccess = function () { resolve(req.result || []); };
                tx.onerror = function () { reject(new Error('VFS getSyncQueue error')); };
            });
        });
    }

    function updateSyncQueueEntry(id, updates) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
                var store = tx.objectStore(STORE_SYNC_QUEUE);
                var getReq = store.get(id);
                getReq.onsuccess = function () {
                    var entry = getReq.result;
                    if (!entry) return reject(new Error('Sync queue entry not found'));
                    var keys = Object.keys(updates);
                    for (var i = 0; i < keys.length; i++) entry[keys[i]] = updates[keys[i]];
                    store.put(entry);
                };
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS updateSyncQueue error')); };
            });
        });
    }

    function clearSyncQueue(vaultId) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_SYNC_QUEUE, 'readwrite');
                var store = tx.objectStore(STORE_SYNC_QUEUE);
                if (vaultId) {
                    var index = store.index('byVaultId');
                    var cursorReq = index.openCursor(vaultId);
                    cursorReq.onsuccess = function (e) {
                        var cursor = e.target.result;
                        if (cursor) {
                            cursor.delete();
                            cursor.continue();
                        }
                    };
                } else {
                    store.clear();
                }
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS clearSyncQueue error')); };
            });
        });
    }

    function getSyncQueueStats() {
        return getSyncQueue().then(function (entries) {
            var stats = { pending: 0, syncing: 0, failed: 0 };
            for (var i = 0; i < entries.length; i++) {
                var s = entries[i].status;
                if (stats[s] !== undefined) stats[s]++;
            }
            return stats;
        });
    }

    function enqueueMirrorSyncDir(dirPath, operation, changedPath, options) {
        var dir = normalizePath(dirPath);
        if (!dir) return Promise.reject(new Error('Invalid mirror dir'));
        var opts = options || {};
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_MIRROR_SYNC_QUEUE, 'readwrite');
                var store = tx.objectStore(STORE_MIRROR_SYNC_QUEUE);
                var index = store.index('byDirPath');
                var req = index.getAll(dir);
                req.onsuccess = function () {
                    var existingEntries = req.result || [];
                    var existing = null;
                    for (var i = 0; i < existingEntries.length; i++) {
                        if (existingEntries[i] && existingEntries[i].status !== 'completed') {
                            existing = existingEntries[i];
                            break;
                        }
                    }
                    var needsDeleteSweep = !!opts.needsDeleteSweep;
                    if (existing) {
                        existing.operation = operation || existing.operation || 'write';
                        existing.changedPath = normalizePath(changedPath || existing.changedPath || '');
                        existing.timestamp = Date.now();
                        existing.status = 'pending';
                        existing.retryCount = 0;
                        existing.lastError = null;
                        existing.needsDeleteSweep = !!(existing.needsDeleteSweep || needsDeleteSweep);
                        store.put(existing);
                    } else {
                        store.add({
                            dirPath: dir,
                            operation: operation || 'write',
                            changedPath: normalizePath(changedPath || ''),
                            timestamp: Date.now(),
                            status: 'pending',
                            retryCount: 0,
                            lastError: null,
                            needsDeleteSweep: needsDeleteSweep
                        });
                    }
                };
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS enqueueMirrorSyncDir error')); };
            });
        });
    }

    function getMirrorSyncQueue(dirPath) {
        var dir = dirPath ? normalizePath(dirPath) : '';
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_MIRROR_SYNC_QUEUE, 'readonly');
                var store = tx.objectStore(STORE_MIRROR_SYNC_QUEUE);
                var req = dir ? store.index('byDirPath').getAll(dir) : store.getAll();
                req.onsuccess = function () { resolve(req.result || []); };
                tx.onerror = function () { reject(new Error('VFS getMirrorSyncQueue error')); };
            });
        });
    }

    function updateMirrorSyncQueueEntry(id, updates) {
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_MIRROR_SYNC_QUEUE, 'readwrite');
                var store = tx.objectStore(STORE_MIRROR_SYNC_QUEUE);
                var getReq = store.get(id);
                getReq.onsuccess = function () {
                    var entry = getReq.result;
                    if (!entry) return reject(new Error('Mirror sync queue entry not found'));
                    var keys = Object.keys(updates || {});
                    for (var i = 0; i < keys.length; i++) {
                        entry[keys[i]] = updates[keys[i]];
                    }
                    store.put(entry);
                };
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS updateMirrorSyncQueue error')); };
            });
        });
    }

    function clearMirrorSyncQueue(dirPath) {
        var dir = dirPath ? normalizePath(dirPath) : '';
        return openDB().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(STORE_MIRROR_SYNC_QUEUE, 'readwrite');
                var store = tx.objectStore(STORE_MIRROR_SYNC_QUEUE);
                if (dir) {
                    var index = store.index('byDirPath');
                    var cursorReq = index.openCursor(dir);
                    cursorReq.onsuccess = function (e) {
                        var cursor = e.target.result;
                        if (cursor) {
                            cursor.delete();
                            cursor.continue();
                        }
                    };
                } else {
                    store.clear();
                }
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { reject(new Error('VFS clearMirrorSyncQueue error')); };
            });
        });
    }

    function getMirrorSyncQueueStats() {
        return getMirrorSyncQueue().then(function (entries) {
            var stats = { pending: 0, syncing: 0, failed: 0 };
            for (var i = 0; i < entries.length; i++) {
                var s = entries[i].status;
                if (stats[s] !== undefined) stats[s]++;
            }
            return stats;
        });
    }

    function providerRead(path, options) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        var match = _findProvider(p);
        if (match && match.provider && typeof match.provider.read === 'function') {
            return Promise.resolve(match.provider.read(p, _buildProviderContext(match, p), options));
        }
        return read(p, options);
    }

    function providerReadBlob(path) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        var match = _findProvider(p);
        if (match && match.provider) {
            if (typeof match.provider.readBlob === 'function') {
                return Promise.resolve(match.provider.readBlob(p, _buildProviderContext(match, p)));
            }
            if (typeof match.provider.read === 'function') {
                return Promise.resolve(match.provider.read(p, _buildProviderContext(match, p))).then(function (result) {
                    if (result && result.blob instanceof Blob) {
                        return {
                            metadata: result.metadata || null,
                            blob: result.blob
                        };
                    }
                    var metadata = result && result.metadata ? result.metadata : null;
                    var mimeType = metadata && metadata.mimeType ? metadata.mimeType : 'application/octet-stream';
                    return {
                        metadata: metadata,
                        blob: coerceStoredDataToBlob(result ? result.data : null, mimeType)
                    };
                });
            }
        }
        return readBlob(p);
    }

    function providerWrite(path, content, appId, mimeType, options) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        var match = _findProvider(p);
        if (match && match.provider && typeof match.provider.write === 'function') {
            return Promise.resolve(match.provider.write(p, content, appId, mimeType, options || {}, _buildProviderContext(match, p)));
        }
        return write(p, content, appId, mimeType, options);
    }

    function providerDeleteFile(path, options) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        var match = _findProvider(p);
        if (match && match.provider && typeof match.provider.deleteFile === 'function') {
            return Promise.resolve(match.provider.deleteFile(p, options || {}, _buildProviderContext(match, p)));
        }
        return deleteFile(p, options);
    }

    function providerList(dirPath) {
        var p = dirPath ? normalizePath(dirPath) : '';
        if (p) {
            var match = _findProvider(p);
            if (match && match.provider && typeof match.provider.list === 'function') {
                return Promise.resolve(match.provider.list(p, _buildProviderContext(match, p)));
            }
        }
        return list(p);
    }

    function providerMkdir(path, appId, options) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        var match = _findProvider(p);
        if (match && match.provider && typeof match.provider.mkdir === 'function') {
            return Promise.resolve(match.provider.mkdir(p, appId, options || {}, _buildProviderContext(match, p)));
        }
        return mkdir(p, appId, options);
    }

    function providerGetMetadata(path) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        var match = _findProvider(p);
        if (match && match.provider && typeof match.provider.getMetadata === 'function') {
            return Promise.resolve(match.provider.getMetadata(p, _buildProviderContext(match, p)));
        }
        return getMetadata(p);
    }

    function providerUpdateMetadata(path, updates) {
        var p = validatePath(path);
        if (!p) return Promise.reject(new Error('Invalid path'));
        var match = _findProvider(p);
        if (match && match.provider && typeof match.provider.updateMetadata === 'function') {
            return Promise.resolve(match.provider.updateMetadata(p, updates || {}, _buildProviderContext(match, p)));
        }
        return updateMetadata(p, updates);
    }

    function providerMove(srcPath, dstPath, appId, options) {
        var src = validatePath(srcPath);
        var dst = validatePath(dstPath);
        if (!src || !dst) return Promise.reject(new Error('Invalid path'));
        var match = _findProvider(src);
        if (match && match.provider && typeof match.provider.move === 'function') {
            return Promise.resolve(match.provider.move(src, dst, _buildProviderContext(match, src), options || {}));
        }
        return providerReadBlob(src).then(function (result) {
            var blob = result && result.blob instanceof Blob ? result.blob : new Blob([]);
            var metadata = result && result.metadata ? result.metadata : {};
            var mimeType = String(metadata.mimeType || blob.type || 'application/octet-stream').trim() || 'application/octet-stream';
            return providerWrite(dst, blob, appId || 'virtual-fs', mimeType, options || {}).then(function (writeResult) {
                return providerDeleteFile(src, options || {}).then(function () {
                    return writeResult;
                });
            });
        });
    }

    var contentStoreApi = {
        normalizeHash: normalizeContentHash,
        get: getContentRecord,
        put: putContentRecord,
        writeReference: writeContentReference,
        getDownload: getContentDownload,
        putDownload: putContentDownload,
        putChunk: putContentChunk,
        getChunks: getContentChunks,
        clearDownload: clearContentDownload,
        pruneIncompleteDownloads: pruneIncompleteContentDownloads,
        getStats: getContentStoreStats,
        _openDB: openContentDB
    };

    _rawApi = {
        read: read,
        readBlob: readBlob,
        write: write,
        writeContentReference: writeContentReference,
        deleteFile: deleteFile,
        list: list,
        mkdir: mkdir,
        getMetadata: getMetadata,
        updateMetadata: updateMetadata,
        move: providerMove,
        deletePermanently: deletePermanently,
        modeToPerms: modeToPerms,
        checkPermission: checkPermission,
        getCurrentUser: getCurrentUser,
        isRoot: isRoot,
        isProviderPath: isProviderPath,
        _openDB: openDB,
        contentStore: contentStoreApi
    };

    window.virtualFS = {
        read: providerRead,
        readBlob: providerReadBlob,
        write: providerWrite,
        writeContentReference: writeContentReference,
        deleteFile: providerDeleteFile,
        list: providerList,
        mkdir: providerMkdir,
        quota: quota,
        getUsageForApp: getUsageForApp,
        chmod: chmod,
        chown: chown,
        chgrp: chgrp,
        modeToPerms: modeToPerms,
        isProviderPath: isProviderPath,
        _openDB: openDB,
        contentStore: contentStoreApi,
        // v3: vault operations
        getVault: getVault,
        putVault: putVault,
        deleteVaultRecord: deleteVaultRecord,
        listVaults: listVaults,
        // v4: wrapped key operations (id-based)
        getWrappedKey: getWrappedKey,
        getWrappedKeyByStorage: getWrappedKeyByStorage,
        putWrappedKey: putWrappedKey,
        deleteWrappedKey: deleteWrappedKey,
        getWrappedKeysForVault: getWrappedKeysForVault,
        deleteWrappedKeysByVault: deleteWrappedKeysByVault,
        getAllBlobsForPrefix: getAllBlobsForPrefix,
        getAllMetadataForPrefix: getAllMetadataForPrefix,
        // metadata operations
        getMetadata: providerGetMetadata,
        getDirectUrl: getDirectUrl,
        updateMetadata: providerUpdateMetadata,
        move: providerMove,
        writeVaultAtomic: writeVaultAtomic,
        // v5: trash operations
        softDelete: softDeleteFile,
        restoreFromTrash: restoreFromTrash,
        listTrash: listTrash,
        emptyTrash: emptyTrash,
        getTrashStats: getTrashStats,
        autoPurgeTrash: autoPurgeTrash,
        deletePermanently: deletePermanently,
        TRASH_DIR: TRASH_DIR,
        // v5: versioning operations
        saveVersion: saveVersion,
        getVersions: getVersions,
        restoreVersion: restoreVersion,
        deleteVersion: deleteVersion,
        deleteAllVersions: deleteAllVersions,
        getMaxVersions: getMaxVersions,
        setMaxVersions: setMaxVersions,
        // v5: sync queue operations
        enqueueSyncOp: enqueueSyncOp,
        getSyncQueue: getSyncQueue,
        updateSyncQueueEntry: updateSyncQueueEntry,
        clearSyncQueue: clearSyncQueue,
        getSyncQueueStats: getSyncQueueStats,
        enqueueMirrorSyncDir: enqueueMirrorSyncDir,
        getMirrorSyncQueue: getMirrorSyncQueue,
        updateMirrorSyncQueueEntry: updateMirrorSyncQueueEntry,
        clearMirrorSyncQueue: clearMirrorSyncQueue,
        getMirrorSyncQueueStats: getMirrorSyncQueueStats,
        // v5: permission helpers
        checkPermission: checkPermission,
        getCurrentUser: getCurrentUser,
        isRoot: isRoot,
        registerProvider: registerProvider,
        unregisterProvider: unregisterProvider,
        isProviderPath: isProviderPath,
        raw: _rawApi
    };
})();
