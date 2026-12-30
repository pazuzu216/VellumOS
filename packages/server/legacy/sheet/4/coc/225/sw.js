importScripts('./js/generated/vellum-build.js');
const VELLUM_BUILD = self.VELLUM_BUILD || { id: 'development', precache: [] };
const VELLUM_CLIENT_PROFILE_PATH = './js/modules/vellum-client-profile.js';
const VELLUM_CLIENT_PROFILE_HASH = VELLUM_BUILD.assets && VELLUM_BUILD.assets['js/modules/vellum-client-profile.js'];
importScripts(VELLUM_CLIENT_PROFILE_PATH + (VELLUM_CLIENT_PROFILE_HASH ? '?v=' + VELLUM_CLIENT_PROFILE_HASH.slice(0, 12) : ''));
const VELLUM_UPGRADE_RUNTIME_PATH = './js/workers/vellum-sw-upgrade.js';
const VELLUM_UPGRADE_RUNTIME_HASH = VELLUM_BUILD.assets && VELLUM_BUILD.assets['js/workers/vellum-sw-upgrade.js'];
importScripts(VELLUM_UPGRADE_RUNTIME_PATH + (VELLUM_UPGRADE_RUNTIME_HASH ? '?v=' + VELLUM_UPGRADE_RUNTIME_HASH.slice(0, 12) : ''));

const CACHE_NAME = 'vellumos-' + VELLUM_BUILD.id;
const DEFAULT_RUNTIME_CACHE_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MOBILE_SHARE_CACHE_NAME = 'vellumos-mobile-share-v1';
const MOBILE_SHARE_PATH = '/__mobile-share/';
const MOBILE_SHARE_MAX_FILE_BYTES = 12 * 1024 * 1024;
const MOBILE_SHARE_MAX_TOTAL_BYTES = 24 * 1024 * 1024;
const MOBILE_SHARE_MAX_FILES = 8;
const RUNTIME_MEDIA_PATH_RE = /\.(?:aac|aif|aiff|alac|ape|au|flac|m4a|m4b|mid|midi|mka|mp3|oga|ogg|opus|ra|wav|weba|wma|3g2|3gp|avi|flv|m2ts|m4v|mkv|mov|mp4|mpeg|mpg|mts|ogv|ts|vob|webm|wmv|m3u8|mpd)$/i;
const RUNTIME_MEDIA_CONTENT_TYPE_RE = /^(?:audio\/|video\/|application\/(?:ogg|dash\+xml|mpegurl|x-mpegurl|vnd\.apple\.mpegurl|vnd\.rn-realmedia))/i;

function getVellumClientProfile() {
    try {
        if (self.VellumClientProfile && typeof self.VellumClientProfile.getSnapshot === 'function') {
            return self.VellumClientProfile.getSnapshot();
        }
    } catch (_error) {}
    return { mode: 'standard', constrained: false, budgets: {} };
}

function getVellumClientBudgets() {
    const profile = getVellumClientProfile();
    return profile && profile.budgets && typeof profile.budgets === 'object'
        ? profile.budgets
        : {};
}

function runtimeResponseByteLength(response) {
    const raw = response && response.headers && response.headers.get('content-length');
    if (raw == null || raw === '') return null;
    const size = Number(raw);
    return isFinite(size) && size >= 0 ? Math.floor(size) : null;
}

function isRuntimeMediaResponse(request, response) {
    const destination = String(request && request.destination || '').toLowerCase();
    if (destination === 'audio' || destination === 'video') return true;
    let pathname = '';
    try { pathname = new URL(request.url).pathname; } catch (_error) {}
    if (RUNTIME_MEDIA_PATH_RE.test(pathname)) return true;
    const contentType = String(response && response.headers && response.headers.get('content-type') || '')
        .trim().toLowerCase();
    if (RUNTIME_MEDIA_CONTENT_TYPE_RE.test(contentType)) return true;
    const contentDisposition = String(response && response.headers && response.headers.get('content-disposition') || '')
        .toLowerCase();
    return RUNTIME_MEDIA_PATH_RE.test(contentDisposition.split(/[?#]/)[0].replace(/["']/g, ''));
}

function shouldCacheRuntimeResponse(request, response) {
    if (!response || response.status !== 200 || (response.type !== 'basic' && response.type !== 'cors')) {
        return false;
    }
    if (isRuntimeMediaResponse(request, response)) return false;
    const cacheControl = String(response.headers && response.headers.get('cache-control') || '').toLowerCase();
    const contentDisposition = String(response.headers && response.headers.get('content-disposition') || '').toLowerCase();
    if (cacheControl.indexOf('no-store') !== -1 || cacheControl.indexOf('private') !== -1) return false;
    if (contentDisposition.indexOf('attachment') !== -1) return false;
    const budgets = getVellumClientBudgets();
    const contentLength = runtimeResponseByteLength(response);
    const configuredLimit = Number(budgets.runtimeCacheMaxResponseBytes);
    const responseLimit = isFinite(configuredLimit) && configuredLimit > 0
        ? configuredLimit
        : DEFAULT_RUNTIME_CACHE_MAX_RESPONSE_BYTES;
    const configuredTotalLimit = Number(budgets.runtimeCacheMaxBytes);
    if (isFinite(configuredTotalLimit) && configuredTotalLimit > 0 && contentLength === null) return false;
    if (contentLength !== null && contentLength > responseLimit) return false;
    if (isFinite(configuredTotalLimit) && configuredTotalLimit > 0 &&
        contentLength !== null && contentLength > configuredTotalLimit) return false;
    return true;
}

// Do not rewrite fetch responses in the service worker. A legacy room-export
// workaround inspected response bodies globally and could mistake the VellumOS
// HTML document for its own error signature during a room-link navigation.
self.__vellumIntegrityFetch = typeof self.fetch === 'function' ? self.fetch.bind(self) : null;
self.__vellumRoomManifestSwFetchPatched = 'disabled-3.0.0';
// Keep the transactional install focused on the boot shell. References from
// index.html are added by the build generator; app payloads cache on demand.
const urlsToCache = [
    './',
    './index.html',
    './js/generated/vellum-build.js',
    './js/modules/vellum-storage-bootstrap.js',
    './css/release-notes.css',
    './js/modules/release-notes.js',
    './js/modules/vellum-client-profile.js',
    './js/modules/vellum-pi-window-policy.js',
    './js/modules/vellum-pi-diagnostics.js',
    './js/workers/vellum-sw-upgrade.js',
    './js/modules/vellum-mobile-shell.js',
    './js/modules/vellum-app-crash-isolation.js',
    './js/modules/vellum-mobile-capabilities.js',
    './js/modules/vellum-lazy-features.js',
    './js/modules/vellum-diagnostics.js',
    './js/modules/vellum-app-resource-manager.js',
    './js/ui/window-manager/task-manager-resource-controls.js',
    './js/modules/vellum-lifecycle.js',
    './js/ui/window-manager/window-lifecycle.js',
    './js/modules/vellum-sync-service.js',
    './js/modules/vellum-resume-coordinator.js',
    './js/modules/vellum-ipc-bus.js',
    './js/ui/window-manager.js',
    './js/modules/vellum-instance-coordinator.js',
    './js/modules/vellum-safe-startup.js',
    './js/features/vellum-screensaver.js',
    './js/features/vellum-notepad.js',
    './js/modules/vellum-content-security.js',
    './js/modules/vellum-app-permissions.js',
    './js/modules/vellum-app-registry.js',
    './js/modules/vellum-health.js'
];

function postSwDiagnostic(kind, details) {
    try {
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(clientList) {
            (clientList || []).forEach(function(client) {
                try {
                    client.postMessage({
                        type: 'vellumos-sw-diagnostic',
                        kind: String(kind || 'event'),
                        details: details || {},
                        ts: Date.now()
                    });
                } catch (_err) {}
            });
        });
    } catch (_err) {}
}

function postUpgradeDiagnostic(kind, details) {
    postSwDiagnostic(kind, details);
    if ((kind !== 'runtime-cache-reset' && kind !== 'runtime-cache-error') || !(details && details.error)) {
        return;
    }
    reportClientStoragePressure({
        name: String(details.error.name || ''),
        message: String(details.error.message || '')
    }, String(details.reason || kind));
}

const initialClientBudgets = getVellumClientBudgets();
const upgradeRuntime = self.VellumSwUpgrade.create({
    build: VELLUM_BUILD,
    scopeUrl: self.registration.scope,
    caches: self.caches,
    fetch: self.__vellumIntegrityFetch || self.fetch.bind(self),
    crypto: self.crypto,
    Request: self.Request,
    Response: self.Response,
    notify: postUpgradeDiagnostic,
    runtimeCacheMaxEntries: initialClientBudgets.runtimeCacheMaxEntries,
    runtimeCacheTargetEntries: initialClientBudgets.runtimeCacheTargetEntries,
    runtimeCacheMaintenanceEvery: initialClientBudgets.runtimeCacheMaintenanceEvery,
    runtimeCacheMaxBytes: initialClientBudgets.runtimeCacheMaxBytes,
    runtimeCacheTargetBytes: initialClientBudgets.runtimeCacheTargetBytes
});
const vellumClientProfileReady = Promise.resolve(self.VellumClientProfileReady || getVellumClientProfile()).then((profile) => {
    const budgets = profile && profile.budgets || getVellumClientBudgets();
    upgradeRuntime.configureRuntimeCache(budgets);
    postSwDiagnostic('client-profile', {
        mode: String(profile && profile.mode || 'standard'),
        reasons: Array.isArray(profile && profile.reasons) ? profile.reasons.slice(0, 12) : [],
        budgets: budgets
    });
    // Housekeeping must not hold installation or control messages hostage.
    // Runtime caches are maintained after the activated client reports health.
    return profile || getVellumClientProfile();
}).catch(() => getVellumClientProfile());

function reportClientStoragePressure(error, operation) {
    const name = String(error && error.name || '');
    const message = String(error && error.message || error || '');
    const normalized = (name + ' ' + message).toLowerCase();
    const pressureKind = normalized.indexOf('operation too large') !== -1
        ? 'cache-operation-too-large'
        : (normalized.indexOf('quota') !== -1 || normalized.indexOf('exceeded') !== -1
            ? 'storage-quota-error'
            : '');
    if (!pressureKind) return null;

    let profile = getVellumClientProfile();
    try {
        if (self.VellumClientProfile && typeof self.VellumClientProfile.reportPressure === 'function') {
            profile = self.VellumClientProfile.reportPressure(pressureKind, {
                operation: String(operation || ''),
                name: name,
                message: message.slice(0, 500)
            }) || profile;
        }
    } catch (_error) {}
    upgradeRuntime.configureRuntimeCache(profile && profile.budgets || getVellumClientBudgets());
    if (Number(profile && profile.budgets && profile.budgets.runtimeCacheMaxBytes) > 0) {
        upgradeRuntime.maintainRuntimeCache({ force: true }).catch(function () {});
    }
    postSwDiagnostic('client-storage-pressure', {
        pressureKind: pressureKind,
        operation: String(operation || ''),
        name: name,
        message: message.slice(0, 500),
        mode: String(profile && profile.mode || 'standard')
    });
    return profile;
}

function installForClientProfile(profileInput, retried) {
    const profile = profileInput || getVellumClientProfile();
    const budgets = profile && profile.budgets || getVellumClientBudgets();
    upgradeRuntime.configureRuntimeCache(budgets);
    return upgradeRuntime.install({
        concurrency: retried
            ? 1
            : (Number(budgets.serviceWorkerInstallConcurrency) || 6)
    }).catch((error) => {
        const adjustedProfile = reportClientStoragePressure(error, 'service-worker-install');
        if (!adjustedProfile || retried) throw error;
        return upgradeRuntime.handleRuntimeCacheError(error, 'install-storage-pressure')
            .then(() => upgradeRuntime.trimRegenerableCaches().catch(() => null))
            .then(() => installForClientProfile(adjustedProfile, true));
    });
}

function replyToSwMessage(event, payload) {
    const target = event && event.ports && event.ports[0]
        ? event.ports[0]
        : event && event.source;
    if (!target || typeof target.postMessage !== 'function') return;
    try {
        target.postMessage(payload);
    } catch (_err) {}
}

function mobileShareUrl(relativePath) {
    return new URL('./__mobile-share/' + String(relativePath || '').replace(/^\/+/, ''), self.registration.scope).href;
}

function normalizeMobileShareId(value) {
    const id = String(value || '').trim();
    return /^[a-z0-9-]{6,120}$/i.test(id) ? id : '';
}

async function readMobileShareIndex(cache) {
    try {
        const response = await cache.match(mobileShareUrl('index.json'));
        if (!response) return [];
        const parsed = await response.json();
        return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
    } catch (_error) {
        return [];
    }
}

async function deleteMobileShare(shareId, fileCount, cacheOverride) {
    const id = normalizeMobileShareId(shareId);
    if (!id) return false;
    const cache = cacheOverride || await caches.open(MOBILE_SHARE_CACHE_NAME);
    const count = Math.max(0, Math.min(MOBILE_SHARE_MAX_FILES, Number(fileCount) || 0));
    const deletions = [cache.delete(mobileShareUrl(id + '/manifest.json'))];
    for (let index = 0; index < count; index += 1) {
        deletions.push(cache.delete(mobileShareUrl(id + '/file-' + index)));
    }
    await Promise.all(deletions);
    const records = (await readMobileShareIndex(cache)).filter((entry) => entry && entry.id !== id);
    await cache.put(mobileShareUrl('index.json'), new Response(JSON.stringify(records), {
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
    }));
    return true;
}

async function storeMobileShareRequest(request) {
    const form = await request.formData();
    const shareId = 'share-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9);
    const rawFiles = form.getAll('media').filter((value) => (
        value && typeof value.arrayBuffer === 'function' && /^image\//i.test(String(value.type || ''))
    ));
    let totalBytes = 0;
    const acceptedFiles = [];
    rawFiles.slice(0, MOBILE_SHARE_MAX_FILES).forEach((file) => {
        const size = Math.max(0, Number(file.size) || 0);
        if (size > MOBILE_SHARE_MAX_FILE_BYTES || totalBytes + size > MOBILE_SHARE_MAX_TOTAL_BYTES) return;
        totalBytes += size;
        acceptedFiles.push(file);
    });

    const cache = await caches.open(MOBILE_SHARE_CACHE_NAME);
    const fileMetadata = [];
    for (let index = 0; index < acceptedFiles.length; index += 1) {
        const file = acceptedFiles[index];
        const type = String(file.type || 'application/octet-stream').slice(0, 120);
        const name = String(file.name || ('shared-image-' + (index + 1))).replace(/[\r\n]/g, ' ').slice(0, 180);
        await cache.put(mobileShareUrl(shareId + '/file-' + index), new Response(file, {
            headers: { 'content-type': type, 'cache-control': 'no-store' }
        }));
        fileMetadata.push({
            name: name,
            type: type,
            size: Math.max(0, Number(file.size) || 0),
            lastModified: Math.max(0, Number(file.lastModified) || 0)
        });
    }

    const manifest = {
        version: 1,
        id: shareId,
        createdAt: Date.now(),
        title: String(form.get('title') || '').slice(0, 1000),
        text: String(form.get('text') || '').slice(0, 10000),
        url: String(form.get('url') || '').slice(0, 4000),
        files: fileMetadata
    };
    await cache.put(mobileShareUrl(shareId + '/manifest.json'), new Response(JSON.stringify(manifest), {
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
    }));

    const previous = await readMobileShareIndex(cache);
    const next = [{ id: shareId, fileCount: fileMetadata.length, createdAt: manifest.createdAt }]
        .concat(previous.filter((entry) => entry && entry.id !== shareId))
        .slice(0, 8);
    const retainedIds = new Set(next.map((entry) => entry.id));
    for (const stale of previous) {
        if (stale && stale.id && !retainedIds.has(stale.id)) {
            await deleteMobileShare(stale.id, stale.fileCount, cache);
        }
    }
    await cache.put(mobileShareUrl('index.json'), new Response(JSON.stringify(next), {
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
    }));

    const launchUrl = new URL('./index.html', self.registration.scope);
    launchUrl.searchParams.set('vellum_mobile_share', shareId);
    return Response.redirect(launchUrl.href, 303);
}

self.addEventListener('install', (event) => {
    // A rejected install leaves the currently active worker and cache untouched.
    event.waitUntil(vellumClientProfileReady.then((profile) => installForClientProfile(profile, false)));
});

self.addEventListener('message', (event) => {
    const data = event && event.data || {};
    const clientId = event && event.source && event.source.id || '';
    let operation = null;

    if (data.type === 'SKIP_WAITING') {
        const activation = upgradeRuntime.isCandidateReady().then((ready) => {
            if (!ready) throw new Error('VellumOS candidate cache is not verified');
            const lifecycle = self.skipWaiting();
            // The browser owns activation; its promise must not retain the
            // very message event that asks this worker to become active.
            Promise.resolve(lifecycle).catch((error) => (
                upgradeRuntime.failActivationRequest(error)
            )).catch((error) => postSwDiagnostic('upgrade-request-error', {
                message: String(error && error.message || error || 'Activation request failed')
            }));
            replyToSwMessage(event, {
                ok: true,
                type: data.type,
                result: {
                    accepted: true,
                    buildId: VELLUM_BUILD.id
                }
            });
        }).catch((error) => {
            replyToSwMessage(event, {
                ok: false,
                type: data.type,
                error: error && error.message ? error.message : String(error || 'Unknown error')
            });
            throw error;
        });
        if (event.waitUntil) event.waitUntil(activation);
        return;
    } else if (data.type === 'CLAIM_CLIENTS') {
        operation = self.clients.claim();
    } else if (data.type === 'WARM_PRECACHE' || data.type === 'GET_UPGRADE_STATUS') {
        operation = upgradeRuntime.getStatus().then((status) => {
            return Object.assign({}, status || {}, { clientProfile: getVellumClientProfile() });
        });
    } else if (data.type === 'CLIENT_BUILD') {
        operation = upgradeRuntime.markClientBuild(clientId, data.buildId);
    } else if (data.type === 'CLIENT_BOOT_OK') {
        operation = upgradeRuntime.markHealthy(data.buildId, clientId);
    } else if (data.type === 'ROLLBACK_TO_PREVIOUS') {
        operation = upgradeRuntime.rollback(data.reason || 'manual-client-request', {
            requestedBy: clientId
        });
    } else if (data.type === 'RETRY_BUILD') {
        operation = upgradeRuntime.retryCurrentBuild();
    } else if (data.type === 'TRIM_REGENERABLE_CACHES') {
        operation = upgradeRuntime.trimRegenerableCaches();
    } else if (data.type === 'DELETE_MOBILE_SHARE') {
        operation = deleteMobileShare(data.shareId, data.fileCount);
    }

    if (!operation) return;
    const handled = Promise.resolve(operation).then((result) => {
        replyToSwMessage(event, { ok: true, type: data.type, result: result || null });
        return result;
    }).catch((error) => {
        replyToSwMessage(event, {
            ok: false,
            type: data.type,
            error: error && error.message ? error.message : String(error || 'Unknown error')
        });
        throw error;
    });
    if (event.waitUntil) event.waitUntil(handled);
});

function openVfsDb() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open('coc_vfs');
        req.onsuccess = () => {
            const db = req.result;
            db.onversionchange = () => db.close();
            resolve(db);
        };
        req.onerror = () => reject(req.error);
    });
}

let contentDbPromise = null;

function openContentDb() {
    if (contentDbPromise) return contentDbPromise;
    contentDbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open('vellum_content_store', 1);
        req.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains('content_blobs')) {
                const store = db.createObjectStore('content_blobs', { keyPath: 'hash' });
                store.createIndex('byLastAccessed', 'lastAccessed', { unique: false });
            }
            if (!db.objectStoreNames.contains('asset_downloads')) {
                db.createObjectStore('asset_downloads', { keyPath: 'id' });
            }
            if (!db.objectStoreNames.contains('asset_chunks')) {
                const store = db.createObjectStore('asset_chunks', { keyPath: 'id' });
                store.createIndex('byDownloadId', 'downloadId', { unique: false });
            }
        };
        req.onsuccess = () => {
            const db = req.result;
            db.onversionchange = () => {
                db.close();
                contentDbPromise = null;
            };
            resolve(db);
        };
        req.onerror = () => {
            contentDbPromise = null;
            reject(req.error);
        };
    });
    return contentDbPromise;
}

function readContentEntry(hash) {
    return openContentDb().then((db) => new Promise((resolve) => {
        const tx = db.transaction('content_blobs', 'readonly');
        const req = tx.objectStore('content_blobs').get(hash);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
    }));
}

function putContentEntry(record) {
    return openContentDb().then((db) => new Promise((resolve, reject) => {
        const tx = db.transaction('content_blobs', 'readwrite');
        tx.objectStore('content_blobs').put(record);
        tx.oncomplete = () => resolve(record);
        tx.onerror = () => reject(tx.error || new Error('Content store write failed'));
    }));
}

async function recoverContentEntry(hash, sourceUrl) {
    if (!sourceUrl || !self.crypto || !self.crypto.subtle) return null;
    let parsed;
    try {
        parsed = new URL(String(sourceUrl), self.location.href);
    } catch (_error) {
        return null;
    }
    if (!/^https?:$/.test(parsed.protocol) || parsed.pathname.includes('/_content/')) return null;
    const response = await fetch(new Request(parsed.href, {
        cache: 'no-store',
        mode: 'cors',
        credentials: parsed.origin === self.location.origin ? 'same-origin' : 'omit'
    }));
    if (!response.ok) return null;
    const blob = await response.blob();
    const digest = await self.crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    const actualHash = 'sha256:' + Array.from(new Uint8Array(digest))
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('');
    if (actualHash !== hash) return null;
    return putContentEntry({
        hash: hash,
        data: blob,
        size: blob.size,
        mimeType: blob.type || response.headers.get('content-type') || 'application/octet-stream',
        created: Date.now(),
        lastAccessed: Date.now(),
        owners: ['recovered:' + parsed.href.substring(0, 220)]
    });
}

function readVfsEntry(db, path) {
    return new Promise((resolve) => {
        const tx = db.transaction(['metadata', 'blobs'], 'readonly');
        const metaReq = tx.objectStore('metadata').get(path);
        metaReq.onsuccess = () => {
            const meta = metaReq.result;
            if (!meta || meta.isDir) {
                resolve(null);
                return;
            }
            const blobReq = tx.objectStore('blobs').get(path);
            blobReq.onsuccess = () => {
                const blobRecord = blobReq.result || null;
                const contentHash = String(
                    blobRecord && blobRecord.contentHash || meta.contentHash || ''
                ).trim().toLowerCase();
                if (/^sha256:[a-f0-9]{64}$/.test(contentHash)) {
                    readContentEntry(contentHash).then((contentRecord) => {
                        resolve(contentRecord && contentRecord.data != null
                            ? { meta: meta, data: contentRecord.data }
                            : null);
                    }).catch(() => resolve(null));
                    return;
                }
                resolve(blobRecord ? { meta: meta, data: blobRecord.data } : null);
            };
            blobReq.onerror = () => resolve(null);
        };
        metaReq.onerror = () => resolve(null);
    });
}

function normalizeToBlob(data, mimeType) {
    if (data instanceof Blob) {
        if (mimeType && mimeType !== data.type) {
            return data.slice(0, data.size, mimeType);
        }
        return data;
    }
    if (typeof data === 'string') {
        return new Blob([data], { type: mimeType || 'application/octet-stream' });
    }
    if (data instanceof ArrayBuffer) {
        return new Blob([data], { type: mimeType || 'application/octet-stream' });
    }
    if (ArrayBuffer.isView(data)) {
        return new Blob([data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)], { type: mimeType || 'application/octet-stream' });
    }
    return new Blob([data], { type: mimeType || 'application/octet-stream' });
}

function rootToMirrorCacheId(rootPath) {
    return String(rootPath || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '').replace(/[^a-zA-Z0-9._-]+/g, '_');
}

function buildMirrorCachePath(rootPath, relPath) {
    var normalizedRoot = String(rootPath || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    var normalizedRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
    var cacheId = rootToMirrorCacheId(normalizedRoot);
    if (!cacheId) return '';
    return normalizedRel ? '.mirror-cache/mounts/' + cacheId + '/' + normalizedRel : '.mirror-cache/mounts/' + cacheId;
}

function buildBlobResponse(blob, request) {
    const mimeType = blob.type || 'application/octet-stream';
    const headers = isolatedContentHeaders({
        'Content-Type': mimeType,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store'
    });
    const rangeHeader = request && request.headers ? request.headers.get('range') : '';
    if (!rangeHeader) {
        headers['Content-Length'] = String(blob.size || 0);
        return new Response(blob, { status: 200, headers: headers });
    }
    const match = String(rangeHeader || '').match(/bytes=(\d*)-(\d*)/i);
    if (!match) {
        headers['Content-Range'] = 'bytes */' + String(blob.size || 0);
        return new Response(null, { status: 416, headers: headers });
    }
    const size = Number(blob.size || 0) || 0;
    let start = match[1] === '' ? 0 : Number(match[1]);
    let end = match[2] === '' ? size - 1 : Number(match[2]);
    if (!isFinite(start)) start = 0;
    if (!isFinite(end)) end = size - 1;
    if (match[1] === '' && match[2] !== '') {
        const suffixLength = Number(match[2]) || 0;
        start = Math.max(0, size - suffixLength);
        end = size - 1;
    }
    start = Math.max(0, Math.min(start, Math.max(0, size - 1)));
    end = Math.max(start, Math.min(end, Math.max(0, size - 1)));
    if (start >= size) {
        headers['Content-Range'] = 'bytes */' + String(size);
        return new Response(null, { status: 416, headers: headers });
    }
    const chunk = blob.slice(start, end + 1, mimeType);
    headers['Content-Length'] = String(end - start + 1);
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
    return new Response(chunk, { status: 206, headers: headers });
}

function isolatedContentHeaders(headersInput) {
    const headers = headersInput || {};
    headers['X-Content-Type-Options'] = 'nosniff';
    headers['Content-Security-Policy'] = [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "media-src 'self' blob:",
        "font-src 'self' data:",
        "connect-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'self'",
        "worker-src 'none'",
        "sandbox allow-scripts allow-modals allow-downloads"
    ].join('; ');
    return headers;
}

function appPackageAssetHeaders(relPath, mimeType) {
    const normalized = String(relPath || '').toLowerCase();
    const headers = isolatedContentHeaders({
        'Content-Type': mimeType || 'application/octet-stream',
        'Cache-Control': 'no-store'
    });
    if (normalized.endsWith('.json.br')) {
        headers['Content-Type'] = 'application/json; charset=utf-8';
        headers['Content-Encoding'] = 'br';
        headers['Vary'] = 'Accept-Encoding';
    }
    return headers;
}

function readVfsJson(db, path) {
    return readVfsEntry(db, path).then((entry) => {
        if (!entry || entry.data == null) return null;
        try {
            const text = typeof entry.data === 'string' ? entry.data : new TextDecoder('utf-8').decode(entry.data);
            return JSON.parse(text);
        } catch (e) {
            return null;
        }
    });
}

function isAppStoreLogicalPath(path) {
    const normalized = String(path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    return normalized === 'system/app-store' || normalized.indexOf('system/app-store/') === 0;
}

function buildAppStoreCachePath(path) {
    const normalized = String(path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!isAppStoreLogicalPath(normalized)) return '';
    const relPart = normalized === 'system/app-store'
        ? ''
        : normalized.substring('system/app-store/'.length);
    return buildMirrorCachePath('system/app-store', relPart);
}

function readVfsEntryWithCacheFallback(db, path) {
    return readVfsEntry(db, path).then((entry) => {
        if (entry || !isAppStoreLogicalPath(path)) return entry;
        const cachePath = buildAppStoreCachePath(path);
        if (!cachePath) return null;
        return readVfsEntry(db, cachePath).then((cacheEntry) => {
            if (!cacheEntry) return null;
            return {
                meta: Object.assign({}, cacheEntry.meta || {}, {
                    path: String(path || ''),
                    name: String(path || '').split('/').pop() || '',
                    parentPath: String(path || '').split('/').slice(0, -1).join('/')
                }),
                data: cacheEntry.data
            };
        });
    });
}

function readVfsJsonWithCacheFallback(db, path) {
    return readVfsEntryWithCacheFallback(db, path).then((entry) => {
        if (!entry || entry.data == null) return null;
        try {
            const text = typeof entry.data === 'string' ? entry.data : new TextDecoder('utf-8').decode(entry.data);
            return JSON.parse(text);
        } catch (e) {
            return null;
        }
    });
}

function resolveManifestResourceUrl(manifestUrl, resourceUrl) {
    const raw = String(resourceUrl || '').trim();
    if (!raw) return '';
    try {
        const base = new URL(String(manifestUrl || ''), self.location.href);
        return String(new URL(raw, base).href || raw);
    } catch (e) {
        return raw;
    }
}

async function tryFetchMissingPackagedAppFile(relPart) {
    const segments = String(relPart || '').split('/').filter(Boolean);
    if (segments.length < 2) return null;
    const appId = decodeURIComponent(segments[0] || '');
    const relPath = segments.slice(1).join('/');
    if (!appId || !relPath) return null;

    try {
        const db = await openVfsDb();
        const registry = await readVfsJsonWithCacheFallback(db, 'system/app-store/_registry.json');
        if (!Array.isArray(registry)) return null;
        const installedApp = registry.find((entry) => String(entry && entry.id || '') === appId);
        if (!(installedApp && installedApp.manifestUrl)) return null;

        const manifestResp = await fetch(new Request(resolveManifestResourceUrl(self.location.href, installedApp.manifestUrl), { cache: 'no-cache' }));
        if (!manifestResp.ok) return null;
        const manifest = await manifestResp.json();
        if (!(manifest && manifest.package && manifest.package.baseUrl && Array.isArray(manifest.package.files))) return null;
        if (manifest.package.files.indexOf(relPath) === -1) return null;

        const packageBase = resolveManifestResourceUrl(installedApp.manifestUrl, manifest.package.baseUrl).replace(/\/$/, '') + '/';
        const packageResp = await fetch(new Request(packageBase + relPath, { cache: 'no-cache' }));
        if (!packageResp.ok) return null;
        return packageResp;
    } catch (e) {
        return null;
    }
}

// Fetch event - network first for JS/HTML/CSS, cache first for images
self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);

    if (url.origin === self.location.origin && event.request.method === 'POST' && /\/mobile-share-target\/?$/i.test(url.pathname)) {
        event.respondWith(storeMobileShareRequest(event.request).catch(() => {
            const fallbackUrl = new URL('./index.html', self.registration.scope);
            fallbackUrl.searchParams.set('vellum_mobile_share_error', '1');
            return Response.redirect(fallbackUrl.href, 303);
        }));
        return;
    }

    if (url.origin === self.location.origin && event.request.method === 'GET' && url.pathname.includes(MOBILE_SHARE_PATH)) {
        event.respondWith(caches.open(MOBILE_SHARE_CACHE_NAME).then((cache) => (
            cache.match(event.request).then((response) => response || new Response('Shared item not found', {
                status: 404,
                statusText: 'Not Found'
            }))
        )));
        return;
    }

    // Let the browser handle cross-origin requests directly.
    // This avoids breaking embedded external pages (e.g., browser iframe).
    if (url.origin !== self.location.origin || event.request.method !== 'GET') {
        return;
    }

    // A lobby launch must never wait on a damaged or oversized CacheStorage
    // database. The fresh document can repair/rebuild caches after it opens.
    const isLobbyLaunchNavigation = event.request.mode === 'navigate' && (
        url.searchParams.get('_tsimOperationAck') === 'load' ||
        url.searchParams.has('_tsimSwRecovery')
    );
    if (isLobbyLaunchNavigation) {
        event.respondWith(
            fetch(new Request(event.request, { cache: 'no-store' }))
                .catch(() => new Response('VellumOS launch failed', {
                    status: 503,
                    statusText: 'Service Unavailable'
                }))
        );
        return;
    }

    const isBrowserLocalContentRequest = url.pathname.includes('/_content/')
        || url.pathname.includes('/_vfs/')
        || url.pathname.includes('/_vfsu/')
        || url.pathname.includes('/_homeu/');
    const isDynamicServerRequest = !isBrowserLocalContentRequest && (
        event.request.cache === 'no-store'
        || url.pathname.indexOf('/api/') === 0
        || url.pathname === '/terning.html'
        || url.pathname.indexOf('/sheet-sync/') !== -1
        || url.searchParams.has('kom')
        || url.searchParams.has('terning')
    );
    if (isDynamicServerRequest) {
        event.respondWith(
            fetch(new Request(event.request, { cache: 'no-store' }))
                .catch(() => new Response('Offline', { status: 503, statusText: 'Service Unavailable' }))
        );
        return;
    }

    if (/(?:^|\/|-)room-manifest\.json$/i.test(url.pathname) || /(?:^|\/)latest-room-manifest\.json$/i.test(url.pathname)) {
        event.respondWith(
            fetch(new Request(event.request, { cache: 'no-store' }))
                .catch(() => new Response('Offline', { status: 503, statusText: 'Service Unavailable' }))
        );
        return;
    }

    if (url.pathname.includes('/_content/')) {
        event.respondWith((function() {
            const contentIdx = url.pathname.indexOf('/_content/');
            const contentPart = url.pathname.slice(contentIdx + '/_content/'.length);
            const hashHex = String(contentPart.split('/')[0] || '').trim().toLowerCase();
            if (!/^[a-f0-9]{64}$/.test(hashHex)) {
                return Promise.resolve(new Response('Invalid content hash', {
                    status: 400,
                    statusText: 'Bad Request'
                }));
            }
            const hash = 'sha256:' + hashHex;
            const sourceUrl = String(url.searchParams.get('source') || '').trim();
            return readContentEntry(hash).then((record) => {
                if (record && record.data != null) return record;
                return recoverContentEntry(hash, sourceUrl);
            }).then((record) => {
                if (!record || record.data == null) {
                    return new Response('Content not found: ' + hash, {
                        status: 404,
                        statusText: 'Not Found'
                    });
                }
                const blob = normalizeToBlob(
                    record.data,
                    record.mimeType || 'application/octet-stream'
                );
                return buildBlobResponse(blob, event.request);
            }).catch((error) => new Response(
                'Content store error: ' + (error && error.message ? error.message : 'unknown'),
                { status: 500, statusText: 'Internal Server Error' }
            ));
        })());
        return;
    }

    // Serve locally installed app packages from the VFS (coc_vfs IndexedDB).
    // Apps are stored at VFS path system/app-store/{appId}/{relPath}.
    // URL pattern: {swScope}_vfs/{appId}/{relPath} — SW maps to VFS path.
    if (url.pathname.includes('/_vfs/') || url.pathname.includes('/_vfsu/')) {
        event.respondWith((function() {
            var relPart = '';
            if (url.pathname.includes('/_vfsu/')) {
                var vfsUserIdx = url.pathname.indexOf('/_vfsu/');
                var ownerScopedPart = url.pathname.slice(vfsUserIdx + '/_vfsu/'.length).split('?')[0];
                var ownerScopedSegments = ownerScopedPart.split('/').filter(Boolean);
                relPart = ownerScopedSegments.length >= 2 ? ownerScopedSegments.slice(1).join('/') : '';
            } else {
                var vfsIdx = url.pathname.indexOf('/_vfs/');
                // relPart = "{appId}/{relPath}", e.g. "app_123/css/style.css"
                relPart = url.pathname.slice(vfsIdx + '/_vfs/'.length).split('?')[0];
            }
            if (!relPart) {
                return Promise.resolve(new Response('Invalid app package path', { status: 400, statusText: 'Bad Request' }));
            }
            var vfsPath = 'system/app-store/' + relPart;

            return openVfsDb().then(function(db) {
                if (/\.json\.br$/i.test(relPart)) {
                    return tryFetchMissingPackagedAppFile(relPart).then(function(fallbackResponse) {
                        if (fallbackResponse) return { networkResponse: fallbackResponse };
                        return readVfsEntryWithCacheFallback(db, vfsPath);
                    });
                }
                return readVfsEntryWithCacheFallback(db, vfsPath);
            }).then(function(result) {
                if (result && result.networkResponse) return result.networkResponse;
                if (!result || result.data == null) {
                    return tryFetchMissingPackagedAppFile(relPart).then(function(fallbackResponse) {
                        if (fallbackResponse) return fallbackResponse;
                        return new Response('App file not found in VFS: ' + vfsPath, { status: 404, statusText: 'Not Found' });
                    });
                }
                return new Response(result.data, {
                    status: 200,
                    headers: appPackageAssetHeaders(
                        relPart,
                        result.meta.mimeType || 'application/octet-stream'
                    )
                });
            }).catch(function(e) {
                return new Response('VFS error: ' + e.message, { status: 500 });
            });
        })());
        return;
    }

    if (url.pathname.includes('/_homeu/')) {
        event.respondWith((function() {
            var homeIdx = url.pathname.indexOf('/_homeu/');
            var homePart = url.pathname.slice(homeIdx + '/_homeu/'.length).split('?')[0];
            var segments = homePart.split('/').filter(Boolean);
            if (segments.length < 2) {
                return Promise.resolve(new Response('Invalid home path', { status: 400, statusText: 'Bad Request' }));
            }
            var owner = '';
            var relPart = '';
            try {
                owner = decodeURIComponent(segments[0] || '');
            } catch (e) {
                owner = segments[0] || '';
            }
            try {
                relPart = segments.slice(1).map(function(segment) { return decodeURIComponent(segment); }).join('/');
            } catch (e) {
                relPart = segments.slice(1).join('/');
            }
            owner = String(owner || '').replace(/[^a-zA-Z0-9._-]/g, '_');
            relPart = String(relPart || '').replace(/\\/g, '/').replace(/^\/+/, '');
            if (!owner || !relPart) {
                return Promise.resolve(new Response('Invalid home path', { status: 400, statusText: 'Bad Request' }));
            }
            var vfsPath = 'home/' + owner + '/' + relPart;
            postSwDiagnostic('homeu-request', {
                requestPath: url.pathname,
                owner: owner,
                relPath: relPart,
                vfsPath: vfsPath
            });
            return openVfsDb().then(function(db) {
                return readVfsEntry(db, vfsPath);
            }).then(function(result) {
                if (result && result.data != null) {
                    postSwDiagnostic('homeu-hit', {
                        route: 'vfs',
                        vfsPath: vfsPath,
                        size: Number(result.meta && result.meta.size || 0) || 0,
                        mimeType: String(result.meta && result.meta.mimeType || '')
                    });
                    return result;
                }
                var mirrorCachePath = buildMirrorCachePath('home/' + owner, relPart);
                if (!mirrorCachePath) return result;
                return openVfsDb().then(function(db) {
                    return readVfsEntry(db, mirrorCachePath);
                }).then(function(cacheResult) {
                    if (cacheResult && cacheResult.data != null) {
                        postSwDiagnostic('homeu-hit', {
                            route: 'mirror-cache',
                            vfsPath: vfsPath,
                            cachePath: mirrorCachePath,
                            size: Number(cacheResult.meta && cacheResult.meta.size || 0) || 0,
                            mimeType: String(cacheResult.meta && cacheResult.meta.mimeType || '')
                        });
                    }
                    return cacheResult || result;
                });
            }).then(function(result) {
                if (!result || result.data == null) {
                    postSwDiagnostic('homeu-fallback', {
                        route: 'network',
                        vfsPath: vfsPath
                    });
                    return fetch(event.request);
                }
                var blob = normalizeToBlob(result.data, result.meta && result.meta.mimeType ? result.meta.mimeType : 'application/octet-stream');
                postSwDiagnostic('homeu-response', {
                    vfsPath: vfsPath,
                    size: Number(blob && blob.size || 0) || 0,
                    mimeType: String(blob && blob.type || '')
                });
                return buildBlobResponse(blob, event.request);
            }).catch(function(err) {
                postSwDiagnostic('homeu-error', {
                    vfsPath: vfsPath,
                    message: err && err.message ? err.message : String(err || 'unknown')
                });
                return fetch(event.request);
            });
        })());
        return;
    }

    if (event.request.headers && event.request.headers.has('range')) {
        event.respondWith(
            fetch(new Request(event.request, { cache: 'no-store' }))
                .catch(() => new Response('Offline', {
                    status: 503,
                    statusText: 'Service Unavailable'
                }))
        );
        return;
    }

    const isCodeOrDocument = url.pathname.endsWith('.js')
        || url.pathname.endsWith('.html')
        || url.pathname.endsWith('.css')
        || url.pathname.endsWith('.json')
        || event.request.mode === 'navigate';

    event.respondWith((async () => {
        const navigation = event.request.mode === 'navigate';
        const pinned = await upgradeRuntime.matchPinned(event.request, event.clientId, navigation);
        if (pinned.response) {
            if (navigation) {
                await upgradeRuntime.markClientBuild(
                    event.resultingClientId || event.clientId,
                    pinned.buildId
                );
            }
            return pinned.response;
        }

        if (pinned.managed) {
            const recovery = await upgradeRuntime.handlePinnedMiss(pinned);
            if (recovery.rolledBack && navigation) {
                const fallback = await upgradeRuntime.matchPinned(event.request, event.clientId, true);
                if (fallback.response) {
                    await upgradeRuntime.markClientBuild(
                        event.resultingClientId || event.clientId,
                        fallback.buildId
                    );
                    return fallback.response;
                }
            }
            return new Response('VellumOS build cache is incomplete. Reload to use the recovered version.', {
                status: 503,
                statusText: 'Build Cache Incomplete',
                headers: { 'content-type': 'text/plain; charset=utf-8' }
            });
        }

        // Non-build resources are isolated in a runtime cache. They are never
        // written into an immutable, verified build cache.
        const runtimeCache = await caches.open(upgradeRuntime.runtimeCacheName);
        const runtimeCacheUrl = new URL(event.request.url);
        runtimeCacheUrl.search = '';
        runtimeCacheUrl.hash = '';
        const runtimeCacheKey = runtimeCacheUrl.href;
        const matchRuntime = async () => {
            const direct = await runtimeCache.match(runtimeCacheKey);
            if (direct && isRuntimeMediaResponse(event.request, direct)) {
                await runtimeCache.delete(runtimeCacheKey).catch(() => false);
                return null;
            }
            return direct || null;
        };
        const fetchRuntime = async () => {
            const response = await fetch(new Request(event.request, {
                cache: isCodeOrDocument ? 'no-cache' : event.request.cache
            }));
            if (shouldCacheRuntimeResponse(event.request, response)) {
                const cacheWrite = runtimeCache.put(runtimeCacheKey, response.clone())
                    .then(() => upgradeRuntime.maintainRuntimeCache({
                        recordWrite: true,
                        write: {
                            key: runtimeCacheKey,
                            size: runtimeResponseByteLength(response)
                        }
                    }))
                    .catch((cacheError) => upgradeRuntime.handleRuntimeCacheError(cacheError, 'runtime-cache-put'));
                try {
                    event.waitUntil(cacheWrite);
                } catch (_waitUntilError) {
                    // respondWith already keeps the worker alive for the active fetch;
                    // the write remains best effort if this browser closes the event early.
                }
            }
            return response;
        };

        try {
            if (isCodeOrDocument) return await fetchRuntime();
            return await matchRuntime() || await fetchRuntime();
        } catch (error) {
            reportClientStoragePressure(error, 'runtime-cache-read');
            let cachedResponse = null;
            try {
                cachedResponse = await matchRuntime();
            } catch (cacheError) {
                await upgradeRuntime.handleRuntimeCacheError(cacheError, 'runtime-cache-read-fallback');
            }
            return cachedResponse || new Response('Offline', {
                status: 503,
                statusText: 'Service Unavailable'
            });
        }
    })());
});

// Activation only changes the worker and cache. The desktop asks the user
// before activating a waiting worker and performs the controlled reload.
self.addEventListener('activate', (event) => {
    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true })
            .then((clientList) => upgradeRuntime.activate((clientList || []).map((client) => client.id)))
            .then((state) => self.clients.claim().then(() => {
                postUpgradeDiagnostic('upgrade-activated', upgradeRuntime.statusDetails(state));
            }))
    );
});

self.addEventListener('notificationclick', (event) => {
    const data = event && event.notification && event.notification.data || {};
    if (event.notification) event.notification.close();
    const targetUrl = String(data.url || new URL('./index.html', self.registration.scope).href);
    event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
        const targetOrigin = new URL(targetUrl, self.registration.scope).origin;
        const existing = (clientList || []).find((client) => {
            try { return new URL(client.url).origin === targetOrigin; }
            catch (_error) { return false; }
        });
        if (existing) {
            if (typeof existing.navigate === 'function') existing.navigate(targetUrl).catch(() => false);
            return typeof existing.focus === 'function' ? existing.focus() : existing;
        }
        return self.clients.openWindow ? self.clients.openWindow(targetUrl) : null;
    }));
});



























































































