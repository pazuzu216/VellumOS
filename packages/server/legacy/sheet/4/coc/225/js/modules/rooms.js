(function () {
    'use strict';

    function trace(stage, details) {
        try {
            if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
                window.__vellumTrace.push('rooms', stage, details || {});
            }
        } catch (e) { }
    }

    var ROOM_TYPE = 'room';
    var ROOM_SCHEMA = 'room.v1';
    var ROOM_REGISTRY_SCHEMA = 'room-registry.v1';
    var ROOM_DEFAULT_ID = 'default';

    var ACTIVE_ROOM_KEY = 'coc_active_room_id';
    var ACTIVE_ROOM_STATE_KEY = 'coc_active_room_state';
    var DEFAULT_ROOM_KEY = 'coc_default_room_id';
    var PENDING_REQUESTED_ROOM_KEY = 'coc_pending_requested_room_id';
    var ROOMS_PENDING_APPLY_KEY = 'coc_room_pending_apply_id';
    var ROOMS_PENDING_APPLY_KEY_LEGACY = 'coc_rooms_pending_apply_id';
    var ROOMS_FALLBACK_REGISTRY_KEY_BASE = 'coc_rooms_fallback_registry';
    var ROOMS_FALLBACK_ROOM_KEY_BASE = 'coc_rooms_fallback_room';
    var ROOMS_FALLBACK_ROOM_APPS_KEY_BASE = 'coc_rooms_fallback_room_apps';
    var ROOMS_FALLBACK_ROOM_STARTUP_KEY_BASE = 'coc_rooms_fallback_room_startup';
    var ROOM_WALLPAPER_DEBUG_KEY = 'coc_room_wallpaper_debug_last';
    var ROOM_BRANDING_DEBUG_KEY = 'coc_room_branding_debug_last';
    var ROOM_BRANDING_TRACE_KEY = 'coc_room_branding_trace';
    var ROOM_BRANDING_TRACE_LIMIT = 120;

    var ROOMS_DIR = 'system/rooms';
    var ROOMS_USERS_DIR = ROOMS_DIR + '/users';
    var ROOMS_REGISTRY_FILE = '_registry.json';
    var ROOMS_LEGACY_REGISTRY_PATH = ROOMS_DIR + '/' + ROOMS_REGISTRY_FILE;
    var ROOMS_REMOTE_DIR = 'appdata/coc/rooms';
    var ROOMS_REMOTE_REGISTRY_FILE = ROOMS_REMOTE_DIR + '/' + ROOMS_REGISTRY_FILE;
    var ROOM_PUBLIC_PUBLISH_ROOT = 'public_html/rooms';
    var ROOM_PUBLISH_MANIFEST_FILE = 'room-manifest.json';
    var ROOM_PUBLISH_LATEST_MANIFEST_FILE = 'latest-room-manifest.json';
    var ROOM_PUBLISH_ASSETS_DIR = 'assets';
    var ROOMS_LOCAL_DIRTY_KEY_BASE = '__vellumos_rooms_local_dirty__';
    var ROOMS_DELETE_TOMBSTONES_KEY_BASE = '__vellumos_rooms_delete_tombstones__';
    var ROOMS_APP_ID = 'rooms';
    var ROOM_REQUIRED_APP_VFS_DIR = 'system/app-store';
    var ROOM_REQUIRED_APP_VFS_APPID = 'app-store';
    var ROOM_REQUIRED_PACKAGE_RECEIPT_FILE = '.vellum-package-ready.json';
    var ROOM_REQUIRED_PACKAGE_TRANSACTION_FILE = '.vellum-package-transaction.json';
    var ROOM_REQUIRED_PACKAGE_RELEASES_DIR = 'releases';
    var ROOM_REQUIRED_FILE_CONCURRENCY = 6;
    var ROOM_REQUIRED_HEALTH_CONCURRENCY = 6;
    var ROOM_REQUIRED_FETCH_ATTEMPTS = 3;
    var ROOM_REQUIRED_MANIFEST_FETCH_ATTEMPTS = 6;
    var ROOM_REQUIRED_PACKAGE_FETCH_ATTEMPTS = 4;
    var ROOM_REQUIRED_MANIFEST_FETCH_TIMEOUT_MS = 8000;
    var ROOM_REQUIRED_PACKAGE_FETCH_TIMEOUT_MS = 60000;
    var ROOM_REQUIRED_WRITE_ATTEMPTS = 3;
    var ROOM_REQUIRED_INSTALL_PASSES = 4;
    var ROOM_REQUIRED_VFS_READY_TIMEOUT_MS = 90000;
    var ROOM_MANIFEST_ASSET_PREFETCH_CONCURRENCY = 4;
    var ROOM_MANIFEST_ASSET_WORKER_TIMEOUT_MS = 1500;
    var ROOM_MANIFEST_ASSET_FETCH_ATTEMPTS = 1;
    var ROOM_MANIFEST_ASSET_FETCH_TIMEOUT_MS = 6000;
    var NON_INTERACTIVE_VFS_OPTIONS = {
        promptIfMissing: false
    };

    var RUNTIME_SCOPE_SUFFIX = '__room_';
    var ROOM_DESKTOP_KEY_BASE = 'coc_desktop_icons';
    var ROOM_STARTUP_KEY_BASE = 'coc_startup_apps';
    var ROOM_SOUND_EVENTS = [
        'notification',
        'error',
        'appLaunch',
        'workspaceSwitch',
        'lock',
        'unlock',
        'login',
        'logout',
        'shutdown',
        'startup'
    ];
    var ROOM_COMPAT_LABELS = {
        'coc-4e': 'coc-4e (Default)',
        'sw-ksp': 'sw-ksp',
        'coc-7e-1920': 'coc-7e-1920'
    };
    var ROOM_LOCK_MODES = ['off', 'soft', 'hard'];
    var ROOM_CAPABILITIES = ['chat', 'media', 'upload', 'filesystem', 'network'];
    var DEFAULT_ROOM_PERMISSIONS = {
        chat: true,
        media: true,
        upload: true,
        filesystem: true,
        network: true
    };
    var DEFAULT_STARTUP_POLICY = {
        enabled: true,
        staggerMs: 500,
        maxRetries: 1,
        retryDelayMs: 2200,
        itemTimeoutMs: 12000,
        maxItems: 48,
        order: [],
        dependencies: {},
        windowStates: {}
    };
    var LOCKED_APPEARANCE_PANELS = {
        themeSettingsPanel: true,
        brandingSettingsPanel: true,
        wallpaperSettingsPanel: true,
        screensaverSettingsPanel: true,
        colorSettingsPanel: true,
        fontSettingsPanel: true,
        taskbarSettingsPanel: true,
        windowTopSettingsPanel: true,
        mousePointerSettingsPanel: true
    };

    function getNonInteractiveVfsOptions(debugSource, extras) {
        var out = Object.assign({}, NON_INTERACTIVE_VFS_OPTIONS, {
            debugSource: String(debugSource || 'rooms').trim() || 'rooms'
        });
        if (extras && typeof extras === 'object') {
            Object.keys(extras).forEach(function (key) {
                out[key] = extras[key];
            });
        }
        return out;
    }

    var _roomsById = new Map();
    var _roomRegistryLoadSequence = 0;
    var _roomRegistryWritePromise = Promise.resolve();
    var _pendingRoomSaves = new WeakSet();
    var _activeRoomId = '';
    var _activeRoom = null;
    var _activeIconPack = null;
    var _defaultsCaptured = false;
    var _defaults = {
        title: '',
        favicon: '',
        startIcon: '',
        splashImage: ''
    };
    var _loadPromise = null;
    var _backgroundRefreshPromise = null;
    var _backgroundMirrorPushPromise = null;
    var _requiredAppInstallPromises = {};
    var _roomManifestAssetPrefetchPromises = {};
    var _roomManifestStartupBarrier = null;
    var _roomManifestStartupBarrierResolve = null;
    var _roomManifestStartupDepth = 0;
    var _deferredBackgroundRefreshTrigger = '';
    var _lastRoomsStorageOwner = '';
    var _roomsIdentityContextDepth = 0;
    var _roomsMirrorReady = false;
    var _roomLoginSyncBound = false;
    var _roomSettingsMirrorSyncBound = false;
    var _roomBrandingApplyHookBound = false;
    var _roomBrandingPersistSuppressDepth = 0;
    var _roomManagerState = {
        selectedId: '',
        selectedRoomId: '',
        activeTab: 'share',
        draftRoom: null,
        dirtySections: {},
        startupCaptured: false,
        lastSavedSnapshot: '',
        validation: null,
        isRendering: false,
        lastPublishResult: null
    };
    var ROOM_MANAGER_TAB_LABELS = {
        overview: 'Overview',
        apps: 'Apps & Startup',
        appearance: 'Appearance',
        policy: 'Policy',
        share: 'Publish',
        advanced: 'Advanced'
    };
    var _lastWallpaperDebugAutoOpenToken = '';
    var ROOM_AUTOSAVE_DEBOUNCE_MS = 1200;
    var ROOM_AUTOSAVE_PANEL_IDS = {
        themeSettingsPanel: true,
        wallpaperSettingsPanel: true,
        screensaverSettingsPanel: true,
        colorSettingsPanel: true,
        fontSettingsPanel: true,
        taskbarSettingsPanel: true,
        windowTopSettingsPanel: true,
        mousePointerSettingsPanel: true,
        brandingSettingsPanel: true,
        soundSettingsPanel: true,
        startupManagerPanel: true
    };
    var ROOM_AUTOSAVE_ACTION_BUTTON_IDS = {
        applyFontSettings: true,
        resetFontSettings: true,
        applyColorSettings: true,
        resetColorSettings: true,
        applyWallpaperSettings: true,
        resetWallpaperSettings: true,
        applyTaskbarSettings: true,
        resetTaskbarSettings: true,
        applyWindowTopSettings: true,
        resetWindowTopSettings: true,
        applyMousePointerSettings: true,
        resetMousePointerSettings: true,
        saveThemeSettingsToServer: true,
        loadThemeSettingsFromServer: true,
        saveThemeSettingsToFile: true,
        loadThemeSettingsFromFile: true,
        resetThemeSettingsToSystemDefault: true,
        applyBrandingSettings: true,
        resetBrandingSettings: true,
        startupManagerApply: true,
        startupManagerReset: true
    };
    var _roomAutoSaveTimer = null;
    var _roomAutoSaveInFlight = false;
    var _roomAutoSaveQueued = false;
    var _roomAutoSaveBound = false;
    var _roomAutoSaveLastSignature = '';
    var ROOM_QUICK_DIALOG_STYLE_ID = 'roomQuickDialogStyles';
    var ROOM_QUICK_DIALOG_ID = 'roomQuickDialogOverlay';
    var ROOM_SWITCH_PROGRESS_STYLE_ID = 'roomSwitchProgressStyles';
    var ROOM_SWITCH_PROGRESS_OVERLAY_ID = 'roomSwitchProgressOverlay';
    var ROOM_APP_REPAIR_MIN_INTERVAL_MS = 20000;
    var _lastRoomAppRepairAt = 0;

    function nowIso() {
        return new Date().toISOString();
    }

    function clone(value) {
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (e) {
            return value;
        }
    }

    function stableJsonStringify(value) {
        if (value === null) return 'null';
        var valueType = typeof value;
        if (valueType === 'number' || valueType === 'boolean' || valueType === 'string') {
            return JSON.stringify(value);
        }
        if (valueType === 'undefined' || valueType === 'function' || valueType === 'symbol') {
            return undefined;
        }
        if (Array.isArray(value)) {
            return '[' + value.map(function (item) {
                var encoded = stableJsonStringify(item);
                return encoded === undefined ? 'null' : encoded;
            }).join(',') + ']';
        }
        if (value && valueType === 'object') {
            var keys = Object.keys(value).sort();
            var parts = [];
            keys.forEach(function (key) {
                var encoded = stableJsonStringify(value[key]);
                if (encoded !== undefined) {
                    parts.push(JSON.stringify(key) + ':' + encoded);
                }
            });
            return '{' + parts.join(',') + '}';
        }
        return JSON.stringify(value);
    }

    function escapeHtml(value) {
        return String(value === null || value === undefined ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function getPlayerIdentityContext() {
        if (_roomsIdentityContextDepth > 0) return null;
        try {
            _roomsIdentityContextDepth += 1;
            if (window.playerSession && typeof window.playerSession.getIdentityContext === 'function') {
                return window.playerSession.getIdentityContext() || null;
            }
        } catch (e) { /* ignore */ }
        finally {
            _roomsIdentityContextDepth = Math.max(0, _roomsIdentityContextDepth - 1);
        }
        return null;
    }

    function getRoomsOwnerLabel() {
        var identity = getPlayerIdentityContext();
        var owner = '';
        var mode = '';
        if (identity && typeof identity === 'object') {
            owner = String(identity.storageOwner || '').trim();
            mode = String(identity.mode || '').trim();
        }
        if (!owner) owner = getRoomsUserName();
        if (mode === 'tsim') return 'Current user / storage owner: TSim ' + owner;
        if (mode === 'offline') return 'Current user / storage owner: Offline ' + owner;
        return 'Current user / storage owner: Local ' + owner;
    }

    function bindStartMenuRoomLabelElement(roomLine) {
        if (!roomLine || roomLine.dataset.roomSwitchBound === '1') return roomLine;
        roomLine.dataset.roomSwitchBound = '1';
        roomLine.setAttribute('role', 'button');
        roomLine.tabIndex = 0;
        roomLine.addEventListener('click', function (event) {
            event.preventDefault();
            event.stopPropagation();
            openRoomsQuickDialog().catch(function () {});
        });
        roomLine.addEventListener('keydown', function (event) {
            if (!event || (event.key !== 'Enter' && event.key !== ' ')) return;
            event.preventDefault();
            event.stopPropagation();
            openRoomsQuickDialog().catch(function () {});
        });
        return roomLine;
    }

    function ensureStartMenuRoomLabelElement() {
        var existing = document.getElementById('startMenuRoomName');
        if (existing) return bindStartMenuRoomLabelElement(existing);
        var dropdown = document.querySelector('.start-dropdown');
        if (!dropdown) return null;

        var roomLine = document.createElement('div');
        roomLine.id = 'startMenuRoomName';
        roomLine.className = 'start-menu-room-name';
        roomLine.textContent = 'Room: -';

        var searchContainer = dropdown.querySelector('.start-search-container');
        if (searchContainer && searchContainer.parentNode === dropdown) {
            dropdown.insertBefore(roomLine, searchContainer.nextSibling);
            return bindStartMenuRoomLabelElement(roomLine);
        }
        dropdown.insertBefore(roomLine, dropdown.firstChild || null);
        return bindStartMenuRoomLabelElement(roomLine);
    }

    function updateStartMenuRoomLabel(roomInput) {
        var roomLine = ensureStartMenuRoomLabelElement();
        if (!roomLine) return;
        var room = (roomInput && typeof roomInput === 'object')
            ? roomInput
            : (_activeRoom || _roomsById.get(getActiveRoomId()) || null);
        if (!room) {
            roomLine.textContent = 'Room: -';
            roomLine.title = '';
            return;
        }
        var roomName = String(room.name || room.id || '').trim();
        var roomId = String(room.id || '').trim();
        roomLine.textContent = 'Room: ' + (roomName || roomId || '-');
        roomLine.title = (roomId ? ('Active room ID: ' + roomId + ' | ') : '') + getRoomsOwnerLabel() + ' | Click to switch room';
    }

    function getStorage() {
        return window.appStorage || window.localStorage;
    }

    function getStoredItem(key) {
        var storage = getStorage();
        if (!storage || typeof storage.getItem !== 'function') return null;
        try {
            return storage.getItem(key);
        } catch (e) {
            return null;
        }
    }

    function setStoredItem(key, value) {
        var storage = getStorage();
        if (!storage || typeof storage.setItem !== 'function') return;
        try {
            storage.setItem(key, value);
            if (String(key || '') === 'coc_selected_system') {
                flushSharedRoomSelectionNow('selected-system:' + String(value || ''));
            }
        } catch (e) {
            // ignore
        }
    }

    function removeStoredItem(key) {
        var storage = getStorage();
        if (!storage || typeof storage.removeItem !== 'function') return;
        try {
            storage.removeItem(key);
        } catch (e) {
            // ignore
        }
    }

    function flushSharedRoomSelectionNow(reasonInput, options) {
        try {
            if (window.settingsMirror && typeof window.settingsMirror.flushNow === 'function') {
                return window.settingsMirror.flushNow(String(reasonInput || 'room-selection'), options).catch(function () {
                    return false;
                });
            }
        } catch (e) {
            // ignore
        }
        return Promise.resolve(false);
    }

    function getRoomsLocalDirtyInfo() {
        var raw = String(getStoredItem(getRoomsLocalDirtyKey()) || '').trim();
        if (!raw) return null;
        try {
            var parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : null;
        } catch (e) {
            return {
                ts: 0,
                reason: raw
            };
        }
    }

    function markRoomsLocalDirty(reasonInput) {
        var reason = String(reasonInput || '').trim();
        try {
            setStoredItem(getRoomsLocalDirtyKey(), JSON.stringify({
                ts: Date.now(),
                reason: reason || 'room-write'
            }));
        } catch (e) {
            // ignore
        }
    }

    function clearRoomsLocalDirty() {
        removeStoredItem(getRoomsLocalDirtyKey());
    }

    async function resolveRoomsLocalDirtyInfo() {
        var info = getRoomsLocalDirtyInfo();
        if (!info) return null;
        if (String(info.reason || '') === 'saveRoom:default' && isRoomsLoginReady()) {
            clearRoomsLocalDirty();
            trace('ensureLoaded:bootstrap-dirty-cleared', {
                reason: String(info.reason || '')
            });
            return null;
        }
        return info;
    }

    function slugifyRoomId(value) {
        var base = String(value || '')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '');
        return base || '';
    }

    function sanitizeRoomId(value) {
        var id = slugifyRoomId(value);
        if (!id) return '';
        return id.substring(0, 64);
    }

    function ensureUniqueRoomId(candidateId) {
        var base = sanitizeRoomId(candidateId) || ('room-' + Date.now());
        if (!_roomsById.has(base)) return base;
        var suffix = 2;
        var next = base + '-' + suffix;
        while (_roomsById.has(next)) {
            suffix += 1;
            next = base + '-' + suffix;
        }
        return next;
    }

    function normalizeStringArray(input) {
        if (!Array.isArray(input)) return [];
        var seen = {};
        var out = [];
        for (var i = 0; i < input.length; i += 1) {
            var v = String(input[i] || '').trim();
            if (!v) continue;
            var key = v.toLowerCase();
            if (seen[key]) continue;
            seen[key] = true;
            out.push(v);
        }
        return out;
    }

    function normalizeBoolean(input, defaultValue) {
        if (input === undefined || input === null || input === '') return !!defaultValue;
        if (typeof input === 'boolean') return input;
        var value = String(input).trim().toLowerCase();
        if (!value) return !!defaultValue;
        if (value === '1' || value === 'true' || value === 'yes' || value === 'on' || value === 'enabled') return true;
        if (value === '0' || value === 'false' || value === 'no' || value === 'off' || value === 'disabled') return false;
        return !!defaultValue;
    }

    function clampInt(value, fallback, minValue, maxValue) {
        var parsed = parseInt(value, 10);
        if (!isFinite(parsed)) parsed = fallback;
        if (!isFinite(parsed)) parsed = 0;
        if (typeof minValue === 'number' && parsed < minValue) parsed = minValue;
        if (typeof maxValue === 'number' && parsed > maxValue) parsed = maxValue;
        return parsed;
    }

    function normalizeSha256Hex(value) {
        var hex = String(value || '').trim().toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(hex)) return '';
        return hex;
    }

    function splitMultilineInput(text) {
        if (text === null || text === undefined) return [];
        return normalizeStringArray(
            String(text)
                .split(/\r?\n/g)
                .map(function (line) { return String(line || '').trim(); })
                .filter(function (line) { return !!line; })
        );
    }

    function joinMultiline(values) {
        if (!Array.isArray(values) || values.length === 0) return '';
        return values.map(function (item) { return String(item || '').trim(); }).filter(Boolean).join('\n');
    }

    function safePrettyJson(value) {
        if (!value || typeof value !== 'object') return '';
        try {
            return JSON.stringify(value, null, 2);
        } catch (e) {
            return '';
        }
    }

    function tryParseJsonString(raw) {
        if (raw === null || raw === undefined || raw === '') return null;
        try {
            return JSON.parse(String(raw));
        } catch (e) {
            return null;
        }
    }

    function buildDebugSafeClone(value) {
        if (value === null || value === undefined) return value;
        var seen = [];
        try {
            return JSON.parse(JSON.stringify(value, function (_key, innerValue) {
                if (typeof innerValue === 'string' && innerValue.length > 280) {
                    return innerValue.slice(0, 280) + '...[+' + (innerValue.length - 280) + ' chars]';
                }
                if (innerValue && typeof innerValue === 'object') {
                    if (seen.indexOf(innerValue) !== -1) return '[circular]';
                    seen.push(innerValue);
                }
                return innerValue;
            }));
        } catch (e) {
            return value;
        }
    }

    function getCurrentBrandingDomSnapshot(nameInput) {
        captureDefaultsIfNeeded();
        var favicon = '';
        var faviconNode = document.querySelector('link[rel~="icon"]');
        if (faviconNode) favicon = String(faviconNode.getAttribute('href') || '').trim();

        var startIcon = '';
        var startNode = document.querySelector('.start-button .start-icon');
        if (startNode) startIcon = String(startNode.getAttribute('src') || '').trim();

        var splashImage = '';
        var splashNode = document.querySelector('#splash-screen img');
        if (splashNode) splashImage = String(splashNode.getAttribute('src') || '').trim();

        return {
            browserTitle: document.title || String(nameInput || '').trim() || _defaults.title,
            favicon: favicon,
            startIcon: startIcon,
            splashImage: splashImage,
            systemIcon: document.documentElement ? (document.documentElement.getAttribute('data-room-system-icon') || '') : ''
        };
    }

    function normalizeManifestUrl(url) {
        var value = String(url || '').trim();
        if (!value) return '';
        if (window.VellumAppRegistry && typeof window.VellumAppRegistry.normalizeManifestUrl === 'function') {
            return window.VellumAppRegistry.normalizeManifestUrl(value);
        }
        return value.replace(/^\.\//, '').toLowerCase();
    }

    function normalizeRoomManifestIdentityUrl(url) {
        var value = String(url || '').trim();
        if (!value) return '';
        try {
            var parsed = new URL(value, window.location.href);
            parsed.hash = '';
            [
                '_vellumos_manifest_ts',
                '_vellumos_cache_bust',
                '_t',
                '_',
                'cb',
                'cacheBust',
                'cache_bust'
            ].forEach(function (param) {
                parsed.searchParams.delete(param);
            });
            var entries = [];
            parsed.searchParams.forEach(function (paramValue, key) {
                entries.push([key, paramValue]);
            });
            entries.sort(function (a, b) {
                return a[0] === b[0]
                    ? String(a[1]).localeCompare(String(b[1]))
                    : String(a[0]).localeCompare(String(b[0]));
            });
            parsed.search = '';
            entries.forEach(function (entry) {
                parsed.searchParams.append(entry[0], entry[1]);
            });
            parsed.pathname = parsed.pathname.replace(/\/+$/, '');
            return parsed.toString().replace(/\/+$/, '').toLowerCase();
        } catch (e) {
            return value
                .replace(/^\.\//, '')
                .replace(/#.*$/, '')
                .replace(/([?&])(?:_vellumos_manifest_ts|_vellumos_cache_bust|_t|_|cb|cacheBust|cache_bust)=[^&]*/g, '$1')
                .replace(/[?&]+$/, '')
                .replace(/\/+$/, '')
                .toLowerCase();
        }
    }

    function getRoomManifestIdentityKeys(roomInput) {
        var room = roomInput && typeof roomInput === 'object' ? roomInput : {};
        var integrity = room.integrity && typeof room.integrity === 'object' ? room.integrity : {};
        var urls = [
            room.sourceManifestUrl,
            room.manifestUrl,
            integrity.manifestUrl,
            integrity.sourceManifestUrl
        ];
        var keys = [];
        urls.forEach(function (url) {
            var key = normalizeRoomManifestIdentityUrl(url);
            if (key && keys.indexOf(key) === -1) keys.push(key);
        });
        return keys;
    }

    function roomMatchesManifestIdentity(roomInput, manifestUrl) {
        var target = normalizeRoomManifestIdentityUrl(manifestUrl);
        if (!target) return false;
        return getRoomManifestIdentityKeys(roomInput).indexOf(target) !== -1;
    }

    function getAlreadyLoadedRoomForManifestRequest(manifestUrl, requestedRoomId) {
        var activeRoom = _activeRoom || _roomsById.get(getActiveRoomId()) || null;
        var requestedId = sanitizeRoomId(requestedRoomId || '');
        if (
            activeRoom &&
            activeRoom.id &&
            (!requestedId || String(activeRoom.id || '') === requestedId) &&
            roomMatchesManifestIdentity(activeRoom, manifestUrl)
        ) {
            return activeRoom;
        }
        var matchedRoom = null;
        _roomsById.forEach(function(room) {
            if (matchedRoom || !room || !room.id) return;
            if (requestedId && String(room.id || '') !== requestedId) return;
            if (roomMatchesManifestIdentity(room, manifestUrl)) matchedRoom = room;
        });
        return matchedRoom;
    }

    function isVersionedPublishedRoomManifestUrl(manifestUrl) {
        try {
            var parsed = new URL(String(manifestUrl || ''), window.location.href);
            return /\/rooms\/[^/]+\/releases\/[^/]+\/room-manifest\.json$/i.test(parsed.pathname);
        } catch (e) {
            return false;
        }
    }

    function roomStartupCoversRequiredApps(room) {
        var required = normalizeStringArray(
            room && room.apps && room.apps.requiredManifestUrls || []
        );
        if (required.length === 0) return true;
        var startupKeys = {};
        collectManifestUrlsFromStartupList(room && room.startupList || []).forEach(function (url) {
            var key = normalizeManifestUrl(url);
            if (key) startupKeys[key] = true;
        });
        return required.every(function (url) {
            var key = normalizeManifestUrl(url);
            return !!(key && startupKeys[key]);
        });
    }

    function getManifestUrlForInstalledAppId(appId) {
        var targetId = String(appId || '').trim();
        if (targetId && window.VellumAppRegistry && typeof window.VellumAppRegistry.getById === 'function') {
            var registered = window.VellumAppRegistry.getById(targetId);
            return registered ? String(registered.manifestUrl || '').trim() : '';
        }
        if (!targetId || typeof window.getInstalledApps !== 'function') return '';
        try {
            var apps = window.getInstalledApps() || [];
            for (var i = 0; i < apps.length; i += 1) {
                var app = apps[i];
                if (!app || String(app.id || '').trim() !== targetId) continue;
                return String(app.manifestUrl || '').trim();
            }
        } catch (e) {
            // ignore
        }
        return '';
    }

    function normalizeStartupEntry(entry) {
        var raw = String(entry || '').trim();
        if (!raw) return '';

        if (raw.indexOf('appmanifest:') === 0) {
            var manifestRaw = raw.substring(12);
            var manifestNorm = normalizeManifestUrl(manifestRaw);
            return manifestNorm ? ('appmanifest:' + manifestNorm) : '';
        }

        if (raw.indexOf('app:') === 0) {
            var appId = String(raw.substring(4) || '').trim();
            if (!appId) return '';
            var manifestUrl = getManifestUrlForInstalledAppId(appId);
            var manifestKey = normalizeManifestUrl(manifestUrl);
            if (manifestKey) return 'appmanifest:' + manifestKey;
            return 'app:' + appId;
        }

        return raw;
    }

    function normalizeStartupList(input) {
        if (!Array.isArray(input)) return [];
        var mapped = input.map(function (entry) {
            return normalizeStartupEntry(entry);
        }).filter(function (entry) {
            return !!entry;
        });
        return normalizeStringArray(mapped);
    }

    function collectManifestUrlsFromStartupList(input) {
        if (!Array.isArray(input)) return [];
        var urls = [];
        input.forEach(function (entry) {
            var raw = String(entry || '').trim();
            if (!raw) return;
            if (raw.indexOf('appmanifest:') === 0) {
                var manifestRaw = String(raw.substring(12) || '').trim();
                if (manifestRaw) urls.push(manifestRaw);
                return;
            }
            if (raw.indexOf('app:') === 0) {
                var appId = String(raw.substring(4) || '').trim();
                if (!appId) return;
                var manifestUrl = getManifestUrlForInstalledAppId(appId);
                if (manifestUrl) urls.push(manifestUrl);
            }
        });
        return normalizeStringArray(urls);
    }

    function collectManifestUrlsFromDesktopLayout(input) {
        var icons = [];
        if (Array.isArray(input)) {
            icons = input.slice();
        } else if (input && typeof input === 'object' && Array.isArray(input.icons)) {
            icons = input.icons.slice();
        }
        if (!icons.length) return [];
        var urls = [];
        icons.forEach(function (icon) {
            if (!icon || typeof icon !== 'object') return;
            var manifestUrl = String(icon.manifestUrl || '').trim();
            var actionId = String(icon.actionId || '').trim();
            var isAppShortcut = icon.type === 'app-shortcut' || actionId.indexOf('appShortcut:') === 0;
            if (!manifestUrl && isAppShortcut) {
                var appId = String(icon.appId || (actionId.indexOf('appShortcut:') === 0 ? actionId.substring(12) : '') || '').trim();
                if (appId) manifestUrl = getManifestUrlForInstalledAppId(appId);
            }
            if (manifestUrl) urls.push(manifestUrl);
        });
        return normalizeStringArray(urls);
    }

    function augmentRoomAppsWithDependencies(appsInput, startupListInput, desktopLayoutInput) {
        var apps = (appsInput && typeof appsInput === 'object') ? clone(appsInput) : {};
        var enabled = normalizeStringArray(apps.enabledManifestUrls || []);
        var required = normalizeStringArray(apps.requiredManifestUrls || []);
        var dependencyUrls = normalizeStringArray(
            collectManifestUrlsFromStartupList(startupListInput).concat(
                collectManifestUrlsFromDesktopLayout(desktopLayoutInput)
            )
        );
        dependencyUrls.forEach(function (url) {
            if (enabled.indexOf(url) === -1) enabled.push(url);
            if (required.indexOf(url) === -1) required.push(url);
        });
        return {
            enabledManifestUrls: normalizeStringArray(enabled),
            requiredManifestUrls: normalizeStringArray(required)
        };
    }

    function normalizeExplicitRoomApps(appsInput) {
        var apps = (appsInput && typeof appsInput === 'object') ? appsInput : {};
        var enabled = normalizeStringArray(apps.enabledManifestUrls || []);
        var required = normalizeStringArray(apps.requiredManifestUrls || []);
        var enabledSet = {};
        enabled.forEach(function (url) {
            var key = normalizeManifestUrl(url);
            if (key) enabledSet[key] = true;
        });
        required.forEach(function (url) {
            var key = normalizeManifestUrl(url);
            if (!key || enabledSet[key]) return;
            enabled.push(url);
            enabledSet[key] = true;
        });
        return {
            enabledManifestUrls: normalizeStringArray(enabled),
            requiredManifestUrls: required
        };
    }

    function normalizeIconPack(input) {
        if (!input || typeof input !== 'object') return null;
        var basePath = String(input.basePath || '').trim();
        var mapping = {};
        var rawMapping = (input.mapping && typeof input.mapping === 'object') ? input.mapping : {};
        Object.keys(rawMapping).forEach(function (key) {
            var target = String(rawMapping[key] || '').trim();
            if (!target) return;
            mapping[String(key)] = target;
        });
        if (!basePath && Object.keys(mapping).length === 0) return null;
        var pack = { basePath: basePath, mapping: mapping };
        if (input.scope === 'room') pack.scope = 'room';
        return pack;
    }

    function normalizeSoundPack(input) {
        if (!input || typeof input !== 'object') return null;
        var events = {};
        var rawEvents = (input.events && typeof input.events === 'object') ? input.events : {};
        Object.keys(rawEvents).forEach(function (eventName) {
            var path = String(rawEvents[eventName] || '').trim();
            if (!path) return;
            events[eventName] = path;
        });
        if (Object.keys(events).length === 0) return null;
        return { events: events };
    }

    function normalizeRoomPermissions(input) {
        var raw = (input && typeof input === 'object') ? input : {};
        var out = {};
        ROOM_CAPABILITIES.forEach(function (capability) {
            out[capability] = normalizeBoolean(raw[capability], DEFAULT_ROOM_PERMISSIONS[capability]);
        });
        return out;
    }

    function normalizeRoomLock(input) {
        var raw = (input && typeof input === 'object') ? input : {};
        if (typeof input === 'string') {
            raw = { mode: input };
        }
        var mode = String(raw.mode || '').trim().toLowerCase();
        if (ROOM_LOCK_MODES.indexOf(mode) === -1) mode = 'off';
        var isHard = mode === 'hard';
        return {
            mode: mode,
            blockRoomSwitch: normalizeBoolean(raw.blockRoomSwitch, false),
            blockAppInstall: normalizeBoolean(raw.blockAppInstall, isHard),
            blockAppUninstall: normalizeBoolean(raw.blockAppUninstall, isHard),
            blockAppUpdate: normalizeBoolean(raw.blockAppUpdate, isHard),
            blockAppearanceSettings: normalizeBoolean(raw.blockAppearanceSettings, isHard),
            strictIntegrity: normalizeBoolean(raw.strictIntegrity, isHard)
        };
    }

    function normalizeStartupDependencies(input) {
        var raw = (input && typeof input === 'object') ? input : {};
        var deps = {};
        Object.keys(raw).forEach(function (entryKey) {
            var normalizedKey = String(entryKey || '').trim();
            if (!normalizedKey) return;
            deps[normalizedKey] = normalizeStringArray(raw[entryKey]);
        });
        return deps;
    }

    function normalizeStartupWindowState(value) {
        var normalized = String(value || '').trim().toLowerCase();
        if (normalized === 'maximized' || normalized === 'maximised' || normalized === 'max') return 'maximized';
        if (normalized === 'minimized' || normalized === 'minimised' || normalized === 'min') return 'minimized';
        return 'normal';
    }

    function normalizeStartupWindowStates(input) {
        var raw = (input && typeof input === 'object') ? input : {};
        var states = {};
        Object.keys(raw).forEach(function (entryKey) {
            var normalizedKey = String(entryKey || '').trim();
            if (!normalizedKey) return;
            var state = normalizeStartupWindowState(raw[entryKey]);
            if (state !== 'normal') states[normalizedKey] = state;
        });
        return states;
    }

    function normalizeStartupPolicy(input) {
        var raw = (input && typeof input === 'object') ? input : {};
        return {
            enabled: normalizeBoolean(raw.enabled, DEFAULT_STARTUP_POLICY.enabled),
            staggerMs: clampInt(raw.staggerMs, DEFAULT_STARTUP_POLICY.staggerMs, 0, 30000),
            maxRetries: clampInt(raw.maxRetries, DEFAULT_STARTUP_POLICY.maxRetries, 0, 12),
            retryDelayMs: clampInt(raw.retryDelayMs, DEFAULT_STARTUP_POLICY.retryDelayMs, 0, 120000),
            itemTimeoutMs: clampInt(raw.itemTimeoutMs, DEFAULT_STARTUP_POLICY.itemTimeoutMs, 1000, 240000),
            maxItems: clampInt(raw.maxItems, DEFAULT_STARTUP_POLICY.maxItems, 1, 512),
            order: normalizeStringArray(raw.order),
            dependencies: normalizeStartupDependencies(raw.dependencies),
            windowStates: normalizeStartupWindowStates(raw.windowStates)
        };
    }

    function normalizeRoomIntegrity(input) {
        var raw = (input && typeof input === 'object') ? input : {};
        return {
            algorithm: String(raw.algorithm || 'SHA-256').trim() || 'SHA-256',
            manifestSha256: normalizeSha256Hex(raw.manifestSha256),
            snapshotSha256: normalizeSha256Hex(raw.snapshotSha256 || raw.roomSnapshotSha256),
            roomSha256: normalizeSha256Hex(raw.roomSha256),
            manifestUrl: String(raw.manifestUrl || raw.sourceManifestUrl || '').trim(),
            signer: String(raw.signer || '').trim(),
            signature: String(raw.signature || '').trim(),
            verifiedAt: String(raw.verifiedAt || '').trim(),
            verification: String(raw.verification || '').trim()
        };
    }

    function normalizeBranding(input) {
        if (!input || typeof input !== 'object') return {};
        return {
            browserTitle: String(input.browserTitle || '').trim(),
            favicon: String(input.favicon || '').trim(),
            startIcon: String(input.startIcon || '').trim(),
            splashImage: String(input.splashImage || '').trim(),
            systemIcon: String(input.systemIcon || '').trim()
        };
    }

    function hasBrandingValues(input) {
        var branding = normalizeBranding(input);
        return !!(branding.browserTitle || branding.favicon || branding.startIcon || branding.splashImage || branding.systemIcon);
    }

    function mergeSparseBrandingWithExisting(incomingInput, existingInput, preserveAll) {
        var incoming = normalizeBranding(incomingInput);
        var existing = normalizeBranding(existingInput);
        var merged = preserveAll ? clone(existing) : clone(incoming);
        var changed = !!preserveAll && hasBrandingValues(existing);
        ['browserTitle', 'favicon', 'startIcon', 'splashImage', 'systemIcon'].forEach(function (key) {
            if (!preserveAll && !String(incoming[key] || '').trim() && String(existing[key] || '').trim()) {
                merged[key] = existing[key];
                changed = true;
            }
        });
        return {
            changed: changed,
            branding: normalizeBranding(merged)
        };
    }

    function hasIconPackValues(input) {
        var iconPack = normalizeIconPack(input);
        if (!iconPack) return false;
        if (String(iconPack.basePath || '').trim()) return true;
        return !!(iconPack.mapping && Object.keys(iconPack.mapping).length > 0);
    }

    function hasSoundPackValues(input) {
        var soundPack = normalizeSoundPack(input);
        return !!(soundPack && soundPack.events && Object.keys(soundPack.events).length > 0);
    }

    function hasRoomAppsValues(input) {
        var apps = normalizeExplicitRoomApps(input);
        return !!(apps.enabledManifestUrls.length || apps.requiredManifestUrls.length);
    }

    function normalizeRoomAppsForCompare(input) {
        var apps = normalizeExplicitRoomApps(input);
        return {
            enabledManifestUrls: apps.enabledManifestUrls.slice().sort(),
            requiredManifestUrls: apps.requiredManifestUrls.slice().sort()
        };
    }

    function areRoomAppsEqual(a, b) {
        var left = normalizeRoomAppsForCompare(a);
        var right = normalizeRoomAppsForCompare(b);

        function sameList(x, y) {
            if (x.length !== y.length) return false;
            for (var i = 0; i < x.length; i += 1) {
                if (String(x[i] || '') !== String(y[i] || '')) return false;
            }
            return true;
        }

        return sameList(left.enabledManifestUrls, right.enabledManifestUrls) &&
            sameList(left.requiredManifestUrls, right.requiredManifestUrls);
    }

    function summarizeRoomApps(appsInput) {
        var apps = normalizeExplicitRoomApps(appsInput);
        return {
            enabledCount: apps.enabledManifestUrls.length,
            requiredCount: apps.requiredManifestUrls.length,
            text: apps.enabledManifestUrls.length + ' enabled, ' + apps.requiredManifestUrls.length + ' required'
        };
    }

    function hasDesktopLayoutValues(input) {
        var layout = normalizeDesktopLayout(input);
        return !!(layout && Array.isArray(layout.icons) && layout.icons.length > 0);
    }

    function hasObjectValues(input) {
        return !!(input && typeof input === 'object' && Object.keys(input).length > 0);
    }

    function hasOwnRoomProperty(input, key) {
        return !!(input && typeof input === 'object' && Object.prototype.hasOwnProperty.call(input, key));
    }

    function parseRoomUpdatedAtMs(value) {
        var ms = Date.parse(String(value || '').trim());
        return isFinite(ms) ? ms : 0;
    }

    function isLocalRoomPayloadNewer(localRoom, remoteRoom) {
        var localMs = parseRoomUpdatedAtMs(localRoom && localRoom.updatedAt);
        var remoteMs = parseRoomUpdatedAtMs(remoteRoom && remoteRoom.updatedAt);
        if (!localMs) return false;
        if (!remoteMs) return true;
        return localMs > remoteMs + 1000;
    }

    function mergeSparseImportedRoomWithExisting(incomingInput, existingInput, rawInput) {
        var existing = (existingInput && typeof existingInput === 'object') ? existingInput : null;
        if (!existing) return incomingInput;

        var incoming = clone(incomingInput || {});
        if (!incoming || typeof incoming !== 'object') incoming = {};
        var raw = (rawInput && typeof rawInput === 'object') ? rawInput : incoming;
        var preserved = [];
        var existingUpdatedAtMs = parseRoomUpdatedAtMs(existing.updatedAt);
        var incomingUpdatedAtMs = parseRoomUpdatedAtMs(raw.updatedAt || incoming.updatedAt);
        var localIsNewer = !!(existingUpdatedAtMs && incomingUpdatedAtMs && existingUpdatedAtMs > incomingUpdatedAtMs + 1000);

        function preserve(key) {
            incoming[key] = clone(existing[key]);
            preserved.push(key);
        }

        var mergedBranding = mergeSparseBrandingWithExisting(incoming.branding, existing.branding, localIsNewer);
        if (mergedBranding.changed) {
            incoming.branding = mergedBranding.branding;
            preserved.push(localIsNewer ? 'branding' : 'branding-missing-fields');
        }
        if ((localIsNewer || !hasIconPackValues(incoming.iconPack)) && hasIconPackValues(existing.iconPack)) {
            preserve('iconPack');
        }
        if ((localIsNewer || !hasRoomAppsValues(incoming.apps)) && hasRoomAppsValues(existing.apps)) {
            preserve('apps');
        }
        if ((localIsNewer || !hasOwnRoomProperty(raw, 'startupList') || !Array.isArray(raw.startupList) || raw.startupList.length === 0) &&
            Array.isArray(existing.startupList) && existing.startupList.length > 0) {
            preserve('startupList');
        }
        if ((localIsNewer || !hasOwnRoomProperty(raw, 'desktopLayout') || !hasDesktopLayoutValues(incoming.desktopLayout)) &&
            hasDesktopLayoutValues(existing.desktopLayout)) {
            preserve('desktopLayout');
        }
        if ((localIsNewer || !hasOwnRoomProperty(raw, 'theme') || !hasObjectValues(incoming.theme)) && hasObjectValues(existing.theme)) {
            preserve('theme');
        }
        if ((localIsNewer || !hasOwnRoomProperty(raw, 'soundPack') || !hasSoundPackValues(incoming.soundPack)) && hasSoundPackValues(existing.soundPack)) {
            preserve('soundPack');
        }
        if ((localIsNewer || !hasOwnRoomProperty(raw, 'startupPolicy')) && existing.startupPolicy && typeof existing.startupPolicy === 'object') {
            preserve('startupPolicy');
        }
        if ((localIsNewer || !hasOwnRoomProperty(raw, 'lock')) && existing.lock && typeof existing.lock === 'object') {
            preserve('lock');
        }
        if ((localIsNewer || !hasOwnRoomProperty(raw, 'permissions')) && existing.permissions && typeof existing.permissions === 'object') {
            preserve('permissions');
        }

        if (preserved.length > 0) {
            trace('manifest-install:preserved-existing-fields', {
                roomId: String(incoming.id || existing.id || ''),
                fields: preserved,
                localIsNewer: localIsNewer,
                existingUpdatedAt: String(existing.updatedAt || ''),
                incomingUpdatedAt: String(raw.updatedAt || incoming.updatedAt || '')
            });
        }

        return incoming;
    }

    function normalizeThemePayload(input) {
        if (!input || typeof input !== 'object') return null;
        // Keep opaque model from theme export/apply pipeline.
        return clone(input);
    }

    function normalizeDesktopLayout(input) {
        if (Array.isArray(input)) {
            return { icons: clone(input) };
        }
        if (input && typeof input === 'object') {
            if (Array.isArray(input.icons)) {
                return {
                    icons: clone(input.icons)
                };
            }
            return clone(input);
        }
        return null;
    }

    function normalizeRoomPayload(raw, options) {
        var opts = options || {};
        var input = (raw && typeof raw === 'object') ? raw : {};

        var id = sanitizeRoomId(input.id || input.roomId || input.slug || '');
        if (!id && !opts.allowMissingId) {
            id = sanitizeRoomId(input.name || '') || ('room-' + Date.now());
        }

        var name = String(input.name || id || 'Room').trim();
        if (!name) name = 'Room';

        var compatSystemId = String(input.compatSystemId || input.systemId || '').trim() || 'coc-4e';
        var version = String(input.version || '1.0').trim() || '1.0';

        var apps = (input.apps && typeof input.apps === 'object') ? input.apps : {};

        var desktopLayout = normalizeDesktopLayout(input.desktopLayout);
        var startupList = normalizeStartupList(input.startupList);
        var normalizedApps = normalizeExplicitRoomApps(apps);
        if (opts.augmentAppDependencies === true) {
            normalizedApps = augmentRoomAppsWithDependencies(normalizedApps, startupList, desktopLayout);
        }
        return {
            type: ROOM_TYPE,
            schema: ROOM_SCHEMA,
            id: id,
            name: name.substring(0, 120),
            version: version.substring(0, 40),
            compatSystemId: compatSystemId.substring(0, 80),
            updatedAt: String(input.updatedAt || nowIso()),
            createdAt: String(input.createdAt || nowIso()),
            sourceManifestUrl: String(input.sourceManifestUrl || input.manifestUrl || '').trim(),
            branding: normalizeBranding(input.branding),
            theme: normalizeThemePayload(input.theme),
            iconPack: normalizeIconPack(input.iconPack),
            soundPack: normalizeSoundPack(input.soundPack),
            lock: normalizeRoomLock(input.lock),
            permissions: normalizeRoomPermissions(input.permissions),
            startupPolicy: normalizeStartupPolicy(input.startupPolicy),
            integrity: normalizeRoomIntegrity(input.integrity),
            apps: normalizedApps,
            desktopLayout: desktopLayout,
            startupList: startupList
        };
    }

    function buildRegistryPayload() {
        var rooms = [];
        _roomsById.forEach(function (room) {
            rooms.push({
                id: room.id,
                name: room.name,
                version: room.version,
                compatSystemId: room.compatSystemId,
                file: getRoomFilePath(room.id),
                updatedAt: room.updatedAt || nowIso()
            });
        });
        rooms.sort(function (a, b) {
            return String(a.name || a.id).localeCompare(String(b.name || b.id));
        });
        return {
            type: 'room-registry',
            schema: ROOM_REGISTRY_SCHEMA,
            updatedAt: nowIso(),
            rooms: rooms
        };
    }

    function hasVirtualFS() {
        return !!(window.virtualFS && typeof window.virtualFS.read === 'function' && typeof window.virtualFS.write === 'function');
    }

    function hasServerFiles() {
        return !!(
            window.serverFiles &&
            typeof window.serverFiles.downloadFile === 'function' &&
            typeof window.serverFiles.uploadFile === 'function' &&
            typeof window.serverFiles.listDir === 'function' &&
            typeof window.serverFiles.mkdir === 'function'
        );
    }

    function isRemoteRoomsAvailable() {
        if (!hasServerFiles()) return false;
        try {
            if (window.loginManager && typeof window.loginManager.isLoggedIn === 'function') {
                if (!window.loginManager.isLoggedIn()) return false;
                if (typeof window.loginManager.isOffline === 'function' && window.loginManager.isOffline()) return false;
            }
        } catch (e) {
            return false;
        }
        return !!getRoomsUserName();
    }

    function isStorageReadOnlyMode() {
        try {
            return !!(window.storageHealth && typeof window.storageHealth.isReadOnlyMode === 'function' && window.storageHealth.isReadOnlyMode());
        } catch (e) {
            return false;
        }
    }

    function isRoomsRemoteFirstMode() {
        if (isStorageReadOnlyMode()) return false;
        try {
            return !!(window.storageHealth && typeof window.storageHealth.isLowStorageMode === 'function' &&
                window.storageHealth.isLowStorageMode() && isRemoteRoomsAvailable());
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

    function requiresRemoteForRoomWrite() {
        return isStorageLowMode() && !isRemoteRoomsAvailable();
    }

    async function ensureServerDirPath(dirPath) {
        if (!isRemoteRoomsAvailable()) return false;
        var normalized = String(dirPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!normalized) return true;
        var parts = normalized.split('/').filter(Boolean);
        var current = '';
        for (var i = 0; i < parts.length; i += 1) {
            current = current ? (current + '/' + parts[i]) : parts[i];
            try {
                await window.serverFiles.mkdir(current, {
                    filePriority: 'background',
                    fileOrigin: 'rooms:mkdir',
                    fileDeadlineMs: 120000
                });
            } catch (eMkdir) {
                var message = String(eMkdir && eMkdir.message || eMkdir || '').trim();
                if (message !== 'ALREADY_EXISTS') throw eMkdir;
            }
        }
        return true;
    }

    function getRemoteRoomFilename(roomId) {
        return sanitizeRoomId(roomId || '') + '.room.json';
    }

    function getRemoteRoomFilePath(roomId) {
        var fileName = getRemoteRoomFilename(roomId);
        return fileName ? (ROOMS_REMOTE_DIR + '/' + fileName) : '';
    }

    function mapRemoteRoomsPathToLogicalPath(path) {
        var normalized = String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!normalized) return '';
        if (normalized === ROOMS_REMOTE_REGISTRY_FILE) return getRoomsRegistryPath();
        if (normalized.indexOf(ROOMS_REMOTE_DIR + '/') !== 0) return '';
        var fileName = normalized.substring((ROOMS_REMOTE_DIR + '/').length);
        if (!/\.room\.json$/i.test(fileName)) return '';
        return getRoomFilePath(fileName.replace(/\.room\.json$/i, ''));
    }

    async function readJsonFromServer(path) {
        var logicalPath = mapRemoteRoomsPathToLogicalPath(path);
        var useProtectedStorage = !!(logicalPath && window.storageE2EE &&
            typeof window.storageE2EE.isProtectedPath === 'function' &&
            window.storageE2EE.isProtectedPath(logicalPath) &&
            typeof window.storageE2EE.readJson === 'function');
        if (useProtectedStorage) {
            var protectedPayload = await window.storageE2EE.readJson(logicalPath);
            if (protectedPayload) return protectedPayload;
        }
        if (!isRemoteRoomsAvailable()) return null;
        try {
            var result = await window.serverFiles.downloadFile(path, {
                responseType: 'blob',
                filePriority: 'background',
                fileOrigin: 'rooms:read',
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
                        logicalPath,
                        parsed,
                        ROOMS_APP_ID,
                        getNonInteractiveVfsOptions('rooms:migrate-protected')
                    );
                    await window.serverFiles.deleteFile(path, {
                        filePriority: 'background',
                        fileOrigin: 'rooms:migrate-delete',
                        fileDeadlineMs: 120000
                    }).catch(function () { return false; });
                } catch (eProtectedMigrate) { /* ignore */ }
            }
            return parsed && typeof parsed === 'object' ? parsed : null;
        } catch (e) {
            var message = String(e && e.message || e || '').trim();
            if (message === 'FILE_NOT_FOUND' || message === 'DIR_NOT_FOUND' || message === 'NOT_LOGGED_IN') return null;
            trace('remote-read:error', {
                path: path,
                error: message
            });
            return null;
        }
    }

    async function writeJsonToServer(path, data) {
        var logicalPath = mapRemoteRoomsPathToLogicalPath(path);
        if (logicalPath && window.storageE2EE &&
            typeof window.storageE2EE.isProtectedPath === 'function' &&
            window.storageE2EE.isProtectedPath(logicalPath) &&
            typeof window.storageE2EE.writeJson === 'function') {
            try {
                await window.storageE2EE.writeJson(
                    logicalPath,
                    data,
                    ROOMS_APP_ID,
                    getNonInteractiveVfsOptions('rooms:remote-write')
                );
                return true;
            } catch (eProtectedWrite) {
                trace('remote-write:error', {
                    path: path,
                    error: eProtectedWrite && eProtectedWrite.message ? eProtectedWrite.message : String(eProtectedWrite || 'unknown')
                });
                return false;
            }
        }
        if (!isRemoteRoomsAvailable()) return false;
        try {
            var normalized = String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            var slashIdx = normalized.lastIndexOf('/');
            var dirPath = slashIdx >= 0 ? normalized.substring(0, slashIdx) : '';
            var fileName = slashIdx >= 0 ? normalized.substring(slashIdx + 1) : normalized;
            if (!fileName) return false;
            if (dirPath) {
                await ensureServerDirPath(dirPath);
            }
            await window.serverFiles.uploadFile(fileName, new Blob([JSON.stringify(data, null, 2)], {
                type: 'application/json'
            }), dirPath, {
                filePriority: 'background',
                fileOrigin: 'rooms:write',
                fileDeadlineMs: 120000
            });
            return true;
        } catch (e) {
            trace('remote-write:error', {
                path: path,
                error: e && e.message ? e.message : String(e || 'unknown')
            });
            return false;
        }
    }

    async function deleteServerFileIfExists(path) {
        var logicalPath = mapRemoteRoomsPathToLogicalPath(path);
        if (logicalPath && window.storageE2EE &&
            typeof window.storageE2EE.isProtectedPath === 'function' &&
            window.storageE2EE.isProtectedPath(logicalPath) &&
            typeof window.storageE2EE.deletePermanently === 'function') {
            try {
                await window.storageE2EE.deletePermanently(
                    logicalPath,
                    getNonInteractiveVfsOptions('rooms:remote-delete')
                );
                return true;
            } catch (eProtectedDelete) {
                return false;
            }
        }
        if (!isRemoteRoomsAvailable()) return false;
        try {
            await window.serverFiles.deleteFile(path, {
                filePriority: 'background',
                fileOrigin: 'rooms:delete',
                fileDeadlineMs: 120000
            });
            return true;
        } catch (e) {
            var message = String(e && e.message || e || '').trim();
            if (message === 'FILE_NOT_FOUND' || message === 'DIR_NOT_FOUND') return false;
            throw e;
        }
    }

    function getRoomsUserName() {
        var username = '';
        try {
            var identity = getPlayerIdentityContext();
            if (identity && typeof identity === 'object') {
                username = String(identity.storageOwner || '').trim().toLowerCase();
            }
        } catch (e0) { /* ignore */ }
        try {
            if (!username && window.loginManager && typeof window.loginManager.getUsername === 'function') {
                username = String(window.loginManager.getUsername() || '').trim().toLowerCase();
            }
        } catch (e) { /* ignore */ }
        try {
            if (!username) {
                username = String(getStoredItem('coc_login_username') || '').trim().toLowerCase();
            }
        } catch (e2) { /* ignore */ }
        try {
            if (!username && window.userManager && typeof window.userManager.getCurrentUser === 'function') {
                username = String(window.userManager.getCurrentUser() || '').trim().toLowerCase();
            }
        } catch (e3) { /* ignore */ }
        username = username.replace(/[\\\/]+/g, '').replace(/[^a-z0-9._-]/gi, '_').trim();
        return username || 'local';
    }

    function getRoomsUserDir() {
        return ROOMS_USERS_DIR + '/' + getRoomsUserName();
    }

    function getRoomsRegistryPath() {
        return getRoomsUserDir() + '/' + ROOMS_REGISTRY_FILE;
    }

    function getRoomFilePath(roomId) {
        return getRoomsUserDir() + '/' + sanitizeRoomId(roomId || '') + '.room.json';
    }

    function getRoomsLocalDirtyKey() {
        return ROOMS_LOCAL_DIRTY_KEY_BASE + '__' + getRoomsUserName();
    }

    function getRoomsDeleteTombstonesKey() {
        return ROOMS_DELETE_TOMBSTONES_KEY_BASE + '__' + getRoomsUserName();
    }

    function getRoomsGlobalDeleteTombstonesKey() {
        return ROOMS_DELETE_TOMBSTONES_KEY_BASE + '__global';
    }

    function getRoomsFallbackRegistryKey() {
        return ROOMS_FALLBACK_REGISTRY_KEY_BASE + '__' + getRoomsUserName();
    }

    function getRoomsFallbackRoomKey(roomIdInput) {
        var roomId = sanitizeRoomId(roomIdInput || '');
        return ROOMS_FALLBACK_ROOM_KEY_BASE + '__' + getRoomsUserName() + '__' + (roomId || ROOM_DEFAULT_ID);
    }

    function getRoomsFallbackRoomAppsKey(roomIdInput) {
        var roomId = sanitizeRoomId(roomIdInput || '');
        return ROOMS_FALLBACK_ROOM_APPS_KEY_BASE + '__' + getRoomsUserName() + '__' + (roomId || ROOM_DEFAULT_ID);
    }

    function getRoomsFallbackRoomStartupKey(roomIdInput) {
        var roomId = sanitizeRoomId(roomIdInput || '');
        return ROOMS_FALLBACK_ROOM_STARTUP_KEY_BASE + '__' + getRoomsUserName() + '__' + (roomId || ROOM_DEFAULT_ID);
    }

    function getRoomsRuntimeStorageKey(baseKey) {
        return String(baseKey || '').trim() + '__' + getRoomsUserName();
    }

    function readRoomsRuntimeStorage(baseKey) {
        return getStoredItem(getRoomsRuntimeStorageKey(baseKey));
    }

    function writeRoomsRuntimeStorage(baseKey, value) {
        setStoredItem(getRoomsRuntimeStorageKey(baseKey), value);
    }

    function removeRoomsRuntimeStorage(baseKey) {
        removeStoredItem(getRoomsRuntimeStorageKey(baseKey));
    }

    function shouldReadLegacyRoomRuntimeStorage() {
        try {
            var identity = getPlayerIdentityContext();
            if (identity && identity.mode === 'tsim' && identity.storageOwner) return false;
        } catch (e) { /* ignore */ }
        return getRoomsUserName() === 'local';
    }

    function handleRoomsIdentityContextChanged() {
        var owner = getRoomsUserName();
        if (!_lastRoomsStorageOwner) {
            _lastRoomsStorageOwner = owner;
            updateStartMenuRoomLabel(_activeRoom);
            updateRoomManagerOwnerLabels();
            renderRoomManagerOverviewStatus();
            return;
        }
        if (owner === _lastRoomsStorageOwner) {
            updateStartMenuRoomLabel(_activeRoom);
            updateRoomManagerOwnerLabels();
            renderRoomManagerOverviewStatus();
            return;
        }
        _lastRoomsStorageOwner = owner;
        _roomsById.clear();
        _activeRoomId = '';
        _activeRoom = null;
        _activeIconPack = null;
        _loadPromise = null;
        _backgroundRefreshPromise = null;
        ensureLoaded(false, {
            skipSettingsRefreshWait: true,
            skipRemoteSync: true
        }).then(function () {
            updateStartMenuRoomLabel(_activeRoom);
            refreshOpenRoomUi();
        }).catch(function () {
            updateStartMenuRoomLabel(null);
            refreshOpenRoomUi();
        });
    }

    function readRoomsDeleteTombstonesFromKey(key) {
        var raw = String(getStoredItem(key) || '').trim();
        if (!raw) return {};
        try {
            var parsed = JSON.parse(raw);
            var source = parsed && parsed.rooms && typeof parsed.rooms === 'object' ? parsed.rooms : parsed;
            var out = {};
            Object.keys(source || {}).forEach(function (roomId) {
                var id = sanitizeRoomId(roomId || '');
                var ts = Number(source[roomId]) || 0;
                if (id && ts > 0) out[id] = ts;
            });
            return out;
        } catch (e) {
            return {};
        }
    }

    function writeRoomsDeleteTombstonesToKey(key, tombstones) {
        var rooms = {};
        Object.keys(tombstones || {}).forEach(function (roomId) {
            var id = sanitizeRoomId(roomId || '');
            var ts = Number(tombstones[roomId]) || 0;
            if (id && ts > 0) rooms[id] = ts;
        });
        if (!Object.keys(rooms).length) {
            removeStoredItem(key);
            return;
        }
        setStoredItem(key, JSON.stringify({
            updatedAt: Date.now(),
            rooms: rooms
        }));
    }

    function readRoomsDeleteTombstones() {
        var scoped = readRoomsDeleteTombstonesFromKey(getRoomsDeleteTombstonesKey());
        var global = readRoomsDeleteTombstonesFromKey(getRoomsGlobalDeleteTombstonesKey());
        var merged = {};
        Object.keys(global).forEach(function (roomId) {
            merged[roomId] = global[roomId];
        });
        Object.keys(scoped).forEach(function (roomId) {
            merged[roomId] = Math.max(Number(merged[roomId]) || 0, Number(scoped[roomId]) || 0);
        });
        return merged;
    }

    function markRoomDeleteTombstone(roomId) {
        var id = sanitizeRoomId(roomId || '');
        if (!id) return;
        var ts = Date.now();
        var scoped = readRoomsDeleteTombstonesFromKey(getRoomsDeleteTombstonesKey());
        var global = readRoomsDeleteTombstonesFromKey(getRoomsGlobalDeleteTombstonesKey());
        scoped[id] = ts;
        global[id] = ts;
        writeRoomsDeleteTombstonesToKey(getRoomsDeleteTombstonesKey(), scoped);
        writeRoomsDeleteTombstonesToKey(getRoomsGlobalDeleteTombstonesKey(), global);
    }

    function clearRoomDeleteTombstone(roomId) {
        var id = sanitizeRoomId(roomId || '');
        if (!id) return;
        var scoped = readRoomsDeleteTombstonesFromKey(getRoomsDeleteTombstonesKey());
        var global = readRoomsDeleteTombstonesFromKey(getRoomsGlobalDeleteTombstonesKey());
        var changed = false;
        if (scoped[id]) {
            delete scoped[id];
            changed = true;
        }
        if (global[id]) {
            delete global[id];
            changed = true;
        }
        if (!changed) return;
        writeRoomsDeleteTombstonesToKey(getRoomsDeleteTombstonesKey(), scoped);
        writeRoomsDeleteTombstonesToKey(getRoomsGlobalDeleteTombstonesKey(), global);
    }

    function clearRoomsDeleteTombstones() {
        removeStoredItem(getRoomsDeleteTombstonesKey());
        removeStoredItem(getRoomsGlobalDeleteTombstonesKey());
    }

    function hasRoomDeleteTombstones() {
        return Object.keys(readRoomsDeleteTombstones()).length > 0;
    }

    function filterRegistryByDeleteTombstones(registryInput) {
        var registry = normalizeRegistryPayload(registryInput);
        if (!registry) return registryInput;
        var tombstones = readRoomsDeleteTombstones();
        var tombstoneIds = Object.keys(tombstones);
        if (!tombstoneIds.length) return registry;
        var filtered = clone(registry);
        filtered.rooms = (registry.rooms || []).filter(function (roomMeta) {
            var id = sanitizeRoomId(roomMeta && roomMeta.id ? roomMeta.id : '');
            return !id || !tombstones[id];
        });
        if (filtered.rooms.length !== registry.rooms.length) {
            filtered.updatedAt = nowIso();
            markRoomsLocalDirty('delete-tombstones-filtered-remote');
        }
        return filtered;
    }

    async function ensureRoomsDir() {
        if (!hasVirtualFS()) return;
        var roomsUserDir = getRoomsUserDir();
        if (typeof window.virtualFS.mkdir === 'function') {
            try {
                await window.virtualFS.mkdir(ROOMS_DIR, ROOMS_APP_ID, getNonInteractiveVfsOptions('rooms:ensure-dir'));
            } catch (e) {
                // directory may already exist
            }
            try {
                await window.virtualFS.mkdir(ROOMS_USERS_DIR, ROOMS_APP_ID, getNonInteractiveVfsOptions('rooms:ensure-dir'));
            } catch (eUsersDir) {
                // directory may already exist
            }
            try {
                await window.virtualFS.mkdir(roomsUserDir, ROOMS_APP_ID, getNonInteractiveVfsOptions('rooms:ensure-dir'));
            } catch (eUserDir) {
                // directory may already exist
            }
        }
        if (window.dirMirror && typeof window.dirMirror.disableMirror === 'function') {
            try {
                await window.dirMirror.disableMirror(ROOMS_DIR);
            } catch (eDisableMirror) {
                // ignore
            }
        }
        if (isRemoteRoomsAvailable()) {
            try {
                var useStorageE2ee = !!(window.storageE2EE &&
                    typeof window.storageE2EE.isProtectedPath === 'function' &&
                    window.storageE2EE.isProtectedPath(getRoomsRegistryPath()));
                if (!useStorageE2ee) {
                    await ensureServerDirPath(ROOMS_REMOTE_DIR);
                }
            } catch (eRemoteDir) {
                // ignore
            }
        }
    }

    function beginRoomManifestStartupTransaction(manifestUrl) {
        var target = String(manifestUrl || '').trim();
        if (!target) return function () {};
        if (_roomManifestStartupDepth === 0) {
            _roomManifestStartupBarrier = new Promise(function (resolve) {
                _roomManifestStartupBarrierResolve = resolve;
            });
            trace('manifest-startup:barrier-open', { manifestUrl: target });
        }
        _roomManifestStartupDepth += 1;
        var finished = false;
        return function () {
            if (finished) return;
            finished = true;
            _roomManifestStartupDepth = Math.max(0, _roomManifestStartupDepth - 1);
            if (_roomManifestStartupDepth > 0) return;
            var resolveBarrier = _roomManifestStartupBarrierResolve;
            _roomManifestStartupBarrier = null;
            _roomManifestStartupBarrierResolve = null;
            if (resolveBarrier) resolveBarrier();
            trace('manifest-startup:barrier-closed', { manifestUrl: target });
        };
    }

    function getPendingRoomManifestStartupUrl() {
        try {
            var params = new URLSearchParams(window.location.search || '');
            return String(
                params.get('room_manifest') ||
                params.get('roomManifest') ||
                params.get('room-manifest') ||
                ''
            ).trim();
        } catch (e) {
            return '';
        }
    }

    function flushDeferredBackgroundRoomRefresh() {
        var trigger = String(_deferredBackgroundRefreshTrigger || '').trim();
        if (!trigger) return;
        _deferredBackgroundRefreshTrigger = '';
        setTimeout(function () {
            queueBackgroundRoomRefresh('after-manifest:' + trigger).catch(function () {});
        }, 0);
    }

    function queueBackgroundRoomRefresh(trigger) {
        if (_backgroundRefreshPromise) return _backgroundRefreshPromise;
        if (!_roomManifestStartupBarrier && getPendingRoomManifestStartupUrl()) {
            _deferredBackgroundRefreshTrigger = String(trigger || 'manifest-startup');
            trace('background-refresh:deferred-for-manifest', {
                trigger: _deferredBackgroundRefreshTrigger
            });
            return Promise.resolve(null);
        }
        var startupBarrier = _roomManifestStartupBarrier;
        _backgroundRefreshPromise = Promise.resolve().then(function () {
            if (startupBarrier) {
                trace('background-refresh:wait-manifest', {
                    trigger: String(trigger || '')
                });
                return startupBarrier.catch(function () {});
            }
            return null;
        }).then(function () {
            trace('background-refresh:start', {
                trigger: String(trigger || '')
            });
            return ensureLoaded(true, {
                backgroundRefresh: true
            });
        }).then(function () {
            refreshOpenRoomUi();
            trace('background-refresh:done', {
                trigger: String(trigger || '')
            });
        }).catch(function (err) {
            trace('background-refresh:error', {
                trigger: String(trigger || ''),
                error: err && err.message ? err.message : String(err || 'unknown')
            });
        }).finally(function () {
            _backgroundRefreshPromise = null;
        });
        return _backgroundRefreshPromise;
    }

    async function readJsonFromVfs(path) {
        if (!hasVirtualFS()) return null;
        try {
            var result = await window.virtualFS.read(path);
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
            if (text.charCodeAt && text.charCodeAt(0) === 0xFEFF) {
                text = text.slice(1);
            }
            var parsed = JSON.parse(text);
            if (!parsed || typeof parsed !== 'object') return null;
            return parsed;
        } catch (e) {
            return null;
        }
    }

    async function writeJsonToVfs(path, data) {
        if (!hasVirtualFS()) return false;
        if (isStorageReadOnlyMode()) return false;
        try {
            await window.virtualFS.write(
                path,
                JSON.stringify(data, null, 2),
                ROOMS_APP_ID,
                'application/json',
                getNonInteractiveVfsOptions('rooms:write-vfs')
            );
            if (typeof window.virtualFS.chmod === 'function') {
                try { await window.virtualFS.chmod(path, '664'); } catch (e2) {}
            }
            return true;
        } catch (e) {
            return false;
        }
    }

    async function pushRoomsMirrorNow() {
        if (window.storageE2EE &&
            typeof window.storageE2EE.isProtectedPath === 'function' &&
            window.storageE2EE.isProtectedPath(getRoomsRegistryPath())) {
            clearRoomsLocalDirty();
            return true;
        }
        if (!isRemoteRoomsAvailable()) return false;
        try {
            await ensureRoomsDir();
            var payload = await loadRegistry() || buildRegistryPayload();
            var expectedFiles = {};
            var allSynced = true;
            if (!(await writeJsonToServer(ROOMS_REMOTE_REGISTRY_FILE, payload))) {
                allSynced = false;
            }
            for (var i = 0; i < payload.rooms.length; i += 1) {
                var roomMeta = payload.rooms[i] || {};
                var roomId = sanitizeRoomId(roomMeta.id || '');
                if (!roomId) continue;
                var localRoom = _roomsById.get(roomId) || await readJsonFromVfs(getRoomFilePath(roomId)) || readFallbackRoom(roomId);
                if (!localRoom) continue;
                var remoteFilePath = getRemoteRoomFilePath(roomId);
                if (!remoteFilePath) continue;
                expectedFiles[getRemoteRoomFilename(roomId)] = true;
                if (!(await writeJsonToServer(remoteFilePath, localRoom))) {
                    allSynced = false;
                }
            }
            try {
                var remoteEntries = await window.serverFiles.listDir(ROOMS_REMOTE_DIR, true, {
                    filePriority: 'background',
                    fileOrigin: 'rooms:mirror-list',
                    fileDeadlineMs: 120000
                });
                for (var j = 0; j < (remoteEntries || []).length; j += 1) {
                    var entry = remoteEntries[j] || {};
                    var rawEntryName = String(entry.name || entry.path || '').replace(/\\/g, '/').replace(/\/$/g, '');
                    var entryName = rawEntryName.split('/').pop();
                    if (!entryName || entryName === ROOMS_REGISTRY_FILE) continue;
                    if (!/\.room\.json$/i.test(entryName)) continue;
                    if (expectedFiles[entryName]) continue;
                    var deletePath = rawEntryName.indexOf(ROOMS_REMOTE_DIR + '/') === 0
                        ? rawEntryName
                        : (ROOMS_REMOTE_DIR + '/' + entryName);
                    if (!(await deleteServerFileIfExists(deletePath))) {
                        allSynced = false;
                    }
                }
            } catch (eListRemote) {
                allSynced = false;
            }
            if (allSynced) {
                clearRoomsLocalDirty();
                return true;
            }
            markRoomsLocalDirty('rooms-mirror-push-failed');
            return false;
        } catch (e) {
            markRoomsLocalDirty('rooms-mirror-push-error');
            return false;
        }
    }

    function queueRoomsMirrorPush(trigger, delayMs) {
        if (_backgroundMirrorPushPromise) return _backgroundMirrorPushPromise;
        _backgroundMirrorPushPromise = new Promise(function (resolve) {
            setTimeout(resolve, Math.max(0, Number(delayMs) || 0));
        }).then(function () {
            trace('rooms-push:background-start', {
                trigger: String(trigger || '')
            });
            return pushRoomsMirrorNow();
        }).then(function (pushed) {
            trace('rooms-push:background-done', {
                trigger: String(trigger || ''),
                pushed: !!pushed
            });
            return pushed;
        }).catch(function (error) {
            trace('rooms-push:background-error', {
                trigger: String(trigger || ''),
                error: error && error.message ? error.message : String(error || 'unknown')
            });
            return false;
        }).finally(function () {
            _backgroundMirrorPushPromise = null;
        });
        return _backgroundMirrorPushPromise;
    }

    function isRoomsLoginReady() {
        try {
            if (window.loginManager && typeof window.loginManager.isLoggedIn === 'function') {
                return !!window.loginManager.isLoggedIn();
            }
        } catch (e) {
            // ignore
        }
        try {
            var sessionRaw = String(getStoredItem('coc_login_session') || '').trim();
            if (sessionRaw) {
                var parsed = JSON.parse(sessionRaw);
                if (parsed && parsed.loggedIn) return true;
            }
        } catch (e2) {
            // ignore
        }
        return !!String(getStoredItem('coc_login_username') || '').trim();
    }

    async function waitForRoomsStartupIdentity() {
        try {
            if (window.loginManager && typeof window.loginManager.initializeStartup === 'function') {
                return await window.loginManager.initializeStartup();
            }
            if (typeof window.initializeLoginStartupSafe === 'function') {
                return await window.initializeLoginStartupSafe();
            }
        } catch (e) {
            trace('startup-identity:error', {
                error: e && e.message ? e.message : String(e || 'unknown')
            });
        }
        return null;
    }

    function bindRoomLoginSync() {
        if (_roomLoginSyncBound) return;
        _roomLoginSyncBound = true;

        window.addEventListener('loginStateChanged', function (event) {
            var detail = (event && event.detail && typeof event.detail === 'object') ? event.detail : {};
            if (!detail.loggedIn) return;
            Promise.resolve().then(function () {
                var waitForSettings = Promise.resolve();
                if (window.settingsMirror && typeof window.settingsMirror.waitForActiveRefresh === 'function') {
                    waitForSettings = window.settingsMirror.waitForActiveRefresh().catch(function () {
                        return null;
                    });
                }
                return waitForSettings;
            }).then(function () {
                _activeRoomId = '';
                _activeRoom = null;
                _activeIconPack = null;
                return queueBackgroundRoomRefresh('loginStateChanged');
            }).then(function () {
                var nextActiveId = readStoredActiveRoomId();
                if (nextActiveId && _roomsById.has(nextActiveId) && (!_activeRoom || _activeRoom.id !== nextActiveId)) {
                    setActiveRoomId(nextActiveId);
                    return applyRoomInPlace(_roomsById.get(nextActiveId), {
                        fullReload: false,
                        showProgress: false,
                        persistCurrentBeforeSwitch: false,
                        silentRepair: true
                    });
                }
            }).then(function () {
                refreshOpenRoomUi();
            }).catch(function () {
                // ignore mirror refresh failures on login
            });
        });
    }

    function bindRoomSettingsMirrorSync() {
        if (_roomSettingsMirrorSyncBound) return;
        _roomSettingsMirrorSyncBound = true;

        window.addEventListener('settingsMirrorRestored', function (event) {
            var detail = (event && event.detail && typeof event.detail === 'object') ? event.detail : {};
            if (!(detail.applied > 0) || !detail.roomRelatedChanged) return;
            var previousActiveId = _activeRoom ? String(_activeRoom.id || '') : String(getActiveRoomId() || '');
            _activeRoomId = '';
            queueBackgroundRoomRefresh('settingsMirrorRestored').then(function () {
                var nextActiveId = getActiveRoomId();
                if (!nextActiveId || nextActiveId === previousActiveId || !_roomsById.has(nextActiveId)) return null;
                return applyRoomInPlace(_roomsById.get(nextActiveId), {
                    fullReload: false,
                    showProgress: false,
                    persistCurrentBeforeSwitch: false,
                    silentRepair: true
                });
            }).then(function () {
                refreshOpenRoomUi();
            }).catch(function () {
                // ignore sync failures
            });
        });
    }

    async function withRoomBrandingPersistenceSuppressed(task) {
        _roomBrandingPersistSuppressDepth += 1;
        try {
            return await task();
        } finally {
            _roomBrandingPersistSuppressDepth = Math.max(0, _roomBrandingPersistSuppressDepth - 1);
        }
    }

    function bindRoomBrandingApplyHook() {
        if (_roomBrandingApplyHookBound) return;
        if (typeof window.applyThemeBrandingSettingsFromData !== 'function') return;

        var original = window.applyThemeBrandingSettingsFromData;
        if (original.__roomBrandingPersistHooked) {
            _roomBrandingApplyHookBound = true;
            return;
        }

        var wrapped = function (settingsInput, options) {
            var result = original.apply(this, arguments);
            try {
                if (_roomBrandingPersistSuppressDepth > 0) return result;
                var opts = (options && typeof options === 'object') ? options : {};
                if (opts.save === false) return result;
                var incoming = (settingsInput && typeof settingsInput === 'object') ? settingsInput : {};
                var brandingPayload = {
                    browserTitle: String(incoming.browserTitle || '').trim(),
                    favicon: String(incoming.favicon || '').trim(),
                    startIcon: String(incoming.startIcon || '').trim(),
                    splashImage: String(incoming.splashImage || incoming.loadingIcon || '').trim(),
                    systemIcon: String(incoming.systemIcon || '').trim()
                };
                writeLastBrandingDebugSnapshot('branding-apply-hook', _activeRoom, {
                    brandingPayload: buildDebugSafeClone(brandingPayload),
                    options: buildDebugSafeClone(opts)
                });
                if ((brandingPayload.browserTitle || brandingPayload.favicon || brandingPayload.startIcon || brandingPayload.splashImage || brandingPayload.systemIcon
                    || Object.prototype.hasOwnProperty.call(incoming, 'browserTitle')
                    || Object.prototype.hasOwnProperty.call(incoming, 'favicon')
                    || Object.prototype.hasOwnProperty.call(incoming, 'startIcon')
                    || Object.prototype.hasOwnProperty.call(incoming, 'splashImage')
                    || Object.prototype.hasOwnProperty.call(incoming, 'loadingIcon')
                    || Object.prototype.hasOwnProperty.call(incoming, 'systemIcon'))
                    && typeof saveActiveRoomBrandingFromData === 'function') {
                    saveActiveRoomBrandingFromData(brandingPayload, { silent: true }).catch(function () {
                        // ignore branding save failures from hook
                    });
                }
            } catch (e) {
                // ignore hook failures
            }
            return result;
        };
        wrapped.__roomBrandingPersistHooked = true;
        wrapped.__roomBrandingPersistOriginal = original;
        window.applyThemeBrandingSettingsFromData = wrapped;
        _roomBrandingApplyHookBound = true;
    }

    function readFallbackRegistry() {
        var key = getRoomsFallbackRegistryKey();
        var copies = [getStoredItem(key)];
        try { copies.push(window.localStorage.getItem(key)); } catch (eSharedRead) {}
        var newest = null;
        copies.forEach(function (raw) {
            try {
                var parsed = raw ? JSON.parse(raw) : null;
                if (!parsed || !Array.isArray(parsed.rooms)) return;
                if (!newest || parseRoomRegistryTimestamp(parsed.updatedAt) >
                        parseRoomRegistryTimestamp(newest.updatedAt)) newest = parsed;
            } catch (eParse) {}
        });
        return newest;
    }

    function writeFallbackRegistry(registry) {
        if (isStorageLowMode()) return false;
        try {
            var key = getRoomsFallbackRegistryKey();
            var payload = JSON.stringify(registry);
            setStoredItem(key, payload);
            // Share the small registry metadata with other tabs; appStorage reads are per-tab cached.
            try { window.localStorage.setItem(key, payload); } catch (eSharedWrite) {}
            return String(getStoredItem(key) || '') === payload;
        } catch (e) {
            return false;
        }
    }

    function writeFallbackRoom(roomInput) {
        var room = roomInput && typeof roomInput === 'object' ? roomInput : null;
        var roomId = sanitizeRoomId(room && room.id ? room.id : '');
        if (!room || !roomId) return false;
        var key = getRoomsFallbackRoomKey(roomId);
        var payload = '';
        try {
            payload = JSON.stringify(room);
        } catch (eStringify) {
            return false;
        }
        var wrote = false;
        var primary = getStorage();
        var stores = [];
        if (primary && typeof primary.setItem === 'function') stores.push(primary);
        if (window.localStorage && stores.indexOf(window.localStorage) === -1) stores.push(window.localStorage);
        for (var i = 0; i < stores.length; i += 1) {
            try {
                stores[i].setItem(key, payload);
                wrote = true;
            } catch (eStore) {
                // try the next storage backend
            }
        }
        if (!wrote) return false;
        return !!readFallbackRoom(roomId);
    }

    function readFallbackRoom(roomIdInput) {
        var roomId = sanitizeRoomId(roomIdInput || '');
        if (!roomId) return null;
        var key = getRoomsFallbackRoomKey(roomId);
        var raw = '';
        var primary = getStorage();
        var stores = [];
        if (primary && typeof primary.getItem === 'function') stores.push(primary);
        if (window.localStorage && stores.indexOf(window.localStorage) === -1) stores.push(window.localStorage);
        for (var i = 0; i < stores.length; i += 1) {
            try {
                raw = String(stores[i].getItem(key) || '').trim();
                if (raw) break;
            } catch (eStore) {
                raw = '';
            }
        }
        if (!raw) return null;
        try {
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return null;
            var normalized = normalizeRoomPayload(parsed, { allowMissingId: false });
            return normalized && normalized.id === roomId ? normalized : null;
        } catch (eParse) {
            return null;
        }
    }

    function writeFallbackRoomApps(roomInput) {
        var room = roomInput && typeof roomInput === 'object' ? roomInput : null;
        var roomId = sanitizeRoomId(room && room.id ? room.id : '');
        if (!room || !roomId) return false;
        var payload = {
            id: roomId,
            updatedAt: String(room.updatedAt || nowIso()),
            apps: normalizeExplicitRoomApps(room.apps || {})
        };
        var text = '';
        try {
            text = JSON.stringify(payload);
        } catch (eStringify) {
            return false;
        }
        var key = getRoomsFallbackRoomAppsKey(roomId);
        var wrote = false;
        var primary = getStorage();
        var stores = [];
        if (primary && typeof primary.setItem === 'function') stores.push(primary);
        if (window.localStorage && stores.indexOf(window.localStorage) === -1) stores.push(window.localStorage);
        for (var i = 0; i < stores.length; i += 1) {
            try {
                stores[i].setItem(key, text);
                wrote = true;
            } catch (eStore) {
                // try the next storage backend
            }
        }
        if (!wrote) return false;
        var check = readFallbackRoomApps(roomId);
        return !!(check && areRoomAppsEqual(check.apps || {}, payload.apps || {}));
    }

    function readFallbackRoomApps(roomIdInput) {
        var roomId = sanitizeRoomId(roomIdInput || '');
        if (!roomId) return null;
        var key = getRoomsFallbackRoomAppsKey(roomId);
        var raw = '';
        var primary = getStorage();
        var stores = [];
        if (primary && typeof primary.getItem === 'function') stores.push(primary);
        if (window.localStorage && stores.indexOf(window.localStorage) === -1) stores.push(window.localStorage);
        for (var i = 0; i < stores.length; i += 1) {
            try {
                raw = String(stores[i].getItem(key) || '').trim();
                if (raw) break;
            } catch (eStore) {
                raw = '';
            }
        }
        if (!raw) return null;
        try {
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return null;
            var parsedId = sanitizeRoomId(parsed.id || '');
            if (parsedId !== roomId) return null;
            return {
                id: roomId,
                updatedAt: String(parsed.updatedAt || ''),
                apps: normalizeExplicitRoomApps(parsed.apps || {})
            };
        } catch (eParse) {
            return null;
        }
    }

    function applyFallbackRoomAppsIfNewer(roomInput, roomIdInput) {
        var room = roomInput && typeof roomInput === 'object' ? clone(roomInput) : null;
        var roomId = sanitizeRoomId(roomIdInput || (room && room.id) || '');
        if (!room || !roomId) return roomInput;
        var fallbackApps = readFallbackRoomApps(roomId);
        if (!fallbackApps) return room;
        var roomMs = parseRoomUpdatedAtMs(room.updatedAt);
        var appsMs = parseRoomUpdatedAtMs(fallbackApps.updatedAt);
        if (!hasRoomAppsValues(room.apps || {}) || !roomMs || !appsMs || appsMs >= roomMs - 1000) {
            room.apps = normalizeExplicitRoomApps(fallbackApps.apps || {});
            if (appsMs && appsMs > roomMs) room.updatedAt = fallbackApps.updatedAt;
        }
        return room;
    }

    function areStartupListsEqual(a, b) {
        var left = normalizeStartupList(a || []);
        var right = normalizeStartupList(b || []);
        if (left.length !== right.length) return false;
        for (var i = 0; i < left.length; i += 1) {
            if (String(left[i] || '') !== String(right[i] || '')) return false;
        }
        return true;
    }

    function areStartupPoliciesEqual(a, b) {
        var left = normalizeStartupPolicy(a || null);
        var right = normalizeStartupPolicy(b || null);
        try {
            return JSON.stringify(left) === JSON.stringify(right);
        } catch (e) {
            return false;
        }
    }

    function writeFallbackRoomStartup(roomInput) {
        var room = roomInput && typeof roomInput === 'object' ? roomInput : null;
        var roomId = sanitizeRoomId(room && room.id ? room.id : '');
        if (!room || !roomId) return false;
        var payload = {
            id: roomId,
            updatedAt: String(room.updatedAt || nowIso()),
            startupList: normalizeStartupList(room.startupList || []),
            startupPolicy: normalizeStartupPolicy(room.startupPolicy || null)
        };
        var text = '';
        try {
            text = JSON.stringify(payload);
        } catch (eStringify) {
            return false;
        }
        var key = getRoomsFallbackRoomStartupKey(roomId);
        var wrote = false;
        var primary = getStorage();
        var stores = [];
        if (primary && typeof primary.setItem === 'function') stores.push(primary);
        if (window.localStorage && stores.indexOf(window.localStorage) === -1) stores.push(window.localStorage);
        for (var i = 0; i < stores.length; i += 1) {
            try {
                stores[i].setItem(key, text);
                wrote = true;
            } catch (eStore) {
                // try the next storage backend
            }
        }
        if (!wrote) return false;
        var check = readFallbackRoomStartup(roomId);
        return !!(
            check &&
            areStartupListsEqual(check.startupList || [], payload.startupList || []) &&
            areStartupPoliciesEqual(check.startupPolicy || null, payload.startupPolicy || null)
        );
    }

    function readFallbackRoomStartup(roomIdInput) {
        var roomId = sanitizeRoomId(roomIdInput || '');
        if (!roomId) return null;
        var key = getRoomsFallbackRoomStartupKey(roomId);
        var raw = '';
        var primary = getStorage();
        var stores = [];
        if (primary && typeof primary.getItem === 'function') stores.push(primary);
        if (window.localStorage && stores.indexOf(window.localStorage) === -1) stores.push(window.localStorage);
        for (var i = 0; i < stores.length; i += 1) {
            try {
                raw = String(stores[i].getItem(key) || '').trim();
                if (raw) break;
            } catch (eStore) {
                raw = '';
            }
        }
        if (!raw) return null;
        try {
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return null;
            var parsedId = sanitizeRoomId(parsed.id || '');
            if (parsedId !== roomId) return null;
            return {
                id: roomId,
                updatedAt: String(parsed.updatedAt || ''),
                startupList: normalizeStartupList(parsed.startupList || []),
                startupPolicy: normalizeStartupPolicy(parsed.startupPolicy || null)
            };
        } catch (eParse) {
            return null;
        }
    }

    function applyFallbackRoomStartupIfNewer(roomInput, roomIdInput) {
        var room = roomInput && typeof roomInput === 'object' ? clone(roomInput) : null;
        var roomId = sanitizeRoomId(roomIdInput || (room && room.id) || '');
        if (!room || !roomId) return roomInput;
        var fallbackStartup = readFallbackRoomStartup(roomId);
        if (!fallbackStartup) return room;
        var roomMs = parseRoomUpdatedAtMs(room.updatedAt);
        var startupMs = parseRoomUpdatedAtMs(fallbackStartup.updatedAt);
        if (!roomMs || !startupMs || startupMs >= roomMs - 1000) {
            room.startupList = normalizeStartupList(fallbackStartup.startupList || []);
            room.startupPolicy = normalizeStartupPolicy(fallbackStartup.startupPolicy || null);
            if (startupMs && startupMs > roomMs) room.updatedAt = fallbackStartup.updatedAt;
        }
        return room;
    }

    function parseRoomRegistryTimestamp(value) {
        var ts = Date.parse(String(value || '').trim());
        return isFinite(ts) ? ts : 0;
    }

    function isLocalRoomRegistryNewer(localRegistry, remoteRegistry) {
        var localRooms = localRegistry && Array.isArray(localRegistry.rooms) ? localRegistry.rooms : [];
        if (!localRooms.length) return false;
        var localTs = parseRoomRegistryTimestamp(localRegistry.updatedAt);
        var remoteTs = parseRoomRegistryTimestamp(remoteRegistry && remoteRegistry.updatedAt);
        if (!localTs) return false;
        if (!remoteTs) return true;
        return localTs > remoteTs + 1000;
    }

    function dispatchRoomEvent(type, detail) {
        try {
            window.dispatchEvent(new CustomEvent(type, { detail: detail || {} }));
        } catch (e) {
            // ignore
        }
    }

    function captureDefaultsIfNeeded() {
        if (_defaultsCaptured) return;
        _defaultsCaptured = true;

        _defaults.title = document.title || 'VellumOS';
        var favicon = document.querySelector('link[rel="icon"]');
        _defaults.favicon = favicon ? String(favicon.getAttribute('href') || '') : '';
        var startIcon = document.querySelector('.start-button .start-icon');
        _defaults.startIcon = startIcon ? String(startIcon.getAttribute('src') || '') : '';
        var splashImg = document.querySelector('#splash-screen img');
        _defaults.splashImage = splashImg ? String(splashImg.getAttribute('src') || '') : '';
    }

    function normalizeBrandingAssetPath(path) {
        var target = String(path || '').trim();
        if (!target) return '';
        target = target.replace(/\\/g, '/');
        if (/^[a-z]:\//i.test(target)) {
            var lower = target.toLowerCase();
            var publicIdx = lower.indexOf('/public_html/');
            if (publicIdx >= 0) {
                target = target.substring(publicIdx + 1);
            }
        }
        if (target.indexOf('public_html/') === 0) {
            target = '/' + target;
        }
        return target;
    }

    function inferFaviconMime(path) {
        var target = String(path || '').trim();
        if (!target) return '';
        var clean = target.split('?')[0].split('#')[0].toLowerCase();
        if (/\.svg$/i.test(clean)) return 'image/svg+xml';
        if (/\.png$/i.test(clean)) return 'image/png';
        if (/\.ico$/i.test(clean)) return 'image/x-icon';
        if (/\.jpe?g$/i.test(clean)) return 'image/jpeg';
        if (/\.webp$/i.test(clean)) return 'image/webp';
        return '';
    }

    function setFavicon(path, options) {
        var target = normalizeBrandingAssetPath(path);
        if (!target) return;
        var opts = options || {};
        var resolvedTarget = target;
        if (target.indexOf('data:') !== 0) {
            try {
                resolvedTarget = new URL(target, window.location.href).href;
            } catch (e) {
                resolvedTarget = target;
            }
        }
        var href = resolvedTarget;
        if (opts.forceRefresh && target.indexOf('data:') !== 0) {
            href += (href.indexOf('?') === -1 ? '?' : '&') + '_roomv=' + Date.now();
        }
        var mime = inferFaviconMime(target || resolvedTarget);
        var head = document.head || document.getElementsByTagName('head')[0];
        if (!head) return;

        var links = document.querySelectorAll('link[rel~="icon"]');
        links.forEach(function (link) {
            try {
                link.setAttribute('href', href);
                if (mime) {
                    link.setAttribute('type', mime);
                } else {
                    link.removeAttribute('type');
                }
            } catch (e) {
                // ignore
            }
        });

        var managedIcon = document.getElementById('room-favicon-link');
        if (!managedIcon) {
            managedIcon = document.createElement('link');
            managedIcon.id = 'room-favicon-link';
            managedIcon.setAttribute('rel', 'icon');
            head.appendChild(managedIcon);
        }
        managedIcon.setAttribute('href', href);
        if (mime) managedIcon.setAttribute('type', mime);

        var managedShortcut = document.getElementById('room-favicon-shortcut');
        if (!managedShortcut) {
            managedShortcut = document.createElement('link');
            managedShortcut.id = 'room-favicon-shortcut';
            managedShortcut.setAttribute('rel', 'shortcut icon');
            head.appendChild(managedShortcut);
        }
        managedShortcut.setAttribute('href', href);
        if (mime) managedShortcut.setAttribute('type', mime);
    }

    function applyBranding(room) {
        captureDefaultsIfNeeded();
        var systemId = String((room && room.compatSystemId) || getStoredItem('coc_selected_system') || 'coc-4e').trim() || 'coc-4e';
        var roomBranding = normalizeBranding((room && room.branding && typeof room.branding === 'object') ? room.branding : {});
        var existingBranding = readCurrentThemeBrandingForRoom(systemId, room && room.name ? room.name : '');
        var branding = hasBrandingValues(roomBranding)
            ? mergeSparseBrandingWithExisting(roomBranding, existingBranding, false).branding
            : existingBranding;

        var browserTitle = String(branding.browserTitle || '').trim();
        if (!browserTitle) browserTitle = room && room.name ? room.name : _defaults.title;
        document.title = browserTitle || _defaults.title;

        var faviconPath = normalizeBrandingAssetPath(branding.favicon || '') || normalizeBrandingAssetPath(_defaults.favicon);
        if (faviconPath) setFavicon(faviconPath, { forceRefresh: true });

        var startIconPath = normalizeBrandingAssetPath(branding.startIcon || '') || normalizeBrandingAssetPath(_defaults.startIcon);
        var startIcon = document.querySelector('.start-button .start-icon');
        if (startIcon && startIconPath) {
            startIcon.setAttribute('src', startIconPath);
        }

        var splashPath = normalizeBrandingAssetPath(branding.splashImage || '') || normalizeBrandingAssetPath(_defaults.splashImage);
        var splashImg = document.querySelector('#splash-screen img');
        if (splashImg && splashPath) {
            splashImg.setAttribute('src', splashPath);
        }

        var systemIcon = normalizeBrandingAssetPath(branding.systemIcon || '');
        if (document.documentElement) {
            if (systemIcon) {
                document.documentElement.setAttribute('data-room-system-icon', systemIcon);
            } else {
                document.documentElement.removeAttribute('data-room-system-icon');
            }
        }
        writeLastBrandingDebugSnapshot('applyBranding', room, {
            appliedBranding: buildDebugSafeClone(branding),
            resolved: {
                browserTitle: browserTitle,
                faviconPath: faviconPath,
                startIconPath: startIconPath,
                splashPath: splashPath,
                systemIcon: systemIcon
            }
        });
        if (typeof window.applyThemeBrandingSettingsFromData === 'function') {
            try {
                if (hasBrandingValues(roomBranding)) {
                    window.applyThemeBrandingSettingsFromData(branding, {
                        save: true,
                        systemId: systemId
                    });
                }
            } catch (ePersistBranding) {
                // ignore branding persistence failures
            }
        }
        scheduleBrandingVerification(room, 'applyBranding');
    }

    function markRoomAppearanceCustomized(room, reasonInput) {
        if (!room || typeof window.markThemeAppearanceCustomized !== 'function') return;
        try {
            setStoredItem('coc_selected_system', room.compatSystemId || getStoredItem('coc_selected_system') || 'coc-4e');
        } catch (e) {
            // ignore
        }
        try {
            window.markThemeAppearanceCustomized(String(reasonInput || 'room-apply'));
        } catch (e2) {
            // ignore
        }
    }

    function buildDefaultRoom() {
        var selectedSystem = getStoredItem('coc_selected_system') || 'coc-4e';
        return normalizeRoomPayload({
            id: ROOM_DEFAULT_ID,
            name: 'Default',
            version: '1.0',
            compatSystemId: selectedSystem,
            branding: {
                browserTitle: document.title || 'VellumOS',
                favicon: (document.querySelector('link[rel="icon"]') || {}).href || '',
                startIcon: ((document.querySelector('.start-button .start-icon') || {}).getAttribute || function () { return ''; }).call(document.querySelector('.start-button .start-icon'), 'src') || '',
                splashImage: ((document.querySelector('#splash-screen img') || {}).getAttribute || function () { return ''; }).call(document.querySelector('#splash-screen img'), 'src') || ''
            },
            apps: {
                enabledManifestUrls: collectInstalledManifestUrls(),
                requiredManifestUrls: []
            },
            startupPolicy: readCurrentStartupPolicy(),
            startupList: readCurrentStartupList(),
            desktopLayout: {
                icons: readCurrentDesktopLayout()
            }
        });
    }

    function collectInstalledManifestUrls() {
        if (window.VellumAppRegistry && typeof window.VellumAppRegistry.list === 'function') {
            return normalizeStringArray(window.VellumAppRegistry.list({ refresh: true, notify: false }).map(function (app) {
                return app && app.manifestUrl ? app.manifestUrl : '';
            }).filter(function (url) { return !!url; }));
        }
        if (typeof window.getInstalledApps !== 'function') return [];
        var apps = window.getInstalledApps() || [];
        var urls = [];
        for (var i = 0; i < apps.length; i += 1) {
            if (apps[i] && apps[i].manifestUrl) urls.push(apps[i].manifestUrl);
        }
        return normalizeStringArray(urls);
    }

    function readCurrentDesktopLayout() {
        try {
            if (typeof window.saveDesktopIcons === 'function') window.saveDesktopIcons();
        } catch (e) {
            // ignore
        }
        var legacyScopedKey = getScopedStorageKey(ROOM_DESKTOP_KEY_BASE, getActiveRoomId());
        var scopedKey = typeof window.getDesktopIconsStorageKey === 'function'
            ? window.getDesktopIconsStorageKey() : legacyScopedKey;
        var raw = getStoredItem(scopedKey) || getStoredItem(legacyScopedKey);
        if (!raw) {
            raw = getStoredItem(ROOM_DESKTOP_KEY_BASE);
        }
        if (!raw) return [];
        try {
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (e2) {
            return [];
        }
    }

    function readCurrentStartupList() {
        if (typeof window.getStartupApps === 'function') {
            try {
                var list = window.getStartupApps();
                return Array.isArray(list) ? normalizeStartupList(list) : [];
            } catch (e) {
                // ignore
            }
        }
        var scopedKey = getScopedStorageKey(ROOM_STARTUP_KEY_BASE, getActiveRoomId());
        var raw = getStoredItem(scopedKey) || getStoredItem(ROOM_STARTUP_KEY_BASE);
        if (!raw) return [];
        try {
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? normalizeStartupList(parsed) : [];
        } catch (e2) {
            return [];
        }
    }

    function readCurrentStartupPolicy(fallbackPolicy) {
        if (typeof window.getStartupPolicySettings === 'function') {
            try {
                var policy = window.getStartupPolicySettings();
                if (policy && typeof policy === 'object') return normalizeStartupPolicy(policy);
            } catch (e) {
                // ignore
            }
        }
        if (fallbackPolicy && typeof fallbackPolicy === 'object') {
            return normalizeStartupPolicy(fallbackPolicy);
        }
        return normalizeStartupPolicy(null);
    }

    function resolveStartupPolicyForRoomDraft(existingPolicy) {
        if (existingPolicy && typeof existingPolicy === 'object') {
            return normalizeStartupPolicy(existingPolicy);
        }
        return readCurrentStartupPolicy();
    }

    function readActiveRoomStateFromStorage(readFn, keyFn) {
        var state = { roomId: '', ts: 0 };
        try {
            var stateRaw = String(readFn(ACTIVE_ROOM_STATE_KEY) || '').trim();
            if (stateRaw) {
                var parsed = JSON.parse(stateRaw);
                if (parsed && typeof parsed === 'object') {
                    state.roomId = sanitizeRoomId(parsed.roomId || parsed.id || '');
                    state.ts = Number(parsed.ts || parsed.updatedAt || 0) || 0;
                }
            }
        } catch (e) {
            state = { roomId: '', ts: 0 };
        }
        if (!state.roomId) {
            state.roomId = sanitizeRoomId(readFn(ACTIVE_ROOM_KEY));
        }
        if (!state.ts && state.roomId && typeof keyFn === 'function') {
            try {
                var rawTs = Number(getStoredItem(keyFn(ACTIVE_ROOM_STATE_KEY) + '__ts') || 0) || 0;
                state.ts = rawTs;
            } catch (eTs) { /* ignore */ }
        }
        return state;
    }

    function readPinnedRoomId() {
        try {
            var params = new URL(window.location.href).searchParams;
            var requestedId = sanitizeRoomId(params.get('room') || '');
            if (requestedId) return _roomsById.has(requestedId) ? requestedId : '';
            var manifestUrl = String(params.get('room_manifest') || params.get('roomManifest') ||
                params.get('room-manifest') || '').trim();
            if (!manifestUrl) return '';
            var matchedId = '';
            _roomsById.forEach(function (room, id) {
                if (!matchedId && roomMatchesManifestIdentity(room, manifestUrl)) matchedId = id;
            });
            return matchedId;
        } catch (e) { return ''; }
    }

    function readStoredActiveRoomId() {
        // Shared last-used settings must not switch another tab's desktop.
        var pinnedId = readPinnedRoomId();
        if (pinnedId) return pinnedId;
        var scoped = readActiveRoomStateFromStorage(readRoomsRuntimeStorage, getRoomsRuntimeStorageKey);
        var canonical = readActiveRoomStateFromStorage(getStoredItem, function (key) { return key; });

        if (canonical.roomId && (!scoped.roomId || canonical.ts >= scoped.ts)) {
            return canonical.roomId;
        }
        if (scoped.roomId) return scoped.roomId;
        if (shouldReadLegacyRoomRuntimeStorage()) return sanitizeRoomId(getStoredItem(ACTIVE_ROOM_KEY)) || '';
        return '';
    }

    function getActiveRoomId() {
        if (_activeRoomId) return _activeRoomId;
        var stored = readStoredActiveRoomId();
        _activeRoomId = stored || ROOM_DEFAULT_ID;
        return _activeRoomId;
    }

    function setActiveRoomId(roomId) {
        var previous = String(_activeRoomId || '').trim();
        var normalized = sanitizeRoomId(roomId) || ROOM_DEFAULT_ID;
        _activeRoomId = normalized;
        if (_roomsById && typeof _roomsById.get === 'function' && _roomsById.has(normalized)) {
            _activeRoom = _roomsById.get(normalized) || null;
            _activeIconPack = _activeRoom ? normalizeIconPack(_activeRoom.iconPack) : null;
            updateStartMenuRoomLabel(_activeRoom);
            syncRoomManagerSelectionToActiveRoom(previous);
            refreshOpenRoomUi();
        }
        var statePayload = JSON.stringify({
            roomId: normalized,
            storageOwner: getRoomsUserName(),
            ts: Date.now()
        });
        writeRoomsRuntimeStorage(ACTIVE_ROOM_KEY, normalized);
        writeRoomsRuntimeStorage(ACTIVE_ROOM_STATE_KEY, statePayload);
        setStoredItem(ACTIVE_ROOM_KEY, normalized);
        setStoredItem(ACTIVE_ROOM_STATE_KEY, statePayload);
        flushSharedRoomSelectionNow('active-room:' + normalized);
        return normalized;
    }

    function syncRoomManagerSelectionToActiveRoom(previousActiveId) {
        var panel = document.getElementById('roomManagerPanel');
        if (!panel || !panel.classList || !panel.classList.contains('open')) return;
        var activeId = sanitizeRoomId(_activeRoomId || readStoredActiveRoomId() || '');
        if (!activeId || !_roomsById.has(activeId)) return;
        var selectedId = sanitizeRoomId(_roomManagerState.selectedId || '');
        var dirty = hasRoomManagerDirtySections();
        var previous = sanitizeRoomId(previousActiveId || '');
        if (!selectedId || selectedId === previous || !dirty) {
            _roomManagerState.selectedId = activeId;
        }
    }

    function refreshOpenRoomUi() {
        var quickOverlay = document.getElementById(ROOM_QUICK_DIALOG_ID);
        if (quickOverlay && typeof quickOverlay._roomQuickRender === 'function') {
            try { quickOverlay._roomQuickRender(); } catch (eRenderQuick) { /* ignore */ }
        }
        var roomPanel = document.getElementById('roomManagerPanel');
            if (roomPanel && roomPanel.classList && roomPanel.classList.contains('open')) {
            syncRoomManagerSelectionToActiveRoom('');
            renderRoomManagerList().catch(function () {});
            refreshRoomManagerSnapshotSummary().catch(function () {});
        }
    }

    function getDefaultRoomId() {
        var scoped = sanitizeRoomId(readRoomsRuntimeStorage(DEFAULT_ROOM_KEY) || '');
        if (scoped) return scoped;
        return shouldReadLegacyRoomRuntimeStorage() ? sanitizeRoomId(getStoredItem(DEFAULT_ROOM_KEY) || '') : '';
    }

    function setDefaultRoomId(roomId) {
        var normalized = sanitizeRoomId(roomId || '');
        if (!normalized) {
            removeRoomsRuntimeStorage(DEFAULT_ROOM_KEY);
            flushSharedRoomSelectionNow('default-room:clear');
            return '';
        }
        writeRoomsRuntimeStorage(DEFAULT_ROOM_KEY, normalized);
        flushSharedRoomSelectionNow('default-room:' + normalized);
        return normalized;
    }

    function getScopedStorageKey(baseKey, roomIdInput) {
        var base = String(baseKey || '').trim();
        if (!base) return '';
        var roomId = sanitizeRoomId(roomIdInput || getActiveRoomId()) || ROOM_DEFAULT_ID;
        return base + RUNTIME_SCOPE_SUFFIX + roomId;
    }

    function normalizeRegistryPayload(raw) {
        if (!raw || typeof raw !== 'object') return null;
        if (!Array.isArray(raw.rooms)) return null;
        return raw;
    }

    async function loadRegistry() {
        var registry = await readJsonFromVfs(getRoomsRegistryPath());
        if (!registry) {
            registry = await readJsonFromVfs(ROOMS_LEGACY_REGISTRY_PATH);
        }
        registry = normalizeRegistryPayload(registry);
        var fallback = normalizeRegistryPayload(readFallbackRegistry());
        if (fallback && (!registry || parseRoomRegistryTimestamp(fallback.updatedAt) >
                parseRoomRegistryTimestamp(registry.updatedAt))) return fallback;
        return registry || null;
    }

    async function syncRoomsFromServerToVfs() {
        // Protected VFS paths are already server-backed; copying them back can undo concurrent saves.
        if (window.storageE2EE && typeof window.storageE2EE.isProtectedPath === 'function' &&
                window.storageE2EE.isProtectedPath(getRoomsRegistryPath())) return false;
        if (!isRemoteRoomsAvailable()) return false;
        var registry = await readJsonFromServer(ROOMS_REMOTE_REGISTRY_FILE);
        if (!registry) return false;
        registry = normalizeRegistryPayload(registry);
        if (!registry) return false;
        registry = filterRegistryByDeleteTombstones(registry);
        var localRegistry = normalizeRegistryPayload(await loadRegistry());
        if (hasRoomDeleteTombstones() || isLocalRoomRegistryNewer(localRegistry, registry)) {
            markRoomsLocalDirty('remote-registry-older-than-local');
            trace('rooms-pull:skip-local-newer', {
                localUpdatedAt: String(localRegistry.updatedAt || ''),
                remoteUpdatedAt: String(registry.updatedAt || ''),
                hasDeleteTombstones: hasRoomDeleteTombstones()
            });
            return false;
        }
        await ensureRoomsDir();
        var expectedPaths = {};
        for (var i = 0; i < registry.rooms.length; i += 1) {
            var roomMeta = registry.rooms[i] || {};
            var roomId = sanitizeRoomId(roomMeta.id || '');
            if (!roomId) continue;
            var localPath = getRoomFilePath(roomId);
            var remotePayload = await readJsonFromServer(getRemoteRoomFilePath(roomId));
            if (remotePayload) {
                var localPayload = await readJsonFromVfs(localPath);
                var fallbackPayload = readFallbackRoom(roomId);
                if (fallbackPayload && (!localPayload || isLocalRoomPayloadNewer(fallbackPayload, localPayload))) {
                    localPayload = fallbackPayload;
                }
                if (localPayload) {
                    localPayload = applyFallbackRoomAppsIfNewer(localPayload, roomId);
                    localPayload = applyFallbackRoomStartupIfNewer(localPayload, roomId);
                }
                if (localPayload && isLocalRoomPayloadNewer(localPayload, remotePayload)) {
                    expectedPaths[localPath] = true;
                    markRoomsLocalDirty('local-room-newer-than-remote:' + roomId);
                    trace('rooms-pull:skip-local-room-newer', {
                        roomId: roomId,
                        localUpdatedAt: String(localPayload.updatedAt || ''),
                        remoteUpdatedAt: String(remotePayload.updatedAt || ''),
                        localApps: summarizeRoomApps(localPayload.apps || {}).text,
                        remoteApps: summarizeRoomApps(remotePayload.apps || {}).text
                    });
                    continue;
                }
                await writeJsonToVfs(localPath, remotePayload);
                expectedPaths[localPath] = true;
            }
        }
        await writeJsonToVfs(getRoomsRegistryPath(), registry);
        expectedPaths[getRoomsRegistryPath()] = true;
        if (hasVirtualFS() && typeof window.virtualFS.getAllMetadataForPrefix === 'function' && typeof window.virtualFS.deletePermanently === 'function') {
            try {
                var descendants = await window.virtualFS.getAllMetadataForPrefix(getRoomsUserDir() + '/');
                for (var j = 0; j < (descendants || []).length; j += 1) {
                    var meta = descendants[j] || {};
                    var candidatePath = String(meta.path || '').trim();
                    if (!candidatePath || expectedPaths[candidatePath]) continue;
                    await window.virtualFS.deletePermanently(candidatePath).catch(function () { return false; });
                }
            } catch (eCleanup) {
                // ignore local stale cleanup failures
            }
        }
        return true;
    }

    async function loadRoomsFromRegistry(registry) {
        if (!registry || !Array.isArray(registry.rooms)) return;
        var loadSequence = ++_roomRegistryLoadSequence;
        var storageOwner = getRoomsUserName();
        var pending = readRoomRegistrySnapshot(registry, loadSequence, storageOwner);
        _latestRoomRegistryRead = pending;
        try {
            await pending;
            // A superseded startup read must not select a default room while
            // its replacement is still assembling the authenticated registry.
            while (storageOwner === getRoomsUserName() && _latestRoomRegistryRead && pending !== _latestRoomRegistryRead) {
                pending = _latestRoomRegistryRead;
                await pending;
            }
        } finally {
            if (loadSequence === _roomRegistryLoadSequence) _latestRoomRegistryRead = null;
        }
    }

    var _latestRoomRegistryRead = null;
    async function readRoomRegistrySnapshot(registry, loadSequence, storageOwner) {
        var originalRooms = new Map(_roomsById);
        var savingRoomIds = new Set();
        originalRooms.forEach(function (room, id) {
            if (_pendingRoomSaves.has(room)) savingRoomIds.add(id);
        });
        var loadedRooms = new Map();
        var tombstones = readRoomsDeleteTombstones();
        for (var i = 0; i < registry.rooms.length; i += 1) {
            var roomMeta = registry.rooms[i];
            if (!roomMeta) continue;
            var metaId = sanitizeRoomId(roomMeta.id || '');
            if (metaId && tombstones[metaId]) continue;
            var roomFile = String(roomMeta.file || '').trim();
            var roomPayload = null;
            if (roomFile) {
                roomPayload = await readJsonFromVfs(roomFile);
            }
            var fallbackPayload = metaId ? readFallbackRoom(metaId) : null;
            if (fallbackPayload && (!roomPayload || isLocalRoomPayloadNewer(fallbackPayload, roomPayload))) {
                roomPayload = fallbackPayload;
            }
            if (!roomPayload) {
                // Backward compatibility: some registries may store full room payload inline.
                roomPayload = roomMeta;
            }
            if (roomPayload) {
                roomPayload = applyFallbackRoomAppsIfNewer(roomPayload, metaId);
                roomPayload = applyFallbackRoomStartupIfNewer(roomPayload, metaId);
            }
            var normalized = normalizeRoomPayload(roomPayload, { allowMissingId: false });
            if (!normalized.id) continue;
            if (tombstones[normalized.id]) continue;
            loadedRooms.set(normalized.id, normalized);
            writeLastBrandingDebugSnapshot('loadRoomsFromRegistry', normalized, {
                roomFile: roomFile,
                loadedBranding: buildDebugSafeClone(normalized.branding)
            });
        }
        if (loadSequence !== _roomRegistryLoadSequence || storageOwner !== getRoomsUserName()) return;
        // Keep the live registry intact while reading; concurrent saves must survive the refresh.
        _roomsById.forEach(function (room, id) {
            if (originalRooms.get(id) !== room || savingRoomIds.has(id) || _pendingRoomSaves.has(room)) {
                loadedRooms.set(id, room);
            }
        });
        tombstones = readRoomsDeleteTombstones();
        loadedRooms.forEach(function (room, id) {
            if (tombstones[id]) loadedRooms.delete(id);
        });
        _roomsById = loadedRooms;
    }

    function withRoomsRegistryWriteLock(work) {
        var locks = window.navigator && window.navigator.locks;
        if (locks && typeof locks.request === 'function') {
            return locks.request('vellumos-room-registry:' + getRoomsUserName(), work);
        }
        var result = _roomRegistryWritePromise.then(work, work);
        _roomRegistryWritePromise = result.catch(function () {});
        return result;
    }

    async function persistRegistry() {
        return withRoomsRegistryWriteLock(async function () {
            var owner = getRoomsUserName();
            var registryPath = getRoomsRegistryPath();
            if (window.storageE2EE && typeof window.storageE2EE.refreshRoot === 'function' &&
                    window.storageE2EE.isProtectedPath(registryPath)) {
                await window.storageE2EE.refreshRoot(registryPath, { forceRemote: true, promptIfMissing: false });
            }
            var stored = normalizeRegistryPayload(await readJsonFromVfs(registryPath));
            if (owner !== getRoomsUserName()) throw new Error('Room storage owner changed during save.');
            var payload = buildRegistryPayload();
            var byId = new Map();
            var tombstones = readRoomsDeleteTombstones();
            var fallback = readFallbackRegistry();
            var memoryRoomIds = payload.rooms.map(function (meta) { return meta.id; });
            // Another tab may know rooms this tab has not loaded yet. Missing is not deletion.
            [stored, fallback, payload].forEach(function (registry) {
                (registry && Array.isArray(registry.rooms) ? registry.rooms : []).forEach(function (meta) {
                    var id = sanitizeRoomId(meta && meta.id || '');
                    if (!id || tombstones[id]) return;
                    var previous = byId.get(id);
                    if (!previous || parseRoomRegistryTimestamp(meta.updatedAt) >= parseRoomRegistryTimestamp(previous.updatedAt)) {
                        byId.set(id, Object.assign({}, meta, { id: id, file: getRoomFilePath(id) }));
                    }
                });
            });
            payload.rooms = Array.from(byId.values()).sort(function (a, b) {
                return String(a.name || a.id).localeCompare(String(b.name || b.id));
            });
            trace('registry:write', {
                owner: owner, activeRoomId: getActiveRoomId(), memoryRoomIds: memoryRoomIds,
                storedRoomIds: stored && stored.rooms ? stored.rooms.map(function (meta) { return meta.id; }) : [],
                fallbackRoomIds: fallback && fallback.rooms ? fallback.rooms.map(function (meta) { return meta.id; }) : [],
                writtenRoomIds: Array.from(byId.keys()), tombstones: Object.keys(tombstones)
            });
            var fallbackOk = writeFallbackRegistry(payload);
            var remoteOk = false;
            if (isRoomsRemoteFirstMode()) {
                remoteOk = await writeJsonToServer(ROOMS_REMOTE_REGISTRY_FILE, payload);
            }
            await ensureRoomsDir();
            var localOk = await writeJsonToVfs(registryPath, payload);
            return !!(fallbackOk || remoteOk || localOk);
        });
    }

    async function persistRoom(room) {
        if (!room || !room.id) return false;
        var fallbackOk = writeFallbackRoom(room);
        var fallbackAppsOk = writeFallbackRoomApps(room);
        var fallbackStartupOk = writeFallbackRoomStartup(room);
        var remoteOk = false;
        if (isRoomsRemoteFirstMode()) {
            remoteOk = await writeJsonToServer(getRemoteRoomFilePath(room.id), room);
        }
        await ensureRoomsDir();
        var roomPath = getRoomFilePath(room.id);
        var localOk = await writeJsonToVfs(roomPath, room);
        return !!(fallbackOk || fallbackAppsOk || fallbackStartupOk || remoteOk || localOk);
    }

    async function ensureLoaded(forceReload, options) {
        var opts = (options && typeof options === 'object') ? options : {};
        if (_loadPromise && !forceReload) return _loadPromise;
        var workPromise = (async function () {
            trace('ensureLoaded:start', {
                forceReload: !!forceReload,
                skipRemoteSync: !!opts.skipRemoteSync,
                skipSettingsRefreshWait: !!opts.skipSettingsRefreshWait,
                backgroundRefresh: !!opts.backgroundRefresh
            });
            var readyPromise = (window.appStorage && window.appStorage.ready) ? window.appStorage.ready : Promise.resolve();
            await readyPromise;
            if (!opts.skipSettingsReady && window.settingsMirror && window.settingsMirror.ready) {
                try {
                    await window.settingsMirror.ready;
                } catch (eSettingsReady) {
                    // ignore settings mirror readiness failures
                }
            }
                if (!opts.skipSettingsRefreshWait && isRoomsLoginReady() && window.settingsMirror && typeof window.settingsMirror.waitForActiveRefresh === 'function') {
                    try {
                        await window.settingsMirror.waitForActiveRefresh();
                    } catch (eSettingsWait) {
                        // ignore shared settings refresh wait failures during room load
                    }
            }

            await ensureRoomsDir();
            var localRoomsDirty = await resolveRoomsLocalDirtyInfo();
            trace('ensureLoaded:dirty-state', {
                localDirty: !!localRoomsDirty,
                localDirtyReason: localRoomsDirty ? String(localRoomsDirty.reason || '') : '',
                localDirtyTs: localRoomsDirty && localRoomsDirty.ts ? Number(localRoomsDirty.ts) || 0 : 0
            });
            // Do not blindly pull shared room files over newer local room changes.
            // If a local write has not been mirrored successfully yet, local must win.
            if (!opts.skipRemoteSync && !localRoomsDirty) {
                try {
                    trace('ensureLoaded:pull-start');
                    await syncRoomsFromServerToVfs();
                    trace('ensureLoaded:pull-done');
                } catch (ePullRooms) {
                    trace('ensureLoaded:pull-error', {
                        error: ePullRooms && ePullRooms.message ? ePullRooms.message : String(ePullRooms || 'unknown')
                    });
                    // mirror pull is optional; local-only mode still works
                }
            }
            var registry = await loadRegistry();
            if (registry) {
                await loadRoomsFromRegistry(registry);
            }

            if (_roomsById.size === 0 && !(opts.skipRemoteSync && isRoomsLoginReady())) {
                var defaultRoom = buildDefaultRoom();
                trace('ensureLoaded:bootstrap-default-room', { roomId: defaultRoom.id || '' });
                _roomsById.set(defaultRoom.id, defaultRoom);
                await persistRoom(defaultRoom);
                await persistRegistry();
                if (!opts.skipRemoteSync) {
                    await pushRoomsMirrorNow();
                }
            }

            var activeId = sanitizeRoomId(
                readPinnedRoomId() || getStoredItem(ROOMS_PENDING_APPLY_KEY) ||
                getStoredItem(ROOMS_PENDING_APPLY_KEY_LEGACY) ||
                readStoredActiveRoomId()
            );
            if (activeId && _roomsById.has(activeId)) {
                setActiveRoomId(activeId);
            } else if (!_roomsById.has(getActiveRoomId())) {
                setActiveRoomId(Array.from(_roomsById.keys())[0] || ROOM_DEFAULT_ID);
            }

            _activeRoom = _roomsById.get(getActiveRoomId()) || null;
            _activeIconPack = _activeRoom ? normalizeIconPack(_activeRoom.iconPack) : null;
            _roomAutoSaveLastSignature = buildRoomAutoSaveSignature(_activeRoom);
            updateStartMenuRoomLabel(_activeRoom);

            var dirtyRoomsToPush = localRoomsDirty;
            if (!opts.skipRemoteSync && !dirtyRoomsToPush) {
                dirtyRoomsToPush = await resolveRoomsLocalDirtyInfo();
            }
            if (!opts.skipRemoteSync && dirtyRoomsToPush) {
                try {
                    var pushedRooms = await pushRoomsMirrorNow();
                    trace('ensureLoaded:dirty-push', {
                        pushed: !!pushedRooms,
                        reason: String(dirtyRoomsToPush.reason || '')
                    });
                } catch (ePushDirtyRooms) {
                    // keep local dirty marker; local state remains authoritative
                }
            }
            trace('ensureLoaded:done', {
                roomCount: _roomsById.size,
                activeRoomId: getActiveRoomId() || ''
            });
        })();

        if (!opts.backgroundRefresh) {
            _loadPromise = workPromise;
        }

        try {
            await workPromise;
        } catch (e) {
            if (!opts.backgroundRefresh) {
                _loadPromise = null;
            }
            throw e;
        }

        return workPromise;
    }

    function listRooms() {
        var rooms = [];
        _roomsById.forEach(function (room) {
            rooms.push(clone(room));
        });
        rooms.sort(function (a, b) {
            return String(a.name || a.id).localeCompare(String(b.name || b.id));
        });
        return rooms;
    }

    function getRoom(roomId) {
        var id = sanitizeRoomId(roomId);
        if (!id) return null;
        var room = _roomsById.get(id);
        return room ? clone(room) : null;
    }

    function getActiveRoom() {
        if (_activeRoom && _activeRoom.id === getActiveRoomId()) return clone(_activeRoom);
        var room = _roomsById.get(getActiveRoomId()) || null;
        _activeRoom = room;
        return room ? clone(room) : null;
    }

    function getRoomLockConfig(roomInput) {
        var room = roomInput || _activeRoom || _roomsById.get(getActiveRoomId()) || null;
        if (!room || typeof room !== 'object') return normalizeRoomLock(null);
        return normalizeRoomLock(room.lock || null);
    }

    function getRoomPermissionProfile(roomInput) {
        var room = roomInput || _activeRoom || _roomsById.get(getActiveRoomId()) || null;
        if (!room || typeof room !== 'object') return normalizeRoomPermissions(null);
        return normalizeRoomPermissions(room.permissions || null);
    }

    function getStartupPolicy(roomInput) {
        var room = roomInput || _activeRoom || _roomsById.get(getActiveRoomId()) || null;
        if (room && typeof room === 'object' && room.startupPolicy && typeof room.startupPolicy === 'object') {
            return normalizeStartupPolicy(room.startupPolicy);
        }
        return readCurrentStartupPolicy(null);
    }

    function isCapabilityEnabled(capabilityInput, roomInput) {
        var capability = String(capabilityInput || '').trim().toLowerCase();
        if (!capability) return true;
        var profile = getRoomPermissionProfile(roomInput);
        if (!profile.hasOwnProperty(capability)) return true;
        return !!profile[capability];
    }

    function isHardLockActive(roomInput) {
        return getRoomLockConfig(roomInput).mode === 'hard';
    }

    function isActionAllowed(actionInput, contextInput, roomInput) {
        var action = String(actionInput || '').trim().toLowerCase();
        if (!action) return true;
        var lockConfig = getRoomLockConfig(roomInput);
        if (lockConfig.mode === 'off') return true;

        var context = (contextInput && typeof contextInput === 'object') ? contextInput : {};
        if (action === 'room-switch' && lockConfig.blockRoomSwitch) return false;
        if (action === 'app-install' && lockConfig.blockAppInstall) return false;
        if (action === 'app-uninstall' && lockConfig.blockAppUninstall) return false;
        if (action === 'app-update' && lockConfig.blockAppUpdate) return false;
        if (action === 'appearance-change' && lockConfig.blockAppearanceSettings) return false;

        if (action === 'panel-open' && lockConfig.blockAppearanceSettings) {
            var panelId = String(context.panelId || '').trim();
            if (panelId && LOCKED_APPEARANCE_PANELS[panelId]) return false;
        }
        return true;
    }

    function canLaunchPanel(panelId, roomInput) {
        return isActionAllowed('panel-open', { panelId: panelId }, roomInput);
    }

    function buildStartupPlan(startupEntriesInput, roomInput) {
        var policy = getStartupPolicy(roomInput);
        var entries = normalizeStringArray(startupEntriesInput || []);
        if (!policy.enabled || entries.length === 0) {
            return {
                entries: [],
                policy: clone(policy)
            };
        }

        if (policy.maxItems > 0 && entries.length > policy.maxItems) {
            entries = entries.slice(0, policy.maxItems);
        }

        if (Array.isArray(policy.order) && policy.order.length > 0) {
            var orderIndex = {};
            policy.order.forEach(function (entry, idx) {
                var key = String(entry || '').trim();
                if (!key || orderIndex.hasOwnProperty(key)) return;
                orderIndex[key] = idx;
            });
            entries.sort(function (a, b) {
                var ai = orderIndex.hasOwnProperty(a) ? orderIndex[a] : Number.MAX_SAFE_INTEGER;
                var bi = orderIndex.hasOwnProperty(b) ? orderIndex[b] : Number.MAX_SAFE_INTEGER;
                if (ai !== bi) return ai - bi;
                return String(a).localeCompare(String(b));
            });
        }

        var deps = (policy.dependencies && typeof policy.dependencies === 'object') ? policy.dependencies : {};
        if (Object.keys(deps).length > 0) {
            var pending = entries.slice();
            var planned = [];
            var added = {};
            while (pending.length > 0) {
                var progressed = false;
                for (var i = 0; i < pending.length; i += 1) {
                    var entry = pending[i];
                    var reqs = normalizeStringArray(deps[entry]);
                    var ready = reqs.every(function (dep) {
                        return added[dep] || pending.indexOf(dep) === -1;
                    });
                    if (!ready) continue;
                    planned.push(entry);
                    added[entry] = true;
                    pending.splice(i, 1);
                    i -= 1;
                    progressed = true;
                }
                if (!progressed) {
                    // Circular or invalid deps: keep deterministic fallback.
                    pending.forEach(function (entry) {
                        if (added[entry]) return;
                        planned.push(entry);
                        added[entry] = true;
                    });
                    pending = [];
                }
            }
            entries = planned;
        }

        return {
            entries: entries,
            policy: clone(policy)
        };
    }

    function getEnabledManifestSet(roomInput) {
        var room = roomInput || _activeRoom;
        if (!room || !room.apps || !Array.isArray(room.apps.enabledManifestUrls) || room.apps.enabledManifestUrls.length === 0) {
            return null;
        }
        var set = {};
        room.apps.enabledManifestUrls.forEach(function (url) {
            var key = normalizeManifestUrl(url);
            if (!key) return;
            set[key] = true;
        });
        return set;
    }

    function isAppEnabled(app, roomInput) {
        if (!app || typeof app !== 'object') return false;
        var enabledSet = getEnabledManifestSet(roomInput);
        if (!enabledSet) return true;
        var manifestUrl = normalizeManifestUrl(app.manifestUrl || '');
        if (!manifestUrl) return true;
        return !!enabledSet[manifestUrl];
    }

    function filterVisibleApps(apps, roomInput) {
        if (!Array.isArray(apps)) return [];
        var enabledSet = getEnabledManifestSet(roomInput);
        if (!enabledSet) return apps.slice();
        return apps.filter(function (app) {
            var manifestUrl = normalizeManifestUrl(app && app.manifestUrl ? app.manifestUrl : '');
            if (!manifestUrl) return true;
            return !!enabledSet[manifestUrl];
        });
    }

    async function enableAppForActiveRoom(appOrManifestUrl) {
        await ensureLoaded();

        var activeRoom = _activeRoom || _roomsById.get(getActiveRoomId()) || null;
        if (!activeRoom) {
            return { changed: false, enabled: false, reason: 'no-active-room' };
        }

        var manifestUrl = '';
        if (typeof appOrManifestUrl === 'string') {
            manifestUrl = appOrManifestUrl;
        } else if (appOrManifestUrl && typeof appOrManifestUrl === 'object') {
            manifestUrl = appOrManifestUrl.manifestUrl || '';
        }
        manifestUrl = String(manifestUrl || '').trim();
        var manifestKey = normalizeManifestUrl(manifestUrl);
        if (!manifestKey) {
            return { changed: false, enabled: true, reason: 'no-manifest-url' };
        }

        if (isAppEnabled({ manifestUrl: manifestUrl }, activeRoom)) {
            return { changed: false, enabled: true, reason: 'already-enabled' };
        }

        var roomPayload = clone(activeRoom) || {};
        if (!roomPayload.apps || typeof roomPayload.apps !== 'object') {
            roomPayload.apps = {};
        }

        var enabled = normalizeStringArray(roomPayload.apps.enabledManifestUrls || []);
        var enabledSet = {};
        enabled.forEach(function (url) {
            var key = normalizeManifestUrl(url);
            if (!key) return;
            enabledSet[key] = true;
        });
        if (!enabledSet[manifestKey]) {
            enabled.push(manifestUrl);
        }

        roomPayload.apps.enabledManifestUrls = normalizeStringArray(enabled);
        roomPayload.apps.requiredManifestUrls = normalizeStringArray(roomPayload.apps.requiredManifestUrls || []);

        var saved = await saveRoom(roomPayload, { makeActive: activeRoom.id === getActiveRoomId() });
        return {
            changed: true,
            enabled: true,
            roomId: saved && saved.id ? saved.id : activeRoom.id,
            manifestUrl: manifestUrl
        };
    }

    function resolveIconPath(iconName, context) {
        var icon = String(iconName || '').trim();
        if (!icon) return '';
        var pack = _activeIconPack;
        if (!pack) return '';

        var mapping = (pack.mapping && typeof pack.mapping === 'object') ? pack.mapping : {};
        if (mapping[icon]) return mapping[icon];
        if (context && context.mappingOnly) return '';
        if (mapping['*']) return mapping['*'];
        var basePath = String(pack.basePath || '').trim();
        if (!basePath) return '';

        var extension = '.svg';
        if (context && typeof context === 'object' && context.defaultPath) {
            var match = String(context.defaultPath).match(/\.[a-z0-9]+$/i);
            if (match) extension = match[0];
        }
        return basePath.replace(/\/$/, '') + '/' + icon + extension;
    }

    function hasWallpaperSettingsShape(settingsInput) {
        var settings = (settingsInput && typeof settingsInput === 'object') ? settingsInput : null;
        if (!settings) return false;
        if (settings.type !== undefined) return true;
        if (settings.url || settings.serverImageUrl || settings.serverImagePath) return true;
        if (settings.solidColor || settings.gradientColor1 || settings.gradientColor2) return true;
        return false;
    }

    function isCustomWallpaperSettings(settingsInput) {
        var settings = (settingsInput && typeof settingsInput === 'object') ? settingsInput : null;
        if (!settings) return false;
        var type = String(settings.type || '').trim().toLowerCase();
        if (!type) return false;
        if (type === 'system') return false;
        if (type === 'url') return !!String(settings.url || '').trim();
        if (type === 'server') return !!String(settings.serverImageUrl || settings.serverImagePath || '').trim();
        if (type === 'color' || type === 'gradient' || type === 'logo') return true;
        return false;
    }

    function pickRoomWallpaperSettingsFromTheme(themeInput) {
        var theme = (themeInput && typeof themeInput === 'object') ? themeInput : null;
        if (!theme) return null;

        var currentMode = (document.body && document.body.classList && document.body.classList.contains('dark-mode')) ? 'dark' : 'light';
        var alternateMode = currentMode === 'dark' ? 'light' : 'dark';
        var candidates = [];

        var pushCandidate = function (value) {
            if (!value || typeof value !== 'object') return;
            candidates.push(value);
        };

        if (theme.modes && typeof theme.modes === 'object') {
            if (theme.modes[currentMode] && typeof theme.modes[currentMode] === 'object') {
                pushCandidate(theme.modes[currentMode].wallpaperSettings);
            }
            if (theme.modes[alternateMode] && typeof theme.modes[alternateMode] === 'object') {
                pushCandidate(theme.modes[alternateMode].wallpaperSettings);
            }
        }
        if (theme.shared && typeof theme.shared === 'object') {
            pushCandidate(theme.shared.wallpaperSettings);
        }
        pushCandidate(theme.wallpaperSettings);

        for (var i = 0; i < candidates.length; i += 1) {
            if (isCustomWallpaperSettings(candidates[i])) return clone(candidates[i]);
        }
        for (var j = 0; j < candidates.length; j += 1) {
            if (hasWallpaperSettingsShape(candidates[j])) return clone(candidates[j]);
        }
        return null;
    }

    function resolveThemeModeWallpaperSettings(themeInput, modeName, fallbackSettingsInput) {
        var theme = (themeInput && typeof themeInput === 'object') ? themeInput : null;
        var fallbackSettings = (fallbackSettingsInput && typeof fallbackSettingsInput === 'object')
            ? clone(fallbackSettingsInput)
            : null;
        if (!theme) return fallbackSettings;

        var mode = String(modeName || '').trim().toLowerCase();
        if (mode !== 'dark' && mode !== 'light') return fallbackSettings;

        if (theme.modes && typeof theme.modes === 'object') {
            var modeNode = theme.modes[mode];
            if (modeNode && typeof modeNode === 'object' && modeNode.wallpaperSettings && typeof modeNode.wallpaperSettings === 'object') {
                return clone(modeNode.wallpaperSettings);
            }
        }
        if (theme.shared && typeof theme.shared === 'object' && theme.shared.wallpaperSettings && typeof theme.shared.wallpaperSettings === 'object') {
            return clone(theme.shared.wallpaperSettings);
        }
        if (theme.wallpaperSettings && typeof theme.wallpaperSettings === 'object') {
            return clone(theme.wallpaperSettings);
        }
        return fallbackSettings;
    }

    function getRoomWallpaperStorageSuffix(roomInput) {
        var room = (roomInput && typeof roomInput === 'object') ? roomInput : null;
        var roomId = sanitizeRoomId(room && room.id ? room.id : '');
        if (!roomId) return '';
        return '__room_' + roomId;
    }

    function persistRoomWallpaperSettingsForSystem(roomInput, wallpaperSettingsInput, themeInput) {
        var room = (roomInput && typeof roomInput === 'object') ? roomInput : null;
        var wallpaperSettings = (wallpaperSettingsInput && typeof wallpaperSettingsInput === 'object') ? wallpaperSettingsInput : null;
        var theme = (themeInput && typeof themeInput === 'object') ? themeInput : null;
        if (!room || !wallpaperSettings) return;
        var systemId = String(room.compatSystemId || getStoredItem('coc_selected_system') || '').trim();
        if (!systemId) return;
        var roomSuffix = getRoomWallpaperStorageSuffix(room);

        var sharedSerialized = '';
        var darkSerialized = '';
        var lightSerialized = '';
        var darkSettings = resolveThemeModeWallpaperSettings(theme, 'dark', wallpaperSettings);
        var lightSettings = resolveThemeModeWallpaperSettings(theme, 'light', wallpaperSettings);
        try {
            sharedSerialized = JSON.stringify(wallpaperSettings);
            darkSerialized = JSON.stringify(darkSettings || wallpaperSettings);
            lightSerialized = JSON.stringify(lightSettings || wallpaperSettings);
        } catch (e) {
            return;
        }
        setStoredItem('coc_wallpaper_settings_' + systemId + roomSuffix, sharedSerialized);
        setStoredItem('coc_theme_mode_wallpaper_settings_' + systemId + '_dark' + roomSuffix, darkSerialized);
        setStoredItem('coc_theme_mode_wallpaper_settings_' + systemId + '_light' + roomSuffix, lightSerialized);
    }

    function getCurrentThemeModeName() {
        return (document.body && document.body.classList && document.body.classList.contains('dark-mode')) ? 'dark' : 'light';
    }

    function getThemeWallpaperCandidates(themeInput) {
        var theme = (themeInput && typeof themeInput === 'object') ? themeInput : null;
        var currentMode = getCurrentThemeModeName();
        var alternateMode = currentMode === 'dark' ? 'light' : 'dark';
        var result = {
            currentMode: currentMode,
            alternateMode: alternateMode,
            modes: {
                dark: null,
                light: null
            },
            shared: null,
            root: null
        };
        if (!theme) return result;
        if (theme.modes && typeof theme.modes === 'object') {
            if (theme.modes.dark && typeof theme.modes.dark === 'object') {
                result.modes.dark = theme.modes.dark.wallpaperSettings || null;
            }
            if (theme.modes.light && typeof theme.modes.light === 'object') {
                result.modes.light = theme.modes.light.wallpaperSettings || null;
            }
        }
        if (theme.shared && typeof theme.shared === 'object') {
            result.shared = theme.shared.wallpaperSettings || null;
        }
        result.root = theme.wallpaperSettings || null;
        return result;
    }

    function getDesktopBackgroundDebugSnapshot() {
        var desktop = document.getElementById('desktopBackground');
        if (!desktop) {
            return { exists: false };
        }
        var computed = null;
        if (window.getComputedStyle) {
            try {
                computed = window.getComputedStyle(desktop);
            } catch (e) {
                computed = null;
            }
        }
        return {
            exists: true,
            className: desktop.className || '',
            styleAttribute: String(desktop.getAttribute('style') || ''),
            inline: {
                background: String(desktop.style.background || ''),
                backgroundImage: String(desktop.style.backgroundImage || ''),
                backgroundColor: String(desktop.style.backgroundColor || ''),
                backgroundSize: String(desktop.style.backgroundSize || ''),
                backgroundPosition: String(desktop.style.backgroundPosition || ''),
                backgroundRepeat: String(desktop.style.backgroundRepeat || '')
            },
            computed: computed ? {
                backgroundImage: String(computed.backgroundImage || ''),
                backgroundColor: String(computed.backgroundColor || ''),
                backgroundSize: String(computed.backgroundSize || ''),
                backgroundPosition: String(computed.backgroundPosition || ''),
                backgroundRepeat: String(computed.backgroundRepeat || '')
            } : null
        };
    }

    function writeLastWallpaperDebugSnapshot(roomInput, themeInput, pickedInput, errorMessage) {
        var room = (roomInput && typeof roomInput === 'object') ? roomInput : null;
        var theme = (themeInput && typeof themeInput === 'object') ? themeInput : null;
        var systemId = String(
            (room && room.compatSystemId) ||
            getStoredItem('coc_selected_system') ||
            ''
        ).trim();
        var roomSuffix = getRoomWallpaperStorageSuffix(room);
        var payload = {
            ts: nowIso(),
            roomId: room ? String(room.id || '') : '',
            roomName: room ? String(room.name || '') : '',
            compatSystemId: systemId,
            selectedSystem: String(getStoredItem('coc_selected_system') || ''),
            activeRoomStored: String(readRoomsRuntimeStorage(ACTIVE_ROOM_KEY) || ''),
            mode: getCurrentThemeModeName(),
            bodyClass: document.body ? String(document.body.className || '') : '',
            themeCandidates: buildDebugSafeClone(getThemeWallpaperCandidates(theme)),
            pickedWallpaper: buildDebugSafeClone(
                (pickedInput && typeof pickedInput === 'object')
                    ? pickedInput
                    : (theme ? pickRoomWallpaperSettingsFromTheme(theme) : null)
            ),
            storage: {
                base: String(getStoredItem('coc_wallpaper_settings_' + systemId + roomSuffix) || ''),
                dark: String(getStoredItem('coc_theme_mode_wallpaper_settings_' + systemId + '_dark' + roomSuffix) || ''),
                light: String(getStoredItem('coc_theme_mode_wallpaper_settings_' + systemId + '_light' + roomSuffix) || '')
            },
            desktop: buildDebugSafeClone(getDesktopBackgroundDebugSnapshot()),
            error: errorMessage ? String(errorMessage) : ''
        };
        try {
            setStoredItem(ROOM_WALLPAPER_DEBUG_KEY, JSON.stringify(payload));
        } catch (e) {
            // ignore
        }
    }

    function buildRoomWallpaperDebugSnapshot(roomInput) {
        var room = (roomInput && typeof roomInput === 'object') ? roomInput : null;
        var systemId = String(
            (room && room.compatSystemId) ||
            getStoredItem('coc_selected_system') ||
            ''
        ).trim();
        var roomSuffix = getRoomWallpaperStorageSuffix(room);
        var mainKey = systemId ? ('coc_wallpaper_settings_' + systemId + roomSuffix) : '';
        var darkKey = systemId ? ('coc_theme_mode_wallpaper_settings_' + systemId + '_dark' + roomSuffix) : '';
        var lightKey = systemId ? ('coc_theme_mode_wallpaper_settings_' + systemId + '_light' + roomSuffix) : '';
        var mainRaw = mainKey ? getStoredItem(mainKey) : '';
        var darkRaw = darkKey ? getStoredItem(darkKey) : '';
        var lightRaw = lightKey ? getStoredItem(lightKey) : '';
        var normalizedTheme = room ? getNormalizedThemeForRoomApply(room) : null;
        var sourceTheme = room && room.theme ? room.theme : null;
        var currentTheme = normalizedTheme || sourceTheme;
        var urlRoom = '';
        var urlManifest = '';
        try {
            var url = new URL(window.location.href);
            urlRoom = String(url.searchParams.get('room') || '');
            urlManifest = String(url.searchParams.get('room_manifest') || '');
        } catch (e) {
            // ignore
        }
        return {
            ts: nowIso(),
            location: {
                href: String(window.location.href || ''),
                roomQuery: urlRoom,
                roomManifestQuery: urlManifest
            },
            room: {
                selectedRoomId: String(room ? room.id || '' : ''),
                selectedRoomName: String(room ? room.name || '' : ''),
                selectedRoomCompatSystemId: String(room ? room.compatSystemId || '' : ''),
                activeRoomStored: String(readRoomsRuntimeStorage(ACTIVE_ROOM_KEY) || ''),
                pendingApplyRoom: String(getStoredItem(ROOMS_PENDING_APPLY_KEY) || getStoredItem(ROOMS_PENDING_APPLY_KEY_LEGACY) || ''),
                pendingRequestedRoom: String(getStoredItem(PENDING_REQUESTED_ROOM_KEY) || ''),
                selectedSystemStored: String(getStoredItem('coc_selected_system') || '')
            },
            mode: {
                resolvedMode: getCurrentThemeModeName(),
                bodyClass: document.body ? String(document.body.className || '') : ''
            },
            theme: {
                hasTheme: !!sourceTheme,
                normalized: !!normalizedTheme,
                sourceCandidates: buildDebugSafeClone(getThemeWallpaperCandidates(sourceTheme)),
                normalizedCandidates: buildDebugSafeClone(getThemeWallpaperCandidates(currentTheme)),
                pickedWallpaper: buildDebugSafeClone(
                    currentTheme ? pickRoomWallpaperSettingsFromTheme(currentTheme) : null
                )
            },
            storage: {
                keyBase: mainKey,
                keyDark: darkKey,
                keyLight: lightKey,
                rawBase: String(mainRaw || ''),
                rawDark: String(darkRaw || ''),
                rawLight: String(lightRaw || ''),
                parsedBase: buildDebugSafeClone(tryParseJsonString(mainRaw)),
                parsedDark: buildDebugSafeClone(tryParseJsonString(darkRaw)),
                parsedLight: buildDebugSafeClone(tryParseJsonString(lightRaw))
            },
            desktop: buildDebugSafeClone(getDesktopBackgroundDebugSnapshot()),
            lastApplyDebug: buildDebugSafeClone(tryParseJsonString(getStoredItem(ROOM_WALLPAPER_DEBUG_KEY))),
            branding: {
                roomBranding: buildDebugSafeClone(room && room.branding ? room.branding : null),
                dom: buildDebugSafeClone(getCurrentBrandingDomSnapshot(room && room.name ? room.name : '')),
                lastBrandingDebug: buildDebugSafeClone(tryParseJsonString(getStoredItem(ROOM_BRANDING_DEBUG_KEY)))
            }
        };
    }

    function resolveRoomForWallpaperDebug(roomInput) {
        if (roomInput && typeof roomInput === 'object') return roomInput;
        var selectedRoom = _roomsById.get(_roomManagerState.selectedId || '') || null;
        if (selectedRoom) return selectedRoom;
        var activeId = getActiveRoomId();
        if (activeId && _roomsById.has(activeId)) return _roomsById.get(activeId);
        return null;
    }

    function renderRoomManagerWallpaperDebug(roomInput) {
        var el = document.getElementById('roomManagerWallpaperDebug');
        if (!el) return;
        var room = resolveRoomForWallpaperDebug(roomInput);
        var snapshot = buildRoomWallpaperDebugSnapshot(room);
        try {
            el.value = JSON.stringify(snapshot, null, 2);
        } catch (e) {
            el.value = String(snapshot || '');
        }
    }

    function getRoomDebugUrlOptions() {
        var out = {
            roomId: '',
            roomDebug: false
        };
        try {
            var params = new URLSearchParams(window.location.search || '');
            out.roomId = sanitizeRoomId(params.get('room') || '');
            var debugValue = params.get('room_debug');
            if (debugValue === null || debugValue === undefined || debugValue === '') {
                debugValue = params.get('roomDebug');
            }
            out.roomDebug = normalizeBoolean(debugValue, false);
        } catch (e) {
            // ignore
        }
        return out;
    }

    function isRoomBrandingDebugEnabled() {
        try {
            return !!getRoomDebugUrlOptions().roomDebug;
        } catch (e) {
            return false;
        }
    }

    function readBrandingTrace() {
        try {
            var raw = getStoredItem(ROOM_BRANDING_TRACE_KEY);
            if (!raw) return [];
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    }

    function writeBrandingTraceEntry(entryInput) {
        var entry = buildDebugSafeClone(entryInput || {});
        try {
            var trace = readBrandingTrace();
            trace.push(entry);
            if (trace.length > ROOM_BRANDING_TRACE_LIMIT) {
                trace = trace.slice(trace.length - ROOM_BRANDING_TRACE_LIMIT);
            }
            setStoredItem(ROOM_BRANDING_TRACE_KEY, JSON.stringify(trace));
        } catch (e) {
            // ignore
        }
    }

    function writeLastBrandingDebugSnapshot(stageInput, roomInput, extraInput) {
        var stage = String(stageInput || '').trim() || 'unknown';
        var room = (roomInput && typeof roomInput === 'object') ? roomInput : null;
        var roomId = sanitizeRoomId(room && room.id ? room.id : '');
        var activeRoom = _roomsById.get(getActiveRoomId()) || _activeRoom || null;
        var payload = {
            ts: nowIso(),
            stage: stage,
            location: {
                href: String(window.location.href || '')
            },
            room: {
                roomId: roomId,
                roomName: room ? String(room.name || '') : '',
                compatSystemId: room ? String(room.compatSystemId || '') : '',
                activeRoomId: String(getActiveRoomId() || ''),
                activeRoomName: activeRoom ? String(activeRoom.name || activeRoom.id || '') : '',
                selectedSystemStored: String(getStoredItem('coc_selected_system') || '')
            },
            branding: {
                roomBranding: buildDebugSafeClone(room && room.branding ? room.branding : null),
                activeRoomBranding: buildDebugSafeClone(activeRoom && activeRoom.branding ? activeRoom.branding : null),
                dom: buildDebugSafeClone(getCurrentBrandingDomSnapshot(room && room.name ? room.name : ''))
            },
            extra: buildDebugSafeClone(extraInput || null)
        };
        try {
            setStoredItem(ROOM_BRANDING_DEBUG_KEY, JSON.stringify(payload));
        } catch (e) {
            // ignore
        }
        writeBrandingTraceEntry(payload);
        if (isRoomBrandingDebugEnabled() && window.console && typeof window.console.log === 'function') {
            try {
                console.log('[RoomBrandingDebug]', payload);
            } catch (e2) {
                // ignore
            }
        }
    }

    function valuesDiffer(aInput, bInput) {
        return String(aInput || '').trim() !== String(bInput || '').trim();
    }

    function scheduleBrandingVerification(room, reasonInput) {
        if (!room || !room.branding) return;
        var roomClone = clone(room);
        var reason = String(reasonInput || 'verify').trim() || 'verify';
        [200, 1200, 2600].forEach(function (delayMs) {
            setTimeout(function () {
                try {
                    var dom = getCurrentBrandingDomSnapshot(roomClone.name || '');
                    var expected = normalizeBranding(roomClone.branding);
                    var mismatches = {};
                    if (valuesDiffer(expected.favicon, dom.favicon)) {
                        mismatches.favicon = {
                            expected: expected.favicon || '',
                            actual: dom.favicon || ''
                        };
                    }
                    if (valuesDiffer(expected.startIcon, dom.startIcon)) {
                        mismatches.startIcon = {
                            expected: expected.startIcon || '',
                            actual: dom.startIcon || ''
                        };
                    }
                    if (valuesDiffer(expected.browserTitle, dom.browserTitle)) {
                        mismatches.browserTitle = {
                            expected: expected.browserTitle || '',
                            actual: dom.browserTitle || ''
                        };
                    }
                    writeLastBrandingDebugSnapshot(
                        Object.keys(mismatches).length ? ('branding-verify-mismatch:' + reason) : ('branding-verify-ok:' + reason),
                        roomClone,
                        {
                            delayMs: delayMs,
                            expected: buildDebugSafeClone(expected),
                            dom: buildDebugSafeClone(dom),
                            mismatches: buildDebugSafeClone(mismatches)
                        }
                    );
                } catch (e) {
                    writeLastBrandingDebugSnapshot('branding-verify-error:' + reason, roomClone, {
                        delayMs: delayMs,
                        error: e && e.message ? e.message : 'unknown error'
                    });
                }
            }, delayMs);
        });
    }

    function buildBrandingTraceSummaryEntry(entryInput) {
        var entry = (entryInput && typeof entryInput === 'object') ? entryInput : {};
        var branding = (entry.branding && typeof entry.branding === 'object') ? entry.branding : {};
        var room = (entry.room && typeof entry.room === 'object') ? entry.room : {};
        var extra = (entry.extra && typeof entry.extra === 'object') ? entry.extra : {};
        var expected = (extra.expected && typeof extra.expected === 'object') ? extra.expected : {};
        var dom = (extra.dom && typeof extra.dom === 'object')
            ? extra.dom
            : ((branding.dom && typeof branding.dom === 'object') ? branding.dom : {});
        var mismatches = (extra.mismatches && typeof extra.mismatches === 'object') ? extra.mismatches : {};
        return {
            ts: String(entry.ts || ''),
            stage: String(entry.stage || ''),
            roomId: String(room.roomId || ''),
            roomName: String(room.roomName || ''),
            activeRoomId: String(room.activeRoomId || ''),
            selectedSystem: String(room.selectedSystemStored || ''),
            expectedFavicon: String(expected.favicon || ((branding.roomBranding && branding.roomBranding.favicon) || '')),
            domFavicon: String(dom.favicon || ''),
            expectedStartIcon: String(expected.startIcon || ((branding.roomBranding && branding.roomBranding.startIcon) || '')),
            domStartIcon: String(dom.startIcon || ''),
            expectedBrowserTitle: String(expected.browserTitle || ((branding.roomBranding && branding.roomBranding.browserTitle) || '')),
            domBrowserTitle: String(dom.browserTitle || ''),
            mismatchKeys: Object.keys(mismatches),
            mismatches: buildDebugSafeClone(mismatches)
        };
    }

    function hasNonEmptyBackgroundImage(desktopSnapshot) {
        if (!desktopSnapshot || typeof desktopSnapshot !== 'object') return false;
        var value = getDesktopBackgroundImageValue(desktopSnapshot);
        if (!value) return false;
        if (value === 'none' || value === 'initial' || value === 'unset') return false;
        return true;
    }

    function getDesktopBackgroundImageValue(desktopSnapshot) {
        if (!desktopSnapshot || typeof desktopSnapshot !== 'object') return '';
        var value = '';
        if (desktopSnapshot.computed && desktopSnapshot.computed.backgroundImage) {
            value = String(desktopSnapshot.computed.backgroundImage || '').trim();
        } else if (desktopSnapshot.inline && desktopSnapshot.inline.backgroundImage) {
            value = String(desktopSnapshot.inline.backgroundImage || '').trim();
        }
        return value;
    }

    function normalizeWallpaperCompareValue(valueInput) {
        var value = String(valueInput || '').trim();
        if (!value) return '';
        var out = value;
        out = out.replace(/^url\((.*)\)$/i, '$1');
        out = out.replace(/^['"]|['"]$/g, '');
        try {
            out = decodeURIComponent(out);
        } catch (e) {
            // ignore decode errors
        }
        out = out.replace(/\\/g, '/').toLowerCase();
        return out;
    }

    function isTransparentBackgroundColor(valueInput) {
        var value = String(valueInput || '').trim().toLowerCase();
        if (!value) return true;
        if (value === 'transparent') return true;
        if (value === 'rgba(0, 0, 0, 0)' || value === 'rgba(0,0,0,0)') return true;
        if (value === 'initial' || value === 'unset') return true;
        return false;
    }

    function hasVisibleBackgroundColor(desktopSnapshot) {
        if (!desktopSnapshot || typeof desktopSnapshot !== 'object') return false;
        var value = '';
        if (desktopSnapshot.computed && desktopSnapshot.computed.backgroundColor) {
            value = String(desktopSnapshot.computed.backgroundColor || '').trim();
        } else if (desktopSnapshot.inline && desktopSnapshot.inline.backgroundColor) {
            value = String(desktopSnapshot.inline.backgroundColor || '').trim();
        }
        return !isTransparentBackgroundColor(value);
    }

    function isExpectedRoomWallpaperMissing(expectedWallpaperSettingsInput, desktopSnapshotInput) {
        var expected = (expectedWallpaperSettingsInput && typeof expectedWallpaperSettingsInput === 'object')
            ? expectedWallpaperSettingsInput
            : null;
        var desktop = (desktopSnapshotInput && typeof desktopSnapshotInput === 'object') ? desktopSnapshotInput : null;
        if (!expected || !desktop) return false;
        if (!desktop.exists) return true;

        var type = String(expected.type || '').trim().toLowerCase();
        if (!type || type === 'system') return false;

        var hasImage = hasNonEmptyBackgroundImage(desktop);
        var hasColor = hasVisibleBackgroundColor(desktop);
        var actualImageValue = normalizeWallpaperCompareValue(getDesktopBackgroundImageValue(desktop));

        if (type === 'url' || type === 'server' || type === 'logo') {
            if (!hasImage) return true;
            var expectedUrl = String(expected.url || expected.serverImageUrl || expected.serverImagePath || '').trim();
            if (!expectedUrl) return false;
            var expectedImageValue = normalizeWallpaperCompareValue(expectedUrl);
            if (!expectedImageValue) return false;
            return actualImageValue.indexOf(expectedImageValue) === -1;
        }
        if (type === 'color' || type === 'gradient') {
            return !(hasColor || hasImage);
        }
        return !(hasImage || hasColor);
    }

    function scheduleWallpaperDebugAutoOpen(roomInput, expectedWallpaperSettingsInput) {
        var room = (roomInput && typeof roomInput === 'object') ? roomInput : null;
        if (!room) return;
        var expectedSettings = (expectedWallpaperSettingsInput && typeof expectedWallpaperSettingsInput === 'object')
            ? expectedWallpaperSettingsInput
            : null;

        setTimeout(function () {
            try {
                var urlOptions = getRoomDebugUrlOptions();
                var roomMatchesUrl = !!(urlOptions.roomId && sanitizeRoomId(room.id || '') === urlOptions.roomId);
                var snapshot = buildRoomWallpaperDebugSnapshot(room);
                var desktopSnapshot = snapshot && snapshot.desktop ? snapshot.desktop : null;
                var wallpaperMissing = isExpectedRoomWallpaperMissing(expectedSettings, desktopSnapshot);
                var expectedCustomWallpaper = isCustomWallpaperSettings(expectedSettings);
                var lastApplyError = snapshot &&
                    snapshot.lastApplyDebug &&
                    snapshot.lastApplyDebug.error
                    ? String(snapshot.lastApplyDebug.error)
                    : '';
                var shouldOpen = !!urlOptions.roomDebug ||
                    (roomMatchesUrl && (
                        wallpaperMissing ||
                        (expectedCustomWallpaper && !!lastApplyError)
                    ));
                if (!shouldOpen) return;

                var reason = urlOptions.roomDebug ? 'room_debug' : 'missing-wallpaper';
                var token = sanitizeRoomId(room.id || '') + '|' + reason + '|' + String(window.location.href || '');
                if (_lastWallpaperDebugAutoOpenToken === token) return;
                _lastWallpaperDebugAutoOpenToken = token;

                openRoomManagerPanel(true).then(function () {
                    renderRoomManagerWallpaperDebug(room);
                    var debugSection = document.getElementById('roomManagerWallpaperDebugSection');
                    if (debugSection && typeof debugSection.open !== 'undefined') {
                        debugSection.open = true;
                    }
                    if (urlOptions.roomDebug) {
                        roomStatus('Auto-opened wallpaper debug via room_debug URL flag.', false);
                    } else if (expectedCustomWallpaper && lastApplyError) {
                        roomStatus('Auto-opened wallpaper debug: room theme apply warning detected.', true);
                    } else {
                        roomStatus('Auto-opened wallpaper debug: expected room wallpaper is not rendered.', true);
                    }
                }).catch(function () {
                    // ignore
                });
            } catch (e) {
                // ignore
            }
        }, 1100);
    }

    function applyThemeFromRoom(room) {
        if (!room || !room.theme) return;
        var themeToApply = null;
        var wallpaperSettings = null;
        var hasThemeApplyFunction = (typeof window.applyThemeSettingsFromRoom === 'function');
        try {
            themeToApply = normalizeRoomThemeWallpaperForRoom(room.theme, room);
            if (themeToApply && room.branding && typeof room.branding === 'object') {
                var mergedBranding = normalizeBranding(room.branding);
                themeToApply = clone(themeToApply);
                themeToApply.shared = (themeToApply.shared && typeof themeToApply.shared === 'object')
                    ? clone(themeToApply.shared)
                    : {};
                themeToApply.shared.branding = mergedBranding;
                writeLastBrandingDebugSnapshot('applyThemeFromRoom:mergeBranding', room, {
                    mergedBranding: buildDebugSafeClone(mergedBranding),
                    themeSharedBrandingBefore: buildDebugSafeClone(
                        room.theme && room.theme.shared && room.theme.shared.branding ? room.theme.shared.branding : null
                    ),
                    themeSharedBrandingAfter: buildDebugSafeClone(themeToApply.shared.branding)
                });
            }
            if (hasThemeApplyFunction) {
                window.applyThemeSettingsFromRoom(themeToApply);
            }
            wallpaperSettings = pickRoomWallpaperSettingsFromTheme(themeToApply);
            if (wallpaperSettings) {
                persistRoomWallpaperSettingsForSystem(room, wallpaperSettings, themeToApply);
                if (typeof window.onWallpaperSystemChange === 'function') {
                    setTimeout(function () {
                        try { window.onWallpaperSystemChange(); } catch (e2) { /* ignore */ }
                    }, 40);
                    setTimeout(function () {
                        try { window.onWallpaperSystemChange(); } catch (e3) { /* ignore */ }
                    }, 420);
                }
            }
            writeLastWallpaperDebugSnapshot(
                room,
                themeToApply,
                wallpaperSettings,
                hasThemeApplyFunction ? '' : 'applyThemeSettingsFromRoom unavailable at apply time'
            );
            scheduleWallpaperDebugAutoOpen(room, wallpaperSettings);
        } catch (e) {
            writeLastWallpaperDebugSnapshot(room, themeToApply, wallpaperSettings, e && e.message ? e.message : 'theme apply failed');
            scheduleWallpaperDebugAutoOpen(room, wallpaperSettings);
        }
    }

    function applySoundPackFromRoom(room) {
        if (!room || !room.soundPack) return;
        if (!(window.systemSounds && typeof window.systemSounds.applyRoomSoundPack === 'function')) return;
        try {
            window.systemSounds.applyRoomSoundPack(room.soundPack);
        } catch (e) {
            // ignore
        }
    }

    function queueRoomAppMaintenance(room, options) {
        var targetRoom = room && typeof room === 'object' ? room : null;
        if (!targetRoom) return;
        var opts = options || {};
        setTimeout(function () {
            Promise.resolve().then(async function () {
                if (!opts.requiredAppsEnsured) {
                    await ensureRequiredAppsWithRetry(targetRoom, {
                        autoInstallRequired: opts.autoInstallRequired === true,
                        promptRequiredApps: !!opts.promptRequiredApps,
                        installPasses: ROOM_REQUIRED_INSTALL_PASSES
                    });
                }
                if (opts.skipAppRepair) return;
                var nowMs = Date.now();
                var shouldRunAppRepair = !!opts.forceAppRepair;
                if (!shouldRunAppRepair) {
                    shouldRunAppRepair = (_lastRoomAppRepairAt <= 0) || ((nowMs - _lastRoomAppRepairAt) >= ROOM_APP_REPAIR_MIN_INTERVAL_MS);
                }
                if (shouldRunAppRepair) {
                    await healBrokenInstalledApps({
                        silent: opts.silentRepair !== false
                    });
                    _lastRoomAppRepairAt = Date.now();
                }
            }).catch(function () {
                // ignore deferred maintenance failures
            });
        }, Number(opts.delayMs) > 0 ? Number(opts.delayMs) : 120);
    }

    function applyIconPackFromRoom(room) {
        if (typeof window.applyThemeIconPackSettingsFromData !== 'function') return;
        var systemId = String((room && room.compatSystemId) || getStoredItem('coc_selected_system') || 'coc-4e').trim() || 'coc-4e';
        var iconPack = normalizeIconPack(room && room.iconPack);
        // Room-only artwork is already resolved from _activeIconPack, never a global preference.
        if (!iconPack || iconPack.scope === 'room') return;
        try {
            window.applyThemeIconPackSettingsFromData({
                systemId: systemId,
                branding: (room && room.branding && typeof room.branding === 'object') ? room.branding : {},
                iconPack: iconPack
            }, {
                save: true,
                systemId: systemId
            });
        } catch (e) {
            // ignore icon pack apply failures
        }
    }

    async function applyRoomRuntimeState(room) {
        if (!room || !room.id) return;

        var systemId = String(room.compatSystemId || getStoredItem('coc_selected_system') || '').trim();
        var desktopBaseKey = ROOM_DESKTOP_KEY_BASE + (systemId ? '_' + systemId : '');
        var desktopKey = getScopedStorageKey(desktopBaseKey, room.id);
        if (room.desktopLayout && Array.isArray(room.desktopLayout.icons)) {
            var desktopIcons = JSON.stringify(room.desktopLayout.icons);
            setStoredItem(desktopKey, desktopIcons);
            if (desktopBaseKey !== ROOM_DESKTOP_KEY_BASE) {
                setStoredItem(getScopedStorageKey(ROOM_DESKTOP_KEY_BASE, room.id), desktopIcons);
            }
        }

        var startupKey = getScopedStorageKey(ROOM_STARTUP_KEY_BASE, room.id);
        var startupList = Array.isArray(room.startupList) ? normalizeStartupList(room.startupList) : [];
        setStoredItem(startupKey, JSON.stringify(startupList));
        if (room.startupPolicy && typeof room.startupPolicy === 'object' && typeof window.setStartupPolicySettings === 'function') {
            try {
                window.setStartupPolicySettings(room.startupPolicy);
                window.dispatchEvent(new CustomEvent('startupSettingsChanged', {
                    detail: {
                        startupList: startupList.slice(),
                        policy: (typeof window.getStartupPolicySettings === 'function')
                            ? window.getStartupPolicySettings()
                            : clone(room.startupPolicy)
                    }
                }));
            } catch (eStartupPolicy) {
                // ignore startup policy persistence failures
            }
        }
    }

    function roomRequiredGetAppFileMime(filename) {
        var ext = (String(filename || '').split('.').pop() || '').toLowerCase();
        return ({
            html: 'text/html',
            css: 'text/css',
            js: 'application/javascript',
            mjs: 'application/javascript',
            json: 'application/json',
            svg: 'image/svg+xml',
            png: 'image/png',
            jpg: 'image/jpeg',
            jpeg: 'image/jpeg',
            gif: 'image/gif',
            webp: 'image/webp',
            avif: 'image/avif',
            ico: 'image/x-icon',
            wasm: 'application/wasm',
            woff: 'font/woff',
            woff2: 'font/woff2',
            ttf: 'font/ttf',
            txt: 'text/plain',
            md: 'text/markdown'
        })[ext] || 'application/octet-stream';
    }

    function roomRequiredDelay(delayMs) {
        return new Promise(function (resolve) {
            setTimeout(resolve, Math.max(0, Number(delayMs) || 0));
        });
    }

    async function roomRequiredMapWithConcurrency(itemsInput, concurrencyInput, iteratee) {
        var items = Array.isArray(itemsInput) ? itemsInput : [];
        if (items.length === 0) return [];
        var concurrency = Math.max(1, Math.min(items.length, Number(concurrencyInput) || 1));
        var results = new Array(items.length);
        var nextIndex = 0;

        var worker = async function () {
            while (true) {
                var index = nextIndex;
                nextIndex += 1;
                if (index >= items.length) return;
                results[index] = await iteratee(items[index], index);
            }
        };

        var workers = [];
        for (var i = 0; i < concurrency; i += 1) {
            workers.push(worker());
        }
        await Promise.all(workers);
        return results;
    }

    function roomRequiredGetLocalVfs() {
        if (!hasVirtualFS()) return null;
        var vfs = window.virtualFS;
        if (vfs.raw && typeof vfs.raw.write === 'function' && typeof vfs.raw.read === 'function') {
            return vfs.raw;
        }
        return vfs;
    }

    async function roomRequiredWaitForVirtualFS(timeoutMs) {
        var waitMs = Math.max(1000, Number(timeoutMs) || ROOM_REQUIRED_VFS_READY_TIMEOUT_MS);
        var deadline = Date.now() + waitMs;
        while (!hasVirtualFS() && Date.now() < deadline) {
            await roomRequiredDelay(100);
        }
        return hasVirtualFS();
    }

    async function roomRequiredFetchWithRetry(fetchUrl, relPath, options) {
        var opts = options || {};
        var externalSignal = opts.signal || null;
        var attemptCount = Math.max(1, Number(opts.attempts) || ROOM_REQUIRED_FETCH_ATTEMPTS);
        var timeoutMs = Math.max(1000, Number(opts.timeoutMs) || ROOM_REQUIRED_PACKAGE_FETCH_TIMEOUT_MS);
        var retryDelayMs = Math.max(50, Number(opts.retryDelayMs) || 180);
        var lastError = null;
        for (var attempt = 0; attempt < attemptCount; attempt += 1) {
            if (externalSignal && externalSignal.aborted) {
                var cancelledBeforeFetch = new Error('Room installation cancelled.');
                cancelledBeforeFetch.code = 'OPERATION_CANCELLED';
                throw cancelledBeforeFetch;
            }
            var controller = (typeof AbortController === 'function') ? new AbortController() : null;
            var timeoutId = null;
            var didTimeout = false;
            var externalAbortListener = null;
            try {
                var fetchOptions = {
                    mode: 'cors',
                    cache: opts.cache || 'no-cache'
                };
                if (controller) {
                    fetchOptions.signal = controller.signal;
                    if (externalSignal && typeof externalSignal.addEventListener === 'function') {
                        externalAbortListener = function () { controller.abort(); };
                        externalSignal.addEventListener('abort', externalAbortListener, { once: true });
                    }
                } else if (externalSignal) {
                    fetchOptions.signal = externalSignal;
                }
                var requestPromise = Promise.resolve().then(async function () {
                    var response = await fetch(fetchUrl, fetchOptions);
                    if (response.ok) {
                        if (typeof opts.parseResponse === 'function') {
                            return opts.parseResponse(response);
                        }
                        return response;
                    }
                    var status = Number(response.status) || 0;
                    var error = new Error('Failed to download ' + relPath + ' (HTTP ' + status + ')');
                    error.roomRequiredHttpStatus = status;
                    throw error;
                });
                var timeoutPromise = new Promise(function (_resolve, reject) {
                    timeoutId = setTimeout(function () {
                        didTimeout = true;
                        if (controller) controller.abort();
                        reject(new Error('Timed out downloading ' + relPath + ' after ' + timeoutMs + 'ms'));
                    }, timeoutMs);
                });
                return await Promise.race([requestPromise, timeoutPromise]);
            } catch (error) {
                if (externalSignal && externalSignal.aborted) {
                    var cancelledFetch = new Error('Room installation cancelled.');
                    cancelledFetch.code = 'OPERATION_CANCELLED';
                    throw cancelledFetch;
                }
                lastError = didTimeout
                    ? new Error('Timed out downloading ' + relPath + ' after ' + timeoutMs + 'ms')
                    : error;
                var status = Number(error && error.roomRequiredHttpStatus) || 0;
                if (status >= 400 && status < 500 && status !== 408 && status !== 425 && status !== 429) {
                    throw error;
                }
            } finally {
                if (timeoutId !== null) clearTimeout(timeoutId);
                if (externalSignal && externalAbortListener && typeof externalSignal.removeEventListener === 'function') {
                    externalSignal.removeEventListener('abort', externalAbortListener);
                }
            }
            if (attempt + 1 < attemptCount) {
                await roomRequiredDelay(retryDelayMs * Math.pow(2, attempt));
            }
        }
        throw lastError || new Error('Failed to download ' + relPath);
    }

    function roomRequiredNormalizePackageFiles(filesInput) {
        if (window.VellumContentSecurity) {
            return window.VellumContentSecurity.validatePackageFiles(filesInput);
        }
        var seen = {};
        var files = [];
        (Array.isArray(filesInput) ? filesInput : []).forEach(function (fileInput) {
            var fileName = String(fileInput || '')
                .trim()
                .replace(/\\/g, '/')
                .replace(/^\/+/, '');
            if (!fileName || fileName.indexOf('..') !== -1 || seen[fileName]) return;
            seen[fileName] = true;
            files.push(fileName);
        });
        return files;
    }

    function roomRequiredNormalizeSha256Hash(hashInput) {
        var value = String(hashInput || '').trim().toLowerCase();
        if (value.indexOf('sha256:') === 0) value = value.substring(7);
        if (!/^[a-f0-9]{64}$/.test(value)) return '';
        return 'sha256:' + value;
    }

    function roomRequiredNormalizePackageIntegrity(packageInput, packageFilesInput) {
        var packageConfig = packageInput && typeof packageInput === 'object' ? packageInput : {};
        var integrity = packageConfig.integrity && typeof packageConfig.integrity === 'object'
            ? packageConfig.integrity
            : null;
        if (!integrity) return null;

        var algorithm = String(integrity.algorithm || 'sha256')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]/g, '');
        if (algorithm !== 'sha256') {
            throw new Error('Unsupported package integrity algorithm: ' + (integrity.algorithm || 'unknown'));
        }

        var declaredFiles = integrity.files && typeof integrity.files === 'object'
            ? integrity.files
            : {};
        var packageFiles = roomRequiredNormalizePackageFiles(packageFilesInput || packageConfig.files || []);
        var normalized = {};
        packageFiles.forEach(function (fileName) {
            var expected = roomRequiredNormalizeSha256Hash(declaredFiles[fileName]);
            if (!expected) {
                throw new Error('Missing or invalid SHA-256 integrity for package file: ' + fileName);
            }
            normalized[fileName] = expected;
        });
        return normalized;
    }

    function roomRequiredContentSize(content) {
        if (typeof content === 'string') return content.length;
        if (typeof Blob !== 'undefined' && content instanceof Blob) return content.size;
        if (content instanceof ArrayBuffer) return content.byteLength;
        if (ArrayBuffer.isView(content)) return content.byteLength;
        return 0;
    }

    async function roomRequiredComputeSha256(content) {
        var bytes;
        if (typeof content === 'string') {
            bytes = new TextEncoder().encode(content);
        } else if (typeof Blob !== 'undefined' && content instanceof Blob) {
            bytes = new Uint8Array(await content.arrayBuffer());
        } else if (content instanceof ArrayBuffer) {
            bytes = new Uint8Array(content);
        } else if (ArrayBuffer.isView(content)) {
            bytes = new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
        } else {
            bytes = new TextEncoder().encode(String(content == null ? '' : content));
        }

        if (
            window.crypto &&
            window.crypto.subtle &&
            typeof window.crypto.subtle.digest === 'function'
        ) {
            var subtleDigest = new Uint8Array(await window.crypto.subtle.digest('SHA-256', bytes));
            var subtleHex = '';
            for (var subtleIndex = 0; subtleIndex < subtleDigest.length; subtleIndex += 1) {
                subtleHex += subtleDigest[subtleIndex].toString(16).padStart(2, '0');
            }
            return 'sha256:' + subtleHex;
        }

        // HTTP LAN deployments do not always expose WebCrypto. Keep package
        // verification available there instead of silently dropping hashes.
        var digest = roomRequiredComputeSha256Fallback(bytes);
        var hex = '';
        for (var i = 0; i < digest.length; i += 1) {
            hex += digest[i].toString(16).padStart(2, '0');
        }
        return 'sha256:' + hex;
    }

    function roomRequiredComputeSha256Fallback(bytesInput) {
        var bytes = bytesInput instanceof Uint8Array
            ? bytesInput
            : new Uint8Array(bytesInput || 0);
        var constants = [
            0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5,
            0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
            0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
            0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
            0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
            0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
            0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
            0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
            0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
            0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
            0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
            0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
            0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
            0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
            0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
            0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
        ];
        var state = [
            0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
            0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
        ];
        var bitLength = bytes.length * 8;
        var paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
        var padded = new Uint8Array(paddedLength);
        padded.set(bytes);
        padded[bytes.length] = 0x80;
        var view = new DataView(padded.buffer);
        view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000), false);
        view.setUint32(paddedLength - 4, bitLength >>> 0, false);
        var words = new Uint32Array(64);

        function rotateRight(value, count) {
            return (value >>> count) | (value << (32 - count));
        }

        for (var offset = 0; offset < padded.length; offset += 64) {
            for (var wordIndex = 0; wordIndex < 16; wordIndex += 1) {
                words[wordIndex] = view.getUint32(offset + wordIndex * 4, false);
            }
            for (var expandedIndex = 16; expandedIndex < 64; expandedIndex += 1) {
                var previous15 = words[expandedIndex - 15];
                var previous2 = words[expandedIndex - 2];
                var sigma0 = rotateRight(previous15, 7) ^ rotateRight(previous15, 18) ^ (previous15 >>> 3);
                var sigma1 = rotateRight(previous2, 17) ^ rotateRight(previous2, 19) ^ (previous2 >>> 10);
                words[expandedIndex] = (
                    words[expandedIndex - 16] + sigma0 + words[expandedIndex - 7] + sigma1
                ) >>> 0;
            }

            var a = state[0];
            var b = state[1];
            var c = state[2];
            var d = state[3];
            var e = state[4];
            var f = state[5];
            var g = state[6];
            var h = state[7];
            for (var round = 0; round < 64; round += 1) {
                var upperSigma1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
                var choose = (e & f) ^ ((~e) & g);
                var temp1 = (h + upperSigma1 + choose + constants[round] + words[round]) >>> 0;
                var upperSigma0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
                var majority = (a & b) ^ (a & c) ^ (b & c);
                var temp2 = (upperSigma0 + majority) >>> 0;
                h = g;
                g = f;
                f = e;
                e = (d + temp1) >>> 0;
                d = c;
                c = b;
                b = a;
                a = (temp1 + temp2) >>> 0;
            }
            state[0] = (state[0] + a) >>> 0;
            state[1] = (state[1] + b) >>> 0;
            state[2] = (state[2] + c) >>> 0;
            state[3] = (state[3] + d) >>> 0;
            state[4] = (state[4] + e) >>> 0;
            state[5] = (state[5] + f) >>> 0;
            state[6] = (state[6] + g) >>> 0;
            state[7] = (state[7] + h) >>> 0;
        }

        var output = new Uint8Array(32);
        var outputView = new DataView(output.buffer);
        for (var stateIndex = 0; stateIndex < state.length; stateIndex += 1) {
            outputView.setUint32(stateIndex * 4, state[stateIndex], false);
        }
        return output;
    }

    function roomRequiredShouldUseDirectManifestAssets(manifestUrl, manifest) {
        try {
            var manifestHref = String(new URL(String(manifestUrl || ''), window.location.href).href || '');
            var manifestPath = String(new URL(manifestHref, window.location.href).pathname || '');
            if (manifestPath.indexOf('/apps/') === 0) return true;
            if (manifest && manifest.url) {
                var appHref = String(new URL(String(manifest.url || ''), manifestHref).href || '');
                var appPath = String(new URL(appHref, window.location.href).pathname || '');
                if (appPath.indexOf('/apps/') === 0) return true;
            }
        } catch (e) {
            // Fall back to package installation for malformed or external URLs.
        }
        return false;
    }

    function roomRequiredSafeStorageSegment(value, fallback) {
        var segment = String(value || '')
            .trim()
            .replace(/[^a-zA-Z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .substring(0, 120);
        return segment || (fallback === undefined ? 'app' : String(fallback));
    }

    function roomRequiredBuildReleaseRoot(appId, releaseId) {
        return ROOM_REQUIRED_APP_VFS_DIR + '/' + roomRequiredSafeStorageSegment(appId, 'app') +
            '/' + ROOM_REQUIRED_PACKAGE_RELEASES_DIR + '/' +
            roomRequiredSafeStorageSegment(releaseId, 'release');
    }

    function roomRequiredGetPackageRoot(app, appId) {
        var safeAppId = roomRequiredSafeStorageSegment(appId || app && app.id, 'app');
        var legacyRoot = ROOM_REQUIRED_APP_VFS_DIR + '/' + safeAppId;
        var explicitRoot = String(app && app.packageRoot || '')
            .trim()
            .replace(/\\/g, '/')
            .replace(/^\/+|\/+$/g, '');
        if (
            explicitRoot === legacyRoot ||
            explicitRoot.indexOf(legacyRoot + '/' + ROOM_REQUIRED_PACKAGE_RELEASES_DIR + '/') === 0
        ) {
            return explicitRoot;
        }
        var releaseId = roomRequiredSafeStorageSegment(app && app.packageRelease || '', '');
        if (releaseId) return roomRequiredBuildReleaseRoot(safeAppId, releaseId);
        var vfsParts = parseVfsAppUrlParts(app && app.url || '');
        var releaseMatch = vfsParts && String(vfsParts.relPath || '').match(/^releases\/([^/]+)\//i);
        if (releaseMatch && releaseMatch[1]) {
            return roomRequiredBuildReleaseRoot(vfsParts.appId || safeAppId, releaseMatch[1]);
        }
        return legacyRoot;
    }

    function roomRequiredNormalizeContentHashes(input, packageFilesInput, requireAll) {
        var source = input && typeof input === 'object' ? input : {};
        var packageFiles = roomRequiredNormalizePackageFiles(packageFilesInput || []);
        var normalized = {};
        for (var index = 0; index < packageFiles.length; index += 1) {
            var fileName = packageFiles[index];
            var hash = roomRequiredNormalizeSha256Hash(source[fileName]);
            if (!hash) {
                if (requireAll) return null;
                continue;
            }
            normalized[fileName] = hash;
        }
        return normalized;
    }

    async function roomRequiredBuildPackageReleaseId(appId, manifestUrl, manifest, packageFiles) {
        var integrity = roomRequiredNormalizePackageIntegrity(
            manifest && manifest.package,
            packageFiles
        );
        var identity = JSON.stringify({
            appId: String(appId || ''),
            manifestUrl: normalizeManifestUrl(manifestUrl),
            version: String(manifest && manifest.version || ''),
            baseUrl: String(manifest && manifest.package && manifest.package.baseUrl || ''),
            files: packageFiles.slice(),
            integrity: integrity
        });
        var fingerprint = await roomRequiredComputeSha256(identity);
        var versionPart = roomRequiredSafeStorageSegment(manifest && manifest.version || 'unversioned', 'unversioned')
            .substring(0, 36);
        return 'v-' + versionPart + '-' + fingerprint.substring(7, 23);
    }

    function roomRequiredSelectPackageReleaseId(baseReleaseId, existingApp, appId) {
        var activeRoot = roomRequiredGetPackageRoot(existingApp, appId);
        var activeMatch = String(activeRoot || '').match(/\/releases\/([^/]+)$/i);
        var activeRelease = activeMatch && activeMatch[1]
            ? roomRequiredSafeStorageSegment(activeMatch[1], '')
            : '';
        return activeRelease === baseReleaseId ? baseReleaseId + '-next' : baseReleaseId;
    }

    function roomRequiredBuildPackageReceipt(manifestUrl, manifest, packageFiles, verification) {
        var verified = verification && typeof verification === 'object' ? verification : {};
        return {
            schema: 'vellum-app-package-ready.v2',
            manifestUrl: normalizeManifestUrl(manifestUrl),
            version: String(manifest && manifest.version || ''),
            baseUrl: String(manifest && manifest.package && manifest.package.baseUrl || ''),
            files: packageFiles.slice(),
            integrity: roomRequiredNormalizePackageIntegrity(
                manifest && manifest.package,
                packageFiles
            ),
            contentHashes: roomRequiredNormalizeContentHashes(
                verified.contentHashes,
                packageFiles,
                true
            ),
            contentSizes: Object.assign({}, verified.contentSizes || {}),
            releaseId: String(verified.releaseId || ''),
            completedAt: nowIso()
        };
    }

    function roomRequiredPackageReceiptMatches(receipt, app, packageFiles) {
        if (
            !receipt ||
            (receipt.schema !== 'vellum-app-package-ready.v1' && receipt.schema !== 'vellum-app-package-ready.v2')
        ) return false;
        if (normalizeManifestUrl(receipt.manifestUrl) !== normalizeManifestUrl(app && app.manifestUrl || '')) return false;
        if (String(receipt.version || '') !== String(app && app.version || '')) return false;
        if (String(receipt.baseUrl || '') !== String(app && app.package && app.package.baseUrl || '')) return false;
        var receiptFiles = roomRequiredNormalizePackageFiles(receipt.files || []);
        if (receiptFiles.length !== packageFiles.length) return false;
        for (var i = 0; i < packageFiles.length; i += 1) {
            if (receiptFiles[i] !== packageFiles[i]) return false;
        }
        var expectedIntegrity;
        try {
            expectedIntegrity = roomRequiredNormalizePackageIntegrity(
                app && app.package,
                packageFiles
            );
        } catch (eIntegrity) {
            return false;
        }
        var receiptIntegrity = receipt.integrity && typeof receipt.integrity === 'object'
            ? receipt.integrity
            : null;
        if (!!expectedIntegrity !== !!receiptIntegrity) return false;
        if (expectedIntegrity) {
            for (var integrityIndex = 0; integrityIndex < packageFiles.length; integrityIndex += 1) {
                var integrityFile = packageFiles[integrityIndex];
                if (
                    roomRequiredNormalizeSha256Hash(receiptIntegrity[integrityFile]) !==
                    expectedIntegrity[integrityFile]
                ) {
                    return false;
                }
            }
        }
        if (receipt.schema === 'vellum-app-package-ready.v2') {
            var receiptHashes = roomRequiredNormalizeContentHashes(
                receipt.contentHashes,
                packageFiles,
                true
            );
            if (!receiptHashes) return false;
            var expectedRelease = String(app && app.packageRelease || '');
            if (expectedRelease && String(receipt.releaseId || '') !== expectedRelease) return false;
        }
        return true;
    }

    async function roomRequiredVfsMkdirP(path) {
        var vfs = roomRequiredGetLocalVfs();
        if (!vfs || typeof vfs.mkdir !== 'function') return;
        var parts = String(path || '')
            .replace(/\\/g, '/')
            .replace(/^\/+|\/+$/g, '')
            .split('/')
            .filter(Boolean);
        var current = '';
        for (var i = 0; i < parts.length; i += 1) {
            current = current ? (current + '/' + parts[i]) : parts[i];
            try {
                await vfs.mkdir(current, ROOM_REQUIRED_APP_VFS_APPID, getNonInteractiveVfsOptions('rooms:required-app-mkdir', {
                    skipMirrorSync: true
                }));
            } catch (e) {
                // already exists
            }
        }
    }

    async function roomRequiredVfsWriteAppFile(packageRoot, relPath, fetchUrl, options) {
        var vfs = roomRequiredGetLocalVfs();
        if (!vfs || typeof vfs.write !== 'function') throw new Error('VirtualFS is unavailable.');
        var opts = options || {};
        var normalizedRelPath = window.VellumContentSecurity
            ? window.VellumContentSecurity.requireRelativePath(relPath)
            : String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!normalizedRelPath || normalizedRelPath.indexOf('..') !== -1) {
            throw new Error('Invalid package file path: ' + relPath);
        }
        var normalizedPackageRoot = String(packageRoot || '')
            .trim()
            .replace(/\\/g, '/')
            .replace(/\/+$/g, '');
        if (
            !normalizedPackageRoot ||
            normalizedPackageRoot.indexOf(ROOM_REQUIRED_APP_VFS_DIR + '/') !== 0 ||
            normalizedPackageRoot.indexOf('..') !== -1
        ) {
            throw new Error('Invalid package staging root.');
        }

        var mime = roomRequiredGetAppFileMime(normalizedRelPath);
        var isBinary = /\.(png|jpg|jpeg|gif|webp|avif|ico|wasm|bin|ttf|woff|woff2|mp3|wav|ogg|m4a|flac)$/i.test(normalizedRelPath);
        var expectedIntegrity = roomRequiredNormalizeSha256Hash(opts.expectedIntegrity);
        if (opts.expectedIntegrity && !expectedIntegrity) {
            throw new Error('Invalid SHA-256 integrity for package file: ' + normalizedRelPath);
        }
        var responseBuffer = null;
        var downloadedBlob = null;
        var sourceIntegrity = '';
        var contentSize = 0;
        if (
            window.VellumAssetStore &&
            typeof window.VellumAssetStore.download === 'function' &&
            typeof vfs.writeContentReference === 'function'
        ) {
            var assetDownload = await window.VellumAssetStore.download(fetchUrl, {
                expectedHash: expectedIntegrity,
                mimeType: mime,
                owner: 'app-package:' + normalizedPackageRoot,
                attempts: ROOM_REQUIRED_PACKAGE_FETCH_ATTEMPTS,
                timeoutMs: ROOM_REQUIRED_PACKAGE_FETCH_TIMEOUT_MS
            });
            downloadedBlob = assetDownload && assetDownload.blob
                ? assetDownload.blob
                : null;
            contentSize = Number(assetDownload && assetDownload.size || 0);
            sourceIntegrity = roomRequiredNormalizeSha256Hash(
                assetDownload && (assetDownload.sha256 || assetDownload.hash)
            );
        } else {
            responseBuffer = await roomRequiredFetchWithRetry(fetchUrl, normalizedRelPath, {
                attempts: ROOM_REQUIRED_PACKAGE_FETCH_ATTEMPTS,
                timeoutMs: ROOM_REQUIRED_PACKAGE_FETCH_TIMEOUT_MS,
                parseResponse: function (response) {
                    return response.arrayBuffer();
                }
            });
            contentSize = Number(responseBuffer && responseBuffer.byteLength || 0);
            sourceIntegrity = await roomRequiredComputeSha256(responseBuffer);
        }
        if (contentSize <= 0) {
            throw new Error('Downloaded package file is empty: ' + normalizedRelPath);
        }
        if (!sourceIntegrity) {
            throw new Error('Downloaded package file has no verified SHA-256: ' + normalizedRelPath);
        }
        if (expectedIntegrity) {
            if (sourceIntegrity !== expectedIntegrity) {
                throw new Error('Package integrity mismatch for ' + normalizedRelPath);
            }
        }
        var content = downloadedBlob || (
            isBinary
                ? responseBuffer
                : new TextDecoder().decode(responseBuffer)
        );

        var vfsPath = normalizedPackageRoot + '/' + normalizedRelPath;
        var parentDir = vfsPath.split('/').slice(0, -1).join('/');
        if (!opts.parentReady) await roomRequiredVfsMkdirP(parentDir);
        var lastWriteError = null;
        for (var writeAttempt = 0; writeAttempt < ROOM_REQUIRED_WRITE_ATTEMPTS; writeAttempt += 1) {
            try {
                var writeOptions = getNonInteractiveVfsOptions('rooms:required-app-write', {
                    skipMirrorSync: true,
                    skipVersioning: true,
                    owner: 'app-package:' + normalizedPackageRoot
                });
                if (downloadedBlob && typeof vfs.writeContentReference === 'function') {
                    await vfs.writeContentReference(
                        vfsPath,
                        sourceIntegrity,
                        null,
                        ROOM_REQUIRED_APP_VFS_APPID,
                        mime,
                        writeOptions
                    );
                } else {
                    await vfs.write(
                        vfsPath,
                        content,
                        ROOM_REQUIRED_APP_VFS_APPID,
                        mime,
                        writeOptions
                    );
                }
                var storedSize = 0;
                var storedIntegrity = '';
                if (downloadedBlob && typeof vfs.getMetadata === 'function') {
                    var storedMetadata = await vfs.getMetadata(vfsPath);
                    storedSize = Number(storedMetadata && storedMetadata.size || 0);
                    storedIntegrity = roomRequiredNormalizeSha256Hash(
                        storedMetadata && storedMetadata.contentHash
                    );
                }
                if (!storedIntegrity) {
                    var storedResult = await vfs.read(vfsPath, null);
                    var storedContent = storedResult
                        ? (storedResult.data !== undefined ? storedResult.data : storedResult.content)
                        : null;
                    storedSize = roomRequiredContentSize(storedContent);
                    storedIntegrity = await roomRequiredComputeSha256(storedContent);
                }
                if (storedSize <= 0) {
                    throw new Error('Stored package file is empty: ' + normalizedRelPath);
                }
                if (storedIntegrity !== sourceIntegrity) {
                    throw new Error('Stored package verification failed for ' + normalizedRelPath);
                }
                return {
                    path: vfsPath,
                    size: storedSize,
                    sha256: storedIntegrity
                };
            } catch (writeError) {
                lastWriteError = writeError;
                if (writeAttempt + 1 < ROOM_REQUIRED_WRITE_ATTEMPTS) {
                    await roomRequiredDelay(120 * Math.pow(2, writeAttempt));
                }
            }
        }
        throw lastWriteError || new Error('Failed to store package file ' + normalizedRelPath);
    }

    async function roomRequiredWritePackageJson(path, payload, reason) {
        var vfs = roomRequiredGetLocalVfs();
        if (!vfs || typeof vfs.write !== 'function') throw new Error('VirtualFS is unavailable.');
        var lastWriteError = null;
        for (var attempt = 0; attempt < ROOM_REQUIRED_WRITE_ATTEMPTS; attempt += 1) {
            try {
                await vfs.write(
                    path,
                    JSON.stringify(payload),
                    ROOM_REQUIRED_APP_VFS_APPID,
                    'application/json',
                    getNonInteractiveVfsOptions(reason || 'rooms:required-app-transaction', {
                        skipMirrorSync: true,
                        skipVersioning: true
                    })
                );
                return true;
            } catch (writeError) {
                lastWriteError = writeError;
                if (attempt + 1 < ROOM_REQUIRED_WRITE_ATTEMPTS) {
                    await roomRequiredDelay(120 * Math.pow(2, attempt));
                }
            }
        }
        throw lastWriteError || new Error('Failed to store package transaction metadata.');
    }

    function roomRequiredBuildPackageTransaction(manifestUrl, manifest, packageFiles, details) {
        var input = details && typeof details === 'object' ? details : {};
        return {
            schema: 'vellum-app-package-transaction.v1',
            state: String(input.state || 'staging'),
            manifestUrl: normalizeManifestUrl(manifestUrl),
            version: String(manifest && manifest.version || ''),
            baseUrl: String(manifest && manifest.package && manifest.package.baseUrl || ''),
            files: packageFiles.slice(),
            releaseId: String(input.releaseId || ''),
            contentHashes: roomRequiredNormalizeContentHashes(
                input.contentHashes,
                packageFiles,
                false
            ),
            startedAt: String(input.startedAt || nowIso()),
            updatedAt: nowIso(),
            error: String(input.error || '').substring(0, 500)
        };
    }

    async function roomRequiredWritePackageTransaction(packageRoot, manifestUrl, manifest, packageFiles, details) {
        return roomRequiredWritePackageJson(
            packageRoot + '/' + ROOM_REQUIRED_PACKAGE_TRANSACTION_FILE,
            roomRequiredBuildPackageTransaction(manifestUrl, manifest, packageFiles, details),
            'rooms:required-app-transaction'
        );
    }

    async function roomRequiredVerifyPackageFiles(packageRoot, packageFiles, expectedHashesInput) {
        var vfs = roomRequiredGetLocalVfs();
        if (!vfs || typeof vfs.read !== 'function') throw new Error('VirtualFS is unavailable.');
        var expectedHashes = roomRequiredNormalizeContentHashes(
            expectedHashesInput,
            packageFiles,
            true
        );
        if (!expectedHashes) throw new Error('Package verification hashes are incomplete.');
        var checks = await roomRequiredMapWithConcurrency(
            packageFiles,
            ROOM_REQUIRED_HEALTH_CONCURRENCY,
            async function (fileName) {
                var filePath = packageRoot + '/' + fileName;
                if (typeof vfs.getMetadata === 'function') {
                    var metadata = await vfs.getMetadata(filePath);
                    var metadataHash = roomRequiredNormalizeSha256Hash(
                        metadata && metadata.contentHash
                    );
                    var metadataSize = Number(metadata && metadata.size || 0);
                    if (metadataHash && metadataSize > 0) {
                        if (metadataHash !== expectedHashes[fileName]) {
                            throw new Error('Staged package hash mismatch for ' + fileName);
                        }
                        return { file: fileName, size: metadataSize, sha256: metadataHash };
                    }
                }
                var result = await vfs.read(filePath, null);
                var content = result
                    ? (result.data !== undefined ? result.data : result.content)
                    : null;
                var size = roomRequiredContentSize(content);
                if (size <= 0) throw new Error('Staged package file is empty: ' + fileName);
                var hash = await roomRequiredComputeSha256(content);
                if (hash !== expectedHashes[fileName]) {
                    throw new Error('Staged package hash mismatch for ' + fileName);
                }
                return { file: fileName, size: size, sha256: hash };
            }
        );
        var verification = { contentHashes: {}, contentSizes: {} };
        checks.forEach(function (check) {
            verification.contentHashes[check.file] = check.sha256;
            verification.contentSizes[check.file] = check.size;
        });
        return verification;
    }

    async function roomRequiredVerifyPackageTransportFile(appId, relPath, expectedHash) {
        var fileUrl = roomRequiredBuildVfsAppUrl(appId, relPath);
        var lastError = null;
        for (var attempt = 0; attempt < ROOM_REQUIRED_FETCH_ATTEMPTS; attempt += 1) {
            try {
                var response = await fetch(fileUrl, {
                    cache: 'no-store',
                    credentials: 'same-origin'
                });
                if (!response.ok) {
                    throw new Error('VFS transport returned HTTP ' + response.status);
                }
                var body = await response.arrayBuffer();
                if (!body || body.byteLength <= 0) {
                    throw new Error('VFS transport returned an empty app entry point.');
                }
                var actualHash = await roomRequiredComputeSha256(body);
                if (expectedHash && actualHash !== expectedHash) {
                    throw new Error('VFS transport served a stale or corrupt package file: ' + relPath);
                }
                return fileUrl;
            } catch (transportError) {
                lastError = transportError;
                if (attempt + 1 < ROOM_REQUIRED_FETCH_ATTEMPTS) {
                    await roomRequiredDelay(180 * Math.pow(2, attempt));
                }
            }
        }
        throw lastError || new Error('VFS package transport verification failed.');
    }

    async function roomRequiredVerifyPackageTransport(appId, releaseId, packageFiles, expectedHashes, entryRelPath) {
        var releasePrefix = ROOM_REQUIRED_PACKAGE_RELEASES_DIR + '/' + releaseId + '/';
        await roomRequiredMapWithConcurrency(
            packageFiles,
            ROOM_REQUIRED_HEALTH_CONCURRENCY,
            async function (fileName) {
                return roomRequiredVerifyPackageTransportFile(
                    appId,
                    releasePrefix + fileName,
                    expectedHashes && expectedHashes[fileName] || ''
                );
            }
        );
        return roomRequiredBuildVfsAppUrl(appId, releasePrefix + entryRelPath);
    }

    function roomRequiredStripPackageBase(fullPath, pkgBase) {
        var input = String(fullPath || '').trim();
        if (!input) return '';
        var base = String(pkgBase || '').trim().replace(/\/$/, '');
        if (base && input.indexOf(base + '/') === 0) {
            return input.substring(base.length + 1);
        }
        if (input.charAt(0) === '/') input = input.substring(1);
        return input;
    }

    function roomRequiredBuildVfsAppUrl(appId, relPath) {
        var safeRelPath = String(relPath || '').replace(/^\/+/, '');
        var base = '/_vfs/';
        try {
            base = new URL('_vfs/', window.location.href).pathname || '/_vfs/';
        } catch (e) {
            base = '/_vfs/';
        }
        if (!/\/$/.test(base)) base += '/';
        return base + appId + '/' + safeRelPath;
    }

    function parseVfsAppUrlParts(urlInput) {
        var target = String(urlInput || '').trim();
        if (!target) return null;
        var pathname = '';
        try {
            pathname = String(new URL(target, window.location.href).pathname || '');
        } catch (e) {
            pathname = target;
        }
        var match = pathname.match(/\/_vfs\/([^\/?#]+)\/(.+)$/i);
        if (!match) return null;
        var appId = String(match[1] || '').trim();
        var relPath = String(match[2] || '').trim();
        if (!appId || !relPath) return null;
        try {
            relPath = decodeURIComponent(relPath);
        } catch (e2) {
            // keep raw path
        }
        relPath = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!relPath) return null;
        return { appId: appId, relPath: relPath };
    }

    async function roomRequiredWritePackageReceipt(packageRoot, manifestUrl, manifest, packageFiles, verification) {
        var receipt = roomRequiredBuildPackageReceipt(
            manifestUrl,
            manifest,
            packageFiles,
            verification
        );
        if (!receipt.contentHashes) {
            throw new Error('Package completion receipt is missing verified content hashes.');
        }
        return roomRequiredWritePackageJson(
            packageRoot + '/' + ROOM_REQUIRED_PACKAGE_RECEIPT_FILE,
            receipt,
            'rooms:required-app-receipt'
        );
    }

    async function roomRequiredHasCompletePackage(app, appId) {
        var packageFiles = roomRequiredNormalizePackageFiles(app && app.package && app.package.files || []);
        if (packageFiles.length === 0) return true;
        var vfs = roomRequiredGetLocalVfs();
        if (!vfs || typeof vfs.read !== 'function') return false;
        var packageIntegrity;
        try {
            packageIntegrity = roomRequiredNormalizePackageIntegrity(
                app && app.package,
                packageFiles
            );
        } catch (ePackageIntegrity) {
            return false;
        }
        var appRoot = roomRequiredGetPackageRoot(app, appId);
        var receiptPath = appRoot + '/' + ROOM_REQUIRED_PACKAGE_RECEIPT_FILE;
        var receiptMatches = false;
        var receipt = null;

        try {
            var receiptResult = await vfs.read(receiptPath, null);
            var receiptText = receiptResult ? (receiptResult.data !== undefined ? receiptResult.data : receiptResult.content) : '';
            if (typeof receiptText !== 'string' && receiptText != null) {
                receiptText = new TextDecoder().decode(receiptText);
            }
            receipt = receiptText ? JSON.parse(receiptText) : null;
            receiptMatches = roomRequiredPackageReceiptMatches(receipt, app, packageFiles);
        } catch (eReceipt) {
            receiptMatches = false;
        }

        // A receipt proves which package completed, but files can disappear later
        // because of storage cleanup or an interrupted IndexedDB write. Metadata
        // checks are local and bounded, so verify every declared file before
        // treating the package as healthy.
        var receiptHashes = receiptMatches && receipt && receipt.schema === 'vellum-app-package-ready.v2'
            ? roomRequiredNormalizeContentHashes(receipt.contentHashes, packageFiles, true)
            : null;
        var shouldHashForReceipt = !receiptMatches;
        var checks = await roomRequiredMapWithConcurrency(
            packageFiles,
            ROOM_REQUIRED_HEALTH_CONCURRENCY,
            async function (fileName) {
                var filePath = appRoot + '/' + fileName;
                try {
                    var expectedHash = packageIntegrity && packageIntegrity[fileName]
                        ? packageIntegrity[fileName]
                        : (receiptHashes && receiptHashes[fileName] || '');
                    if (expectedHash || shouldHashForReceipt) {
                        if (typeof vfs.getMetadata === 'function') {
                            var contentMetadata = await vfs.getMetadata(filePath);
                            var contentMetadataHash = roomRequiredNormalizeSha256Hash(
                                contentMetadata && contentMetadata.contentHash
                            );
                            var contentMetadataSize = Number(contentMetadata && contentMetadata.size || 0);
                            if (contentMetadataHash && contentMetadataSize > 0) {
                                return {
                                    valid: !expectedHash || contentMetadataHash === expectedHash,
                                    file: fileName,
                                    size: contentMetadataSize,
                                    sha256: contentMetadataHash
                                };
                            }
                        }
                        var integrityResult = await vfs.read(filePath, null);
                        var integrityData = integrityResult
                            ? (integrityResult.data !== undefined ? integrityResult.data : integrityResult.content)
                            : null;
                        var integritySize = roomRequiredContentSize(integrityData);
                        if (integritySize <= 0) return { valid: false, file: fileName };
                        var actualHash = await roomRequiredComputeSha256(integrityData);
                        return {
                            valid: !expectedHash || actualHash === expectedHash,
                            file: fileName,
                            size: integritySize,
                            sha256: actualHash
                        };
                    }
                    if (typeof vfs.getMetadata === 'function') {
                        var metadata = await vfs.getMetadata(filePath);
                        return {
                            valid: !!metadata && Number(metadata.size || 0) > 0,
                            file: fileName,
                            size: Number(metadata && metadata.size || 0)
                        };
                    }
                    var result = await vfs.read(filePath, null);
                    var data = result ? (result.data !== undefined ? result.data : result.content) : null;
                    return {
                        valid: roomRequiredContentSize(data) > 0,
                        file: fileName,
                        size: roomRequiredContentSize(data)
                    };
                } catch (eFile) {
                    return { valid: false, file: fileName };
                }
            }
        );
        if (checks.some(function (check) { return !check.valid; })) return false;

        if (!receiptMatches) {
            try {
                var verification = {
                    releaseId: String(app && app.packageRelease || ''),
                    contentHashes: {},
                    contentSizes: {}
                };
                checks.forEach(function (check) {
                    if (check.sha256) verification.contentHashes[check.file] = check.sha256;
                    verification.contentSizes[check.file] = Number(check.size || 0);
                });
                await roomRequiredWritePackageReceipt(
                    appRoot,
                    app.manifestUrl || '',
                    app,
                    packageFiles,
                    verification
                );
            } catch (eWriteReceipt) {
                // The files are complete even if the optimization receipt could not be saved.
            }
        }
        return true;
    }

    async function isInstalledAppManifestHealthy(app, options) {
        if (!app || typeof app !== 'object') return false;
        if (!String(app.url || '').trim()) return false;
        var vfs = roomRequiredGetLocalVfs();
        if (!vfs || typeof vfs.read !== 'function') return true;

        var vfsParts = parseVfsAppUrlParts(app.url);
        if (app.downloadedFiles && !vfsParts) return false;
        if (!vfsParts) return true;

        var vfsPath = ROOM_REQUIRED_APP_VFS_DIR + '/' + vfsParts.appId + '/' + vfsParts.relPath;
        try {
            var result = await vfs.read(vfsPath, null);
            var data = result ? (result.data !== undefined ? result.data : result.content) : null;
            if (data === undefined || data === null) return false;
            if (options && options.requireCompletePackage && app.downloadedFiles && app.package) {
                return roomRequiredHasCompletePackage(app, vfsParts.appId);
            }
            return true;
        } catch (e) {
            return false;
        }
    }

    function getInstalledAppsSafe() {
        if (window.VellumAppRegistry && typeof window.VellumAppRegistry.list === 'function') {
            return window.VellumAppRegistry.list({ refresh: true, notify: false });
        }
        if (typeof window.getInstalledApps !== 'function') return [];
        try {
            var apps = window.getInstalledApps();
            return Array.isArray(apps) ? apps : [];
        } catch (e) {
            return [];
        }
    }

    function findInstalledAppById(appId) {
        var targetId = String(appId || '').trim();
        if (!targetId) return null;
        if (window.VellumAppRegistry && typeof window.VellumAppRegistry.getById === 'function') {
            return window.VellumAppRegistry.getById(targetId);
        }
        var apps = getInstalledAppsSafe();
        for (var i = 0; i < apps.length; i += 1) {
            if (!apps[i] || String(apps[i].id || '').trim() !== targetId) continue;
            return apps[i];
        }
        return null;
    }

    async function roomRequiredFlushInstalledRegistry(options) {
        if (typeof window.flushInstalledAppRegistry === 'function') {
            return window.flushInstalledAppRegistry(options || {});
        }
        if (window.appStorage && typeof window.appStorage.flush === 'function') {
            await window.appStorage.flush();
        }
        return { complete: true, vfsVerified: false };
    }

    async function roomRequiredWaitForVfsTransport(appsInput) {
        var apps = (Array.isArray(appsInput) ? appsInput : []).filter(function (app) {
            return !!(app && app.downloadedFiles && parseVfsAppUrlParts(app.url));
        });
        if (apps.length === 0) return { ready: true, failedManifestUrls: [] };
        if (
            typeof navigator === 'undefined' ||
            !navigator.serviceWorker ||
            typeof window.ensureVellumServiceWorkerReady !== 'function'
        ) {
            return {
                ready: false,
                failedManifestUrls: apps.map(function (app) { return String(app.manifestUrl || ''); })
            };
        }

        var workerReady = await window.ensureVellumServiceWorkerReady({
            timeoutMs: ROOM_REQUIRED_VFS_READY_TIMEOUT_MS
        });
        if (!workerReady) {
            return {
                ready: false,
                failedManifestUrls: apps.map(function (app) { return String(app.manifestUrl || ''); })
            };
        }

        var fetchResults = await roomRequiredMapWithConcurrency(
            apps,
            Math.min(ROOM_REQUIRED_HEALTH_CONCURRENCY, 3),
            async function (app) {
                var lastStatus = 0;
                for (var attempt = 0; attempt < ROOM_REQUIRED_FETCH_ATTEMPTS; attempt += 1) {
                    try {
                        var response = await fetch(String(app.url || ''), {
                            cache: 'no-store',
                            credentials: 'same-origin'
                        });
                        lastStatus = Number(response.status) || 0;
                        if (response.ok) return { app: app, ready: true, status: lastStatus };
                    } catch (eFetchVfs) {
                        lastStatus = 0;
                    }
                    if (attempt + 1 < ROOM_REQUIRED_FETCH_ATTEMPTS) {
                        await roomRequiredDelay(180 * Math.pow(2, attempt));
                    }
                }
                return { app: app, ready: false, status: lastStatus };
            }
        );
        var failed = fetchResults.filter(function (result) { return !result.ready; });
        return {
            ready: failed.length === 0,
            failedManifestUrls: failed.map(function (result) {
                return String(result.app && result.app.manifestUrl || '');
            })
        };
    }

    async function roomRequiredFinalizeRequiredApps(room, newlyInstalled, failedInput, options) {
        var requiredManifestUrls = normalizeStringArray(
            room && room.apps && room.apps.requiredManifestUrls || []
        );
        var failed = normalizeStringArray(failedInput || []);
        var installed = Array.isArray(newlyInstalled) ? newlyInstalled.slice() : [];
        var registryFlushDegraded = false;
        var registryFlushError = '';
        var registryFlushDeferred = !!(
            options && options.deferRegistryMirror === true &&
            roomRequiredCanDegradeRegistryFlush(requiredManifestUrls)
        );

        try {
            await roomRequiredFlushInstalledRegistry({
                waitForVfs: !registryFlushDeferred
            });
            if (registryFlushDeferred) {
                trace('required-apps:registry-flush-deferred', {
                    roomId: String(room && room.id || ''),
                    requiredManifestUrls: requiredManifestUrls.slice()
                });
            }
        } catch (eRegistryFlush) {
            registryFlushError = eRegistryFlush && eRegistryFlush.message
                ? eRegistryFlush.message
                : String(eRegistryFlush || 'unknown');
            registryFlushDegraded = roomRequiredCanDegradeRegistryFlush(requiredManifestUrls);
            if (!registryFlushDegraded) {
                failed = normalizeStringArray(failed.concat(requiredManifestUrls));
            }
            trace(registryFlushDegraded
                ? 'required-apps:registry-flush-degraded'
                : 'required-apps:registry-flush-error', {
                roomId: String(room && room.id || ''),
                requiredManifestUrls: requiredManifestUrls.slice(),
                error: registryFlushError
            });
        }

        var installedApps = getInstalledAppsSafe();
        var appsByManifest = {};
        installedApps.forEach(function (app) {
            var key = normalizeManifestUrl(app && app.manifestUrl || '');
            if (key) appsByManifest[key] = app;
        });
        var healthResults = await roomRequiredMapWithConcurrency(
            requiredManifestUrls,
            ROOM_REQUIRED_HEALTH_CONCURRENCY,
            async function (manifestUrl) {
                var app = appsByManifest[normalizeManifestUrl(manifestUrl)] || null;
                var healthy = false;
                if (app) {
                    try {
                        healthy = await isInstalledAppManifestHealthy(app, {
                            requireCompletePackage: true
                        });
                    } catch (eHealth) {
                        healthy = false;
                    }
                }
                return { manifestUrl: manifestUrl, app: app, healthy: healthy };
            }
        );
        healthResults.forEach(function (result) {
            if (!result.healthy) failed.push(result.manifestUrl);
        });
        failed = normalizeStringArray(failed);

        var transportApps = healthResults.filter(function (result) {
            return result.healthy && result.app && result.app.downloadedFiles;
        }).map(function (result) {
            return result.app;
        });
        var transportResult = await roomRequiredWaitForVfsTransport(transportApps);
        if (!transportResult.ready) {
            failed = normalizeStringArray(failed.concat(transportResult.failedManifestUrls || []));
            trace('required-apps:vfs-transport-incomplete', {
                roomId: String(room && room.id || ''),
                failed: transportResult.failedManifestUrls || []
            });
        }

        var complete = failed.length === 0;
        try {
            window.dispatchEvent(new CustomEvent(complete ? 'roomRequiredAppsReady' : 'roomRequiredAppsIncomplete', {
                detail: {
                    roomId: String(room && room.id || ''),
                    installed: installed.map(function (app) {
                        return {
                            id: String(app && app.id || ''),
                            manifestUrl: String(app && app.manifestUrl || '')
                        };
                    }),
                    skipped: failed.slice(),
                    registryFlushDeferred: registryFlushDeferred,
                    registryFlushDegraded: registryFlushDegraded,
                    registryFlushError: registryFlushError
                }
            }));
        } catch (eReady) {
            // ignore notification failures
        }
        return {
            installed: installed,
            skipped: failed,
            complete: complete,
            registryFlushDeferred: registryFlushDeferred,
            registryFlushDegraded: registryFlushDegraded,
            registryFlushError: registryFlushError
        };
    }

    function roomRequiredCanDegradeRegistryFlush(requiredManifestUrls) {
        var urls = normalizeStringArray(requiredManifestUrls || []);
        return urls.length > 0 && urls.every(function (manifestUrl) {
            return roomRequiredManifestIsBuiltIn(manifestUrl);
        });
    }

    async function roomRequiredPrepareManifestApps(room, options) {
        var opts = options || {};
        if (opts.transactionalRequiredApps === false) {
            return { complete: true, installed: [] };
        }
        var result = await ensureRequiredAppsWithRetry(room, {
            autoInstallRequired: opts.autoInstallRequired !== false,
            installPasses: Number(opts.installPasses) || ROOM_REQUIRED_INSTALL_PASSES,
            deferRegistryMirror: opts.startupRequest === true
        });

        if (!result || result.complete !== true) {
            var missing = normalizeStringArray(result && result.skipped || []);
            throw new Error(
                'Room manifest transaction is incomplete. Required app install failed' +
                (missing.length ? ': ' + missing.join(', ') : '.')
            );
        }

        return {
            complete: true,
            installed: Array.isArray(result.installed) ? result.installed.slice() : []
        };
    }

    function roomRequiredManifestIsBuiltIn(manifestUrl) {
        try {
            var parsed = new URL(String(manifestUrl || ''), window.location.href);
            return parsed.origin === window.location.origin &&
                parsed.pathname.indexOf('/apps/') === 0;
        } catch (e) {
            return false;
        }
    }

    function roomRequiredAppsAllowStartupFastPath(room) {
        var requiredManifestUrls = normalizeStringArray(
            room && room.apps && room.apps.requiredManifestUrls || []
        );
        if (requiredManifestUrls.length === 0) return true;

        var installedByManifest = {};
        getInstalledAppsSafe().forEach(function (app) {
            var key = normalizeManifestUrl(app && app.manifestUrl || '');
            if (key && !installedByManifest[key]) installedByManifest[key] = app;
        });

        return requiredManifestUrls.every(function (manifestUrl) {
            if (roomRequiredManifestIsBuiltIn(manifestUrl)) return true;
            var app = installedByManifest[normalizeManifestUrl(manifestUrl)] || null;
            if (!app || !String(app.url || '').trim()) return false;
            if (app.downloadedFiles) return false;
            return !parseVfsAppUrlParts(app.url);
        });
    }

    async function roomRequiredPrepareExistingManifestApps(room, options) {
        var opts = options || {};
        if (
            opts.startupRequest === true &&
            roomRequiredAppsAllowStartupFastPath(room)
        ) {
            trace('required-apps:startup-fast-path', {
                roomId: String(room && room.id || ''),
                requiredCount: normalizeStringArray(
                    room && room.apps && room.apps.requiredManifestUrls || []
                ).length
            });
            return { complete: true, installed: [], fastPath: true };
        }
        return roomRequiredPrepareManifestApps(room, opts);
    }

    async function installAppFromManifestUrlNow(manifestUrl, options) {
        var opts = options || {};
        var target = String(manifestUrl || '').trim();
        if (!target) return null;
        if (window.VellumContentSecurity) {
            target = window.VellumContentSecurity.resolveHttpUrl(target, window.location.href);
        }
        var manifestResult = await roomRequiredFetchWithRetry(target, 'app manifest', {
            attempts: ROOM_REQUIRED_MANIFEST_FETCH_ATTEMPTS,
            timeoutMs: ROOM_REQUIRED_MANIFEST_FETCH_TIMEOUT_MS,
            retryDelayMs: 250,
            parseResponse: async function (response) {
                if (window.VellumContentSecurity) {
                    var safePayload = await window.VellumContentSecurity.readJsonResponse(response, target);
                    return {
                        response: response,
                        text: safePayload.text,
                        manifest: safePayload.value
                    };
                }
                var text = await response.text();
                try {
                    return { response: response, text: text, manifest: JSON.parse(text) };
                } catch (eJson) {
                    throw new Error('Invalid app manifest JSON at ' + target);
                }
            }
        });
        var manifest = manifestResult.manifest;
        if (window.VellumContentSecurity) {
            window.VellumContentSecurity.assertManifestResponse(manifestResult.response, target);
            manifest = window.VellumContentSecurity.validateManifest(manifest, {
                manifestUrl: target
            });
        }
        if (!manifest || !manifest.name || !manifest.url) {
            throw new Error('Invalid app manifest at ' + target);
        }
        if (typeof window.installApp !== 'function') {
            throw new Error('installApp is not available.');
        }

        var existingApp = (opts.existingApp && typeof opts.existingApp === 'object') ? opts.existingApp : null;
        var appRegistry = window.VellumAppRegistry && typeof window.VellumAppRegistry.getByManifestUrl === 'function'
            ? window.VellumAppRegistry
            : null;
        if (appRegistry && typeof appRegistry.refresh === 'function') {
            appRegistry.refresh({ notify: false, reason: 'room-required-install-lookup' });
        }
        var registeredApp = appRegistry ? appRegistry.getByManifestUrl(target) : null;
        var existingAppId = existingApp
            ? String(existingApp.id || '').trim()
            : String(registeredApp && registeredApp.id || '').trim();
        var preId = existingAppId || (appRegistry && typeof appRegistry.deriveId === 'function'
            ? appRegistry.deriveId(Object.assign({}, manifest, { manifestUrl: target }))
            : ('app_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6)));
        var resolveManifestResourceUrl = function (resourceUrl) {
            var raw = String(resourceUrl || '').trim();
            if (!raw) return '';
            try {
                return String(new URL(raw, target).href || raw);
            } catch (e) {
                return raw;
            }
        };

        var resolvedUrl = resolveManifestResourceUrl(manifest.url || '');
        var resolvedIcon = manifest.icon ? resolveManifestResourceUrl(manifest.icon) : null;
        var downloadedFiles = false;
        var packageRoot = '';
        var packageRelease = '';
        var packageVerification = null;
        var packageTransactionStartedAt = nowIso();
        var previousPackageApp = registeredApp || existingApp || null;
        var previousPackageRoot = previousPackageApp
            ? roomRequiredGetPackageRoot(previousPackageApp, preId)
            : '';
        var shouldDirectInstall = roomRequiredShouldUseDirectManifestAssets(target, manifest);

        if (
            !shouldDirectInstall &&
            manifest.package &&
            typeof manifest.package === 'object' &&
            manifest.package.baseUrl &&
            Array.isArray(manifest.package.files)
        ) {
            var packageVfsReady = await roomRequiredWaitForVirtualFS(
                ROOM_REQUIRED_VFS_READY_TIMEOUT_MS
            );
            if (!packageVfsReady) {
                throw new Error('VirtualFS did not become ready for the downloaded app package.');
            }
            if (typeof window.ensureVellumServiceWorkerReady !== 'function') {
                throw new Error('VellumOS service worker is unavailable for the downloaded app package.');
            }
            var packageTransportReady = await window.ensureVellumServiceWorkerReady({
                timeoutMs: ROOM_REQUIRED_VFS_READY_TIMEOUT_MS
            });
            if (!packageTransportReady) {
                throw new Error('VellumOS service worker did not become ready for the downloaded app package.');
            }

            var pkgBase = resolveManifestResourceUrl(manifest.package.baseUrl || '');
            if (pkgBase) {
                if (!/\/$/.test(pkgBase)) pkgBase += '/';
                var packageFiles = roomRequiredNormalizePackageFiles(manifest.package.files);
                var packageIntegrity = roomRequiredNormalizePackageIntegrity(
                    manifest.package,
                    packageFiles
                );
                var baseReleaseId = await roomRequiredBuildPackageReleaseId(
                    preId,
                    target,
                    manifest,
                    packageFiles
                );
                packageRelease = roomRequiredSelectPackageReleaseId(
                    baseReleaseId,
                    registeredApp || existingApp,
                    preId
                );
                packageRoot = roomRequiredBuildReleaseRoot(preId, packageRelease);
                await roomRequiredVfsMkdirP(packageRoot);
                await roomRequiredWritePackageTransaction(
                    packageRoot,
                    target,
                    manifest,
                    packageFiles,
                    {
                        state: 'staging',
                        releaseId: packageRelease,
                        startedAt: packageTransactionStartedAt
                    }
                );

                var packageDirs = {};
                packageFiles.forEach(function (fileName) {
                    var parent = fileName.split('/').slice(0, -1).join('/');
                    if (parent) packageDirs[parent] = true;
                });
                var sortedPackageDirs = Object.keys(packageDirs).sort(function (left, right) {
                    return left.split('/').length - right.split('/').length;
                });
                for (var directoryIndex = 0; directoryIndex < sortedPackageDirs.length; directoryIndex += 1) {
                    await roomRequiredVfsMkdirP(packageRoot + '/' + sortedPackageDirs[directoryIndex]);
                }

                var completedFiles = 0;
                var downloadedHashes = {};
                var downloadResults = await roomRequiredMapWithConcurrency(
                    packageFiles,
                    ROOM_REQUIRED_FILE_CONCURRENCY,
                    async function (fileName) {
                        var error = null;
                        var storedFile = null;
                        try {
                            storedFile = await roomRequiredVfsWriteAppFile(packageRoot, fileName, pkgBase + fileName, {
                                parentReady: true,
                                expectedIntegrity: packageIntegrity ? packageIntegrity[fileName] : ''
                            });
                            downloadedHashes[fileName] = storedFile.sha256;
                        } catch (downloadError) {
                            error = downloadError;
                        }
                        completedFiles += 1;
                        try {
                            window.dispatchEvent(new CustomEvent('roomRequiredAppProgress', {
                                detail: {
                                    appId: preId,
                                    manifestUrl: target,
                                    completed: completedFiles,
                                    total: packageFiles.length,
                                    file: fileName,
                                    failed: !!error
                                }
                            }));
                        } catch (eProgress) {
                            // ignore progress notification failures
                        }
                        return { file: fileName, error: error, storedFile: storedFile };
                    }
                );
                var downloadFailures = downloadResults.filter(function (result) { return !!result.error; });
                if (downloadFailures.length > 0) {
                    var firstFailure = downloadFailures[0];
                    try {
                        await roomRequiredWritePackageTransaction(
                            packageRoot,
                            target,
                            manifest,
                            packageFiles,
                            {
                                state: 'failed',
                                releaseId: packageRelease,
                                startedAt: packageTransactionStartedAt,
                                contentHashes: downloadedHashes,
                                error: firstFailure.error && firstFailure.error.message
                                    ? firstFailure.error.message
                                    : 'download failed'
                            }
                        );
                    } catch (eFailedTransaction) {
                        // A full or unavailable VFS must not hide the original failure.
                    }
                    throw new Error(
                        downloadFailures.length + ' of ' + packageFiles.length + ' package files failed. ' +
                        firstFailure.file + ': ' + (firstFailure.error && firstFailure.error.message ? firstFailure.error.message : 'download failed')
                    );
                }
                packageVerification = await roomRequiredVerifyPackageFiles(
                    packageRoot,
                    packageFiles,
                    downloadedHashes
                );
                packageVerification.releaseId = packageRelease;
                await roomRequiredWritePackageReceipt(
                    packageRoot,
                    target,
                    manifest,
                    packageFiles,
                    packageVerification
                );

                var entryRelPath = roomRequiredStripPackageBase(resolvedUrl, pkgBase);
                if (!entryRelPath) entryRelPath = 'index.html';
                entryRelPath = entryRelPath.split(/[?#]/)[0];
                resolvedUrl = await roomRequiredVerifyPackageTransport(
                    preId,
                    packageRelease,
                    packageFiles,
                    packageVerification.contentHashes,
                    entryRelPath
                );

                if (resolvedIcon) {
                    var iconRelPath = roomRequiredStripPackageBase(String(resolvedIcon || ''), pkgBase);
                    if (iconRelPath) {
                        iconRelPath = iconRelPath.split(/[?#]/)[0];
                        resolvedIcon = roomRequiredBuildVfsAppUrl(
                            preId,
                            ROOM_REQUIRED_PACKAGE_RELEASES_DIR + '/' + packageRelease + '/' + iconRelPath
                        );
                    }
                }
                await roomRequiredWritePackageTransaction(
                    packageRoot,
                    target,
                    manifest,
                    packageFiles,
                    {
                        state: 'verified',
                        releaseId: packageRelease,
                        startedAt: packageTransactionStartedAt,
                        contentHashes: packageVerification.contentHashes
                    }
                );
                downloadedFiles = true;
            }
        }

        var manifestPayload = Object.assign({}, manifest, {
            _preGeneratedId: preId,
            icon: resolvedIcon,
            url: resolvedUrl,
            manifestUrl: target,
            downloadedFiles: downloadedFiles,
            packageRoot: packageRoot || undefined,
            packageRelease: packageRelease || undefined,
            previousPackageRoot: downloadedFiles && previousPackageRoot !== packageRoot
                ? previousPackageRoot
                : undefined,
            packageTransaction: downloadedFiles ? {
                schema: 'vellum-app-package-transaction.v1',
                state: 'verified',
                releaseId: packageRelease,
                startedAt: packageTransactionStartedAt,
                verifiedAt: nowIso()
            } : undefined,
            source: String(opts.source || 'room-required')
        });

        var previousApp = registeredApp || existingApp || null;
        var activatedApp = null;
        try {
            if (existingAppId && typeof window.updateApp === 'function') {
                var updated = window.updateApp(existingAppId, manifestPayload);
                if (updated) {
                    activatedApp = findInstalledAppById(existingAppId) || existingApp;
                }
            }

            if (!activatedApp) {
                activatedApp = window.installApp(manifestPayload);
                if (!activatedApp) {
                    throw new Error('Install blocked by room policy.');
                }
            }

            if (downloadedFiles) {
                await roomRequiredFlushInstalledRegistry();
                var durableApp = findInstalledAppById(existingAppId || activatedApp.id);
                var durableUrl = '';
                var expectedUrl = '';
                try {
                    durableUrl = String(new URL(String(durableApp && durableApp.url || ''), window.location.href).href || '');
                    expectedUrl = String(new URL(String(resolvedUrl || ''), window.location.href).href || '');
                } catch (eRegistryUrl) {
                    durableUrl = String(durableApp && durableApp.url || '');
                    expectedUrl = String(resolvedUrl || '');
                }
                if (
                    !durableApp ||
                    durableUrl !== expectedUrl ||
                    String(durableApp.packageRelease || '') !== packageRelease
                ) {
                    throw new Error('Installed app registry activation verification failed.');
                }
                activatedApp = durableApp;
                try {
                    await roomRequiredWritePackageTransaction(
                        packageRoot,
                        target,
                        manifest,
                        roomRequiredNormalizePackageFiles(manifest.package && manifest.package.files || []),
                        {
                            state: 'activated',
                            releaseId: packageRelease,
                            startedAt: packageTransactionStartedAt,
                            contentHashes: packageVerification && packageVerification.contentHashes
                        }
                    );
                } catch (eActivatedJournal) {
                    trace('required-apps:activation-journal-error', {
                        appId: String(activatedApp.id || ''),
                        releaseId: packageRelease,
                        error: eActivatedJournal && eActivatedJournal.message
                            ? eActivatedJournal.message
                            : String(eActivatedJournal || 'unknown')
                    });
                }
            }
            return activatedApp;
        } catch (activationError) {
            if (downloadedFiles && appRegistry) {
                try {
                    if (previousApp) {
                        appRegistry.upsert(previousApp, {
                            id: previousApp.id,
                            matchManifest: false,
                            persist: true,
                            reason: 'room-required-activation-rollback'
                        });
                    } else if (activatedApp && activatedApp.id) {
                        appRegistry.remove(activatedApp.id, {
                            persist: true,
                            reason: 'room-required-activation-rollback'
                        });
                    }
                    await roomRequiredFlushInstalledRegistry();
                } catch (rollbackError) {
                    trace('required-apps:activation-rollback-error', {
                        appId: String(existingAppId || activatedApp && activatedApp.id || preId),
                        error: rollbackError && rollbackError.message
                            ? rollbackError.message
                            : String(rollbackError || 'unknown')
                    });
                }
            }
            throw activationError;
        }
    }

    async function installAppFromManifestUrl(manifestUrl, options) {
        var installKey = normalizeManifestUrl(manifestUrl);
        if (!installKey) return null;
        if (_requiredAppInstallPromises[installKey]) {
            return _requiredAppInstallPromises[installKey];
        }

        var installPromise = installAppFromManifestUrlNow(manifestUrl, options || {});
        _requiredAppInstallPromises[installKey] = installPromise;
        try {
            return await installPromise;
        } finally {
            if (_requiredAppInstallPromises[installKey] === installPromise) {
                delete _requiredAppInstallPromises[installKey];
            }
        }
    }

    async function ensureRequiredApps(room, options) {
        if (!room || !room.apps || !Array.isArray(room.apps.requiredManifestUrls) || room.apps.requiredManifestUrls.length === 0) {
            return { installed: [], skipped: [], complete: true };
        }

        var hasRegistry = !!(window.VellumAppRegistry && typeof window.VellumAppRegistry.list === 'function');
        if (!hasRegistry && typeof window.getInstalledApps !== 'function') {
            return { installed: [], skipped: room.apps.requiredManifestUrls.slice(), complete: false };
        }

        var requiredManifestUrls = normalizeStringArray(room.apps.requiredManifestUrls || []);
        var requiredManifestKeys = {};
        requiredManifestUrls.forEach(function (url) {
            var key = normalizeManifestUrl(url);
            if (key) requiredManifestKeys[key] = true;
        });

        var installedApps = getInstalledAppsSafe();
        var installedByManifest = {};
        var unhealthyByManifest = {};
        var requiredInstalledCandidates = [];
        for (var ai = 0; ai < installedApps.length; ai += 1) {
            var app = installedApps[ai];
            if (!app || !app.manifestUrl) continue;
            var manifestKey = normalizeManifestUrl(app.manifestUrl);
            if (!manifestKey || !requiredManifestKeys[manifestKey]) continue;
            if (requiredInstalledCandidates.some(function (candidate) { return candidate.manifestKey === manifestKey; })) continue;
            requiredInstalledCandidates.push({ manifestKey: manifestKey, app: app });
        }

        var healthResults = await roomRequiredMapWithConcurrency(
            requiredInstalledCandidates,
            ROOM_REQUIRED_HEALTH_CONCURRENCY,
            async function (candidate) {
                var healthy = true;
                try {
                    healthy = await isInstalledAppManifestHealthy(candidate.app, { requireCompletePackage: true });
                } catch (e) {
                    healthy = false;
                }
                return { manifestKey: candidate.manifestKey, app: candidate.app, healthy: healthy };
            }
        );
        healthResults.forEach(function (result) {
            if (result.healthy) installedByManifest[result.manifestKey] = true;
            else unhealthyByManifest[result.manifestKey] = result.app;
        });

        var missing = requiredManifestUrls.filter(function (url) {
            return !installedByManifest[normalizeManifestUrl(url)];
        });
        if (missing.length === 0) {
            return roomRequiredFinalizeRequiredApps(room, [], [], options);
        }

        var shouldInstall = true;
        if (!(options && options.autoInstallRequired === true)) {
            var promptText = 'Room "' + room.name + '" needs ' + missing.length + ' app(s) not installed yet. Install now?';
            if (typeof window.showStartMenuConfirm === 'function') {
                shouldInstall = await window.showStartMenuConfirm(promptText, {
                    title: 'Install Required Apps',
                    type: 'warning',
                    icon: 'programs',
                    confirmText: 'Install',
                    cancelText: 'Skip'
                });
            } else {
                shouldInstall = window.confirm(promptText);
            }
        }

        if (!shouldInstall) {
            if (window.showExperienceNotification) {
                window.showExperienceNotification('Room applied without missing required apps.', '#ff9800', 'black', 2600);
            }
            return { installed: [], skipped: missing, complete: false };
        }

        var installed = [];
        var failed = [];
        for (var i = 0; i < missing.length; i += 1) {
            try {
                var missingManifestKey = normalizeManifestUrl(missing[i]);
                var existingApp = unhealthyByManifest[missingManifestKey] || null;
                var app = await installAppFromManifestUrl(missing[i], {
                    existingApp: existingApp
                });
                if (app) {
                    installed.push(app);
                } else {
                    failed.push(missing[i]);
                }
            } catch (e) {
                failed.push(missing[i]);
                if (window.showExperienceNotification) {
                    window.showExperienceNotification('Required app install failed: ' + e.message, '#f44336', 'white', 4200);
                }
            }
        }
        return roomRequiredFinalizeRequiredApps(room, installed, failed, options);
    }

    async function ensureRequiredAppsWithRetry(room, options) {
        var opts = options || {};
        var passCount = opts.autoInstallRequired === true
            ? Math.max(1, Number(opts.installPasses) || ROOM_REQUIRED_INSTALL_PASSES)
            : 1;
        var result = { installed: [], skipped: [], complete: true };
        var installed = [];

        for (var pass = 0; pass < passCount; pass += 1) {
            result = await ensureRequiredApps(room, opts);
            if (Array.isArray(result.installed) && result.installed.length > 0) {
                installed = installed.concat(result.installed);
            }
            if (result.complete || !Array.isArray(result.skipped) || result.skipped.length === 0) {
                result.installed = installed;
                result.complete = true;
                return result;
            }
            if (pass + 1 < passCount) {
                trace('required-apps:retry', {
                    roomId: String(room && room.id || ''),
                    pass: pass + 2,
                    missing: result.skipped.slice()
                });
                await roomRequiredDelay(500 * Math.pow(2, pass));
            }
        }

        result.installed = installed;
        result.complete = false;
        return result;
    }

    async function healBrokenInstalledApps(options) {
        var opts = options || {};
        var installedApps = getInstalledAppsSafe();
        if (!installedApps.length) return { repaired: [], failed: [] };

        var repaired = [];
        var failed = [];
        for (var i = 0; i < installedApps.length; i += 1) {
            var app = installedApps[i];
            if (!app || !app.manifestUrl) continue;
            var healthy = true;
            try {
                healthy = await isInstalledAppManifestHealthy(app);
            } catch (e) {
                healthy = true;
            }
            if (healthy) continue;

            try {
                var fixed = await installAppFromManifestUrl(app.manifestUrl, { existingApp: app });
                if (fixed) repaired.push(fixed);
            } catch (repairError) {
                failed.push({
                    appId: String(app.id || ''),
                    manifestUrl: String(app.manifestUrl || ''),
                    error: repairError && repairError.message ? repairError.message : 'unknown error'
                });
            }
        }

        if (!opts.silent) {
            if (repaired.length > 0 && window.showExperienceNotification) {
                window.showExperienceNotification(
                    'Repaired ' + repaired.length + ' app install(s) for this room.',
                    '#4CAF50',
                    'white',
                    2800
                );
            }
            if (failed.length > 0 && window.showExperienceNotification) {
                window.showExperienceNotification(
                    'Some room apps could not be repaired automatically.',
                    '#ff9800',
                    'black',
                    4200
                );
            }
        }
        return { repaired: repaired, failed: failed };
    }

    function extractRoomOwnerLoginFromSourceManifest(roomInput) {
        var room = (roomInput && typeof roomInput === 'object') ? roomInput : null;
        if (!room) return '';
        var sourceManifest = String(room.sourceManifestUrl || '').trim();
        if (!sourceManifest) return '';
        var pathname = sourceManifest;
        try {
            pathname = String(new URL(sourceManifest, window.location.href).pathname || sourceManifest);
        } catch (e) {
            pathname = sourceManifest;
        }
        var match = pathname.match(/\/~([^\/?#]+)\//i);
        if (!match || !match[1]) return '';
        var login = String(match[1] || '').trim();
        try {
            login = decodeURIComponent(login);
        } catch (e2) {
            // keep raw login
        }
        return login.replace(/[^a-zA-Z0-9_-]/g, '').trim();
    }

    function buildPublicRoomAssetUrl(pathInput, preferredLogin) {
        var input = String(pathInput || '').trim();
        if (!input) return '';
        var publicPath = toPublicWebPathFromServerPath(input);
        if (!publicPath) return '';
        var login = String(preferredLogin || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
        if (!login) {
            return buildPublicRoomManifestUrlFromServerPath(input);
        }
        var encodedPath = publicPath
            .split('/')
            .filter(Boolean)
            .map(function (segment) { return encodeURIComponent(segment); })
            .join('/');
        if (!encodedPath) return '';
        return '/~' + encodeURIComponent(login) + '/' + encodedPath;
    }

    function normalizeRoomWallpaperSettingsForRoom(settingsInput, roomContext) {
        if (!settingsInput || typeof settingsInput !== 'object') return settingsInput;
        var settings = clone(settingsInput);
        var type = String(settings.type || '').trim().toLowerCase();
        if (!type) return settings;

        var roomOwner = extractRoomOwnerLoginFromSourceManifest(roomContext);
        if (type === 'server') {
            if (!String(settings.serverImageUrl || '').trim()) {
                var serverPath = String(settings.serverImagePath || '').trim();
                var converted = buildPublicRoomAssetUrl(serverPath, roomOwner);
                if (!converted && serverPath) {
                    if (/^(https?:)?\/\//i.test(serverPath) || /^\/~[^\/]+\/.+/.test(serverPath) || serverPath.charAt(0) === '/') {
                        converted = serverPath;
                    }
                }
                if (converted) {
                    settings.type = 'url';
                    settings.url = converted;
                    settings.urlFit = String(settings.serverFit || settings.urlFit || 'cover');
                    delete settings.serverImagePath;
                    delete settings.serverImageUrl;
                    delete settings.serverImageName;
                    delete settings.serverFit;
                }
            }
            return settings;
        }

        if (type === 'url') {
            var convertedUrl = buildPublicRoomAssetUrl(settings.url || '', roomOwner);
            if (convertedUrl) settings.url = convertedUrl;
            return settings;
        }

        return settings;
    }

    function normalizeRoomThemeWallpaperForRoom(themeInput, roomContext) {
        if (!themeInput || typeof themeInput !== 'object') return themeInput;
        var theme = clone(themeInput);

        function hasCustomWallpaperSettings(settingsInput) {
            var settings = (settingsInput && typeof settingsInput === 'object') ? settingsInput : null;
            if (!settings) return false;
            var type = String(settings.type || '').trim().toLowerCase();
            if (!type) return false;
            if (type === 'system') return false;
            if (type === 'url') return !!String(settings.url || '').trim();
            if (type === 'server') {
                return !!String(settings.serverImageUrl || settings.serverImagePath || '').trim();
            }
            if (type === 'color' || type === 'gradient' || type === 'logo') return true;
            return false;
        }

        function isSystemWallpaperSettings(settingsInput) {
            var settings = (settingsInput && typeof settingsInput === 'object') ? settingsInput : null;
            if (!settings) return true;
            var type = String(settings.type || '').trim().toLowerCase();
            if (!type) return true;
            if (type === 'system') return true;
            if (type === 'url' && !String(settings.url || '').trim()) return true;
            if (type === 'server' && !String(settings.serverImageUrl || settings.serverImagePath || '').trim()) return true;
            return false;
        }

        function hasUrlWallpaperSettings(settingsInput) {
            var settings = (settingsInput && typeof settingsInput === 'object') ? settingsInput : null;
            if (!settings) return false;
            var type = String(settings.type || '').trim().toLowerCase();
            if (type !== 'url') return false;
            return !!String(settings.url || '').trim();
        }

        if (theme.shared && typeof theme.shared === 'object' && theme.shared.wallpaperSettings && typeof theme.shared.wallpaperSettings === 'object') {
            theme.shared.wallpaperSettings = normalizeRoomWallpaperSettingsForRoom(theme.shared.wallpaperSettings, roomContext);
        }

        if (theme.modes && typeof theme.modes === 'object') {
            ['dark', 'light'].forEach(function (modeName) {
                var mode = theme.modes[modeName];
                if (!mode || typeof mode !== 'object') return;
                if (mode.wallpaperSettings && typeof mode.wallpaperSettings === 'object') {
                    mode.wallpaperSettings = normalizeRoomWallpaperSettingsForRoom(mode.wallpaperSettings, roomContext);
                }
            });
        }

        if (theme.wallpaperSettings && typeof theme.wallpaperSettings === 'object') {
            theme.wallpaperSettings = normalizeRoomWallpaperSettingsForRoom(theme.wallpaperSettings, roomContext);
        }

        // If shared/root carries a custom wallpaper, apply it to modes still on system/empty.
        var sharedFallbackWallpaper = null;
        if (theme.shared && typeof theme.shared === 'object' && theme.shared.wallpaperSettings && typeof theme.shared.wallpaperSettings === 'object') {
            sharedFallbackWallpaper = theme.shared.wallpaperSettings;
        } else if (theme.wallpaperSettings && typeof theme.wallpaperSettings === 'object') {
            sharedFallbackWallpaper = theme.wallpaperSettings;
        }

        if (theme.modes && typeof theme.modes === 'object' && hasCustomWallpaperSettings(sharedFallbackWallpaper)) {
            var darkModeFromShared = theme.modes.dark && typeof theme.modes.dark === 'object' ? theme.modes.dark : null;
            var lightModeFromShared = theme.modes.light && typeof theme.modes.light === 'object' ? theme.modes.light : null;
            if (darkModeFromShared && isSystemWallpaperSettings(darkModeFromShared.wallpaperSettings)) {
                darkModeFromShared.wallpaperSettings = clone(sharedFallbackWallpaper);
            }
            if (lightModeFromShared && isSystemWallpaperSettings(lightModeFromShared.wallpaperSettings)) {
                lightModeFromShared.wallpaperSettings = clone(sharedFallbackWallpaper);
            }
        }

        // If only one mode has a custom wallpaper and the other is system/empty,
        // mirror the custom wallpaper so room wallpaper survives user mode differences.
        if (theme.modes && typeof theme.modes === 'object') {
            var darkMode = theme.modes.dark && typeof theme.modes.dark === 'object' ? theme.modes.dark : null;
            var lightMode = theme.modes.light && typeof theme.modes.light === 'object' ? theme.modes.light : null;
            if (darkMode && lightMode) {
                var darkWp = darkMode.wallpaperSettings;
                var lightWp = lightMode.wallpaperSettings;
                if (isSystemWallpaperSettings(darkWp) && hasCustomWallpaperSettings(lightWp)) {
                    darkMode.wallpaperSettings = clone(lightWp);
                } else if (isSystemWallpaperSettings(lightWp) && hasCustomWallpaperSettings(darkWp)) {
                    lightMode.wallpaperSettings = clone(darkWp);
                }

                // If one mode uses URL wallpaper and the other does not,
                // keep room wallpaper consistent across light/dark modes.
                darkWp = darkMode.wallpaperSettings;
                lightWp = lightMode.wallpaperSettings;
                var darkHasUrl = hasUrlWallpaperSettings(darkWp);
                var lightHasUrl = hasUrlWallpaperSettings(lightWp);
                if (darkHasUrl && !lightHasUrl) {
                    lightMode.wallpaperSettings = clone(darkWp);
                } else if (lightHasUrl && !darkHasUrl) {
                    darkMode.wallpaperSettings = clone(lightWp);
                }
            }
        }

        return theme;
    }

    function getNormalizedThemeForRoomApply(roomInput) {
        var room = (roomInput && typeof roomInput === 'object') ? roomInput : null;
        if (!room) return null;
        return normalizeRoomThemeWallpaperForRoom(room.theme || null, room);
    }

    async function computeSha256Hex(textInput) {
        try {
            if (!window.crypto || !window.crypto.subtle || typeof TextEncoder === 'undefined') return '';
            var text = String(textInput === null || textInput === undefined ? '' : textInput);
            var bytes = new TextEncoder().encode(text);
            var digest = await window.crypto.subtle.digest('SHA-256', bytes);
            var arr = Array.from(new Uint8Array(digest));
            return arr.map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
        } catch (e) {
            return '';
        }
    }

    async function computeSha256HexForBytes(bytesInput) {
        try {
            if (!window.crypto || !window.crypto.subtle) return '';
            var bytes = bytesInput;
            if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
            if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(bytes)) {
                bytes = new Uint8Array(bytes.buffer, bytes.byteOffset || 0, bytes.byteLength || 0);
            }
            if (!(bytes instanceof Uint8Array)) return '';
            var digest = await window.crypto.subtle.digest('SHA-256', bytes);
            var arr = Array.from(new Uint8Array(digest));
            return arr.map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
        } catch (e) {
            return '';
        }
    }

    function buildRoomHashMaterial(roomInput) {
        var room = normalizeRoomPayload(roomInput || {});
        var material = clone(room);
        delete material.updatedAt;
        delete material.createdAt;
        if (!material.integrity || typeof material.integrity !== 'object') {
            material.integrity = {};
        }
        // Avoid recursive/self-referential hash material.
        material.integrity.roomSha256 = '';
        delete material.integrity.snapshotSha256;
        material.integrity.verification = '';
        material.integrity.verifiedAt = '';
        return JSON.stringify(material);
    }

    function buildRoomSnapshotSignatureMaterial(roomInput) {
        var room = normalizeRoomPayload(roomInput || {});
        var material = clone(room);
        delete material.updatedAt;
        delete material.createdAt;
        delete material.sourceManifestUrl;
        material.integrity = {};
        return stableJsonStringify(material);
    }

    async function computeRoomSnapshotSha256(roomInput) {
        return computeSha256Hex(buildRoomSnapshotSignatureMaterial(roomInput));
    }

    async function verifyRoomIntegrity(roomInput, options) {
        var room = normalizeRoomPayload(roomInput || {});
        var opts = options || {};
        var strict = !!opts.strict;
        var integrity = normalizeRoomIntegrity(room.integrity || {});
        var result = {
            checked: false,
            ok: true,
            manifestHashMatch: null,
            roomHashMatch: null,
            warning: '',
            error: ''
        };

        var localRoomHash = await computeSha256Hex(buildRoomHashMaterial(room));
        if (integrity.roomSha256) {
            result.checked = true;
            result.roomHashMatch = (localRoomHash === integrity.roomSha256);
            if (!result.roomHashMatch) {
                result.ok = false;
                result.error = 'Room payload hash mismatch.';
            }
        }

        var manifestUrl = String(room.sourceManifestUrl || integrity.manifestUrl || '').trim();
        if (integrity.manifestSha256 && manifestUrl) {
            result.checked = true;
            try {
                var response = await fetch(manifestUrl, { mode: 'cors', cache: 'no-cache' });
                if (!response.ok) throw new Error('HTTP ' + response.status);
                var text = await response.text();
                var remoteHash = await computeSha256Hex(text);
                result.manifestHashMatch = (remoteHash && remoteHash === integrity.manifestSha256);
                if (!result.manifestHashMatch) {
                    result.ok = false;
                    result.error = 'Room manifest hash mismatch.';
                }
            } catch (e) {
                result.ok = false;
                result.error = 'Integrity check fetch failed: ' + (e && e.message ? e.message : 'unknown error');
            }
        }

        if (!result.ok && !strict) {
            result.warning = result.error;
            result.error = '';
        }
        return result;
    }

    function normalizeRoomSessionEpoch(value) {
        var epoch = Number(value);
        return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : 0;
    }

    function assertRoomSessionEpoch(options) {
        var opts = options || {};
        var epoch = normalizeRoomSessionEpoch(opts.sessionEpoch);
        if (epoch && window.VellumSessionContext && typeof window.VellumSessionContext.assertCurrent === 'function') {
            window.VellumSessionContext.assertCurrent(epoch);
        }
        if (opts.operationContext && typeof opts.operationContext.throwIfCancelled === 'function') {
            opts.operationContext.throwIfCancelled();
        }
        return epoch;
    }

    function publishAppliedRoom(roomInput, options) {
        var opts = options || {};
        var room = roomInput && typeof roomInput === 'object'
            ? roomInput
            : (_roomsById.get(sanitizeRoomId(roomInput || '')) || null);
        if (!room) throw new Error('Room not found.');
        var epoch = assertRoomSessionEpoch(opts);
        consumeRoomManifestStartupUrl(room.id);
        setActiveRoomId(room.id);
        try {
            if (window.VellumSessionContext && typeof window.VellumSessionContext.adoptCommittedContext === 'function') {
                window.VellumSessionContext.adoptCommittedContext({ roomId: room.id });
            }
        } catch (e) {}
        dispatchRoomEvent('roomApplied', {
            roomId: room.id,
            room: clone(room),
            options: clone(opts),
            source: String(opts.source || 'room-apply'),
            sessionEpoch: epoch
        });
        return clone(room);
    }

    async function applyRoomInPlace(roomInput, options) {
        var opts = options || {};
        var sessionEpoch = assertRoomSessionEpoch(opts);
        var room = roomInput;
        if (!room || typeof room !== 'object') throw new Error('Room payload is required.');
        room = normalizeRoomPayload(room);
        if (!room.id) throw new Error('Room id is required.');

        if (opts.deferPublish !== true) {
            dispatchRoomEvent('roomWillApply', {
                roomId: room.id,
                room: clone(room),
                options: clone(opts),
                sessionEpoch: sessionEpoch
            });
        }
        var lockConfig = getRoomLockConfig(room);
        var integrityResult = await verifyRoomIntegrity(room, {
            strict: !!(opts.strictIntegrity || lockConfig.strictIntegrity)
        });
        assertRoomSessionEpoch(opts);
        if (integrityResult.error) {
            dispatchRoomEvent('roomApplyFailed', {
                roomId: room.id,
                error: integrityResult.error,
                integrity: integrityResult
            });
            throw new Error(integrityResult.error);
        }
        if (integrityResult.warning && window.showExperienceNotification) {
            window.showExperienceNotification('Room integrity warning: ' + integrityResult.warning, '#ff9800', 'black', 4200);
        }
        var nowMs = Date.now();
        var shouldRunAppRepair = !!opts.forceAppRepair;
        if (!shouldRunAppRepair) {
            shouldRunAppRepair = (_lastRoomAppRepairAt <= 0) || ((nowMs - _lastRoomAppRepairAt) >= ROOM_APP_REPAIR_MIN_INTERVAL_MS);
        }
        if (shouldRunAppRepair) {
            await healBrokenInstalledApps({
                silent: !!opts.silentRepair
            });
            _lastRoomAppRepairAt = Date.now();
            assertRoomSessionEpoch(opts);
        }
        await ensureRequiredAppsWithRetry(room, opts);
        assertRoomSessionEpoch(opts);

        if (getActiveRoomId() !== room.id && typeof window.saveAllDesktopState === 'function') {
            window.saveAllDesktopState();
        }
        setActiveRoomId(room.id);
        _activeRoom = room;
        _activeIconPack = normalizeIconPack(room.iconPack);
        _roomAutoSaveLastSignature = buildRoomAutoSaveSignature(_activeRoom);
        updateStartMenuRoomLabel(_activeRoom);

        setStoredItem('coc_selected_system', room.compatSystemId);
        markRoomAppearanceCustomized(room, 'room-apply:' + room.id);
        await withRoomBrandingPersistenceSuppressed(async function () {
            applyBranding(room);
            applyThemeFromRoom(room);
            if (typeof window.applyThemeChromeStyle === 'function') {
                var roomThemeShared = room.theme && room.theme.shared && typeof room.theme.shared === 'object'
                    ? room.theme.shared
                    : {};
                window.applyThemeChromeStyle(roomThemeShared.chromeStyle || '');
            }
            applyIconPackFromRoom(room);
            applySoundPackFromRoom(room);
            await applyRoomRuntimeState(room);
        });
        assertRoomSessionEpoch(opts);

        if (typeof window.updateStaticMenuIcons === 'function') {
            try { window.updateStaticMenuIcons(); } catch (e) {}
        }
        if (typeof window.reloadDesktopIconsForSystem === 'function') {
            try { window.reloadDesktopIconsForSystem(); } catch (e) {}
        }
        if (typeof window.rebuildInstalledAppsSubmenu === 'function') {
            try { window.rebuildInstalledAppsSubmenu(); } catch (e) {}
        }

        if (opts.deferPublish !== true) {
            publishAppliedRoom(room, Object.assign({}, opts, {
                sessionEpoch: sessionEpoch,
                source: opts.source || 'room-apply'
            }));
        }
        return clone(room);
    }

    async function apply(roomId, options) {
        var opts = options || {};
        assertRoomSessionEpoch(opts);
        await ensureLoaded();
        assertRoomSessionEpoch(opts);

        var id = sanitizeRoomId(roomId || '');
        if (!id || !_roomsById.has(id)) {
            dispatchRoomEvent('roomApplyFailed', {
                roomId: id,
                error: 'Room not found'
            });
            throw new Error('Room "' + roomId + '" not found.');
        }

        var currentRoom = _roomsById.get(getActiveRoomId()) || null;
        if (currentRoom && currentRoom.id !== id && !isActionAllowed('room-switch', { fromRoomId: currentRoom.id, toRoomId: id }, currentRoom)) {
            dispatchRoomEvent('roomApplyFailed', {
                roomId: id,
                error: 'Current room blocks room switching'
            });
            throw new Error('Current room policy blocks room switching.');
        }
        var shouldReload = opts.fullReload !== false;
        var hasPendingAutoSave = !!_roomAutoSaveTimer || !!_roomAutoSaveQueued;
        var shouldPersistCurrentBeforeSwitch = (opts.persistCurrentBeforeSwitch === true) ||
            (!shouldReload && opts.persistCurrentBeforeSwitch !== false) ||
            (shouldReload && opts.persistCurrentBeforeSwitch !== false && hasPendingAutoSave);
        if (currentRoom && currentRoom.id !== id && shouldPersistCurrentBeforeSwitch) {
            if (_roomAutoSaveTimer) {
                clearTimeout(_roomAutoSaveTimer);
                _roomAutoSaveTimer = null;
            }
            _roomAutoSaveQueued = false;
            try {
                await saveActiveRoomFromCurrent('before-room-switch:' + id, {
                    silent: true,
                    force: true,
                    captureTheme: hasPendingAutoSave,
                    captureSound: hasPendingAutoSave
                });
                assertRoomSessionEpoch(opts);
            } catch (persistError) {
                if (persistError && (persistError.code === 'STALE_SESSION_EPOCH' || persistError.code === 'OPERATION_CANCELLED')) {
                    throw persistError;
                }
                if (window.showExperienceNotification) {
                    window.showExperienceNotification(
                        'Warning: failed to persist current room before switch.',
                        '#ff9800',
                        'black',
                        3200
                    );
                }
            }
        }

        var room = _roomsById.get(id);
        var progressEnabled = shouldReload && opts.showProgress !== false;
        if (progressEnabled) {
            showRoomSwitchProgress(room, {
                title: 'Switching to "' + String(room.name || room.id || 'room') + '"',
                message: 'Applying room settings. This can take up to 10 seconds.'
            });
            if (window.showExperienceNotification) {
                window.showExperienceNotification('Switching room... applying settings.', '#2980b9', 'white', 2800);
            }
        }

        if (shouldReload) {
            assertRoomSessionEpoch(opts);
            try {
                await roomRequiredFlushInstalledRegistry();
            } catch (registrySaveError) {
                if (progressEnabled) hideRoomSwitchProgress();
                throw registrySaveError;
            }
            assertRoomSessionEpoch(opts);
            // Fast path: avoid expensive in-session apply work, let startup apply room after reload.
            if (progressEnabled) {
                showRoomSwitchProgress(room, {
                    title: 'Reloading desktop',
                    message: 'Room settings applied. Reloading now...'
                });
            }
            removeStoredItem(PENDING_REQUESTED_ROOM_KEY);
            setStoredItem(ROOMS_PENDING_APPLY_KEY, id);
            try {
                if (typeof window.saveAllDesktopState === 'function') {
                    window.saveAllDesktopState();
                }
            } catch (reloadSaveError) {
                console.warn('[Rooms] Failed to save desktop state before reload:', reloadSaveError);
            }
            window.__fastRoomReload = {
                reason: 'room-switch',
                roomId: id,
                ts: Date.now()
            };
            consumeRoomManifestStartupUrl(id);
            setActiveRoomId(id);
            setStoredItem('coc_selected_system', room.compatSystemId);
            await flushSharedRoomSelectionNow('room-reload-target:' + id, { awaitQueued: true });
            var desktopStorage = getStorage();
            if (desktopStorage && typeof desktopStorage.flush === 'function') {
                await desktopStorage.flush();
            }
            // An intentional room reload is not another failed startup.
            try {
                if (window.VELLUM_BUILD && window.VELLUM_BUILD.id) {
                    window.sessionStorage.setItem('vellum_update_reload_v1', JSON.stringify({
                        buildId: window.VELLUM_BUILD.id, at: Date.now(), reason: 'room-switch'
                    }));
                }
            } catch (eReloadMarker) {}
            window.setTimeout(function () {
                if (window.__vellumReloadControl && typeof window.__vellumReloadControl.requestReload === 'function') {
                    window.__vellumReloadControl.requestReload('room-switch:' + id, {
                        userInitiated: true,
                        force: true,
                        minIntervalMs: 1000
                    });
                } else {
                    window.location.reload();
                }
            }, 0);
            return { reloading: true, roomId: id };
        }

        try {
            await applyRoomInPlace(room, opts);
        } catch (applyError) {
            if (progressEnabled) hideRoomSwitchProgress();
            throw applyError;
        }

        if (progressEnabled) hideRoomSwitchProgress();
        removeStoredItem(PENDING_REQUESTED_ROOM_KEY);
        return { reloading: false, roomId: id };
    }

    async function saveRoom(roomInput, options) {
        var opts = options || {};
        if (isStorageReadOnlyMode()) {
            throw new Error('Read-only storage mode blocks room saves.');
        }
        if (requiresRemoteForRoomWrite()) {
            throw new Error('REMOTE_REQUIRED_LOW_STORAGE');
        }
        await ensureLoaded();

        var normalized = normalizeRoomPayload(roomInput || {});
        if (!normalized.id) throw new Error('Room id is required.');

        var existing = _roomsById.get(normalized.id);
        if (existing) {
            normalized.createdAt = existing.createdAt || normalized.createdAt;
        }
        normalized.updatedAt = nowIso();
        normalized.integrity = normalizeRoomIntegrity(normalized.integrity || {});
        var computedRoomSha = await computeSha256Hex(buildRoomHashMaterial(normalized));
        if (computedRoomSha) {
            normalized.integrity.roomSha256 = computedRoomSha;
            normalized.integrity.algorithm = normalized.integrity.algorithm || 'SHA-256';
            if (!normalized.integrity.verifiedAt) normalized.integrity.verifiedAt = nowIso();
            if (!normalized.integrity.verification) normalized.integrity.verification = 'local';
        }

        var roomPersisted = false;
        var registryPersisted = false;
        _pendingRoomSaves.add(normalized);
        try {
            _roomsById.set(normalized.id, normalized);
            clearRoomDeleteTombstone(normalized.id);
            writeLastBrandingDebugSnapshot('saveRoom', normalized, {
                savedBranding: buildDebugSafeClone(normalized.branding)
            });
            roomPersisted = await persistRoom(normalized);
            registryPersisted = await persistRegistry();
        } finally {
            _pendingRoomSaves.delete(normalized);
        }
        trace('saveRoom:persist-result', {
            roomId: normalized.id,
            roomPersisted: !!roomPersisted,
            registryPersisted: !!registryPersisted,
            hasVirtualFS: hasVirtualFS(),
            remoteAvailable: isRemoteRoomsAvailable(),
            remoteFirst: isRoomsRemoteFirstMode(),
            apps: summarizeRoomApps(normalized.apps || {})
        });
        if (!roomPersisted) {
            throw new Error('Room file save failed.');
        }
        if (!registryPersisted) {
            markRoomsLocalDirty('saveRoom-registry-pending:' + normalized.id);
        }
        var persistedRoom = await readJsonFromVfs(getRoomFilePath(normalized.id));
        if (!persistedRoom) {
            persistedRoom = readFallbackRoom(normalized.id);
        }
        if (persistedRoom) {
            persistedRoom = applyFallbackRoomAppsIfNewer(persistedRoom, normalized.id);
            persistedRoom = applyFallbackRoomStartupIfNewer(persistedRoom, normalized.id);
        }
        var persistedAppsFallback = readFallbackRoomApps(normalized.id);
        var persistedStartupFallback = readFallbackRoomStartup(normalized.id);
        var appsPersisted = !!(
            (persistedRoom && areRoomAppsEqual(persistedRoom.apps || {}, normalized.apps || {})) ||
            (persistedAppsFallback && areRoomAppsEqual(persistedAppsFallback.apps || {}, normalized.apps || {}))
        );
        if (!appsPersisted) {
            markRoomsLocalDirty('saveRoom-apps-verification-failed:' + normalized.id);
            trace('saveRoom:apps-verification-failed', {
                roomId: normalized.id,
                expected: summarizeRoomApps(normalized.apps || {}),
                actual: summarizeRoomApps(persistedRoom && persistedRoom.apps || {}),
                fallbackApps: summarizeRoomApps(persistedAppsFallback && persistedAppsFallback.apps || {})
            });
            throw new Error('Room apps save verification failed.');
        }
        var startupPersisted = !!(
            (persistedRoom &&
                areStartupListsEqual(persistedRoom.startupList || [], normalized.startupList || []) &&
                areStartupPoliciesEqual(persistedRoom.startupPolicy || null, normalized.startupPolicy || null)) ||
            (persistedStartupFallback &&
                areStartupListsEqual(persistedStartupFallback.startupList || [], normalized.startupList || []) &&
                areStartupPoliciesEqual(persistedStartupFallback.startupPolicy || null, normalized.startupPolicy || null))
        );
        if (!startupPersisted) {
            markRoomsLocalDirty('saveRoom-startup-verification-failed:' + normalized.id);
            trace('saveRoom:startup-verification-failed', {
                roomId: normalized.id,
                expectedCount: normalizeStartupList(normalized.startupList || []).length,
                actualCount: normalizeStartupList(persistedRoom && persistedRoom.startupList || []).length,
                fallbackCount: normalizeStartupList(persistedStartupFallback && persistedStartupFallback.startupList || []).length
            });
            throw new Error('Room startup save verification failed.');
        }
        trace('saveRoom:apps-saved', {
            roomId: normalized.id,
            apps: summarizeRoomApps(normalized.apps || {}),
            startupCount: normalizeStartupList(normalized.startupList || []).length,
            startupPolicy: normalizeStartupPolicy(normalized.startupPolicy || null)
        });
        markRoomsLocalDirty('saveRoom:' + normalized.id);
        if (opts.deferRemoteSync) {
            queueRoomsMirrorPush('saveRoom:' + normalized.id, 4000);
        } else {
            await pushRoomsMirrorNow();
        }

        if (opts.makeActive) {
            setActiveRoomId(normalized.id);
            _activeRoom = normalized;
            _activeIconPack = normalizeIconPack(normalized.iconPack);
            _roomAutoSaveLastSignature = buildRoomAutoSaveSignature(_activeRoom);
            updateStartMenuRoomLabel(_activeRoom);
        }

        return clone(normalized);
    }

    async function removeRoom(roomId) {
        if (isStorageReadOnlyMode()) {
            throw new Error('Read-only storage mode blocks room deletes.');
        }
        if (requiresRemoteForRoomWrite()) {
            throw new Error('REMOTE_REQUIRED_LOW_STORAGE');
        }
        await ensureLoaded();
        var id = sanitizeRoomId(roomId || '');
        if (!id || !_roomsById.has(id)) return false;
        if (id === ROOM_DEFAULT_ID && _roomsById.size <= 1) {
            throw new Error('Cannot delete the only room.');
        }

        _roomsById.delete(id);
        markRoomDeleteTombstone(id);
        if (hasVirtualFS()) {
            var roomPath = getRoomFilePath(id);
            try {
                if (typeof window.virtualFS.deleteFile === 'function') {
                    await window.virtualFS.deleteFile(roomPath);
                } else if (typeof window.virtualFS.deletePermanently === 'function') {
                    await window.virtualFS.deletePermanently(roomPath);
                }
            } catch (e) {
                if (typeof window.virtualFS.deletePermanently === 'function') {
                    try { await window.virtualFS.deletePermanently(roomPath); } catch (ePermanent) {}
                }
            }
        }
        await persistRegistry();
        markRoomsLocalDirty('removeRoom:' + id);
        await pushRoomsMirrorNow();

        if (getActiveRoomId() === id) {
            var fallbackId = _roomsById.has(ROOM_DEFAULT_ID) ? ROOM_DEFAULT_ID : Array.from(_roomsById.keys())[0];
            setActiveRoomId(fallbackId || ROOM_DEFAULT_ID);
            _activeRoom = _roomsById.get(getActiveRoomId()) || null;
            _activeIconPack = _activeRoom ? normalizeIconPack(_activeRoom.iconPack) : null;
        }

        if (getDefaultRoomId() === id) {
            var nextDefault = getActiveRoomId();
            if (nextDefault && _roomsById.has(nextDefault)) {
                setDefaultRoomId(nextDefault);
            } else {
                setDefaultRoomId('');
            }
        }
        return true;
    }

    function captureThemeForRoom(roomName) {
        if (typeof window.buildThemeExportPayloadForRoom !== 'function') return null;
        try {
            var payload = window.buildThemeExportPayloadForRoom(roomName || 'Room Theme');
            if (!payload || typeof payload !== 'object') return null;
            if (payload.settings) return payload.settings;
            return payload;
        } catch (e) {
            return null;
        }
    }

    function captureSoundPackForRoom() {
        if (!(window.systemSounds && typeof window.systemSounds.exportRoomSoundPack === 'function')) return null;
        try {
            return window.systemSounds.exportRoomSoundPack();
        } catch (e) {
            return null;
        }
    }

    function readCurrentThemeBrandingForRoom(systemIdInput, nameInput) {
        var systemId = String(systemIdInput || getStoredItem('coc_selected_system') || 'coc-4e').trim() || 'coc-4e';
        var domBranding = normalizeBranding(getCurrentBrandingDomSnapshot(nameInput));
        var themeBranding = null;
        if (typeof window.exportCurrentThemeBrandingForRoom === 'function') {
            try {
                themeBranding = normalizeBranding(window.exportCurrentThemeBrandingForRoom(systemId));
            } catch (eExport) {
                themeBranding = null;
            }
        }
        if (!hasBrandingValues(themeBranding) && typeof window.readThemeBrandingSettings === 'function') {
            try {
                themeBranding = normalizeBranding(window.readThemeBrandingSettings(systemId, domBranding));
            } catch (eRead) {
                themeBranding = null;
            }
        }
        if (!hasBrandingValues(themeBranding)) return domBranding;
        return mergeSparseBrandingWithExisting(themeBranding, domBranding, false).branding;
    }

    function captureBrandingForRoom(nameInput) {
        var captured = readCurrentThemeBrandingForRoom(getStoredItem('coc_selected_system') || 'coc-4e', nameInput);
        writeLastBrandingDebugSnapshot('captureBrandingForRoom', null, {
            requestedName: String(nameInput || ''),
            captured: buildDebugSafeClone(captured)
        });
        return captured;
    }

    function captureIconPackForRoom() {
        if (_activeIconPack && _activeIconPack.scope === 'room') return clone(_activeIconPack);
        if (typeof window.exportCurrentThemeIconPackForRoom === 'function') {
            try {
                var exportedIconPack = normalizeIconPack(window.exportCurrentThemeIconPackForRoom());
                if (exportedIconPack) return exportedIconPack;
            } catch (e) {
                // ignore and fall back below
            }
        }
        return _activeRoom && _activeRoom.iconPack ? clone(_activeRoom.iconPack) : null;
    }

    async function saveCurrentAsRoom(payloadInput) {
        await ensureLoaded();
        var payload = (payloadInput && typeof payloadInput === 'object') ? clone(payloadInput) : {};

        var roomName = String(payload.name || '').trim() || 'Room ' + new Date().toISOString().slice(0, 16).replace('T', ' ');
        var explicitId = sanitizeRoomId(payload.id || '');
        var roomId = explicitId || ensureUniqueRoomId(roomName);

        var room = normalizeRoomPayload({
            id: roomId,
            name: roomName,
            version: payload.version || '1.0',
            compatSystemId: payload.compatSystemId || getStoredItem('coc_selected_system') || 'coc-4e',
            branding: payload.branding || captureBrandingForRoom(roomName),
            theme: payload.theme || captureThemeForRoom(roomName),
            iconPack: Object.prototype.hasOwnProperty.call(payload, 'iconPack') ? payload.iconPack : captureIconPackForRoom(),
            soundPack: payload.soundPack || captureSoundPackForRoom(),
            lock: payload.lock || (_activeRoom && _activeRoom.lock ? clone(_activeRoom.lock) : null),
            permissions: payload.permissions || (_activeRoom && _activeRoom.permissions ? clone(_activeRoom.permissions) : null),
            startupPolicy: payload.startupPolicy || readCurrentStartupPolicy(_activeRoom && _activeRoom.startupPolicy ? clone(_activeRoom.startupPolicy) : null),
            integrity: payload.integrity || null,
            apps: payload.apps || {
                enabledManifestUrls: collectInstalledManifestUrls(),
                requiredManifestUrls: []
            },
            desktopLayout: payload.desktopLayout || { icons: readCurrentDesktopLayout() },
            startupList: payload.startupList || readCurrentStartupList()
        });

        return saveRoom(room, { makeActive: !!payload.makeActive });
    }

    function buildRoomAutoSaveSignature(roomInput) {
        var room = (roomInput && typeof roomInput === 'object') ? roomInput : null;
        if (!room) return '';
        try {
            return JSON.stringify({
                compatSystemId: room.compatSystemId || '',
                branding: room.branding || null,
                theme: room.theme || null,
                iconPack: room.iconPack || null,
                soundPack: room.soundPack || null,
                desktopLayout: room.desktopLayout || null,
                startupList: Array.isArray(room.startupList) ? room.startupList : [],
                startupPolicy: room.startupPolicy || null
            });
        } catch (e) {
            return '';
        }
    }

    function buildActiveRoomPayloadFromCurrent(activeRoomInput, options) {
        var activeRoom = (activeRoomInput && typeof activeRoomInput === 'object') ? activeRoomInput : null;
        if (!activeRoom) return null;
        var opts = (options && typeof options === 'object') ? options : {};
        var shouldCaptureTheme = opts.captureTheme !== false;
        var shouldCaptureSound = opts.captureSound !== false;

        var payload = clone(activeRoom);
        payload.compatSystemId = getStoredItem('coc_selected_system') || payload.compatSystemId || 'coc-4e';
        payload.branding = captureBrandingForRoom(payload.name || activeRoom.name || 'Room');
        payload.iconPack = captureIconPackForRoom();
        if (shouldCaptureTheme) {
            var capturedTheme = captureThemeForRoom(payload.name || activeRoom.name || 'Room');
            if (capturedTheme) payload.theme = capturedTheme;
        }
        if (shouldCaptureSound) {
            var capturedSound = captureSoundPackForRoom();
            if (capturedSound) payload.soundPack = capturedSound;
        }
        payload.desktopLayout = { icons: readCurrentDesktopLayout() };
        payload.startupList = readCurrentStartupList();
        payload.startupPolicy = readCurrentStartupPolicy(payload.startupPolicy || null);
        return normalizeRoomPayload(payload);
    }

    async function captureCurrentRoomSnapshot(options) {
        await ensureLoaded();
        var opts = (options && typeof options === 'object') ? options : {};
        var activeId = getActiveRoomId();
        var activeRoom = _roomsById.get(activeId) || _activeRoom || buildDefaultRoom();
        var snapshot = buildActiveRoomPayloadFromCurrent(activeRoom, {
            captureTheme: opts.captureTheme !== false,
            captureSound: opts.captureSound !== false
        });
        if (!snapshot || !snapshot.id) {
            snapshot = normalizeRoomPayload(activeRoom || buildDefaultRoom());
        }

        var installedManifestUrls = collectInstalledManifestUrls();
        var existingApps = normalizeExplicitRoomApps(snapshot.apps || {});
        var required = normalizeStringArray((existingApps.requiredManifestUrls || []).filter(function (url) {
            return installedManifestUrls.indexOf(url) !== -1;
        }));
        snapshot.apps = augmentRoomAppsWithDependencies({
            enabledManifestUrls: installedManifestUrls,
            requiredManifestUrls: required
        }, snapshot.startupList, snapshot.desktopLayout);
        snapshot.startupPolicy = readCurrentStartupPolicy(snapshot.startupPolicy || null);
        snapshot.updatedAt = nowIso();
        return normalizeRoomPayload(snapshot);
    }

    async function saveActiveRoomFromCurrent(reasonInput, options) {
        await ensureLoaded();
        var opts = (options && typeof options === 'object') ? options : {};
        var activeId = getActiveRoomId();
        var activeRoom = _roomsById.get(activeId) || null;
        if (!activeRoom) return null;

        var nextPayload = buildActiveRoomPayloadFromCurrent(activeRoom, {
            captureTheme: opts.captureTheme !== false,
            captureSound: opts.captureSound !== false
        });
        if (!nextPayload) return null;
        var nextSignature = buildRoomAutoSaveSignature(nextPayload);
        var currentSignature = buildRoomAutoSaveSignature(activeRoom);

        if (!opts.force && nextSignature && currentSignature && nextSignature === currentSignature) {
            _roomAutoSaveLastSignature = currentSignature;
            return clone(activeRoom);
        }
        if (!opts.force && nextSignature && _roomAutoSaveLastSignature && nextSignature === _roomAutoSaveLastSignature) {
            return clone(activeRoom);
        }

        var saved = await saveRoom(nextPayload);
        if (getActiveRoomId() === saved.id) {
            _activeRoom = _roomsById.get(saved.id) || normalizeRoomPayload(saved);
            _activeIconPack = normalizeIconPack(_activeRoom.iconPack);
            _roomAutoSaveLastSignature = buildRoomAutoSaveSignature(_activeRoom);
        }

        if (!opts.silent && window.showExperienceNotification) {
            window.showExperienceNotification('Room settings saved.', '#4CAF50', 'white', 1600);
        }
        return clone(saved);
    }

    function syncRoomManagerAppearanceDraftFromSavedRoom(roomInput) {
        var room = (roomInput && typeof roomInput === 'object') ? roomInput : null;
        if (!room || !room.id) return;
        var selectedId = String(_roomManagerState.selectedId || _roomManagerState.selectedRoomId || '').trim();
        if (!selectedId || selectedId !== String(room.id || '').trim()) return;

        var draft = clone(_roomManagerState.draftRoom || room);
        if (!draft || typeof draft !== 'object') draft = {};
        draft.branding = normalizeBranding(room.branding || {});
        draft.iconPack = normalizeIconPack(room.iconPack);
        draft.updatedAt = room.updatedAt || draft.updatedAt;
        _roomManagerState.draftRoom = draft;

        try {
            setFieldValue('roomManagerIconBasePath', draft.iconPack && draft.iconPack.basePath ? draft.iconPack.basePath : '');
            renderRoomManagerIconMappings(draft.iconPack);
            renderRoomManagerBrandingSummary(draft);
            renderRoomManagerAppearanceSummary(draft);
            renderRoomManagerWallpaperDebug(draft);
            updateRoomManagerDraftChrome();
        } catch (e) {
            // ignore UI sync failures; saved room state remains authoritative
        }
    }

    async function saveActiveRoomIconSetFromData(iconSetInput, options) {
        await ensureLoaded();
        var opts = (options && typeof options === 'object') ? options : {};
        var activeId = getActiveRoomId();
        var selectedId = String(_roomManagerState.selectedId || '').trim();
        var targetId = activeId;
        if (opts.roomId && _roomsById.has(String(opts.roomId))) {
            targetId = String(opts.roomId);
        } else if (opts.preferSelected !== false && selectedId && _roomsById.has(selectedId) && (isRoomManagerPanelOpen() || _roomManagerState.draftRoom)) {
            targetId = selectedId;
        }
        var targetRoom = _roomsById.get(targetId) || null;
        if (!targetRoom) return null;

        var input = (iconSetInput && typeof iconSetInput === 'object') ? iconSetInput : {};
        var payload = clone(targetRoom);

        if (Object.prototype.hasOwnProperty.call(input, 'branding')) {
            var existingBranding = normalizeBranding(payload.branding || {});
            var nextBranding = normalizeBranding(input.branding || {});
            payload.branding = normalizeBranding(Object.assign({}, existingBranding, nextBranding));
        }
        if (Object.prototype.hasOwnProperty.call(input, 'iconPack')) {
            payload.iconPack = normalizeIconPack(input.iconPack);
        }

        writeLastBrandingDebugSnapshot('saveActiveRoomIconSetFromData', payload, {
            inputBranding: buildDebugSafeClone(input.branding || null),
            inputIconPack: buildDebugSafeClone(input.iconPack || null),
            mergedBranding: buildDebugSafeClone(payload.branding),
            mergedIconPack: buildDebugSafeClone(payload.iconPack)
        });

        var saved = await saveRoom(payload, { makeActive: opts.makeActive === true });
        var savedRoom = _roomsById.get(saved.id) || normalizeRoomPayload(saved);
        if (saved.id === getActiveRoomId()) {
            _activeRoom = savedRoom;
            _activeIconPack = normalizeIconPack(_activeRoom.iconPack);
            _roomAutoSaveLastSignature = buildRoomAutoSaveSignature(_activeRoom);
        }
        syncRoomManagerAppearanceDraftFromSavedRoom(savedRoom);
        try {
            if (saved.id === getActiveRoomId()) {
                if (typeof window.updateStaticMenuIcons === 'function') {
                    window.updateStaticMenuIcons();
                }
                if (typeof window.reloadDesktopIconsForSystem === 'function') {
                    window.reloadDesktopIconsForSystem();
                }
                if (typeof window.rebuildInstalledAppsSubmenu === 'function') {
                    window.rebuildInstalledAppsSubmenu();
                }
            }
        } catch (eRefreshIcons) {
            // ignore icon refresh failures after room icon save
        }

        if (!opts.silent && window.showExperienceNotification) {
            window.showExperienceNotification('Room icon settings saved.', '#4CAF50', 'white', 1600);
        }
        return clone(saved);
    }

    async function saveActiveRoomBrandingFromData(brandingInput, options) {
        await ensureLoaded();
        var opts = (options && typeof options === 'object') ? options : {};
        var activeId = getActiveRoomId();
        var selectedId = String(_roomManagerState.selectedId || '').trim();
        var targetId = activeId;
        if (opts.roomId && _roomsById.has(String(opts.roomId))) {
            targetId = String(opts.roomId);
        } else if (opts.preferSelected !== false && selectedId && _roomsById.has(selectedId) && (isRoomManagerPanelOpen() || _roomManagerState.draftRoom)) {
            targetId = selectedId;
        }
        var targetRoom = _roomsById.get(targetId) || null;
        if (!targetRoom) return null;

        var payload = clone(targetRoom);
        var existingBranding = normalizeBranding(payload.branding || {});
        var nextBranding = normalizeBranding(brandingInput || {});
        payload.branding = normalizeBranding(Object.assign({}, existingBranding, nextBranding));

        writeLastBrandingDebugSnapshot('saveActiveRoomBrandingFromData', payload, {
            inputBranding: buildDebugSafeClone(nextBranding),
            mergedBranding: buildDebugSafeClone(payload.branding)
        });

        var saved = await saveRoom(payload, { makeActive: opts.makeActive === true });
        var savedRoom = _roomsById.get(saved.id) || normalizeRoomPayload(saved);
        if (saved.id === getActiveRoomId()) {
            _activeRoom = savedRoom;
            _activeIconPack = normalizeIconPack(_activeRoom.iconPack);
            _roomAutoSaveLastSignature = buildRoomAutoSaveSignature(_activeRoom);
        }
        syncRoomManagerAppearanceDraftFromSavedRoom(savedRoom);

        if (!opts.silent && window.showExperienceNotification) {
            window.showExperienceNotification('Room branding saved.', '#4CAF50', 'white', 1600);
        }
        return clone(saved);
    }

    function scheduleActiveRoomAutoSave(reasonInput) {
        if (_roomAutoSaveInFlight) {
            _roomAutoSaveQueued = true;
            return;
        }
        if (_roomAutoSaveTimer) {
            clearTimeout(_roomAutoSaveTimer);
        }
        var reason = String(reasonInput || 'ui-change').trim() || 'ui-change';
        _roomAutoSaveTimer = setTimeout(function () {
            _roomAutoSaveTimer = null;
            _roomAutoSaveInFlight = true;
            saveActiveRoomFromCurrent(reason, { silent: true }).catch(function () {
                // ignore autosave errors; user can still save/export manually
            }).finally(function () {
                _roomAutoSaveInFlight = false;
                if (_roomAutoSaveQueued) {
                    _roomAutoSaveQueued = false;
                    scheduleActiveRoomAutoSave('queued');
                }
            });
        }, ROOM_AUTOSAVE_DEBOUNCE_MS);
    }

    function isInsideRoomAutoSavePanel(node) {
        var current = node && node.nodeType === 1 ? node : null;
        while (current && current !== document.documentElement) {
            if (current.id && ROOM_AUTOSAVE_PANEL_IDS[current.id]) return true;
            current = current.parentElement;
        }
        return false;
    }

    function bindRoomAutoSaveListeners() {
        if (_roomAutoSaveBound) return;
        _roomAutoSaveBound = true;

        document.addEventListener('change', function (event) {
            var target = event && event.target ? event.target : null;
            if (!target || !isInsideRoomAutoSavePanel(target)) return;
            var targetId = String(target.id || target.name || 'field').trim() || 'field';
            scheduleActiveRoomAutoSave('change:' + targetId);
        }, true);

        document.addEventListener('input', function (event) {
            var target = event && event.target ? event.target : null;
            if (!target || !isInsideRoomAutoSavePanel(target)) return;
            var tagName = String(target.tagName || '').toLowerCase();
            var inputType = String(target.type || '').toLowerCase();
            var shouldTrack = (
                tagName === 'textarea' ||
                tagName === 'select' ||
                (tagName === 'input' && ['text', 'number', 'range', 'color', 'search', 'url'].indexOf(inputType) !== -1)
            );
            if (!shouldTrack) return;
            var targetId = String(target.id || target.name || 'input').trim() || 'input';
            scheduleActiveRoomAutoSave('input:' + targetId);
        }, true);

        document.addEventListener('click', function (event) {
            var rawTarget = event && event.target ? event.target : null;
            if (!rawTarget || typeof rawTarget.closest !== 'function') return;
            var button = rawTarget.closest('button');
            if (!button || !button.id) return;
            if (!ROOM_AUTOSAVE_ACTION_BUTTON_IDS[button.id]) return;
            scheduleActiveRoomAutoSave('click:' + button.id);
        }, true);
    }

    function resolveRoomByPromptValue(inputValue) {
        var value = String(inputValue || '').trim();
        if (!value) return '';
        var id = sanitizeRoomId(value);
        if (id && _roomsById.has(id)) return id;

        var lower = value.toLowerCase();
        var matchedId = '';
        _roomsById.forEach(function (room) {
            if (matchedId) return;
            var roomName = String(room && room.name ? room.name : '').trim().toLowerCase();
            if (roomName && roomName === lower) {
                matchedId = String(room.id || '');
            }
        });
        return sanitizeRoomId(matchedId);
    }

    function getRoomQuickIconPath(room) {
        captureDefaultsIfNeeded();
        var branding = (room && room.branding && typeof room.branding === 'object') ? room.branding : {};
        return normalizeBrandingAssetPath(
            branding.favicon
            || branding.startIcon
            || _defaults.favicon
            || _defaults.startIcon
            || ''
        );
    }

    async function createRoomFromCurrentInteractive(options) {
        await ensureLoaded();
        var opts = (options && typeof options === 'object') ? options : {};
        var defaultName = String(opts.defaultName || '').trim();
        if (!defaultName) {
            defaultName = 'Room ' + new Date().toISOString().slice(0, 16).replace('T', ' ');
        }

        var roomName = defaultName;
        if (typeof window.showStartMenuPrompt === 'function') {
            roomName = await window.showStartMenuPrompt(
                'Enter room name:',
                {
                    title: 'New Room',
                    icon: 'programs',
                    placeholder: 'My Room',
                    defaultValue: defaultName,
                    confirmText: 'Create',
                    cancelText: 'Cancel'
                }
            );
            if (roomName === null || roomName === undefined) return null;
        } else {
            roomName = window.prompt('Enter room name:', defaultName);
            if (roomName === null) return null;
        }

        roomName = String(roomName || '').trim();
        if (!roomName) return null;

        var saved = await saveCurrentAsRoom({
            name: roomName,
            makeActive: true
        });
        await applyRoomRuntimeState(saved);
        _roomAutoSaveLastSignature = buildRoomAutoSaveSignature(saved);
        if (window.showExperienceNotification) {
            window.showExperienceNotification('Room "' + (saved.name || saved.id || roomName) + '" created.', '#4CAF50', 'white', 2600);
        }
        return clone(saved);
    }

    async function switchRoomInteractive(options) {
        return openRoomsQuickDialog(options || {});
    }

    function ensureRoomSwitchProgressStyles() {
        if (document.getElementById(ROOM_SWITCH_PROGRESS_STYLE_ID)) return;
        var style = document.createElement('style');
        style.id = ROOM_SWITCH_PROGRESS_STYLE_ID;
        style.textContent = ''
            + '.room-switch-progress-overlay{position:fixed;inset:0;background:rgba(0,0,0,0.36);display:flex;align-items:center;justify-content:center;z-index:130000;pointer-events:none;}'
            + '.room-switch-progress-card{min-width:340px;max-width:calc(100vw - 36px);padding:16px 18px;border-radius:10px;border:1px solid rgba(255,255,255,0.32);background:rgba(20,24,31,0.95);color:#ecf3ff;box-shadow:0 20px 54px rgba(0,0,0,0.44);font-size:14px;line-height:1.45;display:flex;gap:12px;align-items:center;}'
            + '.room-switch-progress-spinner{width:18px;height:18px;border-radius:50%;border:2px solid rgba(255,255,255,0.22);border-top-color:#7cc7ff;animation:room-switch-spin 0.85s linear infinite;flex:0 0 auto;}'
            + '.room-switch-progress-text strong{display:block;font-size:15px;margin-bottom:2px;color:#ffffff;}'
            + '@keyframes room-switch-spin{from{transform:rotate(0deg);}to{transform:rotate(360deg);}}';
        document.head.appendChild(style);
    }

    function showRoomSwitchProgress(room, details) {
        ensureRoomSwitchProgressStyles();
        var info = (details && typeof details === 'object') ? details : {};
        var roomName = room ? String(room.name || room.id || 'room') : 'room';
        var title = info.title ? String(info.title) : ('Switching to "' + roomName + '"');
        var message = info.message
            ? String(info.message)
            : 'Applying room settings. The desktop will reload when done.';
        var overlay = document.getElementById(ROOM_SWITCH_PROGRESS_OVERLAY_ID);
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = ROOM_SWITCH_PROGRESS_OVERLAY_ID;
            overlay.className = 'room-switch-progress-overlay';
            overlay.innerHTML = ''
                + '<div class="room-switch-progress-card" role="status" aria-live="polite">'
                + '  <div class="room-switch-progress-spinner"></div>'
                + '  <div class="room-switch-progress-text">'
                + '    <strong></strong>'
                + '    <div></div>'
                + '  </div>'
                + '</div>';
            document.body.appendChild(overlay);
        }
        var titleEl = overlay.querySelector('.room-switch-progress-text strong');
        var messageEl = overlay.querySelector('.room-switch-progress-text div');
        if (titleEl) titleEl.textContent = title;
        if (messageEl) messageEl.textContent = message;
    }

    function hideRoomSwitchProgress() {
        var overlay = document.getElementById(ROOM_SWITCH_PROGRESS_OVERLAY_ID);
        if (overlay && overlay.parentNode) {
            overlay.parentNode.removeChild(overlay);
        }
    }

    async function parseRoomImportPayloadFromContent(content, filename) {
        var name = String(filename || '').trim();
        var lower = name.toLowerCase();
        var isBr = lower.endsWith('.br');

        if (typeof content === 'string') {
            var text = String(content || '');
            try {
                return JSON.parse(text);
            } catch (eText) {
                if (!isBr) throw eText;
            }
            if (!(window.brotliTar && typeof window.brotliTar.decompress === 'function')) {
                throw new Error('Brotli support is unavailable.');
            }
            try {
                var bytes = new Uint8Array(atob(text).split('').map(function (ch) { return ch.charCodeAt(0); }));
                var decompressed = await window.brotliTar.decompress(bytes);
                return JSON.parse(new TextDecoder().decode(decompressed));
            } catch (eBrString) {
                throw new Error('Failed to parse compressed room file.');
            }
        }

        var bytes = null;
        if (content instanceof Uint8Array) {
            bytes = content;
        } else if (content instanceof ArrayBuffer) {
            bytes = new Uint8Array(content);
        } else if (ArrayBuffer.isView(content)) {
            bytes = new Uint8Array(content.buffer, content.byteOffset, content.byteLength);
        }

        if (bytes) {
            if (isBr) {
                if (!(window.brotliTar && typeof window.brotliTar.decompress === 'function')) {
                    throw new Error('Brotli support is unavailable.');
                }
                var decompressedBytes = await window.brotliTar.decompress(bytes);
                return JSON.parse(new TextDecoder().decode(decompressedBytes));
            }
            return JSON.parse(new TextDecoder().decode(bytes));
        }

        throw new Error('Unsupported room import content format.');
    }

    async function importRoomFromOpenDialogSource() {
        var hasVfs = !!(window.virtualFS && typeof window.showVfsOpenDialog === 'function');
        var source = 'file';

        if (typeof window.showAppFileOpenSelector === 'function') {
            var choice = await window.showAppFileOpenSelector({ hasVfs: hasVfs });
            if (!choice || !choice.source) return null;
            source = String(choice.source || 'file').trim().toLowerCase();
        }

        if (source === 'file') {
            if (typeof window.showFileUploadPicker !== 'function') {
                throw new Error('Local file picker is unavailable.');
            }
            var localResult = await window.showFileUploadPicker({
                accept: '.json,.room.json,.json.br,.room.json.br,application/json'
            });
            if (!localResult || !localResult.content) return null;
            var localPayload = await parseRoomImportPayloadFromContent(localResult.content, localResult.filename || '');
            return importRoom(localPayload, { makeActive: false });
        }

        if (source === 'vfs') {
            if (typeof window.showVfsOpenDialog !== 'function') {
                throw new Error('Local FS open dialog is unavailable.');
            }
            var vfsResult = await window.showVfsOpenDialog({ recentApp: 'room' });
            if (!vfsResult || !vfsResult.loaded) return null;
            var vfsPayload = await parseRoomImportPayloadFromContent(vfsResult.content, vfsResult.filename || vfsResult.path || '');
            return importRoom(vfsPayload, { makeActive: false });
        }

        if (source === 'server') {
            if (typeof window.showServerOpenDialog !== 'function') {
                throw new Error('Server open dialog is unavailable.');
            }
            var serverResult = await window.showServerOpenDialog({ recentApp: 'room' });
            if (!serverResult || !serverResult.loaded) return null;
            var serverPayload = await parseRoomImportPayloadFromContent(serverResult.content, serverResult.filename || serverResult.path || '');
            return importRoom(serverPayload, { makeActive: false });
        }

        throw new Error('Unsupported import source: ' + source);
    }

    function ensureRoomsQuickDialogStyles() {
        if (document.getElementById(ROOM_QUICK_DIALOG_STYLE_ID)) return;
        var style = document.createElement('style');
        style.id = ROOM_QUICK_DIALOG_STYLE_ID;
        style.textContent = ''
            + '.room-quick-overlay{position:fixed;inset:0;background:rgba(0,0,0,0.45);display:flex;align-items:center;justify-content:center;z-index:120000;}'
            + '.room-quick-dialog{width:440px;max-width:calc(100vw - 24px);max-height:calc(100vh - 24px);display:flex;flex-direction:column;background:var(--window-bg,#1b1f2a);color:var(--window-text,#f2f4f8);border:1px solid rgba(255,255,255,0.18);border-radius:10px;box-shadow:0 18px 60px rgba(0,0,0,0.45);overflow:hidden;}'
            + '.room-quick-header{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid rgba(255,255,255,0.12);background:var(--panel-header-bg,#3f5360);}'
            + '.room-quick-title{font-size:17px;font-weight:700;}'
            + '.room-quick-close{min-width:30px;height:30px;border:1px solid rgba(255,255,255,0.28);border-radius:6px;background:#dcdfe4;color:#111;cursor:pointer;}'
            + '.room-quick-body{padding:10px 12px;display:flex;flex-direction:column;gap:10px;overflow:auto;}'
            + '.room-quick-note{font-size:12px;opacity:0.9;}'
            + '.room-quick-list{display:flex;flex-direction:column;gap:6px;min-height:160px;max-height:260px;overflow:auto;border:1px solid rgba(255,255,255,0.14);border-radius:8px;padding:8px;background:rgba(0,0,0,0.18);}'
            + '.room-quick-item{width:100%;display:flex;justify-content:space-between;align-items:center;gap:12px;text-align:left;padding:8px 10px;border:1px solid rgba(255,255,255,0.15);border-radius:7px;background:rgba(255,255,255,0.04);color:inherit;cursor:pointer;}'
            + '.room-quick-item:hover{background:rgba(255,255,255,0.1);}'
            + '.room-quick-item.is-selected{border-color:#6ec8ff;background:rgba(80,160,255,0.2);}'
            + '.room-quick-item-main{display:flex;align-items:center;gap:10px;min-width:0;flex:1;}'
            + '.room-quick-item-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1;}'
            + '.room-quick-item-icon{width:26px;height:26px;object-fit:contain;flex:0 0 26px;border-radius:6px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.14);padding:2px;box-sizing:border-box;}'
            + '.room-quick-item-icon-fallback{display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;}'
            + '.room-quick-item-name{font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}'
            + '.room-quick-item-id{font-size:11px;opacity:0.85;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}'
            + '.room-quick-item-tag{font-size:11px;padding:2px 7px;border-radius:999px;border:1px solid rgba(255,255,255,0.22);opacity:0.92;}'
            + '.room-quick-item-tag.active{background:#2a7f2e;border-color:#4CAF50;color:#fff;}'
            + '.room-quick-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;}'
            + '.room-quick-btn{height:34px;border:1px solid rgba(255,255,255,0.28);border-radius:6px;background:rgba(255,255,255,0.08);color:inherit;cursor:pointer;font-weight:600;}'
            + '.room-quick-btn:hover{background:rgba(255,255,255,0.16);}'
            + '.room-quick-btn.room-quick-primary{background:#2f8f3b;border-color:#4CAF50;color:#fff;}'
            + '.room-quick-btn.room-quick-danger{background:#7a1e1e;border-color:#d65a5a;color:#fff;}'
            + '.room-quick-meta{font-size:12px;opacity:0.9;}'
            + '.room-quick-status{min-height:18px;font-size:12px;}'
            + '.room-quick-status-wrap{display:flex;align-items:center;gap:8px;min-height:18px;}'
            + '.room-quick-status-spinner{width:12px;height:12px;border-radius:50%;border:2px solid rgba(255,255,255,0.24);border-top-color:#7cc7ff;display:none;animation:room-quick-spin 0.85s linear infinite;flex:0 0 auto;}'
            + '.room-quick-status.busy .room-quick-status-spinner{display:inline-block;}'
            + '.room-quick-status.error{color:#ff8f8f;}'
            + '.room-quick-status.error .room-quick-status-spinner{display:none;}'
            + '.room-quick-empty{padding:14px 8px;text-align:center;opacity:0.8;font-size:12px;}'
            + '@keyframes room-quick-spin{from{transform:rotate(0deg);}to{transform:rotate(360deg);}}';
        document.head.appendChild(style);
    }

    function closeRoomsQuickDialog() {
        var overlay = document.getElementById(ROOM_QUICK_DIALOG_ID);
        if (!overlay) return;
        var keyHandler = overlay._roomQuickKeyHandler;
        if (keyHandler) {
            document.removeEventListener('keydown', keyHandler, true);
        }
        overlay.remove();
    }

    async function openRoomsQuickDialog(options) {
        ensureRoomsQuickDialogStyles();

        var existing = document.getElementById(ROOM_QUICK_DIALOG_ID);
        if (existing) {
            if (typeof existing._roomQuickRender === 'function') existing._roomQuickRender();
            return true;
        }

        var opts = (options && typeof options === 'object') ? options : {};
        var state = {
            selectedId: sanitizeRoomId(String(opts.selectedId || getActiveRoomId() || '').trim()),
            busy: false
        };

        var overlay = document.createElement('div');
        overlay.id = ROOM_QUICK_DIALOG_ID;
        overlay.className = 'room-quick-overlay';
        overlay.innerHTML = ''
            + '<div class="room-quick-dialog" role="dialog" aria-modal="true" aria-label="Rooms">'
            + '  <div class="room-quick-header">'
            + '    <div class="room-quick-title">Rooms</div>'
            + '    <button type="button" class="room-quick-close" data-room-quick-close>x</button>'
            + '  </div>'
            + '  <div class="room-quick-body">'
            + '    <div class="room-quick-note">Select a room to switch. Use Add, Import, Rename, or Delete for room management.</div>'
            + '    <div class="room-quick-list" id="roomQuickList"></div>'
            + '    <div class="room-quick-meta" id="roomQuickMeta"></div>'
            + '    <div class="room-quick-actions">'
            + '      <button type="button" class="room-quick-btn" id="roomQuickAdd">Add</button>'
            + '      <button type="button" class="room-quick-btn" id="roomQuickImport">Import</button>'
            + '      <button type="button" class="room-quick-btn" id="roomQuickRename">Rename</button>'
            + '      <button type="button" class="room-quick-btn room-quick-danger" id="roomQuickDelete">Delete</button>'
            + '    </div>'
            + '    <div class="room-quick-status" id="roomQuickStatus"></div>'
            + '  </div>'
            + '</div>';
        document.body.appendChild(overlay);

        var listEl = overlay.querySelector('#roomQuickList');
        var metaEl = overlay.querySelector('#roomQuickMeta');
        var statusEl = overlay.querySelector('#roomQuickStatus');
        var addBtn = overlay.querySelector('#roomQuickAdd');
        var importBtn = overlay.querySelector('#roomQuickImport');
        var renameBtn = overlay.querySelector('#roomQuickRename');
        var deleteBtn = overlay.querySelector('#roomQuickDelete');

        function setStatus(message, isError, showBusy) {
            if (!statusEl) return;
            var text = String(message || '');
            var busy = !!showBusy;
            statusEl.innerHTML = ''
                + '<span class="room-quick-status-wrap">'
                + '  <span class="room-quick-status-spinner" aria-hidden="true"></span>'
                + '  <span class="room-quick-status-text">' + escapeHtml(text) + '</span>'
                + '</span>';
            statusEl.classList.toggle('error', !!isError);
            statusEl.classList.toggle('busy', busy && !isError);
        }

        function selectedRoom() {
            if (!state.selectedId) return null;
            return _roomsById.get(state.selectedId) || null;
        }

        function setBusy(isBusy) {
            state.busy = !!isBusy;
            render();
        }

        function switchToSelectedRoom() {
            var selected = selectedRoom();
            if (!selected) {
                setStatus('Select a room first.', true, false);
                return;
            }
            if (selected.id === getActiveRoomId()) {
                setStatus('Already using "' + (selected.name || selected.id) + '".', false, false);
                return;
            }
            setBusy(true);
            setStatus('Switching room. This may take up to 10 seconds...', false, true);
            apply(selected.id, { fullReload: true }).catch(function (err) {
                setBusy(false);
                setStatus(err && err.message ? err.message : 'Failed to switch room.', true, false);
            });
        }

        function render() {
            if (!listEl || !metaEl) return;
            var rooms = listRooms();
            var activeId = getActiveRoomId();
            if (!rooms.length) {
                state.selectedId = '';
                listEl.innerHTML = '<div class="room-quick-empty">No rooms available.</div>';
                metaEl.textContent = '';
                if (addBtn) addBtn.disabled = state.busy;
                if (importBtn) importBtn.disabled = state.busy;
                if (renameBtn) renameBtn.disabled = true;
                if (deleteBtn) deleteBtn.disabled = true;
                return;
            }

            if (!state.selectedId || !_roomsById.has(state.selectedId)) {
                state.selectedId = _roomsById.has(activeId) ? activeId : String(rooms[0].id || '');
            }

            listEl.innerHTML = rooms.map(function (room) {
                var roomId = String(room.id || '');
                var roomName = String(room.name || roomId || '');
                var iconPath = getRoomQuickIconPath(room);
                var iconHtml = iconPath
                    ? ('<img class="room-quick-item-icon" src="' + escapeHtml(iconPath) + '" alt="">')
                    : ('<span class="room-quick-item-icon room-quick-item-icon-fallback">' + escapeHtml(roomName.slice(0, 1).toUpperCase() || '?') + '</span>');
                var selectedClass = (roomId === state.selectedId) ? ' is-selected' : '';
                var activeTag = (roomId === activeId) ? '<span class="room-quick-item-tag active">Active</span>' : '';
                return ''
                    + '<button type="button" class="room-quick-item' + selectedClass + '" data-room-id="' + escapeHtml(roomId) + '">'
                    + '  <span class="room-quick-item-main">'
                    + '    ' + iconHtml
                    + '    <span class="room-quick-item-text">'
                    + '      <span class="room-quick-item-name">' + escapeHtml(roomName) + '</span>'
                    + '      <span class="room-quick-item-id">' + escapeHtml(roomId) + '</span>'
                    + '    </span>'
                    + '  </span>'
                    + '  ' + activeTag
                    + '</button>';
            }).join('');

            var selected = selectedRoom();
            var selectedName = selected ? String(selected.name || selected.id || '') : '';
            var selectedCompat = selected ? String(selected.compatSystemId || '') : '';
            metaEl.textContent = selected ? ('Selected: ' + selectedName + ' (' + selectedCompat + ')') : '';

            if (addBtn) addBtn.disabled = state.busy;
            if (importBtn) importBtn.disabled = state.busy;
            renameBtn.disabled = state.busy || !selected;
            deleteBtn.disabled = state.busy || !selected;
        }

        render();
        setStatus('Loading rooms...', false, true);
        ensureLoaded().then(function () {
            render();
            setStatus('', false, false);
        }).catch(function (err) {
            setStatus(err && err.message ? err.message : 'Failed to load rooms.', true, false);
        });

        overlay._roomQuickRender = render;

        listEl.addEventListener('click', function (event) {
            var target = event.target && typeof event.target.closest === 'function'
                ? event.target.closest('[data-room-id]')
                : null;
            if (!target) return;
            var roomId = sanitizeRoomId(String(target.getAttribute('data-room-id') || '').trim());
            if (!roomId || !_roomsById.has(roomId)) return;
            if (state.busy) return;
            state.selectedId = roomId;
            setStatus('', false, false);
            render();
            if (roomId !== getActiveRoomId()) {
                switchToSelectedRoom();
            }
        });

        addBtn.addEventListener('click', function () {
            if (state.busy) return;
            setBusy(true);
            setStatus('Adding room from current setup. Please wait...', false, true);
            createRoomFromCurrentInteractive().then(function (saved) {
                if (saved && saved.id) state.selectedId = String(saved.id);
                setStatus(saved ? ('Added room "' + (saved.name || saved.id) + '".') : 'Add cancelled.', false, false);
                render();
            }).catch(function (err) {
                setStatus(err && err.message ? err.message : 'Failed to add room.', true, false);
            }).finally(function () {
                setBusy(false);
            });
        });

        importBtn.addEventListener('click', function () {
            if (state.busy) return;
            setBusy(true);
            setStatus('Importing room. Please wait...', false, true);
            importRoomFromOpenDialogSource().then(function (saved) {
                if (saved && saved.id) {
                    state.selectedId = String(saved.id);
                    setStatus('Imported room "' + (saved.name || saved.id) + '".', false, false);
                } else {
                    setStatus('Import cancelled.', false, false);
                }
                render();
            }).catch(function (err) {
                setStatus(err && err.message ? err.message : 'Failed to import room.', true, false);
            }).finally(function () {
                setBusy(false);
            });
        });

        renameBtn.addEventListener('click', function () {
            var selected = selectedRoom();
            if (!selected) {
                setStatus('Select a room first.', true);
                return;
            }
            var currentName = String(selected.name || selected.id || '').trim();
            var renamePromise;
            if (typeof window.showStartMenuPrompt === 'function') {
                renamePromise = window.showStartMenuPrompt('Enter new room name:', {
                    title: 'Rename Room',
                    icon: 'programs',
                    placeholder: currentName || selected.id,
                    defaultValue: currentName || selected.id,
                    confirmText: 'Rename',
                    cancelText: 'Cancel'
                });
            } else {
                renamePromise = Promise.resolve(window.prompt('Enter new room name:', currentName || selected.id));
            }
            Promise.resolve(renamePromise).then(function (nextName) {
                if (nextName === null || nextName === undefined) return null;
                nextName = String(nextName || '').trim();
                if (!nextName) {
                    setStatus('Room name cannot be empty.', true, false);
                    return null;
                }
                var payload = clone(selected);
                payload.name = nextName;
                return saveRoom(payload, { makeActive: selected.id === getActiveRoomId() });
            }).then(function (saved) {
                if (!saved) return;
                state.selectedId = String(saved.id || state.selectedId || '');
                setStatus('Room renamed to "' + (saved.name || saved.id) + '".', false, false);
                render();
            }).catch(function (err) {
                setStatus(err && err.message ? err.message : 'Failed to rename room.', true, false);
            });
        });

        deleteBtn.addEventListener('click', function () {
            var selected = selectedRoom();
            if (!selected) {
                setStatus('Select a room first.', true, false);
                return;
            }
            var roomLabel = String(selected.name || selected.id || 'this room');
            var confirmPromise;
            if (typeof window.showStartMenuConfirm === 'function') {
                confirmPromise = window.showStartMenuConfirm('Delete room "' + roomLabel + '"?', {
                    title: 'Delete Room',
                    icon: 'warning',
                    type: 'warning',
                    confirmText: 'Delete',
                    cancelText: 'Cancel'
                });
            } else {
                confirmPromise = Promise.resolve(window.confirm('Delete room "' + roomLabel + '"?'));
            }
            Promise.resolve(confirmPromise).then(function (confirmed) {
                if (!confirmed) return;
                return removeRoom(selected.id);
            }).then(function (deleted) {
                if (!deleted) return;
                state.selectedId = sanitizeRoomId(getActiveRoomId()) || '';
                setStatus('Room deleted.', false, false);
                render();
            }).catch(function (err) {
                setStatus(err && err.message ? err.message : 'Failed to delete room.', true, false);
            });
        });

        overlay.addEventListener('click', function (event) {
            if (event.target === overlay) closeRoomsQuickDialog();
            var closeBtn = event.target && typeof event.target.closest === 'function'
                ? event.target.closest('[data-room-quick-close]')
                : null;
            if (closeBtn) closeRoomsQuickDialog();
        });

        overlay._roomQuickKeyHandler = function (event) {
            if (event.key === 'Escape') {
                event.preventDefault();
                closeRoomsQuickDialog();
            }
        };
        document.addEventListener('keydown', overlay._roomQuickKeyHandler, true);

        render();
        return true;
    }

    async function publishCurrentRoomSnapshot(options) {
        await ensureLoaded();
        var opts = (options && typeof options === 'object') ? options : {};
        if (!isRemoteRoomsAvailable() || !window.serverFiles || typeof window.serverFiles.uploadFile !== 'function') {
            throw new Error('Server files are unavailable. Log in before publishing a room.');
        }

        var capturedRoom = await captureCurrentRoomSnapshot({
            captureTheme: true,
            captureSound: true
        });
        if (!capturedRoom || !capturedRoom.id) {
            throw new Error('Could not capture the current room.');
        }

        var publishId = String(opts.publishId || createRoomPublishId()).trim() || createRoomPublishId();
        var releaseDir = getRoomPublishReleaseDir(capturedRoom.id, publishId);
        var assetsDir = releaseDir + '/' + ROOM_PUBLISH_ASSETS_DIR;
        await ensureServerDirPath(releaseDir);
        await ensureServerDirPath(assetsDir);

        var manifestPath = releaseDir + '/' + ROOM_PUBLISH_MANIFEST_FILE;
        var manifestUrl = buildPublicRoomManifestUrlFromServerPath(manifestPath);
        var assetBaseUrl = buildPublicRoomManifestUrlFromServerPath(assetsDir).replace(/\/+$/, '');
        if (!manifestUrl || !assetBaseUrl) {
            throw new Error('Room publish target must be under public_html.');
        }

        capturedRoom.sourceManifestUrl = manifestUrl;
        var materialized = await materializeRoomAssetsForPublish(capturedRoom, {
            assetsDir: assetsDir,
            assetBaseUrl: assetBaseUrl
        });
        var publishedRoom = materialized.room;
        publishedRoom.sourceManifestUrl = manifestUrl;
        publishedRoom.updatedAt = nowIso();
        publishedRoom.integrity = normalizeRoomIntegrity(publishedRoom.integrity || {});
        publishedRoom.integrity.roomSha256 = await computeSha256Hex(buildRoomHashMaterial(publishedRoom));
        publishedRoom.integrity.algorithm = publishedRoom.integrity.algorithm || 'SHA-256';
        publishedRoom.integrity.manifestUrl = manifestUrl;
        publishedRoom.integrity.verification = 'published';
        publishedRoom.integrity.verifiedAt = nowIso();

        var snapshotSha = await computeRoomSnapshotSha256(publishedRoom);
        publishedRoom.integrity.snapshotSha256 = snapshotSha;
        var payload = buildRoomExportPayload(publishedRoom);
        payload.publishedAt = nowIso();
        payload.publishId = publishId;
        payload.assetBaseUrl = assetBaseUrl + '/';
        payload.assets = materialized.assets;
        payload.snapshotSha256 = snapshotSha;
        payload.requiredManifestUrls = normalizeStringArray(publishedRoom.apps && publishedRoom.apps.requiredManifestUrls || []);

        var manifestText = JSON.stringify(payload, null, 2);
        await window.serverFiles.uploadFile(
            ROOM_PUBLISH_MANIFEST_FILE,
            new Blob([manifestText], { type: 'application/json' }),
            releaseDir,
            { forceHttp: true, allowHttpFallback: true }
        );

        var latestPath = ROOM_PUBLIC_PUBLISH_ROOT + '/' + sanitizeRoomId(publishedRoom.id) + '/' + ROOM_PUBLISH_LATEST_MANIFEST_FILE;
        try {
            await ensureServerDirPath(ROOM_PUBLIC_PUBLISH_ROOT + '/' + sanitizeRoomId(publishedRoom.id));
            await window.serverFiles.uploadFile(
                ROOM_PUBLISH_LATEST_MANIFEST_FILE,
                new Blob([manifestText], { type: 'application/json' }),
                ROOM_PUBLIC_PUBLISH_ROOT + '/' + sanitizeRoomId(publishedRoom.id),
                { forceHttp: true, allowHttpFallback: true }
            );
        } catch (eLatest) {
            latestPath = '';
        }

        var saved = await saveRoom(publishedRoom, { makeActive: true });
        var share = buildRoomShareSetup(saved, manifestUrl);
        var shareUrl = String(share.relativeShareUrl || share.directManifestUrl || '').trim();
        if (opts.copyLink !== false && shareUrl) {
            await copyTextToClipboard(shareUrl);
        }

        return {
            saved: true,
            room: saved,
            publishId: publishId,
            path: manifestPath,
            latestPath: latestPath,
            releaseDir: releaseDir,
            assetsDir: assetsDir,
            manifestUrl: manifestUrl,
            assetBaseUrl: assetBaseUrl + '/',
            assets: materialized.assets,
            snapshotSha256: snapshotSha,
            shareUrl: shareUrl,
            share: share
        };
    }

    async function publishActiveRoomManifestInteractive() {
        await ensureLoaded();
        var result = await publishCurrentRoomSnapshot({ copyLink: true });
        if (window.showExperienceNotification && result && result.saved) {
            window.showExperienceNotification('Current room snapshot published. Player link copied.', '#4CAF50', 'white', 3200);
        }
        return result;
    }

    function buildRoomExportPayload(room) {
        return {
            type: ROOM_TYPE,
            schema: ROOM_SCHEMA,
            exportedAt: nowIso(),
            room: clone(room)
        };
    }

    function getFreshRoomForExport(roomInput) {
        var room = (roomInput && typeof roomInput === 'object') ? roomInput : null;
        if (!room || !room.id) return room;
        if (room.id !== getActiveRoomId()) return room;
        try {
            var liveRoom = buildActiveRoomPayloadFromCurrent(room, {
                captureTheme: true,
                captureSound: true
            });
            if (liveRoom && liveRoom.id) return liveRoom;
        } catch (e) {
            // ignore and fall back to the last saved room payload
        }
        return room;
    }

    function buildNoStoreManifestFetchUrl(target) {
        var raw = String(target || '').trim();
        if (!raw) return raw;
        try {
            var url = new URL(raw, window.location.href);
            url.searchParams.set('_vellumos_manifest_ts', String(Date.now()));
            return url.toString();
        } catch (e) {
            return raw + (raw.indexOf('?') === -1 ? '?' : '&') + '_vellumos_manifest_ts=' + encodeURIComponent(String(Date.now()));
        }
    }

    function shouldPrefetchRoomManifestAsset(assetInput) {
        var asset = assetInput && typeof assetInput === 'object' ? assetInput : {};
        var role = String(asset.role || '').toLowerCase();
        var mimeType = String(asset.mimeType || '').toLowerCase();
        var publicRef = String(asset.publicRef || '').toLowerCase();
        if (!asset.publicRef) return false;
        if (role.indexOf('soundpack.') === 0 || mimeType.indexOf('audio/') === 0 || mimeType.indexOf('video/') === 0) return false;
        return mimeType.indexOf('image/') === 0 ||
            mimeType.indexOf('font/') === 0 ||
            /\.(?:png|jpe?g|gif|webp|avif|ico|woff2?|ttf)(?:[?#]|$)/i.test(publicRef) ||
            role.indexOf('branding.') === 0 ||
            role.indexOf('iconpack.') === 0 ||
            role.indexOf('theme.') === 0;
    }

    function queueRoomManifestAssetPrefetch(manifest, manifestUrl) {
        var assets = manifest && Array.isArray(manifest.assets) ? manifest.assets : [];
        var urls = [];
        assets.forEach(function (asset) {
            if (!shouldPrefetchRoomManifestAsset(asset)) return;
            var rawUrl = String(asset.publicRef || '').trim();
            if (!rawUrl) return;
            try {
                rawUrl = new URL(rawUrl, manifestUrl || window.location.href).href;
            } catch (e) {
                // keep the original reference
            }
            if (urls.indexOf(rawUrl) === -1) urls.push(rawUrl);
        });
        if (urls.length === 0) return Promise.resolve([]);

        var prefetchKey = normalizeRoomManifestIdentityUrl(manifestUrl) + '|' + urls.join('|');
        if (_roomManifestAssetPrefetchPromises[prefetchKey]) {
            return _roomManifestAssetPrefetchPromises[prefetchKey];
        }
        var prefetchPromise = roomRequiredMapWithConcurrency(
            urls,
            ROOM_MANIFEST_ASSET_PREFETCH_CONCURRENCY,
            async function (assetUrl) {
                try {
                    var response = await fetch(assetUrl, { mode: 'cors', cache: 'force-cache' });
                    return { url: assetUrl, ok: !!response.ok };
                } catch (e) {
                    return { url: assetUrl, ok: false };
                }
            }
        );
        _roomManifestAssetPrefetchPromises[prefetchKey] = prefetchPromise;
        return prefetchPromise;
    }

    async function installRoomManifestAssets(manifest, manifestUrl, roomId) {
        if (
            !window.VellumAssetStore ||
            typeof window.VellumAssetStore.installManifestAssets !== 'function'
        ) {
            queueRoomManifestAssetPrefetch(manifest, manifestUrl).catch(function () {});
            return { assets: [], replacements: {}, localServing: false };
        }
        if (typeof window.ensureVellumServiceWorkerReady === 'function') {
            try {
                await window.ensureVellumServiceWorkerReady({
                    timeoutMs: ROOM_MANIFEST_ASSET_WORKER_TIMEOUT_MS
                });
            } catch (eWorker) {
                // Content remains useful for deduplication even without local URL serving.
            }
        }
        return window.VellumAssetStore.installManifestAssets(manifest, manifestUrl, {
            owner: 'room:' + sanitizeRoomId(roomId || 'manifest') + '|' +
                normalizeRoomManifestIdentityUrl(manifestUrl),
            concurrency: ROOM_MANIFEST_ASSET_PREFETCH_CONCURRENCY,
            attempts: ROOM_MANIFEST_ASSET_FETCH_ATTEMPTS,
            timeoutMs: ROOM_MANIFEST_ASSET_FETCH_TIMEOUT_MS
        });
    }

    function rewriteInstalledRoomAssetReferences(roomInput, manifestUrl, installResult) {
        var room = clone(roomInput);
        var replacements = installResult && installResult.replacements &&
            typeof installResult.replacements === 'object'
            ? installResult.replacements
            : {};
        if (!room || Object.keys(replacements).length === 0) {
            return { room: room, changed: 0 };
        }
        var changed = 0;

        function replacementFor(value) {
            var raw = String(value || '').trim();
            if (!raw) return '';
            if (replacements[raw]) return replacements[raw];
            try {
                var absolute = new URL(raw, manifestUrl || window.location.href).href;
                if (replacements[absolute]) return replacements[absolute];
            } catch (e) {}
            return '';
        }

        function rewrite(node) {
            if (!node || typeof node !== 'object') return node;
            if (Array.isArray(node)) {
                for (var arrayIndex = 0; arrayIndex < node.length; arrayIndex += 1) {
                    if (typeof node[arrayIndex] === 'string') {
                        var arrayReplacement = replacementFor(node[arrayIndex]);
                        if (arrayReplacement && arrayReplacement !== node[arrayIndex]) {
                            node[arrayIndex] = arrayReplacement;
                            changed += 1;
                        }
                    } else if (node[arrayIndex] && typeof node[arrayIndex] === 'object') {
                        rewrite(node[arrayIndex]);
                    }
                }
                return node;
            }
            Object.keys(node).forEach(function (key) {
                var value = node[key];
                if (typeof value === 'string') {
                    var replacement = replacementFor(value);
                    if (replacement && replacement !== value) {
                        node[key] = replacement;
                        changed += 1;
                    }
                } else if (value && typeof value === 'object') {
                    rewrite(value);
                }
            });
            return node;
        }

        return { room: rewrite(room), changed: changed };
    }

    function consumeRoomManifestStartupUrl(roomId) {
        if (!(window.history && typeof window.history.replaceState === 'function')) return false;
        try {
            var parsed = new URL(window.location.href);
            var changed = false;
            ['room_manifest', 'roomManifest', 'room-manifest'].forEach(function (param) {
                if (!parsed.searchParams.has(param)) return;
                parsed.searchParams.delete(param);
                changed = true;
            });
            var normalizedRoomId = sanitizeRoomId(roomId || '');
            if (normalizedRoomId && parsed.searchParams.get('room') !== normalizedRoomId) {
                parsed.searchParams.set('room', normalizedRoomId);
                changed = true;
            }
            if (!changed) return false;
            window.history.replaceState(window.history.state, '', parsed.pathname + parsed.search + parsed.hash);
            return true;
        } catch (e) {
            return false;
        }
    }

    function prepareRoomForManifestPublish(roomInput) {
        var room = getFreshRoomForExport(roomInput);
        if (!room || typeof room !== 'object') return room;
        var prepared = clone(room);
        if (!hasBrandingValues(prepared.branding)) {
            var capturedBranding = normalizeBranding(captureBrandingForRoom(prepared.name || 'Room'));
            if (hasBrandingValues(capturedBranding)) {
                prepared.branding = capturedBranding;
            }
        }
        if (!normalizeIconPack(prepared.iconPack)) {
            var capturedIconPack = normalizeIconPack(captureIconPackForRoom());
            if (capturedIconPack) {
                prepared.iconPack = capturedIconPack;
            }
        }
        return normalizeRoomPayload(prepared);
    }

    function normalizeImportedRoomPayload(payloadInput) {
        if (!payloadInput || typeof payloadInput !== 'object') return null;

        if (payloadInput.type === ROOM_TYPE && payloadInput.schema === ROOM_SCHEMA && payloadInput.room) {
            return normalizeRoomPayload(payloadInput.room, { allowMissingId: false });
        }

        if (payloadInput.type === ROOM_TYPE && payloadInput.schema === ROOM_SCHEMA) {
            return normalizeRoomPayload(payloadInput, { allowMissingId: false });
        }

        if (payloadInput.room && typeof payloadInput.room === 'object') {
            return normalizeRoomPayload(payloadInput.room, { allowMissingId: false });
        }

        if (payloadInput.id || payloadInput.name) {
            return normalizeRoomPayload(payloadInput, { allowMissingId: false });
        }

        return null;
    }

    function validateImportedRoomPayloadStrict(payloadInput, normalized) {
        var raw = (payloadInput && typeof payloadInput === 'object') ? payloadInput : {};
        var sourceRoom = (raw.room && typeof raw.room === 'object') ? raw.room : raw;
        var errors = [];

        if (raw.type && raw.type !== ROOM_TYPE) {
            errors.push('Unsupported payload type "' + raw.type + '"');
        }
        if (raw.schema && raw.schema !== ROOM_SCHEMA) {
            errors.push('Unsupported payload schema "' + raw.schema + '"');
        }

        if (!normalized || typeof normalized !== 'object') {
            errors.push('Room payload could not be normalized.');
        } else {
            if (!String(sourceRoom.name || normalized.name || '').trim()) {
                errors.push('Room name is required.');
            }
            if (!String(sourceRoom.compatSystemId || normalized.compatSystemId || '').trim()) {
                errors.push('compatSystemId is required.');
            }
            if (!String(sourceRoom.version || normalized.version || '').trim()) {
                errors.push('version is required.');
            }
            if (!String(normalized.id || '').trim()) {
                errors.push('Room id is required.');
            }
        }

        if (errors.length > 0) {
            throw new Error('Invalid room payload: ' + errors.join(' | '));
        }
    }

    async function importRoom(payloadInput, options) {
        await ensureLoaded();
        var opts = options || {};
        var normalized = normalizeImportedRoomPayload(payloadInput);
        if (!normalized || !normalized.id) {
            throw new Error('Invalid room payload.');
        }
        validateImportedRoomPayloadStrict(payloadInput, normalized);

        if (opts.overrideId) {
            normalized.id = sanitizeRoomId(opts.overrideId);
            if (!normalized.id) throw new Error('Invalid override room id.');
        }

        if (opts.sourceManifestUrl) {
            normalized.sourceManifestUrl = String(opts.sourceManifestUrl).trim();
        }

        if (_roomsById.has(normalized.id)) {
            var conflictMode = String(opts.conflictMode || 'ask').toLowerCase();
            if (conflictMode === 'ask') {
                var replace = true;
                var conflictPrompt = 'Room "' + normalized.id + '" already exists. Replace it?\nChoose Cancel to keep both as a new copy.';
                if (typeof window.showStartMenuConfirm === 'function') {
                    replace = await window.showStartMenuConfirm(conflictPrompt, {
                        title: 'Import Room Conflict',
                        icon: 'programs',
                        type: 'warning',
                        confirmText: 'Replace',
                        cancelText: 'Keep Both'
                    });
                } else {
                    replace = window.confirm(conflictPrompt);
                }
                conflictMode = replace ? 'replace' : 'keep-both';
            }

            if (conflictMode === 'error') {
                throw new Error('Room "' + normalized.id + '" already exists.');
            }
            if (conflictMode === 'keep-both') {
                var originalId = normalized.id;
                var originalName = String(normalized.name || originalId).trim() || originalId;
                normalized.id = ensureUniqueRoomId(originalId + '-imported');
                if (_roomsById.has(originalId) && _roomsById.get(originalId).name === originalName) {
                    normalized.name = originalName + ' (Imported)';
                }
                normalized.createdAt = nowIso();
            }
        }

        return saveRoom(normalized, {
            makeActive: !!opts.makeActive,
            deferRemoteSync: !!opts.deferRemoteSync
        });
    }

    async function writeRoomExportToServer(filename, text) {
        if (typeof window.showServerSaveDialog !== 'function') {
            throw new Error('Server save dialog is unavailable.');
        }
        var result = await window.showServerSaveDialog(filename, text, {
            recentApp: 'room'
        });
        if (!result || !result.saved) {
            return { saved: false, cancelled: true };
        }
        return { saved: true, path: result.path || '' };
    }

    async function downloadRoomExport(filename, payloadObj) {
        var text = JSON.stringify(payloadObj, null, 2);
        var lower = String(filename || '').toLowerCase();
        var blob = null;

        if (lower.endsWith('.br')) {
            if (!(window.brotliTar && typeof window.brotliTar.compress === 'function')) {
                throw new Error('Brotli support is unavailable for .br export.');
            }
            var compressed = await window.brotliTar.compress(new TextEncoder().encode(text));
            blob = new Blob([compressed], { type: 'application/octet-stream' });
        } else {
            blob = new Blob([text], { type: 'application/json' });
        }

        if (typeof window.saveFileLocally === 'function') {
            await window.saveFileLocally(filename, blob);
            return { saved: true, filename: filename };
        }

        var url = URL.createObjectURL(blob);
        try {
            var anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = filename;
            document.body.appendChild(anchor);
            anchor.click();
            document.body.removeChild(anchor);
            return { saved: true, filename: filename };
        } finally {
            URL.revokeObjectURL(url);
        }
    }

    async function exportRoom(roomId, destination) {
        await ensureLoaded();
        var id = sanitizeRoomId(roomId || '');
        if (!id || !_roomsById.has(id)) {
            throw new Error('Room "' + roomId + '" not found.');
        }

        var shouldCaptureCurrent = !(destination && typeof destination === 'object' && destination.captureCurrent === false);
        var room = shouldCaptureCurrent ? getFreshRoomForExport(_roomsById.get(id)) : clone(_roomsById.get(id));
        var payload = buildRoomExportPayload(prepareRoomForManifestPublish(room));
        var filename = id + '.room.json.br';
        if (destination && typeof destination === 'object' && destination.filename) {
            filename = String(destination.filename).trim() || filename;
        }

        if (!destination || !destination.mode) {
            return {
                room: clone(room),
                payload: payload,
                filename: filename
            };
        }

        if (destination.mode === 'server') {
            var serverText = JSON.stringify(payload, null, 2);
            return writeRoomExportToServer(filename, serverText);
        }

        if (destination.mode === 'vfs') {
            if (!hasVirtualFS()) throw new Error('VirtualFS is unavailable.');
            var targetPath = String(destination.path || '').trim();
            if (!targetPath) throw new Error('Destination path is required.');
            await window.virtualFS.write(targetPath, JSON.stringify(payload, null, 2), ROOMS_APP_ID, 'application/json');
            return { saved: true, path: targetPath };
        }

        return downloadRoomExport(filename, payload);
    }

    function promptRoomManifestConflictChoice(existingRoom, incomingRoom, manifestUrl) {
        var existingName = String(existingRoom && existingRoom.name ? existingRoom.name : existingRoom && existingRoom.id ? existingRoom.id : 'local room').trim();
        var incomingName = String(incomingRoom && incomingRoom.name ? incomingRoom.name : incomingRoom && incomingRoom.id ? incomingRoom.id : 'incoming room').trim();
        var roomId = String(incomingRoom && incomingRoom.id ? incomingRoom.id : existingRoom && existingRoom.id ? existingRoom.id : '').trim();
        if (typeof document === 'undefined' || !document.body) {
            var replace = window.confirm(
                'Room "' + (roomId || incomingName) + '" already exists and differs from this link.\n\n' +
                'OK replaces the local room. Cancel keeps the local room.'
            );
            return Promise.resolve(replace ? 'replace' : 'keep-local');
        }

        return new Promise(function (resolve) {
            var overlay = document.createElement('div');
            overlay.className = 'room-manifest-conflict-overlay';
            overlay.setAttribute('role', 'dialog');
            overlay.setAttribute('aria-modal', 'true');
            overlay.innerHTML = ''
                + '<div class="room-manifest-conflict-dialog">'
                + '  <div class="room-manifest-conflict-title">Room conflict</div>'
                + '  <div class="room-manifest-conflict-body">'
                + '    <p>Room "' + escapeHtml(roomId || incomingName) + '" already exists locally, but it is different from the room in this link.</p>'
                + '    <div class="room-manifest-conflict-meta">'
                + '      <span>Local: ' + escapeHtml(existingName) + '</span>'
                + '      <span>Link: ' + escapeHtml(incomingName) + '</span>'
                + '      <span>Manifest: ' + escapeHtml(String(manifestUrl || '').trim()) + '</span>'
                + '    </div>'
                + '  </div>'
                + '  <div class="room-manifest-conflict-actions">'
                + '    <button type="button" class="taskbar-settings-btn taskbar-settings-btn-primary" data-room-conflict-choice="replace">Replace</button>'
                + '    <button type="button" class="taskbar-settings-btn taskbar-settings-btn-secondary" data-room-conflict-choice="keep-local">Keep Local</button>'
                + '    <button type="button" class="taskbar-settings-btn taskbar-settings-btn-secondary" data-room-conflict-choice="keep-both">Import Copy</button>'
                + '  </div>'
                + '</div>';

            var done = function (choice) {
                document.removeEventListener('keydown', keyHandler, true);
                if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
                resolve(choice || 'keep-local');
            };
            var keyHandler = function (event) {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    done('keep-local');
                }
            };
            overlay.addEventListener('click', function (event) {
                if (event.target === overlay) {
                    done('keep-local');
                    return;
                }
                var btn = event.target && typeof event.target.closest === 'function'
                    ? event.target.closest('[data-room-conflict-choice]')
                    : null;
                if (!btn) return;
                done(String(btn.getAttribute('data-room-conflict-choice') || 'keep-local').trim());
            });
            document.addEventListener('keydown', keyHandler, true);
            document.body.appendChild(overlay);
            var primary = overlay.querySelector('[data-room-conflict-choice="replace"]');
            if (primary && typeof primary.focus === 'function') primary.focus();
        });
    }

    async function installRoomManifestFromUrl(manifestUrl, options) {
        var target = String(manifestUrl || '').trim();
        if (!target) throw new Error('Room manifest URL is required.');
        var opts = options || {};
        var operationContext = opts.operationContext || null;
        if (!operationContext && window.TSimOperations && typeof window.TSimOperations.run === 'function') {
            var operationHandle = window.TSimOperations.run({
                operationId: String(opts.operationId || '').trim() || undefined,
                kind: 'room-install',
                resumeKey: 'room-install:' + target,
                label: 'Install room',
                timeoutMs: 300000,
                maxAttempts: 2,
                retryDelayMs: 1000,
                metadata: {
                    manifestUrl: target,
                    makeActive: !!opts.makeActive,
                    startupRequest: !!opts.startupRequest,
                    conflictMode: String(opts.conflictMode || ''),
                    conflictChoice: String(opts.conflictChoice || ''),
                    transactionalRequiredApps: opts.transactionalRequiredApps !== false,
                    autoInstallRequired: opts.autoInstallRequired !== false,
                    installPasses: Math.max(0, Number(opts.installPasses) || 0),
                    deferRemoteSync: opts.deferRemoteSync !== false,
                    applyAfterInstall: !!opts.applyAfterInstall,
                    fullReload: opts.fullReload !== false,
                    cacheBust: opts.cacheBust !== false
                },
                shouldRetry: function (error) {
                    if (error && error.code === 'OPERATION_CANCELLED') return false;
                    var status = Number(error && error.roomRequiredHttpStatus) || 0;
                    if (status >= 400 && status < 500 && status !== 408 && status !== 425 && status !== 429) return false;
                    var message = String(error && error.message || '').toLowerCase();
                    return message.indexOf('invalid room manifest') === -1 &&
                        message.indexOf('does not contain a room payload') === -1;
                }
            }, function (context) {
                var nestedOptions = Object.assign({}, opts, {
                    operationContext: context,
                    operationId: context.operationId
                });
                return installRoomManifestFromUrl(target, nestedOptions);
            });
            trace('manifest-install:operation-start', {
                operationId: operationHandle.operationId,
                manifestUrl: target
            });
            return operationHandle.promise;
        }
        if (operationContext) operationContext.setPhase('Preparing room installation', 5, target);
        await ensureLoaded();
        if (operationContext) operationContext.throwIfCancelled();

        var fetchTarget = opts.cacheBust === false ? target : buildNoStoreManifestFetchUrl(target);
        if (operationContext) operationContext.setPhase('Downloading room manifest', 10, target);
        var manifestResult = await roomRequiredFetchWithRetry(fetchTarget, 'room manifest', {
            cache: 'no-store',
            attempts: ROOM_REQUIRED_MANIFEST_FETCH_ATTEMPTS,
            timeoutMs: ROOM_REQUIRED_MANIFEST_FETCH_TIMEOUT_MS,
            retryDelayMs: 250,
            signal: operationContext && operationContext.signal,
            parseResponse: async function (response) {
                if (window.VellumContentSecurity) {
                    var safePayload = await window.VellumContentSecurity.readJsonResponse(response, target);
                    return {
                        response: response,
                        text: safePayload.text,
                        manifest: safePayload.value
                    };
                }
                var text = await response.text();
                try {
                    return { response: response, text: text, manifest: JSON.parse(text) };
                } catch (eJson) {
                    throw new Error('Invalid room manifest JSON at ' + target);
                }
            }
        });
        var manifestText = manifestResult.text;
        var manifest = manifestResult.manifest;
        if (!manifest || typeof manifest !== 'object') {
            throw new Error('Invalid room manifest payload.');
        }
        if (operationContext) operationContext.setPhase('Validating room manifest', 22, target);
        var manifestSha = await computeSha256Hex(manifestText);

        var roomPayload = null;
        if (manifest.type === ROOM_TYPE && manifest.schema === ROOM_SCHEMA) {
            roomPayload = manifest.room || manifest;
        } else if (manifest.payload && typeof manifest.payload === 'object') {
            roomPayload = manifest.payload.room || manifest.payload;
        } else if (manifest.room && typeof manifest.room === 'object') {
            roomPayload = manifest.room;
        }
        if (!roomPayload) throw new Error('Manifest does not contain a room payload.');
        if (operationContext) operationContext.checkpoint({
            manifestUrl: target,
            roomId: String(roomPayload.id || roomPayload.roomId || ''),
            manifestSha256: manifestSha || ''
        });

        var merged = clone(roomPayload);
        if (!merged.apps || typeof merged.apps !== 'object') merged.apps = {};

        var requiredFromManifest = [];
        if (Array.isArray(manifest.requiredManifestUrls)) {
            requiredFromManifest = normalizeStringArray(manifest.requiredManifestUrls);
        }
        if (requiredFromManifest.length > 0) {
            merged.apps.requiredManifestUrls = normalizeStringArray(
                (merged.apps.requiredManifestUrls || []).concat(requiredFromManifest)
            );
        }

        if (!merged.sourceManifestUrl) {
            merged.sourceManifestUrl = target;
        }

        var existingRoomForManifest = merged && merged.id ? (_roomsById.get(sanitizeRoomId(merged.id)) || null) : null;
        var importConflictMode = String(opts.conflictMode || 'ask').toLowerCase();
        if (operationContext) operationContext.setPhase('Checking existing room', 30, String(merged.id || merged.name || ''));
        if (existingRoomForManifest && importConflictMode === 'smart') {
            var incomingForSignature = normalizeRoomPayload(merged, { allowMissingId: false });
            var incomingComputedSignature = await computeRoomSnapshotSha256(incomingForSignature);
            var existingSignature = await computeRoomSnapshotSha256(existingRoomForManifest);
            var incomingManifestSignature = normalizeSha256Hex(manifest.snapshotSha256 || manifest.roomSnapshotSha256 || '');
            var incomingSignature = incomingManifestSignature || incomingComputedSignature;
            var existingIntegrityForManifest = normalizeRoomIntegrity(existingRoomForManifest.integrity || {});
            var existingManifestSha = normalizeSha256Hex(existingIntegrityForManifest.manifestSha256 || '');
            var existingSnapshotSha = normalizeSha256Hex(existingIntegrityForManifest.snapshotSha256 || '');
            var sameManifestBytes = !!(manifestSha && existingManifestSha && manifestSha === existingManifestSha);
            var manifestHashKnownChanged = !!(manifestSha && existingManifestSha && manifestSha !== existingManifestSha);
            var sameAlreadyLoadedManifest = !!getAlreadyLoadedRoomForManifestRequest(target, existingRoomForManifest.id);
            var sameSnapshotSignature = !!(
                existingSignature &&
                (
                    (incomingSignature && incomingSignature === existingSignature) ||
                    (incomingComputedSignature && incomingComputedSignature === existingSignature)
                )
            );
            var sameStoredSnapshotBaseline = !!(
                existingSnapshotSha &&
                (
                    (incomingSignature && incomingSignature === existingSnapshotSha) ||
                    (incomingComputedSignature && incomingComputedSignature === existingSnapshotSha)
                )
            );
            var sameActiveManifestReload = !!(
                opts.startupRequest === true &&
                opts.suppressActiveManifestReloadConflict !== false &&
                sameAlreadyLoadedManifest
            );
            var isIdenticalExistingRoom = sameManifestBytes || (
                !manifestHashKnownChanged &&
                (
                    sameSnapshotSignature ||
                    sameStoredSnapshotBaseline ||
                    sameActiveManifestReload ||
                    sameAlreadyLoadedManifest
                )
            );
            try {
                window.__vellumLastRoomManifestSmartCompare = {
                    roomId: String(existingRoomForManifest.id || ''),
                    manifestUrl: target,
                    sameManifestBytes: sameManifestBytes,
                    manifestHashKnownChanged: manifestHashKnownChanged,
                    sameSnapshotSignature: sameSnapshotSignature,
                    sameStoredSnapshotBaseline: sameStoredSnapshotBaseline,
                    sameAlreadyLoadedManifest: sameAlreadyLoadedManifest,
                    sameActiveManifestReload: sameActiveManifestReload,
                    identical: isIdenticalExistingRoom,
                    manifestSha256: manifestSha || '',
                    existingManifestSha256: existingManifestSha || '',
                    incomingSnapshotSha256: incomingSignature || '',
                    incomingComputedSnapshotSha256: incomingComputedSignature || '',
                    existingSnapshotSha256: existingSignature || '',
                    existingStoredSnapshotSha256: existingSnapshotSha || ''
                };
            } catch (eDebugCompare) {
                // ignore diagnostics failures
            }

            if (isIdenticalExistingRoom) {
                if (operationContext) operationContext.setPhase('Verifying required apps', 72, String(existingRoomForManifest.name || existingRoomForManifest.id || ''));
                await roomRequiredPrepareExistingManifestApps(existingRoomForManifest, opts);
                if (opts.makeActive) {
                    setActiveRoomId(existingRoomForManifest.id);
                }
                if (opts.applyAfterInstall) {
                    await apply(existingRoomForManifest.id, { fullReload: opts.fullReload !== false, autoInstallRequired: true });
                }
                trace('manifest-install:identical-existing-room', {
                    roomId: String(existingRoomForManifest.id || ''),
                    manifestUrl: target,
                    reason: sameManifestBytes
                        ? 'manifest-sha-match'
                        : (sameSnapshotSignature
                            ? 'snapshot-sha-match'
                            : (sameStoredSnapshotBaseline
                                ? 'stored-snapshot-sha-match'
                                : (sameActiveManifestReload ? 'active-manifest-reload' : 'already-loaded-manifest-url')))
                });
                return clone(existingRoomForManifest);
            }

            var conflictChoice = String(opts.conflictChoice || '').trim().toLowerCase();
            if (!conflictChoice) {
                if (operationContext) operationContext.setPhase('Waiting for conflict choice', 36, String(existingRoomForManifest.name || existingRoomForManifest.id || ''));
                conflictChoice = await promptRoomManifestConflictChoice(existingRoomForManifest, incomingForSignature, target);
                if (operationContext) operationContext.throwIfCancelled();
            }
            if (conflictChoice === 'keep-local') {
                if (operationContext) operationContext.setPhase('Verifying required apps', 72, String(existingRoomForManifest.name || existingRoomForManifest.id || ''));
                await roomRequiredPrepareExistingManifestApps(existingRoomForManifest, opts);
                if (opts.makeActive) {
                    setActiveRoomId(existingRoomForManifest.id);
                }
                if (opts.applyAfterInstall) {
                    await apply(existingRoomForManifest.id, { fullReload: opts.fullReload !== false, autoInstallRequired: true });
                }
                trace('manifest-install:kept-local-room', {
                    roomId: String(existingRoomForManifest.id || ''),
                    manifestUrl: target
                });
                return clone(existingRoomForManifest);
            }
            importConflictMode = conflictChoice === 'keep-both' || conflictChoice === 'import-copy'
                ? 'keep-both'
                : 'replace';
        } else if (existingRoomForManifest && opts.preserveExistingSparseFields !== false) {
            merged = mergeSparseImportedRoomWithExisting(merged, existingRoomForManifest, roomPayload);
        }

        var manifestAssetInstall = {
            assets: [],
            replacements: {},
            localServing: false
        };
        if (operationContext) operationContext.setPhase('Preparing room assets', 45, String(roomPayload.name || roomPayload.id || ''));
        if (opts.startupRequest === true) {
            trace('manifest-install:asset-localization-deferred', {
                manifestUrl: target,
                roomId: String(roomPayload.id || roomPayload.roomId || '')
            });
        } else {
            try {
                manifestAssetInstall = await installRoomManifestAssets(
                    manifest,
                    target,
                    roomPayload.id || roomPayload.roomId || roomPayload.name || ''
                );
            } catch (assetInstallError) {
                // Asset localization is optional. Keep the published references
                // when local caching is slow, unavailable, or rejects an asset.
                manifestAssetInstall = {
                    assets: [],
                    replacements: {},
                    localServing: false,
                    error: assetInstallError && assetInstallError.message
                        ? assetInstallError.message
                        : String(assetInstallError || 'unknown asset error')
                };
                trace('manifest-install:asset-localization-skipped', {
                    manifestUrl: target,
                    roomId: String(roomPayload.id || roomPayload.roomId || ''),
                    error: manifestAssetInstall.error
                });
            }
        }

        var localizedAssets = rewriteInstalledRoomAssetReferences(
            merged,
            target,
            manifestAssetInstall
        );
        merged = localizedAssets.room;
        trace('manifest-install:assets-ready', {
            roomId: String(merged && merged.id || ''),
            manifestUrl: target,
            assetCount: manifestAssetInstall && Array.isArray(manifestAssetInstall.assets)
                ? manifestAssetInstall.assets.length
                : 0,
            rewrittenReferences: localizedAssets.changed,
            localServing: !!(manifestAssetInstall && manifestAssetInstall.localServing)
        });
        if (operationContext) {
            operationContext.throwIfCancelled();
            operationContext.setPhase('Room assets ready', 62, String(merged.name || merged.id || ''));
        }

        var normalizedForHash = normalizeRoomPayload(merged, { allowMissingId: false });
        var roomSha = await computeSha256Hex(buildRoomHashMaterial(normalizedForHash));
        var incomingIntegrity = normalizeRoomIntegrity(merged.integrity || {});
        merged.integrity = normalizeRoomIntegrity({
            algorithm: incomingIntegrity.algorithm || 'SHA-256',
            manifestSha256: manifestSha || incomingIntegrity.manifestSha256,
            snapshotSha256: incomingSignature || incomingComputedSignature || incomingIntegrity.snapshotSha256,
            roomSha256: roomSha || incomingIntegrity.roomSha256,
            manifestUrl: target,
            signer: incomingIntegrity.signer || manifest.signer || '',
            signature: incomingIntegrity.signature || manifest.signature || '',
            verifiedAt: nowIso(),
            verification: 'verified'
        });

        if (operationContext) operationContext.setPhase('Installing required apps', 72, String(merged.name || merged.id || ''));
        await roomRequiredPrepareManifestApps(merged, opts);
        if (operationContext) {
            operationContext.throwIfCancelled();
            operationContext.setPhase('Saving room', 90, String(merged.name || merged.id || ''));
        }
        var saved = await importRoom(merged, {
            makeActive: !!opts.makeActive,
            sourceManifestUrl: target,
            conflictMode: importConflictMode || 'ask',
            deferRemoteSync: opts.deferRemoteSync !== false
        });

        if (opts.applyAfterInstall) {
            if (operationContext) operationContext.setPhase('Opening room', 96, String(saved.name || saved.id || ''));
            await apply(saved.id, { fullReload: opts.fullReload !== false, autoInstallRequired: true });
        }

        trace('manifest-install:operation-complete', {
            operationId: String(opts.operationId || ''),
            manifestUrl: target,
            roomId: String(saved && saved.id || '')
        });
        return saved;
    }

    async function findCatalogRoomEntryById(roomId) {
        var targetId = sanitizeRoomId(roomId || '');
        if (!targetId) return null;
        if (typeof window.fetchAppStoreCatalog !== 'function') return null;
        try {
            var catalog = await window.fetchAppStoreCatalog();
            var rooms = (catalog && Array.isArray(catalog.rooms)) ? catalog.rooms : [];
            var compatMatch = null;
            for (var i = 0; i < rooms.length; i += 1) {
                var entry = rooms[i];
                if (!entry || typeof entry !== 'object') continue;
                var entryId = sanitizeRoomId(entry.id || entry.roomId || '');
                if (entryId === targetId) return entry;
                if (!compatMatch) {
                    var compatId = sanitizeRoomId(entry.compatSystemId || entry.systemId || '');
                    if (compatId === targetId) compatMatch = entry;
                }
            }
            if (compatMatch) return compatMatch;
        } catch (e) {
            // ignore and fallback below
        }
        return null;
    }

    function buildOwnPublishedRoomManifestUrl(roomId) {
        var targetId = sanitizeRoomId(roomId || '');
        var login = getRoomLoginUsername();
        if (!targetId || !login) return '';
        return '/~' + encodeURIComponent(login)
            + '/rooms/' + encodeURIComponent(targetId)
            + '/latest-room-manifest.json';
    }

    function buildPublishedRoomManifestDiscoveryUrl(roomId) {
        var targetId = sanitizeRoomId(roomId || '');
        if (!targetId) return '';
        return '/api/rooms/public-manifest/' + encodeURIComponent(targetId);
    }

    async function installPublishedRoomById(roomId, options) {
        var targetId = sanitizeRoomId(roomId || '');
        if (!targetId) {
            return { saved: null, status: 'unavailable', manifestUrl: '' };
        }
        var opts = options || {};
        var manifestUrls = [
            buildOwnPublishedRoomManifestUrl(targetId),
            buildPublishedRoomManifestDiscoveryUrl(targetId)
        ].filter(function (value, index, values) {
            return !!value && values.indexOf(value) === index;
        });
        var lastError = null;
        for (var i = 0; i < manifestUrls.length; i += 1) {
            var manifestUrl = manifestUrls[i];
            try {
                var saved = await installRoomManifestFromUrl(manifestUrl, {
                    makeActive: false,
                    conflictMode: 'smart',
                    conflictChoice: 'replace',
                    startupRequest: true,
                    transactionalRequiredApps: true,
                    autoInstallRequired: true,
                    installPasses: ROOM_REQUIRED_INSTALL_PASSES,
                    deferRemoteSync: opts.deferRemoteSync !== false
                });
                return { saved: saved, status: 'installed', manifestUrl: manifestUrl };
            } catch (manifestError) {
                lastError = manifestError;
            }
        }
        if (lastError) throw lastError;
        return { saved: null, status: 'unavailable', manifestUrl: '' };
    }

    async function suggestAndInstallMissingRoomById(roomId, options) {
        var opts = options || {};
        var targetId = sanitizeRoomId(roomId || '');
        if (!targetId) return { saved: null, status: 'invalid-id' };

        var catalogEntry = await findCatalogRoomEntryById(targetId);
        if (!catalogEntry) return { saved: null, status: 'not-found' };

        var manifestUrl = String(catalogEntry.manifestUrl || '').trim();
        if (!manifestUrl) return { saved: null, status: 'invalid-catalog' };

        var shouldInstall = true;
        if (opts.promptInstall !== false) {
            var roomName = String(catalogEntry.name || targetId).trim() || targetId;
            var meta = [];
            if (catalogEntry.version) meta.push('v' + String(catalogEntry.version));
            if (catalogEntry.author) meta.push(String(catalogEntry.author));
            if (catalogEntry.compatSystemId) meta.push(String(catalogEntry.compatSystemId));
            var promptText = 'Room "' + roomName + '" is not installed.\n' +
                (meta.length ? (meta.join(' | ') + '\n') : '') +
                (catalogEntry.description ? (String(catalogEntry.description).slice(0, 180) + '\n') : '') +
                'Install it from App Store now?';
            if (typeof window.showStartMenuConfirm === 'function') {
                shouldInstall = await window.showStartMenuConfirm(promptText, {
                    title: 'Install Room',
                    icon: 'programs',
                    type: 'warning',
                    confirmText: 'Install',
                    cancelText: 'Skip'
                });
            } else {
                shouldInstall = window.confirm(promptText);
            }
        }
        if (!shouldInstall) return { saved: null, status: 'declined' };

        var saved = await installRoomManifestFromUrl(manifestUrl, { makeActive: false });
        if (window.showExperienceNotification) {
            window.showExperienceNotification('Room "' + (saved.name || saved.id || targetId) + '" installed from catalog.', '#4CAF50', 'white', 2800);
        }
        return { saved: saved, status: 'installed' };
    }

    function listCachedRooms() {
        return listRooms();
    }

    async function resolveInitialRoom(options) {
        var opts = options || {};
        assertRoomSessionEpoch(opts);
        var startupManifestHint = String(opts.roomManifestUrl || opts.manifestUrl || '').trim();
        if (!startupManifestHint && opts.readFromUrl !== false) {
            try {
                var startupHintParams = new URLSearchParams(window.location.search || '');
                startupManifestHint = String(
                    startupHintParams.get('room_manifest') ||
                    startupHintParams.get('roomManifest') ||
                    startupHintParams.get('room-manifest') ||
                    ''
                ).trim();
            } catch (eStartupHint) {
                startupManifestHint = '';
            }
        }
        var backgroundRefreshBeforeManifest = startupManifestHint && !_roomManifestStartupBarrier
            ? _backgroundRefreshPromise
            : null;
        var finishManifestStartup = beginRoomManifestStartupTransaction(startupManifestHint);
        try {
        if (backgroundRefreshBeforeManifest) {
            trace('manifest-startup:wait-existing-refresh', {
                manifestUrl: startupManifestHint
            });
            await backgroundRefreshBeforeManifest;
            assertRoomSessionEpoch(opts);
        }
        await ensureLoaded();
        assertRoomSessionEpoch(opts);
        var urlRoomId = sanitizeRoomId(opts.roomId || '');
        var urlManifestUrl = String(opts.roomManifestUrl || opts.manifestUrl || '').trim();
        var pendingApplyRoomId = sanitizeRoomId(
            getStoredItem(ROOMS_PENDING_APPLY_KEY) ||
            getStoredItem(ROOMS_PENDING_APPLY_KEY_LEGACY) ||
            ''
        );
        var pendingRequestedRoomId = sanitizeRoomId(getStoredItem(PENDING_REQUESTED_ROOM_KEY) || '');
        var installedFromUrl = null;
        var installAttempted = false;
        var installErrorMessage = '';
        var publicManifestErrorMessage = '';
        var installStatus = '';
        var hasExplicitStartupRoomRequest = !!(urlRoomId || urlManifestUrl);

        if ((!urlRoomId || !urlManifestUrl) && opts.readFromUrl !== false) {
            try {
                var params = new URLSearchParams(window.location.search || '');
                if (!urlRoomId) {
                    urlRoomId = sanitizeRoomId(params.get('room') || '');
                    if (urlRoomId) hasExplicitStartupRoomRequest = true;
                }
                if (!urlManifestUrl) {
                    urlManifestUrl = String(
                        params.get('room_manifest') ||
                        params.get('roomManifest') ||
                        params.get('room-manifest') ||
                        ''
                    ).trim();
                    if (urlManifestUrl) hasExplicitStartupRoomRequest = true;
                }
            } catch (e) {
                // ignore
            }
        }

        if (!urlRoomId && pendingRequestedRoomId) {
            urlRoomId = pendingRequestedRoomId;
        }

        if (urlRoomId) {
            setStoredItem(PENDING_REQUESTED_ROOM_KEY, urlRoomId);
        }

        var hasInstalledRoomForUrl = !!(urlRoomId && _roomsById.has(urlRoomId));
        var alreadyLoadedRoomForManifest = urlManifestUrl
            ? getAlreadyLoadedRoomForManifestRequest(urlManifestUrl, urlRoomId)
            : null;
        if (
            urlManifestUrl &&
            opts.tryManifestInstall !== false &&
            alreadyLoadedRoomForManifest &&
            roomStartupCoversRequiredApps(alreadyLoadedRoomForManifest) &&
            opts.revalidateManifest !== true &&
            (opts.preferInstalledManifest === true || isVersionedPublishedRoomManifestUrl(urlManifestUrl))
        ) {
            installedFromUrl = clone(alreadyLoadedRoomForManifest);
            installStatus = 'manifest-already-loaded';
            trace('manifest-startup:skip-versioned-reinstall', {
                roomId: String(installedFromUrl.id || ''),
                manifestUrl: urlManifestUrl
            });
        } else if (urlManifestUrl && opts.tryManifestInstall !== false) {
            installAttempted = true;
            var shouldInstallFromManifest = true;
            if (!hasInstalledRoomForUrl && opts.promptManifestInstall === true) {
                var manifestPromptText = 'This link requests room install from manifest URL:\n' +
                    urlManifestUrl + '\n\nInstall this room now?';
                if (typeof window.showStartMenuConfirm === 'function') {
                    shouldInstallFromManifest = await window.showStartMenuConfirm(manifestPromptText, {
                        title: 'Install Room From Link',
                        icon: 'programs',
                        type: 'warning',
                        confirmText: 'Install',
                        cancelText: 'Skip'
                    });
                } else {
                    shouldInstallFromManifest = window.confirm(manifestPromptText);
                }
            }

            if (shouldInstallFromManifest) {
                try {
                    installedFromUrl = await installRoomManifestFromUrl(urlManifestUrl, {
                        makeActive: false,
                        conflictMode: 'smart',
                        conflictChoice: 'replace',
                        startupRequest: true,
                        transactionalRequiredApps: true,
                        autoInstallRequired: true,
                        installPasses: ROOM_REQUIRED_INSTALL_PASSES,
                        operationContext: opts.operationContext || null,
                        operationId: String(opts.operationId || ''),
                        sessionEpoch: normalizeRoomSessionEpoch(opts.sessionEpoch)
                    });
                    assertRoomSessionEpoch(opts);
                    var installedMatchesAlreadyLoaded = !!(
                        alreadyLoadedRoomForManifest &&
                        installedFromUrl &&
                        String(installedFromUrl.id || '') === String(alreadyLoadedRoomForManifest.id || '') &&
                        roomMatchesManifestIdentity(installedFromUrl, urlManifestUrl)
                    );
                    installStatus = installedMatchesAlreadyLoaded
                        ? 'manifest-already-loaded'
                        : (hasInstalledRoomForUrl ? 'manifest-restored' : 'manifest-installed');
                    if (installedFromUrl && installedFromUrl.id && !urlRoomId) {
                        urlRoomId = sanitizeRoomId(installedFromUrl.id || '');
                        if (urlRoomId) setStoredItem(PENDING_REQUESTED_ROOM_KEY, urlRoomId);
                    }
                    if (installedFromUrl) {
                        trace('manifest-startup:resolved', { roomId: installedFromUrl.id || '', status: installStatus });
                    }
                } catch (manifestInstallError) {
                    installStatus = 'manifest-failed';
                    installErrorMessage = manifestInstallError && manifestInstallError.message ? manifestInstallError.message : 'Unknown install error';
                    if (window.showExperienceNotification) {
                        window.showExperienceNotification('Failed to install room from link: ' + installErrorMessage, '#f44336', 'white', 4200);
                    }
                }
            } else {
                installStatus = 'manifest-declined';
                if (urlRoomId) removeStoredItem(PENDING_REQUESTED_ROOM_KEY);
            }
        }

        if (!installedFromUrl && urlRoomId && !_roomsById.has(urlRoomId) && opts.tryPublishedManifest !== false) {
            installAttempted = true;
            try {
                var publishedInstallResult = await installPublishedRoomById(urlRoomId);
                assertRoomSessionEpoch(opts);
                installedFromUrl = publishedInstallResult ? publishedInstallResult.saved : null;
                installStatus = installedFromUrl ? 'published-manifest-installed' : 'published-manifest-unavailable';
                if (installedFromUrl) {
                    trace('manifest-startup:resolved', { roomId: installedFromUrl.id || urlRoomId, status: installStatus });
                }
            } catch (publishedInstallError) {
                installStatus = 'published-manifest-failed';
                publicManifestErrorMessage = publishedInstallError && publishedInstallError.message
                    ? publishedInstallError.message
                    : 'Published room manifest could not be loaded';
            }
        }

        if (!installedFromUrl && urlRoomId && !_roomsById.has(urlRoomId) && opts.tryCatalogInstall !== false) {
            installAttempted = true;
            try {
                var installResult = await suggestAndInstallMissingRoomById(urlRoomId, {
                    promptInstall: opts.promptCatalogInstall !== false
                });
                assertRoomSessionEpoch(opts);
                installedFromUrl = installResult ? installResult.saved : null;
                installStatus = installResult ? String(installResult.status || '') : '';
                if (installStatus === 'declined') {
                    removeStoredItem(PENDING_REQUESTED_ROOM_KEY);
                }
                if (installStatus === 'not-found' || installStatus === 'invalid-catalog' || installStatus === 'invalid-id') {
                    removeStoredItem(PENDING_REQUESTED_ROOM_KEY);
                }
                if (!installedFromUrl && !installErrorMessage && publicManifestErrorMessage) {
                    installErrorMessage = publicManifestErrorMessage;
                }
            } catch (installError) {
                installErrorMessage = installError && installError.message ? installError.message : 'Unknown install error';
                if (window.showExperienceNotification) {
                    window.showExperienceNotification('Failed to install requested room "' + urlRoomId + '": ' + installErrorMessage, '#f44336', 'white', 4200);
                }
            }
        }

        var selectedId = '';
        if (installedFromUrl && installedFromUrl.id && _roomsById.has(installedFromUrl.id)) {
            selectedId = installedFromUrl.id;
        } else if (urlRoomId && _roomsById.has(urlRoomId)) {
            selectedId = urlRoomId;
        } else if (pendingApplyRoomId && _roomsById.has(pendingApplyRoomId)) {
            selectedId = pendingApplyRoomId;
        } else {
            var activeId = readStoredActiveRoomId();
            var defaultId = getDefaultRoomId();
            if (activeId && _roomsById.has(activeId)) {
                selectedId = activeId;
            } else if (defaultId && _roomsById.has(defaultId)) {
                selectedId = defaultId;
            } else if (_roomsById.has(ROOM_DEFAULT_ID)) {
                selectedId = ROOM_DEFAULT_ID;
            } else {
                selectedId = Array.from(_roomsById.keys())[0] || ROOM_DEFAULT_ID;
            }
        }

        if (urlRoomId && !_roomsById.has(urlRoomId) && !(installedFromUrl && installedFromUrl.id && _roomsById.has(installedFromUrl.id))) {
            dispatchRoomEvent('roomApplyFailed', {
                roomId: urlRoomId,
                error: installErrorMessage || 'Unknown room id in URL',
                installAttempted: installAttempted
            });
            if (!opts.silentWarning && window.showExperienceNotification) {
                var warnMsg = 'Unknown room "' + urlRoomId + '". Using default room.';
                if (installAttempted) {
                    warnMsg = 'Room "' + urlRoomId + '" is not installed. Using default room.';
                    if (installErrorMessage) warnMsg += ' Install failed: ' + installErrorMessage;
                    if (installStatus === 'declined') warnMsg += ' Install was skipped.';
                    if (installStatus === 'manifest-declined') warnMsg += ' Link install was skipped.';
                    if (installStatus === 'manifest-failed') warnMsg += ' Link install failed.';
                    if (installStatus === 'published-manifest-failed') warnMsg += ' Published manifest install failed.';
                    if (installStatus === 'not-found') warnMsg += ' It was not found in App Store catalog.';
                    if (installStatus === 'invalid-catalog') warnMsg += ' Catalog entry is missing manifest URL.';
                } else {
                    warnMsg += ' Open App Store > Rooms to install it.';
                }
                window.showExperienceNotification(warnMsg, '#ff9800', 'black', 4200);
            }
        }

        var storedActiveId = readStoredActiveRoomId();
        var storedActiveRoom = storedActiveId ? (_roomsById.get(storedActiveId) || null) : null;
        if (storedActiveRoom && selectedId && storedActiveRoom.id !== selectedId && !hasExplicitStartupRoomRequest) {
            var lockConfig = getRoomLockConfig(storedActiveRoom);
            if (lockConfig.blockRoomSwitch) {
                selectedId = storedActiveRoom.id;
                removeStoredItem(PENDING_REQUESTED_ROOM_KEY);
                if (!opts.silentWarning && window.showExperienceNotification) {
                    window.showExperienceNotification('Room switch blocked by active room lock.', '#ff9800', 'black', 3000);
                }
            }
        }

        var room = _roomsById.get(selectedId) || null;
        var requiredAppsEnsured = !!(
            room &&
            (!room.apps || !Array.isArray(room.apps.requiredManifestUrls) || room.apps.requiredManifestUrls.length === 0)
        );
        if (
            room &&
            installedFromUrl &&
            String(installedFromUrl.id || '') === String(room.id || '')
        ) {
            requiredAppsEnsured = true;
        }
        if (room && !requiredAppsEnsured && (hasExplicitStartupRoomRequest || opts.autoInstallRequired === true)) {
            try {
                var requiredAppsResult = await ensureRequiredAppsWithRetry(room, {
                    autoInstallRequired: true,
                    installPasses: ROOM_REQUIRED_INSTALL_PASSES,
                    deferRegistryMirror: true,
                    operationContext: opts.operationContext || null,
                    sessionEpoch: normalizeRoomSessionEpoch(opts.sessionEpoch)
                });
                assertRoomSessionEpoch(opts);
                requiredAppsEnsured = !!(requiredAppsResult && requiredAppsResult.complete);
            } catch (requiredError) {
                if (!opts.silentWarning && window.showExperienceNotification) {
                    window.showExperienceNotification(
                        'Room startup apps could not be installed: ' +
                            (requiredError && requiredError.message ? requiredError.message : 'unknown error'),
                        '#ff9800',
                        'black',
                        4200
                    );
                }
            }
        }

        if (opts.deferApply === true) {
            assertRoomSessionEpoch(opts);
            if (
                room &&
                (!urlManifestUrl || requiredAppsEnsured) &&
                ((urlRoomId && room.id === urlRoomId) || (installedFromUrl && room.id === installedFromUrl.id))
            ) {
                removeStoredItem(PENDING_REQUESTED_ROOM_KEY);
            }
            return room ? clone(room) : null;
        }

        setActiveRoomId(selectedId);
        _activeRoom = room;
        _activeIconPack = room ? normalizeIconPack(room.iconPack) : null;
        updateStartMenuRoomLabel(_activeRoom);

        if (room) {
            setStoredItem('coc_selected_system', room.compatSystemId);
            markRoomAppearanceCustomized(room, 'room-boot:' + room.id);
            await withRoomBrandingPersistenceSuppressed(async function () {
                applyBranding(room);
                applyThemeFromRoom(room);
                if (typeof window.applyThemeChromeStyle === 'function') {
                    var bootThemeShared = room.theme && room.theme.shared && typeof room.theme.shared === 'object'
                        ? room.theme.shared
                        : {};
                    window.applyThemeChromeStyle(bootThemeShared.chromeStyle || '');
                }
                applyIconPackFromRoom(room);
                applySoundPackFromRoom(room);
                await applyRoomRuntimeState(room);
            });
            // Restored taskbar entries may already be using default icons.
            if (typeof window.updateStaticMenuIcons === 'function') {
                try { window.updateStaticMenuIcons(); } catch (e) { /* ignore icon refresh failures */ }
            }
            if (typeof window.rebuildInstalledAppsSubmenu === 'function') {
                try { window.rebuildInstalledAppsSubmenu(); } catch (e3) { /* ignore */ }
            }
            if (typeof window.refreshAppManagerList === 'function') {
                try { window.refreshAppManagerList(); } catch (e4) { /* ignore */ }
            }
            if (typeof window.reloadDesktopIconsForSystem === 'function') {
                try { window.reloadDesktopIconsForSystem(); } catch (e5) { /* ignore */ }
            }
            queueRoomAppMaintenance(room, {
                silentRepair: true,
                autoInstallRequired: opts.autoInstallRequired === true || hasExplicitStartupRoomRequest,
                promptRequiredApps: opts.promptRequiredApps === true,
                requiredAppsEnsured: requiredAppsEnsured,
                skipAppRepair: requiredAppsEnsured && hasExplicitStartupRoomRequest,
                delayMs: 240
            });
        }

        if (room && !opts.skipEvent) {
            dispatchRoomEvent('roomApplied', {
                roomId: room.id,
                room: clone(room),
                source: 'boot'
            });
        }

        if (getStoredItem(ROOMS_PENDING_APPLY_KEY)) {
            removeStoredItem(ROOMS_PENDING_APPLY_KEY);
        }
        if (getStoredItem(ROOMS_PENDING_APPLY_KEY_LEGACY)) {
            removeStoredItem(ROOMS_PENDING_APPLY_KEY_LEGACY);
        }

        if (
            room &&
            (!urlManifestUrl || requiredAppsEnsured) &&
            ((urlRoomId && room.id === urlRoomId) || (installedFromUrl && room.id === installedFromUrl.id))
        ) {
            removeStoredItem(PENDING_REQUESTED_ROOM_KEY);
        }
        if (room && !urlManifestUrl && (!urlRoomId || room.id === urlRoomId)) {
            consumeRoomManifestStartupUrl(room.id);
        } else if (
            room &&
            urlManifestUrl &&
            installedFromUrl &&
            room.id === installedFromUrl.id &&
            requiredAppsEnsured
        ) {
            consumeRoomManifestStartupUrl(room.id);
        } else if (room && urlManifestUrl && installedFromUrl && room.id === installedFromUrl.id) {
            trace('manifest-startup:kept-for-retry', {
                roomId: String(room.id || ''),
                manifestUrl: urlManifestUrl
            });
        }

        return room ? clone(room) : null;
        } finally {
            finishManifestStartup();
            flushDeferredBackgroundRoomRefresh();
        }
    }

    function setFieldValue(fieldId, value) {
        var el = document.getElementById(fieldId);
        if (!el) return;
        el.value = String(value === null || value === undefined ? '' : value);
    }

    function getFieldValue(fieldId) {
        var el = document.getElementById(fieldId);
        if (!el) return '';
        return String(el.value || '').trim();
    }

    function setCheckboxValue(fieldId, isChecked) {
        var el = document.getElementById(fieldId);
        if (!el) return;
        el.checked = !!isChecked;
    }

    function getCheckboxValue(fieldId, defaultValue) {
        var el = document.getElementById(fieldId);
        if (!el) return !!defaultValue;
        return !!el.checked;
    }

    function getRoomManagerInstalledApps() {
        if (window.VellumAppRegistry && typeof window.VellumAppRegistry.list === 'function') {
            return window.VellumAppRegistry.list({ refresh: true, notify: false }).filter(function (app) {
                return app && app.id && app.manifestUrl;
            });
        }
        if (typeof window.getInstalledApps !== 'function') return [];
        var apps = window.getInstalledApps() || [];
        if (!Array.isArray(apps)) return [];
        return apps.filter(function (app) {
            return app && typeof app === 'object' && app.id && app.manifestUrl;
        });
    }

    function setRoomManagerValidationMessage(fieldId, message, mode) {
        var el = document.getElementById(fieldId);
        if (!el) return;
        el.textContent = String(message || '').trim();
        el.classList.remove('rm-validation-warn');
        el.classList.remove('rm-validation-ok');
        if (mode === 'warn') el.classList.add('rm-validation-warn');
        if (mode === 'ok') el.classList.add('rm-validation-ok');
    }

    function clearRoomManagerValidationMessages() {
        setRoomManagerValidationMessage('roomManagerValidationGeneral', '', '');
        setRoomManagerValidationMessage('roomManagerValidationApps', '', '');
        setRoomManagerValidationMessage('roomManagerValidationStartup', '', '');
        setRoomManagerValidationMessage('roomManagerValidationBranding', '', '');
        setRoomManagerValidationMessage('roomManagerValidationTheme', '', '');
        setRoomManagerValidationMessage('roomManagerValidationIconPack', '', '');
        setRoomManagerValidationMessage('roomManagerValidationSoundPack', '', '');
        setRoomManagerValidationMessage('roomManagerValidationPolicy', '', '');
        setRoomManagerValidationMessage('roomManagerValidationIntegrity', '', '');
    }

    function getRoomManagerSelectedRoom() {
        var roomId = String(_roomManagerState.selectedId || '').trim();
        return roomId ? (_roomsById.get(roomId) || null) : null;
    }

    function isRoomManagerPanelOpen() {
        var panel = document.getElementById('roomManagerPanel');
        if (!panel || !panel.classList || !panel.classList.contains('open')) return false;
        if (panel.classList.contains('minimized')) return false;
        if (panel.style && String(panel.style.display || '').toLowerCase() === 'none') return false;
        return true;
    }

    function buildRoomManagerDraftSnapshot(room) {
        try {
            return JSON.stringify(room || null);
        } catch (e) {
            return '';
        }
    }

    function getRoomManagerDirtySections() {
        var dirty = _roomManagerState.dirtySections || {};
        return Object.keys(ROOM_MANAGER_TAB_LABELS).filter(function (key) {
            return !!dirty[key];
        });
    }

    function hasRoomManagerDirtySections() {
        return getRoomManagerDirtySections().length > 0;
    }

    function setRoomManagerButtonDisabled(fieldId, disabled) {
        var el = document.getElementById(fieldId);
        if (!el) return;
        el.disabled = !!disabled;
    }

    function setTextContentById(fieldId, value) {
        var el = document.getElementById(fieldId);
        if (!el) return;
        el.textContent = String(value || '');
    }

    function collectRoomPublishAssetRefs(node, pathParts, refs) {
        if (!node || typeof node !== 'object') return refs;
        if (Array.isArray(node)) {
            for (var i = 0; i < node.length; i += 1) {
                collectRoomPublishAssetRefs(node[i], pathParts.concat(String(i)), refs);
            }
            return refs;
        }
        Object.keys(node).forEach(function (key) {
            var value = node[key];
            var nextPath = pathParts.concat(key);
            if (key === 'basePath') return;
            if (typeof value === 'string' && shouldAttemptPublishAssetRef(value, key) && !isExternalHttpUrl(value)) {
                refs.push({
                    role: nextPath.join('.'),
                    ref: value
                });
            } else if (value && typeof value === 'object') {
                collectRoomPublishAssetRefs(value, nextPath, refs);
            }
        });
        return refs;
    }

    function summarizeCurrentRoomSnapshot(snapshot) {
        var room = snapshot && typeof snapshot === 'object' ? snapshot : null;
        if (!room) {
            return {
                title: 'No active room snapshot available.',
                counts: '',
                assets: ''
            };
        }
        var apps = normalizeExplicitRoomApps(room.apps || {});
        var desktopIcons = room.desktopLayout && Array.isArray(room.desktopLayout.icons) ? room.desktopLayout.icons.length : 0;
        var startupItems = Array.isArray(room.startupList) ? room.startupList.length : 0;
        var branding = normalizeBranding(room.branding || {});
        var brandingBits = [];
        if (branding.browserTitle) brandingBits.push('title');
        if (branding.favicon) brandingBits.push('favicon');
        if (branding.startIcon) brandingBits.push('start icon');
        if (branding.splashImage) brandingBits.push('splash');
        if (branding.systemIcon) brandingBits.push('system icon');
        var hasTheme = !!(room.theme && typeof room.theme === 'object');
        var hasIconPack = !!(room.iconPack && room.iconPack.mapping && Object.keys(room.iconPack.mapping).length);
        var soundCount = room.soundPack && room.soundPack.events ? Object.keys(room.soundPack.events).length : 0;
        var assetRefs = collectRoomPublishAssetRefs({
            branding: room.branding,
            theme: room.theme,
            iconPack: room.iconPack,
            soundPack: room.soundPack,
            desktopLayout: room.desktopLayout
        }, [], []);

        return {
            title: 'Active room: ' + (room.name || room.id || 'Room') + ' (' + (room.id || 'unknown') + ') | System: ' + (room.compatSystemId || 'coc-4e'),
            counts: apps.enabledManifestUrls.length + ' app manifests, ' +
                apps.requiredManifestUrls.length + ' required, ' +
                desktopIcons + ' desktop icons, ' +
                startupItems + ' startup items',
            assets: 'Snapshot includes ' +
                (brandingBits.length ? ('branding ' + brandingBits.join(', ')) : 'no custom branding') +
                ', ' + (hasTheme ? 'theme/wallpaper' : 'no theme') +
                ', ' + (hasIconPack ? 'icon pack' : 'no icon pack') +
                ', ' + (soundCount ? (soundCount + ' sound events') : 'no sound pack') +
                '. ' + assetRefs.length + ' local/private asset references will be copied on publish.'
        };
    }

    async function refreshRoomManagerSnapshotSummary() {
        setTextContentById('roomManagerSnapshotStatus', 'Capturing active room snapshot...');
        setTextContentById('roomManagerSnapshotCounts', '');
        setTextContentById('roomManagerSnapshotAssets', '');
        try {
            var snapshot = await captureCurrentRoomSnapshot({
                captureTheme: true,
                captureSound: true
            });
            var summary = summarizeCurrentRoomSnapshot(snapshot);
            setTextContentById('roomManagerSnapshotStatus', summary.title);
            setTextContentById('roomManagerSnapshotCounts', summary.counts);
            setTextContentById('roomManagerSnapshotAssets', summary.assets);
            setRoomManagerButtonDisabled('roomManagerPublishCurrent', !snapshot || !snapshot.id);
            setRoomManagerButtonDisabled('roomManagerPublishManifestServer', !snapshot || !snapshot.id);
            return snapshot;
        } catch (e) {
            setTextContentById('roomManagerSnapshotStatus', e && e.message ? ('Snapshot failed: ' + e.message) : 'Snapshot failed.');
            setTextContentById('roomManagerSnapshotCounts', '');
            setTextContentById('roomManagerSnapshotAssets', '');
            setRoomManagerButtonDisabled('roomManagerPublishCurrent', true);
            setRoomManagerButtonDisabled('roomManagerPublishManifestServer', true);
            return null;
        }
    }

    function renderRoomManagerOverviewStatus() {
        var el = document.getElementById('roomManagerOverviewStatus');
        if (!el) return;
        var selectedRoom = getRoomManagerSelectedRoom();
        var ownerLabel = getRoomsOwnerLabel();
        if (!selectedRoom) {
            el.textContent = ownerLabel + ' | No saved room selected.';
            return;
        }
        var parts = [];
        parts.push(ownerLabel);
        parts.push(selectedRoom.id === getActiveRoomId() ? 'Active room' : 'Not active');
        parts.push(selectedRoom.id === getDefaultRoomId() ? 'Default for this user' : 'Not default');
        if (selectedRoom.updatedAt) parts.push('Updated ' + selectedRoom.updatedAt);
        if (selectedRoom.sourceManifestUrl) parts.push('Manifest ' + selectedRoom.sourceManifestUrl);
        el.textContent = parts.join(' | ');
    }

    function updateRoomManagerOwnerLabels() {
        var subtitle = document.querySelector('#roomManagerPanel .rm-sidebar-subtitle');
        if (subtitle) subtitle.textContent = getRoomsOwnerLabel();
    }

    function updateRoomManagerTabs() {
        var panel = document.getElementById('roomManagerPanel');
        if (!panel) return;
        var activeTab = _roomManagerState.activeTab || 'overview';
        if (!ROOM_MANAGER_TAB_LABELS[activeTab]) activeTab = 'overview';
        panel.classList.toggle('rm-publish-mode', activeTab === 'share');
        panel.classList.toggle('rm-advanced-mode', activeTab !== 'share');

        panel.querySelectorAll('[data-rm-tab]').forEach(function (btn) {
            var tab = String(btn.getAttribute('data-rm-tab') || '').trim();
            var isActive = tab === activeTab;
            btn.classList.toggle('is-active', isActive);
            btn.classList.toggle('is-dirty', !!(_roomManagerState.dirtySections && _roomManagerState.dirtySections[tab]));
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
        });

        panel.querySelectorAll('[data-rm-panel]').forEach(function (section) {
            var tab = String(section.getAttribute('data-rm-panel') || '').trim();
            var isActive = tab === activeTab;
            section.classList.toggle('is-active', isActive);
            section.hidden = !isActive;
        });
    }

    function setRoomManagerActiveTab(tabName) {
        var tab = String(tabName || '').trim();
        if (!ROOM_MANAGER_TAB_LABELS[tab]) tab = 'overview';
        _roomManagerState.activeTab = tab;
        updateRoomManagerTabs();
        if (tab === 'share') {
            refreshRoomManagerSnapshotSummary().catch(function () {});
        }
    }

    function updateRoomManagerDraftChrome() {
        var selectedRoom = getRoomManagerSelectedRoom();
        var draft = _roomManagerState.draftRoom || selectedRoom || null;
        var dirtySections = getRoomManagerDirtySections();
        var stateEl = document.getElementById('roomManagerDraftState');
        var dirtyEl = document.getElementById('roomManagerDirtyTabs');
        var hasSelectedRoom = !!selectedRoom;

        if (stateEl) {
            if (!draft) {
                stateEl.textContent = 'No room selected';
            } else if (dirtySections.length) {
                stateEl.textContent = 'Unsaved draft: ' + (draft.name || selectedRoom.name || draft.id || 'Room');
            } else {
                stateEl.textContent = 'Saved: ' + (draft.name || selectedRoom.name || draft.id || 'Room');
            }
        }
        if (dirtyEl) {
            dirtyEl.textContent = dirtySections.length
                ? ('Dirty: ' + dirtySections.map(function (key) { return ROOM_MANAGER_TAB_LABELS[key] || key; }).join(', '))
                : '';
        }

        setRoomManagerButtonDisabled('roomManagerSaveDraft', !hasSelectedRoom);
        setRoomManagerButtonDisabled('roomManagerApply', !hasSelectedRoom);
        setRoomManagerButtonDisabled('roomManagerDiscardDraft', !hasSelectedRoom || !dirtySections.length);
        setRoomManagerButtonDisabled('roomManagerDuplicate', !hasSelectedRoom);
        setRoomManagerButtonDisabled('roomManagerDelete', !hasSelectedRoom);
        setRoomManagerButtonDisabled('roomManagerSetDefaultUser', !hasSelectedRoom);
        setRoomManagerButtonDisabled('roomManagerExport', !hasSelectedRoom || !!dirtySections.length);
        setRoomManagerButtonDisabled('roomManagerExportManifest', !hasSelectedRoom || !!dirtySections.length);
        setRoomManagerButtonDisabled('roomManagerShareSaveDraft', !hasSelectedRoom || !dirtySections.length);
        setRoomManagerButtonDisabled('roomManagerPublishCurrent', !getActiveRoomId());
        setRoomManagerButtonDisabled('roomManagerPublishManifestServer', !getActiveRoomId());
        setRoomManagerButtonDisabled('roomManagerShareSetup', !hasSelectedRoom || !!dirtySections.length);
        renderRoomManagerOverviewStatus();
        renderRoomManagerShareWizard(draft);
        updateRoomManagerTabs();
    }

    function markRoomManagerDirty(sectionName) {
        var section = String(sectionName || '').trim() || 'overview';
        if (!ROOM_MANAGER_TAB_LABELS[section]) section = 'overview';
        if (!_roomManagerState.dirtySections || typeof _roomManagerState.dirtySections !== 'object') {
            _roomManagerState.dirtySections = {};
        }
        _roomManagerState.dirtySections[section] = true;
        updateRoomManagerDraftChrome();
    }

    function clearRoomManagerDirtyState() {
        _roomManagerState.dirtySections = {};
        updateRoomManagerDraftChrome();
    }

    function getRoomManagerSectionForElement(target) {
        if (!target) return 'overview';
        var tabPanel = target.closest ? target.closest('[data-rm-panel]') : null;
        if (tabPanel) {
            var tab = String(tabPanel.getAttribute('data-rm-panel') || '').trim();
            if (ROOM_MANAGER_TAB_LABELS[tab]) return tab;
        }
        var id = String(target.id || '').trim();
        if (/^roomManagerLock|^roomManagerPerm/.test(id)) return 'policy';
        if (/^roomManagerIcon|^roomManagerSound/.test(id)) return 'appearance';
        if (/^roomManagerName|^roomManagerVersion|^roomManagerCompatSystem/.test(id)) return 'overview';
        if (target.classList && (target.classList.contains('rm-app-enabled') || target.classList.contains('rm-app-required'))) return 'apps';
        return 'overview';
    }

    function setRoomManagerDraftFromRoom(room, options) {
        var opts = options || {};
        var selectedRoom = room && typeof room === 'object' ? clone(room) : null;
        _roomManagerState.selectedRoomId = selectedRoom ? String(selectedRoom.id || '') : '';
        _roomManagerState.draftRoom = selectedRoom;
        _roomManagerState.lastSavedSnapshot = buildRoomManagerDraftSnapshot(selectedRoom);
        _roomManagerState.validation = null;
        _roomManagerState.dirtySections = {};
        _roomManagerState.startupCaptured = false;
        if (!opts.skipRender) {
            setRoomManagerEditorFromRoom(selectedRoom);
        }
        updateRoomManagerDraftChrome();
    }

    function resetRoomManagerDraftFromSelected() {
        setRoomManagerDraftFromRoom(getRoomManagerSelectedRoom());
    }

    function collectKnownCompatSystemIds(preferred) {
        var out = [];
        var seen = {};
        var add = function (value) {
            var id = String(value || '').trim();
            if (!id) return;
            if (seen[id]) return;
            seen[id] = true;
            out.push(id);
        };

        add(preferred);
        add(getStoredItem('coc_selected_system') || '');
        add('coc-4e');
        add('sw-ksp');
        add('coc-7e-1920');

        _roomsById.forEach(function (room) {
            if (room && room.compatSystemId) add(room.compatSystemId);
        });

        return out.sort(function (a, b) {
            return String(a).localeCompare(String(b));
        });
    }

    function renderRoomManagerCompatSystemOptions(selectedValue) {
        var select = document.getElementById('roomManagerCompatSystem');
        if (!select) return;
        var selected = String(selectedValue || '').trim() || (getStoredItem('coc_selected_system') || 'coc-4e');
        var options = collectKnownCompatSystemIds(selected);
        if (options.indexOf(selected) === -1) options.unshift(selected);

        var html = '';
        options.forEach(function (id) {
            var label = ROOM_COMPAT_LABELS[id] || id;
            html += '<option value="' + escapeHtml(id) + '">' + escapeHtml(label) + '</option>';
        });
        select.innerHTML = html;
        select.value = selected;
    }

    function renderRoomManagerAppsPicker(room) {
        var container = document.getElementById('roomManagerAppsPicker');
        if (!container) return;

        var selectedRoom = room && typeof room === 'object' ? room : null;
        var enabled = (selectedRoom && selectedRoom.apps && Array.isArray(selectedRoom.apps.enabledManifestUrls)) ? selectedRoom.apps.enabledManifestUrls : [];
        var required = (selectedRoom && selectedRoom.apps && Array.isArray(selectedRoom.apps.requiredManifestUrls)) ? selectedRoom.apps.requiredManifestUrls : [];

        var enabledSet = {};
        var requiredSet = {};
        enabled.forEach(function (url) {
            var key = normalizeManifestUrl(url);
            if (key) enabledSet[key] = String(url || '').trim();
        });
        required.forEach(function (url) {
            var key = normalizeManifestUrl(url);
            if (key) requiredSet[key] = String(url || '').trim();
        });

        var installedApps = getRoomManagerInstalledApps().slice().sort(function (a, b) {
            return String(a.name || a.id).localeCompare(String(b.name || b.id));
        });

        var knownByNormalized = {};
        installedApps.forEach(function (app) {
            knownByNormalized[normalizeManifestUrl(app.manifestUrl)] = true;
        });

        var extras = {};
        Object.keys(enabledSet).forEach(function (key) {
            if (!knownByNormalized[key]) extras[key] = enabledSet[key];
        });
        Object.keys(requiredSet).forEach(function (key) {
            if (!knownByNormalized[key]) extras[key] = requiredSet[key];
        });

        var html = '<div class="rm-app-row rm-app-header"><span>App</span><span>Enabled</span><span>Required</span></div>';

        installedApps.forEach(function (app) {
            var manifestUrl = String(app.manifestUrl || '').trim();
            if (!manifestUrl) return;
            var key = normalizeManifestUrl(manifestUrl);
            var enabledChecked = enabledSet[key] ? ' checked' : '';
            var requiredChecked = requiredSet[key] ? ' checked' : '';

            html += '<div class="rm-app-row" data-manifest-url="' + escapeHtml(manifestUrl) + '">' +
                '<div><div class="rm-app-name">' + escapeHtml(app.name || app.id) + '</div>' +
                '<div class="rm-app-sub">' + escapeHtml(manifestUrl) + '</div></div>' +
                '<input type="checkbox" class="rm-app-enabled" data-rm-field="enabled" data-manifest-url="' + escapeHtml(manifestUrl) + '"' + enabledChecked + '>' +
                '<input type="checkbox" class="rm-app-required" data-rm-field="required" data-manifest-url="' + escapeHtml(manifestUrl) + '"' + requiredChecked + '>' +
            '</div>';
        });

        var extraList = Object.keys(extras).map(function (key) { return extras[key]; });
        if (extraList.length > 0) {
            html += '<div class="rm-picker-group-title">Custom Manifest URLs</div>';
            extraList.sort().forEach(function (url) {
                var key = normalizeManifestUrl(url);
                var enabledChecked = enabledSet[key] ? ' checked' : '';
                var requiredChecked = requiredSet[key] ? ' checked' : '';
                html += '<div class="rm-app-row" data-manifest-url="' + escapeHtml(url) + '">' +
                    '<div><div class="rm-app-name">' + escapeHtml(url) + '</div></div>' +
                    '<input type="checkbox" class="rm-app-enabled" data-rm-field="enabled" data-manifest-url="' + escapeHtml(url) + '"' + enabledChecked + '>' +
                    '<input type="checkbox" class="rm-app-required" data-rm-field="required" data-manifest-url="' + escapeHtml(url) + '"' + requiredChecked + '>' +
                '</div>';
            });
        }

        container.innerHTML = html;
    }

    function renderRoomManagerStartupSummary(room) {
        var summaryEl = document.getElementById('roomManagerStartupSummary');
        if (!summaryEl) return;

        var selectedRoom = (room && typeof room === 'object') ? room : null;
        var setupList = readCurrentStartupList();
        var setupPolicy = readCurrentStartupPolicy(selectedRoom && selectedRoom.startupPolicy ? selectedRoom.startupPolicy : null);
        var savedList = selectedRoom && Array.isArray(selectedRoom.startupList)
            ? normalizeStartupList(selectedRoom.startupList)
            : [];
        var savedPolicy = selectedRoom && selectedRoom.startupPolicy
            ? normalizeStartupPolicy(selectedRoom.startupPolicy)
            : null;

        var previewSetup = setupList.slice(0, 3).join(', ');
        if (setupList.length > 3) previewSetup += ', ...';
        if (!previewSetup) previewSetup = 'none';

        var text = 'Current Setup: ' + setupList.length + ' startup item(s) [' + previewSetup + '], policy ' +
            (setupPolicy.enabled ? 'enabled' : 'disabled') +
            ', stagger ' + setupPolicy.staggerMs + 'ms, retries ' + setupPolicy.maxRetries +
            ', timeout ' + setupPolicy.itemTimeoutMs + 'ms, max ' + setupPolicy.maxItems + '.';

        if (selectedRoom) {
            var previewSaved = savedList.slice(0, 3).join(', ');
            if (savedList.length > 3) previewSaved += ', ...';
            if (!previewSaved) previewSaved = 'none';
            text += ' Draft room: ' + savedList.length + ' item(s) [' + previewSaved + ']';
            if (savedPolicy) {
                text += ', policy ' + (savedPolicy.enabled ? 'enabled' : 'disabled') +
                    ', stagger ' + savedPolicy.staggerMs + 'ms.';
            }
        }

        summaryEl.textContent = text;
    }

    function renderRoomManagerBrandingSummary(room) {
        var summaryEl = document.getElementById('roomManagerBrandingSummary');
        if (!summaryEl) return;

        var draftRoom = (room && typeof room === 'object') ? room : null;
        var selectedRoom = getRoomManagerSelectedRoom();
        var setupBranding = normalizeBranding(captureBrandingForRoom(getFieldValue('roomManagerName') || 'Room'));
        var savedBranding = normalizeBranding(selectedRoom && selectedRoom.branding ? selectedRoom.branding : null);
        var draftBranding = normalizeBranding(draftRoom && draftRoom.branding ? draftRoom.branding : null);

        var setupParts = [];
        if (setupBranding.browserTitle) setupParts.push('title');
        if (setupBranding.favicon) setupParts.push('favicon');
        if (setupBranding.startIcon) setupParts.push('start icon');
        if (setupBranding.splashImage) setupParts.push('splash');
        if (setupBranding.systemIcon) setupParts.push('system icon');

        var savedParts = [];
        if (savedBranding.browserTitle) savedParts.push('title');
        if (savedBranding.favicon) savedParts.push('favicon');
        if (savedBranding.startIcon) savedParts.push('start icon');
        if (savedBranding.splashImage) savedParts.push('splash');
        if (savedBranding.systemIcon) savedParts.push('system icon');

        var draftParts = [];
        if (draftBranding.browserTitle) draftParts.push('title');
        if (draftBranding.favicon) draftParts.push('favicon');
        if (draftBranding.startIcon) draftParts.push('start icon');
        if (draftBranding.splashImage) draftParts.push('splash');
        if (draftBranding.systemIcon) draftParts.push('system icon');

        summaryEl.textContent =
            'Current desktop branding: ' + (setupParts.length ? setupParts.join(', ') : 'none') +
            '. Saved in room: ' + (savedParts.length ? savedParts.join(', ') : 'none') +
            '. Draft: ' + (draftParts.length ? draftParts.join(', ') : 'none') + '.';
    }

    function renderRoomManagerThemeSummary(room) {
        var summaryEl = document.getElementById('roomManagerThemeSummary');
        if (!summaryEl) return;

        var draftRoom = (room && typeof room === 'object') ? room : null;
        var selectedRoom = getRoomManagerSelectedRoom();
        var setupTheme = normalizeThemePayload(captureThemeForRoom(getFieldValue('roomManagerName') || 'Room'));
        var savedTheme = normalizeThemePayload(selectedRoom && selectedRoom.theme ? selectedRoom.theme : null);
        var draftTheme = normalizeThemePayload(draftRoom && draftRoom.theme ? draftRoom.theme : null);
        var setupModes = setupTheme && setupTheme.modes ? Object.keys(setupTheme.modes).join(', ') : '';
        var savedModes = savedTheme && savedTheme.modes ? Object.keys(savedTheme.modes).join(', ') : '';
        var draftModes = draftTheme && draftTheme.modes ? Object.keys(draftTheme.modes).join(', ') : '';

        summaryEl.textContent =
            'Current desktop theme: ' + (setupTheme ? 'present' : 'none') +
            (setupModes ? (' (' + setupModes + ')') : '') +
            '. Saved in room: ' + (savedTheme ? 'present' : 'none') +
            (savedModes ? (' (' + savedModes + ')') : '') +
            '. Draft: ' + (draftTheme ? 'present' : 'none') +
            (draftModes ? (' (' + draftModes + ')') : '') + '.';
    }

    function describeRoomManagerAppearance(room) {
        var selectedRoom = (room && typeof room === 'object') ? room : {};
        var branding = normalizeBranding(selectedRoom.branding || null);
        var theme = normalizeThemePayload(selectedRoom.theme || null);
        var iconPack = normalizeIconPack(selectedRoom.iconPack || null);
        var soundPack = normalizeSoundPack(selectedRoom.soundPack || null);

        var brandingParts = [];
        if (branding.browserTitle) brandingParts.push('title');
        if (branding.favicon) brandingParts.push('favicon');
        if (branding.startIcon) brandingParts.push('start icon');
        if (branding.splashImage) brandingParts.push('splash');
        if (branding.systemIcon) brandingParts.push('system icon');

        var themeText = theme ? 'present' : 'none';
        if (theme && theme.modes && typeof theme.modes === 'object') {
            var modes = Object.keys(theme.modes);
            if (modes.length) themeText += ' (' + modes.join(', ') + ')';
        }

        var iconCount = iconPack && iconPack.mapping && typeof iconPack.mapping === 'object'
            ? Object.keys(iconPack.mapping).length
            : 0;
        var soundCount = soundPack && soundPack.events && typeof soundPack.events === 'object'
            ? Object.keys(soundPack.events).length
            : 0;

        return 'Branding: ' + (brandingParts.length ? brandingParts.join(', ') : 'none') +
            '. Theme: ' + themeText +
            '. Icons: ' + iconCount +
            '. Sounds: ' + soundCount + '.';
    }

    function buildCurrentAppearanceSnapshotRoom(roomName) {
        var name = String(roomName || getFieldValue('roomManagerName') || 'Room').trim() || 'Room';
        return {
            name: name,
            branding: normalizeBranding(captureBrandingForRoom(name)),
            theme: normalizeThemePayload(captureThemeForRoom(name)),
            iconPack: normalizeIconPack(captureIconPackForRoom()),
            soundPack: normalizeSoundPack(captureSoundPackForRoom())
        };
    }

    function renderRoomManagerAppearanceSummary(draftInput) {
        var savedEl = document.getElementById('roomManagerSavedSummary');
        var currentEl = document.getElementById('roomManagerCurrentSummary');
        var draftEl = document.getElementById('roomManagerDraftSummary');
        if (!savedEl && !currentEl && !draftEl) return;

        var savedRoom = getRoomManagerSelectedRoom();
        var draftRoom = (draftInput && typeof draftInput === 'object')
            ? draftInput
            : (_roomManagerState.draftRoom || savedRoom || null);
        var currentRoom = buildCurrentAppearanceSnapshotRoom(draftRoom && draftRoom.name ? draftRoom.name : '');

        if (savedEl) savedEl.textContent = savedRoom ? describeRoomManagerAppearance(savedRoom) : 'No saved room selected.';
        if (currentEl) currentEl.textContent = describeRoomManagerAppearance(currentRoom);
        if (draftEl) draftEl.textContent = draftRoom ? describeRoomManagerAppearance(draftRoom) : 'No draft.';
    }

    function buildRoomManagerIconMappingRowHtml(keyInput, valueInput) {
        var key = String(keyInput || '').trim();
        var value = String(valueInput || '').trim();
        return '<div class="rm-icon-row">' +
            '<input type="text" class="rm-input rm-icon-key" placeholder="Icon key (chat, settings, ...)" value="' + escapeHtml(key) + '">' +
            '<input type="text" class="rm-input rm-icon-path" placeholder="icons/path/icon.svg" value="' + escapeHtml(value) + '">' +
            '<button type="button" class="taskbar-settings-btn taskbar-settings-btn-secondary rm-mini-btn" data-rm-pick-source="server" data-rm-pick-row-path="1" data-rm-pick-kind="image">Server</button>' +
            '<button type="button" class="taskbar-settings-btn taskbar-settings-btn-secondary rm-mini-btn" data-rm-pick-source="vfs" data-rm-pick-row-path="1" data-rm-pick-kind="image">VFS</button>' +
            '<button type="button" class="taskbar-settings-btn taskbar-settings-btn-danger rm-icon-remove" data-rm-remove-icon-row="1" title="Remove">&times;</button>' +
        '</div>';
    }

    function renderRoomManagerIconMappings(iconPack) {
        var container = document.getElementById('roomManagerIconMappings');
        if (!container) return;

        var pack = (iconPack && typeof iconPack === 'object') ? iconPack : {};
        var mapping = (pack.mapping && typeof pack.mapping === 'object') ? pack.mapping : {};
        var keys = Object.keys(mapping);
        if (keys.length === 0) keys = [''];

        var html = '';
        keys.forEach(function (key) {
            var value = key ? String(mapping[key] || '').trim() : '';
            html += buildRoomManagerIconMappingRowHtml(key, value);
        });

        container.innerHTML = html;
    }

    function renderRoomManagerSoundEvents(soundPack) {
        var container = document.getElementById('roomManagerSoundEvents');
        if (!container) return;

        var pack = (soundPack && typeof soundPack === 'object') ? soundPack : {};
        var events = (pack.events && typeof pack.events === 'object') ? pack.events : {};

        var html = '';
        ROOM_SOUND_EVENTS.forEach(function (eventName) {
            var inputId = 'roomManagerSound_' + eventName;
            html += '<div class="rm-sound-row">' +
                '<label class="rm-label" for="' + inputId + '">' + escapeHtml(eventName) + '</label>' +
                '<input id="' + inputId + '" type="text" class="rm-input rm-sound-path" value="' + escapeHtml(events[eventName] || '') + '" placeholder="sounds/' + escapeHtml(eventName) + '.mp3">' +
                '<button type="button" class="taskbar-settings-btn taskbar-settings-btn-secondary rm-mini-btn" data-rm-pick-source="server" data-rm-pick-target="' + inputId + '" data-rm-pick-kind="audio">Server</button>' +
                '<button type="button" class="taskbar-settings-btn taskbar-settings-btn-secondary rm-mini-btn" data-rm-pick-source="vfs" data-rm-pick-target="' + inputId + '" data-rm-pick-kind="audio">VFS</button>' +
                '<button type="button" class="taskbar-settings-btn taskbar-settings-btn-secondary rm-mini-btn" data-rm-pick-source="local" data-rm-pick-target="' + inputId + '" data-rm-pick-kind="audio">Local</button>' +
            '</div>';
        });

        container.innerHTML = html;
    }

    function collectLockConfigFromEditor(existingLock) {
        var fallback = normalizeRoomLock(existingLock || null);
        return normalizeRoomLock({
            mode: getFieldValue('roomManagerLockMode') || fallback.mode,
            blockRoomSwitch: getCheckboxValue('roomManagerLockSwitch', fallback.blockRoomSwitch),
            blockAppInstall: getCheckboxValue('roomManagerLockInstall', fallback.blockAppInstall),
            blockAppUninstall: getCheckboxValue('roomManagerLockUninstall', fallback.blockAppUninstall),
            blockAppUpdate: getCheckboxValue('roomManagerLockUpdate', fallback.blockAppUpdate),
            blockAppearanceSettings: getCheckboxValue('roomManagerLockAppearance', fallback.blockAppearanceSettings),
            strictIntegrity: getCheckboxValue('roomManagerLockStrictIntegrity', fallback.strictIntegrity)
        });
    }

    function collectPermissionsFromEditor(existingPermissions) {
        var fallback = normalizeRoomPermissions(existingPermissions || null);
        return normalizeRoomPermissions({
            chat: getCheckboxValue('roomManagerPermChat', fallback.chat),
            media: getCheckboxValue('roomManagerPermMedia', fallback.media),
            upload: getCheckboxValue('roomManagerPermUpload', fallback.upload),
            filesystem: getCheckboxValue('roomManagerPermFilesystem', fallback.filesystem),
            network: getCheckboxValue('roomManagerPermNetwork', fallback.network)
        });
    }

    function renderRoomManagerIntegrityInfo(integrityInput) {
        var infoEl = document.getElementById('roomManagerIntegrityInfo');
        if (!infoEl) return;
        var integrity = normalizeRoomIntegrity(integrityInput || {});
        var parts = [];
        if (integrity.manifestSha256) parts.push('manifest hash: ' + integrity.manifestSha256.slice(0, 12) + '...');
        if (integrity.roomSha256) parts.push('room hash: ' + integrity.roomSha256.slice(0, 12) + '...');
        if (integrity.verification) parts.push('state: ' + integrity.verification);
        if (integrity.verifiedAt) parts.push('verified: ' + integrity.verifiedAt);
        infoEl.textContent = parts.length ? parts.join(' | ') : 'No integrity metadata stored.';
    }

    function collectIntegrityFromEditor(existingIntegrity) {
        var fallback = normalizeRoomIntegrity(existingIntegrity || null);
        return normalizeRoomIntegrity({
            algorithm: fallback.algorithm || 'SHA-256',
            manifestSha256: fallback.manifestSha256 || '',
            roomSha256: fallback.roomSha256 || '',
            manifestUrl: fallback.manifestUrl || '',
            signer: fallback.signer || '',
            signature: fallback.signature || '',
            verifiedAt: fallback.verifiedAt || '',
            verification: fallback.verification || ''
        });
    }

    function setRoomManagerEditorFromRoom(room) {
        var selectedRoom = room && typeof room === 'object' ? room : null;
        var iconPack = selectedRoom && selectedRoom.iconPack && typeof selectedRoom.iconPack === 'object' ? selectedRoom.iconPack : null;
        var soundPack = selectedRoom && selectedRoom.soundPack && typeof selectedRoom.soundPack === 'object' ? selectedRoom.soundPack : null;
        var lockConfig = normalizeRoomLock(selectedRoom && selectedRoom.lock ? selectedRoom.lock : null);
        var permissions = normalizeRoomPermissions(selectedRoom && selectedRoom.permissions ? selectedRoom.permissions : null);
        var integrity = normalizeRoomIntegrity(selectedRoom && selectedRoom.integrity ? selectedRoom.integrity : null);

        _roomManagerState.isRendering = true;
        try {
            setFieldValue('roomManagerName', selectedRoom ? selectedRoom.name || '' : '');
            setFieldValue('roomManagerVersion', selectedRoom ? selectedRoom.version || '1.0' : '1.0');
            renderRoomManagerCompatSystemOptions(selectedRoom ? selectedRoom.compatSystemId || '' : (getStoredItem('coc_selected_system') || 'coc-4e'));

            setFieldValue('roomManagerIconBasePath', iconPack && iconPack.basePath ? iconPack.basePath : '');

            setFieldValue('roomManagerLockMode', lockConfig.mode);
            setCheckboxValue('roomManagerLockSwitch', lockConfig.blockRoomSwitch);
            setCheckboxValue('roomManagerLockInstall', lockConfig.blockAppInstall);
            setCheckboxValue('roomManagerLockUninstall', lockConfig.blockAppUninstall);
            setCheckboxValue('roomManagerLockUpdate', lockConfig.blockAppUpdate);
            setCheckboxValue('roomManagerLockAppearance', lockConfig.blockAppearanceSettings);
            setCheckboxValue('roomManagerLockStrictIntegrity', lockConfig.strictIntegrity);

            setCheckboxValue('roomManagerPermChat', permissions.chat);
            setCheckboxValue('roomManagerPermMedia', permissions.media);
            setCheckboxValue('roomManagerPermUpload', permissions.upload);
            setCheckboxValue('roomManagerPermFilesystem', permissions.filesystem);
            setCheckboxValue('roomManagerPermNetwork', permissions.network);
            renderRoomManagerIntegrityInfo(integrity);

            renderRoomManagerAppsPicker(selectedRoom);
            renderRoomManagerStartupSummary(selectedRoom);
            renderRoomManagerBrandingSummary(selectedRoom);
            renderRoomManagerThemeSummary(selectedRoom);
            renderRoomManagerAppearanceSummary(selectedRoom);
            renderRoomManagerIconMappings(iconPack);
            renderRoomManagerSoundEvents(soundPack);
            setRoomManagerShareManifestUrl(selectedRoom ? getSuggestedManifestUrlForRoom(selectedRoom) : '', selectedRoom);
            setFieldValue('roomManagerShareRelativeLink', '');
            setRoomManagerShareOutput('');
            clearRoomManagerValidationMessages();
            renderRoomManagerWallpaperDebug(selectedRoom);
            renderRoomManagerShareWizard(selectedRoom);
        } finally {
            _roomManagerState.isRendering = false;
        }
        previewRoomDraftValidation();
        updateRoomManagerDraftChrome();
    }

    function collectCheckedValues(selector, attributeName) {
        var out = [];
        var nodes = document.querySelectorAll(selector);
        nodes.forEach(function (node) {
            if (!node || !node.checked) return;
            var value = String(node.getAttribute(attributeName) || '').trim();
            if (!value) return;
            out.push(value);
        });
        return normalizeStringArray(out);
    }

    function hasRoomManagerAppsPickerControls() {
        var picker = document.getElementById('roomManagerAppsPicker');
        if (!picker || typeof picker.querySelector !== 'function') return false;
        return !!picker.querySelector('.rm-app-enabled, .rm-app-required');
    }

    function getRoomManagerAppsFallback(existingRoom) {
        var selectedRoom = getRoomManagerSelectedRoom();
        var appsDirty = !!(_roomManagerState.dirtySections && _roomManagerState.dirtySections.apps);
        if (appsDirty && existingRoom && existingRoom.apps) return existingRoom.apps;
        if (selectedRoom && selectedRoom.apps) return selectedRoom.apps;
        if (existingRoom && existingRoom.apps) return existingRoom.apps;
        return null;
    }

    function collectRoomManagerAppsFromEditor(existingRoom) {
        var fallbackApps = normalizeExplicitRoomApps(getRoomManagerAppsFallback(existingRoom));
        if (!hasRoomManagerAppsPickerControls()) {
            return fallbackApps;
        }
        var collectedApps = normalizeExplicitRoomApps({
            enabledManifestUrls: collectCheckedValues('#roomManagerAppsPicker .rm-app-enabled', 'data-manifest-url'),
            requiredManifestUrls: collectCheckedValues('#roomManagerAppsPicker .rm-app-required', 'data-manifest-url')
        });
        return collectedApps;
    }

    function hasStartupManagerTouchedSelectedRoom() {
        var touchedAt = 0;
        try {
            touchedAt = Number(window.__vellumStartupSettingsTouchedAt || 0) || 0;
        } catch (e) {
            touchedAt = 0;
        }
        if (!(touchedAt > 0)) return false;
        var touchedRoomId = '';
        try {
            touchedRoomId = sanitizeRoomId(window.__vellumStartupSettingsTouchedRoomId || '');
        } catch (e2) {
            touchedRoomId = '';
        }
        var selectedRoom = getRoomManagerSelectedRoom();
        var selectedId = sanitizeRoomId(selectedRoom && selectedRoom.id || _roomManagerState.selectedId || getActiveRoomId() || '');
        if (touchedRoomId && selectedId && touchedRoomId !== selectedId) return false;
        return true;
    }

    function getRoomManagerIconPackFallback(existingRoom) {
        var selectedRoom = getRoomManagerSelectedRoom();
        var appearanceDirty = !!(_roomManagerState.dirtySections && _roomManagerState.dirtySections.appearance);
        if (appearanceDirty && existingRoom && Object.prototype.hasOwnProperty.call(existingRoom, 'iconPack')) {
            return existingRoom.iconPack;
        }
        if (selectedRoom && selectedRoom.iconPack) return selectedRoom.iconPack;
        if (existingRoom && existingRoom.iconPack) return existingRoom.iconPack;
        return null;
    }

    function collectIconPackFromEditor(fallbackIconPack) {
        var basePath = getFieldValue('roomManagerIconBasePath');
        var mapping = {};
        var rows = document.querySelectorAll('#roomManagerIconMappings .rm-icon-row');
        rows.forEach(function (row) {
            var keyEl = row.querySelector('.rm-icon-key');
            var pathEl = row.querySelector('.rm-icon-path');
            var key = keyEl ? String(keyEl.value || '').trim() : '';
            var path = pathEl ? String(pathEl.value || '').trim() : '';
            if (!key || !path) return;
            mapping[key] = path;
        });
        if (!basePath && Object.keys(mapping).length === 0) return normalizeIconPack(fallbackIconPack);
        return {
            basePath: basePath,
            mapping: mapping
        };
    }

    function collectSoundPackFromEditor(fallbackSoundPack) {
        var events = {};
        ROOM_SOUND_EVENTS.forEach(function (eventName) {
            var value = getFieldValue('roomManagerSound_' + eventName);
            if (!value) return;
            events[eventName] = value;
        });
        if (Object.keys(events).length === 0) return normalizeSoundPack(fallbackSoundPack);
        return { events: events };
    }

    function buildBrandingFromEditor(existingRoom) {
        if (existingRoom && existingRoom.branding && typeof existingRoom.branding === 'object') {
            return normalizeBranding(existingRoom.branding);
        }
        return {};
    }

    function buildThemeFromEditor(existingRoom, roomName) {
        if (existingRoom && existingRoom.theme) {
            return normalizeRoomThemeWallpaperForRoom(existingRoom.theme, existingRoom);
        }
        return null;
    }

    function validateRoomDraft(draft) {
        var errors = [];
        var warnings = [];
        var sectionErrors = {
            general: [],
            apps: [],
            startup: [],
            branding: [],
            theme: [],
            iconPack: [],
            soundPack: [],
            policy: [],
            integrity: []
        };
        var sectionWarnings = {
            general: [],
            apps: [],
            startup: [],
            branding: [],
            theme: [],
            iconPack: [],
            soundPack: [],
            policy: [],
            integrity: []
        };
        if (!draft || typeof draft !== 'object') {
            return { ok: false, errors: ['Room draft is empty.'], warnings: [], sectionErrors: sectionErrors, sectionWarnings: sectionWarnings };
        }

        if (!String(draft.name || '').trim()) {
            errors.push('Room name is required.');
            sectionErrors.general.push('Room name is required.');
        }
        if (!String(draft.compatSystemId || '').trim()) {
            errors.push('Compat system is required.');
            sectionErrors.general.push('Compat system is required.');
        }
        if (!String(draft.version || '').trim()) {
            errors.push('Version is required.');
            sectionErrors.general.push('Version is required.');
        }
        if (!/^[0-9]+(?:\.[0-9]+)*(?:[-+a-zA-Z0-9.]*)?$/.test(String(draft.version || '').trim())) {
            sectionWarnings.general.push('Version format is unusual. Expected values like 1.0 or 2.22.');
        }

        var apps = (draft.apps && typeof draft.apps === 'object') ? draft.apps : { enabledManifestUrls: [], requiredManifestUrls: [] };
        var enabled = normalizeStringArray(apps.enabledManifestUrls || []);
        var required = normalizeStringArray(apps.requiredManifestUrls || []);
        var enabledSet = {};
        enabled.forEach(function (url) { enabledSet[normalizeManifestUrl(url)] = true; });
        required.forEach(function (url) {
            var key = normalizeManifestUrl(url);
            if (!enabledSet[key]) {
                enabled.push(url);
                enabledSet[key] = true;
                var warnText = 'Required app added to enabled list: ' + url;
                warnings.push(warnText);
                sectionWarnings.apps.push(warnText);
            }
        });
        if (enabled.length === 0) {
            sectionWarnings.apps.push('No apps enabled. Room may load with minimal menu entries.');
        }

        draft.apps = {
            enabledManifestUrls: normalizeStringArray(enabled),
            requiredManifestUrls: required
        };
        draft.startupList = normalizeStartupList(draft.startupList || []);
        if (!Array.isArray(draft.startupList) || draft.startupList.length === 0) {
            sectionWarnings.startup.push('No startup entries selected.');
        }

        var branding = (draft.branding && typeof draft.branding === 'object') ? draft.branding : {};
        ['favicon', 'startIcon', 'splashImage', 'systemIcon'].forEach(function (key) {
            var val = String(branding[key] || '').trim();
            if (val && val.indexOf(' ') !== -1 && val.indexOf('data:') !== 0) {
                sectionWarnings.branding.push(key + ' path contains spaces; verify this path resolves correctly.');
            }
        });
        if (!draft.theme) {
            sectionWarnings.theme.push('No theme override stored for this room.');
        }

        var iconPack = (draft.iconPack && typeof draft.iconPack === 'object') ? draft.iconPack : null;
        if (iconPack && iconPack.mapping && typeof iconPack.mapping === 'object') {
            Object.keys(iconPack.mapping).forEach(function (key) {
                if (!String(key || '').trim()) {
                    sectionWarnings.iconPack.push('Empty icon mapping key was ignored.');
                }
            });
        }

        var soundPack = (draft.soundPack && typeof draft.soundPack === 'object') ? draft.soundPack : null;
        if (soundPack && soundPack.events && typeof soundPack.events === 'object') {
            Object.keys(soundPack.events).forEach(function (eventName) {
                var path = String(soundPack.events[eventName] || '').trim();
                if (path && path.indexOf(' ') !== -1 && path.indexOf('data:') !== 0) {
                    sectionWarnings.soundPack.push(eventName + ' sound path contains spaces; verify it resolves correctly.');
                }
            });
        }

        draft.lock = normalizeRoomLock(draft.lock);
        if (ROOM_LOCK_MODES.indexOf(draft.lock.mode) === -1) {
            sectionErrors.policy.push('Invalid lock mode.');
            errors.push('Invalid lock mode.');
        }

        draft.permissions = normalizeRoomPermissions(draft.permissions);
        var disabledCapabilities = ROOM_CAPABILITIES.filter(function (capability) {
            return !draft.permissions[capability];
        });
        if (disabledCapabilities.length === ROOM_CAPABILITIES.length) {
            sectionWarnings.policy.push('All room capabilities are disabled. Apps may appear broken.');
        }
        if (draft.lock.mode === 'hard' && disabledCapabilities.length > 0) {
            sectionWarnings.policy.push('Hard lock with disabled capabilities: ' + disabledCapabilities.join(', '));
        }

        draft.startupPolicy = normalizeStartupPolicy(draft.startupPolicy);
        if (draft.startupPolicy.staggerMs > 8000) {
            sectionWarnings.policy.push('Startup stagger is very high and may feel slow.');
        }
        if (draft.startupPolicy.maxItems < draft.startupList.length) {
            sectionWarnings.policy.push('Startup list exceeds max items; extra entries will be ignored.');
        }

        draft.integrity = normalizeRoomIntegrity(draft.integrity);
        if (draft.integrity.manifestSha256 && !String(draft.sourceManifestUrl || draft.integrity.manifestUrl || '').trim()) {
            sectionWarnings.integrity.push('Manifest hash exists but no manifest URL is stored.');
        }
        if (!draft.integrity.manifestSha256 && draft.lock.strictIntegrity) {
            sectionWarnings.integrity.push('Strict integrity is enabled, but no manifest hash is stored.');
        }

        return {
            ok: errors.length === 0,
            errors: errors,
            warnings: warnings,
            sectionErrors: sectionErrors,
            sectionWarnings: sectionWarnings
        };
    }

    function buildRoomDraftFromEditor(existingRoom) {
        var base = clone(existingRoom || {});
        if (!base || typeof base !== 'object') base = {};

        var draft = clone(base);
        draft.name = getFieldValue('roomManagerName') || (draft.name || 'Room');
        draft.version = getFieldValue('roomManagerVersion') || (draft.version || '1.0');
        draft.compatSystemId = getFieldValue('roomManagerCompatSystem') || (draft.compatSystemId || getStoredItem('coc_selected_system') || 'coc-4e');

        draft.apps = collectRoomManagerAppsFromEditor(draft);
        var useCapturedStartup = !!_roomManagerState.startupCaptured || hasStartupManagerTouchedSelectedRoom();
        draft.startupList = useCapturedStartup
            ? readCurrentStartupList()
            : ((existingRoom && Array.isArray(existingRoom.startupList))
                ? normalizeStartupList(existingRoom.startupList)
                : readCurrentStartupList());

        draft.branding = buildBrandingFromEditor(draft);
        draft.theme = buildThemeFromEditor(existingRoom || null, draft.name);
        draft.iconPack = collectIconPackFromEditor(getRoomManagerIconPackFallback(draft));
        draft.soundPack = collectSoundPackFromEditor(draft.soundPack);
        draft.lock = collectLockConfigFromEditor(existingRoom && existingRoom.lock ? existingRoom.lock : null);
        draft.permissions = collectPermissionsFromEditor(existingRoom && existingRoom.permissions ? existingRoom.permissions : null);
        draft.startupPolicy = useCapturedStartup
            ? readCurrentStartupPolicy(existingRoom && existingRoom.startupPolicy ? existingRoom.startupPolicy : null)
            : resolveStartupPolicyForRoomDraft(existingRoom && existingRoom.startupPolicy ? existingRoom.startupPolicy : null);
        draft.integrity = collectIntegrityFromEditor(existingRoom && existingRoom.integrity ? existingRoom.integrity : null);

        return draft;
    }

    function captureCurrentAppearanceIntoRoomDraft() {
        syncRoomManagerDraftFromEditor('', { markDirty: false });
        var selectedRoom = getRoomManagerSelectedRoom();
        var draft = clone(_roomManagerState.draftRoom || selectedRoom || {});
        if (!draft || typeof draft !== 'object') draft = {};
        if (selectedRoom) {
            draft.id = selectedRoom.id;
            draft.createdAt = selectedRoom.createdAt || draft.createdAt || nowIso();
        }
        draft.name = String(draft.name || getFieldValue('roomManagerName') || 'Room').trim() || 'Room';
        draft.branding = normalizeBranding(captureBrandingForRoom(draft.name));
        draft.theme = normalizeRoomThemeWallpaperForRoom(captureThemeForRoom(draft.name), draft);
        draft.iconPack = normalizeIconPack(captureIconPackForRoom());
        draft.soundPack = normalizeSoundPack(captureSoundPackForRoom());

        _roomManagerState.draftRoom = draft;
        markRoomManagerDirty('appearance');
        setRoomManagerEditorFromRoom(draft);
        roomStatus('Captured current appearance into draft. Save or Apply to persist it.', false);
    }

    function captureCurrentStartupIntoRoomDraft() {
        syncRoomManagerDraftFromEditor('', { markDirty: false });
        var selectedRoom = getRoomManagerSelectedRoom();
        var draft = clone(_roomManagerState.draftRoom || selectedRoom || {});
        if (!draft || typeof draft !== 'object') draft = {};
        if (selectedRoom) {
            draft.id = selectedRoom.id;
            draft.createdAt = selectedRoom.createdAt || draft.createdAt || nowIso();
        }
        draft.startupList = readCurrentStartupList();
        draft.startupPolicy = readCurrentStartupPolicy(draft.startupPolicy || null);
        _roomManagerState.startupCaptured = true;
        _roomManagerState.draftRoom = draft;

        var validation = validateRoomDraft(draft);
        _roomManagerState.validation = validation;
        applyRoomDraftValidationState(draft, validation, { suppressStatus: true });
        renderRoomManagerStartupSummary(draft);
        markRoomManagerDirty('apps');
    }

    function inferAssetMimeType(pathInput, kindInput, fallbackMime) {
        var fallback = String(fallbackMime || '').trim();
        if (fallback) return fallback;
        var kind = String(kindInput || '').trim().toLowerCase();
        var path = String(pathInput || '').trim().split('?')[0].split('#')[0].toLowerCase();
        if (path.endsWith('.svg')) return 'image/svg+xml';
        if (path.endsWith('.png')) return 'image/png';
        if (path.endsWith('.ico')) return 'image/x-icon';
        if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return 'image/jpeg';
        if (path.endsWith('.gif')) return 'image/gif';
        if (path.endsWith('.webp')) return 'image/webp';
        if (path.endsWith('.avif')) return 'image/avif';
        if (path.endsWith('.mp3')) return 'audio/mpeg';
        if (path.endsWith('.wav')) return 'audio/wav';
        if (path.endsWith('.ogg')) return 'audio/ogg';
        if (path.endsWith('.m4a')) return 'audio/mp4';
        if (path.endsWith('.flac')) return 'audio/flac';
        if (kind === 'audio') return 'audio/mpeg';
        return 'image/png';
    }

    function bytesToBase64(bytesInput) {
        if (!bytesInput) return '';
        var bytes = bytesInput;
        if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
        if (ArrayBuffer.isView(bytes)) bytes = new Uint8Array(bytes.buffer, bytes.byteOffset || 0, bytes.byteLength || 0);
        if (!(bytes instanceof Uint8Array)) return '';
        var binary = '';
        var chunkSize = 0x8000;
        for (var i = 0; i < bytes.length; i += chunkSize) {
            var chunk = bytes.subarray(i, i + chunkSize);
            binary += String.fromCharCode.apply(null, chunk);
        }
        return btoa(binary);
    }

    async function contentToDataUrl(content, mimeType) {
        var mime = String(mimeType || '').trim() || 'application/octet-stream';
        if (content === undefined || content === null) return '';

        if (typeof content === 'string') {
            var text = String(content).trim();
            if (!text) return '';
            if (text.indexOf('data:') === 0) return text;
            var compact = text.replace(/\s+/g, '');
            if (/^[A-Za-z0-9+/]+=*$/.test(compact) && compact.length % 4 === 0) {
                return 'data:' + mime + ';base64,' + compact;
            }
            var utf8Bytes = new TextEncoder().encode(text);
            return 'data:' + mime + ';base64,' + bytesToBase64(utf8Bytes);
        }

        if (content instanceof ArrayBuffer || ArrayBuffer.isView(content)) {
            var encoded = bytesToBase64(content);
            return encoded ? ('data:' + mime + ';base64,' + encoded) : '';
        }

        if (typeof Blob !== 'undefined' && content instanceof Blob) {
            try {
                var blobBuffer = await content.arrayBuffer();
                var encodedBlob = bytesToBase64(blobBuffer);
                return encodedBlob ? ('data:' + mime + ';base64,' + encodedBlob) : '';
            } catch (e) {
                return '';
            }
        }
        return '';
    }

    async function buildRoomAssetValueFromPicker(sourceMode, pickerResult, kind) {
        var source = String(sourceMode || '').trim().toLowerCase();
        var result = (pickerResult && typeof pickerResult === 'object') ? pickerResult : {};
        var pickedPath = String(result.path || result.filename || '').trim();
        var mime = inferAssetMimeType(pickedPath, kind, result.mimeType || '');

        if (source === 'server') {
            var publicUrl = buildPublicRoomManifestUrlFromServerPath(pickedPath);
            if (publicUrl) return publicUrl;
            var normalizedPath = normalizeBrandingAssetPath(pickedPath);
            if (normalizedPath && (/^(https?:)?\/\//i.test(normalizedPath) || normalizedPath.charAt(0) === '/' || normalizedPath.indexOf('icons/') === 0)) {
                return normalizedPath;
            }
        }

        var dataUrl = await contentToDataUrl(result.content, mime);
        if (dataUrl) return dataUrl;
        return pickedPath;
    }

    function extractThemeSettingsCandidate(rawPayload) {
        if (!rawPayload || typeof rawPayload !== 'object') return null;
        if (rawPayload.settings && typeof rawPayload.settings === 'object') {
            return rawPayload.settings;
        }
        if (rawPayload.payload && typeof rawPayload.payload === 'object') {
            if (rawPayload.payload.settings && typeof rawPayload.payload.settings === 'object') {
                return rawPayload.payload.settings;
            }
            return rawPayload.payload;
        }
        if (rawPayload.room && rawPayload.room.theme && typeof rawPayload.room.theme === 'object') {
            return rawPayload.room.theme;
        }
        return rawPayload;
    }

    function looksLikeThemeSettings(candidate) {
        if (!candidate || typeof candidate !== 'object') return false;
        return !!(
            candidate.shared ||
            candidate.modes ||
            candidate.modePolicy ||
            candidate.darkMode !== undefined ||
            candidate.taskbarSettings ||
            candidate.windowTopSettings ||
            candidate.mousePointerSettings ||
            candidate.fontSettings ||
            candidate.colorSettings ||
            candidate.wallpaperSettings ||
            candidate.screensaverSettings ||
            candidate.iconSizePreset
        );
    }

    async function pickRoomManagerAsset(source, targetInputId, kind) {
        var sourceMode = String(source || '').trim().toLowerCase();
        var targetId = String(targetInputId || '').trim();
        if (!targetId) return;

        if (sourceMode === 'server') {
            if (typeof window.showServerOpenDialog !== 'function') {
                throw new Error('Server file dialog is unavailable.');
            }
            var result = await window.showServerOpenDialog({ binary: true, recentApp: 'room-assets' });
            if (!result || !result.loaded) return;
            setFieldValue(targetId, await buildRoomAssetValueFromPicker('server', result, kind));
            return;
        }

        if (sourceMode === 'vfs') {
            if (typeof window.showVfsOpenDialog !== 'function') {
                throw new Error('VFS file dialog is unavailable.');
            }
            var vfsResult = await window.showVfsOpenDialog({ recentApp: 'room-assets' });
            if (!vfsResult || !vfsResult.loaded) return;
            setFieldValue(targetId, await buildRoomAssetValueFromPicker('vfs', vfsResult, kind));
            return;
        }

        if (sourceMode === 'local') {
            var picker = document.getElementById('roomManagerLocalAssetPicker');
            if (!picker) throw new Error('Local file picker is unavailable.');
            var accept = (String(kind || '').toLowerCase() === 'audio') ? 'audio/*' : 'image/*';
            picker.value = '';
            picker.setAttribute('accept', accept);

            await new Promise(function (resolve) {
                var onChange = function () {
                    var file = picker.files && picker.files.length ? picker.files[0] : null;
                    picker.removeEventListener('change', onChange);
                    if (!file) {
                        resolve();
                        return;
                    }
                    var reader = new FileReader();
                    reader.onload = function (ev) {
                        setFieldValue(targetId, String(ev.target && ev.target.result ? ev.target.result : '').trim());
                        resolve();
                    };
                    reader.onerror = function () {
                        resolve();
                    };
                    reader.readAsDataURL(file);
                };
                picker.addEventListener('change', onChange);
                picker.click();
            });
        }
    }

    function setRoomManagerFieldInvalid(fieldId, isInvalid) {
        var el = document.getElementById(fieldId);
        if (!el) return;
        if (isInvalid) {
            el.classList.add('rm-input-invalid');
        } else {
            el.classList.remove('rm-input-invalid');
        }
    }

    function applyRoomDraftValidationState(draft, validation, options) {
        var opts = options || {};
        setRoomManagerFieldInvalid('roomManagerName', !String((draft && draft.name) || '').trim());
        setRoomManagerFieldInvalid('roomManagerVersion', !String((draft && draft.version) || '').trim());
        setRoomManagerFieldInvalid('roomManagerCompatSystem', !String((draft && draft.compatSystemId) || '').trim());

        var sectionErrors = (validation && validation.sectionErrors) ? validation.sectionErrors : {};
        var sectionWarnings = (validation && validation.sectionWarnings) ? validation.sectionWarnings : {};

        setRoomManagerValidationMessage(
            'roomManagerValidationGeneral',
            (sectionErrors.general || []).join(' | ') || (validation && validation.ok ? 'General settings look good.' : ''),
            (sectionErrors.general || []).length ? '' : ((validation && validation.ok) ? 'ok' : '')
        );
        setRoomManagerValidationMessage('roomManagerValidationApps', (sectionErrors.apps || []).join(' | ') || (sectionWarnings.apps || []).join(' | '), (sectionErrors.apps || []).length ? '' : ((sectionWarnings.apps || []).length ? 'warn' : ''));
        setRoomManagerValidationMessage('roomManagerValidationStartup', (sectionErrors.startup || []).join(' | ') || (sectionWarnings.startup || []).join(' | '), (sectionErrors.startup || []).length ? '' : ((sectionWarnings.startup || []).length ? 'warn' : ''));
        setRoomManagerValidationMessage('roomManagerValidationBranding', (sectionErrors.branding || []).join(' | ') || (sectionWarnings.branding || []).join(' | '), (sectionErrors.branding || []).length ? '' : ((sectionWarnings.branding || []).length ? 'warn' : ''));
        setRoomManagerValidationMessage('roomManagerValidationTheme', (sectionErrors.theme || []).join(' | ') || (sectionWarnings.theme || []).join(' | '), (sectionErrors.theme || []).length ? '' : ((sectionWarnings.theme || []).length ? 'warn' : ''));
        setRoomManagerValidationMessage('roomManagerValidationIconPack', (sectionErrors.iconPack || []).join(' | ') || (sectionWarnings.iconPack || []).join(' | '), (sectionErrors.iconPack || []).length ? '' : ((sectionWarnings.iconPack || []).length ? 'warn' : ''));
        setRoomManagerValidationMessage('roomManagerValidationSoundPack', (sectionErrors.soundPack || []).join(' | ') || (sectionWarnings.soundPack || []).join(' | '), (sectionErrors.soundPack || []).length ? '' : ((sectionWarnings.soundPack || []).length ? 'warn' : ''));
        setRoomManagerValidationMessage('roomManagerValidationPolicy', (sectionErrors.policy || []).join(' | ') || (sectionWarnings.policy || []).join(' | '), (sectionErrors.policy || []).length ? '' : ((sectionWarnings.policy || []).length ? 'warn' : ''));
        setRoomManagerValidationMessage('roomManagerValidationIntegrity', (sectionErrors.integrity || []).join(' | ') || (sectionWarnings.integrity || []).join(' | '), (sectionErrors.integrity || []).length ? '' : ((sectionWarnings.integrity || []).length ? 'warn' : ''));

        if (opts.suppressStatus) return;
        if (validation && validation.errors && validation.errors.length) {
            roomStatus('Validation failed: ' + validation.errors.join(' | '), true);
            return;
        }
        if (validation && validation.warnings && validation.warnings.length) {
            roomStatus('Validation warnings: ' + validation.warnings.join(' | '), false);
        }
    }

    function syncRoomManagerDraftFromEditor(sectionName, options) {
        if (_roomManagerState.isRendering) {
            return _roomManagerState.draftRoom || getRoomManagerSelectedRoom() || null;
        }
        var opts = options || {};
        var selectedRoom = getRoomManagerSelectedRoom();
        if (!selectedRoom && !_roomManagerState.draftRoom && !opts.allowNewDraft) {
            _roomManagerState.draftRoom = null;
            _roomManagerState.validation = null;
            clearRoomManagerValidationMessages();
            renderRoomManagerAppearanceSummary(null);
            renderRoomManagerWallpaperDebug(null);
            updateRoomManagerDraftChrome();
            return null;
        }
        var baseRoom = _roomManagerState.draftRoom || selectedRoom || {};
        var draft = buildRoomDraftFromEditor(baseRoom);
        if (selectedRoom) {
            draft.id = selectedRoom.id;
            draft.createdAt = selectedRoom.createdAt || draft.createdAt || nowIso();
            draft.sourceManifestUrl = selectedRoom.sourceManifestUrl || draft.sourceManifestUrl || '';
        }
        _roomManagerState.draftRoom = draft;

        var validation = validateRoomDraft(draft);
        _roomManagerState.validation = validation;
        applyRoomDraftValidationState(draft, validation, { suppressStatus: true });

        if (sectionName && opts.markDirty !== false) {
            markRoomManagerDirty(sectionName);
        } else {
            updateRoomManagerDraftChrome();
        }
        renderRoomManagerBrandingSummary(draft);
        renderRoomManagerThemeSummary(draft);
        renderRoomManagerAppearanceSummary(draft);
        renderRoomManagerWallpaperDebug(draft);
        return draft;
    }

    function previewRoomDraftValidation() {
        syncRoomManagerDraftFromEditor('', { markDirty: false });
    }

    function roomStatus(message, isError) {
        var el = document.getElementById('roomManagerStatus');
        if (!el) return;
        el.textContent = message || '';
        el.classList.toggle('rm-status-error', !!isError);
        el.classList.toggle('rm-status-ok', !isError);
    }

    function setRoomManagerShareOutput(text) {
        var el = document.getElementById('roomManagerShareOutput');
        if (!el) return;
        el.value = String(text || '');
    }

    function setRoomManagerShareStatus(fieldId, message, mode) {
        var el = document.getElementById(fieldId);
        if (!el) return;
        el.textContent = String(message || '');
        el.classList.remove('rm-validation-warn');
        el.classList.remove('rm-validation-ok');
        if (mode === 'warn' || mode === 'error') el.classList.add('rm-validation-warn');
        if (mode === 'ok') el.classList.add('rm-validation-ok');
    }

    function setRoomManagerShareStepState(fieldId, state) {
        var el = document.getElementById(fieldId);
        if (!el) return;
        el.classList.remove('is-disabled');
        el.classList.remove('is-warning');
        el.classList.remove('is-ready');
        if (state) el.classList.add(state);
    }

    function setRoomManagerShareManifestUrl(value, room) {
        var el = document.getElementById('roomManagerShareManifestUrl');
        if (!el) return;
        el.value = String(value || '');
        if (room && room.id) {
            el.setAttribute('data-room-id', sanitizeRoomId(room.id || ''));
        } else {
            el.removeAttribute('data-room-id');
        }
        el.removeAttribute('data-user-edited');
    }

    function ensureRoomManagerShareManifestDefault(room) {
        var el = document.getElementById('roomManagerShareManifestUrl');
        if (!el || !room || !room.id) return;
        var roomId = sanitizeRoomId(room.id || '');
        if (el.getAttribute('data-room-id') !== roomId) {
            setRoomManagerShareManifestUrl(getSuggestedManifestUrlForRoom(room), room);
        }
    }

    function getRoomManagerShareManifestUrl(room) {
        var el = document.getElementById('roomManagerShareManifestUrl');
        var fieldValue = getFieldValue('roomManagerShareManifestUrl');
        if (fieldValue) return fieldValue;
        if (el && el.getAttribute('data-user-edited') === '1') return '';
        return getSuggestedManifestUrlForRoom(room);
    }

    function getRoomManagerPlayerLink() {
        return getFieldValue('roomManagerShareRelativeLink');
    }

    function buildRoomManagerPlayerShare(room, manifestUrl) {
        var share = buildRoomShareSetup(room, manifestUrl);
        var playerLink = share.directManifestUrl || share.relativeShareUrl || share.relativeShareQuery || '';
        return {
            share: share,
            playerLink: playerLink
        };
    }

    function renderRoomManagerShareWizard(roomInput) {
        var selectedRoom = getRoomManagerSelectedRoom();
        var activeRoom = _roomsById.get(getActiveRoomId()) || selectedRoom || null;
        var room = roomInput && typeof roomInput === 'object' ? roomInput : (activeRoom || selectedRoom);
        var hasRoom = !!room;
        var dirty = false;
        if (hasRoom) ensureRoomManagerShareManifestDefault(room || selectedRoom);

        var manifestUrl = hasRoom ? getRoomManagerShareManifestUrl(room || selectedRoom) : '';
        var playerLink = hasRoom ? getRoomManagerPlayerLink() : '';
        var canShare = hasRoom && !dirty;
        var canGenerate = canShare && !!manifestUrl;
        var canCopy = canShare && !!playerLink;

        setRoomManagerButtonDisabled('roomManagerShareSaveDraft', !hasRoom || !dirty);
        setRoomManagerButtonDisabled('roomManagerPublishManifestServer', !canShare);
        setRoomManagerButtonDisabled('roomManagerShareSetup', !canGenerate);
        setRoomManagerButtonDisabled('roomManagerCopyRelativeShare', !canCopy);

        if (!hasRoom) {
            setRoomManagerShareStatus('roomManagerShareSaveStatus', 'No active room is available to publish.', 'warn');
            setRoomManagerShareStatus('roomManagerShareManifestStatus', 'Publishing is disabled until a room is active.', 'warn');
            setRoomManagerShareStatus('roomManagerShareLinkStatus', 'Publish the active room to generate a player link.', 'warn');
            setRoomManagerShareStepState('roomManagerShareSaveStep', 'is-disabled');
            setRoomManagerShareStepState('roomManagerSharePublishStep', 'is-disabled');
            setRoomManagerShareStepState('roomManagerShareCopyStep', 'is-disabled');
            return;
        }

        if (dirty) {
            setRoomManagerShareStatus('roomManagerShareSaveStatus', 'Unsaved changes: save this room before sharing.', 'warn');
            setRoomManagerShareStatus('roomManagerShareManifestStatus', 'Save changes before publishing or generating a player link.', 'warn');
            setRoomManagerShareStatus('roomManagerShareLinkStatus', 'Copy is disabled until the current draft is saved.', 'warn');
            setRoomManagerShareStepState('roomManagerShareSaveStep', 'is-warning');
            setRoomManagerShareStepState('roomManagerSharePublishStep', 'is-disabled');
            setRoomManagerShareStepState('roomManagerShareCopyStep', 'is-disabled');
            return;
        }

        setRoomManagerShareStatus('roomManagerShareSaveStatus', 'Publish captures the active room automatically. Manual save is not required.', 'ok');
        setRoomManagerShareStatus(
            'roomManagerShareManifestStatus',
            manifestUrl ? ('Using manifest URL: ' + manifestUrl) : 'Publish Current Room creates a versioned public manifest.',
            manifestUrl ? 'ok' : 'warn'
        );
        setRoomManagerShareStatus(
            'roomManagerShareLinkStatus',
            playerLink ? 'Player link is ready. It points at a versioned manifest.' : 'Publish Current Room to generate and copy a player link.',
            playerLink ? 'ok' : ''
        );
        setRoomManagerShareStepState('roomManagerShareSaveStep', 'is-ready');
        setRoomManagerShareStepState('roomManagerSharePublishStep', manifestUrl ? 'is-ready' : 'is-warning');
        setRoomManagerShareStepState('roomManagerShareCopyStep', playerLink ? 'is-ready' : 'is-disabled');
    }

    function getSuggestedManifestUrlForRoom(room) {
        if (!room || typeof room !== 'object') return '';
        var fromSource = String(room.sourceManifestUrl || '').trim();
        if (fromSource) return fromSource;
        var fromIntegrity = room.integrity && room.integrity.manifestUrl
            ? String(room.integrity.manifestUrl).trim()
            : '';
        if (fromIntegrity) return fromIntegrity;
        return '';
    }

    function buildRoomLaunchUrl(roomId, manifestUrl) {
        var safeId = sanitizeRoomId(roomId || '');
        var safeManifestUrl = String(manifestUrl || '').trim();
        if (!safeId && !safeManifestUrl) return '';
        try {
            var url = new URL(window.location.href);
            if (safeId) {
                url.searchParams.set('room', safeId);
            }
            if (safeManifestUrl) {
                url.searchParams.set('room_manifest', safeManifestUrl);
            }
            return url.toString();
        } catch (e) {
            var base = String(window.location.origin || '') + String(window.location.pathname || '');
            var parts = [];
            if (safeId) parts.push('room=' + encodeURIComponent(safeId));
            if (safeManifestUrl) parts.push('room_manifest=' + encodeURIComponent(safeManifestUrl));
            return base + (parts.length ? ('?' + parts.join('&')) : '');
        }
    }

    function buildRoomLaunchRelativeUrl(roomId, manifestUrl, includePath) {
        var safeId = sanitizeRoomId(roomId || '');
        var safeManifestUrl = String(manifestUrl || '').trim();
        var parts = [];
        if (safeId) parts.push('room=' + encodeURIComponent(safeId));
        if (safeManifestUrl) parts.push('room_manifest=' + encodeManifestParamValue(safeManifestUrl));
        var query = parts.length ? ('?' + parts.join('&')) : '';
        if (!includePath) return query;

        var path = '/';
        try {
            path = String(new URL(window.location.href).pathname || '/');
        } catch (e) {
            path = String(window.location.pathname || '/');
        }
        return path + query;
    }

    function buildCatalogRoomEntryForShare(room, manifestUrl) {
        var entry = {
            id: sanitizeRoomId(room && room.id ? room.id : ''),
            name: String(room && room.name ? room.name : 'Room').trim() || 'Room',
            manifestUrl: String(manifestUrl || '').trim(),
            version: String(room && room.version ? room.version : '1.0').trim() || '1.0',
            compatSystemId: String(room && room.compatSystemId ? room.compatSystemId : 'coc-4e').trim() || 'coc-4e'
        };
        var branding = room && room.branding && typeof room.branding === 'object' ? room.branding : null;
        var icon = branding
            ? String(branding.systemIcon || branding.startIcon || branding.favicon || '').trim()
            : '';
        if (icon) entry.icon = icon;
        return entry;
    }

    function buildRoomShareSetup(room, manifestUrl) {
        var entry = buildCatalogRoomEntryForShare(room, manifestUrl);
        var launchUrl = buildRoomLaunchUrl(entry.id, '');
        var directManifestUrl = buildRoomLaunchUrl(entry.id, entry.manifestUrl);
        var relativeShareUrl = buildRoomLaunchRelativeUrl(entry.id, entry.manifestUrl, true);
        var relativeShareQuery = buildRoomLaunchRelativeUrl(entry.id, entry.manifestUrl, false);
        var lines = [
            'ROOM SHARE DETAILS',
            '',
            '1) Put this room in App Store catalog rooms[]:',
            JSON.stringify(entry, null, 2),
            '',
            '2) Share one of these launch URLs:',
            '- Catalog mode (requires rooms[] entry):',
            launchUrl,
            '- Direct manifest mode (no catalog edit needed):',
            directManifestUrl,
            '- Relative URL (for same host):',
            relativeShareUrl,
            '- Relative query only:',
            relativeShareQuery
        ];
        return {
            roomId: entry.id,
            manifestUrl: entry.manifestUrl,
            launchUrl: launchUrl,
            directManifestUrl: directManifestUrl,
            relativeShareUrl: relativeShareUrl,
            relativeShareQuery: relativeShareQuery,
            catalogEntry: entry,
            text: lines.join('\n')
        };
    }

    async function copyTextToClipboard(text) {
        var value = String(text || '');
        if (!value) return false;
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(value);
                return true;
            } catch (e) {
                return false;
            }
        }
        return false;
    }

    function encodeManifestParamValue(value) {
        var text = String(value || '').trim();
        if (!text) return '';
        // Keep simple URLs/paths readable in shared links.
        if (/^[a-zA-Z0-9._~:/@+-]+$/.test(text)) {
            return text;
        }
        return encodeURIComponent(text);
    }

    function getRoomLoginUsername() {
        var login = '';
        try {
            login = String(getStoredItem('coc_login_username') || '').trim();
        } catch (e) {
            login = '';
        }
        if (!login && window.loginManager && typeof window.loginManager.getUsername === 'function') {
            try {
                login = String(window.loginManager.getUsername() || '').trim();
            } catch (e2) {
                login = '';
            }
        }
        return login.replace(/[^a-zA-Z0-9_-]/g, '').trim();
    }

    function toPublicWebPathFromServerPath(path) {
        var normalized = String(path || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
        if (!normalized) return '';
        var lower = normalized.toLowerCase();
        var marker = 'public_html/';
        var idx = lower.indexOf(marker);
        if (idx !== -1) return normalized.substring(idx + marker.length);
        return '';
    }

    function buildPublicRoomManifestUrlFromServerPath(path) {
        var login = getRoomLoginUsername();
        var publicPath = toPublicWebPathFromServerPath(path);
        if (!login || !publicPath) return '';
        var encodedPath = publicPath
            .split('/')
            .filter(Boolean)
            .map(function (segment) { return encodeURIComponent(segment); })
            .join('/');
        if (!encodedPath) return '';
        return '/~' + encodeURIComponent(login) + '/' + encodedPath;
    }

    function createRoomPublishId() {
        var stamp = nowIso().replace(/[-:.TZ]/g, '').slice(0, 14);
        var randomPart = Math.random().toString(36).slice(2, 8);
        return stamp + '-' + randomPart;
    }

    function getRoomPublishReleaseDir(roomId, publishId) {
        var safeRoomId = sanitizeRoomId(roomId || '') || ROOM_DEFAULT_ID;
        var safePublishId = String(publishId || createRoomPublishId()).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-|-$/g, '') || createRoomPublishId();
        return ROOM_PUBLIC_PUBLISH_ROOT + '/' + safeRoomId + '/releases/' + safePublishId;
    }

    function getAssetExtensionFromMimeType(mimeType) {
        var mime = String(mimeType || '').trim().toLowerCase();
        if (mime === 'image/svg+xml') return '.svg';
        if (mime === 'image/png') return '.png';
        if (mime === 'image/jpeg') return '.jpg';
        if (mime === 'image/gif') return '.gif';
        if (mime === 'image/webp') return '.webp';
        if (mime === 'image/avif') return '.avif';
        if (mime === 'image/x-icon' || mime === 'image/vnd.microsoft.icon') return '.ico';
        if (mime === 'audio/mpeg') return '.mp3';
        if (mime === 'audio/wav' || mime === 'audio/wave') return '.wav';
        if (mime === 'audio/ogg') return '.ogg';
        if (mime === 'audio/mp4') return '.m4a';
        if (mime === 'audio/flac') return '.flac';
        return '';
    }

    function getAssetExtensionFromRef(ref) {
        var clean = String(ref || '').trim().split('?')[0].split('#')[0];
        var match = clean.match(/\.([a-z0-9]{2,8})$/i);
        return match ? ('.' + match[1].toLowerCase()) : '';
    }

    function sanitizePublishedAssetName(role, originalRef, mimeType, index, sha256) {
        var safeRole = String(role || 'asset').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'asset';
        if (safeRole.length > 48) safeRole = safeRole.slice(0, 48).replace(/-+$/g, '') || 'asset';

        var refText = String(originalRef || '').trim();
        var isOpaqueRef = /^(data|blob):/i.test(refText);
        var ext = isOpaqueRef
            ? (getAssetExtensionFromMimeType(mimeType) || getAssetExtensionFromRef(refText) || '.bin')
            : (getAssetExtensionFromRef(refText) || getAssetExtensionFromMimeType(mimeType) || '.bin');
        if (!/^\.[a-z0-9]{1,8}$/i.test(ext)) ext = '.bin';

        var originalName = '';
        if (!isOpaqueRef) {
            originalName = refText.split('?')[0].split('#')[0].split('/').pop() || '';
        }
        originalName = originalName.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
        if (originalName && originalName.toLowerCase().endsWith(ext.toLowerCase())) {
            originalName = originalName.slice(0, -ext.length).replace(/-+$/g, '');
        }

        var shaPart = normalizeSha256Hex(sha256 || '').slice(0, 12);
        var base = originalName || shaPart || 'asset';
        var prefix = safeRole + '-' + String(index || 0) + '-';
        var maxBaseLength = Math.max(12, 118 - prefix.length - ext.length);
        if (base.length > maxBaseLength) {
            base = base.slice(0, maxBaseLength).replace(/[-._]+$/g, '') || (shaPart || 'asset');
        }
        return prefix + base + ext;
    }

    function dataUrlToBlobInfo(dataUrl) {
        var text = String(dataUrl || '').trim();
        var match = text.match(/^data:([^;,]+)?(;base64)?,(.*)$/i);
        if (!match) return null;
        var mimeType = String(match[1] || 'application/octet-stream').trim() || 'application/octet-stream';
        var isBase64 = !!match[2];
        var data = match[3] || '';
        var bytes = null;
        if (isBase64) {
            var binary = atob(data.replace(/\s+/g, ''));
            bytes = new Uint8Array(binary.length);
            for (var i = 0; i < binary.length; i += 1) {
                bytes[i] = binary.charCodeAt(i);
            }
        } else {
            bytes = new TextEncoder().encode(decodeURIComponent(data));
        }
        return {
            blob: new Blob([bytes], { type: mimeType }),
            bytes: bytes,
            mimeType: mimeType
        };
    }

    async function blobToUint8Array(blob) {
        if (blob instanceof Blob) {
            return new Uint8Array(await blob.arrayBuffer());
        }
        if (blob instanceof ArrayBuffer) return new Uint8Array(blob);
        if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(blob)) {
            return new Uint8Array(blob.buffer, blob.byteOffset || 0, blob.byteLength || 0);
        }
        if (typeof blob === 'string') return new TextEncoder().encode(blob);
        return new Uint8Array(0);
    }

    function normalizeAssetServerPath(ref) {
        var value = String(ref || '').trim().replace(/\\/g, '/');
        if (!value) return '';
        if (value.indexOf('server:/') === 0) value = value.replace(/^server:\/+/i, '');
        if (value.indexOf('main:/') === 0 || value.indexOf('home:/') === 0) value = value.replace(/^[a-z]+:\/+/i, '');
        if (value.charAt(0) === '/') value = value.replace(/^\/+/, '');
        if (value.indexOf('public_html/') === 0 || value.indexOf('appdata/') === 0 || value.indexOf('apps/') === 0) return value;

        var login = getRoomLoginUsername();
        var publicMatch = value.match(/^~([^/]+)\/(.+)$/);
        if (publicMatch && login && publicMatch[1].toLowerCase() === login.toLowerCase()) {
            return 'public_html/' + publicMatch[2].replace(/^\/+/, '');
        }
        return '';
    }

    function isExternalHttpUrl(ref) {
        var value = String(ref || '').trim();
        if (!/^https?:\/\//i.test(value)) return false;
        try {
            return new URL(value, window.location.href).origin !== window.location.origin;
        } catch (e) {
            return true;
        }
    }

    function isAlreadyPublishedAssetRef(ref, assetBaseUrl) {
        var value = String(ref || '').trim();
        var base = String(assetBaseUrl || '').trim().replace(/\/+$/, '');
        return !!(value && base && value.indexOf(base + '/') === 0);
    }

    function shouldAttemptPublishAssetRef(valueInput, keyInput) {
        var value = String(valueInput || '').trim();
        if (!value) return false;
        if (/^data:/i.test(value) || /^blob:/i.test(value)) return true;
        if (isExternalHttpUrl(value)) return false;
        var key = String(keyInput || '').trim();
        if (/manifestUrl|sourceManifestUrl|roomManifestUrl|browserTitle|name|id|version|compatSystemId/i.test(key)) return false;
        if (/(icon|image|logo|wallpaper|favicon|splash|sound|audio|url|path|src)$/i.test(key)) return true;
        if (/\.(svg|png|ico|jpe?g|gif|webp|avif|mp3|wav|ogg|m4a|flac)(?:[?#].*)?$/i.test(value)) return true;
        return false;
    }

    async function readPublishedAssetSource(ref, role) {
        var value = String(ref || '').trim();
        if (!value) return null;

        if (/^data:/i.test(value)) {
            return dataUrlToBlobInfo(value);
        }

        if (/^blob:/i.test(value)) {
            var blobResponse = await fetch(value);
            if (!blobResponse.ok) throw new Error('HTTP ' + blobResponse.status);
            var blobValue = await blobResponse.blob();
            return {
                blob: blobValue,
                bytes: await blobToUint8Array(blobValue),
                mimeType: blobValue.type || inferAssetMimeType(value, role, '')
            };
        }

        var serverPath = normalizeAssetServerPath(value);
        if (serverPath && window.serverFiles && typeof window.serverFiles.downloadFile === 'function') {
            try {
                var downloaded = await window.serverFiles.downloadFile(serverPath, { responseType: 'blob', forceHttp: true, allowHttpFallback: true });
                var serverBlob = downloaded && downloaded.blob instanceof Blob
                    ? downloaded.blob
                    : new Blob([downloaded && downloaded.content ? downloaded.content : ''], { type: inferAssetMimeType(value, role, '') });
                return {
                    blob: serverBlob,
                    bytes: await blobToUint8Array(serverBlob),
                    mimeType: serverBlob.type || inferAssetMimeType(value, role, '')
                };
            } catch (serverReadError) {
                // Fall through to VFS/fetch paths so private VFS refs are not blocked by a server-path-shaped value.
            }
        }

        var vfsPath = serverPath || value;
        if (hasVirtualFS() && /^(system|home|appdata)\//i.test(vfsPath)) {
            var vfsResult = await window.virtualFS.read(vfsPath, null);
            if (vfsResult && vfsResult.data !== undefined && vfsResult.data !== null) {
                var vfsBytes = await blobToUint8Array(vfsResult.data);
                var vfsMime = (vfsResult.metadata && vfsResult.metadata.mimeType) || inferAssetMimeType(vfsPath, role, '');
                return {
                    blob: new Blob([vfsBytes], { type: vfsMime || 'application/octet-stream' }),
                    bytes: vfsBytes,
                    mimeType: vfsMime || 'application/octet-stream'
                };
            }
        }

        var url = new URL(value, window.location.href);
        var response = await fetch(new Request(url.toString(), { cache: 'no-store' }));
        if (!response.ok) throw new Error('HTTP ' + response.status);
        var fetchedBlob = await response.blob();
        return {
            blob: fetchedBlob,
            bytes: await blobToUint8Array(fetchedBlob),
            mimeType: fetchedBlob.type || inferAssetMimeType(value, role, '')
        };
    }

    async function publishAssetReference(ref, role, context) {
        var value = String(ref || '').trim();
        if (!value || isExternalHttpUrl(value) || isAlreadyPublishedAssetRef(value, context.assetBaseUrl)) return value;
        if (context.assetMap[value]) return context.assetMap[value].publicRef;

        var source = null;
        try {
            source = await readPublishedAssetSource(value, role);
        } catch (e) {
            context.failures.push({
                role: role,
                ref: value,
                error: e && e.message ? e.message : String(e || 'unknown')
            });
            return value;
        }
        if (!source || !source.blob || !source.bytes || !source.bytes.length) {
            context.failures.push({ role: role, ref: value, error: 'empty asset' });
            return value;
        }

        context.assetIndex += 1;
        var mimeType = source.mimeType || inferAssetMimeType(value, role, '') || 'application/octet-stream';
        var contentHash = await roomRequiredComputeSha256(source.bytes);
        var sha = roomRequiredNormalizeSha256Hash(contentHash).substring(7);
        var filename = sanitizePublishedAssetName(role, value, mimeType, context.assetIndex, sha);
        try {
            await window.serverFiles.uploadFile(filename, source.blob, context.assetsDir, { forceHttp: true, allowHttpFallback: true });
        } catch (uploadError) {
            context.failures.push({
                role: role,
                ref: value,
                error: 'upload failed for ' + filename + ': ' + (uploadError && uploadError.message ? uploadError.message : String(uploadError || 'unknown'))
            });
            return value;
        }
        var publicRef = context.assetBaseUrl.replace(/\/+$/, '') + '/' + encodeURIComponent(filename);
        var meta = {
            role: role,
            originalRef: value,
            publicRef: publicRef,
            mimeType: mimeType,
            sha256: sha,
            size: source.bytes.length
        };
        context.assets.push(meta);
        context.assetMap[value] = meta;
        return publicRef;
    }

    async function rewriteObjectAssetRefs(node, context, pathParts) {
        if (!node || typeof node !== 'object') return node;
        if (Array.isArray(node)) {
            for (var i = 0; i < node.length; i += 1) {
                node[i] = await rewriteObjectAssetRefs(node[i], context, pathParts.concat(String(i)));
            }
            return node;
        }
        var keys = Object.keys(node);
        for (var j = 0; j < keys.length; j += 1) {
            var key = keys[j];
            var value = node[key];
            var nextPath = pathParts.concat(key);
            if (typeof value === 'string' && shouldAttemptPublishAssetRef(value, key)) {
                node[key] = await publishAssetReference(value, nextPath.join('.'), context);
            } else if (value && typeof value === 'object') {
                node[key] = await rewriteObjectAssetRefs(value, context, nextPath);
            }
        }
        return node;
    }

    async function materializeRoomAssetsForPublish(roomInput, publishInfo) {
        var room = normalizeRoomPayload(roomInput || {});
        var context = {
            assetsDir: publishInfo.assetsDir,
            assetBaseUrl: publishInfo.assetBaseUrl,
            assets: [],
            failures: [],
            assetMap: {},
            assetIndex: 0
        };

        var branding = normalizeBranding(room.branding || {});
        var brandingKeys = ['favicon', 'startIcon', 'splashImage', 'systemIcon'];
        for (var i = 0; i < brandingKeys.length; i += 1) {
            var key = brandingKeys[i];
            if (branding[key]) {
                branding[key] = await publishAssetReference(branding[key], 'branding.' + key, context);
            }
        }
        room.branding = branding;

        if (room.iconPack && room.iconPack.mapping && typeof room.iconPack.mapping === 'object') {
            var mappingKeys = Object.keys(room.iconPack.mapping);
            for (var m = 0; m < mappingKeys.length; m += 1) {
                var iconKey = mappingKeys[m];
                room.iconPack.mapping[iconKey] = await publishAssetReference(room.iconPack.mapping[iconKey], 'iconPack.' + iconKey, context);
            }
        }

        if (room.soundPack && room.soundPack.events && typeof room.soundPack.events === 'object') {
            var eventKeys = Object.keys(room.soundPack.events);
            for (var s = 0; s < eventKeys.length; s += 1) {
                var eventKey = eventKeys[s];
                room.soundPack.events[eventKey] = await publishAssetReference(room.soundPack.events[eventKey], 'soundPack.' + eventKey, context);
            }
        }

        if (room.desktopLayout) {
            room.desktopLayout = await rewriteObjectAssetRefs(room.desktopLayout, context, ['desktopLayout']);
        }
        if (room.theme) {
            room.theme = await rewriteObjectAssetRefs(room.theme, context, ['theme']);
        }

        if (context.failures.length > 0) {
            var details = context.failures.map(function (failure) {
                return failure.role + ': ' + failure.ref + ' (' + failure.error + ')';
            }).join('\n');
            throw new Error('Could not publish room assets:\n' + details);
        }

        return {
            room: normalizeRoomPayload(room),
            assets: context.assets
        };
    }

    async function renderRoomManagerList() {
        await ensureLoaded();
        var listEl = document.getElementById('roomManagerList');
        if (!listEl) return;
        updateRoomManagerOwnerLabels();
        var rooms = listRooms();
        var activeId = getActiveRoomId();
        var defaultId = getDefaultRoomId();

        if (!rooms.length) {
            listEl.innerHTML = '<div class="am-empty">No rooms available.</div>';
            _roomManagerState.selectedId = '';
            setRoomManagerDraftFromRoom(null);
            return;
        }

        if (!_roomManagerState.selectedId || !_roomsById.has(_roomManagerState.selectedId)) {
            _roomManagerState.selectedId = activeId || (rooms[0] && rooms[0].id) || '';
        }

        var html = '';
        rooms.forEach(function (room) {
            var isActive = room.id === activeId;
            var selected = room.id === _roomManagerState.selectedId;
            var isDefault = room.id === defaultId;
            var roomVersion = String(room.version || '1.0').trim() || '1.0';
            var lockMode = (room.lock && room.lock.mode) ? String(room.lock.mode) : 'off';
            var lockText = lockMode !== 'off' ? (' | lock:' + lockMode) : '';
            html += '<button class="rm-room-item' + (isActive ? ' is-active' : '') + (selected ? ' is-selected' : '') + '" data-room-id="' + escapeHtml(room.id) + '">' +
                '<span class="rm-room-name">' + escapeHtml(room.name || room.id || 'Room') + '</span>' +
                '<span class="rm-room-meta">System: ' + escapeHtml(room.compatSystemId || '') + ' | v' + escapeHtml(roomVersion) + escapeHtml(lockText) + (isActive ? ' - active' : '') + (isDefault ? ' - default' : '') + '</span>' +
            '</button>';
        });
        listEl.innerHTML = html;

        listEl.querySelectorAll('.rm-room-item').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var roomId = String(btn.getAttribute('data-room-id') || '').trim();
                if (!roomId) return;
                _roomManagerState.selectedId = roomId;
                renderRoomManagerList().catch(function () {});
            });
        });

        var selectedRoom = getRoomManagerSelectedRoom();
        setRoomManagerDraftFromRoom(selectedRoom || null);
    }

    async function openRoomManagerPanel(forceOpen) {
        var panel = document.getElementById('roomManagerPanel');
        if (!panel) return;
        updateRoomManagerOwnerLabels();

        var isOpen = panel.classList.contains('open');
        if (forceOpen === true || !isOpen) {
            panel.classList.add('open');
            panel.classList.remove('minimized');
            panel.style.removeProperty('display');
            if (panel._minimizeState) panel._minimizeState.isMinimized = false;
            if (!panel.style.left || panel.style.left === '') {
                panel.style.left = '300px';
                panel.style.top = '90px';
            }
            if (typeof window.bringToFront === 'function') window.bringToFront(panel);
            if (typeof window.updateTaskbarEntry === 'function') window.updateTaskbarEntry('roomManagerPanel', false);
            renderRoomManagerWallpaperDebug();
            roomStatus('Loading rooms...', false);
            ensureLoaded().then(function () {
                _roomManagerState.selectedId = getActiveRoomId();
                return renderRoomManagerList();
            }).then(function () {
                return refreshRoomManagerSnapshotSummary();
            }).then(function () {
                roomStatus('Rooms loaded.', false);
            }).catch(function (err) {
                roomStatus(err && err.message ? err.message : 'Failed to load rooms.', true);
            });
        } else {
            if (typeof window.closePanel === 'function') {
                window.closePanel(panel);
            } else {
                panel.classList.remove('open');
            }
        }
    }

    async function toggleRoomManagerPanel() {
        var panel = document.getElementById('roomManagerPanel');
        if (!panel) return;
        var isOpen = panel.classList.contains('open');
        if (isOpen) {
            if (typeof window.closePanel === 'function') {
                window.closePanel(panel);
            } else {
                panel.classList.remove('open');
            }
            if (typeof window.removeTaskbarEntry === 'function') {
                window.removeTaskbarEntry('roomManagerPanel');
            }
            return;
        }
        await openRoomManagerPanel(true);
    }

    async function handleRoomManagerSaveCurrent() {
        await ensureLoaded();

        var roomName = getFieldValue('roomManagerName');
        if (typeof window.showStartMenuPrompt === 'function') {
            roomName = await window.showStartMenuPrompt(
                'Room name:',
                {
                    title: 'Save as New Room',
                    icon: 'programs',
                    placeholder: 'My Room',
                    defaultValue: roomName || '',
                    confirmText: 'Save as New',
                    cancelText: 'Cancel'
                }
            );
            if (roomName === null || roomName === undefined) return;
        } else {
            roomName = window.prompt('New room name:', roomName || '') || '';
        }

        roomName = String(roomName || '').trim();
        if (!roomName) {
            roomStatus('Room save cancelled (empty name).', true);
            return;
        }

        var selectedRoom = getRoomManagerSelectedRoom();
        var draft = buildRoomDraftFromEditor(_roomManagerState.draftRoom || selectedRoom || null);
        draft.name = roomName;
        draft.version = String(draft.version || '').trim() || '1.0';
        draft.compatSystemId = String(draft.compatSystemId || '').trim() || (getStoredItem('coc_selected_system') || 'coc-4e');

        var validation = validateRoomDraft(draft);
        applyRoomDraftValidationState(draft, validation);
        if (!validation.ok) return;

        var saved = await saveCurrentAsRoom({
            name: draft.name,
            version: draft.version,
            compatSystemId: draft.compatSystemId,
            apps: draft.apps,
            startupList: draft.startupList,
            desktopLayout: draft.desktopLayout,
            branding: draft.branding,
            theme: draft.theme,
            iconPack: draft.iconPack,
            soundPack: draft.soundPack,
            lock: draft.lock,
            permissions: draft.permissions,
            startupPolicy: draft.startupPolicy,
            integrity: draft.integrity
        });

        _roomManagerState.selectedId = saved.id;
        await renderRoomManagerList();
        roomStatus(
            'Saved room "' + saved.name + '".' + (validation.warnings.length ? (' ' + validation.warnings.join(' | ')) : ''),
            false
        );
    }

    async function handleRoomManagerSaveDraft() {
        await ensureLoaded();
        var roomId = _roomManagerState.selectedId || '';
        if (!roomId) {
            roomStatus('No room selected.', true);
            return null;
        }
        var selectedRoom = _roomsById.get(roomId);
        if (!selectedRoom) {
            roomStatus('Selected room no longer exists.', true);
            return null;
        }

        var editedRoom = buildRoomDraftFromEditor(_roomManagerState.draftRoom || selectedRoom);
        editedRoom.id = selectedRoom.id;
        editedRoom.createdAt = selectedRoom.createdAt || editedRoom.createdAt || nowIso();
        editedRoom.sourceManifestUrl = selectedRoom.sourceManifestUrl || editedRoom.sourceManifestUrl || '';
        var validation = validateRoomDraft(editedRoom);
        _roomManagerState.validation = validation;
        applyRoomDraftValidationState(editedRoom, validation);
        renderRoomManagerAppearanceSummary(editedRoom);
        if (!validation.ok) return;

        var saved = await saveRoom(editedRoom, { makeActive: editedRoom.id === getActiveRoomId() });
        _roomManagerState.selectedId = saved.id;
        _roomManagerState.startupCaptured = false;
        try {
            var touchedRoomId = sanitizeRoomId(window.__vellumStartupSettingsTouchedRoomId || '');
            if (!touchedRoomId || touchedRoomId === saved.id) {
                window.__vellumStartupSettingsTouchedAt = 0;
            }
        } catch (eTouched) {
            // ignore
        }
        setRoomManagerDraftFromRoom(saved);
        await renderRoomManagerList();
        var savedAppsSummary = summarizeRoomApps(saved.apps || {});
        var savedStartupCount = normalizeStartupList(saved.startupList || []).length;
        roomStatus(
            'Saved room "' + saved.name + '". Apps: ' + savedAppsSummary.text + '. Startup: ' + savedStartupCount + ' item(s).' +
                (validation.warnings.length ? (' ' + validation.warnings.join(' | ')) : ''),
            false
        );
        return saved;
    }

    async function handleRoomManagerShareSaveDraft() {
        var saved = await handleRoomManagerSaveDraft();
        renderRoomManagerShareWizard(saved || getRoomManagerSelectedRoom());
        return saved;
    }

    async function handleRoomManagerApply() {
        await ensureLoaded();
        var roomId = _roomManagerState.selectedId || getActiveRoomId();
        if (!roomId) {
            roomStatus('No room selected.', true);
            return;
        }
        if (!_roomsById.has(roomId)) {
            roomStatus('Selected room no longer exists.', true);
            return;
        }

        var savedRoom = await handleRoomManagerSaveDraft();
        if (!savedRoom) return;
        roomStatus(
            'Applying room and reloading...' + ((_roomManagerState.validation && _roomManagerState.validation.warnings && _roomManagerState.validation.warnings.length) ? (' ' + _roomManagerState.validation.warnings.join(' | ')) : ''),
            false
        );
        await apply(savedRoom.id, { fullReload: true });
    }

    async function handleRoomManagerVerifyIntegrity() {
        await ensureLoaded();
        var roomId = _roomManagerState.selectedId || getActiveRoomId();
        if (!roomId) {
            roomStatus('No room selected.', true);
            return;
        }
        var room = _roomsById.get(roomId);
        if (!room) {
            roomStatus('Selected room no longer exists.', true);
            return;
        }

        roomStatus('Verifying integrity...', false);
        var check = await verifyRoomIntegrity(room, { strict: false });
        if (!check.checked) {
            roomStatus('No integrity metadata available for this room.', false);
            return;
        }
        var roomToPersist = clone(room);
        if (!roomToPersist.integrity || typeof roomToPersist.integrity !== 'object') {
            roomToPersist.integrity = {};
        }
        roomToPersist.integrity.verifiedAt = nowIso();
        if (check.ok) {
            roomToPersist.integrity.verification = 'verified';
            await saveRoom(roomToPersist, { makeActive: roomToPersist.id === getActiveRoomId() });
            renderRoomManagerIntegrityInfo(roomToPersist.integrity);
            roomStatus('Integrity verified successfully.', false);
        } else if (check.warning) {
            roomToPersist.integrity.verification = 'warning';
            await saveRoom(roomToPersist, { makeActive: roomToPersist.id === getActiveRoomId() });
            renderRoomManagerIntegrityInfo(roomToPersist.integrity);
            roomStatus('Integrity warning: ' + check.warning, false);
        } else {
            roomToPersist.integrity.verification = 'failed';
            await saveRoom(roomToPersist, { makeActive: roomToPersist.id === getActiveRoomId() });
            renderRoomManagerIntegrityInfo(roomToPersist.integrity);
            roomStatus('Integrity check failed: ' + (check.error || 'unknown error'), true);
        }
    }

    async function handleRoomManagerDelete() {
        await ensureLoaded();
        var roomId = _roomManagerState.selectedId || '';
        if (!roomId) {
            roomStatus('No room selected.', true);
            return;
        }
        var room = _roomsById.get(roomId);
        if (!room) {
            roomStatus('Selected room no longer exists.', true);
            return;
        }

        var confirmed = true;
        if (typeof window.showStartMenuConfirm === 'function') {
            confirmed = await window.showStartMenuConfirm(
                'Delete room "' + room.name + '"?',
                {
                    title: 'Delete Room',
                    type: 'warning',
                    icon: 'trash',
                    confirmText: 'Delete',
                    confirmDanger: true
                }
            );
        } else {
            confirmed = window.confirm('Delete room "' + room.name + '"?');
        }
        if (!confirmed) return;

        await removeRoom(roomId);
        _roomManagerState.selectedId = getActiveRoomId();
        await renderRoomManagerList();
        roomStatus('Room deleted.', false);
    }

    async function handleRoomManagerDuplicate() {
        await ensureLoaded();
        var roomId = _roomManagerState.selectedId || '';
        var source = _roomsById.get(roomId);
        if (!source) {
            roomStatus('No room selected.', true);
            return;
        }

        syncRoomManagerDraftFromEditor('', { markDirty: false });
        var draftSource = _roomManagerState.draftRoom || source;
        var baseName = (draftSource.name || source.name || 'Room') + ' Copy';
        var dup = clone(draftSource);
        dup.id = ensureUniqueRoomId(baseName);
        dup.name = baseName;
        dup.updatedAt = nowIso();
        dup.createdAt = nowIso();
        var saved = await saveRoom(dup, { makeActive: false });
        _roomManagerState.selectedId = saved.id;
        await renderRoomManagerList();
        roomStatus('Room duplicated.', false);
    }

    async function handleRoomManagerSetDefaultUser() {
        await ensureLoaded();
        var roomId = _roomManagerState.selectedId || getActiveRoomId();
        if (!roomId || !_roomsById.has(roomId)) {
            roomStatus('No room selected.', true);
            return;
        }
        setDefaultRoomId(roomId);
        await renderRoomManagerList();
        roomStatus('Default room set to "' + (_roomsById.get(roomId).name || roomId) + '" for this user.', false);
    }

    async function handleRoomManagerExport() {
        await ensureLoaded();
        var roomId = _roomManagerState.selectedId || getActiveRoomId();
        if (!roomId) {
            roomStatus('No room selected.', true);
            return;
        }
        var room = _roomsById.get(roomId);
        if (!room) {
            roomStatus('Room not found.', true);
            return;
        }
        if (hasRoomManagerDirtySections()) {
            roomStatus('Save changes before exporting this room.', true);
            return;
        }

        var defaultFilename = room.id + '.room.json.br';
        await exportRoom(room.id, { mode: 'download', filename: defaultFilename, captureCurrent: false });
        roomStatus('Room exported.', false);
    }

    async function handleRoomManagerExportManifest() {
        await ensureLoaded();
        var roomId = _roomManagerState.selectedId || getActiveRoomId();
        if (!roomId) {
            roomStatus('No room selected.', true);
            return;
        }
        var room = _roomsById.get(roomId);
        if (!room) {
            roomStatus('Room not found.', true);
            return;
        }
        if (hasRoomManagerDirtySections()) {
            roomStatus('Save changes before downloading the install manifest.', true);
            return;
        }

        var filename = room.id + '-room-manifest.json';
        await exportRoom(room.id, { mode: 'download', filename: filename, captureCurrent: false });
        roomStatus('Install manifest downloaded as "' + filename + '".', false);
    }

    async function saveRoomManagerSelectedRoomBeforeShare(roomId) {
        var id = String(roomId || '').trim();
        if (!id || !_roomsById.has(id)) return null;
        if (_roomManagerState.selectedId !== id) {
            return _roomsById.get(id) || null;
        }
        syncRoomManagerDraftFromEditor('', { markDirty: false });
        var saved = await handleRoomManagerSaveDraft();
        return saved || null;
    }

    async function handleRoomManagerShareSetup() {
        await ensureLoaded();
        var roomId = _roomManagerState.selectedId || getActiveRoomId();
        if (!roomId) {
            roomStatus('No room selected.', true);
            return;
        }
        var room = _roomsById.get(roomId);
        if (!room) {
            roomStatus('Room not found.', true);
            return;
        }
        room = await saveRoomManagerSelectedRoomBeforeShare(roomId);
        if (!room) return;

        var manifestUrl = getRoomManagerShareManifestUrl(room);
        manifestUrl = String(manifestUrl || '').trim();
        if (!manifestUrl) {
            renderRoomManagerShareWizard(room);
            roomStatus('Manifest URL is required before generating a player link.', true);
            setRoomManagerShareStatus('roomManagerShareManifestStatus', 'Publish a manifest or enter an existing manifest URL.', 'warn');
            return;
        }

        var result = buildRoomManagerPlayerShare(room, manifestUrl);
        setRoomManagerShareManifestUrl(manifestUrl, room);
        setFieldValue('roomManagerShareRelativeLink', result.playerLink || '');
        setRoomManagerShareOutput(result.share.text);
        renderRoomManagerShareWizard(room);
        var copied = await copyTextToClipboard(result.playerLink || '');
        if (copied) {
            roomStatus('Player link copied to clipboard.', false);
            setRoomManagerShareStatus('roomManagerShareLinkStatus', 'Player link copied to clipboard.', 'ok');
        } else {
            roomStatus('Player link generated. Clipboard unavailable.', false);
            setRoomManagerShareStatus('roomManagerShareLinkStatus', 'Player link generated. Copy it from the field.', 'ok');
        }
    }

    function buildRoomManagerPublishOutput(result) {
        if (!result || typeof result !== 'object') return '';
        var lines = [
            'ROOM PUBLISH RESULT',
            '',
            'Room: ' + (result.room && (result.room.name || result.room.id) || ''),
            'Publish ID: ' + (result.publishId || ''),
            'Manifest URL: ' + (result.manifestUrl || ''),
            'Player link: ' + (result.shareUrl || ''),
            'Server path: ' + (result.path || ''),
            'Release dir: ' + (result.releaseDir || ''),
            'Assets copied: ' + (Array.isArray(result.assets) ? result.assets.length : 0)
        ];
        if (Array.isArray(result.assets) && result.assets.length) {
            lines.push('');
            lines.push('Assets:');
            result.assets.slice(0, 40).forEach(function (asset) {
                lines.push('- ' + (asset.role || 'asset') + ': ' + (asset.publicRef || ''));
            });
            if (result.assets.length > 40) {
                lines.push('- ... ' + (result.assets.length - 40) + ' more');
            }
        }
        if (result.share && result.share.text) {
            lines.push('');
            lines.push(result.share.text);
        }
        return lines.join('\n');
    }

    function setRoomManagerPublishBusy(isBusy) {
        setRoomManagerButtonDisabled('roomManagerPublishCurrent', isBusy);
        setRoomManagerButtonDisabled('roomManagerPublishManifestServer', isBusy);
        setRoomManagerButtonDisabled('roomManagerShareSetup', isBusy);
        setRoomManagerButtonDisabled('roomManagerCopyRelativeShare', isBusy);
    }

    async function handleRoomManagerPublishCurrent() {
        await ensureLoaded();
        roomStatus('Publishing current room snapshot...', false);
        setRoomManagerPublishBusy(true);
        setRoomManagerShareStatus('roomManagerShareManifestStatus', 'Capturing current room and copying public assets...', '');
        try {
            var result = await publishCurrentRoomSnapshot({ copyLink: true });
            _roomManagerState.lastPublishResult = result;
            if (result && result.room && result.room.id) {
                _roomManagerState.selectedId = result.room.id;
            }
            setRoomManagerShareManifestUrl(result.manifestUrl || '', result.room || null);
            setFieldValue('roomManagerShareRelativeLink', result.shareUrl || '');
            setRoomManagerShareOutput(buildRoomManagerPublishOutput(result));
            renderRoomManagerShareWizard(result.room || null);
            await renderRoomManagerList();
            await refreshRoomManagerSnapshotSummary();
            roomStatus('Published current room snapshot. Player link copied.', false);
            setRoomManagerShareStatus('roomManagerShareManifestStatus', 'Published versioned manifest: ' + (result.manifestUrl || ''), 'ok');
            setRoomManagerShareStatus('roomManagerShareLinkStatus', 'Player link copied to clipboard.', 'ok');
        } catch (e) {
            var message = e && e.message ? e.message : 'Failed to publish current room.';
            roomStatus('Publish failed: ' + message, true);
            setRoomManagerShareStatus('roomManagerShareManifestStatus', message, 'error');
            throw e;
        } finally {
            setRoomManagerPublishBusy(false);
            updateRoomManagerDraftChrome();
        }
    }

    async function handleRoomManagerPublishManifestServer() {
        return handleRoomManagerPublishCurrent();
    }

    async function parseRoomImportFile(file) {
        if (!file) throw new Error('No file selected.');
        var isBr = String(file.name || '').toLowerCase().endsWith('.br');
        var buffer = await file.arrayBuffer();

        if (isBr) {
            if (!(window.brotliTar && typeof window.brotliTar.decompress === 'function')) {
                throw new Error('Brotli support is unavailable.');
            }
            var decompressed = await window.brotliTar.decompress(new Uint8Array(buffer));
            var text = new TextDecoder().decode(decompressed);
            return JSON.parse(text);
        }

        var plainText = new TextDecoder().decode(new Uint8Array(buffer));
        return JSON.parse(plainText);
    }

    async function handleRoomImportFileChange(inputEl) {
        if (!inputEl || !inputEl.files || !inputEl.files.length) return;
        try {
            var payload = await parseRoomImportFile(inputEl.files[0]);
            var saved = await importRoom(payload, { makeActive: false });
            _roomManagerState.selectedId = saved.id;
            await renderRoomManagerList();
            roomStatus('Room imported: ' + saved.name, false);
        } catch (e) {
            roomStatus('Import failed: ' + e.message, true);
        } finally {
            inputEl.value = '';
        }
    }

    function ensureRoomManagerBindings() {
        var panel = document.getElementById('roomManagerPanel');
        if (!panel || panel.__roomsBound) return;
        panel.__roomsBound = true;

        var closeBtn = document.getElementById('closeRoomManager');
        if (closeBtn) {
            closeBtn.addEventListener('click', function () {
                if (typeof window.closePanel === 'function') {
                    window.closePanel(panel);
                } else {
                    panel.classList.remove('open');
                }
                if (typeof window.removeTaskbarEntry === 'function') {
                    window.removeTaskbarEntry('roomManagerPanel');
                }
            });
        }

        var refreshBtn = document.getElementById('roomManagerRefresh');
        if (refreshBtn) {
            refreshBtn.addEventListener('click', function () {
                renderRoomManagerList().catch(function (err) {
                    roomStatus(err.message || 'Failed to refresh rooms.', true);
                });
            });
        }

        panel.querySelectorAll('[data-rm-tab]').forEach(function (tabBtn) {
            tabBtn.addEventListener('click', function () {
                setRoomManagerActiveTab(tabBtn.getAttribute('data-rm-tab'));
            });
        });

        panel.querySelectorAll('[data-rm-advanced-open]').forEach(function (openBtn) {
            openBtn.addEventListener('click', function () {
                setRoomManagerActiveTab(openBtn.getAttribute('data-rm-advanced-open'));
            });
        });

        var saveCurrentBtn = document.getElementById('roomManagerSaveCurrent');
        if (saveCurrentBtn) {
            saveCurrentBtn.addEventListener('click', function () {
                handleRoomManagerSaveCurrent().catch(function (err) {
                    roomStatus(err.message || 'Failed to save room.', true);
                });
            });
        }

        var saveDraftBtn = document.getElementById('roomManagerSaveDraft');
        if (saveDraftBtn) {
            saveDraftBtn.addEventListener('click', function () {
                handleRoomManagerSaveDraft().catch(function (err) {
                    roomStatus(err.message || 'Failed to save room.', true);
                });
            });
        }

        var discardDraftBtn = document.getElementById('roomManagerDiscardDraft');
        if (discardDraftBtn) {
            discardDraftBtn.addEventListener('click', function () {
                resetRoomManagerDraftFromSelected();
                roomStatus('Draft discarded.', false);
            });
        }

        var applyBtn = document.getElementById('roomManagerApply');
        if (applyBtn) {
            applyBtn.addEventListener('click', function () {
                handleRoomManagerApply().catch(function (err) {
                    roomStatus(err.message || 'Failed to apply room.', true);
                });
            });
        }

        var verifyIntegrityBtn = document.getElementById('roomManagerVerifyIntegrity');
        if (verifyIntegrityBtn) {
            verifyIntegrityBtn.addEventListener('click', function () {
                handleRoomManagerVerifyIntegrity().catch(function (err) {
                    roomStatus(err && err.message ? err.message : 'Integrity verification failed.', true);
                });
            });
        }

        var deleteBtn = document.getElementById('roomManagerDelete');
        if (deleteBtn) {
            deleteBtn.addEventListener('click', function () {
                handleRoomManagerDelete().catch(function (err) {
                    roomStatus(err.message || 'Failed to delete room.', true);
                });
            });
        }

        var duplicateBtn = document.getElementById('roomManagerDuplicate');
        if (duplicateBtn) {
            duplicateBtn.addEventListener('click', function () {
                handleRoomManagerDuplicate().catch(function (err) {
                    roomStatus(err.message || 'Failed to duplicate room.', true);
                });
            });
        }

        var setDefaultBtn = document.getElementById('roomManagerSetDefaultUser');
        if (setDefaultBtn) {
            setDefaultBtn.addEventListener('click', function () {
                handleRoomManagerSetDefaultUser().catch(function (err) {
                    roomStatus(err.message || 'Failed to set default room.', true);
                });
            });
        }

        var exportBtn = document.getElementById('roomManagerExport');
        if (exportBtn) {
            exportBtn.addEventListener('click', function () {
                handleRoomManagerExport().catch(function (err) {
                    roomStatus(err.message || 'Failed to export room.', true);
                });
            });
        }

        var exportManifestBtn = document.getElementById('roomManagerExportManifest');
        if (exportManifestBtn) {
            exportManifestBtn.addEventListener('click', function () {
                handleRoomManagerExportManifest().catch(function (err) {
                    roomStatus(err.message || 'Failed to download install manifest.', true);
                });
            });
        }

        var publishManifestBtn = document.getElementById('roomManagerPublishManifestServer');
        if (publishManifestBtn) {
            publishManifestBtn.addEventListener('click', function () {
                handleRoomManagerPublishManifestServer().catch(function (err) {
                    roomStatus(err && err.message ? err.message : 'Failed to publish room manifest.', true);
                });
            });
        }

        var publishCurrentBtn = document.getElementById('roomManagerPublishCurrent');
        if (publishCurrentBtn) {
            publishCurrentBtn.addEventListener('click', function () {
                handleRoomManagerPublishCurrent().catch(function (err) {
                    roomStatus(err && err.message ? err.message : 'Failed to publish current room.', true);
                });
            });
        }

        var shareSaveBtn = document.getElementById('roomManagerShareSaveDraft');
        if (shareSaveBtn) {
            shareSaveBtn.addEventListener('click', function () {
                handleRoomManagerShareSaveDraft().catch(function (err) {
                    roomStatus(err && err.message ? err.message : 'Failed to save room.', true);
                });
            });
        }

        var importBtn = document.getElementById('roomManagerImport');
        var importSidebarBtn = document.getElementById('roomManagerImportSidebar');
        var importInput = document.getElementById('roomManagerImportFile');
        var openRoomImportPicker = function () {
            if (!importInput) return;
            importInput.value = '';
            importInput.click();
        };
        if (importBtn && importInput) {
            importBtn.addEventListener('click', function () {
                openRoomImportPicker();
            });
        }
        if (importSidebarBtn && importInput) {
            importSidebarBtn.addEventListener('click', function () {
                openRoomImportPicker();
            });
        }
        if (importInput) {
            importInput.addEventListener('change', function () {
                handleRoomImportFileChange(importInput);
            });
        }

        var shareSetupBtn = document.getElementById('roomManagerShareSetup');
        if (shareSetupBtn) {
            shareSetupBtn.addEventListener('click', function () {
                handleRoomManagerShareSetup().catch(function (err) {
                    roomStatus(err && err.message ? err.message : 'Failed to generate player link.', true);
                });
            });
        }

        var copyRelativeBtn = document.getElementById('roomManagerCopyRelativeShare');
        if (copyRelativeBtn) {
            copyRelativeBtn.addEventListener('click', function () {
                var value = getFieldValue('roomManagerShareRelativeLink');
                if (!value) {
                    roomStatus('No player link generated yet. Use Generate Player Link first.', true);
                    return;
                }
                copyTextToClipboard(value).then(function (copied) {
                    if (copied) {
                        roomStatus('Player link copied to clipboard.', false);
                        setRoomManagerShareStatus('roomManagerShareLinkStatus', 'Player link copied to clipboard.', 'ok');
                    } else {
                        roomStatus('Clipboard unavailable. Copy from the field manually.', false);
                        setRoomManagerShareStatus('roomManagerShareLinkStatus', 'Clipboard unavailable. Copy from the field manually.', 'warn');
                    }
                });
            });
        }

        var openStartupManagerBtn = document.getElementById('roomManagerOpenStartupManager');
        if (openStartupManagerBtn) {
            openStartupManagerBtn.addEventListener('click', function () {
                if (typeof window.openStartupManagerPanel === 'function') {
                    window.openStartupManagerPanel();
                } else if (typeof window.toggleStartupManagerPanel === 'function') {
                    window.toggleStartupManagerPanel();
                } else {
                    roomStatus('Startup Manager is unavailable in this build.', true);
                }
            });
        }

        var openBrandingSettingsBtn = document.getElementById('roomManagerOpenBrandingSettings');
        if (openBrandingSettingsBtn) {
            openBrandingSettingsBtn.addEventListener('click', function () {
                if (typeof window.openBrandingSettingsPanel === 'function') {
                    window.openBrandingSettingsPanel();
                } else if (typeof window.toggleBrandingSettingsPanel === 'function') {
                    window.toggleBrandingSettingsPanel();
                } else {
                    roomStatus('Branding settings panel is unavailable.', true);
                }
            });
        }

        var openThemeSettingsBtn = document.getElementById('roomManagerOpenThemeSettings');
        if (openThemeSettingsBtn) {
            openThemeSettingsBtn.addEventListener('click', function () {
                if (typeof window.openThemeSettingsPanel === 'function') {
                    window.openThemeSettingsPanel();
                } else if (typeof window.toggleThemeSettingsPanel === 'function') {
                    window.toggleThemeSettingsPanel();
                } else {
                    roomStatus('Theme settings panel is unavailable.', true);
                }
            });
        }

        var refreshWallpaperDebugBtn = document.getElementById('roomManagerRefreshWallpaperDebug');
        if (refreshWallpaperDebugBtn) {
            refreshWallpaperDebugBtn.addEventListener('click', function () {
                renderRoomManagerWallpaperDebug();
                roomStatus('Wallpaper debug refreshed.', false);
            });
        }

        var copyWallpaperDebugBtn = document.getElementById('roomManagerCopyWallpaperDebug');
        if (copyWallpaperDebugBtn) {
            copyWallpaperDebugBtn.addEventListener('click', function () {
                renderRoomManagerWallpaperDebug();
                var value = getFieldValue('roomManagerWallpaperDebug');
                if (!value) {
                    roomStatus('No wallpaper debug output available yet.', true);
                    return;
                }
                copyTextToClipboard(value).then(function (copied) {
                    if (copied) {
                        roomStatus('Wallpaper debug copied to clipboard.', false);
                    } else {
                        roomStatus('Clipboard unavailable. Copy wallpaper debug manually.', false);
                    }
                });
            });
        }

        var addMappingBtn = document.getElementById('roomManagerAddIconMapping');
        if (addMappingBtn) {
            addMappingBtn.addEventListener('click', function () {
                var container = document.getElementById('roomManagerIconMappings');
                if (!container) return;
                container.insertAdjacentHTML('beforeend', buildRoomManagerIconMappingRowHtml('', ''));
                syncRoomManagerDraftFromEditor('appearance');
            });
        }

        var captureBtn = document.getElementById('roomManagerCaptureAppearance');
        if (captureBtn) {
            captureBtn.addEventListener('click', function () {
                try {
                    captureCurrentAppearanceIntoRoomDraft();
                } catch (captureError) {
                    roomStatus(captureError && captureError.message ? captureError.message : 'Failed to capture appearance.', true);
                }
            });
        }

        panel.addEventListener('change', function (event) {
            var target = event.target;
            if (!target) return;
            if (target.id === 'roomManagerImportFile' || target.id === 'roomManagerLocalAssetPicker') return;
            if (target.id === 'roomManagerShareManifestUrl') {
                target.setAttribute('data-user-edited', '1');
                setFieldValue('roomManagerShareRelativeLink', '');
                setRoomManagerShareOutput('');
                renderRoomManagerShareWizard();
                return;
            }
            var section = getRoomManagerSectionForElement(target);

            if (target.classList && target.classList.contains('rm-app-required')) {
                var rowReq = target.closest('.rm-app-row');
                if (!rowReq) return;
                var enabled = rowReq.querySelector('.rm-app-enabled');
                if (target.checked && enabled) enabled.checked = true;
            }

            if (target.classList && target.classList.contains('rm-app-enabled')) {
                var rowEnabled = target.closest('.rm-app-row');
                if (!rowEnabled) return;
                var required = rowEnabled.querySelector('.rm-app-required');
                if (!target.checked && required) required.checked = false;
            }

            syncRoomManagerDraftFromEditor(section);
        });

        panel.addEventListener('input', function (event) {
            var target = event.target;
            if (!target) return;
            if (target.id === 'roomManagerShareManifestUrl') {
                target.setAttribute('data-user-edited', '1');
                setFieldValue('roomManagerShareRelativeLink', '');
                setRoomManagerShareOutput('');
                renderRoomManagerShareWizard();
                return;
            }
            if (!(target.classList && (target.classList.contains('rm-input') || target.classList.contains('rm-icon-key') || target.classList.contains('rm-icon-path') || target.classList.contains('rm-sound-path')))) {
                if (!/^roomManager/.test(String(target.id || ''))) return;
            }
            syncRoomManagerDraftFromEditor(getRoomManagerSectionForElement(target));
        });

        panel.addEventListener('click', function (event) {
            var target = event.target;
            if (!target) return;

            var removeBtn = target.closest('[data-rm-remove-icon-row]');
            if (removeBtn) {
                var row = removeBtn.closest('.rm-icon-row');
                if (!row) return;
                var container = document.getElementById('roomManagerIconMappings');
                if (!container) return;
                var rows = container.querySelectorAll('.rm-icon-row');
                if (rows.length <= 1) {
                    var keyInput = row.querySelector('.rm-icon-key');
                    var pathInput = row.querySelector('.rm-icon-path');
                    if (keyInput) keyInput.value = '';
                    if (pathInput) pathInput.value = '';
                } else {
                    row.remove();
                }
                syncRoomManagerDraftFromEditor('appearance');
                return;
            }

            var pickerBtn = target.closest('[data-rm-pick-source]');
            if (!pickerBtn) return;

            var source = String(pickerBtn.getAttribute('data-rm-pick-source') || '').trim();
            var kind = String(pickerBtn.getAttribute('data-rm-pick-kind') || '').trim();
            var targetInputId = String(pickerBtn.getAttribute('data-rm-pick-target') || '').trim();

            if (!targetInputId && pickerBtn.hasAttribute('data-rm-pick-row-path')) {
                var iconRow = pickerBtn.closest('.rm-icon-row');
                var pathField = iconRow ? iconRow.querySelector('.rm-icon-path') : null;
                if (pathField) {
                    targetInputId = String(pathField.id || '').trim();
                    if (!targetInputId) {
                        targetInputId = 'roomManagerIconPath_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
                        pathField.id = targetInputId;
                    }
                }
            }
            if (!source || !targetInputId) return;

            pickRoomManagerAsset(source, targetInputId, kind).catch(function (err) {
                roomStatus(err && err.message ? err.message : 'Failed to pick asset.', true);
            }).finally(function () {
                syncRoomManagerDraftFromEditor('appearance');
            });
        });

        window.addEventListener('startupSettingsChanged', function () {
            if (!panel.classList.contains('open')) return;
            captureCurrentStartupIntoRoomDraft();
        });
    }

    var _roomsInitPromise = null;
    var _roomsReadyResolve = null;
    var _roomsReadyReject = null;
    var ready = new Promise(function (resolve, reject) {
        _roomsReadyResolve = resolve;
        _roomsReadyReject = reject;
    });

    function resumePendingRoomInstall() {
        var operations = window.TSimOperations;
        if (!operations || typeof operations.list !== 'function') return;
        var pending = operations.list({ kind: 'room-install' }).find(function (operation) {
            return operation && !operations.isTerminal(operation) && operation.metadata && operation.metadata.manifestUrl;
        });
        if (!pending) return;
        var metadata = pending.metadata || {};
        trace('manifest-install:operation-resume', {
            operationId: pending.operationId,
            manifestUrl: metadata.manifestUrl
        });
        installRoomManifestFromUrl(metadata.manifestUrl, {
            operationId: pending.operationId,
            makeActive: !!metadata.makeActive,
            startupRequest: !!metadata.startupRequest,
            conflictMode: metadata.conflictMode || undefined,
            conflictChoice: metadata.conflictChoice || undefined,
            transactionalRequiredApps: metadata.transactionalRequiredApps !== false,
            autoInstallRequired: metadata.autoInstallRequired !== false,
            installPasses: Math.max(0, Number(metadata.installPasses) || 0) || undefined,
            deferRemoteSync: metadata.deferRemoteSync !== false,
            applyAfterInstall: !!metadata.applyAfterInstall,
            fullReload: metadata.fullReload !== false,
            cacheBust: metadata.cacheBust !== false
        }).catch(function (error) {
            trace('manifest-install:operation-resume-failed', {
                operationId: pending.operationId,
                manifestUrl: metadata.manifestUrl,
                error: String(error && error.message || error || 'unknown error')
            });
        });
    }

    async function initRooms() {
        trace('init:start');
        await waitForRoomsStartupIdentity();
        _lastRoomsStorageOwner = getRoomsUserName();
        bindRoomLoginSync();
        bindRoomSettingsMirrorSync();
        bindRoomBrandingApplyHook();
        try {
            await ensureLoaded(false, {
                skipSettingsRefreshWait: true,
                skipRemoteSync: true
            });
        } catch (e) {
            // keep runtime alive if rooms init fails
        }
        if (isRoomsLoginReady()) {
            setTimeout(function () {
                queueBackgroundRoomRefresh('init').then(function () {
                    refreshOpenRoomUi();
                }).catch(function () {
                    // ignore mirror refresh failures on init
                });
            }, 0);
        }
        updateStartMenuRoomLabel(_activeRoom);
        ensureRoomManagerBindings();
        window.addEventListener('playerIdentityContextChanged', handleRoomsIdentityContextChanged);
        bindRoomAutoSaveListeners();
        trace('init:done', {
            roomCount: _roomsById.size,
            activeRoomId: getActiveRoomId() || ''
        });
        setTimeout(resumePendingRoomInstall, 250);
    }

    function initializeRooms() {
        if (_roomsInitPromise) return _roomsInitPromise;
        _roomsInitPromise = initRooms().then(function (result) {
            if (_roomsReadyResolve) {
                _roomsReadyResolve(result);
                _roomsReadyResolve = null;
                _roomsReadyReject = null;
            }
            return result;
        }).catch(function (err) {
            if (_roomsReadyReject) {
                _roomsReadyReject(err);
                _roomsReadyResolve = null;
                _roomsReadyReject = null;
            }
            throw err;
        });
        return _roomsInitPromise;
    }

    var roomsApi = {
        ready: ready,
        initialize: initializeRooms,
        ensureLoaded: ensureLoaded,
        list: function () {
            if (!_loadPromise) {
                ensureLoaded().catch(function () {});
            }
            return listRooms();
        },
        listAsync: async function () {
            await ensureLoaded();
            return listRooms();
        },
        listCached: listCachedRooms,
        get: function (roomId) {
            if (!_loadPromise) {
                ensureLoaded().catch(function () {});
            }
            return getRoom(roomId);
        },
        getAsync: async function (roomId) {
            await ensureLoaded();
            return getRoom(roomId);
        },
        getActive: function () {
            if (!_loadPromise) {
                ensureLoaded().catch(function () {});
            }
            return getActiveRoom();
        },
        getActiveAsync: async function () {
            await ensureLoaded();
            return getActiveRoom();
        },
        getActiveId: function () {
            return getActiveRoomId();
        },
        getScreensaverPreset: function () {
            var id = getActiveRoomId();
            var room = _activeRoom && _activeRoom.id === id ? _activeRoom : _roomsById.get(id);
            var settings = room && room.theme && room.theme.shared && room.theme.shared.screensaverSettings;
            return settings && settings.scope === 'room' && settings.type ? { id: id, settings: clone(settings) } : null;
        },
        getSelectedRoomId: function () {
            return sanitizeRoomId(_roomManagerState.selectedId || _roomManagerState.selectedRoomId || '');
        },
        getLockMode: function () {
            return getRoomLockConfig(null).mode;
        },
        isHardLockActive: function () {
            return isHardLockActive(null);
        },
        isActionAllowed: function (actionName, context) {
            return isActionAllowed(actionName, context || null, null);
        },
        canLaunchPanel: function (panelId) {
            return canLaunchPanel(panelId, null);
        },
        isCapabilityEnabled: function (capability) {
            return isCapabilityEnabled(capability, null);
        },
        getPermissionProfile: function () {
            return clone(getRoomPermissionProfile(null));
        },
        getStartupPolicy: function () {
            return clone(getStartupPolicy(null));
        },
        buildStartupPlan: function (startupEntries) {
            return clone(buildStartupPlan(startupEntries, null));
        },
        verifyIntegrity: async function (roomId, options) {
            await ensureLoaded();
            var room = roomId ? _roomsById.get(sanitizeRoomId(roomId)) : (_activeRoom || _roomsById.get(getActiveRoomId()) || null);
            if (!room) return { checked: false, ok: true };
            return verifyRoomIntegrity(room, options || {});
        },
        getDefaultId: function () {
            return getDefaultRoomId();
        },
        setDefaultId: function (roomId) {
            return setDefaultRoomId(roomId);
        },
        getScopedStorageKey: getScopedStorageKey,
        isAppEnabled: isAppEnabled,
        enableAppForActiveRoom: enableAppForActiveRoom,
        filterVisibleApps: filterVisibleApps,
        resolveIconPath: resolveIconPath,
        getNormalizedThemeForRoomApply: getNormalizedThemeForRoomApply,
        resolveInitialRoom: resolveInitialRoom,
        apply: apply,
        applyInPlace: applyRoomInPlace,
        publishApplied: publishAppliedRoom,
        saveRoom: saveRoom,
        saveCurrentAsRoom: saveCurrentAsRoom,
        saveActiveRoomFromCurrent: saveActiveRoomFromCurrent,
        saveActiveRoomBrandingFromData: saveActiveRoomBrandingFromData,
        saveActiveRoomIconSetFromData: saveActiveRoomIconSetFromData,
        scheduleActiveRoomAutoSave: scheduleActiveRoomAutoSave,
        createRoomFromCurrentInteractive: createRoomFromCurrentInteractive,
        switchRoomInteractive: switchRoomInteractive,
        captureCurrentRoomSnapshot: captureCurrentRoomSnapshot,
        publishCurrentRoomSnapshot: publishCurrentRoomSnapshot,
        publishActiveRoomManifestInteractive: publishActiveRoomManifestInteractive,
        deleteRoom: removeRoom,
        importRoom: importRoom,
        exportRoom: exportRoom,
        installFromManifest: installRoomManifestFromUrl,
        installRequiredAppFromManifest: async function (manifestUrl, options) {
            await ensureLoaded();
            return installAppFromManifestUrl(manifestUrl, options || {});
        },
        toggleRoomManagerPanel: toggleRoomManagerPanel,
        openRoomManagerPanel: openRoomManagerPanel,
        openRoomsQuickDialog: openRoomsQuickDialog,
        closeRoomsQuickDialog: closeRoomsQuickDialog,
        getBrandingDebugState: function () {
            return {
                activeRoomId: getActiveRoomId(),
                activeRoom: buildDebugSafeClone(_activeRoom),
                domBranding: buildDebugSafeClone(getCurrentBrandingDomSnapshot(_activeRoom && _activeRoom.name ? _activeRoom.name : '')),
                lastBrandingDebug: buildDebugSafeClone(tryParseJsonString(getStoredItem(ROOM_BRANDING_DEBUG_KEY))),
                trace: buildDebugSafeClone(readBrandingTrace())
            };
        },
        getBrandingTrace: function () {
            return buildDebugSafeClone(readBrandingTrace());
        },
        getBrandingTraceSummary: function (limitInput) {
            var limit = Number(limitInput);
            if (!Number.isFinite(limit) || limit <= 0) limit = 20;
            var trace = readBrandingTrace();
            return buildDebugSafeClone(trace.slice(-limit).map(buildBrandingTraceSummaryEntry));
        },
        getBrandingTraceText: function (limitInput) {
            try {
                return JSON.stringify(this.getBrandingTraceSummary(limitInput), null, 2);
            } catch (e) {
                return '[]';
            }
        },
        clearBrandingTrace: function () {
            try {
                removeStoredItem(ROOM_BRANDING_TRACE_KEY);
                removeStoredItem(ROOM_BRANDING_DEBUG_KEY);
                return true;
            } catch (e) {
                return false;
            }
        }
    };

    window.rooms = roomsApi;
    window.toggleRoomManagerPanel = function () {
        toggleRoomManagerPanel().catch(function () {});
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
            initializeRooms().catch(function () {});
        });
    } else {
        initializeRooms().catch(function () {});
    }
})();
