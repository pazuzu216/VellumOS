/**
 * Backup Manager — automatic and manual backup system.
 * Compresses data with Brotli, stores on server or downloads to filesystem.
 */
(function() {
    'use strict';

    var SETTINGS_KEY = 'coc_backup_settings';
    var BACKUP_BASE_DIR = 'appdata/coc/backups';

    var DEFAULT_SETTINGS = {
        destination: 'server',
        scope: 'all',
        intervalMinutes: 10,
        maxBackups: 10,
        limitBy: 'count',
        maxSizeMB: 50,
        dailyRetention: true,
        dailyRetentionLimit: 30,
        dailyRetentionLimitBy: 'size',
        dailyRetentionMaxSizeMB: 1024
    };

    var _settings = null;
    var _lastDataHash = null;
    var _timerHandle = null;
    var _backupInProgress = false;
    var _initialized = false;
    var _hadNoCharacterConfigAtBoot = hasNoCharacterConfiguration();
    var _startedWithoutSelectedSystem = !hasSelectedSystemAtBoot();
    var _pendingRecoveryFromStartupSelection = false;
    var _startupRestorePromptShown = false;
    var _startupRestorePromptInProgress = false;
    var _startupRestoreCheckHandle = null;
    var PROFILE_SNAPSHOT_VERSION = 2;
    var RECENT_DICE_ACTIVITY_BACKUP_PAUSE_MS = 5 * 60 * 1000;

    function hasSelectedSystemAtBoot() {
        try {
            var selected = appStorage.getItem('coc_selected_system');
            return !!(selected && String(selected).trim());
        } catch (e) {
            return false;
        }
    }

    function hasRecentDiceActivity() {
        try {
            var lastTs = parseInt(window.lastDiceActivityTs || '0', 10) || 0;
            if (lastTs > 0 && (Date.now() - lastTs) < RECENT_DICE_ACTIVITY_BACKUP_PAUSE_MS) {
                return true;
            }
        } catch (e) { /* ignore */ }
        return false;
    }

    function hasNoCharacterConfiguration() {
        // Only count actual sheet/character data as configuration.
        // Ignore UI/login/runtime keys that may be created automatically.
        try {
            var charsRaw = appStorage.getItem('coc_characters_list');
            if (charsRaw) {
                var parsedChars = JSON.parse(charsRaw);
                if (Array.isArray(parsedChars) && parsedChars.length > 0) {
                    return false;
                }
                if (parsedChars && typeof parsedChars === 'object' && !Array.isArray(parsedChars) && Object.keys(parsedChars).length > 0) {
                    return false;
                }
            }
        } catch (e) {
            // Invalid JSON still indicates something was stored.
            if (appStorage.getItem('coc_characters_list')) {
                return false;
            }
        }

        try {
            var legacyRaw = appStorage.getItem('coc_character_sheet');
            if (legacyRaw) {
                var trimmedLegacy = String(legacyRaw).trim();
                if (trimmedLegacy && trimmedLegacy !== '{}' && trimmedLegacy !== 'null') {
                    return false;
                }
            }
        } catch (e2) { /* ignore */ }

        try {
            var currentId = appStorage.getItem('coc_current_character_id');
            if (currentId && String(currentId).trim()) {
                return false;
            }
        } catch (e3) { /* ignore */ }

        return true;
    }

    function isSystemSelectionVisible() {
        var screen = document.getElementById('systemSelectionScreen');
        if (!screen) return false;
        var style = window.getComputedStyle(screen);
        return style && style.display !== 'none' && style.visibility !== 'hidden';
    }

    function isLoggedInForStartupRestore() {
        try {
            if (window.loginManager && typeof window.loginManager.isLoggedIn === 'function') {
                return !!window.loginManager.isLoggedIn();
            }
        } catch (e) { /* ignore */ }

        try {
            if (typeof window.isUserLoggedIn === 'function') {
                return !!window.isUserLoggedIn();
            }
        } catch (e2) { /* ignore */ }

        try {
            var sessionRaw = appStorage.getItem('coc_login_session');
            if (!sessionRaw) return false;
            var parsed = JSON.parse(sessionRaw);
            return !!(parsed && parsed.loggedIn);
        } catch (e3) {
            return false;
        }
    }

    function withTemporaryLoadPreference(loadPreference, actionFn) {
        var previous = null;
        var hadPrevious = false;
        try {
            previous = appStorage.getItem('coc_load_preference');
            hadPrevious = previous !== null;
            if (loadPreference === null || loadPreference === undefined) {
                appStorage.removeItem('coc_load_preference');
            } else {
                appStorage.setItem('coc_load_preference', String(loadPreference));
            }
        } catch (e) { /* ignore */ }

        var resultPromise;
        try {
            resultPromise = actionFn();
        } catch (err) {
            resultPromise = Promise.reject(err);
        }

        return Promise.resolve(resultPromise).finally(function() {
            try {
                if (hadPrevious) {
                    appStorage.setItem('coc_load_preference', previous);
                } else {
                    appStorage.removeItem('coc_load_preference');
                }
            } catch (e2) { /* ignore */ }
        });
    }

    function readFileAsText(file) {
        return new Promise(function(resolve, reject) {
            var reader = new FileReader();
            reader.onload = function(evt) { resolve(String(evt.target.result || '')); };
            reader.onerror = function() { reject(new Error('Failed to read file')); };
            reader.readAsText(file);
        });
    }

    function readFileAsArrayBuffer(file) {
        return new Promise(function(resolve, reject) {
            var reader = new FileReader();
            reader.onload = function(evt) { resolve(evt.target.result); };
            reader.onerror = function() { reject(new Error('Failed to read file')); };
            reader.readAsArrayBuffer(file);
        });
    }

    async function readBackupFileAsJsonText(file) {
        var fileName = String(file && file.name ? file.name : '').toLowerCase();
        if (fileName.endsWith('.br')) {
            if (!window.brotliTar || typeof window.brotliTar.decompress !== 'function') {
                throw new Error('Brotli support not available');
            }
            var buffer = await readFileAsArrayBuffer(file);
            var compressed = new Uint8Array(buffer);
            var decompressed = await window.brotliTar.decompress(compressed);
            return new TextDecoder().decode(decompressed);
        }
        return await readFileAsText(file);
    }

    function chooseLocalImportFile() {
        return new Promise(function(resolve) {
            var input = document.createElement('input');
            input.type = 'file';
            input.accept = '.json,.br,.json.br,application/json';
            input.style.display = 'none';
            document.body.appendChild(input);

            input.addEventListener('change', function() {
                var file = input.files && input.files.length ? input.files[0] : null;
                if (input.parentNode) input.parentNode.removeChild(input);
                resolve(file);
            }, { once: true });

            input.click();
        });
    }

    function getCurrentProfileSnapshotUser() {
        try {
            if (window.userManager && typeof window.userManager.getEffectiveIdentity === 'function') {
                var identity = window.userManager.getEffectiveIdentity();
                var current = String((identity && identity.localUsername) || '').trim();
                if (current) return current;
            }
            if (window.userManager && typeof window.userManager.getCurrentUser === 'function') {
                current = String(window.userManager.getCurrentUser() || '').trim();
                if (current) return current;
            }
        } catch (e) { /* ignore */ }
        return '';
    }

    function sanitizeProfileSnapshotUser(user) {
        return String(user || '').trim().toLowerCase().replace(/[\\\/]+/g, '').replace(/[^a-z0-9._-]/gi, '_').trim();
    }

    function getPerUserSettingsRoot(user) {
        var safeUser = sanitizeProfileSnapshotUser(user);
        return safeUser ? ('system/settings/users/' + safeUser) : '';
    }

    function getPerUserRoomsRoot(user) {
        var safeUser = sanitizeProfileSnapshotUser(user);
        return safeUser ? ('system/rooms/users/' + safeUser) : '';
    }

    function getPerUserHomeRoots(user) {
        var safeUser = sanitizeProfileSnapshotUser(user);
        if (!safeUser) return [];
        return [
            'home/' + safeUser + '/.config',
            'home/' + safeUser + '/Desktop',
            'home/' + safeUser + '/Documents'
        ];
    }

    function getProfileSnapshotRoots() {
        var user = getCurrentProfileSnapshotUser();
        if (!user) throw new Error('No active user available for profile snapshot.');
        return [getPerUserSettingsRoot(user), getPerUserRoomsRoot(user)].concat(getPerUserHomeRoots(user));
    }

    function isPathWithinRoot(path, root) {
        var normalizedPath = String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        var normalizedRoot = String(root || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!normalizedPath || !normalizedRoot) return false;
        return normalizedPath === normalizedRoot || normalizedPath.indexOf(normalizedRoot + '/') === 0;
    }

    function isAllowedProfileSnapshotPath(path, user) {
        var roots = [getPerUserSettingsRoot(user), getPerUserRoomsRoot(user)].concat(getPerUserHomeRoots(user));
        for (var i = 0; i < roots.length; i++) {
            if (isPathWithinRoot(path, roots[i])) return true;
        }
        return false;
    }

    function getServerBackupDir() {
        var user = sanitizeProfileSnapshotUser(getCurrentProfileSnapshotUser());
        if (!user) throw new Error('No active local user available for server backup.');
        return BACKUP_BASE_DIR + '/users/' + user;
    }

    function getProtectedBackupDir() {
        var user = sanitizeProfileSnapshotUser(getCurrentProfileSnapshotUser());
        if (!user) throw new Error('No active local user available for server backup.');
        return 'system/backups/users/' + user;
    }

    function buildProfileSnapshotFilename() {
        var now = new Date();
        var yy = String(now.getFullYear()).slice(-2);
        var mm = String(now.getMonth() + 1).padStart(2, '0');
        var dd = String(now.getDate()).padStart(2, '0');
        var hh = String(now.getHours()).padStart(2, '0');
        var mi = String(now.getMinutes()).padStart(2, '0');
        var user = getCurrentProfileSnapshotUser() || 'user';
        user = user.replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 24) || 'user';
        return 'vellumos-profile-' + yy + mm + dd + '_' + hh + mi + '_' + user + '.json.br';
    }

    function encodeSnapshotBinary(data) {
        var bytes;
        if (data instanceof Uint8Array) {
            bytes = data;
        } else if (data instanceof ArrayBuffer) {
            bytes = new Uint8Array(data);
        } else {
            bytes = new TextEncoder().encode(String(data || ''));
        }
        return window.brotliTar && typeof window.brotliTar.uint8ArrayToBase64 === 'function'
            ? window.brotliTar.uint8ArrayToBase64(bytes)
            : btoa(String.fromCharCode.apply(null, Array.prototype.slice.call(bytes)));
    }

    function decodeSnapshotBinary(base64) {
        if (window.brotliTar && typeof window.brotliTar.base64ToUint8Array === 'function') {
            return window.brotliTar.base64ToUint8Array(base64);
        }
        var binary = atob(String(base64 || ''));
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    }

    function remapSnapshotPathForUser(path, snapshotUser, currentUser) {
        var normalized = String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        var sourceUser = sanitizeProfileSnapshotUser(snapshotUser);
        var targetUser = sanitizeProfileSnapshotUser(currentUser);
        if (!normalized || !sourceUser || !targetUser || sourceUser === targetUser) return normalized;
        var sourceSettingsPrefix = getPerUserSettingsRoot(sourceUser);
        if (normalized === sourceSettingsPrefix) return getPerUserSettingsRoot(targetUser);
        if (normalized.indexOf(sourceSettingsPrefix + '/') === 0) {
            return getPerUserSettingsRoot(targetUser) + normalized.slice(sourceSettingsPrefix.length);
        }
        var sourceRoomsPrefix = getPerUserRoomsRoot(sourceUser);
        if (normalized === sourceRoomsPrefix) return getPerUserRoomsRoot(targetUser);
        if (normalized.indexOf(sourceRoomsPrefix + '/') === 0) {
            return getPerUserRoomsRoot(targetUser) + normalized.slice(sourceRoomsPrefix.length);
        }
        var sourcePrefix = 'home/' + sourceUser;
        if (normalized === sourcePrefix) return 'home/' + targetUser;
        if (normalized.indexOf(sourcePrefix + '/') === 0) {
            return 'home/' + targetUser + normalized.slice(sourcePrefix.length);
        }
        return normalized;
    }

    function normalizeSnapshotContentToJsonText(result) {
        if (!result || !result.loaded) return Promise.resolve('');
        var filename = String(result.filename || '').toLowerCase();
        var content = result.content;

        if (typeof content === 'string') {
            if (filename.endsWith('.br')) {
                try {
                    JSON.parse(content);
                    return Promise.resolve(content);
                } catch (e) {
                    // fall through
                }
            }
            return Promise.resolve(content);
        }

        if (content instanceof ArrayBuffer) {
            var bytes = new Uint8Array(content);
            if (filename.endsWith('.br')) {
                return window.brotliTar.decompress(bytes).then(function (decompressed) {
                    return new TextDecoder().decode(decompressed);
                });
            }
            return Promise.resolve(new TextDecoder().decode(bytes));
        }

        if (content instanceof Uint8Array) {
            if (filename.endsWith('.br')) {
                return window.brotliTar.decompress(content).then(function (decompressed) {
                    return new TextDecoder().decode(decompressed);
                });
            }
            return Promise.resolve(new TextDecoder().decode(content));
        }

        return Promise.resolve(String(content || ''));
    }

    async function collectProfileSnapshotEntriesForRoot(rootPath) {
        var normalizedRoot = String(rootPath || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!normalizedRoot) return [];
        var rootMeta = await window.virtualFS.getMetadata(normalizedRoot).catch(function () { return null; });
        var descendants = await window.virtualFS.getAllMetadataForPrefix(normalizedRoot + '/').catch(function () { return []; });
        var allEntries = [];
        if (rootMeta) allEntries.push(rootMeta);
        Array.prototype.push.apply(allEntries, descendants || []);
        allEntries.sort(function (a, b) {
            if (!!a.isDir !== !!b.isDir) return a.isDir ? -1 : 1;
            return String(a.path || '').localeCompare(String(b.path || ''));
        });

        var snapshotEntries = [];
        for (var i = 0; i < allEntries.length; i++) {
            var meta = allEntries[i];
            if (!meta || !meta.path) continue;
            var entry = {
                path: meta.path,
                isDir: !!meta.isDir,
                mimeType: meta.mimeType || '',
                owner: meta.owner || '',
                group: meta.group || '',
                mode: meta.mode,
                created: meta.created || 0,
                modified: meta.modified || 0
            };
            if (!meta.isDir) {
                var readResult = await window.virtualFS.read(meta.path);
                if (typeof readResult.data === 'string') {
                    entry.dataKind = 'text';
                    entry.content = readResult.data;
                } else {
                    entry.dataKind = 'base64';
                    entry.content = encodeSnapshotBinary(readResult.data || new Uint8Array(0));
                }
            }
            snapshotEntries.push(entry);
        }
        return snapshotEntries;
    }

    async function buildProfileSnapshotData() {
        var roots = getProfileSnapshotRoots();
        var allEntries = [];
        for (var i = 0; i < roots.length; i++) {
            var rootEntries = await collectProfileSnapshotEntriesForRoot(roots[i]);
            Array.prototype.push.apply(allEntries, rootEntries);
        }
        return {
            _exportType: 'vellumos_profile_snapshot',
            _snapshotVersion: PROFILE_SNAPSHOT_VERSION,
            _exportTimestamp: Date.now(),
            user: getCurrentProfileSnapshotUser(),
            roots: roots,
            entries: allEntries
        };
    }

    async function exportProfileSnapshot() {
        if (!window.brotliTar || typeof window.brotliTar.compress !== 'function') {
            throw new Error('Brotli support not available');
        }
        var snapshot = await buildProfileSnapshotData();
        var jsonText = JSON.stringify(snapshot);
        var compressed = await window.brotliTar.compress(new TextEncoder().encode(jsonText));
        var filename = buildProfileSnapshotFilename();

        if (typeof window.showStorageDialog === 'function') {
            var result = await window.showStorageDialog({
                mode: 'save',
                title: 'Export Profile Snapshot',
                defaultFilename: filename,
                content: compressed,
                rawBinary: true,
                noCompress: true,
                mimeType: 'application/octet-stream',
                allowDownload: true,
                allowHome: true,
                allowServer: true,
                recentApp: 'backup'
            });
            return !!(result && result.saved);
        }

        backupToFilesystem(filename, compressed);
        return true;
    }

    async function openProfileSnapshotSource() {
        if (typeof window.showStorageDialog === 'function') {
            return window.showStorageDialog({
                mode: 'open',
                title: 'Import Profile Snapshot',
                accept: '.json,.br,.json.br,application/json',
                allowFile: true,
                allowHome: true,
                allowServer: true,
                recentApp: 'backup'
            });
        }
        var file = await chooseLocalImportFile();
        if (!file) return null;
        return {
            loaded: true,
            filename: file.name,
            content: await readBackupFileAsJsonText(file)
        };
    }

    async function clearProfileSnapshotRoots(roots) {
        for (var i = 0; i < roots.length; i++) {
            var root = String(roots[i] || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
            if (!root) continue;
            var descendants = await window.virtualFS.getAllMetadataForPrefix(root + '/').catch(function () { return []; });
            descendants.sort(function (a, b) {
                return String(b.path || '').length - String(a.path || '').length;
            });
            for (var j = 0; j < descendants.length; j++) {
                if (!descendants[j] || !descendants[j].path) continue;
                await window.virtualFS.deletePermanently(descendants[j].path).catch(function () { return false; });
            }
        }
    }

    async function ensureSnapshotDirectories(entries) {
        var dirs = (entries || []).filter(function (entry) {
            return entry && entry.isDir && entry.path;
        }).sort(function (a, b) {
            return String(a.path || '').length - String(b.path || '').length;
        });

        for (var i = 0; i < dirs.length; i++) {
            var dir = dirs[i];
            await window.virtualFS.mkdir(dir.path, 'profile-snapshot').catch(function () { return false; });
            await window.virtualFS.updateMetadata(dir.path, {
                owner: dir.owner || 'user',
                group: dir.group || 'users',
                mode: dir.mode !== undefined ? dir.mode : 0o755,
                created: dir.created || Date.now()
            }).catch(function () { return false; });
        }
    }

    async function restoreProfileSnapshotEntries(entries) {
        var files = (entries || []).filter(function (entry) {
            return entry && !entry.isDir && entry.path;
        }).sort(function (a, b) {
            return String(a.path || '').localeCompare(String(b.path || ''));
        });

        for (var i = 0; i < files.length; i++) {
            var entry = files[i];
            var data = entry.dataKind === 'base64'
                ? decodeSnapshotBinary(entry.content || '').buffer
                : String(entry.content || '');
            await window.virtualFS.write(
                entry.path,
                data,
                'profile-snapshot',
                entry.mimeType || 'application/octet-stream'
            );
            await window.virtualFS.updateMetadata(entry.path, {
                owner: entry.owner || 'user',
                group: entry.group || 'users',
                mode: entry.mode !== undefined ? entry.mode : 0o644,
                created: entry.created || Date.now()
            }).catch(function () { return false; });
        }
    }

    async function importProfileSnapshot() {
        var sourceResult = await openProfileSnapshotSource();
        if (!sourceResult || !sourceResult.loaded) return false;

        var jsonText = await normalizeSnapshotContentToJsonText(sourceResult);
        if (!jsonText) throw new Error('Snapshot file is empty.');

        var snapshot = JSON.parse(jsonText);
        if (!snapshot || snapshot._exportType !== 'vellumos_profile_snapshot' || !Array.isArray(snapshot.entries)) {
            throw new Error('Invalid profile snapshot format.');
        }

        var currentUser = getCurrentProfileSnapshotUser();
        if (!currentUser) {
            throw new Error('No active local user available for profile import.');
        }
        var snapshotUser = sanitizeProfileSnapshotUser(snapshot.user || '');
        var remappedRoots = (Array.isArray(snapshot.roots) ? snapshot.roots : getProfileSnapshotRoots()).map(function (rootPath) {
            return remapSnapshotPathForUser(rootPath, snapshotUser, currentUser);
        }).filter(function (rootPath) {
            return isAllowedProfileSnapshotPath(rootPath, currentUser);
        });
        var remappedEntries = snapshot.entries.map(function (entry) {
            var next = Object.assign({}, entry);
            next.path = remapSnapshotPathForUser(entry.path, snapshotUser, currentUser);
            return next;
        }).filter(function (entry) {
            return entry && entry.path && isAllowedProfileSnapshotPath(entry.path, currentUser);
        });
        if (!confirm(
            'Import profile snapshot for "' + String(snapshot.user || 'unknown') + '"?\n\n' +
            'This replaces the managed roaming roots on this browser.\n' +
            'Current local contents under .config, Desktop, Documents, and per-user settings/rooms will be overwritten.'
        )) {
            return false;
        }

        await clearProfileSnapshotRoots(remappedRoots);
        await ensureSnapshotDirectories(remappedEntries);
        await restoreProfileSnapshotEntries(remappedEntries);

        if (window.mirrorSync && typeof window.mirrorSync.processQueue === 'function') {
            window.mirrorSync.processQueue().catch(function () { return false; });
        }
        if (typeof window.BackupManager !== 'undefined' && typeof window.BackupManager.loadMirrorStatus === 'function') {
            window.BackupManager.loadMirrorStatus().catch(function () { return false; });
        }
        showStatus('Profile snapshot imported' + (currentUser ? ' for ' + currentUser : ''), false);
        return true;
    }

    // ========================
    // SETTINGS
    // ========================

    function loadSettings() {
        try {
            var stored = appStorage.getItem(SETTINGS_KEY);
            if (stored) {
                var parsed = JSON.parse(stored);
                _settings = {};
                for (var k in DEFAULT_SETTINGS) {
                    _settings[k] = parsed[k] !== undefined ? parsed[k] : DEFAULT_SETTINGS[k];
                }
            } else {
                _settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
            }
        } catch (e) {
            _settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
        }
    }

    function saveSettings() {
        try {
            appStorage.setItem(SETTINGS_KEY, JSON.stringify(_settings));
        } catch (e) { /* ignore */ }
    }

    function getSettingsFromUI() {
        return {
            destination: document.getElementById('backupDestination').value,
            scope: document.getElementById('backupScope').value,
            intervalMinutes: parseInt(document.getElementById('backupInterval').value, 10) || 0,
            maxBackups: parseInt(document.getElementById('backupMaxCount').value, 10) || 10,
            limitBy: document.getElementById('backupLimitBy').value,
            maxSizeMB: parseInt(document.getElementById('backupMaxSizeMB').value, 10) || 50,
            dailyRetention: document.getElementById('backupDailyRetention').checked,
            dailyRetentionLimit: parseInt(document.getElementById('backupDailyLimit').value, 10) || 30,
            dailyRetentionLimitBy: document.getElementById('backupDailyLimitBy').value,
            dailyRetentionMaxSizeMB: parseInt(document.getElementById('backupDailyMaxSizeMB').value, 10) || 100
        };
    }

    function applySettingsToUI(s) {
        document.getElementById('backupDestination').value = s.destination;
        document.getElementById('backupScope').value = s.scope;
        document.getElementById('backupInterval').value = String(s.intervalMinutes);
        document.getElementById('backupMaxCount').value = s.maxBackups;
        document.getElementById('backupLimitBy').value = s.limitBy;
        document.getElementById('backupMaxSizeMB').value = s.maxSizeMB;
        document.getElementById('backupDailyRetention').checked = s.dailyRetention;
        document.getElementById('backupDailyLimit').value = s.dailyRetentionLimit;
        document.getElementById('backupDailyLimitBy').value = s.dailyRetentionLimitBy || 'count';
        document.getElementById('backupDailyMaxSizeMB').value = s.dailyRetentionMaxSizeMB || 100;
        updateUIVisibility();
    }

    function updateUIVisibility() {
        var dest = document.getElementById('backupDestination').value;
        var hasServer = dest === 'server' || dest === 'both';
        var limitsSection = document.getElementById('backupLimitsSection');
        var dailySection = document.getElementById('backupDailySection');
        if (limitsSection) limitsSection.style.display = hasServer ? '' : 'none';
        if (dailySection) dailySection.style.display = hasServer ? '' : 'none';

        var limitBy = document.getElementById('backupLimitBy').value;
        var countDiv = document.getElementById('backupCountLimit');
        var sizeDiv = document.getElementById('backupSizeLimit');
        if (countDiv) countDiv.style.display = limitBy === 'count' ? '' : 'none';
        if (sizeDiv) sizeDiv.style.display = limitBy === 'size' ? '' : 'none';

        var dailyCheck = document.getElementById('backupDailyRetention');
        var dailyOpts = document.getElementById('dailyRetentionOptions');
        if (dailyOpts) dailyOpts.style.display = dailyCheck && dailyCheck.checked ? '' : 'none';

        var dailyLimitBy = document.getElementById('backupDailyLimitBy');
        var dailyCountDiv = document.getElementById('backupDailyCountLimit');
        var dailySizeDiv = document.getElementById('backupDailySizeLimit');
        if (dailyLimitBy) {
            var dlb = dailyLimitBy.value;
            if (dailyCountDiv) dailyCountDiv.style.display = dlb === 'count' ? '' : 'none';
            if (dailySizeDiv) dailySizeDiv.style.display = dlb === 'size' ? '' : 'none';
        }
    }

    // ========================
    // HASH / CHANGE DETECTION
    // ========================

    function hashData(str) {
        // djb2 hash
        var hash = 5381;
        for (var i = 0; i < str.length; i++) {
            hash = ((hash << 5) + hash) + str.charCodeAt(i);
            hash = hash & hash; // 32-bit
        }
        return hash;
    }

    // ========================
    // DATA GATHERING
    // ========================

    function getCurrentCharacter() {
        var chars = window.getAllCharacters ? window.getAllCharacters() : [];
        var currentId = window.getCurrentCharacterID ? window.getCurrentCharacterID() : null;
        if (!currentId || !chars.length) return null;
        for (var i = 0; i < chars.length; i++) {
            if (chars[i].id === currentId) return chars[i];
        }
        return chars[0];
    }

    function gatherBackupData(scope) {
        if (scope === 'all' && typeof window.buildFullBackupData === 'function') {
            var character = getCurrentCharacter();
            if (!character) {
                // Fallback: build a minimal character from getAllFields
                var fields = window.getAllFields ? window.getAllFields() : {};
                character = {
                    id: window.getCurrentCharacterID ? window.getCurrentCharacterID() : 'unknown',
                    name: fields.name || 'Unknown',
                    data: fields
                };
            } else {
                // Update character data with current fields
                if (typeof window.getAllFields === 'function') {
                    character = JSON.parse(JSON.stringify(character));
                    character.data = window.getAllFields();
                }
            }
            return window.buildFullBackupData(character);
        } else {
            // Sheet only
            var data = window.getAllFields ? window.getAllFields() : {};
            data._exportType = 'character_sheet';
            data._exportTimestamp = Date.now();
            return data;
        }
    }

    // ========================
    // FILENAME
    // ========================

    function buildFilename() {
        var now = new Date();
        var yy = String(now.getFullYear()).slice(-2);
        var mm = String(now.getMonth() + 1).padStart(2, '0');
        var dd = String(now.getDate()).padStart(2, '0');
        var hh = String(now.getHours()).padStart(2, '0');
        var mi = String(now.getMinutes()).padStart(2, '0');

        var charName = 'unknown';
        try {
            var nameField = document.getElementById('name');
            if (nameField && nameField.value && nameField.value.trim()) {
                charName = nameField.value.trim();
            }
        } catch (e) { /* ignore */ }

        // Sanitize: replace spaces and special chars
        charName = charName.replace(/[^a-zA-Z0-9_\-]/g, '_').substring(0, 30);
        if (!charName) charName = 'unknown';

        return yy + mm + dd + '_' + hh + mi + '_' + charName + '.json.br';
    }

    // ========================
    // BACKUP EXECUTION
    // ========================

    async function performBackup(force) {
        if (_backupInProgress) return;
        if (!force) {
            try {
                if (window.isDiceRollInProgress || window.rollInProgress) {
                    return;
                }
                if (hasRecentDiceActivity()) {
                    return;
                }
            } catch (eRollGuard) {
                // Ignore roll guard failures.
            }
        }
        _backupInProgress = true;
        showStatus('Backing up...', false);

        try {
            var data = gatherBackupData(_settings.scope);
            var jsonStr = JSON.stringify(data);

            if (!force) {
                var newHash = hashData(jsonStr);
                if (newHash === _lastDataHash) {
                    _backupInProgress = false;
                    return;
                }
                _lastDataHash = newHash;
            } else {
                _lastDataHash = hashData(jsonStr);
            }

            // Compress with Brotli
            var encoder = new TextEncoder();
            var uint8 = encoder.encode(jsonStr);
            var compressed = await window.brotliTar.compress(uint8);
            var filename = buildFilename();

            if (_settings.destination === 'server' || _settings.destination === 'both') {
                await backupToServer(filename, compressed);
            }
            if (_settings.destination === 'filesystem' || _settings.destination === 'both') {
                backupToFilesystem(filename, compressed);
            }

            showStatus('Backup saved: ' + filename, false);
        } catch (e) {
            showStatus('Backup failed: ' + e.message, true);
        } finally {
            _backupInProgress = false;
        }
    }

    async function backupToServer(filename, compressedData) {
        if (window.storageE2EE &&
            typeof window.storageE2EE.isProtectedPath === 'function' &&
            window.storageE2EE.isProtectedPath(getProtectedBackupDir()) &&
            typeof window.storageE2EE.write === 'function') {
            var protectedWriteOptions = { promptIfMissing: false };
            await window.storageE2EE.mkdir(getProtectedBackupDir(), 'backup-manager', protectedWriteOptions).catch(function () { return true; });
            await window.storageE2EE.write(
                getProtectedBackupDir() + '/' + filename,
                compressedData,
                'backup-manager',
                'application/octet-stream',
                protectedWriteOptions
            );
            await enforceBackupLimits();
            return;
        }
        var backupDir = getServerBackupDir();
        // Ensure directory exists
        try {
            await window.serverFiles.mkdir(BACKUP_BASE_DIR);
        } catch (e) {
            // Directory may already exist
        }
        try {
            await window.serverFiles.mkdir(BACKUP_BASE_DIR + '/users');
        } catch (eUsers) {
            // Directory may already exist
        }
        try {
            await window.serverFiles.mkdir(backupDir);
        } catch (e) {
            // Directory may already exist
        }

        var base64 = window.brotliTar.uint8ArrayToBase64(compressedData);
        await window.serverFiles.uploadFile(filename, base64, backupDir);

        // Enforce limits after backup
        await enforceBackupLimits();
    }

    function backupToFilesystem(filename, compressedData) {
        var blob = new Blob([compressedData], { type: 'application/octet-stream' });
        if (typeof window.saveFileLocally === 'function') {
            window.saveFileLocally(filename, blob);
        } else {
            var url = URL.createObjectURL(blob);
            var a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }
    }

    // ========================
    // SERVER BACKUP MANAGEMENT
    // ========================

    async function listServerBackups() {
        if (window.storageE2EE &&
            typeof window.storageE2EE.isProtectedPath === 'function' &&
            window.storageE2EE.isProtectedPath(getProtectedBackupDir()) &&
            typeof window.storageE2EE.list === 'function') {
            try {
                var protectedEntries = await window.storageE2EE.list(getProtectedBackupDir());
                return (protectedEntries || [])
                    .filter(function (e) { return e && e.name && e.name.endsWith('.json.br'); })
                    .sort(function (a, b) { return String(b.name || '').localeCompare(String(a.name || '')); });
            } catch (eProtectedList) {
                return [];
            }
        }
        try {
            var entries = await window.serverFiles.listDir(getServerBackupDir());
            if (!Array.isArray(entries)) return [];
            // Filter to .json.br files and sort newest first
            return entries
                .filter(function(e) { return e.name && e.name.endsWith('.json.br'); })
                .sort(function(a, b) { return b.name.localeCompare(a.name); });
        } catch (e) {
            return [];
        }
    }

    async function deleteServerBackupFile(filename) {
        if (window.storageE2EE &&
            typeof window.storageE2EE.isProtectedPath === 'function' &&
            window.storageE2EE.isProtectedPath(getProtectedBackupDir()) &&
            typeof window.storageE2EE.deletePermanently === 'function') {
            await window.storageE2EE.deletePermanently(getProtectedBackupDir() + '/' + filename, { promptIfMissing: false });
            return true;
        }
        await window.serverFiles.deleteFile(getServerBackupDir() + '/' + filename);
        return true;
    }

    function parseDateFromFilename(name) {
        // Format: YYMMDD_HHMM_name.json.br
        var match = name.match(/^(\d{2})(\d{2})(\d{2})_(\d{2})(\d{2})_/);
        if (!match) return null;
        var yy = parseInt(match[1], 10);
        var mm = parseInt(match[2], 10) - 1;
        var dd = parseInt(match[3], 10);
        var hh = parseInt(match[4], 10);
        var mi = parseInt(match[5], 10);
        var year = yy < 70 ? 2000 + yy : 1900 + yy;
        return new Date(year, mm, dd, hh, mi);
    }

    function getDateKey(name) {
        // Returns YYMMDD from filename for daily grouping
        var match = name.match(/^(\d{6})_/);
        return match ? match[1] : null;
    }

    function formatBackupDateLabel(filename) {
        var dt = parseDateFromFilename(filename);
        if (!dt) return 'Unknown date';
        return dt.toLocaleDateString() + ' ' + dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }

    function showStartupRecoveryDialog(options) {
        options = options || {};
        var actions = Array.isArray(options.actions) && options.actions.length ? options.actions : [
            { id: 'skip', label: 'Skip', kind: 'secondary' }
        ];
        var cancelAction = options.cancelAction || 'skip';

        return new Promise(function(resolve) {
            var overlay = document.createElement('div');
            overlay.className = 'custom-dialog-overlay';

            var dialog = document.createElement('div');
            dialog.className = 'custom-dialog';
            dialog.innerHTML = ''
                + '<div class="custom-dialog-header ' + escapeHtml(options.type || 'info') + '">'
                + '<span class="dialog-icon">' + escapeHtml(options.icon || 'R') + '</span>'
                + '<h3>' + escapeHtml(options.title || 'Backup Recovery') + '</h3>'
                + '</div>'
                + '<div class="custom-dialog-body">'
                + '<p class="custom-dialog-message">' + escapeHtml(options.message || '').replace(/\n/g, '<br>') + '</p>'
                + '</div>'
                + '<div class="custom-dialog-footer"></div>';

            overlay.appendChild(dialog);
            document.body.appendChild(overlay);

            var footer = dialog.querySelector('.custom-dialog-footer');
            var defaultButton = null;
            var isClosed = false;

            function closeWith(actionId) {
                if (isClosed) return;
                isClosed = true;
                document.removeEventListener('keydown', handleKeydown);
                if (overlay.parentNode) {
                    overlay.parentNode.removeChild(overlay);
                }
                resolve(actionId);
            }

            function buttonClass(kind) {
                if (kind === 'danger') return 'custom-dialog-btn custom-dialog-btn-danger';
                if (kind === 'primary') return 'custom-dialog-btn custom-dialog-btn-primary';
                return 'custom-dialog-btn custom-dialog-btn-secondary';
            }

            actions.forEach(function(action) {
                var btn = document.createElement('button');
                btn.className = buttonClass(action.kind);
                btn.textContent = action.label || action.id;
                btn.addEventListener('click', function() {
                    closeWith(action.id);
                });
                footer.appendChild(btn);
                if (!defaultButton || action.kind === 'primary') {
                    defaultButton = btn;
                }
            });

            function handleKeydown(e) {
                if (isClosed) return;
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    closeWith(cancelAction);
                } else if (e.key === 'Enter' && defaultButton) {
                    e.preventDefault();
                    e.stopPropagation();
                    defaultButton.click();
                }
            }

            document.addEventListener('keydown', handleKeydown);
            overlay.addEventListener('click', function(e) {
                if (e.target === overlay) {
                    closeWith(cancelAction);
                }
            });

            setTimeout(function() {
                if (defaultButton) defaultButton.focus();
            }, 50);
        });
    }

    async function processLoadedJsonText(jsonText, filename, forceFullRestore) {
        if (typeof window.processServerLoadedData !== 'function') return false;
        if (!jsonText) return false;

        if (forceFullRestore) {
            await withTemporaryLoadPreference('all', function() {
                return window.processServerLoadedData(jsonText, filename || 'import.json');
            });
            return true;
        }

        await window.processServerLoadedData(jsonText, filename || 'import.json');
        return true;
    }

    async function openManualLoadFlow(options) {
        options = options || {};
        var forceFullRestore = !!options.forceFullRestore;
        var forceSourceChoice = options.forceSourceChoice !== false;

        try {
            if (typeof window.showLoadSourceDialog !== 'function') {
                var fallbackFile = await chooseLocalImportFile();
                if (!fallbackFile) return false;
                var fallbackText = await readBackupFileAsJsonText(fallbackFile);
                return await processLoadedJsonText(fallbackText, fallbackFile.name, forceFullRestore);
            }

            var sourceChoice = await window.showLoadSourceDialog({ forcePrompt: forceSourceChoice });
            if (!sourceChoice || !sourceChoice.source) return false;

            if (sourceChoice.source === 'server') {
                if (typeof window.showServerOpenDialog !== 'function') return false;
                var serverResult = await window.showServerOpenDialog({ recentApp: 'character' });
                if (serverResult && serverResult.loaded && serverResult.content && typeof window.processServerLoadedData === 'function') {
                    return await processLoadedJsonText(serverResult.content, serverResult.filename, forceFullRestore);
                }
                return false;
            }

            if (sourceChoice.source === 'vfs') {
                if (typeof window.showVfsOpenDialog !== 'function') return false;
                var vfsResult = await window.showVfsOpenDialog({ recentApp: 'character' });
                if (vfsResult && vfsResult.loaded && vfsResult.content) {
                    return await processLoadedJsonText(String(vfsResult.content), vfsResult.filename, forceFullRestore);
                }
                return false;
            }

            var localFile = await chooseLocalImportFile();
            if (!localFile) return false;
            var jsonText = await readBackupFileAsJsonText(localFile);
            return await processLoadedJsonText(jsonText, localFile.name, forceFullRestore);
        } catch (e) {
            return false;
        }
    }

    function scheduleStartupRestoreCheck(delayMs) {
        if (_startupRestorePromptShown || _startupRestorePromptInProgress) return;
        if (!_pendingRecoveryFromStartupSelection) return;
        if (!isSystemSelectionVisible()) return;
        if (!_hadNoCharacterConfigAtBoot) return;

        if (_startupRestoreCheckHandle) {
            clearTimeout(_startupRestoreCheckHandle);
        }

        _startupRestoreCheckHandle = setTimeout(function() {
            _startupRestoreCheckHandle = null;
            offerStartupRestoreIfNeeded();
        }, typeof delayMs === 'number' ? delayMs : 700);
    }

    async function offerStartupRestoreIfNeeded() {
        if (_startupRestorePromptShown || _startupRestorePromptInProgress) return false;
        if (!_pendingRecoveryFromStartupSelection) return false;
        if (!isSystemSelectionVisible()) return false;
        if (!_hadNoCharacterConfigAtBoot) return false;
        if (!isLoggedInForStartupRestore()) return false;
        if (!window.serverFiles || typeof window.serverFiles.listDir !== 'function') return false;

        _startupRestorePromptInProgress = true;

        try {
            var backups = await listServerBackups();
            var intro = 'No previous CoC configuration was found on this browser.';

            if (backups.length > 0) {
                var latest = backups[0];
                var action = await showStartupRecoveryDialog({
                    title: 'Recover Backup Or Settings',
                    type: 'info',
                    icon: 'R',
                    message: intro + '\n\nServer backups are available.\n\nLatest backup:\n'
                        + latest.name + '\n'
                        + formatBackupDateLabel(latest.name)
                        + '\n\nYou can restore the latest backup, or load full settings from file/server.',
                    actions: [
                        { id: 'restore-latest', label: 'Restore Latest', kind: 'primary' },
                        { id: 'load-settings', label: 'Load Settings (File/Server)', kind: 'secondary' },
                        { id: 'skip', label: 'Skip', kind: 'secondary' }
                    ],
                    cancelAction: 'skip'
                });

                if (action === 'restore-latest') {
                    await restoreBackup(latest.name, { skipConfirm: true });
                } else if (action === 'load-settings') {
                    await openManualLoadFlow({ forceFullRestore: true, forceSourceChoice: true });
                }
            } else {
                var noBackupAction = await showStartupRecoveryDialog({
                    title: 'No Server Backup Found',
                    type: 'warning',
                    icon: '!',
                    message: intro + '\n\nNo server backup was found.\n\nYou can load full settings from file or server instead.',
                    actions: [
                        { id: 'load-settings', label: 'Load Settings (File/Server)', kind: 'primary' },
                        { id: 'skip', label: 'Skip', kind: 'secondary' }
                    ],
                    cancelAction: 'skip'
                });

                if (noBackupAction === 'load-settings') {
                    await openManualLoadFlow({ forceFullRestore: true, forceSourceChoice: true });
                }
            }
        } catch (e) {
            // Ignore startup recovery errors to avoid blocking initialization.
        } finally {
            _pendingRecoveryFromStartupSelection = false;
            _startupRestorePromptShown = true;
            _startupRestorePromptInProgress = false;
        }

        return true;
    }

    async function enforceBackupLimits() {
        var backups = await listServerBackups();
        if (!backups.length) return;

        // Sort oldest first for deletion
        var sorted = backups.slice().sort(function(a, b) { return a.name.localeCompare(b.name); });

        if (_settings.dailyRetention) {
            // Separate daily retention backups
            var dailyMap = {}; // dateKey -> newest backup
            var regular = [];

            for (var i = 0; i < sorted.length; i++) {
                var dk = getDateKey(sorted[i].name);
                if (!dk) { regular.push(sorted[i]); continue; }

                if (!dailyMap[dk]) {
                    dailyMap[dk] = sorted[i];
                } else {
                    // Keep the newest backup for each day as the daily, rest are regular
                    // Since sorted is oldest-first, later entries are newer
                    regular.push(dailyMap[dk]);
                    dailyMap[dk] = sorted[i];
                }
            }

            // Enforce daily retention limit
            var dailyKeys = Object.keys(dailyMap).sort();
            if (_settings.dailyRetentionLimitBy === 'size') {
                // Size-based: delete oldest days until total size is under limit
                var maxDailyBytes = (_settings.dailyRetentionMaxSizeMB || 100) * 1024 * 1024;
                var dailyTotalSize = 0;
                for (var dk2 in dailyMap) dailyTotalSize += (dailyMap[dk2].size || 0);
                while (dailyTotalSize > maxDailyBytes && dailyKeys.length > 0) {
                    var oldestDay = dailyKeys.shift();
                    dailyTotalSize -= (dailyMap[oldestDay].size || 0);
                    try {
                        await deleteServerBackupFile(dailyMap[oldestDay].name);
                    } catch (e) { /* ignore */ }
                    delete dailyMap[oldestDay];
                }
            } else {
                // Count-based: oldest days deleted first
                while (dailyKeys.length > _settings.dailyRetentionLimit) {
                    var oldestDay = dailyKeys.shift();
                    try {
                        await deleteServerBackupFile(dailyMap[oldestDay].name);
                    } catch (e) { /* ignore */ }
                    delete dailyMap[oldestDay];
                }
            }

            // Now enforce regular backup limits
            await enforceRegularLimits(regular);
        } else {
            await enforceRegularLimits(sorted);
        }
    }

    async function enforceRegularLimits(backups) {
        if (_settings.limitBy === 'count') {
            // Delete oldest when count exceeds max
            while (backups.length > _settings.maxBackups) {
                var oldest = backups.shift();
                try {
                    await deleteServerBackupFile(oldest.name);
                } catch (e) { /* ignore */ }
            }
        } else if (_settings.limitBy === 'size') {
            // Delete oldest when total size exceeds max
            var maxBytes = _settings.maxSizeMB * 1024 * 1024;
            var totalSize = 0;
            for (var i = 0; i < backups.length; i++) {
                totalSize += (backups[i].size || 0);
            }
            while (totalSize > maxBytes && backups.length > 0) {
                var oldest = backups.shift();
                totalSize -= (oldest.size || 0);
                try {
                    await deleteServerBackupFile(oldest.name);
                } catch (e) { /* ignore */ }
            }
        }
    }

    // ========================
    // TIMER
    // ========================

    function startTimer() {
        stopTimer();
        if (_settings.intervalMinutes <= 0) return;
        _timerHandle = setInterval(function() {
            checkAndBackup();
        }, _settings.intervalMinutes * 60000);
    }

    function stopTimer() {
        if (_timerHandle) {
            clearInterval(_timerHandle);
            _timerHandle = null;
        }
    }

    function restartTimer() {
        stopTimer();
        startTimer();
    }

    async function checkAndBackup() {
        if (_backupInProgress) return;
        if (hasRecentDiceActivity()) return;
        try {
            var data = gatherBackupData(_settings.scope);
            var jsonStr = JSON.stringify(data);
            var newHash = hashData(jsonStr);
            if (newHash !== _lastDataHash) {
                await performBackup(false);
            }
        } catch (e) { /* ignore timer errors */ }
    }

    // ========================
    // BACKUP BROWSER
    // ========================

    async function loadBackupList() {
        var listDiv = document.getElementById('backupList');
        if (!listDiv) return;

        listDiv.innerHTML = '<p class="backup-list-empty">Loading...</p>';

        try {
            var backups = await listServerBackups();
            if (!backups.length) {
                listDiv.innerHTML = '<p class="backup-list-empty">No backups found</p>';
                return;
            }

            var html = '';
            for (var i = 0; i < backups.length; i++) {
                var b = backups[i];
                var sizeKB = b.size ? (b.size / 1024).toFixed(1) : '?';
                var dateStr = '';
                var dt = parseDateFromFilename(b.name);
                if (dt) {
                    dateStr = dt.toLocaleDateString() + ' ' + dt.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
                }
                html += '<div class="backup-list-row" data-filename="' + escapeHtml(b.name) + '">';
                html += '<span class="backup-list-name" title="' + escapeHtml(b.name) + '">' + escapeHtml(b.name) + '</span>';
                html += '<span class="backup-list-size">' + sizeKB + ' KB</span>';
                html += '<button class="backup-list-btn restore" data-action="restore">Restore</button>';
                html += '<button class="backup-list-btn delete" data-action="delete">Del</button>';
                html += '</div>';
            }
            listDiv.innerHTML = html;

            // Event delegation for buttons
            listDiv.onclick = function(e) {
                var btn = e.target.closest('[data-action]');
                if (!btn) return;
                var row = btn.closest('.backup-list-row');
                if (!row) return;
                var filename = row.getAttribute('data-filename');
                if (btn.getAttribute('data-action') === 'restore') {
                    restoreBackup(filename);
                } else if (btn.getAttribute('data-action') === 'delete') {
                    deleteBackupFromList(filename);
                }
            };
        } catch (e) {
            listDiv.innerHTML = '<p class="backup-list-empty">Error loading backups: ' + escapeHtml(e.message) + '</p>';
        }
    }

    async function restoreBackup(filename, options) {
        options = options || {};
        if (!options.skipConfirm) {
            if (!confirm('Restore backup "' + filename + '"?\n\nThis will replace your current data.')) {
                return false;
            }
        }

        showStatus('Restoring...', false);
        try {
            var compressedBytes;
            if (window.storageE2EE &&
                typeof window.storageE2EE.isProtectedPath === 'function' &&
                window.storageE2EE.isProtectedPath(getProtectedBackupDir()) &&
                typeof window.storageE2EE.read === 'function') {
                var protectedResult = await window.storageE2EE.read(getProtectedBackupDir() + '/' + filename);
                compressedBytes = protectedResult && protectedResult.data instanceof ArrayBuffer
                    ? new Uint8Array(protectedResult.data)
                    : (protectedResult && protectedResult.data instanceof Uint8Array ? protectedResult.data : new Uint8Array(0));
            } else {
                var result = await window.serverFiles.downloadFile(getServerBackupDir() + '/' + filename);
                compressedBytes = window.brotliTar.base64ToUint8Array(result.content);
            }
            var decompressed = await window.brotliTar.decompress(compressedBytes);
            var decoder = new TextDecoder();
            var jsonStr = decoder.decode(decompressed);
            var data = JSON.parse(jsonStr);

            if (data._exportType === 'full_backup' && typeof window.processServerLoadedData === 'function') {
                await window.processServerLoadedData(jsonStr, filename);
            } else if (typeof window.setAllFields === 'function') {
                window.setAllFields(data);
            }

            showStatus('Restored: ' + filename, false);
            // Update hash to avoid immediate re-backup of restored data
            _lastDataHash = hashData(jsonStr);
            return true;
        } catch (e) {
            showStatus('Restore failed: ' + e.message, true);
            return false;
        }
    }

    async function deleteBackupFromList(filename) {
        if (!confirm('Delete backup "' + filename + '"?')) return;

        try {
            if (window.storageE2EE &&
                typeof window.storageE2EE.isProtectedPath === 'function' &&
                window.storageE2EE.isProtectedPath(getProtectedBackupDir()) &&
                typeof window.storageE2EE.deletePermanently === 'function') {
                await window.storageE2EE.deletePermanently(getProtectedBackupDir() + '/' + filename, { promptIfMissing: false });
            } else {
                await window.serverFiles.deleteFile(getServerBackupDir() + '/' + filename);
            }
            await loadBackupList();
            showStatus('Deleted: ' + filename, false);
        } catch (e) {
            showStatus('Delete failed: ' + e.message, true);
        }
    }

    // ========================
    // UI HELPERS
    // ========================

    function escapeHtml(str) {
        var div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    function showStatus(msg, isError) {
        var el = document.querySelector('.backup-status');
        if (!el) {
            // Create status element if it doesn't exist
            var content = document.querySelector('.backup-settings-content');
            if (!content) return;
            el = document.createElement('div');
            el.className = 'backup-status';
            content.appendChild(el);
        }
        el.textContent = msg;
        el.className = 'backup-status visible' + (isError ? ' error' : '');
        clearTimeout(el._hideTimer);
        el._hideTimer = setTimeout(function() {
            el.className = 'backup-status';
        }, 5000);
    }

    function formatUiStoragePath(path) {
        return String(path || '')
            .replace(/^home:\//i, 'main:/')
            .replace(/^server:\//i, 'remote:/');
    }

    function formatTimestamp(ts) {
        var n = Number(ts) || 0;
        if (!n) return 'Never';
        try {
            return new Date(n).toLocaleString();
        } catch (e) {
            return 'Never';
        }
    }

    function formatBytes(bytes) {
        var value = Math.max(0, Number(bytes) || 0);
        if (!value) return '0 B';
        var units = ['B', 'KB', 'MB', 'GB', 'TB'];
        var index = 0;
        while (value >= 1024 && index < units.length - 1) {
            value /= 1024;
            index += 1;
        }
        return (value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)) + ' ' + units[index];
    }

    async function promptMirrorMegabytes(message, defaultBytes, placeholder) {
        var defaultMb = Math.max(0.1, Math.round(((Number(defaultBytes) || 0) / (1024 * 1024)) * 10) / 10);
        var input = null;
        if (typeof window.showCustomPrompt === 'function') {
            input = await window.showCustomPrompt(message, {
                defaultValue: String(defaultMb),
                placeholder: placeholder || 'MB'
            });
        } else {
            input = window.prompt(message, String(defaultMb));
        }
        if (input === null || typeof input === 'undefined') return null;
        var numeric = Number(String(input).replace(',', '.').trim());
        if (!isFinite(numeric) || numeric <= 0) {
            throw new Error('Enter a positive number of MB');
        }
        return Math.round(numeric * 1024 * 1024);
    }

    function formatTransferRate(bytesPerSecond) {
        var value = Math.max(0, Math.round(Number(bytesPerSecond) || 0));
        if (!value) return 'Unlimited';
        var units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
        var numeric = value;
        var index = 0;
        while (numeric >= 1024 && index < units.length - 1) {
            numeric /= 1024;
            index += 1;
        }
        return (numeric >= 10 || index === 0 ? Math.round(numeric) : numeric.toFixed(1)) + ' ' + units[index];
    }

    function parseTransferRateInput(input) {
        var raw = String(input || '').trim();
        if (!raw) throw new Error('Enter a transfer limit or 0 for unlimited');
        var normalized = raw.toLowerCase().replace(/\s+/g, '');
        if (normalized === '0' || normalized === 'unlimited' || normalized === 'off' || normalized === 'none') {
            return 0;
        }
        normalized = normalized.replace(/\/s$/, '').replace(/ps$/, '');
        var match = normalized.match(/^([0-9]+(?:[.,][0-9]+)?)(b|kb|mb|gb|k|m|g)?$/i);
        if (!match) {
            throw new Error('Use bytes/sec or append KB, MB, or GB');
        }
        var value = Number(String(match[1]).replace(',', '.'));
        if (!isFinite(value) || value < 0) {
            throw new Error('Enter a valid transfer limit');
        }
        var unit = String(match[2] || 'b').toLowerCase();
        var multiplier = 1;
        if (unit === 'k' || unit === 'kb') multiplier = 1024;
        else if (unit === 'm' || unit === 'mb') multiplier = 1024 * 1024;
        else if (unit === 'g' || unit === 'gb') multiplier = 1024 * 1024 * 1024;
        return Math.max(0, Math.round(value * multiplier));
    }

    async function promptTransferRate(message, defaultBytesPerSecond, placeholder) {
        var defaultLabel = Number(defaultBytesPerSecond || 0) > 0 ? formatTransferRate(defaultBytesPerSecond) : '0';
        var input = null;
        if (typeof window.showCustomPrompt === 'function') {
            input = await window.showCustomPrompt(message, {
                defaultValue: defaultLabel,
                placeholder: placeholder || 'e.g. 512 KB/s, 2 MB/s, or 0'
            });
        } else {
            input = window.prompt(message, defaultLabel);
        }
        if (input === null || typeof input === 'undefined') return null;
        return parseTransferRateInput(input);
    }

    function getMirrorManager() {
        return window.mirrorMountManager || null;
    }

    function getTransferTransport() {
        return window.TSimWebSocket || null;
    }

    async function listMirrorStatuses() {
        var manager = getMirrorManager();
        if (manager && typeof manager.listRootStatuses === 'function') {
            return await manager.listRootStatuses();
        }
        if (window.dirMirror && typeof window.dirMirror.listMirrorDiagnostics === 'function') {
            return await window.dirMirror.listMirrorDiagnostics();
        }
        return [];
    }

    function renderMirrorSummary(summary) {
        var summaryEl = document.getElementById('backupMirrorSummary');
        if (!summaryEl) return;
        summaryEl.innerHTML = '' +
            '<div class="backup-mirror-stat">' +
                '<span class="backup-mirror-stat-value">' + (summary.mirrors || 0) + '</span>' +
                '<span class="backup-mirror-stat-label">Mirrors</span>' +
            '</div>' +
            '<div class="backup-mirror-stat">' +
                '<span class="backup-mirror-stat-value">' + (summary.pending || 0) + '</span>' +
                '<span class="backup-mirror-stat-label">Pending</span>' +
            '</div>' +
            '<div class="backup-mirror-stat">' +
                '<span class="backup-mirror-stat-value">' + (summary.failed || 0) + '</span>' +
                '<span class="backup-mirror-stat-label">Failed</span>' +
            '</div>' +
            '<div class="backup-mirror-stat">' +
                '<span class="backup-mirror-stat-value">' + (summary.conflicts || 0) + '</span>' +
                '<span class="backup-mirror-stat-label">Conflicts</span>' +
            '</div>';
    }

    function renderMirrorNotice(summary) {
        var noticeEl = document.getElementById('backupMirrorNotice');
        if (!noticeEl) return;
        var messages = [];
        if ((summary.failed || 0) > 0) {
            messages.push(summary.failed + ' mirror sync failure' + (summary.failed === 1 ? '' : 's') + ' need attention.');
        }
        if ((summary.conflicts || 0) > 0) {
            messages.push(summary.conflicts + ' conflict ' + (summary.conflicts === 1 ? 'copy' : 'copies') + ' detected. Review files named .conflict-* before deleting them.');
        }
        if (!messages.length) {
            noticeEl.style.display = 'none';
            noticeEl.textContent = '';
            return;
        }
        noticeEl.style.display = '';
        noticeEl.textContent = messages.join(' ');
    }

    function renderTransferLimitStatus(status) {
        var panelEl = document.getElementById('backupTransferLimitsPanel');
        if (!panelEl) return;
        if (!status) {
            panelEl.innerHTML = '<p class="backup-list-empty">Transfer limits unavailable</p>';
            return;
        }
        var metaBits = [];
        metaBits.push('Mode: ' + escapeHtml(String(status.modeLabel || 'Global Shared')));
        metaBits.push('Limiter: ' + escapeHtml(String(status.sourceLabel || 'Unlimited')));
        metaBits.push('Sent: ' + escapeHtml(formatBytes(status.bytesSent || 0)));
        metaBits.push('Received: ' + escapeHtml(formatBytes(status.bytesReceived || 0)));
        if ((status.waitCount || 0) > 0) {
            metaBits.push('Throttle waits: ' + escapeHtml(String(status.waitCount || 0)));
            metaBits.push('Last wait: ' + escapeHtml(String(status.lastWaitMs || 0)) + ' ms');
        }
        var html = '';
        html += '<div class="backup-mirror-row">';
        html +=   '<div class="backup-mirror-main">';
        html +=     '<div class="backup-mirror-path">WebSocket File + Mirror Transfer Limits</div>';
        html +=     '<div class="backup-mirror-meta">' + escapeHtml(metaBits.join(' • ')) + '</div>';
        html +=     '<div class="backup-mirror-badges">';
        html +=       '<span class="backup-mirror-badge">Server ' + escapeHtml(String(status.serverLabel || formatTransferRate(status.serverBytesPerSecond || 0))) + '</span>';
        html +=       '<span class="backup-mirror-badge">Local ' + escapeHtml(String(status.localLabel || formatTransferRate(status.localBytesPerSecond || 0))) + '</span>';
        html +=       '<span class="backup-mirror-badge">Effective ' + escapeHtml(String(status.effectiveLabel || formatTransferRate(status.effectiveBytesPerSecond || 0))) + '</span>';
        html +=     '</div>';
        html +=   '</div>';
        html +=   '<div class="backup-mirror-row-actions">';
        html +=     '<button class="backup-btn-small" data-transfer-action="refresh">Refresh</button>';
        if (status.canSetServerCap) {
            html += '<button class="backup-btn-small" data-transfer-action="set-server-cap">Set Server Cap</button>';
            html += '<button class="backup-btn-small" data-transfer-action="clear-server-cap">Server Unlimited</button>';
        } else {
            html += '<button class="backup-btn-small" disabled>Server ' + escapeHtml(String(status.serverLabel || formatTransferRate(status.serverBytesPerSecond || 0))) + '</button>';
        }
        html +=     '<button class="backup-btn-small" data-transfer-action="set-local-cap">Set Local Cap</button>';
        html +=     '<button class="backup-btn-small" data-transfer-action="clear-local-cap">Local Unlimited</button>';
        html +=   '</div>';
        html += '</div>';
        panelEl.innerHTML = html;
    }

    async function loadTransferLimitStatus(options) {
        var panelEl = document.getElementById('backupTransferLimitsPanel');
        if (!panelEl) return null;
        var ws = getTransferTransport();
        if (!ws || typeof ws.getTransferLimitStatus !== 'function') {
            renderTransferLimitStatus(null);
            return null;
        }
        if (!(options && options.silent)) {
            panelEl.innerHTML = '<p class="backup-list-empty">Loading transfer limits...</p>';
        }
        try {
            var status = null;
            if (typeof ws.refreshTransferLimits === 'function' && !(options && options.skipRefresh)) {
                status = await ws.refreshTransferLimits({ force: !!(options && options.forceRefresh), dispatch: false });
            } else {
                status = ws.getTransferLimitStatus();
            }
            renderTransferLimitStatus(status);
            return status;
        } catch (e) {
            panelEl.innerHTML = '<p class="backup-list-empty">Error loading transfer limits: ' + escapeHtml(e.message || String(e)) + '</p>';
            return null;
        }
    }

    async function runTransferLimitAction(action) {
        var ws = getTransferTransport();
        if (!ws || typeof ws.getTransferLimitStatus !== 'function') {
            throw new Error('Transfer limit controls unavailable');
        }
        var status = ws.getTransferLimitStatus();
        if (action === 'refresh') {
            await loadTransferLimitStatus({ forceRefresh: true });
            showStatus('Transfer limits refreshed', false);
            return;
        }
        if (action === 'set-server-cap') {
            if (typeof ws.setServerTransferLimit !== 'function') throw new Error('Server transfer limit controls unavailable');
            var nextServerCap = await promptTransferRate(
                'Set shared server transfer cap for websocket file + mirror traffic:',
                status && status.serverBytesPerSecond || 0,
                'e.g. 512 KB/s, 2 MB/s, or 0'
            );
            if (nextServerCap === null) return;
            await ws.setServerTransferLimit(nextServerCap);
            showStatus('Server transfer cap updated', false);
            return;
        }
        if (action === 'clear-server-cap') {
            if (typeof ws.setServerTransferLimit !== 'function') throw new Error('Server transfer limit controls unavailable');
            await ws.setServerTransferLimit(0);
            showStatus('Server transfer cap cleared', false);
            return;
        }
        if (action === 'set-local-cap') {
            if (typeof ws.setLocalTransferLimit !== 'function') throw new Error('Local transfer limit controls unavailable');
            var nextLocalCap = await promptTransferRate(
                'Set local app transfer cap for websocket file + mirror traffic:',
                status && status.localBytesPerSecond || 0,
                'e.g. 512 KB/s, 2 MB/s, or 0'
            );
            if (nextLocalCap === null) return;
            ws.setLocalTransferLimit(nextLocalCap);
            showStatus('Local transfer cap updated', false);
            return;
        }
        if (action === 'clear-local-cap') {
            if (typeof ws.setLocalTransferLimit !== 'function') throw new Error('Local transfer limit controls unavailable');
            ws.setLocalTransferLimit(0);
            showStatus('Local transfer cap cleared', false);
            return;
        }
        throw new Error('Unknown transfer limit action');
    }

    function buildMirrorRowHtml(diag) {
        var stats = diag.queueStats || { pending: 0, syncing: 0, failed: 0 };
        var encodedPath = encodeURIComponent(diag.path || '');
        var badges = '';
        if (stats.pending > 0) badges += '<span class="backup-mirror-badge">Pending ' + stats.pending + '</span>';
        if (stats.syncing > 0) badges += '<span class="backup-mirror-badge">Syncing ' + stats.syncing + '</span>';
        if (stats.failed > 0) badges += '<span class="backup-mirror-badge failed">Failed ' + stats.failed + '</span>';
        if ((diag.conflictCount || 0) > 0) badges += '<span class="backup-mirror-badge conflicts">Conflicts ' + diag.conflictCount + '</span>';
        if (!badges) badges = '<span class="backup-mirror-badge">Idle</span>';

        var metaBits = [];
        metaBits.push('Mode: ' + escapeHtml(diag.mode || 'push'));
        metaBits.push('Priority: ' + escapeHtml(diag.priorityLabel || 'Normal'));
        metaBits.push(diag.autoFlush ? 'Auto flush' : 'Flush paused');
        if (diag.activeFlush) metaBits.push('Scheduler: Active');
        else if (diag.scheduledFlush) metaBits.push('Scheduler: Queued');
        metaBits.push('Last sync: ' + escapeHtml(formatTimestamp(diag.lastSync)));
        metaBits.push('Last flush: ' + escapeHtml(formatTimestamp(diag.lastFlushAt)));
        metaBits.push('Manifest: ' + escapeHtml(String(diag.manifestRevision || 0)));
        metaBits.push((diag.fileCount || 0) + ' file' + ((diag.fileCount || 0) === 1 ? '' : 's'));
        metaBits.push('Budget: ' + escapeHtml(formatBytes(diag.cacheBudgetBytes || 0)));
        metaBits.push('Used: ' + escapeHtml(formatBytes(diag.cacheUsageBytes || 0)));
        metaBits.push('Auto-cache cap: ' + escapeHtml(formatBytes(diag.maxAutoCacheFileBytes || 0)));
        if (diag.cacheStats) {
            metaBits.push('Manifest-only: ' + escapeHtml(String(diag.cacheStats.manifestOnly || 0)));
            metaBits.push('Cached: ' + escapeHtml(String(((diag.cacheStats.cached || 0) + (diag.cacheStats.pinned || 0)))));
            metaBits.push('Remote-only: ' + escapeHtml(String(diag.cacheStats.remoteOnly || 0)));
        }
        if ((diag.excludedCount || 0) > 0) {
            metaBits.push('Local only: ' + escapeHtml(String(diag.excludedCount)));
        }

        var html = '';
        html += '<div class="backup-mirror-row">';
        html +=   '<div class="backup-mirror-main">';
        html +=     '<div class="backup-mirror-path">' + escapeHtml(formatUiStoragePath(diag.displayPath || diag.path || '')) + '</div>';
        html +=     '<div class="backup-mirror-meta">' + escapeHtml(metaBits.join(' • ')) + '</div>';
        html +=     '<div class="backup-mirror-badges">' + badges + '</div>';
        if (diag.lastError) {
            html += '<div class="backup-mirror-error">' + escapeHtml(diag.lastError) + '</div>';
        }
        html +=   '</div>';
        html +=   '<div class="backup-mirror-row-actions">';
        html +=     '<button class="backup-btn-small" data-mirror-action="flush" data-dir="' + encodedPath + '">Flush Now</button>';
        html +=     '<button class="backup-btn-small" data-mirror-action="refresh-manifest" data-dir="' + encodedPath + '">Refresh</button>';
        html +=     '<button class="backup-btn-small" data-mirror-action="toggle-auto-flush" data-dir="' + encodedPath + '">' + (diag.autoFlush ? 'Pause Flush' : 'Resume Flush') + '</button>';
        html +=     '<button class="backup-btn-small" data-mirror-action="cycle-priority" data-dir="' + encodedPath + '">Priority: ' + escapeHtml(diag.priorityLabel || 'Normal') + '</button>';
        html +=     '<button class="backup-btn-small" data-mirror-action="trim-cache" data-dir="' + encodedPath + '">Trim Cache</button>';
        html +=     '<button class="backup-btn-small" data-mirror-action="set-cache-budget" data-dir="' + encodedPath + '">Budget: ' + escapeHtml(formatBytes(diag.cacheBudgetBytes || 0)) + '</button>';
        html +=     '<button class="backup-btn-small" data-mirror-action="set-auto-cache-cap" data-dir="' + encodedPath + '">Auto-cache Cap: ' + escapeHtml(formatBytes(diag.maxAutoCacheFileBytes || 0)) + '</button>';
        html +=   '</div>';
        html += '</div>';
        return html;
    }

    function formatMirrorTraceLine(entry) {
        var iso = String(entry && entry.iso || '').trim();
        var stage = String(entry && entry.stage || '').trim();
        var rootPath = String(entry && entry.rootPath || '').trim();
        var relPath = String(entry && entry.relPath || '').trim();
        var extra = [];
        if (rootPath) extra.push(formatUiStoragePath(rootPath));
        if (relPath) extra.push(relPath);
        if (entry && entry.error) extra.push('error=' + String(entry.error));
        if (entry && entry.reason) extra.push('reason=' + String(entry.reason));
        return escapeHtml((iso ? iso.split('T')[1].replace('Z', '') + ' ' : '') + stage + (extra.length ? ' | ' + extra.join(' | ') : ''));
    }

    function renderMirrorTrace() {
        var traceEl = document.getElementById('backupMirrorTrace');
        if (!traceEl) return;
        var manager = getMirrorManager();
        if (!manager || typeof manager.getTrace !== 'function') {
            traceEl.innerHTML = '<p class="backup-list-empty">Mirror trace unavailable</p>';
            return;
        }
        var entries = manager.getTrace();
        if (!entries || !entries.length) {
            traceEl.innerHTML = '<p class="backup-list-empty">No mirror trace yet</p>';
            return;
        }
        var lines = entries.slice(-80).reverse().map(function (entry) {
            return '<div class="backup-mirror-trace-line">' + formatMirrorTraceLine(entry) + '</div>';
        });
        traceEl.innerHTML = lines.join('');
    }

    async function loadMirrorStatus() {
        var listEl = document.getElementById('backupMirrorList');
        if (!listEl) return;
        var summary = { mirrors: 0, pending: 0, failed: 0, conflicts: 0 };
        renderMirrorSummary(summary);
        renderMirrorNotice(summary);
        listEl.innerHTML = '<p class="backup-list-empty">Loading mirror status...</p>';
        renderMirrorTrace();
        loadTransferLimitStatus({ silent: false }).catch(function () { return null; });

        if (!((getMirrorManager() && typeof getMirrorManager().listRootStatuses === 'function') || (window.dirMirror && typeof window.dirMirror.listMirrorDiagnostics === 'function'))) {
            listEl.innerHTML = '<p class="backup-list-empty">Mirror diagnostics unavailable</p>';
            return;
        }

        try {
            var diagnostics = await listMirrorStatuses();
            summary.mirrors = diagnostics.length;
            summary.pending = diagnostics.reduce(function (sum, diag) {
                return sum + (((diag && diag.queueStats && diag.queueStats.pending) || 0) + ((diag && diag.queueStats && diag.queueStats.syncing) || 0));
            }, 0);
            summary.failed = diagnostics.reduce(function (sum, diag) {
                return sum + ((diag && diag.queueStats && diag.queueStats.failed) || 0);
            }, 0);
            summary.conflicts = diagnostics.reduce(function (sum, diag) {
                return sum + (diag && diag.conflictCount ? diag.conflictCount : 0);
            }, 0);
            renderMirrorSummary(summary);
            renderMirrorNotice(summary);

            if (!diagnostics.length) {
                listEl.innerHTML = '<p class="backup-list-empty">No mirrored directories enabled</p>';
                return;
            }

            listEl.innerHTML = diagnostics.map(buildMirrorRowHtml).join('');
            loadTransferLimitStatus({ silent: true, skipRefresh: true }).catch(function () { return null; });
        } catch (e) {
            listEl.innerHTML = '<p class="backup-list-empty">Error loading mirror status: ' + escapeHtml(e.message || String(e)) + '</p>';
        }
    }

    async function runMirrorAction(action, dirPath) {
        var manager = getMirrorManager();
        if (action === 'sync-pending') {
            await runMirrorBatch('flush');
            showStatus('Flushed pending mirrored changes', false);
            return;
        }
        var dir = String(dirPath || '').trim();
        if (!dir) return;
        if (action === 'flush' || action === 'push') {
            if (manager && typeof manager.flushDirty === 'function') {
                await manager.flushDirty(dir, { reason: 'backup-panel' });
            } else if (window.dirMirror && typeof window.dirMirror.pushMirror === 'function') {
                await window.dirMirror.pushMirror(dir, { force: true, deleteStale: true });
            }
            showStatus('Mirror flushed: ' + formatUiStoragePath(dir), false);
            return;
        }
        if (action === 'refresh-manifest' || action === 'pull') {
            if (manager && typeof manager.refreshManifest === 'function') {
                await manager.refreshManifest(dir, { hydratePinned: true, reason: 'backup-panel' });
            } else if (window.dirMirror && typeof window.dirMirror.pullMirror === 'function') {
                await window.dirMirror.pullMirror(dir);
            }
            showStatus('Mirror refreshed: ' + formatUiStoragePath(dir), false);
            return;
        }
        if (action === 'toggle-auto-flush') {
            if (!manager || typeof manager.getRootStatus !== 'function' || typeof manager.setRootOptions !== 'function') {
                throw new Error('Mirror mount controls unavailable');
            }
            var status = await manager.getRootStatus(dir);
            await manager.setRootOptions(dir, { autoFlush: !status.autoFlush });
            showStatus((status.autoFlush ? 'Paused' : 'Resumed') + ' auto flush: ' + formatUiStoragePath(dir), false);
            return;
        }
        if (action === 'cycle-priority') {
            if (!manager || typeof manager.cycleRootPriority !== 'function') {
                throw new Error('Mirror priority controls unavailable');
            }
            var updated = await manager.cycleRootPriority(dir);
            showStatus('Mirror priority set to ' + (updated && updated.priorityLabel ? updated.priorityLabel : 'updated') + ': ' + formatUiStoragePath(dir), false);
            return;
        }
        if (action === 'trim-cache') {
            if (!manager || typeof manager.trimCache !== 'function') {
                throw new Error('Mirror cache trim unavailable');
            }
            var trimmed = await manager.trimCache(dir, { aggressive: true, reason: 'backup-panel' });
            showStatus('Mirror cache trimmed: ' + formatUiStoragePath(dir) + ' (' + formatBytes(trimmed && trimmed.eviction && trimmed.eviction.freedBytes || 0) + ' freed)', false);
            return;
        }
        if (action === 'set-cache-budget') {
            if (!manager || typeof manager.getRootStatus !== 'function' || typeof manager.setRootOptions !== 'function') {
                throw new Error('Mirror cache policy controls unavailable');
            }
            var budgetStatus = await manager.getRootStatus(dir);
            var nextBudgetBytes = await promptMirrorMegabytes(
                'Set mirror cache budget for ' + formatUiStoragePath(dir) + ' (MB):',
                budgetStatus && budgetStatus.cacheBudgetBytes || 0,
                'Cache budget in MB'
            );
            if (nextBudgetBytes === null) return;
            await manager.setRootOptions(dir, { cacheBudgetBytes: nextBudgetBytes });
            showStatus('Mirror cache budget updated: ' + formatUiStoragePath(dir), false);
            return;
        }
        if (action === 'set-auto-cache-cap') {
            if (!manager || typeof manager.getRootStatus !== 'function' || typeof manager.setRootOptions !== 'function') {
                throw new Error('Mirror cache policy controls unavailable');
            }
            var capStatus = await manager.getRootStatus(dir);
            var nextCapBytes = await promptMirrorMegabytes(
                'Set per-file auto-cache cap for ' + formatUiStoragePath(dir) + ' (MB):',
                capStatus && capStatus.maxAutoCacheFileBytes || 0,
                'Auto-cache cap in MB'
            );
            if (nextCapBytes === null) return;
            await manager.setRootOptions(dir, { maxAutoCacheFileBytes: nextCapBytes });
            showStatus('Mirror auto-cache cap updated: ' + formatUiStoragePath(dir), false);
            return;
        }
    }

    async function runMirrorBatch(action) {
        var diagnostics = await listMirrorStatuses();
        for (var i = 0; i < diagnostics.length; i++) {
            if (!diagnostics[i] || !diagnostics[i].path) continue;
            if (action === 'pause-all' || action === 'resume-all') {
                var manager = getMirrorManager();
                if (!manager || typeof manager.setRootOptions !== 'function') {
                    throw new Error('Mirror mount controls unavailable');
                }
                await manager.setRootOptions(diagnostics[i].path, { autoFlush: action === 'resume-all' });
                continue;
            }
            await runMirrorAction(action, diagnostics[i].path);
        }
    }

    // ========================
    // PANEL TOGGLE
    // ========================

    function togglePanel() {
        var panel = document.getElementById('backupSettingsPanel');
        if (!panel) return;
        if (panel.classList.contains('open')) {
            panel.classList.remove('open');
            panel.style.setProperty('display', 'none', 'important');
            if (typeof window.removeTaskbarEntry === 'function') {
                window.removeTaskbarEntry('backupSettingsPanel');
            }
        } else {
            panel.classList.add('open');
            panel.style.removeProperty('display');
            panel.style.display = '';
            applySettingsToUI(_settings);
            loadMirrorStatus().catch(function () {});
            if (typeof window.bringToFront === 'function') {
                window.bringToFront(panel);
            }
            if (typeof window.updateTaskbarEntry === 'function') {
                window.updateTaskbarEntry('backupSettingsPanel', false);
            }
        }
    }

    // ========================
    // INIT
    // ========================

    function init() {
        if (_initialized) return;
        _initialized = true;

        loadSettings();

        // Menu button
        var menuBtn = document.getElementById('openBackupSettings');
        if (menuBtn) {
            menuBtn.addEventListener('click', function() {
                togglePanel();
            });
        }

        // Close button
        var closeBtn = document.getElementById('closeBackupSettings');
        if (closeBtn) {
            closeBtn.addEventListener('click', function(e) {
                e.stopPropagation();
                var panel = document.getElementById('backupSettingsPanel');
                if (panel && typeof window.closePanel === 'function') {
                    window.closePanel(panel);
                    if (typeof window.removeTaskbarEntry === 'function') {
                        window.removeTaskbarEntry('backupSettingsPanel');
                    }
                }
            });
        }

        // Destination change → show/hide server sections
        var destSel = document.getElementById('backupDestination');
        if (destSel) destSel.addEventListener('change', updateUIVisibility);

        // Limit by change → show/hide count vs size
        var limitBySel = document.getElementById('backupLimitBy');
        if (limitBySel) limitBySel.addEventListener('change', updateUIVisibility);

        // Daily retention toggle
        var dailyCheck = document.getElementById('backupDailyRetention');
        if (dailyCheck) dailyCheck.addEventListener('change', updateUIVisibility);

        // Daily limit by change
        var dailyLimitBySel = document.getElementById('backupDailyLimitBy');
        if (dailyLimitBySel) dailyLimitBySel.addEventListener('change', updateUIVisibility);

        // Apply button
        var applyBtn = document.getElementById('backupApplyBtn');
        if (applyBtn) {
            applyBtn.addEventListener('click', function() {
                _settings = getSettingsFromUI();
                saveSettings();
                restartTimer();
                showStatus('Settings applied', false);
            });
        }

        // Reset button
        var resetBtn = document.getElementById('backupResetBtn');
        if (resetBtn) {
            resetBtn.addEventListener('click', function() {
                _settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
                saveSettings();
                applySettingsToUI(_settings);
                restartTimer();
                showStatus('Settings reset to defaults', false);
            });
        }

        // Backup Now button
        var nowBtn = document.getElementById('backupNowBtn');
        if (nowBtn) {
            nowBtn.addEventListener('click', function() {
                performBackup(true);
            });
        }

        // Refresh list button
        var refreshBtn = document.getElementById('backupRefreshList');
        if (refreshBtn) {
            refreshBtn.addEventListener('click', function() {
                loadBackupList();
            });
        }

        var mirrorRefreshBtn = document.getElementById('backupMirrorRefresh');
        if (mirrorRefreshBtn) {
            mirrorRefreshBtn.addEventListener('click', function() {
                loadMirrorStatus();
            });
        }

        var transferRefreshBtn = document.getElementById('backupTransferLimitsRefresh');
        if (transferRefreshBtn) {
            transferRefreshBtn.addEventListener('click', function() {
                loadTransferLimitStatus({ forceRefresh: true });
            });
        }

        var mirrorSyncPendingBtn = document.getElementById('backupMirrorSyncPending');
        if (mirrorSyncPendingBtn) {
            mirrorSyncPendingBtn.addEventListener('click', async function() {
                try {
                    await runMirrorAction('sync-pending', '');
                    await loadMirrorStatus();
                } catch (e) {
                    showStatus('Mirror queue sync failed: ' + e.message, true);
                }
            });
        }

        var mirrorPushAllBtn = document.getElementById('backupMirrorPushAll');
        if (mirrorPushAllBtn) {
            mirrorPushAllBtn.addEventListener('click', async function() {
                try {
                    await runMirrorBatch('refresh-manifest');
                    await loadMirrorStatus();
                } catch (e) {
                    showStatus('Refresh all failed: ' + e.message, true);
                }
            });
        }

        var mirrorPullAllBtn = document.getElementById('backupMirrorPullAll');
        if (mirrorPullAllBtn) {
            mirrorPullAllBtn.addEventListener('click', async function() {
                try {
                    await runMirrorBatch('pull');
                    await loadMirrorStatus();
                } catch (e) {
                    showStatus('Pull all failed: ' + e.message, true);
                }
            });
        }

        var mirrorPauseAllBtn = document.getElementById('backupMirrorPauseAll');
        if (mirrorPauseAllBtn) {
            mirrorPauseAllBtn.addEventListener('click', async function() {
                try {
                    await runMirrorBatch('pause-all');
                    await loadMirrorStatus();
                    showStatus('Paused auto flush for all mirror roots', false);
                } catch (e) {
                    showStatus('Pause all failed: ' + e.message, true);
                }
            });
        }

        var mirrorResumeAllBtn = document.getElementById('backupMirrorResumeAll');
        if (mirrorResumeAllBtn) {
            mirrorResumeAllBtn.addEventListener('click', async function() {
                try {
                    await runMirrorBatch('resume-all');
                    await loadMirrorStatus();
                    showStatus('Resumed auto flush for all mirror roots', false);
                } catch (e) {
                    showStatus('Resume all failed: ' + e.message, true);
                }
            });
        }

        var exportProfileBtn = document.getElementById('backupExportProfileBtn');
        if (exportProfileBtn) {
            exportProfileBtn.addEventListener('click', async function() {
                try {
                    var exported = await exportProfileSnapshot();
                    if (exported) {
                        showStatus('Profile snapshot exported', false);
                    }
                } catch (e) {
                    showStatus('Profile export failed: ' + e.message, true);
                }
            });
        }

        var importProfileBtn = document.getElementById('backupImportProfileBtn');
        if (importProfileBtn) {
            importProfileBtn.addEventListener('click', async function() {
                try {
                    var imported = await importProfileSnapshot();
                    if (imported) {
                        await loadMirrorStatus().catch(function () { return false; });
                    }
                } catch (e) {
                    showStatus('Profile import failed: ' + e.message, true);
                }
            });
        }

        var mirrorList = document.getElementById('backupMirrorList');
        if (mirrorList) {
            mirrorList.addEventListener('click', async function(e) {
                var btn = e.target.closest('[data-mirror-action]');
                if (!btn) return;
                var action = btn.getAttribute('data-mirror-action');
                var dirPath = decodeURIComponent(btn.getAttribute('data-dir') || '');
                if (!action || !dirPath) return;
                try {
                    await runMirrorAction(action, dirPath);
                    await loadMirrorStatus();
                } catch (err) {
                    showStatus('Mirror action failed: ' + err.message, true);
                }
            });
        }

        var transferPanel = document.getElementById('backupTransferLimitsPanel');
        if (transferPanel) {
            transferPanel.addEventListener('click', async function(e) {
                var btn = e.target.closest('[data-transfer-action]');
                if (!btn) return;
                var action = btn.getAttribute('data-transfer-action');
                if (!action) return;
                try {
                    await runTransferLimitAction(action);
                    await loadTransferLimitStatus({ forceRefresh: action.indexOf('server') !== -1 });
                } catch (err) {
                    showStatus('Transfer limit action failed: ' + err.message, true);
                }
            });
        }

        var traceRefreshBtn = document.getElementById('backupMirrorTraceRefresh');
        if (traceRefreshBtn) {
            traceRefreshBtn.addEventListener('click', function() {
                renderMirrorTrace();
            });
        }

        var traceClearBtn = document.getElementById('backupMirrorTraceClear');
        if (traceClearBtn) {
            traceClearBtn.addEventListener('click', function() {
                var manager = getMirrorManager();
                if (manager && typeof manager.clearTrace === 'function') {
                    manager.clearTrace();
                }
                renderMirrorTrace();
            });
        }

        // Start auto-backup timer
        startTimer();

        // Initialize hash with current data so timer doesn't trigger a false-change backup
        try {
            var initData = gatherBackupData(_settings.scope);
            var initJson = JSON.stringify(initData);
            _lastDataHash = hashData(initJson);
        } catch (e) { /* ignore */ }

        // If no backups exist at all, take an initial one (delay to let other modules load)
        if (_settings.destination === 'server' || _settings.destination === 'both') {
            setTimeout(async function() {
                try {
                    var existing = await listServerBackups();
                    if (existing.length === 0 && !hasRecentDiceActivity()) {
                        performBackup(true);
                    }
                } catch (e) { /* ignore - server may not be available */ }
            }, 5000);
        }

        window.addEventListener('loginStateChanged', function(evt) {
            if (evt && evt.detail && evt.detail.loggedIn && _pendingRecoveryFromStartupSelection && isSystemSelectionVisible()) {
                scheduleStartupRestoreCheck(700);
            }
        });

        window.addEventListener('systemSelectionShown', function(evt) {
            var reason = evt && evt.detail && evt.detail.reason ? String(evt.detail.reason) : '';
            if (reason === 'startup') {
                _pendingRecoveryFromStartupSelection = true;
                scheduleStartupRestoreCheck(300);
            } else {
                _pendingRecoveryFromStartupSelection = false;
            }
        });

        // Fallback for first-entry startup flow:
        // if we booted without a selected system and without character config,
        // enable pending recovery so loginStateChanged/systemSelection visibility can trigger it.
        if (_startedWithoutSelectedSystem && _hadNoCharacterConfigAtBoot) {
            _pendingRecoveryFromStartupSelection = true;
            scheduleStartupRestoreCheck(1200);
        }

        window.addEventListener('transferLimitsChanged', function () {
            var panel = document.getElementById('backupSettingsPanel');
            if (panel && panel.classList.contains('open')) {
                loadTransferLimitStatus({ silent: true, skipRefresh: true }).catch(function () { return null; });
            }
        });
    }

    // Initialize when DOM is ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        // DOM already loaded, but delay slightly to ensure other modules are ready
        setTimeout(init, 100);
    }

    // ========================
    // PUBLIC API
    // ========================

    window.BackupManager = {
        togglePanel: togglePanel,
        backupNow: function() { return performBackup(true); },
        loadBackupList: loadBackupList,
        loadMirrorStatus: loadMirrorStatus,
        loadTransferLimitStatus: loadTransferLimitStatus,
        exportProfileSnapshot: exportProfileSnapshot,
        importProfileSnapshot: importProfileSnapshot,
        getSettings: function() { return JSON.parse(JSON.stringify(_settings)); },
        offerStartupRestoreIfNeeded: offerStartupRestoreIfNeeded
    };
})();
