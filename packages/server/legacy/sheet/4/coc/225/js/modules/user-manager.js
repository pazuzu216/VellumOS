// ===== LOCAL USER MANAGEMENT =====
// Multi-user authentication, user/group database, login screen, admin UI.
// Stores user data in appStorage for permission-free boot access.
// Keeps a VFS cache at system/etc/ and syncs shared server state to normal remote storage.

(function () {
    'use strict';

    // ========== Constants ==========
    var STORAGE_USERS = 'coc_os_users';
    var STORAGE_SHADOW = 'coc_os_shadow';
    var STORAGE_GROUPS = 'coc_os_groups';
    var STORAGE_SESSION = 'coc_os_session';
    var STORAGE_LOCAL_AUTH_SECRET = 'coc_os_local_auth_secret_v1';
    var STORAGE_ROAMING_SYSTEM_ETC_RELOAD_GUARD = 'coc_roaming_system_etc_reload_guard';
    var STORAGE_ROAMING_HOME_RELOAD_GUARD = 'coc_roaming_home_reload_guard';
    var STORAGE_ROAMING_LAST_AUTO_RELOAD = 'coc_roaming_last_auto_reload_at';
    var STORAGE_APP_RELOAD_BLOCKED_NOTICE = 'coc_app_reload_blocked_notice_v1';
    var STORAGE_ROAMING_TRACE = '__vellumos_roaming_trace__';
    var VFS_APPID = 'system';
    var SYSTEM_DIR = 'system';
    var SYSTEM_ETC_DIR = 'system/etc';
    var SYSTEM_USERS_PATH = SYSTEM_ETC_DIR + '/users.json';
    var SYSTEM_SHADOW_PATH = SYSTEM_ETC_DIR + '/shadow.json';
    var SYSTEM_GROUPS_PATH = SYSTEM_ETC_DIR + '/groups.json';
    var SYSTEM_ETC_REMOTE_DIR = '~_shared/appdata/coc/etc';
    var SYSTEM_USERS_REMOTE_PATH = SYSTEM_ETC_REMOTE_DIR + '/users.json';
    var SYSTEM_SHADOW_REMOTE_PATH = SYSTEM_ETC_REMOTE_DIR + '/shadow.json';
    var SYSTEM_GROUPS_REMOTE_PATH = SYSTEM_ETC_REMOTE_DIR + '/groups.json';
    var HOME_MIRROR_SUBDIRS = ['.config', 'Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Videos'];
    var DEFAULT_KDF = { timeCost: 3, memoryCost: 65536, parallelism: 1 };
    var MAX_FAILED = 5;
    var LOCKOUT_MS = 5 * 60 * 1000; // 5 minutes
    var ROAMING_AUTO_RELOAD_THROTTLE_MS = 45000;

    // ========== State ==========
    var _users = null;       // { version, users: {}, nextUid }
    var _shadow = null;      // { version, users: {} }
    var _groups = null;      // { version, groups: {}, nextGid }
    var _session = null;     // { username, loginTime }
    var _initialized = false;
    var _initPromise = null;
    var _loginScreenEl = null;
    var _clockInterval = null;
    var _selectedUser = null;
    var _loginResolve = null;
    var _localAuthSecret = null;
    var _reloadPending = false;
    var _systemEtcPushTimer = null;
    var _systemEtcPushPending = false;
    var _restoreFromMirrorAttempted = false;
    var _userHomeMirrorPromises = {};
    var _homeDirCreationPromises = {};
    var _homeDirsPrepared = {};
    var _userHomeMirrorReloadPending = false;
    var _pendingUserHomeMirrorPulls = {};
    var _homeMirrorBackgroundQueue = Promise.resolve();
    var _homeMirrorBackgroundQueued = {};
    var _homeRemoteProviderRoots = {};
    var _serverIdentityReconcilePromise = Promise.resolve();
    var _serverLinkPromptKey = '';
    var ROAMING_TRACE_LIMIT = 240;

    function _readRoamingTrace() {
        try {
            if (!window.localStorage) return [];
            var raw = window.localStorage.getItem(STORAGE_ROAMING_TRACE);
            if (!raw) return [];
            var parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    }

    function _writeRoamingTrace(entries) {
        try {
            if (!window.localStorage) return;
            window.localStorage.setItem(STORAGE_ROAMING_TRACE, JSON.stringify((entries || []).slice(-ROAMING_TRACE_LIMIT)));
        } catch (e) {
            // ignore
        }
    }

    function _traceRoaming(stage, details) {
        try {
            var entry = {
                ts: Date.now(),
                iso: new Date().toISOString(),
                stage: String(stage || '').trim() || 'unknown'
            };
            if (details && typeof details === 'object') {
                Object.keys(details).forEach(function (key) {
                    entry[key] = details[key];
                });
            }
            var entries = _readRoamingTrace();
            entries.push(entry);
            _writeRoamingTrace(entries);
            return entry;
        } catch (e) {
            return null;
        }
    }

    window.vellumRoamingDebug = window.vellumRoamingDebug || {};
    window.vellumRoamingDebug.getTrace = function () {
        return _readRoamingTrace();
    };
    window.vellumRoamingDebug.clearTrace = function () {
        _writeRoamingTrace([]);
        return true;
    };

    // ========== Utilities ==========

    function _cloneJson(value) {
        if (value == null) return value;
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (e) {
            return value;
        }
    }

    function _normalizeServerLink(link) {
        if (!link || typeof link !== 'object') return null;
        var serverUsername = String(link.serverUsername || '').trim().toLowerCase();
        if (!serverUsername) return null;
        return {
            serverUsername: serverUsername,
            serverDisplayName: String(link.serverDisplayName || serverUsername).trim() || serverUsername,
            lastKnownRole: String(link.lastKnownRole || '').trim().toUpperCase(),
            linkedAt: Number(link.linkedAt) || Date.now(),
            linkState: String(link.linkState || 'linked').trim() || 'linked'
        };
    }

    function _ensureUserRecordDefaults(user) {
        if (!user || typeof user !== 'object') return false;
        var changed = false;
        if (user.lastLogin === undefined) {
            user.lastLogin = null;
            changed = true;
        }
        if (!Object.prototype.hasOwnProperty.call(user, 'serverLink')) {
            user.serverLink = null;
            changed = true;
        } else {
            var normalized = _normalizeServerLink(user.serverLink);
            if (JSON.stringify(normalized) !== JSON.stringify(user.serverLink || null)) {
                user.serverLink = normalized;
                changed = true;
            }
        }
        return changed;
    }

    function _ensureAllUserRecordDefaults() {
        if (!_users || !_users.users) return false;
        var changed = false;
        Object.keys(_users.users).forEach(function (username) {
            if (_ensureUserRecordDefaults(_users.users[username])) changed = true;
        });
        return changed;
    }

    function _setUserServerLink(username, link) {
        if (!username || !_users || !_users.users || !_users.users[username]) return null;
        var normalized = _normalizeServerLink(link);
        var user = _users.users[username];
        if (JSON.stringify(user.serverLink || null) === JSON.stringify(normalized)) {
            return normalized;
        }
        user.serverLink = normalized;
        user.modified = Date.now();
        _saveDb();
        return normalized;
    }

    function _countLocalAdmins() {
        if (!_groups || !_groups.groups || !_groups.groups.admin || !Array.isArray(_groups.groups.admin.members)) {
            return 0;
        }
        return _groups.groups.admin.members.filter(function (username) {
            return !!(_users && _users.users && _users.users[username]);
        }).length;
    }

    function _hasPasswordSet(username) {
        return !!(_shadow && _shadow.users && _shadow.users[username] && _shadow.users[username].passwordHash);
    }

    function _getServerSessionState() {
        try {
            if (window.loginManager && typeof window.loginManager.getSessionState === 'function') {
                return window.loginManager.getSessionState() || null;
            }
        } catch (e) { /* ignore */ }
        try {
            if (!window.loginManager) return null;
            return {
                loggedIn: !!(window.loginManager.isLoggedIn && window.loginManager.isLoggedIn()),
                offline: !!(window.loginManager.isOffline && window.loginManager.isOffline()),
                username: String((window.loginManager.getUsername && window.loginManager.getUsername()) || '').trim().toLowerCase(),
                displayName: String((window.loginManager.getUsername && window.loginManager.getUsername()) || '').trim(),
                isGM: !!(window.loginManager.isGM && window.loginManager.isGM()),
                role: String((window.loginManager.getRole && window.loginManager.getRole()) || '').trim().toUpperCase(),
                accountGM: String((window.loginManager.getAccountGM && window.loginManager.getAccountGM()) || '').trim(),
                isGameGM: !!(window.loginManager.isGameGM && window.loginManager.isGameGM())
            };
        } catch (e2) {
            return null;
        }
    }

    function _isLinkedServerSession(localUsername, serverSession) {
        if (!localUsername || !serverSession || !serverSession.loggedIn || serverSession.offline) return false;
        return String(localUsername).trim().toLowerCase() === String(serverSession.username || '').trim().toLowerCase();
    }

    function _buildEffectiveRoles(localGroups, serverSession, linked) {
        var roles = [];
        (localGroups || []).forEach(function (group) {
            if (roles.indexOf(group) === -1) roles.push(group);
        });
        if (linked && serverSession && serverSession.loggedIn && !serverSession.offline) {
            if (serverSession.role) {
                var roleName = 'server:' + String(serverSession.role || '').trim().toLowerCase();
                if (roles.indexOf(roleName) === -1) roles.push(roleName);
            }
            if (serverSession.isGM) {
                if (roles.indexOf('server:gm') === -1) roles.push('server:gm');
                if (roles.indexOf('effective-admin') === -1) roles.push('effective-admin');
            }
        }
        return roles;
    }

    function _dispatchIdentityContextChanged(reason) {
        try {
            var detail = getEffectiveIdentity();
            detail.reason = String(reason || '').trim() || '';
            window.dispatchEvent(new CustomEvent('identityContextChanged', { detail: detail }));
        } catch (e) { /* ignore */ }
    }

    function _uint8ToHex(bytes) {
        var hex = '';
        for (var i = 0; i < bytes.length; i++) {
            hex += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
        }
        return hex;
    }

    function _uint8ToBase64(bytes) {
        var str = '';
        for (var i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
        return btoa(str);
    }

    function _base64ToUint8(b64) {
        var bin = atob(b64);
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes;
    }

    function _constantTimeEqual(a, b) {
        if (a.length !== b.length) return false;
        var diff = 0;
        for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
        return diff === 0;
    }

    function _generateSalt() {
        return crypto.getRandomValues(new Uint8Array(16));
    }

    function _escHtml(s) {
        var el = document.createElement('span');
        el.textContent = s || '';
        return el.innerHTML;
    }

    function _avatarHue(username) {
        var hue = 0;
        for (var i = 0; i < username.length; i++) hue = (hue + username.charCodeAt(i) * 37) % 360;
        return hue;
    }

    function _relativeTime(ts) {
        if (!ts) return 'never';
        var diff = Date.now() - ts;
        if (diff < 60000) return 'just now';
        var mins = Math.floor(diff / 60000);
        if (mins < 60) return mins + ' min ago';
        var hours = Math.floor(mins / 60);
        if (hours < 24) return hours + (hours === 1 ? ' hour ago' : ' hours ago');
        var days = Math.floor(hours / 24);
        if (days < 30) return days + (days === 1 ? ' day ago' : ' days ago');
        var months = Math.floor(days / 30);
        return months + (months === 1 ? ' month ago' : ' months ago');
    }

    // ========== Avatar Helpers ==========

    function _compressAvatar(dataURL) {
        return new Promise(function (resolve, reject) {
            var img = new Image();
            img.onload = function () {
                var maxDim = 96;
                var w = img.width, h = img.height;
                var ratio = Math.min(maxDim / w, maxDim / h, 1);
                var canvas = document.createElement('canvas');
                canvas.width = Math.round(w * ratio);
                canvas.height = Math.round(h * ratio);
                var ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/jpeg', 0.8));
            };
            img.onerror = function () { reject(new Error('Failed to load image')); };
            img.src = dataURL;
        });
    }

    async function setAvatar(username, dataURL) {
        if (!username || !_users.users[username]) throw new Error('User not found');
        var compressed = dataURL ? await _compressAvatar(dataURL) : null;
        modifyUser(username, { avatar: compressed });
        return compressed;
    }

    function removeAvatar(username) {
        if (!username || !_users.users[username]) throw new Error('User not found');
        modifyUser(username, { avatar: null });
    }

    function getAvatarHTML(username, size) {
        size = size || 40;
        var user = _users ? _users.users[username] : null;
        var displayName = (user && user.displayName) || username || '?';
        var initial = displayName.charAt(0).toUpperCase();
        var hue = _avatarHue(username || '');

        if (user && user.avatar) {
            var img = document.createElement('img');
            img.src = user.avatar;
            img.alt = initial;
            img.style.cssText = 'width:' + size + 'px;height:' + size + 'px;border-radius:50%;object-fit:cover;display:block;';
            return img;
        }

        var el = document.createElement('div');
        el.textContent = initial;
        el.style.cssText = 'width:' + size + 'px;height:' + size + 'px;border-radius:50%;' +
            'background:hsl(' + hue + ',40%,35%);color:#fff;display:flex;align-items:center;' +
            'justify-content:center;font-size:' + Math.round(size * 0.48) + 'px;font-weight:600;flex-shrink:0;';
        return el;
    }

    // ========== Storage (appStorage) ==========

    function _getStore() {
        return window.appStorage || localStorage;
    }

    function _getRoamingGuardStore() {
        try {
            return window.localStorage || null;
        } catch (e) {
            return null;
        }
    }

    function _normalizeRoamingGuardValue(value) {
        return String(value || '').trim().toLowerCase();
    }

    function _getServerRoamingIdentity(detail) {
        var serverUser = detail && detail.username ? detail.username : '';
        serverUser = _normalizeRoamingGuardValue(serverUser);
        if (serverUser) return serverUser;
        try {
            serverUser = _normalizeRoamingGuardValue(_getStore().getItem('coc_login_username'));
        } catch (e) {
            serverUser = '';
        }
        return serverUser;
    }

    function _getRoamingReloadGuardValue(kind, detail, localUsername) {
        var serverUser = _getServerRoamingIdentity(detail);
        if (!serverUser) return '';
        if (kind === 'systemEtc') return serverUser;
        var localUser = _normalizeRoamingGuardValue(localUsername || getCurrentUser());
        return serverUser + '|' + localUser;
    }

    function _hasRoamingReloadGuard(kind, detail, localUsername) {
        var store = _getRoamingGuardStore();
        var key = kind === 'systemEtc' ? STORAGE_ROAMING_SYSTEM_ETC_RELOAD_GUARD : STORAGE_ROAMING_HOME_RELOAD_GUARD;
        var value = _getRoamingReloadGuardValue(kind, detail, localUsername);
        if (!store || !value) return false;
        try {
            return store.getItem(key) === value;
        } catch (e) {
            return false;
        }
    }

    function _setRoamingReloadGuard(kind, detail, localUsername) {
        var store = _getRoamingGuardStore();
        var key = kind === 'systemEtc' ? STORAGE_ROAMING_SYSTEM_ETC_RELOAD_GUARD : STORAGE_ROAMING_HOME_RELOAD_GUARD;
        var value = _getRoamingReloadGuardValue(kind, detail, localUsername);
        if (!store || !value) return;
        try {
            store.setItem(key, value);
        } catch (e) {
            // ignore guard persistence failures
        }
    }

    function _clearRoamingReloadGuards() {
        var store = _getRoamingGuardStore();
        if (!store) return;
        try {
            store.removeItem(STORAGE_ROAMING_SYSTEM_ETC_RELOAD_GUARD);
            store.removeItem(STORAGE_ROAMING_HOME_RELOAD_GUARD);
            store.removeItem(STORAGE_ROAMING_LAST_AUTO_RELOAD);
        } catch (e) {
            // ignore guard clear failures
        }
    }

    function _hasRecentRoamingAutoReload() {
        var store = _getRoamingGuardStore();
        if (!store) return false;
        try {
            var raw = parseInt(store.getItem(STORAGE_ROAMING_LAST_AUTO_RELOAD) || '0', 10);
            if (!raw) return false;
            return (Date.now() - raw) < ROAMING_AUTO_RELOAD_THROTTLE_MS;
        } catch (e) {
            return false;
        }
    }

    function _markRoamingAutoReload() {
        var store = _getRoamingGuardStore();
        if (!store) return;
        try {
            store.setItem(STORAGE_ROAMING_LAST_AUTO_RELOAD, String(Date.now()));
        } catch (e) {
            // ignore timestamp persistence failures
        }
    }

    function _attemptRoamingAutoReload(kind, detail, localUsername) {
        _setRoamingReloadGuard(kind, detail, localUsername);
        if (window.__vellumReloadControl && typeof window.__vellumReloadControl.requestReload === 'function') {
            try {
                var activeStore = _getRoamingGuardStore();
                if (activeStore) {
                    activeStore.setItem(STORAGE_APP_RELOAD_BLOCKED_NOTICE, JSON.stringify({
                        reason: 'user-manager-' + kind + '-restore',
                        at: Date.now(),
                        blockedBy: 'roaming-auto-reload-disabled'
                    }));
                }
            } catch (disabledNoticeErr) {
                // ignore notice persistence failures
            }
            return false;
        }
        try {
            var pendingStore = _getRoamingGuardStore();
            if (pendingStore) {
                pendingStore.setItem(STORAGE_APP_RELOAD_BLOCKED_NOTICE, JSON.stringify({
                    reason: 'user-manager-' + kind + '-restore',
                    at: Date.now(),
                    blockedBy: 'roaming-auto-reload-disabled'
                }));
            }
        } catch (noticeErr) {
            // ignore notice persistence failures
        }
        return false;
    }

    function _normalizeLocalAuthSecretRecord(raw) {
        if (!raw || typeof raw !== 'object') return null;
        var username = String(raw.username || '').trim().toLowerCase();
        var secret = (typeof raw.secret === 'string') ? raw.secret : '';
        if (!username || !secret) return null;
        return {
            username: username,
            secret: secret,
            ts: Number(raw.ts || 0) || Date.now()
        };
    }

    function _readPersistedLocalAuthSecret() {
        try {
            if (!window.sessionStorage) return null;
            var raw = window.sessionStorage.getItem(STORAGE_LOCAL_AUTH_SECRET);
            if (!raw) return null;
            return _normalizeLocalAuthSecretRecord(JSON.parse(raw));
        } catch (e) {
            return null;
        }
    }

    function _persistLocalAuthSecret(secret, username) {
        var cleanUsername = String(username || '').trim().toLowerCase();
        var cleanSecret = (typeof secret === 'string') ? secret : '';
        _localAuthSecret = cleanSecret || null;
        try {
            if (!window.sessionStorage) return;
            if (!cleanUsername || !cleanSecret) {
                window.sessionStorage.removeItem(STORAGE_LOCAL_AUTH_SECRET);
                return;
            }
            window.sessionStorage.setItem(STORAGE_LOCAL_AUTH_SECRET, JSON.stringify({
                username: cleanUsername,
                secret: cleanSecret,
                ts: Date.now()
            }));
        } catch (e) {
            // ignore local auth secret persistence failures
        }
    }

    function _getLocalAuthSecretForUser(username) {
        var cleanUsername = String(username || '').trim().toLowerCase();
        if (!cleanUsername) return '';
        if (typeof _localAuthSecret === 'string' && _localAuthSecret) {
            if (!_session || !_session.username || String(_session.username).trim().toLowerCase() === cleanUsername) {
                return _localAuthSecret;
            }
        }
        var persisted = _readPersistedLocalAuthSecret();
        if (!persisted || !persisted.secret) return '';
        if (persisted.username !== cleanUsername) return '';
        _localAuthSecret = String(persisted.secret || '') || null;
        return _localAuthSecret || '';
    }

    function _loadDb() {
        var store = _getStore();
        try { _users = JSON.parse(store.getItem(STORAGE_USERS)); } catch (e) { _users = null; }
        try { _shadow = JSON.parse(store.getItem(STORAGE_SHADOW)); } catch (e) { _shadow = null; }
        try { _groups = JSON.parse(store.getItem(STORAGE_GROUPS)); } catch (e) { _groups = null; }
        try { _session = JSON.parse(store.getItem(STORAGE_SESSION)); } catch (e) { _session = null; }
    }

    function _writeDbToStore() {
        var store = _getStore();
        store.setItem(STORAGE_USERS, JSON.stringify(_users));
        store.setItem(STORAGE_SHADOW, JSON.stringify(_shadow));
        store.setItem(STORAGE_GROUPS, JSON.stringify(_groups));
    }

    function _saveDb() {
        _writeDbToStore();
        _mirrorToVFS();
    }

    function _saveSession() {
        var store = _getStore();
        if (_session) {
            store.setItem(STORAGE_SESSION, JSON.stringify(_session));
        } else {
            store.removeItem(STORAGE_SESSION);
        }
    }

    // ========== Password Hashing (Argon2id) ==========

    async function _hashPassword(password, salt, params) {
        if (!password) return null;
        params = params || DEFAULT_KDF;
        if (window.argon2Ready) await window.argon2Ready;
        var rawBytes = await window.argon2Hash(password, salt, params);
        return _uint8ToHex(rawBytes);
    }

    async function _verifyPassword(password, username) {
        var rec = _shadow && _shadow.users && _shadow.users[username];
        if (!rec) return false;
        // No password set — accept empty
        if (!rec.passwordHash) return (!password || password === '');
        // Password required but none given
        if (!password) return false;
        // Check lockout
        if (rec.lockedUntil && Date.now() < rec.lockedUntil) return false;
        // Hash and compare
        var salt = _base64ToUint8(rec.salt);
        var hash = await _hashPassword(password, salt, rec.kdfParams || DEFAULT_KDF);
        return _constantTimeEqual(hash, rec.passwordHash);
    }

    // ========== Home Directories ==========

    function _isLazyProtectedHomeRoot(path) {
        try {
            if (!window.storageE2EE || typeof window.storageE2EE.getProtectedRootSpec !== 'function') return false;
            var spec = window.storageE2EE.getProtectedRootSpec(path);
            return !!(spec && !String(spec.relativePath || '').trim());
        } catch (e) {
            return false;
        }
    }

    function _createHomeDir(username) {
        if (!window.virtualFS) return Promise.resolve(false);
        var cacheKey = String(username || '').trim().toLowerCase();
        if (!cacheKey) return Promise.resolve(false);
        if (_homeDirsPrepared[cacheKey]) return Promise.resolve(true);
        if (_homeDirCreationPromises[cacheKey]) return _homeDirCreationPromises[cacheKey];
        var home = 'home/' + username;
        var subdirs = [
            '.config',
            'AppData',
            'Desktop',
            'Documents',
            'Downloads',
            'Music',
            'Pictures',
            'Videos',
            'public_html'
        ];
        var dirs = ['home', home];
        for (var i = 0; i < subdirs.length; i++) {
            dirs.push(home + '/' + subdirs[i]);
        }
        // Protected roots are virtual. Hydrating all seven here makes every login
        // download remote manifests before any of those directories are used.
        var eagerDirs = dirs.filter(function (dirPath) {
            return !_isLazyProtectedHomeRoot(dirPath);
        });
        // Create directories, then set ownership
        var chain = Promise.resolve();
        eagerDirs.forEach(function (d) {
            chain = chain.then(function () {
                return window.virtualFS.mkdir(d, VFS_APPID).catch(function () { /* exists */ });
            });
        });
        // Set ownership on user's dirs (not the parent 'home')
        var creationPromise = chain.then(function () {
            var p = Promise.resolve();
            for (var j = 0; j < eagerDirs.length; j++) {
                if (eagerDirs[j] === 'home') continue;
                (function (d) {
                    p = p.then(function () {
                        return window.virtualFS.chown(d, username).catch(function () { /* ignore */ });
                    });
                })(eagerDirs[j]);
            }
            return p;
        }).then(function () {
            _homeDirsPrepared[cacheKey] = true;
            return true;
        }).catch(function () {
            return false; /* VFS not ready */
        }).then(function (result) {
            delete _homeDirCreationPromises[cacheKey];
            return result;
        });
        _homeDirCreationPromises[cacheKey] = creationPromise;
        return creationPromise;
    }

    function _canUseSystemEtcMirror() {
        return !!(
            window.virtualFS &&
            window.serverFiles &&
            typeof window.serverFiles.downloadFile === 'function' &&
            typeof window.serverFiles.uploadFile === 'function' &&
            typeof window.serverFiles.mkdir === 'function'
        );
    }

    function _normalizeSystemEtcRemotePath(path) {
        var raw = String(path || '').replace(/\0/g, '').replace(/\\/g, '/').trim();
        if (!raw) return '';
        var prefix = '';
        if (raw.charAt(0) === '~') {
            prefix = '~';
            raw = raw.slice(1);
        }
        var parts = raw.split('/').filter(function (segment) {
            return segment !== '' && segment !== '.' && segment !== '..';
        });
        return prefix + parts.join('/');
    }

    function _isRemoteSystemEtcAvailable() {
        if (!_canUseSystemEtcMirror()) return false;
        try {
            if (window.loginManager && typeof window.loginManager.isLoggedIn === 'function') {
                if (!window.loginManager.isLoggedIn()) return false;
                if (typeof window.loginManager.isOffline === 'function' && window.loginManager.isOffline()) return false;
            }
        } catch (e) {
            return false;
        }
        return true;
    }

    function _canPushSystemEtcRemote() {
        return _isRemoteSystemEtcAvailable() && isAdmin();
    }

    function _getSystemEtcLogicalPathFromRemote(path) {
        var normalized = _normalizeSystemEtcRemotePath(path);
        if (normalized === _normalizeSystemEtcRemotePath(SYSTEM_USERS_REMOTE_PATH)) return SYSTEM_USERS_PATH;
        if (normalized === _normalizeSystemEtcRemotePath(SYSTEM_SHADOW_REMOTE_PATH)) return SYSTEM_SHADOW_PATH;
        if (normalized === _normalizeSystemEtcRemotePath(SYSTEM_GROUPS_REMOTE_PATH)) return SYSTEM_GROUPS_PATH;
        return '';
    }

    function _useProtectedSystemEtc() {
        return !!(
            window.storageE2EE &&
            typeof window.storageE2EE.isProtectedPath === 'function' &&
            window.storageE2EE.isProtectedPath(SYSTEM_USERS_PATH)
        );
    }

    async function _ensureSystemEtcServerDir() {
        if (!_canPushSystemEtcRemote()) return false;
        var normalized = _normalizeSystemEtcRemotePath(SYSTEM_ETC_REMOTE_DIR);
        if (!normalized) return false;
        var parts = normalized.split('/').filter(Boolean);
        var current = '';
        for (var i = 0; i < parts.length; i++) {
            current = current ? (current + '/' + parts[i]) : parts[i];
            try {
                await window.serverFiles.mkdir(current);
            } catch (eMkdir) {
                var message = String(eMkdir && eMkdir.message || eMkdir || '').trim();
                if (message !== 'ALREADY_EXISTS') throw eMkdir;
            }
        }
        return true;
    }

    async function _readJsonFromSystemEtcRemote(path) {
        if (_useProtectedSystemEtc() && window.storageE2EE && typeof window.storageE2EE.readJson === 'function') {
            var logicalPath = _getSystemEtcLogicalPathFromRemote(path);
            if (!logicalPath) return null;
            return window.storageE2EE.readJson(logicalPath);
        }
        if (!_isRemoteSystemEtcAvailable()) return null;
        try {
            var result = await window.serverFiles.downloadFile(path, { responseType: 'blob' });
            var blob = result && result.blob instanceof Blob
                ? result.blob
                : new Blob([result && result.content ? result.content : ''], { type: 'application/json' });
            var text = typeof blob.text === 'function' ? await blob.text() : '';
            if (!text) return null;
            var parsed = JSON.parse(text);
            return parsed && typeof parsed === 'object' ? parsed : null;
        } catch (e) {
            var message = String(e && e.message || e || '').trim();
            if (message === 'FILE_NOT_FOUND' || message === 'DIR_NOT_FOUND' || message === 'NOT_LOGGED_IN' || message === 'PERMISSION_DENIED') {
                return null;
            }
            return null;
        }
    }

    async function _writeJsonToSystemEtcRemote(path, payload) {
        if (_useProtectedSystemEtc() && window.storageE2EE && typeof window.storageE2EE.writeJson === 'function') {
            if (!_canPushSystemEtcRemote()) return false;
            var logicalPath = _getSystemEtcLogicalPathFromRemote(path);
            if (!logicalPath) return false;
            try {
                await window.storageE2EE.writeJson(logicalPath, payload, VFS_APPID, { promptIfMissing: false });
                return true;
            } catch (eProtectedWrite) {
                return false;
            }
        }
        if (!_canPushSystemEtcRemote()) return false;
        try {
            var normalized = _normalizeSystemEtcRemotePath(path);
            var slashIdx = normalized.lastIndexOf('/');
            var dirPath = slashIdx >= 0 ? normalized.substring(0, slashIdx) : '';
            var fileName = slashIdx >= 0 ? normalized.substring(slashIdx + 1) : normalized;
            if (!fileName) return false;
            if (dirPath) {
                await _ensureSystemEtcServerDir();
            }
            await window.serverFiles.uploadFile(fileName, new Blob([JSON.stringify(payload, null, 2)], {
                type: 'application/json'
            }), dirPath, { allowHttpFallback: true });
            return true;
        } catch (e) {
            return false;
        }
    }

    function _buildSystemEtcSnapshot() {
        if (!_isValidDbShape(_users, _shadow, _groups)) return null;
        return {
            users: _cloneJson(_users),
            shadow: _cloneJson(_shadow),
            groups: _cloneJson(_groups)
        };
    }

    async function _writeSystemEtcSnapshotToVfs(snapshot) {
        if (!snapshot || !_isValidDbShape(snapshot.users, snapshot.shadow, snapshot.groups) || !window.virtualFS) return false;
        try {
            var nonInteractiveOptions = { promptIfMissing: false };
            await window.virtualFS.mkdir(SYSTEM_DIR, VFS_APPID, nonInteractiveOptions).catch(function () {});
            await window.virtualFS.mkdir(SYSTEM_ETC_DIR, VFS_APPID, nonInteractiveOptions).catch(function () {});
            await window.virtualFS.write(SYSTEM_USERS_PATH, JSON.stringify(snapshot.users, null, 2), VFS_APPID, 'application/json', nonInteractiveOptions);
            await window.virtualFS.write(SYSTEM_SHADOW_PATH, JSON.stringify(snapshot.shadow, null, 2), VFS_APPID, 'application/json', nonInteractiveOptions);
            await window.virtualFS.write(SYSTEM_GROUPS_PATH, JSON.stringify(snapshot.groups, null, 2), VFS_APPID, 'application/json', nonInteractiveOptions);
            if (typeof window.virtualFS.chmod === 'function') {
                try { await window.virtualFS.chmod(SYSTEM_USERS_PATH, '664'); } catch (eUsersChmod) {}
                try { await window.virtualFS.chmod(SYSTEM_SHADOW_PATH, '664'); } catch (eShadowChmod) {}
                try { await window.virtualFS.chmod(SYSTEM_GROUPS_PATH, '664'); } catch (eGroupsChmod) {}
            }
            return true;
        } catch (e) {
            return false;
        }
    }

    async function _readSystemEtcSnapshotFromRemote() {
        var users = await _readJsonFromSystemEtcRemote(SYSTEM_USERS_REMOTE_PATH);
        var shadow = await _readJsonFromSystemEtcRemote(SYSTEM_SHADOW_REMOTE_PATH);
        var groups = await _readJsonFromSystemEtcRemote(SYSTEM_GROUPS_REMOTE_PATH);
        if (!_isValidDbShape(users, shadow, groups)) return null;
        return {
            users: users,
            shadow: shadow,
            groups: groups
        };
    }

    function _canUseHomeMirror() {
        return !!(
            window.virtualFS &&
            typeof window.virtualFS.registerProvider === 'function' &&
            typeof window.virtualFS.unregisterProvider === 'function' &&
            window.serverFiles &&
            typeof window.serverFiles.listDir === 'function' &&
            typeof window.serverFiles.downloadFile === 'function' &&
            typeof window.serverFiles.uploadFile === 'function' &&
            typeof window.serverFiles.mkdir === 'function' &&
            typeof window.serverFiles.deleteFile === 'function'
        );
    }

    function _getUserHomeMirrorDirs(username) {
        var safeUser = String(username || '').trim().replace(/[\\\/]+/g, '');
        if (!safeUser) return [];
        var root = 'home/' + safeUser;
        return HOME_MIRROR_SUBDIRS.map(function (part) {
            return root + '/' + part;
        });
    }

    function _normalizeHomeRelPath(path) {
        return String(path || '')
            .replace(/\0/g, '')
            .replace(/\\/g, '/')
            .split('/')
            .filter(function (segment) {
                return segment !== '' && segment !== '.' && segment !== '..';
            })
            .join('/');
    }

    function _joinHomeRemotePath(basePath, relPath) {
        var base = _normalizeHomeRelPath(basePath);
        var rel = _normalizeHomeRelPath(relPath);
        if (!base) return rel;
        if (!rel) return base;
        return base + '/' + rel;
    }

    function _remoteHomeFileName(path) {
        var normalized = _normalizeHomeRelPath(path);
        if (!normalized) return '';
        var parts = normalized.split('/');
        return parts[parts.length - 1] || '';
    }

    function _inferRemoteHomeMime(path) {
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
        if (/\.mp4$/i.test(lower)) return 'video/mp4';
        if (/\.webm$/i.test(lower)) return 'video/webm';
        return 'application/octet-stream';
    }

    function _getRemoteHomeProviderSpec(rootPath) {
        var normalizedRoot = String(rootPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        var parts = normalizedRoot.split('/').filter(Boolean);
        if (parts.length < 3 || parts[0] !== 'home') return null;
        var owner = String(parts[1] || '').trim().replace(/[^a-zA-Z0-9._-]/g, '_');
        var baseDir = String(parts[2] || '').trim();
        if (!owner || !baseDir) return null;
        return {
            rootPath: normalizedRoot,
            owner: owner,
            baseDir: baseDir,
            cacheRoot: 'system/cache/home/' + owner + '/' + baseDir
        };
    }

    function _getRemoteStorageOwnerForLocalUser(localUsername) {
        var cleanLocal = String(localUsername || '').trim().toLowerCase();
        if (!cleanLocal) return '';
        var localUser = _users && _users.users ? _users.users[cleanLocal] : null;
        _ensureUserRecordDefaults(localUser);
        var linkedServerUser = localUser && localUser.serverLink && localUser.serverLink.serverUsername
            ? String(localUser.serverLink.serverUsername || '').trim().toLowerCase()
            : '';
        var currentLocalUser = String(getCurrentUser() || '').trim().toLowerCase();
        if (cleanLocal && currentLocalUser && cleanLocal === currentLocalUser) {
            var activeServerSession = _getServerSessionState();
            var activeServerUser = activeServerSession && activeServerSession.loggedIn && !activeServerSession.offline
                ? String(activeServerSession.username || '').trim().toLowerCase()
                : '';
            if (activeServerUser) return activeServerUser;
        }
        return linkedServerUser || cleanLocal;
    }

    function _getRemoteHomeBaseDir(spec) {
        if (!spec || !spec.owner || !spec.baseDir) return '';
        var currentLocalUser = String(getCurrentUser() || '').trim().toLowerCase();
        var remoteOwner = _getRemoteStorageOwnerForLocalUser(spec.owner);
        if (!remoteOwner) return '';
        var activeServerSession = _getServerSessionState();
        var activeServerUser = activeServerSession && activeServerSession.loggedIn && !activeServerSession.offline
            ? String(activeServerSession.username || '').trim().toLowerCase()
            : '';
        if (currentLocalUser && String(spec.owner || '').trim().toLowerCase() === currentLocalUser && activeServerUser && remoteOwner === activeServerUser) {
            return spec.baseDir;
        }
        return '~' + remoteOwner + '/' + spec.baseDir;
    }

    function _buildRemoteHomeServerPathAliases(spec, relPath) {
        var rel = _normalizeHomeRelPath(relPath);
        var seen = {};
        var out = [];
        function push(pathValue) {
            var normalized = _normalizeHomeRelPath(pathValue);
            if (!normalized || seen[normalized]) return;
            seen[normalized] = true;
            out.push(normalized);
        }
        var baseDir = spec && spec.baseDir ? String(spec.baseDir || '').trim() : '';
        var remoteOwner = spec ? _getRemoteStorageOwnerForLocalUser(spec.owner) : '';
        push(_joinHomeRemotePath(_getRemoteHomeBaseDir(spec), rel));
        if (remoteOwner && baseDir) {
            push(_joinHomeRemotePath('~' + remoteOwner + '/' + baseDir, rel));
        }
        return out;
    }

    function _resolveRemoteHomeDeleteContext(pathInput) {
        var normalized = String(pathInput || '').replace(/\0/g, '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        var parts = normalized.split('/').filter(Boolean);
        if (parts.length < 4 || parts[0] !== 'home') return null;
        if (HOME_MIRROR_SUBDIRS.indexOf(String(parts[2] || '').trim()) === -1) return null;
        var rootPath = parts.slice(0, 3).join('/');
        var relPath = parts.slice(3).join('/');
        var spec = _getRemoteHomeProviderSpec(rootPath);
        if (!spec || !relPath) return null;
        return {
            fullPath: normalized,
            rootPath: rootPath,
            relPath: _normalizeHomeRelPath(relPath),
            spec: spec
        };
    }

    async function _deleteRemoteHomeEntryByFullPath(pathInput, options) {
        var resolved = _resolveRemoteHomeDeleteContext(pathInput);
        if (!resolved || !resolved.spec || !resolved.relPath) {
            throw new Error('INVALID_HOME_MIRROR_PATH');
        }
        var spec = resolved.spec;
        var rel = resolved.relPath;
        var aliases = _buildRemoteHomeRelAliases(rel, false);
        var remoteMatchedBefore = false;
        var removedAny = false;
        var localDeleteError = '';
        var remoteDeleteError = '';
        async function remoteEntryStillExists() {
            if (!window.serverFiles || typeof window.serverFiles.listDir !== 'function') return false;
            var parentRel = rel.split('/').slice(0, -1).join('/');
            var targetNames = {};
            aliases.forEach(function (candidateRel) {
                var fileName = _remoteHomeFileName(candidateRel);
                if (!fileName) return;
                targetNames[String(fileName).toLowerCase()] = true;
                targetNames[_sanitizeRemoteHomeFilename(fileName, false).toLowerCase()] = true;
            });
            var parentPathAliases = _buildRemoteHomeServerPathAliases(spec, parentRel);
            for (var p = 0; p < parentPathAliases.length; p++) {
                var parentPath = parentPathAliases[p];
                var entries = await window.serverFiles.listDir(parentPath, true, {
                    forceHttp: true,
                    allowHttpFallback: true,
                    wsTimeoutMs: 1000
                }).catch(function () { return []; });
                for (var e = 0; e < (entries || []).length; e++) {
                    var serverEntry = entries[e] || {};
                    var entryName = String(serverEntry.name || '').replace(/\/$/g, '');
                    if (!entryName) continue;
                    var lowerEntryName = entryName.toLowerCase();
                    var sanitizedEntryName = _sanitizeRemoteHomeFilename(entryName, false).toLowerCase();
                    if (targetNames[lowerEntryName] || targetNames[sanitizedEntryName]) {
                        return true;
                    }
                }
            }
            return false;
        }
        async function ensureServerDirChain(dirPath) {
            var normalized = _normalizeHomeRelPath(dirPath);
            if (!normalized || !window.serverFiles || typeof window.serverFiles.mkdir !== 'function') return false;
            var parts = normalized.split('/').filter(Boolean);
            var current = '';
            for (var i = 0; i < parts.length; i++) {
                current = current ? (current + '/' + parts[i]) : parts[i];
                try {
                    await window.serverFiles.mkdir(current, {
                        forceHttp: true,
                        allowHttpFallback: true,
                        wsTimeoutMs: 1000
                    });
                } catch (eMkdir) {
                    var mkdirMessage = String(eMkdir && eMkdir.message || eMkdir || '').trim();
                    if (mkdirMessage !== 'ALREADY_EXISTS') throw eMkdir;
                }
            }
            return true;
        }
        async function moveRemoteMatchesToQuarantine() {
            if (!window.serverFiles || typeof window.serverFiles.listDir !== 'function' || typeof window.serverFiles.moveFile !== 'function') return false;
            var parentRel = rel.split('/').slice(0, -1).join('/');
            var targetNames = {};
            aliases.forEach(function (candidateRel) {
                var fileName = _remoteHomeFileName(candidateRel);
                if (!fileName) return;
                targetNames[String(fileName).toLowerCase()] = true;
                targetNames[_sanitizeRemoteHomeFilename(fileName, false).toLowerCase()] = true;
            });
            var remoteOwner = _getRemoteStorageOwnerForLocalUser(spec.owner);
            var quarantineRoot = remoteOwner
                ? ('~' + remoteOwner + '/.trash-home-delete/' + spec.baseDir)
                : ('.trash-home-delete/' + spec.baseDir);
            await ensureServerDirChain(quarantineRoot).catch(function () { return false; });
            var parentPathAliases = _buildRemoteHomeServerPathAliases(spec, parentRel);
            var moved = false;
            for (var p = 0; p < parentPathAliases.length; p++) {
                var parentPath = parentPathAliases[p];
                var entries = await window.serverFiles.listDir(parentPath, true, {
                    forceHttp: true,
                    allowHttpFallback: true,
                    wsTimeoutMs: 1000
                }).catch(function () { return []; });
                for (var e = 0; e < (entries || []).length; e++) {
                    var serverEntry = entries[e] || {};
                    var entryName = String(serverEntry.name || '').replace(/\/$/g, '');
                    if (!entryName) continue;
                    var lowerEntryName = entryName.toLowerCase();
                    var sanitizedEntryName = _sanitizeRemoteHomeFilename(entryName, false).toLowerCase();
                    if (!targetNames[lowerEntryName] && !targetNames[sanitizedEntryName]) continue;
                    var quarantineName = Date.now() + '__' + entryName.replace(/[\\\/]+/g, '_');
                    var srcPath = _joinHomeRemotePath(parentPath, entryName);
                    var dstPath = _joinHomeRemotePath(quarantineRoot, quarantineName);
                    try {
                        await window.serverFiles.moveFile(srcPath, dstPath, {
                            forceHttp: true,
                            allowHttpFallback: true
                        });
                        moved = true;
                    } catch (eMove) {
                        remoteDeleteError = String(eMove && eMove.message || eMove || remoteDeleteError || 'REMOTE_MOVE_FAILED').trim() || 'REMOTE_MOVE_FAILED';
                    }
                }
            }
            return moved;
        }
        remoteMatchedBefore = await remoteEntryStillExists().catch(function () { return false; });
        for (var i = 0; i < aliases.length; i++) {
            var candidateRel = aliases[i];
            var remotePathAliases = _buildRemoteHomeServerPathAliases(spec, candidateRel);
            for (var j = 0; j < remotePathAliases.length; j++) {
                var remoteRemoved = await _removeRemoteHomePathRecursive(remotePathAliases[j]).catch(function (err) {
                    remoteDeleteError = String(err && err.message || err || 'REMOTE_DELETE_FAILED').trim() || 'REMOTE_DELETE_FAILED';
                    return false;
                });
                removedAny = removedAny || !!remoteRemoved;
            }
            await _deleteRemoteHomeCache(spec, candidateRel).catch(function () { return false; });
            var underlyingDeleteResult = await _deleteUnderlyingHomeEntry(spec, candidateRel, options).catch(function (eUnderlyingDelete) {
                return {
                    ok: false,
                    error: String(eUnderlyingDelete && eUnderlyingDelete.message || eUnderlyingDelete || 'UNDERLYING_HOME_DELETE_FAILED').trim()
                };
            });
            if (!underlyingDeleteResult || !underlyingDeleteResult.ok) {
                localDeleteError = String(underlyingDeleteResult && underlyingDeleteResult.error || 'UNDERLYING_HOME_DELETE_FAILED');
            } else if (!underlyingDeleteResult.missing) {
                removedAny = true;
            }
        }
        if (!removedAny && window.serverFiles && typeof window.serverFiles.listDir === 'function' && typeof window.serverFiles.deleteFile === 'function') {
            var parentRel = rel.split('/').slice(0, -1).join('/');
            var targetNames = {};
            aliases.forEach(function (candidateRel) {
                var fileName = _remoteHomeFileName(candidateRel);
                if (!fileName) return;
                targetNames[String(fileName).toLowerCase()] = true;
                targetNames[_sanitizeRemoteHomeFilename(fileName, false).toLowerCase()] = true;
            });
            var parentPathAliases = _buildRemoteHomeServerPathAliases(spec, parentRel);
            for (var p = 0; p < parentPathAliases.length; p++) {
                var parentPath = parentPathAliases[p];
                var entries = await window.serverFiles.listDir(parentPath, true, {
                    forceHttp: true,
                    allowHttpFallback: true,
                    wsTimeoutMs: 1000
                }).catch(function () { return []; });
                for (var e = 0; e < (entries || []).length; e++) {
                    var serverEntry = entries[e] || {};
                    var entryName = String(serverEntry.name || '').replace(/\/$/g, '');
                    if (!entryName) continue;
                    var lowerEntryName = entryName.toLowerCase();
                    var sanitizedEntryName = _sanitizeRemoteHomeFilename(entryName, false).toLowerCase();
                    if (!targetNames[lowerEntryName] && !targetNames[sanitizedEntryName]) continue;
                    try {
                        await window.serverFiles.deleteFile(_joinHomeRemotePath(parentPath, entryName), {
                            forceHttp: true,
                            allowHttpFallback: true,
                            wsTimeoutMs: 1000
                        });
                        removedAny = true;
                    } catch (eDeleteExact) {
                        // ignore and continue
                    }
                }
            }
        }
        if (await remoteEntryStillExists().catch(function () { return false; })) {
            var movedToQuarantine = await moveRemoteMatchesToQuarantine().catch(function () { return false; });
            if (movedToQuarantine) {
                removedAny = true;
            }
        }
        var remoteStillExists = await remoteEntryStillExists().catch(function () { return false; });
        if (remoteStillExists) {
            throw new Error('HOME_REMOTE_DELETE_FAILED: ' + (remoteDeleteError || 'File still exists on server'));
        }
        if (localDeleteError && !removedAny) {
            throw new Error('HOME_LOCAL_DELETE_FAILED: ' + localDeleteError);
        }
        if (remoteMatchedBefore) {
            removedAny = true;
        }
        if (!removedAny) {
            throw new Error('File not found: ' + resolved.fullPath);
        }
        return true;
    }

    function _resolveHomeRemoteStoragePath(pathInput) {
        var normalized = String(pathInput || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        var parts = normalized.split('/').filter(Boolean);
        if (parts.length < 3 || parts[0] !== 'home') return '';
        var owner = String(parts[1] || '').trim().toLowerCase();
        var baseDir = String(parts[2] || '').trim();
        if (!owner || !baseDir || HOME_MIRROR_SUBDIRS.indexOf(baseDir) === -1) return '';
        var remoteOwner = _getRemoteStorageOwnerForLocalUser(owner);
        if (!remoteOwner) return '';
        var rel = parts.slice(3).join('/');
        return '~' + remoteOwner + '/' + baseDir + (rel ? ('/' + rel) : '');
    }

    function _resolveHomeVfsPathFromRemote(pathInput) {
        var currentUser = String(getCurrentUser() || '').trim().toLowerCase();
        if (!currentUser) return '';
        var normalized = String(pathInput || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!normalized) return '';

        var explicitMatch = normalized.match(/^~([^/]+)\/([^/]+)(?:\/(.*))?$/);
        if (explicitMatch) {
            var remoteOwner = String(explicitMatch[1] || '').trim().toLowerCase();
            var baseDir = String(explicitMatch[2] || '').trim();
            var rel = _normalizeHomeRelPath(explicitMatch[3] || '');
            var expectedOwner = _getRemoteStorageOwnerForLocalUser(currentUser);
            if (expectedOwner && remoteOwner === expectedOwner && HOME_MIRROR_SUBDIRS.indexOf(baseDir) !== -1) {
                return 'home/' + currentUser + '/' + baseDir + (rel ? ('/' + rel) : '');
            }
            return '';
        }

        var bareParts = normalized.split('/').filter(Boolean);
        if (!bareParts.length) return 'home/' + currentUser;
        if (HOME_MIRROR_SUBDIRS.indexOf(String(bareParts[0] || '').trim()) === -1) return '';
        return 'home/' + currentUser + '/' + bareParts.join('/');
    }

    async function _ensureVfsDirChain(path) {
        var normalized = String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!normalized || !window.virtualFS) return false;
        var raw = window.virtualFS.raw;
        var parts = normalized.split('/').filter(Boolean);
        var current = '';
        for (var i = 0; i < parts.length; i++) {
            current = current ? (current + '/' + parts[i]) : parts[i];
            if (raw && typeof raw.mkdir === 'function') {
                try { await raw.mkdir(current, VFS_APPID); } catch (eRawMkdir) { /* exists */ }
            } else if (typeof window.virtualFS.mkdir === 'function') {
                try { await window.virtualFS.mkdir(current, VFS_APPID); } catch (eMkdir) { /* exists */ }
            }
        }
        return true;
    }

    function _getRemoteHomeCachePath(spec, relPath) {
        var rel = _normalizeHomeRelPath(relPath);
        return rel ? (spec.cacheRoot + '/' + rel) : spec.cacheRoot;
    }

    function _sanitizeRemoteHomeDirPath(relDir) {
        return String(relDir || '')
            .replace(/\.\./g, '')
            .replace(/[^a-zA-Z0-9._\/ -]/g, '_')
            .replace(/^\/+|\/+$/g, '');
    }

    function _sanitizeRemoteHomeFilename(filename, compressed) {
        var safeFilename = String(filename || '').replace(/[^a-zA-Z0-9._-]/g, '_');
        if (!safeFilename || safeFilename === '.' || safeFilename === '..') {
            safeFilename = 'file';
        }
        if (compressed) safeFilename += '.br';
        return safeFilename;
    }

    function _getRemoteHomeStoredRelPath(relPath, compressed) {
        var normalized = _normalizeHomeRelPath(relPath);
        if (!normalized) return '';
        var parts = normalized.split('/').filter(Boolean);
        if (!parts.length) return '';
        var filename = parts.pop() || '';
        var safeDir = _sanitizeRemoteHomeDirPath(parts.join('/'));
        var safeFilename = _sanitizeRemoteHomeFilename(filename, compressed);
        return safeDir ? (safeDir + '/' + safeFilename) : safeFilename;
    }

    function _buildRemoteHomeRelAliases(relPath, compressed) {
        var seen = {};
        var out = [];
        function push(candidate) {
            var normalized = _normalizeHomeRelPath(candidate);
            if (!normalized || seen[normalized]) return;
            seen[normalized] = true;
            out.push(normalized);
        }
        push(relPath);
        push(_getRemoteHomeStoredRelPath(relPath, compressed));
        return out;
    }

    async function _listUnderlyingHomeEntries(spec, relParentPath) {
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.list !== 'function') return [];
        try {
            var rel = _normalizeHomeRelPath(relParentPath);
            var fullPath = rel ? (spec.rootPath + '/' + rel) : spec.rootPath;
            var entries = await raw.list(fullPath);
            return Array.isArray(entries) ? entries : [];
        } catch (e) {
            return [];
        }
    }

    function _normalizeRemoteHomeListEntry(spec, relParentPath, entry) {
        if (!entry) return null;
        var isDir = !!entry.isDir || /\/$/.test(String(entry.name || ''));
        var cleanName = String(entry.name || '').replace(/\/$/g, '').trim();
        if (!cleanName) return null;
        var relPath = _joinHomeRemotePath(relParentPath, cleanName);
        var fullPath = relPath ? (spec.rootPath + '/' + relPath) : spec.rootPath;
        return {
            name: isDir ? (cleanName + '/') : cleanName,
            size: Number(entry.size || 0) || 0,
            mtime: String(entry.mtime || '').trim(),
            isDir: isDir,
            mode: String(entry.mode || '').trim(),
            owner: String(entry.owner || spec.owner).trim(),
            group: String(entry.group || 'users').trim(),
            perms: String(entry.perms || '').trim(),
            path: fullPath,
            parentPath: relPath ? (spec.rootPath + '/' + relParentPath) : spec.rootPath,
            providerBacked: true,
            remoteBacked: !!entry.remoteBacked,
            cacheBacked: !!entry.cacheBacked
        };
    }

    function _scoreRemoteHomeEntry(entry) {
        if (!entry) return -1;
        var score = 0;
        if (entry.remoteBacked) {
            score += 100;
        } else if (entry.cacheBacked) {
            score += 70;
        } else if (entry.providerBacked) {
            score += 40;
        }
        if (!entry.isDir) {
            var size = Number(entry.size || 0) || 0;
            if (size > 0) score += 20;
        }
        if (String(entry.mtime || '').trim()) score += 10;
        if (String(entry.mode || entry.perms || '').trim()) score += 5;
        if (String(entry.owner || '').trim()) score += 3;
        if (String(entry.group || '').trim()) score += 1;
        return score;
    }

    function _mergeRemoteHomeEntries(primaryEntries, secondaryEntries) {
        var merged = [];
        var seen = {};
        function pushEntries(list) {
            (list || []).forEach(function (entry) {
                var normalized = entry || null;
                if (!normalized) return;
                var cleanName = String(normalized.name || '').replace(/\/$/g, '').trim().toLowerCase();
                var key = (normalized.isDir ? 'd:' : 'f:') + cleanName;
                if (!cleanName) return;
                if (Object.prototype.hasOwnProperty.call(seen, key)) {
                    var index = seen[key];
                    var existing = merged[index];
                    if (_scoreRemoteHomeEntry(normalized) > _scoreRemoteHomeEntry(existing)) {
                        merged[index] = normalized;
                    }
                    return;
                }
                seen[key] = merged.length;
                merged.push(normalized);
            });
        }
        pushEntries(primaryEntries);
        pushEntries(secondaryEntries);
        return merged;
    }

    function _filterRemoteHomeSanitizedDuplicates(preferredEntries, candidateEntries) {
        var preferredAliasMap = {};
        (preferredEntries || []).forEach(function (entry) {
            var cleanName = String(entry && entry.name || '').replace(/\/$/g, '').trim();
            if (!cleanName) return;
            var aliasName = _sanitizeRemoteHomeFilename(cleanName, false).toLowerCase();
            var actualName = cleanName.toLowerCase();
            if (!aliasName || aliasName === actualName) return;
            preferredAliasMap[(entry && entry.isDir ? 'd:' : 'f:') + aliasName] = true;
        });
        return (candidateEntries || []).filter(function (entry) {
            var cleanName = String(entry && entry.name || '').replace(/\/$/g, '').trim().toLowerCase();
            if (!cleanName) return false;
            var key = (entry && entry.isDir ? 'd:' : 'f:') + cleanName;
            return !preferredAliasMap[key];
        });
    }

    function _filterRemoteHomePlaceholderEntries(localEntries, remoteEntries, cachedEntries) {
        var richerByKey = {};
        function register(entry) {
            if (!entry) return;
            var cleanName = String(entry.name || '').replace(/\/$/g, '').trim().toLowerCase();
            if (!cleanName) return;
            var key = (entry.isDir ? 'd:' : 'f:') + cleanName;
            var size = Number(entry.size || 0) || 0;
            var hasRichMetadata = !!entry.remoteBacked || !!entry.cacheBacked || size > 0 || !!String(entry.mtime || '').trim();
            if (!hasRichMetadata) return;
            richerByKey[key] = true;
        }
        (remoteEntries || []).forEach(register);
        (cachedEntries || []).forEach(register);
        return (localEntries || []).filter(function (entry) {
            if (!entry || entry.isDir) return !!entry;
            if (entry.remoteBacked || entry.cacheBacked) return true;
            var size = Number(entry.size || 0) || 0;
            if (size > 0) return true;
            var cleanName = String(entry.name || '').replace(/\/$/g, '').trim().toLowerCase();
            if (!cleanName) return false;
            var key = 'f:' + cleanName;
            return !richerByKey[key];
        });
    }

    async function _readUnderlyingHomeBlob(spec, relPath) {
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.readBlob !== 'function') return null;
        try {
            var rel = _normalizeHomeRelPath(relPath);
            if (!rel) return null;
            var fullPath = spec.rootPath + '/' + rel;
            return await raw.readBlob(fullPath);
        } catch (e) {
            return null;
        }
    }

    async function _writeUnderlyingHomeEntry(spec, relPath, content, appId, mimeType, options) {
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.write !== 'function') return { ok: false, error: 'RAW_VFS_WRITE_UNAVAILABLE' };
        var rel = _normalizeHomeRelPath(relPath);
        if (!rel) return { ok: false, error: 'INVALID_HOME_REL_PATH' };
        var fullPath = spec.rootPath + '/' + rel;
        try {
            var payload = content;
            if (typeof Blob !== 'undefined' && content instanceof Blob && typeof content.arrayBuffer === 'function') {
                payload = new Uint8Array(await content.arrayBuffer());
            }
            await _ensureVfsDirChain(fullPath.split('/').slice(0, -1).join('/'));
            var writeOptions = {
                preferArrayBuffer: true
            };
            if (!(options && options.allowMirrorSync)) {
                writeOptions.skipMirrorSync = true;
            }
            await raw.write(fullPath, payload, appId || VFS_APPID, mimeType || _inferRemoteHomeMime(rel), writeOptions);
            return { ok: true };
        } catch (e) {
            return {
                ok: false,
                error: String(e && e.message || e || 'UNDERLYING_HOME_WRITE_FAILED').trim() || 'UNDERLYING_HOME_WRITE_FAILED'
            };
        }
    }

    async function _getUnderlyingHomeMetadata(spec, relPath) {
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.getMetadata !== 'function') return null;
        try {
            var rel = _normalizeHomeRelPath(relPath);
            if (!rel) {
                return await raw.getMetadata(spec.rootPath);
            }
            return await raw.getMetadata(spec.rootPath + '/' + rel);
        } catch (e) {
            return null;
        }
    }

    async function _listRemoteHomeCacheEntries(spec, relParentPath) {
        if (!window.virtualFS || typeof window.virtualFS.list !== 'function') return [];
        var cachePath = _getRemoteHomeCachePath(spec, relParentPath);
        try {
            var entries = await window.virtualFS.list(cachePath);
            return (entries || []).map(function (entry) {
                var rawName = String(entry && entry.name || '');
                var isDir = !!(entry && entry.isDir);
                var cleanName = rawName.replace(/\/$/g, '');
                var relPath = _joinHomeRemotePath(relParentPath, cleanName);
                var fullPath = relPath ? (spec.rootPath + '/' + relPath) : spec.rootPath;
                return {
                    name: isDir ? (cleanName + '/') : cleanName,
                    size: Number(entry && entry.size || 0) || 0,
                    mtime: String(entry && entry.mtime || '').trim(),
                    isDir: isDir,
                    mode: String(entry && entry.mode || '').trim(),
                    owner: String(entry && entry.owner || spec.owner).trim(),
                    group: String(entry && entry.group || 'users').trim(),
                    perms: String(entry && entry.perms || '').trim(),
                    path: fullPath,
                    parentPath: relPath ? (spec.rootPath + '/' + relParentPath) : spec.rootPath,
                    providerBacked: true,
                    remoteBacked: true,
                    cacheBacked: true
                };
            });
        } catch (e) {
            return [];
        }
    }

    async function _listRemoteHomeServerEntries(spec, relParentPath) {
        if (!window.serverFiles || typeof window.serverFiles.listDir !== 'function') return [];
        var remotePath = _joinHomeRemotePath(_getRemoteHomeBaseDir(spec), relParentPath);
        try {
            var entries = await window.serverFiles.listDir(remotePath, false, {
                forceHttp: true,
                allowHttpFallback: true,
                wsTimeoutMs: 1000
            });
            return (entries || []).map(function (entry) {
                return _buildRemoteHomeListEntry(spec, relParentPath, entry);
            }).filter(Boolean);
        } catch (e) {
            return [];
        }
    }

    function _buildRemoteHomeListEntry(spec, relParentPath, serverEntry) {
        var rawName = String(serverEntry && serverEntry.name || '');
        var isDir = /\/$/.test(rawName);
        var cleanName = rawName.replace(/\/$/g, '');
        var relPath = _joinHomeRemotePath(relParentPath, cleanName);
        var fullPath = relPath ? (spec.rootPath + '/' + relPath) : spec.rootPath;
        return {
            name: isDir ? (cleanName + '/') : cleanName,
            size: Number(serverEntry && serverEntry.size || 0) || 0,
            mtime: String(serverEntry && serverEntry.mtime || '').trim(),
            isDir: isDir,
            mode: String(serverEntry && serverEntry.mode || '').trim(),
            owner: String(serverEntry && serverEntry.owner || spec.owner).trim(),
            group: String(serverEntry && serverEntry.group || 'users').trim(),
            perms: String(serverEntry && serverEntry.perms || '').trim(),
            path: fullPath,
            parentPath: relPath ? (spec.rootPath + '/' + relParentPath) : spec.rootPath,
            providerBacked: true,
            remoteBacked: true
        };
    }

    function _buildRemoteHomeMetadata(spec, relPath, details) {
        var rel = _normalizeHomeRelPath(relPath);
        var fullPath = rel ? (spec.rootPath + '/' + rel) : spec.rootPath;
        var isDir = !!(details && details.isDir);
        return {
            path: fullPath,
            name: isDir ? (_remoteHomeFileName(rel) || _remoteHomeFileName(spec.rootPath)) : (_remoteHomeFileName(rel) || _remoteHomeFileName(fullPath)),
            parentPath: rel ? (spec.rootPath + '/' + _normalizeHomeRelPath(rel.split('/').slice(0, -1).join('/'))) : 'home/' + spec.owner,
            size: Number(details && details.size || 0) || 0,
            mimeType: String(details && details.mimeType || _inferRemoteHomeMime(rel)).trim() || 'application/octet-stream',
            created: Date.now(),
            modified: details && details.modified ? Date.parse(details.modified) || Date.now() : Date.now(),
            appId: VFS_APPID,
            isDir: isDir,
            owner: spec.owner,
            group: 'users',
            mode: isDir ? 493 : 420,
            perms: isDir ? 'drwxr-xr-x' : '-rw-r--r--',
            remoteBacked: true,
            providerBacked: true
        };
    }

    async function _readRemoteHomeCache(spec, relPath) {
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.readBlob !== 'function') return null;
        try {
            var cachePath = _getRemoteHomeCachePath(spec, relPath);
            var result = await raw.readBlob(cachePath);
            if (!result || !(result.blob instanceof Blob)) return null;
            return {
                metadata: _buildRemoteHomeMetadata(spec, relPath, {
                    isDir: false,
                    size: Number(result.metadata && result.metadata.size || result.blob.size || 0) || 0,
                    mimeType: String(result.metadata && result.metadata.mimeType || result.blob.type || _inferRemoteHomeMime(relPath)).trim(),
                    modified: result.metadata && result.metadata.modified ? result.metadata.modified : Date.now()
                }),
                blob: result.blob
            };
        } catch (e) {
            return null;
        }
    }

    async function _writeRemoteHomeCache(spec, relPath, blob, mimeType) {
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.write !== 'function') return { ok: false, error: 'RAW_VFS_WRITE_UNAVAILABLE' };
        try {
            var payload = blob;
            if (typeof Blob !== 'undefined' && blob instanceof Blob && typeof blob.arrayBuffer === 'function') {
                payload = new Uint8Array(await blob.arrayBuffer());
            }
            var cachePath = _getRemoteHomeCachePath(spec, relPath);
            await _ensureVfsDirChain(cachePath.split('/').slice(0, -1).join('/'));
            await raw.write(cachePath, payload, VFS_APPID, mimeType || _inferRemoteHomeMime(relPath), {
                skipMirrorSync: true,
                skipVersioning: true,
                preferArrayBuffer: true
            });
            return { ok: true };
        } catch (e) {
            return {
                ok: false,
                error: String(e && e.message || e || 'REMOTE_HOME_CACHE_WRITE_FAILED').trim() || 'REMOTE_HOME_CACHE_WRITE_FAILED'
            };
        }
    }

    async function _deleteRemoteHomeCache(spec, relPath) {
        var normalizedRel = _normalizeHomeRelPath(relPath);
        var targetPath = _getRemoteHomeCachePath(spec, normalizedRel);
        if (!window.virtualFS) return false;
        try {
            if (typeof window.virtualFS.getAllMetadataForPrefix === 'function' && normalizedRel) {
                var descendants = await window.virtualFS.getAllMetadataForPrefix(targetPath + '/').catch(function () { return []; });
                for (var i = 0; i < (descendants || []).length; i++) {
                    await window.virtualFS.deletePermanently(descendants[i].path).catch(function () { return false; });
                }
            }
            await window.virtualFS.deletePermanently(targetPath).catch(function () { return false; });
            return true;
        } catch (e) {
            return false;
        }
    }

    async function _deleteUnderlyingHomeEntry(spec, relPath, options) {
        var raw = window.virtualFS && window.virtualFS.raw;
        if (!raw || typeof raw.deleteFile !== 'function') return { ok: false, error: 'RAW_VFS_DELETE_UNAVAILABLE' };
        var rel = _normalizeHomeRelPath(relPath);
        if (!rel) return { ok: false, error: 'INVALID_HOME_REL_PATH' };
        var fullPath = spec.rootPath + '/' + rel;
        try {
            await raw.deleteFile(fullPath, options || {});
            return { ok: true };
        } catch (e) {
            var message = String(e && e.message || e || 'UNDERLYING_HOME_DELETE_FAILED').trim();
            if (message.indexOf('File not found:') === 0 || message === 'File not found') {
                return { ok: true, missing: true };
            }
            return {
                ok: false,
                error: message || 'UNDERLYING_HOME_DELETE_FAILED'
            };
        }
    }

    async function _ensureRemoteHomeServerDir(path, options) {
        var normalized = _normalizeHomeRelPath(path);
        if (!normalized || !window.serverFiles || typeof window.serverFiles.mkdir !== 'function') return false;
        var requestOptions = options || {};
        var parts = normalized.split('/').filter(Boolean);
        var current = '';
        for (var i = 0; i < parts.length; i++) {
            current = current ? (current + '/' + parts[i]) : parts[i];
            try {
                await window.serverFiles.mkdir(current, requestOptions);
            } catch (eMkdir) {
                var message = String(eMkdir && eMkdir.message || eMkdir || '').trim();
                if (message !== 'ALREADY_EXISTS') throw eMkdir;
            }
        }
        return true;
    }

    async function _removeRemoteHomePathRecursive(path) {
        var normalized = _normalizeHomeRelPath(path);
        if (!normalized || !window.serverFiles) return false;
        try {
            var entries = await window.serverFiles.listDir(normalized, true, {
                forceHttp: true,
                allowHttpFallback: true,
                wsTimeoutMs: 1000
            });
            if (Array.isArray(entries)) {
                var removedAny = false;
                for (var i = 0; i < entries.length; i++) {
                    var entry = entries[i] || {};
                    var name = String(entry.name || '').replace(/\/$/g, '');
                    if (!name) continue;
                    var childRemoved = await _removeRemoteHomePathRecursive(_joinHomeRemotePath(normalized, name));
                    removedAny = removedAny || !!childRemoved;
                }
                await window.serverFiles.removeDir(normalized, {
                    forceHttp: true,
                    allowHttpFallback: true
                });
                return true || removedAny;
            }
        } catch (eList) {
            var message = String(eList && eList.message || eList || '').trim();
            if (message !== 'DIR_NOT_FOUND' && message !== 'FILE_NOT_FOUND' && message !== 'Not a directory') {
                // fall through to file delete below
            }
        }
        try {
            await window.serverFiles.deleteFile(normalized, {
                forceHttp: true,
                allowHttpFallback: true,
                wsTimeoutMs: 1000
            });
            return true;
        } catch (eDelete) {
            var deleteMessage = String(eDelete && eDelete.message || eDelete || '').trim();
            if (deleteMessage === 'FILE_NOT_FOUND' || deleteMessage === 'DIR_NOT_FOUND') return false;
            throw eDelete;
        }
    }

    function _registerRemoteHomeProvider(rootPath) {
        var spec = _getRemoteHomeProviderSpec(rootPath);
        if (!spec) return false;
        if (_homeRemoteProviderRoots[spec.rootPath]) return true;
        if (!window.virtualFS || typeof window.virtualFS.registerProvider !== 'function') return false;
        window.virtualFS.registerProvider(spec.rootPath, {
            readBlob: async function (_path, context) {
                var rel = _normalizeHomeRelPath(context.relativePath);
                if (!rel) throw new Error('Cannot read a directory');
                var cached = await _readRemoteHomeCache(spec, rel);
                if (cached) return cached;
                var local = await _readUnderlyingHomeBlob(spec, rel);
                if (local) return local;
                var remotePath = _joinHomeRemotePath(_getRemoteHomeBaseDir(spec), rel);
                try {
                    var result = await window.serverFiles.downloadFile(remotePath, { responseType: 'blob' });
                    var blob = result && result.blob instanceof Blob
                        ? result.blob
                        : new Blob([result && result.content ? result.content : ''], { type: _inferRemoteHomeMime(rel) });
                    var mimeType = String(blob.type || _inferRemoteHomeMime(rel)).trim() || 'application/octet-stream';
                    await _writeRemoteHomeCache(spec, rel, blob, mimeType);
                    return {
                        metadata: _buildRemoteHomeMetadata(spec, rel, {
                            isDir: false,
                            size: blob.size || 0,
                            mimeType: mimeType,
                            modified: Date.now()
                        }),
                        blob: blob
                    };
                } catch (eDownload) {
                    throw eDownload;
                }
            },
            read: async function (_path, context) {
                var blobResult = await this.readBlob(_path, context);
                var blob = blobResult && blobResult.blob instanceof Blob ? blobResult.blob : new Blob([], { type: _inferRemoteHomeMime(context.relativePath) });
                var mimeType = String(blob.type || _inferRemoteHomeMime(context.relativePath)).trim();
                if (/^(text\/|application\/(json|javascript|xml))/i.test(mimeType)) {
                    return {
                        metadata: blobResult.metadata,
                        data: typeof blob.text === 'function' ? await blob.text() : ''
                    };
                }
                return {
                    metadata: blobResult.metadata,
                    data: await blob.arrayBuffer()
                };
            },
            write: async function (_path, content, appId, mimeType, _options, context) {
                var rel = _normalizeHomeRelPath(context.relativePath);
                if (!rel) throw new Error('Invalid home write path');
                var opts = _options || {};
                var remoteFileOptions = Object.assign({}, opts, { allowHttpFallback: false });
                var storedRel = _getRemoteHomeStoredRelPath(rel, !!opts.compressed) || rel;
                var remotePath = _joinHomeRemotePath(_getRemoteHomeBaseDir(spec), storedRel);
                var parentRemote = remotePath.split('/').slice(0, -1).join('/');
                var fileName = _remoteHomeFileName(remotePath);
                var effectiveMimeType = String(mimeType || _inferRemoteHomeMime(storedRel)).trim() || 'application/octet-stream';
                var localPayload = content == null ? '' : content;
                var uploadBlob = content instanceof Blob ? content : new Blob([localPayload], { type: effectiveMimeType });
                try {
                    if (parentRemote) {
                        await _ensureRemoteHomeServerDir(parentRemote, remoteFileOptions);
                    }
                    if (opts.deleteRemoteFirst) {
                        try {
                            await window.serverFiles.deleteFile(remotePath, remoteFileOptions);
                        } catch (eDeleteExisting) {
                            var deleteExistingMessage = String(eDeleteExisting && eDeleteExisting.message || eDeleteExisting || '').trim();
                            if (deleteExistingMessage && deleteExistingMessage !== 'FILE_NOT_FOUND' && deleteExistingMessage !== 'DIR_NOT_FOUND') {
                                // ignore and let upload attempt surface any real write problem
                            }
                        }
                    }
                    await window.serverFiles.uploadFile(fileName, uploadBlob, parentRemote, remoteFileOptions);
                } catch (eUpload) {
                    var retryError = eUpload;
                    try {
                        await window.serverFiles.deleteFile(remotePath, remoteFileOptions);
                        await window.serverFiles.uploadFile(fileName, uploadBlob, parentRemote, remoteFileOptions);
                        retryError = null;
                    } catch (eRetryUpload) {
                        retryError = eRetryUpload || retryError;
                    }
                    if (retryError) {
                        var underlyingWriteResult = await _writeUnderlyingHomeEntry(spec, rel, localPayload, appId, effectiveMimeType, {
                            allowMirrorSync: true
                        }).catch(function (eUnderlyingWrite) {
                            return {
                                ok: false,
                                error: String(eUnderlyingWrite && eUnderlyingWrite.message || eUnderlyingWrite || 'UNDERLYING_HOME_WRITE_FAILED').trim()
                            };
                        });
                        if (!underlyingWriteResult || !underlyingWriteResult.ok) {
                            var fallbackError = underlyingWriteResult && underlyingWriteResult.error
                                ? String(underlyingWriteResult.error).trim()
                                : 'UNDERLYING_HOME_WRITE_FAILED';
                            throw new Error('HOME_REMOTE_UPLOAD_FAILED: ' + String(retryError && retryError.message || retryError || 'unknown') + ' | fallback=' + fallbackError);
                        }
                    }
                }
                if (storedRel !== rel) {
                    await _deleteRemoteHomeCache(spec, storedRel).catch(function () { return false; });
                    await _deleteUnderlyingHomeEntry(spec, storedRel).catch(function () { return false; });
                }
                await _writeRemoteHomeCache(spec, rel, localPayload, effectiveMimeType).catch(function () { return false; });
                await _writeUnderlyingHomeEntry(spec, rel, localPayload, appId, effectiveMimeType).catch(function () { return false; });
                return _buildRemoteHomeMetadata(spec, rel, {
                    isDir: false,
                    size: uploadBlob.size || 0,
                    mimeType: effectiveMimeType,
                    modified: Date.now()
                });
            },
            deleteFile: async function (_path, _options, context) {
                var rel = _normalizeHomeRelPath(context.relativePath);
                if (!rel) throw new Error('Cannot delete home root');
                var aliases = _buildRemoteHomeRelAliases(rel, false);
                var removedAny = false;
                var localDeleteError = '';
                for (var i = 0; i < aliases.length; i++) {
                    var candidateRel = aliases[i];
                    var remotePathAliases = _buildRemoteHomeServerPathAliases(spec, candidateRel);
                    for (var j = 0; j < remotePathAliases.length; j++) {
                        var remoteRemoved = await _removeRemoteHomePathRecursive(remotePathAliases[j]).catch(function () { return false; });
                        removedAny = removedAny || !!remoteRemoved;
                    }
                    await _deleteRemoteHomeCache(spec, candidateRel).catch(function () { return false; });
                    var underlyingDeleteResult = await _deleteUnderlyingHomeEntry(spec, candidateRel, _options).catch(function (eUnderlyingDelete) {
                        return {
                            ok: false,
                            error: String(eUnderlyingDelete && eUnderlyingDelete.message || eUnderlyingDelete || 'UNDERLYING_HOME_DELETE_FAILED').trim()
                        };
                    });
                    if (!underlyingDeleteResult || !underlyingDeleteResult.ok) {
                        localDeleteError = String(underlyingDeleteResult && underlyingDeleteResult.error || 'UNDERLYING_HOME_DELETE_FAILED');
                    } else if (!underlyingDeleteResult.missing) {
                        removedAny = true;
                    }
                }
                if (localDeleteError && !removedAny) {
                    throw new Error('HOME_LOCAL_DELETE_FAILED: ' + localDeleteError);
                }
                if (!removedAny) {
                    throw new Error('File not found: ' + context.path);
                }
                return true;
            },
            list: async function (_path, context) {
                var rel = _normalizeHomeRelPath(context.relativePath);
                var localEntries = (await _listUnderlyingHomeEntries(spec, rel)).map(function (entry) {
                    return _normalizeRemoteHomeListEntry(spec, rel, entry);
                }).filter(Boolean);
                var cachedEntries = await _listRemoteHomeCacheEntries(spec, rel);
                var remoteEntries = await _listRemoteHomeServerEntries(spec, rel);
                remoteEntries = _filterRemoteHomeSanitizedDuplicates(localEntries, remoteEntries);
                cachedEntries = _filterRemoteHomeSanitizedDuplicates(localEntries, cachedEntries);
                localEntries = _filterRemoteHomePlaceholderEntries(localEntries, remoteEntries, cachedEntries);
                if (!remoteEntries.length) {
                    Promise.resolve().then(async function () {
                        try {
                            if (!rel) {
                                try {
                                    await _ensureRemoteHomeServerDir(_getRemoteHomeBaseDir(spec));
                                } catch (eEnsureRoot) {}
                            }
                        } catch (eList) {
                            return false;
                        }
                        return true;
                    });
                }
                return _mergeRemoteHomeEntries(_mergeRemoteHomeEntries(localEntries, cachedEntries), remoteEntries);
            },
            mkdir: async function (_path, _appId, _options, context) {
                var rel = _normalizeHomeRelPath(context.relativePath);
                var remotePath = _joinHomeRemotePath(_getRemoteHomeBaseDir(spec), rel);
                var cacheReady = await _ensureVfsDirChain(_getRemoteHomeCachePath(spec, rel)).catch(function () { return false; });
                var localReady = await _ensureVfsDirChain(context.path).catch(function () { return false; });
                if (!cacheReady && !localReady) {
                    throw new Error('HOME_LOCAL_MKDIR_FAILED');
                }
                Promise.resolve().then(async function () {
                    try {
                        await _ensureRemoteHomeServerDir(remotePath, _options || {});
                    } catch (eMkdirRemote) {
                        return false;
                    }
                    return true;
                });
                return true;
            },
            getMetadata: async function (_path, context) {
                var rel = _normalizeHomeRelPath(context.relativePath);
                if (!rel) {
                    return (await _getUnderlyingHomeMetadata(spec, '')) || _buildRemoteHomeMetadata(spec, '', { isDir: true, size: 0, mimeType: '', modified: Date.now() });
                }
                var localMeta = await _getUnderlyingHomeMetadata(spec, rel);
                if (localMeta) return localMeta;
                var cached = await _readRemoteHomeCache(spec, rel);
                if (cached) return cached.metadata;
                var parentRel = rel.split('/').slice(0, -1).join('/');
                var targetName = rel.split('/').pop() || '';
                try {
                    var entries = await window.serverFiles.listDir(_joinHomeRemotePath(_getRemoteHomeBaseDir(spec), parentRel), true);
                    for (var i = 0; i < (entries || []).length; i++) {
                        var entry = entries[i] || {};
                        var cleanName = String(entry.name || '').replace(/\/$/g, '');
                        if (cleanName !== targetName) continue;
                        return _buildRemoteHomeMetadata(spec, rel, {
                            isDir: /\/$/.test(String(entry.name || '')),
                            size: Number(entry.size || 0) || 0,
                            mimeType: _inferRemoteHomeMime(rel),
                            modified: entry.mtime || Date.now()
                        });
                    }
                } catch (eMeta) {
                    // ignore and fall back to cache
                }
                return null;
            }
        });
        _homeRemoteProviderRoots[spec.rootPath] = true;
        return true;
    }

    async function _clearOtherUserHomeMirrors(username) {
        var safeUser = String(username || '').trim().replace(/[\\\/]+/g, '');
        if (!safeUser) return { removed: [] };
        if (window.mirrorMountManager && typeof window.mirrorMountManager.clearTrace === 'function') {
            try { window.mirrorMountManager.clearTrace(); } catch (eTraceClear) { /* ignore */ }
        }
        try {
            var removed = [];
            var providerRoots = Object.keys(_homeRemoteProviderRoots);
            for (var i = 0; i < providerRoots.length; i++) {
                var rootPath = String(providerRoots[i] || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
                if (!/^home\/[^/]+(?:\/|$)/i.test(rootPath)) continue;
                if (new RegExp('^home/' + safeUser.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:/|$)', 'i').test(rootPath)) continue;
                try {
                    if (window.virtualFS && typeof window.virtualFS.unregisterProvider === 'function') {
                        window.virtualFS.unregisterProvider(rootPath);
                    }
                    delete _homeRemoteProviderRoots[rootPath];
                    removed.push(rootPath);
                } catch (eDisableProvider) {
                    // ignore
                }
            }
            if (window.dirMirror && typeof window.dirMirror.listMirroredDirs === 'function' && typeof window.dirMirror.disableMirror === 'function') {
                var entries = await window.dirMirror.listMirroredDirs();
                for (var j = 0; j < (entries || []).length; j++) {
                    var entry = entries[j] || {};
                    var legacyRootPath = String(entry.path || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
                    if (!/^home\/[^/]+(?:\/|$)/i.test(legacyRootPath)) continue;
                    if (new RegExp('^home/' + safeUser.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:/|$)', 'i').test(legacyRootPath)) continue;
                    try {
                        await window.dirMirror.disableMirror(legacyRootPath);
                    } catch (eDisableLegacy) {
                        // ignore
                    }
                    delete _pendingUserHomeMirrorPulls[String(legacyRootPath.split('/')[1] || '').trim().toLowerCase()];
                    if (removed.indexOf(legacyRootPath) === -1) removed.push(legacyRootPath);
                }
            }
            _traceRoaming('clearOtherUserHomeMirrors', {
                username: safeUser,
                removed: removed.slice(0, 20),
                removedCount: removed.length
            });
            return { removed: removed };
        } catch (e) {
            _traceRoaming('clearOtherUserHomeMirrors:error', {
                username: safeUser,
                error: e && e.message ? e.message : String(e || 'unknown')
            });
            return { removed: [] };
        }
    }

    async function _ensureUserHomeMirrors(username, options) {
        var safeUser = String(username || '').trim().replace(/[\\\/]+/g, '');
        if (!safeUser) return { enabled: [], pulled: [] };
        var traceStartedAt = Date.now();
        _traceRoaming('ensureUserHomeMirrors:start', {
            username: safeUser,
            skipPull: !!(options && options.skipPull),
            onlyIfEmpty: !(options && options.onlyIfEmpty === false),
            forcePull: !!(options && options.forcePull),
            backgroundAll: !!(options && options.backgroundAll),
            backgroundNonConfig: !!(options && options.backgroundNonConfig)
        });

        await Promise.resolve(_createHomeDir(safeUser));
        await _clearOtherUserHomeMirrors(safeUser);

        if (!_canUseHomeMirror()) {
            _traceRoaming('ensureUserHomeMirrors:done', {
                username: safeUser,
                enabled: 0,
                pulled: 0,
                queued: 0,
                durationMs: Date.now() - traceStartedAt,
                reason: 'home-mirror-disabled'
            });
            return { enabled: [], pulled: [] };
        }

        var opts = options || {};
        var mirrorDirs = _getUserHomeMirrorDirs(safeUser);
        var enabled = [];
        var pulled = [];
        var queued = [];

        for (var i = 0; i < mirrorDirs.length; i++) {
            var dirPath = mirrorDirs[i];
            try {
                _registerRemoteHomeProvider(dirPath);
                enabled.push(dirPath);
            } catch (eEnable) {
                // continue best-effort
            }
        }

        if (!opts.skipPull && _isServerSessionReady()) {
            for (var j = 0; j < enabled.length; j++) {
                var targetDir = enabled[j];
                _traceRoaming('ensureUserHomeMirrors:pull-start', {
                    username: safeUser,
                    dirPath: targetDir
                });
                _traceRoaming('ensureUserHomeMirrors:pull-done', {
                    username: safeUser,
                    dirPath: targetDir
                });
                pulled.push(targetDir);
            }
        } else if (!opts.skipPull) {
            _pendingUserHomeMirrorPulls[safeUser] = {
                skipPull: false,
                onlyIfEmpty: false,
                forcePull: true,
                backgroundNonConfig: false,
                backgroundAll: false
            };
            _traceRoaming('ensureUserHomeMirrors:pull-deferred', {
                username: safeUser,
                enabled: enabled.length,
                reason: 'server-session-not-ready'
            });
        }

        if (queued.length) {
            _queueBackgroundHomeMirrorPulls(queued);
        }

        _traceRoaming('ensureUserHomeMirrors:done', {
            username: safeUser,
            enabled: enabled.length,
            pulled: pulled.length,
            queued: queued.length,
            durationMs: Date.now() - traceStartedAt
        });
        return { enabled: enabled, pulled: pulled, queued: queued };
    }

    function _retryPendingUserHomeMirrorPulls(reason) {
        var currentUser = String(getCurrentUser() || '').trim().toLowerCase();
        if (!currentUser) {
            _traceRoaming('ensureUserHomeMirrors:retry-skipped', {
                reason: String(reason || '').trim() || 'unknown',
                cause: 'no-current-user'
            });
            return Promise.resolve(false);
        }
        var pending = _pendingUserHomeMirrorPulls[currentUser];
        if (!pending) {
            return Promise.resolve(false);
        }
        if (!_isServerSessionReady()) {
            _traceRoaming('ensureUserHomeMirrors:retry-skipped', {
                username: currentUser,
                reason: String(reason || '').trim() || 'unknown',
                cause: 'server-session-not-ready'
            });
            return Promise.resolve(false);
        }
        delete _pendingUserHomeMirrorPulls[currentUser];
        _traceRoaming('ensureUserHomeMirrors:retry-start', {
            username: currentUser,
            reason: String(reason || '').trim() || 'unknown'
        });
        return _prepareUserHomeForLogin(currentUser, Object.assign({}, pending, {
            skipPull: false,
            onlyIfEmpty: false,
            forcePull: true,
            backgroundNonConfig: false,
            backgroundAll: false
        })).then(function (result) {
            _traceRoaming('ensureUserHomeMirrors:retry-done', {
                username: currentUser,
                reason: String(reason || '').trim() || 'unknown',
                pulled: Number(result && result.pulled && result.pulled.length) || 0,
                queued: Number(result && result.queued && result.queued.length) || 0
            });
            return true;
        }).catch(function (error) {
            _pendingUserHomeMirrorPulls[currentUser] = pending;
            _traceRoaming('ensureUserHomeMirrors:retry-error', {
                username: currentUser,
                reason: String(reason || '').trim() || 'unknown',
                error: error && error.message ? error.message : String(error || 'unknown')
            });
            return false;
        });
    }

    function _queueBackgroundHomeMirrorPulls(dirPaths) {
        var list = Array.isArray(dirPaths) ? dirPaths.slice() : [];
        if (!list.length) return;
        list = list.filter(function (dirPath) {
            var key = String(dirPath || '').trim();
            if (!key) return false;
            if (_homeMirrorBackgroundQueued[key]) return false;
            _homeMirrorBackgroundQueued[key] = true;
            return true;
        });
        if (!list.length) return;
        _traceRoaming('backgroundHomePull:queued', {
            count: list.length,
            dirs: list.slice(0, 12)
        });
        _homeMirrorBackgroundQueue = _homeMirrorBackgroundQueue.catch(function () { }).then(function () {
            return list.reduce(function (chain, dirPath) {
                return chain.then(function () {
                    var startedAt = Date.now();
                    _traceRoaming('backgroundHomePull:start', {
                        dirPath: dirPath
                    });
                    return Promise.resolve(true).finally(function () {
                        _traceRoaming('backgroundHomePull:done', {
                            dirPath: dirPath,
                            durationMs: Date.now() - startedAt
                        });
                        delete _homeMirrorBackgroundQueued[String(dirPath || '').trim()];
                    });
                });
            }, Promise.resolve());
        });
    }

    function _prepareUserHomeForLogin(username, options) {
        var safeUser = String(username || '').trim().replace(/[\\\/]+/g, '');
        if (!safeUser) return Promise.resolve({ enabled: [], pulled: [] });
        if (_userHomeMirrorPromises[safeUser]) return _userHomeMirrorPromises[safeUser];
        _traceRoaming('prepareUserHomeForLogin:start', {
            username: safeUser
        });
        _userHomeMirrorPromises[safeUser] = _ensureUserHomeMirrors(safeUser, options || {}).catch(function () {
            _traceRoaming('prepareUserHomeForLogin:error', {
                username: safeUser
            });
            return { enabled: [], pulled: [] };
        }).then(function (result) {
            delete _userHomeMirrorPromises[safeUser];
            _traceRoaming('prepareUserHomeForLogin:done', {
                username: safeUser,
                enabled: Number(result && result.enabled && result.enabled.length) || 0,
                pulled: Number(result && result.pulled && result.pulled.length) || 0,
                queued: Number(result && result.queued && result.queued.length) || 0
            });
            return result;
        });
        return _userHomeMirrorPromises[safeUser];
    }

    function _isServerSessionReady() {
        return !!(
            window.loginManager &&
            typeof window.loginManager.isLoggedIn === 'function' &&
            window.loginManager.isLoggedIn()
        );
    }

    function _decodeVfsJsonData(data) {
        if (data === undefined || data === null) return null;
        if (typeof data === 'string') {
            return JSON.parse(data);
        }
        if (data instanceof ArrayBuffer) {
            return JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(data)));
        }
        if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(data)) {
            return JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength || 0)));
        }
        return JSON.parse(String(data));
    }

    async function _readJsonFromVfs(path) {
        if (!window.virtualFS || typeof window.virtualFS.read !== 'function') return null;
        try {
            var result = await window.virtualFS.read(path);
            if (!result) return null;
            return _decodeVfsJsonData(result.data);
        } catch (e) {
            return null;
        }
    }

    async function _ensureSystemEtcMirror(options) {
        var opts = options || {};
        if (!window.virtualFS) return false;
        var nonInteractiveOptions = { promptIfMissing: false };
        try { await window.virtualFS.mkdir(SYSTEM_DIR, VFS_APPID, nonInteractiveOptions); } catch (e1) { /* exists */ }
        try { await window.virtualFS.mkdir(SYSTEM_ETC_DIR, VFS_APPID, nonInteractiveOptions); } catch (e2) { /* exists */ }

        if (window.dirMirror && typeof window.dirMirror.disableMirror === 'function') {
            try {
                await window.dirMirror.disableMirror(SYSTEM_ETC_DIR);
            } catch (eDisableMirror) {
                // ignore
            }
        }

        if (!opts.skipPull && _isRemoteSystemEtcAvailable()) {
            try {
                if (_useProtectedSystemEtc() &&
                    window.storageE2EE &&
                    typeof window.storageE2EE.refreshRoot === 'function') {
                    await window.storageE2EE.refreshRoot(SYSTEM_ETC_DIR, { promptIfMissing: false });
                }
                var remoteSnapshot = await _readSystemEtcSnapshotFromRemote();
                if (remoteSnapshot) {
                    await _writeSystemEtcSnapshotToVfs(remoteSnapshot);
                }
            } catch (pullErr) {
                // Stay local if the server copy is unavailable.
            }
        }
        return true;
    }

    function _isValidDbShape(users, shadow, groups) {
        return !!(
            users && typeof users === 'object' && users.users && typeof users.users === 'object' &&
            shadow && typeof shadow === 'object' && shadow.users && typeof shadow.users === 'object' &&
            groups && typeof groups === 'object' && groups.groups && typeof groups.groups === 'object'
        );
    }

    function _isRestorableBootstrapState(users, shadow, groups) {
        if (!_isValidDbShape(users, shadow, groups)) return false;
        var userKeys = Object.keys(users.users).sort();
        var groupKeys = Object.keys(groups.groups).sort();
        if (userKeys.length !== 2 || userKeys[0] !== 'admin' || userKeys[1] !== 'guest') return false;
        if (groupKeys.length !== 3 || groupKeys.indexOf('admin') === -1 || groupKeys.indexOf('users') === -1 || groupKeys.indexOf('guests') === -1) return false;
        var adminShadow = shadow.users.admin || {};
        var guestShadow = shadow.users.guest || {};
        return !adminShadow.passwordHash && !guestShadow.passwordHash;
    }

    async function _readSystemEtcSnapshotFromVfs() {
        var users = await _readJsonFromVfs(SYSTEM_USERS_PATH);
        var shadow = await _readJsonFromVfs(SYSTEM_SHADOW_PATH);
        var groups = await _readJsonFromVfs(SYSTEM_GROUPS_PATH);
        if (!_isValidDbShape(users, shadow, groups)) return null;
        return {
            users: users,
            shadow: shadow,
            groups: groups
        };
    }

    function _applySystemEtcSnapshot(snapshot) {
        if (!snapshot || !_isValidDbShape(snapshot.users, snapshot.shadow, snapshot.groups)) return false;
        _users = snapshot.users;
        _shadow = snapshot.shadow;
        _groups = snapshot.groups;
        _writeDbToStore();
        return true;
    }

    function _shouldRestoreSystemEtcSnapshot(snapshot, options) {
        var opts = options || {};
        if (!snapshot || !_isValidDbShape(snapshot.users, snapshot.shadow, snapshot.groups)) return false;
        if (!_isValidDbShape(_users, _shadow, _groups)) return true;
        if (opts.allowBootstrapReplace &&
            _isRestorableBootstrapState(_users, _shadow, _groups) &&
            !_isRestorableBootstrapState(snapshot.users, snapshot.shadow, snapshot.groups)) {
            return true;
        }
        return false;
    }

    async function _restoreSystemEtcFromMirror(options) {
        var opts = options || {};
        await _ensureSystemEtcMirror({ skipPull: !!opts.skipPull });
        var snapshot = await _readSystemEtcSnapshotFromVfs();
        if (!_shouldRestoreSystemEtcSnapshot(snapshot, opts)) return false;
        return _applySystemEtcSnapshot(snapshot);
    }

    async function _flushSystemEtcMirrorPush() {
        if (!_systemEtcPushPending) return false;
        if (!_canPushSystemEtcRemote()) return false;
        try {
            await _ensureSystemEtcMirror({ skipPull: true });
            if (!_useProtectedSystemEtc()) {
                await _ensureSystemEtcServerDir();
            }
            var snapshot = _buildSystemEtcSnapshot();
            if (!snapshot) return false;
            var usersOk = await _writeJsonToSystemEtcRemote(SYSTEM_USERS_REMOTE_PATH, snapshot.users);
            var shadowOk = await _writeJsonToSystemEtcRemote(SYSTEM_SHADOW_REMOTE_PATH, snapshot.shadow);
            var groupsOk = await _writeJsonToSystemEtcRemote(SYSTEM_GROUPS_REMOTE_PATH, snapshot.groups);
            if (!usersOk || !shadowOk || !groupsOk) return false;
            if (_useProtectedSystemEtc() &&
                window.storageE2EE &&
                typeof window.storageE2EE.refreshSharedRootWrappers === 'function' &&
                isAdmin()) {
                window.storageE2EE.refreshSharedRootWrappers(SYSTEM_ETC_DIR, { promptIfMissing: false }).catch(function () {});
                window.storageE2EE.refreshSharedRootWrappers('system/app-store', { promptIfMissing: false }).catch(function () {});
            }
            _systemEtcPushPending = false;
            return true;
        } catch (e) {
            return false;
        }
    }

    function _scheduleSystemEtcMirrorPush() {
        _systemEtcPushPending = true;
        if (!_canPushSystemEtcRemote()) return;
        if (_systemEtcPushTimer) clearTimeout(_systemEtcPushTimer);
        _systemEtcPushTimer = setTimeout(function () {
            _systemEtcPushTimer = null;
            _flushSystemEtcMirrorPush().catch(function () {});
        }, 1200);
    }

    // ========== Bootstrap (first run) ==========

    function _bootstrap() {
        var now = Date.now();
        _users = {
            version: 1,
            users: {
                admin: {
                    uid: 0,
                    displayName: 'Administrator',
                    primaryGroup: 'admin',
                    created: now,
                    modified: now,
                    autoLogin: true,
                    avatar: null,
                    homeDir: '/home/admin',
                    serverLink: null,
                    locked: false,
                    lastLogin: null
                },
                guest: {
                    uid: 1,
                    displayName: 'Guest',
                    primaryGroup: 'guests',
                    created: now,
                    modified: now,
                    autoLogin: false,
                    avatar: null,
                    homeDir: '/home/guest',
                    serverLink: null,
                    locked: false,
                    lastLogin: null
                }
            },
            nextUid: 2
        };
        _shadow = {
            version: 1,
            users: {
                admin: {
                    passwordHash: null,
                    salt: null,
                    kdfParams: DEFAULT_KDF,
                    lastPasswordChange: now,
                    failedAttempts: 0,
                    lastFailedAt: null,
                    lockedUntil: null
                },
                guest: {
                    passwordHash: null,
                    salt: null,
                    kdfParams: DEFAULT_KDF,
                    lastPasswordChange: now,
                    failedAttempts: 0,
                    lastFailedAt: null,
                    lockedUntil: null
                }
            }
        };
        _groups = {
            version: 1,
            groups: {
                admin: { gid: 0, members: ['admin'] },
                users: { gid: 1, members: ['admin'] },
                guests: { gid: 2, members: ['guest'] }
            },
            nextGid: 3
        };
        _saveDb();
        _createHomeDir('admin');
        _createHomeDir('guest');
    }

    // ========== User CRUD ==========

    async function createUser(username, options) {
        options = options || {};
        if (!username || typeof username !== 'string') throw new Error('Invalid username');
        username = username.trim().toLowerCase();
        if (!/^[a-z][a-z0-9_-]{0,31}$/.test(username)) {
            throw new Error('Username must start with a letter, only a-z 0-9 _ - allowed (max 32 chars)');
        }
        if (_users.users[username]) throw new Error('User already exists: ' + username);

        var now = Date.now();
        var uid = _users.nextUid++;
        var primaryGroup = options.group || 'users';
        var displayName = options.displayName || username.charAt(0).toUpperCase() + username.slice(1);

        _users.users[username] = {
            uid: uid,
            displayName: displayName,
            primaryGroup: primaryGroup,
            created: now,
            modified: now,
            autoLogin: !!options.autoLogin,
            avatar: options.avatar || null,
            homeDir: '/home/' + username,
            serverLink: _normalizeServerLink(options.serverLink),
            locked: false,
            lastLogin: null
        };

        // Shadow record
        var salt = null;
        var hash = null;
        if (options.password) {
            salt = _generateSalt();
            hash = await _hashPassword(options.password, salt, DEFAULT_KDF);
            salt = _uint8ToBase64(salt);
        }
        _shadow.users[username] = {
            passwordHash: hash,
            salt: salt,
            kdfParams: DEFAULT_KDF,
            lastPasswordChange: now,
            failedAttempts: 0,
            lastFailedAt: null,
            lockedUntil: null
        };

        // Add to primary group
        if (!_groups.groups[primaryGroup]) {
            _groups.groups[primaryGroup] = { gid: _groups.nextGid++, members: [] };
        }
        if (_groups.groups[primaryGroup].members.indexOf(username) === -1) {
            _groups.groups[primaryGroup].members.push(username);
        }
        // Everyone goes in 'users' group too
        if (primaryGroup !== 'users' && primaryGroup !== 'guests') {
            if (_groups.groups.users.members.indexOf(username) === -1) {
                _groups.groups.users.members.push(username);
            }
        }

        _saveDb();
        _createHomeDir(username);
        return _users.users[username];
    }

    async function deleteUser(username) {
        if (!username || !_users.users[username]) throw new Error('User not found: ' + username);
        if (_session && _session.username === username) throw new Error('Cannot delete the currently logged-in user');
        if (isUserInGroup(username, 'admin') && _countLocalAdmins() <= 1) {
            throw new Error('Cannot delete the last local admin account');
        }

        delete _users.users[username];
        delete _shadow.users[username];

        // Remove from all groups
        var groups = _groups.groups;
        for (var g in groups) {
            if (groups.hasOwnProperty(g)) {
                var idx = groups[g].members.indexOf(username);
                if (idx !== -1) groups[g].members.splice(idx, 1);
            }
        }
        _saveDb();

        // Clean up home directory in VFS
        if (window.virtualFS) {
            try {
                var homePath = 'home/' + username;
                var caller = getCurrentUser() || 'system';
                var _deleteRecursive = async function (dirPath) {
                    var entries = await window.virtualFS.list(dirPath);
                    for (var i = 0; i < entries.length; i++) {
                        var entryPath = dirPath + '/' + entries[i].name;
                        if (entries[i].isDir) {
                            await _deleteRecursive(entryPath);
                        }
                        // Take ownership before delete (deleted user's files won't be writable otherwise)
                        await window.virtualFS.chown(entryPath, caller).catch(function () { });
                        await window.virtualFS.deleteFile(entryPath).catch(function () { });
                    }
                    await window.virtualFS.chown(dirPath, caller).catch(function () { });
                    await window.virtualFS.deleteFile(dirPath).catch(function () { });
                };
                await _deleteRecursive(homePath);
            } catch (e) { /* ignore if home dir doesn't exist */ }
        }

        // Clean up namespaced appStorage keys
        var store = _getStore();
        if (store._cache) {
            var prefix = username + '/';
            var keysToRemove = [];
            for (var key in store._cache) {
                if (store._cache.hasOwnProperty(key) && key.indexOf(prefix) === 0) {
                    keysToRemove.push(key);
                }
            }
            keysToRemove.forEach(function (k) { store.removeItem(k); });
        }

        if (window.activityLog) window.activityLog.log('auth', 'User deleted: ' + username);
    }

    function modifyUser(username, changes) {
        if (!username || !_users.users[username]) throw new Error('User not found: ' + username);
        var user = _users.users[username];
        if (changes.displayName !== undefined) user.displayName = changes.displayName;
        if (changes.autoLogin !== undefined) user.autoLogin = !!changes.autoLogin;
        if (changes.avatar !== undefined) user.avatar = changes.avatar;
        if (changes.locked !== undefined) user.locked = !!changes.locked;
        if (changes.serverLink !== undefined) user.serverLink = _normalizeServerLink(changes.serverLink);
        user.modified = Date.now();
        _saveDb();
        return user;
    }

    async function setPassword(username, newPassword) {
        if (!username || !_shadow.users[username]) throw new Error('User not found: ' + username);
        var rec = _shadow.users[username];
        if (newPassword) {
            var salt = _generateSalt();
            rec.passwordHash = await _hashPassword(newPassword, salt, DEFAULT_KDF);
            rec.salt = _uint8ToBase64(salt);
        } else {
            rec.passwordHash = null;
            rec.salt = null;
        }
        rec.kdfParams = DEFAULT_KDF;
        rec.lastPasswordChange = Date.now();
        rec.failedAttempts = 0;
        rec.lockedUntil = null;
        _saveDb();
    }

    function listUsers() {
        var result = [];
        var users = _users.users;
        for (var name in users) {
            if (users.hasOwnProperty(name)) {
                result.push({
                    username: name,
                    uid: users[name].uid,
                    displayName: users[name].displayName,
                    primaryGroup: users[name].primaryGroup,
                    autoLogin: users[name].autoLogin,
                    locked: users[name].locked,
                    hasPassword: !!(_shadow.users[name] && _shadow.users[name].passwordHash),
                    created: users[name].created,
                    avatar: users[name].avatar || null,
                    lastLogin: users[name].lastLogin || null,
                    serverLink: _cloneJson(users[name].serverLink || null)
                });
            }
        }
        return result.sort(function (a, b) { return a.uid - b.uid; });
    }

    function getUser(username) {
        _ensureUserRecordDefaults(_users.users[username]);
        return _users.users[username] || null;
    }

    // ========== Group Operations ==========

    function addUserToGroup(username, group) {
        if (!_users.users[username]) throw new Error('User not found');
        if (!_groups.groups[group]) {
            _groups.groups[group] = { gid: _groups.nextGid++, members: [] };
        }
        if (_groups.groups[group].members.indexOf(username) === -1) {
            _groups.groups[group].members.push(username);
        }
        _saveDb();
    }

    function removeUserFromGroup(username, group) {
        if (!_groups.groups[group]) return;
        if (group === 'users') return; // cannot remove from 'users'
        if (group === 'admin' && isUserInGroup(username, 'admin') && _countLocalAdmins() <= 1) {
            throw new Error('Cannot demote the last local admin account');
        }
        var members = _groups.groups[group].members;
        var idx = members.indexOf(username);
        if (idx !== -1) members.splice(idx, 1);
        _saveDb();
    }

    function isUserInGroup(username, group) {
        if (!username) return false;
        if (group === 'users') return true; // everyone
        if (!_groups || !_groups.groups || !_groups.groups[group]) return false;
        return _groups.groups[group].members.indexOf(username) !== -1;
    }

    function getUserGroups(username) {
        var result = [];
        if (!_groups || !_groups.groups) return result;
        var groups = _groups.groups;
        for (var g in groups) {
            if (groups.hasOwnProperty(g) && groups[g].members.indexOf(username) !== -1) {
                result.push(g);
            }
        }
        return result;
    }

    function getStorageAuthSubjects() {
        var result = [];
        var users = (_users && _users.users) || {};
        var shadowUsers = (_shadow && _shadow.users) || {};
        for (var name in users) {
            if (!users.hasOwnProperty(name)) continue;
            var rec = shadowUsers[name] || {};
            result.push({
                username: String(name || '').trim().toLowerCase(),
                passwordHash: rec.passwordHash || '',
                salt: rec.salt || '',
                kdfParams: _cloneJson(rec.kdfParams || DEFAULT_KDF)
            });
        }
        result.sort(function (a, b) {
            return String(a.username || '').localeCompare(String(b.username || ''));
        });
        return result;
    }

    function getEffectiveIdentity() {
        var localUsername = getCurrentUser();
        var localUser = localUsername && _users && _users.users ? _users.users[localUsername] : null;
        _ensureUserRecordDefaults(localUser);
        var localGroups = localUsername ? getUserGroups(localUsername) : [];
        var serverSession = _getServerSessionState();
        var linked = _isLinkedServerSession(localUsername, serverSession);
        var isLocalAdmin = localGroups.indexOf('admin') !== -1;
        var isServerAdmin = linked && !!(serverSession && (serverSession.isGM || serverSession.role === 'GM' || serverSession.role === 'SL'));
        var linkState = 'unlinked';
        if (linked) {
            linkState = 'linked';
        } else if (serverSession && serverSession.loggedIn && !serverSession.offline) {
            linkState = localUsername ? 'link-mismatch' : 'server-only-session-detected';
        }
        return {
            localUsername: localUsername || '',
            localUser: _cloneJson(localUser || null),
            localUid: localUser && localUser.uid !== undefined ? localUser.uid : null,
            localDisplayName: localUser ? String(localUser.displayName || localUsername || '') : '',
            localGroups: localGroups.slice(),
            serverLink: _cloneJson(localUser && localUser.serverLink ? localUser.serverLink : null),
            serverSession: _cloneJson(serverSession || null),
            linkState: linkState,
            isLocalAdmin: isLocalAdmin,
            isServerAdmin: isServerAdmin,
            isEffectiveAdmin: !!(isLocalAdmin || isServerAdmin),
            effectiveRoles: _buildEffectiveRoles(localGroups, serverSession, linked)
        };
    }

    function isEffectiveAdmin() {
        return !!getEffectiveIdentity().isEffectiveAdmin;
    }

    // ========== Authentication ==========

    async function authenticate(username, password) {
        if (!_users.users[username]) return { success: false, error: 'User not found' };
        if (_users.users[username].locked) return { success: false, error: 'Account is locked' };

        var shadowRec = _shadow.users[username];
        if (shadowRec && shadowRec.lockedUntil && Date.now() < shadowRec.lockedUntil) {
            var remaining = Math.ceil((shadowRec.lockedUntil - Date.now()) / 60000);
            return { success: false, error: 'Too many failed attempts. Try again in ' + remaining + ' min.' };
        }

        var valid = await _verifyPassword(password, username);
        if (!valid) {
            if (shadowRec) {
                shadowRec.failedAttempts = (shadowRec.failedAttempts || 0) + 1;
                shadowRec.lastFailedAt = Date.now();
                if (shadowRec.failedAttempts >= MAX_FAILED) {
                    shadowRec.lockedUntil = Date.now() + LOCKOUT_MS;
                }
                _saveDb();
            }
            if (window.activityLog) window.activityLog.log('auth', 'Failed login attempt: ' + username);
            return { success: false, error: 'Incorrect password' };
        }

        // Reset failed attempts on success
        if (shadowRec) {
            shadowRec.failedAttempts = 0;
            shadowRec.lastFailedAt = null;
            shadowRec.lockedUntil = null;
            _saveDb();
        }
        return { success: true };
    }

    async function _doLogin(username) {
        // Set appStorage namespace BEFORE saving session or firing events
        var store = window.appStorage || localStorage;
        if (store.setUser) store.setUser(username);

        // Track last login
        _users.users[username].lastLogin = Date.now();
        _saveDb();

        if (window.activityLog) window.activityLog.log('auth', 'User logged in: ' + username);
        if (window.systemSounds) window.systemSounds.play('login');

        _session = { username: username, loginTime: Date.now(), showWelcome: true };
        _saveSession();
        await _prepareUserHomeForLogin(username, {
            skipPull: false,
            onlyIfEmpty: false,
            forcePull: true,
            backgroundNonConfig: false,
            backgroundAll: false
        });

        // Normal path: auto-login on page load (no reload needed)
        // Clear welcome flag since we show it immediately
        _session.showWelcome = false;
        _saveSession();

        try {
            window.dispatchEvent(new CustomEvent('localUserLogin', { detail: { username: username } }));
        } catch (e) { /* ignore */ }
        _dispatchIdentityContextChanged('local-login');

        // Show welcome overlay for auto-login
        var dn = _users.users[username].displayName || username;
        setTimeout(function () {
            _showWelcomeOverlay(dn);
        }, 1600); // After splash screen fades

        // Re-apply user preferences (theme may differ between users)
        setTimeout(function () {
            window.dispatchEvent(new CustomEvent('userPreferencesReady', { detail: { username: username } }));
        }, 100);

        // Auto-connect to dice server if available
        setTimeout(function () {
            if (window.loginManager && typeof window.loginManager.tryAutoConnect === 'function') {
                window.loginManager.tryAutoConnect();
            }
            _queueServerIdentityReconcile('post-local-login');
        }, 1000);
    }

    async function login(username, password) {
        var result = await authenticate(username, password);
        if (result.success) {
            _persistLocalAuthSecret((typeof password === 'string') ? password : '', username);
            await _doLogin(username);
        }
        return result;
    }

    function logout() {
        _showShutdownOverlay('Signing out\u2026').then(function () {
            _clearRoamingReloadGuards();
            // Save all desktop state WHILE namespace is still set to current user
            if (typeof window.saveAllDesktopState === 'function') {
                try { window.saveAllDesktopState(); } catch (e) {}
            }

            // Also disconnect from dice server on OS sign out
            if (window.loginManager && window.loginManager.isLoggedIn && window.loginManager.isLoggedIn()) {
                try { window.loginManager.logout(); } catch (e) {}
            }

            var wasUser = _session ? _session.username : null;
            _persistLocalAuthSecret('', wasUser);
            if (wasUser && window.activityLog) window.activityLog.log('auth', 'User logged out: ' + wasUser);
            _session = null;
            _saveSession();

            // Clear appStorage namespace back to global
            var store = window.appStorage || localStorage;
            if (store.setUser) store.setUser('');

            try {
                window.dispatchEvent(new CustomEvent('localUserLogout', { detail: { username: wasUser } }));
            } catch (e) { /* ignore */ }
            _dispatchIdentityContextChanged('local-logout');

            _removeShutdownOverlay();
            _showLoginScreen();
        });
    }

    function getCurrentUser() {
        return _session ? _session.username : null;
    }

    function getRecentLocalAuthSecret() {
        if (!_session || !_session.username) return null;
        var secret = _getLocalAuthSecretForUser(_session.username);
        if (!secret) return null;
        return {
            username: String(_session.username || '').trim().toLowerCase(),
            secret: secret
        };
    }

    async function _syncLocalAuthSecretFromServerLogin(username) {
        var cleanUsername = String(username || '').trim().toLowerCase();
        if (!cleanUsername) return '';
        var existing = _getLocalAuthSecretForUser(cleanUsername);
        if (existing) return existing;
        if (!window.loginManager || typeof window.loginManager.getStorageSecretInfo !== 'function') return '';
        try {
            var secretInfo = await window.loginManager.getStorageSecretInfo({
                promptIfMissing: false,
                allowBeforeLogin: false
            });
            if (!secretInfo || !secretInfo.secret) return '';
            var loginUsername = String(secretInfo.username || '').trim().toLowerCase();
            if (loginUsername && loginUsername !== cleanUsername) return '';
            var secret = String(secretInfo.secret || '');
            if (!secret) return '';
            _persistLocalAuthSecret(secret, cleanUsername);
            return secret;
        } catch (e) {
            return '';
        }
    }

    function isAdmin() {
        var user = getCurrentUser();
        if (!user) return false;
        return isUserInGroup(user, 'admin');
    }

    function isGuest() {
        var user = getCurrentUser();
        if (!user) return false;
        var u = _users.users[user];
        return u && u.primaryGroup === 'guests';
    }

    async function _switchToLinkedLocalUser(username, serverSession, options) {
        if (!username || !_users.users[username]) return false;
        _setUserServerLink(username, {
            serverUsername: serverSession.username,
            serverDisplayName: serverSession.displayName || serverSession.username,
            lastKnownRole: serverSession.role || '',
            linkedAt: Date.now(),
            linkState: 'linked'
        });
        await _syncLocalAuthSecretFromServerLogin(username);
        if (_session && _session.username === username) {
            _dispatchIdentityContextChanged((options && options.reason) || 'server-link');
            return true;
        }
        await _doLogin(username);
        _dispatchIdentityContextChanged((options && options.reason) || 'server-link-switch');
        return true;
    }

    async function _adoptBootstrapServerIdentity(serverSession, options) {
        if (!serverSession || !serverSession.username) return false;
        var username = String(serverSession.username || '').trim().toLowerCase();
        if (!username) return false;

        if (!_users.users[username]) {
            await createUser(username, {
                displayName: serverSession.displayName || username,
                group: 'users',
                autoLogin: true,
                serverLink: {
                    serverUsername: username,
                    serverDisplayName: serverSession.displayName || username,
                    lastKnownRole: serverSession.role || '',
                    linkedAt: Date.now(),
                    linkState: 'linked'
                }
            });
        } else {
            _users.users[username].autoLogin = true;
            _users.users[username].modified = Date.now();
            _setUserServerLink(username, {
                serverUsername: username,
                serverDisplayName: serverSession.displayName || username,
                lastKnownRole: serverSession.role || '',
                linkedAt: Date.now(),
                linkState: 'linked'
            });
        }

        if (_users.users.admin && username !== 'admin') {
            _users.users.admin.autoLogin = false;
            _users.users.admin.modified = Date.now();
        }
        _saveDb();
        await _switchToLinkedLocalUser(username, serverSession, options || { reason: 'bootstrap-server-link' });
        return true;
    }

    async function _maybePromptServerIdentityMismatch(currentUser, serverSession) {
        if (!currentUser || !serverSession || !serverSession.username) return false;
        var targetUsername = String(serverSession.username || '').trim().toLowerCase();
        if (!targetUsername || targetUsername === String(currentUser).trim().toLowerCase()) return false;

        var promptKey = [String(currentUser || ''), targetUsername, 'keep-current-user'].join('|');
        if (_serverLinkPromptKey === promptKey) return false;
        _serverLinkPromptKey = promptKey;
        _dispatchIdentityContextChanged('server-link-mismatch');
        return false;
    }

    async function _reconcileServerIdentity(options) {
        var opts = options || {};
        var serverSession = opts.serverSession || _getServerSessionState();
        var currentUser = getCurrentUser();

        if (!serverSession || !serverSession.loggedIn || serverSession.offline || !serverSession.username) {
            _serverLinkPromptKey = '';
            _dispatchIdentityContextChanged(opts.reason || 'server-session-cleared');
            return false;
        }

        if (_isRestorableBootstrapState(_users, _shadow, _groups)) {
            return _adoptBootstrapServerIdentity(serverSession, { reason: opts.reason || 'bootstrap-server-link' });
        }

        if (!currentUser) {
            _dispatchIdentityContextChanged(opts.reason || 'server-session-no-local-user');
            return false;
        }

        if (_isLinkedServerSession(currentUser, serverSession)) {
            _serverLinkPromptKey = '';
            _setUserServerLink(currentUser, {
                serverUsername: serverSession.username,
                serverDisplayName: serverSession.displayName || serverSession.username,
                lastKnownRole: serverSession.role || '',
                linkedAt: Date.now(),
                linkState: 'linked'
            });
            await _syncLocalAuthSecretFromServerLogin(currentUser);
            _dispatchIdentityContextChanged(opts.reason || 'server-link-attached');
            return true;
        }

        return _maybePromptServerIdentityMismatch(currentUser, serverSession);
    }

    function _queueServerIdentityReconcile(reason, serverSession) {
        _serverIdentityReconcilePromise = _serverIdentityReconcilePromise.then(function () {
            return _reconcileServerIdentity({
                reason: reason,
                serverSession: serverSession || null
            });
        }).catch(function () {
            return false;
        });
        return _serverIdentityReconcilePromise;
    }

    // ========== Login Screen UI ==========

    function _createLoginScreen() {
        if (_loginScreenEl) return _loginScreenEl;

        var el = document.createElement('div');
        el.id = 'localLoginScreen';
        el.className = 'os-login-screen';
        el.innerHTML = [
            '<div class="os-login-content">',
            '  <div class="os-login-clock" id="osLoginClock">00:00</div>',
            '  <div class="os-login-date" id="osLoginDate"></div>',
            '  <div class="os-login-tiles" id="osLoginTiles"></div>',
            '  <div class="os-login-form" id="osLoginForm" style="display:none">',
            '    <div class="os-login-selected-avatar" id="osLoginAvatar"></div>',
            '    <div class="os-login-selected-name" id="osLoginName"></div>',
            '    <div class="os-login-pw-row">',
            '      <input type="password" id="osLoginPassword" class="os-login-pw-input" placeholder="Password" autocomplete="current-password" />',
            '      <button id="osLoginSubmit" class="os-login-pw-btn">&rarr;</button>',
            '    </div>',
            '    <div class="os-login-error" id="osLoginError"></div>',
            '    <button class="os-login-back" id="osLoginBack">&larr; Back</button>',
            '  </div>',
            '  <div class="os-login-power-row">',
            '    <button class="os-login-power-btn" id="osLoginRestart" title="Restart">&#x21BB;</button>',
            '    <button class="os-login-power-btn" id="osLoginSleep" title="Sleep">&#x263E;</button>',
            '  </div>',
            '</div>'
        ].join('\n');

        document.body.appendChild(el);
        _loginScreenEl = el;

        // Event listeners
        el.querySelector('#osLoginSubmit').addEventListener('click', _handleLoginSubmit);
        el.querySelector('#osLoginPassword').addEventListener('keydown', function (e) {
            if (e.key === 'Enter') _handleLoginSubmit();
        });
        el.querySelector('#osLoginBack').addEventListener('click', _handleLoginBack);

        // Password UX on login screen
        var loginPwEl = el.querySelector('#osLoginPassword');
        if (loginPwEl) {
            _addPasswordToggle(loginPwEl);
            _setupCapsLockWarning(loginPwEl);
        }

        // Power buttons
        var restartBtn = el.querySelector('#osLoginRestart');
        if (restartBtn) restartBtn.addEventListener('click', function () {
            _showShutdownOverlay('Restarting\u2026').then(function () {
                if (window.__vellumReloadControl && typeof window.__vellumReloadControl.requestReload === 'function') {
                    window.__vellumReloadControl.requestReload('login-screen-restart', {
                        userInitiated: true,
                        force: true,
                        minIntervalMs: 1000
                    });
                } else {
                    window.location.reload();
                }
            });
        });
        var sleepBtn = el.querySelector('#osLoginSleep');
        if (sleepBtn) sleepBtn.addEventListener('click', function () {
            if (window.startScreensaver) window.startScreensaver();
        });

        // Start clock
        _updateClock();
        _clockInterval = setInterval(_updateClock, 1000);

        return el;
    }

    function _updateClock() {
        var now = new Date();
        var clockEl = document.getElementById('osLoginClock');
        var dateEl = document.getElementById('osLoginDate');
        if (clockEl) {
            var h = now.getHours();
            var m = now.getMinutes();
            clockEl.textContent = (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
        }
        if (dateEl) {
            dateEl.textContent = now.toLocaleDateString(undefined, {
                weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
            });
        }
    }

    function _populateUserTiles() {
        var tilesEl = document.getElementById('osLoginTiles');
        if (!tilesEl) return;
        tilesEl.innerHTML = '';

        var users = listUsers();
        users.forEach(function (u) {
            if (u.locked) return;

            var tile = document.createElement('div');
            tile.className = 'os-login-tile' + (u.primaryGroup === 'guests' ? ' os-login-tile-guest' : '');
            tile.setAttribute('tabindex', '0');
            tile.dataset.username = u.username;

            var avatar = getAvatarHTML(u.username, 64);
            avatar.classList.add('os-login-tile-avatar');

            var name = document.createElement('div');
            name.className = 'os-login-tile-name';
            name.textContent = u.displayName || u.username;

            var lastLogin = document.createElement('div');
            lastLogin.className = 'os-login-tile-lastlogin';
            lastLogin.textContent = 'Last login: ' + _relativeTime(u.lastLogin);

            var statusDot = document.createElement('div');
            statusDot.className = 'os-login-tile-status';
            var isConnected = window.loginManager && window.loginManager.isLoggedIn && window.loginManager.isLoggedIn();
            statusDot.classList.add(isConnected ? 'online' : 'offline');

            tile.appendChild(avatar);
            tile.appendChild(name);
            tile.appendChild(lastLogin);
            tile.appendChild(statusDot);
            tile.addEventListener('click', function () { _selectUser(u.username); });
            tile.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); _selectUser(u.username); }
            });
            tilesEl.appendChild(tile);
        });
    }

    function _selectUser(username) {
        _selectedUser = username;
        var user = _users.users[username];
        var shadowRec = _shadow.users[username];
        var hasPassword = shadowRec && shadowRec.passwordHash;

        if (!hasPassword) {
            // No password — log in immediately
            _doLogin(username).then(function () {
                _hideLoginScreen();
            }).catch(function () {
                _hideLoginScreen();
            });
            return;
        }

        // Show password form with animation
        var tilesEl = document.getElementById('osLoginTiles');
        var formEl = document.getElementById('osLoginForm');
        var avatarEl = document.getElementById('osLoginAvatar');
        var nameEl = document.getElementById('osLoginName');
        var pwEl = document.getElementById('osLoginPassword');
        var errorEl = document.getElementById('osLoginError');

        // Animate tiles out
        if (tilesEl) {
            tilesEl.classList.add('exiting');
            setTimeout(function () { if (tilesEl) tilesEl.style.display = 'none'; }, 200);
        }

        // Animate form in after tiles exit
        if (formEl) {
            setTimeout(function () {
                formEl.style.display = 'flex';
                formEl.classList.remove('entering');
                void formEl.offsetWidth; // force reflow
                formEl.classList.add('entering');
            }, 200);
        }

        if (avatarEl) {
            avatarEl.innerHTML = '';
            var av = getAvatarHTML(username, 64);
            avatarEl.appendChild(av);
        }
        if (nameEl) nameEl.textContent = user.displayName || username;
        if (pwEl) { pwEl.value = ''; setTimeout(function () { pwEl.focus(); }, 300); }
        if (errorEl) errorEl.textContent = '';
    }

    async function _handleLoginSubmit() {
        if (!_selectedUser) return;
        var pwEl = document.getElementById('osLoginPassword');
        var errorEl = document.getElementById('osLoginError');
        var submitBtn = document.getElementById('osLoginSubmit');
        var formEl = document.getElementById('osLoginForm');

        var password = pwEl ? pwEl.value : '';
        if (submitBtn) submitBtn.disabled = true;
        if (errorEl) errorEl.textContent = '';

        try {
            var result = await login(_selectedUser, password);
            if (result.success) {
                _hideLoginScreen();
            } else {
                if (errorEl) errorEl.textContent = result.error || 'Login failed';
                if (pwEl) { pwEl.value = ''; pwEl.focus(); }
                if (window.systemSounds) window.systemSounds.play('error');
                // Shake animation on failure
                if (formEl) {
                    formEl.classList.remove('shake');
                    void formEl.offsetWidth;
                    formEl.classList.add('shake');
                    setTimeout(function () { formEl.classList.remove('shake'); }, 400);
                }
            }
        } catch (e) {
            if (errorEl) errorEl.textContent = 'Error: ' + e.message;
        }

        if (submitBtn) submitBtn.disabled = false;
    }

    function _handleLoginBack() {
        _selectedUser = null;
        var tilesEl = document.getElementById('osLoginTiles');
        var formEl = document.getElementById('osLoginForm');
        // Hide form
        if (formEl) { formEl.style.display = 'none'; formEl.classList.remove('entering', 'shake'); }
        // Restore tiles with animation replay
        if (tilesEl) {
            tilesEl.classList.remove('exiting');
            tilesEl.style.display = '';
            // Re-trigger tile entrance animation
            var tiles = tilesEl.querySelectorAll('.os-login-tile');
            tiles.forEach(function (t) {
                t.style.animation = 'none';
                void t.offsetWidth;
                t.style.animation = '';
            });
        }
    }

    function _showLoginScreen() {
        var el = _createLoginScreen();
        _populateUserTiles();
        el.classList.add('active');

        // Reset to tiles view
        _selectedUser = null;
        var tilesEl = document.getElementById('osLoginTiles');
        var formEl = document.getElementById('osLoginForm');
        if (tilesEl) tilesEl.style.display = '';
        if (formEl) formEl.style.display = 'none';

        return new Promise(function (resolve) {
            _loginResolve = resolve;
        });
    }

    function _hideLoginScreen() {
        if (_reloadPending) return; // page is about to reload — keep login screen visible
        if (_loginScreenEl) {
            // Success animation then remove
            _loginScreenEl.classList.add('login-success');
            var ref = _loginScreenEl;
            setTimeout(function () {
                if (ref) ref.remove();
                if (_loginScreenEl === ref) _loginScreenEl = null;
            }, 500);
        }
        if (_clockInterval) {
            clearInterval(_clockInterval);
            _clockInterval = null;
        }
        if (_loginResolve) {
            _loginResolve();
            _loginResolve = null;
        }
    }

    // ===== Shutdown / Restart Overlay =====

    function _showShutdownOverlay(message) {
        var existing = document.getElementById('osShutdownOverlay');
        if (existing) existing.remove();

        var overlay = document.createElement('div');
        overlay.id = 'osShutdownOverlay';
        overlay.className = 'os-shutdown-overlay';
        overlay.innerHTML = '<div class="os-shutdown-spinner"></div>' +
            '<div class="os-shutdown-text">' + _escHtml(message) + '</div>';
        document.body.appendChild(overlay);

        if (window.systemSounds) window.systemSounds.play('shutdown');

        void overlay.offsetWidth;
        overlay.classList.add('active');

        return new Promise(function (resolve) {
            setTimeout(resolve, 900);
        });
    }

    function _removeShutdownOverlay() {
        var overlay = document.getElementById('osShutdownOverlay');
        if (overlay) overlay.remove();
    }

    // ===== Welcome Overlay =====

    function _showWelcomeOverlay(displayName) {
        var overlay = document.createElement('div');
        overlay.className = 'os-welcome-overlay';
        overlay.innerHTML = '<div class="os-welcome-text">Welcome, ' + _escHtml(displayName) + '</div>';
        document.body.appendChild(overlay);

        void overlay.offsetWidth;
        overlay.classList.add('active');

        if (window.systemSounds) window.systemSounds.play('startup');

        setTimeout(function () {
            overlay.classList.add('fade-out');
            setTimeout(function () { overlay.remove(); }, 600);
        }, 2000);
    }

    // ========== User Management Panel ==========

    function showManageUsersDialog() {
        if (!isAdmin()) {
            if (window.customAlert) {
                window.customAlert('Only administrators can manage users.');
            } else {
                alert('Only administrators can manage users.');
            }
            return;
        }

        var panel = document.getElementById('userManagementPanel');
        if (!panel) return;
        if (typeof showPanelDisplay === 'function') showPanelDisplay(panel);
        if (typeof bringToFront === 'function') bringToFront(panel);
        _refreshUserMgmtList();
    }

    function _initUserMgmtEvents() {
        var addBtn = document.getElementById('osUserMgmtAdd');
        if (addBtn) {
            addBtn.addEventListener('click', function () {
                _showCreateUserForm();
            });
        }

        // Wire close button
        var closeBtn = document.getElementById('closeUserManagement');
        if (closeBtn) {
            closeBtn.addEventListener('click', function () {
                var panel = document.getElementById('userManagementPanel');
                if (panel && typeof closePanel === 'function') {
                    closePanel(panel);
                } else if (panel) {
                    panel.style.display = 'none';
                }
            });
        }
    }

    function _refreshUserMgmtList() {
        var listEl = document.getElementById('osUserMgmtList');
        if (!listEl) return;
        listEl.innerHTML = '';

        var users = listUsers();
        users.forEach(function (u) {
            var row = document.createElement('div');
            row.className = 'os-usermgmt-row';

            var avatar = document.createElement('div');
            avatar.className = 'os-usermgmt-avatar';
            var avEl = getAvatarHTML(u.username, 36);
            avatar.appendChild(avEl);

            var info = document.createElement('div');
            info.className = 'os-usermgmt-info';
            info.innerHTML =
                '<div class="os-usermgmt-display">' + _escHtml(u.displayName) +
                ' <span class="os-usermgmt-uname">(' + _escHtml(u.username) + ')</span></div>' +
                '<div class="os-usermgmt-meta">' +
                _escHtml(u.primaryGroup) +
                (u.hasPassword ? ' &middot; Password set' : ' &middot; No password') +
                (u.autoLogin ? ' &middot; Auto-login' : '') +
                '</div>';

            var actions = document.createElement('div');
            actions.className = 'os-usermgmt-row-actions';

            var pwBtn = _mgmtBtn(u.hasPassword ? 'Password' : 'Set Password', function () {
                _showSetPasswordForm(u.username);
            });
            actions.appendChild(pwBtn);

            var autoBtn = _mgmtBtn(u.autoLogin ? 'No Auto-login' : 'Auto-login', function () {
                modifyUser(u.username, { autoLogin: !u.autoLogin });
                _refreshUserMgmtList();
            });
            actions.appendChild(autoBtn);

            var inAdmin = isUserInGroup(u.username, 'admin');
            var isLastLocalAdmin = inAdmin && _countLocalAdmins() <= 1;
            var adminBtn = _mgmtBtn(inAdmin ? 'Demote' : 'Promote', function () {
                try {
                    if (inAdmin) {
                        removeUserFromGroup(u.username, 'admin');
                        _users.users[u.username].primaryGroup = 'users';
                    } else {
                        addUserToGroup(u.username, 'admin');
                        _users.users[u.username].primaryGroup = 'admin';
                    }
                    _saveDb();
                    _refreshUserMgmtList();
                } catch (err) {
                    alert('Error: ' + err.message);
                }
            });
            if (isLastLocalAdmin) {
                adminBtn.disabled = true;
                adminBtn.title = 'Cannot demote the last local admin account';
            }
            actions.appendChild(adminBtn);

            var delBtn = _mgmtBtn('Delete', function () {
                _confirmAction('Delete user "' + u.username + '"?', function () {
                    deleteUser(u.username).then(function () {
                        _refreshUserMgmtList();
                    }).catch(function (err) {
                        alert('Error: ' + err.message);
                    });
                });
            }, true);
            if (u.username === getCurrentUser() || isLastLocalAdmin) {
                delBtn.disabled = true;
                delBtn.title = isLastLocalAdmin
                    ? 'Cannot delete the last local admin account'
                    : 'Cannot delete the currently logged-in user';
            }
            actions.appendChild(delBtn);

            row.appendChild(avatar);
            row.appendChild(info);
            row.appendChild(actions);
            listEl.appendChild(row);
        });
    }

    function _mgmtBtn(label, handler, danger) {
        var btn = document.createElement('button');
        btn.className = 'os-usermgmt-btn-sm' + (danger ? ' os-usermgmt-btn-danger' : '');
        btn.textContent = label;
        btn.addEventListener('click', handler);
        return btn;
    }

    function _confirmAction(msg, callback) {
        if (window.customConfirm) {
            window.customConfirm(msg, function (ok) { if (ok) callback(); });
        } else if (confirm(msg)) {
            callback();
        }
    }

    function _showCreateUserForm() {
        var body = document.getElementById('osUserMgmtBody');
        if (!body) return;
        var savedHTML = body.innerHTML;

        body.innerHTML = [
            '<div class="os-usermgmt-form">',
            '  <h3>Create New User</h3>',
            '  <label>Username<input type="text" id="osNewUsername" placeholder="username" autocomplete="off" /></label>',
            '  <label>Alias<input type="text" id="osNewDisplayName" placeholder="Alias" autocomplete="off" /></label>',
            '  <label>Password (optional)<input type="password" id="osNewPassword" placeholder="Password" autocomplete="new-password" /></label>',
            '  <label class="os-usermgmt-checkbox"><input type="checkbox" id="osNewIsAdmin" /> Administrator</label>',
            '  <div class="os-usermgmt-form-actions">',
            '    <button id="osNewUserCreate" class="os-usermgmt-btn os-usermgmt-btn-primary">Create</button>',
            '    <button id="osNewUserCancel" class="os-usermgmt-btn">Cancel</button>',
            '  </div>',
            '</div>'
        ].join('\n');

        body.querySelector('#osNewUsername').focus();

        body.querySelector('#osNewUserCancel').addEventListener('click', function () {
            _restoreListView(body, savedHTML);
        });

        body.querySelector('#osNewUserCreate').addEventListener('click', async function () {
            var username = body.querySelector('#osNewUsername').value.trim().toLowerCase();
            var displayName = body.querySelector('#osNewDisplayName').value.trim();
            var password = body.querySelector('#osNewPassword').value;
            var isAdminChecked = body.querySelector('#osNewIsAdmin').checked;

            try {
                await createUser(username, {
                    displayName: displayName || undefined,
                    password: password || undefined,
                    group: isAdminChecked ? 'admin' : 'users'
                });
                _restoreListView(body, savedHTML);
            } catch (e) {
                alert('Error: ' + e.message);
            }
        });
    }

    function _showSetPasswordForm(username) {
        var user = _users.users[username];
        var displayName = user ? user.displayName : username;
        var body = document.getElementById('osUserMgmtBody');
        if (!body) return;
        var savedHTML = body.innerHTML;

        body.innerHTML = [
            '<div class="os-usermgmt-form">',
            '  <h3>Set Password: ' + _escHtml(displayName) + '</h3>',
            '  <label>New Password<input type="password" id="osSetPw1" placeholder="New password" autocomplete="new-password" /></label>',
            '  <label>Confirm Password<input type="password" id="osSetPw2" placeholder="Confirm password" autocomplete="new-password" /></label>',
            '  <p class="os-usermgmt-hint">Leave empty to remove password.</p>',
            '  <div class="os-usermgmt-form-actions">',
            '    <button id="osSetPwSave" class="os-usermgmt-btn os-usermgmt-btn-primary">Save</button>',
            '    <button id="osSetPwCancel" class="os-usermgmt-btn">Cancel</button>',
            '  </div>',
            '</div>'
        ].join('\n');

        body.querySelector('#osSetPw1').focus();

        body.querySelector('#osSetPwCancel').addEventListener('click', function () {
            _restoreListView(body, savedHTML);
        });

        body.querySelector('#osSetPwSave').addEventListener('click', async function () {
            var pw1 = body.querySelector('#osSetPw1').value;
            var pw2 = body.querySelector('#osSetPw2').value;
            if (pw1 !== pw2) { alert('Passwords do not match.'); return; }

            try {
                await setPassword(username, pw1 || null);
                _restoreListView(body, savedHTML);
            } catch (e) {
                alert('Error: ' + e.message);
            }
        });
    }

    function _restoreListView(body, savedHTML) {
        body.innerHTML = savedHTML;
        // Re-attach add button listener
        var addBtn = body.querySelector('#osUserMgmtAdd');
        if (addBtn) {
            addBtn.addEventListener('click', function () {
                _showCreateUserForm();
            });
        }
        _refreshUserMgmtList();
    }

    // ========== VFS Mirror ==========

    function _mirrorToVFS() {
        if (!window.virtualFS) return;
        try {
            var snapshot = _buildSystemEtcSnapshot();
            if (!snapshot) return;
            _writeSystemEtcSnapshotToVfs(snapshot).catch(function () { });
            _scheduleSystemEtcMirrorPush();
        } catch (e) { /* VFS not ready */ }
    }

    // ========== Initialization ==========

    async function initialize() {
        if (_initialized) return;
        if (_initPromise) return _initPromise;
        _initPromise = _doInit();
        return _initPromise;
    }

    async function _doInit() {
        // Wait for appStorage IDB to be ready
        if (window.appStorage && window.appStorage.ready) {
            await window.appStorage.ready;
        }

        // Load databases
        _loadDb();

        // If a server session is already available, restore mirrored system user data
        // before falling back to local bootstrap.
        if (
            !_restoreFromMirrorAttempted &&
            _isServerSessionReady() &&
            (
                !_isValidDbShape(_users, _shadow, _groups) ||
                _isRestorableBootstrapState(_users, _shadow, _groups)
            )
        ) {
            _restoreFromMirrorAttempted = true;
            await _restoreSystemEtcFromMirror({ allowBootstrapReplace: true }).catch(function () { return false; });
            _loadDb();
        } else {
            _ensureSystemEtcMirror({ skipPull: true }).catch(function () {});
        }

        // Bootstrap if no users exist
        if (!_users || !_users.users || Object.keys(_users.users).length === 0) {
            _bootstrap();
        }

        // Migrate: add lastLogin field to existing users
        if (_users && _users.users) {
            for (var uname in _users.users) {
                if (_users.users.hasOwnProperty(uname) && _users.users[uname].lastLogin === undefined) {
                    _users.users[uname].lastLogin = null;
                }
            }
        }

        // Migrate: ensure guest account exists for existing installations
        if (_users && _users.users && !_users.users['guest']) {
            var now = Date.now();
            _users.users['guest'] = {
                uid: _users.nextUid++,
                displayName: 'Guest',
                primaryGroup: 'guests',
                created: now,
                modified: now,
                autoLogin: false,
                avatar: null,
                homeDir: '/home/guest',
                serverLink: null,
                locked: false,
                lastLogin: null
            };
            _shadow.users['guest'] = {
                passwordHash: null,
                salt: null,
                kdfParams: DEFAULT_KDF,
                lastPasswordChange: now,
                failedAttempts: 0,
                lastFailedAt: null,
                lockedUntil: null
            };
            if (_groups.groups.guests.members.indexOf('guest') === -1) {
                _groups.groups.guests.members.push('guest');
            }
            _saveDb();
            _createHomeDir('guest');
        }

        if (_ensureAllUserRecordDefaults()) {
            _saveDb();
        }

        _initialized = true;

        var startupServerSession = _getServerSessionState();
        if (startupServerSession && startupServerSession.loggedIn && !startupServerSession.offline && _isRestorableBootstrapState(_users, _shadow, _groups)) {
            var adopted = await _adoptBootstrapServerIdentity(startupServerSession, { reason: 'startup-bootstrap-server-link' }).catch(function () { return false; });
            if (adopted) return;
        }

        // Check for existing valid session
        if (_session && _session.username && _users.users[_session.username]) {
            if (!_users.users[_session.username].locked) {
                // Session valid — set user namespace and ensure home dirs
                var store = _getStore();
                if (store.setUser) store.setUser(_session.username);
                _localAuthSecret = _getLocalAuthSecretForUser(_session.username) || null;
                await _prepareUserHomeForLogin(_session.username, {
                    skipPull: false,
                    onlyIfEmpty: false,
                    forcePull: true,
                    backgroundNonConfig: false,
                    backgroundAll: false
                });

                // Show welcome overlay after user-switch reload
                if (_session.showWelcome) {
                    _session.showWelcome = false;
                    _saveSession();
                    var dn = _users.users[_session.username].displayName || _session.username;
                    setTimeout(function () {
                        _showWelcomeOverlay(dn);
                    }, 1600); // After splash screen fades (1500ms + 100ms buffer)
                } else {
                    _saveSession();
                }

                try {
                    window.dispatchEvent(new CustomEvent('localUserLogin', { detail: { username: _session.username } }));
                } catch (e) { /* ignore */ }
                _dispatchIdentityContextChanged('restore-local-session');
                _queueServerIdentityReconcile('restore-local-session');
                return;
            }
        }

        // Check for auto-login candidate (no password, autoLogin flag)
        var autoUser = _findAutoLoginUser();
        if (autoUser) {
            await _doLogin(autoUser);
            return;
        }

        // Single user with no password → auto-login silently
        var unlocked = Object.keys(_users.users).filter(function (u) {
            return !_users.users[u].locked;
        });
        if (unlocked.length === 1) {
            var solo = unlocked[0];
            var sr = _shadow.users[solo];
            if (!sr || !sr.passwordHash) {
                await _doLogin(solo);
                return;
            }
        }

        // Need to show login screen and wait for user to authenticate
        await _showLoginScreen();
    }

    function _findAutoLoginUser() {
        var users = _users.users;
        for (var name in users) {
            if (!users.hasOwnProperty(name)) continue;
            if (users[name].locked) continue;
            if (!users[name].autoLogin) continue;
            // Auto-login only if no password is set
            var sr = _shadow.users[name];
            if (!sr || !sr.passwordHash) return name;
        }
        // Also check session-based auto-login (user has password but session persisted)
        if (_session && _session.username && _users.users[_session.username]) {
            var u = _users.users[_session.username];
            if (u.autoLogin && !u.locked) return _session.username;
        }
        return null;
    }

    // ========== Taskbar User Chip + Start Menu User Strip ==========

    function _getPlayerIdentityContext() {
        try {
            if (window.playerSession && typeof window.playerSession.getIdentityContext === 'function') {
                return window.playerSession.getIdentityContext() || null;
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    function _getUserChipStatus(username) {
        var ctx = _getPlayerIdentityContext();
        if (ctx && ctx.shortStatus) return String(ctx.shortStatus || '').trim();
        var user = username && _users.users ? _users.users[username] : null;
        var label = (user && user.displayName) || username || '';
        return label ? ('Local: ' + label) : '';
    }

    function _updateUserChip(username) {
        var ctx = _getPlayerIdentityContext();
        var effectiveUsername = username || (ctx && ctx.local && ctx.local.username) || '';
        var statusLabel = _getUserChipStatus(effectiveUsername);
        // Legacy taskbar chip (now hidden via CSS)
        var chip = document.getElementById('osUserChip');
        if (chip) {
            if (!effectiveUsername && !statusLabel) {
                chip.style.display = 'none';
            } else {
                var avatarSlot = document.getElementById('osUserChipAvatar');
                var nameSlot = document.getElementById('osUserChipName');
                if (avatarSlot) {
                    avatarSlot.innerHTML = '';
                    if (effectiveUsername) avatarSlot.appendChild(getAvatarHTML(effectiveUsername, 22));
                }
                if (nameSlot) nameSlot.textContent = statusLabel || effectiveUsername;
                chip.style.display = 'flex';
            }
        }

        // Start menu user strip
        var strip = document.getElementById('startMenuUserStrip');
        if (strip) {
            if (!effectiveUsername && !statusLabel) {
                strip.style.display = 'none';
                return;
            }
            var avatarEl = document.getElementById('startMenuUserAvatar');
            var nameEl = document.getElementById('startMenuUserName');
            var loginEl = document.getElementById('startMenuUserLogin');
            if (avatarEl) {
                avatarEl.innerHTML = '';
                if (effectiveUsername) avatarEl.appendChild(getAvatarHTML(effectiveUsername, 28));
            }
            if (nameEl) nameEl.textContent = statusLabel || effectiveUsername;
            if (loginEl) {
                var roomName = ctx && ctx.room ? String(ctx.room.name || ctx.room.id || '').trim() : '';
                var alias = ctx && ctx.local ? String(ctx.local.alias || '').trim() : '';
                loginEl.textContent = [
                    alias ? ('Alias: ' + alias) : '',
                    roomName ? ('Room: ' + roomName) : ''
                ].filter(Boolean).join(' | ') || (effectiveUsername ? ('User: ' + effectiveUsername) : '');
            }
            strip.style.display = 'flex';
        }
    }

    window.addEventListener('localUserLogin', function (e) {
        _updateUserChip(e.detail && e.detail.username);
    });
    window.addEventListener('localUserLogout', function () {
        _clearRoamingReloadGuards();
        _updateUserChip(null);
    });
    window.addEventListener('identityContextChanged', function () {
        _updateUserChip(getCurrentUser());
    });
    window.addEventListener('playerIdentityContextChanged', function () {
        _updateUserChip(getCurrentUser());
        _populateAccountServerAccess();
    });
    window.addEventListener('loginStateChanged', function (event) {
        var detail = event && event.detail ? event.detail : {};
        if (!detail.loggedIn || detail.offline) {
            _clearRoamingReloadGuards();
            _serverLinkPromptKey = '';
            _dispatchIdentityContextChanged('login-state-cleared');
        }
        _populateAccountServerAccess();
    });
    window.addEventListener('loginStateChanged', function (event) {
        var detail = event && event.detail ? event.detail : {};
        if (!detail.loggedIn || detail.offline) return;
        _queueServerIdentityReconcile('login-state-linked', {
            loggedIn: !!detail.loggedIn,
            offline: !!detail.offline,
            username: String(detail.username || '').trim().toLowerCase(),
            displayName: String(detail.displayName || detail.username || '').trim(),
            isGM: !!detail.isGM,
            role: String(detail.role || '').trim().toUpperCase(),
            accountGM: String(detail.accountGM || '').trim(),
            isGameGM: !!detail.isGameGM
        });
    });
    window.addEventListener('loginStateChanged', function (event) {
        var detail = event && event.detail ? event.detail : {};
        if (!detail.loggedIn || detail.offline) return;

        _ensureSystemEtcMirror({ skipPull: false }).then(function () {
            if (_restoreFromMirrorAttempted) return false;
            if (_hasRoamingReloadGuard('systemEtc', detail)) return false;
            if (!_isRestorableBootstrapState(_users, _shadow, _groups)) return false;
            _restoreFromMirrorAttempted = true;
            return _restoreSystemEtcFromMirror({ allowBootstrapReplace: true, skipPull: true });
        }).then(function (restored) {
            if (restored) {
                _attemptRoamingAutoReload('systemEtc', detail);
                return;
            }
            _scheduleSystemEtcMirrorPush();
        }).catch(function () {
            _scheduleSystemEtcMirrorPush();
        });
    });

    window.addEventListener('loginStateChanged', function (event) {
        var detail = event && event.detail ? event.detail : {};
        if (!detail.loggedIn || detail.offline) return;
        if (_reloadPending || _userHomeMirrorReloadPending) return;
        var currentUser = getCurrentUser();
        if (!currentUser) return;
        _prepareUserHomeForLogin(currentUser, {
            skipPull: false,
            onlyIfEmpty: false,
            forcePull: true,
            backgroundNonConfig: false,
            backgroundAll: false
        }).then(function () {
            return _retryPendingUserHomeMirrorPulls('loginStateChanged');
        }).catch(function () {
            // ignore later server-login home restore failures
        });
    });

    window.addEventListener('wsFullySubscribed', function () {
        if (_reloadPending || _userHomeMirrorReloadPending) return;
        _retryPendingUserHomeMirrorPulls('wsFullySubscribed').catch(function () {
            return false;
        });
    });

    setTimeout(function () {
        if (_reloadPending || _userHomeMirrorReloadPending) return;
        _retryPendingUserHomeMirrorPulls('post-init').catch(function () {
            return false;
        });
    }, 1500);

    window.addEventListener('rememberedDeviceStateChanged', function () {
        _populateAccountServerAccess();
    });

    // Click user chip, start menu user strip, or "My Account" → open Account Settings
    document.addEventListener('DOMContentLoaded', function () {
        var chip = document.getElementById('osUserChip');
        if (chip) {
            chip.addEventListener('click', function () {
                openAccountSettings();
            });
        }
        var strip = document.getElementById('startMenuUserStrip');
        if (strip) {
            strip.addEventListener('click', function (event) {
                if (event && event.target && typeof event.target.closest === 'function' && event.target.closest('#startMenuRoomName')) {
                    return;
                }
                var startMenu = document.querySelector('.start-menu-item');
                if (startMenu) startMenu.classList.remove('active');
                if (window.playerSession && typeof window.playerSession.showAliasDialog === 'function') {
                    window.playerSession.showAliasDialog().then(function (newAlias) {
                        if (newAlias) _updateUserChip(getCurrentUser());
                    });
                } else {
                    openAccountSettings();
                }
            });
        }
        var myAcctBtn = document.getElementById('startMenuMyAccountBtn');
        if (myAcctBtn) {
            myAcctBtn.addEventListener('click', function () {
                openAccountSettings();
                // Close start menu
                var startMenu = document.getElementById('startMenu');
                if (startMenu) startMenu.classList.remove('open');
            });
        }

        // Sign Out button with confirmation
        var signOutBtn = document.getElementById('startMenuSignOutBtn');
        if (signOutBtn) {
            signOutBtn.addEventListener('click', function () {
                var startMenu = document.getElementById('startMenu');
                if (startMenu) startMenu.classList.remove('open');

                if (typeof showCustomConfirm === 'function') {
                    showCustomConfirm('Are you sure you want to sign out?\n\nAll open work will be saved automatically.', {
                        title: 'Sign Out',
                        type: 'info',
                        icon: '\uD83D\uDEAA',
                        confirmText: 'Sign Out',
                        cancelText: 'Cancel'
                    }).then(function (confirmed) {
                        if (confirmed) logout();
                    });
                } else {
                    logout();
                }
            });
        }
    });

    // ========== Account Settings Panel ==========

    function _populateAccountSettings() {
        var username = getCurrentUser();
        if (!username) return;
        var user = _users.users[username];
        if (!user) return;

        // Avatar preview
        var preview = document.getElementById('acctAvatarPreview');
        if (preview) {
            preview.innerHTML = '';
            preview.appendChild(getAvatarHTML(username, 96));
        }

        // Display name
        var nameInput = document.getElementById('acctDisplayName');
        if (nameInput) nameInput.value = user.displayName || '';

        // Username (read-only)
        var unameEl = document.getElementById('acctUsername');
        if (unameEl) unameEl.textContent = username;

        // Groups
        var groupsEl = document.getElementById('acctGroups');
        if (groupsEl) {
            var groups = getUserGroups(username);
            groupsEl.textContent = groups.length ? groups.join(', ') : 'none';
        }

        // Show/hide current password row based on whether user has a password
        var shadowRec = _shadow.users[username];
        var hasPassword = shadowRec && shadowRec.passwordHash;
        var currentPwRow = document.getElementById('acctCurrentPwRow');
        if (currentPwRow) currentPwRow.style.display = hasPassword ? '' : 'none';

        // Clear password fields
        var fields = ['acctCurrentPassword', 'acctNewPassword', 'acctConfirmPassword'];
        fields.forEach(function (id) {
            var el = document.getElementById(id);
            if (el) el.value = '';
        });
        var msgEl = document.getElementById('acctPasswordMsg');
        if (msgEl) { msgEl.textContent = ''; msgEl.className = 'acct-password-msg'; }
        _populateAccountServerAccess();
    }

    function _populateAccountServerAccess(preserveMessage) {
        var connectionEl = document.getElementById('acctServerConnection');
        var rememberedEl = document.getElementById('acctRememberedDevice');
        var loginBtn = document.getElementById('acctOpenLoginBtn');
        var forgetBtn = document.getElementById('acctForgetDeviceBtn');
        var msgEl = document.getElementById('acctServerMsg');
        var serverPasswordSection = document.getElementById('acctServerPasswordSection');
        var serverPasswordBtn = document.getElementById('acctChangeServerPasswordBtn');
        var serverPasswordMsgEl = document.getElementById('acctServerPasswordMsg');
        var identitySummaryEl = document.getElementById('acctIdentitySummary');
        var loginMgr = window.loginManager || null;
        var session = (loginMgr && typeof loginMgr.getSessionState === 'function') ? loginMgr.getSessionState() : null;
        var identityContext = _getPlayerIdentityContext();
        var remembered = (loginMgr && typeof loginMgr.getRememberedDeviceState === 'function') ? loginMgr.getRememberedDeviceState() : null;
        var canChangeServerPassword = !!(session && session.loggedIn && !session.offline && loginMgr && typeof loginMgr.changePassword === 'function');

        if (identitySummaryEl) {
            var localAlias = identityContext && identityContext.local ? String(identityContext.local.alias || identityContext.local.displayName || '').trim() : '';
            var localUser = identityContext && identityContext.local ? String(identityContext.local.username || '').trim() : '';
            var tsimUser = identityContext && identityContext.tsim ? String(identityContext.tsim.username || '').trim() : '';
            var charName = '';
            try {
                if (window.playerSession && typeof window.playerSession.getCharacterName === 'function') {
                    charName = String(window.playerSession.getCharacterName() || '').trim();
                }
            } catch (e) { charName = ''; }
            identitySummaryEl.textContent = [
                tsimUser ? ('TSim login: ' + tsimUser) : 'TSim login: not connected',
                localUser ? ('VellumOS user: ' + localUser) : 'VellumOS user: local/offline',
                localAlias ? ('Alias: ' + localAlias) : '',
                charName ? ('Character: ' + charName) : ''
            ].filter(Boolean).join(' | ');
        }

        if (connectionEl) {
            if (!session) {
                connectionEl.textContent = 'Login manager unavailable';
            } else if (session.offline) {
                connectionEl.textContent = 'Offline mode';
            } else if (session.loggedIn) {
                var sessionUser = session.username || session.displayName || 'unknown';
                var roleSuffix = session.role ? ' (' + session.role + ')' : '';
                var displaySuffix = session.displayName && session.displayName !== session.username ? (' / ' + session.displayName) : '';
                connectionEl.textContent = 'Connected as ' + sessionUser + displaySuffix + roleSuffix;
            } else {
                connectionEl.textContent = 'Not connected';
            }
        }

        if (rememberedEl) {
            if (remembered && remembered.serverUsername) {
                var rememberedText = 'Remembered for ' + remembered.serverUsername;
                if (remembered.lastAutoLoginAt) {
                    try {
                        rememberedText += ' - last used ' + new Date(remembered.lastAutoLoginAt).toLocaleString();
                    } catch (e) { }
                }
                rememberedEl.textContent = rememberedText;
            } else {
                rememberedEl.textContent = 'Not remembered';
            }
        }

        if (loginBtn) {
            loginBtn.style.display = (session && !session.loggedIn) ? '' : 'none';
        }

        if (forgetBtn) {
            forgetBtn.disabled = !(remembered && remembered.serverUsername);
        }

        if (serverPasswordSection) {
            serverPasswordSection.style.display = (session && session.loggedIn && !session.offline) ? '' : 'none';
        }

        if (serverPasswordBtn) {
            serverPasswordBtn.disabled = !canChangeServerPassword;
        }

        if (msgEl && !preserveMessage) {
            msgEl.textContent = '';
            msgEl.className = 'acct-password-msg';
        }

        if (serverPasswordMsgEl && !preserveMessage) {
            serverPasswordMsgEl.textContent = canChangeServerPassword ? '' : 'Log in to change server password.';
            serverPasswordMsgEl.className = canChangeServerPassword ? 'acct-password-msg' : 'acct-password-msg acct-msg-error';
        }

        if (!preserveMessage) {
            ['acctServerCurrentPassword', 'acctServerNewPassword', 'acctServerConfirmPassword'].forEach(function (id) {
                var el = document.getElementById(id);
                if (el) el.value = '';
            });
            _updateStrengthMeter('', 'server');
        }
    }

    function _evaluatePasswordStrength(pw) {
        if (!pw) return 0;
        var score = 0;
        if (pw.length >= 6) score++;
        if (pw.length >= 10) score++;
        if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++;
        if (/\d/.test(pw)) score++;
        if (/[^A-Za-z0-9]/.test(pw)) score++;
        return score; // 0-5
    }

    function _validateServerPasswordCandidate(pw) {
        if (String(pw || '').length < 8) return 'Server password must be at least 8 characters.';
        if (!/[a-z]/.test(pw)) return 'Server password must contain a lowercase letter.';
        if (!/[A-Z]/.test(pw)) return 'Server password must contain an uppercase letter.';
        if (!/[0-9]/.test(pw)) return 'Server password must contain a number.';
        return '';
    }

    function _updateStrengthMeter(pw, scope) {
        var isServer = scope === 'server';
        var container = document.getElementById(isServer ? 'acctServerPwStrength' : 'acctPwStrength');
        var bar = document.getElementById(isServer ? 'acctServerPwStrengthBar' : 'acctPwStrengthBar');
        var label = document.getElementById(isServer ? 'acctServerPwStrengthLabel' : 'acctPwStrengthLabel');
        if (!container || !bar || !label) return;

        if (!pw) { container.style.display = 'none'; return; }
        container.style.display = 'flex';

        var score = _evaluatePasswordStrength(pw);
        var pct, color, text;
        if (score <= 1) { pct = 20; color = '#f44336'; text = 'Weak'; }
        else if (score === 2) { pct = 40; color = '#ff9800'; text = 'Fair'; }
        else if (score === 3) { pct = 60; color = '#ffc107'; text = 'Good'; }
        else { pct = 100; color = '#4CAF50'; text = 'Strong'; }

        bar.style.width = pct + '%';
        bar.style.background = color;
        label.textContent = text;
        label.style.color = color;
    }

    function _addPasswordToggle(input) {
        if (!input || input.dataset.hasToggle) return;
        input.dataset.hasToggle = '1';
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pw-toggle-btn';
        btn.textContent = 'Show';
        btn.setAttribute('tabindex', '-1');
        btn.addEventListener('click', function (e) {
            e.preventDefault();
            if (input.type === 'password') {
                input.type = 'text';
                btn.textContent = 'Hide';
            } else {
                input.type = 'password';
                btn.textContent = 'Show';
            }
        });
        input.parentNode.style.position = 'relative';
        input.parentNode.appendChild(btn);
    }

    function _setupCapsLockWarning(input) {
        if (!input || input.dataset.hasCapsWarn) return;
        input.dataset.hasCapsWarn = '1';
        var warning = document.createElement('div');
        warning.className = 'capslock-warning';
        warning.textContent = 'Caps Lock is on';
        warning.style.display = 'none';
        input.parentNode.appendChild(warning);
        function check(e) {
            warning.style.display = e.getModifierState && e.getModifierState('CapsLock') ? '' : 'none';
        }
        input.addEventListener('keydown', check);
        input.addEventListener('keyup', check);
    }

    function _initAccountSettingsEvents() {
        var accountPanel = document.getElementById('accountSettingsPanel');
        if (accountPanel && accountPanel.dataset.accountEventsBound === 'true') return;
        if (accountPanel) accountPanel.dataset.accountEventsBound = 'true';

        // Avatar upload
        var uploadBtn = document.getElementById('acctUploadAvatarBtn');
        var fileInput = document.getElementById('acctAvatarFileInput');
        var removeBtn = document.getElementById('acctRemoveAvatarBtn');

        if (uploadBtn && fileInput) {
            uploadBtn.addEventListener('click', function () { fileInput.click(); });
            fileInput.addEventListener('change', function () {
                if (!fileInput.files || !fileInput.files[0]) return;
                var reader = new FileReader();
                reader.onload = function (e) {
                    var username = getCurrentUser();
                    if (!username) return;
                    setAvatar(username, e.target.result).then(function () {
                        _populateAccountSettings();
                        _updateUserChip(username);
                    });
                };
                reader.readAsDataURL(fileInput.files[0]);
                fileInput.value = '';
            });
        }

        if (removeBtn) {
            removeBtn.addEventListener('click', function () {
                var username = getCurrentUser();
                if (!username) return;
                removeAvatar(username);
                _populateAccountSettings();
                _updateUserChip(username);
            });
        }

        // Save display name
        var saveNameBtn = document.getElementById('acctSaveNameBtn');
        if (saveNameBtn) {
            saveNameBtn.addEventListener('click', function () {
                var username = getCurrentUser();
                if (!username) return;
                var nameInput = document.getElementById('acctDisplayName');
                var newName = nameInput ? nameInput.value.trim() : '';
                if (!newName) return;
                modifyUser(username, { displayName: newName });
                _updateUserChip(username);
            });
        }

        // Show/hide toggles and capslock warnings on password fields
        ['acctCurrentPassword', 'acctNewPassword', 'acctConfirmPassword', 'acctServerCurrentPassword', 'acctServerNewPassword', 'acctServerConfirmPassword'].forEach(function (id) {
            var el = document.getElementById(id);
            if (el) {
                _addPasswordToggle(el);
                _setupCapsLockWarning(el);
            }
        });

        // Password strength meter
        var newPwInput = document.getElementById('acctNewPassword');
        if (newPwInput) {
            newPwInput.addEventListener('input', function () {
                _updateStrengthMeter(this.value);
            });
        }
        var serverNewPwInput = document.getElementById('acctServerNewPassword');
        if (serverNewPwInput) {
            serverNewPwInput.addEventListener('input', function () {
                _updateStrengthMeter(this.value, 'server');
            });
        }

        // Change password
        var changePwBtn = document.getElementById('acctChangePasswordBtn');
        if (changePwBtn) {
            changePwBtn.addEventListener('click', async function () {
                var username = getCurrentUser();
                if (!username) return;
                var msgEl = document.getElementById('acctPasswordMsg');
                var shadowRec = _shadow.users[username];
                var hasPassword = shadowRec && shadowRec.passwordHash;

                var currentPw = (document.getElementById('acctCurrentPassword') || {}).value || '';
                var newPw = (document.getElementById('acctNewPassword') || {}).value || '';
                var confirmPw = (document.getElementById('acctConfirmPassword') || {}).value || '';

                if (!newPw) {
                    if (msgEl) { msgEl.textContent = 'Please enter a new password.'; msgEl.className = 'acct-password-msg acct-msg-error'; }
                    return;
                }
                if (newPw !== confirmPw) {
                    if (msgEl) { msgEl.textContent = 'Passwords do not match.'; msgEl.className = 'acct-password-msg acct-msg-error'; }
                    return;
                }

                // Verify current password if one is set
                if (hasPassword) {
                    var result = await authenticate(username, currentPw);
                    if (!result.success) {
                        if (msgEl) { msgEl.textContent = result.error || 'Current password is incorrect.'; msgEl.className = 'acct-password-msg acct-msg-error'; }
                        return;
                    }
                }

                await setPassword(username, newPw);
                if (msgEl) { msgEl.textContent = 'Password changed successfully.'; msgEl.className = 'acct-password-msg acct-msg-success'; }

                // Clear fields
                ['acctCurrentPassword', 'acctNewPassword', 'acctConfirmPassword'].forEach(function (id) {
                    var el = document.getElementById(id);
                    if (el) el.value = '';
                });
                _updateStrengthMeter('');

                // Show current password row now that one is set
                var currentPwRow = document.getElementById('acctCurrentPwRow');
                if (currentPwRow) currentPwRow.style.display = '';
            });
        }

        var changeServerPwBtn = document.getElementById('acctChangeServerPasswordBtn');
        if (changeServerPwBtn) {
            changeServerPwBtn.addEventListener('click', async function () {
                var msgEl = document.getElementById('acctServerPasswordMsg');
                var loginMgr = window.loginManager || null;
                if (!(loginMgr && typeof loginMgr.changePassword === 'function')) {
                    if (msgEl) { msgEl.textContent = 'Server password controls are unavailable.'; msgEl.className = 'acct-password-msg acct-msg-error'; }
                    return;
                }
                var session = (typeof loginMgr.getSessionState === 'function') ? loginMgr.getSessionState() : null;
                if (!session || !session.loggedIn || session.offline) {
                    if (msgEl) { msgEl.textContent = 'Log in to change server password.'; msgEl.className = 'acct-password-msg acct-msg-error'; }
                    _populateAccountServerAccess(true);
                    return;
                }

                var currentPw = (document.getElementById('acctServerCurrentPassword') || {}).value || '';
                var newPw = (document.getElementById('acctServerNewPassword') || {}).value || '';
                var confirmPw = (document.getElementById('acctServerConfirmPassword') || {}).value || '';

                if (!currentPw || !newPw || !confirmPw) {
                    if (msgEl) { msgEl.textContent = 'Fill in all server password fields.'; msgEl.className = 'acct-password-msg acct-msg-error'; }
                    return;
                }
                if (newPw !== confirmPw) {
                    if (msgEl) { msgEl.textContent = 'Server passwords do not match.'; msgEl.className = 'acct-password-msg acct-msg-error'; }
                    return;
                }
                if (newPw === currentPw) {
                    if (msgEl) { msgEl.textContent = 'New password must be different.'; msgEl.className = 'acct-password-msg acct-msg-error'; }
                    return;
                }
                var passwordError = _validateServerPasswordCandidate(newPw);
                if (passwordError) {
                    if (msgEl) { msgEl.textContent = passwordError; msgEl.className = 'acct-password-msg acct-msg-error'; }
                    return;
                }

                changeServerPwBtn.disabled = true;
                if (msgEl) { msgEl.textContent = 'Changing server password...'; msgEl.className = 'acct-password-msg'; }
                var result = await loginMgr.changePassword(currentPw, newPw);
                changeServerPwBtn.disabled = false;
                if (result && result.success) {
                    ['acctServerCurrentPassword', 'acctServerNewPassword', 'acctServerConfirmPassword'].forEach(function (id) {
                        var el = document.getElementById(id);
                        if (el) el.value = '';
                    });
                    _updateStrengthMeter('', 'server');
                    if (msgEl) { msgEl.textContent = result.message || 'Server password changed.'; msgEl.className = 'acct-password-msg acct-msg-success'; }
                    _populateAccountServerAccess(true);
                } else if (msgEl) {
                    msgEl.textContent = (result && result.error) ? result.error : 'Server password change failed.';
                    msgEl.className = 'acct-password-msg acct-msg-error';
                }
            });
        }

        var openLoginBtn = document.getElementById('acctOpenLoginBtn');
        if (openLoginBtn) {
            openLoginBtn.addEventListener('click', function () {
                if (typeof window.showLoginModal === 'function') {
                    window.showLoginModal().then(function () {
                        _populateAccountServerAccess();
                    });
                }
            });
        }

        var forgetDeviceBtn = document.getElementById('acctForgetDeviceBtn');
        if (forgetDeviceBtn) {
            forgetDeviceBtn.addEventListener('click', async function () {
                var msgEl = document.getElementById('acctServerMsg');
                if (!(window.loginManager && typeof window.loginManager.forgetRememberedDevice === 'function')) {
                    if (msgEl) {
                        msgEl.textContent = 'Remembered device controls are unavailable.';
                        msgEl.className = 'acct-password-msg acct-msg-error';
                    }
                    return;
                }

                if (typeof showCustomConfirm === 'function') {
                    var confirmed = await showCustomConfirm('Forget remembered server login for this device?', {
                        title: 'Forget Device',
                        type: 'warning',
                        icon: '\uD83D\uDEAA',
                        confirmText: 'Forget',
                        cancelText: 'Cancel'
                    });
                    if (!confirmed) return;
                }

                forgetDeviceBtn.disabled = true;
                var result = await window.loginManager.forgetRememberedDevice({ logoutCurrentSession: true });
                forgetDeviceBtn.disabled = false;

                _populateAccountServerAccess(true);
                if (msgEl) {
                    if (result && result.success) {
                        msgEl.textContent = result.message || 'Remembered device cleared.';
                        msgEl.className = 'acct-password-msg acct-msg-success';
                    } else {
                        msgEl.textContent = (result && result.error) ? result.error : 'Failed to forget this device.';
                        msgEl.className = 'acct-password-msg acct-msg-error';
                    }
                }
            });
        }

        // Close button
        var closeBtn = document.getElementById('closeAccountSettings');
        if (closeBtn) {
            closeBtn.addEventListener('click', function () {
                var panel = document.getElementById('accountSettingsPanel');
                if (panel && typeof closePanel === 'function') { closePanel(panel); }
                else if (panel) { panel.style.display = 'none'; }
            });
        }
    }

    function openAccountSettings() {
        var panel = document.getElementById('accountSettingsPanel');
        if (!panel) return;
        if (typeof showPanelDisplay === 'function') showPanelDisplay(panel);
        if (typeof bringToFront === 'function') bringToFront(panel);
        _populateAccountSettings();
    }

    document.addEventListener('DOMContentLoaded', function () {
        _initAccountSettingsEvents();
        _initUserMgmtEvents();
    });

    // ========== Public API ==========

    window.userManager = {
        initialize: initialize,
        // User CRUD
        createUser: createUser,
        deleteUser: deleteUser,
        modifyUser: modifyUser,
        setPassword: setPassword,
        listUsers: listUsers,
        getUser: getUser,
        // Group operations
        addUserToGroup: addUserToGroup,
        removeUserFromGroup: removeUserFromGroup,
        isUserInGroup: isUserInGroup,
        getUserGroups: getUserGroups,
        // Authentication
        authenticate: authenticate,
        login: login,
        logout: logout,
        getCurrentUser: getCurrentUser,
        getRecentLocalAuthSecret: getRecentLocalAuthSecret,
        getStorageAuthSubjects: getStorageAuthSubjects,
        isAdmin: isAdmin,
        isLocalAdmin: isAdmin,
        isEffectiveAdmin: isEffectiveAdmin,
        isGuest: isGuest,
        isInitialized: function () { return _initialized; },
        getEffectiveIdentity: getEffectiveIdentity,
        resolveHomeRemoteStoragePath: _resolveHomeRemoteStoragePath,
        resolveHomeVfsPathFromRemote: _resolveHomeVfsPathFromRemote,
        deleteHomeMirrorEntry: _deleteRemoteHomeEntryByFullPath,
        // Avatar
        setAvatar: setAvatar,
        removeAvatar: removeAvatar,
        getAvatarHTML: getAvatarHTML,
        // Alias (display name for non-RPG contexts)
        getAlias: function () {
            var username = getCurrentUser();
            if (!username) return '';
            var user = _users.users[username];
            return (user && user.displayName) || username;
        },
        setAlias: function (name) {
            var username = getCurrentUser();
            if (!username || !name) return;
            modifyUser(username, { displayName: name.trim() });
            _updateUserChip(username);
        },
        // UI
        showManageUsersDialog: showManageUsersDialog,
        showLoginScreen: function () { return _showLoginScreen(); },
        openAccountSettings: openAccountSettings
    };

    // Auto-initialize on DOMContentLoaded
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { initialize(); });
    } else {
        initialize();
    }
})();


