// ===== LOGIN MODULE =====
// Handles user authentication with the dice server
// - Keeper mode (port 8082): Uses password field, no login modal needed
// - Player mode (port 8081): Uses session-based login with username/password

(function() {
    'use strict';

    function trace(stage, details) {
        try {
            if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
                window.__vellumTrace.push('login', stage, details || {});
            }
        } catch (e) { }
    }

    function pushLoginDebug(stage, details) {
        try {
            const payload = details || {};
            const store = window.__vellumLoginDebug = window.__vellumLoginDebug || { events: [] };
            store.events.push({
                ts: Date.now(),
                stage: String(stage || ''),
                details: payload
            });
            if (store.events.length > 12) {
                store.events.splice(0, store.events.length - 12);
            }

            try {
                sessionStorage.setItem('vellumLoginDebugEvents', JSON.stringify(store.events));
            } catch (e) { }

            const debugEnabled = (window.__vellumLoginDebugEnabled === true)
                || /(?:\?|&)loginDebug=1(?:&|$)/.test(String(window.location && window.location.search || ''))
                || appStorage.getItem('vellum_login_debug_enabled') === 'true';

            if (debugEnabled && window.__vellumLoginDebugEnabled !== true) {
                window.__vellumLoginDebugEnabled = true;
            }

            if (window.__vellumLoginDebugEnabled !== true) {
                const existingPanel = document.getElementById('loginDebugPanel');
                if (existingPanel && existingPanel.parentNode) {
                    existingPanel.parentNode.removeChild(existingPanel);
                }
                return;
            }

            let panel = document.getElementById('loginDebugPanel');
            if (!panel) {
                panel = document.createElement('div');
                panel.id = 'loginDebugPanel';
                panel.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:300001;background:rgba(0,0,0,0.85);color:#9ef19e;padding:8px 10px;border:1px solid rgba(158,241,158,0.5);font:12px/1.35 Consolas, monospace;max-width:420px;white-space:pre-wrap;pointer-events:none;border-radius:4px;';
                document.body.appendChild(panel);
            }

            panel.textContent = store.events.map(function (entry) {
                var time = new Date(entry.ts).toLocaleTimeString();
                var extra = '';
                try {
                    var keys = Object.keys(entry.details || {});
                    if (keys.length) extra = ' ' + JSON.stringify(entry.details);
                } catch (e) { }
                return time + ' ' + entry.stage + extra;
            }).join('\n');
        } catch (e) { }
    }

    function restorePersistedLoginDebug() {
        try {
            const raw = sessionStorage.getItem('vellumLoginDebugEvents');
            if (!raw) return;
            const events = JSON.parse(raw);
            if (!Array.isArray(events) || !events.length) return;
            window.__vellumLoginDebug = { events: events.slice(-20) };
            pushLoginDebug('debug:restored', {
                restoredEvents: window.__vellumLoginDebug.events.length
            });
        } catch (e) { }
    }

    const VAULT_PROMPT_DEBUG_KEY = 'vellumVaultPromptDebugEvents';
    const VAULT_PROMPT_DEBUG_LIMIT = 80;

    function readVaultPromptDebugEvents() {
        try {
            const raw = sessionStorage.getItem(VAULT_PROMPT_DEBUG_KEY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    }

    function writeVaultPromptDebugEvents(events) {
        try {
            sessionStorage.setItem(VAULT_PROMPT_DEBUG_KEY, JSON.stringify(Array.isArray(events) ? events : []));
        } catch (e) { /* ignore */ }
    }

    function installVaultPromptDebugApi() {
        try {
            if (window.__VaultPromptDebug && typeof window.__VaultPromptDebug.getEntries === 'function') return;
            window.__VaultPromptDebug = {
                getEntries: function () {
                    return readVaultPromptDebugEvents().slice();
                },
                clear: function () {
                    writeVaultPromptDebugEvents([]);
                }
            };
        } catch (e) { /* ignore */ }
    }

    function pushVaultPromptDebug(details) {
        try {
            var entries = readVaultPromptDebugEvents();
            entries.push(Object.assign({
                ts: Date.now()
            }, details || {}));
            if (entries.length > VAULT_PROMPT_DEBUG_LIMIT) {
                entries.splice(0, entries.length - VAULT_PROMPT_DEBUG_LIMIT);
            }
            writeVaultPromptDebugEvents(entries);
            installVaultPromptDebugApi();
        } catch (e) { /* ignore */ }
    }

    function installGlobalLoginMenuCapture() {
        if (window.__vellumLoginMenuCaptureAttached) return;
        window.__vellumLoginMenuCaptureAttached = true;
        document.addEventListener('click', async (event) => {
            try {
                const target = event.target && event.target.closest ? event.target.closest('#menuLogout') : null;
                if (!target) return;
                pushLoginDebug('menuLogout:capture-click');
                event.preventDefault();
                event.stopPropagation();
                if (typeof handleLogoutClick === 'function') {
                    await handleLogoutClick();
                }
            } catch (e) {
                pushLoginDebug('menuLogout:capture-error', {
                    message: e && e.message ? e.message : String(e || '')
                });
            }
        }, true);
    }

    installGlobalLoginMenuCapture();
    restorePersistedLoginDebug();
    installVaultPromptDebugApi();

    // Login state
    let isLoggedIn = false;
    let isOfflineMode = false;
    let currentUsername = null;
    let currentDisplayName = '';
    let isGMUser = false;
    let currentSessionRole = '';
    let currentAccountGMFlag = '';
    let sessionPasswordSecret = null;
    let sessionPasswordSecretUser = '';
    let startupLoginInitPromise = null;
    let sessionRolePollTimer = null;
    let sessionRolePollInFlight = false;
    let sessionRolePollFailureCount = 0;
    let sessionRecoveryPromise = null;
    let lastSessionRecoveryAt = 0;
    let reconnectAutoRecoveryPromise = null;
    let lastReconnectAutoRecoveryAt = 0;
    let refreshSessionRequestPromise = null;
    let activeGameRestorePromise = null;
    let activeGameRestoreGeneration = 0;
    let lastActiveGameRestoreAt = 0;
    let currentJourneyId = '';
    let activeGameRuntimeState = {
        username: '',
        gameName: '',
        gm: '',
        system: '',
        verified: false,
        verifiedAt: 0,
        source: '',
        sessionEpoch: 0
    };
    let secureRememberDbPromise = null;
    let secureRememberKeyPromise = null;
    let rememberedCredentialsCache = null;
    let rememberedCredentialsCacheScope = '';
    let suppressSensitivePromptsUntil = Date.now() + 15000;
    let sensitivePromptInteractionSeen = false;
    const SESSION_ROLE_POLL_BASE_MS = 30000;
    const SESSION_ROLE_POLL_MAX_MS = 300000;
    const SESSION_RECOVERY_COOLDOWN_MS = 10000;
    const RECONNECT_AUTO_RECOVERY_COOLDOWN_MS = 15000;
    const ACTIVE_GAME_RESTORE_COOLDOWN_MS = 2000;
    const ACTIVE_GAME_RESTORE_TIMEOUT_MS = 10000;
    const ACTIVE_GAME_BACKGROUND_RESTORE_TIMEOUT_MS = 30000;
    const JOURNEY_STORAGE_KEY = 'tsim_journey_id_v1';
    const REMEMBERED_DEVICE_INVALID_RETRY_DELAY_MS = 500;

    // Storage keys
    const STORAGE_KEY_USERNAME = 'coc_login_username';
    const STORAGE_KEY_PASSWORD = 'coc_login_password';  // Retired key, cleanup only
    const STORAGE_KEY_REMEMBER = 'coc_login_remember';
    const STORAGE_KEY_WS_LAST_GAME = 'tsim_ws_last_game_name';
    const STORAGE_KEY_SESSION = 'coc_login_session';
    const STORAGE_KEY_CHAT_E2EE_SESSION_SEED = 'coc_login_chat_e2ee_seed';
    const STORAGE_KEY_SESSION_PASSWORD_SECRET = 'coc_login_session_password_secret_v1';
    const STORAGE_KEY_SECURE_CREDENTIALS = 'coc_login_secure_credentials_v1';  // Retired key, cleanup only
    const STORAGE_KEY_LAST_USERNAME_MAP = 'coc_login_last_username_map_v1';
    const STORAGE_KEY_REMEMBERED_DEVICE = 'coc_login_remembered_device_v1';
    const STORAGE_KEY_ACTIVE_GAME_HINT = 'vellumos_last_game_context_v1';
    const SECURE_CREDENTIALS_SCHEMA = 'vellumos-login-secure-credentials.v1';
    const LAST_USERNAME_MAP_SCHEMA = 'vellumos-login-last-username-map.v1';
    const REMEMBERED_DEVICE_SCHEMA = 'vellumos-login-remembered-device.v1';
    const SECURE_REMEMBER_DB_NAME = 'coc_login_secure_store';
    const SECURE_REMEMBER_DB_VERSION = 1;
    const SECURE_REMEMBER_STORE_NAME = 'secrets';
    const SECURE_REMEMBER_KEY_NAME = 'remember-password-key';
    const ICON_OFFLINE = '\u{1F4F4}';
    const ICON_KEEPER = '\u{1F451}';
    const ICON_LOGGED_IN = '\u{1F511}';
    const ICON_LOGGED_OUT = '\u{1F512}';
    const ICON_LOGIN_MODAL = '\u{1F510}';
    const ICON_HOURGLASS = '\u23F3';
    const ICON_LOGOUT = '\u{1F6AA}';
    const ICON_WAVE = '\u{1F44B}';

    try {
        currentJourneyId = String(sessionStorage.getItem(JOURNEY_STORAGE_KEY) || '').trim();
    } catch (e) { }

    function setJourneyId(value) {
        currentJourneyId = String(value || '').trim().slice(0, 120);
        try {
            if (currentJourneyId) sessionStorage.setItem(JOURNEY_STORAGE_KEY, currentJourneyId);
            else sessionStorage.removeItem(JOURNEY_STORAGE_KEY);
        } catch (e) { }
        return currentJourneyId;
    }

    function reportJourneyEvent(stage, details) {
        if (!currentJourneyId) return Promise.resolve(false);
        const info = details || {};
        return fetch('/api/vellumos/journey-event', {
            method: 'POST',
            credentials: 'include',
            cache: 'no-store',
            keepalive: true,
            headers: { 'X-TSim-Request': '1', 'Content-Type': 'application/json' },
            body: JSON.stringify({
                journeyId: currentJourneyId,
                stage: String(stage || ''),
                operationId: String(info.operationId || ''),
                sessionEpoch: Number(info.sessionEpoch || 0),
                outcome: String(info.outcome || 'progress'),
                elapsedMs: Number(info.elapsedMs || 0),
                code: String(info.code || ''),
                detail: String(info.detail || '')
            })
        }).then(function (response) { return response.ok; }).catch(function () { return false; });
    }

    function releaseSensitivePromptSuppression() {
        sensitivePromptInteractionSeen = true;
        suppressSensitivePromptsUntil = 0;
    }

    function shouldSuppressSensitivePrompts() {
        if (sensitivePromptInteractionSeen) return false;
        return true;
    }

    function normalizeSessionPasswordSecretRecord(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const secret = typeof raw.secret === 'string' ? raw.secret : '';
        if (!secret) return null;
        const normalizedUser = normalizeLoginUsername(raw.username || '', false)
            || normalizeLoginUsername(raw.username || '', true)
            || String(raw.username || '').trim();
        return {
            username: String(normalizedUser || '').trim(),
            secret: secret,
            ts: Number(raw.ts || 0) || Date.now()
        };
    }

    function readSessionPasswordSecretRecord() {
        try {
            if (!window.sessionStorage) return null;
            const raw = window.sessionStorage.getItem(STORAGE_KEY_SESSION_PASSWORD_SECRET);
            if (!raw) return null;
            return normalizeSessionPasswordSecretRecord(JSON.parse(raw));
        } catch (e) {
            return null;
        }
    }

    function writeSessionPasswordSecretRecord(secret, username) {
        const cleanSecret = (typeof secret === 'string') ? secret : '';
        const normalizedUser = normalizeLoginUsername(username || '', false)
            || normalizeLoginUsername(username || '', true)
            || String(username || '').trim();
        sessionPasswordSecret = cleanSecret || null;
        sessionPasswordSecretUser = cleanSecret ? String(normalizedUser || '').trim() : '';
        try {
            if (!window.sessionStorage) return;
            if (!cleanSecret) {
                window.sessionStorage.removeItem(STORAGE_KEY_SESSION_PASSWORD_SECRET);
                return;
            }
            window.sessionStorage.setItem(STORAGE_KEY_SESSION_PASSWORD_SECRET, JSON.stringify({
                username: String(normalizedUser || '').trim(),
                secret: cleanSecret,
                ts: Date.now()
            }));
        } catch (e) {
            // ignore session secret persistence failures
        }
    }

    function getSessionPasswordSecretForUsername(username) {
        const normalizedRequested = normalizeLoginUsername(username || '', false)
            || normalizeLoginUsername(username || '', true)
            || String(username || '').trim();
        if (sessionPasswordSecret) {
            if (!normalizedRequested || !sessionPasswordSecretUser ||
                String(sessionPasswordSecretUser).trim().toLowerCase() === String(normalizedRequested).trim().toLowerCase()) {
                return sessionPasswordSecret;
            }
        }
        const record = readSessionPasswordSecretRecord();
        if (!record || !record.secret) return '';
        if (normalizedRequested && record.username &&
            String(record.username).trim().toLowerCase() !== String(normalizedRequested).trim().toLowerCase()) {
            return '';
        }
        sessionPasswordSecret = String(record.secret || '') || null;
        sessionPasswordSecretUser = String(record.username || '').trim();
        return sessionPasswordSecret || '';
    }

    window.addEventListener('pointerdown', releaseSensitivePromptSuppression, { capture: true, passive: true });
    window.addEventListener('keydown', releaseSensitivePromptSuppression, { capture: true });
    window.addEventListener('touchstart', releaseSensitivePromptSuppression, { capture: true, passive: true });

    function getLocalCredentialScope() {
        try {
            if (window.userManager) {
                if (typeof window.userManager.getCurrentUser === 'function') {
                    const currentUser = String(window.userManager.getCurrentUser() || '').trim().toLowerCase();
                    if (currentUser) return 'local:' + currentUser;
                }
                if (typeof window.userManager.getEffectiveIdentity === 'function') {
                    const identity = window.userManager.getEffectiveIdentity() || null;
                    const localUser = identity && identity.localUser
                        ? String(identity.localUser).trim().toLowerCase()
                        : '';
                    if (localUser) return 'local:' + localUser;
                }
            }
        } catch (e) {
            // ignore
        }
        return 'local:default';
    }

    function encodeBase64Url(bytes) {
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    }

    function decodeBase64Url(text) {
        const normalized = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
        const padded = normalized + '==='.slice((normalized.length + 3) % 4);
        const binary = atob(padded);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    }

    function normalizeSecureCredentialMap(raw) {
        if (!raw || typeof raw !== 'object') {
            return { schema: SECURE_CREDENTIALS_SCHEMA, entries: {} };
        }
        const entries = raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
        return { schema: SECURE_CREDENTIALS_SCHEMA, entries: entries };
    }

    function readSecureCredentialMap() {
        try {
            const raw = appStorage.getItem(STORAGE_KEY_SECURE_CREDENTIALS);
            if (!raw) return normalizeSecureCredentialMap(null);
            return normalizeSecureCredentialMap(JSON.parse(raw));
        } catch (e) {
            return normalizeSecureCredentialMap(null);
        }
    }

    function writeSecureCredentialMap(map) {
        appStorage.setItem(STORAGE_KEY_SECURE_CREDENTIALS, JSON.stringify(normalizeSecureCredentialMap(map)));
    }

    function normalizeLastUsernameMap(raw) {
        if (!raw || typeof raw !== 'object') {
            return { schema: LAST_USERNAME_MAP_SCHEMA, entries: {} };
        }
        const entries = raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
        return { schema: LAST_USERNAME_MAP_SCHEMA, entries: entries };
    }

    function readLastUsernameMap() {
        try {
            const raw = appStorage.getItem(STORAGE_KEY_LAST_USERNAME_MAP);
            if (!raw) return normalizeLastUsernameMap(null);
            return normalizeLastUsernameMap(JSON.parse(raw));
        } catch (e) {
            return normalizeLastUsernameMap(null);
        }
    }

    function writeLastUsernameMap(map) {
        appStorage.setItem(STORAGE_KEY_LAST_USERNAME_MAP, JSON.stringify(normalizeLastUsernameMap(map)));
    }

    function setStoredUsernameHint(username) {
        const clean = String(username || '').trim();
        if (!clean) return;
        const scope = getLocalCredentialScope();
        const map = readLastUsernameMap();
        map.entries[scope] = clean;
        writeLastUsernameMap(map);
    }

    function getCurrentLocalUsername() {
        try {
            if (window.userManager) {
                if (typeof window.userManager.getCurrentUser === 'function') {
                    const currentUser = String(window.userManager.getCurrentUser() || '').trim().toLowerCase();
                    if (currentUser) return currentUser;
                }
                if (typeof window.userManager.getEffectiveIdentity === 'function') {
                    const identity = window.userManager.getEffectiveIdentity() || null;
                    const localUsername = String(identity && identity.localUsername || '').trim().toLowerCase();
                    if (localUsername) return localUsername;
                }
            }
        } catch (e) {
            // ignore
        }
        return '';
    }

    function normalizeRememberedDeviceEntry(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const serverUsername = String(raw.serverUsername || '').trim().toLowerCase();
        if (!serverUsername) return null;
        return {
            localUsername: String(raw.localUsername || '').trim().toLowerCase(),
            serverUsername: serverUsername,
            deviceLabel: String(raw.deviceLabel || '').trim(),
            rememberedAt: Number(raw.rememberedAt || 0) || Date.now(),
            lastAutoLoginAt: Number(raw.lastAutoLoginAt || 0) || 0,
            lastRefreshAt: Number(raw.lastRefreshAt || 0) || 0
        };
    }

    function normalizeRememberedDeviceMap(raw) {
        const normalized = { schema: REMEMBERED_DEVICE_SCHEMA, entries: {} };
        if (!raw || typeof raw !== 'object') return normalized;
        const entries = raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
        Object.keys(entries).forEach((scope) => {
            const entry = normalizeRememberedDeviceEntry(entries[scope]);
            if (entry) normalized.entries[scope] = entry;
        });
        return normalized;
    }

    function readRememberedDeviceMap() {
        try {
            const raw = appStorage.getItem(STORAGE_KEY_REMEMBERED_DEVICE);
            if (!raw) return normalizeRememberedDeviceMap(null);
            return normalizeRememberedDeviceMap(JSON.parse(raw));
        } catch (e) {
            return normalizeRememberedDeviceMap(null);
        }
    }

    function writeRememberedDeviceMap(map) {
        appStorage.setItem(STORAGE_KEY_REMEMBERED_DEVICE, JSON.stringify(normalizeRememberedDeviceMap(map)));
    }

    function resolveRememberedDeviceEntryInfo() {
        const scope = getLocalCredentialScope();
        const map = readRememberedDeviceMap();
        const direct = normalizeRememberedDeviceEntry(map.entries[scope] || null);
        if (direct) {
            pushLoginDebug('remembered-device:resolve', {
                requestedScope: scope,
                matchedScope: scope,
                via: 'direct',
                localUsername: getCurrentLocalUsername(),
                serverUsername: direct.serverUsername || ''
            });
            return { scope: scope, entry: direct, map: map };
        }

        const localUsername = getCurrentLocalUsername();
        if (localUsername) {
            const keys = Object.keys(map.entries || {});
            for (let i = 0; i < keys.length; i++) {
                const candidateScope = keys[i];
                const candidate = normalizeRememberedDeviceEntry(map.entries[candidateScope]);
                if (candidate && candidate.localUsername && candidate.localUsername === localUsername) {
                    pushLoginDebug('remembered-device:resolve', {
                        requestedScope: scope,
                        matchedScope: candidateScope,
                        via: 'local-username-match',
                        localUsername: localUsername,
                        serverUsername: candidate.serverUsername || ''
                    });
                    return { scope: candidateScope, entry: candidate, map: map };
                }
            }
        }

        const defaultEntry = normalizeRememberedDeviceEntry(map.entries['local:default'] || null);
        if (defaultEntry) {
            pushLoginDebug('remembered-device:resolve', {
                requestedScope: scope,
                matchedScope: 'local:default',
                via: 'default-fallback',
                localUsername: localUsername,
                serverUsername: defaultEntry.serverUsername || ''
            });
            return { scope: 'local:default', entry: defaultEntry, map: map };
        }

        const scopes = Object.keys(map.entries || {});
        if (scopes.length === 1) {
            const onlyScope = scopes[0];
            const onlyEntry = normalizeRememberedDeviceEntry(map.entries[onlyScope]);
            if (onlyEntry) {
                pushLoginDebug('remembered-device:resolve', {
                    requestedScope: scope,
                    matchedScope: onlyScope,
                    via: 'single-entry-fallback',
                    localUsername: localUsername,
                    serverUsername: onlyEntry.serverUsername || ''
                });
                return { scope: onlyScope, entry: onlyEntry, map: map };
            }
        }

        pushLoginDebug('remembered-device:resolve', {
            requestedScope: scope,
            matchedScope: '',
            via: 'none',
            localUsername: localUsername,
            knownScopes: Object.keys(map.entries || {}).join(',')
        });
        return { scope: scope, entry: null, map: map };
    }

    function getRememberedDeviceEntry() {
        return resolveRememberedDeviceEntryInfo().entry;
    }

    async function waitForLoginScopeReady() {
        try {
            pushLoginDebug('login-scope:wait-start', {
                currentScope: getLocalCredentialScope(),
                localUsername: getCurrentLocalUsername()
            });
            if (typeof window.waitForSystemRoamingReady === 'function') {
                await window.waitForSystemRoamingReady();
                pushLoginDebug('login-scope:wait-done', {
                    currentScope: getLocalCredentialScope(),
                    localUsername: getCurrentLocalUsername(),
                    via: 'waitForSystemRoamingReady'
                });
                return;
            }
            if (window.systemRoamingReady && typeof window.systemRoamingReady.then === 'function') {
                await window.systemRoamingReady;
                pushLoginDebug('login-scope:wait-done', {
                    currentScope: getLocalCredentialScope(),
                    localUsername: getCurrentLocalUsername(),
                    via: 'systemRoamingReady'
                });
            }
        } catch (e) {
            pushLoginDebug('login-scope:wait-error', {
                error: e && e.message ? e.message : String(e || '')
            });
            // Do not block login on roaming restore failures.
        }
    }

    function getCurrentLinkedServerUsername() {
        try {
            if (!window.userManager || typeof window.userManager.getEffectiveIdentity !== 'function') {
                return '';
            }
            const identity = window.userManager.getEffectiveIdentity() || null;
            return String(identity && identity.serverLink && identity.serverLink.serverUsername || '').trim().toLowerCase();
        } catch (e) {
            return '';
        }
    }

    function canAttemptRememberedDeviceAutoLogin(entry) {
        if (!entry) {
            pushLoginDebug('remembered-device:can-attempt', {
                allowed: false,
                reason: 'missing-entry',
                localUsername: getCurrentLocalUsername()
            });
            return false;
        }
        const localUsername = getCurrentLocalUsername();
        if (!localUsername) {
            const allowed = !entry.localUsername;
            pushLoginDebug('remembered-device:can-attempt', {
                allowed: allowed,
                reason: allowed ? 'no-local-user-needed' : 'local-user-missing',
                entryLocalUsername: entry.localUsername || '',
                serverUsername: entry.serverUsername || ''
            });
            return allowed;
        }
        if (entry.localUsername && entry.localUsername !== localUsername) {
            const linkedServerUsername = getCurrentLinkedServerUsername();
            if (linkedServerUsername && linkedServerUsername === entry.serverUsername) {
                pushLoginDebug('remembered-device:can-attempt', {
                    allowed: true,
                    reason: 'server-link-match',
                    localUsername: localUsername,
                    entryLocalUsername: entry.localUsername || '',
                    linkedServerUsername: linkedServerUsername,
                    serverUsername: entry.serverUsername || ''
                });
                return true;
            }
            if (localUsername === entry.serverUsername) {
                pushLoginDebug('remembered-device:can-attempt', {
                    allowed: true,
                    reason: 'local-server-username-match',
                    localUsername: localUsername,
                    entryLocalUsername: entry.localUsername || '',
                    serverUsername: entry.serverUsername || ''
                });
                return true;
            }
            pushLoginDebug('remembered-device:can-attempt', {
                allowed: false,
                reason: 'local-user-mismatch',
                localUsername: localUsername,
                entryLocalUsername: entry.localUsername || '',
                linkedServerUsername: linkedServerUsername,
                serverUsername: entry.serverUsername || ''
            });
            return false;
        }
        pushLoginDebug('remembered-device:can-attempt', {
            allowed: true,
            reason: 'ok',
            localUsername: localUsername,
            entryLocalUsername: entry.localUsername || '',
            serverUsername: entry.serverUsername || ''
        });
        return true;
    }

    function storeRememberedDevice(username, options) {
        const cleanUsername = String(username || '').trim().toLowerCase();
        if (!cleanUsername) return null;
        const scope = getLocalCredentialScope();
        const localUsername = getCurrentLocalUsername();
        const map = readRememberedDeviceMap();
        const current = normalizeRememberedDeviceEntry(map.entries[scope] || null);
        const next = {
            localUsername: localUsername || (current && current.localUsername) || '',
            serverUsername: cleanUsername,
            deviceLabel: String(options && options.deviceLabel || '').trim(),
            rememberedAt: current && current.rememberedAt ? current.rememberedAt : Date.now(),
            lastAutoLoginAt: current && current.lastAutoLoginAt ? current.lastAutoLoginAt : 0,
            lastRefreshAt: Date.now()
        };
        map.entries[scope] = next;
        writeRememberedDeviceMap(map);
        appStorage.setItem(STORAGE_KEY_REMEMBER, 'true');
        setStoredUsernameHint(cleanUsername);
        dispatchRememberedDeviceStateChanged('stored');
        return next;
    }

    function touchRememberedDeviceAutoLogin(username) {
        const resolved = resolveRememberedDeviceEntryInfo();
        const currentScope = getLocalCredentialScope();
        const localUsername = getCurrentLocalUsername();
        const map = resolved.map;
        let scope = resolved.scope;
        const current = resolved.entry;
        if (!current) return null;
        if (username) {
            const clean = String(username || '').trim().toLowerCase();
            if (clean && clean !== current.serverUsername) {
                current.serverUsername = clean;
            }
        }
        if (localUsername && current.localUsername !== localUsername) {
            current.localUsername = localUsername;
        }
        if (currentScope && currentScope !== scope) {
            delete map.entries[scope];
            scope = currentScope;
        }
        current.lastAutoLoginAt = Date.now();
        current.lastRefreshAt = current.lastAutoLoginAt;
        map.entries[scope] = current;
        writeRememberedDeviceMap(map);
        return current;
    }

    function preserveRememberedDeviceForUsername(username) {
        const cleanUsername = String(username || '').trim().toLowerCase();
        if (!cleanUsername) return false;
        const resolved = resolveRememberedDeviceEntryInfo();
        const current = resolved.entry;
        if (!current || current.serverUsername !== cleanUsername) {
            return false;
        }
        const currentScope = getLocalCredentialScope();
        const localUsername = getCurrentLocalUsername();
        const map = resolved.map;
        let scope = resolved.scope;
        if (localUsername && current.localUsername !== localUsername) {
            current.localUsername = localUsername;
        }
        if (currentScope && currentScope !== scope) {
            delete map.entries[scope];
            scope = currentScope;
        }
        current.lastRefreshAt = Date.now();
        map.entries[scope] = current;
        writeRememberedDeviceMap(map);
        appStorage.setItem(STORAGE_KEY_REMEMBER, 'true');
        dispatchRememberedDeviceStateChanged('preserved');
        return true;
    }

    function dispatchRememberedDeviceStateChanged(reason) {
        try {
            window.dispatchEvent(new CustomEvent('rememberedDeviceStateChanged', {
                detail: {
                    reason: String(reason || ''),
                    scope: getLocalCredentialScope(),
                    entry: getRememberedDeviceEntry()
                }
            }));
        } catch (e) { }
    }

    function clearRememberedDevice(clearRememberPreference = false) {
        const resolved = resolveRememberedDeviceEntryInfo();
        const scope = resolved.scope || getLocalCredentialScope();
        const map = resolved.map || readRememberedDeviceMap();
        let changed = false;
        if (map.entries[scope]) {
            delete map.entries[scope];
            writeRememberedDeviceMap(map);
            changed = true;
        }
        if (clearRememberPreference) {
            appStorage.removeItem(STORAGE_KEY_REMEMBER);
            changed = true;
        }
        if (changed) {
            dispatchRememberedDeviceStateChanged('cleared');
        }
    }

    function getSecureRememberDb() {
        if (secureRememberDbPromise) return secureRememberDbPromise;
        secureRememberDbPromise = new Promise((resolve, reject) => {
            if (!window.indexedDB) {
                reject(new Error('IndexedDB not available for secure credential storage.'));
                return;
            }
            const request = window.indexedDB.open(SECURE_REMEMBER_DB_NAME, SECURE_REMEMBER_DB_VERSION);
            request.onupgradeneeded = function(event) {
                const db = event.target.result;
                if (!db.objectStoreNames.contains(SECURE_REMEMBER_STORE_NAME)) {
                    db.createObjectStore(SECURE_REMEMBER_STORE_NAME);
                }
            };
            request.onsuccess = function(event) {
                resolve(event.target.result);
            };
            request.onerror = function() {
                reject(request.error || new Error('Failed to open secure credential store.'));
            };
        });
        return secureRememberDbPromise;
    }

    async function loadRememberKeyRecord() {
        const db = await getSecureRememberDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(SECURE_REMEMBER_STORE_NAME, 'readonly');
            const store = tx.objectStore(SECURE_REMEMBER_STORE_NAME);
            const request = store.get(SECURE_REMEMBER_KEY_NAME);
            request.onsuccess = function() {
                resolve(request.result || null);
            };
            request.onerror = function() {
                reject(request.error || new Error('Failed to read secure credential key.'));
            };
        });
    }

    async function storeRememberKeyRecord(key) {
        const db = await getSecureRememberDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(SECURE_REMEMBER_STORE_NAME, 'readwrite');
            const store = tx.objectStore(SECURE_REMEMBER_STORE_NAME);
            const request = store.put(key, SECURE_REMEMBER_KEY_NAME);
            request.onsuccess = function() {
                resolve(key);
            };
            request.onerror = function() {
                reject(request.error || new Error('Failed to store secure credential key.'));
            };
        });
    }

    async function getSecureRememberKey() {
        if (secureRememberKeyPromise) return secureRememberKeyPromise;
        secureRememberKeyPromise = (async () => {
            if (!window.crypto || !window.crypto.subtle) {
                throw new Error('Web Crypto is not available for secure password storage.');
            }
            const existing = await loadRememberKeyRecord();
            if (existing) return existing;
            const key = await window.crypto.subtle.generateKey(
                { name: 'AES-GCM', length: 256 },
                false,
                ['encrypt', 'decrypt']
            );
            await storeRememberKeyRecord(key);
            return key;
        })();
        return secureRememberKeyPromise;
    }

    async function encryptRememberedCredentials(username, password, scope) {
        const key = await getSecureRememberKey();
        const iv = new Uint8Array(12);
        window.crypto.getRandomValues(iv);
        const additionalData = new TextEncoder().encode('vellumos-login-remember|' + scope);
        const plainText = JSON.stringify({
            username: String(username || '').trim(),
            password: String(password || '')
        });
        const cipherBuffer = await window.crypto.subtle.encrypt(
            { name: 'AES-GCM', iv: iv, additionalData: additionalData },
            key,
            new TextEncoder().encode(plainText)
        );
        return {
            schema: SECURE_CREDENTIALS_SCHEMA,
            scope: scope,
            iv: encodeBase64Url(iv),
            ct: encodeBase64Url(new Uint8Array(cipherBuffer))
        };
    }

    async function decryptRememberedCredentials(entry, scope) {
        if (!entry || entry.schema !== SECURE_CREDENTIALS_SCHEMA) return null;
        if (!entry.scope || entry.scope !== scope) return null;
        const key = await getSecureRememberKey();
        const plainBuffer = await window.crypto.subtle.decrypt(
            {
                name: 'AES-GCM',
                iv: decodeBase64Url(entry.iv),
                additionalData: new TextEncoder().encode('vellumos-login-remember|' + entry.scope)
            },
            key,
            decodeBase64Url(entry.ct)
        );
        const parsed = JSON.parse(new TextDecoder().decode(plainBuffer));
        const username = String(parsed && parsed.username || '').trim();
        const password = typeof parsed && parsed ? String(parsed.password || '') : '';
        if (!username || !password) return null;
        return { username, password };
    }

    function purgeLegacyRememberedPasswordData() {
        let changed = false;
        if (appStorage.getItem(STORAGE_KEY_SECURE_CREDENTIALS)) {
            appStorage.removeItem(STORAGE_KEY_SECURE_CREDENTIALS);
            changed = true;
        }
        if (appStorage.getItem(STORAGE_KEY_PASSWORD)) {
            appStorage.removeItem(STORAGE_KEY_PASSWORD);
            changed = true;
        }
        rememberedCredentialsCache = null;
        rememberedCredentialsCacheScope = '';
        return changed;
    }

    try {
        purgeLegacyRememberedPasswordData();
    } catch (e) {
        // Ignore cleanup failures during module bootstrap.
    }

    function parseSessionStateResponse(text) {
        const raw = (text || '').toString().trim();
        if (!raw || /^Not logged in$/i.test(raw)) {
            return {
                valid: false,
                isGM: false,
                username: null,
                role: '',
                accountGM: ''
            };
        }

        // New format: OK|displayName|ROLE|accountGMFlag|loginUsername
        if (raw.includes('|')) {
            const parts = raw.split('|').map(function(part) {
                return (part || '').toString().trim();
            });
            const status = (parts[0] || '').toUpperCase();
            if (status !== 'OK') {
                return {
                    valid: false,
                    isGM: false,
                    username: null,
                    role: '',
                    accountGM: ''
                };
            }

            const role = (parts[2] || '').toUpperCase();
            const accountGM = (parts[3] || '').toString().trim();
            const isGM = role === 'GM' || role === 'SL' || accountGM === '1';
            const displayName = parts[1] || '';
            const loginUsername = parts[4] || '';
            const username = normalizeLoginUsername(loginUsername || displayName, isGM);

            return {
                valid: true,
                isGM: isGM,
                username: username,
                displayName: displayName,
                loginUsername: normalizeLoginUsername(loginUsername, isGM),
                role: role,
                accountGM: accountGM
            };
        }

        // Legacy formats:
        // "OK", "SL", "GM", "PLAYER", "username:SL", "username:PLAYER", "username"
        const upper = raw.toUpperCase();
        let role = '';
        let accountGM = '';
        let isGM = false;
        let username = null;

        if (upper === 'SL') {
            role = 'SL';
            isGM = true;
        } else if (upper === 'GM') {
            role = 'GM';
            isGM = true;
        } else if (upper === 'PLAYER') {
            role = 'PLAYER';
            isGM = false;
        } else if (raw.includes(':')) {
            const tokens = raw.split(':');
            username = tokens[0];
            role = (tokens[1] || '').toString().trim().toUpperCase();
            isGM = role === 'SL' || role === 'GM';
        } else if (upper !== 'OK') {
            username = raw;
        }

        username = normalizeLoginUsername(username, isGM);
        return {
            valid: true,
            isGM: isGM,
            username: username,
            role: role,
            accountGM: accountGM
        };
    }

    function normalizeLoginUsername(username, isGMHint) {
        let raw = (username || '').toString().trim();
        if (!raw) return null;

        raw = raw.replace(/^OK:\s*/i, '').replace(/^OK\s+/i, '');

        const roleSuffixMatch = raw.match(/^([A-Za-z0-9._-]+)\s*(?:[:|\/\\]|[\s_-]+)\s*(GM|SL|PLAYER)\s*$/i);
        if (roleSuffixMatch && roleSuffixMatch[1]) {
            raw = roleSuffixMatch[1];
        } else {
            const rolePrefixMatch = raw.match(/^(GM|SL|PLAYER)\s*(?:[:|\/\\]|[\s_-]+)\s*([A-Za-z0-9._-]+)\s*$/i);
            if (rolePrefixMatch && rolePrefixMatch[2]) {
                raw = rolePrefixMatch[2];
            }
        }

        try {
            const stored = (appStorage.getItem(STORAGE_KEY_USERNAME) || '').toString().trim();
            if (stored && /^([A-Za-z0-9._-]+)GM$/i.test(raw)) {
                const base = raw.substring(0, raw.length - 2);
                if (base && base.toLowerCase() === stored.toLowerCase()) {
                    raw = stored;
                }
            }
        } catch (e) {
            // Ignore localStorage issues.
        }

        if (isGMHint) {
            const compactRoleMatch = raw.match(/^([A-Za-z0-9._-]+)(GM|SL)$/i);
            if (compactRoleMatch && compactRoleMatch[1]) {
                raw = compactRoleMatch[1];
            }
        }

        raw = raw.replace(/[^a-zA-Z0-9._-]/g, '');
        const upper = raw.toUpperCase();
        if (upper === 'SL' && isGMHint) return 'SL';
        if (!raw || upper === 'OK' || upper === 'SL' || upper === 'GM' || upper === 'PLAYER') return null;
        return raw;
    }

    /**
     * Check if running on the server-declared keeper port.
     */
    function isKeeperMode() {
        const port = window.location.port;
        if (typeof window.isTsimGmPort === 'function') return window.isTsimGmPort(port);
        return port === '8082' || port === '18082';
    }

    /**
     * Get the server URL for login requests
     * Uses the same host/port as the current page
     */
    function getLoginServerURL() {
        // Use the current page origin - this handles development and production hosts
        const protocol = window.location.protocol;
        const host = window.location.hostname;
        const port = window.location.port;

        // If we have a port, use it; otherwise just use host
        if (port) {
            return `${protocol}//${host}:${port}/`;
        }
        return `${protocol}//${host}/`;
    }

    /**
     * Get the keeper port server URL for login requests
     * Used when logging in as GM on player port - need session on both ports
     * @returns {string|null} Keeper port URL, or null if already on keeper port
     */
    function getKeeperLoginServerURL() {
        const protocol = window.location.protocol;
        const host = window.location.hostname;
        const port = window.location.port;

        if (!port) return null;

        const runtimeConfig = window.TSIM_RUNTIME_CONFIG || {};
        const configuredKeeperPort = String(runtimeConfig.gmPort || '');
        if (isKeeperMode()) return null;
        if (configuredKeeperPort && configuredKeeperPort !== '0') {
            return `${protocol}//${host}:${configuredKeeperPort}/`;
        }

        // Convert player port (ending in 81) to keeper port (ending in 82)
        if (port.endsWith('81')) {
            const keeperPort = port.slice(0, -2) + '82';
            return `${protocol}//${host}:${keeperPort}/`;
        } else if (isKeeperMode()) {
            // Already on keeper port
            return null;
        }

        return null;
    }

    /**
     * Establish session on keeper port (for GM login on player port)
     * This ensures API calls to keeper port will work
     * @param {string} username
     * @param {string} password
     */
    async function establishKeeperSession(username, password, options = {}) {
        const keeperURL = getKeeperLoginServerURL();
        if (!keeperURL) return; // Already on keeper port or no port

        try {
            const url = keeperURL + `?kom=LOGIN&tid=${Date.now()}`;
            const rememberDevice = !!options.rememberDevice;
            const deviceLabel = String(options.deviceLabel || '').trim();
            await fetch(url, {
                method: 'POST',
                mode: 'cors',
                credentials: 'include',
                headers: {
                    'X-TSim-Request': '1', 'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    username,
                    password,
                    rememberDevice,
                    deviceLabel: deviceLabel || undefined
                })
            });
            // Session established on keeper port (ignore response - main login already validated credentials)
        } catch (e) {
            // Silently fail - keeper session is best-effort
            // API calls might fail later, which will trigger appropriate error handling
        }
    }

    /**
     * Check if server is available
     * @returns {Promise<boolean>}
     */
    async function isServerAvailable() {
        trace('isServerAvailable:start');
        try {
            // First ensure protocol is detected - if this succeeds, server is available
            if (typeof window.detectServerProtocol === 'function') {
                const protocol = await window.detectServerProtocol();
                // If protocol detection found a working protocol, server is available
                if (protocol) {
                    trace('isServerAvailable:done', { available: true, via: 'protocol-detect' });
                    return true;
                }
            }

            // Fallback: try a direct request
            const url = '/healthz?tid=' + Date.now();
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);

            await fetch(url, {
                method: 'GET',
                mode: 'cors',
                signal: controller.signal
            });

            clearTimeout(timeoutId);
            // Any response (even 400/401) means server is reachable
            trace('isServerAvailable:done', { available: true, via: 'http' });
            return true;
        } catch (e) {
            trace('isServerAvailable:done', {
                available: false,
                error: e && e.message ? e.message : String(e || 'unknown')
            });
            return false;
        }
    }

    /**
     * Check if current session is still valid (player mode only)
     * @returns {Promise<{valid: boolean, isGM: boolean, username: string|null, role: string, accountGM: string}>}
     */
    async function checkSession() {
        trace('checkSession:start', {
            wsConnected: !!(window.TSimWebSocket && window.TSimWebSocket.isConnected && window.TSimWebSocket.isConnected())
        });
        try {
            var result;
            var shouldCheckHttp = true;
            // A newly connected WebSocket can accept requests before its session
            // subscription is fully ready. Treat a failed or invalid WS answer as
            // inconclusive until the cookie-backed HTTP session confirms it.
            if (window.TSimWebSocket && window.TSimWebSocket.isConnected()) {
                try {
                    result = await window.TSimWebSocket.checkSession();
                    shouldCheckHttp = !result || !result.valid;
                    trace('checkSession:path', {
                        via: 'ws',
                        valid: !!(result && result.valid),
                        confirmHttp: shouldCheckHttp
                    });
                } catch (wsError) {
                    trace('checkSession:ws-fallback', {
                        error: wsError && wsError.message ? wsError.message : String(wsError || 'unknown')
                    });
                    shouldCheckHttp = true;
                }
            }

            if (shouldCheckHttp) {
                const url = getLoginServerURL() + `?kom=CHECKSESSION&tid=${Date.now()}`;
                const response = await fetch(url, {
                    method: 'GET',
                    mode: 'cors',
                    credentials: 'include'
                });
                trace('checkSession:path', {
                    via: result ? 'http-confirm' : 'http',
                    ok: !!response.ok,
                    status: response.status || 0
                });
                if (!response.ok) return { valid: false, unavailable: ![401, 403].includes(response.status),
                    isGM: false, username: null, role: '', accountGM: '' };
                const text = await response.text();
                result = parseSessionStateResponse(text);
                if (!result.valid) return result;
            }

            if (result.valid) {
                let gmFlag = !!result.isGM;
                let username = result.username || null;
                let displayName = result.displayName || result.loginUsername || result.username || '';
                let role = (result.role || '').toUpperCase();
                let accountGM = (result.accountGM || '').toString().trim();

                // Check localStorage for stored session data if username not in server response
                try {
                    const storedSession = appStorage.getItem(STORAGE_KEY_SESSION);
                    if (storedSession) {
                        const parsed = JSON.parse(storedSession);
                        if (!username && parsed.username) {
                            username = normalizeLoginUsername(parsed.username, gmFlag) || parsed.username;
                        }
                        // Only restore cached GM flag if the server response did NOT include
                        // explicit role information. Modern servers always send a role (PLAYER/GM/SL),
                        // which is authoritative. Only legacy servers that omit role need this fallback.
                        if (!gmFlag && parsed.isGM && !role) {
                            gmFlag = true;
                        }
                        if (!role && parsed.role) {
                            role = String(parsed.role).trim().toUpperCase();
                        }
                        if (!accountGM && parsed.accountGM != null) {
                            accountGM = String(parsed.accountGM).trim();
                        }
                    }
                } catch (e) { }

                if (!username) {
                    const storedUsername = appStorage.getItem(STORAGE_KEY_USERNAME);
                    if (storedUsername && storedUsername.trim()) {
                        username = normalizeLoginUsername(storedUsername, gmFlag) || storedUsername;
                    }
                }

                trace('checkSession:done', {
                    valid: true,
                    username: username || '',
                    role: role || ''
                });
                return { valid: true, isGM: gmFlag, username: username, displayName: displayName || username || '', role: role, accountGM: accountGM };
            }
            trace('checkSession:done', { valid: false });
            return { valid: false, isGM: false, username: null, role: '', accountGM: '' };
        } catch (e) {
            trace('checkSession:error', {
                error: e && e.message ? e.message : String(e || 'unknown')
            });
            return { valid: false, unavailable: true, isGM: false, username: null, role: '', accountGM: '' };
        }
    }

    function parseGameInfoResponse(text) {
        const result = {};
        String(text || '').split('|').forEach(function (part) {
            const eq = part.indexOf('=');
            if (eq <= 0) return;
            const key = part.slice(0, eq).trim().toLowerCase();
            const value = part.slice(eq + 1).trim();
            if (key) result[key] = value;
        });
        return result;
    }

    function normalizeSessionEpoch(value) {
        const epoch = Number(value);
        return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : 0;
    }

    function getCurrentSessionEpoch() {
        try {
            if (window.VellumSessionContext && typeof window.VellumSessionContext.getSessionEpoch === 'function') {
                return normalizeSessionEpoch(window.VellumSessionContext.getSessionEpoch());
            }
        } catch (e) { }
        return 0;
    }

    function assertCurrentSessionEpoch(value) {
        const epoch = normalizeSessionEpoch(value);
        if (!epoch) return 0;
        if (window.VellumSessionContext && typeof window.VellumSessionContext.assertCurrent === 'function') {
            window.VellumSessionContext.assertCurrent(epoch);
        }
        return epoch;
    }

    function getStoredActiveGameHint() {
        try {
            const raw = appStorage.getItem(STORAGE_KEY_ACTIVE_GAME_HINT);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return null;
            const username = String(parsed.username || '').trim();
            const gameName = String(parsed.gameName || '').trim().toLowerCase();
            if (!username || !gameName) return null;
            return {
                username: username,
                gameName: gameName,
                updatedAt: Number(parsed.updatedAt || 0) || 0
            };
        } catch (e) {
            return null;
        }
    }

    function getActiveGameState() {
        return {
            username: String(activeGameRuntimeState.username || ''),
            gameName: String(activeGameRuntimeState.gameName || ''),
            gm: String(activeGameRuntimeState.gm || ''),
            system: String(activeGameRuntimeState.system || ''),
            verified: activeGameRuntimeState.verified === true,
            verifiedAt: Number(activeGameRuntimeState.verifiedAt || 0) || 0,
            source: String(activeGameRuntimeState.source || ''),
            sessionEpoch: normalizeSessionEpoch(activeGameRuntimeState.sessionEpoch),
            isGameGM: isVerifiedActiveGameGM(),
            generation: activeGameRestoreGeneration
        };
    }

    function isVerifiedActiveGameGM() {
        const login = String(
            normalizeLoginUsername(currentUsername, isGMUser) || currentUsername || ''
        ).trim().toLowerCase();
        const stateUser = String(activeGameRuntimeState.username || '').trim().toLowerCase();
        const gmLogin = String(activeGameRuntimeState.gm || '').trim().toLowerCase();
        return !!(
            isLoggedIn &&
            !isOfflineMode &&
            activeGameRuntimeState.verified === true &&
            activeGameRuntimeState.gameName &&
            login &&
            stateUser === login &&
            gmLogin === login
        );
    }

    function removeStoredActiveGameMarkers() {
        try {
            appStorage.removeItem(STORAGE_KEY_ACTIVE_GAME_HINT);
            appStorage.removeItem('coc_broadcast_game');
            appStorage.removeItem(STORAGE_KEY_WS_LAST_GAME);
        } catch (e) { }
    }

    function invalidateActiveGameRestore(reason) {
        activeGameRestoreGeneration += 1;
        activeGameRestorePromise = null;
        lastActiveGameRestoreAt = 0;
        trace('active-game:restore-invalidated', {
            generation: activeGameRestoreGeneration,
            reason: String(reason || '')
        });
        return activeGameRestoreGeneration;
    }

    function isActiveGameRestoreCurrent(generation, username, sessionEpoch) {
        const expectedUser = String(username || '').trim().toLowerCase();
        const sessionUser = String(
            normalizeLoginUsername(currentUsername, isGMUser) || currentUsername || ''
        ).trim().toLowerCase();
        const expectedEpoch = normalizeSessionEpoch(sessionEpoch);
        const epochCurrent = !expectedEpoch || expectedEpoch === getCurrentSessionEpoch();
        return epochCurrent && generation === activeGameRestoreGeneration &&
            isLoggedIn &&
            !isOfflineMode &&
            !!expectedUser &&
            expectedUser === sessionUser;
    }

    function storeActiveGameHint(username, gameName, details) {
        const normalizedUser = normalizeLoginUsername(username, isGMUser) || String(username || '').trim();
        const normalizedGame = String(gameName || '').trim().toLowerCase();
        if (!normalizedUser || !normalizedGame) return;
        try {
            appStorage.setItem(STORAGE_KEY_ACTIVE_GAME_HINT, JSON.stringify({
                schema: 'vellumos-active-game.v1',
                username: normalizedUser,
                gameName: normalizedGame,
                gm: details && details.gm || '',
                system: details && details.system || '',
                sessionEpoch: normalizeSessionEpoch(details && (details.sessionEpoch || details.sessionepoch)),
                updatedAt: Date.now()
            }));
            appStorage.setItem('coc_broadcast_game', normalizedGame);
            appStorage.setItem(STORAGE_KEY_WS_LAST_GAME, normalizedGame);
        } catch (e) { }
    }

    function clearActiveGameHint(reason, options) {
        const opts = options || {};
        invalidateActiveGameRestore(reason || 'active-game-cleared');
        activeGameRuntimeState = {
            username: String(
                opts.username !== undefined
                    ? opts.username
                    : currentUsername || ''
            ),
            gameName: '',
            gm: '',
            system: '',
            verified: opts.verified !== false,
            verifiedAt: opts.verified === false ? 0 : Date.now(),
            source: String(reason || 'cleared'),
            sessionEpoch: normalizeSessionEpoch(opts.sessionEpoch || getCurrentSessionEpoch())
        };
        removeStoredActiveGameMarkers();
        try {
            window.dispatchEvent(new CustomEvent('vellumosActiveGameCleared', {
                detail: {
                    reason: reason || '',
                    username: activeGameRuntimeState.username,
                    verified: activeGameRuntimeState.verified,
                    sessionEpoch: activeGameRuntimeState.sessionEpoch
                }
            }));
        } catch (e) { }
    }

    function publishActiveGameState(username, normalizedGame, info, meta) {
        const epoch = assertCurrentSessionEpoch(meta && meta.sessionEpoch);
        try {
            if (window.VellumSessionContext && typeof window.VellumSessionContext.adoptCommittedContext === 'function') {
                window.VellumSessionContext.adoptCommittedContext({ activeGameName: normalizedGame });
            }
        } catch (e) { }
        try {
            if (window.setBroadcastGameName && typeof window.setBroadcastGameName === 'function') {
                window.setBroadcastGameName(normalizedGame, {
                    source: 'active-game-restore',
                    sendEnter: false,
                    sessionEpoch: epoch
                });
            }
        } catch (e) { }
        try {
            window.dispatchEvent(new CustomEvent('vellumosActiveGameRestored', {
                detail: {
                    username: username || '',
                    gameName: normalizedGame,
                    gm: info && info.gm || '',
                    system: info && info.system || '',
                    source: meta && meta.source || 'login',
                    transport: meta && meta.transport || '',
                    reason: meta && meta.reason || '',
                    sessionEpoch: epoch || normalizeSessionEpoch(activeGameRuntimeState.sessionEpoch),
                    restoredAt: Date.now()
                }
            }));
        } catch (e) { }
    }

    function applyRestoredActiveGame(username, gameName, info, meta) {
        const normalizedGame = String(gameName || '').trim().toLowerCase();
        if (!normalizedGame) return;
        const epoch = assertCurrentSessionEpoch(
            meta && meta.sessionEpoch || info && (info.sessionEpoch || info.sessionepoch)
        );
        const normalizedUser = normalizeLoginUsername(username, isGMUser) || String(username || '').trim();
        activeGameRuntimeState = {
            username: normalizedUser,
            gameName: normalizedGame,
            gm: String(info && info.gm || '').trim(),
            system: String(info && info.system || '').trim(),
            verified: true,
            verifiedAt: Date.now(),
            source: String(meta && meta.source || 'server'),
            sessionEpoch: epoch || getCurrentSessionEpoch()
        };
        const storedInfo = Object.assign({}, info || {}, {
            sessionEpoch: activeGameRuntimeState.sessionEpoch
        });
        storeActiveGameHint(username, normalizedGame, storedInfo);
        if (!(meta && meta.deferPublish === true)) {
            publishActiveGameState(username, normalizedGame, storedInfo, meta || {});
        }
    }

    function setActiveGameContext(gameName, details) {
        const normalizedGame = String(gameName || '').trim().toLowerCase();
        const info = details && typeof details === 'object' ? details : {};
        const sessionEpoch = assertCurrentSessionEpoch(info.sessionEpoch);
        if (!normalizedGame) {
            clearActiveGameHint(info.reason || 'active-game-context-cleared', {
                sessionEpoch: sessionEpoch
            });
            return getActiveGameState();
        }
        invalidateActiveGameRestore(info.reason || 'active-game-context-updated');
        const username = normalizeLoginUsername(currentUsername, isGMUser) || String(currentUsername || '').trim();
        applyRestoredActiveGame(username, normalizedGame, info, {
            source: info.source || 'verified-host-action',
            transport: info.transport || '',
            reason: info.reason || '',
            sessionEpoch: sessionEpoch,
            deferPublish: info.deferPublish === true
        });
        return getActiveGameState();
    }

    function publishActiveGameContext(gameName, details) {
        const normalizedGame = String(gameName || activeGameRuntimeState.gameName || '').trim().toLowerCase();
        const info = details && typeof details === 'object' ? details : {};
        const epoch = assertCurrentSessionEpoch(info.sessionEpoch || activeGameRuntimeState.sessionEpoch);
        if (!normalizedGame || normalizedGame !== String(activeGameRuntimeState.gameName || '').trim().toLowerCase()) {
            throw new Error('ACTIVE_GAME_CONTEXT_NOT_PREPARED');
        }
        if (info.gm !== undefined) activeGameRuntimeState.gm = String(info.gm || '').trim();
        if (info.system !== undefined) activeGameRuntimeState.system = String(info.system || '').trim();
        publishActiveGameState(activeGameRuntimeState.username, normalizedGame, info, {
            source: info.source || activeGameRuntimeState.source || 'verified-host-action',
            transport: info.transport || '',
            reason: info.reason || '',
            sessionEpoch: epoch
        });
        return getActiveGameState();
    }

    async function confirmActiveGameContext(gameName, details) {
        const expectedGameName = String(gameName || '').trim().toLowerCase();
        const info = details && typeof details === 'object' ? details : {};
        assertCurrentSessionEpoch(info.sessionEpoch);
        invalidateActiveGameRestore(info.reason || 'active-game-confirmation');
        const result = await restoreActiveGame(info.reason || 'active-game-confirmation', {
            force: true,
            sessionEpoch: info.sessionEpoch
        });
        const state = getActiveGameState();
        const actualGameName = String(state.gameName || '').trim().toLowerCase();
        return {
            success: !(result && result.stale) && state.verified === true && actualGameName === expectedGameName,
            expectedGameName: expectedGameName,
            gameName: actualGameName,
            state: state,
            restore: result
        };
    }

    async function restoreActiveGame(reason, options) {
        const opts = options || {};
        if (!isLoggedIn || isOfflineMode) {
            return { restored: false, skipped: true, reason: 'not-logged-in' };
        }
        const username = normalizeLoginUsername(currentUsername, isGMUser) || String(currentUsername || '').trim();
        if (!username) {
            return { restored: false, skipped: true, reason: 'missing-username' };
        }
        const now = Date.now();
        if (activeGameRestorePromise) {
            return activeGameRestorePromise;
        }
        if (!opts.force && lastActiveGameRestoreAt && now - lastActiveGameRestoreAt < ACTIVE_GAME_RESTORE_COOLDOWN_MS) {
            return { restored: false, skipped: true, reason: 'cooldown' };
        }

        const restoreGeneration = activeGameRestoreGeneration;
        const restoreSessionEpoch = normalizeSessionEpoch(opts.sessionEpoch || getCurrentSessionEpoch());
        const restoreTimeoutMs = Math.max(
            2000,
            Math.min(60000, Number(opts.timeoutMs) || ACTIVE_GAME_RESTORE_TIMEOUT_MS)
        );
        let restorePromise = null;
        restorePromise = (async function () {
            const abortController = typeof AbortController === 'function'
                ? new AbortController()
                : null;
            const abortTimer = abortController
                ? setTimeout(function () {
                    abortController.abort();
                }, restoreTimeoutMs)
                : null;
            lastActiveGameRestoreAt = Date.now();
            trace('active-game:restore-start', {
                reason: reason || '',
                username: username,
                generation: restoreGeneration,
                timeoutMs: restoreTimeoutMs
            });
            try {
                const url = getLoginServerURL()
                    + '?kom=GAMEINFO'
                    + '&navn=' + encodeURIComponent(username)
                    + '&tid=' + Date.now();
                const resp = await fetch(url, {
                    method: 'GET',
                    mode: 'cors',
                    credentials: 'include',
                    cache: 'no-store',
                    signal: abortController ? abortController.signal : undefined
                });
                if (!isActiveGameRestoreCurrent(restoreGeneration, username, restoreSessionEpoch)) {
                    trace('active-game:restore-stale', {
                        phase: 'response',
                        reason: reason || '',
                        username: username,
                        generation: restoreGeneration
                    });
                    return { restored: false, stale: true, reason: 'superseded' };
                }
                if (!resp.ok) {
                    if (resp.status === 403 || resp.status === 404) {
                        clearActiveGameHint('server-no-active-game');
                    } else if (opts.clearOnFailure === true) {
                        clearActiveGameHint('active-game-verification-failed', {
                            username: username,
                            verified: false
                        });
                    }
                    trace('active-game:restore-no-game', {
                        status: resp.status || 0,
                        reason: reason || ''
                    });
                    return { restored: false, status: resp.status || 0 };
                }
                const text = await resp.text();
                if (!isActiveGameRestoreCurrent(restoreGeneration, username, restoreSessionEpoch)) {
                    trace('active-game:restore-stale', {
                        phase: 'body',
                        reason: reason || '',
                        username: username,
                        generation: restoreGeneration
                    });
                    return { restored: false, stale: true, reason: 'superseded' };
                }
                const info = parseGameInfoResponse(text);
                const gameName = String(info.name || '').trim().toLowerCase();
                const serverSessionEpoch = normalizeSessionEpoch(info.sessionepoch);
                if (restoreSessionEpoch && serverSessionEpoch && serverSessionEpoch !== restoreSessionEpoch) {
                    trace('active-game:restore-stale', {
                        phase: 'server-epoch',
                        reason: reason || '',
                        expectedSessionEpoch: restoreSessionEpoch,
                        serverSessionEpoch: serverSessionEpoch
                    });
                    return { restored: false, stale: true, reason: 'server-epoch-mismatch' };
                }
                if (!gameName) {
                    clearActiveGameHint('missing-game-name');
                    return { restored: false, status: 200 };
                }
                applyRestoredActiveGame(username, gameName, info, {
                    source: 'server',
                    transport: 'server-read',
                    reason: reason || '',
                    sessionEpoch: restoreSessionEpoch
                });
                trace('active-game:restore-done', {
                    gameName: gameName,
                    transport: 'server-read',
                    reason: reason || ''
                });
                return { restored: true, gameName: gameName, transport: 'server-read' };
            } catch (e) {
                if (
                    opts.clearOnFailure === true &&
                    isActiveGameRestoreCurrent(restoreGeneration, username, restoreSessionEpoch)
                ) {
                    clearActiveGameHint('active-game-verification-error', {
                        username: username,
                        verified: false
                    });
                }
                trace('active-game:restore-error', {
                    reason: reason || '',
                    message: e && e.message ? e.message : String(e || '')
                });
                return { restored: false, error: e && e.message ? e.message : String(e || '') };
            } finally {
                if (abortTimer) clearTimeout(abortTimer);
                if (activeGameRestorePromise === restorePromise) {
                    activeGameRestorePromise = null;
                }
            }
        })();
        activeGameRestorePromise = restorePromise;
        return restorePromise;
    }

    function scheduleActiveGameRestore(reason, options) {
        const scheduledOptions = Object.assign({
            timeoutMs: ACTIVE_GAME_BACKGROUND_RESTORE_TIMEOUT_MS
        }, options || {});
        setTimeout(function () {
            restoreActiveGame(reason || 'scheduled', scheduledOptions).catch(function () { });
        }, 0);
    }

    function stopSessionRolePolling() {
        if (sessionRolePollTimer) {
            clearTimeout(sessionRolePollTimer);
            sessionRolePollTimer = null;
        }
        sessionRolePollInFlight = false;
    }

    function scheduleNextSessionRolePoll(delayMs) {
        if (!isLoggedIn || isOfflineMode) return;
        const nextDelay = Math.max(5000, Number(delayMs) || SESSION_ROLE_POLL_BASE_MS);
        if (sessionRolePollTimer) {
            clearTimeout(sessionRolePollTimer);
        }
        sessionRolePollTimer = setTimeout(async () => {
            if (!isLoggedIn || isOfflineMode || loginModalOpen) {
                scheduleNextSessionRolePoll(SESSION_ROLE_POLL_BASE_MS);
                return;
            }
            if (sessionRolePollInFlight) {
                scheduleNextSessionRolePoll(SESSION_ROLE_POLL_BASE_MS);
                return;
            }

            sessionRolePollInFlight = true;
            try {
                trace('role-poll:start', {
                    failureCount: sessionRolePollFailureCount
                });
                const session = await checkSession();
                if (!session.valid) {
                    const recovered = await tryRecoverRememberedSession('role-poll-invalid');
                    if (recovered && recovered.success) {
                        sessionRolePollFailureCount = 0;
                        trace('role-poll:recovered', {});
                        scheduleNextSessionRolePoll(SESSION_ROLE_POLL_BASE_MS);
                        return;
                    }
                    sessionRolePollFailureCount = Math.min(sessionRolePollFailureCount + 1, 5);
                    trace('role-poll:invalid', {
                        failureCount: sessionRolePollFailureCount
                    });
                    scheduleNextSessionRolePoll(Math.min(SESSION_ROLE_POLL_MAX_MS, SESSION_ROLE_POLL_BASE_MS * Math.pow(2, sessionRolePollFailureCount)));
                    return;
                }

                sessionRolePollFailureCount = 0;
                const nextUsername = session.username || currentUsername;
                const roleChanged = session.isGM !== isGMUser;
                const sessionRoleChanged = (session.role || '') !== currentSessionRole;
                const accountGMChanged = (session.accountGM || '') !== currentAccountGMFlag;
                const userChanged = !!nextUsername && nextUsername !== currentUsername;
                if (roleChanged || sessionRoleChanged || accountGMChanged || userChanged) {
                    setLoginState(true, nextUsername, session.isGM, session.role || '', session.accountGM || '', session.displayName || nextUsername || '');
                }
                const activeGame = getActiveGameState();
                const activeGameUser = String(activeGame.username || '').trim().toLowerCase();
                const sessionUser = String(
                    normalizeLoginUsername(currentUsername, isGMUser) || currentUsername || ''
                ).trim().toLowerCase();
                if (activeGame.verified !== true || !activeGameUser || activeGameUser !== sessionUser) {
                    scheduleActiveGameRestore('role-poll-unverified', { force: true });
                }
                trace('role-poll:done', {
                    changed: !!(roleChanged || sessionRoleChanged || accountGMChanged || userChanged),
                    activeGameVerified: activeGame.verified === true && activeGameUser === sessionUser
                });
                scheduleNextSessionRolePoll(SESSION_ROLE_POLL_BASE_MS);
            } catch (e) {
                sessionRolePollFailureCount = Math.min(sessionRolePollFailureCount + 1, 5);
                trace('role-poll:error', {
                    failureCount: sessionRolePollFailureCount,
                    error: e && e.message ? e.message : String(e || 'unknown')
                });
                scheduleNextSessionRolePoll(Math.min(SESSION_ROLE_POLL_MAX_MS, SESSION_ROLE_POLL_BASE_MS * Math.pow(2, sessionRolePollFailureCount)));
            } finally {
                sessionRolePollInFlight = false;
            }
        }, nextDelay);
    }

    function startSessionRolePolling() {
        stopSessionRolePolling();
        sessionRolePollFailureCount = 0;
        scheduleNextSessionRolePoll(SESSION_ROLE_POLL_BASE_MS);
    }

    /**
     * Attempt to login with credentials (player mode)
     * @param {string} username
     * @param {string} password
     * @returns {Promise<{success: boolean, isGM: boolean, error?: string}>}
     */
    async function login(username, password, options = {}) {
        try {
            const url = getLoginServerURL() + `?kom=LOGIN&tid=${Date.now()}`;
            const rememberDevice = !!options.rememberDevice;
            const deviceLabel = String(options.deviceLabel || '').trim();
            const response = await fetch(url, {
                method: 'POST',
                mode: 'cors',
                credentials: 'include',
                headers: {
                    'X-TSim-Request': '1', 'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    username,
                    password,
                    rememberDevice,
                    deviceLabel: deviceLabel || undefined
                })
            });

            const responseJourneyId = String(response.headers.get('X-TSim-Journey-Id') || '').trim();
            if (responseJourneyId) setJourneyId(responseJourneyId);

            const text = await response.text();

            if (response.ok) {
                const parsedLogin = parseSessionStateResponse(text);
                let isGM = parsedLogin.valid ? !!parsedLogin.isGM : (text === 'SL' || text === 'GM');
                let sessionRole = parsedLogin.valid ? (parsedLogin.role || '') : '';
                let accountGM = parsedLogin.valid ? (parsedLogin.accountGM || '') : '';

                // Some roles (like Game GM) are resolved via CHECKSESSION.
                if (!isGM) {
                    const session = await checkSession();
                    if (session.valid && session.isGM) {
                        isGM = true;
                        sessionRole = session.role || sessionRole;
                        accountGM = session.accountGM || accountGM;
                    }
                }

                // If logged in as GM on player port, also establish session on keeper port
                // This ensures API calls to keeper port will work
                if (isGM && !isKeeperMode()) {
                    await establishKeeperSession(username, password, {
                        rememberDevice,
                        deviceLabel: deviceLabel
                    });
                }

                // Immediately store username to localStorage (extra insurance before setLoginState)
                const serverUsername = parsedLogin.valid ? (parsedLogin.username || '') : '';
                const normalizedLogin = normalizeLoginUsername(serverUsername || username, isGM) || (username && username.trim());
                if (normalizedLogin && normalizedLogin.trim()) {
                    appStorage.setItem('coc_login_username', normalizedLogin.trim());
                    setStoredUsernameHint(normalizedLogin.trim());
                }

                if (rememberDevice && normalizedLogin) {
                    storeRememberedDevice(normalizedLogin, { deviceLabel: deviceLabel });
                    await storeCredentials(normalizedLogin, password);
                    appStorage.setItem(STORAGE_KEY_REMEMBER, 'true');
                } else if (!rememberDevice && options.clearRememberedDevice !== false) {
                    if (!preserveRememberedDeviceForUsername(normalizedLogin || username)) {
                        clearRememberedDevice(true);
                    }
                    clearStoredCredentials(true);
                }

                writeSessionPasswordSecretRecord((typeof password === 'string') ? password : '', normalizedLogin || username);
                setLoginState(true, normalizedLogin || username, isGM, sessionRole, accountGM, parsedLogin.displayName || normalizedLogin || username);
                void reportJourneyEvent('shell-ready', { outcome: 'ok' });
                return { success: true, isGM };
            } else {
                let error = 'Login failed';
                if (response.status === 401) {
                    error = text || 'Invalid username or password';
                } else if (response.status === 429) {
                    error = 'Too many failed attempts. Please wait 15 minutes.';
                } else if (response.status === 400) {
                    error = text || 'Missing username or password';
                }
                return { success: false, isGM: false, error };
            }
        } catch (e) {
            return { success: false, isGM: false, error: 'Connection error: ' + e.message };
        }
    }

    async function changePassword(oldPassword, newPassword) {
        if (!isLoggedIn || isOfflineMode) {
            return { success: false, error: 'You must be logged in to change the server password.' };
        }
        const currentPassword = String(oldPassword || '');
        const nextPassword = String(newPassword || '');
        if (!currentPassword || !nextPassword) {
            return { success: false, error: 'Current and new password are required.' };
        }
        try {
            const url = getLoginServerURL() + `?kom=CHANGEPASSWORD&tid=${Date.now()}`;
            const response = await fetch(url, {
                method: 'POST',
                mode: 'cors',
                credentials: 'include',
                headers: {
                    'X-TSim-Request': '1', 'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    oldPassword: currentPassword,
                    newPassword: nextPassword
                })
            });
            const text = await response.text();
            if (!response.ok) {
                return { success: false, error: text || 'Password change failed.' };
            }

            const username = currentUsername || getStoredUsername() || '';
            try {
                if (username) {
                    writeSessionPasswordSecretRecord(nextPassword, username);
                    const rememberedDevice = getRememberedDeviceEntry();
                    if (rememberedDevice && rememberedDevice.serverUsername === String(username || '').trim().toLowerCase()) {
                        await storeCredentials(username, nextPassword);
                        appStorage.setItem(STORAGE_KEY_REMEMBER, 'true');
                    }
                }
            } catch (localUpdateError) {
                pushLoginDebug('change-password:local-credential-update-failed', {
                    error: localUpdateError && localUpdateError.message ? localUpdateError.message : String(localUpdateError || 'unknown')
                });
            }

            return { success: true, message: text || 'Password changed.' };
        } catch (e) {
            return { success: false, error: 'Connection error: ' + (e && e.message ? e.message : String(e || 'unknown')) };
        }
    }

    function applyRefreshedSessionState(refreshed, rememberedDevice) {
        const refreshedUsername = String(refreshed && refreshed.username || '').trim().toLowerCase();
        if (rememberedDevice && rememberedDevice.serverUsername && refreshedUsername && refreshedUsername !== rememberedDevice.serverUsername) {
            return { success: false, mismatch: true };
        }
        if (refreshedUsername) {
            appStorage.setItem(STORAGE_KEY_USERNAME, refreshedUsername);
            setStoredUsernameHint(refreshedUsername);
            touchRememberedDeviceAutoLogin(refreshedUsername);
        }
        setLoginState(true, refreshed.username || '', !!refreshed.isGM, refreshed.role || '', refreshed.accountGM || '', refreshed.displayName || refreshed.username || '');
        return { success: true };
    }

    async function requestRefreshSession() {
        if (refreshSessionRequestPromise) {
            pushLoginDebug('refresh-session:deduped', {});
            return await refreshSessionRequestPromise;
        }
        refreshSessionRequestPromise = (async () => {
            try {
                pushLoginDebug('refresh-session:start', {});
                const retryDelays = [200, 500, 1000];
                for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
                    const url = getLoginServerURL() + `?kom=REFRESHSESSION&tid=${Date.now()}`;
                    const response = await fetch(url, {
                        method: 'POST',
                        mode: 'cors',
                        credentials: 'include',
                        headers: {
                            'X-TSim-Request': '1', 'Content-Type': 'application/json'
                        },
                        body: '{}'
                    });
                    const text = await response.text();
                    if (response.status === 409 && attempt < retryDelays.length) {
                        pushLoginDebug('refresh-session:concurrent-retry', {
                            attempt: attempt + 1,
                            delayMs: retryDelays[attempt]
                        });
                        await new Promise(resolve => setTimeout(resolve, retryDelays[attempt]));
                        continue;
                    }
                    if (!response.ok) {
                        pushLoginDebug('refresh-session:http-fail', {
                            status: response.status || 0,
                            body: String(text || '').slice(0, 160)
                        });
                        return {
                            success: false,
                            invalid: response.status === 401 || response.status === 403,
                            error: text || 'Session refresh failed'
                        };
                    }
                    const parsed = parseSessionStateResponse(text);
                    if (!parsed.valid) {
                        pushLoginDebug('refresh-session:invalid-body', {
                            body: String(text || '').slice(0, 160)
                        });
                        return { success: false, invalid: true, error: 'Session refresh failed' };
                    }
                    pushLoginDebug('refresh-session:success', {
                        username: String(parsed.username || '').trim().toLowerCase(),
                        isGM: !!parsed.isGM,
                        role: parsed.role || ''
                    });
                    return {
                        success: true,
                        username: normalizeLoginUsername(parsed.username || '', parsed.isGM) || parsed.username || '',
                        displayName: parsed.displayName || parsed.username || '',
                        isGM: !!parsed.isGM,
                        role: parsed.role || '',
                        accountGM: parsed.accountGM || ''
                    };
                }
                return { success: false, invalid: false, error: 'Session refresh retry exhausted' };
            } catch (e) {
                pushLoginDebug('refresh-session:error', {
                    error: e && e.message ? e.message : String(e || '')
                });
                return {
                    success: false,
                    invalid: false,
                    error: 'Connection error: ' + e.message
                };
            }
        })();
        try {
            return await refreshSessionRequestPromise;
        } finally {
            refreshSessionRequestPromise = null;
        }
    }

    async function refreshSession(options = {}) {
        try {
            const applyState = options.applyState !== false;
            const refreshed = await requestRefreshSession();
            if (applyState && refreshed.success) {
                const normalizedLogin = String(refreshed.username || '').trim().toLowerCase();
                if (normalizedLogin) {
                    appStorage.setItem(STORAGE_KEY_USERNAME, normalizedLogin);
                    setStoredUsernameHint(normalizedLogin);
                    touchRememberedDeviceAutoLogin(normalizedLogin);
                }
                setLoginState(true, refreshed.username || '', !!refreshed.isGM, refreshed.role || '', refreshed.accountGM || '', refreshed.displayName || refreshed.username || '');
            }
            return refreshed;
        } catch (e) {
            return {
                success: false,
                invalid: false,
                error: 'Connection error: ' + e.message
            };
        }
    }

    async function ensureSessionForReconnect(options = {}) {
        const applyState = options.applyState !== false;
        const existing = await checkSession();
        // A restart can finish between CHECKSESSION and REFRESHSESSION. A failed
        // connection is not evidence that the browser needs a new session.
        if (existing.unavailable) return { success: false, invalid: false, unavailable: true };
        if (!existing.valid) {
            return await refreshSession(options);
        }

        const username = normalizeLoginUsername(existing.username || currentUsername || '', existing.isGM)
            || existing.username
            || currentUsername
            || '';
        if (applyState) {
            setLoginState(
                true,
                username,
                !!existing.isGM,
                existing.role || '',
                existing.accountGM || '',
                existing.displayName || username
            );
        }
        pushLoginDebug('reconnect-session:still-valid', {
            username: String(username || '').trim().toLowerCase()
        });
        return {
            success: true,
            existing: true,
            username: username,
            displayName: existing.displayName || username,
            isGM: !!existing.isGM,
            role: existing.role || '',
            accountGM: existing.accountGM || ''
        };
    }

    async function reconcileRememberedDeviceAfterInvalidRefresh(rememberedDevice) {
        trace('remembered-device:invalid-refresh', {
            serverUsername: rememberedDevice && rememberedDevice.serverUsername ? rememberedDevice.serverUsername : ''
        });
        pushLoginDebug('remembered-device:invalid-reconcile', {
            serverUsername: rememberedDevice && rememberedDevice.serverUsername ? rememberedDevice.serverUsername : ''
        });
        await new Promise(resolve => setTimeout(resolve, REMEMBERED_DEVICE_INVALID_RETRY_DELAY_MS));

        const session = await checkSession();
        if (session && session.valid) {
            const username = normalizeLoginUsername(session.username || '', session.isGM)
                || normalizeLoginUsername(appStorage.getItem(STORAGE_KEY_USERNAME) || '', session.isGM)
                || '';
            const applied = applyRefreshedSessionState({
                username: username,
                isGM: !!session.isGM,
                role: session.role || '',
                accountGM: session.accountGM || ''
            }, rememberedDevice);
            if (applied.success) {
                trace('remembered-device:reconciled', { via: 'checkSession' });
                pushLoginDebug('remembered-device:reconciled', { via: 'checkSession' });
                return { success: true, attempted: true, reconciled: true };
            }
            await logout();
            clearRememberedDevice(true);
            return { success: false, attempted: true, mismatch: true };
        }

        const retried = await refreshSession({ applyState: false });
        if (retried.success) {
            const applied = applyRefreshedSessionState(retried, rememberedDevice);
            if (applied.success) {
                trace('remembered-device:reconciled', { via: 'retryRefresh' });
                pushLoginDebug('remembered-device:reconciled', { via: 'retryRefresh' });
                return { success: true, attempted: true, reconciled: true };
            }
            await logout();
            clearRememberedDevice(true);
            return { success: false, attempted: true, mismatch: true };
        }

        if (retried.invalid) {
            clearRememberedDevice(true);
        }
        return { success: false, attempted: true, invalid: !!retried.invalid, error: retried.error || '' };
    }

    async function tryRememberedDeviceLogin() {
        const rememberedDevice = getRememberedDeviceEntry();
        pushLoginDebug('remembered-device:attempt', {
            hasEntry: !!rememberedDevice,
            localUsername: getCurrentLocalUsername(),
            entryLocalUsername: rememberedDevice && rememberedDevice.localUsername ? rememberedDevice.localUsername : '',
            serverUsername: rememberedDevice && rememberedDevice.serverUsername ? rememberedDevice.serverUsername : ''
        });
        if (!canAttemptRememberedDeviceAutoLogin(rememberedDevice)) {
            return { success: false, attempted: false };
        }

        const refreshed = await refreshSession({ applyState: false });
        if (refreshed.success) {
            const applied = applyRefreshedSessionState(refreshed, rememberedDevice);
            if (!applied.success) {
                pushLoginDebug('remembered-device:mismatch', {
                    refreshedUsername: String(refreshed.username || '').trim().toLowerCase(),
                    expectedUsername: rememberedDevice && rememberedDevice.serverUsername ? rememberedDevice.serverUsername : ''
                });
                await logout();
                clearRememberedDevice(true);
                return { success: false, attempted: true, mismatch: true };
            }
            pushLoginDebug('remembered-device:success', {
                username: String(refreshed.username || '').trim().toLowerCase()
            });
            return { success: true, attempted: true };
        }

        if (refreshed.invalid) {
            pushLoginDebug('remembered-device:invalid', {
                error: refreshed.error || ''
            });
            return await reconcileRememberedDeviceAfterInvalidRefresh(rememberedDevice);
        }
        pushLoginDebug('remembered-device:failed', {
            invalid: !!refreshed.invalid,
            error: refreshed.error || ''
        });
        return { success: false, attempted: true, invalid: !!refreshed.invalid, error: refreshed.error || '' };
    }

    async function tryRecoverRememberedSession(reason) {
        const now = Date.now();
        if (sessionRecoveryPromise) {
            return await sessionRecoveryPromise;
        }
        if ((now - lastSessionRecoveryAt) < SESSION_RECOVERY_COOLDOWN_MS) {
            return { success: false, attempted: false, skipped: true };
        }
        lastSessionRecoveryAt = now;
        sessionRecoveryPromise = (async () => {
            trace('session-recovery:start', {
                reason: String(reason || '')
            });
            const recovered = await tryRememberedDeviceLogin();
            trace('session-recovery:done', {
                reason: String(reason || ''),
                success: !!recovered.success,
                attempted: !!recovered.attempted,
                invalid: !!recovered.invalid,
                mismatch: !!recovered.mismatch
            });
            return recovered;
        })();
        try {
            return await sessionRecoveryPromise;
        } finally {
            sessionRecoveryPromise = null;
        }
    }

    async function tryReconnectAutoRecovery(reason) {
        if (reconnectAutoRecoveryPromise) {
            return await reconnectAutoRecoveryPromise;
        }
        const rememberedDevice = getRememberedDeviceEntry();
        if (!rememberedDevice) {
            return { success: false, attempted: false, missingRememberedDevice: true };
        }
        const now = Date.now();
        if ((now - lastReconnectAutoRecoveryAt) < RECONNECT_AUTO_RECOVERY_COOLDOWN_MS) {
            return { success: false, attempted: false, skipped: true };
        }
        lastReconnectAutoRecoveryAt = now;
        reconnectAutoRecoveryPromise = (async () => {
            trace('reconnect-auto-recovery:start', {
                reason: String(reason || ''),
                offline: !!isOfflineMode,
                loggedIn: !!isLoggedIn
            });
            const recovered = await tryAutoConnect();
            trace('reconnect-auto-recovery:done', {
                reason: String(reason || ''),
                success: !!(recovered && recovered.success),
                offline: !!(recovered && recovered.offline)
            });
            return recovered;
        })();
        try {
            return await reconnectAutoRecoveryPromise;
        } finally {
            reconnectAutoRecoveryPromise = null;
        }
    }

    async function forgetRememberedDevice(options = {}) {
        const logoutCurrentSession = options && options.logoutCurrentSession === true;
        const wasLoggedIn = !!isLoggedIn;
        const rememberedDevice = getRememberedDeviceEntry();
        if (!rememberedDevice) {
            clearStoredCredentials(true);
            clearRememberedDevice(true);
            if (logoutCurrentSession && wasLoggedIn) {
                await logout();
            }
            updateLoginUI();
            return { success: true, message: 'No remembered device' };
        }

        try {
            const url = getLoginServerURL() + `?kom=FORGETDEVICE&tid=${Date.now()}`;
            const response = await fetch(url, {
                method: 'POST',
                mode: 'cors',
                credentials: 'include',
                headers: {
                    'X-TSim-Request': '1', 'Content-Type': 'application/json'
                },
                body: '{}'
            });
            const text = await response.text();
            if (!response.ok) {
                return {
                    success: false,
                    error: text || 'Failed to forget this device'
                };
            }

            clearStoredCredentials(true);
            clearRememberedDevice(true);
            if (logoutCurrentSession && wasLoggedIn) {
                await logout();
            }
            updateLoginUI();
            return {
                success: true,
                message: logoutCurrentSession && wasLoggedIn
                    ? 'Remembered device cleared and current session ended'
                    : (text || 'Remembered device cleared')
            };
        } catch (e) {
            return {
                success: false,
                error: 'Connection error: ' + (e && e.message ? e.message : String(e || 'unknown error'))
            };
        }
    }

    /**
     * Logout from server
     * @returns {Promise<boolean>}
     */
    async function logout() {
        try {
            // Active game is shared by every live session for this account.
            // GAMEEXIT is an explicit game action; logging out only ends this session.
            clearActiveGameHint('logout');
            const logoutUsername = normalizeLoginUsername(currentUsername || '', isGMUser) || String(currentUsername || '').trim() || 'unknown';
            // Use WebSocket if connected
            if (window.TSimWebSocket && window.TSimWebSocket.isConnected()) {
                // Tell server to logout (and also keeper port if GM on player port)
                const alsoKeeper = isGMUser && !isKeeperMode();
                window.TSimWebSocket.logout({ keeperPort: alsoKeeper });
            } else {
                // Fallback to HTTP
                const url = getLoginServerURL() + `?kom=LOGOUT&navn=${encodeURIComponent(logoutUsername)}&system=generelt&tid=${Date.now()}`;
                await fetch(url, {
                    method: 'POST',
                    headers: { 'X-TSim-Request': '1' },
                    mode: 'cors',
                    credentials: 'include'
                });

                if (isGMUser && !isKeeperMode()) {
                    const keeperURL = getKeeperLoginServerURL();
                    if (keeperURL) {
                        try {
                            await fetch(keeperURL + `?kom=LOGOUT&navn=${encodeURIComponent(logoutUsername)}&system=generelt&tid=${Date.now()}`, {
                                method: 'POST',
                                headers: { 'X-TSim-Request': '1' },
                                mode: 'cors',
                                credentials: 'include'
                            });
                        } catch (e) { }
                    }
                }
            }
        } catch (e) {
            // Logout error - continue anyway
        }

        // Clear local state regardless of server response
        setLoginState(false, null, false);
        updateStatusIcon();
        updateLoginUI();
        return true;
    }

    /**
     * Set login state
     */
    function setLoginState(loggedIn, username, isGM, role, accountGMFlag, displayName) {
        const rawUsername = normalizeLoginUsername(username, isGM);
        const previousSessionUsername = String(
            normalizeLoginUsername(currentUsername, isGMUser) || currentUsername || ''
        ).trim().toLowerCase();
        const nextSessionUsername = String(rawUsername || '').trim().toLowerCase();
        const activeGameSessionChanged =
            isLoggedIn !== loggedIn ||
            isOfflineMode ||
            previousSessionUsername !== nextSessionUsername;
        const nextDisplayName = loggedIn ? String(displayName || rawUsername || username || '').trim() : '';
        const nextRole = loggedIn ? (role || '').toString().trim().toUpperCase() : '';
        const nextAccountGMFlag = loggedIn ? (accountGMFlag || '').toString().trim() : '';
        const stateUnchanged =
            isLoggedIn === loggedIn &&
            isOfflineMode === false &&
            currentUsername === rawUsername &&
            currentDisplayName === nextDisplayName &&
            isGMUser === !!isGM &&
            currentSessionRole === nextRole &&
            currentAccountGMFlag === nextAccountGMFlag;

        if (stateUnchanged) {
            if (loggedIn) {
                startSessionRolePolling();
                scheduleActiveGameRestore('login-state-unchanged');
            } else {
                stopSessionRolePolling();
            }
            return;
        }

        isLoggedIn = loggedIn;
        currentUsername = rawUsername;
        currentDisplayName = nextDisplayName;
        isGMUser = isGM;
        currentSessionRole = nextRole;
        currentAccountGMFlag = nextAccountGMFlag;
        isOfflineMode = false;
        if (loggedIn && activeGameSessionChanged) {
            clearActiveGameHint('login-session-changed', {
                username: rawUsername || '',
                verified: false
            });
        }
        const isGameGM = isVerifiedActiveGameGM();

        // Store session state using literal keys
        if (loggedIn) {
            let chatE2eeSeed = '';
            const activeSessionPassword = getSessionPasswordSecretForUsername(rawUsername || username || '');
            if (activeSessionPassword) {
                chatE2eeSeed = buildDeterministicChatSessionSeed(rawUsername || username || '', activeSessionPassword);
                appStorage.setItem(STORAGE_KEY_CHAT_E2EE_SESSION_SEED, chatE2eeSeed);
            } else {
                chatE2eeSeed = ensureSessionChatE2eeSeed();
            }
            appStorage.setItem('coc_login_session', JSON.stringify({
                loggedIn: true,
                username: rawUsername,
                displayName: currentDisplayName,
                isGM,
                role: currentSessionRole,
                accountGM: currentAccountGMFlag,
                isGameGM: isGameGM,
                chatE2eeSeed: chatE2eeSeed || '',
                timestamp: Date.now()
            }));
            // Store username separately
            if (rawUsername) {
                appStorage.setItem('coc_login_username', rawUsername);
            }
        } else {
            writeSessionPasswordSecretRecord('', rawUsername || username || '');
            appStorage.removeItem('coc_login_session');
            appStorage.removeItem('coc_login_username');
            appStorage.removeItem(STORAGE_KEY_CHAT_E2EE_SESSION_SEED);
            clearActiveGameHint('logged-out');
        }

        // Update UI
        updateLoginUI();
        updateStatusIcon();

        trace('setLoginState', {
            loggedIn: !!loggedIn,
            username: rawUsername || '',
            role: currentSessionRole || '',
            offline: false
        });

        if (loggedIn &&
            window.vaultManager &&
            typeof window.vaultManager.attemptAutoUnlockFromLoginSecret === 'function') {
            window.vaultManager.attemptAutoUnlockFromLoginSecret('setLoginState').catch(function () { return false; });
        }

        // Dispatch event for other modules
        window.dispatchEvent(new CustomEvent('loginStateChanged', {
            detail: {
                loggedIn,
                username,
                displayName: currentDisplayName || rawUsername || '',
                isGM,
                role: currentSessionRole,
                accountGM: currentAccountGMFlag,
                isGameGM: isGameGM,
                offline: false
            }
        }));

        if (loggedIn && !isOfflineMode) {
            startSessionRolePolling();
            scheduleActiveGameRestore('login-state-changed');
        } else {
            stopSessionRolePolling();
        }
    }

    /**
     * Set offline mode
     */
    function setOfflineMode() {
        if (isOfflineMode && !isLoggedIn) {
            stopSessionRolePolling();
            return;
        }
        writeSessionPasswordSecretRecord('', currentUsername || '');
        isLoggedIn = false;
        isOfflineMode = true;
        currentUsername = null;
        currentDisplayName = '';
        isGMUser = false;
        currentSessionRole = '';
        currentAccountGMFlag = '';
        stopSessionRolePolling();
        appStorage.removeItem(STORAGE_KEY_CHAT_E2EE_SESSION_SEED);
        clearActiveGameHint('offline');

        trace('setOfflineMode');

        updateLoginUI();
        updateStatusIcon();

        window.dispatchEvent(new CustomEvent('loginStateChanged', {
            detail: {
                loggedIn: false,
                username: null,
                isGM: false,
                role: '',
                accountGM: '',
                isGameGM: false,
                offline: true
            }
        }));
    }

    /**
     * Store credentials if user opted in
     */
    async function storeCredentials(username, password) {
        const cleanUsername = String(username || '').trim();
        const cleanPassword = String(password || '');
        const scope = getLocalCredentialScope();
        const encryptedEntry = await encryptRememberedCredentials(cleanUsername, cleanPassword, scope);
        const credentialMap = readSecureCredentialMap();
        credentialMap.entries[scope] = encryptedEntry;
        writeSecureCredentialMap(credentialMap);
        appStorage.setItem(STORAGE_KEY_REMEMBER, 'true');
        appStorage.removeItem(STORAGE_KEY_PASSWORD);
        setStoredUsernameHint(cleanUsername);
        rememberedCredentialsCache = { username: cleanUsername, password: cleanPassword };
        rememberedCredentialsCacheScope = scope;
    }

    /**
     * Get stored credentials
     * @returns {{username: string, password: string} | null}
     */
    async function getStoredCredentials() {
        const remember = appStorage.getItem(STORAGE_KEY_REMEMBER);
        if (remember !== 'true') {
            rememberedCredentialsCache = null;
            rememberedCredentialsCacheScope = '';
            return null;
        }
        const scope = getLocalCredentialScope();
        if (rememberedCredentialsCache && rememberedCredentialsCacheScope === scope) {
            return rememberedCredentialsCache;
        }

        let credentialMap = readSecureCredentialMap();
        let entry = credentialMap.entries[scope] || null;
        if (!entry) {
            rememberedCredentialsCache = null;
            rememberedCredentialsCacheScope = scope;
            return null;
        }

        try {
            const decrypted = await decryptRememberedCredentials(entry, scope);
            if (!decrypted) return null;
            rememberedCredentialsCache = decrypted;
            rememberedCredentialsCacheScope = scope;
            return decrypted;
        } catch (e) {
            delete credentialMap.entries[scope];
            writeSecureCredentialMap(credentialMap);
            rememberedCredentialsCache = null;
            rememberedCredentialsCacheScope = scope;
            return null;
        }
    }

    function getStoredCredentialsSync() {
        const scope = getLocalCredentialScope();
        if (!rememberedCredentialsCache || rememberedCredentialsCacheScope !== scope) return null;
        return rememberedCredentialsCache;
    }

    function generateSessionChatE2eeSeed() {
        try {
            if (window.crypto && window.crypto.getRandomValues) {
                const bytes = new Uint8Array(24);
                window.crypto.getRandomValues(bytes);
                let binary = '';
                for (let i = 0; i < bytes.length; i++) {
                    binary += String.fromCharCode(bytes[i]);
                }
                return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
            }
        } catch (e) {
            // fall through to non-crypto fallback
        }
        return `seed_${Date.now()}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
    }

    function ensureSessionChatE2eeSeed() {
        if (!isLoggedIn) return '';
        try {
            const existing = String(appStorage.getItem(STORAGE_KEY_CHAT_E2EE_SESSION_SEED) || '').trim();
            if (existing) return existing;
            const created = generateSessionChatE2eeSeed();
            appStorage.setItem(STORAGE_KEY_CHAT_E2EE_SESSION_SEED, created);
            return created;
        } catch (e) {
            return '';
        }
    }

    function buildDeterministicChatSessionSeed(username, password) {
        const hostTag = (window.location && window.location.host) ? String(window.location.host).toLowerCase() : 'local';
        const userTag = (normalizeLoginUsername(username, isGMUser) || String(username || '').trim() || 'unknown-user').toLowerCase();
        const material = `v1|${hostTag}|${userTag}|${String(password || '')}`;
        let hash = 2166136261;
        for (let i = 0; i < material.length; i++) {
            hash ^= material.charCodeAt(i);
            hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
        }
        return `pwseed_${(hash >>> 0).toString(16)}_${material.length}`;
    }

    /**
     * Build seed material for chat E2EE login-key mode.
     * Priority:
     * 1) Stable per-login-session seed (deterministic when password is known)
     * 2) In-memory login password from current login flow
     * 3) Legacy fallback for already logged-in sessions
     * @returns {{seed: string, source: string, username: string} | null}
     */
    function getChatE2eeSeed() {
        let username = normalizeLoginUsername(currentUsername, isGMUser) || '';
        let password = '';
        let source = '';
        const hostTag = (window.location && window.location.host) ? String(window.location.host).toLowerCase() : 'local';

        if (!username) {
            try {
                const storedUser = appStorage.getItem(STORAGE_KEY_USERNAME);
                const normalizedStored = normalizeLoginUsername(storedUser, isGMUser);
                if (normalizedStored) username = normalizedStored;
            } catch (e) { /* ignore */ }
        }

        if (!username) {
            try {
                const rawSession = appStorage.getItem(STORAGE_KEY_SESSION);
                if (rawSession) {
                    const parsedSession = JSON.parse(rawSession);
                    const normalizedSessionUser = normalizeLoginUsername(parsedSession && parsedSession.username, isGMUser);
                    if (normalizedSessionUser) username = normalizedSessionUser;
                }
            } catch (e) { /* ignore */ }
        }

        if (isLoggedIn) {
            const sessionSeed = ensureSessionChatE2eeSeed();
            if (sessionSeed) {
                const fallbackUser = username || 'unknown-user';
                return {
                    seed: `login-session:${hostTag}:${fallbackUser}:${sessionSeed}`,
                    source: 'session-seed',
                    username: username || ''
                };
            }
        }

        const activeSessionPassword = getSessionPasswordSecretForUsername(username || '');
        if (activeSessionPassword) {
            password = activeSessionPassword;
            source = 'session';
        }

        if (!password) {
            if (!isLoggedIn) return null;
            const browserTag = (typeof window.getBrowserTag === 'function')
                ? String(window.getBrowserTag() || '').trim()
                : String(appStorage.getItem('dice_browser_tag') || '').trim();
            const fallbackUser = username || 'unknown-user';
            const fallbackTag = browserTag || 'unknown-browser';
            return {
                seed: `login-fallback:${hostTag}:${fallbackUser}:${fallbackTag}`,
                source: 'session-fallback',
                username: username || ''
            };
        }

        return {
            seed: `login:${hostTag}:${password}`,
            source,
            username: username || ''
        };
    }

    async function getStorageSecretInfo(options) {
        var opts = options || {};
        var username = normalizeLoginUsername(currentUsername, isGMUser) || '';
        var password = '';
        var source = '';

        if (!username) {
            try {
                username = normalizeLoginUsername(appStorage.getItem(STORAGE_KEY_USERNAME), isGMUser) || '';
            } catch (e) { /* ignore */ }
        }

        const activeSessionPassword = getSessionPasswordSecretForUsername(username || '');
        if (activeSessionPassword) {
            password = activeSessionPassword;
            source = 'session';
        }

        if (!password) {
            try {
                var stored = await getStoredCredentials();
                if (stored && stored.password) {
                    var normalizedStoredUser = normalizeLoginUsername(stored.username, isGMUser) || '';
                    if (!username || !normalizedStoredUser || normalizedStoredUser === username) {
                        password = stored.password;
                        if (!username) username = normalizedStoredUser;
                        source = 'remembered';
                    }
                }
            } catch (eStored) { /* ignore */ }
        }

        if (!password) {
            try {
                if (window.userManager && typeof window.userManager.getRecentLocalAuthSecret === 'function') {
                    var localSecretInfo = window.userManager.getRecentLocalAuthSecret();
                    if (localSecretInfo && localSecretInfo.secret) {
                        var normalizedLocalUser = normalizeLoginUsername(localSecretInfo.username, isGMUser) || '';
                        if (!username || !normalizedLocalUser || normalizedLocalUser === username) {
                            password = String(localSecretInfo.secret || '');
                            if (!username) username = normalizedLocalUser;
                            source = 'local-session';
                        }
                    }
                }
            } catch (eLocalSecret) { /* ignore */ }
        }

        var canPromptForSecret = !!opts.promptIfMissing;
        if (canPromptForSecret && !opts.allowBeforeLogin && !isLoggedIn) {
            canPromptForSecret = false;
        }
        if (canPromptForSecret && shouldSuppressSensitivePrompts()) {
            canPromptForSecret = false;
        }

        if (!password && canPromptForSecret && typeof window.showVaultPasswordDialog === 'function') {
            pushVaultPromptDebug({
                kind: 'prompt-open',
                title: String(opts.title || 'Re-enter Password'),
                username: username || currentUsername || '',
                operation: String(opts.operation || '').trim(),
                path: String(opts.path || opts.root || '').trim(),
                appId: String(opts.appId || '').trim(),
                mimeType: String(opts.mimeType || '').trim(),
                debugSource: String(opts.debugSource || '').trim(),
                promptIfMissing: !!opts.promptIfMissing,
                allowBeforeLogin: !!opts.allowBeforeLogin,
                isLoggedIn: !!isLoggedIn
            });
            var prompted = await window.showVaultPasswordDialog(opts.title || 'Re-enter Password');
            if (prompted) {
                password = prompted;
                source = 'prompt';
                if (isLoggedIn) {
                    writeSessionPasswordSecretRecord(String(prompted || ''), username || currentUsername || '');
                }
            }
        }

        if (!username || !password) return null;
        return {
            username: username || '',
            secret: String(password || ''),
            source: source || 'unknown'
        };
    }

    /**
     * Clear stored credentials
     * @param {boolean} clearRememberPreference - If true, also clears the "remember me" preference
     */
    function clearStoredCredentials(clearRememberPreference = false) {
        const scope = getLocalCredentialScope();
        const credentialMap = readSecureCredentialMap();
        if (credentialMap.entries[scope]) {
            delete credentialMap.entries[scope];
            writeSecureCredentialMap(credentialMap);
        }
        appStorage.removeItem(STORAGE_KEY_PASSWORD);
        rememberedCredentialsCache = null;
        rememberedCredentialsCacheScope = scope;
        if (clearRememberPreference) {
            appStorage.removeItem(STORAGE_KEY_REMEMBER);
        }
        // Note: Username is kept for convenience (pre-fills login form)
    }

    /**
     * Get stored username (for pre-filling login form)
     */
    function getStoredUsername() {
        const scope = getLocalCredentialScope();
        const lastUsernameMap = readLastUsernameMap();
        const username = String(lastUsernameMap.entries[scope] || appStorage.getItem(STORAGE_KEY_USERNAME) || '').trim();
        // Return null for empty/invalid values
        if (!username || username === 'null' || username === 'Null' || username.trim() === '') {
            return null;
        }
        return username;
    }

    /**
     * Update login status icon
     */
    function updateStatusIcon() {
        const icon = document.getElementById('loginStatusIcon');
        if (!icon) return;

        // Check effective keeper mode (port OR logged in as GM)
        const effectiveKeeperMode = isKeeperMode() || isGMUser;

        if (isOfflineMode) {
            icon.className = 'login-status-icon offline';
            icon.title = 'Working offline - click to connect';
            icon.innerHTML = ICON_OFFLINE;
        } else if (isLoggedIn) {
            icon.className = 'login-status-icon logged-in';
            // Try to get username from multiple sources (using literal key strings)
            let displayUsername = currentUsername;

            // Fallback 1: Try reading username key directly with literal string
            if (!displayUsername || displayUsername === 'null' || displayUsername === 'Null') {
                try {
                    const stored = appStorage.getItem('coc_login_username');
                    if (stored && stored !== 'null' && stored !== 'Null' && stored.trim()) {
                        displayUsername = stored;
                    }
                } catch (e) { /* ignore */ }
            }

            // Fallback 2: Try reading session directly with literal string
            if (!displayUsername || displayUsername === 'null' || displayUsername === 'Null') {
                try {
                    const session = appStorage.getItem('coc_login_session');
                    if (session) {
                        const parsed = JSON.parse(session);
                        if (parsed.username && parsed.username !== 'null' && parsed.username !== 'Null') {
                            displayUsername = parsed.username;
                        }
                    }
                } catch (e) { /* ignore */ }
            }

            // Validate username for display
            const validUsername = displayUsername &&
                displayUsername !== 'null' &&
                displayUsername !== 'Null' &&
                displayUsername !== 'undefined' &&
                String(displayUsername).trim() !== '';
            const userInfo = validUsername ? ` as ${displayUsername}` : '';
            const gmInfo = isGMUser ? ' (GM)' : '';
            const keeperInfo = effectiveKeeperMode ? ' [Keeper]' : '';
            icon.title = `Logged in${userInfo}${gmInfo}${keeperInfo} - click to logout`;
            icon.innerHTML = effectiveKeeperMode ? ICON_KEEPER : ICON_LOGGED_IN;
        } else {
            icon.className = 'login-status-icon logged-out';
            icon.title = 'Not logged in - click to login';
            icon.innerHTML = ICON_LOGGED_OUT;
        }
    }

    /**
     * Update UI elements based on login state
     */
    function bindLoginMenuButtons() {
        document.querySelectorAll('#menuLogout').forEach((button) => {
            if (!button || button.dataset.loginBindingAttached === 'true') return;
            button.dataset.loginBindingAttached = 'true';
            button.addEventListener('click', async (event) => {
                pushLoginDebug('menuLogout:direct-click');
                event.preventDefault();
                event.stopPropagation();
                await handleLogoutClick();
            });
        });
    }

    function watchLoginMenuButtons() {
        if (window.__vellumLoginMenuObserverAttached) return;
        window.__vellumLoginMenuObserverAttached = true;
        const attach = () => bindLoginMenuButtons();
        if (document.body && typeof MutationObserver === 'function') {
            const observer = new MutationObserver(() => attach());
            observer.observe(document.body, { childList: true, subtree: true });
            attach();
        } else {
            setTimeout(attach, 0);
        }
    }

    function updateLoginUI() {
        // Update login/logout menu item text and visibility
        const loginLogoutMenuItems = document.querySelectorAll('#menuLogout');
        var loginIconPath = (typeof window.getSystemIconPath === 'function') ? window.getSystemIconPath('login') : 'icons/menu/login.svg';
        loginLogoutMenuItems.forEach((loginLogoutMenuItem) => {
            if (!loginLogoutMenuItem) return;
            loginLogoutMenuItem.style.display = 'block';
            if (isLoggedIn) {
                loginLogoutMenuItem.innerHTML = '<span class="menu-option-content"><img class="menu-icon" src="' + loginIconPath + '" alt="">Logout</span>';
                loginLogoutMenuItem.title = 'Logout from server';
            } else {
                loginLogoutMenuItem.innerHTML = '<span class="menu-option-content"><img class="menu-icon" src="' + loginIconPath + '" alt="">Login</span>';
                loginLogoutMenuItem.title = 'Login to server';
            }
        });
        bindLoginMenuButtons();
        watchLoginMenuButtons();
    }

    // Track if login modal is currently open to prevent duplicates
    let loginModalOpen = false;
    let loginModalResolver = null;

    function openLoginModalDeferred(reason) {
        pushLoginDebug('openLoginModalDeferred', {
            reason: reason || ''
        });
        return new Promise((resolve) => {
            setTimeout(() => {
                showLoginModal().then(resolve);
            }, 0);
        });
    }

    /**
     * Show login modal (player mode only)
     * @returns {Promise<{success: boolean, offline: boolean}>}
     */
    function showLoginModal() {
        pushLoginDebug('showLoginModal:enter', {
            loginModalOpen: !!loginModalOpen,
            isLoggedIn: !!isLoggedIn,
            isOfflineMode: !!isOfflineMode
        });
        const activeModal = document.querySelector('.login-modal-overlay');
        if (loginModalOpen && !activeModal) {
            loginModalOpen = false;
            loginModalResolver = null;
            pushLoginDebug('showLoginModal:reset-stale-flag');
        }

        // If modal is already open, return the existing promise
        if (loginModalOpen) {
            pushLoginDebug('showLoginModal:already-open');
            return new Promise((resolve) => {
                // Wait for the existing modal to resolve
                const checkInterval = setInterval(() => {
                    if (!loginModalOpen) {
                        clearInterval(checkInterval);
                        // Return the same result as the original modal
                        resolve({ success: isLoggedIn, offline: isOfflineMode });
                    }
                }, 100);
            });
        }

        loginModalOpen = true;

        return new Promise((resolve) => {
            loginModalResolver = resolve;

            // Remove any existing login modals first
            const existingModals = document.querySelectorAll('.login-modal-overlay');
            existingModals.forEach(modal => modal.remove());
            pushLoginDebug('showLoginModal:building', {
                removedExisting: existingModals.length
            });

            // Create modal HTML
            const overlay = document.createElement('div');
            overlay.className = 'login-modal-overlay';
            overlay.style.zIndex = '300000';
            overlay.innerHTML = `
                <div class="login-modal">
                    <div class="login-modal-header">
                        <span class="login-icon">${ICON_LOGIN_MODAL}</span>
                        <h3>Server Login</h3>
                    </div>
                    <div class="login-modal-body">
                        <div class="login-info">
                            <p>Connect to the dice server to enable multiplayer features.</p>
                        </div>
                        <div class="login-field">
                            <label for="loginUsername">Username</label>
                            <input type="text" id="loginUsername" class="login-input"
                                   placeholder="Enter username" autocomplete="username">
                        </div>
                        <div class="login-field">
                            <label for="loginPassword">Password</label>
                            <input type="password" id="loginPassword" class="login-input"
                                   placeholder="Enter password" autocomplete="current-password">
                        </div>
                        <div class="login-checkbox">
                            <label>
                                <input type="checkbox" id="loginRemember">
                                <span>Remember this device</span>
                            </label>
                        </div>
                        <div class="login-error" id="loginError" style="display: none;"></div>
                    </div>
                    <div class="login-modal-footer">
                        <button class="login-btn login-btn-secondary" id="loginForgetDeviceBtn" style="display: none;">
                            Forget Device
                        </button>
                        <button class="login-btn login-btn-secondary" id="loginOfflineBtn">
                            ${ICON_OFFLINE} Work Offline
                        </button>
                        <button class="login-btn login-btn-primary" id="loginSubmitBtn">
                            ${ICON_LOGGED_IN} Login
                        </button>
                    </div>
                </div>
            `;

            document.body.appendChild(overlay);
            pushLoginDebug('showLoginModal:appended', {
                overlaysInDom: document.querySelectorAll('.login-modal-overlay').length
            });

            // Get elements
            const usernameInput = overlay.querySelector('#loginUsername');
            const passwordInput = overlay.querySelector('#loginPassword');
            const rememberCheckbox = overlay.querySelector('#loginRemember');
            const errorDiv = overlay.querySelector('#loginError');
            const submitBtn = overlay.querySelector('#loginSubmitBtn');
            const forgetDeviceBtn = overlay.querySelector('#loginForgetDeviceBtn');
            const offlineBtn = overlay.querySelector('#loginOfflineBtn');

            // Show error
            function showError(message) {
                errorDiv.textContent = message;
                errorDiv.style.display = 'block';
            }

            // Hide error
            function hideError() {
                errorDiv.style.display = 'none';
            }

            // Close modal
            function closeModal() {
                pushLoginDebug('showLoginModal:close');
                loginModalOpen = false;  // Reset flag when closing
                overlay.classList.add('closing');
                setTimeout(() => {
                    if (overlay.parentNode) {
                        overlay.parentNode.removeChild(overlay);
                    }
                }, 200);
            }

            async function handleForgetDevice() {
                const rememberedDevice = getRememberedDeviceEntry();
                if (!rememberedDevice) {
                    forgetDeviceBtn.style.display = 'none';
                    return;
                }

                const confirmed = await (typeof showCustomConfirm === 'function'
                    ? showCustomConfirm(`Forget remembered login for "${rememberedDevice.serverUsername}" on this device?`, {
                        title: 'Forget Device',
                        type: 'warning',
                        confirmText: 'Forget',
                        cancelText: 'Cancel'
                    })
                    : confirm(`Forget remembered login for "${rememberedDevice.serverUsername}" on this device?`));

                if (!confirmed) return;

                forgetDeviceBtn.disabled = true;
                const result = await forgetRememberedDevice();
                forgetDeviceBtn.disabled = false;

                if (!result.success) {
                    showError(result.error || 'Failed to forget this device');
                    return;
                }

                rememberCheckbox.checked = false;
                forgetDeviceBtn.style.display = 'none';
                hideError();
                if (typeof showCustomAlert === 'function') {
                    showCustomAlert('This device is no longer remembered for automatic server login.', {
                        title: 'Device Forgotten',
                        type: 'success'
                    });
                }
            }

            // Handle login
            async function handleLogin() {
                const username = usernameInput.value.trim();
                const password = passwordInput.value;

                if (!username) {
                    showError('Please enter a username');
                    usernameInput.focus();
                    return;
                }

                if (!password) {
                    showError('Please enter a password');
                    passwordInput.focus();
                    return;
                }

                hideError();
                submitBtn.disabled = true;
                submitBtn.textContent = `${ICON_HOURGLASS} Logging in...`;

                const result = await login(username, password, {
                    rememberDevice: !!rememberCheckbox.checked
                });

                if (result.success) {
                    closeModal();
                    resolve({ success: true, offline: false });
                } else {
                    showError(result.error || 'Login failed');
                    submitBtn.disabled = false;
                    submitBtn.textContent = `${ICON_LOGGED_IN} Login`;
                    passwordInput.focus();
                    passwordInput.select();
                }
            }

            // Handle offline
            function handleOffline() {
                setOfflineMode();
                closeModal();
                resolve({ success: false, offline: true });
            }

            // Event listeners
            submitBtn.addEventListener('click', handleLogin);
            forgetDeviceBtn.addEventListener('click', handleForgetDevice);
            offlineBtn.addEventListener('click', handleOffline);

            // Enter key to submit
            passwordInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    handleLogin();
                }
            });

            usernameInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    passwordInput.focus();
                }
            });

            // Focus appropriately based on what's pre-filled
            (async function initializePrefill() {
                const rememberedDevice = getRememberedDeviceEntry();
                const storedUsername = getStoredUsername();

                if (rememberedDevice && rememberedDevice.serverUsername) {
                    usernameInput.value = rememberedDevice.serverUsername;
                    rememberCheckbox.checked = true;
                    forgetDeviceBtn.style.display = '';
                } else if (storedUsername) {
                    usernameInput.value = storedUsername;
                }

                if (appStorage.getItem(STORAGE_KEY_REMEMBER) === 'true') {
                    rememberCheckbox.checked = true;
                }

                setTimeout(() => {
                    if (usernameInput.value) {
                        passwordInput.focus();
                    } else {
                        usernameInput.focus();
                    }
                }, 100);
            })().catch(() => {
                setTimeout(() => usernameInput.focus(), 100);
            });
        });
    }

    /**
     * Initialize login on page load
     * - Keeper mode: Skip login modal, uses password field
     * - Player mode: Check session, try stored creds, or show modal
     * - If server unavailable: start offline silently
     * - When logged in as GM on player port, API calls use keeper port
     */
    async function initializeLogin() {
        trace('initialize:start');
        pushLoginDebug('initialize:start', {
            localScope: getLocalCredentialScope(),
            localUsername: getCurrentLocalUsername()
        });
        watchLoginMenuButtons();
        purgeLegacyRememberedPasswordData();
        // Create status icon if it doesn't exist
        createStatusIcon();

        // Both keeper and player modes now use login box
        // Check if server is available
        const serverAvailable = await isServerAvailable();
        pushLoginDebug('initialize:server-available', {
            available: !!serverAvailable
        });

        if (!serverAvailable) {
            setOfflineMode();
            trace('initialize:done', { offline: true });
            return { success: false, offline: true };
        }

        // Server is available - check for existing session
        const sessionCheck = await checkSession();
        pushLoginDebug('initialize:session-check', {
            valid: !!sessionCheck.valid,
            username: sessionCheck && sessionCheck.username ? String(sessionCheck.username).trim().toLowerCase() : ''
        });
        if (sessionCheck.valid) {
            // Use username from server response, fall back to stored username
            let username = sessionCheck.username;
            if (!username) {
                // Try to get from localStorage directly
                username = appStorage.getItem('coc_login_username');
            }
            if (!username) {
                // Try session storage
                try {
                    const sess = appStorage.getItem('coc_login_session');
                    if (sess) {
                        const parsed = JSON.parse(sess);
                        username = parsed.username;
                    }
                } catch (e) { /* ignore */ }
            }
            username = normalizeLoginUsername(username, sessionCheck.isGM) || username;
            if (username) {
                // Store the username for future use
                appStorage.setItem('coc_login_username', username);
                setStoredUsernameHint(username);
            }
            setLoginState(true, username, sessionCheck.isGM, sessionCheck.role || '', sessionCheck.accountGM || '', sessionCheck.displayName || username || '');
            trace('initialize:done', { session: true, username: username || '' });
            return { success: true, offline: false };
        }

        // No valid session - try remembered device refresh
        let remembered = await tryRememberedDeviceLogin();
        pushLoginDebug('initialize:remembered-result', {
            success: !!remembered.success,
            attempted: !!remembered.attempted,
            invalid: !!remembered.invalid,
            mismatch: !!remembered.mismatch,
            reconciled: !!remembered.reconciled
        });
        if (!remembered.success && !remembered.attempted) {
            await waitForLoginScopeReady();
            remembered = await tryRememberedDeviceLogin();
            pushLoginDebug('initialize:remembered-retry-result', {
                success: !!remembered.success,
                attempted: !!remembered.attempted,
                invalid: !!remembered.invalid,
                mismatch: !!remembered.mismatch,
                reconciled: !!remembered.reconciled
            });
        }
        if (remembered.success) {
            trace('initialize:done', { rememberedDevice: true });
            return { success: true, offline: false };
        }

        // No remembered device or active session - show login modal
        trace('initialize:show-modal');
        pushLoginDebug('initialize:show-modal', {});
        return await showLoginModal();
    }

    /**
     * Startup-safe login initialization.
     * Used by startup flows that may race (app.js and system-selection.js).
     */
    function initializeLoginStartupSafe() {
        if (startupLoginInitPromise) {
            return startupLoginInitPromise;
        }
        startupLoginInitPromise = initializeLogin();
        return startupLoginInitPromise;
    }

    window.addEventListener('wsFullySubscribed', function () {
        if (isLoggedIn) {
            scheduleActiveGameRestore('ws-fully-subscribed', { force: true });
            return;
        }
        ensureSessionForReconnect({ applyState: true }).then(function (result) {
            if (result && result.success) {
                scheduleActiveGameRestore('ws-session-recovered', { force: true });
                return;
            }
            if (getRememberedDeviceEntry()) {
                return tryReconnectAutoRecovery('wsFullySubscribed');
            }
            return false;
        }).catch(function () {
            if (getRememberedDeviceEntry()) {
                return tryReconnectAutoRecovery('wsFullySubscribed').catch(function () { return false; });
            }
            return false;
        });
    });

    window.addEventListener('localUserLogin', function () {
        if (!isLoggedIn || isOfflineMode) return;
        const activeGame = getActiveGameState();
        const activeGameUser = String(activeGame.username || '').trim().toLowerCase();
        const sessionUser = String(
            normalizeLoginUsername(currentUsername, isGMUser) || currentUsername || ''
        ).trim().toLowerCase();
        if (activeGame.verified === true && activeGameUser === sessionUser) {
            if (activeGame.gameName) {
                storeActiveGameHint(currentUsername, activeGame.gameName, {});
            } else {
                removeStoredActiveGameMarkers();
            }
            return;
        }
        clearActiveGameHint('local-storage-namespace-changed', {
            username: currentUsername || '',
            verified: false
        });
        scheduleActiveGameRestore('local-storage-namespace-changed', { force: true });
    });

    /**
     * Create the login status icon in the menu bar
     */
    function createStatusIcon() {
        // Check if icon already exists
        if (document.getElementById('loginStatusIcon')) {
            return;
        }

        // Find the status-icons container (right side of menu bar)
        const statusIcons = document.getElementById('statusIcons') || document.querySelector('.status-icons');
        if (!statusIcons) return;

        // Create the icon
        const icon = document.createElement('span');
        icon.id = 'loginStatusIcon';
        icon.className = 'login-status-icon';
        icon.innerHTML = ICON_LOGGED_OUT;
        icon.title = 'Login status';

        // Insert after the connection status icon, before the reload button
        const connectionIcon = document.getElementById('connectionWarningIcon');
        const reloadBtn = document.getElementById('toolbarReloadBtn');
        if (connectionIcon && connectionIcon.parentNode === statusIcons) {
            connectionIcon.after(icon);
        } else if (reloadBtn) {
            reloadBtn.before(icon);
        } else {
            statusIcons.appendChild(icon);
        }

        // Add click handler to show login modal (player mode only)
        icon.addEventListener('click', async () => {
            if (isKeeperMode()) {
                // Keeper mode - clicking does nothing special
                return;
            }

            if (isLoggedIn) {
                await handleLogoutClick();
            } else if (isOfflineMode) {
                // Offline - offer to try connecting
                const confirmed = await (typeof showCustomConfirm === 'function'
                    ? showCustomConfirm('You are working offline. Would you like to try connecting?', {
                        title: 'Connect',
                        type: 'info',
                        icon: ICON_OFFLINE,
                        confirmText: 'Connect',
                        cancelText: 'Stay Offline'
                    })
                    : confirm('You are working offline. Would you like to try connecting?'));

                if (confirmed) {
                    await initializeLogin();
                }
            } else {
                // Not logged in - show login modal
                await openLoginModalDeferred('status-icon');
            }
        });
    }

    /**
     * Handle login/logout menu click
     * Shows login modal if not logged in, performs logout if logged in
     * Works for both keeper and player modes (both use login box now)
     */
    async function handleLogoutClick() {
        pushLoginDebug('handleLogoutClick:enter', {
            isLoggedIn: !!isLoggedIn,
            isOfflineMode: !!isOfflineMode
        });
        if (!isLoggedIn) {
            // Not logged in - show login modal
            await openLoginModalDeferred('menu-login');
            return;
        }

        const rememberedDevice = getRememberedDeviceEntry();
        const logoutMessage = rememberedDevice
            ? 'Are you sure you want to logout?\n\nThis device will stay remembered until you choose "Forget Device".'
            : 'Are you sure you want to logout?';

        // Logged in - confirm logout
        const confirmed = await (typeof showCustomConfirm === 'function'
            ? showCustomConfirm(logoutMessage, {
                title: 'Logout',
                type: 'warning',
                icon: ICON_LOGOUT,
                confirmText: 'Logout',
                cancelText: 'Cancel'
            })
            : confirm(logoutMessage));

        if (confirmed) {
            await logout();

            if (rememberedDevice) {
                await openLoginModalDeferred('post-logout-remembered');
                return;
            }

            // Show notification that logout was successful
            if (typeof showCustomAlert === 'function') {
                showCustomAlert(
                    rememberedDevice
                        ? 'You have been logged out. This device is still remembered for automatic server login.'
                        : 'You have been logged out successfully.',
                    {
                        title: 'Logged Out',
                        type: 'success',
                        icon: ICON_WAVE
                    }
                );
            } else {
                alert(rememberedDevice
                    ? 'You have been logged out. This device is still remembered.'
                    : 'You have been logged out.');
            }
        }
    }

    /**
     * Silent auto-connect: tries session/stored creds without showing modal.
     * Used by OS user-manager after local login to auto-connect to server.
     */
    async function tryAutoConnect() {
        if (isLoggedIn) return { success: true };
        try {
            purgeLegacyRememberedPasswordData();
            var serverAvailable = await isServerAvailable();
            if (!serverAvailable) { setOfflineMode(); return { success: false, offline: true }; }
            var sessionCheck = await checkSession();
            if (sessionCheck.valid) {
                var username = sessionCheck.username || appStorage.getItem('coc_login_username');
                username = normalizeLoginUsername(username, sessionCheck.isGM) || username;
                if (username) setStoredUsernameHint(username);
                setLoginState(true, username, sessionCheck.isGM, sessionCheck.role || '', sessionCheck.accountGM || '', sessionCheck.displayName || username || '');
                return { success: true };
            }
            var remembered = await tryRememberedDeviceLogin();
            if (!remembered.success && !remembered.attempted) {
                await waitForLoginScopeReady();
                remembered = await tryRememberedDeviceLogin();
            }
            if (remembered.success) return { success: true };
            setOfflineMode();
            return { success: false, offline: true };
        } catch (e) {
            setOfflineMode();
            return { success: false, offline: true };
        }
    }

    function getSessionState() {
        return {
            loggedIn: !!isLoggedIn,
            offline: !!isOfflineMode,
            username: String(currentUsername || '').trim().toLowerCase(),
            displayName: String(currentDisplayName || currentUsername || '').trim(),
            loginUsername: String(currentUsername || '').trim().toLowerCase(),
            isGM: !!isGMUser,
            role: String(currentSessionRole || '').trim().toUpperCase(),
            accountGM: String(currentAccountGMFlag || '').trim(),
            isGameGM: isVerifiedActiveGameGM()
        };
    }

    function getRememberedDeviceState() {
        return getRememberedDeviceEntry();
    }

    // Expose API
    window.loginManager = {
        initialize: initializeLogin,
        initializeStartup: initializeLoginStartupSafe,
        login,
        changePassword,
        logout,
        showLoginModal,
        isLoggedIn: () => isLoggedIn,
        isOffline: () => isOfflineMode,
        isKeeper: () => isKeeperMode(),
        getUsername: () => currentUsername,
        getSessionState,
        getRememberedDeviceState,
        isGM: () => isGMUser,
        getRole: () => currentSessionRole,
        getAccountGM: () => currentAccountGMFlag,
        isGameGM: isVerifiedActiveGameGM,
        refreshSession,
        ensureSessionForReconnect,
        forgetRememberedDevice,
        getChatE2eeSeed,
        getStorageSecretInfo,
        shouldSuppressSensitivePrompts,
        handleLogoutClick,
        updateStatusIcon,
        tryAutoConnect,
        restoreActiveGame,
        confirmActiveGameContext,
        setActiveGameContext,
        publishActiveGameContext,
        getActiveGameState,
        getStoredActiveGameHint,
        getJourneyId: () => currentJourneyId,
        reportJourneyEvent,
        clearActiveGameHint
    };

    // Also expose individual functions for backward compatibility
    window.initializeLogin = initializeLogin;
    window.initializeLoginStartupSafe = initializeLoginStartupSafe;
    window.showLoginModal = showLoginModal;
    window.isUserLoggedIn = () => isLoggedIn;
    window.isOfflineMode = () => isOfflineMode;

})();

