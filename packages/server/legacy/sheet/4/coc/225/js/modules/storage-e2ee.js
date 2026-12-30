(function () {
    'use strict';

    var rawVFS = window.virtualFS;
    var STORAGE_KDF_ID = '_storage_global_kdf';
    var STORAGE_ROOT_RECORD_PREFIX = 'storage-root:';
    var STORAGE_USER_MASTER_PREFIX = 'storage-user:';
    var STORAGE_SCHEMA_VERSION = 1;
    var USER_MASTER_REMOTE_FILE = 'appdata/coc/e2ee/_user_master.json';
    var USER_ROOTS_REMOTE_DIR = 'appdata/coc/e2ee/roots';
    var SHARED_ROOTS_REMOTE_DIR = '~_shared/appdata/coc/e2ee/roots';
    var SHARED_ROOT_ACCESS_FILE = '_shared_root.json';
    var PROTECTED_ROOT_DIRS = ['.config', 'Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Videos'];
    var LEGACY_HOME_EXPORT_DIRS = ['public_html'];
    var LEGACY_SHARED_EXPORT_ROOTS = ['system/app-store'];
    var BINARY_FIELDS = ['encryptedName', 'encryptedParent', 'wrappedDEK'];
    var UINT8_FIELDS = ['nameIV', 'parentIV', 'dekIV', 'contentIV'];
    var MIN_COMPRESS_SIZE = 1024;
    var SKIP_COMPRESS_MIMES = [
        'image/', 'audio/', 'video/',
        'application/zip', 'application/gzip', 'application/x-rar',
        'application/x-7z', 'application/wasm',
        'application/octet-stream'
    ];

    var _rootCache = {};
    var _rootCacheById = {};
    var _masterCache = {};
    var _manifestCache = {};
    var _manifestLoadPromises = {};
    var _rootHydrateCache = {};
    var _hydratePromises = {};
    var _syncChains = {};
    var _remoteMissingCache = {};
    var _remoteDirReadyUntil = {};
    var _remoteDirEnsurePromises = {};
    var MANIFEST_CACHE_TTL_MS = 60000;
    var ROOT_HYDRATE_TTL_MS = 60000;
    var REMOTE_MISSING_CACHE_TTL_MS = 45000;
    var REMOTE_DIR_READY_TTL_MS = 15 * 60 * 1000;
    var REMOTE_DIR_READY_CACHE_MAX = 512;

    function normalizePath(p) {
        if (!p || typeof p !== 'string') return '';
        var n = p.replace(/\\/g, '/').replace(/\/+/g, '/');
        if (n.charAt(0) === '/') n = n.substring(1);
        if (n.length > 1 && n.charAt(n.length - 1) === '/') n = n.substring(0, n.length - 1);
        return n;
    }

    function nowTs() {
        return Date.now();
    }

    function isRemoteAvailable() {
        if (!window.serverFiles) return false;
        if (typeof window.serverFiles.downloadFile !== 'function' ||
            typeof window.serverFiles.uploadFile !== 'function' ||
            typeof window.serverFiles.mkdir !== 'function') {
            return false;
        }
        try {
            if (window.loginManager && typeof window.loginManager.isLoggedIn === 'function' && !window.loginManager.isLoggedIn()) return false;
            if (window.loginManager && typeof window.loginManager.isOffline === 'function' && window.loginManager.isOffline()) return false;
        } catch (e) {
            return false;
        }
        return true;
    }

    function arrayBufferToBase64(ab) {
        var bytes = ab instanceof Uint8Array ? ab : new Uint8Array(ab);
        var binary = '';
        for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        return btoa(binary);
    }

    function base64ToArrayBuffer(b64) {
        var binary = atob(String(b64 || ''));
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes.buffer;
    }

    function base64ToUint8Array(b64) {
        return new Uint8Array(base64ToArrayBuffer(b64));
    }

    function uint8ToHex(bytes) {
        var input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
        var out = '';
        for (var i = 0; i < input.length; i++) {
            var hex = input[i].toString(16);
            out += hex.length === 1 ? ('0' + hex) : hex;
        }
        return out;
    }

    function toUint8Array(data) {
        if (data instanceof Uint8Array) return Promise.resolve(data);
        if (data instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(data));
        if (data instanceof Blob) {
            return data.arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
        }
        if (typeof data === 'string') return Promise.resolve(new TextEncoder().encode(data));
        return Promise.resolve(new TextEncoder().encode(String(data == null ? '' : data)));
    }

    function isTextMime(mimeType) {
        if (!mimeType) return false;
        var lower = String(mimeType || '').toLowerCase();
        return lower.indexOf('text/') === 0 ||
            lower === 'application/json' ||
            lower === 'application/javascript' ||
            lower === 'application/xml' ||
            lower.indexOf('+json') !== -1 ||
            lower.indexOf('+xml') !== -1;
    }

    function toOriginalType(data, mimeType) {
        if (!(data instanceof Uint8Array)) return data;
        if (isTextMime(mimeType)) return new TextDecoder().decode(data);
        return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    }

    function shouldCompress(mimeType, dataSize) {
        if (dataSize < MIN_COMPRESS_SIZE) return false;
        if (!mimeType) return true;
        var lower = String(mimeType || '').toLowerCase();
        for (var i = 0; i < SKIP_COMPRESS_MIMES.length; i++) {
            if (lower.indexOf(SKIP_COMPRESS_MIMES[i]) === 0) return false;
        }
        return true;
    }

    function tryCompress(uint8Data) {
        if (!window.brotliTar || typeof window.brotliTar.compress !== 'function') return Promise.resolve(null);
        try {
            return window.brotliTar.compress(uint8Data).then(function (compressed) {
                if (compressed && compressed.length < uint8Data.length) return compressed;
                return null;
            }).catch(function () { return null; });
        } catch (e) {
            return Promise.resolve(null);
        }
    }

    function decompress(uint8Data) {
        if (!window.brotliTar || typeof window.brotliTar.decompress !== 'function') {
            return Promise.reject(new Error('Brotli decompressor not available'));
        }
        return window.brotliTar.decompress(uint8Data);
    }

    function serializeKeyRecord(record) {
        var out = {};
        var keys = Object.keys(record || {});
        for (var i = 0; i < keys.length; i++) {
            var key = keys[i];
            var value = record[key];
            if (BINARY_FIELDS.indexOf(key) !== -1 && value) out[key] = arrayBufferToBase64(value);
            else if (UINT8_FIELDS.indexOf(key) !== -1 && value) out[key] = arrayBufferToBase64(value);
            else out[key] = value;
        }
        return out;
    }

    function deserializeKeyRecord(obj) {
        var out = {};
        var keys = Object.keys(obj || {});
        for (var i = 0; i < keys.length; i++) {
            var key = keys[i];
            var value = obj[key];
            if (BINARY_FIELDS.indexOf(key) !== -1 && value) out[key] = base64ToArrayBuffer(value);
            else if (UINT8_FIELDS.indexOf(key) !== -1 && value) out[key] = base64ToUint8Array(value);
            else out[key] = value;
        }
        return out;
    }

    function sanitizeUsername(username) {
        return String(username || '').trim().toLowerCase().replace(/[\\\/]+/g, '');
    }

    function getCurrentUsername() {
        var username = '';
        try {
            if (window.loginManager && typeof window.loginManager.getUsername === 'function') {
                username = String(window.loginManager.getUsername() || '').trim();
            }
        } catch (e) { }
        if (!username) {
            try {
                if (window.userManager && typeof window.userManager.getCurrentUser === 'function') {
                    username = String(window.userManager.getCurrentUser() || '').trim();
                }
            } catch (e2) { }
        }
        return sanitizeUsername(username);
    }

    function getHomeDirSpec(path, allowedDirs) {
        var match = normalizePath(path).match(/^home\/([^/]+)\/([^/]+)(?:\/(.*))?$/i);
        if (!match) return null;
        var owner = sanitizeUsername(match[1]);
        var dirName = String(match[2] || '').trim();
        if (!Array.isArray(allowedDirs) || allowedDirs.indexOf(dirName) === -1) return null;
        return {
            scope: 'user',
            rootKind: 'home',
            owner: owner,
            logicalRoot: 'home/' + owner + '/' + dirName,
            relativePath: normalizePath(match[3] || ''),
            legacyRemoteBase: dirName
        };
    }

    function getHomeProtectedDirSpec(path) {
        return getHomeDirSpec(path, PROTECTED_ROOT_DIRS);
    }

    function getLegacyUnprotectedHomeSpec(path) {
        return getHomeDirSpec(path, LEGACY_HOME_EXPORT_DIRS);
    }

    function getLegacyUnprotectedSharedSpec(path) {
        var normalized = normalizePath(path);
        if (LEGACY_SHARED_EXPORT_ROOTS.indexOf(normalized) !== -1 || normalized.indexOf('system/app-store/') === 0) {
            return {
                scope: 'shared',
                rootKind: 'app-store',
                owner: '_shared',
                logicalRoot: 'system/app-store',
                relativePath: normalizePath(normalized.substring('system/app-store'.length)),
                legacyRemoteBase: '~_shared/appdata/coc/app-store'
            };
        }
        return null;
    }

    function getSharedProtectedRootSpec(path) {
        var normalized = normalizePath(path);
        if (!normalized) return null;
        var match = normalized.match(/^system\/etc(?:\/(.*))?$/i);
        if (match) {
            return {
                scope: 'shared',
                rootKind: 'system-etc',
                owner: '_shared',
                logicalRoot: 'system/etc',
                relativePath: normalizePath(match[1] || ''),
                legacyRemoteBase: '~_shared/appdata/coc/etc'
            };
        }
        return null;
    }

    function canManageSharedRoot() {
        try {
            if (window.userManager) {
                if (typeof window.userManager.isEffectiveAdmin === 'function') return !!window.userManager.isEffectiveAdmin();
                if (typeof window.userManager.isAdmin === 'function') return !!window.userManager.isAdmin();
            }
        } catch (e) { }
        return false;
    }

    function getSharedRootAuthSubjects() {
        if (!window.userManager || typeof window.userManager.getStorageAuthSubjects !== 'function') return [];
        try {
            var subjects = window.userManager.getStorageAuthSubjects();
            return Array.isArray(subjects) ? subjects : [];
        } catch (e) {
            return [];
        }
    }

    function getProtectedRootSpec(path) {
        var normalized = normalizePath(path);
        if (!normalized) return null;
        var match = normalized.match(/^system\/settings\/users\/([^/]+)(?:\/(.*))?$/i);
        if (match) {
            return {
                scope: 'user',
                rootKind: 'settings',
                owner: sanitizeUsername(match[1]),
                logicalRoot: 'system/settings/users/' + sanitizeUsername(match[1]),
                relativePath: normalizePath(match[2] || ''),
                legacyRemoteBase: 'appdata/coc/settings'
            };
        }
        match = normalized.match(/^system\/rooms\/users\/([^/]+)(?:\/(.*))?$/i);
        if (match) {
            return {
                scope: 'user',
                rootKind: 'rooms',
                owner: sanitizeUsername(match[1]),
                logicalRoot: 'system/rooms/users/' + sanitizeUsername(match[1]),
                relativePath: normalizePath(match[2] || ''),
                legacyRemoteBase: 'appdata/coc/rooms'
            };
        }
        match = normalized.match(/^system\/backups\/users\/([^/]+)(?:\/(.*))?$/i);
        if (match) {
            return {
                scope: 'user',
                rootKind: 'backups',
                owner: sanitizeUsername(match[1]),
                logicalRoot: 'system/backups/users/' + sanitizeUsername(match[1]),
                relativePath: normalizePath(match[2] || ''),
                legacyRemoteBase: 'appdata/coc/backups/users/' + sanitizeUsername(match[1])
            };
        }
        var sharedSpec = getSharedProtectedRootSpec(normalized);
        if (sharedSpec) return sharedSpec;
        return getHomeProtectedDirSpec(normalized);
    }

    function isProtectedPath(path) {
        return !!getProtectedRootSpec(path);
    }

    function getParentRelativePath(relPath) {
        var normalized = normalizePath(relPath);
        if (!normalized) return '';
        var slash = normalized.lastIndexOf('/');
        return slash >= 0 ? normalized.substring(0, slash) : '';
    }

    function getLeafName(path) {
        var normalized = normalizePath(path);
        if (!normalized) return '';
        var slash = normalized.lastIndexOf('/');
        return slash >= 0 ? normalized.substring(slash + 1) : normalized;
    }

    function buildLocalStoragePath(rootId, opaqueId) {
        return '_e2ee/' + rootId + '/' + opaqueId;
    }

    function rootManifestPath(root) {
        return root.remoteBasePath + '/_manifest.json';
    }

    function rootFilesDir(root) {
        return root.remoteBasePath + '/files';
    }

    function rootRemoteBlobPath(root, keyId) {
        return rootFilesDir(root) + '/' + keyId + '.enc';
    }

    function markServerDirReady(dirPath) {
        var now = nowTs();
        _remoteDirReadyUntil[dirPath] = now + REMOTE_DIR_READY_TTL_MS;
        var keys = Object.keys(_remoteDirReadyUntil);
        if (keys.length <= REMOTE_DIR_READY_CACHE_MAX) return;
        keys.sort(function (left, right) {
            return Number(_remoteDirReadyUntil[left] || 0) - Number(_remoteDirReadyUntil[right] || 0);
        });
        for (var i = 0; i < keys.length - REMOTE_DIR_READY_CACHE_MAX; i++) {
            delete _remoteDirReadyUntil[keys[i]];
        }
    }

    function ensureOneServerDir(dirPath) {
        if (Number(_remoteDirReadyUntil[dirPath] || 0) > nowTs()) return Promise.resolve(true);
        if (_remoteDirEnsurePromises[dirPath]) return _remoteDirEnsurePromises[dirPath];

        var request = window.serverFiles.mkdir(dirPath, {
            filePriority: 'background',
            fileOrigin: 'storage-e2ee:mkdir',
            fileDeadlineMs: 120000
        }).then(function () {
            markServerDirReady(dirPath);
            return true;
        }).catch(function (err) {
            var message = String(err && err.message || err || '').trim();
            if (message !== 'ALREADY_EXISTS') throw err;
            markServerDirReady(dirPath);
            return true;
        });

        _remoteDirEnsurePromises[dirPath] = request.then(function (result) {
            delete _remoteDirEnsurePromises[dirPath];
            return result;
        }, function (error) {
            delete _remoteDirEnsurePromises[dirPath];
            throw error;
        });
        return _remoteDirEnsurePromises[dirPath];
    }

    function ensureServerDirPath(dirPath) {
        if (!isRemoteAvailable()) return Promise.resolve(false);
        var normalized = normalizePath(dirPath);
        if (!normalized) return Promise.resolve(true);
        var parts = normalized.split('/').filter(Boolean);
        var current = '';
        var chain = Promise.resolve();
        for (var i = 0; i < parts.length; i++) {
            (function (part) {
                chain = chain.then(function () {
                    current = current ? (current + '/' + part) : part;
                    return ensureOneServerDir(current);
                });
            })(parts[i]);
        }
        return chain.then(function () { return true; });
    }

    function downloadJson(path) {
        if (!isRemoteAvailable()) return Promise.resolve(null);
        var normalized = normalizePath(path);
        if (_remoteMissingCache[normalized] && _remoteMissingCache[normalized] > nowTs()) {
            return Promise.resolve(null);
        }
        delete _remoteMissingCache[normalized];
        return window.serverFiles.downloadFile(normalized, {
            responseType: 'blob',
            filePriority: 'background',
            fileOrigin: 'storage-e2ee:json-read',
            fileDeadlineMs: 120000
        }).then(function (result) {
            var blob = result && result.blob instanceof Blob
                ? result.blob
                : new Blob([result && result.content ? result.content : ''], { type: 'application/json' });
            return blob.text();
        }).then(function (text) {
            if (!text) return null;
            return JSON.parse(text);
        }).catch(function (err) {
            var message = String(err && err.message || err || '').trim();
            if (message === 'FILE_NOT_FOUND' || message === 'DIR_NOT_FOUND') {
                _remoteMissingCache[normalized] = nowTs() + REMOTE_MISSING_CACHE_TTL_MS;
                return null;
            }
            if (message === 'NOT_LOGGED_IN') return null;
            throw err;
        });
    }

    function uploadJson(path, payload) {
        if (!isRemoteAvailable()) return Promise.resolve(false);
        var normalized = normalizePath(path);
        var slash = normalized.lastIndexOf('/');
        var dir = slash >= 0 ? normalized.substring(0, slash) : '';
        var name = slash >= 0 ? normalized.substring(slash + 1) : normalized;
        if (!name) return Promise.resolve(false);
        return ensureServerDirPath(dir).then(function () {
            return window.serverFiles.uploadFile(name, new Blob([JSON.stringify(payload, null, 2)], {
                type: 'application/json'
            }), dir, {
                filePriority: 'background',
                fileOrigin: 'storage-e2ee:json-write',
                fileDeadlineMs: 120000
            });
        }).then(function () {
            delete _remoteMissingCache[normalized];
            return true;
        });
    }

    function downloadRemoteBlob(path) {
        if (!isRemoteAvailable()) return Promise.resolve(null);
        var normalized = normalizePath(path);
        if (_remoteMissingCache[normalized] && _remoteMissingCache[normalized] > nowTs()) {
            return Promise.resolve(null);
        }
        delete _remoteMissingCache[normalized];
        return window.serverFiles.downloadFile(normalized, {
            responseType: 'blob',
            filePriority: 'background',
            fileOrigin: 'storage-e2ee:blob-read',
            fileDeadlineMs: 120000
        }).then(function (result) {
            if (result && result.blob instanceof Blob) return result.blob;
            return new Blob([result && result.content ? result.content : ''], {
                type: 'application/octet-stream'
            });
        }).catch(function (err) {
            var message = String(err && err.message || err || '').trim();
            if (message === 'FILE_NOT_FOUND' || message === 'DIR_NOT_FOUND') {
                _remoteMissingCache[normalized] = nowTs() + REMOTE_MISSING_CACHE_TTL_MS;
                return null;
            }
            if (message === 'NOT_LOGGED_IN') return null;
            throw err;
        });
    }

    function uploadRemoteBlob(path, blobOrBytes) {
        if (!isRemoteAvailable()) return Promise.resolve(false);
        var normalized = normalizePath(path);
        var slash = normalized.lastIndexOf('/');
        var dir = slash >= 0 ? normalized.substring(0, slash) : '';
        var name = slash >= 0 ? normalized.substring(slash + 1) : normalized;
        if (!name) return Promise.resolve(false);
        var payload = blobOrBytes instanceof Blob
            ? blobOrBytes
            : new Blob([blobOrBytes instanceof Uint8Array ? blobOrBytes : new Uint8Array(blobOrBytes)], { type: 'application/octet-stream' });
        return ensureServerDirPath(dir).then(function () {
            return window.serverFiles.uploadFile(name, payload, dir, {
                allowHttpFallback: true,
                filePriority: 'background',
                fileOrigin: 'storage-e2ee:blob-write',
                fileDeadlineMs: 120000
            });
        }).then(function () {
            delete _remoteMissingCache[normalized];
            return true;
        });
    }

    function deleteRemotePath(path) {
        if (!isRemoteAvailable() || !window.serverFiles || typeof window.serverFiles.deleteFile !== 'function') {
            return Promise.resolve(false);
        }
        var normalized = normalizePath(path);
        return window.serverFiles.deleteFile(normalized, {
            filePriority: 'background',
            fileOrigin: 'storage-e2ee:delete',
            fileDeadlineMs: 120000
        }).then(function () {
            delete _remoteMissingCache[normalized];
            return true;
        }).catch(function (err) {
            var message = String(err && err.message || err || '').trim();
            if (message === 'FILE_NOT_FOUND' || message === 'DIR_NOT_FOUND') return false;
            throw err;
        });
    }

    function joinRemotePath(basePath, relPath) {
        var base = normalizePath(basePath);
        var rel = normalizePath(relPath);
        if (!base) return rel;
        if (!rel) return base;
        return base + '/' + rel;
    }

    function remoteFileName(path) {
        var normalized = normalizePath(path);
        if (!normalized) return '';
        var slash = normalized.lastIndexOf('/');
        return slash >= 0 ? normalized.substring(slash + 1) : normalized;
    }

    function inferMimeFromPath(path) {
        var lower = String(path || '').toLowerCase();
        if (/\.json$/i.test(lower)) return 'application/json';
        if (/\.txt$/i.test(lower)) return 'text/plain';
        if (/\.html?$/i.test(lower)) return 'text/html';
        if (/\.css$/i.test(lower)) return 'text/css';
        if (/\.js$/i.test(lower)) return 'application/javascript';
        if (/\.svg$/i.test(lower)) return 'image/svg+xml';
        if (/\.png$/i.test(lower)) return 'image/png';
        if (/\.jpe?g$/i.test(lower)) return 'image/jpeg';
        if (/\.gif$/i.test(lower)) return 'image/gif';
        if (/\.webp$/i.test(lower)) return 'image/webp';
        if (/\.mp3$/i.test(lower)) return 'audio/mpeg';
        if (/\.wav$/i.test(lower)) return 'audio/wav';
        if (/\.ogg$/i.test(lower)) return 'audio/ogg';
        if (/\.flac$/i.test(lower)) return 'audio/flac';
        if (/\.m4a$/i.test(lower)) return 'audio/mp4';
        if (/\.mp4$/i.test(lower)) return 'video/mp4';
        if (/\.webm$/i.test(lower)) return 'video/webm';
        if (/\.pdf$/i.test(lower)) return 'application/pdf';
        return 'application/octet-stream';
    }

    function listRemoteTree(basePath, relPath, output) {
        var out = Array.isArray(output) ? output : [];
        if (!isRemoteAvailable() || !window.serverFiles || typeof window.serverFiles.listDir !== 'function') {
            return Promise.resolve(out);
        }
        var normalizedRel = normalizePath(relPath);
        var remotePath = joinRemotePath(basePath, normalizedRel);
        return window.serverFiles.listDir(remotePath, false, {
            filePriority: 'background',
            fileOrigin: 'storage-e2ee:list-tree',
            fileDeadlineMs: 120000
        }).then(function (entries) {
            entries = Array.isArray(entries) ? entries : [];
            var chain = Promise.resolve();
            for (var i = 0; i < entries.length; i++) {
                (function (entry) {
                    chain = chain.then(function () {
                        var rawName = String(entry && entry.name || '');
                        var isDir = /\/$/.test(rawName);
                        var cleanName = rawName.replace(/\/$/g, '');
                        if (!cleanName) return false;
                        var childRel = joinRemotePath(normalizedRel, cleanName);
                        out.push({
                            relPath: childRel,
                            isDir: isDir,
                            size: Number(entry && entry.size || 0) || 0,
                            mtime: String(entry && entry.mtime || '').trim()
                        });
                        if (!isDir) return false;
                        return listRemoteTree(basePath, childRel, out);
                    });
                })(entries[i]);
            }
            return chain.then(function () { return out; });
        }).catch(function (err) {
            var message = String(err && err.message || err || '').trim();
            if (message === 'DIR_NOT_FOUND' || message === 'FILE_NOT_FOUND') return out;
            throw err;
        });
    }

    function deleteRemotePathRecursive(path) {
        var normalized = normalizePath(path);
        if (!normalized || !window.serverFiles) return Promise.resolve(false);
        if (typeof window.serverFiles.listDir !== 'function') {
            return deleteRemotePath(normalized);
        }
        return window.serverFiles.listDir(normalized, true, {
            filePriority: 'background',
            fileOrigin: 'storage-e2ee:delete-tree-list',
            fileDeadlineMs: 120000
        }).then(function (entries) {
            entries = Array.isArray(entries) ? entries : [];
            var chain = Promise.resolve();
            for (var i = 0; i < entries.length; i++) {
                (function (entry) {
                    chain = chain.then(function () {
                        var cleanName = String(entry && entry.name || '').replace(/\/$/g, '');
                        if (!cleanName) return false;
                        return deleteRemotePathRecursive(joinRemotePath(normalized, cleanName));
                    });
                })(entries[i]);
            }
            return chain.then(function () {
                if (typeof window.serverFiles.removeDir === 'function') {
                    return window.serverFiles.removeDir(normalized, {
                        filePriority: 'background',
                        fileOrigin: 'storage-e2ee:delete-tree-dir',
                        fileDeadlineMs: 120000
                    }).then(function () { return true; }).catch(function (err) {
                        var message = String(err && err.message || err || '').trim();
                        if (message === 'DIR_NOT_FOUND') return false;
                        throw err;
                    });
                }
                return false;
            });
        }).catch(function (err) {
            var message = String(err && err.message || err || '').trim();
            if (message === 'DIR_NOT_FOUND' || message === 'FILE_NOT_FOUND' || message === 'Not a directory') {
                return deleteRemotePath(normalized);
            }
            throw err;
        });
    }

    function pathUnderRoot(root, path) {
        var normalizedRoot = normalizePath(root && root.logicalRoot || '');
        var normalizedPath = normalizePath(path);
        if (!normalizedRoot || !normalizedPath) return '';
        if (normalizedPath === normalizedRoot) return '';
        if (normalizedPath.indexOf(normalizedRoot + '/') !== 0) return '';
        return normalizePath(normalizedPath.substring(normalizedRoot.length + 1));
    }

    function getStorageSecretInfo(options) {
        if (window.loginManager && typeof window.loginManager.getStorageSecretInfo === 'function') {
            return Promise.resolve(window.loginManager.getStorageSecretInfo(options || {}));
        }
        return Promise.resolve(null);
    }

    function isStorageReauthError(error) {
        var message = String(error && error.message || error || '').trim();
        return message === 'Storage re-auth required';
    }

    function getStorageGlobalKdf() {
        return rawVFS.getVault(STORAGE_KDF_ID).then(function (record) {
            if (record) return record;
            var created = {
                id: STORAGE_KDF_ID,
                kind: 'storage-kdf',
                salt: window.vaultCrypto.generateSalt(),
                params: { timeCost: 3, memoryCost: 65536, parallelism: 1 },
                created: nowTs(),
                modified: nowTs()
            };
            return rawVFS.putVault(created).then(function () { return created; });
        });
    }

    function computeHashedId(prefix, value) {
        return window.vaultCrypto.sha256(prefix + ':' + String(value || '').toLowerCase()).then(function (hex) {
            return prefix + '-' + hex.substring(0, 24);
        });
    }

    function loadRemoteUserMasterRecord() {
        return downloadJson(USER_MASTER_REMOTE_FILE).then(function (record) {
            if (!record || typeof record !== 'object') return null;
            if (record.salt) record.salt = base64ToUint8Array(record.salt);
            if (record.wrapIV) record.wrapIV = base64ToUint8Array(record.wrapIV);
            if (record.wrappedMasterKey) record.wrappedMasterKey = base64ToArrayBuffer(record.wrappedMasterKey);
            return record;
        });
    }

    function saveRemoteUserMasterRecord(record) {
        var serializable = {
            schemaVersion: STORAGE_SCHEMA_VERSION,
            kind: 'storage-user-master',
            wrappedMasterKey: arrayBufferToBase64(record.wrappedMasterKey),
            wrapIV: arrayBufferToBase64(record.wrapIV),
            salt: arrayBufferToBase64(record.salt),
            params: record.params || null,
            created: record.created || nowTs(),
            modified: record.modified || nowTs()
        };
        return uploadJson(USER_MASTER_REMOTE_FILE, serializable);
    }

    function sharedRootAccessPath(root) {
        return root.remoteBasePath + '/' + SHARED_ROOT_ACCESS_FILE;
    }

    function serializeSharedAccessRecord(record) {
        var out = {
            schemaVersion: STORAGE_SCHEMA_VERSION,
            kind: 'shared-root-access',
            rootId: String(record && record.rootId || ''),
            rootKind: String(record && record.rootKind || ''),
            updated: Number(record && record.updated || nowTs()) || nowTs(),
            wrappers: {}
        };
        var wrappers = record && record.wrappers && typeof record.wrappers === 'object' ? record.wrappers : {};
        var usernames = Object.keys(wrappers);
        for (var i = 0; i < usernames.length; i++) {
            var username = usernames[i];
            var entry = wrappers[username] || {};
            out.wrappers[username] = {
                username: username,
                passwordless: !!entry.passwordless,
                passwordSalt: String(entry.passwordSalt || ''),
                passwordKdfParams: entry.passwordKdfParams || null,
                wrapperSalt: entry.wrapperSalt ? arrayBufferToBase64(entry.wrapperSalt) : '',
                wrapperParams: entry.wrapperParams || null,
                wrapIV: entry.wrapIV ? arrayBufferToBase64(entry.wrapIV) : '',
                wrappedMasterKey: entry.wrappedMasterKey ? arrayBufferToBase64(entry.wrappedMasterKey) : '',
                modified: Number(entry.modified || nowTs()) || nowTs()
            };
        }
        return out;
    }

    function deserializeSharedAccessRecord(record) {
        if (!record || typeof record !== 'object') return null;
        var wrappers = {};
        var rawWrappers = record.wrappers && typeof record.wrappers === 'object' ? record.wrappers : {};
        var usernames = Object.keys(rawWrappers);
        for (var i = 0; i < usernames.length; i++) {
            var username = usernames[i];
            var entry = rawWrappers[username] || {};
            wrappers[username] = {
                username: username,
                passwordless: !!entry.passwordless,
                passwordSalt: String(entry.passwordSalt || ''),
                passwordKdfParams: entry.passwordKdfParams || null,
                wrapperSalt: entry.wrapperSalt ? base64ToUint8Array(entry.wrapperSalt) : null,
                wrapperParams: entry.wrapperParams || null,
                wrapIV: entry.wrapIV ? base64ToUint8Array(entry.wrapIV) : null,
                wrappedMasterKey: entry.wrappedMasterKey ? base64ToArrayBuffer(entry.wrappedMasterKey) : null,
                modified: Number(entry.modified || 0) || 0
            };
        }
        return {
            schemaVersion: Number(record.schemaVersion || STORAGE_SCHEMA_VERSION) || STORAGE_SCHEMA_VERSION,
            kind: String(record.kind || 'shared-root-access'),
            rootId: String(record.rootId || ''),
            rootKind: String(record.rootKind || ''),
            updated: Number(record.updated || 0) || 0,
            wrappers: wrappers
        };
    }

    function loadRemoteSharedAccessRecord(root) {
        return downloadJson(sharedRootAccessPath(root)).then(function (record) {
            return deserializeSharedAccessRecord(record);
        });
    }

    function saveRemoteSharedAccessRecord(root, record) {
        return uploadJson(sharedRootAccessPath(root), serializeSharedAccessRecord(record));
    }

    function deriveSharedWrapperSecretFromSubject(subject) {
        if (!subject || !subject.passwordHash) return Promise.resolve('');
        return Promise.resolve(String(subject.passwordHash || ''));
    }

    function deriveSharedWrapperSecretForCurrentUser(wrapper, secretInfo) {
        if (wrapper && wrapper.passwordless) return Promise.resolve('');
        if (!wrapper || !wrapper.passwordSalt || !secretInfo || typeof secretInfo.secret !== 'string') {
            return Promise.reject(new Error('Storage re-auth required'));
        }
        var salt = base64ToUint8Array(wrapper.passwordSalt);
        return window.argon2Hash(secretInfo.secret, salt, wrapper.passwordKdfParams || null).then(function (rawBytes) {
            return uint8ToHex(rawBytes);
        });
    }

    function buildSharedAccessRecord(root, masterKeyBytes) {
        var subjects = getSharedRootAuthSubjects().filter(function (subject) {
            return !!sanitizeUsername(subject && subject.username);
        });
        if (!subjects.length) {
            return Promise.reject(new Error('No shared-root auth subjects available'));
        }
        return getStorageGlobalKdf().then(function (globalKdf) {
            var wrappers = {};
            var chain = Promise.resolve();
            for (var i = 0; i < subjects.length; i++) {
                (function (subject) {
                    chain = chain.then(function () {
                        var username = sanitizeUsername(subject.username);
                        var wrapperSalt = window.vaultCrypto.generateSalt();
                        return deriveSharedWrapperSecretFromSubject(subject).then(function (secretMaterial) {
                            return window.vaultCrypto.deriveKEK(secretMaterial, wrapperSalt, globalKdf.params).then(function (kek) {
                                return window.vaultCrypto.wrapKey(masterKeyBytes, kek);
                            }).then(function (wrapped) {
                                wrappers[username] = {
                                    username: username,
                                    passwordless: !subject.passwordHash,
                                    passwordSalt: String(subject.salt || ''),
                                    passwordKdfParams: subject.kdfParams || null,
                                    wrapperSalt: wrapperSalt,
                                    wrapperParams: globalKdf.params || null,
                                    wrapIV: wrapped.iv,
                                    wrappedMasterKey: wrapped.wrapped,
                                    modified: nowTs()
                                };
                            });
                        });
                    });
                })(subjects[i]);
            }
            return chain.then(function () {
                return {
                    schemaVersion: STORAGE_SCHEMA_VERSION,
                    kind: 'shared-root-access',
                    rootId: root.rootId,
                    rootKind: root.rootKind,
                    updated: nowTs(),
                    wrappers: wrappers
                };
            });
        });
    }

    function getOrCreateSharedMasterKey(root, options) {
        if (!root || root.scope !== 'shared') return Promise.reject(new Error('Invalid shared root'));
        var cacheKey = 'shared:' + root.rootId;
        if (_masterCache[cacheKey]) return Promise.resolve({ id: cacheKey, keyBytes: _masterCache[cacheKey] });
        return loadRemoteSharedAccessRecord(root).then(function (accessRecord) {
            var username = getCurrentUsername();
            var wrapper = accessRecord && accessRecord.wrappers ? accessRecord.wrappers[username] : null;
            if (wrapper && wrapper.wrappedMasterKey && wrapper.wrapIV && wrapper.wrapperSalt) {
                return getStorageSecretInfo(options || {}).then(function (secretInfo) {
                    return deriveSharedWrapperSecretForCurrentUser(wrapper, secretInfo).then(function (secretMaterial) {
                        return window.vaultCrypto.deriveKEK(secretMaterial, wrapper.wrapperSalt, wrapper.wrapperParams || null);
                    }).then(function (kek) {
                        return window.vaultCrypto.unwrapKey(wrapper.wrappedMasterKey, kek, wrapper.wrapIV);
                    }).then(function (masterBytes) {
                        _masterCache[cacheKey] = masterBytes;
                        if (canManageSharedRoot()) {
                            buildSharedAccessRecord(root, masterBytes).then(function (nextAccess) {
                                return saveRemoteSharedAccessRecord(root, nextAccess);
                            }).catch(function () { return false; });
                        }
                        return { id: cacheKey, keyBytes: masterBytes };
                    });
                });
            }

            if (!canManageSharedRoot()) {
                return Promise.reject(new Error('Shared root access denied'));
            }

            var rawMaster = window.vaultCrypto.generateRawKey();
            return buildSharedAccessRecord(root, rawMaster).then(function (nextAccess) {
                return saveRemoteSharedAccessRecord(root, nextAccess).then(function () {
                    _masterCache[cacheKey] = rawMaster;
                    return { id: cacheKey, keyBytes: rawMaster };
                });
            });
        });
    }

    function getOrCreateUserMasterKey(owner, options) {
        var safeOwner = sanitizeUsername(owner || getCurrentUsername());
        if (!safeOwner) return Promise.reject(new Error('No active user for storage E2EE'));
        return computeHashedId('storage-user', safeOwner).then(function (masterKeyId) {
            if (_masterCache[masterKeyId]) return { id: masterKeyId, keyBytes: _masterCache[masterKeyId] };
            return Promise.all([
                rawVFS.getVault(STORAGE_USER_MASTER_PREFIX + masterKeyId),
                getStorageGlobalKdf(),
                getStorageSecretInfo(options || {})
            ]).then(function (results) {
                var record = results[0];
                var globalKdf = results[1];
                var secretInfo = results[2];
                if (!secretInfo || !secretInfo.secret) {
                    throw new Error('Storage re-auth required');
                }
                return window.vaultCrypto.deriveKEK(secretInfo.secret, globalKdf.salt, globalKdf.params).then(function (kek) {
                    function unwrapExisting(existing) {
                        return window.vaultCrypto.unwrapKey(existing.wrappedMasterKey, kek, existing.wrapIV).then(function (masterBytes) {
                            _masterCache[masterKeyId] = masterBytes;
                            return { id: masterKeyId, keyBytes: masterBytes };
                        });
                    }

                    if (record && record.wrappedMasterKey && record.wrapIV) {
                        return unwrapExisting(record);
                    }

                    return loadRemoteUserMasterRecord().then(function (remoteRecord) {
                        if (remoteRecord && remoteRecord.wrappedMasterKey && remoteRecord.wrapIV) {
                            var imported = {
                                id: STORAGE_USER_MASTER_PREFIX + masterKeyId,
                                kind: 'storage-user-master',
                                wrappedMasterKey: remoteRecord.wrappedMasterKey,
                                wrapIV: remoteRecord.wrapIV,
                                salt: globalKdf.salt,
                                params: globalKdf.params,
                                created: remoteRecord.created || nowTs(),
                                modified: remoteRecord.modified || nowTs()
                            };
                            return rawVFS.putVault(imported).then(function () {
                                return unwrapExisting(imported);
                            });
                        }

                        var rawMaster = window.vaultCrypto.generateRawKey();
                        return window.vaultCrypto.wrapKey(rawMaster, kek).then(function (wrapped) {
                            var created = {
                                id: STORAGE_USER_MASTER_PREFIX + masterKeyId,
                                kind: 'storage-user-master',
                                wrappedMasterKey: wrapped.wrapped,
                                wrapIV: wrapped.iv,
                                salt: globalKdf.salt,
                                params: globalKdf.params,
                                created: nowTs(),
                                modified: nowTs()
                            };
                            return rawVFS.putVault(created).then(function () {
                                return saveRemoteUserMasterRecord(created).catch(function () { return false; }).then(function () {
                                    _masterCache[masterKeyId] = rawMaster;
                                    return { id: masterKeyId, keyBytes: rawMaster };
                                });
                            });
                        });
                    });
                });
            });
        });
    }

    function getOrCreateRootRecord(path, options) {
        var spec = getProtectedRootSpec(path);
        if (!spec) return Promise.resolve(null);
        if (_rootCache[spec.logicalRoot]) {
            var cached = _rootCache[spec.logicalRoot];
            return Promise.resolve({
                logicalRoot: spec.logicalRoot,
                relativePath: spec.relativePath,
                scope: cached.scope,
                rootKind: cached.rootKind,
                owner: cached.owner,
                rootId: cached.rootId,
                recordId: cached.recordId,
                remoteBasePath: cached.remoteBasePath,
                masterKeyId: cached.masterKeyId,
                legacyRemoteBase: spec.legacyRemoteBase
            });
        }

        return window.vaultCrypto.sha256('storage-root:' + spec.logicalRoot).then(function (hash) {
            var rootId = hash.substring(0, 24);
            var recordId = STORAGE_ROOT_RECORD_PREFIX + rootId;
            var remoteBasePath = (spec.scope === 'shared' ? SHARED_ROOTS_REMOTE_DIR : USER_ROOTS_REMOTE_DIR) + '/' + rootId;
            return rawVFS.getVault(recordId).then(function (record) {
                if (!record) {
                    record = {
                        id: recordId,
                        kind: 'protected-root',
                        scope: spec.scope,
                        rootKind: spec.rootKind,
                        rootId: rootId,
                        remoteBasePath: remoteBasePath,
                        masterKeyId: spec.scope === 'shared' ? ('shared:' + rootId) : '',
                        created: nowTs(),
                        modified: nowTs()
                    };
                    return rawVFS.putVault(record).then(function () { return record; });
                }
                return record;
            }).then(function (record) {
                var cached = {
                    logicalRoot: spec.logicalRoot,
                    scope: spec.scope,
                    rootKind: spec.rootKind,
                    owner: spec.owner,
                    rootId: rootId,
                    recordId: record.id,
                    remoteBasePath: record.remoteBasePath || remoteBasePath,
                    masterKeyId: record.masterKeyId || (spec.scope === 'shared' ? ('shared:' + rootId) : '')
                };
                _rootCache[spec.logicalRoot] = cached;
                _rootCacheById[rootId] = cached;
                return {
                    logicalRoot: spec.logicalRoot,
                    relativePath: spec.relativePath,
                    scope: spec.scope,
                    rootKind: spec.rootKind,
                    owner: spec.owner,
                    rootId: rootId,
                    recordId: record.id,
                    remoteBasePath: cached.remoteBasePath,
                    masterKeyId: cached.masterKeyId,
                    legacyRemoteBase: spec.legacyRemoteBase
                };
            });
        });
    }

    function importAesKey(rawBytes) {
        var cryptoApi = (typeof window !== 'undefined' && window.crypto)
            || (typeof self !== 'undefined' && self.crypto)
            || (typeof globalThis !== 'undefined' && globalThis.crypto)
            || null;
        if (!cryptoApi || !cryptoApi.subtle || typeof cryptoApi.subtle.importKey !== 'function') {
            var builder = window.vaultCrypto && typeof window.vaultCrypto.buildCryptoErrorMessage === 'function'
                ? window.vaultCrypto.buildCryptoErrorMessage
                : function (prefix) { return String(prefix || 'SubtleCrypto unavailable'); };
            return Promise.reject(new Error(builder('SubtleCrypto unavailable')));
        }
        return cryptoApi.subtle.importKey('raw', rawBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    }

    function hasProtectedStorageCrypto() {
        var cryptoApi = (typeof window !== 'undefined' && window.crypto)
            || (typeof self !== 'undefined' && self.crypto)
            || (typeof globalThis !== 'undefined' && globalThis.crypto)
            || null;
        return !!(cryptoApi && cryptoApi.subtle && typeof cryptoApi.subtle.digest === 'function');
    }

    function readOpaqueLocalBlob(storagePath) {
        return rawVFS.raw.read(storagePath).then(function (result) {
            if (!result) return null;
            return result.data instanceof Uint8Array
                ? result.data.buffer.slice(result.data.byteOffset, result.data.byteOffset + result.data.byteLength)
                : result.data;
        }).catch(function () {
            return null;
        });
    }

    function writeOpaqueLocalBlob(storagePath, data, mimeType) {
        return rawVFS.raw.write(storagePath, data, 'system', mimeType || 'application/octet-stream', { encrypted: true });
    }

    function removeOpaqueLocalBlob(storagePath) {
        return rawVFS.deletePermanently(storagePath).catch(function () { return false; });
    }

    function buildManifestFromKeys(keys) {
        var manifest = {
            schemaVersion: STORAGE_SCHEMA_VERSION,
            updated: nowTs(),
            entries: {}
        };
        for (var i = 0; i < keys.length; i++) {
            manifest.entries[keys[i].id] = serializeKeyRecord(keys[i]);
        }
        return manifest;
    }

    function loadRemoteManifest(root, options) {
        var opts = options || {};
        var cached = _manifestCache[root.rootId];
        if (cached && (!isRemoteAvailable() || (!opts.forceRemote &&
                (nowTs() - Number(cached.fetchedAt || 0)) < MANIFEST_CACHE_TTL_MS))) {
            return Promise.resolve(cached.manifest || cached);
        }
        if (_manifestLoadPromises[root.rootId]) {
            return _manifestLoadPromises[root.rootId];
        }
        _manifestLoadPromises[root.rootId] = downloadJson(rootManifestPath(root)).then(function (manifest) {
            if (!manifest || typeof manifest !== 'object' || typeof manifest.entries !== 'object') {
                manifest = {
                    schemaVersion: STORAGE_SCHEMA_VERSION,
                    updated: 0,
                    entries: {}
                };
            }
            _manifestCache[root.rootId] = {
                manifest: manifest,
                fetchedAt: nowTs()
            };
            return manifest;
        }).finally(function () {
            delete _manifestLoadPromises[root.rootId];
        });
        return _manifestLoadPromises[root.rootId];
    }

    function saveRemoteManifest(root, manifest) {
        _manifestCache[root.rootId] = {
            manifest: manifest,
            fetchedAt: nowTs()
        };
        _rootHydrateCache[root.rootId] = nowTs();
        return ensureServerDirPath(rootFilesDir(root)).then(function () {
            return uploadJson(rootManifestPath(root), manifest);
        });
    }

    function listLocalKeys(root) {
        return rawVFS.getWrappedKeysForVault(root.rootId).then(function (keys) {
            return Array.isArray(keys) ? keys : [];
        });
    }

    function syncManifestFromLocal(root) {
        return listLocalKeys(root).then(function (keys) {
            return saveRemoteManifest(root, buildManifestFromKeys(keys));
        });
    }

    function deletePlaintextLocalPrefix(prefix) {
        var normalized = normalizePath(prefix);
        if (!normalized || !rawVFS || typeof rawVFS.getAllMetadataForPrefix !== 'function') {
            return Promise.resolve(false);
        }
        return rawVFS.getAllMetadataForPrefix(normalized + '/').then(function (entries) {
            entries = Array.isArray(entries) ? entries : [];
            var chain = Promise.resolve();
            for (var i = 0; i < entries.length; i++) {
                (function (entryPath) {
                    chain = chain.then(function () {
                        return rawVFS.deletePermanently(entryPath).catch(function () { return false; });
                    });
                })(String(entries[i] && entries[i].path || ''));
            }
            return chain.then(function () {
                return rawVFS.deletePermanently(normalized).catch(function () { return false; });
            }).then(function () {
                return true;
            });
        }).catch(function () {
            return false;
        });
    }

    function migrateLegacyLocalPlaintextRoot(root, masterKeyBytes) {
        if (!root || !rawVFS || typeof rawVFS.getAllMetadataForPrefix !== 'function') {
            return Promise.resolve(false);
        }
        if (_rootCache[root.logicalRoot] && _rootCache[root.logicalRoot].legacyLocalChecked) return Promise.resolve(false);
        return rawVFS.getAllMetadataForPrefix(root.logicalRoot + '/').then(function (entries) {
            entries = (Array.isArray(entries) ? entries : []).filter(function (entry) {
                return !!normalizePath(entry && entry.path || '');
            });
            if (!entries.length) {
                if (_rootCache[root.logicalRoot]) _rootCache[root.logicalRoot].legacyLocalChecked = true;
                return false;
            }
            entries.sort(function (a, b) {
                if (!!a.isDir !== !!b.isDir) return a.isDir ? -1 : 1;
                return String(a.path || '').localeCompare(String(b.path || ''));
            });
            var chain = Promise.resolve();
            for (var i = 0; i < entries.length; i++) {
                (function (entry) {
                    chain = chain.then(function () {
                        var entryPath = normalizePath(entry.path || '');
                        if (!entryPath || entryPath === root.logicalRoot) return false;
                        if (entry.isDir) {
                            return mkdirProtectedPath(root, masterKeyBytes, entryPath);
                        }
                        if (typeof rawVFS.readBlob === 'function') {
                            return rawVFS.readBlob(entryPath).then(function (result) {
                                if (!result || !(result.blob instanceof Blob)) return false;
                                var effectiveMime = String(result.metadata && result.metadata.mimeType || result.blob.type || inferMimeFromPath(entryPath)).trim() || 'application/octet-stream';
                                return writeProtectedFile(root, masterKeyBytes, entryPath, result.blob, 'system', effectiveMime);
                            }).catch(function () {
                                return false;
                            });
                        }
                        return rawVFS.read(entryPath).then(function (result) {
                            if (!result) return false;
                            var effectiveMime = String(result.metadata && result.metadata.mimeType || inferMimeFromPath(entryPath)).trim() || 'application/octet-stream';
                            return writeProtectedFile(root, masterKeyBytes, entryPath, result.data, 'system', effectiveMime);
                        }).catch(function () {
                            return false;
                        });
                    });
                })(entries[i]);
            }
            return chain.then(function () {
                return deletePlaintextLocalPrefix(root.logicalRoot);
            }).then(function () {
                if (_rootCache[root.logicalRoot]) _rootCache[root.logicalRoot].legacyLocalChecked = true;
                return true;
            });
        }).catch(function () {
            return false;
        });
    }

    function deleteProtectedRootState(root) {
        if (!root) return Promise.resolve(false);
        return listLocalKeys(root).then(function (keys) {
            keys = Array.isArray(keys) ? keys : [];
            var chain = Promise.resolve();
            for (var i = 0; i < keys.length; i++) {
                (function (keyRecord) {
                    chain = chain.then(function () {
                        return removeOpaqueLocalBlob(keyRecord.storagePath).then(function () {
                            return rawVFS.deleteWrappedKey(keyRecord.id);
                        }).catch(function () {
                            return false;
                        });
                    });
                })(keys[i]);
            }
            return chain;
        }).then(function () {
            return deleteRemotePathRecursive(root.remoteBasePath).catch(function () { return false; });
        }).then(function () {
            if (root.scope === 'shared') {
                return deleteRemotePath(sharedRootAccessPath(root)).catch(function () { return false; });
            }
            return false;
        }).then(function () {
            return rawVFS.deleteVaultRecord(root.recordId).catch(function () { return false; });
        }).then(function () {
            delete _rootCache[root.logicalRoot];
            delete _rootCacheById[root.rootId];
            delete _manifestCache[root.rootId];
            return true;
        });
    }

    function migrateLegacyPlaintextRemoteRoot(root, masterKeyBytes) {
        if (!root || !root.legacyRemoteBase) return Promise.resolve(false);
        if (_rootCache[root.logicalRoot] && _rootCache[root.logicalRoot].legacyImportChecked) return Promise.resolve(false);
        return listRemoteTree(root.legacyRemoteBase, '').then(function (entries) {
            entries = Array.isArray(entries) ? entries : [];
            if (!entries.length) {
                if (_rootCache[root.logicalRoot]) _rootCache[root.logicalRoot].legacyImportChecked = true;
                return false;
            }
            entries.sort(function (a, b) {
                if (!!a.isDir !== !!b.isDir) return a.isDir ? -1 : 1;
                return String(a.relPath || '').localeCompare(String(b.relPath || ''));
            });
            var chain = Promise.resolve();
            for (var i = 0; i < entries.length; i++) {
                (function (entry) {
                    chain = chain.then(function () {
                        var logicalPath = root.logicalRoot + '/' + normalizePath(entry.relPath);
                        if (entry.isDir) {
                            return mkdirProtectedPath(root, masterKeyBytes, logicalPath);
                        }
                        return downloadRemoteBlob(joinRemotePath(root.legacyRemoteBase, entry.relPath)).then(function (blob) {
                            if (!blob) return false;
                            var effectiveMime = String(blob.type || inferMimeFromPath(entry.relPath)).trim() || 'application/octet-stream';
                            return writeProtectedFile(root, masterKeyBytes, logicalPath, blob, 'system', effectiveMime);
                        });
                    });
                })(entries[i]);
            }
            return chain.then(function () {
                return deleteRemotePathRecursive(root.legacyRemoteBase);
            }).then(function () {
                return deletePlaintextLocalPrefix(root.logicalRoot);
            }).then(function () {
                if (_rootCache[root.logicalRoot]) _rootCache[root.logicalRoot].legacyImportChecked = true;
                return true;
            });
        });
    }

    function loadLegacyUnprotectedRoot(path, options) {
        var spec = typeof path === 'string'
            ? (getLegacyUnprotectedHomeSpec(path) || getLegacyUnprotectedSharedSpec(path))
            : path;
        if (!spec) return Promise.resolve(null);
        if (!hasProtectedStorageCrypto()) return Promise.resolve(null);
        return window.vaultCrypto.sha256('storage-root:' + spec.logicalRoot).then(function (hash) {
            var rootId = hash.substring(0, 24);
            var recordId = STORAGE_ROOT_RECORD_PREFIX + rootId;
            var fallbackRoot = {
                logicalRoot: spec.logicalRoot,
                relativePath: spec.relativePath,
                scope: spec.scope,
                rootKind: spec.rootKind,
                owner: spec.owner,
                rootId: rootId,
                recordId: recordId,
                remoteBasePath: USER_ROOTS_REMOTE_DIR + '/' + rootId,
                masterKeyId: '',
                legacyRemoteBase: spec.legacyRemoteBase
            };
            return Promise.all([
                rawVFS.getVault(recordId),
                loadRemoteManifest(fallbackRoot),
                listLocalKeys(fallbackRoot)
            ]).then(function (results) {
                var record = results[0];
                var manifest = results[1];
                var keys = Array.isArray(results[2]) ? results[2] : [];
                var manifestEntries = manifest && manifest.entries ? Object.keys(manifest.entries) : [];
                if (!record && !keys.length && !manifestEntries.length) return null;
                var root = {
                    logicalRoot: spec.logicalRoot,
                    relativePath: spec.relativePath,
                    scope: spec.scope,
                    rootKind: spec.rootKind,
                    owner: spec.owner,
                    rootId: rootId,
                    recordId: record ? record.id : recordId,
                    remoteBasePath: record && record.remoteBasePath ? record.remoteBasePath : fallbackRoot.remoteBasePath,
                    masterKeyId: record && record.masterKeyId ? record.masterKeyId : '',
                    legacyRemoteBase: spec.legacyRemoteBase
                };
                _rootCache[root.logicalRoot] = Object.assign({}, root);
                _rootCacheById[root.rootId] = Object.assign({}, root);
                return getMasterKeyForRoot(root, options || {}).then(function () {
                    return hydrateRootFromRemote(root, options || {}).then(function () {
                        return root;
                    });
                });
            });
        });
    }

    function exportLegacyUnprotectedHomeRoot(path, options) {
        return loadLegacyUnprotectedRoot(path, options || {}).then(function (root) {
            if (!root) return false;
            return getMasterKeyForRoot(root, options || {}).then(function (master) {
                return decryptAllEntries(root, master.keyBytes).then(function (entries) {
                    if (!entries.length) {
                        return deleteProtectedRootState(root);
                    }
                    entries.sort(function (a, b) {
                        if (!!a.keyRecord.isDir !== !!b.keyRecord.isDir) return a.keyRecord.isDir ? -1 : 1;
                        return String(a.relativePath || '').localeCompare(String(b.relativePath || ''));
                    });
                    var chain = Promise.resolve();
                    for (var i = 0; i < entries.length; i++) {
                        (function (entry) {
                            chain = chain.then(function () {
                                var remotePath = joinRemotePath(root.legacyRemoteBase, entry.relativePath);
                                if (entry.keyRecord.isDir) {
                                    return ensureServerDirPath(remotePath);
                                }
                                return ensureRemoteBlobForKey(root, entry.keyRecord).then(function (cipherData) {
                                    if (!cipherData) return false;
                                    return decryptKeyRecord(master.keyBytes, entry.keyRecord, cipherData).then(function (plainBytes) {
                                        return uploadRemoteBlob(remotePath, new Blob([plainBytes], {
                                            type: entry.keyRecord.mimeType || inferMimeFromPath(entry.relativePath)
                                        }));
                                    });
                                });
                            });
                        })(entries[i]);
                    }
                    return chain.then(function () {
                        return deleteProtectedRootState(root);
                    });
                });
            });
        });
    }

    function migrateLegacyPublicHtmlForCurrentUser(options) {
        var username = getCurrentUsername();
        if (!username) return Promise.resolve(false);
        if (!hasProtectedStorageCrypto()) return Promise.resolve(false);
        return exportLegacyUnprotectedHomeRoot('home/' + username + '/public_html', options || {}).catch(function () {
            return false;
        });
    }

    function migrateLegacyAppStoreForCurrentUser(options) {
        if (!hasProtectedStorageCrypto()) return Promise.resolve(false);
        return exportLegacyUnprotectedHomeRoot('system/app-store', options || {}).catch(function () {
            return false;
        });
    }

    function hydrateRootFromRemote(pathOrRoot, options) {
        var opts = options || {};
        var rootPromise = typeof pathOrRoot === 'string'
            ? getOrCreateRootRecord(pathOrRoot, { promptIfMissing: !!opts.promptIfMissing })
            : Promise.resolve(pathOrRoot);
        return rootPromise.then(function (root) {
            if (!root) return false;
            var lastHydratedAt = Number(_rootHydrateCache[root.rootId] || 0);
            if (!opts.forceRemote && lastHydratedAt && (nowTs() - lastHydratedAt) < ROOT_HYDRATE_TTL_MS) {
                return true;
            }
            if (_hydratePromises[root.rootId]) return _hydratePromises[root.rootId];
            _hydratePromises[root.rootId] = Promise.all([
                getMasterKeyForRoot(root, { promptIfMissing: !!opts.promptIfMissing }),
                loadRemoteManifest(root, opts)
            ]).then(function (results) {
                var master = results[0];
                var manifest = results[1];
                return listLocalKeys(root).then(function (localKeys) {
                    var entries = manifest && manifest.entries ? manifest.entries : {};
                    var ids = Object.keys(entries);
                    if (!ids.length && (!localKeys || !localKeys.length)) {
                        return migrateLegacyPlaintextRemoteRoot(root, master.keyBytes).then(function (migrated) {
                            if (!migrated) {
                                return migrateLegacyLocalPlaintextRoot(root, master.keyBytes).then(function (localMigrated) {
                                    if (!localMigrated) {
                                        return {
                                            manifest: manifest,
                                            localKeys: localKeys
                                        };
                                    }
                                    return loadRemoteManifest(root).then(function (nextManifest) {
                                        return listLocalKeys(root).then(function (nextLocalKeys) {
                                            return {
                                                manifest: nextManifest,
                                                localKeys: nextLocalKeys
                                            };
                                        });
                                    });
                                });
                            }
                            return loadRemoteManifest(root).then(function (nextManifest) {
                                return listLocalKeys(root).then(function (nextLocalKeys) {
                                    return {
                                        manifest: nextManifest,
                                        localKeys: nextLocalKeys
                                    };
                                });
                            });
                        });
                    }
                    return {
                        manifest: manifest,
                        localKeys: localKeys
                    };
                }).then(function (state) {
                    var entries = state.manifest && state.manifest.entries ? state.manifest.entries : {};
                    var ids = Object.keys(entries);
                    var putChain = Promise.resolve();
                    for (var i = 0; i < ids.length; i++) {
                        (function (id) {
                            putChain = putChain.then(function () {
                                var record = deserializeKeyRecord(entries[id]);
                                record.id = id;
                                record.vaultId = root.rootId;
                                record.storagePath = buildLocalStoragePath(root.rootId, id);
                                return rawVFS.putWrappedKey(record);
                            });
                        })(ids[i]);
                    }
                    return putChain.then(function () {
                        var localKeys = Array.isArray(state.localKeys) ? state.localKeys : [];
                        var deleteChain = Promise.resolve();
                        for (var j = 0; j < localKeys.length; j++) {
                            if (!entries[localKeys[j].id]) {
                                (function (missing) {
                                    deleteChain = deleteChain.then(function () {
                                        return removeOpaqueLocalBlob(missing.storagePath).then(function () {
                                            return rawVFS.deleteWrappedKey(missing.id);
                                        });
                                    });
                                })(localKeys[j]);
                            }
                        }
                        return deleteChain;
                    }).then(function () {
                        _rootHydrateCache[root.rootId] = nowTs();
                        return true;
                    });
                });
            }).finally(function () {
                delete _hydratePromises[root.rootId];
            });
            return _hydratePromises[root.rootId];
        });
    }

    function ensureRemoteBlobForKey(root, keyRecord) {
        return readOpaqueLocalBlob(keyRecord.storagePath).then(function (existing) {
            if (existing) return existing;
            return downloadRemoteBlob(rootRemoteBlobPath(root, keyRecord.id)).then(function (blob) {
                if (!blob) return null;
                return blob.arrayBuffer().then(function (ab) {
                    return writeOpaqueLocalBlob(keyRecord.storagePath, ab, keyRecord.mimeType).then(function () {
                        return ab;
                    });
                });
            });
        });
    }

    function decryptKeyRecord(masterKeyBytes, keyRecord, cipherData) {
        return importAesKey(masterKeyBytes).then(function (masterKey) {
            return window.vaultCrypto.unwrapKey(keyRecord.wrappedDEK, masterKey, keyRecord.dekIV);
        }).then(function (dek) {
            return window.vaultCrypto.decrypt(cipherData, dek, keyRecord.contentIV).then(function (plainData) {
                window.vaultCrypto.zeroKey(dek);
                if (keyRecord.compression === 'brotli') {
                    return decompress(plainData);
                }
                return plainData;
            });
        });
    }

    function buildFileMetadata(path, keyRecord) {
        var isDir = !!keyRecord.isDir;
        var mode = isDir ? 0o755 : 0o644;
        return {
            path: normalizePath(path),
            name: getLeafName(path),
            parentPath: getParentRelativePath(normalizePath(path)),
            size: isDir ? 0 : (keyRecord.originalSize || keyRecord.size || 0),
            mimeType: isDir ? '' : (keyRecord.mimeType || 'application/octet-stream'),
            created: keyRecord.created || nowTs(),
            modified: keyRecord.modified || nowTs(),
            appId: 'system',
            isDir: isDir,
            owner: getCurrentUsername() || 'user',
            group: 'users',
            mode: mode,
            perms: rawVFS.modeToPerms(mode, isDir),
            encryption: 'e2ee',
            compression: keyRecord.compression || null,
            originalSize: keyRecord.originalSize || null
        };
    }

    function decryptAllEntries(root, masterKeyBytes) {
        return listLocalKeys(root).then(function (keys) {
            if (!keys.length) return [];
            return Promise.all(keys.map(function (keyRecord) {
                return Promise.all([
                    window.vaultCrypto.decryptName(keyRecord.encryptedName, masterKeyBytes, keyRecord.nameIV),
                    window.vaultCrypto.decryptName(keyRecord.encryptedParent, masterKeyBytes, keyRecord.parentIV)
                ]).then(function (parts) {
                    var relativePath = parts[1] ? (parts[1] + '/' + parts[0]) : parts[0];
                    var fullPath = root.logicalRoot + (relativePath ? ('/' + relativePath) : '');
                    return {
                        keyRecord: keyRecord,
                        name: parts[0],
                        parent: parts[1],
                        relativePath: normalizePath(relativePath),
                        fullPath: normalizePath(fullPath)
                    };
                }).catch(function () {
                    return null;
                });
            })).then(function (entries) {
                return entries.filter(Boolean);
            });
        });
    }

    function getMasterKeyForRoot(root, options) {
        if (!root) return Promise.reject(new Error('Missing protected root'));
        if (root.scope === 'shared') return getOrCreateSharedMasterKey(root, options || {});
        return getOrCreateUserMasterKey(root.owner, options || {});
    }

    function ensureRootReady(path, options) {
        var opts = options || {};
        return getOrCreateRootRecord(path, opts).then(function (root) {
            if (!root) return null;
            return Promise.all([
                getMasterKeyForRoot(root, opts),
                hydrateRootFromRemote(root, opts)
            ]).then(function (results) {
                return {
                    root: root,
                    masterKeyId: results[0].id,
                    masterKeyBytes: results[0].keyBytes
                };
            });
        }).catch(function (error) {
            if (!opts.promptIfMissing && isStorageReauthError(error)) {
                return null;
            }
            throw error;
        });
    }

    function writeProtectedFile(root, masterKeyBytes, path, content, appId, mimeType) {
        var normalized = normalizePath(path);
        var relativePath = pathUnderRoot(root, normalized);
        if (!relativePath) return Promise.reject(new Error('Cannot write protected root directly'));
        return toUint8Array(content).then(function (originalData) {
            var originalSize = originalData.length;
            var effectiveMime = String(mimeType || '').trim() || 'application/octet-stream';
            var compression = 'none';
            return window.vaultCrypto.generateOpaqueId(root.rootId, normalized).then(function (opaqueId) {
                var storagePath = buildLocalStoragePath(root.rootId, opaqueId);
                return window.vaultCrypto.sha256(originalData).then(function (contentHash) {
                    var compressionPromise = shouldCompress(effectiveMime, originalSize) ? tryCompress(originalData) : Promise.resolve(null);
                    return compressionPromise.then(function (compressed) {
                        var processed = compressed || originalData;
                        if (compressed) compression = 'brotli';
                        var dek = window.vaultCrypto.generateRawKey();
                        return window.vaultCrypto.encrypt(processed, dek).then(function (encrypted) {
                            return importAesKey(masterKeyBytes).then(function (masterKey) {
                                return window.vaultCrypto.wrapKey(dek, masterKey);
                            }).then(function (wrappedDek) {
                                return Promise.all([
                                    window.vaultCrypto.encryptName(getLeafName(relativePath), masterKeyBytes),
                                    window.vaultCrypto.encryptName(getParentRelativePath(relativePath), masterKeyBytes)
                                ]).then(function (encryptedParts) {
                                    window.vaultCrypto.zeroKey(dek);
                                    var now = nowTs();
                                    var keyRecord = {
                                        id: opaqueId,
                                        vaultId: root.rootId,
                                        storagePath: storagePath,
                                        encryptedName: encryptedParts[0].ciphertext,
                                        nameIV: encryptedParts[0].iv,
                                        encryptedParent: encryptedParts[1].ciphertext,
                                        parentIV: encryptedParts[1].iv,
                                        wrappedDEK: wrappedDek.wrapped,
                                        dekIV: wrappedDek.iv,
                                        contentIV: encrypted.iv,
                                        size: encrypted.ciphertext.byteLength || 0,
                                        originalSize: originalSize,
                                        mimeType: effectiveMime,
                                        created: now,
                                        modified: now,
                                        compression: compression,
                                        contentHash: contentHash,
                                        isDir: false
                                    };
                                    return rawVFS.writeVaultAtomic(storagePath, encrypted.ciphertext, appId || 'system', effectiveMime, keyRecord, {
                                        encryption: 'e2ee',
                                        protectedRoot: root.logicalRoot,
                                        originalSize: originalSize,
                                        compression: compression,
                                        contentHash: contentHash
                                    }).then(function () {
                                        return queueRemoteSync(root, function () {
                                            return uploadRemoteBlob(rootRemoteBlobPath(root, opaqueId), new Uint8Array(encrypted.ciphertext)).then(function () {
                                                return syncManifestFromLocal(root);
                                            });
                                        }).then(function () {
                                            return buildFileMetadata(normalized, keyRecord);
                                        });
                                    });
                                });
                            });
                        });
                    });
                });
            });
        });
    }

    function mkdirProtectedPath(root, masterKeyBytes, path) {
        var normalized = normalizePath(path);
        var relativePath = pathUnderRoot(root, normalized);
        if (!relativePath) return Promise.resolve(true);
        return window.vaultCrypto.generateOpaqueId(root.rootId, normalized).then(function (opaqueId) {
            return rawVFS.getWrappedKey(opaqueId).then(function (existing) {
                if (existing) return true;
                return Promise.all([
                    window.vaultCrypto.encryptName(getLeafName(relativePath), masterKeyBytes),
                    window.vaultCrypto.encryptName(getParentRelativePath(relativePath), masterKeyBytes)
                ]).then(function (encryptedParts) {
                    var now = nowTs();
                    var keyRecord = {
                        id: opaqueId,
                        vaultId: root.rootId,
                        storagePath: buildLocalStoragePath(root.rootId, opaqueId),
                        encryptedName: encryptedParts[0].ciphertext,
                        nameIV: encryptedParts[0].iv,
                        encryptedParent: encryptedParts[1].ciphertext,
                        parentIV: encryptedParts[1].iv,
                        size: 0,
                        originalSize: 0,
                        mimeType: '',
                        created: now,
                        modified: now,
                        compression: 'none',
                        contentHash: '',
                        isDir: true
                    };
                    return rawVFS.putWrappedKey(keyRecord).then(function () {
                        return queueRemoteSync(root, function () {
                            return syncManifestFromLocal(root);
                        });
                    });
                });
            });
        });
    }

    function queueRemoteSync(root, fn) {
        var key = root.rootId;
        var chain = _syncChains[key] || Promise.resolve();
        chain = chain.then(function () {
            return fn();
        }).catch(function () {
            return false;
        });
        _syncChains[key] = chain;
        return chain;
    }

    function write(path, content, appId, mimeType, options) {
        var normalized = normalizePath(path);
        var opts = options || {};
        var promptIfMissing = Object.prototype.hasOwnProperty.call(opts, 'promptIfMissing')
            ? !!opts.promptIfMissing
            : true;
        var ensureOptions = Object.assign({}, opts, {
            promptIfMissing: promptIfMissing,
            operation: 'write',
            path: normalized,
            appId: String(appId || 'system'),
            mimeType: String(mimeType || '')
        });
        return ensureRootReady(normalized, ensureOptions).then(function (state) {
            if (!state) return rawVFS.write(normalized, content, appId, mimeType, options);
            return writeProtectedFile(state.root, state.masterKeyBytes, normalized, content, appId, mimeType);
        });
    }

    function mkdir(path, appId, options) {
        var normalized = normalizePath(path);
        var opts = options || {};
        var promptIfMissing = Object.prototype.hasOwnProperty.call(opts, 'promptIfMissing')
            ? !!opts.promptIfMissing
            : true;
        var ensureOptions = Object.assign({}, opts, {
            promptIfMissing: promptIfMissing,
            operation: 'mkdir',
            path: normalized,
            appId: String(appId || 'system')
        });
        return ensureRootReady(normalized, ensureOptions).then(function (state) {
            if (!state) return rawVFS.mkdir(normalized, appId, options);
            return mkdirProtectedPath(state.root, state.masterKeyBytes, normalized);
        });
    }

    function read(path, options) {
        var normalized = normalizePath(path);
        return ensureRootReady(normalized, { promptIfMissing: false }).then(function (state) {
            if (!state) return rawVFS.read(normalized, options);
            var root = state.root;
            if (!root.relativePath) return Promise.reject(new Error('Cannot read a protected root directory'));
            return window.vaultCrypto.generateOpaqueId(root.rootId, normalized).then(function (opaqueId) {
                return rawVFS.getWrappedKey(opaqueId).then(function (keyRecord) {
                    if (!keyRecord) return Promise.reject(new Error('File not found'));
                    if (keyRecord.isDir) return Promise.reject(new Error('Cannot read a directory'));
                    var maxReadBytes = Math.floor(Number(options && options.maxBytes) || 0);
                    var originalSize = Math.floor(Number(keyRecord.originalSize) || 0);
                    if (maxReadBytes > 0 && (originalSize <= 0 || originalSize > maxReadBytes)) {
                        return Promise.reject(new Error(originalSize > maxReadBytes
                            ? 'File exceeds the allowed in-memory read limit'
                            : 'File size is unknown; memory read blocked'));
                    }
                    return ensureRemoteBlobForKey(root, keyRecord).then(function (cipherData) {
                        if (!cipherData) return Promise.reject(new Error('Encrypted file data not found'));
                        return decryptKeyRecord(state.masterKeyBytes, keyRecord, cipherData).then(function (plainBytes) {
                            return {
                                metadata: buildFileMetadata(normalized, keyRecord),
                                data: toOriginalType(plainBytes, keyRecord.mimeType)
                            };
                        });
                    });
                });
            });
        });
    }

    function readBlob(path) {
        var normalized = normalizePath(path);
        return ensureRootReady(normalized, { promptIfMissing: false }).then(function (state) {
            if (!state) return rawVFS.readBlob(normalized);
            var root = state.root;
            if (!root.relativePath) return Promise.reject(new Error('Cannot read a protected root directory'));
            return window.vaultCrypto.generateOpaqueId(root.rootId, normalized).then(function (opaqueId) {
                return rawVFS.getWrappedKey(opaqueId).then(function (keyRecord) {
                    if (!keyRecord) return Promise.reject(new Error('File not found'));
                    if (keyRecord.isDir) return Promise.reject(new Error('Cannot read a directory'));
                    return ensureRemoteBlobForKey(root, keyRecord).then(function (cipherData) {
                        if (!cipherData) return Promise.reject(new Error('Encrypted file data not found'));
                        return decryptKeyRecord(state.masterKeyBytes, keyRecord, cipherData).then(function (plainBytes) {
                            return {
                                metadata: buildFileMetadata(normalized, keyRecord),
                                blob: new Blob([plainBytes], { type: keyRecord.mimeType || 'application/octet-stream' })
                            };
                        });
                    });
                });
            });
        });
    }

    function list(dirPath) {
        var normalized = normalizePath(dirPath);
        return ensureRootReady(normalized, { promptIfMissing: false }).then(function (state) {
            if (!state) return rawVFS.list(normalized);
            var root = state.root;
            var relativeDir = normalizePath(root.relativePath || '');
            return decryptAllEntries(root, state.masterKeyBytes).then(function (entries) {
                var output = [];
                var childDirs = {};
                var seenPaths = Object.create(null);
                function addOutputEntry(entry) {
                    var entryPath = normalizePath(entry && entry.path || '');
                    if (!entryPath || seenPaths[entryPath]) return;
                    seenPaths[entryPath] = true;
                    output.push(entry);
                }
                for (var i = 0; i < entries.length; i++) {
                    var entry = entries[i];
                    if (entry.parent === relativeDir) {
                        addOutputEntry(buildFileMetadata(entry.fullPath, entry.keyRecord));
                        continue;
                    }
                    if (!relativeDir) {
                        if (entry.parent && entry.parent.indexOf('/') === -1) childDirs[entry.parent] = true;
                    } else if (entry.parent.indexOf(relativeDir + '/') === 0) {
                        var remaining = entry.parent.substring(relativeDir.length + 1);
                        if (remaining) childDirs[remaining.split('/')[0]] = true;
                    }
                }
                var dirNames = Object.keys(childDirs);
                for (var j = 0; j < dirNames.length; j++) {
                    var childPath = normalized ? (normalized + '/' + dirNames[j]) : (root.logicalRoot + '/' + dirNames[j]);
                    addOutputEntry({
                        path: childPath,
                        name: dirNames[j],
                        parentPath: normalized || root.logicalRoot,
                        size: 0,
                        mimeType: '',
                        created: nowTs(),
                        modified: nowTs(),
                        appId: 'system',
                        isDir: true,
                        owner: getCurrentUsername() || 'user',
                        group: 'users',
                        mode: 0o755,
                        perms: rawVFS.modeToPerms(0o755, true),
                        encryption: 'e2ee',
                        compression: null,
                        originalSize: null
                    });
                }
                output.sort(function (a, b) {
                    if (!!a.isDir !== !!b.isDir) return a.isDir ? -1 : 1;
                    return String(a.name || '').localeCompare(String(b.name || ''));
                });
                return output;
            });
        });
    }

    function getMetadata(path) {
        var normalized = normalizePath(path);
        return ensureRootReady(normalized, { promptIfMissing: false }).then(function (state) {
            if (!state) return rawVFS.getMetadata(normalized);
            var root = state.root;
            if (!root.relativePath) {
                return {
                    path: root.logicalRoot,
                    name: getLeafName(root.logicalRoot),
                    parentPath: getParentRelativePath(root.logicalRoot),
                    size: 0,
                    mimeType: '',
                    created: nowTs(),
                    modified: nowTs(),
                    appId: 'system',
                    isDir: true,
                    owner: getCurrentUsername() || 'user',
                    group: 'users',
                    mode: 0o755,
                    perms: rawVFS.modeToPerms(0o755, true),
                    encryption: 'e2ee'
                };
            }
            return window.vaultCrypto.generateOpaqueId(root.rootId, normalized).then(function (opaqueId) {
                return rawVFS.getWrappedKey(opaqueId).then(function (keyRecord) {
                    if (keyRecord) return buildFileMetadata(normalized, keyRecord);
                    return list(getParentRelativePath(normalized)).then(function (entries) {
                        for (var i = 0; i < entries.length; i++) {
                            if (normalizePath(entries[i].path) === normalized) return entries[i];
                        }
                        return null;
                    });
                });
            });
        });
    }

    function updateMetadata(path, updates, options) {
        var normalized = normalizePath(path);
        var opts = options || {};
        var promptIfMissing = Object.prototype.hasOwnProperty.call(opts, 'promptIfMissing')
            ? !!opts.promptIfMissing
            : true;
        var ensureOptions = Object.assign({}, opts, {
            promptIfMissing: promptIfMissing,
            operation: 'updateMetadata',
            path: normalized
        });
        return ensureRootReady(normalized, ensureOptions).then(function (state) {
            if (!state) return rawVFS.updateMetadata(normalized, updates);
            var root = state.root;
            if (!root.relativePath) return getMetadata(normalized);
            return window.vaultCrypto.generateOpaqueId(root.rootId, normalized).then(function (opaqueId) {
                return rawVFS.getWrappedKey(opaqueId).then(function (keyRecord) {
                    if (!keyRecord) return null;
                    var next = Object.assign({}, keyRecord);
                    if (updates && updates.mimeType) next.mimeType = String(updates.mimeType || '').trim();
                    if (updates && updates.modified) next.modified = Number(updates.modified) || nowTs();
                    return rawVFS.putWrappedKey(next).then(function () {
                        return queueRemoteSync(root, function () {
                            return syncManifestFromLocal(root);
                        }).then(function () {
                            return buildFileMetadata(normalized, next);
                        });
                    });
                });
            });
        });
    }

    function deleteFile(path, options) {
        return deletePermanently(path, options);
    }

    function deletePermanently(path, options) {
        var normalized = normalizePath(path);
        var opts = options || {};
        var promptIfMissing = Object.prototype.hasOwnProperty.call(opts, 'promptIfMissing')
            ? !!opts.promptIfMissing
            : true;
        var ensureOptions = Object.assign({}, opts, {
            promptIfMissing: promptIfMissing,
            operation: 'delete',
            path: normalized
        });
        return ensureRootReady(normalized, ensureOptions).then(function (state) {
            if (!state) return rawVFS.deletePermanently(normalized);
            var root = state.root;
            return decryptAllEntries(root, state.masterKeyBytes).then(function (entries) {
                var targets = [];
                for (var i = 0; i < entries.length; i++) {
                    if (entries[i].fullPath === normalized || entries[i].fullPath.indexOf(normalized + '/') === 0) {
                        targets.push(entries[i]);
                    }
                }
                if (!targets.length) return false;
                var chain = Promise.resolve();
                for (var j = 0; j < targets.length; j++) {
                    (function (target) {
                        chain = chain.then(function () {
                            return removeOpaqueLocalBlob(target.keyRecord.storagePath).then(function () {
                                return rawVFS.deleteWrappedKey(target.keyRecord.id);
                            }).then(function () {
                                if (!target.keyRecord.isDir) return deleteRemotePath(rootRemoteBlobPath(root, target.keyRecord.id));
                                return false;
                            });
                        });
                    })(targets[j]);
                }
                return chain.then(function () {
                    return queueRemoteSync(root, function () {
                        return syncManifestFromLocal(root);
                    }).then(function () {
                        return true;
                    });
                });
            });
        });
    }

    function getDirectUrl(path) {
        if (isProtectedPath(path)) return null;
        if (rawVFS && typeof rawVFS.getDirectUrl === 'function') return rawVFS.getDirectUrl(path);
        return null;
    }

    function readJson(path) {
        return read(path).then(function (result) {
            if (!result || result.data === undefined || result.data === null) return null;
            var text = typeof result.data === 'string'
                ? result.data
                : new TextDecoder().decode(new Uint8Array(result.data));
            if (!text) return null;
            return JSON.parse(text);
        }).catch(function () {
            return null;
        });
    }

    function writeJson(path, payload, appId, options) {
        return write(path, JSON.stringify(payload, null, 2), appId || 'system', 'application/json', options || {});
    }

    function refreshSharedRootWrappers(path, options) {
        return getOrCreateRootRecord(path, options || {}).then(function (root) {
            if (!root || root.scope !== 'shared' || !canManageSharedRoot()) return false;
            return getOrCreateSharedMasterKey(root, options || {}).then(function (master) {
                return buildSharedAccessRecord(root, master.keyBytes).then(function (accessRecord) {
                    return saveRemoteSharedAccessRecord(root, accessRecord);
                }).then(function () {
                    return true;
                });
            });
        }).catch(function () {
            return false;
        });
    }

    function refreshRoot(path, options) {
        var opts = options || {};
        return hydrateRootFromRemote(path, opts).catch(function (error) {
            if (!opts.promptIfMissing && isStorageReauthError(error)) {
                return false;
            }
            throw error;
        });
    }

    function clearCaches() {
        _manifestCache = {};
        _manifestLoadPromises = {};
        _rootHydrateCache = {};
        _remoteDirReadyUntil = {};
        _remoteDirEnsurePromises = {};
    }

    function scheduleLegacyPublicHtmlExport() {
        if (!hasProtectedStorageCrypto()) return;
        setTimeout(function () {
            migrateLegacyPublicHtmlForCurrentUser({ promptIfMissing: false }).catch(function () {
                return false;
            });
        }, 0);
    }

    function scheduleLegacyAppStoreExport() {
        if (!hasProtectedStorageCrypto()) return;
        setTimeout(function () {
            migrateLegacyAppStoreForCurrentUser({ promptIfMissing: false }).catch(function () {
                return false;
            });
        }, 0);
    }

    window.storageE2EE = {
        isProtectedPath: isProtectedPath,
        getProtectedRootSpec: getProtectedRootSpec,
        refreshRoot: refreshRoot,
        read: read,
        readBlob: readBlob,
        write: write,
        mkdir: mkdir,
        list: list,
        getMetadata: getMetadata,
        updateMetadata: updateMetadata,
        deleteFile: deleteFile,
        deletePermanently: deletePermanently,
        getDirectUrl: getDirectUrl,
        readJson: readJson,
        writeJson: writeJson,
        refreshSharedRootWrappers: refreshSharedRootWrappers,
        clearCaches: clearCaches,
        migrateLegacyPublicHtmlForCurrentUser: migrateLegacyPublicHtmlForCurrentUser,
        migrateLegacyAppStoreForCurrentUser: migrateLegacyAppStoreForCurrentUser
    };

    if (typeof window.addEventListener === 'function') {
        window.addEventListener('loginStateChanged', clearCaches);
        window.addEventListener('loginStateChanged', scheduleLegacyPublicHtmlExport);
        window.addEventListener('loginStateChanged', scheduleLegacyAppStoreExport);
    }
    scheduleLegacyPublicHtmlExport();
    scheduleLegacyAppStoreExport();
})();
