(function () {
    'use strict';

    function trace(stage, details) {
        try {
            if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
                window.__vellumTrace.push('settings-mirror', stage, details || {});
            }
        } catch (e) { }
    }

    var SETTINGS_DIR = 'system/settings';
    var SETTINGS_USERS_DIR = SETTINGS_DIR + '/users';
    var SETTINGS_FILE_NAME = '_appsettings.json';
    var SETTINGS_LEGACY_SHARED_FILE = SETTINGS_DIR + '/' + SETTINGS_FILE_NAME;
    var SETTINGS_REMOTE_DIR = 'appdata/coc/settings';
    var SETTINGS_REMOTE_FILE = SETTINGS_REMOTE_DIR + '/' + SETTINGS_FILE_NAME;
    var SETTINGS_APP_ID = 'settings-mirror';
    var SETTINGS_SCHEMA = 'settings-mirror.v1';
    var FLUSH_DEBOUNCE_MS = 1200;
    var SETTINGS_LOCAL_DIRTY_KEY = '__vellumos_settings_local_dirty__';
    var SETTINGS_DEBUG_TRACE_KEY = '__vellumos_settings_mirror_debug_trace__';
    var SETTINGS_DEBUG_TRACE_LIMIT = 200;
    var NON_INTERACTIVE_VFS_OPTIONS = {
        promptIfMissing: false
    };
    var MIRRORED_EXACT_KEYS = {
        coc_active_room_id: true,
        coc_active_room_state: true,
        coc_default_room_id: true,
        coc_selected_system: true,
        coc_dark_mode: true,
        coc_taskbar_settings: true,
        coc_window_top_settings: true,
        coc_mouse_pointer_settings: true,
        coc_screensaver_settings: true,
        coc_icon_size_settings: true,
        coc_mobile_capabilities: true
    };
    var MIRRORED_PREFIXES = [
        'coc_theme_',
        'coc_wallpaper_settings_',
        'coc_theme_mode_wallpaper_settings_',
        'coc_font_settings_',
        'coc_theme_mode_font_settings_',
        'coc_color_settings_'
    ];

    var _flushTimer = null;
    var _flushInFlight = false;
    var _flushCompletion = null;
    var _flushQueued = false;
    var _storageWrapped = false;
    var _applyingRemote = false;
    var _lastRestoreInfo = null;
    var _activeRefreshPromise = null;

    function getNonInteractiveVfsOptions(debugSource, extras) {
        var out = Object.assign({}, NON_INTERACTIVE_VFS_OPTIONS, {
            debugSource: String(debugSource || 'settings-mirror').trim() || 'settings-mirror'
        });
        if (extras && typeof extras === 'object') {
            Object.keys(extras).forEach(function (key) {
                out[key] = extras[key];
            });
        }
        return out;
    }

    function nowIso() {
        return new Date().toISOString();
    }

    function abbreviate(value, maxLen) {
        var str = String(value === null || value === undefined ? '' : value);
        var limit = Number(maxLen) > 0 ? Number(maxLen) : 160;
        if (str.length <= limit) return str;
        return str.substring(0, limit) + '...[+' + (str.length - limit) + ' chars]';
    }

    function safeParseJson(raw) {
        try {
            return JSON.parse(String(raw || ''));
        } catch (e) {
            return null;
        }
    }

    function summarizeBranding(raw) {
        var parsed = safeParseJson(raw);
        if (!parsed || typeof parsed !== 'object') {
            return abbreviate(raw, 120);
        }
        return {
            browserTitle: String(parsed.browserTitle || '').trim(),
            favicon: abbreviate(parsed.favicon || '', 120),
            startIcon: abbreviate(parsed.startIcon || '', 120),
            splashImage: abbreviate(parsed.splashImage || '', 120),
            systemIcon: abbreviate(parsed.systemIcon || '', 120)
        };
    }

    function summarizeIconPackSettings(raw) {
        var parsed = safeParseJson(raw);
        if (!parsed || typeof parsed !== 'object') {
            return abbreviate(raw, 120);
        }
        var mapping = parsed.iconPack && typeof parsed.iconPack.mapping === 'object' ? parsed.iconPack.mapping : {};
        return {
            name: String(parsed.name || '').trim(),
            basePath: String((parsed.iconPack && parsed.iconPack.basePath) || '').trim(),
            mappingCount: Object.keys(mapping).length
        };
    }

    function summarizeIconPackLibrary(raw) {
        var parsed = safeParseJson(raw);
        if (!parsed || !Array.isArray(parsed)) {
            return { count: 0 };
        }
        return {
            count: parsed.length,
            names: parsed.slice(0, 12).map(function (entry) {
                return String(entry && entry.name || '').trim();
            }).filter(Boolean)
        };
    }

    function summarizeFontSettings(raw) {
        var parsed = safeParseJson(raw);
        if (!parsed || typeof parsed !== 'object') {
            return abbreviate(raw, 120);
        }
        return {
            uiFamily: String(parsed.ui && parsed.ui.fontFamily || '').trim(),
            uiSize: String(parsed.ui && parsed.ui.fontSize || '').trim(),
            sheetFamily: String(parsed.sheet && parsed.sheet.fontFamily || '').trim(),
            sheetSize: String(parsed.sheet && parsed.sheet.fontSize || '').trim(),
            headerFamily: String(parsed.header && parsed.header.fontFamily || '').trim(),
            headerWeight: String(parsed.header && parsed.header.fontWeight || '').trim()
        };
    }

    function summarizeWallpaperSettings(raw) {
        var parsed = safeParseJson(raw);
        if (!parsed || typeof parsed !== 'object') {
            return abbreviate(raw, 120);
        }
        return {
            type: String(parsed.type || '').trim(),
            url: abbreviate(parsed.url || '', 120),
            urlFit: String(parsed.urlFit || '').trim(),
            solidColor: String(parsed.solidColor || '').trim(),
            gradientColor1: String(parsed.gradientColor1 || '').trim(),
            gradientColor2: String(parsed.gradientColor2 || '').trim(),
            serverImageName: String(parsed.serverImageName || '').trim(),
            serverImagePath: String(parsed.serverImagePath || parsed.serverImageCanonicalPath || '').trim(),
            serverFit: String(parsed.serverFit || '').trim()
        };
    }

    function collectPrefixedSummaries(source, prefix, summarizer) {
        var out = {};
        var keys = Object.keys(source || {}).sort().filter(function (key) {
            return String(key || '').indexOf(prefix) === 0;
        });
        keys.forEach(function (key) {
            out[key] = summarizer(source[key]);
        });
        return out;
    }

    function summarizeValues(values) {
        var source = (values && typeof values === 'object') ? values : {};
        return {
            activeRoomId: String(source.coc_active_room_id || '').trim(),
            activeRoomState: abbreviate(source.coc_active_room_state || '', 120),
            defaultRoomId: String(source.coc_default_room_id || '').trim(),
            selectedSystem: String(source.coc_selected_system || '').trim(),
            branding: summarizeBranding(source.coc_theme_branding_settings || ''),
            iconPackSettings: summarizeIconPackSettings(source.coc_theme_icon_pack_settings || ''),
            iconPackLibrary: summarizeIconPackLibrary(source.coc_theme_icon_pack_library || ''),
            fontSettings: collectPrefixedSummaries(source, 'coc_font_settings_', summarizeFontSettings),
            themeModeFontSettings: collectPrefixedSummaries(source, 'coc_theme_mode_font_settings_', summarizeFontSettings),
            wallpaperSettings: collectPrefixedSummaries(source, 'coc_wallpaper_settings_', summarizeWallpaperSettings),
            themeModeWallpaperSettings: collectPrefixedSummaries(source, 'coc_theme_mode_wallpaper_settings_', summarizeWallpaperSettings)
        };
    }

    function readDebugTrace() {
        try {
            var raw = window.localStorage ? window.localStorage.getItem(SETTINGS_DEBUG_TRACE_KEY) : '';
            if (!raw) return [];
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    }

    function writeDebugTrace(entries) {
        try {
            if (!window.localStorage) return;
            window.localStorage.setItem(SETTINGS_DEBUG_TRACE_KEY, JSON.stringify(entries.slice(-SETTINGS_DEBUG_TRACE_LIMIT)));
        } catch (e) {
            // ignore
        }
    }

    function recordDebug(stage, details) {
        var entry = {
            ts: nowIso(),
            stage: String(stage || '').trim() || 'unknown'
        };
        if (details && typeof details === 'object') {
            Object.keys(details).forEach(function (key) {
                entry[key] = details[key];
            });
        }
        var entries = readDebugTrace();
        entries.push(entry);
        writeDebugTrace(entries);
        return entry;
    }

    function getStorage() {
        return window.appStorage || window.localStorage || null;
    }

    function getLocalDirtyInfo() {
        var storage = getStorage();
        if (!storage || typeof storage.getItem !== 'function') return null;
        try {
            var raw = String(storage.getItem(SETTINGS_LOCAL_DIRTY_KEY) || '').trim();
            if (!raw) return null;
            var parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : null;
        } catch (e) {
            return {
                ts: 0,
                reason: 'invalid-dirty-state'
            };
        }
    }

    function markLocalDirty(reasonInput) {
        var storage = getStorage();
        if (!storage || typeof storage.setItem !== 'function') return;
        try {
            storage.setItem(SETTINGS_LOCAL_DIRTY_KEY, JSON.stringify({
                ts: Date.now(),
                reason: String(reasonInput || '').trim() || 'settings-write'
            }));
        } catch (e) {
            // ignore
        }
    }

    function clearLocalDirty() {
        var storage = getStorage();
        if (!storage || typeof storage.removeItem !== 'function') return;
        try {
            storage.removeItem(SETTINGS_LOCAL_DIRTY_KEY);
        } catch (e) {
            // ignore
        }
    }

    function hasVirtualFS() {
        return !!(window.virtualFS && typeof window.virtualFS.read === 'function' && typeof window.virtualFS.write === 'function');
    }

    function getSettingsMirrorUserName() {
        var username = '';
        try {
            if (!username && window.loginManager && typeof window.loginManager.getUsername === 'function') {
                username = String(window.loginManager.getUsername() || '').trim().toLowerCase();
            }
        } catch (e) { /* ignore */ }
        try {
            if (!username && typeof appStorage !== 'undefined' && appStorage && typeof appStorage.getItem === 'function') {
                username = String(appStorage.getItem('coc_login_username') || '').trim().toLowerCase();
            }
        } catch (e2) { /* ignore */ }
        try {
            if (!username && window.userManager && typeof window.userManager.getCurrentUser === 'function') {
                username = String(window.userManager.getCurrentUser() || '').trim().toLowerCase();
            }
        } catch (e3) { /* ignore */ }
        return username.replace(/[\\\/]+/g, '').replace(/[^a-z0-9._-]/gi, '_').trim();
    }

    function getSettingsUserDir() {
        var username = getSettingsMirrorUserName();
        if (!username) return '';
        return SETTINGS_USERS_DIR + '/' + username;
    }

    function getSettingsFilePath() {
        var userDir = getSettingsUserDir();
        if (!userDir) return '';
        return userDir + '/' + SETTINGS_FILE_NAME;
    }

    function hasServerFiles() {
        return !!(
            window.serverFiles &&
            typeof window.serverFiles.downloadFile === 'function' &&
            typeof window.serverFiles.uploadFile === 'function' &&
            typeof window.serverFiles.mkdir === 'function'
        );
    }

    function isRemoteSettingsAvailable() {
        if (!hasServerFiles()) return false;
        try {
            if (window.loginManager && typeof window.loginManager.isLoggedIn === 'function') {
                if (!window.loginManager.isLoggedIn()) return false;
                if (typeof window.loginManager.isOffline === 'function' && window.loginManager.isOffline()) return false;
            }
        } catch (e) {
            return false;
        }
        return !!getSettingsMirrorUserName();
    }

    function isStorageReadOnlyMode() {
        try {
            return !!(window.storageHealth && typeof window.storageHealth.isReadOnlyMode === 'function' && window.storageHealth.isReadOnlyMode());
        } catch (e) {
            return false;
        }
    }

    function isStorageLowMode() {
        try {
            return !!(window.storageHealth && typeof window.storageHealth.isLowStorageMode === 'function' && window.storageHealth.isLowStorageMode());
        } catch (e) {
            return false;
        }
    }

    function isSettingsRemoteFirstMode() {
        return !isStorageReadOnlyMode() && isStorageLowMode() && isRemoteSettingsAvailable();
    }

    async function ensureServerDirPath(dirPath) {
        if (!isRemoteSettingsAvailable()) return false;
        var normalized = String(dirPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!normalized) return true;
        var parts = normalized.split('/').filter(Boolean);
        var current = '';
        for (var i = 0; i < parts.length; i += 1) {
            current = current ? (current + '/' + parts[i]) : parts[i];
            try {
                await window.serverFiles.mkdir(current, {
                    filePriority: 'background',
                    fileOrigin: 'settings-mirror:mkdir',
                    fileDeadlineMs: 120000
                });
            } catch (eMkdir) {
                var message = String(eMkdir && eMkdir.message || eMkdir || '').trim();
                if (message !== 'ALREADY_EXISTS') throw eMkdir;
            }
        }
        return true;
    }

    async function readJsonPayloadFromServer(filePath) {
        var useProtectedStorage = !!(window.storageE2EE &&
            typeof window.storageE2EE.isProtectedPath === 'function' &&
            window.storageE2EE.isProtectedPath(getSettingsFilePath()) &&
            typeof window.storageE2EE.readJson === 'function');
        if (useProtectedStorage) {
            var protectedPayload = await window.storageE2EE.readJson(getSettingsFilePath());
            if (protectedPayload) return protectedPayload;
        }
        if (!isRemoteSettingsAvailable()) return null;
        try {
            var result = await window.serverFiles.downloadFile(filePath, {
                responseType: 'blob',
                filePriority: 'background',
                fileOrigin: 'settings-mirror:read',
                fileDeadlineMs: 120000
            });
            var blob = result && result.blob instanceof Blob
                ? result.blob
                : new Blob([result && result.content ? result.content : ''], { type: 'application/json' });
            var text = typeof blob.text === 'function' ? await blob.text() : '';
            if (!text) return null;
            var parsed = JSON.parse(text);
            if (useProtectedStorage && parsed && typeof parsed === 'object' &&
                typeof window.storageE2EE.writeJson === 'function') {
                try {
                    await window.storageE2EE.writeJson(
                        getSettingsFilePath(),
                        parsed,
                        SETTINGS_APP_ID,
                        getNonInteractiveVfsOptions('settings-mirror:migrate-protected')
                    );
                    await window.serverFiles.deleteFile(filePath, {
                        filePriority: 'background',
                        fileOrigin: 'settings-mirror:migrate-delete',
                        fileDeadlineMs: 120000
                    }).catch(function () { return false; });
                } catch (eMigrateProtected) { /* ignore */ }
            }
            return parsed && typeof parsed === 'object' ? parsed : null;
        } catch (e) {
            var message = String(e && e.message || e || '').trim();
            if (message === 'FILE_NOT_FOUND' || message === 'NOT_LOGGED_IN') return null;
            recordDebug('readJsonPayloadFromServer:error', {
                path: filePath,
                error: message
            });
            return null;
        }
    }

    async function writeJsonPayloadToServer(filePath, payload) {
        if (window.storageE2EE && typeof window.storageE2EE.isProtectedPath === 'function' &&
            window.storageE2EE.isProtectedPath(getSettingsFilePath()) &&
            typeof window.storageE2EE.writeJson === 'function') {
            try {
                await window.storageE2EE.writeJson(
                    getSettingsFilePath(),
                    payload,
                    SETTINGS_APP_ID,
                    getNonInteractiveVfsOptions('settings-mirror:remote-write')
                );
                return true;
            } catch (eProtectedWrite) {
                recordDebug('writeJsonPayloadToServer:error', {
                    path: filePath,
                    error: eProtectedWrite && eProtectedWrite.message ? eProtectedWrite.message : String(eProtectedWrite || 'unknown')
                });
                return false;
            }
        }
        if (!isRemoteSettingsAvailable()) return false;
        try {
            var normalized = String(filePath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            var slashIdx = normalized.lastIndexOf('/');
            var dirPath = slashIdx >= 0 ? normalized.substring(0, slashIdx) : '';
            var fileName = slashIdx >= 0 ? normalized.substring(slashIdx + 1) : normalized;
            if (!fileName) return false;
            if (dirPath) {
                await ensureServerDirPath(dirPath);
            }
            await window.serverFiles.uploadFile(fileName, new Blob([JSON.stringify(payload, null, 2)], {
                type: 'application/json'
            }), dirPath, {
                filePriority: 'background',
                fileOrigin: 'settings-mirror:write',
                fileDeadlineMs: 120000
            });
            return true;
        } catch (e) {
            recordDebug('writeJsonPayloadToServer:error', {
                path: filePath,
                error: e && e.message ? e.message : String(e || 'unknown')
            });
            return false;
        }
    }

    function keyTail(key) {
        var raw = String(key || '');
        var slash = raw.indexOf('/');
        if (slash < 0) return raw;
        return raw.substring(slash + 1);
    }

    function normalizeMirroredKey(key) {
        var raw = String(key || '').trim();
        if (!raw) return '';
        var tail = keyTail(raw).trim();
        if (tail && tail.toLowerCase().indexOf('coc_') === 0) return tail;
        return raw;
    }

    function startsWithAny(value, prefixes) {
        for (var i = 0; i < prefixes.length; i += 1) {
            if (value.indexOf(prefixes[i]) === 0) return true;
        }
        return false;
    }

    function isMirroredSettingKey(key) {
        var raw = String(key || '').trim();
        if (!raw) return false;
        var tail = keyTail(raw).toLowerCase();
        if (tail.indexOf('coc_') !== 0) return false;
        if (tail === 'coc_theme_boot_branding_snapshot') return false;
        if (tail === 'coc_pending_requested_room_id') return false;
        if (MIRRORED_EXACT_KEYS[tail]) return true;
        return startsWithAny(tail, MIRRORED_PREFIXES);
    }

    function isAuthoritativeSharedSettingKey(key) {
        var tail = keyTail(key).toLowerCase();
        return tail === 'coc_theme_branding_settings'
            || tail === 'coc_theme_icon_pack_settings'
            || tail === 'coc_theme_icon_pack_library'
            || tail === 'coc_active_room_id'
            || tail === 'coc_active_room_state'
            || tail === 'coc_default_room_id'
            || tail === 'coc_selected_system';
    }

    function isRemoteAuthoritativeMirroredKey(key) {
        var normalized = normalizeMirroredKey(key);
        if (!normalized || !isMirroredSettingKey(normalized)) return false;
        return true;
    }

    function parseActiveRoomState(rawState, fallbackRoomId) {
        var roomId = '';
        var ts = 0;
        try {
            if (rawState !== undefined && rawState !== null && String(rawState).trim()) {
                var parsed = JSON.parse(String(rawState));
                if (parsed && typeof parsed === 'object') {
                    roomId = String(parsed.roomId || parsed.id || '').trim();
                    ts = Number(parsed.ts || parsed.updatedAt || 0) || 0;
                }
            }
        } catch (e) {
            roomId = '';
            ts = 0;
        }
        if (!roomId) {
            roomId = String(fallbackRoomId || '').trim();
        }
        return {
            roomId: roomId,
            ts: ts
        };
    }

    async function mergeSharedRoomSelection(snapshotInput) {
        var snapshot = (snapshotInput && typeof snapshotInput === 'object') ? snapshotInput : {};
        var remotePayload = await readSettingsPayloadFromVfs();
        var remoteValues = remotePayload && remotePayload.values && typeof remotePayload.values === 'object'
            ? remotePayload.values
            : {};
        var localState = parseActiveRoomState(snapshot.coc_active_room_state, snapshot.coc_active_room_id);
        var remoteState = parseActiveRoomState(remoteValues.coc_active_room_state, remoteValues.coc_active_room_id);
        var winner = localState;

        if (remoteState.roomId && (!localState.roomId || remoteState.ts > localState.ts)) {
            winner = remoteState;
        }

        if (winner.roomId) {
            snapshot.coc_active_room_id = winner.roomId;
            snapshot.coc_active_room_state = JSON.stringify({
                roomId: winner.roomId,
                ts: winner.ts || Date.now()
            });
        }

        recordDebug('mergeSharedRoomSelection', {
            localState: localState,
            remoteState: remoteState,
            winner: winner
        });

        return snapshot;
    }

    function collectMirroredSettings() {
        var storage = getStorage();
        var out = {};
        var canonicalSeen = {};
        if (!storage || typeof storage.length !== 'number' || typeof storage.key !== 'function') return out;
        for (var i = 0; i < storage.length; i += 1) {
            var key = storage.key(i);
            if (!key || !isMirroredSettingKey(key)) continue;
            var value = storage.getItem(key);
            if (value === null || value === undefined) continue;
            var normalizedKey = normalizeMirroredKey(key);
            if (!normalizedKey) continue;
            var isCanonical = String(key) === normalizedKey;
            if (out.hasOwnProperty(normalizedKey)) {
                if (!isCanonical && canonicalSeen[normalizedKey]) continue;
                if (isCanonical || !canonicalSeen[normalizedKey]) {
                    out[String(normalizedKey)] = String(value);
                    if (isCanonical) canonicalSeen[normalizedKey] = true;
                }
                continue;
            }
            out[String(normalizedKey)] = String(value);
            if (isCanonical) canonicalSeen[normalizedKey] = true;
        }
        return out;
    }

    async function ensureSettingsDirAndMirror(options) {
        var opts = options || {};
        if (!hasVirtualFS()) return false;
        var userDir = getSettingsUserDir();
        trace('ensure-dir:start', {
            skipPull: !!opts.skipPull,
            userDir: userDir || ''
        });
        if (typeof window.virtualFS.mkdir === 'function') {
            trace('ensure-dir:mkdir-start', { path: SETTINGS_DIR });
            try { await window.virtualFS.mkdir(SETTINGS_DIR, SETTINGS_APP_ID, getNonInteractiveVfsOptions('settings-mirror:ensure-dir')); } catch (eMkdir) { /* already exists */ }
            trace('ensure-dir:mkdir-start', { path: SETTINGS_USERS_DIR });
            try { await window.virtualFS.mkdir(SETTINGS_USERS_DIR, SETTINGS_APP_ID, getNonInteractiveVfsOptions('settings-mirror:ensure-dir')); } catch (eUsersDir) { /* already exists */ }
            if (userDir) {
                trace('ensure-dir:mkdir-start', { path: userDir });
                try { await window.virtualFS.mkdir(userDir, SETTINGS_APP_ID, getNonInteractiveVfsOptions('settings-mirror:ensure-dir')); } catch (eUserDir) { /* already exists */ }
            }
        }
        if (window.dirMirror && typeof window.dirMirror.disableMirror === 'function') {
            trace('ensure-dir:mirror-disable-start');
            try { await window.dirMirror.disableMirror(SETTINGS_DIR); } catch (eDisableMirror) { /* ignore */ }
            trace('ensure-dir:mirror-disabled');
        }
        if (!opts.skipPull && isRemoteSettingsAvailable()) {
            try {
                var useStorageE2ee = !!(window.storageE2EE &&
                    typeof window.storageE2EE.isProtectedPath === 'function' &&
                    window.storageE2EE.isProtectedPath(getSettingsFilePath()));
                if (!useStorageE2ee) {
                    trace('ensure-dir:remote-mkdir-start');
                    await ensureServerDirPath(SETTINGS_REMOTE_DIR);
                }
                trace('ensure-dir:remote-read-start');
                var remotePayload = await readJsonPayloadFromServer(SETTINGS_REMOTE_FILE);
                trace('ensure-dir:remote-read-done', { hasPayload: !!remotePayload });
                if (remotePayload) {
                    await writeSettingsPayloadToVfs(remotePayload, { skipRemoteWrite: true });
                }
            } catch (ePull) { /* optional */ }
        }
        trace('ensure-dir:done', {
            skipPull: !!opts.skipPull,
            userDir: userDir || ''
        });
        return true;
    }

    async function readSettingsPayloadFromPath(targetPath) {
        if (!hasVirtualFS()) return null;
        try {
            if (!targetPath) return null;
            var result = await window.virtualFS.read(targetPath);
            if (!result || result.data === undefined || result.data === null) return null;
            var text = '';
            if (typeof result.data === 'string') {
                text = result.data;
            } else if (result.data instanceof ArrayBuffer) {
                if (typeof TextDecoder === 'function') {
                    text = new TextDecoder('utf-8').decode(new Uint8Array(result.data));
                } else {
                    text = String.fromCharCode.apply(null, Array.prototype.slice.call(new Uint8Array(result.data)));
                }
            } else if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(result.data)) {
                if (typeof TextDecoder === 'function') {
                    text = new TextDecoder('utf-8').decode(new Uint8Array(result.data.buffer, result.data.byteOffset || 0, result.data.byteLength || 0));
                } else {
                    text = String.fromCharCode.apply(null, Array.prototype.slice.call(new Uint8Array(result.data.buffer, result.data.byteOffset || 0, result.data.byteLength || 0)));
                }
            } else {
                text = String(result.data);
            }
            var parsed = JSON.parse(text);
            if (!parsed || typeof parsed !== 'object') return null;
            recordDebug('readSettingsPayloadFromPath', {
                path: targetPath,
                hasPayload: true,
                keys: Object.keys((parsed && parsed.values) || {}).sort(),
                values: summarizeValues((parsed && parsed.values) || {})
            });
            return parsed;
        } catch (e) {
            recordDebug('readSettingsPayloadFromPath:error', {
                path: targetPath,
                error: e && e.message ? e.message : String(e)
            });
            return null;
        }
    }

    async function readSettingsPayloadFromVfs() {
        var activePath = getSettingsFilePath();
        var activeUser = getSettingsMirrorUserName();
        if (!activePath || !activeUser) {
            recordDebug('readSettingsPayloadFromVfs:skipped-no-user', {});
            return null;
        }
        var payload = await readSettingsPayloadFromPath(activePath);
        if (payload) return payload;
        var legacyPayload = await readSettingsPayloadFromPath(SETTINGS_LEGACY_SHARED_FILE);
        if (!legacyPayload) return null;
        if (String(legacyPayload.username || '').trim().toLowerCase() !== activeUser) {
            recordDebug('readSettingsPayloadFromVfs:legacy-mismatch', {
                activeUser: activeUser,
                legacyUser: String(legacyPayload.username || '').trim().toLowerCase()
            });
            return null;
        }
        recordDebug('readSettingsPayloadFromVfs:legacy-fallback', {
            activeUser: activeUser,
            path: SETTINGS_LEGACY_SHARED_FILE
        });
        return legacyPayload;
    }

    async function writeSettingsPayloadToVfs(payload, options) {
        var opts = options || {};
        if (!hasVirtualFS()) return false;
        var targetPath = getSettingsFilePath();
        var activeUser = getSettingsMirrorUserName();
        if (!targetPath || !activeUser) {
            recordDebug('writeSettingsPayloadToVfs:skipped-no-user', {});
            return false;
        }
        if (isStorageReadOnlyMode()) {
            recordDebug('writeSettingsPayloadToVfs:read-only', {
                path: targetPath,
                username: activeUser
            });
            return false;
        }
        if (isStorageLowMode() && !isRemoteSettingsAvailable() && !opts.skipRemoteWrite) {
            recordDebug('writeSettingsPayloadToVfs:remote-required', {
                path: targetPath,
                username: activeUser
            });
            return false;
        }
        var usingStorageE2ee = !!(window.storageE2EE &&
            typeof window.storageE2EE.isProtectedPath === 'function' &&
            window.storageE2EE.isProtectedPath(targetPath));
        var remoteFirst = isSettingsRemoteFirstMode() && !opts.skipRemoteWrite && !usingStorageE2ee;
        var remoteOk = !opts.skipRemoteWrite && remoteFirst
            ? await writeJsonPayloadToServer(SETTINGS_REMOTE_FILE, payload)
            : true;
        try {
            await window.virtualFS.write(
                targetPath,
                JSON.stringify(payload, null, 2),
                SETTINGS_APP_ID,
                'application/json',
                getNonInteractiveVfsOptions('settings-mirror:write-vfs')
            );
            if (typeof window.virtualFS.chmod === 'function') {
                try { await window.virtualFS.chmod(targetPath, '664'); } catch (eChmod) { /* ignore */ }
            }
            if (typeof window.virtualFS.delete === 'function') {
                try {
                    await window.virtualFS.delete(
                        SETTINGS_LEGACY_SHARED_FILE,
                        getNonInteractiveVfsOptions('settings-mirror:delete-legacy-shared', { skipTrash: true })
                    );
                    recordDebug('writeSettingsPayloadToVfs:deleted-legacy-shared', {
                        path: SETTINGS_LEGACY_SHARED_FILE,
                        username: activeUser
                    });
                } catch (eDeleteLegacy) { /* ignore */ }
            }
            if (!opts.skipRemoteWrite && !usingStorageE2ee && !remoteFirst) {
                remoteOk = await writeJsonPayloadToServer(SETTINGS_REMOTE_FILE, payload);
            }
            recordDebug('writeSettingsPayloadToVfs', {
                path: targetPath,
                username: activeUser,
                ok: !!remoteOk,
                remoteFirst: !!remoteFirst,
                keys: Object.keys((payload && payload.values) || {}).sort(),
                values: summarizeValues((payload && payload.values) || {})
            });
            return remoteFirst ? !!remoteOk : !!remoteOk;
        } catch (e) {
            recordDebug('writeSettingsPayloadToVfs:error', {
                error: e && e.message ? e.message : String(e),
                remoteFirst: !!remoteFirst,
                remoteOk: !!remoteOk
            });
            return !!(remoteFirst && remoteOk);
        }
    }

    function applyRemoteSettingsPayload(payload, options) {
        var opts = options || {};
        var storage = getStorage();
        if (!storage || !payload || typeof payload !== 'object') {
            return { applied: 0, mode: 'none' };
        }
        var values = (payload.values && typeof payload.values === 'object') ? payload.values : null;
        if (!values) return { applied: 0, mode: 'none' };

        var local = collectMirroredSettings();
        var localCount = Object.keys(local).length;
        var mode = opts.forceAll ? 'restore-all' : (localCount === 0 ? 'restore-all' : 'merge-missing');
        var applied = 0;
        var localRoomState = parseActiveRoomState(
            storage.getItem('coc_active_room_state'),
            storage.getItem('coc_active_room_id')
        );
        var remoteRoomState = parseActiveRoomState(
            values.coc_active_room_state,
            values.coc_active_room_id
        );
        var shouldApplyRemoteRoomState = false;
        var changedKeys = [];
        var roomRelatedChanged = false;
        if (mode === 'restore-all') {
            shouldApplyRemoteRoomState = !!remoteRoomState.roomId;
        } else if (remoteRoomState.roomId) {
            shouldApplyRemoteRoomState = !localRoomState.roomId || remoteRoomState.ts >= localRoomState.ts;
        }

        _applyingRemote = true;
        try {
            Object.keys(values).forEach(function (rawKey) {
                var key = normalizeMirroredKey(rawKey);
                if (!key || !isMirroredSettingKey(key)) return;
                var nextValue = values[rawKey];
                if (nextValue === undefined || nextValue === null) return;
                if (key === 'coc_active_room_id' || key === 'coc_active_room_state') {
                    if (!shouldApplyRemoteRoomState) return;
                }
                if (key === 'coc_selected_system' && remoteRoomState.roomId && !shouldApplyRemoteRoomState) {
                    return;
                }
                var currentValue = storage.getItem(key);
                var currentText = String(currentValue === null || currentValue === undefined ? '' : currentValue);
                var nextText = String(nextValue);
                var shouldApply = false;
                if (mode === 'restore-all') {
                    shouldApply = currentValue === null || currentValue === undefined || currentText !== nextText;
                } else if (isAuthoritativeSharedSettingKey(key)) {
                    shouldApply = currentText !== nextText;
                    if (shouldApply && mode === 'merge-missing') {
                        mode = 'merge-missing+authoritative';
                    }
                } else if (isRemoteAuthoritativeMirroredKey(key)) {
                    shouldApply = currentText !== nextText;
                    if (shouldApply && mode === 'merge-missing') {
                        mode = 'merge-remote-authoritative';
                    }
                } else {
                    shouldApply = currentValue === null;
                }
                if (!shouldApply) return;
                storage.setItem(key, nextText);
                applied += 1;
                changedKeys.push(key);
                if (key === 'coc_active_room_id' || key === 'coc_active_room_state' || key === 'coc_default_room_id' || key === 'coc_selected_system') {
                    roomRelatedChanged = true;
                }
            });
        } finally {
            _applyingRemote = false;
        }

        recordDebug('applyRemoteSettingsPayload', {
            mode: mode,
            applied: applied,
            localRoomState: localRoomState,
            remoteRoomState: remoteRoomState,
            shouldApplyRemoteRoomState: shouldApplyRemoteRoomState,
            changedKeys: changedKeys.slice(),
            roomRelatedChanged: roomRelatedChanged,
            keys: Object.keys(values).sort(),
            values: summarizeValues(values)
        });

        return {
            applied: applied,
            mode: mode,
            changedKeys: changedKeys,
            roomRelatedChanged: roomRelatedChanged,
            roomStateChanged: roomRelatedChanged
        };
    }

    function dispatchRestoreInfo(restoreInfo) {
        if (!restoreInfo || !restoreInfo.applied) return;
        try {
            window.dispatchEvent(new CustomEvent('settingsMirrorRestored', { detail: restoreInfo }));
        } catch (eEvent) {
            // ignore
        }
    }

    function scheduleSettingsFlush(reason) {
        if (_flushTimer) {
            clearTimeout(_flushTimer);
            _flushTimer = null;
        }
        _flushTimer = setTimeout(function () {
            flushSettingsNow(reason).catch(function () {});
        }, FLUSH_DEBOUNCE_MS);
    }

    async function flushSettingsNow(reason, options) {
        if (_flushInFlight) {
            _flushQueued = true;
            if (options && options.awaitQueued === true) {
                await _flushCompletion;
                return flushSettingsNow(reason, options);
            }
            return false;
        }
        _flushInFlight = true;
        var completeFlush;
        _flushCompletion = new Promise(function (resolve) { completeFlush = resolve; });
        try {
            await ensureSettingsDirAndMirror({ skipPull: true });
            var snapshot = collectMirroredSettings();
            snapshot = await mergeSharedRoomSelection(snapshot);
            recordDebug('flushSettingsNow:start', {
                reason: String(reason || '').trim(),
                localDirty: getLocalDirtyInfo(),
                keys: Object.keys(snapshot).sort(),
                values: summarizeValues(snapshot)
            });
            var payload = {
                type: 'settings-mirror',
                schema: SETTINGS_SCHEMA,
                username: getSettingsMirrorUserName(),
                updatedAt: new Date().toISOString(),
                reason: String(reason || '').trim(),
                values: snapshot
            };
            var ok = await writeSettingsPayloadToVfs(payload);
            if (ok) {
                clearLocalDirty();
            }
            recordDebug('flushSettingsNow:done', {
                reason: String(reason || '').trim(),
                ok: !!ok,
                localDirtyAfter: getLocalDirtyInfo()
            });
            return ok;
        } finally {
            _flushInFlight = false;
            _flushCompletion = null;
            completeFlush();
            if (_flushQueued) {
                _flushQueued = false;
                scheduleSettingsFlush('queued');
            }
        }
    }

    async function refreshFromServer(reason, options) {
        var opts = options || {};
        var dispatchEvents = opts.dispatch !== false;
        var refreshPromise = (async function () {
            var force = !!opts.force;
            trace('refresh:start', {
                reason: String(reason || '').trim(),
                force: force
            });
            var readyPromise = (window.appStorage && window.appStorage.ready)
                ? window.appStorage.ready
                : Promise.resolve();
            await readyPromise;

            var localDirty = getLocalDirtyInfo();
            recordDebug('refreshFromServer:start', {
                reason: String(reason || '').trim(),
                force: force,
                localDirty: localDirty,
                dispatch: dispatchEvents
            });
            if (localDirty && force) {
                try {
                    await flushSettingsNow('pre-refresh-local-dirty');
                } catch (eFlushDirty) {
                    // ignore flush failures and keep local authoritative
                }
                _lastRestoreInfo = {
                    applied: 0,
                    mode: 'skipped-local-dirty',
                    reason: String(reason || '').trim(),
                    changedKeys: [],
                    roomRelatedChanged: false,
                    roomStateChanged: false
                };
                recordDebug('refreshFromServer:skipped-forced-local-dirty', {
                    reason: String(reason || '').trim(),
                    localDirty: localDirty
                });
                return _lastRestoreInfo;
            }
            if (localDirty && !force) {
                _lastRestoreInfo = {
                    applied: 0,
                    mode: 'skipped-local-dirty',
                    reason: String(reason || '').trim(),
                    changedKeys: [],
                    roomRelatedChanged: false,
                    roomStateChanged: false
                };
                recordDebug('refreshFromServer:skipped-local-dirty', {
                    reason: String(reason || '').trim(),
                    localDirty: localDirty
                });
                trace('refresh:skipped-local-dirty', {
                    reason: String(reason || '').trim(),
                    force: force
                });
                return _lastRestoreInfo;
            }

            await ensureSettingsDirAndMirror({ skipPull: false });
            trace('refresh:dir-ready', {
                reason: String(reason || '').trim(),
                force: force
            });
            var payload = await readSettingsPayloadFromVfs();
            trace('refresh:payload-read', {
                reason: String(reason || '').trim(),
                hasPayload: !!payload,
                keyCount: payload && payload.values && typeof payload.values === 'object' ? Object.keys(payload.values).length : 0
            });
            var restoreInfo = applyRemoteSettingsPayload(payload, {
                forceAll: force
            });
            restoreInfo.reason = String(reason || '').trim();
            restoreInfo.force = force;
            _lastRestoreInfo = restoreInfo;
            recordDebug('refreshFromServer:done', {
                reason: String(reason || '').trim(),
                force: force,
                dispatch: dispatchEvents,
                restoreInfo: restoreInfo
            });
            if (dispatchEvents) {
                dispatchRestoreInfo(restoreInfo);
            }
            trace('refresh:done', {
                reason: String(reason || '').trim(),
                applied: restoreInfo && restoreInfo.applied ? restoreInfo.applied : 0,
                mode: restoreInfo && restoreInfo.mode ? restoreInfo.mode : ''
            });
            return restoreInfo;
        })();

        _activeRefreshPromise = refreshPromise.then(function (result) {
            if (_activeRefreshPromise === refreshPromise) {
                _activeRefreshPromise = null;
            }
            return result;
        }, function (error) {
            if (_activeRefreshPromise === refreshPromise) {
                _activeRefreshPromise = null;
            }
            throw error;
        });

        return _activeRefreshPromise;
    }

    function wrapAppStorageForMirror() {
        if (_storageWrapped) return;
        if (!window.appStorage) return;

        var storage = window.appStorage;
        var originalSetItem = storage.setItem ? storage.setItem.bind(storage) : null;
        var originalRemoveItem = storage.removeItem ? storage.removeItem.bind(storage) : null;
        var originalClear = storage.clear ? storage.clear.bind(storage) : null;

        if (originalSetItem) {
            storage.setItem = function (key, value) {
                originalSetItem(key, value);
                if (!_applyingRemote && isMirroredSettingKey(key)) {
                    recordDebug('localSetItem', {
                        key: normalizeMirroredKey(key),
                        valueSummary: summarizeValues((function () {
                            var o = {};
                            o[normalizeMirroredKey(key)] = String(value);
                            return o;
                        })())
                    });
                    markLocalDirty('setItem:' + key);
                    scheduleSettingsFlush('setItem:' + key);
                }
            };
        }

        if (originalRemoveItem) {
            storage.removeItem = function (key) {
                originalRemoveItem(key);
                if (!_applyingRemote && isMirroredSettingKey(key)) {
                    markLocalDirty('removeItem:' + key);
                    scheduleSettingsFlush('removeItem:' + key);
                }
            };
        }

        if (originalClear) {
            storage.clear = function () {
                originalClear();
                if (!_applyingRemote) {
                    markLocalDirty('clear');
                    scheduleSettingsFlush('clear');
                }
            };
        }

        _storageWrapped = true;
    }

    async function initSettingsMirror() {
        trace('init:start');
        var readyPromise = (window.appStorage && window.appStorage.ready)
            ? window.appStorage.ready
            : Promise.resolve();
        await readyPromise;

        var localDirty = getLocalDirtyInfo();
        await ensureSettingsDirAndMirror({ skipPull: false });
        var payload = null;
        var restoreInfo = { applied: 0, mode: localDirty ? 'skipped-local-dirty' : 'none' };
        if (!localDirty) {
            payload = await readSettingsPayloadFromVfs();
            restoreInfo = applyRemoteSettingsPayload(payload, {
                forceAll: false
            });
        }
        _lastRestoreInfo = restoreInfo;
        recordDebug('initSettingsMirror', {
            localDirty: localDirty,
            restoreInfo: restoreInfo
        });

        wrapAppStorageForMirror();
        scheduleSettingsFlush(localDirty ? 'init-local-dirty' : 'init');

        dispatchRestoreInfo(restoreInfo);
        trace('init:done', {
            applied: restoreInfo && restoreInfo.applied ? restoreInfo.applied : 0,
            mode: restoreInfo && restoreInfo.mode ? restoreInfo.mode : ''
        });

        return restoreInfo;
    }

    var ready = initSettingsMirror().catch(function (err) {
        _lastRestoreInfo = {
            applied: 0,
            mode: 'failed',
            error: err && err.message ? err.message : 'unknown'
        };
        wrapAppStorageForMirror();
        return _lastRestoreInfo;
    });

    if (!window.__settingsMirrorLoginRefreshBound) {
        window.__settingsMirrorLoginRefreshBound = true;
        window.addEventListener('loginStateChanged', function (event) {
            var detail = (event && event.detail && typeof event.detail === 'object') ? event.detail : {};
            if (!detail.loggedIn) return;
            refreshFromServer('loginStateChanged', { force: true }).catch(function () {
                // ignore login refresh failures
            });
        });
    }

    window.settingsMirror = {
        ready: ready,
        flushNow: flushSettingsNow,
        scheduleFlush: scheduleSettingsFlush,
        refreshFromServer: refreshFromServer,
        waitForActiveRefresh: function () {
            return _activeRefreshPromise || Promise.resolve(_lastRestoreInfo);
        },
        readRemotePayloadDebug: async function () {
            await ensureSettingsDirAndMirror({ skipPull: false });
            return await readSettingsPayloadFromVfs();
        },
        getRemotePayloadDebugText: async function () {
            var payload = await this.readRemotePayloadDebug();
            return JSON.stringify(payload, null, 2);
        },
        getLastRestoreInfo: function () {
            return _lastRestoreInfo;
        },
        collectSettingsSnapshot: collectMirroredSettings,
        getDebugTrace: function () {
            return readDebugTrace();
        },
        clearDebugTrace: function () {
            writeDebugTrace([]);
            return true;
        },
        getDebugTraceText: function (limit) {
            var maxItems = Number(limit) > 0 ? Number(limit) : 40;
            return JSON.stringify(readDebugTrace().slice(-maxItems), null, 2);
        }
    };

    window.addEventListener('beforeunload', function () {
        if (window.__fastRoomReload) return;
        try { flushSettingsNow('beforeunload'); } catch (eUnload) { /* ignore */ }
    });
})();
