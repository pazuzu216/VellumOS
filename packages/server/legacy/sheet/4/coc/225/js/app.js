// ================================================================

// V67 DOCTOR: "The Flag Gate"

// ================================================================



// Human release version and machine build identity are intentionally separate.
window.APP_VERSION = window.VELLUM_BUILD && window.VELLUM_BUILD.version
    ? window.VELLUM_BUILD.version
    : '2.25.21';
window.APP_BUILD_ID = window.VELLUM_BUILD && window.VELLUM_BUILD.id
    ? window.VELLUM_BUILD.id
    : 'development';
window.APP_BUILD_VERSION = window.VELLUM_BUILD && window.VELLUM_BUILD.buildVersion
    ? window.VELLUM_BUILD.buildVersion
    : 'build-' + window.APP_BUILD_ID;

function vellumAssetUrl(relativePath) {
    if (window.VELLUM_BUILD && typeof window.VELLUM_BUILD.assetUrl === 'function') {
        return window.VELLUM_BUILD.assetUrl(relativePath);
    }
    return relativePath;
}

window.__vellumTrace = window.__vellumTrace || (function () {
    const TRACE_KEY = '__vellumos_trace_v1';
    const TRACE_LIMIT = 120;
    const TRACE_MAX_CHARS = 128 * 1024;

    function persistenceBlocked() {
        if (typeof window.__vellumDisableLocalStorageDiagnostics === 'boolean') {
            return window.__vellumDisableLocalStorageDiagnostics;
        }
        try {
            const health = window.VellumStorageBootstrap && window.VellumStorageBootstrap.getStatus
                ? window.VellumStorageBootstrap.getStatus()
                : null;
            return !!(health && health.quotaExceeded && !health.writable);
        } catch (e) {
            return false;
        }
    }

    function getStore() {
        try {
            return window.localStorage || null;
        } catch (e) {
            return null;
        }
    }

    function read() {
        if (persistenceBlocked()) return [];
        const store = getStore();
        if (!store) return [];
        try {
            const raw = store.getItem(TRACE_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            return [];
        }
    }

    function write(entries) {
        if (persistenceBlocked()) return;
        const store = getStore();
        if (!store) return;
        let bounded = entries.slice(-TRACE_LIMIT);
        let serialized = JSON.stringify(bounded);
        while (serialized.length > TRACE_MAX_CHARS && bounded.length > 1) {
            bounded = bounded.slice(Math.max(1, Math.floor(bounded.length / 4)));
            serialized = JSON.stringify(bounded);
        }
        if (serialized.length > TRACE_MAX_CHARS) {
            const last = bounded[bounded.length - 1] || {};
            serialized = JSON.stringify([{
                ts: last.ts || Date.now(),
                iso: last.iso || new Date().toISOString(),
                area: String(last.area || 'app'),
                stage: String(last.stage || 'event'),
                detailsTruncated: true
            }]);
        }
        try {
            store.setItem(TRACE_KEY, serialized);
        } catch (e) {
            try { store.removeItem(TRACE_KEY); } catch (_) { }
            try {
                if (window.VellumStorageBootstrap && window.VellumStorageBootstrap.retry) {
                    window.VellumStorageBootstrap.retry();
                }
            } catch (_) { }
        }
    }

    function push(area, stage, details) {
        const entry = {
            ts: Date.now(),
            iso: new Date().toISOString(),
            area: String(area || 'app'),
            stage: String(stage || 'event')
        };
        if (details && typeof details === 'object') {
            Object.keys(details).forEach((key) => {
                entry[key] = details[key];
            });
        }
        const entries = read();
        entries.push(entry);
        write(entries);
        return entry;
    }

    function clear() {
        write([]);
        return true;
    }

    return {
        push: push,
        read: read,
        clear: clear
    };
})();

window.vellumDebug = window.vellumDebug || {
    getTrace: function () {
        return Promise.resolve(window.__vellumTrace ? window.__vellumTrace.read() : []);
    },
    clearTrace: function () {
        if (window.__vellumTrace) return window.__vellumTrace.clear();
        return false;
    }
};

try {
    if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
        window.__vellumTrace.push('app', 'script-load', {
            version: window.APP_VERSION || ''
        });
    }
} catch (e) { }

window.__vellumReloadControl = window.__vellumReloadControl || (function () {
    const RELOAD_STATE_KEY = 'coc_app_reload_state_v1';
    const BLOCKED_NOTICE_KEY = 'coc_app_reload_blocked_notice_v1';
    const DEFAULT_AUTO_RELOAD_THROTTLE_MS = 60000;

    function getStore() {
        try {
            return window.localStorage || null;
        } catch (e) {
            return null;
        }
    }

    function readJson(key) {
        const store = getStore();
        if (!store) return null;
        try {
            const raw = store.getItem(key);
            return raw ? JSON.parse(raw) : null;
        } catch (e) {
            return null;
        }
    }

    function writeJson(key, value) {
        const store = getStore();
        if (!store) return;
        try {
            store.setItem(key, JSON.stringify(value));
        } catch (e) { }
    }

    function removeKey(key) {
        const store = getStore();
        if (!store) return;
        try {
            store.removeItem(key);
        } catch (e) { }
    }

    function showBlockedNotice() {
        const notice = readJson(BLOCKED_NOTICE_KEY);
        if (!notice || !notice.reason) return;
        if ((Date.now() - (notice.at || 0)) > 120000) {
            removeKey(BLOCKED_NOTICE_KEY);
            return;
        }
        removeKey(BLOCKED_NOTICE_KEY);
        const render = () => {
            try {
                if (!document.body) return;
                const el = document.createElement('div');
                el.textContent = 'Auto-reload blocked: ' + notice.reason;
                el.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;' +
                    'max-width:420px;padding:10px 14px;border:1px solid #d9534f;border-radius:8px;' +
                    'background:#2a1616;color:#fff;font:12px/1.4 monospace;box-shadow:0 8px 24px rgba(0,0,0,.35);';
                document.body.appendChild(el);
                setTimeout(() => {
                    if (el && el.parentNode) el.parentNode.removeChild(el);
                }, 9000);
            } catch (e) { }
        };
        if (document.readyState === 'loading') {
            window.addEventListener('DOMContentLoaded', render, { once: true });
        } else {
            setTimeout(render, 400);
        }
    }

    function requestReload(reason, options) {
        const opts = options || {};
        const now = Date.now();
        const userInitiated = !!opts.userInitiated;
        const force = !!opts.force;
        const minIntervalMs = Math.max(1000, opts.minIntervalMs || DEFAULT_AUTO_RELOAD_THROTTLE_MS);
        if (window.__vellumBootLoopRecovery && window.__vellumBootLoopRecovery.active && !userInitiated && !force) {
            writeJson(BLOCKED_NOTICE_KEY, {
                reason: String(reason || 'unknown'),
                at: now,
                blockedBy: 'boot-loop-recovery'
            });
            return false;
        }
        const state = readJson(RELOAD_STATE_KEY) || {};
        if (!userInitiated && !force && state.lastAt && (now - state.lastAt) < minIntervalMs) {
            writeJson(BLOCKED_NOTICE_KEY, {
                reason: String(reason || 'unknown'),
                at: now,
                blockedBy: state.reason || 'recent reload'
            });
            return false;
        }
        writeJson(RELOAD_STATE_KEY, {
            reason: String(reason || 'unknown'),
            lastAt: now,
            userInitiated: userInitiated
        });
        if (typeof window.__vellumPerformReload === 'function') {
            window.__vellumCurrentReloadReason = String(reason || 'unknown');
            return window.__vellumPerformReload(reason);
        }
        window.location.reload();
        return true;
    }

    function requestNavigate(url, reason, options) {
        const opts = options || {};
        const now = Date.now();
        const userInitiated = !!opts.userInitiated;
        const force = !!opts.force;
        const minIntervalMs = Math.max(1000, opts.minIntervalMs || DEFAULT_AUTO_RELOAD_THROTTLE_MS);
        if (window.__vellumBootLoopRecovery && window.__vellumBootLoopRecovery.active && !userInitiated && !force) {
            writeJson(BLOCKED_NOTICE_KEY, {
                reason: String(reason || 'unknown'),
                at: now,
                blockedBy: 'boot-loop-recovery'
            });
            return false;
        }
        const state = readJson(RELOAD_STATE_KEY) || {};
        if (!userInitiated && !force && state.lastAt && (now - state.lastAt) < minIntervalMs) {
            writeJson(BLOCKED_NOTICE_KEY, {
                reason: String(reason || 'unknown'),
                at: now,
                blockedBy: state.reason || 'recent navigation'
            });
            return false;
        }
        writeJson(RELOAD_STATE_KEY, {
            reason: String(reason || 'unknown'),
            lastAt: now,
            userInitiated: userInitiated,
            target: String(url || '')
        });
        window.location.href = url;
        return true;
    }

    showBlockedNotice();

    return {
        requestReload,
        requestNavigate
    };
})();

window.__vellumTsimExit = window.__vellumTsimExit || (function () {
    const ENTRY_KEY = 'vellumos_tsim_entry_origin_v1';
    const CONTEXT_KEYS = ['server', 'mdvcversion', 'clienthash', 'navn', 'room', 'room_manifest'];
    const LAUNCH_TARGET_KEY = 'coc_login_launch_target';
    const LAUNCH_TARGET_BY_USER_KEY = 'coc_login_launch_target_by_user_v1';
    const LAUNCH_TARGET_MAP_COOKIE = 'coc_launch_target_map';

    function normalizeEntryOrigin(value) {
        const raw = String(value || '').trim().toLowerCase();
        if (raw === 'lobby' || raw === 'vtt') return 'lobby';
        if (raw === 'login' || raw === 'tsim-login' || raw === 'direct') return 'login';
        if (raw === 'standalone' || raw === 'local' || raw === 'offline') return 'standalone';
        return '';
    }

    function getLoginSessionState() {
        try {
            if (window.loginManager && typeof window.loginManager.getSessionState === 'function') {
                return window.loginManager.getSessionState() || null;
            }
        } catch (e) { }
        return null;
    }

    function isServerLoggedIn() {
        const session = getLoginSessionState();
        return !!(session && session.loggedIn && !session.offline);
    }

    function getSessionStore() {
        try {
            return window.sessionStorage || null;
        } catch (e) {
            return null;
        }
    }

    function getLocalStore() {
        try {
            return window.localStorage || null;
        } catch (e) {
            return null;
        }
    }

    function readCookie(name) {
        try {
            const prefix = String(name || '') + '=';
            const parts = String(document.cookie || '').split(';');
            for (let i = 0; i < parts.length; i++) {
                const pair = parts[i].trim();
                if (pair.indexOf(prefix) !== 0) continue;
                return decodeURIComponent(pair.substring(prefix.length));
            }
        } catch (e) { }
        return '';
    }

    function normalizeLaunchTarget(value) {
        const raw = String(value || '').trim().toLowerCase();
        if (raw === 'vellumos') return 'vellumos';
        if (raw === 'vtt' || raw === 'lobby') return 'vtt';
        return '';
    }

    function normalizeLoginKey(value) {
        return String(value || '').trim().toLowerCase();
    }

    function getCurrentTsimUsername() {
        try {
            if (window.loginManager && typeof window.loginManager.getSessionState === 'function') {
                const session = window.loginManager.getSessionState() || {};
                const sessionUser = normalizeLoginKey(session.username || session.loginUsername || '');
                if (sessionUser) return sessionUser;
            }
        } catch (e) { }
        try {
            if (window.loginManager && typeof window.loginManager.getUsername === 'function') {
                const loginUser = normalizeLoginKey(window.loginManager.getUsername());
                if (loginUser) return loginUser;
            }
        } catch (e2) { }
        const localStore = getLocalStore();
        if (localStore) {
            try {
                return normalizeLoginKey(localStore.getItem('coc_login_username'));
            } catch (e3) { }
        }
        return '';
    }

    function readLaunchTargetMap() {
        const result = {};
        const localStore = getLocalStore();
        if (localStore) {
            try {
                const rawLocal = localStore.getItem(LAUNCH_TARGET_BY_USER_KEY);
                if (rawLocal) {
                    const parsedLocal = JSON.parse(rawLocal);
                    if (parsedLocal && typeof parsedLocal === 'object') {
                        Object.keys(parsedLocal).forEach((key) => {
                            const userKey = normalizeLoginKey(key);
                            const target = normalizeLaunchTarget(parsedLocal[key]);
                            if (userKey && target) result[userKey] = target;
                        });
                    }
                }
            } catch (e) { }
        }
        try {
            const rawCookie = readCookie(LAUNCH_TARGET_MAP_COOKIE);
            if (rawCookie) {
                const parsedCookie = JSON.parse(rawCookie);
                if (parsedCookie && typeof parsedCookie === 'object') {
                    Object.keys(parsedCookie).forEach((key) => {
                        const userKey = normalizeLoginKey(key);
                        const target = normalizeLaunchTarget(parsedCookie[key]);
                        if (userKey && target && !result[userKey]) result[userKey] = target;
                    });
                }
            }
        } catch (e2) { }
        return result;
    }

    function readLaunchTargetPreference() {
        const currentUser = getCurrentTsimUsername();
        if (currentUser) {
            const byUser = readLaunchTargetMap();
            if (byUser[currentUser]) return byUser[currentUser];
        }

        const localStore = getLocalStore();
        if (localStore) {
            try {
                const launchTarget = normalizeLaunchTarget(localStore.getItem(LAUNCH_TARGET_KEY));
                if (launchTarget) return launchTarget;
            } catch (e) { }
        }
        return normalizeLaunchTarget(readCookie('coc_launch_target')) || 'vellumos';
    }

    function rememberEntryOrigin(origin) {
        const normalized = normalizeEntryOrigin(origin);
        if (!normalized) return '';
        const store = getSessionStore();
        if (store) {
            try {
                store.setItem(ENTRY_KEY, normalized);
            } catch (e) { }
        }
        return normalized;
    }

    function readUrlEntryOrigin() {
        try {
            const params = new URLSearchParams(window.location.search || '');
            return normalizeEntryOrigin(params.get('tsim_entry') || params.get('tsimEntry'));
        } catch (e) {
            return '';
        }
    }

    function inferEntryOriginFromReferrer() {
        try {
            if (!document.referrer) return '';
            const ref = new URL(document.referrer, window.location.href);
            if (ref.origin !== window.location.origin) return '';
            if (/^\/lobby\b/i.test(ref.pathname)) return 'lobby';
            if (ref.pathname === '/' || ref.pathname === '') return 'login';
        } catch (e) { }
        return '';
    }

    function getEntryOrigin() {
        const fromUrl = readUrlEntryOrigin();
        if (fromUrl) return rememberEntryOrigin(fromUrl);

        const store = getSessionStore();
        if (store) {
            try {
                const stored = normalizeEntryOrigin(store.getItem(ENTRY_KEY));
                if (stored === 'standalone' && !isServerLoggedIn()) return stored;
                if (stored && stored !== 'standalone' && isServerLoggedIn()) return stored;
            } catch (e) { }
        }

        const fromReferrer = inferEntryOriginFromReferrer();
        if (fromReferrer) return rememberEntryOrigin(fromReferrer);

        if (!isServerLoggedIn()) return rememberEntryOrigin('standalone');

        const launchPreference = readLaunchTargetPreference();
        return launchPreference === 'vtt' ? rememberEntryOrigin('lobby') : rememberEntryOrigin('login');
    }

    function appendCurrentLaunchContext(url) {
        try {
            const target = new URL(url, window.location.href);
            const current = new URLSearchParams(window.location.search || '');
            CONTEXT_KEYS.forEach((key) => {
                const value = String(current.get(key) || '').trim();
                if (value && !target.searchParams.has(key)) target.searchParams.set(key, value);
            });
            return target.toString();
        } catch (e) {
            return url;
        }
    }

    function buildExitPlan() {
        const origin = getEntryOrigin();
        const hasServerSession = isServerLoggedIn();
        const generalProfile = typeof window.isVellumFeatureEnabled === 'function'
            && !window.isVellumFeatureEnabled('vtt');
        if (generalProfile && hasServerSession) {
            return {
                origin: 'login',
                hasServerSession: true,
                logout: true,
                label: 'Exit to TSim Login',
                url: appendCurrentLaunchContext('/?loggedout=1'),
                prompt: 'Exit to TSim login?\n\nThis signs out of the current server session. Remembered device login will still be available.'
            };
        }
        if (origin === 'lobby') {
            return {
                origin: 'lobby',
                hasServerSession,
                logout: false,
                label: 'Return to VTT Lobby',
                url: appendCurrentLaunchContext('/lobby?launch=vtt'),
                prompt: 'Exit to TSim lobby?\n\nUnsaved changes will be kept in browser storage.'
            };
        }
        if (origin === 'login') {
            return {
                origin: 'login',
                hasServerSession,
                logout: hasServerSession,
                label: 'Exit to TSim Login',
                url: appendCurrentLaunchContext('/?loggedout=1'),
                prompt: 'Exit to TSim login?\n\nThis signs out of the current server session. Remembered device login will still be available.'
            };
        }
        return {
            origin: 'standalone',
            hasServerSession: false,
            logout: false,
            label: 'Reload VellumOS',
            url: window.location.pathname + window.location.search + window.location.hash,
            prompt: 'Reload local VellumOS desktop?\n\nTSim is not connected, so this keeps you in local/offline mode.'
        };
    }

    function buildSignOutPlan(reason) {
        const query = reason === 'switch-user' ? '/?loggedout=1&switchuser=1' : '/?loggedout=1';
        return {
            origin: getEntryOrigin(),
            logout: true,
            url: appendCurrentLaunchContext(query),
            prompt: reason === 'switch-user'
                ? 'Switch TSim user?\n\nThis signs out of the current server session and returns to the TSim login prompt.'
                : 'Sign out of TSim?\n\nThis signs out of the current server session. The remembered device stays available.'
        };
    }

    function buildConnectPlan() {
        return {
            origin: getEntryOrigin(),
            logout: false,
            url: appendCurrentLaunchContext('/?loggedout=1&connect=1'),
            prompt: 'Connect to TSim?\n\nThis opens the TSim login prompt. Your local VellumOS data stays in browser storage.'
        };
    }

    async function logoutServerSession() {
        const logoutUsername = getCurrentTsimUsername() || 'unknown';
        try {
            if (window.loginManager && typeof window.loginManager.logout === 'function') {
                await window.loginManager.logout();
            }
        } catch (e) { }
        try {
            await fetch('/?kom=LOGOUT&navn=' + encodeURIComponent(logoutUsername) + '&system=generelt&tid=' + Date.now(), {
                method: 'POST',
                headers: { 'X-TSim-Request': '1' },
                mode: 'cors',
                credentials: 'include'
            });
        } catch (e2) { }
    }

    const initialOrigin = readUrlEntryOrigin();
    if (initialOrigin) rememberEntryOrigin(initialOrigin);

    return {
        getEntryOrigin,
        buildExitPlan,
        buildSignOutPlan,
        buildConnectPlan,
        logoutServerSession
    };
})();



(function () {

    // 1. SET MUTE FLAG

    window.startupMuteActive = true;



    // 2. RESTORE GLOBALS (Just in case)

    if (!window.diceRollHistory) window.diceRollHistory = [];

    if (!window.chatMessageHistory) window.chatMessageHistory = [];

    if (typeof window.lastDiceRollCount === 'undefined') window.lastDiceRollCount = 0;

    if (typeof window.lastChatMessageCount === 'undefined') window.lastChatMessageCount = 0;

    // Track if ONLINE ping has been sent (players without names wait)

    if (typeof window.onlinePingSent === 'undefined') window.onlinePingSent = false;



    // 7e Luck Spend: Track player's last d100 roll for luck spending feature

    // { actualRoll, skillValue, skillName, successLevel: 'fail'|'regular'|'hard'|'extreme'|'crit', timestamp }

    if (!window.lastPlayerRoll) window.lastPlayerRoll = null;



    // 3. SCHEDULE UNMUTE

    setTimeout(() => {

        window.startupMuteActive = false;



        // 4. START POLLING - Core PWA no longer sends ONLINE rolls by default.
        // Hosted apps can perform their own online/announce behavior.
        const isKeeper = typeof window.isKeeperMode === 'function' && window.isKeeperMode();
        if (!isKeeper) {
            const committedName = (typeof window.getCommittedPlayerName === 'function')
                ? window.getCommittedPlayerName()
                : '';
            if (committedName && committedName.length > 0) {
                if (window.networkManager && typeof window.networkManager.startPolling === 'function') {
                    window.networkManager.startPolling();
                }
            }
        }

    }, 4500);



})();





// Register the content-addressed service worker and let the user choose when
// an installed update replaces the running desktop.
function persistVellumStateBeforeUpdate() {
    try {
        if (typeof window.saveAllDesktopState === 'function') window.saveAllDesktopState();
    } catch (_) { }
    try {
        window.dispatchEvent(new CustomEvent('vellum-update-persist-state'));
    } catch (_) { }
}

function requestVellumUpdateReload(buildId) {
    const expectedBuildId = String(buildId || window.__vellumUpdateExpectedBuildId || '');
    if (expectedBuildId) {
        try {
            sessionStorage.setItem('vellum_update_reload_v1', JSON.stringify({
                buildId: expectedBuildId, at: Date.now()
            }));
        } catch (_) { }
    }
    persistVellumStateBeforeUpdate();
    if (window.__vellumReloadControl && typeof window.__vellumReloadControl.requestReload === 'function') {
        return window.__vellumReloadControl.requestReload('service-worker-update', {
            userInitiated: true,
            force: true,
            minIntervalMs: 1000
        });
    }
    window.location.reload();
    return true;
}

function vellumWorkerBuildId(worker) {
    try {
        const url = new URL(worker && worker.scriptURL || '', window.location.href);
        return url.searchParams.get('build') || url.searchParams.get('v') || '';
    } catch (_) {
        return '';
    }
}

function sendVellumWorkerMessage(worker, type, payload, timeoutMs) {
    if (!worker || typeof worker.postMessage !== 'function') {
        return Promise.reject(new Error('No service worker is available'));
    }
    return new Promise((resolve, reject) => {
        const channel = new MessageChannel();
        let settled = false;
        const finish = (callback, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { channel.port1.close(); } catch (_) { }
            callback(value);
        };
        const timer = setTimeout(() => {
            finish(reject, new Error('The service worker did not respond'));
        }, Math.max(1000, Number(timeoutMs) || 6000));
        channel.port1.onmessage = (event) => {
            const reply = event && event.data || {};
            if (reply.ok === false) {
                finish(reject, new Error(reply.error || 'The service worker operation failed'));
                return;
            }
            finish(resolve, reply.result || null);
        };
        try {
            worker.postMessage(Object.assign({ type: type }, payload || {}), [channel.port2]);
        } catch (error) {
            finish(reject, error);
        }
    });
}

function waitForVellumWorkerActivation(registration, worker, buildId, timeoutMs) {
    return new Promise((resolve) => {
        const serviceWorker = navigator && navigator.serviceWorker;
        const expectedBuildId = String(buildId || '');
        const timeout = Math.max(1000, Number(timeoutMs) || 12000);
        let settled = false;
        let pollTimer = null;
        let timeoutTimer = null;
        const finish = (activated) => {
            if (settled) return;
            settled = true;
            if (pollTimer) clearInterval(pollTimer);
            if (timeoutTimer) clearTimeout(timeoutTimer);
            try {
                if (serviceWorker && typeof serviceWorker.removeEventListener === 'function') {
                    serviceWorker.removeEventListener('controllerchange', handleControllerChange);
                    serviceWorker.removeEventListener('message', handleWorkerMessage);
                }
                if (worker && typeof worker.removeEventListener === 'function') {
                    worker.removeEventListener('statechange', checkWorkerState);
                }
            } catch (_) { }
            resolve(!!activated);
        };
        const checkWorkerState = () => {
            try {
                if (
                    (worker && worker.state === 'activated')
                    || (worker && serviceWorker && serviceWorker.controller === worker)
                ) {
                    finish(true);
                }
            } catch (_) { }
        };
        const handleControllerChange = () => checkWorkerState();
        const handleWorkerMessage = (event) => {
            const data = event && event.data || {};
            const details = data.details && typeof data.details === 'object' ? data.details : {};
            if (
                data.type === 'vellumos-sw-diagnostic'
                && data.kind === 'upgrade-activated'
                && expectedBuildId
                && (
                    String(details.activeBuildId || '') === expectedBuildId
                    || String(details.currentWorkerBuildId || '') === expectedBuildId
                )
            ) {
                checkWorkerState();
            }
        };
        try {
            if (serviceWorker && typeof serviceWorker.addEventListener === 'function') {
                serviceWorker.addEventListener('controllerchange', handleControllerChange);
                serviceWorker.addEventListener('message', handleWorkerMessage);
            }
            if (worker && typeof worker.addEventListener === 'function') {
                worker.addEventListener('statechange', checkWorkerState);
            }
        } catch (_) { }
        pollTimer = setInterval(checkWorkerState, 250);
        timeoutTimer = setTimeout(() => finish(false), timeout);
        checkWorkerState();
    });
}

async function confirmVellumWorkerActivation(registration, worker, buildId, messageTimeoutMs) {
    const serviceWorker = navigator && navigator.serviceWorker;
    let currentRegistration = registration || null;
    try {
        if (serviceWorker && typeof serviceWorker.getRegistration === 'function') {
            currentRegistration = await serviceWorker.getRegistration(
                registration && registration.scope ? registration.scope : undefined
            ) || currentRegistration;
        }
    } catch (_) { }

    const activeWorker = currentRegistration && currentRegistration.active;
    const controller = serviceWorker && serviceWorker.controller;
    if (
        (worker && worker.state === 'activated')
        || (worker && controller === worker)
        || (worker && activeWorker === worker && worker.state === 'activated')
    ) {
        return { activated: true, status: null };
    }

    const statusWorker = activeWorker || controller;
    if (!statusWorker) return { activated: false, status: null };
    try {
        const status = await sendVellumWorkerMessage(
            statusWorker,
            'GET_UPGRADE_STATUS',
            null,
            Math.max(500, Number(messageTimeoutMs) || 4000)
        );
        const expectedBuildId = String(buildId || '');
        const activated = !!expectedBuildId
            && (statusWorker.state === 'activated' || serviceWorker && serviceWorker.controller === statusWorker)
            && String(status && status.currentWorkerBuildId || '') === expectedBuildId
            && String(status && status.activeBuildId || '') === expectedBuildId
            && String(status && status.phase || '') !== 'failed';
        return { activated: activated, status: status || null };
    } catch (error) {
        return { activated: false, status: null, error: error };
    }
}

async function waitForVellumActivationConfirmation(registration, worker, buildId, timeoutMs) {
    const timeout = Math.max(1000, Number(timeoutMs) || 8000);
    const deadline = Date.now() + timeout;
    let lastConfirmation = { activated: false, status: null };
    while (Date.now() < deadline) {
        const remaining = Math.max(500, deadline - Date.now());
        lastConfirmation = await confirmVellumWorkerActivation(
            registration,
            worker,
            buildId,
            Math.min(2500, remaining)
        );
        if (lastConfirmation.activated) return lastConfirmation;
        if (
            lastConfirmation.status
            && String(lastConfirmation.status.phase || '') === 'failed'
        ) {
            return lastConfirmation;
        }
        await new Promise((resolve) => {
            setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now())));
        });
    }
    return lastConfirmation;
}

async function getVellumUpgradeWorker(preferWaiting) {
    if (!('serviceWorker' in navigator)) return null;
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration) return null;
    return preferWaiting
        ? (registration.waiting || navigator.serviceWorker.controller || registration.active || registration.installing)
        : (navigator.serviceWorker.controller || registration.active || registration.waiting || registration.installing);
}

window.getVellumServiceWorkerUpgradeStatus = async function (options) {
    const worker = await getVellumUpgradeWorker(!!(options && options.preferWaiting));
    const status = await sendVellumWorkerMessage(worker, 'GET_UPGRADE_STATUS', null, 7000);
    window.__vellumServiceWorkerUpgradeStatus = status;
    return status;
};

window.rollbackVellumServiceWorker = async function (reason) {
    const worker = await getVellumUpgradeWorker(false);
    const status = await sendVellumWorkerMessage(worker, 'ROLLBACK_TO_PREVIOUS', {
        reason: reason || 'manual-client-request'
    }, 10000);
    window.__vellumServiceWorkerUpgradeStatus = status;
    showVellumUpgradeIncident('upgrade-rolled-back', status || {});
    return status;
};

window.retryVellumServiceWorkerBuild = async function () {
    const worker = await getVellumUpgradeWorker(false);
    const status = await sendVellumWorkerMessage(worker, 'RETRY_BUILD', null, 10000);
    window.__vellumServiceWorkerUpgradeStatus = status;
    showVellumUpdateReady(null, { reloadOnly: true, buildId: status && status.activeBuildId });
    return status;
};

window.recoverVellumBootLoop = function (reason) {
    try { localStorage.removeItem('coc_boot_loop_guard_v1'); } catch (_) { }
    try { sessionStorage.removeItem('coc_boot_loop_guard_v1'); } catch (_) { }
    try { sessionStorage.removeItem('vellum_update_reload_v1'); } catch (_) { }
    if (window.__vellumBootLoopRecovery) window.__vellumBootLoopRecovery.active = false;
    const url = new URL(window.location.href);
    url.searchParams.set('vellumos_clear_sw', '1');
    url.searchParams.set('vellumos_reset_boot_loop', '1');
    url.searchParams.set('vellumos_recovery_reason', String(reason || 'recovery-center').slice(0, 80));
    window.location.replace(url.toString());
    return true;
};

window.trimVellumServiceWorkerCaches = async function () {
    const worker = await getVellumUpgradeWorker(false);
    return sendVellumWorkerMessage(worker, 'TRIM_REGENERABLE_CACHES', null, 10000);
};

function showVellumUpgradeIncident(kind, details) {
    const status = details && typeof details === 'object' ? details : {};
    window.__vellumServiceWorkerUpgradeStatus = status;
    const error = status.lastError && typeof status.lastError === 'object' ? status.lastError : {};
    const failed = status.failedBuildId || status.currentWorkerBuildId || 'unknown';
    const active = status.activeBuildId || status.lastKnownGoodBuildId || 'unknown';
    let titleText = 'VellumOS update problem';
    let detailText = status.activationUnconfirmed
        ? 'Activation of build ' + failed + ' could not be confirmed. The running build was not replaced.'
        : 'Build ' + failed + ' could not be activated. Build ' + active + ' remains active.';
    let actionText = 'Try again';
    let action = async (button) => {
        const registration = await navigator.serviceWorker.getRegistration();
        if (registration && registration.waiting) {
            return applyVellumServiceWorkerUpdate(registration, { buildId: failed }, button);
        }
        if (status.activationUnconfirmed) {
            const confirmation = await confirmVellumWorkerActivation(registration, null, failed, 4000);
            if (confirmation.activated) return requestVellumUpdateReload();
        }
        if (registration && typeof registration.update === 'function') await registration.update();
        if (registration && registration.waiting) {
            return applyVellumServiceWorkerUpdate(registration, { buildId: failed }, button);
        }
        if (button) button.disabled = false;
    };

    if (kind === 'upgrade-rolled-back') {
        titleText = 'VellumOS restored the previous build';
        detailText = 'Build ' + failed + ' failed. Build ' + active + ' has been restored.';
        actionText = 'Load working build';
        action = () => requestVellumUpdateReload();
    } else if (kind === 'upgrade-rollback-failed') {
        titleText = 'Rollback could not be completed';
        detailText = 'The previous verified cache is missing. ' + (error.message || 'See Task Manager for details.');
        actionText = 'Reload';
        action = () => requestVellumUpdateReload();
    } else if (kind === 'upgrade-cache-error') {
        titleText = 'A build cache is missing a file';
        detailText = (error.asset ? error.asset + ': ' : '') + (error.message || 'The open client must be reloaded.');
        actionText = 'Reload';
        action = () => requestVellumUpdateReload();
    }
    if (error.asset && kind !== 'upgrade-cache-error') detailText += ' File: ' + error.asset + '.';
    if (error.message && kind === 'upgrade-failed') detailText += ' ' + error.message;

    const render = () => {
        if (!document.body) return;
        let banner = document.getElementById('vellumUpgradeIncident');
        if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
        banner = document.createElement('div');
        banner.id = 'vellumUpgradeIncident';
        banner.className = 'vellum-update-ready vellum-update-incident';
        banner.setAttribute('role', 'alert');
        banner.setAttribute('aria-live', 'assertive');

        const text = document.createElement('div');
        text.className = 'vellum-update-ready-text';
        const title = document.createElement('strong');
        title.textContent = titleText;
        const detail = document.createElement('span');
        detail.textContent = detailText;
        text.appendChild(title);
        text.appendChild(detail);

        const actionButton = document.createElement('button');
        actionButton.type = 'button';
        actionButton.className = 'vellum-update-apply';
        actionButton.textContent = actionText;
        actionButton.addEventListener('click', async () => {
            actionButton.disabled = true;
            try {
                await action(actionButton);
            } catch (operationError) {
                detail.textContent = operationError && operationError.message
                    ? operationError.message
                    : String(operationError || 'The operation failed');
                actionButton.disabled = false;
            }
        });

        const dismissButton = document.createElement('button');
        dismissButton.type = 'button';
        dismissButton.className = 'vellum-update-dismiss';
        dismissButton.title = 'Close';
        dismissButton.setAttribute('aria-label', 'Close');
        dismissButton.textContent = '\u00d7';
        dismissButton.addEventListener('click', () => {
            if (banner.parentNode) banner.parentNode.removeChild(banner);
        });

        banner.appendChild(text);
        banner.appendChild(actionButton);
        banner.appendChild(dismissButton);
        document.body.appendChild(banner);
    };
    if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', render, { once: true });
    else render();
}

window.showVellumUpgradeIncident = showVellumUpgradeIncident;

(function restoreVellumUpgradeNotice() {
    try {
        const notice = JSON.parse(sessionStorage.getItem('vellum_sw_upgrade_notice_v1') || 'null');
        sessionStorage.removeItem('vellum_sw_upgrade_notice_v1');
        if (!notice || !notice.at || (Date.now() - notice.at) > 10 * 60 * 1000) return;
        showVellumUpgradeIncident(notice.kind || 'upgrade-failed', notice.details || {});
    } catch (_) { }
})();

async function applyVellumServiceWorkerUpdate(registration, options, button) {
    const opts = options || {};
    const buildId = opts.buildId || vellumWorkerBuildId(registration && registration.waiting) ||
        window.VELLUM_BUILD && window.VELLUM_BUILD.id || 'new';
    const beforeUpdate = new CustomEvent('vellum-before-update-reload', {
        cancelable: true,
        detail: { buildId: buildId }
    });
    if (!window.dispatchEvent(beforeUpdate)) {
        if (button) button.disabled = false;
        return false;
    }
    const progress = (text, disabled) => {
        if (!button) return;
        button.disabled = disabled !== false;
        if (button.lastChild) button.lastChild.textContent = text;
    };
    progress(' Updating...');
    window.__vellumUpdateExpectedBuildId = buildId;
    persistVellumStateBeforeUpdate();
    if (opts.reloadOnly || !registration || !registration.waiting) {
        return requestVellumUpdateReload();
    }
    window.__vellumUpdateActivationRequested = true;
    const workerBeingActivated = registration.waiting;
    const activationObserved = waitForVellumWorkerActivation(
        registration, workerBeingActivated, buildId,
        Math.max(500, Number(opts.activationTimeoutMs) || 20000)
    );
    let activationError = null;
    let activationAccepted = false;
    try {
        const reply = await sendVellumWorkerMessage(
            workerBeingActivated, 'SKIP_WAITING', { buildId: buildId },
            Math.max(500, Number(opts.workerMessageTimeoutMs) || 10000)
        );
        activationAccepted = !reply || reply.accepted !== false;
        progress(' Activating...');
    } catch (error) { activationError = error; }
    let activationConfirmed = await activationObserved;
    let activationStatus = null;
    if (!activationConfirmed) {
        const confirmation = await waitForVellumActivationConfirmation(
            registration, workerBeingActivated, buildId,
            Math.max(1000, Number(opts.confirmationTimeoutMs) || 8000)
        );
        activationConfirmed = confirmation.activated;
        activationStatus = confirmation.status;
        if (!activationError && confirmation.error) activationError = confirmation.error;
    }
    const latestStatus = activationStatus || window.__vellumServiceWorkerUpgradeStatus || null;
    const activationFailed = !!(latestStatus && String(latestStatus.phase || '') === 'failed' && (
        !latestStatus.failedBuildId || String(latestStatus.failedBuildId) === String(buildId)
    ));
    if (activationConfirmed) {
        const requested = window.__vellumUpdateActivationRequested;
        window.__vellumUpdateActivationRequested = false;
        const incident = document.getElementById('vellumUpgradeIncident');
        if (incident && incident.parentNode) incident.parentNode.removeChild(incident);
        if (requested) {
            progress(' Reloading...');
            requestVellumUpdateReload();
        }
        return true;
    }
    if (activationAccepted && !activationFailed) {
        const requested = window.__vellumUpdateActivationRequested;
        window.__vellumUpdateActivationRequested = false;
        if (requested) {
            progress(' Reloading to verify...');
            requestVellumUpdateReload();
        }
        return true;
    }
    window.__vellumUpdateActivationRequested = false;
    window.__vellumUpdateExpectedBuildId = '';
    progress(' Update now', false);
    showVellumUpgradeIncident('upgrade-failed', {
        currentWorkerBuildId: latestStatus && latestStatus.currentWorkerBuildId || buildId,
        activeBuildId: latestStatus && latestStatus.activeBuildId ||
            window.VELLUM_BUILD && window.VELLUM_BUILD.id || '',
        failedBuildId: latestStatus && latestStatus.failedBuildId || buildId,
        activationUnconfirmed: !activationFailed,
        lastError: latestStatus && latestStatus.lastError || {
            message: activationError && activationError.message ||
                'The service worker acknowledged the request but did not become active in time.'
        }
    });
    return false;
}

function showVellumUpdateReady(registration, options) {
    const opts = options || {};
    const waitingWorker = registration && registration.waiting;
    if (waitingWorker && !opts.statusAttempted && !opts.buildId) {
        sendVellumWorkerMessage(waitingWorker, 'GET_UPGRADE_STATUS', null, 5000).then((status) => {
            showVellumUpdateReady(registration, Object.assign({}, opts, {
                statusAttempted: true,
                buildId: status && (status.candidateBuildId || status.currentWorkerBuildId)
            }));
        }).catch(() => {
            showVellumUpdateReady(registration, Object.assign({}, opts, { statusAttempted: true }));
        });
        return;
    }
    const buildId = opts.buildId || vellumWorkerBuildId(waitingWorker) ||
        (window.VELLUM_BUILD && window.VELLUM_BUILD.id) || 'new';
    try {
        if (!opts.reloadOnly && sessionStorage.getItem('vellum_update_dismissed_build') === buildId) return;
    } catch (_) { }

    const render = () => {
        if (!document.body) return;
        let banner = document.getElementById('vellumUpdateReady');
        if (banner && banner.dataset.buildId === buildId && banner.dataset.reloadOnly === String(!!opts.reloadOnly)) return;
        if (banner && banner.parentNode) banner.parentNode.removeChild(banner);

        banner = document.createElement('div');
        banner.id = 'vellumUpdateReady';
        banner.className = 'vellum-update-ready';
        banner.dataset.buildId = buildId;
        banner.dataset.reloadOnly = String(!!opts.reloadOnly);
        banner.setAttribute('role', 'status');
        banner.setAttribute('aria-live', 'polite');

        const text = document.createElement('div');
        text.className = 'vellum-update-ready-text';
        const title = document.createElement('strong');
        title.textContent = 'Update ready';
        const detail = document.createElement('span');
        detail.textContent = opts.reloadOnly
            ? 'Reload the page to use the active update.'
            : 'A new VellumOS build is ready.';
        text.appendChild(title);
        text.appendChild(detail);

        const applyButton = document.createElement('button');
        applyButton.type = 'button';
        applyButton.className = 'vellum-update-apply';
        const applyIcon = document.createElement('img');
        applyIcon.src = 'icons/menu/reload.svg';
        applyIcon.alt = '';
        applyButton.appendChild(applyIcon);
        applyButton.appendChild(document.createTextNode(' Update now'));
        applyButton.addEventListener('click', () => applyVellumServiceWorkerUpdate(
            registration, Object.assign({}, opts, { buildId: buildId }), applyButton
        ));

        const dismissButton = document.createElement('button');
        dismissButton.type = 'button';
        dismissButton.className = 'vellum-update-dismiss';
        dismissButton.title = 'Later';
        dismissButton.setAttribute('aria-label', 'Later');
        dismissButton.textContent = '\u00d7';
        dismissButton.addEventListener('click', () => {
            try { sessionStorage.setItem('vellum_update_dismissed_build', buildId); } catch (_) { }
            if (banner.parentNode) banner.parentNode.removeChild(banner);
        });

        banner.appendChild(text);
        banner.appendChild(applyButton);
        banner.appendChild(dismissButton);
        document.body.appendChild(banner);
    };

    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', render, { once: true });
    } else {
        render();
    }
}

window.showVellumUpdateReady = showVellumUpdateReady;

if ('serviceWorker' in navigator) {
    if (window.__vellumBootLoopRecovery && window.__vellumBootLoopRecovery.active) {
        // Recovery mode intentionally skips SW registration for this load.
    } else {
        const hadServiceWorkerController = !!navigator.serviceWorker.controller;
        let vellumServiceWorkerRegistrationPromise = null;
        let vellumPrecacheWarmupRequested = false;
        let vellumHealthyTimer = 0;
        const currentVellumBuildId = () => window.VELLUM_BUILD && window.VELLUM_BUILD.id
            ? window.VELLUM_BUILD.id
            : 'development';
        const announceVellumClientBuild = (worker, healthy) => {
            if (!worker) return;
            try {
                worker.postMessage({
                    type: healthy ? 'CLIENT_BOOT_OK' : 'CLIENT_BUILD',
                    buildId: currentVellumBuildId()
                });
            } catch (_) { }
        };
        const scheduleVellumHealthySignal = (worker) => {
            clearTimeout(vellumHealthyTimer);
            vellumHealthyTimer = setTimeout(() => {
                announceVellumClientBuild(worker, true);
            }, 3000);
        };
        const requestVellumPrecacheWarmup = () => {
            const warm = () => {
                navigator.serviceWorker.ready.then((registration) => {
                    const worker = navigator.serviceWorker.controller || registration.active;
                    if (!worker) return;
                    announceVellumClientBuild(worker, false);
                    if (!vellumPrecacheWarmupRequested) {
                        vellumPrecacheWarmupRequested = true;
                        worker.postMessage({ type: 'WARM_PRECACHE' });
                    }
                    if (window.systemInitializationComplete) scheduleVellumHealthySignal(worker);
                }).catch(() => { });
            };
            if (window.systemInitializationComplete) {
                setTimeout(warm, 250);
                return;
            }
            window.addEventListener('systemInitialized', () => {
                setTimeout(warm, 250);
            }, { once: true });
        };

        navigator.serviceWorker.addEventListener('controllerchange', () => {
            requestVellumPrecacheWarmup();
            if (window.__vellumUpdateActivationRequested) {
                window.__vellumUpdateActivationRequested = false;
                setTimeout(requestVellumUpdateReload, 80);
                return;
            }
            if (hadServiceWorkerController) {
                showVellumUpdateReady(null, { reloadOnly: true });
            }
        });

        navigator.serviceWorker.addEventListener('message', (event) => {
            try {
                const data = event && event.data ? event.data : null;
                if (!data || data.type !== 'vellumos-sw-diagnostic') return;
                if (data.details && typeof data.details === 'object') {
                    window.__vellumServiceWorkerUpgradeStatus = data.details;
                }
                if (data.kind === 'upgrade-failed'
                    || data.kind === 'upgrade-rolled-back'
                    || data.kind === 'upgrade-rollback-failed'
                    || data.kind === 'upgrade-cache-error') {
                    showVellumUpgradeIncident(data.kind, data.details || {});
                }
                if (window.activityLog && typeof window.activityLog.log === 'function') {
                    const details = data.details && typeof data.details === 'object' ? data.details : {};
                    const parts = ['[SW]', String(data.kind || 'event')];
                    Object.keys(details).forEach((key) => {
                        const value = details[key];
                        if (value === undefined || value === null || value === '') return;
                        parts.push(String(key) + '=' + String(typeof value === 'object' ? JSON.stringify(value) : value));
                    });
                    window.activityLog.log('sw-media', parts.join(' '), details);
                }
            } catch (_err) { }
        });

        const registerVellumServiceWorker = () => {
            if (vellumServiceWorkerRegistrationPromise) {
                return vellumServiceWorkerRegistrationPromise;
            }
            const serviceWorkerUrl = 'sw.js';
            vellumServiceWorkerRegistrationPromise = navigator.serviceWorker.register(serviceWorkerUrl, { updateViaCache: 'none' })
                .then((registration) => {
                    window.__vellumServiceWorkerRegistrationError = null;
                    let installRetryAttempts = 0;
                    let installRetryTimer = 0;
                    const scheduleInstallRetry = () => {
                        if (installRetryTimer || installRetryAttempts >= 2) return;
                        const delayMs = installRetryAttempts === 0 ? 2500 : 10000;
                        installRetryAttempts += 1;
                        installRetryTimer = setTimeout(() => {
                            installRetryTimer = 0;
                            if (typeof registration.update !== 'function') return;
                            registration.update().catch(() => {
                                scheduleInstallRetry();
                            });
                        }, delayMs);
                    };
                    const notifyWaitingUpdate = () => {
                        if (registration.waiting) showVellumUpdateReady(registration);
                    };
                    const observeInstallingWorker = (newWorker) => {
                        if (!newWorker || newWorker.__vellumUpgradeObserved) return;
                        newWorker.__vellumUpgradeObserved = true;
                        let installedSuccessfully = false;
                        const handleState = () => {
                            if (newWorker.state === 'installed') {
                                installedSuccessfully = true;
                                installRetryAttempts = 0;
                                if (installRetryTimer) {
                                    clearTimeout(installRetryTimer);
                                    installRetryTimer = 0;
                                }
                                if (navigator.serviceWorker.controller) {
                                    notifyWaitingUpdate();
                                    return;
                                }
                                // There is no running build to replace on first install.
                                sendVellumWorkerMessage(newWorker, 'SKIP_WAITING', {
                                    firstInstall: true,
                                    buildId: currentVellumBuildId()
                                }, 15000).catch(() => { });
                                return;
                            }
                            if (newWorker.state === 'redundant' && !installedSuccessfully) {
                                scheduleInstallRetry();
                            }
                        };
                        newWorker.addEventListener('statechange', handleState);
                        handleState();
                    };
                    notifyWaitingUpdate();
                    observeInstallingWorker(registration.installing);
                    registration.addEventListener('updatefound', () => {
                        observeInstallingWorker(registration.installing);
                    });
                    if (typeof registration.update === 'function') {
                        registration.update().catch(() => {
                            scheduleInstallRetry();
                        });
                    }
                    requestVellumPrecacheWarmup();
                    return registration;
                })
                .catch((error) => {
                    window.__vellumServiceWorkerRegistrationError = {
                        name: String(error && error.name || 'Error'),
                        message: String(error && error.message || error || 'Service worker registration failed'),
                        stack: String(error && error.stack || '')
                    };
                    console.error('[VellumOS] Service worker registration failed', error);
                    vellumServiceWorkerRegistrationPromise = null;
                    return null;
                });
            return vellumServiceWorkerRegistrationPromise;
        };

        window.ensureVellumServiceWorkerReady = async function (options) {
            const timeoutMs = Math.max(1000, Number(options && options.timeoutMs) || 20000);
            const deadline = Date.now() + timeoutMs;
            const remaining = () => Math.max(0, deadline - Date.now());
            const waitWithTimeout = (promise) => Promise.race([
                Promise.resolve(promise),
                new Promise((resolve) => setTimeout(() => resolve(null), remaining()))
            ]);
            const waitForActivatedWorker = async (worker) => {
                if (!worker) return false;
                if (worker.state === 'activated') return true;
                if (remaining() <= 0) return false;
                return !!(await waitWithTimeout(new Promise((resolve) => {
                    const onStateChange = () => {
                        if (worker.state === 'activated' || worker.state === 'redundant') {
                            worker.removeEventListener('statechange', onStateChange);
                            resolve(worker.state === 'activated');
                        }
                    };
                    worker.addEventListener('statechange', onStateChange);
                    onStateChange();
                })));
            };

            const registration = await waitWithTimeout(registerVellumServiceWorker());
            if (!registration || remaining() <= 0) return false;
            if (navigator.serviceWorker.controller && await waitForActivatedWorker(registration.active)) return true;

            // A first installation has no prior controller, so activating a
            // waiting worker cannot replace a running VellumOS version.
            if (!registration.active && registration.waiting) {
                try { registration.waiting.postMessage({ type: 'SKIP_WAITING', firstInstall: true }); } catch (_err) { }
            }

            const readyRegistration = await waitWithTimeout(navigator.serviceWorker.ready);
            if (!readyRegistration || remaining() <= 0) return false;
            if (!await waitForActivatedWorker(readyRegistration.active)) return false;
            if (navigator.serviceWorker.controller) return true;
            try {
                if (readyRegistration.active) {
                    readyRegistration.active.postMessage({ type: 'CLAIM_CLIENTS' });
                }
            } catch (_err) { }

            await waitWithTimeout(new Promise((resolve) => {
                if (navigator.serviceWorker.controller) {
                    resolve(true);
                    return;
                }
                const onControllerChange = () => {
                    navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
                    resolve(true);
                };
                navigator.serviceWorker.addEventListener('controllerchange', onControllerChange, { once: true });
            }));
            return !!navigator.serviceWorker.controller;
        };
        window.registerVellumServiceWorker = registerVellumServiceWorker;

        // Installing a candidate build can fetch the entire transactional shell.
        // Keep that work off the critical path; VFS apps can still request the
        // worker explicitly through ensureVellumServiceWorkerReady().
        const scheduleVellumServiceWorkerRegistration = () => {
            let queued = false;
            const queueRegistration = () => {
                if (queued) return;
                queued = true;
                const register = () => registerVellumServiceWorker();
                if (typeof window.requestIdleCallback === 'function') {
                    window.requestIdleCallback(register, { timeout: 2000 });
                } else {
                    setTimeout(register, 250);
                }
            };
            if (window.systemInitializationComplete) {
                queueRegistration();
            } else {
                window.addEventListener('systemInitialized', queueRegistration, { once: true });
            }
        };
        scheduleVellumServiceWorkerRegistration();

        window.addEventListener('load', () => {
            (function ensureRoomManifestOverwriteFixLoaded() {
                if (window.__vellumRoomManifestExportOverwriteFix) return;
                if (document.querySelector('script[data-room-manifest-overwrite-fix]')) return;
                const script = document.createElement('script');
                script.src = vellumAssetUrl('js/modules/room-manifest-export-overwrite-fix.js');
                script.async = false;
                script.dataset.roomManifestOverwriteFix = '1';
                document.head.appendChild(script);
            })();
        });
    }
}

// Chat E2EE debug compatibility:
// If an older cached chat-e2ee module is active, provide a fallback debug API.
(function initChatE2eeDebugCompat() {
    window.__chatE2eeLastState = window.__chatE2eeLastState || null;
    window.addEventListener('chat-e2ee-state-changed', function (event) {
        try {
            const detail = event && event.detail ? event.detail : null;
            if (detail && typeof detail === 'object') {
                window.__chatE2eeLastState = Object.assign({}, detail);
            }
        } catch (e) { }
    });

    function installShimIfNeeded() {
        const e2ee = window.ChatE2EE;
        if (!e2ee || typeof e2ee !== 'object') return false;
        if (typeof e2ee.getDebugState === 'function') return true;

        e2ee.getDebugState = function () {
            const state = window.__chatE2eeLastState || {};
            let enabled = !!state.enabled;
            let keyMode = state.keyMode || '';
            let hasKey = !!state.hasKey;
            if (typeof e2ee.isEnabled === 'function') enabled = !!e2ee.isEnabled();
            if (typeof e2ee.getKeyMode === 'function') keyMode = e2ee.getKeyMode();
            if (typeof e2ee.hasPassphrase === 'function') hasKey = !!e2ee.hasPassphrase();
            return {
                compatibilityShim: true,
                enabled: enabled,
                keyMode: keyMode,
                hasKey: hasKey,
                keyOrigin: state.keyOrigin || '',
                note: 'Native ChatE2EE.getDebugState() not present; fallback shim active.'
            };
        };

        return true;
    }

    if (installShimIfNeeded()) return;
    let attempts = 0;
    const timer = setInterval(function () {
        attempts += 1;
        if (installShimIfNeeded() || attempts > 40) {
            clearInterval(timer);
        }
    }, 250);
})();

// ===== MDVC BROWSER DETECTION =====
// MDVC browser adds mdvcversion parameter to requests
const APP_MDVC_LAUNCH_CONTEXT_STORAGE_KEY = 'coc_mdvc_launch_context';

function persistMdvcLaunchContext() {
    var keys = ['server', 'mdvcversion', 'clienthash', 'navn'];
    var params;
    var stored = {};
    var hasValue = false;
    var i;
    try {
        params = new URLSearchParams(window.location.search);
        for (i = 0; i < keys.length; i += 1) {
            var key = keys[i];
            var value = String(params.get(key) || '').trim();
            if (!value) continue;
            stored[key] = value;
            hasValue = true;
        }
        if (!hasValue) return false;
        window.localStorage.setItem(APP_MDVC_LAUNCH_CONTEXT_STORAGE_KEY, JSON.stringify(stored));
        return true;
    } catch (e) {
        return false;
    }
}

function isMDVCBrowser() {
    const urlParams = new URLSearchParams(window.location.search);
    return urlParams.has('mdvcversion');
}
window.isMDVCBrowser = isMDVCBrowser;
persistMdvcLaunchContext();

// ===== MOBILE DEVICE DETECTION =====
// Detect if running on a mobile device (phone or tablet)
function isMobileDevice() {
    // Check for touch capability and small screen
    const hasTouchScreen = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    const isSmallScreen = window.innerWidth <= 1024;

    // Check user agent for mobile indicators
    const mobileUserAgent = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|mobile|CriOS/i.test(navigator.userAgent);

    // Consider it mobile if it has touch AND (small screen OR mobile user agent)
    return hasTouchScreen && (isSmallScreen || mobileUserAgent);
}
window.isMobileDevice = isMobileDevice;

// Key for tracking if mobile layout has been initialized
const MOBILE_INITIALIZED_KEY = 'coc_mobile_initialized';

// Apply mobile-specific layout (maximized sheet only, no other panels)
// Called after login and system selection are complete
function applyMobileLayout() {
    // Only apply if on mobile device
    if (!isMobileDevice()) return false;
    if (window.VellumMobileShell && window.VellumMobileShell.isEnabled()) {
        window.VellumMobileShell.sync();
        return true;
    }

    // Check if already initialized on mobile (user may have customized)
    const mobileInitialized = appStorage.getItem(MOBILE_INITIALIZED_KEY);
    if (mobileInitialized) return false;

    // Check if user already has saved window states (don't override their preferences)
    if (window.hasSavedWindowStates && window.hasSavedWindowStates()) return false;

    // List of ALL panels that should be closed in mobile mode
    const panelsToClose = [
        'chatPanel',
        'calculatorPanel',
        'houseRulesPanel',
        'rawCommandPanel',
        'sheetContainerBack',
        'sheetContainerMonster'
    ];

    // Close ALL other panels
    panelsToClose.forEach(panelId => {
        const panel = document.getElementById(panelId);
        if (panel) {
            panel.style.display = 'none';
            panel.classList.remove('open');
        }
    });

    // Show and maximize front sheet only
    const sheetFront = document.getElementById('sheetContainerFront');
    if (sheetFront) {
        sheetFront.style.display = 'block';
        sheetFront.classList.add('open');

        // Make sure frontPage is active
        const frontPage = document.getElementById('frontPage');
        if (frontPage) {
            frontPage.classList.add('active');
        }

        // Use togglePanelMaximize to properly maximize
        if (typeof window.togglePanelMaximize === 'function') {
            const maximizeBtn = document.getElementById('maximizeSheetFront');
            window.togglePanelMaximize(sheetFront, maximizeBtn);
        }
    }

    // Mark mobile as initialized
    appStorage.setItem(MOBILE_INITIALIZED_KEY, 'true');

    // Scale sheet fields after maximize
    setTimeout(() => {
        if (typeof scaleSheetFields === 'function') {
            scaleSheetFields();
        }
        window.layoutInitComplete = true;
    }, 100);

    return true; // Mobile layout was applied
}
window.applyMobileLayout = applyMobileLayout;

// ===== VERSION CHECKER =====

// Check for newer versions on page load

async function checkForNewerVersion() {
    // The numeric sheet directory is a legacy route identifier, not the
    // VellumOS release version. Updates are handled by the verified build
    // manifest and service worker.
    return;

    try {

        // Get current URL path

        const currentPath = window.location.pathname;



        // Check if we're on a versioned path (e.g., /sheet/4/coc/134/index.html)

        const versionMatch = currentPath.match(/\/sheet\/4\/coc\/(\d+)\//);



        if (!versionMatch) {

            // Not on a versioned path, skip check

            return;

        }



        const currentVersion = parseInt(versionMatch[1]);

        // Check up to 30 versions ahead

        const maxVersionsToCheck = 30;

        let newestVersion = currentVersion;

        let foundNewer = false;



        // Check versions in parallel for speed

        const checkPromises = [];

        for (let v = currentVersion + 1; v <= currentVersion + maxVersionsToCheck; v++) {

            const checkVersion = v;

            const testURL = `/sheet/4/coc/${checkVersion}/index.html`;



            checkPromises.push(

                fetch(testURL)

                    .then(response => {

                        if (response.ok) {

                            return response.text();

                        }

                        return null;

                    })

                    .then(html => {

                        if (html) {

                            // Check if the page mentions "Call of Cthulhu" in title, meta description, or body

                            const isCoCSheet = html.includes('Call of Cthulhu') ||

                                html.includes('call of cthulhu') ||

                                html.includes('VellumOS') ||

                                html.includes('vellumos') ||

                                html.includes('CoC') ||

                                html.includes('Cthulhu');



                            if (isCoCSheet) {

                                return checkVersion;

                            } else {

                                return null;

                            }

                        }

                        return null;

                    })

                    .catch(() => null)

            );

        }



        // Wait for all checks to complete

        const results = await Promise.all(checkPromises);



        // Find the highest version that exists

        results.forEach(version => {

            if (version && version > newestVersion) {

                newestVersion = version;

                foundNewer = true;

            }

        });



        if (foundNewer) {

            // Format versions as X.XX (e.g., 134 -> 1.34, 201 -> 2.01)

            const formatVersion = (v) => {

                const str = v.toString();

                if (str.length <= 2) {

                    return '0.' + str.padStart(2, '0');

                }

                const major = str.slice(0, -2);

                const minor = str.slice(-2);

                return major + '.' + minor;

            };



            const currentVersionFormatted = formatVersion(currentVersion);

            const newestVersionFormatted = formatVersion(newestVersion);



            // Show update dialog

            const message = `A newer version is available!\n\nCurrent: Version ${currentVersionFormatted}\nAvailable: Version ${newestVersionFormatted}\n\nWould you like to update now?`;



            if (confirm(message)) {

                // Redirect to newest version

                const newURL = `/sheet/4/coc/${newestVersion}/index.html`;
                if (window.__vellumReloadControl && typeof window.__vellumReloadControl.requestNavigate === 'function') {
                    window.__vellumReloadControl.requestNavigate(newURL, 'version-update', { userInitiated: true, minIntervalMs: 1000 });
                } else {
                    window.location.href = newURL;
                }

            }

        } else {

        }



    } catch (error) {

        // Silently fail - don't interrupt user experience

    }

}



// Run version check on page load (after a short delay to not block initial rendering)

window.addEventListener('load', () => {

    setTimeout(() => {

        checkForNewerVersion();

    }, 2000); // 2 second delay

});



// ===== KEEPER/PLAYER MODE DETECTION =====

// Moved to js/core/network.js



// ===== KEEPER ANALOG CLOCK =====

function initKeeperClock() {
    // Clock is now controlled by user setting (Show Clock toggle in Settings)
    // No longer restricted to keeper mode only



    const hourHand = document.querySelector('.hour-hand');

    const minuteHand = document.querySelector('.minute-hand');

    const secondHand = document.querySelector('.second-hand');



    function updateClock() {

        const now = new Date();

        const hours = now.getHours() % 12;

        const minutes = now.getMinutes();

        const seconds = now.getSeconds();



        // Calculate angles (360 degrees / units)

        const secondAngle = (seconds * 6); // 360 / 60 = 6 degrees per second

        const minuteAngle = (minutes * 6) + (seconds * 0.1); // 6 degrees per minute + smooth transition

        const hourAngle = (hours * 30) + (minutes * 0.5); // 30 degrees per hour + smooth transition



        // Apply rotations

        if (secondHand) secondHand.style.transform = `rotate(${secondAngle}deg)`;

        if (minuteHand) minuteHand.style.transform = `rotate(${minuteAngle}deg)`;

        if (hourHand) hourHand.style.transform = `rotate(${hourAngle}deg)`;

    }





    // Update immediately

    updateClock();



    // Update every second

    setInterval(updateClock, 1000);

}






// Storage keys

// Storage Keys and Undo/Redo System removed (moved to js/core/storage.js)





// Keyboard shortcuts

// Avoiding system/browser reserved shortcuts - using F-keys and Ctrl/Alt combos that do not overlap common OS/browser shortcuts.

document.addEventListener('keydown', (e) => {

    // Prevent shortcuts when typing in input fields (except for specific ones)

    const isInputField = e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA';



    if (isInputField && !e.ctrlKey && !e.metaKey && !e.altKey) {

        return; // Let normal typing work in input fields

    }



    // === FILE MENU SHORTCUTS ===

    // Shift+F12 - Character Wizard

    if (e.shiftKey && e.key === 'F12' && !e.ctrlKey && !e.altKey) {

        e.preventDefault();

        if (typeof openNewCharacterWizard === 'function') {

            openNewCharacterWizard();

        }

    }

    // Shift+F2 - New Character

    else if (e.shiftKey && e.key === 'F2' && !e.ctrlKey && !e.altKey) {

        e.preventDefault();

        document.getElementById('newCharacterBtn')?.click();

    }

    // F2 - Rename Character (no modifiers)

    else if (e.key === 'F2' && !e.shiftKey && !e.ctrlKey && !e.altKey) {

        e.preventDefault();

        document.getElementById('renameCharacterBtn')?.click();

    }

    // F8 - Delete Character

    else if (e.key === 'F8' && !e.ctrlKey && !e.shiftKey && !e.altKey) {

        e.preventDefault();

        document.getElementById('deleteCharacterBtn')?.click();

    }

    // Ctrl+F2 - Save
    else if ((e.ctrlKey || e.metaKey) && e.key === 'F2' && !e.shiftKey) {
        e.preventDefault();
        document.getElementById('saveBtn')?.click();
    }

    // Ctrl+Shift+F2 - Save As
    else if ((e.ctrlKey || e.metaKey) && e.key === 'F2' && e.shiftKey) {
        e.preventDefault();
        document.getElementById('saveAsBtn')?.click();
    }

    // Ctrl+F3 - Load
    else if ((e.ctrlKey || e.metaKey) && e.key === 'F3' && !e.shiftKey) {
        e.preventDefault();
        document.getElementById('loadBtn')?.click();
    }

    // Ctrl+Shift+L - Clear Server Log

    else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'L') {

        e.preventDefault();

        document.getElementById('clearLogBtn')?.click();

    }

    // Shift+F4 - Clear Current Character

    else if (e.key === 'F4' && e.shiftKey && !e.ctrlKey && !e.altKey) {

        e.preventDefault();

        document.getElementById('clearBtn')?.click();

    }

    // Ctrl+Q - Exit

    else if ((e.ctrlKey || e.metaKey) && e.key === 'q' && !e.shiftKey) {

        e.preventDefault();

        document.getElementById('exitBtn')?.click();

    }



    // === VIEW MENU SHORTCUTS ===

    // F9 - Toggle Front/Back

    else if (e.key === 'F9' && !e.ctrlKey && !e.shiftKey && !e.altKey) {

        e.preventDefault();

        document.getElementById('toggleSheetFront')?.click();

    }

    // Shift+F8 - Dark Mode

    else if (e.key === 'F8' && e.shiftKey && !e.ctrlKey && !e.altKey) {

        e.preventDefault();

        document.getElementById('toggleDarkMode')?.click();

    }



    // === TOOLS MENU SHORTCUTS ===

    // Ctrl+F7 - Chat

    else if ((e.ctrlKey || e.metaKey) && e.key === 'F7' && !e.shiftKey) {

        e.preventDefault();

        document.getElementById('toggleChat')?.click();

    }

    // Ctrl+F9 - Raw Command Mode

    else if ((e.ctrlKey || e.metaKey) && e.key === 'F9' && !e.shiftKey) {

        e.preventDefault();

        document.getElementById('toggleRawCommand')?.click();

    }

    // Ctrl+Alt+F6 OR Ctrl+Shift+Period - Cycle through open windows (app-level Alt+Tab style)
    else if (
        (
            e.ctrlKey && e.altKey && e.key === 'F6' && !e.shiftKey && !e.metaKey
        ) || (
            e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === 'Period'
        )
    ) {
        e.preventDefault();
        if (typeof window.cycleOpenWindows === 'function') {
            window.cycleOpenWindows();
        }
    }

    // Ctrl+Alt+F7 OR Ctrl+Shift+Comma - Minimize all open windows (app-level Show Desktop)
    else if (
        (
            e.ctrlKey && e.altKey && e.key === 'F7' && !e.shiftKey && !e.metaKey
        ) || (
            e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && e.code === 'Comma'
        )
    ) {
        e.preventDefault();
        let minimizedCount = 0;
        if (typeof window.minimizeAllWindows === 'function') {
            minimizedCount = window.minimizeAllWindows() || 0;
        }

        if (typeof window.showExperienceNotification === 'function') {
            if (minimizedCount > 0) {
                window.showExperienceNotification(
                    `Minimized ${minimizedCount} window${minimizedCount === 1 ? '' : 's'}`,
                    '#2196F3',
                    'white',
                    1800
                );
            } else {
                window.showExperienceNotification('No open windows to minimize', '#607D8B', 'white', 1500);
            }
        }
    }



    // === HELP MENU SHORTCUTS ===

    // Shift+F1 - Quick Start Guide

    else if (e.key === 'F1' && e.shiftKey && !e.ctrlKey && !e.altKey) {

        e.preventDefault();

        document.getElementById('showQuickStartBtn')?.click();

    }

    // Note: Ctrl+F1 is handled by individual stat field handlers for context-specific help

});



// Global History removed (moved to js/core/storage.js)

// Re-adding essential history functions that were removed



// Add dice roll to history
// NOTE: app.js is loaded after storage.js, so this function must preserve
// storage.js behavior (dedupe + persistence) to avoid losing history on reload.

function addDiceRollToHistory(rollData) {

    if (!window.diceRollHistory) window.diceRollHistory = [];

    if (!rollData) return false;
    const now = Date.now();

    // Normalize timestamp to a Date object for stable dedupe/sort behavior
    const normalizedTimestamp = rollData.timestamp instanceof Date
        ? rollData.timestamp
        : new Date(rollData.timestamp || now);
    const normalizedReceivedAt = rollData.receivedAt instanceof Date
        ? rollData.receivedAt
        : new Date(rollData.receivedAt || now);

    if (isNaN(normalizedTimestamp.getTime())) {
        return false;
    }

    rollData.timestamp = normalizedTimestamp;
    rollData.receivedAt = isNaN(normalizedReceivedAt.getTime()) ? new Date(now) : normalizedReceivedAt;

    // Normalize fields used for duplicate detection.
    const normalizedPlayer = String(rollData.playerName || '').trim();
    const normalizedRaw = String(rollData.raw || '').replace(/\r/g, '').trim();
    const normalizedExpression = String(
        rollData.parsed?.expression ||
        rollData.parsed?.request ||
        rollData.skillName ||
        ''
    ).trim();
    const normalizedResult = String(
        rollData.parsed?.result !== undefined ? rollData.parsed.result : (rollData.result || '')
    ).trim();
    const normalizedSourceTimestamp = String(rollData.sourceTimestamp || rollData.parsed?.timestamp || '').trim();
    const normalizedTimestampMs = normalizedTimestamp.getTime();
    const embeddedDiceDebugActiveUntil = parseInt(window.__embeddedDiceDebugActiveUntil || '0', 10) || 0;
    const shouldLogEmbeddedDiceDebug = embeddedDiceDebugActiveUntil > Date.now();

    function logEmbeddedDiceHistory(stage, extra) {
        if (!shouldLogEmbeddedDiceDebug) return;
        try {
            const payload = Object.assign({
                stage: stage,
                requestId: String(window.__embeddedDiceLastRequestId || ''),
                playerName: normalizedPlayer,
                expression: normalizedExpression,
                result: normalizedResult,
                raw: normalizedRaw.slice(0, 180),
                sourceTimestamp: normalizedSourceTimestamp,
                historyLen: Array.isArray(window.diceRollHistory) ? window.diceRollHistory.length : 0
            }, extra || {});
            console.log('[coc-dice-history][' + stage + '][' + String(window.__embeddedDiceLastRequestId || '-') + ']', payload);
        } catch (eLog) { /* ignore */ }
    }

    // Persist normalized raw to reduce variation across sources.
    if (normalizedRaw) {
        rollData.raw = normalizedRaw;
    }

    // Duplicate check mirrors storage.js behavior
    let duplicateMatchMeta = null;
    const exists = window.diceRollHistory.some(r => {
        if (!r) return false;
        const ts = r.timestamp instanceof Date ? r.timestamp.getTime() : new Date(r.timestamp).getTime();
        const rPlayer = String(r.playerName || '').trim();
        const rRaw = String(r.raw || '').replace(/\r/g, '').trim();
        const rExpression = String(
            r.parsed?.expression ||
            r.parsed?.request ||
            r.skillName ||
            ''
        ).trim();
        const rResult = String(
            r.parsed?.result !== undefined ? r.parsed.result : (r.result || '')
        ).trim();
        const rSourceTimestamp = String(r.sourceTimestamp || r.parsed?.timestamp || '').trim();

        // Primary: exact source timestamp or parsed timestamp + player + raw line
        const sameMoment = (
            !!rSourceTimestamp &&
            !!normalizedSourceTimestamp &&
            rSourceTimestamp === normalizedSourceTimestamp
        ) || ts === normalizedTimestampMs;
        const rawMatch = sameMoment &&
            rPlayer === normalizedPlayer &&
            rRaw && normalizedRaw &&
            rRaw === normalizedRaw;

        if (rawMatch) {
            duplicateMatchMeta = {
                reason: 'raw+moment',
                matchedTimestampMs: ts,
                matchedSourceTimestamp: rSourceTimestamp
            };
            return true;
        }

        // Fallback: source timestamp + player + expression + result
        // This catches duplicate processing when line formatting differs.
        const sourceMatch = !!rSourceTimestamp && !!normalizedSourceTimestamp &&
            rSourceTimestamp === normalizedSourceTimestamp &&
            rPlayer === normalizedPlayer &&
            rExpression === normalizedExpression &&
            rResult === normalizedResult;

        if (sourceMatch) {
            duplicateMatchMeta = {
                reason: 'source+expression+result',
                matchedTimestampMs: ts,
                matchedSourceTimestamp: rSourceTimestamp
            };
            return true;
        }

        // Final fallback: parsed timestamp + player + expression + result
        const finalMatch = ts === normalizedTimestampMs &&
            rPlayer === normalizedPlayer &&
            rExpression === normalizedExpression &&
            rResult === normalizedResult;
        if (finalMatch) {
            duplicateMatchMeta = {
                reason: 'timestamp+expression+result',
                matchedTimestampMs: ts,
                matchedSourceTimestamp: rSourceTimestamp
            };
        }
        return finalMatch;
    });

    if (exists) {
        logEmbeddedDiceHistory('duplicate-skip', Object.assign({
            normalizedTimestampMs: normalizedTimestampMs,
            normalizedSourceTimestamp: normalizedSourceTimestamp
        }, duplicateMatchMeta || {}));
        if (typeof window.pushCocMixedLogEvent === 'function' && typeof window.buildCocMixedRollEvent === 'function') {
            window.pushCocMixedLogEvent(window.buildCocMixedRollEvent(rollData));
        }
        return false;
    }

    const historyLenBeforePush = window.diceRollHistory.length;
    window.diceRollHistory.push(rollData);
    logEmbeddedDiceHistory('added', {
        historyLenBeforePush: historyLenBeforePush,
        historyLenAfterPush: window.diceRollHistory.length,
        normalizedTimestampMs: normalizedTimestampMs,
        normalizedSourceTimestamp: normalizedSourceTimestamp
    });
    if (typeof window.pushCocMixedLogEvent === 'function' && typeof window.buildCocMixedRollEvent === 'function') {
        window.pushCocMixedLogEvent(window.buildCocMixedRollEvent(rollData));
    }
    window.diceRollHistory.sort((a, b) => {
        const aReceived = a.receivedAt instanceof Date ? a.receivedAt.getTime() : new Date(a.receivedAt || a.timestamp || 0).getTime();
        const bReceived = b.receivedAt instanceof Date ? b.receivedAt.getTime() : new Date(b.receivedAt || b.timestamp || 0).getTime();
        return aReceived - bReceived;
    });
    try {
        window.dispatchEvent(new CustomEvent('coc-dice-history-updated', {
            detail: { rollData: rollData, source: 'app-live' }
        }));
    } catch (e) { /* ignore */ }

    // Keeper-side player activity update (kept in sync with storage.js behavior)
    const activityLogin = String(rollData.actorLogin || rollData.loginUsername || '').trim();
    const activitySelf = window.loginManager && typeof window.loginManager.getUsername === 'function'
        ? String(window.loginManager.getUsername() || '').trim() : '';
    const activityGame = window.loginManager && typeof window.loginManager.getActiveGameState === 'function'
        ? window.loginManager.getActiveGameState() : null;
    const activityKeeper = activityGame && activityGame.gameName
        ? activityGame.verified === true && activitySelf &&
            String(activityGame.gm || '').toLowerCase() === activitySelf.toLowerCase()
        : typeof window.isKeeperMode === 'function' && window.isKeeperMode();
    if (activityKeeper && activityLogin && activityLogin.toLowerCase() !== activitySelf.toLowerCase() &&
        !window.currentlyViewingPlayerSheet) {

        const activityKey = 'coc_player_activity_' + activityLogin;
        appStorage.setItem(activityKey, Date.now().toString());

        const playerListKey = 'coc_keeper_player_list';
        const stored = appStorage.getItem(playerListKey);
        const sessionNames = stored ? JSON.parse(stored) : [];

        if (!sessionNames.some(name => String(name).toLowerCase() === activityLogin.toLowerCase()) &&
            typeof autoRequestPlayerSheet === 'function') {
            autoRequestPlayerSheet(activityLogin);
        }
    }

    // Persist history for reload-to-reload durability
    if (typeof window.saveDiceHistoryToLocalStorage === 'function') {
        window.saveDiceHistoryToLocalStorage();
    }
    if (typeof window.saveRollEntry === 'function') {
        window.saveRollEntry(rollData);
    }

    return true;

}



// Add chat message to history

function addChatMessageToHistory(messageData) {

    if (!window.chatMessageHistory) window.chatMessageHistory = [];

    const now = Date.now();
    const sourceTimestamp = messageData && messageData.timestamp instanceof Date
        ? messageData.timestamp.getTime()
        : new Date((messageData && messageData.timestamp) || now).getTime();
    const receivedTimestamp = messageData && messageData.receivedAt instanceof Date
        ? messageData.receivedAt.getTime()
        : new Date((messageData && messageData.receivedAt) || now).getTime();
    const normalizedMessage = {
        ...messageData,
        timestamp: new Date(isNaN(sourceTimestamp) ? now : sourceTimestamp),
        receivedAt: new Date(isNaN(receivedTimestamp) ? now : receivedTimestamp)
    };

    // Skip sync-related messages - these should never be in chat history
    const text = normalizedMessage.message || '';
    if (text.startsWith('SHEET_SYNC_CHUNK:') ||
        text.startsWith('SHEET_SYNC_SIGNAL:') ||
        text.startsWith('SHEET_SYNC_COMPRESSED:') ||
        text.startsWith('SHEET_SYNC:') ||
        text.startsWith('HANDOUT_CHUNK:') ||
        text.startsWith('HANDOUT:') ||
        text.startsWith('HOUSE_RULES:') ||
        text.startsWith('WALLPAPER_SUGGEST:') ||
        text.startsWith('NAME_MAP:') ||
        text.startsWith('E2EE_KEYV1:') ||
        text.startsWith('E2EE_KEYREQV1:') ||
        text.startsWith('D6_SHEET_PUSH:') ||
        text.startsWith('M0_MUTATION_PUSH:') ||
        text.startsWith('ALIENS_SHEET_PUSH:')) {
        return;
    }

    // Filter out old status warnings (> 4 hours old) - don't add them at all

    const FOUR_HOURS = 4 * 60 * 60 * 1000;

    const msgTime = normalizedMessage.timestamp.getTime();

    const msgAge = now - msgTime;

    const isStatusWarning = text.includes('is unconscious') ||

        text.includes('is UNCONSCIOUS') ||

        text.includes('is DYING') ||

        text.includes('is dead') ||

        text.includes('MAJOR WOUND') ||

        text.includes('INSTANT DEATH') ||

        text.includes('survival roll') ||

        text.includes('weekly healing');

    // Skip old status warnings entirely

    if (isStatusWarning && msgAge > FOUR_HOURS) {

        return; // Don't add old status warnings

    }

    // Check for duplicates before adding

    const exists = window.chatMessageHistory.some(m =>

        m.timestamp.getTime() === normalizedMessage.timestamp.getTime() &&

        m.from === normalizedMessage.from &&

        m.message === normalizedMessage.message

    );



    if (!exists) {

        window.chatMessageHistory.push(normalizedMessage);
        if (typeof window.pushCocMixedLogEvent === 'function' && typeof window.buildCocMixedChatEvent === 'function') {
            window.pushCocMixedLogEvent(window.buildCocMixedChatEvent(normalizedMessage));
        }

        window.chatMessageHistory.sort((a, b) => {
            const aReceived = a.receivedAt instanceof Date ? a.receivedAt.getTime() : new Date(a.receivedAt || a.timestamp || 0).getTime();
            const bReceived = b.receivedAt instanceof Date ? b.receivedAt.getTime() : new Date(b.receivedAt || b.timestamp || 0).getTime();
            return aReceived - bReceived;
        });

        // Save to localStorage for persistence across reloads

        if (!normalizedMessage.fromRawReplay && typeof saveChatHistoryToLocalStorage === 'function') {

            saveChatHistoryToLocalStorage();

        }

        window.dispatchEvent(new CustomEvent('coc-chat-history-updated', {
            detail: {
                message: normalizedMessage
            }
        }));

    } else if (typeof window.pushCocMixedLogEvent === 'function' && typeof window.buildCocMixedChatEvent === 'function') {
        window.pushCocMixedLogEvent(window.buildCocMixedChatEvent(normalizedMessage));
    }

}



// Check for new items and show popups

function checkAndShowNewItems() {

    const keeperMode = window.isKeeperMode();

    const playerName = window.getPlayerName(); // Use window.getPlayerName() for consistency



    // Ensure counters are initialized

    if (typeof window.lastDiceRollCount === 'undefined') window.lastDiceRollCount = 0;

    if (typeof window.lastChatMessageCount === 'undefined') window.lastChatMessageCount = 0;



    // Check for new dice rolls

    if (diceRollHistory.length > window.lastDiceRollCount) {

        const newRolls = diceRollHistory.slice(window.lastDiceRollCount);



        newRolls.forEach(roll => {
            // Skip old rolls (older than 2 minutes) to prevent flood on reload
            if (roll.timestamp) {
                const rollTime = roll.timestamp instanceof Date ? roll.timestamp.getTime() : new Date(roll.timestamp).getTime();
                const rollAge = Date.now() - rollTime;
                if (rollAge > 120000) return; // 2 minutes
            }

            // Show popups for all rolls when panels are not visible

            // The showDiceRollPopup function will check panel visibility and suppress if needed

            // In keeper mode: show all rolls (including own rolls and other players)

            // In player mode: show own rolls + broadcast rolls from others (with prefix)

            // When keeper enables broadcast, server sends other players' rolls to this player

            // Those broadcast rolls should be displayed with the roller's name prefix

            if (keeperMode) {

                // Keeper sees all rolls

                showDiceRollPopup(roll);

            } else {

                // Player sees all rolls - own rolls display normally,

                // broadcast rolls from others display with roller's name prefix

                // (prefix logic is in showDiceRollPopup based on isOwnRoll check)

                showDiceRollPopup(roll);

            }

        });

        window.lastDiceRollCount = diceRollHistory.length;

    }



    // Check for new chat messages

    if (chatMessageHistory.length > window.lastChatMessageCount) {

        const newMessages = chatMessageHistory.slice(window.lastChatMessageCount);



        newMessages.forEach(msg => {
            // Skip old messages (older than 2 minutes) to prevent flood on reload
            if (msg.timestamp) {
                const msgTime = msg.timestamp instanceof Date ? msg.timestamp.getTime() : new Date(msg.timestamp).getTime();
                const msgAge = Date.now() - msgTime;
                if (msgAge > 120000) return; // 2 minutes
            }

            // Normalize 'to' field for case-insensitive comparison

            const msgToUpper = msg.to ? msg.to.toUpperCase() : '';
            const isKeeperIdentity = typeof window.isKeeperChatIdentity === 'function'
                ? window.isKeeperChatIdentity
                : (name) => {
                    const upper = (name || '').toString().trim().toUpperCase();
                    return upper === 'SL' || upper === 'KEEPER';
                };

            const chatLogin = String(window.loginManager?.getUsername?.() || '').toUpperCase();
            const isForThisPlayer = msgToUpper === playerName.toUpperCase() || (!!chatLogin && msgToUpper === chatLogin);
            const isForKeeperTarget = isKeeperIdentity(msg.to);

            const isBroadcast = msgToUpper === 'ALL';



            // Don't show messages sent by yourself (including keeper's own messages)

            const isSentByMe = msg.isLocalChat || (msg.senderLogin && chatLogin
                ? msg.senderLogin.toUpperCase() === chatLogin
                : keeperMode ? isKeeperIdentity(msg.from) : (msg.from === playerName));



            // Check if this is an initiative request (keeper shouldn't see their own requests)

            const isInitiativeRequest = msg.message && msg.message.includes('INITIATIVE REQUEST');



            // For initiative requests, check if we've already shown this one (prevents duplicates on reload)

            if (isInitiativeRequest) {

                const msgId = `init_req_${msg.from}_${msg.timestamp || ''}_${(msg.message || '').substring(0, 50)}`;

                const seenRequests = JSON.parse(sessionStorage.getItem('coc_seen_initiative_requests') || '[]');

                if (seenRequests.includes(msgId)) {

                    return; // Already shown this initiative request

                }

                // Mark as seen

                seenRequests.push(msgId);

                // Keep only last 50 to prevent unbounded growth

                if (seenRequests.length > 50) seenRequests.shift();

                sessionStorage.setItem('coc_seen_initiative_requests', JSON.stringify(seenRequests));

            }



            // Show messages for this player or broadcast messages, but not messages sent by yourself

            // Exception: Keeper sees all messages EXCEPT their own initiative requests

            const shouldShow = !isSentByMe && (isForThisPlayer || isForKeeperTarget || isBroadcast || (keeperMode && !isInitiativeRequest));



            if (shouldShow) {

                showChatMessagePopup(msg);

            }

        });

        window.lastChatMessageCount = chatMessageHistory.length;

    }

}



// Detect technical (non-gameplay) errors returned by the roller

function isRollTechnicalError(resultText) {

    if (!resultText) return false;

    const lower = String(resultText).toLowerCase();

    return lower.includes('syntax error');

}



// Find checkbox for a skill by skill name

function findSkillCheckbox(skillName) {

    // Strip /2 or /5 suffix for half/fifth rolls (e.g., "Dodge/2" -> "Dodge", "Shotgun/5" -> "Shotgun")

    let cleanedName = (skillName || '').replace(/\/[25]$/, '');

    // Strip difficulty tags like [Hard], [Extremely Hard], [Easy], [Super Easy], etc.
    // These are added by the 1990s difficulty menu (e.g., "Shotgun [Hard]" -> "Shotgun")
    cleanedName = cleanedName.replace(/\s*\[[^\]]+\]\s*/g, '').trim();



    const normalizeBasic = (name) => (name || '').toLowerCase().replace(/\s+/g, '').replace(/[()]/g, '');

    const normalizeKey = (name) => normalizeBasic(name).replace(/[^a-z0-9]/g, '');



    const normalizedSkillName = normalizeBasic(cleanedName);

    const normalizedSkillKey = normalizeKey(cleanedName);

    // Base key strips parenthetical specializations (e.g., Survival (Desert) -> survival)

    const normalizedBaseKey = normalizeKey(cleanedName.replace(/\(.*?\)/, ''));



    // Common skill mappings (keys are normalized/alphanumeric)

    const skillMappings = {

        dodge: 'check_dodge',

        idea: 'check_idea',

        luck: 'check_luck',

        know: 'check_know',

        accounting: 'check_accounting',

        anthropology: 'check_anthropology',

        archaeology: 'check_archaeology',

        astronomy: 'check_astronomy',

        bargain: 'check_bargain',

        biology: 'check_biology',

        botany: 'check_botany',

        camouflage: 'check_camouflage',

        chemistry: 'check_chemistry',

        climb: 'check_climb',

        conceal: 'check_conceal',

        creditrating: 'check_creditRating',

        cthulhumythos: 'check_cthulhu',

        debate: 'check_debate',

        diagnosedisease: 'check_diagnoseDisease',

        disguise: 'check_disguise',

        electricalrepair: 'check_electricalRepair',

        fasttalk: 'check_fastTalk',

        fasttalker: 'check_fastTalk',

        firstaid: 'check_firstAid',

        geology: 'check_geology',

        hide: 'check_hide',

        history: 'check_history',

        intimidate: 'check_intimidate',

        jump: 'check_jump',

        law: 'check_law',

        libraryuse: 'check_libraryUse',

        linguist: 'check_linguist',

        listen: 'check_listen',

        locksmith: 'check_locksmith',

        makemaps: 'check_makeMaps',

        martialarts: 'check_martialArts',

        mechanicalrepair: 'check_mechanicalRepair',

        medicine: 'check_medicine',

        naturalhistory: 'check_naturalHistory',

        naturalworld: 'check_naturalWorld',

        navigate: 'check_navigate',

        occult: 'check_occult',

        operateheavymachine: 'check_operateHeavyMachine',

        operateheavymachinery: 'check_operateHeavyMachine',

        ophvmachine: 'check_operateHeavyMachine',

        oratory: 'check_oratory',

        persuade: 'check_persuade',

        pharmacy: 'check_pharmacy',

        photography: 'check_photography',

        physics: 'check_physics',

        pickpocket: 'check_pickPocket',

        psychoanalysis: 'check_psychoanalysis',

        psychology: 'check_psychology',

        ride: 'check_ride',

        sing: 'check_sing',

        sneak: 'check_sneak',

        spothidden: 'check_spotHidden',

        swim: 'check_swim',

        throw: 'check_throw',

        track: 'check_track',

        treatdisease: 'check_treatDisease',

        treatpoison: 'check_treatPoison',

        zoology: 'check_zoology',

        readwriteenglish: 'check_readWriteEng',

        readwriteeng: 'check_readWriteEng',

        driveauto: 'check_driveAuto',

        pilotaircraft: 'check_pilotAircraft',

        // 7e additions / specializations

        appraise: 'check_appraise',

        artcraft: 'check_artCraft',

        charm: 'check_charm',

        fighting: 'check_fighting',

        brawling: 'check_fighting',

        fightingbrawl: 'check_fighting',

        firearmshandgun: 'check_handgun',

        firearmsrifleshotgun: 'check_rifle',

        handgun: 'check_handgun',

        rifle: 'check_rifle',

        shotgun: 'check_rifle',

        science: 'check_science',

        sleightofhand: 'check_sleightOfHand',

        stealth: 'check_stealth',

        survival: 'check_survival',

        languageother: 'check_languageOther',

        languageown: 'check_languageOwn',

        // 1990s combat skills

        axe: 'check_axe',

        blackjack: 'check_blackjack',

        club: 'check_club',

        knife: 'check_knife',

        sabre: 'check_sabre',

        sword: 'check_sword',

        machinegun: 'check_machineGun',

        smg: 'check_smg',

        submachinegun: 'check_smg',

        fistpunch: 'check_fistPunch',

        headbutt: 'check_headButt',

        kick: 'check_kick',

        grapple: 'check_grapple'

    };



    const lookupKeys = [normalizedSkillKey, normalizedBaseKey, normalizedSkillName];



    // Check fixed weapon names FIRST for 1990s (weapons 1-4: Fist/Punch, Head Butt, Kick, Grapple)

    // These have fixed names printed on the sheet with checkbox IDs check_weapon1-4

    const is1990s = document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s');

    if (is1990s) {

        const fixedWeaponNames = {

            1: ['fist', 'fistpunch', 'fist/punch', 'punch'],

            2: ['headbutt', 'head butt'],

            3: ['kick'],

            4: ['grapple']

        };

        for (const [weaponNum, names] of Object.entries(fixedWeaponNames)) {

            if (names.some(name => normalizedSkillKey === name || normalizedBaseKey === name)) {

                const checkbox = document.getElementById(`check_weapon${weaponNum}`);

                if (checkbox) return checkbox;

            }

        }

    }



    for (const key of lookupKeys) {

        if (skillMappings[key]) {

            return document.getElementById(skillMappings[key]);

        }

    }



    // Prefix matches to handle typed/specialized skills (e.g., Survival (Desert))

    const prefixMappings = {

        survival: 'check_survival',

        science: 'check_science',

        artcraft: 'check_artCraft',

        languageother: 'check_languageOther',

        languageown: 'check_languageOwn',

        fighting: 'check_fighting',

        brawling: 'check_fighting'

    };



    for (const key of lookupKeys) {

        if (!key) continue;

        for (const prefix in prefixMappings) {

            if (key.startsWith(prefix)) {

                const checkboxId = prefixMappings[prefix];

                if (checkboxId) return document.getElementById(checkboxId);

            }

        }

    }



    // Check for Drive, Pilot, Read/Write, Speak (with type in parentheses)

    // Note: Check for specific variants first before generic drive/pilot

    const skillNameLower = cleanedName.toLowerCase();

    if (skillNameLower.includes('driveauto') || skillNameLower === 'drive(auto)') {

        return document.getElementById('check_driveAuto');

    }

    if (skillNameLower.includes('pilotaircraft') || skillNameLower === 'pilot(aircraft)') {

        return document.getElementById('check_pilotAircraft');

    }

    if (skillNameLower.startsWith('drive')) {

        return document.getElementById('check_drive');

    }

    if (skillNameLower.startsWith('pilot')) {

        return document.getElementById('check_pilot');

    }

    if (skillNameLower.startsWith('read/write')) {

        // Try to find the specific language checkbox

        const match = cleanedName.match(/Read\/Write \((.+)\)/i);

        if (match) {

            const language = match[1].toLowerCase().replace(/\s+/g, '');

            // Try readWrite1-3

            for (let i = 1; i <= 3; i++) {

                const typeField = document.getElementById(`skill_readWrite${i}_type`);

                if (typeField && typeField.value.toLowerCase().replace(/\s+/g, '') === language) {

                    return document.getElementById(`check_readWrite${i}`);

                }

            }

        }

        // Default to first one if not found

        return document.getElementById('check_readWrite1');

    }

    if (skillNameLower.startsWith('speak')) {

        // Try to find the specific language checkbox

        const match = cleanedName.match(/Speak \((.+)\)/i);

        if (match) {

            const language = match[1].toLowerCase().replace(/\s+/g, '');

            // Try speak1-3

            for (let i = 1; i <= 3; i++) {

                const typeField = document.getElementById(`skill_speak${i}_type`);

                if (typeField && typeField.value.toLowerCase().replace(/\s+/g, '') === language) {

                    return document.getElementById(`check_speak${i}`);

                }

            }

        }

        // Default to first one if not found

        return document.getElementById('check_speak1');

    }



    // Check custom skills (all slots)

    const customNameFields = document.querySelectorAll('input[id^="skill_custom"][id$="_name"]');

    for (const nameField of customNameFields) {

        const match = nameField.id.match(/^skill_custom(\d+)_name$/);

        if (!match) continue;

        const idx = match[1];

        const customName = normalizeBasic(nameField.value);

        const customKey = normalizeKey(nameField.value);

        if (customName === normalizedSkillName ||

            customKey === normalizedSkillKey ||

            customKey === normalizedBaseKey) {

            const checkbox = document.getElementById(`check_custom${idx}`);

            if (checkbox) return checkbox;

        }

    }



    // Check weapons (weapon5+) by matching weapon name field

    const weaponNameFields = document.querySelectorAll('input[id^="weapon"][id$="_name"]');

    for (const nameField of weaponNameFields) {

        const match = nameField.id.match(/^weapon(\d+)_name$/);

        if (!match) continue;

        const idx = match[1];

        const weaponName = normalizeKey(nameField.value);

        if (weaponName &&

            (weaponName === normalizedSkillKey || weaponName === normalizedBaseKey)) {

            const checkbox = document.getElementById(`check_weapon${idx}`);

            if (checkbox) return checkbox;

        }

    }



    // Not found

    return null;

}

window.findSkillCheckbox = findSkillCheckbox;



// Track shown popups to prevent duplicates
const shownPopupIds = new Set();

// Show popup notification for dice roll

function showDiceRollPopup(rollData) {

    // V67 FLAG GATE: Block popups while the global startup flag is true.

    if (window.startupMuteActive) {

        return;

    }

    // Prevent duplicate popups for the same roll
    if (rollData && rollData.timestamp && rollData.raw) {
        const popupId = (rollData.timestamp instanceof Date ? rollData.timestamp.getTime() : rollData.timestamp) +
                        '_' + (rollData.playerName || 'unknown') +
                        '_' + rollData.raw;
        if (shownPopupIds.has(popupId)) {
            return; // Already shown this popup
        }
        shownPopupIds.add(popupId);

        // Limit set size to prevent memory issues
        if (shownPopupIds.size > 100) {
            const arr = Array.from(shownPopupIds);
            shownPopupIds.clear();
            arr.slice(-50).forEach(id => shownPopupIds.add(id));
        }
    }



    // V61 STARTUP MUTE: Block all popups for the first 4 seconds of page load

    // This prevents the "shower of results" from history loading

    // V62 Check Removed



    // Check if any app with suppressDicePopups is open and not minimized
    let isAppSuppressingPopups = false;
    try {
        var suppressPanels = document.querySelectorAll('[data-suppress-dice-popups="true"]');
        for (var dp = 0; dp < suppressPanels.length; dp++) {
            var ap = suppressPanels[dp];
            if (ap && window.getComputedStyle(ap).display !== 'none' && !ap.classList.contains('minimized')) {
                isAppSuppressingPopups = true;
                break;
            }
        }
    } catch (e) { /* ignore */ }

    // Check if panels are open to suppress NOTIFICATION popups (but NOT SAN loss dialogs)

    const shouldSuppressNotification = isAppSuppressingPopups;



    // Get or create notification stack

    if (typeof notificationStack === 'undefined') {

        window.notificationStack = [];

    }



    const NOTIFICATION_START_TOP = 80;

    const NOTIFICATION_SPACING = 10;



    // Calculate position

    let topPosition = NOTIFICATION_START_TOP;

    if (notificationStack.length > 0) {

        const lastNotif = notificationStack[notificationStack.length - 1];

        const lastRect = lastNotif.getBoundingClientRect();

        topPosition = parseInt(lastNotif.style.top) + lastRect.height + NOTIFICATION_SPACING;

    }



    // Determine styling based on result

    const resultText = rollData.result;

    const resultNumber = parseFloat(resultText);

    const isNegativeResult = !isNaN(resultNumber) && resultNumber < 0;



    // Check for failure keywords (handles "101 Misslyket uansett" and similar)

    const resultLower = resultText.toLowerCase();

    const hasFailKeyword = resultLower.includes('miss') || resultLower.includes('fail') ||

        resultLower.includes('misslyket') || resultLower.includes('uansett');

    // Parse final result margin from strings like "-61+5 = -56"
    const extractResultMargin = (text) => {

        const raw = String(text || '').trim();

        if (!raw) return null;

        const eqMatch = raw.match(/=\s*(-?\d+)\s*$/);

        if (eqMatch) {

            const val = parseInt(eqMatch[1], 10);

            return Number.isFinite(val) ? val : null;

        }



        const firstVal = parseFloat(raw);

        return Number.isFinite(firstVal) ? firstVal : null;

    };

    const isTechnicalError = isRollTechnicalError(resultText);



    // Extract roll value from parsed data - parse multi-dice rolls correctly

    let rollValue = '?';

    if (rollData.parsed && rollData.parsed.diceRolls) {

        const rollParts = rollData.parsed.diceRolls.split('|');

        const firstPart = rollParts[0];



        // Check if multiple dice (contains dots: "5:1.5:4.5:3")

        if (firstPart.includes('.')) {

            const diceValues = [];

            const individualRolls = firstPart.split('.');

            for (const dieRoll of individualRolls) {

                const match = dieRoll.match(/\d+:(\d+)/);

                if (match) {

                    diceValues.push(match[1]);

                }

            }

            if (diceValues.length > 0) {

                // Extract operators from expression to properly display subtraction

                // Expression format: "Label"1D3-1D4+1D6 etc.

                let operators = [];

                if (rollData.parsed && rollData.parsed.expression) {

                    const expression = rollData.parsed.expression;

                    const formulaMatch = expression.match(/"[^"]*"(.+)/);

                    if (formulaMatch) {

                        const formula = formulaMatch[1];

                        // Find all operators between dice terms (+ or -)

                        // First term has no operator (implicit +), subsequent terms have +/-

                        const opMatches = formula.match(/[+-](?=\d*[Dd])/g);

                        if (opMatches) {

                            operators = opMatches;

                        }

                    }

                }



                // Build display string with correct operators

                let displayParts = [diceValues[0]];

                for (let i = 1; i < diceValues.length; i++) {

                    const op = operators[i - 1] || '+';

                    displayParts.push(op + diceValues[i]);

                }

                rollValue = displayParts.join('');

            }

        } else {

            // Single die: "100:93" or "100:00" (00 means 100 on percentile dice)

            const match = firstPart.match(/(\d+):(\d+)/);

            if (match) {

                const dieSize = parseInt(match[1]);

                let dieResult = match[2];

                // Handle 00 as 100 for d100 rolls (percentile dice notation)

                if (dieSize === 100 && (dieResult === '00' || dieResult === '0')) {

                    dieResult = '100';

                }

                rollValue = dieResult;

            }

        }

    }



    // Extract constant modifiers from expression and append to rollValue breakdown

    // Expression format: "Label"1D10+1D4+2 or "Label"2D6-3

    if (rollData.parsed && rollData.parsed.expression && rollValue !== '?') {

        const expression = rollData.parsed.expression;

        // Get the formula part after the quoted label

        const formulaMatch = expression.match(/"[^"]*"(.+)/);

        if (formulaMatch) {

            const formula = formulaMatch[1];

            // Find constant modifiers: +N or -N that are NOT part of dice notation (not preceded by D)

            // Match patterns like +2, -3, +10 but not the D10 or D4 parts

            const constantMatches = formula.match(/(?<![Dd])([+-]\d+)(?![Dd])/g);

            if (constantMatches) {

                // Append each constant to the roll breakdown

                for (const constant of constantMatches) {

                    rollValue += constant;

                }

            }

        }

    }



    let emoji = '';

    let bgColor = '#4CAF50';

    let textColor = 'white';

    let displayResult = resultText;

    let isSuccess = false;

    let isCritSuccess = false;

    let isCritFail = false;



    // FIRST: Check for impale independently (for impaling weapons, impale = roll ≤ 20% of skill)

    let isImpale = false;

    let isMalfunction = false;

    let isWeaponRoll = false;

    let weaponName = '';

    let skillValue = null;



    // Extract skill/weapon name and value from expression

    let isStatRollD20 = false;

    let statValue = null;

    let statName = '';



    // Flag to detect damage rolls (e.g., "Blackjack Damage"1D8) - these should NOT show crit/fumble

    let isDamageRoll = false;

    // Captured difficulty label from expression, e.g. [Hard], [Extremely Hard]
    let difficultyTag1990s = '';



    if (rollData.parsed && rollData.parsed.expression) {

        const expression = rollData.parsed.expression;



        // Check if this is a damage roll (label contains "Damage")

        // Damage rolls format: "WeaponName Damage"1D8+... - should skip skill/crit logic

        const damageRollMatch = expression.match(/"([^"]+)\s+Damage"/i);

        if (damageRollMatch) {

            isDamageRoll = true;

            weaponName = damageRollMatch[1].trim();

            // Don't set skillValue for damage rolls - it's not a skill check

        }



        // Match pattern: "Name"<number> (e.g., ".45 automatic"200) - only for attack rolls

        const skillMatch = expression.match(/"([^"]+)"\s*(\d+)/);

        if (skillMatch && !isDamageRoll) {

            weaponName = skillMatch[1].trim();  // Trim whitespace from weapon name

            skillValue = parseInt(skillMatch[2]);

            // Capture difficulty tag from the quoted skill/weapon label when present.
            const difficultyMatch = weaponName.match(/\[([^\]]+)\]/);
            if (difficultyMatch) {
                difficultyTag1990s = difficultyMatch[1].trim().toLowerCase();
            }



            // Check if this is a weapon roll by looking in WEAPON_DATABASE (4e, 7e, or 1990s)

            // Check for all 7e variants to properly exclude impale detection for 7e systems

            const is7e = document.body.classList.contains('system-coc-7e') ||

                document.body.classList.contains('system-coc-7e-1920') ||

                document.body.classList.contains('system-coc-7e-modern');

            const weaponDB = getWeaponDatabase();

            if (weaponDB[weaponName]) {

                isWeaponRoll = true;

                const weaponData = weaponDB[weaponName];



                // Impale detection only for 4e/Now mode (not 7e)

                if (!is7e) {

                    const canImpale = weaponData.impale && weaponData.impale !== '-' && weaponData.impaling !== false;



                    if (canImpale && rollValue !== '?') {

                        // Calculate 20% threshold and verify roll is within it

                        const impaleThreshold = Math.floor(skillValue * 0.20);

                        const actualRoll = parseInt(rollValue);

                        isImpale = actualRoll <= impaleThreshold;

                    }

                }



                // Check for malfunction - prioritize form field value over database

                let malfValue = getMalfFromFormFields(weaponName);

                if (malfValue === null) {

                    // Fall back to database value

                    malfValue = parseInt(weaponData.malfunction || weaponData.malf);

                    // Handle '00' as 100 for malfunction check

                    if ((weaponData.malfunction === '00' || weaponData.malf === '00') && malfValue === 0) {

                        malfValue = 100;

                    }

                }

                if (!isNaN(malfValue) && malfValue > 0 && rollValue !== '?') {

                    const actualRoll = parseInt(rollValue);

                    if (actualRoll >= malfValue) {

                        isMalfunction = true;

                    }

                }

            }

        }



        // Check for malfunction on weapons NOT in database (custom weapons with malf set)

        if (!isWeaponRoll && weaponName && rollValue !== '?') {

            const formMalf = getMalfFromFormFields(weaponName);

            if (formMalf !== null && formMalf > 0) {

                isWeaponRoll = true;  // Treat as weapon roll for display purposes

                const actualRoll = parseInt(rollValue);

                if (actualRoll >= formMalf) {

                    isMalfunction = true;

                }

            }

        }



        // Check if this is a D20 stat roll: "StatName"<stat>-1D20

        const statRollMatch = expression.match(/"([^"]+)"\s*(\d+)-1D20/i);

        if (statRollMatch) {

            isStatRollD20 = true;

            statName = statRollMatch[1];

            statValue = parseInt(statRollMatch[2]);

        }



        // TEMP DEBUG: Log D20 stat roll detection

        if (expression.includes('-1D20') || expression.includes('-1d20')) {

            window.d20DebugLog = window.d20DebugLog || [];

            window.d20DebugLog.push({

                expression: expression,

                matched: !!statRollMatch,

                statName: statName,

                statValue: statValue,

                rollValue: rollValue,

                resultText: resultText

            });

            if (window.d20DebugLog.length > 10) window.d20DebugLog.shift();

        }

    }



    // BONUS/PENALTY DICE DETECTION (7e): Look for [+NB@skill] or [-NP@skill] in expression

    let isBonusPenaltyRoll = false;

    let bonusPenaltyDisplay = null;

    let bonusPenaltyFinalRoll = null;

    let bonusPenaltyResult = null;



    if (rollData.parsed && rollData.parsed.expression && rollData.parsed.diceRolls) {

        const expression = rollData.parsed.expression;

        // Match pattern: [+2B@50] or [-1P@35] where 50/35 is the skill value

        const bonusMatch = expression.match(/\[([+-])(\d+)([BP])@(\d+)\]/);



        if (bonusMatch) {

            const sign = bonusMatch[1];

            const count = parseInt(bonusMatch[2]);

            const type = bonusMatch[3];

            const bpSkillValue = parseInt(bonusMatch[4]); // Skill value from expression

            const isBonus = (sign === '+' && type === 'B');

            const isPenalty = (sign === '-' && type === 'P');

            const netDice = isBonus ? count : -count;



            // Parse individual dice values

            const diceRolls = rollData.parsed.diceRolls;

            const firstPart = diceRolls.split('|')[0];

            const diceValues = [];



            if (firstPart.includes('.')) {

                const individualRolls = firstPart.split('.');

                for (const dieRoll of individualRolls) {

                    const match = dieRoll.match(/\d+:(\d+)/);

                    if (match) {

                        diceValues.push(parseInt(match[1]));

                    }

                }

            } else {

                const match = firstPart.match(/\d+:(\d+)/);

                if (match) {

                    diceValues.push(parseInt(match[1]));

                }

            }



            // Need at least 2 dice (1 for tens, 1 for units)

            if (diceValues.length >= 2) {

                isBonusPenaltyRoll = true;

                const tensCount = diceValues.length - 1;



                // Adjust d10 values (10 becomes 0 for percentile)

                const adjustDie = (val) => val === 10 ? 0 : val;

                const tensDice = diceValues.slice(0, tensCount).map(adjustDie);

                const unitsDie = adjustDie(diceValues[tensCount]);



                // Select appropriate tens die

                let selectedTens;

                if (netDice > 0) {

                    selectedTens = Math.min(...tensDice); // Bonus: lowest

                } else {

                    selectedTens = Math.max(...tensDice); // Penalty: highest

                }



                // Calculate final roll

                bonusPenaltyFinalRoll = selectedTens * 10 + unitsDie;

                if (bonusPenaltyFinalRoll === 0) bonusPenaltyFinalRoll = 100;



                // Calculate result (skill - roll)

                bonusPenaltyResult = bpSkillValue - bonusPenaltyFinalRoll;



                // Build display string showing all dice AND result

                const tensDisplay = tensDice.map((d, i) => {

                    const tensValue = d * 10;

                    const displayVal = tensValue === 0 ? '00' : tensValue.toString();

                    if (d === selectedTens && tensDice.indexOf(selectedTens) === i) {

                        return `[${displayVal}]`; // Selected tens die in brackets

                    }

                    return displayVal; // Discarded dice

                }).join(' ');



                // Override rollValue for display: show just dice breakdown (no total)

                rollValue = `${tensDisplay} + ${unitsDie}`;

                bonusPenaltyDisplay = {

                    tensDice,

                    unitsDie,

                    selectedTens,

                    finalRoll: bonusPenaltyFinalRoll,

                    result: bonusPenaltyResult,

                    skillValue: bpSkillValue,

                    isBonus: netDice > 0,

                    isPenalty: netDice < 0,

                    netDice

                };



                // Set skillValue for success calculation

                skillValue = bpSkillValue;

            }

        }

    }



    // SECOND: Determine display based on result type

    // Check if crit/fumble detection is enabled in house rules - read from localStorage for reliable remote updates

    const houseRulesSettings = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};

    const enableCritFumble = houseRulesSettings.enableCritFumble === true;
    const normalizedResultText = String(resultText || '')
        .replace(/Impail!/gi, '')
        .replace(/Fummel!/gi, '')
        .trim();
    const hasServerCriticalText = /Impail!/i.test(resultText || '');
    const hasServerFumbleText = /Fummel!/i.test(resultText || '');
    const normalizedResultNumber = parseFloat(normalizedResultText || resultText);
    const isNegativeResultNormalized = !isNaN(normalizedResultNumber) && normalizedResultNumber < 0;
    const rawActualRollForSpecial = isBonusPenaltyRoll ? bonusPenaltyFinalRoll : parseInt(rollValue);
    const actualRollForSpecial = Number.isFinite(rawActualRollForSpecial)
        ? (rawActualRollForSpecial === 0 ? 100 : rawActualRollForSpecial)
        : NaN;
    const skillForSpecial = skillValue !== null ? Number(skillValue) : NaN;
    const firstDiceChunk = (rollData.parsed && rollData.parsed.diceRolls) ? String(rollData.parsed.diceRolls).split('|')[0] : '';
    const isPercentileSkillRoll = isBonusPenaltyRoll || firstDiceChunk.startsWith('100:');
    const localCritical = enableCritFumble &&
        isPercentileSkillRoll &&
        Number.isFinite(actualRollForSpecial) &&
        Number.isFinite(skillForSpecial) &&
        skillForSpecial > 0 &&
        actualRollForSpecial <= (skillForSpecial / 10) &&
        !isNegativeResultNormalized;
    const localFumble = enableCritFumble &&
        isPercentileSkillRoll &&
        Number.isFinite(actualRollForSpecial) &&
        Number.isFinite(skillForSpecial) &&
        skillForSpecial > 0 &&
        (actualRollForSpecial === 100 ||
            (actualRollForSpecial === 96 && skillForSpecial <= 15) ||
            (actualRollForSpecial === 97 && skillForSpecial <= 35) ||
            (actualRollForSpecial === 98 && skillForSpecial <= 55) ||
            (actualRollForSpecial === 99 && skillForSpecial <= 75));
    const localAlwaysFail = enableCritFumble &&
        isPercentileSkillRoll &&
        Number.isFinite(actualRollForSpecial) &&
        Number.isFinite(skillForSpecial) &&
        skillForSpecial > 75 &&
        actualRollForSpecial === 99;
    const hasCriticalResult = enableCritFumble && (hasServerCriticalText || localCritical);
    const hasFumbleResult = enableCritFumble && (hasServerFumbleText || localFumble);



    // Apply STANDARD success/failure logic FIRST

    // Then overlay crit/fumble labels if applicable



    if (isTechnicalError) {

        // Server returned a syntax/technical error - not a success or failure

        emoji = '⚠️';

        bgColor = '#ff9800';

        textColor = 'black';

        displayResult = resultText || 'Syntax error';

        isSuccess = false;

        isCritSuccess = false;

        isCritFail = false;

    } else if (isMalfunction && isWeaponRoll) {

        // MALFUNCTION: Weapon malfunction (roll >= malfunction value) - ALWAYS shown

        emoji = '💥🔧';

        bgColor = '#8B0000';  // Dark red

        textColor = 'white';

        displayResult = 'MALFUNCTION';

        isSuccess = false;

        isCritFail = true;

    } else if (isImpale && isWeaponRoll) {

        // IMPALE: Impaling weapon with roll ≤ 20% of skill (ALWAYS shown, not affected by checkbox)

        emoji = '🎯💥';

        bgColor = '#FFD700';

        textColor = 'black';

        displayResult = 'IMPALE';

        isSuccess = true;

        isCritSuccess = true;

    } else if (hasCriticalResult) {

        // CRIT: Server says critical success (roll ≤ 5% of skill) - D100 mode

        emoji = '🎯💥';

        bgColor = '#FFD700';

        textColor = 'black';

        const critBase = normalizedResultText || resultText || '';
        displayResult = `${critBase} CRIT`.trim();

        isSuccess = true;

        isCritSuccess = true;

    } else if (hasFumbleResult) {

        // FUMBLE: Server says fumble - D100 mode - ALWAYS FAILURE

        emoji = '💀🔥';

        bgColor = '#000000';

        textColor = 'white';

        const fumbleBase = normalizedResultText || resultText || '';
        displayResult = `${fumbleBase} FUMBLE`.trim();

        isCritFail = true;

        isSuccess = false;  // FUMBLE IS ALWAYS FAILURE

    } else if (!enableCritFumble && (hasServerCriticalText || hasServerFumbleText)) {

        // Checkbox disabled: strip server crit/fumble text but keep the numeric result

        displayResult = normalizedResultText || resultText;

        // Determine success/fail based on numeric value

        if (normalizedResultNumber >= 0) {

            emoji = '✅';

            bgColor = '#4CAF50';

            isSuccess = true;

        } else {

            emoji = '❌';

            bgColor = '#f44336';

            textColor = 'white';

            isSuccess = false;

        }

    } else if (localAlwaysFail || isNegativeResult || hasFailKeyword) {

        // Failure: negative result OR contains fail keywords (STANDARD LOGIC)

        emoji = '❌';

        bgColor = '#f44336';

        textColor = 'white';

        isSuccess = false;

        // Translate Norwegian fail text to English

        displayResult = resultText

            .replace('Misslyket', 'Failed')

            .replace('misslyket', 'failed')

            .replace('uansett', 'anyway');

        if (localAlwaysFail && !/fail|miss|uansett/i.test(displayResult)) {
            displayResult = `${displayResult} FAILED ANYWAY`.trim();
        }

    } else {

        // Success: standard success (STANDARD LOGIC)

        emoji = '✅';

        bgColor = '#4CAF50';

        isSuccess = true;

    }



    // NOW check for D20 stat roll crit/fumble to OVERRIDE with labels

    if (!isTechnicalError && isStatRollD20 && rollValue !== '?' && statValue !== null && enableCritFumble) {

        const actualRoll = parseInt(rollValue);

        const resultNumber = parseFloat(resultText);



        // Custom house rule for D20 stat rolls:

        // Crit success: roll ≤ max(1, round(STAT/10)) AND result is positive

        const critThreshold = Math.max(1, Math.round(statValue / 10));



        // Fumble rules:

        // - STAT ≤ 8: fumble on 19 or 20

        // - STAT ≥ 9: fumble on 20 only

        const fumbleThreshold = (statValue <= 8) ? 19 : 20;



        if (actualRoll <= critThreshold && resultNumber >= 0) {

            // D20 CRIT: Override with CRIT styling (success already determined above)

            emoji = '🎯💥';

            bgColor = '#FFD700';

            textColor = 'black';

            displayResult = resultText + ' CRIT';

            isSuccess = true;

            isCritSuccess = true;

        } else if (actualRoll >= fumbleThreshold) {

            // D20 FUMBLE: Override with FUMBLE styling - ALWAYS FAILURE

            emoji = '💀🔥';

            bgColor = '#000000';

            textColor = 'white';

            displayResult = resultText + ' FUMBLE';

            isCritFail = true;

            isSuccess = false;  // FUMBLE IS ALWAYS FAILURE

        }

    }



    // 7e Success Levels: Hard, Extreme, Critical, Fumble

    // Only applies in 7e mode for skill/weapon rolls (not D20 stat rolls, not damage rolls)

    // Check for all 7e variants: system-coc-7e, system-coc-7e-1920, system-coc-7e-modern

    const is7eMode = document.body.classList.contains('system-coc-7e') ||

        document.body.classList.contains('system-coc-7e-1920') ||

        document.body.classList.contains('system-coc-7e-modern');

    if (is7eMode && !isTechnicalError && !isStatRollD20 && !isDamageRoll && skillValue > 0 && rollValue !== '?') {

        // For bonus/penalty rolls, use the calculated final roll; otherwise parse rollValue

        const actualRoll = isBonusPenaltyRoll ? bonusPenaltyFinalRoll : parseInt(rollValue);

        const halfSkill = Math.floor(skillValue / 2);

        const fifthSkill = Math.floor(skillValue / 5);



        // First determine basic success/failure for bonus/penalty rolls

        if (isBonusPenaltyRoll) {

            if (actualRoll <= skillValue && !localAlwaysFail) {

                isSuccess = true;

                emoji = '✅';

                bgColor = '#4CAF50';

            } else {

                isSuccess = false;

                emoji = '❌';

                bgColor = '#f44336';

                textColor = 'white';

            }

            // Show just the result (skill - roll) - rollValue already has dice breakdown

            displayResult = `${bonusPenaltyResult}`;

        }



        // 7e Crit/Fumble (only when house rules checkbox is disabled)

        if (!enableCritFumble) {

            if (actualRoll === 1) {

                // 7e Critical: roll of 1

                emoji = '🎯💥';

                bgColor = '#FFD700';

                textColor = 'black';

                displayResult = isBonusPenaltyRoll ? `${bonusPenaltyResult} CRITICAL` : actualRoll + ' CRITICAL';

                isSuccess = true;

                isCritSuccess = true;

            } else if (actualRoll >= 96) {

                // 7e Fumble: roll of 96-100

                emoji = '💀🔥';

                bgColor = '#000000';

                textColor = 'white';

                displayResult = isBonusPenaltyRoll ? `${bonusPenaltyResult} FUMBLE` : actualRoll + ' FUMBLE';

                isCritFail = true;

                isSuccess = false;

            }

        }



        // 7e Success Levels (always shown in 7e mode when successful, except for crit/fumble)

        if (isSuccess && !isCritSuccess && !isMalfunction) {

            if (actualRoll <= fifthSkill) {

                // Extreme success: roll ≤ skill/5

                emoji = '⭐💥';

                bgColor = '#9C27B0';  // Purple for extreme

                textColor = 'white';

                displayResult = isBonusPenaltyRoll ? `${bonusPenaltyResult} EXTREME` : displayResult + ' EXTREME';

            } else if (actualRoll <= halfSkill) {

                // Hard success: roll ≤ skill/2

                emoji = '💪✅';

                bgColor = '#2196F3';  // Blue for hard

                textColor = 'white';

                displayResult = isBonusPenaltyRoll ? `${bonusPenaltyResult} HARD` : displayResult + ' HARD';

            }

        }

    }



    // 1990s/1890s Success Levels: Hard, Extreme (only when difficultyModifiers1990s is enabled)

    const is1990sMode = document.body.classList.contains('json-sheet');

    const use1990sDifficulty = is1990sMode && houseRulesSettings.difficultyModifiers1990s === true;

    const rules5e = window.Coc5eRules;
    const check5e = !is7eMode && !isTechnicalError && !isDamageRoll && !isWeaponRoll &&
        rules5e?.readCheck(rollData.parsed?.expression, rollData.parsed?.diceRolls);
    const isTaggedIdea = check5e && check5e.difficulty && /^idea$/i.test(check5e.label);
    if (check5e && check5e.die === 100 && (houseRulesSettings.difficultyModifiers1990s === true || isTaggedIdea) &&
        !getWeaponDatabase()[check5e.label] && !(getMalfFromFormFields(check5e.label) > 0)) {
        const grade = rules5e.classify(check5e.roll, check5e.target, check5e.die, houseRulesSettings, check5e.difficulty);
        const margin = extractResultMargin(normalizedResultText) ?? (check5e.target - check5e.roll);
        displayResult = margin + ' ' + grade.label;
        isSuccess = grade.success;
        isCritSuccess = grade.label === 'CRIT';
        isCritFail = grade.label === 'FUMBLE';
        bgColor = isCritSuccess ? '#FFD700' : isCritFail ? '#000000' : isSuccess ? '#4CAF50' : '#f44336';
        textColor = isCritSuccess ? 'black' : 'white';
        emoji = isCritSuccess ? '\uD83C\uDFAF\uD83D\uDCA5' : isCritFail ? '\uD83D\uDC80\uD83D\uDD25' :
            isSuccess ? '\u2705' : '\u274C';
    } else if (use1990sDifficulty && !is7eMode && !isTechnicalError && !isStatRollD20 && !isDamageRoll && skillValue > 0 && rollValue !== '?') {

        const actualRoll = parseInt(rollValue);

        const halfSkill = Math.floor(skillValue / 2);

        const fifthSkill = Math.floor(skillValue / 5);



        // Don't show HARD/EXTREME if IMPALE, CRIT, or FUMBLE is already displayed

        const hasSpecialResult = displayResult.includes('IMPALE') || displayResult.includes('CRIT') ||

            displayResult.includes('FUMBLE') || displayResult.includes('Impail') ||

            displayResult.includes('Fummel') || isMalfunction;



        // Fallback difficulty tag extraction from any available expression source.
        if (!difficultyTag1990s) {
            const expressionForDifficulty =
                (rollData.parsed && rollData.parsed.expression) ||
                rollData.expression ||
                rollData.request ||
                rollData.skillName ||
                '';
            if (expressionForDifficulty) {
                const diffMatch =
                    expressionForDifficulty.match(/"[^"]*?\[([^\]]+)\][^"]*?"/) ||
                    expressionForDifficulty.match(/\[([^\]]+)\]/);
                if (diffMatch) {
                    difficultyTag1990s = diffMatch[1].trim().toLowerCase();
                }
            }
        }



        // Add HARD/EXTREME labels based on difficulty tag or roll thresholds

        // Show for both successes AND failures with different icons

        if (!hasSpecialResult && !isNaN(actualRoll)) {

            const isSuperDifficulty = difficultyTag1990s.includes('super');

            const isExtremeDifficultyTag = difficultyTag1990s.includes('extreme');

            const isHardDifficultyTag = difficultyTag1990s.includes('hard') || difficultyTag1990s.includes('easy');



            // Use difficulty tag if present (and not super difficulty)

            // Icons match the right-click difficulty menu icons

            if (difficultyTag1990s && !isSuperDifficulty) {

                if (isExtremeDifficultyTag) {

                    // 🤩 = Extremely Easy (success), 😱 = Extremely Hard (failure)

                    emoji = isSuccess ? '🤩' : '😱';

                    displayResult = displayResult + ' EXTREME';

                } else if (isHardDifficultyTag) {

                    // 😎 = Easy (success), 😓 = Hard (failure)

                    emoji = isSuccess ? '😎' : '😓';

                    displayResult = displayResult + ' HARD';

                }

            }

            // Fallback to roll-based thresholds for normal difficulty rolls

            else if (!difficultyTag1990s || difficultyTag1990s === 'normal') {

                if (actualRoll <= fifthSkill) {

                    emoji = isSuccess ? '🤩' : '😱';

                    displayResult = displayResult + ' EXTREME';

                } else if (actualRoll <= halfSkill) {

                    emoji = isSuccess ? '😎' : '😓';

                    displayResult = displayResult + ' HARD';

                }

            }



            // Failure severity fallback (fraction-based):

            // If difficulty tag is absent and roll threshold did not label it,

            // classify miss level from margin vs rolled target value.

            if (!difficultyTag1990s && !isSuccess &&
                !displayResult.includes(' EXTREME') && !displayResult.includes(' HARD')) {

                const missMargin = extractResultMargin(resultText);

                if (Number.isFinite(missMargin)) {

                    const missBy = Math.abs(missMargin);

                    const hardMissThreshold = Math.max(1, Math.floor(skillValue / 5));

                    const extremeMissThreshold = Math.max(1, Math.floor(skillValue / 2));



                    if (missBy >= extremeMissThreshold) {

                        emoji = '\uD83D\uDE31';

                        displayResult = displayResult + ' EXTREME';

                    } else if (missBy >= hardMissThreshold) {

                        emoji = '\uD83D\uDE13';

                        displayResult = displayResult + ' HARD';

                    }

                }

            }

        }

    }



    // Check if this is the current player's roll (case-insensitive comparison)

    const currentPlayerName = window.getPlayerName();

    const currentNameNormalized = (currentPlayerName || '').toUpperCase().trim();

    const rollNameNormalized = (rollData.playerName || '').toUpperCase().trim();

    // SL on keeper port (xxx82): own rolls have playerName 'SL'
    // GM on player port: rolls tagged with LOGIN username, compare against that.
    // Normal player: character name match.
    const onKeeperPort = typeof window.isTsimGmPort === 'function'
        ? window.isTsimGmPort(window.location.port)
        : window.location.port === '8082' || window.location.port === '18082';
    const isGMPlayer = !onKeeperPort && window.loginManager && window.loginManager.isGM && window.loginManager.isGM();
    const gmLoginName = isGMPlayer && window.loginManager.getUsername ? window.loginManager.getUsername() : '';

    const isOwnRoll = onKeeperPort
        ? (rollNameNormalized === 'SL')
        : isGMPlayer
            ? (rollNameNormalized === gmLoginName.toUpperCase().trim())
            : (rollNameNormalized === currentNameNormalized);



    // 7e Luck Spend: Track player's last d100 roll for luck spending feature

    // Only track in 7e mode, for own skill rolls (not stat rolls), with valid skill value

    // IMPORTANT: Cannot spend luck on Luck or Sanity rolls (7e rule)

    // NOTE: Bonus/penalty dice rolls cannot have luck spent on them (7e rule)

    const rollSkillName = (rollData.skillName || weaponName || '').toLowerCase();

    const isLuckOrSanityRoll = rollSkillName === 'luck' || rollSkillName === 'sanity';

    if (is7eMode && isOwnRoll && !isStatRollD20 && skillValue > 0 && rollValue !== '?' && !isTechnicalError && !isLuckOrSanityRoll && !isBonusPenaltyRoll) {

        const actualRollNum = isBonusPenaltyRoll ? bonusPenaltyFinalRoll : parseInt(rollValue);

        // Determine success level

        let successLevel = 'fail';

        if (isCritSuccess) {

            successLevel = 'crit';

        } else if (isSuccess) {

            const halfSkill = Math.floor(skillValue / 2);

            const fifthSkill = Math.floor(skillValue / 5);

            if (actualRollNum <= fifthSkill) {

                successLevel = 'extreme';

            } else if (actualRollNum <= halfSkill) {

                successLevel = 'hard';

            } else {

                successLevel = 'regular';

            }

        }

        // Store for luck spending

        window.lastPlayerRoll = {

            actualRoll: actualRollNum,

            skillValue: skillValue,

            skillName: rollData.skillName || weaponName || 'Unknown',

            successLevel: successLevel,

            timestamp: Date.now()

        };

    }



    // Create notification

    const notification = document.createElement('div');

    notification.className = 'dice-roll-notification';

    notification.style.cssText = `

        position: fixed;

        top: ${topPosition}px;

        right: 20px;

        background: ${bgColor};

        color: ${textColor};

        padding: 16px 24px;

        border-radius: 8px;

        box-shadow: 0 4px 12px rgba(0,0,0,0.3);

        z-index: 200001;

        font-size: 14px;

        max-width: 400px;

        animation: slideIn 0.3s ease;

        transition: top 0.3s ease;

        cursor: pointer;

    `;



    // Single line format

    const contentSpan = document.createElement('div');

    contentSpan.style.fontWeight = 'bold';

    contentSpan.style.fontSize = '14px';



    // Decode skill name in case it's URL-encoded (e.g., "Read%2FWrite" → "Read/Write")

    const decodedSkillName = rollData.skillName ? decodeURIComponent(rollData.skillName) : '';



    if (isOwnRoll) {

        // Own roll: "✅ Idea: 45 → -10"

        contentSpan.textContent = `${emoji} ${decodedSkillName}: ${rollValue} → ${displayResult}`;

    } else {

        // Other player's roll: show avatar + "✅ PlayerName - Idea: 45 → -10"

        const displayName = rollData.displayName || rollData.playerName;

        contentSpan.style.display = 'flex';
        contentSpan.style.alignItems = 'center';
        contentSpan.style.gap = '6px';

        try {
            let popupAvatar = null;
            if (rollData.playerName === 'SL' && window.createKeeperAvatarIcon) {
                popupAvatar = window.createKeeperAvatarIcon(20);
            } else {
                // Direct localStorage lookup for portrait
                var paSrc = appStorage.getItem('coc_player_portrait_' + rollData.playerName) || null;
                if (!paSrc) {
                    try {
                        var paSheet = appStorage.getItem('coc_player_sheet_' + rollData.playerName);
                        if (paSheet) { var paObj = JSON.parse(paSheet); paSrc = paObj['_portraitImage'] || null; }
                    } catch (e2) {}
                }
                if (!paSrc) {
                    try {
                        var paMyName = typeof window.getPlayerName === 'function' ? window.getPlayerName() : null;
                        if (paMyName && paMyName === rollData.playerName) paSrc = appStorage.getItem('coc_character_portrait') || null;
                    } catch (e2) {}
                }
                popupAvatar = document.createElement('div');
                popupAvatar.style.cssText = 'width:20px;height:20px;border-radius:50%;overflow:hidden;flex-shrink:0;display:flex;align-items:center;justify-content:center;';
                if (paSrc) {
                    popupAvatar.style.background = 'transparent';
                    var paImg = document.createElement('img');
                    paImg.src = paSrc;
                    paImg.style.cssText = 'width:100%;height:100%;object-fit:cover;';
                    popupAvatar.appendChild(paImg);
                } else {
                    var paDisp = rollData.displayName || rollData.playerName || '?';
                    var paInitial = paDisp.charAt(0).toUpperCase();
                    var paHue = 0;
                    for (var pci = 0; pci < rollData.playerName.length; pci++) paHue += rollData.playerName.charCodeAt(pci);
                    paHue = paHue % 360;
                    popupAvatar.style.background = 'hsl(' + paHue + ',50%,40%)';
                    popupAvatar.style.color = 'white';
                    popupAvatar.style.fontSize = '11px';
                    popupAvatar.style.fontWeight = 'bold';
                    popupAvatar.textContent = paInitial;
                }
            }
            if (popupAvatar) contentSpan.appendChild(popupAvatar);
        } catch (e) { /* avatar creation failed */ }

        const popupText = document.createElement('span');
        popupText.textContent = `${emoji} ${displayName} - ${decodedSkillName}: ${rollValue} → ${displayResult}`;
        contentSpan.appendChild(popupText);

    }



    notification.appendChild(contentSpan);





    // Handle XP rolls specially (robust detection for player sheet/4e)

    const skillNameRaw = rollData.skillName || '';

    let xpLabel = skillNameRaw.includes(' XP') ? skillNameRaw : null;

    if (!xpLabel && rollData.parsed && rollData.parsed.expression) {

        const xpMatch = rollData.parsed.expression.match(/"([^"]+?)\s+XP"/i);

        if (xpMatch) xpLabel = `${xpMatch[1]} XP`;

    }

    const isXPRoll = !!xpLabel;



    let baseSkillName = null;

    if (isXPRoll) {

        // Extract base skill name (remove " XP" suffix and decode URL encoding)

        const encodedSkillName = xpLabel.replace(/\s+XP$/, '');

        baseSkillName = decodeURIComponent(encodedSkillName);



        // If the server returned a technical error, clear any pending XP state so the user can retry cleanly

        if (isTechnicalError && typeof pendingXPRolls !== 'undefined' && pendingXPRolls) {

            delete pendingXPRolls[baseSkillName];

            delete pendingXPRolls[baseSkillName + '_1d6'];

        }

    }



    if (!isTechnicalError && isXPRoll) {

        const hasPending = pendingXPRolls[baseSkillName] || pendingXPRolls[baseSkillName + '_1d6'];

        const shouldProcess = isOwnRoll || hasPending;



        if (shouldProcess) {

            // Check if this is a 1d6 experience gain roll

            const is1d6Roll = pendingXPRolls[baseSkillName + '_1d6'];



            if (is1d6Roll) {

                // This is the 1d6 result - add to skill value

                // Use rollValue which contains the actual die result (1-6)

                // displayResult might contain something like "-45" which is wrong

                let expGain = parseInt(rollValue);



                // Validate that it's in the 1-6 range for a 1d6

                // If not, try parsing from displayResult (fallback)

                if (isNaN(expGain) || expGain < 1 || expGain > 6) {

                    expGain = parseInt(displayResult);

                    // Still validate - if invalid, cap at 1-6 range

                    if (isNaN(expGain)) expGain = 1;

                    if (expGain < 1) expGain = 1;

                    if (expGain > 6) expGain = 6;

                }



                const field = is1d6Roll.field;

                const oldValue = is1d6Roll.currentValue || 0;

                const baseValue = is1d6Roll.baseValue || 0;

                // If skill was 0, use base value as starting point

                const startValue = oldValue > 0 ? oldValue : baseValue;

                const newValue = startValue + expGain;



                // Temporarily suppress events to prevent race conditions

                isUndoRedoAction = true;

                field.value = newValue;



                // Dispatch change event to trigger weapon sync

                field.dispatchEvent(new Event('change', { bubbles: true }));



                // Also explicitly call 1990s sync if applicable

                if (!is7eSystem() && field.id && field.id.startsWith('skill_')) {

                    syncSkillToWeapons1990s(field.id);

                    // Sync XP checkbox too

                    const checkId = field.id.replace('skill_', 'check_');

                    syncSkillCheckToWeapons1990s(checkId);

                }



                // Force immediate save and undo capture

                clearTimeout(saveTimeout);

                clearTimeout(undoSaveTimeout);

                saveCurrentCharacter();

                saveUndoState();

                showAutoSaveIndicator();



                // Re-enable events after save completes

                setTimeout(() => {

                    isUndoRedoAction = false;

                }, 100);



                // Show completion notification or route to dice log depending on panel visibility

                const emoji = is1d6Roll.isFumble ? '🤯' : '📚';

                const bgColor = is1d6Roll.isFumble ? '#000000' : '#f44336';

                const xpPanelsOpen = false;



                if (xpPanelsOpen) {

                    const diceHtml = `<div style="padding: 6px 10px; background: #f44336; color: white; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.2); font-size: 12px; font-weight: 600; margin: 1px 0; border-left: 3px solid rgba(0,0,0,0.35); line-height: 1.2;">

                        ${emoji} ${baseSkillName} XP +1d6 → ${expGain} (Total: ${startValue} → ${newValue})

                    </div>`;

                    if (typeof addDiceResult === 'function') {

                        const ts = rollData.parsed?.timestamp || null;

                        addDiceResult(diceHtml, ts);

                    }

                } else {

                    showExperienceNotification(

                        `${emoji} ${baseSkillName} Experience Gained!\n\nRolled 1d6: ${expGain}\n${startValue} + ${expGain} = ${newValue}`,

                        bgColor

                    );

                }



                // Highlight field

                field.style.background = 'rgba(244, 67, 54, 0.3)';

                setTimeout(() => {

                    field.style.background = '';

                }, 1000);



                // Remove from pending

                delete pendingXPRolls[baseSkillName + '_1d6'];

            } else {

                // This is the skill check result

                const pendingXP = pendingXPRolls[baseSkillName];



                if (pendingXP) {

                    // This is a pending XP roll result

                    const isFailure = !isSuccess && !isCritSuccess;

                    const isFumble = isCritFail || /FUMBLE/i.test(displayResult) || /Fummel!/i.test(resultText);



                    if (isFailure || isFumble) {

                        // Failed or fumbled - auto-roll 1d6 and add to skill

                        handleXPFailure(baseSkillName, pendingXP, isFumble);

                    }



                    // Remove from pending

                    delete pendingXPRolls[baseSkillName];

                }

            }

        }

    }



    // Handle SAN loss for SAN rolls (only for own rolls in player mode)

    // Exclude "IDEA SAN" and "SAN Idea" rolls (temporary insanity checks) and "SAN Loss" rolls (from the menu) from triggering SAN loss menu

    // Also exclude wizard/character creation rolls

    const skillNameLower = (rollData.skillName || '').toLowerCase().trim();

    const isIDEASANRoll = skillNameLower.includes('idea san') || skillNameLower.includes('san idea');

    const isSANLossRoll = skillNameLower.includes('san loss');

    const isCharacterCreationRoll = skillNameLower.includes('character creation') ||

        skillNameLower.includes('new investigator') ||

        skillNameLower.includes('yearly income');

    // More precise SAN roll detection:

    // - Skill name equals "san" or "sanity" exactly

    // - Skill name ENDS with " san" or " sanity" (after character name, e.g., "Bob Smith SAN")

    // This prevents false positives from names containing "san" like "Susan", "Samson", "Sancraft"

    const isSANRoll = rollData.skillName && !isIDEASANRoll && !isSANLossRoll && !isCharacterCreationRoll && (

        skillNameLower === 'san' ||

        skillNameLower === 'sanity' ||

        skillNameLower.endsWith(' san') ||

        skillNameLower.endsWith(' sanity')

    );



    // Only show SAN loss menu if: own roll, SAN roll, not XP roll, and NOT in keeper mode

    // Embedded character sheets own their SAN changes; the desktop has no SAN field.
    if (!isTechnicalError && isOwnRoll && isSANRoll && !isXPRoll && !window.isKeeperMode() && document.getElementById('san')) {

        // SAN roll detected - show SAN loss options

        const sanSuccess = isSuccess || isCritSuccess;

        showSANLossMenu(sanSuccess, rollData);

    }



    // Auto-check skill checkbox on success (only for own rolls)

    // BUT skip XP rolls (experience rolls should not re-check the checkbox)

    // AND skip Super Easy rolls (too easy to count for experience)

    // Check house rule to see if auto-checking is enabled - read from localStorage for reliable remote updates

    const autoCheckXPSettings = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};

    const autoCheckXP = autoCheckXPSettings.autoCheckXP === true;

    // Check if this is a Super Easy roll (should not grant XP)
    const skillNameRawForXP = rollData.skillName ? decodeURIComponent(rollData.skillName) : '';
    const isSuperEasyRoll = skillNameRawForXP.toLowerCase().includes('[super easy]');

    if (!isTechnicalError && autoCheckXP && isOwnRoll && (isSuccess || isCritSuccess) && !isXPRoll && !isSuperEasyRoll) {

        // Find the checkbox for this skill (decode URL-encoded names first)

        const skillNameForCheckbox = skillNameRawForXP;

        const skillCheckbox = findSkillCheckbox(skillNameForCheckbox);

        if (skillCheckbox && !skillCheckbox.checked) {

            skillCheckbox.checked = true;

            autoSave();

            // Sync to linked weapons/skills in 1990s system

            if (!is7eSystem() && skillCheckbox.id) {

                // Check if this is a weapon checkbox or skill checkbox

                const weaponMatch = skillCheckbox.id.match(/^check_weapon(\d+)$/);

                if (weaponMatch) {

                    // This is a weapon checkbox - sync to skill and cascade to other weapons

                    syncWeaponCheckToSkill1990s(parseInt(weaponMatch[1]));

                } else {

                    // This is a skill checkbox - sync to all linked weapons

                    syncSkillCheckToWeapons1990s(skillCheckbox.id);

                }

            }

        }

    }



    // Only show notification popup if panels are NOT open

    // (SAN loss dialog above is shown regardless)

    if (!shouldSuppressNotification) {

        // Click to dismiss

        notification.addEventListener('click', () => {

            notification.remove();

            notificationStack = notificationStack.filter(n => n !== notification);

            repositionNotifications();

        });



        document.body.appendChild(notification);

        notificationStack.push(notification);



        // Auto-remove after 5 seconds

        setTimeout(() => {

            if (document.body.contains(notification)) {

                notification.style.opacity = '0';

                notification.style.transform = 'translateX(100%)';

                setTimeout(() => {

                    notification.remove();

                    notificationStack = notificationStack.filter(n => n !== notification);

                    repositionNotifications();

                }, 300);

            }

        }, 5000);

    }

}



// Expose showDiceRollPopup for other modules

window.showDiceRollPopup = showDiceRollPopup;



// Show SAN loss menu after a SAN roll

async function showSANLossMenu(isSuccess, rollData) {

    // Determine available options based on success/failure

    const options = isSuccess

        ? ['0', '1', '1D3', '1D4', '1D6', '1D10']  // Success options

        : ['1', '1D3', '1D4', '1D6', '1D8', '1D10', '1D100'];  // Failure options



    // Create modal dialog

    const modal = document.createElement('div');

    modal.style.cssText = `

        position: fixed !important;

        top: 0 !important;

        left: 0 !important;

        right: 0 !important;

        bottom: 0 !important;

        background: rgba(0, 0, 0, 0.7) !important;

        display: flex !important;

        align-items: center !important;

        justify-content: center !important;

        z-index: 999999 !important;

        visibility: visible !important;

        opacity: 1 !important;

        pointer-events: auto !important;

    `;



    const dialog = document.createElement('div');

    dialog.style.cssText = `

        background: white !important;

        padding: 24px !important;

        border-radius: 12px !important;

        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.5) !important;

        max-width: 400px !important;

        text-align: center !important;

        position: relative !important;

        z-index: 1000000 !important;

        visibility: visible !important;

        opacity: 1 !important;

    `;



    // Title

    const title = document.createElement('h3');

    title.textContent = isSuccess ? '🧠 SAN Loss (Success)' : '💀 SAN Loss (Failure)';

    title.style.cssText = `

        margin: 0 0 16px 0;

        color: ${isSuccess ? '#4CAF50' : '#f44336'};

        font-size: 20px;

    `;

    dialog.appendChild(title);



    // Description

    const description = document.createElement('p');

    description.textContent = 'Select SAN loss amount:';

    description.style.cssText = `

        margin: 0 0 16px 0;

        color: #333;

        font-size: 14px;

    `;

    dialog.appendChild(description);



    // Button container

    const buttonContainer = document.createElement('div');

    buttonContainer.style.cssText = `

        display: grid;

        grid-template-columns: repeat(3, 1fr);

        gap: 8px;

        margin-bottom: 16px;

    `;



    // Create option buttons

    options.forEach(option => {

        const button = document.createElement('button');

        button.textContent = option;

        button.style.cssText = `

            padding: 12px;

            background: #2196F3;

            color: white;

            border: none;

            border-radius: 6px;

            font-size: 16px;

            font-weight: bold;

            cursor: pointer;

            transition: background 0.2s;

        `;

        button.onmouseover = () => button.style.background = '#1976D2';

        button.onmouseout = () => button.style.background = '#2196F3';

        button.onclick = async () => {

            modal.remove();

            await handleSANLoss(option, rollData);

        };

        buttonContainer.appendChild(button);

    });



    dialog.appendChild(buttonContainer);



    // Cancel button

    const cancelButton = document.createElement('button');

    cancelButton.textContent = 'Cancel';

    cancelButton.style.cssText = `

        width: 100%;

        padding: 12px;

        background: #757575;

        color: white;

        border: none;

        border-radius: 6px;

        font-size: 14px;

        font-weight: bold;

        cursor: pointer;

        transition: background 0.2s;

    `;

    cancelButton.onmouseover = () => cancelButton.style.background = '#616161';

    cancelButton.onmouseout = () => cancelButton.style.background = '#757575';

    cancelButton.onclick = () => modal.remove();

    dialog.appendChild(cancelButton);



    modal.appendChild(dialog);

    document.body.appendChild(modal);



    // Close on background click

    modal.addEventListener('click', (e) => {

        if (e.target === modal) {

            modal.remove();

        }

    });

}



// Handle SAN loss calculation and roll

async function handleSANLoss(option, rollData) {

    let sanLoss = 0;



    if (option === '0') {

        // No loss

        sanLoss = 0;

    } else if (option === '1') {

        // Fixed 1 point loss

        sanLoss = 1;

    } else {

        // Roll dice (e.g., "1D3", "1D10", "1D100")

        const playerName = window.getPlayerName();

        const characterName = getCharacterNameFromForm();

        const safeName = characterName.replace(/"/g, "'");



        // Roll the dice on the server with "SAN Loss" label

        const expression = `"${safeName} SAN Loss"${option}`;



        try {

            // Roll and wait for result

            const rollResult = await rollDiceAndWaitForResult(expression);

            sanLoss = parseInt(rollResult) || 0;

        } catch (error) {

            alert('Error rolling SAN loss dice. Please try again.');

            return;

        }

    }



    // Apply SAN loss

    const sanField = document.getElementById('san');

    if (sanField) {

        const currentSAN = parseInt(sanField.value) || 0;

        const newSAN = Math.max(0, currentSAN - sanLoss);  // Minimum 0



        sanField.value = newSAN;



        // Update SAN checkboxes

        if (typeof updateSanCheckboxes === 'function') {

            updateSanCheckboxes(newSAN);

        }



        // Save

        autoSave();



        // Show notification

        const message = sanLoss === 0

            ? '🧠 No SAN loss'

            : `💀 Lost ${sanLoss} SAN\n\n${currentSAN} → ${newSAN}`;



        showExperienceNotification(message, sanLoss === 0 ? '#4CAF50' : '#f44336');



        // Highlight SAN field

        sanField.style.background = 'rgba(244, 67, 54, 0.3)';

        setTimeout(() => {

            sanField.style.background = '';

        }, 1000);



        // Track SAN loss over time for indefinite insanity (20% over an hour)

        if (!window.sanLossHistory) {

            window.sanLossHistory = [];

        }



        // Add this loss to history with timestamp

        const now = Date.now();

        window.sanLossHistory.push({ amount: sanLoss, timestamp: now, sanAtTime: currentSAN });



        // Remove entries older than 1 hour (3600000 ms)

        window.sanLossHistory = window.sanLossHistory.filter(entry => (now - entry.timestamp) < 3600000);



        // Calculate total SAN lost in the last hour

        const totalSanLostInHour = window.sanLossHistory.reduce((sum, entry) => sum + entry.amount, 0);



        // Get the SAN value from the start of the hour (before first loss)

        const sanAtStartOfHour = window.sanLossHistory.length > 0

            ? window.sanLossHistory[0].sanAtTime + window.sanLossHistory.slice(0, -1).reduce((sum, entry) => sum + entry.amount, 0)

            : currentSAN;



        const sanLossPercentOverHour = (totalSanLostInHour / sanAtStartOfHour) * 100;





        // Check for TEMPORARY INSANITY (5+ SAN lost in a single event) - only if NOT indefinitely insane

        if (false && sanLoss >= 5) {

            // Prompt for IDEA roll

            const intValue = parseInt(document.getElementById('int')?.value) || 0;

            const ideaValue = intValue * 5;



            const rollIdea = confirm(`⚠️ TEMPORARY INSANITY RISK\n\nYou lost ${sanLoss} SAN points in a single event.\n\nYou must roll IDEA (INT×5 = ${ideaValue}).\n\n• Success = Temporary insanity\n• Failure = Foggy memory of events\n\nRoll IDEA now?`);



            if (rollIdea) {

                // Roll IDEA on server

                const characterName = getCharacterNameFromForm();

                const expression = `"${characterName.replace(/"/g, "'")} IDEA SAN"${ideaValue}`;



                if (typeof rollDiceOnServer === 'function') {

                    rollDiceOnServer(expression);

                }

            }

        }

    }

}



// Roll dice and wait for the result (promisified)

function rollDiceAndWaitForResult(expression) {

    return new Promise(async (resolve, reject) => {

        const timeoutId = setTimeout(() => {

            reject(new Error('Dice roll timeout'));

        }, 10000); // 10 second timeout



        // Store the resolver

        const playerName = window.getPlayerName();

        const rollTimestamp = Date.now();



        window.pendingSANRoll = {

            resolve: (result) => {

                clearTimeout(timeoutId);

                resolve(result);

                delete window.pendingSANRoll;

            },

            reject: reject,

            timestamp: rollTimestamp,

            playerName: playerName

        };



        // Send the roll

        await rollDiceOnServer(expression, false);

    });

}



// Refresh dice log display from history

function refreshDiceLogDisplay() {

    const keeperMode = window.isKeeperMode();

    const playerName = window.getPlayerName(); // Use window.getPlayerName() for consistency

    const diceLog = document.getElementById('diceResultsLog');



    if (!diceLog) {


        return;

    }



    // Clear current display

    diceLog.innerHTML = '';



    // Show all rolls from history - players see own rolls + broadcast rolls from others

    // formatDiceResult() already handles adding [PlayerName] prefix for other players' rolls

    const relevantRolls = Array.isArray(window.diceRollHistory) ? window.diceRollHistory : [];

    // Final safety dedupe for display: if old history already contains duplicates,
    // collapse them here so the dice log never renders the same roll twice.
    const dedupedRolls = [];
    const seenRollKeys = new Set();

    relevantRolls.forEach((roll) => {
        if (!roll) return;

        const tsObj = roll.timestamp instanceof Date ? roll.timestamp : new Date(roll.timestamp || 0);
        const tsMs = !isNaN(tsObj.getTime()) ? tsObj.getTime() : 0;
        const sourceTs = String(roll.sourceTimestamp || roll.parsed?.timestamp || '').trim();
        const player = String(roll.playerName || '').trim();
        const expression = String(
            roll.parsed?.expression ||
            roll.parsed?.request ||
            roll.skillName ||
            ''
        ).trim();
        const resultText = String(
            roll.parsed?.result !== undefined ? roll.parsed.result : (roll.result || '')
        ).trim();
        const raw = String(roll.raw || '').replace(/\r/g, '').trim();

        const rollKey = sourceTs
            ? (raw
                ? `srcraw|${sourceTs}|${player}|${raw}`
                : `src|${sourceTs}|${player}|${expression}|${resultText}`)
            : (raw
                ? `raw|${tsMs}|${player}|${raw}`
                : `cmp|${tsMs}|${player}|${expression}|${resultText}`);

        if (seenRollKeys.has(rollKey)) return;
        seenRollKeys.add(rollKey);
        dedupedRolls.push(roll);
    });

    // Persist cleanup so duplicates do not return on next refresh/reload.
    if (dedupedRolls.length !== relevantRolls.length) {
        window.diceRollHistory = dedupedRolls;
        if (typeof window.saveDiceHistoryToLocalStorage === 'function') {
            window.saveDiceHistoryToLocalStorage();
        }
    }



    if (relevantRolls.length > 0 && dedupedRolls.length === 0 && !keeperMode) {



    }



    dedupedRolls.forEach(roll => {

        // Format the roll result using existing formatDiceResult function

        const rollResult = {

            expression: roll.parsed?.expression || roll.parsed?.request || roll.expression || roll.skillName,

            serverResponse: roll.raw,

            isLocal: false,

            playerName: roll.playerName,

            displayName: roll.displayName

        };

        const formattedHtml = formatDiceResult(rollResult);



        // Add to log

        const wrapper = document.createElement('div');

        wrapper.innerHTML = formattedHtml;

        const entry = wrapper.firstChild;

        // Insert avatar icon for other players' rolls
        // entry IS the div with data-roll-player (wrapper.firstChild), so check it directly
        // querySelector only searches descendants, not the element itself
        var rollPlayerDiv = null;
        if (entry && entry.dataset && entry.dataset.rollPlayer) {
            rollPlayerDiv = entry;
        } else if (entry && entry.querySelector) {
            rollPlayerDiv = entry.querySelector('[data-roll-player]');
        }
        if (rollPlayerDiv) {
            const rollPlayerName = rollPlayerDiv.dataset.rollPlayer;
            try {
                let rollAvatar = null;
                if (rollPlayerName === 'SL' && window.createKeeperAvatarIcon) {
                    rollAvatar = window.createKeeperAvatarIcon(16);
                } else {
                    // Direct localStorage lookup for portrait (same approach as player-rolls.js)
                    var portraitSrc = appStorage.getItem('coc_player_portrait_' + rollPlayerName) || null;
                    if (!portraitSrc) {
                        try {
                            var storedSheet = appStorage.getItem('coc_player_sheet_' + rollPlayerName);
                            if (storedSheet) {
                                var sheetObj = JSON.parse(storedSheet);
                                portraitSrc = sheetObj['_portraitImage'] || null;
                            }
                        } catch (e2) {}
                    }
                    if (!portraitSrc) {
                        try {
                            var myName = typeof window.getPlayerName === 'function' ? window.getPlayerName() : null;
                            if (myName && myName === rollPlayerName) {
                                portraitSrc = appStorage.getItem('coc_character_portrait') || null;
                            }
                        } catch (e2) {}
                    }
                    rollAvatar = document.createElement('div');
                    rollAvatar.style.cssText = 'width:16px;height:16px;border-radius:50%;overflow:hidden;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;vertical-align:middle;margin-right:4px;';
                    if (portraitSrc) {
                        rollAvatar.style.background = 'transparent';
                        var avImg = document.createElement('img');
                        avImg.src = portraitSrc;
                        avImg.style.cssText = 'width:100%;height:100%;object-fit:cover;';
                        rollAvatar.appendChild(avImg);
                    } else {
                        // Colored circle with first initial
                        var dispName = roll.displayName || rollPlayerName || '?';
                        var initial = dispName.charAt(0).toUpperCase();
                        var hue = 0;
                        for (var ci = 0; ci < rollPlayerName.length; ci++) hue += rollPlayerName.charCodeAt(ci);
                        hue = hue % 360;
                        rollAvatar.style.background = 'hsl(' + hue + ',50%,40%)';
                        rollAvatar.style.color = 'white';
                        rollAvatar.style.fontSize = '9px';
                        rollAvatar.style.fontWeight = 'bold';
                        rollAvatar.textContent = initial;
                    }
                }
                if (rollAvatar) rollPlayerDiv.insertBefore(rollAvatar, rollPlayerDiv.firstChild);
            } catch (e) { /* avatar creation failed */ }
        }

        // Add tooltip
        const rollDate = roll.timestamp ? new Date(roll.timestamp) : new Date();
        const displayName = roll.displayName || roll.playerName || playerName || 'Unknown';
        entry.title = `Rolled: ${rollDate.toLocaleDateString()} ${rollDate.toLocaleTimeString()} | Character: ${displayName}`;
        entry.style.cursor = 'help';

        diceLog.appendChild(entry);

    });



    // Scroll to bottom

    diceLog.scrollTop = diceLog.scrollHeight;

}



// Refresh chat display from history

function refreshChatDisplay() {

    const keeperMode = window.isKeeperMode();

    const playerName = window.getPlayerName(); // Use window.getPlayerName() for consistency

    const chatMessages = document.getElementById('chatMessagesLog');



    if (!chatMessages) {


        return;

    }



    // Clear current display

    chatMessages.innerHTML = '';



    // Show messages from history (filter by recipient if not keeper)

    // In keeper mode: show ALL messages, but filter out old status warnings

    // In player mode: show messages TO this player OR FROM this player

    // Status warning messages (unconscious, dying, etc.) are only shown if recent (< 4 hours)

    const FOUR_HOURS = 4 * 60 * 60 * 1000;

    const now = Date.now();

    // Check if a message is a status warning (HP/MP/SAN alerts)

    const isStatusWarning = (msg) => {

        if (!msg.message) return false;

        const text = msg.message;

        // Match warning patterns sent by handleHpAlerts, handleMpAlerts, handle7eHpDamage, etc.

        return text.includes('is unconscious') ||

            text.includes('is UNCONSCIOUS') ||

            text.includes('is DYING') ||

            text.includes('is dead') ||

            text.includes('MAJOR WOUND') ||

            text.includes('INSTANT DEATH') ||

            text.includes('survival roll') ||

            text.includes('weekly healing');

    };

    const selfChatIdentities = new Set([playerName,
        window.loginManager && typeof window.loginManager.getUsername === 'function' ? window.loginManager.getUsername() : '']
        .map(value => String(value || '').trim().toUpperCase()).filter(Boolean));

    const relevantMessages = keeperMode

        ? chatMessageHistory.filter(m => {

            // Filter out old status warnings (> 4 hours old)

            if (isStatusWarning(m)) {

                const msgTime = m.timestamp instanceof Date ? m.timestamp.getTime() : m.timestamp;

                if (now - msgTime > FOUR_HOURS) {

                    return false; // Skip old status warnings

                }

            }

            return true;

        })

        : chatMessageHistory.filter(m => {

            const recipient = String(m.to || '').trim().toUpperCase();
            const isRecipient = recipient === 'ALL' || selfChatIdentities.has(recipient);

            const isSender = selfChatIdentities.has(String(m.from || '').trim().toUpperCase());

            return isRecipient || isSender;

        });



    if (chatMessageHistory.length > 0 && relevantMessages.length === 0 && !keeperMode) {



    }



    // Only the avatar is grouped; each message identifies its sender.
    let lastFrom = null;

    // Get username map for avatar lookups (populated by fetchOnlineUsers)
    const usernameMap = window.chatUsernameMap || {};
    const isKeeperIdentity = (sessionName) => {
        if (typeof window.isKeeperChatIdentity === 'function') {
            return !!window.isKeeperChatIdentity(sessionName);
        }
        const normalized = (sessionName || '').toString().trim().toUpperCase();
        return normalized === 'SL' || normalized === 'KEEPER';
    };
    const getChatName = (sessionName) => {
        if (typeof window.getChatParticipantDisplayName === 'function') {
            return window.getChatParticipantDisplayName(sessionName);
        }
        if (typeof getDisplayNameFromSessionId === 'function') {
            return getDisplayNameFromSessionId(sessionName);
        }
        return (sessionName || 'Unknown').replace(/_/g, ' ');
    };

    relevantMessages.forEach(msg => {
        try {
        const login = String(msg.senderLogin || '').trim();
        const ownLogin = String(window.loginManager?.getUsername?.() || '').trim();
        const isSentByMe = msg.isLocalChat || (msg.senderLogin && ownLogin
            ? login.toUpperCase() === ownLogin.toUpperCase()
            : keeperMode ? isKeeperIdentity(msg.from) : (msg.from === playerName));
        const fromDisplayName = getChatName(msg.from);
        const toDisplayName = String(msg.to || '').trim();
        const timeStr = msg.timestamp.toLocaleTimeString();
        const dateStr = msg.timestamp.toLocaleDateString();
        const isNewSender = msg.from !== lastFrom;
        lastFrom = msg.from;

        // Update last activity timestamp for the sender (chat activity)
        if (keeperMode && !isKeeperIdentity(msg.from)) {
            const activityKey = 'coc_player_activity_' + msg.from;
            appStorage.setItem(activityKey, Date.now().toString());
        }

        // Messenger-style: row with avatar + bubble
        const row = document.createElement('div');
        row.className = isSentByMe ? 'chat-msg-row chat-msg-sent' : 'chat-msg-row chat-msg-received';
        if (msg.chatId) row.dataset.chatId = msg.chatId;
        row.title = `${dateStr} ${timeStr}`;

        if (!isSentByMe) {
            // Avatar on left for received messages (only on first in a group)
            const avatarSlot = document.createElement('div');
            avatarSlot.className = 'chat-msg-avatar';
            if (isNewSender) {
                try {
                    let avatar = null;
                    const loginUser = login || usernameMap[msg.from] || '';
                    if (isKeeperIdentity(msg.from) && window.createKeeperAvatarIcon) {
                        avatar = window.createKeeperAvatarIcon(24);
                    } else if (window.createPlayerAvatarIcon) {
                        avatar = window.createPlayerAvatarIcon(msg.from, 24, loginUser);
                    }
                    if (avatar) avatarSlot.appendChild(avatar);
                } catch (e) { /* avatar creation failed, show empty slot */ }
            }
            row.appendChild(avatarSlot);
        }

        const bubble = document.createElement('div');
        bubble.className = isSentByMe ? 'chat-msg-bubble chat-msg-bubble-sent' : 'chat-msg-bubble chat-msg-bubble-received';

        const nameDiv = document.createElement('div');
        nameDiv.className = 'chat-msg-name';
        const recipient = String(msg.to || '').trim().toUpperCase();
        let label = isSentByMe ? 'You' : (window.chatSenderLabel?.(msg.from, login) || fromDisplayName);
        if (recipient && recipient !== 'ALL' && (isSentByMe || !selfChatIdentities.has(recipient))) {
            label += ' → ' + toDisplayName;
        }
        nameDiv.textContent = label;
        bubble.appendChild(nameDiv);

        const textSpan = document.createElement('div');
        textSpan.className = 'chat-msg-text';
        const renderMessage = (window.ChatE2EE && typeof window.ChatE2EE.getRenderableText === 'function')
            ? window.ChatE2EE.getRenderableText(msg.message)
            : msg.message;
        if (typeof renderMessage === 'string' && renderMessage.startsWith('__CHAT_E2EE_PEER_TEST__')) {
            return;
        }
        if (typeof window.renderChatMessageWithLinkPreviews === 'function') {
            window.renderChatMessageWithLinkPreviews(textSpan, renderMessage);
        } else {
            textSpan.textContent = renderMessage;
        }
        bubble.appendChild(textSpan);
        if (isSentByMe && msg.deliveryStatus) {
            const status = document.createElement('small');
            status.className = 'chat-delivery-status';
            status.textContent = msg.deliveryStatus;
            bubble.appendChild(status);
        }

        row.appendChild(bubble);
        chatMessages.appendChild(row);
        if (msg.chatId && !isSentByMe) {
            window.TSimWebSocket?.acknowledgeChatRow?.(msg.chatId, window.ChatE2EE?.renderStatus?.(msg.message));
        }
        } catch (e) { /* skip this message on error */ }
    });



    // Scroll to bottom (use setTimeout to ensure DOM is fully updated)

    // Need to scroll the parent container (.chat-messages), not the log itself

    setTimeout(() => {

        const chatContainer = chatMessages.parentElement;

        if (chatContainer) {

            chatContainer.scrollTop = chatContainer.scrollHeight;

        }

    }, 10);

}

if (!window.__chatE2eeRefreshHook) {
    window.__chatE2eeRefreshHook = true;
    window.addEventListener('chat-e2ee-cache-updated', () => {
        try {
            refreshChatDisplay();
        } catch (e) {
            // ignore UI refresh failures
        }
    });
}





// Fallback function for wallpaper suggestion when window-manager.js hasn't loaded yet
function showWallpaperSuggestionFallback(suggestionData, errorMessage = '') {
    const settings = suggestionData && suggestionData.settings ? suggestionData.settings : null;

    // Create simple popup
    const overlay = document.createElement('div');
    overlay.id = 'wallpaperSuggestionOverlay';
    overlay.style.cssText = 'position: fixed; inset: 0; background: rgba(0,0,0,0.6); z-index: 200010; display: flex; align-items: center; justify-content: center;';

    const popup = document.createElement('div');
    popup.style.cssText = 'background: #2a2a2a; border-radius: 12px; padding: 24px; max-width: 430px; color: white; box-shadow: 0 8px 32px rgba(0,0,0,0.5); text-align: center;';

    const title = document.createElement('h3');
    title.style.cssText = 'margin: 0 0 12px; font-size: 18px;';
    title.textContent = 'Wallpaper Suggestion Received';

    const description = document.createElement('p');
    description.style.cssText = 'margin: 0 0 16px; font-size: 14px; color: #aaa;';

    const buttonContainer = document.createElement('div');
    buttonContainer.style.cssText = 'display: flex; gap: 12px; justify-content: center;';

    if (!settings) {
        description.textContent = 'Suggestion arrived, but this page could not load the wallpaper payload yet.';

        if (errorMessage) {
            const detail = document.createElement('div');
            detail.style.cssText = 'margin: 0 0 14px; padding: 8px; background: rgba(255,255,255,0.08); border-radius: 6px; font-size: 11px; color: #bbb; text-align: left; word-break: break-all;';
            detail.textContent = `Error: ${errorMessage}`;
            popup.appendChild(detail);
        }

        const retryBtn = document.createElement('button');
        retryBtn.textContent = 'Retry';
        retryBtn.style.cssText = 'padding: 10px 20px; background: #4CAF50; color: white; border: none; border-radius: 6px; font-size: 14px; cursor: pointer; font-weight: bold;';
        retryBtn.addEventListener('click', async () => {
            if (typeof window.handleWallpaperSuggestion !== 'function') return;
            overlay.remove();
            try {
                await window.handleWallpaperSuggestion(suggestionData || {});
            } catch (e) {
                showWallpaperSuggestionFallback(
                    suggestionData || {},
                    (e && e.message) ? e.message : 'Retry failed'
                );
            }
        });

        const closeBtn = document.createElement('button');
        closeBtn.textContent = 'Close';
        closeBtn.style.cssText = 'padding: 10px 20px; background: #555; color: white; border: none; border-radius: 6px; font-size: 14px; cursor: pointer;';
        closeBtn.addEventListener('click', () => overlay.remove());

        buttonContainer.appendChild(retryBtn);
        buttonContainer.appendChild(closeBtn);
    } else {
        const typeLabels = {
            'system': 'System Background',
            'logo': 'App Logo',
            'url': 'Custom Image',
            'color': 'Solid Color',
            'gradient': 'Gradient'
        };
        description.textContent = `Type: ${typeLabels[settings.type] || settings.type}`;
        if (settings.type === 'url' && settings.url) {
            description.textContent += ` - ${settings.url.substring(0, 40)}...`;
        }

        const acceptBtn = document.createElement('button');
        acceptBtn.textContent = 'Apply Wallpaper';
        acceptBtn.style.cssText = 'padding: 10px 20px; background: #4CAF50; color: white; border: none; border-radius: 6px; font-size: 14px; cursor: pointer; font-weight: bold;';
        acceptBtn.addEventListener('click', () => {
            appStorage.setItem('coc_wallpaper_settings', JSON.stringify(settings));
            if (typeof window.applyWallpaperSettingsFromData === 'function') {
                window.applyWallpaperSettingsFromData(settings);
            } else if (typeof window.loadWallpaperSettings === 'function') {
                window.loadWallpaperSettings();
            }
            overlay.remove();
            const toast = document.createElement('div');
            toast.style.cssText = 'position: fixed; bottom: 60px; right: 20px; background: rgba(76, 175, 80, 0.9); color: white; padding: 8px 14px; border-radius: 4px; font-size: 12px; z-index: 200001;';
            toast.textContent = 'Keeper\'s wallpaper applied';
            document.body.appendChild(toast);
            setTimeout(() => {
                toast.style.transition = 'opacity 0.3s';
                toast.style.opacity = '0';
                setTimeout(() => toast.remove(), 300);
            }, 2000);
        });

        const declineBtn = document.createElement('button');
        declineBtn.textContent = 'No Thanks';
        declineBtn.style.cssText = 'padding: 10px 20px; background: #555; color: white; border: none; border-radius: 6px; font-size: 14px; cursor: pointer;';
        declineBtn.addEventListener('click', () => overlay.remove());

        buttonContainer.appendChild(acceptBtn);
        buttonContainer.appendChild(declineBtn);
    }

    popup.appendChild(title);
    popup.appendChild(description);
    popup.appendChild(buttonContainer);
    overlay.appendChild(popup);

    // Remove any existing overlay
    const existing = document.getElementById('wallpaperSuggestionOverlay');
    if (existing) existing.remove();

    document.body.appendChild(overlay);
    return true;
}

// Process server response and add to history arrays

// This handles BOTH dice rolls and chat messages from kom=T responses

function processServerResponse(serverText, isHistory = false, responseContext = {}) {

    if (!serverText || serverText === 'OK') return;



    // DEBUG: Log all server responses when wizard rolls are pending

    if (window.wizardCharacteristicRolls && window.wizardCharacteristicRolls.length > 0) {

    }



    // If this is history, update counters BEFORE processing to prevent popups

    if (isHistory) {

        window.lastDiceRollCount = diceRollHistory.length;

        window.lastChatMessageCount = chatMessageHistory.length;

    }



    // Split by newlines to process each line

    const lines = serverText.split('\n').filter(line => line.trim());
    const historyReceiveBase = isHistory ? Math.max(0, Date.now() - lines.length - 10) : 0;
    let historyReceiveIndex = 0;
    let historyMixedSeq = 0;



    for (const line of lines) {

        // ========== ENTROPY ERROR DETECTION ==========
        // Check for entropy-related error messages from server
        // Player message: "TERNINGKAST BLOKKERT - Entropi-kilden har for lav kvalitet..."
        // Keeper message: "[playerName] BLOKKERT - Forsøkte terningkast mens entropi-kvalitet..."
        // Quality gate alerts: "ENTROPY PAUSED:" or "ENTROPY RESUMED:"
        if (!isHistory) {
            const isEntropyBlocked = line.includes('TERNINGKAST BLOKKERT') ||
                                     (line.includes('BLOKKERT') && line.includes('entropi'));
            const isEntropyPaused = line.includes('ENTROPY PAUSED:') || line.includes('ENTROPY_PAUSED:');
            const isEntropyResumed = line.includes('ENTROPY RESUMED:') || line.includes('ENTROPY_RESUMED:');

            if (isEntropyBlocked || isEntropyPaused) {
                // Extract the message content
                let message = line;
                // Try to extract just the message part after the timestamp
                const dashIndex = line.indexOf(' - ');
                if (dashIndex > 0) {
                    message = line.substring(dashIndex + 3);
                    // Remove trailing stats if present (# stats # playername)
                    const hashIndex = message.indexOf(' #');
                    if (hashIndex > 0) {
                        message = message.substring(0, hashIndex);
                    }
                }

                // Determine if this is a keeper message (contains player name in brackets)
                const isKeeperMessage = message.includes('[') && message.includes(']') && message.includes('BLOKKERT');
                const isKeeper = typeof window.isKeeperMode === 'function' ? window.isKeeperMode() : false;

                // Show warning panel
                if (typeof showEntropyWarningPanel === 'function') {
                    showEntropyWarningPanel(message, isKeeper || isKeeperMessage);
                }

                // Don't continue processing this line as a normal dice roll
                continue;
            }

            // For entropy resumed, remove any existing warning panel
            if (isEntropyResumed) {
                // Optionally remove any existing warning panel
                const existingPanel = document.getElementById('entropy-warning-window');
                if (existingPanel) {
                    existingPanel.style.transition = 'opacity 0.5s, transform 0.5s';
                    existingPanel.style.opacity = '0';
                    existingPanel.style.transform = 'translateY(-20px)';
                    setTimeout(() => existingPanel.remove(), 500);
                }
                continue;
            }
        }
        // ========== END ENTROPY ERROR DETECTION ==========

        // DEBUG: Log each line when wizard rolls pending

        if (window.wizardCharacteristicRolls && window.wizardCharacteristicRolls.length > 0) {

        }



        // Check for wizard characteristic rolls in plain text format (without # delimiters)

        // Format: test101 - "test101 STR (3D6)"3D6=(4 +5 +6) = 15

        if (window.wizardCharacteristicRolls && window.wizardCharacteristicRolls.length > 0) {

            // Match characteristic name and dice expression from pending rolls

            for (const pending of window.wizardCharacteristicRolls) {

                // Look for lines containing the characteristic name and dice expression

                const charNameUpper = pending.charName.toUpperCase();

                const exprPattern = `\\(${pending.expression.replace(/\+/g, '\\+')}\\)`;



                // Check if line contains both the characteristic and expression

                if (line.toUpperCase().includes(charNameUpper) &&

                    line.includes(`(${pending.expression})`)) {



                    // Extract the final result (last number after =)

                    const resultMatch = line.match(/= (\d+)\s*$/);



                    if (resultMatch) {

                        const result = parseInt(resultMatch[1]);

                        clearTimeout(pending.timeoutId);

                        pending.resolve(result);



                        // Remove from pending list

                        const index = window.wizardCharacteristicRolls.indexOf(pending);

                        if (index >= 0) {

                            window.wizardCharacteristicRolls.splice(index, 1);

                        }



                        break; // Move to next line

                    }

                }

            }

        }



        // Check if this is a dice roll (contains # markers and dice format)

        if (line.includes('#') && !line.includes(',WRITE,')) {

            const parsed = parseServerResponse(line);



            // DEBUG: Log parsed result when wizard rolls pending

            if (window.wizardCharacteristicRolls && window.wizardCharacteristicRolls.length > 0) {

            }



            if (parsed && (parsed.result || parsed.result === 0 || parsed.result === '0')) {

                // Parse timestamp from server format: "22/10/2025 23:09:17,091"

                let timestamp = new Date();

                if (parsed.timestamp) {

                    try {

                        const timestampMatch = String(parsed.timestamp).trim()
                            .match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})(?:,(\d{1,3}))?$/);

                        if (timestampMatch) {
                            const day = parseInt(timestampMatch[1], 10);
                            const month = parseInt(timestampMatch[2], 10) - 1;
                            const year = parseInt(timestampMatch[3], 10);
                            const hour = parseInt(timestampMatch[4], 10);
                            const minute = parseInt(timestampMatch[5], 10);
                            const second = parseInt(timestampMatch[6], 10);
                            const millisecond = parseInt((timestampMatch[7] || '0').padEnd(3, '0').slice(0, 3), 10);
                            timestamp = new Date(year, month, day, hour, minute, second, millisecond);
                        } else {
                            const fallback = new Date(parsed.timestamp);
                            if (!isNaN(fallback.getTime())) {
                                timestamp = fallback;
                            }
                        }

                    } catch (e) {


                    }

                }



                // Extract skill name from expression

                let skillName = 'Roll';

                if (parsed.expression) {

                    // First, extract everything before '='

                    const beforeEquals = parsed.expression.split('=')[0].trim();



                    // Check if this has multiple quoted variables (e.g., "INT"18+"STR"10)

                    const multipleQuotes = beforeEquals.match(/"[^"]+"/g);

                    if (multipleQuotes && multipleQuotes.length > 1) {

                        // Multiple variables - extract just the variable names

                        // e.g., "INT"18+"STR"10 -> INT+STR

                        skillName = multipleQuotes.map(q => q.replace(/"/g, '')).join('+');

                    } else if (multipleQuotes && multipleQuotes.length === 1) {

                        // Single quoted skill name (e.g., "Idea"85)

                        skillName = multipleQuotes[0].replace(/"/g, '');

                    } else {

                        // No quoted skill name - use the expression before '=' (e.g., "d100")

                        if (beforeEquals) {

                            skillName = beforeEquals;

                        }

                    }

                }



                // Normalization for Temporary Insanity token

                if (skillName && (skillName.includes('TempInsanityCheck') || skillName === 'TempInsanityCheck')) {

                    skillName = 'SAN Idea';

                }



                // Use the player name from the server response.
                // Only fall back to 'SL' on the actual keeper port (port xxx82).
                // GM on the player port is NOT SL — use their own character name.
                const onKeeperPortForId = typeof window.isTsimGmPort === 'function'
                    ? window.isTsimGmPort(window.location.port)
                    : window.location.port === '8082' || window.location.port === '18082';
                const sessionId = parsed.playerName
                    || (onKeeperPortForId ? 'SL' : (typeof window.getPlayerName === 'function' ? window.getPlayerName() : 'Player'));

                const savedIdentity = responseContext.rollIdentities && responseContext.rollIdentities.get(line.trim());
                const actorLogin = String(responseContext.sourceLogin || savedIdentity && savedIdentity.actorLogin || '').trim();
                const rollData = {

                    timestamp: timestamp,
                    receivedAt: isHistory ? new Date(historyReceiveBase + (historyReceiveIndex++)) : new Date(),
                    _mixedSeq: isHistory ? (++historyMixedSeq) : 0,

                    sourceTimestamp: parsed.timestamp || '',

                    playerName: sessionId, // Session ID for identification

                    displayName: savedIdentity && savedIdentity.displayName || getDisplayNameFromSessionId(sessionId),
                    actorLogin: actorLogin,
                    loginUsername: actorLogin,

                    expression: parsed.expression || parsed.request || skillName,

                    request: parsed.request || '',

                    skillName: skillName,

                    result: parsed.result,

                    raw: line,

                    parsed: parsed

                };



                const isNewRoll = addDiceRollToHistory(rollData);
                if (!isNewRoll) {
                    // Already processed this roll event; skip duplicate UI updates.
                    continue;
                }

                // RPmain.js AddLog2 pattern: store raw dice line as plain string
                // No JSON.stringify - just raw text, exactly like RPmain.js does
                if (!isHistory) {
                    try {
                        var lc = parseInt(appStorage.getItem('coc_srvlog_c') || '0');
                        lc++;
                        appStorage.setItem('coc_srvlog_' + lc, line);
                        appStorage.setItem('coc_srvlog_c', lc.toString());
                    } catch(e) {}
                }

                // Detect ONLINE roll from player - trigger house rules sync for keeper

                if (window.isKeeperMode() && skillName === 'ONLINE' && rollData.playerName !== 'SL') {

                    // Player just came online - send house rules

                    if (typeof window.onNewUserDetected === 'function') {

                        window.onNewUserDetected();

                        // Also schedule a follow-up sync after 60 seconds

                        if (typeof window.scheduleFollowUpHouseRulesSync === 'function') {

                            window.scheduleFollowUpHouseRulesSync();

                        }

                    }

                }



                // No age filter - server provides full history, all rolls are displayed



                // Display in Player Rolls panel if panel is open

                if (typeof window.displayPlayerRoll === 'function') {
                    try {
                        window.displayPlayerRoll(rollData, true);
                    } catch (displayErr) {
                        // Display error - non-critical
                    }
                }

                // Check if this is an initiative roll and add to initiative tracker (Keeper mode only)
                if (window.isKeeperMode() && typeof window.parseInitiativeRoll === 'function') {
                    const initiativeData = window.parseInitiativeRoll(rollData);
                    if (initiativeData && typeof window.addInitiativeToList === 'function') {
                        window.addInitiativeToList(initiativeData);
                    }
                }

                // Also add to dice roller panel (diceResultsLog)
                if (typeof window.formatDiceResult === 'function' && typeof window.addDiceResult === 'function') {
                    const rollResult = {
                        expression: parsed.expression || parsed.request || skillName,
                        serverResponse: line,
                        isLocal: false,
                        playerName: rollData.playerName,
                        displayName: rollData.displayName
                    };
                    const html = window.formatDiceResult(rollResult);
                    window.addDiceResult(html, parsed.timestamp);
                }

                // Broadcast roll if keeper has broadcast mode enabled.
                // Guarded to avoid crashing history replay when broadcast module
                // does not expose a direct broadcastDiceRoll function.
                if (!isHistory &&
                    window.isKeeperMode() &&
                    rollData.playerName === 'SL' &&
                    typeof window.broadcastDiceRoll === 'function') {
                    window.broadcastDiceRoll(rollData);
                }



                // Check for pending SAN loss rolls

                if (window.pendingSANRoll && skillName && skillName.includes('SAN Loss')) {

                    const pendingRoll = window.pendingSANRoll;

                    if (rollData.playerName === pendingRoll.playerName) {

                        // This is our SAN loss roll result

                        const result = parseInt(parsed.result) || 0;

                        pendingRoll.resolve(result);

                    }

                }



                // Check for pending Luck Regain rolls

                if (window.pendingLuckRegainRoll && skillName && skillName.includes('Luck Regain')) {

                    const pendingRoll = window.pendingLuckRegainRoll;

                    // Validate player name matches (if available)

                    if (!pendingRoll.playerName || rollData.playerName === pendingRoll.playerName) {

                        // This is our Luck Regain roll result

                        const result = parseInt(parsed.result) || 0;

                        pendingRoll.resolve(result);

                    }

                }



                // Check for wizard characteristic rolls (new wizard system)

                if (window.wizardCharacteristicRolls && window.wizardCharacteristicRolls.length > 0) {

                    // Match by characteristic name and dice expression (case-insensitive)

                    // Look for patterns like "John Smith STR (3D6)" or "Investigator STR (3D6)"

                    const pendingIndex = window.wizardCharacteristicRolls.findIndex(p => {

                        // Match if skillName contains the characteristic name and dice expression

                        const charMatch = skillName.toLowerCase().includes(p.charName.toLowerCase());

                        const exprMatch = skillName.includes(`(${p.expression})`);

                        const match = charMatch && exprMatch;

                        return match;

                    });



                    if (pendingIndex >= 0) {

                        const pending = window.wizardCharacteristicRolls[pendingIndex];

                        // Extract numeric result

                        const numericResult = parseFloat(parsed.result);

                        if (!isNaN(numericResult)) {

                            clearTimeout(pending.timeoutId);

                            pending.resolve(numericResult);

                            window.wizardCharacteristicRolls.splice(pendingIndex, 1);

                        } else {

                        }

                    } else {

                    }

                }

            } else {

                // Skipped dice line - missing required fields

            }

        }

        // Check if this is a chat message (contains ,WRITE,)

        else if (line.includes(',WRITE,')) {
            const parts = line.split(',');

            if (parts.length >= 9) {

                // Format: #,recipient,0,datetime,milliseconds,WRITE,TO,FROM,message

                const targetPlayer = parts[1]; // Who this message is for (in their queue)

                const dateTimeStr = parts[3];

                const milliseconds = parts[4];

                const toPlayer = parts[6];   // TO field

                const fromPlayer = parts[7]; // FROM field

                const messageText = parts.slice(8).join(',');



                // Parse timestamp

                let timestamp = new Date();

                if (dateTimeStr) {

                    try {

                        const [datePart, timePart] = dateTimeStr.split(' ');

                        if (datePart && timePart) {

                            const dateParts = datePart.split('/');

                            if (dateParts.length === 3) {

                                const isoDate = `${dateParts[2]}-${dateParts[1]}-${dateParts[0]}`;

                                const isoString = `${isoDate}T${timePart}`;

                                timestamp = new Date(isoString);

                            }

                        }

                    } catch (e) {


                    }

                }



                const trimmedMessage = messageText.trim();

                if (window.ChatE2EE && typeof window.ChatE2EE.consumeControlMessage === 'function') {
                    try {
                        const consumed = window.ChatE2EE.consumeControlMessage(trimmedMessage, {
                            from: fromPlayer,
                            to: toPlayer,
                            target: targetPlayer,
                            isHistory: !!isHistory
                        });
                        if (consumed) {
                            continue;
                        }
                    } catch (e) {
                        // Ignore control message parse errors and continue with normal processing.
                    }
                }

                // Check if this is a handout chunk message

                if (trimmedMessage.startsWith('HANDOUT_CHUNK:')) {
                    try {

                        let chunkPayload = trimmedMessage.substring(14); // Remove "HANDOUT_CHUNK:" prefix (14 chars)



                        // Server may replace special characters - restore them.
                        // \c = comma, \p = plus, \s = slash, \k = colon.
                        chunkPayload = chunkPayload
                            .replace(/\\c/g, ',')
                            .replace(/\\p/g, '+')
                            .replace(/\\s/g, '/')
                            .replace(/\\k/g, ':')
                            .replace(/\\([^"\\\/bfnrtu])/g, '$1');



                        // Strip trailing "OK" and any whitespace (server appends this)

                        // Find the last } which should be end of JSON, discard everything after

                        const lastBrace = chunkPayload.lastIndexOf('}');

                        if (lastBrace !== -1 && lastBrace < chunkPayload.length - 1) {

                            chunkPayload = chunkPayload.substring(0, lastBrace + 1);

                        }



                        const chunkData = JSON.parse(chunkPayload);



                        if (typeof handleIncomingHandoutChunk === 'function') {

                            handleIncomingHandoutChunk(chunkData, { suppressNotification: !!isHistory });

                        } else {
                        }

                    } catch (e) {
                    }

                    continue;

                }



                // Check if this is a complete handout message

                if (trimmedMessage.startsWith('HANDOUT:')) {
                    try {

                        let handoutPayload = trimmedMessage.substring(8); // Remove "HANDOUT:" prefix



                        // Server may replace special characters - restore them.
                        // \c = comma, \p = plus, \s = slash, \k = colon.
                        handoutPayload = handoutPayload
                            .replace(/\\c/g, ',')
                            .replace(/\\p/g, '+')
                            .replace(/\\s/g, '/')
                            .replace(/\\k/g, ':')
                            .replace(/\\([^"\\\/bfnrtu])/g, '$1');



                        // Strip trailing "OK" and any whitespace (server appends this)

                        // Find the last } which should be end of JSON, discard everything after

                        const lastBrace = handoutPayload.lastIndexOf('}');

                        if (lastBrace !== -1 && lastBrace < handoutPayload.length - 1) {

                            handoutPayload = handoutPayload.substring(0, lastBrace + 1);

                        }



                        const handoutData = JSON.parse(handoutPayload);



                        if (typeof handleIncomingHandout === 'function') {

                            handleIncomingHandout(handoutData, { suppressNotification: !!isHistory });

                        } else {
                        }

                    } catch (e) {
                    }

                    // Don't add handout messages to chat history

                    continue;

                }



                // Check if this is a chunked sheet sync message
                if (trimmedMessage.startsWith('SHEET_SYNC_CHUNK:')) {
                    try {
                        let chunkPayload = trimmedMessage.substring(17); // Remove "SHEET_SYNC_CHUNK:" prefix
                        // Server may replace special characters - restore them.
                        chunkPayload = chunkPayload
                            .replace(/\\c/g, ',')
                            .replace(/\\p/g, '+')
                            .replace(/\\s/g, '/')
                            .replace(/\\k/g, ':')
                            .replace(/\\([^"\\\/bfnrtu])/g, '$1');
                        // Strip any trailing server suffix after JSON.
                        const chunkLastBrace = chunkPayload.lastIndexOf('}');
                        if (chunkLastBrace !== -1 && chunkLastBrace < chunkPayload.length - 1) {
                            chunkPayload = chunkPayload.substring(0, chunkLastBrace + 1);
                        }

                        const chunkData = JSON.parse(chunkPayload);

                        // Process the chunk (will reassemble when all chunks received)
                        if (typeof window.processIncomingChunk === 'function') {
                            window.processIncomingChunk(chunkData, fromPlayer);
                        }
                    } catch (e) {
                        // Failed to parse chunk
                    }

                    // Don't add chunk messages to chat history
                    continue;
                }

                // Check if this is a lightweight sheet sync signal (file-backed sync)
                if (trimmedMessage.startsWith('SHEET_SYNC_SIGNAL:')) {
                    try {
                        let signalPayload = trimmedMessage.substring(18); // Remove "SHEET_SYNC_SIGNAL:" prefix
                        // Server may replace special characters - restore them.
                        signalPayload = signalPayload
                            .replace(/\\c/g, ',')
                            .replace(/\\p/g, '+')
                            .replace(/\\s/g, '/')
                            .replace(/\\k/g, ':')
                            .replace(/\\([^"\\\/bfnrtu])/g, '$1');
                        // Strip any trailing server suffix after JSON.
                        const signalLastBrace = signalPayload.lastIndexOf('}');
                        if (signalLastBrace !== -1 && signalLastBrace < signalPayload.length - 1) {
                            signalPayload = signalPayload.substring(0, signalLastBrace + 1);
                        }
                        const signalData = JSON.parse(signalPayload);

                        if (typeof window.handleIncomingSheetSyncSignal === 'function') {
                            window.handleIncomingSheetSyncSignal(signalData, fromPlayer);
                        }
                    } catch (e) {
                        // Failed to parse signal
                    }

                    // Don't add signal messages to chat history
                    continue;
                }

                // Check if this is a sheet sync message (starts with SHEET_SYNC: or SHEET_SYNC_COMPRESSED:)

                if (trimmedMessage.startsWith('SHEET_SYNC_COMPRESSED:') || trimmedMessage.startsWith('SHEET_SYNC:')) {
                    try {

                        let syncPayload;

                        let isCompressed = false;



                        if (trimmedMessage.startsWith('SHEET_SYNC_COMPRESSED:')) {

                            isCompressed = true;

                            syncPayload = trimmedMessage.substring(22); // Remove "SHEET_SYNC_COMPRESSED:" prefix



                            // Decompress the payload

                            syncPayload = window.decompressData(syncPayload);

                        } else {

                            syncPayload = trimmedMessage.substring(11); // Remove "SHEET_SYNC:" prefix

                        }



                        // Fix: Server replaces commas with \c in messages - restore them (only for uncompressed)

                        if (!isCompressed) {

                            syncPayload = syncPayload.replace(/\\c/g, ',').replace(/\\p/g, '+');

                        }



                        const syncData = JSON.parse(syncPayload);



                        // Check if handler function exists

                        if (typeof window.handleIncomingSheetSync === 'function') {

                            window.handleIncomingSheetSync(syncData, fromPlayer);

                        } else {
                        }

                    } catch (e) {
                    }

                    // Don't add sync messages to chat history

                    continue;

                }



                // 4. HOUSE RULES MESSAGE

                if (trimmedMessage.startsWith('HOUSE_RULES:')) {
                    try {

                        let rulesPayload = trimmedMessage.substring(12); // Remove "HOUSE_RULES:" prefix



                        // Fix: Server replaces commas with \c in messages - restore them

                        rulesPayload = rulesPayload.replace(/\\c/g, ',').replace(/\\p/g, '+');



                        // Strip trailing "OK" if present (server may append it)

                        const lastBrace = rulesPayload.lastIndexOf('}');

                        if (lastBrace !== -1 && lastBrace < rulesPayload.length - 1) {

                            rulesPayload = rulesPayload.substring(0, lastBrace + 1);

                        }



                        const rulesData = JSON.parse(rulesPayload);

                        // Call handler function (exported to window by house-rules.js module)

                        if (typeof window.receiveHouseRulesFromKeeper === 'function') {
                            window.receiveHouseRulesFromKeeper(rulesData);
                        }

                    } catch (e) {
                        // Silently ignore parse errors
                    }

                    // Don't add house rules messages to chat history

                    continue;

                }

                // 4b. NAME MAP MESSAGE (keeper broadcasts session→character name mappings)
                if (trimmedMessage.startsWith('NAME_MAP:')) {
                    // Skip if we're the Keeper (we sent it)
                    if (typeof window.isKeeperMode === 'function' && window.isKeeperMode()) {
                        continue;
                    }
                    try {
                        let nameMapPayload = trimmedMessage.substring(9); // Remove "NAME_MAP:" prefix
                        nameMapPayload = nameMapPayload.replace(/\\c/g, ',').replace(/\\p/g, '+');
                        // Strip trailing "OK" if present
                        const lastBrace = nameMapPayload.lastIndexOf('}');
                        if (lastBrace !== -1 && lastBrace < nameMapPayload.length - 1) {
                            nameMapPayload = nameMapPayload.substring(0, lastBrace + 1);
                        }
                        const mappings = JSON.parse(nameMapPayload);
                        if (typeof window.receiveNameMapFromKeeper === 'function') {
                            window.receiveNameMapFromKeeper(mappings);
                        }
                    } catch (e) {
                        // Silently ignore parse errors
                    }
                    continue;
                }

                // 5. WALLPAPER SUGGESTION MESSAGE
                if (trimmedMessage.startsWith('WALLPAPER_SUGGEST:')) {
                    // Skip if we're the Keeper (we sent it)
                    // Use port check as immediate fallback (doesn't depend on login state)
                    const _portIsKeeper = typeof window.isTsimGmPort === 'function'
                        ? window.isTsimGmPort(window.location.port)
                        : window.location.port === '8082' || window.location.port === '18082';
                    if (_portIsKeeper || (typeof window.isKeeperMode === 'function' && window.isKeeperMode())) {
                        continue;
                    }

                    try {
                        let wallpaperPayload = trimmedMessage.substring(18); // Remove "WALLPAPER_SUGGEST:" prefix

                        // Server replaces special characters - restore them
                        // \c = comma, \p = plus, \s = forward slash, \k = colon
                        wallpaperPayload = wallpaperPayload
                            .replace(/\\c/g, ',')
                            .replace(/\\p/g, '+')
                            .replace(/\\s/g, '/')
                            .replace(/\\k/g, ':');

                        // Handle any remaining invalid escape sequences by removing the backslash
                        // Valid JSON escapes are: \" \\ \/ \b \f \n \r \t \uXXXX
                        // Remove backslash before any other character that would cause parse error
                        wallpaperPayload = wallpaperPayload.replace(/\\([^"\\\/bfnrtu])/g, '$1');

                        // Strip trailing "OK" if present
                        const lastBrace = wallpaperPayload.lastIndexOf('}');
                        if (lastBrace !== -1 && lastBrace < wallpaperPayload.length - 1) {
                            wallpaperPayload = wallpaperPayload.substring(0, lastBrace + 1);
                        }

                        const suggestionData = JSON.parse(wallpaperPayload);

                        // Add a visible receipt entry so wallpaper signals are not silent.
                        addChatMessageToHistory({
                            timestamp: timestamp,
                            from: fromPlayer,
                            to: toPlayer,
                            message: '[Wallpaper] Suggestion received',
                            raw: line
                        });

                        // Call handler function if available; surface async failures.
                        if (typeof window.handleWallpaperSuggestion === 'function') {
                            try {
                                const handleResult = window.handleWallpaperSuggestion(suggestionData);
                                if (handleResult && typeof handleResult.then === 'function') {
                                    handleResult.catch((handlerError) => {
                                        showWallpaperSuggestionFallback(
                                            suggestionData,
                                            (handlerError && handlerError.message)
                                                ? handlerError.message
                                                : 'Failed to process wallpaper suggestion.'
                                        );
                                    });
                                }
                            } catch (handlerError) {
                                showWallpaperSuggestionFallback(
                                    suggestionData,
                                    (handlerError && handlerError.message)
                                        ? handlerError.message
                                        : 'Failed to process wallpaper suggestion.'
                                );
                            }
                        } else {
                            // Fallback: show popup even when suggestion payload is server-link only.
                            showWallpaperSuggestionFallback(suggestionData, 'Wallpaper handler not available.');
                        }
                    } catch (e) {
                        // Show fallback popup with error info for debugging
                        const overlay = document.createElement('div');
                        overlay.id = 'wallpaperSuggestionOverlay';
                        overlay.style.cssText = 'position: fixed; inset: 0; background: rgba(0,0,0,0.6); z-index: 200010; display: flex; align-items: center; justify-content: center;';
                        const popup = document.createElement('div');
                        popup.style.cssText = 'background: #2a2a2a; border-radius: 12px; padding: 24px; max-width: 400px; color: white;';
                        popup.innerHTML = `<h3 style="margin:0 0 10px">🖼️ Wallpaper Suggestion Received</h3><p style="color:#f44336">Parse error: ${e.message}</p><p style="font-size:10px;color:#888;word-break:break-all">${trimmedMessage.substring(0, 100)}...</p><button onclick="this.parentElement.parentElement.remove()" style="padding:8px 16px;background:#555;color:white;border:none;border-radius:4px;cursor:pointer;margin-top:10px">Close</button>`;
                        overlay.appendChild(popup);
                        document.body.appendChild(overlay);
                    }

                    // Don't add wallpaper messages to chat history
                    continue;
                }

                // 6. D6 SHEET PUSH MESSAGE (GM → player via directed WS)
                if (trimmedMessage.startsWith('D6_SHEET_PUSH:') || trimmedMessage.startsWith('M0_MUTATION_PUSH:')) {
                    if (!isHistory) {
                        try {
                            const pushPrefix = trimmedMessage.startsWith('M0_MUTATION_PUSH:') ? 'M0_MUTATION_PUSH:' : 'D6_SHEET_PUSH:';
                            let pushPayload = trimmedMessage.substring(pushPrefix.length);
                            pushPayload = pushPayload
                                .replace(/\\c/g, ',')
                                .replace(/\\p/g, '+')
                                .replace(/\\s/g, '/')
                                .replace(/\\k/g, ':')
                                .replace(/\\([^"\\\/bfnrtu])/g, '$1');
                            var lastBraceP = pushPayload.lastIndexOf('}');
                            if (lastBraceP !== -1 && lastBraceP < pushPayload.length - 1) {
                                pushPayload = pushPayload.substring(0, lastBraceP + 1);
                            }
                            var pushData = JSON.parse(pushPayload);
                            if (typeof window.forwardD6SheetPush === 'function') {
                                window.forwardD6SheetPush(pushData, fromPlayer);
                            }
                        } catch (e) {
                            // Parse error — ignore malformed push
                        }
                    }
                    continue;
                }

                // 7. ALIENS SHEET PUSH MESSAGE (directed WS)
                if (trimmedMessage.startsWith('ALIENS_SHEET_PUSH:')) {
                    if (!isHistory) {
                        try {
                            let pushPayload = trimmedMessage.substring(18);
                            pushPayload = pushPayload
                                .replace(/\\c/g, ',')
                                .replace(/\\p/g, '+')
                                .replace(/\\s/g, '/')
                                .replace(/\\k/g, ':')
                                .replace(/\\([^"\\\/bfnrtu])/g, '$1');
                            var lastBraceA = pushPayload.lastIndexOf('}');
                            if (lastBraceA !== -1 && lastBraceA < pushPayload.length - 1) {
                                pushPayload = pushPayload.substring(0, lastBraceA + 1);
                            }
                            var pushDataAliens = JSON.parse(pushPayload);
                            if (typeof window.forwardAliensSheetPush === 'function') {
                                window.forwardAliensSheetPush(pushDataAliens, fromPlayer);
                            }
                        } catch (e) {
                            // Parse error - ignore malformed push
                        }
                    }
                    continue;
                }

                const messageData = {

                    timestamp: timestamp,
                    receivedAt: isHistory ? new Date(historyReceiveBase + (historyReceiveIndex++)) : new Date(),
                    _mixedSeq: isHistory ? (++historyMixedSeq) : 0,

                    from: fromPlayer,

                    senderLogin: String(responseContext.sourceLogin || '').trim(),
                    chatId: responseContext.chatId,
                    fromRawReplay: !!responseContext.chatByLine,
                    to: toPlayer,

                    message: trimmedMessage,

                    raw: line

                };



                const savedChat = responseContext.chatByLine?.get(line);
                if (savedChat) {
                    messageData.chatId = savedChat.chatId;
                    messageData.senderLogin = savedChat.senderLogin;
                    messageData.isLocalChat = savedChat.isLocalChat;
                    messageData.deliveryStatus = savedChat.deliveryStatus;
                }
                addChatMessageToHistory(messageData);

                if (!isHistory) {
                    try {
                        var msgLogCount = parseInt(appStorage.getItem('coc_srvlog_c') || '0', 10) || 0;
                        msgLogCount++;
                        appStorage.setItem('coc_srvlog_' + msgLogCount, line);
                        appStorage.setItem('coc_srvlog_c', String(msgLogCount));
                    } catch (e) {}
                }

            }

        }

    }



    // After processing, check for new items and show popups (unless this is history)

    if (!isHistory) {

        // Use window.checkAndShowNewItems to ensure we use the same function as the interval
        // This prevents potential duplicate popups from having two different checkAndShowNewItems functions
        if (typeof window.checkAndShowNewItems === 'function') {
            window.checkAndShowNewItems();
        } else {
            checkAndShowNewItems();
        }

    } else {

        // If history, update counters AFTER processing so future items trigger popups

        window.lastDiceRollCount = diceRollHistory.length;

        window.lastChatMessageCount = chatMessageHistory.length;

    }



    // Refresh displays

    refreshDiceLogDisplay();

    refreshChatDisplay();

    // For history loads, rebuild Player Rolls panel from accumulated diceRollHistory
    // This follows RPmain.js pattern: accumulate all data first, then render once
    if (isHistory && typeof window.restorePlayerRollsFromHistory === 'function') {
        window.restorePlayerRollsFromHistory();
    }

}



// Expose processServerResponse for other modules (player-rolls.js, text-import.js)

window.processServerResponse = processServerResponse;

// === RPmain.js RerefreshLog2 pattern: replay stored raw dice lines ===
// On page load, read all stored raw lines and feed through processServerResponse
// This rebuilds diceRollHistory from raw text (no JSON deserialization needed)
function replayServerLog() {
    if (typeof window.resetCocMixedLogHistory === 'function') {
        window.resetCocMixedLogHistory();
    }
    window.cocMixedLogAuthoritativeFromRaw = false;
    var c = parseInt(appStorage.getItem('coc_srvlog_c') || '0');
    if (c === 0) return;
    // Join all stored lines into one text block, process as history
    var lines = [];
    for (var i = 1; i <= c; i++) {
        var text = appStorage.getItem('coc_srvlog_' + i);
        if (text && text.trim() !== '' && text !== 'OK') {
            lines.push(text);
        }
    }
    if (lines.length > 0) {
        const rollIdentities = typeof window.getStoredRollIdentities === 'function' ? window.getStoredRollIdentities() : null;
        // Raw WRITE records do not carry chat IDs or delivery state. Restore that metadata
        // on the raw rows without writing partial history over the structured records.
        const chatByLine = new Map();
        try {
            for (const entry of JSON.parse(appStorage.getItem('coc_chat_history') || '[]')) {
                if (entry.chatId && entry.raw) chatByLine.set(entry.raw, entry);
            }
        } catch (e) { /* Raw history remains available if JSON is damaged. */ }
        processServerResponse(lines.join('\n'), true, { rollIdentities: rollIdentities, chatByLine });
        window.cocMixedLogAuthoritativeFromRaw = true;
    }
    // Trim if too many entries (keep last 200)
    if (c > 400) {
        var keepFrom = c - 200;
        for (var j = 1; j <= 200; j++) {
            var val = appStorage.getItem('coc_srvlog_' + (keepFrom + j));
            appStorage.setItem('coc_srvlog_' + j, val || '');
        }
        for (var k = 201; k <= c; k++) {
            appStorage.removeItem('coc_srvlog_' + k);
        }
        appStorage.setItem('coc_srvlog_c', '200');
    }
}
window.replayServerLog = replayServerLog;

// ================================================================
// ENTROPY WARNING PANEL
// Shows when server reports low entropy blocking dice rolls
// ================================================================

// Inject CSS for entropy warning panel (once)
function injectEntropyWarningStyles() {
    const styleId = 'entropy-warning-style';
    if (document.getElementById(styleId)) return;

    const style = document.createElement('style');
    style.id = styleId;
    style.textContent = `
        .entropy-warning-panel {
            position: fixed;
            width: 420px;
            background: linear-gradient(135deg, #1a0a0a 0%, #2d1515 100%);
            color: #ff6b6b;
            border-radius: 12px;
            box-shadow: 0 8px 32px rgba(255, 0, 0, 0.4), 0 0 60px rgba(255, 0, 0, 0.2);
            z-index: 200001;
            overflow: hidden;
            font-family: inherit;
            border: 2px solid #ff4444;
            animation: entropyPulse 2s ease-in-out infinite;
        }
        @keyframes entropyPulse {
            0%, 100% { box-shadow: 0 8px 32px rgba(255, 0, 0, 0.4), 0 0 60px rgba(255, 0, 0, 0.2); }
            50% { box-shadow: 0 8px 32px rgba(255, 0, 0, 0.6), 0 0 80px rgba(255, 0, 0, 0.3); }
        }
        .entropy-warning-header {
            background: linear-gradient(90deg, #cc0000 0%, #ff4444 50%, #cc0000 100%);
            color: #fff;
            padding: 14px 18px;
            display: flex;
            justify-content: space-between;
            align-items: center;
            cursor: move;
            font-weight: bold;
            font-size: 16px;
            text-shadow: 0 1px 2px rgba(0,0,0,0.5);
            border-bottom: 1px solid rgba(255,255,255,0.1);
        }
        .entropy-warning-header button {
            background: rgba(0,0,0,0.3);
            border: 1px solid rgba(255,255,255,0.3);
            border-radius: 50%;
            width: 28px;
            height: 28px;
            font-size: 18px;
            cursor: pointer;
            color: #fff;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: all 0.2s;
        }
        .entropy-warning-header button:hover {
            background: rgba(255,255,255,0.2);
            transform: scale(1.1);
        }
        .entropy-warning-content {
            padding: 20px;
            color: #ffcccc;
            font-size: 14px;
            line-height: 1.5;
        }
        .entropy-warning-icon {
            font-size: 48px;
            text-align: center;
            margin-bottom: 15px;
            animation: iconShake 0.5s ease-in-out infinite;
        }
        @keyframes iconShake {
            0%, 100% { transform: translateX(0); }
            25% { transform: translateX(-3px); }
            75% { transform: translateX(3px); }
        }
        .entropy-warning-message {
            background: rgba(255,0,0,0.15);
            border: 1px solid rgba(255,100,100,0.3);
            border-radius: 8px;
            padding: 12px;
            margin-bottom: 15px;
        }
        .entropy-warning-player {
            color: #ffaa00;
            font-weight: bold;
        }
        .entropy-warning-tip {
            font-size: 12px;
            color: #999;
            border-top: 1px solid rgba(255,255,255,0.1);
            padding-top: 12px;
            margin-top: 10px;
        }
    `;
    document.head.appendChild(style);
}

// Show entropy warning panel
function showEntropyWarningPanel(message, isKeeper = false) {
    injectEntropyWarningStyles();

    // Remove existing panel if any
    const existing = document.getElementById('entropy-warning-window');
    if (existing) existing.remove();

    const panel = document.createElement('div');
    panel.id = 'entropy-warning-window';
    panel.className = 'entropy-warning-panel';
    panel.style.top = '80px';
    panel.style.left = (window.innerWidth / 2 - 210) + 'px';

    // Determine title and icon based on keeper/player
    const title = isKeeper ? '⚠️ Entropy Source Alert' : '🎲 Dice Roll Blocked';
    const icon = isKeeper ? '🔋' : '🚫';

    // Extract player name if keeper message
    let playerInfo = '';
    const playerMatch = message.match(/\[([^\]]+)\]/);
    if (playerMatch && isKeeper) {
        playerInfo = `<div style="margin-bottom: 10px;"><span class="entropy-warning-player">Player:</span> ${playerMatch[1]}</div>`;
    }

    // Translate Norwegian server messages to English
    let displayMessage;
    if (isKeeper) {
        // Keeper message: "[playerName] BLOKKERT - Forsøkte terningkast mens entropi-kvalitet var for lav."
        displayMessage = 'BLOCKED - Player attempted a dice roll while entropy quality was too low.';
    } else {
        // Player message: "TERNINGKAST BLOKKERT - Entropi-kilden har for lav kvalitet. Vent til SL fikser det."
        displayMessage = 'DICE ROLL BLOCKED - The entropy source has insufficient quality. Wait for the Keeper to fix it.';
    }

    // Check for ENTROPY PAUSED messages (these may have different format)
    if (message.includes('ENTROPY PAUSED') || message.includes('ENTROPY_PAUSED')) {
        const reasonMatch = message.match(/ENTROPY[_ ]PAUSED:?\s*(.+)/i);
        const reason = reasonMatch ? reasonMatch[1].trim() : 'Quality gate triggered';
        displayMessage = isKeeper
            ? `ENTROPY PAUSED: ${reason}`
            : 'DICE ROLL BLOCKED - Entropy source paused due to quality issues.';
    }

    const tipText = isKeeper
        ? 'Check entropy source status. The RNG buffer may be empty or quality gate triggered.'
        : 'The game master needs to fix the entropy source. Please wait.';

    panel.innerHTML = `
        <div class="entropy-warning-header" id="entropy-warning-header">
            <span>${title}</span>
            <button onclick="document.getElementById('entropy-warning-window').remove()" title="Close">&times;</button>
        </div>
        <div class="entropy-warning-content">
            <div class="entropy-warning-icon">${icon}</div>
            ${playerInfo}
            <div class="entropy-warning-message">
                ${displayMessage}
            </div>
            <div class="entropy-warning-tip">
                💡 ${tipText}
            </div>
        </div>
    `;

    document.body.appendChild(panel);

    // Make draggable
    const header = panel.querySelector('#entropy-warning-header');
    let isDragging = false;
    let startX, startY, initialLeft, initialTop;

    header.addEventListener('mousedown', (e) => {
        if (e.target.tagName === 'BUTTON') return;
        isDragging = true;
        startX = e.clientX;
        startY = e.clientY;
        initialLeft = panel.offsetLeft;
        initialTop = panel.offsetTop;
        header.style.cursor = 'grabbing';
        document.addEventListener('mousemove', onMouseMove);
        document.addEventListener('mouseup', onMouseUp);
    });

    function onMouseMove(e) {
        if (!isDragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        panel.style.left = (initialLeft + dx) + 'px';
        panel.style.top = (initialTop + dy) + 'px';
    }

    function onMouseUp() {
        isDragging = false;
        header.style.cursor = 'move';
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);
    }

    // Auto-dismiss after 15 seconds for players, 30 for keeper
    const dismissTime = isKeeper ? 30000 : 15000;
    setTimeout(() => {
        const el = document.getElementById('entropy-warning-window');
        if (el) {
            el.style.transition = 'opacity 0.5s, transform 0.5s';
            el.style.opacity = '0';
            el.style.transform = 'translateY(-20px)';
            setTimeout(() => el.remove(), 500);
        }
    }, dismissTime);
}

// Expose for other modules
window.showEntropyWarningPanel = showEntropyWarningPanel;



// Multi-character storage keys

// Character Management Helpers extracted to js/core/storage.js





// Generate unique ID for character



// Character Management Logic extracted to js/core/storage.js (saveCurrentCharacter, loadCharacter, delete, migrate, init, autoSave)





// Force correct text colors on page load (for non-wizard mode)

function forceTextColorsOnLoad() {

    const isDarkMode = document.body.classList.contains('dark-mode');

    const isWizardMode = document.body.classList.contains('wizard-mode');

    const is1990s = document.body.classList.contains('json-sheet');



    // Only apply if NOT in wizard mode (wizard has its own color forcing)

    if (isWizardMode) {

        return;

    }



    // For 1990s-family systems: Set text color explicitly (overrides blue typewriter)

    if (is1990s) {

        const textColor = isDarkMode ? '#fff' : '#000';

        const allFields = document.querySelectorAll('#frontPage input, #frontPage textarea, #backPage input, #backPage textarea');

        allFields.forEach(field => {

            if (field.closest('.chat-panel')) return;

            field.style.setProperty('color', textColor, 'important');

            field.style.setProperty('-webkit-text-fill-color', textColor, 'important');

        });

        return;

    }



    const allFields = document.querySelectorAll('input, textarea, select');



    allFields.forEach(field => {

        // Skip dice roller, chat panel, and notepad inputs - they have their own CSS styling

        if (field.closest('.chat-panel') || field.closest('.notepad-panel')) {

            return;

        }

        // Skip generated elements (5e-1920s etc.) - they use system CSS for colors
        if (field.hasAttribute('data-generated')) {
            return;
        }



        // Check if field is on the back page

        const isBackPageField = field.closest('#backPage') !== null;



        if (isDarkMode) {

            // DARK MODE: WHITE text for all systems

            field.style.setProperty('color', '#e0e0e0', 'important');

            field.style.setProperty('-webkit-text-fill-color', '#e0e0e0', 'important');

        } else {

            // LIGHT MODE: BLUE TYPEWRITER text for back page, BLACK for front page

            // Exception: 7e Modern uses BLACK for backpage

            const is7eModern = document.body.classList.contains('system-coc-7e-modern');

            if (isBackPageField && !is7eModern) {

                field.style.setProperty('color', '#1a4d7a', 'important');

                field.style.setProperty('-webkit-text-fill-color', '#1a4d7a', 'important');

            } else {

                field.style.setProperty('color', '#000', 'important');

                field.style.setProperty('-webkit-text-fill-color', '#000', 'important');

            }

        }

    });



}



// Expose forceTextColorsOnLoad globally so storage.js can call it after character switching

window.forceTextColorsOnLoad = forceTextColorsOnLoad;



// Initialize character management event listeners

// Add this code at the END of the DOMContentLoaded event listener (after all other initialization)

document.addEventListener('DOMContentLoaded', async () => {
    try {
        if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
            window.__vellumTrace.push('app', 'dom-content-loaded');
        }
    } catch (e) { }

    // Initialize Application

    // Splash Screen Logic

    setTimeout(() => {

        const splash = document.getElementById('splash-screen');

        if (splash) {

            splash.classList.add('fade-out');

            setTimeout(() => {

                splash.style.display = 'none';

            }, 500); // Wait for transition to finish

        }

    }, 1000); // 1-second display time



    // Initialize state

    window.isEditMode = false;

    // Startup login routing:
    // - If a system is already selected, initialize login here.
    // - If system selection screen is shown first, system-selection.js triggers startup login.
    let selectedSystemAtStartup = null;
    try {
        selectedSystemAtStartup = typeof window.getSelectedSystem === 'function'
            ? window.getSelectedSystem()
            : appStorage.getItem('coc_selected_system');
    } catch (e) {
        selectedSystemAtStartup = appStorage.getItem('coc_selected_system');
    }

    if (selectedSystemAtStartup) {
        try {
            if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
                window.__vellumTrace.push('startup', 'login-init-start', {
                    selectedSystem: String(selectedSystemAtStartup || '')
                });
            }
            if (typeof window.initializeLoginStartupSafe === 'function') {
                await window.initializeLoginStartupSafe();
            } else if (typeof window.initializeLogin === 'function') {
                await window.initializeLogin();
            }
            if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
                window.__vellumTrace.push('startup', 'login-init-done');
            }
        } catch (err) {
            try {
                if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
                    window.__vellumTrace.push('startup', 'login-init-error', {
                        error: err && err.message ? err.message : String(err || 'unknown')
                    });
                }
            } catch (e) { }
            // Login initialization error - continue anyway
        }
    }

    try {
        if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
            window.__vellumTrace.push('startup', 'roaming-wait-start');
        }
        if (typeof window.waitForSystemRoamingReady === 'function') {
            await window.waitForSystemRoamingReady();
        } else if (window.systemRoamingReady && typeof window.systemRoamingReady.then === 'function') {
            await window.systemRoamingReady;
        }
        if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
            window.__vellumTrace.push('startup', 'roaming-wait-done');
        }
    } catch (err) {
        try {
            if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
                window.__vellumTrace.push('startup', 'roaming-wait-error', {
                    error: err && err.message ? err.message : String(err || 'unknown')
                });
            }
        } catch (e) { }
        // Roaming restore failure should not block shell startup.
    }

    // ... (all existing DOMContentLoaded code stays here)



    // ADD THESE CHARACTER MANAGEMENT EVENT LISTENERS AT THE END:



    // Initialize character system - AWAIT to ensure dynamic sheets load before continuing

    try {
        if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
            window.__vellumTrace.push('startup', 'character-init-start');
        }
        await initializeCharacterSystem();
        if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
            window.__vellumTrace.push('startup', 'character-init-done');
        }
    } catch (err) {
        try {
            if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
                window.__vellumTrace.push('startup', 'character-init-error', {
                    error: err && err.message ? err.message : String(err || 'unknown')
                });
            }
        } catch (e) { }
        throw err;
    }



    // Force correct text colors after page loads (with delay to ensure CSS is loaded)

    setTimeout(() => {

        forceTextColorsOnLoad();

    }, 200);



    // Character select dropdown

    const characterSelect = document.getElementById('characterSelect');

    if (characterSelect) {

        characterSelect.addEventListener('change', handleCharacterSelectChange);

    }



    // New character button

    const newCharacterBtn = document.getElementById('newCharacterBtn');

    if (newCharacterBtn) {

        newCharacterBtn.addEventListener('click', createNewCharacter);

    }



    // Delete character button

    const deleteCharacterBtn = document.getElementById('deleteCharacterBtn');

    if (deleteCharacterBtn) {

        deleteCharacterBtn.addEventListener('click', deleteCurrentCharacter);

    }



    // Initialize sheet type (default to character)

    if (!window.currentSheetType) {

        window.currentSheetType = 'character';

    }



    // Monster Sheet menu button

    const toggleMonsterSheetBtn = document.getElementById('toggleMonsterSheet');

    if (toggleMonsterSheetBtn) {

        toggleMonsterSheetBtn.addEventListener('click', async () => {

            const sheetContainer = document.getElementById('sheetContainerMonster');

            const isVisible = sheetContainer && sheetContainer.style.display === 'block';



            // Toggle monster sheet visibility

            if (isVisible) {

                sheetContainer.style.display = 'none';

                updateNewCharacterMenuText();

            } else {

                // Show monster sheet

                // Always call initializeMonsterData - it will fix unnamed monsters and ensure one is loaded

                // Await to ensure loadCharacter and initializeSystem complete before showing sheet

                await initializeMonsterData();



                if (sheetContainer) {

                    sheetContainer.style.display = 'block';

                    bringToFront(sheetContainer);

                    updateNewCharacterMenuText();

                    // Update scrollable area to show full sheet

                    setTimeout(() => {

                        updateScrollableArea();

                        // Scale the overlays to match the background image

                        if (typeof scaleSheetFields === 'function') {

                            scaleSheetFields();

                        }

                    }, 50);

                }

            }



            // Save window state

            if (window.saveWindowState) {

                window.saveWindowState('sheetContainerMonster');

            }

        });

    }



    // Initialize menu text based on current sheet type

    updateNewCharacterMenuText();



    // Watch for sheet visibility and z-index changes to update menu text

    const observerConfig = { attributes: true, attributeFilter: ['style'] };

    const sheetContainers = [

        document.getElementById('sheetContainerFront'),

        document.getElementById('sheetContainerBack'),

        document.getElementById('sheetContainerMonster')

    ].filter(el => el);



    sheetContainers.forEach(container => {

        const observer = new MutationObserver(() => {

            updateNewCharacterMenuText();

        });

        observer.observe(container, observerConfig);

    });



});



// Initialize monster sheet checkboxes

function initializeMonsterSheet() {

    // Generate Magic Points checkboxes (1-35)

    const mpGrid = document.getElementById('monsterMagicPointsGrid');

    if (mpGrid) {

        // Layout: Row 1: 1,2,3 (3 boxes, with 5 spacers before)

        //         Row 2+: 8 boxes per row

        // Grid is 8 columns wide



        for (let i = 1; i <= 35; i++) {

            // First row: add 5 spacers before 1,2,3

            if (i === 1) {

                for (let s = 0; s < 5; s++) {

                    const spacer = document.createElement('span');

                    mpGrid.appendChild(spacer);

                }

            }



            const checkbox = document.createElement('input');

            checkbox.type = 'checkbox';

            checkbox.id = `monster_mp_${i}`;

            checkbox.className = 'point-checkbox';

            mpGrid.appendChild(checkbox);

            // Event handler is attached via delegation in app.js

        }

    }



    // Generate Hit Points checkboxes (1-149)

    const hpGrid = document.getElementById('monsterHitPointsGrid');

    if (hpGrid) {

        // Layout: Row 1: 1,2,3,4,5 (5 boxes, centered with spacers)

        //         Row 2+: 10 boxes per row

        // Grid is 10 columns wide



        for (let i = 1; i <= 149; i++) {

            // First row: add spacers before 1,2,3,4,5

            if (i === 1) {

                // Add spacers to center the first 5 checkboxes (total 9 columns)

                // 4 spacers before + 5 checkboxes = 9 columns

                for (let s = 0; s < 4; s++) {

                    const spacer = document.createElement('span');

                    hpGrid.appendChild(spacer);

                }

            }



            const checkbox = document.createElement('input');

            checkbox.type = 'checkbox';

            checkbox.id = `monster_hp_${i}`;

            checkbox.className = 'point-checkbox';

            hpGrid.appendChild(checkbox);

            // Event handler is attached via delegation in app.js

        }

    }



    // Don't initialize monster data on page load - wait until sheet is opened

}



// Initialize monster data system - ensure at least one monster exists

async function initializeMonsterData() {

    const characters = getAllCharacters();

    let monsters = characters.filter(c => c.data && c.data._sheetType === 'monster');

    let needsSave = false;



    // Fix any monsters with missing or empty names

    monsters.forEach(monster => {

        if (!monster.data.monster_type || monster.data.monster_type.trim() === '' || monster.data.monster_type === 'Unnamed Monster') {

            // Give it a proper name

            const uniqueName = generateUniqueMonsterName();

            monster.data.monster_type = uniqueName;

            monster.name = uniqueName;

            needsSave = true;

        }

    });



    if (needsSave) {

        saveAllCharacters(characters);

        // Reload the monsters list after fixing

        monsters = characters.filter(c => c.data && c.data._sheetType === 'monster');

    }



    if (monsters.length === 0) {

        // No monsters exist - create first one with Zhargath name

        const uniqueName = 'Zhargath';

        const newMonster = {

            id: generateCharacterID(),

            name: uniqueName,

            created: Date.now(),

            lastModified: Date.now(),

            data: {

                _sheetType: 'monster',

                monster_type: uniqueName

            },

            portrait: null,

            sheetType: 'monster'

        };



        characters.push(newMonster);

        saveAllCharacters(characters);



        // Set as current and load it

        setCurrentCharacterID(newMonster.id);

        // Load character - this will call setAllFields which will call switchSheetType internally

        // DO NOT call switchSheetType again here or it will save before fields are populated

        // Await loadCharacter to ensure initializeSystem completes before we show the sheet

        await loadCharacter(newMonster.id);

    } else {

        // Monsters exist - load the first one if none is currently loaded

        const currentID = getCurrentCharacterID();

        const currentMonster = monsters.find(m => m.id === currentID);



        if (!currentID || !currentMonster) {

            // No current monster or current ID doesn't match a monster - load first monster

            setCurrentCharacterID(monsters[0].id);

            await loadCharacter(monsters[0].id);

        } else {

            // Current monster exists - reload it to ensure fields are populated

            await loadCharacter(currentID);

        }

    }



    // Update monster dropdown

    updateMonsterTypeDropdown();

}



// Call initialization when DOM is ready

document.addEventListener('DOMContentLoaded', initializeMonsterSheet);



// Update monster type dropdown with saved monster names

function updateMonsterTypeDropdown() {

    const dropdownList = document.getElementById('monsterTypeDropdownList');

    const dropdownBtn = document.getElementById('monsterTypeDropdownBtn');



    if (!dropdownList || !dropdownBtn) return;



    // Clear existing options

    dropdownList.innerHTML = '';



    // Get all characters

    const characters = getAllCharacters();



    // Filter for monster type characters

    const monsters = characters.filter(char => char.data && char.data._sheetType === 'monster');



    if (monsters.length > 0) {

        monsters.forEach(monster => {

            const monsterName = monster.data.monster_type || 'Unnamed Monster';



            const item = document.createElement('div');

            item.className = 'name-dropdown-item';

            item.textContent = monsterName;



            // Dark mode styling

            const isDarkMode = document.body.classList.contains('dark-mode');

            const normalBg = isDarkMode ? 'var(--bg-secondary)' : 'white';

            const hoverBg = isDarkMode ? 'var(--bg-hover)' : '#f0f0f0';

            const borderColor = isDarkMode ? 'var(--border-color)' : '#ddd';

            const textColor = isDarkMode ? '#e0e0e0' : '#000';



            item.style.cssText = `padding: 10px 15px; cursor: pointer; border-bottom: 1px solid ${borderColor}; color: ${textColor}; font-size: 24px;`;



            // Hover effect

            item.addEventListener('mouseenter', () => {

                item.style.background = hoverBg;

            });

            item.addEventListener('mouseleave', () => {

                item.style.background = normalBg;

            });



            // Click to select monster

            item.addEventListener('click', () => {

                if (monster.id !== getCurrentCharacterID()) {

                    loadCharacter(monster.id);

                    updateCharacterSelect();

                }

                // Hide dropdown

                dropdownList.style.display = 'none';

            });



            dropdownList.appendChild(item);

        });

    } else {

        dropdownBtn.style.display = 'none';

    }

}



// Initialize monster type dropdown event listeners

document.addEventListener('DOMContentLoaded', () => {

    const monsterTypeDropdownBtn = document.getElementById('monsterTypeDropdownBtn');

    const monsterTypeDropdownList = document.getElementById('monsterTypeDropdownList');



    if (monsterTypeDropdownBtn && monsterTypeDropdownList) {

        // Toggle dropdown when button is clicked

        monsterTypeDropdownBtn.addEventListener('click', (e) => {

            e.preventDefault();

            e.stopPropagation();



            // Update the list before showing

            updateMonsterTypeDropdown();



            const isVisible = monsterTypeDropdownList.style.display === 'block';

            monsterTypeDropdownList.style.display = isVisible ? 'none' : 'block';

        });



        // Close dropdown when clicking outside

        document.addEventListener('click', (e) => {

            if (!monsterTypeDropdownList.contains(e.target) && e.target !== monsterTypeDropdownBtn) {

                monsterTypeDropdownList.style.display = 'none';

            }

        });

    }

});







// Handle monster weapon auto-fill from database

function handleMonsterWeaponSelection(weaponNumber) {

    const nameField = document.getElementById(`monster_weapon${weaponNumber}_name`);

    if (!nameField) return;



    const weaponName = nameField.value.trim();

    const weaponData = WEAPON_DATABASE[weaponName];



    if (weaponData) {

        // Fill in the weapon stats

        const damageField = document.getElementById(`monster_weapon${weaponNumber}_damage`);

        const attackField = document.getElementById(`monster_weapon${weaponNumber}_attack`);

        const parryField = document.getElementById(`monster_weapon${weaponNumber}_parry`);

        const hpField = document.getElementById(`monster_weapon${weaponNumber}_hp`);



        // Determine if this is a melee weapon (no shots) or firearm (has shots)

        const isMeleeWeapon = !weaponData.shots || weaponData.shots === '';



        // Calculate damage with damage bonus for melee weapons

        let finalDamage = weaponData.damage;

        if (isMeleeWeapon) {

            const damageBonus = calculateMonsterDamageBonus();

            if (damageBonus !== 'none') {

                finalDamage = `${weaponData.damage}${damageBonus}`;

            }

        }



        // Always fill with default values from database

        if (damageField) {

            damageField.value = finalDamage;

        }

        if (attackField) {

            attackField.value = weaponData.attack;

        }

        if (parryField) {

            // Default parry to half of attack for melee weapons

            const attackValue = parseInt(weaponData.attack) || 0;

            parryField.value = Math.floor(attackValue / 2) + '%';

        }

        if (hpField) {

            hpField.value = weaponData.hp;

        }



        // Trigger auto-save

        if (typeof autoSave === 'function') {

            autoSave();

        }

    }

}



// Update monster weapon damage when STR or SIZ changes

function updateMonsterWeaponDamage() {

    // Update all 3 monster weapons

    for (let i = 1; i <= 3; i++) {

        const nameField = document.getElementById(`monster_weapon${i}_name`);

        if (nameField && nameField.value.trim()) {

            handleMonsterWeaponSelection(i);

        }

    }

}



// Initialize monster weapon event listeners

document.addEventListener('DOMContentLoaded', () => {

    // Add event listeners for monster weapon name fields

    for (let i = 1; i <= 3; i++) {

        const weaponNameField = document.getElementById(`monster_weapon${i}_name`);

        if (weaponNameField) {

            weaponNameField.addEventListener('change', () => handleMonsterWeaponSelection(i));

            weaponNameField.addEventListener('blur', () => handleMonsterWeaponSelection(i));

        }

    }



    // Add event listeners for STR and SIZ to update weapon damage when they change

    const monsterStrField = document.getElementById('monster_str');

    const monsterSizField = document.getElementById('monster_siz');



    if (monsterStrField) {

        monsterStrField.addEventListener('input', updateMonsterWeaponDamage);

        monsterStrField.addEventListener('change', updateMonsterWeaponDamage);

    }



    if (monsterSizField) {

        monsterSizField.addEventListener('input', updateMonsterWeaponDamage);

        monsterSizField.addEventListener('change', updateMonsterWeaponDamage);

    }

});



// REPLACE the existing autoSave() function with autoSaveCharacter()

// Find all calls to autoSave() and they will now save to the current character



// Weapon databases are now loaded from sheets/*/equipment.js files

// Use getWeaponDatabase() to get the appropriate database for the current system



// Helper function to get the appropriate weapon database for the current system

// Databases are loaded from sheets/*/weapons.js files

function getWeaponDatabase() {

    // 7e Modern (has both system-coc-7e and system-coc-7e-modern classes)

    if (document.body.classList.contains('system-coc-7e-modern')) {

        if (window.WEAPON_DATABASE_7E_MODERN) return window.WEAPON_DATABASE_7E_MODERN;

        if (window.WEAPON_DATABASE_7E) return window.WEAPON_DATABASE_7E; // Fallback

    }

    // 7e 1920s (has system-coc-7e or system-coc-7e-1920 class)

    if (document.body.classList.contains('system-coc-7e') ||

        document.body.classList.contains('system-coc-7e-1920')) {

        if (window.WEAPON_DATABASE_7E_1920) return window.WEAPON_DATABASE_7E_1920;

        if (window.WEAPON_DATABASE_7E) return window.WEAPON_DATABASE_7E; // Fallback

    }

    // 1990s System

    if (document.body.classList.contains('system-coc-1990s')) {

        if (window.WEAPON_DATABASE_1990S) return window.WEAPON_DATABASE_1990S;

    }

    // 5e-1920s System (Call of Cthulhu 5th Edition 1920s)
    if (document.body.classList.contains('system-coc-5e-1920s')) {
        if (window.WEAPON_DATABASE_5E_1920S) return window.WEAPON_DATABASE_5E_1920S;
        if (window.WEAPON_DATABASE_1990S) return window.WEAPON_DATABASE_1990S; // Fallback
    }

    // 1890s System (Cthulhu by Gaslight - uses same database as 1990s)

    if (document.body.classList.contains('system-coc-5e-1890s')) {

        if (window.WEAPON_DATABASE_1990S) return window.WEAPON_DATABASE_1990S;

    }

    // Dreamlands, Dark Ages, Roma - no dedicated weapons, fall back to 1890s/1990s
    if (document.body.classList.contains('system-coc-5e-dl') ||
        document.body.classList.contains('system-coc-5e-1000ad') ||
        document.body.classList.contains('system-coc-5e-roma')) {
        if (window.WEAPON_DATABASE_1990S) return window.WEAPON_DATABASE_1990S;
    }

    // 4th Edition System

    if (document.body.classList.contains('system-coc-4e')) {

        if (window.WEAPON_DATABASE_4E) return window.WEAPON_DATABASE_4E;

    }

    // Fallback empty object if no database loaded

    const db = {};



    // 7e Generic Weapons Patch (ensure these exist)

    const patchGenerics = (targetDB) => {

        if (!targetDB) return;

        const generics = {

            'Axe': { skill: 'Fighting (Axe)', damage: '1D6+1+db', range: 'Touch', usesPerRound: '1', mag: '-', malfunction: '-', impaling: true, hp: '12' },

            'Handgun': { skill: 'Firearms (Handgun)', damage: '1D10', range: '15 yards', usesPerRound: '1 (3)', mag: '6', malfunction: '100', impaling: true, hp: '8' },

            'Rifle': { skill: 'Firearms (Rifle)', damage: '2D6+3', range: '100 yards', usesPerRound: '1', mag: '5', malfunction: '98', impaling: true, hp: '10' },

            'Shotgun': { skill: 'Firearms (Shotgun)', damage: '4D6/2D6/1D6', range: '10/20/50 yards', usesPerRound: '1/2', mag: '2', malfunction: '100', impaling: false, hp: '10' },

            'Submachine Gun': { skill: 'Firearms (SMG)', damage: '1D10', range: '20 yards', usesPerRound: '1(2)/auto', mag: '20', malfunction: '96', impaling: true, hp: '8' },

            'Machine Gun': { skill: 'Firearms (MG)', damage: '2D6+4', range: '110 yards', usesPerRound: 'auto', mag: '100', malfunction: '99', impaling: true, hp: '12' },

            'Brawl': { skill: 'Fighting (Brawl)', damage: '1D3+db', range: 'Touch', usesPerRound: '1', mag: '-', malfunction: '-', impaling: false, hp: '-' },

            'Throw': { skill: 'Throw', damage: '1D4+half db', range: 'STR feet', usesPerRound: '1', mag: '-', malfunction: '-', impaling: false, hp: '-' },

            'Sword': { skill: 'Fighting (Sword)', damage: '1D6+1+db', range: 'Touch', usesPerRound: '1', mag: '-', malfunction: '-', impaling: true, hp: '20' },

            'Spear': { skill: 'Fighting (Spear)', damage: '1D8+1+db', range: 'Touch', usesPerRound: '1', mag: '-', malfunction: '-', impaling: true, hp: '15' }

        };

        for (const [key, val] of Object.entries(generics)) {

            if (!targetDB[key]) targetDB[key] = val;

        }

    };



    if (is7eSystem() || document.body.classList.contains('system-coc-7e-modern')) {

        let activeDB = null;

        if (document.body.classList.contains('system-coc-7e-modern')) {

            activeDB = window.WEAPON_DATABASE_7E_MODERN || window.WEAPON_DATABASE_7E;

        } else {

            activeDB = window.WEAPON_DATABASE_7E_1920 || window.WEAPON_DATABASE_7E;

        }

        if (activeDB) {

            patchGenerics(activeDB);

            return activeDB;

        }

    }



    return db;

}

// Expose getWeaponDatabase globally for use by other modules

window.getWeaponDatabase = getWeaponDatabase;

// Helper function to get full weapon name from a name field
// Checks data-full-weapon-name first (for 5e-1920s with short names), then falls back to value
function getFullWeaponName(nameField) {
    if (!nameField) return '';
    // Check if a full name is stored in data attribute (5e-1920s uses short display names)
    const fullName = nameField.dataset.fullWeaponName;
    if (fullName) return fullName;
    // Otherwise use the displayed value
    return nameField.value.trim();
}

// Helper function to find weapon data by short name (for 5e-1920s)
function findWeaponByShortName(shortName) {
    const db = getWeaponDatabase();
    if (!db) return null;
    const lowerShort = shortName.toLowerCase();
    for (const [fullName, data] of Object.entries(db)) {
        if (data.shortName && data.shortName.toLowerCase() === lowerShort) {
            return { fullName, data };
        }
    }
    return null;
}

window.getFullWeaponName = getFullWeaponName;
window.findWeaponByShortName = findWeaponByShortName;

// Helper function to check if current system is 7e

function is7eSystem() {

    return document.body.classList.contains('system-coc-7e') ||

        document.body.classList.contains('system-coc-7e-1920');

}



// Helper function to find malf value from form fields for a given weapon name

// Returns the malf value from the UI field, or null if not found

function getMalfFromFormFields(weaponName) {

    if (!weaponName) return null;



    const normalizedName = weaponName.trim().toLowerCase();



    // Check weapon slots 1-7 and 11-19

    const weaponSlots = [1, 2, 3, 4, 5, 6, 7, 11, 12, 13, 14, 15, 16, 17, 18, 19];



    for (const slot of weaponSlots) {

        const nameField = document.getElementById(`weapon${slot}_name`);

        if (nameField && nameField.value.trim().toLowerCase() === normalizedName) {

            // Found the weapon slot - now get the malf value

            const malfField = document.getElementById(`weapon${slot}_malf`);

            if (malfField && malfField.value.trim() !== '') {

                const malfVal = malfField.value.trim();

                // Handle '00' as 100

                if (malfVal === '00') {

                    return 100;

                }

                const parsed = parseInt(malfVal);

                if (!isNaN(parsed)) {

                    return parsed;

                }

            }

            break; // Found the weapon but no valid malf value

        }

    }



    return null; // Weapon not found in form fields or no malf value

}



// Update weapon datalist based on current system

function updateWeaponDatalist() {

    const weaponList = document.getElementById('weaponList');

    if (!weaponList) return;



    const is1990s = document.body.classList.contains('system-coc-1990s');

    const is1890s = document.body.classList.contains('system-coc-5e-1890s');

    const is5e1920s = document.body.classList.contains('system-coc-5e-1920s');

    const isNow = document.body.classList.contains('system-cthulhu-now');

    const is7eModern = document.body.classList.contains('system-coc-7e-modern');

    const is7e = document.body.classList.contains('system-coc-7e') && !is7eModern; // 7e 1920s (not modern)



    // Helper to extract skill category from weapon skill string

    // e.g., 'Firearms (Handgun)' -> 'Handgun', 'Fighting (Sword)' -> 'Sword', 'Throw' -> 'Throw'

    const getSkillCategory = (skill) => {

        if (!skill) return 'Other';

        const parenMatch = skill.match(/\(([^)]+)\)/);

        if (parenMatch) return parenMatch[1];

        return skill;

    };



    // Define skill group ordering for firearms (most common first)

    const firearmSkillOrder = ['Handgun', 'Rifle', 'Shotgun', 'SMG', 'MG', 'Heavy', 'Bow'];

    // Define skill group ordering for HTH weapons

    const hthSkillOrder = ['Brawl', 'Knife', 'Sword', 'Axe', 'Spear', 'Whip', 'Garrote', 'Chainsaw', 'Throw'];

    // Define skill group ordering for Cthulhu Now system

    const nowSkillOrder = ['Unarmed', 'Melee', 'Throw', 'Handgun', 'Rifle', 'Shotgun', 'Assault Rifle', 'SMG', 'Heavy'];

    // Define skill group ordering for 7e HTH weapons

    const hthSkillOrder7e = ['Brawl', 'Sword', 'Axe', 'Spear', 'Whip', 'Garrote', 'Chainsaw', 'Flail', 'Throw'];

    // Define skill group ordering for 7e firearms

    const firearmSkillOrder7e = ['Handgun', 'Rifle', 'Shotgun', 'SMG', 'MG', 'Heavy', 'Bow', 'Artillery'];



    // Helper to sort weapons by skill group, then alphabetically within group

    // Returns array with separator objects {separator: 'CategoryName'} and weapon name strings

    const sortBySkillGroup = (weaponDB, skillOrder, includeSeparators = false) => {

        const entries = Object.entries(weaponDB);

        // Group weapons by skill category

        const groups = {};

        entries.forEach(([name, data]) => {

            const category = getSkillCategory(data.skill);

            if (!groups[category]) groups[category] = [];

            groups[category].push(name);

        });

        // Sort each group alphabetically

        Object.keys(groups).forEach(cat => groups[cat].sort());

        // Build final sorted list based on skill order

        const result = [];

        skillOrder.forEach(skill => {

            if (groups[skill]) {

                if (includeSeparators) result.push({ separator: skill });

                result.push(...groups[skill]);

                delete groups[skill];

            }

        });

        // Add any remaining categories not in the order list

        Object.keys(groups).sort().forEach(cat => {

            if (includeSeparators) result.push({ separator: cat });

            result.push(...groups[cat]);

        });

        return result;

    };



    // Helper to fill a datalist with delete option + names (supports separator objects)

    const fillList = (listEl, names, deleteId) => {

        const opts = [`<option id="${deleteId}" value="Delete" label="Delete">Delete</option>`];

        names.forEach(item => {

            if (typeof item === 'object' && item.separator) {

                // Add a visual separator showing the category name

                opts.push(`<option value="── ${item.separator} ──"></option>`);

            } else {

                opts.push(`<option value="${item.replace(/"/g, '&quot;')}"></option>`);

            }

        });

        listEl.innerHTML = opts.join('');

    };



    // Ensure all weapon inputs point to the main list by default

    for (let i = 1; i <= 19; i++) {

        const el = document.getElementById(`weapon${i}_name`);

        if (el) el.setAttribute('list', 'weaponList');

    }

    for (let i = 1; i <= 3; i++) {

        const el = document.getElementById(`monster_weapon${i}_name`);

        if (el) el.setAttribute('list', 'weaponList');

    }



    if (is1990s) {

        // Sort weapons by skill type (grouped) instead of alphabetically, with separators

        const hthDB = window.WEAPON_DATABASE_1990S_HTH || {};

        const firearmDB = window.WEAPON_DATABASE_1990S_FIREARMS || {};

        const hthNames = sortBySkillGroup(hthDB, hthSkillOrder, true);

        const firearmNames = sortBySkillGroup(firearmDB, firearmSkillOrder, true);



        // Default combined list (used by monsters and fallback) - HTH first, then firearms

        const combined = [...hthNames, ...firearmNames];

        fillList(weaponList, combined, 'weaponDeleteOption');



        // Row-specific filtering for 1990s: 1-9 HTH, 11-19 firearms

        const refreshListForInput = (inputEl) => {

            if (!inputEl) return;

            const match = inputEl.id && inputEl.id.match(/^weapon(\d+)_name$/);

            const num = match ? parseInt(match[1], 10) : NaN;

            const names = (num >= 1 && num <= 9) ? hthNames : firearmNames;

            fillList(weaponList, names, 'weaponDeleteOption');

            const curr = (inputEl.value || '').trim();

            if (curr) {

                const opt = document.createElement('option');

                opt.value = `${curr} (Delete)`;

                opt.label = 'Delete';

                weaponList.appendChild(opt);

            }

            // Force browser to acknowledge the updated list

            inputEl.setAttribute('list', 'weaponList');

        };



        // Attach focus/click listeners once

        if (!window.weaponListFocusBound1990s) {

            window.weaponListFocusBound1990s = true;

            const handler = (e) => {

                const target = e.target;

                if (!target || !target.id || !/^weapon\d+_name$/.test(target.id)) return;

                refreshListForInput(target);

            };

            for (let i = 1; i <= 19; i++) {

                const el = document.getElementById(`weapon${i}_name`);

                if (el) {

                    el.addEventListener('focus', handler);

                    el.addEventListener('click', handler);

                }

            }

        }

    } else if (is1890s) {

        // 1890s (Gaslight) - uses separate weapon database with period-appropriate weapons

        const hthDB = window.WEAPON_DATABASE_1890S_HTH || {};

        const firearmDB = window.WEAPON_DATABASE_1890S_FIREARMS || {};

        const hthNames = sortBySkillGroup(hthDB, hthSkillOrder, true);

        const firearmNames = sortBySkillGroup(firearmDB, firearmSkillOrder, true);



        // Default combined list (used by monsters and fallback) - HTH first, then firearms

        const combined = [...hthNames, ...firearmNames];

        fillList(weaponList, combined, 'weaponDeleteOption');



        // Row-specific filtering for 1890s: 1-9 HTH, 11-19 firearms

        const refreshListForInput = (inputEl) => {

            if (!inputEl) return;

            const match = inputEl.id && inputEl.id.match(/^weapon(\d+)_name$/);

            const num = match ? parseInt(match[1], 10) : NaN;

            const names = (num >= 1 && num <= 9) ? hthNames : firearmNames;

            fillList(weaponList, names, 'weaponDeleteOption');

            const curr = (inputEl.value || '').trim();

            if (curr) {

                const opt = document.createElement('option');

                opt.value = `${curr} (Delete)`;

                opt.label = 'Delete';

                weaponList.appendChild(opt);

            }

            // Force browser to acknowledge the updated list

            inputEl.setAttribute('list', 'weaponList');

        };



        // Attach focus/click listeners once

        if (!window.weaponListFocusBound1890s) {

            window.weaponListFocusBound1890s = true;

            const handler = (e) => {

                const target = e.target;

                if (!target || !target.id || !/^weapon\d+_name$/.test(target.id)) return;

                refreshListForInput(target);

            };

            for (let i = 1; i <= 19; i++) {

                const el = document.getElementById(`weapon${i}_name`);

                if (el) {

                    el.addEventListener('focus', handler);

                    el.addEventListener('click', handler);

                }

            }

        }

    } else if (is5e1920s) {

        // 5e 1920s: use WEAPON_DATABASE_5E_1920S split databases, sorted by skill type with separators

        const hthDB = window.WEAPON_DATABASE_5E_1920S_HTH || {};

        const firearmDB = window.WEAPON_DATABASE_5E_1920S_FIREARMS || {};

        const hthNames = sortBySkillGroup(hthDB, hthSkillOrder, true);

        const firearmNames = sortBySkillGroup(firearmDB, firearmSkillOrder, true);



        // Default combined list (used by monsters and fallback) - HTH first, then firearms

        const combined = [...hthNames, ...firearmNames];

        fillList(weaponList, combined, 'weaponDeleteOption');



        // Row-specific filtering for 5e-1920s: 5-9 HTH, 11-19 firearms (1-4 are fixed weapons)

        const refreshListForInput = (inputEl) => {

            if (!inputEl) return;

            const match = inputEl.id && inputEl.id.match(/^weapon(\d+)_name$/);

            const num = match ? parseInt(match[1], 10) : NaN;

            const names = (num >= 5 && num <= 9) ? hthNames : firearmNames;

            fillList(weaponList, names, 'weaponDeleteOption');

            const curr = (inputEl.value || '').trim();

            if (curr) {

                const opt = document.createElement('option');

                opt.value = `${curr} (Delete)`;

                opt.label = 'Delete';

                weaponList.appendChild(opt);

            }

            // Force browser to acknowledge the updated list

            inputEl.setAttribute('list', 'weaponList');

        };



        // Attach focus/click listeners once

        if (!window.weaponListFocusBound5e1920s) {

            window.weaponListFocusBound5e1920s = true;

            const handler = (e) => {

                const target = e.target;

                if (!target || !target.id || !/^weapon\d+_name$/.test(target.id)) return;

                refreshListForInput(target);

            };

            for (let i = 5; i <= 19; i++) {

                const el = document.getElementById(`weapon${i}_name`);

                if (el) {

                    el.addEventListener('focus', handler);

                    el.addEventListener('click', handler);

                }

            }

        }

    } else if (is7eModern) {

        // 7e Modern: use WEAPON_DATABASE_7E_MODERN split databases, sorted by skill type with separators

        const hthDB = window.WEAPON_DATABASE_7E_MODERN_HTH || {};

        const firearmDB = window.WEAPON_DATABASE_7E_MODERN_FIREARMS || {};

        const hthNames = sortBySkillGroup(hthDB, hthSkillOrder7e, true);

        const firearmNames = sortBySkillGroup(firearmDB, firearmSkillOrder7e, true);



        // Default combined list (used by monsters and fallback) - HTH first, then firearms

        const combined = [...hthNames, ...firearmNames];

        fillList(weaponList, combined, 'weaponDeleteOption');



        // Row-specific filtering for 7e Modern: 1-9 HTH, 11-19 firearms

        const refreshListForInput7eModern = (inputEl) => {

            if (!inputEl) return;

            const match = inputEl.id && inputEl.id.match(/^(?:modern_)?weapon(\d+)_name$/);

            const num = match ? parseInt(match[1], 10) : NaN;

            // Slots 1-9 accept both melee weapons and firearms.

            // Slots 11-19 remain firearms only for now as per original design, unless requested otherwise

            const names = (num >= 1 && num <= 9) ? combined : firearmNames;

            fillList(weaponList, names, 'weaponDeleteOption');

            const curr = (inputEl.value || '').trim();

            if (curr) {

                const opt = document.createElement('option');

                opt.value = `${curr} (Delete)`;

                opt.label = 'Delete';

                weaponList.appendChild(opt);

            }

            inputEl.setAttribute('list', 'weaponList');

        };



        // Attach focus/click listeners once for 7e Modern

        if (!window.weaponListFocusBound7eModern) {

            window.weaponListFocusBound7eModern = true;

            const handler = (e) => {

                const target = e.target;

                if (!target || !target.id || !/^(?:modern_)?weapon\d+_name$/.test(target.id)) return;

                refreshListForInput7eModern(target);

            };

            for (let i = 1; i <= 19; i++) {

                let el = document.getElementById(`weapon${i}_name`);

                if (!el) el = document.getElementById(`modern_weapon${i}_name`);

                if (el) {

                    el.addEventListener('focus', handler);

                    el.addEventListener('click', handler);

                }

            }

        }

    } else if (is7e) {

        // 7e 1920s: use WEAPON_DATABASE_7E_1920 split databases, sorted by skill type with separators

        const hthDB = window.WEAPON_DATABASE_7E_1920_HTH || {};

        const firearmDB = window.WEAPON_DATABASE_7E_1920_FIREARMS || {};

        const hthNames = sortBySkillGroup(hthDB, hthSkillOrder7e, true);

        const firearmNames = sortBySkillGroup(firearmDB, firearmSkillOrder7e, true);



        // Default combined list (used by monsters and fallback) - HTH first, then firearms

        const combined = [...hthNames, ...firearmNames];

        fillList(weaponList, combined, 'weaponDeleteOption');



        // Row-specific filtering for 7e 1920s: weapons 1-5 show combined list (HTH + firearms)

        const refreshListForInput7e1920 = (inputEl) => {

            if (!inputEl) return;

            const match = inputEl.id && inputEl.id.match(/^weapon(\d+)_name$/);

            const num = match ? parseInt(match[1], 10) : NaN;

            // All weapon slots (1-5) show combined list since 7e-1920 has unified weapon slots

            const names = combined;

            fillList(weaponList, names, 'weaponDeleteOption');

            const curr = (inputEl.value || '').trim();

            if (curr) {

                const opt = document.createElement('option');

                opt.value = `${curr} (Delete)`;

                opt.label = 'Delete';

                weaponList.appendChild(opt);

            }

            inputEl.setAttribute('list', 'weaponList');

        };



        // Attach focus/click listeners once for 7e 1920s

        if (!window.weaponListFocusBound7e1920) {

            window.weaponListFocusBound7e1920 = true;

            const handler = (e) => {

                const target = e.target;

                if (!target || !target.id || !/^weapon\d+_name$/.test(target.id)) return;

                refreshListForInput7e1920(target);

            };

            for (let i = 1; i <= 19; i++) {

                const el = document.getElementById(`weapon${i}_name`);

                if (el) {

                    el.addEventListener('focus', handler);

                    el.addEventListener('click', handler);

                }

            }

        }

    } else if (isNow) {

        // Cthulhu Now: use WEAPON_DATABASE_NOW, sorted by skill type with separators

        const nowDB = window.WEAPON_DATABASE_NOW || {};

        const weaponNames = sortBySkillGroup(nowDB, nowSkillOrder, true);

        fillList(weaponList, weaponNames, 'weaponDeleteOption');



        // Dynamic delete option for Now system

        const refreshListForInputNow = (inputEl) => {

            if (!inputEl) return;

            fillList(weaponList, weaponNames, 'weaponDeleteOption');

            const curr = (inputEl.value || '').trim();

            if (curr) {

                const opt = document.createElement('option');

                opt.value = `${curr} (Delete)`;

                opt.label = 'Delete';

                weaponList.appendChild(opt);

            }

            inputEl.setAttribute('list', 'weaponList');

        };



        // Attach focus/click listeners once for Now system

        if (!window.weaponListFocusBoundNow) {

            window.weaponListFocusBoundNow = true;

            const handler = (e) => {

                const target = e.target;

                if (!target || !target.id || !/^weapon\d+_name$/.test(target.id)) return;

                refreshListForInputNow(target);

            };

            for (let i = 1; i <= 7; i++) {

                const el = document.getElementById(`weapon${i}_name`);

                if (el) {

                    el.addEventListener('focus', handler);

                    el.addEventListener('click', handler);

                }

            }

        }

    } else {

        // Non-1990s/Non-Now: single combined weapon database, sorted by skill type with separators

        const weaponDB = getWeaponDatabase();

        // Skill order for 4e weapons (matches skills defined in sheets/coc-4e/weapons.js)

        const skillOrder4e = ['Unarmed', 'Club', 'Axe', 'Knife', 'Fencing', 'Sword', 'Handgun', 'Rifle', 'Shotgun'];

        const weaponNames = sortBySkillGroup(weaponDB, skillOrder4e, true);

        fillList(weaponList, weaponNames, 'weaponDeleteOption');



        // Provide a per-row delete entry matching the current value so it appears in the dropdown filter

        const refreshListForInputGeneric = (inputEl) => {

            if (!inputEl) return;

            fillList(weaponList, weaponNames, 'weaponDeleteOption');

            const curr = (inputEl.value || '').trim();

            if (curr) {

                const opt = document.createElement('option');

                opt.value = `${curr} (Delete)`;

                opt.label = 'Delete';

                weaponList.appendChild(opt);

            }

            inputEl.setAttribute('list', 'weaponList');

        };



        // Attach focus/click listeners once for default systems (e.g., 4e/7e)

        if (!window.weaponListFocusBoundDefault) {

            window.weaponListFocusBoundDefault = true;

            const handler = (e) => {

                const target = e.target;

                if (!target || !target.id || !/^weapon\d+_name$/.test(target.id)) return;

                refreshListForInputGeneric(target);

            };

            for (let i = 1; i <= 7; i++) {

                const el = document.getElementById(`weapon${i}_name`);

                if (el) {

                    el.addEventListener('focus', handler);

                    el.addEventListener('click', handler);

                }

            }

        }

    }

}

window.updateWeaponDatalist = updateWeaponDatalist;



// Populate custom skill datalist (1990s)

function updateCustomSkillDatalist() {

    const list = document.getElementById('customSkillList');

    if (!list) return;



    // Ensure all custom skill name fields point to the list

    const customNameIds = [

        'skill_custom0_name',

        'skill_custom1_name',

        'skill_custom2_name',

        'skill_custom3_name',

        'skill_custom4_name',

        'skill_custom5_name',

        'skill_custom6_name',

        'skill_custom7_name'

    ];

    customNameIds.forEach(id => {

        const el = document.getElementById(id);

        if (el) el.setAttribute('list', 'customSkillList');

    });



    // Only populate in the 1990s system; clear otherwise

    const is1990s = document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s');

    if (!is1990s) {

        list.innerHTML = '';

        return;

    }



    const options = (typeof window.getCustomSkillOptions1990s === 'function'

        ? window.getCustomSkillOptions1990s()

        : (window.CUSTOM_SKILL_OPTIONS_1990S || [])) || [];



    const formatBase = (base) => {

        if (typeof base === 'number') {

            return `${String(base).padStart(2, '0')}%`;

        }

        return base || '';

    };



    list.innerHTML = options.map(opt => {

        const baseLabel = formatBase(opt.base);

        const label = baseLabel ? `${opt.name} — ${baseLabel}` : opt.name;

        return `<option value="${opt.name}" label="${label}"></option>`;

    }).join('');

}

window.updateCustomSkillDatalist = updateCustomSkillDatalist;



// Get the correct ELEMENT_POSITIONS for the currently selected system

function getElementPositionsForCurrentSystem() {

    let selectedSystem = typeof getSelectedSystem === 'function' ? getSelectedSystem() : null;

    if (typeof normalizeSystemId === 'function') {

        selectedSystem = normalizeSystemId(selectedSystem);

    }



    if (!selectedSystem) return null;



    // JSON-based systems use dynamic sheet generator — check first (before legacy system checks)
    if (document.body.classList.contains('json-sheet')) {
        if (window.SheetGenerator5e1920s && window.SheetGenerator5e1920s.isLoaded()) {
            var gen = window.SheetGenerator5e1920s;
            var posObj = {
                frontPage: gen.cache.frontConfig.elements,
                backPage: gen.cache.backConfig.elements
            };
            posObj.extractFieldIDs = function(positionData) {
                var result = { textFields: [], textareaFields: [], checkboxFields: [], allFields: [] };
                var skipTypes = ['div', 'container', 'grid', 'button', 'label', 'roll-box', 'image', 'file'];
                function processPage(pageData) {
                    if (!pageData || typeof pageData !== 'object') return;
                    for (var id in pageData) {
                        var el = pageData[id];
                        if (!el || typeof el !== 'object' || !el.type) continue;
                        if (skipTypes.indexOf(el.type) !== -1) {
                            if (el.type === 'grid' && id === 'hpGrid') {
                                var count = el.count || 40;
                                for (var i = -2; i < count - 2; i++) {
                                    var hpId = i < 0 ? 'hp_minus' + Math.abs(i) : 'hp_' + i;
                                    result.checkboxFields.push(hpId);
                                    result.allFields.push({ id: hpId, type: 'checkbox', readonly: false });
                                }
                            } else if (el.type === 'grid' && id === 'mpGrid') {
                                var mpCount = el.count || 30;
                                for (var j = 0; j < mpCount; j++) {
                                    result.checkboxFields.push('mp_' + j);
                                    result.allFields.push({ id: 'mp_' + j, type: 'checkbox', readonly: false });
                                }
                            } else if (el.type === 'grid' && id === 'sanityGrid') {
                                for (var k = 0; k <= 99; k++) {
                                    result.checkboxFields.push('sanity_' + k);
                                    result.allFields.push({ id: 'sanity_' + k, type: 'checkbox', readonly: false });
                                }
                            }
                            continue;
                        }
                        if (el.readonly) continue;
                        switch (el.type) {
                            case 'text': result.textFields.push(id); result.allFields.push({ id: id, type: 'text', readonly: false }); break;
                            case 'textarea': result.textareaFields.push(id); result.allFields.push({ id: id, type: 'textarea', readonly: false }); break;
                            case 'checkbox': result.checkboxFields.push(id); result.allFields.push({ id: id, type: 'checkbox', readonly: false }); break;
                        }
                    }
                }
                if (positionData.frontPage) processPage(positionData.frontPage);
                if (positionData.backPage) processPage(positionData.backPage);
                return result;
            };
            return posObj;
        }
        return null;

    } else if (selectedSystem === 'coc-4e') {

        return window.ELEMENT_POSITIONS_4E;

    } else if (selectedSystem === 'coc-7e-1920') {

        return window.ELEMENT_POSITIONS_7E_1920;

    } else if (selectedSystem === 'coc-7e-modern') {

        return window.ELEMENT_POSITIONS_7E_MODERN;

    } else if (selectedSystem === 'cthulhu-now') {

        return window.CTHULHU_NOW_POSITIONS;

    }

    return null;

}



// Get all form fields including checkboxes

// Uses element-positions.js as the source of truth for which fields to save

function getAllFields() {

    const data = {};



    // Try to get field definitions from element-positions.js (source of truth)

    // Use the correct ELEMENT_POSITIONS based on the currently selected system

    const positionData = getElementPositionsForCurrentSystem();



    // Get the extractFieldIDs function - prefer the one attached to positionData (system-specific)

    // Fall back to global window.extractFieldIDs for backward compatibility

    const extractFn = (positionData && typeof positionData.extractFieldIDs === 'function')

        ? positionData.extractFieldIDs

        : (typeof extractFieldIDs === 'function' ? extractFieldIDs : null);



    if (positionData && extractFn) {

        // Use element-positions.js as source of truth

        const fieldDefs = extractFn(positionData);



        // Get text fields

        fieldDefs.textFields.forEach(id => {

            const element = document.getElementById(id);

            if (element) {

                data[id] = element.value;

            }

        });



        // Get textarea fields

        fieldDefs.textareaFields.forEach(id => {

            const element = document.getElementById(id);

            if (element) {

                data[id] = element.value;

            }

        });



        // Get checkbox fields

        fieldDefs.checkboxFields.forEach(id => {

            const element = document.getElementById(id);

            if (element) {

                data[id] = element.checked;

            }

        });

    }



    // ALWAYS run a DOM-based pass to catch fields that might be missing from element-positions.js

    // or if extraction failed/was incomplete. This acts as a safety net.

    // Include input:not([type]) to catch dynamically created inputs where type attribute wasn't explicitly set
    const inputs = document.querySelectorAll('input[type="text"], input[type="number"], input:not([type]), textarea');

    inputs.forEach(input => {

        if (input.id && !data.hasOwnProperty(input.id)) {

            // Skip calculated/readonly fields that shouldn't be saved

            if (input.id === 'maxSan1990s') {

                return;

            }

            // Special handling for check_custom0 text field (duplicate ID with checkbox)

            if (input.id === 'check_custom0' && input.type === 'text') {

                if (!data.hasOwnProperty('check_custom0_value')) {

                    data['check_custom0_value'] = input.value;

                }

            } else if (input.id.match(/^weapon\d+_name$/) && input.dataset.fullWeaponName) {

                // For 5e-1920s weapon names, save the full name from data attribute
                data[input.id] = input.dataset.fullWeaponName;

            } else {

                data[input.id] = input.value;

            }

        }

    });



    const domCheckboxes = document.querySelectorAll('input[type="checkbox"]');

    domCheckboxes.forEach(checkbox => {

        if (checkbox.id && !data.hasOwnProperty(checkbox.id)) {

            data[checkbox.id] = checkbox.checked;

        }

    });



    // Get portrait image if loaded



    // Get portrait image if loaded

    const portraitImg = document.getElementById('portraitImage');

    if (portraitImg && portraitImg.src && portraitImg.src.startsWith('data:')) {

        data['_portraitImage'] = portraitImg.src;

    }



    // Get sheet type from current state

    if (window.currentSheetType) {

        data['_sheetType'] = window.currentSheetType;

    }



    // Save weapon skill data for 1990s weapons 1-9 (HTH) and 11-19 (Firearms)

    const weaponSkills = {};

    for (let i = 1; i <= 9; i++) {

        let attackField = document.getElementById(`weapon${i}_attack`);

        if (!attackField) attackField = document.getElementById(`modern_weapon${i}_attack`);

        if (attackField && attackField.dataset.weaponSkill) {

            weaponSkills[`weapon${i}`] = attackField.dataset.weaponSkill;

        }

    }

    for (let i = 11; i <= 19; i++) {

        let attackField = document.getElementById(`weapon${i}_attack`);

        if (!attackField) attackField = document.getElementById(`modern_weapon${i}_attack`);

        if (attackField && attackField.dataset.weaponSkill) {

            weaponSkills[`weapon${i}`] = attackField.dataset.weaponSkill;

        }

    }

    if (Object.keys(weaponSkills).length > 0) {

        data['_weaponSkills'] = weaponSkills;

    }



    return data;

}



// Switch sheet type - store globally for saving

function switchSheetType(sheetType) {

    // Store current sheet type globally

    window.currentSheetType = sheetType;



    // Auto-save the sheet type change

    // BUT: Don't auto-save if we're currently in the middle of loading a character

    // (loading flag is set by loadCharacter function)

    if (typeof autoSaveCharacter === 'function' && !window.isLoadingCharacter) {

        autoSaveCharacter();

    }

}



// Clear all form fields

function clearAllFields() {

    // Clear all text inputs and textareas

    const inputs = document.querySelectorAll('input[type="text"], textarea, input[type="number"]');

    inputs.forEach(input => {

        input.value = '';

    });



    // Uncheck all checkboxes

    const checkboxes = document.querySelectorAll('input[type="checkbox"]');

    checkboxes.forEach(checkbox => {

        checkbox.checked = false;

    });



    // Clear portrait

    clearPortrait();



    // Reset sheet type to character

    const sheetTypeSelector = document.getElementById('sheetTypeSelector');

    if (sheetTypeSelector) {

        sheetTypeSelector.value = 'character';

        switchSheetType('character');

    }



    // Initialize fixed weapons for 1990s system

    if (typeof initializeFixedWeapons1990s === 'function') {

        initializeFixedWeapons1990s();

    }

}



// Expose clearAllFields on window for use by system-selection.js

window.clearAllFields = clearAllFields;



// Set all form fields including checkboxes

// Uses element-positions.js as the source of truth for which fields to restore

function setAllFields(data, clearFirst = false, forceApplyFocused = false) {

    if (!data) {

        return;

    }



    // Clear all fields first if requested

    if (clearFirst) {

        clearAllFields();

    }



    // Try to get field definitions from element-positions.js (source of truth)

    // Use the correct ELEMENT_POSITIONS based on the currently selected system

    const positionData = getElementPositionsForCurrentSystem();

    let fieldDefs = null;



    // Get the extractFieldIDs function - prefer the one attached to positionData (system-specific)

    const extractFn = (positionData && typeof positionData.extractFieldIDs === 'function')

        ? positionData.extractFieldIDs

        : (typeof extractFieldIDs === 'function' ? extractFieldIDs : null);



    if (positionData && extractFn) {

        fieldDefs = extractFn(positionData);

    }



    // Handle portrait separately - check if it exists in data

    if (data.hasOwnProperty('_portraitImage') && data['_portraitImage']) {

        loadPortraitFromData(data['_portraitImage']);

    } else if (!forceApplyFocused) {

        // No portrait or empty portrait - clear it
        // BUT: skip clearing when called from remote sheet sync (forceApplyFocused=true).
        // If the sender had no portrait, we don't want to wipe the receiver's local one.

        clearPortrait();

    }



    // Handle sheet type

    // Just store it, don't call switchSheetType if we're loading (it triggers auto-save)

    if (data.hasOwnProperty('_sheetType')) {

        window.currentSheetType = data['_sheetType'];

    } else {

        // Default to character sheet

        window.currentSheetType = 'character';

    }



    // Monster MP/HP checkboxes use independent toggle mode

    // Individual checkbox states are restored by the main loop below (line 3508)

    // We do NOT use cascading restore here - each checkbox is saved/loaded independently



    // Find highest checked value for MP, HP (single-select mode)

    // For HP, we need to handle negative values (1990s system uses -2, -1)

    let highestMP = 0, highestHP = null;

    Object.keys(data).forEach(key => {

        if (key.startsWith('mp_') && data[key] === true) {

            const val = parseInt(key.replace('mp_', ''));

            if (!isNaN(val) && val > highestMP) highestMP = val;

        } else if (key.startsWith('hp_') && data[key] === true) {

            // Handle hp_minus2, hp_minus1 as well as hp_0, hp_1, etc.

            let val;

            if (key === 'hp_minus2') {

                val = -2;

            } else if (key === 'hp_minus1') {

                val = -1;

            } else {

                val = parseInt(key.replace('hp_', ''));

            }

            if (!isNaN(val) && (highestHP === null || val > highestHP)) highestHP = val;

        }

    });

    // Default highestHP to 0 if no HP checkboxes were found

    if (highestHP === null) highestHP = 0;



    // DEBUG: Alert to verify data persistence

    // window.alert('[setAllFields] Data keys: ' + (data ? Object.keys(data).length : 'null'));



    // Apply single-select for MP checkboxes (only highest checked)

    // 7e 1920s goes up to 37 (or more), Modern/1990s might differ. 40 covers all.

    for (let i = 0; i <= 40; i++) {

        const cb = document.getElementById('mp_' + i);

        if (cb) cb.checked = (i === highestMP);

    }

    // Apply single-select for HP checkboxes (only highest checked)

    // Include negative values for 1990s system

    const hpCheckboxes = ['hp_minus2', 'hp_minus1'];

    // 1990s system has HP boxes up to 37, 7e-1920 also has 37

    const is1990s = document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s');

    const is7e1920 = document.body.classList.contains('system-coc-7e-1920');

    const hpMaxLoad = (is1990s || is7e1920) ? 37 : 27;

    for (let i = 0; i <= hpMaxLoad; i++) {

        hpCheckboxes.push('hp_' + i);

    }

    hpCheckboxes.forEach(id => {

        const cb = document.getElementById(id);

        if (cb) {

            let val;

            if (id === 'hp_minus2') val = -2;

            else if (id === 'hp_minus1') val = -1;

            else val = parseInt(id.replace('hp_', ''));

            cb.checked = (val === highestHP);

        }

    });



    // Handle sanity_ checkboxes (coc4e-sanity-grid) for 7e/1990s/Now

    // Find highest checked sanity_ checkbox from saved data

    // Use null to track if any sanity_ data exists (vs. defaulting to 0)

    let highestSanity = null;

    let hasSanityData = false;

    Object.keys(data).forEach(key => {

        if (key.startsWith('sanity_')) {

            hasSanityData = true;

            if (data[key] === true) {

                const val = parseInt(key.replace('sanity_', ''));

                if (!isNaN(val) && (highestSanity === null || val > highestSanity)) {

                    highestSanity = val;

                }

            }

        }

    });



    // Apply sanity_ checkboxes if any sanity_ data exists in saved data

    // Don't rely on body class for restore - the class might not be set during initial load

    // The visibility of the grid is controlled separately by system-selection.js

    // Check for all 7e variants: system-coc-7e, system-coc-7e-1920, system-coc-7e-modern

    const is7eMode = document.body.classList.contains('system-coc-7e') ||

        document.body.classList.contains('system-coc-7e-1920') ||

        document.body.classList.contains('system-coc-7e-modern');



    if (hasSanityData) {

        // If no sanity_ checkbox was checked, highestSanity will be null

        // In that case, uncheck all (set to -1 so no match)

        const targetValue = highestSanity !== null ? highestSanity : -1;



        for (let i = 0; i <= 99; i++) {

            const cb = document.getElementById('sanity_' + i);

            if (cb) {

                // FORCE SINGLE SELECT persistence: Only check the highest value

                cb.checked = (i === targetValue);



                // Only the top value gets the ring class (visual styling for 7e)

                if (is7eMode) {

                    if (i === targetValue) {

                        cb.classList.add('san-top');

                    } else {

                        cb.classList.remove('san-top');

                    }

                }

            }

        }

    }



    // Use element-positions.js as source of truth when available

    // This ensures ALL defined fields are set (or cleared if not in data)

    // Track handled IDs to prevent double-setting

    const handledIds = new Set();



    // Explicitly mark point fields as handled so the cleanup pass doesn't interfere

    // These are handled by the special loop at the start of setAllFields

    Object.keys(data).forEach(key => {

        if (key.startsWith('mp_') || key.startsWith('hp_') || key.startsWith('sanity_')) {

            handledIds.add(key);

        }

    });



    if (fieldDefs) {

        // Set text fields from element-positions.js

        fieldDefs.textFields.forEach(id => {

            // Skip point checkboxes handled above

            if (id.startsWith('mp_') || id.startsWith('hp_') || id.startsWith('sanity_')) {

                return;

            }

            const element = document.getElementById(id);

            if (element) {

                handledIds.add(id);

                // Skip updating if this field is currently focused

                if (!forceApplyFocused && document.activeElement === element) {

                    return;

                }

                // Special handling for 5e-1920s weapon names - use short name for display
                if (id.match(/^weapon\d+_name$/) && document.body.classList.contains('system-coc-5e-1920s')) {
                    const fullName = data[id] || '';
                    const weaponDB = getWeaponDatabase();
                    const weaponData = weaponDB ? weaponDB[fullName] : null;
                    if (weaponData && weaponData.shortName) {
                        element.dataset.fullWeaponName = fullName;
                        element.value = weaponData.shortName;
                    } else {
                        element.value = fullName;
                    }
                } else {
                    element.value = data[id] || '';
                }

            }

        });



        // Set textarea fields from element-positions.js

        fieldDefs.textareaFields.forEach(id => {

            const element = document.getElementById(id);

            if (element) {

                handledIds.add(id);

                // Skip updating if this field is currently focused

                if (!forceApplyFocused && document.activeElement === element) {

                    return;

                }

                element.value = data[id] || '';

            }

        });



        // Set checkbox fields from element-positions.js (excluding point grids)

        fieldDefs.checkboxFields.forEach(id => {

            // Skip point checkboxes - already handled above with cascading logic

            if (id.startsWith('mp_') || id.startsWith('hp_') || id.startsWith('sanity_')) {

                return;

            }

            const element = document.getElementById(id);

            if (element) {

                handledIds.add(id);

                element.checked = data[id] === true;

            }

        });

    }



    // HYBRID RESTORE: Final pass to catch any fields in 'data' that weren't handled above

    // This fixes issues where element-positions.js is missing fields (like MP) or extraction failed

    Object.keys(data).forEach(key => {

        if (handledIds.has(key)) return;



        // Skip metadata keys

        if (key === '_portraitImage' || key === '_sheetType' || key === 'monster_mp_current' || key === 'monster_hp_current' || key === '_weaponSkills') {

            return;

        }



        // Skip calculated/readonly fields that are set programmatically

        if (key === 'maxSan1990s') {

            return;

        }



        const element = document.getElementById(key);

        if (element) {

            // Skip updating if this field is currently focused

            if (!forceApplyFocused && document.activeElement === element) {

                return;

            }



            if (element.type === 'checkbox') {

                element.checked = data[key] === true;

            } else if (key.match(/^weapon\d+_name$/) && document.body.classList.contains('system-coc-5e-1920s')) {

                // Special handling for 5e-1920s weapon names - use short name for display
                const fullName = data[key] || '';
                const weaponDB = getWeaponDatabase();
                const weaponData = weaponDB ? weaponDB[fullName] : null;
                if (weaponData && weaponData.shortName) {
                    element.dataset.fullWeaponName = fullName;
                    element.value = weaponData.shortName;
                } else {
                    element.value = fullName;
                }

            } else {

                element.value = data[key] || '';

            }

        } else if (key === 'check_custom0_value') {

            // Special handling for check_custom0 text field

            const textFields = document.querySelectorAll('#check_custom0');

            const textField = Array.from(textFields).find(el => el.type === 'text');

            if (textField) {

                if (document.activeElement !== textField) {

                    textField.value = data[key] || '';

                }

            }

        }

    });



    // Restore weapon skill data for 1990s weapons 1-9 (HTH) and 11-19 (Firearms)

    if (data['_weaponSkills']) {

        const weaponSkills = data['_weaponSkills'];

        Object.keys(weaponSkills).forEach(weaponKey => {

            const match = weaponKey.match(/weapon(\d+)/);

            if (match) {

                const weaponNumber = parseInt(match[1]);

                let attackField = document.getElementById(`weapon${weaponNumber}_attack`);

                if (!attackField) attackField = document.getElementById(`modern_weapon${weaponNumber}_attack`);

                if (attackField) {

                    attackField.dataset.weaponSkill = weaponSkills[weaponKey];

                }

            }

        });

    }



    // Calculate weapon half/fifth values for 7e after loading

    for (let i = 1; i <= 7; i++) {

        handleAttackChange(i);

    }

    // Initialize previous values for alert tracking after data load

    // This ensures sanity/HP/MP loss detection works correctly on first change

    setTimeout(() => {

        if (typeof getCurrentHP === 'function') previousHP = getCurrentHP();

        if (typeof getCurrentMP === 'function') previousMP = getCurrentMP();

        if (typeof getCurrentSAN === 'function') previousSAN = getCurrentSAN();

    }, 100);

}



// Auto-save to localStorage

let saveTimeout;
window._unsavedChanges = false;

// suppressSync flag moved to top of file with undo/redo system



// Debounce timer for undo state capture

let undoSaveTimeout;



// Track previous point values to trigger state-based alerts once

let previousHP = null;

let previousSAN = null;

let previousMP = null;

let lastHpAlertValue = null;

let lastMpAlertValue = null;

let hpChangeTimestamp = 0;

let sanChangeTimestamp = 0;



// Capture undo state after a pause in typing

function captureUndoAfterPause() {

    clearTimeout(undoSaveTimeout);

    undoSaveTimeout = setTimeout(() => {

        saveUndoState();

    }, 1000); // 1 second pause = capture undo point

}



function autoSave() {

    // Don't auto-save if we're currently loading a character

    if (window.isLoadingCharacter || window.isApplyingRemoteSheetSync) {

        return;

    }



    // Capture undo state after a pause in typing

    captureUndoAfterPause();

    window._unsavedChanges = true;

    clearTimeout(saveTimeout);

    saveTimeout = setTimeout(() => {

        // Save to current character in multi-character system

        saveCurrentCharacter();

        showAutoSaveIndicator();



        // Trigger sheet sync to keeper (player mode only)

        // Don't sync if we're suppressing (programmatic update) or if keeper is viewing player sheet

        const syncSuppressed = typeof window.isSyncSuppressed === 'function'
            ? window.isSyncSuppressed()
            : !!window.suppressSync;
        if (!window.isKeeperMode() && !syncSuppressed) {

            debouncedSheetSync('SL'); // Send to keeper (SL)

        } else if (window.isKeeperMode() && window.currentlyViewingPlayerSheet && !syncSuppressed) {

            // Keeper is viewing a player sheet - don't sync to avoid loops

        }

    }, 500);

}



// Expose autoSave on window for use by system-selection.js (dynamic sheet loading)

window.autoSave = autoSave;



// Show auto-save indicator

function showAutoSaveIndicator(message = '✓ Auto-saved') {

    const indicator = document.getElementById('autoSaveIndicator');

    indicator.textContent = message;

    indicator.classList.add('show');

    setTimeout(() => {

        indicator.classList.remove('show');

        // Reset to default message after hiding

        setTimeout(() => {

            indicator.textContent = '✓ Auto-saved';

        }, 300);

    }, 2000);

}



// Load from localStorage on page load

function loadFromLocalStorage() {

    // This function is now handled by initializeCharacterSystem()

    // Keep it for backward compatibility but don't do anything

    // The character system will load the current character

}



// Save (quick-save if previous save exists, otherwise Save As)
function saveToFile() {
    saveCharacterToFile();
}

// Save As (always shows full dialog)
function saveToFileAs() {
    saveCharacterToFileAs();
}



// Load from file

function loadFromFile(event) {

    try {

        loadCharacterFromFile(event);  // Use new character-aware load function

    } catch (error) {

    }

}



// Clear all data

async function clearAll() {

    // Check if custom dialog is available, fallback to native if not

    let confirmed;

    if (typeof showCustomConfirm !== 'function') {

        confirmed = confirm('Clear current character data?\n\nThis will not delete the character from your list.');

    } else {

        confirmed = await showCustomConfirm(

            'Clear current character data?\n\nThis will not delete the character from your list.',

            {

                title: 'Clear Character Data',

                type: 'warning',

                icon: '🗑️',

                confirmText: 'Clear',

                cancelText: 'Cancel',

                confirmDanger: true

            }

        );

    }



    if (confirmed) {

        // Clear text inputs and textareas

        const inputs = document.querySelectorAll('input[type="text"], textarea');

        inputs.forEach(input => input.value = '');



        // Clear checkboxes

        const checkboxes = document.querySelectorAll('input[type="checkbox"]');

        checkboxes.forEach(checkbox => checkbox.checked = false);



        // Clear portrait

        clearPortrait();



        // Save empty state

        saveCurrentCharacter();



        if (typeof showCustomAlert === 'function') {

            await showCustomAlert('Current character data cleared!', {

                title: 'Done',

                type: 'success',

                icon: '✅'

            });

        } else {

            alert('Current character data cleared!');

        }

    }

}



// Clear ALL stored data (localStorage, cookies, etc.) - NUCLEAR OPTION

async function clearAllStoredData() {

    // Check if custom dialogs are available

    const hasCustomDialogs = typeof showCustomConfirm === 'function' &&

        typeof showCustomPrompt === 'function' &&

        typeof showCustomAlert === 'function';



    // First warning

    let firstConfirm;

    if (hasCustomDialogs) {

        firstConfirm = await showCustomConfirm(

            'This will permanently delete:\n\n' +

            '• ALL characters\n' +

            '• ALL keeper player sheets\n' +

            '• ALL settings and preferences\n' +

            '• Chat history\n' +

            '• Activity logs\n' +

            '• Everything stored in browser memory\n\n' +

            'This action CANNOT be undone!\n\n' +

            'Files you saved to disk will NOT be affected.',

            {

                title: 'Clear ALL Stored Data?',

                type: 'danger',

                icon: '⚠️',

                confirmText: 'Continue',

                cancelText: 'Cancel',

                confirmDanger: true

            }

        );

    } else {

        firstConfirm = confirm(

            '⚠️ WARNING: Clear ALL Stored Data?\n\n' +

            'This will permanently delete:\n' +

            '• ALL characters\n' +

            '• ALL keeper player sheets\n' +

            '• ALL settings and preferences\n' +

            '• Chat history\n' +

            '• Activity logs\n' +

            '• Everything stored in browser memory\n\n' +

            'This action CANNOT be undone!\n\n' +

            'Files you saved to disk will NOT be affected.\n\n' +

            'Do you want to continue?'

        );

    }



    if (!firstConfirm) {

        return; // User aborted

    }



    // Second confirmation - make them type to confirm

    let secondConfirm;

    if (hasCustomDialogs) {

        secondConfirm = await showCustomPrompt(

            'Type "DELETE ALL" (capital letters) to confirm.\n\n' +

            'This will erase ALL data from browser storage.',

            {

                title: 'Final Warning',

                type: 'danger',

                icon: '⚠️',

                placeholder: 'Type DELETE ALL',

                confirmText: 'Delete Everything',

                cancelText: 'Cancel'

            }

        );

    } else {

        secondConfirm = prompt(

            '⚠️ FINAL WARNING ⚠️\n\n' +

            'Type "DELETE ALL" (capital letters) to confirm:\n\n' +

            'This will erase ALL data from browser storage.\n' +

            'Type "DELETE ALL" or click Cancel to abort.'

        );

    }



    if (secondConfirm !== 'DELETE ALL') {

        if (hasCustomDialogs) {

            await showCustomAlert('Operation cancelled. No data was deleted.', {

                title: 'Cancelled',

                type: 'info',

                icon: 'ℹ️'

            });

        } else {

            alert('Operation cancelled. No data was deleted.');

        }

        return; // User aborted or typed wrong text

    }



    try {

        // Clear ALL localStorage

        appStorage.clear();



        // Clear ALL sessionStorage

        sessionStorage.clear();



        // Try to clear cookies (best effort)

        document.cookie.split(";").forEach(function (c) {

            document.cookie = c.replace(/^ +/, "").replace(/=.*/, "=;expires=" + new Date().toUTCString() + ";path=/");

        });



        // Clear IndexedDB if present (used by some PWAs)

        if (window.indexedDB) {

            indexedDB.databases().then(databases => {

                databases.forEach(db => {

                    indexedDB.deleteDatabase(db.name);

                });

            }).catch(() => {

                // IndexedDB.databases() not supported in all browsers

            });

        }



        // Show success message

        if (hasCustomDialogs) {

            await showCustomAlert(

                'All stored data has been deleted from browser memory.\n\n' +

                'The page will now reload with a fresh start.\n\n' +

                'Your saved files on disk are safe.',

                {

                    title: 'All Data Cleared',

                    type: 'success',

                    icon: '✅'

                }

            );

        } else {

            alert(

                '✅ ALL DATA CLEARED\n\n' +

                'All stored data has been deleted from browser memory.\n\n' +

                'The page will now reload with a fresh start.\n\n' +

                'Your saved files on disk are safe.'

            );

        }



        // Reload page to fresh state

        if (window.__vellumReloadControl && typeof window.__vellumReloadControl.requestReload === 'function') {
            window.__vellumReloadControl.requestReload('clear-all-data', { userInitiated: true, force: true, minIntervalMs: 1000 });
        } else {
            window.location.reload();
        }



    } catch (error) {

        if (hasCustomDialogs) {

            await showCustomAlert('Error clearing data: ' + error.message + '\n\nSome data may not have been deleted.', {

                title: 'Error',

                type: 'danger',

                icon: '❌'

            });

        } else {

            alert('Error clearing data: ' + error.message + '\n\nSome data may not have been deleted.');

        }

    }

}



// Toggle between front and back pages

function togglePage() {

    const frontPage = document.getElementById('frontPage');

    const backPage = document.getElementById('backPage');



    if (frontPage.classList.contains('active')) {

        frontPage.classList.remove('active');

        backPage.classList.add('active');

    } else {

        backPage.classList.remove('active');

        frontPage.classList.add('active');

    }



    // Rescale fields after toggle to fix overlay positioning

    setTimeout(() => {

        scaleSheetFields();

    }, 50);

}



// Show print warning modal and return promise

function showPrintWarningModal() {

    return new Promise((resolve) => {

        const modal = document.getElementById('printWarningModal');

        const confirmBtn = document.getElementById('confirmPrintBtn');

        const cancelBtn = document.getElementById('cancelPrintBtn');

        const closeBtn = document.getElementById('closePrintWarningModal');



        // If modal elements are missing, proceed with print (fallback behavior)

        if (!modal || !confirmBtn || !cancelBtn) {

            resolve(true);

            return;

        }



        function cleanup(result) {

            modal.style.display = 'none';

            confirmBtn.removeEventListener('click', onConfirm);

            cancelBtn.removeEventListener('click', onCancel);

            if (closeBtn) closeBtn.removeEventListener('click', onCancel);

            resolve(result);

        }



        function onConfirm() { cleanup(true); }

        function onCancel() { cleanup(false); }



        confirmBtn.addEventListener('click', onConfirm);

        cancelBtn.addEventListener('click', onCancel);

        if (closeBtn) closeBtn.addEventListener('click', onCancel);



        modal.style.display = 'flex';

    });

}



// Print functionality

async function printSheet() {

    // Show print feature warning modal

    const proceedWithPrint = await showPrintWarningModal();

    if (!proceedWithPrint) {

        return;

    }



    // Check if Firefox and warn user

    const isFirefox = navigator.userAgent.toLowerCase().indexOf('firefox') > -1;

    if (isFirefox) {

        const proceed = confirm(

            'WARNING: Print functionality does not work correctly in Firefox due to browser limitations.\n\n' +

            'For best results, please use Chrome, Edge, or another Chromium-based browser.\n\n' +

            'Do you want to continue anyway?'

        );

        if (!proceed) {

            return;

        }

    }



    // Determine which type of sheet is active

    const isMonster = isMonsterSheetActive();



    // Monster sheet printing is not supported

    if (isMonster) {

        alert('Monster sheet printing is currently not supported.\n\nPlease use character sheets for printing functionality.');

        return;

    }



    // Check if 1990s system - use canvas capture approach

    const is1990s = document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s');



    if (is1990s) {

        // Use html2canvas to capture sheets as images (captures exactly what's on screen)

        await print1990sAsImages();

        return;

    }



    // Non-1990s: Character sheets use normal print approach

    document.body.classList.add('print-character-sheet');



    // Before printing, remove the dynamic scaling transforms

    const allSheets = document.querySelectorAll('.sheet-page');

    const originalTransforms = [];



    allSheets.forEach((sheet, index) => {

        const fieldsContainer = sheet.querySelector('.sheet-fields');

        if (fieldsContainer) {

            // Save original transform

            originalTransforms[index] = fieldsContainer.style.transform;

            // Remove inline transform to let CSS @media print take over

            fieldsContainer.style.transform = '';

        }

    });



    // Trigger print

    window.print();



    // After print dialog closes, restore styles

    setTimeout(() => {

        allSheets.forEach((sheet, index) => {

            const fieldsContainer = sheet.querySelector('.sheet-fields');

            if (fieldsContainer && originalTransforms[index]) {

                fieldsContainer.style.transform = originalTransforms[index];

            }

        });



        // Remove print body classes

        document.body.classList.remove('print-character-sheet');

    }, 100);

}



// Print 1990s sheets by cloning DOM into a print window

async function print1990sAsImages() {

    const frontPage = document.getElementById('frontPage');

    const backPage = document.getElementById('backPage');



    if (!frontPage) {

        alert('Front page not found. Make sure the 1990s sheet is loaded.');

        return;

    }



    // Get background image URLs

    const frontImg = frontPage.querySelector('.sheet-background img');

    const backImg = backPage ? backPage.querySelector('.sheet-background img') : null;

    const frontBgUrl = frontImg ? frontImg.src : '';

    const backBgUrl = backImg ? backImg.src : '';



    // Collect all field values from front page

    const frontFieldData = [];

    frontPage.querySelectorAll('input, textarea').forEach(el => {

        const rect = el.getBoundingClientRect();

        const pageRect = frontPage.getBoundingClientRect();

        frontFieldData.push({

            type: el.type,

            value: el.type === 'checkbox' ? el.checked : el.value,

            left: rect.left - pageRect.left,

            top: rect.top - pageRect.top,

            width: rect.width,

            height: rect.height,

            fontSize: getComputedStyle(el).fontSize,

            fontFamily: getComputedStyle(el).fontFamily,

            textAlign: getComputedStyle(el).textAlign,

            color: getComputedStyle(el).color

        });

    });



    // Collect all field values from back page

    const backFieldData = [];

    if (backPage) {

        backPage.querySelectorAll('input, textarea').forEach(el => {

            const rect = el.getBoundingClientRect();

            const pageRect = backPage.getBoundingClientRect();

            backFieldData.push({

                type: el.type,

                value: el.type === 'checkbox' ? el.checked : el.value,

                left: rect.left - pageRect.left,

                top: rect.top - pageRect.top,

                width: rect.width,

                height: rect.height,

                fontSize: getComputedStyle(el).fontSize,

                fontFamily: getComputedStyle(el).fontFamily,

                textAlign: getComputedStyle(el).textAlign,

                color: getComputedStyle(el).color

            });

        });

    }



    // Get page dimensions

    const frontRect = frontPage.getBoundingClientRect();

    const backRect = backPage ? backPage.getBoundingClientRect() : null;



    // Create print window

    const printWindow = window.open('', '_blank', 'width=900,height=1200');

    if (!printWindow) {

        alert('Pop-up blocked! Please allow pop-ups for this site to print.');

        return;

    }



    // Generate field HTML for a page

    function generateFieldsHtml(fieldData) {

        return fieldData.map(f => {

            if (f.type === 'checkbox') {

                return f.value ? `<div style="position:absolute;left:${f.left}px;top:${f.top}px;width:${f.width}px;height:${f.height}px;display:flex;align-items:center;justify-content:center;color:green;font-weight:bold;">✓</div>` : '';

            }

            return `<div style="position:absolute;left:${f.left}px;top:${f.top}px;width:${f.width}px;height:${f.height}px;font-size:${f.fontSize};font-family:${f.fontFamily};text-align:${f.textAlign};color:${f.color};overflow:hidden;white-space:pre-wrap;line-height:1.2;">${f.value.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>`;

        }).join('');

    }



    const frontFieldsHtml = generateFieldsHtml(frontFieldData);

    const backFieldsHtml = generateFieldsHtml(backFieldData);



    printWindow.document.write(`

        <!DOCTYPE html>

        <html>

        <head>

            <title>Print Character Sheet - 1990s</title>

            <style>

                * { margin: 0; padding: 0; box-sizing: border-box; }

                body { background: #555; padding: 20px; }

                .sheet-page {

                    position: relative;

                    margin: 0 auto 30px auto;

                    background: white;

                    box-shadow: 0 4px 20px rgba(0,0,0,0.5);

                }

                .sheet-bg {

                    display: block;

                    width: 100%;

                    height: auto;

                }

                .fields-overlay {

                    position: absolute;

                    top: 0;

                    left: 0;

                    width: 100%;

                    height: 100%;

                    pointer-events: none;

                }

                .print-instructions {

                    text-align: center;

                    color: white;

                    margin-bottom: 20px;

                    padding: 15px;

                    background: rgba(0,0,0,0.6);

                    border-radius: 8px;

                }

                @media print {

                    @page { size: letter; margin: 0.25in; }

                    body { background: white !important; padding: 0 !important; }

                    .print-instructions { display: none !important; }

                    .sheet-page {

                        page-break-after: always;

                        box-shadow: none !important;

                        margin: 0 !important;

                    }

                    .sheet-page:last-child { page-break-after: avoid; }

                    .sheet-bg, .fields-overlay {

                        -webkit-print-color-adjust: exact !important;

                        print-color-adjust: exact !important;

                    }

                }

            </style>

        </head>

        <body>

            <div class="print-instructions">

                Press <strong>Ctrl+P</strong> (or Cmd+P on Mac) to print.<br>

                Enable "Background graphics" in print settings for best results.

            </div>

            <div class="sheet-page" style="width:${frontRect.width}px;">

                <img src="${frontBgUrl}" class="sheet-bg" />

                <div class="fields-overlay">${frontFieldsHtml}</div>

            </div>

            ${backBgUrl ? `

            <div class="sheet-page" style="width:${backRect.width}px;">

                <img src="${backBgUrl}" class="sheet-bg" />

                <div class="fields-overlay">${backFieldsHtml}</div>

            </div>

            ` : ''}

        </body>

        </html>

    `);

    printWindow.document.close();

}



async function printMonsterSheetAsImage() {

    const monsterContainer = document.getElementById('sheetContainerMonster');

    if (!monsterContainer) {

        alert('Monster sheet not found');

        return;

    }



    const fields = monsterContainer.querySelectorAll('.field');

    const checkboxes = monsterContainer.querySelectorAll('input[type="checkbox"]');



    // Create canvas - landscape 1080×756

    const canvas = document.createElement('canvas');

    canvas.width = 1080;

    canvas.height = 756;

    const ctx = canvas.getContext('2d');



    // Get the existing background image from the page

    const existingBgImg = monsterContainer.querySelector('.sheet-background img');



    if (!existingBgImg) {

        alert('Background image not found on page');

        return;

    }



    // Draw the existing image directly to canvas

    try {

        ctx.drawImage(existingBgImg, 0, 0, 1080, 756);

    } catch (error) {

        alert('Failed to draw background: ' + error.message);

        return;

    }



    // Draw fields

    ctx.fillStyle = 'black';

    ctx.font = '12px Arial';

    ctx.textBaseline = 'top';



    let fieldCount = 0;

    fields.forEach(field => {

        if (field.value && field.value.trim()) {

            const left = parseInt(field.style.left) || 0;

            const top = parseInt(field.style.top) || 0;



            // Scale coordinates: 3000px coords → 1080px canvas = 0.36 scale

            // 2200px coords → 756px canvas = 0.344 scale

            const x = left * 0.36;

            const y = top * 0.344;



            // Split multiline text

            const lines = field.value.split('\n');

            lines.forEach((line, index) => {

                ctx.fillText(line, x, y + (index * 14));

            });



            fieldCount++;

        }

    });



    // Draw checkboxes

    ctx.fillStyle = 'green';

    ctx.font = 'bold 16px Arial';



    let checkboxCount = 0;

    checkboxes.forEach(checkbox => {

        if (checkbox.checked) {

            // Get computed position since checkboxes don't have inline styles

            const rect = checkbox.getBoundingClientRect();

            const containerRect = monsterContainer.getBoundingClientRect();



            // Calculate relative position within the container

            const left = rect.left - containerRect.left;

            const top = rect.top - containerRect.top;



            // Scale to canvas - need to account for any existing scaling

            // The overlay is at 3000×2200, so we need to scale up first then down

            const x = left * 0.36;

            const y = top * 0.344;



            ctx.fillText('✓', x, y);

            checkboxCount++;

        }

    });



    // Convert canvas to data URL

    let imageDataURL;

    try {

        imageDataURL = canvas.toDataURL('image/png');

    } catch (error) {

        alert('Failed to prepare print. Error: ' + error.message);

        return;

    }



    // Open new window with just the image

    const printWindow = window.open('', '_blank', 'width=1200,height=900');

    printWindow.document.write(`

        <!DOCTYPE html>

        <html>

        <head>

            <title>Print Monster Sheet</title>

            <style>

                @page {

                    size: 11in 8.5in landscape;

                    margin: 0.25in;

                }

                * {

                    margin: 0;

                    padding: 0;

                }

                body {

                    margin: 0;

                    padding: 0;

                    display: flex;

                    justify-content: center;

                    align-items: center;

                }

                img {

                    max-width: 100%;

                    height: auto;

                    display: block;

                    -webkit-print-color-adjust: exact;

                    print-color-adjust: exact;

                }

            </style>

        </head>

        <body>

            <img src="${imageDataURL}" alt="Monster Sheet" />

            <script>

                window.onload = () => {

                    setTimeout(() => {

                        window.print();

                    }, 500);

                };

            </script>

        </body>

        </html>

    `);

    printWindow.document.close();

}



// Zoom functionality - zooms entire page like browser zoom

let currentZoom = 1.0;

const ZOOM_STEP = 0.1;

const MIN_ZOOM = 0.5;

const MAX_ZOOM = 3.0;



function updateZoom(newZoom) {

    currentZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, newZoom));

    window.currentZoom = currentZoom;



    // Apply zoom to entire body (like browser zoom)

    document.body.style.zoom = currentZoom;

    window.dispatchEvent(new CustomEvent('vellumZoomChanged', {

        detail: { zoom: currentZoom }

    }));



    // Update zoom display button

    const zoomResetBtn = document.getElementById('zoomReset');

    if (zoomResetBtn) {

        zoomResetBtn.textContent = Math.round(currentZoom * 100) + '%';

    }



    // Refresh field positions after zoom change

    setTimeout(() => {

        scaleSheetFields();

    }, 50);

}



function zoomIn() {

    updateZoom(currentZoom + ZOOM_STEP);

}



function zoomOut() {

    updateZoom(currentZoom - ZOOM_STEP);

}



function zoomReset() {

    updateZoom(1.0);

}



// Portrait upload functionality

function handlePortraitUpload(event) {

    const file = event.target.files[0];

    if (!file) return;



    if (!file.type.startsWith('image/')) {

        alert('Please select an image file');

        return;

    }



    // Check file size (100KB = 100 * 1024 bytes)

    const maxSize = 100 * 1024; // 100 KB

    if (file.size > maxSize) {

        const fileSizeKB = Math.round(file.size / 1024);

        alert(`Image is too large (${fileSizeKB} KB).\n\nPlease select an image smaller than 100 KB.`);

        // Reset file input

        event.target.value = '';

        return;

    }



    const reader = new FileReader();

    reader.onload = (e) => {

        const imageData = e.target.result;

        appStorage.setItem(PORTRAIT_KEY, imageData);

        loadPortraitFromData(imageData);

        autoSave();

    };

    reader.readAsDataURL(file);



    // Reset file input

    event.target.value = '';

}



function loadPortraitFromData(imageData) {

    const img = document.getElementById('portraitImage');

    const container = document.querySelector('.portrait-container');



    img.src = imageData;

    img.classList.add('loaded');

    container.classList.add('has-image');

}



function clearPortrait() {

    const img = document.getElementById('portraitImage');

    const container = document.querySelector('.portrait-container');



    // Elements may not exist yet if sheet is dynamically generated

    if (img) {

        img.src = '';

        img.classList.remove('loaded');

    }

    if (container) {

        container.classList.remove('has-image');

    }

    appStorage.removeItem(PORTRAIT_KEY);

}



// Expose portrait functions for use by system-selection.js (dynamic sheet loading)

window.handlePortraitUpload = handlePortraitUpload;

window.clearPortrait = clearPortrait;




// Calculate Damage Bonus based on STR + SIZ





// Auto-calculate derived statistics





// Click interceptor for unavailable point checkboxes - runs in capture phase BEFORE state changes

// This must be added before the change event handler to prevent the checkbox from being toggled

document.addEventListener('click', function (event) {

    const target = event.target;



    // Check if this is a point checkbox

    if (!(target.classList.contains('point-checkbox') ||

        target.classList.contains('point-checkbox-4e') ||

        (target.id && (target.id.startsWith('mp_') ||

            target.id.startsWith('hp_') ||

            target.id.startsWith('san_') ||

            target.id.startsWith('sanity_') ||

            target.id.startsWith('luck_') ||

            target.id.startsWith('monster_mp_') ||

            target.id.startsWith('monster_hp_'))))) {

        return;

    }



    // Check if this checkbox is unavailable (exceeds stat limit)

    if (target.classList.contains('unavailable-by-stat')) {

        event.preventDefault();

        event.stopPropagation();

        event.stopImmediatePropagation();



        // Get the unavailability reason and show dialog

        const reason = target.dataset.unavailableReason || 'This value exceeds your current stat limit.';

        showUnavailablePointDialog(reason, target.id);

    }

}, true); // Capture phase - runs before the checkbox state changes



// Handle point checkbox - single circle at selected value (MP, HP, SAN)
function forcePointGridRepaint(checkboxes) {
    if (!checkboxes || checkboxes.length === 0) {
        return;
    }

    // Force repaint by removing and re-adding each checkbox to the DOM
    // This is more aggressive than transform tricks and works in MDVC browser
    checkboxes.forEach(cb => {
        if (!cb || !cb.parentNode) return;
        const parent = cb.parentNode;
        const next = cb.nextSibling;
        parent.removeChild(cb);
        parent.insertBefore(cb, next);
    });
}

function forcePointHoverRefresh(checkboxes) {
    if (!checkboxes || checkboxes.length === 0) {
        return;
    }

    const unique = [];
    const seen = new Set();
    checkboxes.forEach(cb => {
        if (!cb || seen.has(cb)) return;
        seen.add(cb);
        unique.push(cb);
    });

    unique.forEach((cb, index) => {
        const delay = index * 30;
        setTimeout(() => {
            cb.classList.add('force-hover');
            void cb.offsetHeight;
            setTimeout(() => {
                cb.classList.remove('force-hover');
            }, 325);
        }, delay);
    });
}

function getPointCheckboxRange(prefix, min, max) {
    const list = [];
    for (let i = min; i <= max; i++) {
        const cb = document.getElementById(getPointCheckboxId(prefix, i));
        if (cb) list.push(cb);
    }
    return list;
}

function forcePointHoverSweep(prefix, min, max) {
    const checkboxes = getPointCheckboxRange(prefix, min, max);
    if (checkboxes.length > 0) {
        forcePointHoverRefresh(checkboxes);
    }
}

function handlePointCheckbox(event) {

    const clickedCheckbox = event.target;

    const checkboxId = clickedCheckbox.id;



    // Skip if unavailable - the click interceptor handles this

    if (clickedCheckbox.classList.contains('unavailable-by-stat')) {

        return;

    }



    // Determine the type and get the number

    let prefix = '';

    let currentValue = 0;

    let maxValue = 0;

    let minValue = 0;

    let isMonster = false;



    // Get ruleset info for stat-based validation

    const rulesetCode = window.ruleset ? window.ruleset.getCode() : '';

    const is7e = rulesetCode.startsWith('coc-7e');

    const is4e = rulesetCode === 'coc-4e';

    const isNow = rulesetCode === 'cthulhu-now';



    if (checkboxId.startsWith('monster_mp_')) {

        prefix = 'monster_mp_';

        currentValue = parseInt(checkboxId.replace('monster_mp_', ''));

        maxValue = 35;

        isMonster = true;

    } else if (checkboxId.startsWith('monster_hp_')) {

        prefix = 'monster_hp_';

        currentValue = parseInt(checkboxId.replace('monster_hp_', ''));

        maxValue = 149;

        isMonster = true;

    } else if (checkboxId.startsWith('mp_')) {

        prefix = 'mp_';

        currentValue = parseInt(checkboxId.replace('mp_', ''));

        // Calculate max based on POW

        const pow = parseInt(document.getElementById('pow')?.value) || 0;

        if (is7e) {

            maxValue = Math.floor(pow / 5);

        } else {

            maxValue = pow > 0 ? pow : 26; // Use POW for 4e/Now, fallback to 26

        }

    } else if (checkboxId.startsWith('hp_')) {

        prefix = 'hp_';

        // Handle negative HP values (hp_minus2, hp_minus1) for 1990s system

        if (checkboxId.includes('minus')) {

            currentValue = -parseInt(checkboxId.replace('hp_minus', ''));

        } else {

            currentValue = parseInt(checkboxId.replace('hp_', ''));

        }

        // Calculate max based on CON + SIZ

        const con = parseInt(document.getElementById('con')?.value) || 0;

        const siz = parseInt(document.getElementById('siz')?.value) || 0;

        if (is7e) {

            maxValue = Math.floor((con + siz) / 10);

        } else {

            maxValue = (con > 0 || siz > 0) ? Math.round((con + siz) / 2) : 27; // Use stat-based for 4e/Now

        }

        // Set minValue for 1990s (-2) or other systems (0)

        const is1990s = rulesetCode === 'coc-1990s';

        if (is1990s) {

            minValue = -2;

        }

    } else if (checkboxId.startsWith('san_')) {

        prefix = 'san_';

        currentValue = parseInt(checkboxId.replace('san_', ''));

        // Calculate max based on 99 - Cthulhu Mythos

        const cm = parseInt(document.getElementById('skill_cthulhuMythos')?.value) || 0;

        maxValue = 99 - cm;

    } else if (checkboxId.startsWith('sanity_')) {

        // 4e-style sanity grid (used by 4e, Cthulhu Now, 1990s)

        prefix = 'sanity_';

        currentValue = parseInt(checkboxId.replace('sanity_', ''));

        // Calculate max based on 99 - Cthulhu Mythos

        const cm = parseInt(document.getElementById('skill_cthulhuMythos')?.value) || 0;

        maxValue = 99 - cm;

    } else if (checkboxId.startsWith('luck_')) {

        // 7e luck grid

        prefix = 'luck_';

        currentValue = parseInt(checkboxId.replace('luck_', ''));

        maxValue = 99;

    } else {

        return; // Not a point checkbox

    }



    // Validate: prevent selecting values above maximum

    if (!isMonster && currentValue > maxValue) {

        // Uncheck the illegally high checkbox and return

        clickedCheckbox.checked = false;

        return;

    }



    // Store previous value before making changes

    let oldValue = 0;

    if (prefix === 'hp_') {

        oldValue = previousHP !== null ? previousHP : getCurrentHP();

    } else if (prefix === 'mp_') {

        oldValue = previousMP !== null ? previousMP : getCurrentMP();

    } else if (prefix === 'san_' || prefix === 'sanity_') {

        oldValue = previousSAN !== null ? previousSAN : getCurrentSAN();

    }



    // Single-select with toggle-off for character sheets (MP, HP, SAN)

    // Monster sheets also use single-select (only one checked at a time)

    if (!isMonster) {

        // Absolute max values (all checkboxes that exist, regardless of stat limits)

        let absoluteMax = 26; // Default for mp_

        if (prefix === 'hp_') {

            // 1990s-style systems have HP boxes up to 37

            absoluteMax = document.body.classList.contains('json-sheet') ? 37 : 27;

        } else if (prefix === 'mp_') {

            // 1990s-style MP grids run 0-37

            absoluteMax = 37;

        }

        else if (prefix === 'san_' || prefix === 'sanity_' || prefix === 'luck_') absoluteMax = 99;



        // Helper to get checkbox ID (handles hp_minus2, hp_minus1 naming)

        const getCheckboxId = (prefix, value) => {

            if (prefix === 'hp_' && value < 0) {

                return 'hp_minus' + Math.abs(value);

            }

            return prefix + value;

        };



        // Single-select: only one circle at the selected value
        // Collect checkboxes that need repaint
        const checkboxesToRepaint = [];

        if (clickedCheckbox.checked) {

            // Clicking a new value - uncheck ALL others, check only this one

            // Use absoluteMax to ensure ALL checkboxes are cleared (even ones above stat limit)

            for (let i = minValue; i <= absoluteMax; i++) {

                const cb = document.getElementById(getCheckboxId(prefix, i));

                if (cb) {
                    const wasChecked = cb.checked;
                    cb.checked = (i === currentValue);
                    if (cb.checked) {
                        cb.setAttribute('checked', '');
                    } else {
                        cb.removeAttribute('checked');
                    }
                    // Track checkboxes whose state changed
                    if (wasChecked !== cb.checked) {
                        checkboxesToRepaint.push(cb);
                    }
                }

            }

        } else {

            // Unchecking the currently checked box - toggle off to 0 (clear all)

            for (let i = minValue; i <= absoluteMax; i++) {

                const cb = document.getElementById(getCheckboxId(prefix, i));

                if (cb) {
                    if (cb.checked) {
                        cb.checked = false;
                        cb.removeAttribute('checked');
                        checkboxesToRepaint.push(cb);
                    }
                }

            }

        }

        // Force repaint on each changed checkbox (fixes MDVC browser rendering)
        // Remove and re-add element to DOM to force complete redraw
        checkboxesToRepaint.forEach(cb => {
            const parent = cb.parentNode;
            const next = cb.nextSibling;
            parent.removeChild(cb);
            parent.insertBefore(cb, next);
        });
        // Also force a grid-level reflow to catch stubborn browser rendering
        forcePointGridRepaint(checkboxesToRepaint);
        // Trigger a hover-style refresh from old value to new value
        const hoverSequence = [];
        const hasOldValue = (prefix === 'hp_' || prefix === 'mp_' || prefix === 'san_' || prefix === 'sanity_');
        if (hasOldValue) {
            const oldCheckbox = document.getElementById(getCheckboxId(prefix, oldValue));
            if (oldCheckbox) hoverSequence.push(oldCheckbox);
            if (clickedCheckbox && clickedCheckbox.checked && clickedCheckbox !== oldCheckbox) {
                hoverSequence.push(clickedCheckbox);
            }
        }
        // MP: always do a small hover refresh so old value clears visibly
        if (prefix === 'mp_') {
            forcePointHoverRefresh(hoverSequence.length > 0 ? hoverSequence : checkboxesToRepaint);
        } else if (isMDVCBrowser()) {
            // Only do hover refresh for MDVC browser (has rendering issues)
            forcePointHoverRefresh(hoverSequence.length > 0 ? hoverSequence : checkboxesToRepaint);
        }

    } else {

        // Monster sheets: Single-select behavior (like radio buttons)

        // Only ONE checkbox can be checked at a time
        const monsterCheckboxesToRepaint = [];

        if (clickedCheckbox.checked) {

            // Uncheck ALL other checkboxes, keep only clicked one checked

            for (let i = 1; i <= maxValue; i++) {

                const checkbox = document.getElementById(prefix + i);

                if (checkbox && checkbox !== clickedCheckbox) {

                    if (checkbox.checked) {
                        checkbox.checked = false;
                        checkbox.removeAttribute('checked');
                        monsterCheckboxesToRepaint.push(checkbox);
                    }

                }

            }

        }

        // If unchecking, just let it uncheck (no other action needed)

        // Force repaint for monster checkboxes too
        monsterCheckboxesToRepaint.forEach(cb => {
            const parent = cb.parentNode;
            const next = cb.nextSibling;
            parent.removeChild(cb);
            parent.insertBefore(cb, next);
        });
        // Also force a grid-level reflow to catch stubborn browser rendering
        forcePointGridRepaint(monsterCheckboxesToRepaint);
        // Only do hover refresh for MDVC browser (has rendering issues)
        if (isMDVCBrowser()) {
            forcePointHoverRefresh(monsterCheckboxesToRepaint);
        }

    }



    // If this is a SAN/Sanity checkbox, update the SAN field

    // In 7e mode, checkboxes are independent - don't sync to SAN field

    if ((prefix === 'san_' || prefix === 'sanity_') && !isSystem7e()) {

        updateSanFromCheckboxes();

    }



    // Check for shock or sanity loss AFTER updating checkboxes

    if (prefix === 'hp_') {

        const newHP = getCurrentHP();

        // 7e has its own HP damage system

        if (isSystem7e()) {

            handle7eHpDamage(oldValue, newHP);

        } else {

            checkForShock(oldValue, newHP);

            handleHpAlerts(oldValue, newHP);

        }

        previousHP = newHP;

        hpChangeTimestamp = Date.now();

    } else if (prefix === 'mp_') {

        const newMP = getCurrentMP();

        handleMpAlerts(oldValue, newMP);

        previousMP = newMP;

        // MDVC browser has rendering issues - trigger full hover sweep animation
        // This refreshes the MP grid visually (same as on reload)
        if (isMDVCBrowser()) {
            forcePointHoverSweep('mp_', 0, 37);
        }

    } else if (prefix === 'san_' || prefix === 'sanity_') {

        const newSAN = getCurrentSAN();

        checkForSanityLoss(oldValue, newSAN);

        previousSAN = newSAN;

        sanChangeTimestamp = Date.now();

    }



    // Trigger auto-save after cascading

    autoSave();

}



// Expose handlePointCheckbox for other modules (system-selection.js)

window.handlePointCheckbox = handlePointCheckbox;



// Event delegation for point checkboxes - handles all checkboxes regardless of when they're created

// This solves timing issues when loading from server

document.addEventListener('change', function (event) {

    const target = event.target;

    if (target.classList.contains('point-checkbox') ||

        target.classList.contains('point-checkbox-4e') ||

        target.id.startsWith('mp_') ||

        target.id.startsWith('hp_') ||

        target.id.startsWith('san_') ||

        target.id.startsWith('sanity_') ||

        target.id.startsWith('luck_') ||

        target.id.startsWith('monster_mp_') ||

        target.id.startsWith('monster_hp_')) {

        handlePointCheckbox(event);

    }

});



// Event delegation for weapon name fields - handles delete and auto-fill

document.addEventListener('change', async function (event) {

    const target = event.target;

    const weaponMatch = target.id && target.id.match(/^weapon(\d+)_name$/);

    if (!weaponMatch) {

        return;

    }



    const weaponNumber = parseInt(weaponMatch[1]);

    if (!((weaponNumber >= 1 && weaponNumber <= 9) || (weaponNumber >= 11 && weaponNumber <= 19))) {

        return;

    }



    const weaponName = target.value.trim().toLowerCase();



    // Check for delete selection

    if (weaponName === 'delete' || weaponName.endsWith(' delete') || weaponName.includes('delete')) {

        // Get previous weapon name for the confirmation message

        const prevName = target.dataset.prevWeaponName || '';

        const displayName = prevName.replace(/\s*delete\s*$/i, '').trim();

        const confirmMessage = displayName

            ? `Delete weapon "${displayName}"?`

            : 'Delete this weapon row?';



        // Ask for confirmation using custom dialog

        const confirmed = typeof showCustomConfirm === 'function'

            ? await showCustomConfirm(confirmMessage, {

                title: 'Delete Weapon',

                type: 'warning',

                icon: '🗑️',

                confirmText: 'Delete',

                cancelText: 'Cancel',

                confirmDanger: true

            })

            : confirm(confirmMessage);



        if (!confirmed) {

            // User cancelled - restore previous name

            target.value = displayName;

            return;

        }



        // Determine the weapon group range

        let maxWeapon;

        if (weaponNumber >= 11) {

            maxWeapon = 19;

        } else if (document.body.classList.contains('system-coc-1990s')) {

            maxWeapon = 9;

        } else if (document.body.classList.contains('system-coc-7e-1920')) {

            maxWeapon = 5;  // coc-7e-1920 only has weapons 1-5

        } else if (document.body.classList.contains('system-cthulhu-now')) {

            maxWeapon = 7;

        } else {

            maxWeapon = 6;  // coc-7e-modern uses 6 weapons

        }



        // Shift all weapons below this one up

        for (let i = weaponNumber; i < maxWeapon; i++) {

            const nextNum = i + 1;

            const fields = ['name', 'shots', 'attack', 'half', 'fifth', 'damage', 'hp', 'impale', 'range', 'ammo', 'malf', 'parry', 'attacks'];

            fields.forEach(field => {

                let currentField = document.getElementById(`weapon${i}_${field}`);

                if (!currentField) {

                    currentField = document.getElementById(`modern_weapon${i}_${field}`);

                }



                let nextField = document.getElementById(`weapon${nextNum}_${field}`);

                if (!nextField) {

                    nextField = document.getElementById(`modern_weapon${nextNum}_${field}`);

                }



                if (currentField && nextField) {

                    currentField.value = nextField.value;

                }

            });



            // Copy dataset.weaponSkill for weapon-skill linking (7e systems)

            let currentAttackField = document.getElementById(`weapon${i}_attack`);

            if (!currentAttackField) {

                currentAttackField = document.getElementById(`modern_weapon${i}_attack`);

            }



            let nextAttackField = document.getElementById(`weapon${nextNum}_attack`);

            if (!nextAttackField) {

                nextAttackField = document.getElementById(`modern_weapon${nextNum}_attack`);

            }



            if (currentAttackField && nextAttackField) {

                if (nextAttackField.dataset.weaponSkill) {

                    currentAttackField.dataset.weaponSkill = nextAttackField.dataset.weaponSkill;

                } else {

                    delete currentAttackField.dataset.weaponSkill;

                }

            }



            // Also copy checkbox state

            let currentCheck = document.getElementById(`check_weapon${i}`);

            if (!currentCheck) {

                currentCheck = document.getElementById(`modern_check_weapon${i}`);

            }



            let nextCheck = document.getElementById(`check_weapon${nextNum}`);

            if (!nextCheck) {

                nextCheck = document.getElementById(`modern_check_weapon${nextNum}`);

            }



            if (currentCheck && nextCheck) {

                currentCheck.checked = nextCheck.checked;

            }

        }



        // Clear the last weapon row

        const lastFields = ['name', 'shots', 'attack', 'half', 'fifth', 'damage', 'hp', 'impale', 'range', 'ammo', 'malf', 'parry', 'attacks'];

        lastFields.forEach(field => {

            let el = document.getElementById(`weapon${maxWeapon}_${field}`);

            if (!el) {

                el = document.getElementById(`modern_weapon${maxWeapon}_${field}`);

            }

            if (el) el.value = '';

        });



        // Clear dataset.weaponSkill from last weapon attack field

        let lastAttackField = document.getElementById(`weapon${maxWeapon}_attack`);

        if (!lastAttackField) {

            lastAttackField = document.getElementById(`modern_weapon${maxWeapon}_attack`);

        }

        if (lastAttackField) {

            delete lastAttackField.dataset.weaponSkill;

        }



        let lastCheck = document.getElementById(`check_weapon${maxWeapon}`);

        if (!lastCheck) {

            lastCheck = document.getElementById(`modern_check_weapon${maxWeapon}`);

        }

        if (lastCheck) lastCheck.checked = false;



        // Save

        if (typeof autoSave === 'function') autoSave();

        return;

    }



    // Normal weapon selection - call handleWeaponSelection

    if (typeof handleWeaponSelection === 'function') {

        target.dataset.suppressBlur = 'true';

        handleWeaponSelection(weaponNumber);

        setTimeout(() => { target.dataset.suppressBlur = 'false'; }, 150);

    }

});



// Update SAN field based on highest checked SAN checkbox

function updateSanFromCheckboxes() {

    let highestChecked = 0;



    // Find the highest checked SAN checkbox

    // Check both san_ (7e) and sanity_ (4e/1990s/Now) prefixes

    for (let i = 99; i >= 0; i--) {

        const checkbox = document.getElementById('san_' + i) || document.getElementById('sanity_' + i);

        if (checkbox && checkbox.checked) {

            highestChecked = i;

            break;

        }

    }



    // Update the SAN field

    const sanField = document.getElementById('san');

    if (sanField) {

        sanField.value = highestChecked;

        // Also update sanCurrent (20% of SAN)

        updateSanCurrent();

    }

}



// Update SAN checkboxes based on SAN field value

// Single-select: only one circle at the current SAN value

function syncSanEditToGrid(valueOverride) {
    const is4eLike = document.body.classList.contains('system-coc-4e') ||
        document.body.classList.contains('system-coc-1990s') ||
        document.body.classList.contains('system-coc-5e-1890s') ||
        document.body.classList.contains('system-cthulhu-now');
    const rulesetCode = (window.ruleset && typeof window.ruleset.getCode === 'function') ? window.ruleset.getCode() : '';
    const selectedSystem = rulesetCode || appStorage.getItem('coc_selected_system') || '';
    const is7eSelected = selectedSystem.startsWith('coc-7e') || isSystem7e();
    if (is7eSelected && !is4eLike) return;

    const rawValue = valueOverride;
    if (rawValue === '' || rawValue === null || rawValue === undefined) return;
    const sanValue = parseInt(rawValue);
    if (isNaN(sanValue)) return;
    const clampedSan = Math.max(0, Math.min(99, sanValue));

    const sanityCheckboxes = getPointCheckboxRange('sanity_', 0, 99);
    const sanCheckboxes = getPointCheckboxRange('san_', 0, 99);
    const hasSanityPrefix = sanityCheckboxes.length > 0;
    const hasSanPrefix = sanCheckboxes.length > 0;
    const prefix = hasSanityPrefix ? 'sanity_' : (hasSanPrefix ? 'san_' : null);
    if (!prefix) return;

    setSingleSelectCheckbox(prefix, clampedSan, 0, 99);
    const allSanCheckboxes = hasSanityPrefix ? sanityCheckboxes : sanCheckboxes;
    forcePointGridRepaint(allSanCheckboxes);
    // Only do hover refresh for MDVC browser (has rendering issues)
    if (isMDVCBrowser()) {
        forcePointHoverRefresh(allSanCheckboxes);
    }
}

function updateSanCheckboxes(valueOverride) {

    // In 7e mode, SAN field is fully disconnected from checkboxes
    const rulesetCode = (window.ruleset && typeof window.ruleset.getCode === 'function') ? window.ruleset.getCode() : '';
    const selectedSystem = rulesetCode || appStorage.getItem('coc_selected_system') || '';
    const is4eLike = document.body.classList.contains('system-coc-4e') ||
        document.body.classList.contains('system-coc-1990s') ||
        document.body.classList.contains('system-coc-5e-1890s') ||
        document.body.classList.contains('system-cthulhu-now');
    const is7eSelected = selectedSystem.startsWith('coc-7e') || isSystem7e();
    if (is7eSelected && !is4eLike) return;



    const sanField = document.getElementById('san');

    if (!sanField && valueOverride === undefined) return;
    const rawValue = valueOverride !== undefined ? valueOverride : sanField.value;
    if (rawValue === '' || rawValue === null || rawValue === undefined) return;

    const sanValue = parseInt(rawValue);
    if (isNaN(sanValue)) return;

    const clampedSan = Math.max(0, Math.min(99, sanValue));
    const hasSanityPrefix = !!document.querySelector('[id^="sanity_"]');
    const hasSanPrefix = !!document.querySelector('[id^="san_"]');
    const prefix = hasSanityPrefix ? 'sanity_' : (hasSanPrefix ? 'san_' : null);

    if (!prefix) {
        updateSanCheckboxes._retryCount = (updateSanCheckboxes._retryCount || 0) + 1;
        if (updateSanCheckboxes._retryCount <= 5) {
            setTimeout(() => updateSanCheckboxes(clampedSan), 50);
        }
        return;
    }
    updateSanCheckboxes._retryCount = 0;

    setSingleSelectCheckbox(prefix, clampedSan, 0, 99);



    // Update sanCurrent

    updateSanCurrent();

    // MDVC browser has rendering issues - trigger full hover sweep animation
    // This refreshes the entire sanity grid visually (same as on reload)
    if (isMDVCBrowser()) {
        forcePointHoverSweep(prefix, 0, 99);
    }

}



function getPointCheckboxId(prefix, value) {
    if (prefix === 'hp_' && value < 0) {
        return 'hp_minus' + Math.abs(value);
    }
    return prefix + value;
}

function hasCheckedInRange(prefix, min, max) {
    for (let i = min; i <= max; i++) {
        const cb = document.getElementById(getPointCheckboxId(prefix, i));
        if (cb && cb.checked) return true;
    }
    return false;
}

function hasAnyInRange(prefix, min, max) {
    for (let i = min; i <= max; i++) {
        const cb = document.getElementById(getPointCheckboxId(prefix, i));
        if (cb) return true;
    }
    return false;
}

function setSingleSelectCheckbox(prefix, value, min, max) {
    const checkboxesToRepaint = [];
    for (let i = min; i <= max; i++) {
        const cb = document.getElementById(getPointCheckboxId(prefix, i));
        if (!cb) continue;
        const wasChecked = cb.checked;
        cb.checked = (i === value);
        if (cb.checked) {
            cb.setAttribute('checked', '');
        } else {
            cb.removeAttribute('checked');
        }
        if (wasChecked !== cb.checked) {
            checkboxesToRepaint.push(cb);
        }
    }
    if (checkboxesToRepaint.length > 0) {
        forcePointGridRepaint(checkboxesToRepaint);
        // Only do hover refresh animation for MDVC browser (has rendering issues)
        if (isMDVCBrowser()) {
            forcePointHoverRefresh(checkboxesToRepaint);
        }
    }
    return checkboxesToRepaint.length > 0;
}

function ensurePointGridsSetFromStats() {
    const pow = parseInt(document.getElementById('pow')?.value) || 0;
    const con = parseInt(document.getElementById('con')?.value) || 0;
    const siz = parseInt(document.getElementById('siz')?.value) || 0;
    const sanVal = parseInt(document.getElementById('san')?.value) || 0;
    const luckVal = parseInt(document.getElementById('luck')?.value) || 0;

    let didUpdate = false;

    // MP defaults
    const is7e1920s = (document.body.classList.contains('system-coc-7e') || document.body.classList.contains('system-coc-7e-1920')) &&
        !document.body.classList.contains('system-coc-7e-modern');
    const is7eModern = document.body.classList.contains('system-coc-7e-modern');
    const maxMp = (is7e1920s || is7eModern) ? Math.floor(pow / 5) : pow;
    if (!hasCheckedInRange('mp_', 0, 37) && maxMp > 0 && hasAnyInRange('mp_', 0, 37)) {
        didUpdate = setSingleSelectCheckbox('mp_', maxMp, 0, 37) || didUpdate;
        previousMP = maxMp;
    }

    // HP defaults
    const is7e = document.body.classList.contains('system-coc-7e') ||
        document.body.classList.contains('system-coc-7e-1920') ||
        document.body.classList.contains('system-coc-7e-modern');
    const maxHP = is7e ? Math.floor((con + siz) / 10) : Math.round((con + siz) / 2);
    const is1990s = document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s');
    const hpMax = is1990s ? 37 : 27;
    const hpMin = is1990s ? -2 : 0;
    if (!hasCheckedInRange('hp_', hpMin, hpMax) && maxHP > 0 && hasAnyInRange('hp_', hpMin, hpMax)) {
        didUpdate = setSingleSelectCheckbox('hp_', maxHP, hpMin, hpMax) || didUpdate;
        previousHP = maxHP;
    }

    // SAN defaults (use SAN field if set, otherwise POW)
    const targetSan = sanVal > 0 ? sanVal : pow;
    const hasSanityPrefix = !!document.getElementById('sanity_0');
    const sanPrefix = hasSanityPrefix ? 'sanity_' : 'san_';
    const hasSanChecked = hasCheckedInRange('san_', 0, 99) || hasCheckedInRange('sanity_', 0, 99);
    if (!hasSanChecked && targetSan > 0 && hasAnyInRange(sanPrefix, 0, 99)) {
        didUpdate = setSingleSelectCheckbox(sanPrefix, targetSan, 0, 99) || didUpdate;
        previousSAN = targetSan;

        // Maintain san-top class for 7e when using sanity_ grid
        if (is7e && sanPrefix === 'sanity_') {
            for (let i = 0; i <= 99; i++) {
                const cb = document.getElementById('sanity_' + i);
                if (cb) {
                    if (i === targetSan) cb.classList.add('san-top');
                    else cb.classList.remove('san-top');
                }
            }
        }
    }

    // Luck defaults (use Luck field if set, otherwise POW)
    const targetLuck = luckVal > 0 ? luckVal : pow;
    if (!hasCheckedInRange('luck_', 0, 99) && targetLuck > 0 && hasAnyInRange('luck_', 0, 99)) {
        didUpdate = setSingleSelectCheckbox('luck_', targetLuck, 0, 99) || didUpdate;
    }

    if (didUpdate) {
        autoSave();
    }
}

// Expose updateSanCheckboxes on window for use by system-selection.js

window.updateSanCheckboxes = updateSanCheckboxes;
window.ensurePointGridsSetFromStats = ensurePointGridsSetFromStats;



// Update sanCurrent to 20% of SAN

function updateSanCurrent() {

    const sanField = document.getElementById('san');

    const sanCurrentField = document.getElementById('sanCurrent');



    if (sanField && sanCurrentField && sanField.value) {

        const sanValue = parseInt(sanField.value);

        if (!isNaN(sanValue)) {

            sanCurrentField.value = Math.round(sanValue * 0.2);

        }

    }

}



// Get current HP from checkboxes

function getCurrentHP() {

    let highestChecked = null;

    // Check positive values first (37 down to 0 for 1990s, 27 for others)

    const hpMax = document.body.classList.contains('json-sheet') ? 37 : 27;

    for (let i = hpMax; i >= 0; i--) {

        const checkbox = document.getElementById('hp_' + i);

        if (checkbox && checkbox.checked) {

            return i;

        }

    }

    // Check negative values for 1990s system (hp_minus1, hp_minus2)

    const minus1 = document.getElementById('hp_minus1');

    if (minus1 && minus1.checked) {

        return -1;

    }

    const minus2 = document.getElementById('hp_minus2');

    if (minus2 && minus2.checked) {

        return -2;

    }

    return 0;

}



// Get current MP from checkboxes

function getCurrentMP() {

    let highestChecked = 0;

    for (let i = 26; i >= 0; i--) {

        const checkbox = document.getElementById('mp_' + i);

        if (checkbox && checkbox.checked) {

            highestChecked = i;

            break;

        }

    }

    return highestChecked;

}



// Get current SAN from checkboxes

function getCurrentSAN() {

    let highestChecked = 0;

    // Check both san_ (7e) and sanity_ (4e/1990s/Now) prefixes

    for (let i = 99; i >= 0; i--) {

        const checkbox = document.getElementById('san_' + i) || document.getElementById('sanity_' + i);

        if (checkbox && checkbox.checked) {

            highestChecked = i;

            break;

        }

    }

    return highestChecked;

}



// Get maximum HP (CON + SIZ) / 2

function getMaxHP() {

    const con = parseInt(document.getElementById('con')?.value) || 0;

    const siz = parseInt(document.getElementById('siz')?.value) || 0;

    return Math.round((con + siz) / 2);

}



// Get maximum SAN (99 - Cthulhu Mythos)

function getMaxSAN() {

    const cm = parseInt(document.getElementById('skill_cthulhuMythos')?.value) || 0;

    return 99 - cm;

}



// Send a chat message to the Keeper/SL if the chat bridge exists

function sendKeeperChat(message) {

    if (typeof window.sendChatMessageProgrammatic === 'function') {

        // Call async function and catch any errors silently
        // Status messages are best-effort - don't block or show errors
        // Use skipConnectionCheck=true to avoid blocking on connection state
        window.sendChatMessageProgrammatic(message, 'SL', true).catch(() => {
            // Silently fail - keeper notifications are non-critical
        });

    }

}



function isSystemNow() {

    const body = document.body;

    return !!body && !!body.classList && body.classList.contains('system-cthulhu-now');

}



function isSystem4eOrNow() {

    const body = document.body;

    if (!body || !body.classList) return false;

    return body.classList.contains('system-coc-4e') || body.classList.contains('system-cthulhu-now');

}



function applyHpGridLayoutForSystem(isNowLayout) {

    const hpGrid = document.getElementById('hpGrid');

    if (!hpGrid) return;



    // Check if we are in 1990s mode

    const is1990s = document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s');



    const checkboxes = hpGrid.querySelectorAll('input[id^="hp_"]');

    checkboxes.forEach((box, idx) => {

        // Special handling for 1990s extra HP boxes

        if (box.id === 'hp_minus2' || box.id === 'hp_minus1') {

            if (!is1990s) {

                box.style.display = 'none';

                box.disabled = true; // Prevent interaction

                box.checked = false; // Ensure it's not selected

                return;

            } else {

                box.disabled = false; // Re-enable for 1990s

            }

        }



        if (isNowLayout && idx >= 21) {

            box.style.display = 'none';

        } else {

            box.style.display = '';

        }

    });



    if (is1990s) {

        // 1990s has its own CSS handles

        hpGrid.style.gridTemplateColumns = '';

        hpGrid.style.overflow = '';

        hpGrid.style.left = '';

        hpGrid.style.top = '';

    } else if (isNowLayout) {

        hpGrid.style.gridTemplateColumns = 'repeat(7, 23px)';

        hpGrid.style.overflow = 'hidden';

    } else {

        hpGrid.style.gridTemplateColumns = 'repeat(5, 27px)';

        hpGrid.style.overflow = '';

    }

}



// Notify SL about critical MP states

function handleMpAlerts(oldMP, newMP) {

    const is4eOrNow = isSystem4eOrNow();
    const is1990s = document.body.classList.contains('system-coc-1990s');
    const isGaslight = document.body.classList.contains('system-coc-5e-1890s');
    const is5e1920s = document.body.classList.contains('system-coc-5e-1920s');
    const is7e = isSystem7e();
    if (!is4eOrNow && !is1990s && !isGaslight && !is5e1920s && !is7e) return;

    const is4e = document.body.classList.contains('system-coc-4e');

    const isNow = document.body.classList.contains('system-cthulhu-now');

    // Only react on change into 0 MP

    if (newMP === 0 && lastMpAlertValue !== 0) {

        const charName = getCharacterNameFromForm() || 'Investigator';

        sendKeeperChat(`⚠️ ${charName} is unconscious (Magic Points at 0).`);

        // Show standard app alert panel for 0 MP
        if (typeof showCustomAlert === 'function') {
            showCustomAlert(`${charName} is unconscious!\n\nMagic Points are at 0.`, {
                title: 'Magic Points Depleted',
                type: 'warning',
                icon: '!'
            });
        }

        lastMpAlertValue = 0;

    } else if (newMP > 0) {

        // Reset alert state once MP rises above 0

        lastMpAlertValue = null;

    }

}



// Notify SL about critical HP states

function handleHpAlerts(oldHP, newHP) {

    const is1990s = document.body.classList.contains('json-sheet');

    const is4e = document.body.classList.contains('system-coc-4e');

    const is4eOrNow = isSystem4eOrNow();



    if (!is4eOrNow && !is1990s) return;



    const charName = getCharacterNameFromForm() || 'Investigator';



    // HP 0 or below: Dying (1990s can go to -1, -2)

    if (newHP <= 0 && lastHpAlertValue !== 'dying') {

        if (is1990s) {

            // 1990s: Notify player locally and send to SL

            showExperienceNotification(

                `☠️ ${charName} is DYING!\nHit Points at ${newHP}. Seek immediate medical attention!`,

                '#8B0000', // Dark red

                'white',

                8000

            );

            sendKeeperChat(`☠️ ${charName} is DYING (Hit Points at ${newHP}).`);

        } else if (is4e) {

            // 4e: Notify player locally and send to SL

            showExperienceNotification(

                `☠️ ${charName} is DYING!\nHit Points at ${newHP}. Seek immediate medical attention!`,

                '#8B0000',

                'white',

                8000

            );

            sendKeeperChat(`☠️ ${charName} is DYING (Hit Points at ${newHP}).`);

        } else {

            // Now: Just send to SL

            sendKeeperChat(`☠️ ${charName} is dead (Hit Points at 0).`);

        }

        lastHpAlertValue = 'dying';

    }

    // HP 1-2: Unconscious

    else if ((newHP === 1 || newHP === 2) && lastHpAlertValue !== 'unconscious') {

        if (is1990s) {

            // 1990s: Notify player locally and send to SL

            showExperienceNotification(

                `💫 ${charName} is UNCONSCIOUS!\nHit Points at ${newHP}.`,

                '#FF8C00', // Dark orange

                'white',

                6000

            );

            sendKeeperChat(`⚠️ ${charName} is UNCONSCIOUS (Hit Points at ${newHP}).`);

        } else if (is4e) {

            // 4e: Notify player locally and send to SL

            showExperienceNotification(

                `💫 ${charName} is UNCONSCIOUS!\nHit Points at ${newHP}.`,

                '#FF8C00',

                'white',

                6000

            );

            sendKeeperChat(`⚠️ ${charName} is UNCONSCIOUS (Hit Points at ${newHP}).`);

        } else {

            // Now: Just send to SL

            sendKeeperChat(`⚠️ ${charName} is unconscious (Hit Points at ${newHP}).`);

        }

        lastHpAlertValue = 'unconscious';

    }

    // HP recovered above 2

    else if (newHP > 2) {

        // Reset alert state once HP recovers

        lastHpAlertValue = null;

    }

}



// Check for shock when HP is lost

function checkForShock(oldHP, newHP) {

    // Only check if HP decreased

    if (newHP >= oldHP) return;



    // Skip shock test when at or below critical thresholds (0-2 HP)

    if (newHP <= 2) return;



    const hpLost = oldHP - newHP;

    const maxHP = getMaxHP();



    // Check if more than half of current HP was lost

    if (hpLost > (oldHP / 2)) {

        // Offer shock test

        showShockTestDialog(hpLost, oldHP);

    }

}



// Check for sanity loss effects

function checkForSanityLoss(oldSAN, newSAN) {

    const historyKey = getSanityHistoryKey();



    // If SAN increased, reset history for this character/system and exit

    if (newSAN > oldSAN) {

        appStorage.setItem(historyKey, '[]');

        return;

    }



    // Only check if SAN decreased

    if (newSAN >= oldSAN) return;



    const sanLost = oldSAN - newSAN;

    const now = Date.now();

    const ONE_HOUR = 3600000;



    // 1. Record loss history

    let history = [];

    try {

        history = JSON.parse(appStorage.getItem(historyKey) || '[]');

    } catch (e) {

        history = [];

    }



    // Filter out old entries (> 1 hour)

    history = history.filter(entry => (now - entry.timestamp) <= ONE_HOUR);



    // Add current loss

    history.push({ timestamp: now, amount: sanLost });

    appStorage.setItem(historyKey, JSON.stringify(history));



    // 2. Calculate totals

    const totalLostLastHour = history.reduce((sum, entry) => sum + entry.amount, 0);



    // Calculate 20% threshold based on OLD SAN (before this loss)

    const twentyPercent = Math.round(oldSAN * 0.2);



    // CHECK 1: SAN reached 0 = Indefinite Insanity (highest priority)

    if (newSAN === 0) {

        const charName = getCharacterNameFromForm() || 'Investigator';

        // Reset history

        appStorage.setItem(historyKey, '[]');



        // Notify Keeper (no player dialog - keeper handles it)

        const keeperMessage = `☠️ ALERT: ${charName} has reached 0 Sanity Points! Character is INDEFINITELY INSANE.`;

        if (typeof window.sendChatMessageProgrammatic === 'function') {

            window.sendChatMessageProgrammatic(keeperMessage, 'SL', true).catch(() => {});

        }



        return; // Don't check other conditions

    }



    // CHECK 2: Cumulative 20%+ lost in last hour = Indefinite insanity

    if (totalLostLastHour >= twentyPercent) {

        showIndefiniteInsanityDialog(totalLostLastHour, twentyPercent, true);

        // Reset history after triggering so a new count starts

        appStorage.setItem(historyKey, '[]');

        return; // Don't check temporary if indefinite triggered

    }



    // CHECK 3: 5+ points in SINGLE loss = Temporary insanity

    if (sanLost >= 5) {

        showTemporaryInsanityDialog(sanLost);

    }

}



// Build a per-character, per-system key for SAN loss tracking

function getSanityHistoryKey() {

    let system = 'default';

    const body = document.body;

    if (body && body.classList) {

        if (body.classList.contains('system-coc-4e')) system = 'coc-4e';

        else if (body.classList.contains('system-cthulhu-now')) system = 'cthulhu-now';

        else if (body.classList.contains('system-coc-7e')) system = 'coc-7e';

        else if (body.classList.contains('system-coc-5e-1920s')) system = 'coc-5e-1920s';

        else if (body.classList.contains('system-coc-1990s')) system = 'coc-1990s';

        else if (body.classList.contains('system-coc-5e-1890s')) system = 'coc-5e-1890s';

        else if (body.classList.contains('system-coc-gaslight')) system = 'coc-gaslight';

    }



    let charId = null;

    try {

        if (typeof getCurrentCharacterID === 'function') {

            charId = getCurrentCharacterID();

        }

    } catch (e) { }

    if (!charId) {

        const nameField = document.getElementById('name');

        const name = nameField && nameField.value ? nameField.value.trim() : 'unnamed';

        charId = `name_${name || 'unnamed'}`;

    }



    return `coc_sanity_loss_history_${system}_${charId}`;

}

// Show shock test dialog

async function showShockTestDialog(hpLost, currentHP) {

    const con = parseInt(document.getElementById('con')?.value) || 0;
    const charName = getCharacterNameFromForm() || 'Investigator';

    // Check house rule for stat check method
    const houseRules = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};
    const useD100 = houseRules.statsD100 === true;

    // Calculate values based on roll type
    const targetNumber = con * 5;
    const rollMethodText = useD100 ? `Roll 1D100 vs CON×5` : `Roll CON-1D20`;
    const rollButtonText = useD100 ? `🎲 Roll CON×5 (${targetNumber}%)` : `🎲 Roll CON-1D20 (${con})`;
    const targetDisplay = useD100
        ? `<div style="display: flex; align-items: center; color: #888;">×5 =</div>
           <div style="background: rgba(255,255,255,0.1); padding: 10px 20px; border-radius: 8px; text-align: center;">
               <div style="color: #888; font-size: 12px;">Target</div>
               <div style="color: #FFB74D; font-size: 24px; font-weight: bold;">${targetNumber}%</div>
           </div>`
        : `<div style="display: flex; align-items: center; color: #888;">- 1D20</div>`;

    return new Promise((resolve) => {
        const modal = document.createElement('div');
        modal.style.cssText = `
            position: fixed !important;
            top: 0 !important;
            left: 0 !important;
            right: 0 !important;
            bottom: 0 !important;
            background: rgba(0, 0, 0, 0.8) !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            z-index: 999999 !important;
        `;

        const dialog = document.createElement('div');
        dialog.style.cssText = `
            background: linear-gradient(135deg, #1a1a0a 0%, #2d2d15 100%) !important;
            padding: 24px !important;
            border-radius: 12px !important;
            box-shadow: 0 8px 32px rgba(255, 165, 0, 0.3) !important;
            max-width: 450px !important;
            width: 90% !important;
            text-align: left !important;
            border: 2px solid #FF9800 !important;
            color: #fff !important;
        `;

        dialog.innerHTML = `
            <h3 style="margin: 0 0 16px 0; color: #FFB74D; font-size: 22px; text-align: center;">⚠️ SHOCK TEST REQUIRED</h3>

            <div style="background: rgba(255,152,0,0.15); padding: 14px; border-radius: 8px; margin-bottom: 16px; text-align: center;">
                <p style="margin: 0; font-size: 16px;">
                    <strong>${charName}</strong> lost <strong style="color: #ff6b6b;">${hpLost} HP</strong>
                </p>
                <p style="margin: 8px 0 0 0; color: #aaa;">
                    (more than half of current ${currentHP} HP)
                </p>
            </div>

            <div style="background: rgba(255,255,255,0.05); padding: 14px; border-radius: 8px; margin-bottom: 16px;">
                <p style="margin: 0 0 12px 0; color: #FFB74D; font-weight: bold;">Test: ${rollMethodText}</p>
                <div style="display: flex; gap: 12px; justify-content: center; margin-bottom: 12px;">
                    <div style="background: rgba(255,255,255,0.1); padding: 10px 20px; border-radius: 8px; text-align: center;">
                        <div style="color: #888; font-size: 12px;">CON</div>
                        <div style="color: #4CAF50; font-size: 24px; font-weight: bold;">${con}</div>
                    </div>
                    ${targetDisplay}
                </div>
                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px;">
                    <div style="padding: 8px; background: rgba(76,175,80,0.15); border-radius: 6px; text-align: center;">
                        <span style="color: #4CAF50;">✅ Success:</span><br>
                        <span style="color: #ccc; font-size: 13px;">Stays conscious</span>
                    </div>
                    <div style="padding: 8px; background: rgba(244,67,54,0.15); border-radius: 6px; text-align: center;">
                        <span style="color: #f44336;">❌ Failure:</span><br>
                        <span style="color: #ccc; font-size: 13px;">Falls unconscious</span>
                    </div>
                </div>
            </div>

            <div style="display: flex; gap: 12px; justify-content: center;">
                <button id="shockRollBtn" style="padding: 12px 24px; background: linear-gradient(135deg, #FF9800, #F57C00); color: white; border: none; border-radius: 8px; font-size: 16px; font-weight: bold; cursor: pointer; box-shadow: 0 4px 12px rgba(255, 152, 0, 0.4);">${rollButtonText}</button>
                <button id="shockCloseBtn" style="padding: 12px 24px; background: #555; color: white; border: none; border-radius: 8px; font-size: 16px; cursor: pointer;">Close</button>
            </div>
        `;

        modal.appendChild(dialog);
        document.body.appendChild(modal);

        const rollBtn = dialog.querySelector('#shockRollBtn');
        const closeBtn = dialog.querySelector('#shockCloseBtn');

        rollBtn.onclick = async () => {
            rollBtn.disabled = true;
            rollBtn.textContent = '🎲 Rolling...';

            modal.remove();

            // Roll based on house rule setting
            if (useD100) {
                await rollDiceOnServer(`"CONx5 SHOCK"${targetNumber}`, false);
            } else {
                await rollDiceOnServer(`"CON SHOCK"${con}-1D20`, false);
            }
            resolve();
        };

        closeBtn.onclick = () => {
            modal.remove();
            resolve();
        };

        modal.onclick = (e) => {
            if (e.target === modal) {
                modal.remove();
                resolve();
            }
        };
    });

}



// Show temporary insanity dialog

// Note: Gray browser confirm() removed - keeper still gets notified via chat

async function showTemporaryInsanityDialog(sanLost) {

    const charName = getCharacterNameFromForm() || 'Investigator';



    // Send notification to Keeper (no player dialog - keeper handles it)

    const keeperMessage = `⚠️ ALERT: ${charName} lost ${sanLost} SAN in a single event (≥5 points). Temporary insanity check required!`;

    if (typeof window.sendChatMessageProgrammatic === 'function') {

        window.sendChatMessageProgrammatic(keeperMessage, 'SL', true).catch(() => {});

    }

}



// Show indefinite insanity dialog

// Note: Gray browser alert() removed - keeper still gets notified via chat

function showIndefiniteInsanityDialog(sanLost, twentyPercent, isCumulative = false) {

    const charName = getCharacterNameFromForm() || 'Investigator';

    let keeperMessage = '';



    if (isCumulative) {

        keeperMessage = `🚨 ALERT: ${charName} has triggered INDEFINITE INSANITY (Cumulative)! Lost ${sanLost} SAN in last hour (≥20% of current SAN: ${twentyPercent}).`;

    } else {

        keeperMessage = `🚨 ALERT: ${charName} has triggered INDEFINITE INSANITY! Lost ${sanLost} SAN (≥20% of maximum SAN).`;

    }



    // Send notification to Keeper (no player dialog - keeper handles it)

    if (typeof window.sendChatMessageProgrammatic === 'function') {

        window.sendChatMessageProgrammatic(keeperMessage, 'SL', true).catch(() => {});

    }

}



// ============================================

// 7th Edition Hit Point Rules

// ============================================



// Check if we're in 7e mode

function isSystem7e() {

    return document.body.classList.contains('system-coc-7e') ||

        document.body.classList.contains('system-coc-7e-1920') ||

        document.body.classList.contains('system-coc-7e-modern');

}



// Get max HP for 7e (uses the maxHp field or calculates from CON+SIZ/10)

function get7eMaxHP() {

    // Try to get from the maxHp field first

    const maxHpField = document.getElementById('maxHp');

    if (maxHpField && maxHpField.value) {

        return parseInt(maxHpField.value) || 0;

    }

    // Fallback: calculate from CON + SIZ / 10

    const con = parseInt(document.getElementById('con')?.value) || 0;

    const siz = parseInt(document.getElementById('siz')?.value) || 0;

    return Math.floor((con + siz) / 10);

}



// Handle 7e HP damage events

function handle7eHpDamage(oldHP, newHP) {

    if (!isSystem7e()) return;



    // HP increased (healing) - don't trigger damage events

    if (newHP >= oldHP) {

        // Check if healed to half max HP - clears Major Wound

        const maxHP = get7eMaxHP();

        const halfMax = Math.ceil(maxHP / 2);

        if (newHP >= halfMax) {

            const majorWoundCheck = document.getElementById('check_MajorWound');

            if (majorWoundCheck && majorWoundCheck.checked) {

                majorWoundCheck.checked = false;

                const charName = getCharacterNameFromForm() || 'Investigator';

                sendKeeperChat(`✅ ${charName}'s Major Wound has healed (HP restored to ${newHP}/${maxHP}).`);

            }

        }

        // Clear unconscious if HP > 0

        if (newHP > 0) {

            const unconsciousCheck = document.getElementById('check_Unconscious');

            if (unconsciousCheck && unconsciousCheck.checked) {

                unconsciousCheck.checked = false;

            }

            // Clear dying if HP > 0

            const dyingCheck = document.getElementById('check_Dying');

            if (dyingCheck && dyingCheck.checked) {

                dyingCheck.checked = false;

                sendKeeperChat(`✅ ${getCharacterNameFromForm() || 'Investigator'} is no longer dying (HP: ${newHP}).`);

            }

        }

        return;

    }



    const damageDealt = oldHP - newHP;

    const maxHP = get7eMaxHP();

    const halfMaxHP = Math.ceil(maxHP / 2);

    const charName = getCharacterNameFromForm() || 'Investigator';



    // CHECK 1: Instant Death - single blow damage > max HP (GREATER than, not equal)

    // Book: "If an amount of damage greater than the character's maximum hit points is taken in one attack then death is inevitable."

    // Note: Damage EQUAL to max HP is a Major Wound, not instant death

    if (damageDealt > maxHP) {

        // Instant death

        sendKeeperChat(`☠️ INSTANT DEATH: ${charName} took ${damageDealt} damage in a single blow (> max HP of ${maxHP}). Character is DEAD.`);

        show7eInstantDeathDialog(damageDealt, maxHP, charName);

        return;

    }



    // CHECK 2: Major Wound - single attack damage >= half max HP

    if (damageDealt >= halfMaxHP) {

        const majorWoundCheck = document.getElementById('check_MajorWound');

        if (majorWoundCheck && !majorWoundCheck.checked) {

            majorWoundCheck.checked = true;

            sendKeeperChat(`🩸 MAJOR WOUND: ${charName} took ${damageDealt} damage (≥ half max HP of ${halfMaxHP}). CON roll required to stay conscious.`);

            show7eMajorWoundDialog(damageDealt, halfMaxHP, charName, newHP);

        }

    }



    // CHECK 3: HP = 0 - Unconscious

    if (newHP === 0) {

        const unconsciousCheck = document.getElementById('check_Unconscious');

        if (unconsciousCheck && !unconsciousCheck.checked) {

            unconsciousCheck.checked = true;

        }



        // CHECK 4: HP = 0 AND Major Wound = Dying

        const majorWoundCheck = document.getElementById('check_MajorWound');

        if (majorWoundCheck && majorWoundCheck.checked) {

            const dyingCheck = document.getElementById('check_Dying');

            if (dyingCheck && !dyingCheck.checked) {

                dyingCheck.checked = true;

                sendKeeperChat(`💀 DYING: ${charName} is at 0 HP with a Major Wound. CON survival rolls required each round!`);

                show7eDyingDialog(charName);

            }

        } else {

            // Just unconscious, not dying

            sendKeeperChat(`😵 UNCONSCIOUS: ${charName} is at 0 HP but stable (no Major Wound).`);

            show7eUnconsciousDialog(charName);

        }

    }

}



// Show instant death dialog

function show7eInstantDeathDialog(damage, maxHP, charName) {

    const message = `☠️ INSTANT DEATH



${charName} has taken ${damage} damage in a single blow.



This exceeds their maximum HP of ${maxHP}.



According to 7th Edition rules, the character dies instantly.

There is no death save or last chance - the damage was simply too catastrophic.



The Keeper should describe the nature of the fatal blow.`;



    alert(message);

}



// Show Major Wound dialog with CON roll option

async function show7eMajorWoundDialog(damage, halfMaxHP, charName, currentHP) {

    const con = parseInt(document.getElementById('con')?.value) || 0;


    return new Promise((resolve) => {
        // Create modal overlay
        const modal = document.createElement('div');
        modal.style.cssText = `
            position: fixed !important;
            top: 0 !important;
            left: 0 !important;
            right: 0 !important;
            bottom: 0 !important;
            background: rgba(0, 0, 0, 0.8) !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            z-index: 999999 !important;
            visibility: visible !important;
            opacity: 1 !important;
            pointer-events: auto !important;
        `;

        const dialog = document.createElement('div');
        dialog.style.cssText = `
            background: linear-gradient(135deg, #1a0a0a 0%, #2d1515 100%) !important;
            padding: 24px !important;
            border-radius: 12px !important;
            box-shadow: 0 8px 32px rgba(255, 0, 0, 0.4) !important;
            max-width: 480px !important;
            width: 90% !important;
            text-align: left !important;
            position: relative !important;
            z-index: 1000000 !important;
            border: 2px solid #cc0000 !important;
            color: #fff !important;
            max-height: 90vh !important;
            overflow-y: auto !important;
        `;

        // Title
        const title = document.createElement('h3');
        title.innerHTML = '🩸 MAJOR WOUND SUSTAINED';
        title.style.cssText = `
            margin: 0 0 16px 0 !important;
            color: #ff6b6b !important;
            font-size: 22px !important;
            text-align: center !important;
            text-shadow: 0 0 10px rgba(255, 0, 0, 0.5) !important;
        `;
        dialog.appendChild(title);

        // Content
        const content = document.createElement('div');
        content.style.cssText = `color: #ddd !important; font-size: 14px !important; line-height: 1.6 !important;`;
        content.innerHTML = `
            <p style="margin: 0 0 12px 0;"><strong>${charName}</strong> took <strong style="color: #ff6b6b;">${damage} damage</strong> in a single attack.</p>
            <p style="margin: 0 0 12px 0;">This is ≥ half of maximum HP (${halfMaxHP}).</p>
            <p style="margin: 0 0 16px 0; color: #ff9800;"><strong>⚠️ MAJOR WOUND has been checked.</strong></p>

            <div style="background: rgba(0,0,0,0.3); padding: 12px; border-radius: 8px; margin-bottom: 16px; border-left: 3px solid #ff6b6b;">
                <p style="margin: 0 0 8px 0; color: #ff6b6b; font-weight: bold;">IMMEDIATE EFFECTS:</p>
                <ul style="margin: 0; padding-left: 20px;">
                    <li>Character immediately falls <strong>PRONE</strong></li>
                    <li>Must make a <strong>CON roll</strong> or fall unconscious</li>
                </ul>
            </div>

            <div style="display: flex; gap: 20px; margin-bottom: 16px;">
                <div style="flex: 1; text-align: center; padding: 8px; background: rgba(76,175,80,0.2); border-radius: 6px;">
                    <div style="color: #4CAF50; font-weight: bold;">✅ Success</div>
                    <div style="font-size: 12px;">Stay conscious</div>
                </div>
                <div style="flex: 1; text-align: center; padding: 8px; background: rgba(244,67,54,0.2); border-radius: 6px;">
                    <div style="color: #f44336; font-weight: bold;">❌ Failure</div>
                    <div style="font-size: 12px;">Fall unconscious</div>
                </div>
            </div>

            <div style="display: flex; gap: 16px; margin-bottom: 16px;">
                <div style="background: rgba(255,255,255,0.1); padding: 8px 16px; border-radius: 6px;">
                    <span style="color: #888;">Current HP:</span> <strong style="color: #ff6b6b;">${currentHP}</strong>
                </div>
                <div style="background: rgba(255,255,255,0.1); padding: 8px 16px; border-radius: 6px;">
                    <span style="color: #888;">CON:</span> <strong style="color: #4CAF50;">${con}</strong>
                </div>
            </div>

            <details style="margin-bottom: 16px;">
                <summary style="cursor: pointer; color: #888; font-size: 13px;">📋 Ongoing Effects (while Major Wound is checked)</summary>
                <ul style="margin: 8px 0 0 0; padding-left: 20px; color: #aaa; font-size: 13px;">
                    <li>If HP falls to 0 → character is <strong style="color: #ff6b6b;">DYING</strong></li>
                    <li>Healing is weekly, not daily</li>
                    <li>Weekly CON roll: Success = 1D3 HP, Extreme = 2D3 HP</li>
                    <li>Major Wound clears on Extreme success OR when HP reaches half max</li>
                </ul>
            </details>
        `;
        dialog.appendChild(content);

        // Button container
        const buttonContainer = document.createElement('div');
        buttonContainer.style.cssText = `display: flex; gap: 12px; justify-content: center; margin-top: 20px;`;

        // Roll CON button
        const rollButton = document.createElement('button');
        rollButton.textContent = `🎲 Roll CON (${con})`;
        rollButton.style.cssText = `
            padding: 12px 24px !important;
            background: linear-gradient(135deg, #4CAF50, #388E3C) !important;
            color: white !important;
            border: none !important;
            border-radius: 8px !important;
            font-size: 16px !important;
            font-weight: bold !important;
            cursor: pointer !important;
            box-shadow: 0 4px 12px rgba(76, 175, 80, 0.4) !important;
            transition: transform 0.2s, box-shadow 0.2s !important;
        `;
        rollButton.onmouseover = () => { rollButton.style.transform = 'scale(1.05)'; };
        rollButton.onmouseout = () => { rollButton.style.transform = 'scale(1)'; };

        // Close button
        const closeButton = document.createElement('button');
        closeButton.textContent = 'Close';
        closeButton.style.cssText = `
            padding: 12px 24px !important;
            background: #555 !important;
            color: white !important;
            border: none !important;
            border-radius: 8px !important;
            font-size: 16px !important;
            cursor: pointer !important;
        `;

        buttonContainer.appendChild(rollButton);
        buttonContainer.appendChild(closeButton);
        dialog.appendChild(buttonContainer);
        modal.appendChild(dialog);
        document.body.appendChild(modal);

        // Handle Roll CON
        rollButton.onclick = async () => {
            if (con <= 0) {
                showStyledAlert('Cannot roll: CON value is 0 or not set.', 'error');
                return;
            }

            rollButton.disabled = true;
            rollButton.textContent = '🎲 Rolling...';

            await new Promise(r => setTimeout(r, 100));

            try {
                const result = await rollSkillCheckOnServer('CON (Stay Conscious)', con);

                modal.remove();

                if (result.success) {
                    showStyledAlert(`✅ CON Roll: ${result.roll} vs ${con} - SUCCESS!\n\n${charName} stays conscious despite the Major Wound.`, 'success');
                    sendKeeperChat(`✅ ${charName} passed CON roll (${result.roll} vs ${con}) - stays conscious despite Major Wound.`);
                } else {
                    showStyledAlert(`❌ CON Roll: ${result.roll} vs ${con} - FAILURE!\n\n${charName} falls unconscious from the Major Wound.`, 'error');
                    sendKeeperChat(`😵 ${charName} failed CON roll (${result.roll} vs ${con}) - falls unconscious from Major Wound!`);

                    const unconsciousCheck = document.getElementById('check_Unconscious');
                    if (unconsciousCheck && !unconsciousCheck.checked) {
                        unconsciousCheck.checked = true;
                        autoSave();
                    }
                }
                resolve();
            } catch (error) {
                modal.remove();
                showStyledAlert('Error rolling CON check. Please try again or roll manually.', 'error');
                resolve();
            }
        };

        // Handle Close
        closeButton.onclick = () => {
            modal.remove();
            resolve();
        };

        // Close on background click
        modal.onclick = (e) => {
            if (e.target === modal) {
                modal.remove();
                resolve();
            }
        };
    });
}

// Helper function for styled alerts
function showStyledAlert(message, type = 'info') {
    const colors = {
        success: { bg: '#4CAF50', border: '#388E3C' },
        error: { bg: '#f44336', border: '#c62828' },
        warning: { bg: '#FF9800', border: '#F57C00' },
        info: { bg: '#2196F3', border: '#1976D2' }
    };
    const color = colors[type] || colors.info;

    const modal = document.createElement('div');
    modal.style.cssText = `
        position: fixed !important;
        top: 0 !important;
        left: 0 !important;
        right: 0 !important;
        bottom: 0 !important;
        background: rgba(0, 0, 0, 0.7) !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        z-index: 9999999 !important;
    `;

    const dialog = document.createElement('div');
    dialog.style.cssText = `
        background: #1a1a1a !important;
        padding: 24px !important;
        border-radius: 12px !important;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.5) !important;
        max-width: 400px !important;
        width: 90% !important;
        text-align: center !important;
        border: 2px solid ${color.border} !important;
        color: #fff !important;
    `;

    const text = document.createElement('p');
    text.style.cssText = `margin: 0 0 20px 0 !important; white-space: pre-line !important; font-size: 15px !important; line-height: 1.5 !important;`;
    text.textContent = message;

    const okButton = document.createElement('button');
    okButton.textContent = 'OK';
    okButton.style.cssText = `
        padding: 12px 32px !important;
        background: ${color.bg} !important;
        color: white !important;
        border: none !important;
        border-radius: 8px !important;
        font-size: 16px !important;
        cursor: pointer !important;
        font-weight: bold !important;
    `;
    okButton.onclick = () => modal.remove();

    dialog.appendChild(text);
    dialog.appendChild(okButton);
    modal.appendChild(dialog);
    document.body.appendChild(modal);

    modal.onclick = (e) => { if (e.target === modal) modal.remove(); };
}



// Show unconscious dialog (HP = 0, no major wound)

function show7eUnconsciousDialog(charName) {

    const modal = document.createElement('div');
    modal.style.cssText = `
        position: fixed !important;
        top: 0 !important;
        left: 0 !important;
        right: 0 !important;
        bottom: 0 !important;
        background: rgba(0, 0, 0, 0.8) !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        z-index: 999999 !important;
    `;

    const dialog = document.createElement('div');
    dialog.style.cssText = `
        background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%) !important;
        padding: 24px !important;
        border-radius: 12px !important;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.5) !important;
        max-width: 420px !important;
        width: 90% !important;
        text-align: left !important;
        border: 2px solid #4a5568 !important;
        color: #fff !important;
    `;

    dialog.innerHTML = `
        <h3 style="margin: 0 0 16px 0; color: #a0aec0; font-size: 22px; text-align: center;">😵 UNCONSCIOUS</h3>

        <p style="margin: 0 0 16px 0; font-size: 15px;"><strong>${charName}</strong> has fallen to <strong style="color: #f44336;">0 HP</strong>.</p>

        <div style="background: rgba(76,175,80,0.15); padding: 12px; border-radius: 8px; margin-bottom: 16px; border-left: 3px solid #4CAF50;">
            <p style="margin: 0; color: #81c784;">Since there is no Major Wound, the character is <strong>unconscious but stable</strong>.</p>
        </div>

        <div style="background: rgba(255,255,255,0.05); padding: 12px; border-radius: 8px; margin-bottom: 16px;">
            <p style="margin: 0 0 8px 0; color: #4CAF50; font-weight: bold;">🏥 RECOVERY:</p>
            <ul style="margin: 0; padding-left: 20px; color: #ccc;">
                <li>First Aid can restore at least 1 HP and rouse the character</li>
                <li>Natural healing will also eventually restore consciousness</li>
            </ul>
        </div>

        <p style="margin: 0 0 20px 0; color: #888; font-style: italic; text-align: center;">The character cannot take any actions while unconscious.</p>

        <div style="text-align: center;">
            <button id="unconsciousOkBtn" style="padding: 12px 32px; background: #4a5568; color: white; border: none; border-radius: 8px; font-size: 16px; cursor: pointer; font-weight: bold;">OK</button>
        </div>
    `;

    modal.appendChild(dialog);
    document.body.appendChild(modal);

    dialog.querySelector('#unconsciousOkBtn').onclick = () => modal.remove();
    modal.onclick = (e) => { if (e.target === modal) modal.remove(); };

}



// Show Dying dialog with survival roll info

async function show7eDyingDialog(charName) {

    const con = parseInt(document.getElementById('con')?.value) || 0;


    return new Promise((resolve) => {
        const modal = document.createElement('div');
        modal.style.cssText = `
            position: fixed !important;
            top: 0 !important;
            left: 0 !important;
            right: 0 !important;
            bottom: 0 !important;
            background: rgba(0, 0, 0, 0.85) !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            z-index: 999999 !important;
        `;

        const dialog = document.createElement('div');
        dialog.style.cssText = `
            background: linear-gradient(135deg, #0a0a0a 0%, #1a0a0a 100%) !important;
            padding: 24px !important;
            border-radius: 12px !important;
            box-shadow: 0 8px 32px rgba(139, 0, 0, 0.6), 0 0 60px rgba(139, 0, 0, 0.3) !important;
            max-width: 500px !important;
            width: 90% !important;
            text-align: left !important;
            border: 2px solid #8b0000 !important;
            color: #fff !important;
            max-height: 90vh !important;
            overflow-y: auto !important;
            animation: dyingPulse 2s ease-in-out infinite !important;
        `;

        // Add keyframes animation
        const style = document.createElement('style');
        style.textContent = `
            @keyframes dyingPulse {
                0%, 100% { box-shadow: 0 8px 32px rgba(139, 0, 0, 0.6), 0 0 60px rgba(139, 0, 0, 0.3); }
                50% { box-shadow: 0 8px 32px rgba(139, 0, 0, 0.9), 0 0 80px rgba(139, 0, 0, 0.5); }
            }
        `;
        document.head.appendChild(style);

        dialog.innerHTML = `
            <h3 style="margin: 0 0 16px 0; color: #ff4444; font-size: 24px; text-align: center; text-shadow: 0 0 20px rgba(255, 0, 0, 0.7);">💀 DYING - CRITICAL CONDITION</h3>

            <div style="background: rgba(139,0,0,0.3); padding: 12px; border-radius: 8px; margin-bottom: 16px; text-align: center;">
                <p style="margin: 0; font-size: 16px;"><strong>${charName}</strong> is at <strong style="color: #ff4444;">0 HP</strong> WITH a <strong style="color: #ff6b6b;">Major Wound</strong>.</p>
                <p style="margin: 8px 0 0 0; color: #ff9800;">⚠️ DYING and UNCONSCIOUS checkboxes have been checked.</p>
            </div>

            <div style="background: rgba(0,0,0,0.4); padding: 14px; border-radius: 8px; margin-bottom: 16px; border-left: 4px solid #ff4444;">
                <p style="margin: 0 0 8px 0; color: #ff6b6b; font-weight: bold; font-size: 15px;">⚔️ SURVIVAL RULES:</p>
                <p style="margin: 0; color: #ddd; line-height: 1.6;">At the <strong>END of the NEXT combat round</strong> (and each round after), make a <strong>CON roll</strong> or <strong style="color: #ff4444;">DIE immediately</strong>.</p>
            </div>

            <div style="background: rgba(76,175,80,0.1); padding: 14px; border-radius: 8px; margin-bottom: 16px; border-left: 4px solid #4CAF50;">
                <p style="margin: 0 0 10px 0; color: #4CAF50; font-weight: bold;">🏥 STABILIZATION (First Aid only!):</p>
                <ul style="margin: 0; padding-left: 20px; color: #ccc; font-size: 13px; line-height: 1.6;">
                    <li>First Aid grants 1 temporary HP and stops the death spiral</li>
                    <li>After First Aid: CON roll each HOUR - failure = back to dying</li>
                    <li>Medicine can only be used AFTER First Aid stabilization</li>
                    <li>Successful Medicine: uncheck Dying, heal 1D3 HP</li>
                </ul>
            </div>

            <div style="text-align: center; margin-bottom: 16px;">
                <div style="display: inline-block; background: rgba(255,255,255,0.1); padding: 10px 24px; border-radius: 8px;">
                    <span style="color: #888;">CON:</span> <strong style="color: #4CAF50; font-size: 20px;">${con}</strong>
                </div>
            </div>

            <p style="margin: 0 0 20px 0; color: #ff6b6b; text-align: center; font-weight: bold; font-size: 14px;">⚠️ Each failed CON roll while dying = IMMEDIATE DEATH</p>

            <div style="display: flex; gap: 12px; justify-content: center;">
                <button id="dyingRollBtn" style="padding: 12px 24px; background: linear-gradient(135deg, #4CAF50, #388E3C); color: white; border: none; border-radius: 8px; font-size: 16px; font-weight: bold; cursor: pointer; box-shadow: 0 4px 12px rgba(76, 175, 80, 0.4);">🎲 Roll CON (${con})</button>
                <button id="dyingCloseBtn" style="padding: 12px 24px; background: #555; color: white; border: none; border-radius: 8px; font-size: 16px; cursor: pointer;">Close</button>
            </div>

            <p style="margin: 12px 0 0 0; color: #666; font-size: 11px; text-align: center; font-style: italic;">Note: First roll should be at END of next round, not immediately</p>
        `;

        modal.appendChild(dialog);
        document.body.appendChild(modal);

        const rollBtn = dialog.querySelector('#dyingRollBtn');
        const closeBtn = dialog.querySelector('#dyingCloseBtn');

        rollBtn.onclick = async () => {
            if (con <= 0) {
                showStyledAlert('Cannot roll: CON value is 0 or not set.', 'error');
                return;
            }

            rollBtn.disabled = true;
            rollBtn.textContent = '🎲 Rolling...';

            await new Promise(r => setTimeout(r, 100));

            try {
                const result = await rollSkillCheckOnServer('CON (Survival)', con);

                modal.remove();
                style.remove();

                if (result.success) {
                    showStyledAlert(`✅ CON Roll: ${result.roll} vs ${con} - SUCCESS!\n\n${charName} survives this round. Roll again at end of next round.`, 'success');
                    sendKeeperChat(`✅ ${charName} passed CON survival roll (${result.roll} vs ${con}) - survives this round.`);
                } else {
                    showStyledAlert(`☠️ CON Roll: ${result.roll} vs ${con} - FAILURE!\n\n${charName} has DIED from their wounds.`, 'error');
                    sendKeeperChat(`☠️ DEATH: ${charName} failed CON survival roll (${result.roll} vs ${con}) - character has died!`);
                }
                resolve();
            } catch (error) {
                modal.remove();
                style.remove();
                showStyledAlert('Error rolling CON check. Please try again or roll manually.', 'error');
                resolve();
            }
        };

        closeBtn.onclick = () => {
            modal.remove();
            style.remove();
            resolve();
        };

        modal.onclick = (e) => {
            if (e.target === modal) {
                modal.remove();
                style.remove();
                resolve();
            }
        };
    });

}



// Roll CON survival for dying character (can be called each round)

async function roll7eSurvivalCheck() {

    if (!isSystem7e()) return;



    const dyingCheck = document.getElementById('check_Dying');

    if (!dyingCheck || !dyingCheck.checked) {

        showStyledAlert('Character is not currently dying.', 'warning');

        return;

    }



    const con = parseInt(document.getElementById('con')?.value) || 0;

    const charName = getCharacterNameFromForm() || 'Investigator';



    // Check for valid CON value

    if (con <= 0) {

        showStyledAlert('Cannot roll: CON value is 0 or not set.', 'error');

        return;

    }



    sendKeeperChat(`⚔️ ${charName} is rolling CON survival (Dying)...`);



    // Small delay to ensure any previous rolls have completed

    await new Promise(resolve => setTimeout(resolve, 100));



    try {

        // Roll CON survival and wait for result

        const result = await rollSkillCheckOnServer('CON (Survival)', con);



        if (result.success) {

            // Success - survive this round

            showStyledAlert(`✅ CON Roll: ${result.roll} vs ${con} - SUCCESS!\n\n${charName} survives this round. Roll again at end of next round.`, 'success');

            sendKeeperChat(`✅ ${charName} passed CON survival roll (${result.roll} vs ${con}) - survives this round.`);

        } else {

            // Failure - death

            showStyledAlert(`☠️ CON Roll: ${result.roll} vs ${con} - FAILURE!\n\n${charName} has DIED from their wounds.`, 'error');

            sendKeeperChat(`☠️ DEATH: ${charName} failed CON survival roll (${result.roll} vs ${con}) - character has died!`);

        }

    } catch (error) {

        showStyledAlert('Error rolling CON check. Please try again or roll manually.', 'error');

    }

}



// Weekly healing roll for Major Wound (CON roll: success = 1D3, extreme = 2D3)

async function roll7eWeeklyHealing() {

    if (!isSystem7e()) return;



    const majorWoundCheck = document.getElementById('check_MajorWound');

    if (!majorWoundCheck || !majorWoundCheck.checked) {

        showStyledAlert('Character does not have a Major Wound. Normal daily healing applies.', 'info');

        return;

    }



    const con = parseInt(document.getElementById('con')?.value) || 0;

    const charName = getCharacterNameFromForm() || 'Investigator';



    // Check for valid CON value

    if (con <= 0) {

        showStyledAlert('Cannot roll: CON value is 0 or not set.', 'error');

        return;

    }


    return new Promise((resolve) => {
        const modal = document.createElement('div');
        modal.style.cssText = `
            position: fixed !important;
            top: 0 !important;
            left: 0 !important;
            right: 0 !important;
            bottom: 0 !important;
            background: rgba(0, 0, 0, 0.8) !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            z-index: 999999 !important;
        `;

        const dialog = document.createElement('div');
        dialog.style.cssText = `
            background: linear-gradient(135deg, #0a1a0a 0%, #1a2d1a 100%) !important;
            padding: 24px !important;
            border-radius: 12px !important;
            box-shadow: 0 8px 32px rgba(76, 175, 80, 0.3) !important;
            max-width: 450px !important;
            width: 90% !important;
            text-align: left !important;
            border: 2px solid #4CAF50 !important;
            color: #fff !important;
        `;

        dialog.innerHTML = `
            <h3 style="margin: 0 0 16px 0; color: #81c784; font-size: 22px; text-align: center;">🏥 WEEKLY HEALING - Major Wound</h3>

            <p style="margin: 0 0 16px 0; color: #ccc;">Since you have a <strong style="color: #ff6b6b;">Major Wound</strong>, healing is weekly instead of daily.</p>

            <div style="background: rgba(255,255,255,0.05); padding: 14px; border-radius: 8px; margin-bottom: 16px;">
                <p style="margin: 0 0 10px 0; color: #81c784; font-weight: bold;">Make a CON roll:</p>
                <div style="display: grid; gap: 8px;">
                    <div style="display: flex; justify-content: space-between; padding: 6px 10px; background: rgba(76,175,80,0.1); border-radius: 4px;">
                        <span style="color: #aaa;">Regular/Hard Success:</span>
                        <span style="color: #4CAF50; font-weight: bold;">Heal 1D3 HP</span>
                    </div>
                    <div style="display: flex; justify-content: space-between; padding: 6px 10px; background: rgba(255,215,0,0.15); border-radius: 4px;">
                        <span style="color: #aaa;">⭐ Extreme Success:</span>
                        <span style="color: #FFD700; font-weight: bold;">Heal 2D3 HP + Clear Wound</span>
                    </div>
                    <div style="display: flex; justify-content: space-between; padding: 6px 10px; background: rgba(244,67,54,0.1); border-radius: 4px;">
                        <span style="color: #aaa;">Failure:</span>
                        <span style="color: #f44336;">No healing this week</span>
                    </div>
                </div>
            </div>

            <div style="text-align: center; margin-bottom: 20px;">
                <div style="display: inline-block; background: rgba(255,255,255,0.1); padding: 10px 24px; border-radius: 8px;">
                    <span style="color: #888;">CON:</span> <strong style="color: #4CAF50; font-size: 20px;">${con}</strong>
                </div>
            </div>

            <div style="display: flex; gap: 12px; justify-content: center;">
                <button id="healingRollBtn" style="padding: 12px 24px; background: linear-gradient(135deg, #4CAF50, #388E3C); color: white; border: none; border-radius: 8px; font-size: 16px; font-weight: bold; cursor: pointer; box-shadow: 0 4px 12px rgba(76, 175, 80, 0.4);">🎲 Roll CON (${con})</button>
                <button id="healingCloseBtn" style="padding: 12px 24px; background: #555; color: white; border: none; border-radius: 8px; font-size: 16px; cursor: pointer;">Cancel</button>
            </div>
        `;

        modal.appendChild(dialog);
        document.body.appendChild(modal);

        const rollBtn = dialog.querySelector('#healingRollBtn');
        const closeBtn = dialog.querySelector('#healingCloseBtn');

        rollBtn.onclick = async () => {
            rollBtn.disabled = true;
            rollBtn.textContent = '🎲 Rolling...';

            sendKeeperChat(`🏥 ${charName} is rolling weekly healing CON check (Major Wound)...`);

            await new Promise(r => setTimeout(r, 100));

            try {
                const result = await rollSkillCheckOnServer('CON (Weekly Healing)', con);

                const halfCon = Math.floor(con / 2);
                const fifthCon = Math.floor(con / 5);
                const isExtreme = result.roll <= fifthCon;
                const isHard = result.roll <= halfCon && !isExtreme;

                modal.remove();

                if (!result.success) {
                    showStyledAlert(`❌ CON Roll: ${result.roll} vs ${con} - FAILURE!\n\nNo healing this week. Try again next week.`, 'error');
                    sendKeeperChat(`❌ ${charName} failed weekly healing roll (${result.roll} vs ${con}) - no healing this week.`);
                } else if (isExtreme) {
                    const healing = Math.floor(Math.random() * 3) + 1 + Math.floor(Math.random() * 3) + 1;
                    showStyledAlert(`⭐ CON Roll: ${result.roll} vs ${con} - EXTREME SUCCESS!\n\nHeal 2D3 = ${healing} HP\nMajor Wound CLEARED!`, 'success');
                    sendKeeperChat(`⭐ ${charName} got EXTREME success on weekly healing (${result.roll} vs ${con}) - heals ${healing} HP and Major Wound cleared!`);
                    majorWoundCheck.checked = false;
                    autoSave();
                } else {
                    const healing = Math.floor(Math.random() * 3) + 1;
                    const successType = isHard ? 'HARD SUCCESS' : 'SUCCESS';
                    showStyledAlert(`✅ CON Roll: ${result.roll} vs ${con} - ${successType}!\n\nHeal 1D3 = ${healing} HP\nMajor Wound remains (need Extreme to clear).`, 'success');
                    sendKeeperChat(`✅ ${charName} passed weekly healing (${result.roll} vs ${con}) - heals ${healing} HP. Major Wound remains.`);
                }
                resolve();
            } catch (error) {
                modal.remove();
                showStyledAlert('Error rolling CON check. Please try again or roll manually.', 'error');
                resolve();
            }
        };

        closeBtn.onclick = () => {
            modal.remove();
            resolve();
        };

        modal.onclick = (e) => {
            if (e.target === modal) {
                modal.remove();
                resolve();
            }
        };
    });

}



// Make functions globally accessible

window.roll7eSurvivalCheck = roll7eSurvivalCheck;

window.roll7eWeeklyHealing = roll7eWeeklyHealing;



// Custom skill slot indices available in the HTML

const CUSTOM_SKILL_INDICES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14];



// Find a custom skill by name

function findCustomSkillByName(skillName) {

    for (const i of CUSTOM_SKILL_INDICES) {

        const nameField = document.getElementById(`skill_custom${i}_name`);

        if (nameField && nameField.value.trim().toLowerCase() === skillName.toLowerCase()) {

            return i;

        }

    }

    return -1;

}



// Find or create a custom skill for a weapon skill type (e.g., "Bow")

// Returns the custom skill slot number, or -1 if no slots available

function findOrCreateCustomSkill(skillName, baseChance) {

    // First check if custom skill already exists

    let slot = findCustomSkillByName(skillName);

    if (slot !== -1) {

        return slot;

    }



    // Find an empty custom skill slot

    for (const i of CUSTOM_SKILL_INDICES) {

        const nameField = document.getElementById(`skill_custom${i}_name`);

        if (nameField && !nameField.value.trim()) {

            // Found empty slot - create the skill

            const defaultField = document.getElementById(`skill_custom${i}_default`);

            const valueField = document.getElementById(`skill_custom${i}`);



            nameField.value = skillName;

            if (defaultField) defaultField.value = baseChance || '';

            if (valueField) valueField.value = baseChance || '';



            // Trigger change events for auto-save

            nameField.dispatchEvent(new Event('change', { bubbles: true }));

            if (valueField) valueField.dispatchEvent(new Event('change', { bubbles: true }));



            return i;

        }

    }



    // No empty slots available

    return -1;

}



// Get the custom skill value for a given skill name

function getCustomSkillValue(skillName) {

    const slot = findCustomSkillByName(skillName);

    if (slot === -1) return null;



    const valueField = document.getElementById(`skill_custom${slot}`);

    return valueField ? valueField.value : null;

}



// Find an existing weapon by name (excluding the specified weapon number)

function findExistingWeaponByName(weaponName, excludeWeaponNumber) {

    for (let i = 1; i <= 6; i++) {

        if (i === parseInt(excludeWeaponNumber)) continue;

        const nameField = document.getElementById(`weapon${i}_name`) || document.getElementById(`modern_weapon${i}_name`);

        if (nameField && nameField.value.trim().toLowerCase() === weaponName.toLowerCase()) {

            return i;

        }

    }

    return -1;

}



// Transfer custom skill to weapon and delete the custom skill

function transferCustomSkillToWeapon(customSkillSlot, weaponNumber) {

    const customNameField = document.getElementById(`skill_custom${customSkillSlot}_name`);

    const customValueField = document.getElementById(`skill_custom${customSkillSlot}`);

    const customCheckbox = document.getElementById(`check_custom${customSkillSlot}`);



    const attackField = document.getElementById(`weapon${weaponNumber}_attack`) || document.getElementById(`modern_weapon${weaponNumber}_attack`);

    const weaponCheckbox = document.getElementById(`check_weapon${weaponNumber}`);



    // Store name before clearing

    const skillName = customNameField?.value || 'Unknown';



    // Transfer skill value

    if (customValueField && attackField) {

        attackField.value = customValueField.value;

    }



    // Transfer XP checkbox

    if (customCheckbox && weaponCheckbox) {

        weaponCheckbox.checked = customCheckbox.checked;

    }



    // Clear the custom skill slot

    if (customNameField) customNameField.value = '';

    if (customValueField) customValueField.value = '';

    const customDefaultField = document.getElementById(`skill_custom${customSkillSlot}_default`);

    if (customDefaultField) customDefaultField.value = '';

    if (customCheckbox) customCheckbox.checked = false;

}



// Share weapon skill between two weapons of the same type

function shareWeaponSkill(sourceWeaponNumber, targetWeaponNumber) {

    const sourceAttackField = document.getElementById(`weapon${sourceWeaponNumber}_attack`) || document.getElementById(`modern_weapon${sourceWeaponNumber}_attack`);

    const sourceCheckbox = document.getElementById(`check_weapon${sourceWeaponNumber}`);



    const targetAttackField = document.getElementById(`weapon${targetWeaponNumber}_attack`) || document.getElementById(`modern_weapon${targetWeaponNumber}_attack`);

    const targetCheckbox = document.getElementById(`check_weapon${targetWeaponNumber}`);



    // Copy skill value

    if (sourceAttackField && targetAttackField) {

        targetAttackField.value = sourceAttackField.value;

    }



    // Copy XP checkbox

    if (sourceCheckbox && targetCheckbox) {

        targetCheckbox.checked = sourceCheckbox.checked;

    }

}



// Auto-fill weapon stats when a weapon from the database is selected

async function handleWeaponSelection(weaponNumber) {

    // Get nameField (don't check visibility - we need it to determine weapon selection)

    let nameField = document.getElementById(`weapon${weaponNumber}_name`);

    if (!nameField) {

        nameField = document.getElementById(`modern_weapon${weaponNumber}_name`);

    }

    if (!nameField) return;

    // Self-healing: If flags are true but user is entering a new value (not 'delete'), assume stale and clear.

    const valLower = (nameField.value || '').toLowerCase();

    const isDeleteCmd = valLower.includes('delete');



    if (nameField.dataset.deleteInProgress === 'true') {

        if (!isDeleteCmd) {

            nameField.dataset.deleteInProgress = 'false';

        } else {

            return;

        }

    }



    if (nameField.dataset.handlingSelection === 'true') {

        // If we are here, a new event fired. If the previous one was stuck, we should proceed.

        // But we must be careful not to race with an active async delete.

        // If delete is NOT in progress (checked above), then handlingSelection is likely just stale from a fast click or error.

        nameField.dataset.handlingSelection = 'false';

    }



    nameField.dataset.handlingSelection = 'true';



    const weaponName = nameField.value.trim();

    const prevWeaponName = nameField.dataset.prevWeaponName || '';

    const lowerNamePrecheck = weaponName.toLowerCase();



    // If a previous delete was cancelled, restore the old name once and exit

    if (nameField.dataset.deleteCancelled === 'true' && lowerNamePrecheck.includes('delete')) {

        nameField.value = prevWeaponName;

        nameField.dataset.deleteCancelled = 'false';

        nameField.dataset.handlingSelection = 'false';

        return;

    }



    // Special "Delete" option in the datalist to clear the row

    const lowerName = weaponName.toLowerCase();

    const isDeleteSelection =

        lowerName === 'delete' ||

        lowerName.endsWith('(delete)') ||

        lowerName.endsWith(' delete');

    if (isDeleteSelection) {

        nameField.dataset.suppressBlur = 'true';

        nameField.dataset.deleteInProgress = 'true';

        let deleted = false;

        try {

            deleted = await clearWeaponLine(weaponNumber, {

                skipTransfer: true,

                confirmMessageOverride: 'Delete weapon row?'

            });

        } catch (err) {

            // Treat as not deleted if error occurs

            deleted = false;

        } finally {

            // Check current value state to decide restoration

            if (deleted === false) {

                const restored = prevWeaponName.replace(/\s+\(?delete\)?$/i, '');

                nameField.value = restored;

                nameField.dataset.prevWeaponName = restored;

                nameField.dataset.deleteCancelled = 'true';

            } else {

                // Update prev name to new value (likely empty/next row)

                nameField.dataset.prevWeaponName = nameField.value;

            }



            // Always reset flags

            nameField.dataset.deleteInProgress = 'false';

            nameField.dataset.handlingSelection = 'false';



            // Force-close dropdown

            nameField.dataset.suppressBlur = 'true';

            setTimeout(() => {

                nameField.blur();

                nameField.dataset.suppressBlur = 'false';

            }, 500);

        }

        return;

    }



    // Auto-blur after selection to close the datalist dropdown (delay to prevent reopen)

    // Force-close the dropdown shortly after selection to prevent reopen bounce

    nameField.dataset.suppressBlur = 'true';

    setTimeout(() => {

        nameField.blur();

        nameField.dataset.suppressBlur = 'false';

    }, 500);



    nameField.dataset.handlingSelection = 'false';



    // Get the appropriate weapon database for the current system

    const currentWeaponDB = getWeaponDatabase();

    let weaponData = currentWeaponDB[weaponName];

    let actualWeaponName = weaponName; // Track the full weapon name for data attribute



    // Case-insensitive fallback if exact match not found

    if (!weaponData) {

        const lowerName = weaponName.toLowerCase();

        const matchingKey = Object.keys(currentWeaponDB).find(k => k.toLowerCase() === lowerName);

        if (matchingKey) {

            weaponData = currentWeaponDB[matchingKey];

            actualWeaponName = matchingKey;

        }

    }


    // Also check for short name match (5e-1920s uses short names)
    if (!weaponData && document.body.classList.contains('system-coc-5e-1920s')) {
        const shortNameMatch = findWeaponByShortName(weaponName);
        if (shortNameMatch) {
            weaponData = shortNameMatch.data;
            actualWeaponName = shortNameMatch.fullName;
        }
    }



    if (weaponData) {

        // For 5e-1920s, use short name for display but store full name for lookups
        if (document.body.classList.contains('system-coc-5e-1920s') && weaponData.shortName) {
            nameField.dataset.fullWeaponName = actualWeaponName;
            nameField.value = weaponData.shortName;
        }

        // Check if a custom skill exists for this weapon

        const customSkillSlot = findCustomSkillByName(weaponName);



        if (customSkillSlot !== -1) {

            // Transfer skill from custom skill to weapon

            transferCustomSkillToWeapon(customSkillSlot, weaponNumber);

        } else {

            // Check if another weapon of the same type exists and share its skill

            const existingWeaponNumber = findExistingWeaponByName(weaponName, weaponNumber);

            if (existingWeaponNumber !== -1) {

                shareWeaponSkill(existingWeaponNumber, weaponNumber);

            }

        }



        // Fill in the weapon stats

        let damageField = document.getElementById(`weapon${weaponNumber}_damage`);

        if (!damageField) {

            damageField = document.getElementById(`modern_weapon${weaponNumber}_damage`);

        }



        let attackField = document.getElementById(`weapon${weaponNumber}_attack`);

        if (!attackField) {

            attackField = document.getElementById(`modern_weapon${weaponNumber}_attack`);

        }



        let hpField = document.getElementById(`weapon${weaponNumber}_hp`);

        if (!hpField) {

            hpField = document.getElementById(`modern_weapon${weaponNumber}_hp`);

        }



        let impaleField = document.getElementById(`weapon${weaponNumber}_impale`);

        if (!impaleField) {

            impaleField = document.getElementById(`modern_weapon${weaponNumber}_impale`);

        }



        let shotsField = document.getElementById(`weapon${weaponNumber}_shots`);

        if (!shotsField) {

            shotsField = document.getElementById(`modern_weapon${weaponNumber}_shots`);

        }



        // Check if we're using 7e weapon format

        const using7e = is7eSystem() && weaponData.skill;



        // Always populate damage when selecting a weapon from database

        if (damageField) {

            damageField.value = weaponData.damage;

            if (document.body.classList.contains('json-sheet') && weaponNumber <= 9) {

                damageField.dataset.baseDamage1990s = weaponData.damage;

            }

        }



        // Don't overwrite attack if it was transferred from custom skill or shared

        const currentAttack = attackField?.value?.trim();



        // Special handling for weapons that use custom skills (Bow, Garrote, etc.)

        // This needs to run before the attack value check so visibility updates work

        if (using7e && weaponData.skill === 'Firearms (Bow)') {

            // Find or create a "Bow" custom skill with base 15

            const bowSlot = findOrCreateCustomSkill('Bow', 15);

            if (bowSlot !== -1) {

                if (attackField && !currentAttack) {

                    const bowValueField = document.getElementById(`skill_custom${bowSlot}`);

                    attackField.value = bowValueField?.value || '15';

                }

            } else if (attackField) {

                attackField.value = '15'; // No slots available - use base chance

            }

        } else if (using7e && weaponData.skill === 'Fighting (Garrote)') {

            // Find or create a "Garrote" custom skill with base 15

            const garroteSlot = findOrCreateCustomSkill('Garrote', 15);

            if (garroteSlot !== -1) {

                if (attackField && !currentAttack) {

                    const garroteValueField = document.getElementById(`skill_custom${garroteSlot}`);

                    attackField.value = garroteValueField?.value || '15';

                }

            } else if (attackField) {

                attackField.value = '15'; // No slots available - use base chance

            }

        } else if (using7e && weaponData.skill === 'Fighting (Axe)') {

            // Find or create an "Axe" custom skill with base 15

            const axeSlot = findOrCreateCustomSkill('Axe', 15);

            if (axeSlot !== -1) {

                if (attackField && !currentAttack) {

                    const axeValueField = document.getElementById(`skill_custom${axeSlot}`);

                    attackField.value = axeValueField?.value || '15';

                }

            } else if (attackField) {

                attackField.value = '15'; // No slots available - use base chance

            }

        } else if (using7e && weaponData.skill === 'Fighting (Flail)') {

            // Find or create a "Flail" custom skill with base 10

            const flailSlot = findOrCreateCustomSkill('Flail', 10);

            if (flailSlot !== -1) {

                if (attackField && !currentAttack) {

                    const flailValueField = document.getElementById(`skill_custom${flailSlot}`);

                    attackField.value = flailValueField?.value || '10';

                }

            } else if (attackField) {

                attackField.value = '10'; // No slots available - use base chance

            }

        } else if (using7e && weaponData.skill === 'Fighting (Spear)') {

            // Find or create a "Spear" custom skill with base 20

            const spearSlot = findOrCreateCustomSkill('Spear', 20);

            if (spearSlot !== -1) {

                if (attackField && !currentAttack) {

                    const spearValueField = document.getElementById(`skill_custom${spearSlot}`);

                    attackField.value = spearValueField?.value || '20';

                }

            } else if (attackField) {

                attackField.value = '20'; // No slots available - use base chance

            }

        } else if (using7e && weaponData.skill === 'Fighting (Sword)') {

            // Find or create a "Sword" custom skill with base 20

            const swordSlot = findOrCreateCustomSkill('Sword', 20);

            if (swordSlot !== -1) {

                if (attackField && !currentAttack) {

                    const swordValueField = document.getElementById(`skill_custom${swordSlot}`);

                    attackField.value = swordValueField?.value || '20';

                }

            } else if (attackField) {

                attackField.value = '20'; // No slots available - use base chance

            }

        } else if (using7e && weaponData.skill === 'Firearms (SMG)') {

            // Find or create a "SMG" custom skill with base 15

            const smgSlot = findOrCreateCustomSkill('SMG', 15);

            if (smgSlot !== -1) {

                if (attackField && !currentAttack) {

                    const smgValueField = document.getElementById(`skill_custom${smgSlot}`);

                    attackField.value = smgValueField?.value || '15';

                }

            } else if (attackField) {

                attackField.value = '15'; // No slots available - use base chance

            }

        } else if (using7e && weaponData.skill === 'Firearms (MG)') {

            // Find or create a "MG" custom skill with base 10

            const mgSlot = findOrCreateCustomSkill('MG', 10);

            if (mgSlot !== -1) {

                if (attackField && !currentAttack) {

                    const mgValueField = document.getElementById(`skill_custom${mgSlot}`);

                    attackField.value = mgValueField?.value || '10';

                }

            } else if (attackField) {

                attackField.value = '10'; // No slots available - use base chance

            }

        } else if (using7e && weaponData.skill === 'Firearms (Heavy)') {

            // Find or create a "Heavy Wpn." custom skill with base 10

            const heavySlot = findOrCreateCustomSkill('Heavy Wpn.', 10);

            if (heavySlot !== -1) {

                if (attackField && !currentAttack) {

                    const heavyValueField = document.getElementById(`skill_custom${heavySlot}`);

                    attackField.value = heavyValueField?.value || '10';

                }

            } else if (attackField) {

                attackField.value = '10'; // No slots available - use base chance

            }

        } else if (using7e && weaponData.skill === 'Demolitions') {

            // Find or create a "Demolitions" custom skill with base 1

            const demoSlot = findOrCreateCustomSkill('Demolitions', 1);

            if (demoSlot !== -1) {

                if (attackField && !currentAttack) {

                    const demoValueField = document.getElementById(`skill_custom${demoSlot}`);

                    attackField.value = demoValueField?.value || '1';

                }

            } else if (attackField) {

                attackField.value = '1'; // No slots available - use base chance

            }

        } else if (using7e && weaponData.skill === 'Artillery') {

            // Find or create an "Artillery" custom skill with base 1

            const artSlot = findOrCreateCustomSkill('Artillery', 1);

            if (artSlot !== -1) {

                if (attackField && !currentAttack) {

                    const artValueField = document.getElementById(`skill_custom${artSlot}`);

                    attackField.value = artValueField?.value || '1';

                }

            } else if (attackField) {

                attackField.value = '1'; // No slots available - use base chance

            }

        } else if (using7e && weaponData.skill === 'Firearms (Flamethrower)') {

            // Find or create a "Flamethrower" custom skill with base 10

            const ftSlot = findOrCreateCustomSkill('Flamethrower', 10);

            if (ftSlot !== -1) {

                if (attackField && !currentAttack) {

                    const ftValueField = document.getElementById(`skill_custom${ftSlot}`);

                    attackField.value = ftValueField?.value || '10';

                }

            } else if (attackField) {

                attackField.value = '10'; // No slots available - use base chance

            }

        } else if (attackField) {

            // For 7e, get skill value from the corresponding skill field (only if attack is empty)

            if (using7e && !currentAttack) {

                // Map weapon skill to skill field ID

                const skillToFieldMap = {

                    'Firearms (Handgun)': 'skill_handgun',

                    'Firearms (Rifle/Shotgun)': 'skill_rifle',

                    'Firearms (Rifle)': 'skill_rifle',

                    'Firearms (Shotgun)': 'skill_rifle',

                    'Fighting (Brawl)': 'skill_fighting',

                    'Throw': 'skill_throw',

                    'Electrical Repair': 'skill_electricalRepair',

                    'Mechanical Repair': 'skill_mechanicalRepair',

                    'Heavy Weapons': 'skill_heavyWeapons',

                    'Machine Gun': 'skill_machineGun',

                    'Artillery': 'skill_artillery',

                    'Demolitions': 'skill_demolitions',

                    'Flamethrower': 'skill_flamethrower'

                };



                let skillFieldId = skillToFieldMap[weaponData.skill];



                // For 7e-1920, try skill_fighting_dup if skill_fighting doesn't have a value

                if (skillFieldId === 'skill_fighting' && document.body.classList.contains('system-coc-7e-1920')) {

                    const mainFightingField = document.getElementById('skill_fighting');

                    const dupFightingField = document.getElementById('skill_fighting_dup');

                    if (dupFightingField && dupFightingField.value && (!mainFightingField || !mainFightingField.value)) {

                        skillFieldId = 'skill_fighting_dup';

                    }

                }



                if (skillFieldId) {

                    const skillField = document.getElementById(skillFieldId);

                    if (skillField && skillField.value) {

                        attackField.value = skillField.value;

                    } else {

                        // Fallback to base chance from ruleset if available

                        let baseChance = '';

                        // Try getSkillBaseValue first (handles various skill name formats)

                        if (window.getSkillBaseValue) {

                            baseChance = window.getSkillBaseValue(weaponData.skill);

                        }

                        // Fallback to ruleset.getSkillBaseChance

                        if (!baseChance && window.ruleset?.getSkillBaseChance) {

                            baseChance = window.ruleset.getSkillBaseChance(weaponData.skill);

                        }

                        attackField.value = baseChance ? String(baseChance) : '';

                    }

                } else {

                    // No mapping found, try to get base chance from weapon skill name directly

                    let baseChance = '';

                    if (weaponData.skill && window.getSkillBaseValue) {

                        baseChance = window.getSkillBaseValue(weaponData.skill);

                    }

                    if (!baseChance && weaponData.skill && window.ruleset?.getSkillBaseChance) {

                        baseChance = window.ruleset.getSkillBaseChance(weaponData.skill);

                    }

                    attackField.value = baseChance ? String(baseChance) : '';

                }

            } else if (!using7e) {

                // 1990s/4e: ALWAYS use skill value if weapon has a linked skill

                let attackFromSkill = '';

                let skillBaseChance = '';

                let mappedSlug = '';



                // FIRST: Try direct weapon name to skill field mapping (most accurate for 1990s)

                // This handles cases where multiple weapon types share the same database skill

                // (e.g., Blackjack and Small Club both use 'Fighting (Brawl)' but map to different skills)

                const directSkillFieldId = WEAPON_NAME_TO_SKILL_FIELD_1990S[weaponName];

                if (directSkillFieldId) {

                    const directSkillField = document.getElementById(directSkillFieldId);

                    if (directSkillField && directSkillField.value) {

                        attackFromSkill = directSkillField.value;

                    }

                    // Extract the slug for XP checkbox mirroring

                    mappedSlug = directSkillFieldId.replace('skill_', '');



                    // Get base chance based on the weapon's database skill

                    if (weaponData.skill) {

                        let skillName = weaponData.skill.trim();

                        const parenMatch = skillName.match(/\(([^)]+)\)/);

                        if (parenMatch) {

                            skillName = parenMatch[1].trim();

                        }

                        const skillBaseChances = {

                            'Handgun': 20, 'Rifle': 25, 'Shotgun': 30, 'SMG': 15, 'MG': 10,

                            'Sword': 15, 'Sabre': 15, 'Knife': 25, 'Axe': 20, 'Club': 25,

                            'Throw': 25, 'Brawl': 25, 'Spear': 20, 'Whip': 5, 'Garrote': 15,

                            'Chainsaw': 10, 'Bow': 15, 'Blackjack': 25

                        };

                        skillBaseChance = skillBaseChances[skillName] || '';

                    }

                } else if (weaponData.skill) {

                    // FALLBACK: Use skill extraction for weapons not in direct mapping

                    // (mainly firearms and other weapons that follow consistent naming)

                    let skillName = weaponData.skill.trim();



                    // Extract sub-skill from parenthetical format: 'Fighting (Sword)' -> 'Sword'

                    // Also handles: 'Firearms (Handgun)' -> 'Handgun'

                    const parenMatch = skillName.match(/\(([^)]+)\)/);

                    if (parenMatch) {

                        skillName = parenMatch[1].trim();

                    }



                    const slug = skillName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/_+$/, '');



                    // Handle special case mappings where slug doesn't match field ID

                    // NOTE: 'brawl' is NOT mapped here - use WEAPON_NAME_TO_SKILL_FIELD_1990S instead

                    const skillSlugMappings = {

                        'submachine_gun': 'smg',

                        'machine_gun': 'machineGun',

                        'electrical_repair': 'electricalRepair',

                        'sword': 'sword',

                        'sabre': 'sabre',

                        'axe': 'axe',

                        'knife': 'knife',

                        'handgun': 'handgun',

                        'rifle': 'rifle',

                        'shotgun': 'shotgun',

                        'smg': 'smg',

                        'throw': 'throw'

                    };

                    mappedSlug = skillSlugMappings[slug] || slug;

                    const skillField = document.getElementById(`skill_${mappedSlug}`);

                    if (skillField && skillField.value) {

                        attackFromSkill = skillField.value;

                    }



                    // Get base chance for the skill as fallback

                    const skillBaseChances = {

                        'Handgun': 20, 'Rifle': 25, 'Shotgun': 30, 'SMG': 15, 'MG': 10,

                        'Sword': 15, 'Sabre': 15, 'Knife': 25, 'Axe': 20, 'Club': 25,

                        'Throw': 25, 'Brawl': 25, 'Spear': 20, 'Whip': 5, 'Garrote': 15,

                        'Chainsaw': 10, 'Bow': 15, 'Blackjack': 25

                    };

                    skillBaseChance = skillBaseChances[skillName] || '';

                }



                // Mirror skill XP checkbox to weapon XP checkbox if present

                if (mappedSlug) {

                    const skillCheck = document.getElementById(`check_${mappedSlug}`);

                    const weaponCheck = document.getElementById(`check_weapon${weaponNumber}`);

                    if (skillCheck && weaponCheck) {

                        weaponCheck.checked = skillCheck.checked;

                    }

                }

                // Special handling for Mace Spray: attack = DEX×5

                if (weaponName === 'Mace Spray' && (document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s'))) {

                    const dexField = document.getElementById('dex');

                    const dexValue = parseInt(dexField?.value) || 0;

                    attackField.value = dexValue > 0 ? `${dexValue * 5}` : '0';

                } else {

                    // Calculate new skill value for 1990s/4e/Cthulhu Now

                    const newSkillValue = String(attackFromSkill || skillBaseChance || weaponData.attack || '');



                    // Normalize values for comparison (remove % signs, convert to numbers)

                    const currentNum = parseInt(String(currentAttack).replace('%', '')) || 0;

                    const newNum = parseInt(newSkillValue.replace('%', '')) || 0;



                    // If there's an existing attack value that differs from new skill value, ask user

                    if (currentAttack && newSkillValue && currentNum > 0 && newNum > 0 && currentNum !== newNum) {

                        const keepCurrent = await showCustomConfirm(

                            `The current attack value is ${currentAttack}.\n\nThe new weapon type uses skill value ${newSkillValue}.\n\nKeep current value (${currentAttack})?`,

                            {

                                title: 'Weapon Skill Change',

                                type: 'info',

                                icon: '⚔️',

                                confirmText: `Keep ${currentAttack}`,

                                cancelText: `Use ${newSkillValue}`

                            }

                        );

                        if (!keepCurrent) {

                            attackField.value = newSkillValue;

                        }

                        // If keepCurrent is true, we don't change the attack field value

                    } else {

                        // No existing value or values are the same - just set it

                        attackField.value = newSkillValue;

                    }

                }

            }

        }



        // HP field - 7e doesn't have this, 4e does

        // Populate weapon HP (4e/1990s only). If missing, fall back to a simple per-skill default.

        if (hpField) {

            const defaultHpBySkill = (skill) => {

                // Extract skill name from parenthetical format: 'Firearms (Handgun)' -> 'Handgun'

                let extractedSkill = skill;

                if (skill) {

                    const parenMatch = skill.match(/\(([^)]+)\)/);

                    if (parenMatch) {

                        extractedSkill = parenMatch[1].trim();

                    }

                }

                switch (extractedSkill) {

                    case 'Handgun':

                        return '8';

                    case 'Rifle':

                    case 'Assault Rifle':

                    case 'MG':

                    case 'Machine Gun':

                        return '12';

                    case 'Shotgun':

                    case 'SMG':

                    case 'Submachine Gun':

                        return '10';

                    default:

                        return '';

                }

            };

            const hpVal = using7e ? '' : (weaponData.hp || defaultHpBySkill(weaponData.skill));

            hpField.value = hpVal;

        }



        if (impaleField) {

            if (using7e) {

                // 7e uses boolean impaling flag - show "Yes" or "-"

                impaleField.value = weaponData.impaling ? 'Yes' : '-';

                impaleField.dataset.isImpaling = weaponData.impaling ? 'true' : 'false';

            } else {

                // 1990s/4e: Check for impale field or derive from impaling boolean

                // Rulesets database uses impaling (boolean), equipment uses impale (string)

                let impaleVal = weaponData.impale;

                if (impaleVal === undefined && weaponData.impaling !== undefined) {

                    // Calculate impale as half of attack value for impaling weapons

                    impaleVal = weaponData.impaling ? Math.floor((parseInt(attackField?.value) || 0) / 2) || '-' : '-';

                }

                impaleField.value = impaleVal || '-';

                // Mark if this is an impaling weapon for future updates

                if (impaleVal !== '-' && impaleVal !== undefined) {

                    impaleField.dataset.isImpaling = 'true';

                } else if (weaponData.impaling === true) {

                    impaleField.dataset.isImpaling = 'true';

                } else {

                    impaleField.dataset.isImpaling = 'false';

                }

            }

        }



        // Fill shots field (for firearms) or clear it (for melee weapons)

        if (shotsField) {

            // 7e uses 'mag' field, 4e uses 'shots'

            // 1990s/1890s weapons 11-19 use ammo value for shots field

            // Rulesets database uses 'mag', equipment uses 'ammo'/'shots'

            if (!using7e && document.body.classList.contains('json-sheet') && weaponNumber >= 11 && weaponNumber <= 19) {

                shotsField.value = weaponData.ammo || weaponData.shots || weaponData.mag || '';

            } else {

                shotsField.value = using7e ? (weaponData.mag || '') : (weaponData.shots || weaponData.mag || '');

            }

        }



        // Ammo field - for 7e, fill with mag value; for 4e/1990s, use ammo if provided

        let ammoField = document.getElementById(`weapon${weaponNumber}_ammo`);

        if (!ammoField) {

            ammoField = document.getElementById(`modern_weapon${weaponNumber}_ammo`);

        }

        if (ammoField) {

            const ammoValue = using7e ? (weaponData.mag || '') : (weaponData.ammo || weaponData.mag || '');

            ammoField.value = ammoValue;

        }



        // Fill or clear 7e-specific fields (range, attacks, malf)

        let rangeField = document.getElementById(`weapon${weaponNumber}_range`);

        if (!rangeField) {

            rangeField = document.getElementById(`modern_weapon${weaponNumber}_range`);

        }



        let attacksField = document.getElementById(`weapon${weaponNumber}_attacks`);

        if (!attacksField) {

            attacksField = document.getElementById(`modern_weapon${weaponNumber}_attacks`);

        }



        let malfField = document.getElementById(`weapon${weaponNumber}_malf`);

        if (!malfField) {

            malfField = document.getElementById(`modern_weapon${weaponNumber}_malf`);

        }



        // Add damage bonus automatically for hand-to-hand rows (1990s/1890s)

        if (document.body.classList.contains('json-sheet') && weaponNumber <= 9) {

            applyDamageBonusToHandWeapon(weaponNumber);

        }



        // Special handling for 1990s/1890s weapons with DEX-based range

        if (rangeField) {

            if (document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s')) {

                const dexField = document.getElementById('dex');

                const dexValue = parseInt(dexField?.value) || 0;

                if (weaponName === 'Taser Dart') {

                    // Taser Dart: range = DEX ft (max 14)

                    const taserRange = Math.min(dexValue, 14);

                    rangeField.value = taserRange > 0 ? `${taserRange} ft` : '0 ft';

                } else if (weaponName === 'Mace Spray') {

                    // Mace Spray: range = DEX/2 ft

                    const maceRange = Math.floor(dexValue / 2);

                    rangeField.value = maceRange > 0 ? `${maceRange} ft` : '0 ft';

                } else {

                    rangeField.value = weaponData.range || '';

                }

            } else {

                rangeField.value = weaponData.range || '';

            }

        }

        // 7e uses 'usesPerRound', 4e uses 'attacks'/'shots'

        // Rulesets database uses 'usesPerRound' for all systems

        if (attacksField) {

            const attacksValue = using7e ? (weaponData.usesPerRound || '') : (weaponData.attacks || weaponData.usesPerRound || weaponData.shots || '');

            attacksField.value = attacksValue;

        }

        // 7e uses 'malfunction', 4e uses 'malf'

        // Rulesets database uses 'malfunction' for all systems

        if (malfField) {

            const malfValue = using7e ? (weaponData.malfunction || '') : (weaponData.malf || weaponData.malfunction || '');

            malfField.value = malfValue;

        }



        // Calculate half/fifth values for 7e

        handleAttackChange(weaponNumber);



        // Update weapon checkbox visibility for 7e skill-based XP

        updateWeaponCheckboxVisibility(weaponNumber);



        // Store the weapon skill in data attribute for sync purposes

        // 7e systems: all weapons (1-5 for 7e-1920, 1-6 for 7e-modern)

        // 1990s: weapons 5-9 and 11-19

        if (using7e) {

            // For all 7e systems, store weapon skill for sync

            if (attackField && weaponData.skill) {

                attackField.dataset.weaponSkill = weaponData.skill;

            }

        } else if ((weaponNumber >= 5 && weaponNumber <= 9) || (weaponNumber >= 11 && weaponNumber <= 19)) {

            // For 1990s, only weapons 5-9 and 11-19

            if (attackField && weaponData.skill) {

                attackField.dataset.weaponSkill = weaponData.skill;

            }

        }



        // Trigger auto-save

        autoSave();



        // Update tooltips for this weapon's fields

        if (attackField) attackField.title = nameField.value || `Weapon ${weaponNumber}`;

        if (damageField) damageField.title = `${nameField.value || 'Weapon'} - Double-click to roll damage`;



        let halfField = document.getElementById(`weapon${weaponNumber}_half`);

        if (halfField && halfField.offsetParent === null) halfField = null;

        if (!halfField) {

            halfField = document.getElementById(`modern_weapon${weaponNumber}_half`);

            if (halfField && halfField.offsetParent === null) halfField = null;

        }



        let fifthField = document.getElementById(`weapon${weaponNumber}_fifth`);

        if (fifthField && fifthField.offsetParent === null) fifthField = null;

        if (!fifthField) {

            fifthField = document.getElementById(`modern_weapon${weaponNumber}_fifth`);

            if (fifthField && fifthField.offsetParent === null) fifthField = null;

        }



        if (halfField) halfField.title = `${nameField.value || 'Weapon'} - Half`;

        if (fifthField) fifthField.title = `${nameField.value || 'Weapon'} - Fifth`;

    }



    // Always update checkbox visibility when weapon selection changes

    updateWeaponCheckboxVisibility(weaponNumber);

}



// Sync weapon attack value to skill and other weapons (7e only)

function syncWeaponToSkillAndOtherWeapons(weaponNumber, attackValue) {

    if (!is7eSystem()) return;



    // Get weapon name

    let weaponNameField = document.getElementById(`weapon${weaponNumber}_name`);

    if (!weaponNameField) weaponNameField = document.getElementById(`modern_weapon${weaponNumber}_name`);

    if (!weaponNameField) return;



    const weaponName = weaponNameField.value.trim();

    if (!weaponName) return;



    // Get weapon data from database

    const weaponDb = getWeaponDatabase();

    if (!weaponDb || Object.keys(weaponDb).length === 0) return;



    const weaponData = weaponDb[weaponName];

    if (!weaponData || !weaponData.skill) return;



    const weaponSkill = weaponData.skill;



    // Find the corresponding skill field

    let skillFieldId = null;

    let isCustomSkill = false;



    // Check standard skill fields

    for (const [fieldId, skillNames] of Object.entries(SKILL_FIELD_TO_WEAPON_SKILL)) {

        if (skillNames.includes(weaponSkill)) {

            skillFieldId = fieldId;

            break;

        }

    }



    // If not found in standard skills, check custom skills

    if (!skillFieldId) {

        for (const [customSkillName, customWeaponSkill] of Object.entries(CUSTOM_SKILL_TO_WEAPON_SKILL)) {

            if (customWeaponSkill === weaponSkill) {

                // Find the custom skill slot with this name

                for (let i = 0; i < 20; i++) {

                    const customNameField = document.getElementById(`skill_custom${i}_name`);

                    if (customNameField && customNameField.value.trim() === customSkillName) {

                        skillFieldId = `skill_custom${i}`;

                        isCustomSkill = true;

                        break;

                    }

                }

                if (skillFieldId) break;

            }

        }

    }



    if (!skillFieldId) return;



    // Get the skill field

    const skillField = document.getElementById(skillFieldId);

    if (!skillField) return;



    // Update the skill field with the new attack value

    skillField.value = attackValue;



    // For coc-7e-1920: also update the duplicate fighting field to keep them in sync

    if (document.body.classList.contains('system-coc-7e-1920')) {

        if (skillFieldId === 'skill_fighting') {

            const dupField = document.getElementById('skill_fighting_dup');

            if (dupField) dupField.value = attackValue;

        } else if (skillFieldId === 'skill_fighting_dup') {

            const mainField = document.getElementById('skill_fighting');

            if (mainField) mainField.value = attackValue;

        }

    }



    // Mark all weapon attack fields as syncing to prevent recursion

    for (let i = 1; i <= 7; i++) {

        let attackField = document.getElementById(`weapon${i}_attack`);

        if (!attackField) attackField = document.getElementById(`modern_weapon${i}_attack`);

        if (attackField) attackField.dataset.syncInProgress = 'true';

    }



    // Sync the skill value to all other weapons using this skill

    if (isCustomSkill) {

        const customSkillName = skillField.previousElementSibling?.value?.trim() || '';

        if (customSkillName) {

            syncCustomSkillToWeapons(customSkillName, attackValue);

        }

    } else {

        syncSkillToWeapons(skillFieldId);

    }



    // Clear sync flags

    setTimeout(() => {

        for (let i = 1; i <= 7; i++) {

            let attackField = document.getElementById(`weapon${i}_attack`);

            if (!attackField) attackField = document.getElementById(`modern_weapon${i}_attack`);

            if (attackField) delete attackField.dataset.syncInProgress;

        }

    }, 100);

}



// Update impale value when attack/parry changes for impaling weapons

function handleAttackChange(weaponNumber) {

    let attackField = document.getElementById(`weapon${weaponNumber}_attack`);

    if (!attackField) {

        attackField = document.getElementById(`modern_weapon${weaponNumber}_attack`);

    }



    let impaleField = document.getElementById(`weapon${weaponNumber}_impale`);

    if (!impaleField) {

        impaleField = document.getElementById(`modern_weapon${weaponNumber}_impale`);

    }



    let halfField = document.getElementById(`weapon${weaponNumber}_half`);

    if (!halfField) {

        halfField = document.getElementById(`modern_weapon${weaponNumber}_half`);

    }



    let fifthField = document.getElementById(`weapon${weaponNumber}_fifth`);

    if (!fifthField) {

        fifthField = document.getElementById(`modern_weapon${weaponNumber}_fifth`);

    }



    if (!attackField) return;



    const attackValue = attackField.value.trim();

    // Extract numeric value from attack (may have math expressions)

    const hasMath = /[+\-*/]/.test(attackValue);



    let finalAttackValue;

    if (hasMath) {

        try {

            finalAttackValue = Math.round(eval(attackValue));

        } catch (e) {

            // Invalid expression, don't update

            return;

        }

    } else {

        const match = attackValue.match(/(\d+)/);

        if (match) {

            finalAttackValue = parseInt(match[1]);

        }

    }



    if (finalAttackValue && !isNaN(finalAttackValue)) {

        // Update half/fifth values for 7e (Hard/Extreme)

        if (halfField) {

            halfField.value = Math.floor(finalAttackValue / 2);

        }

        if (fifthField) {

            fifthField.value = Math.floor(finalAttackValue / 5);

        }



        // Check if this is an impaling weapon and update impale

        if (impaleField) {

            const isImpaling = impaleField.dataset.isImpaling === 'true';

            if (isImpaling) {

                // Calculate 20% of attack value (no % sign)

                const impaleValue = Math.round(finalAttackValue * 0.2);

                impaleField.value = impaleValue;

            }

        }

    }



    // For 7e systems, sync weapon attack value to skill and other weapons

    // Note: weapon1 is included in sync for coc-7e-1920 (unified weapon system)

    // For other 7e systems, weapon1 (Unarmed) only receives updates, doesn't send them

    const shouldSync = is7eSystem() && attackValue && !attackField.dataset.syncInProgress;

    const skipWeapon1 = !document.body.classList.contains('system-coc-7e-1920') && weaponNumber === 1;



    if (shouldSync && !skipWeapon1) {

        syncWeaponToSkillAndOtherWeapons(weaponNumber, attackValue);

    }



    // Trigger auto-save

    autoSave();

}



// Available weapon skills for context menu selection (1990s format)

// These match the skill names in the weapon database and 1990s skill fields

const WEAPON_SKILLS_HTH = [

    'Fist',

    'Kick',

    'Headbutt',

    'Grapple',

    'Brawl',

    'Martial Arts',

    'Club',

    'Blackjack',

    'Knife',

    'Sword',

    'Sabre',

    'Axe',

    'Spear',

    'Garrote',

    'Whip',

    'Chainsaw',

    'Throw',

    'Dodge',

    'DEX x5',

    'Electrical Repair'

];



const WEAPON_SKILLS_FIREARMS = [

    'Handgun',

    'Rifle',

    'Shotgun',

    'SMG',

    'Machine Gun',

    'Heavy Weapons',

    'Bow',

    'Throw',

    'Demolitions'

];



// Helper to get display name from skill (extracts from "Fighting (X)" or "Firearms (X)" format)

function getSkillDisplayName(skill) {

    const match = skill.match(/\(([^)]+)\)/);

    return match ? match[1] : skill;

}



// Show weapon skill selection context menu (integrated with roll options)

function showWeaponSkillContextMenu(e, weaponNumber) {

    e.preventDefault();

    e.stopPropagation();



    // Only for 1990s/1890s/5e-1920s systems
    if (!document.body.classList.contains('system-coc-1990s') &&
        !document.body.classList.contains('system-coc-5e-1890s') &&
        !document.body.classList.contains('system-coc-5e-1920s')) return;

    // 5e-1920s: weapons 1-9 and 11-19 (fixed weapons 1-4 also get context menu)
    // 1990s/1890s: weapons 5-9 and 11-19 only (1-4 are fixed without context menu)
    const is5e1920sCtx = document.body.classList.contains('system-coc-5e-1920s');
    if (!is5e1920sCtx && weaponNumber < 5) return;
    if (weaponNumber > 9 && weaponNumber < 11) return;
    if (weaponNumber > 19) return;



    const attackField = document.getElementById(`weapon${weaponNumber}_attack`);

    if (!attackField) return;



    // Get weapon name - check for fixed weapons first (weapons 1-4 have no name field)
    const fixedWeaponNamesCtx = {
        1: 'Fist/Punch',
        2: 'Head Butt',
        3: 'Kick',
        4: 'Grapple'
    };

    const weaponNameField = document.getElementById(`weapon${weaponNumber}_name`);

    // Use: full name from data attribute (5e-1920s short names) > field value > fixed name > fallback
    const fullNameFromAttr = weaponNameField && typeof getFullWeaponName === 'function' ? getFullWeaponName(weaponNameField) : '';
    const weaponName = fullNameFromAttr || weaponNameField?.value || (!weaponNameField && fixedWeaponNamesCtx[weaponNumber]) || `Weapon ${weaponNumber}`;

    let attackValue = parseInt(attackField.value) || 0;



    // Get current linked skill - first check explicit link, then try weapon database

    const weaponDb = window.getWeaponDatabase ? window.getWeaponDatabase() : {};

    let currentSkill = attackField.dataset.weaponSkill || '';

    let skillSource = currentSkill ? 'linked' : '';



    // If no explicit link, try to get skill from weapon database

    if (!currentSkill && weaponName) {

        const weaponData = weaponDb[weaponName];

        if (weaponData && weaponData.skill) {

            currentSkill = weaponData.skill;

            skillSource = 'database';

        }

    }



    // If attack value is 0 and there's a linked skill, try to get the skill's value or base chance

    if (attackValue === 0 && currentSkill) {

        const skillToFieldMap = {

            'Brawl': 'skill_club',

            'Club': 'skill_club',

            'Blackjack': 'skill_club',

            'Fist': 'skill_club',

            'Kick': 'skill_club',

            'Headbutt': 'skill_club',

            'Grapple': 'skill_club',

            'Sword': 'skill_sword',

            'Sabre': 'skill_sword',

            'Knife': 'skill_knife',

            'Axe': 'skill_axe',

            'Martial Arts': 'skill_martialArts',

            'Dodge': 'skill_dodge',

            'Throw': 'skill_throw',

            'Handgun': 'skill_handgun',

            'Rifle': 'skill_rifle',

            'Shotgun': 'skill_shotgun',

            'SMG': 'skill_smg',

            'Machine Gun': 'skill_machineGun',

            'Electrical Repair': 'skill_electricalRepair'

        };

        const skillFieldId = skillToFieldMap[currentSkill];

        if (skillFieldId) {

            const skillValueFromField = getSkillValueOrBaseChance1990s(skillFieldId, currentSkill);

            if (skillValueFromField) {

                attackValue = parseInt(skillValueFromField) || 0;

            }

        } else if (currentSkill === 'DEX x5') {

            const dexField = document.getElementById('dex');

            attackValue = (parseInt(dexField?.value) || 0) * 5;

        }

    }



    // Determine skill list based on weapon type.

    // Prefer the weapon's actual skill (from DB or explicit link) over slot number.

    let isFirearm = weaponNumber >= 11 && weaponNumber <= 19;



    const normalizeSkill = (skillStr) => (skillStr || '').toLowerCase();

    const currentSkillNorm = normalizeSkill(currentSkill);



    // If current skill clearly indicates firearms, force firearm list

    if (currentSkillNorm.includes('firearms') || WEAPON_SKILLS_FIREARMS.map(s => s.toLowerCase()).includes(currentSkillNorm)) {

        isFirearm = true;

    } else if (currentSkillNorm && WEAPON_SKILLS_HTH.map(s => s.toLowerCase()).includes(currentSkillNorm)) {

        isFirearm = false;

    } else if (weaponName && weaponDb[weaponName]?.skill) {

        const dbSkill = normalizeSkill(weaponDb[weaponName].skill);

        if (dbSkill.includes('firearms')) {

            isFirearm = true;

        } else if (dbSkill.includes('fighting') || dbSkill.includes('brawl')) {

            isFirearm = false;

        }

    }



    const skillList = isFirearm ? WEAPON_SKILLS_FIREARMS : WEAPON_SKILLS_HTH;



    // Get simplified display name for skill (e.g., "Firearms (Handgun)" -> "Handgun")

    const displaySkill = currentSkill ? getSkillDisplayName(currentSkill) : '';



    // Remove any existing context menu

    const existingMenu = document.getElementById('weapon-skill-context-menu');

    if (existingMenu) existingMenu.remove();

    const existingMenu2 = document.getElementById('skill-stat-context-menu');

    if (existingMenu2) existingMenu2.remove();



    // Create context menu

    const menu = document.createElement('div');

    menu.id = 'weapon-skill-context-menu';

    menu.style.cssText = `

        position: fixed;

        left: ${e.clientX}px;

        top: ${e.clientY}px;

        background: #2d2d2d;

        color: #e0e0e0;

        border: 1px solid #555;

        border-radius: 4px;

        box-shadow: 2px 2px 8px rgba(0,0,0,0.4);

        z-index: 200001;

        min-width: 220px;

        font-size: 14px;

        overflow: visible;

    `;



    // === Menu Header - shows weapon/skill name ===

    const menuHeader = document.createElement('div');

    menuHeader.style.cssText = `

        padding: 10px 12px;

        font-weight: bold;

        font-size: 15px;

        color: #fff;

        background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);

        border-bottom: 1px solid #555;

        text-align: center;

        letter-spacing: 0.5px;

    `;

    menuHeader.textContent = weaponName || displaySkill || 'Weapon Attack';

    menu.appendChild(menuHeader);



    // Helper to create menu option

    const createOption = (html, onClick, extraStyle = '') => {

        const option = document.createElement('div');

        option.innerHTML = html;

        option.style.cssText = `padding: 8px 12px; cursor: pointer; display: flex; align-items: center; gap: 8px; ${extraStyle}`;

        option.addEventListener('mouseover', () => option.style.background = '#444');

        option.addEventListener('mouseout', () => option.style.background = '');

        option.addEventListener('click', onClick);

        return option;

    };



    // Check if difficulty modifiers are enabled in house rules
    const houseRules = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};
    const use1990sDifficulty = houseRules.difficultyModifiers1990s === true;

    // 1. Roll option - show skill name if linked
    const skillDisplay = displaySkill ? ` <span style="color: #888; font-size: 12px;">[${displaySkill}]</span>` : '';

    if (use1990sDifficulty) {
        // Normal roll option (when difficulty is enabled)
        const normalRollOption = createOption(
            `🎲 <span>Normal (${attackValue}%)${skillDisplay}</span>`,
            () => {
                menu.remove();
                if (typeof window.rollDiceOnServer === 'function') {
                    window.rollDiceOnServer(`"${weaponName}"${attackValue}`);
                }
            },
            ''
        );
        menu.appendChild(normalRollOption);

        // 2. Difficulty submenu
        const difficultyRow = document.createElement('div');
        difficultyRow.style.cssText = 'position: relative; border-bottom: 1px solid #444;';

        const difficultyLabel = document.createElement('div');
        difficultyLabel.innerHTML = `<span>⚡ Difficulty</span><span style="float: right; color: #888;">▶</span>`;
        difficultyLabel.style.cssText = 'padding: 8px 12px; cursor: pointer;';

        let difficultySubmenu = null;
        const showDifficultySubmenu = () => {
            if (difficultySubmenu) return;

            difficultySubmenu = document.createElement('div');
            difficultySubmenu.style.cssText = `
                position: absolute;
                left: 100%;
                top: 0;
                background: #2d2d2d;
                color: #e0e0e0;
                border: 1px solid #555;
                border-radius: 4px;
                box-shadow: 2px 2px 8px rgba(0,0,0,0.4);
                z-index: 200001;
                min-width: 200px;
            `;

            // Calculate Super Easy target based on skill value
            const getSuperEasyTarget = (skillVal) => {
                if (skillVal < 22.5) return 95;
                if (skillVal < 42.5) return 96;
                if (skillVal < 57.5) return 97;
                if (skillVal < 77.5) return 98;
                return 99;
            };

            const difficulties = [
                { label: 'Super Easy', multiplier: 'fumble', desc: 'Only fail on fumble', icon: '🦄' },
                { label: 'Extremely Easy', multiplier: 1.8, desc: '+80%', icon: '🤩' },
                { label: 'Easy', multiplier: 1.5, desc: '+50%', icon: '😎' },
                { label: 'Normal', multiplier: 1.0, desc: 'No modifier', icon: '😐' },
                { label: 'Hard', multiplier: 0.5, desc: '-50%', icon: '😓' },
                { label: 'Extremely Hard', multiplier: 0.2, desc: '-80%', icon: '😱' },
                { label: 'Super Hard', multiplier: 'crit', desc: 'Crit only (10%)', icon: '💀' }
            ];

            difficulties.forEach((diff) => {
                let targetValue;
                let rollLabel;

                if (diff.multiplier === 'fumble') {
                    targetValue = getSuperEasyTarget(attackValue);
                    rollLabel = `${weaponName} [Super Easy]`;
                } else if (diff.multiplier === 'crit') {
                    targetValue = attackValue === 0 ? 0 : Math.max(1, Math.floor(attackValue * 0.1));
                    rollLabel = `${weaponName} [Super Hard]`;
                } else {
                    targetValue = attackValue === 0 ? 0 : Math.max(1, Math.min(99, Math.floor(attackValue * diff.multiplier)));
                    rollLabel = diff.multiplier === 1.0 ? weaponName : `${weaponName} [${diff.label}]`;
                }

                const diffOption = document.createElement('div');
                diffOption.textContent = `${diff.icon} ${diff.label} (${targetValue}%)`;
                diffOption.style.cssText = 'padding: 6px 12px; cursor: pointer;';
                diffOption.addEventListener('mouseover', () => diffOption.style.background = '#444');
                diffOption.addEventListener('mouseout', () => diffOption.style.background = '');
                diffOption.addEventListener('click', () => {
                    menu.remove();
                    if (typeof window.rollDiceOnServer === 'function') {
                        window.rollDiceOnServer(`"${rollLabel}"${targetValue}`);
                    }
                });
                difficultySubmenu.appendChild(diffOption);
            });

            difficultyRow.appendChild(difficultySubmenu);

            // Adjust submenu position if off-screen
            setTimeout(() => {
                const subRect = difficultySubmenu.getBoundingClientRect();
                if (subRect.right > window.innerWidth) {
                    difficultySubmenu.style.left = 'auto';
                    difficultySubmenu.style.right = '100%';
                }
                if (subRect.bottom > window.innerHeight) {
                    difficultySubmenu.style.top = 'auto';
                    difficultySubmenu.style.bottom = '0';
                }
            }, 0);
        };

        const hideDifficultySubmenu = () => {
            if (difficultySubmenu) {
                difficultySubmenu.remove();
                difficultySubmenu = null;
            }
        };

        difficultyLabel.addEventListener('mouseover', () => {
            difficultyLabel.style.background = '#444';
            showDifficultySubmenu();
        });
        difficultyLabel.addEventListener('mouseout', (evt) => {
            if (!difficultyRow.contains(evt.relatedTarget)) {
                difficultyLabel.style.background = '';
            }
        });
        difficultyRow.addEventListener('mouseleave', () => {
            difficultyLabel.style.background = '';
            hideDifficultySubmenu();
        });

        difficultyRow.appendChild(difficultyLabel);
        menu.appendChild(difficultyRow);
    } else {
        // Simple roll option (when difficulty is disabled)
        const rollOption = createOption(
            `🎲 <span>Roll ${weaponName} (${attackValue}%)${skillDisplay}</span>`,
            () => {
                menu.remove();
                if (typeof window.rollDiceOnServer === 'function') {
                    window.rollDiceOnServer(`"${weaponName}"${attackValue}`);
                }
            },
            'border-bottom: 1px solid #444;'
        );
        menu.appendChild(rollOption);
    }

    // 3. Linked Skill indicator with submenu

    const linkedSkillRow = document.createElement('div');

    linkedSkillRow.style.cssText = 'position: relative;';



    const linkedSkillLabel = document.createElement('div');

    linkedSkillLabel.style.cssText = 'padding: 8px 12px; cursor: pointer; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #444;';



    if (currentSkill && skillSource === 'linked') {

        // Explicitly linked skill - show green link icon

        linkedSkillLabel.innerHTML = `<span style="display: flex; align-items: center; gap: 6px;"><span style="color: #4CAF50;">🔗</span> ${displaySkill}</span><span style="color: #888;">▶</span>`;

    } else if (currentSkill && skillSource === 'database') {

        // Auto-detected from weapon database - show with different styling

        linkedSkillLabel.innerHTML = `<span style="display: flex; align-items: center; gap: 6px;"><span style="color: #888;">🔗</span> <span style="color: #aaa;">${displaySkill}</span> <span style="font-size: 10px; color: #666;">(auto)</span></span><span style="color: #888;">▶</span>`;

    } else {

        linkedSkillLabel.innerHTML = `<span style="color: #888;">🔗 Link to Skill...</span><span style="color: #888;">▶</span>`;

    }

    linkedSkillLabel.addEventListener('mouseover', () => {

        linkedSkillLabel.style.background = '#444';

        showSkillSubmenu();

    });

    linkedSkillLabel.addEventListener('mouseout', (evt) => {

        if (!linkedSkillRow.contains(evt.relatedTarget)) {

            linkedSkillLabel.style.background = '';

        }

    });



    // Create submenu for skill selection

    let skillSubmenu = null;

    const showSkillSubmenu = () => {

        if (skillSubmenu) return;



        skillSubmenu = document.createElement('div');

        skillSubmenu.style.cssText = `

            position: absolute;

            left: 100%;

            top: 0;

            background: #2d2d2d;

            color: #e0e0e0;

            border: 1px solid #555;

            border-radius: 4px;

            box-shadow: 2px 2px 8px rgba(0,0,0,0.4);

            z-index: 200001;

            min-width: 180px;

            max-height: 350px;

            overflow-y: auto;

        `;



        // Add skill options

        // Use displaySkill for comparison (handles "Firearms (Handgun)" -> "Handgun" matching)

        skillList.forEach(skill => {

            const skillOption = document.createElement('div');

            skillOption.style.cssText = 'padding: 6px 12px; cursor: pointer; display: flex; align-items: center; gap: 6px;';



            const isCurrentSkill = skill === displaySkill;

            if (isCurrentSkill) {

                skillOption.style.background = '#1B5E20';

                skillOption.style.fontWeight = 'bold';

                skillOption.innerHTML = `<span style="width: 16px;">✓</span><span>${skill}</span>`;

            } else {

                skillOption.innerHTML = `<span style="width: 16px;"></span><span>${skill}</span>`;

            }



            skillOption.addEventListener('mouseover', () => {

                if (!isCurrentSkill) skillOption.style.background = '#3d3d3d';

            });

            skillOption.addEventListener('mouseout', () => {

                if (!isCurrentSkill) skillOption.style.background = '';

            });

            skillOption.addEventListener('click', () => {

                applyWeaponSkillSelection(weaponNumber, skill);

                menu.remove();

            });

            skillSubmenu.appendChild(skillOption);

        });



        // Add clear option only if there's an explicitly linked skill (not auto-detected from database)

        if (skillSource === 'linked') {

            const clearOption = document.createElement('div');

            clearOption.style.cssText = 'padding: 6px 12px; cursor: pointer; border-top: 1px solid #444; color: #ff6b6b;';

            clearOption.textContent = '✕ Clear Link';

            clearOption.addEventListener('mouseover', () => clearOption.style.background = '#3d3d3d');

            clearOption.addEventListener('mouseout', () => clearOption.style.background = '');

            clearOption.addEventListener('click', () => {

                delete attackField.dataset.weaponSkill;

                autoSave();

                menu.remove();

                if (window.showExperienceNotification) {

                    window.showExperienceNotification(`Skill link cleared for weapon ${weaponNumber}`, '#FF9800', 'white', 2000);

                }

            });

            skillSubmenu.appendChild(clearOption);

        }



        linkedSkillRow.appendChild(skillSubmenu);



        // Adjust submenu position if off-screen

        setTimeout(() => {

            const subRect = skillSubmenu.getBoundingClientRect();

            if (subRect.right > window.innerWidth) {

                skillSubmenu.style.left = 'auto';

                skillSubmenu.style.right = '100%';

            }

            if (subRect.bottom > window.innerHeight) {

                skillSubmenu.style.top = 'auto';

                skillSubmenu.style.bottom = '0';

            }

        }, 0);

    };



    const hideSkillSubmenu = () => {

        if (skillSubmenu) {

            skillSubmenu.remove();

            skillSubmenu = null;

        }

    };



    linkedSkillRow.addEventListener('mouseleave', () => {

        linkedSkillLabel.style.background = '';

        hideSkillSubmenu();

    });



    linkedSkillRow.appendChild(linkedSkillLabel);

    menu.appendChild(linkedSkillRow);



    document.body.appendChild(menu);



    // Adjust main menu if off-screen

    const rect = menu.getBoundingClientRect();

    if (rect.right > window.innerWidth) menu.style.left = (window.innerWidth - rect.width - 10) + 'px';

    if (rect.bottom > window.innerHeight) menu.style.top = (window.innerHeight - rect.height - 10) + 'px';



    // Close menu on outside click or Escape

    const closeMenu = (event) => {

        if (event.type === 'keydown' && event.key !== 'Escape') return;

        if (event.type === 'click' && menu.contains(event.target)) return;

        menu.remove();

        document.removeEventListener('click', closeMenu);

        document.removeEventListener('keydown', closeMenu);

    };

    setTimeout(() => {

        document.addEventListener('click', closeMenu);

        document.addEventListener('keydown', closeMenu);

    }, 10);

}



// Show weapon skill selection context menu for 7e-modern (weapons 1-6)

function showWeaponSkillContextMenu7eModern(e, weaponNumber) {

    e.preventDefault();

    e.stopPropagation();



    // Only for 7e-modern system and weapons 1-6

    if (!document.body.classList.contains('system-coc-7e-modern')) return;

    if (weaponNumber < 1 || weaponNumber > 6) return;



    let attackField = document.getElementById(`weapon${weaponNumber}_attack`);

    if (!attackField) attackField = document.getElementById(`modern_weapon${weaponNumber}_attack`);

    if (!attackField) return;



    // Get weapon name

    let weaponNameField = document.getElementById(`weapon${weaponNumber}_name`);

    if (!weaponNameField) weaponNameField = document.getElementById(`modern_weapon${weaponNumber}_name`);

    const weaponName = weaponNameField?.value?.trim() || `Weapon ${weaponNumber}`;

    let attackValue = parseInt(attackField.value) || 0;



    // Get weapon data from database

    const weaponDb = getWeaponDatabase();

    const weaponData = weaponDb[weaponName];



    // Get current skill from weapon data or explicit link

    let currentSkill = '';

    if (weaponData && weaponData.skill) {

        currentSkill = weaponData.skill;

    }



    // Get simplified display name for skill (e.g., "Firearms (Handgun)" -> "Handgun")

    const displaySkill = currentSkill ? getSkillDisplayName(currentSkill) : '';



    // Build list of available skills (standard + custom)

    const availableSkills = [

        // Standard Fighting

        { display: 'Brawl', fullName: 'Fighting (Brawl)', type: 'standard' },



        // Melee Weapons

        { display: 'Axe', fullName: 'Fighting (Axe)', type: 'melee' },

        { display: 'Chainsaw', fullName: 'Fighting (Chainsaw)', type: 'melee' },

        { display: 'Flail', fullName: 'Fighting (Flail)', type: 'melee' },

        { display: 'Garrote', fullName: 'Fighting (Garrote)', type: 'melee' },

        { display: 'Spear', fullName: 'Fighting (Spear)', type: 'melee' },

        { display: 'Sword', fullName: 'Fighting (Sword)', type: 'melee' },

        { display: 'Whip', fullName: 'Fighting (Whip)', type: 'melee' },



        // Firearms

        { display: 'Handgun', fullName: 'Firearms (Handgun)', type: 'firearms' },

        { display: 'Rifle/Shotgun', fullName: 'Firearms (Rifle/Shotgun)', type: 'firearms' },

        { display: 'Bow', fullName: 'Firearms (Bow)', type: 'firearms' },

        { display: 'SMG', fullName: 'Firearms (SMG)', type: 'firearms' },

        { display: 'Machine Gun', fullName: 'Firearms (MG)', type: 'firearms' },

        { display: 'Heavy Weapons', fullName: 'Firearms (Heavy)', type: 'firearms' },

        { display: 'Flamethrower', fullName: 'Firearms (Flamethrower)', type: 'firearms' },



        // Other

        { display: 'Throw', fullName: 'Throw', type: 'other' },

        { display: 'Demolitions', fullName: 'Demolitions', type: 'other' },

        { display: 'Artillery', fullName: 'Artillery', type: 'other' }

    ];



    // Note: Removed the check for existing custom skills. 

    // Now all weapon types are available for selection.



    // Remove any existing context menu

    const existingMenu = document.getElementById('weapon-skill-context-menu');

    if (existingMenu) existingMenu.remove();

    const existingMenu2 = document.getElementById('skill-stat-context-menu');

    if (existingMenu2) existingMenu2.remove();



    // Use standard skill context menu if available

    let menu = null;

    if (typeof window.showStatContextMenu === 'function') {

        // (e, statId, value, helpKey, customDisplayName)

        // Using 'skill_fighting' as generic help key since most weapons relate to fighting

        menu = window.showStatContextMenu(e, `weapon${weaponNumber}_attack`, attackValue, 'skill_fighting', weaponName);

    }



    if (!menu) {

        // Fallback or error if showStatContextMenu returns nothing/fails

        return;

    }



    // Ensure we can append to it

    // Helper to create menu option (re-defined here to match scope)

    const createOption = (html, onClick, extraStyle = '') => {

        const option = document.createElement('div');

        option.innerHTML = html;

        option.style.cssText = `padding: 8px 16px; cursor: pointer; color: #e0e0e0; transition: background 0.2s; ${extraStyle}`;

        // Match style of helper (padding 8px 16px vs my old 8px 12px) - let's match the standard menu style

        option.addEventListener('mouseover', () => option.style.background = '#444');

        option.addEventListener('mouseout', () => option.style.background = 'transparent');

        option.addEventListener('click', onClick);

        return option;

    };



    // Add separator

    const sep = document.createElement('div');

    sep.style.borderBottom = '1px solid #444';

    menu.appendChild(sep);



    // Explicitly add Help if missing (failsafe)

    if (!menu.innerHTML.includes('Help')) {

        const helpOption = createOption(

            `❔ <span>Help</span>`,

            () => {

                if (typeof window.showHelp === 'function') {

                    window.showHelp('skill_fighting');

                }

            }

        );

        menu.appendChild(helpOption);



        // Separator after help

        const sep2 = document.createElement('div');

        sep2.style.borderBottom = '1px solid #444';

        menu.appendChild(sep2);

    }



    // 3. Configure Weapon Type submenu

    const configureWeaponRow = document.createElement('div');

    // Using relative position so the absolute child is relative to this row

    configureWeaponRow.style.cssText = 'position: relative;';



    const configureWeaponLabel = document.createElement('div');

    configureWeaponLabel.style.cssText = 'padding: 8px 16px; cursor: pointer; display: flex; align-items: center; justify-content: space-between;';



    if (currentSkill) {

        configureWeaponLabel.innerHTML = `<span style="display: flex; align-items: center; gap: 6px;"><span style="color: #4CAF50;">⚙️</span> ${displaySkill}</span><span style="color: #888;">▶</span>`;

    } else {

        configureWeaponLabel.innerHTML = `<span style="color: #888;">⚙️ Configure Weapon Type...</span><span style="color: #888;">▶</span>`;

    }



    configureWeaponLabel.addEventListener('mouseover', () => {

        configureWeaponLabel.style.background = '#444';

        showSkillSubmenu();

    });

    configureWeaponLabel.addEventListener('mouseout', (evt) => {

        // Only clear background if we are NOT moving into the submenu

        if (!configureWeaponRow.contains(evt.relatedTarget)) {

            configureWeaponLabel.style.background = '';

        }

    });



    // Create submenu for skill selection

    let skillSubmenu = null;

    const showSkillSubmenu = () => {

        if (skillSubmenu) return;



        skillSubmenu = document.createElement('div');

        skillSubmenu.style.cssText = `

            position: absolute;

            left: 100%;

            top: 0;

            background: #2d2d2d;

            color: #e0e0e0;

            border: 1px solid #555;

            border-radius: 4px;

            box-shadow: 2px 2px 8px rgba(0,0,0,0.4);

            z-index: 2147483650;

            min-width: 180px;

            max-height: 350px;

            overflow-y: auto;

        `;



        // Check availability on the right

        const rect = configureWeaponRow.getBoundingClientRect();

        const spaceRight = window.innerWidth - rect.right;

        const spaceLeft = rect.left;



        // If not enough space on right (< 190px) but enough on left, flip it

        if (spaceRight < 190 && spaceLeft > 190) {

            skillSubmenu.style.left = 'auto';

            skillSubmenu.style.right = '100%';

        } else {

            skillSubmenu.style.left = '100%';

            skillSubmenu.style.right = 'auto';

        }



        // Add skill options (static lists per slot type)



        const skillList = isFirearm ? WEAPON_SKILLS_FIREARMS : WEAPON_SKILLS_HTH;
        skillList.forEach(skill => {
            const skillOption = document.createElement('div');
            skillOption.style.cssText = 'padding: 6px 12px; cursor: pointer; display: flex; align-items: center; gap: 6px;';

            const isCurrentSkill = skill === displaySkill;
            if (isCurrentSkill) {
                skillOption.style.background = '#1B5E20';
                skillOption.style.fontWeight = 'bold';
                skillOption.innerHTML = `<span style="width: 16px;">✓</span><span>${skill}</span>`;
            } else {
                skillOption.innerHTML = `<span style="width: 16px;"></span><span>${skill}</span>`;
            }

            skillOption.addEventListener('mouseover', () => {
                if (!isCurrentSkill) skillOption.style.background = '#3d3d3d';
            });
            skillOption.addEventListener('mouseout', () => {
                if (!isCurrentSkill) skillOption.style.background = '';
            });
            skillOption.addEventListener('click', () => {
                applyWeaponSkillSelection(weaponNumber, skill);
                menu.remove();
            });
            skillSubmenu.appendChild(skillOption);
        });



        skillSubmenu.addEventListener('mouseleave', (evt) => {

            if (!configureWeaponRow.contains(evt.relatedTarget)) {

                if (skillSubmenu) {

                    skillSubmenu.remove();

                    skillSubmenu = null;

                }

                configureWeaponLabel.style.background = '';

            }

        });



        configureWeaponRow.appendChild(skillSubmenu);



        // Vertical adjustments (after appending to get dimensions)

        const subRect = skillSubmenu.getBoundingClientRect();

        if (subRect.bottom > window.innerHeight) {

            // If it goes off bottom, align bottom to parent bottom

            skillSubmenu.style.top = 'auto';

            skillSubmenu.style.bottom = '0';

        }

    };



    configureWeaponRow.appendChild(configureWeaponLabel);

    menu.appendChild(configureWeaponRow);



    // Initial positioning check for main menu

    const menuRect = menu.getBoundingClientRect();

    if (menuRect.bottom > window.innerHeight) {

        menu.style.top = (window.innerHeight - menuRect.height - 10) + 'px';

    }

    if (rect.bottom > window.innerHeight) {

        menu.style.top = (window.innerHeight - rect.height - 10) + 'px';

    }

}



function showWeaponSkillContextMenu7e1920(e, weaponNumber) {

    e.preventDefault();

    e.stopPropagation();



    // Only for 7e-1920 system and weapons 1-5

    if (!document.body.classList.contains('system-coc-7e-1920')) return;

    if (weaponNumber < 1 || weaponNumber > 5) return;



    let attackField = document.getElementById(`weapon${weaponNumber}_attack`);

    if (!attackField) return;



    // Get weapon name

    let weaponNameField = document.getElementById(`weapon${weaponNumber}_name`);

    const weaponName = weaponNameField?.value?.trim() || `Weapon ${weaponNumber}`;

    let attackValue = parseInt(attackField.value) || 0;



    // Get weapon data from database

    const weaponDb = window.WEAPON_DATABASE_7E_1920 || {};

    const weaponData = weaponDb[weaponName];



    // Get current skill from weapon data or explicit link

    let currentSkill = '';

    if (weaponData && weaponData.skill) {

        currentSkill = weaponData.skill;

    }



    // Get simplified display name for skill (e.g., "Firearms (Handgun)" -> "Handgun")

    const displaySkill = currentSkill ? getSkillDisplayName(currentSkill) : '';



    // Build list of available skills (standard + custom) for 1920s

    const availableSkills = [

        // Standard Fighting

        { display: 'Brawl', fullName: 'Fighting (Brawl)', type: 'standard' },



        // Melee Weapons

        { display: 'Axe', fullName: 'Fighting (Axe)', type: 'melee' },

        { display: 'Garrote', fullName: 'Fighting (Garrote)', type: 'melee' },

        { display: 'Spear', fullName: 'Fighting (Spear)', type: 'melee' },

        { display: 'Sword', fullName: 'Fighting (Sword)', type: 'melee' },

        { display: 'Whip', fullName: 'Fighting (Whip)', type: 'melee' },



        // Firearms

        { display: 'Handgun', fullName: 'Firearms (Handgun)', type: 'firearms' },

        { display: 'Rifle', fullName: 'Firearms (Rifle)', type: 'firearms' },

        { display: 'Shotgun', fullName: 'Firearms (Shotgun)', type: 'firearms' },

        { display: 'SMG', fullName: 'Firearms (SMG)', type: 'firearms' },

        { display: 'MG', fullName: 'Firearms (MG)', type: 'firearms' },

        { display: 'Bow', fullName: 'Firearms (Bow)', type: 'firearms' },



        // Other

        { display: 'Throw', fullName: 'Throw', type: 'other' },

        { display: 'Artillery', fullName: 'Artillery', type: 'other' },

        { display: 'Electrical Repair', fullName: 'Electrical Repair', type: 'other' }

    ];



    // Remove any existing context menu

    const existingMenu = document.getElementById('weapon-skill-context-menu');

    if (existingMenu) existingMenu.remove();

    const existingMenu2 = document.getElementById('skill-stat-context-menu');

    if (existingMenu2) existingMenu2.remove();



    // Use standard skill context menu if available

    let menu = null;

    if (typeof window.showStatContextMenu === 'function') {

        menu = window.showStatContextMenu(e, `weapon${weaponNumber}_attack`, attackValue, 'skill_fighting', weaponName);

    }



    if (!menu) {

        return;

    }



    // Helper to create menu option

    const createOption = (html, onClick, extraStyle = '') => {

        const option = document.createElement('div');

        option.innerHTML = html;

        option.style.cssText = `padding: 8px 16px; cursor: pointer; color: #e0e0e0; transition: background 0.2s; ${extraStyle}`;

        option.addEventListener('mouseover', () => option.style.background = '#444');

        option.addEventListener('mouseout', () => option.style.background = 'transparent');

        option.addEventListener('click', onClick);

        return option;

    };



    // Add separator

    const sep = document.createElement('div');

    sep.style.borderBottom = '1px solid #444';

    menu.appendChild(sep);



    // Explicitly add Help if missing

    if (!menu.innerHTML.includes('Help')) {

        const helpOption = createOption(

            `❔ <span>Help</span>`,

            () => {

                if (typeof window.showHelp === 'function') {

                    window.showHelp('skill_fighting');

                }

            }

        );

        menu.appendChild(helpOption);



        const sep2 = document.createElement('div');

        sep2.style.borderBottom = '1px solid #444';

        menu.appendChild(sep2);

    }



    // Configure Weapon Type submenu

    const configureWeaponRow = document.createElement('div');

    configureWeaponRow.style.cssText = 'position: relative;';



    const configureWeaponLabel = document.createElement('div');

    configureWeaponLabel.style.cssText = 'padding: 8px 16px; cursor: pointer; display: flex; align-items: center; justify-content: space-between;';



    if (currentSkill) {

        configureWeaponLabel.innerHTML = `<span style="display: flex; align-items: center; gap: 6px;"><span style="color: #4CAF50;">⚙️</span> ${displaySkill}</span><span style="color: #888;">▶</span>`;

    } else {

        configureWeaponLabel.innerHTML = `<span style="color: #888;">⚙️ Configure Weapon Type...</span><span style="color: #888;">▶</span>`;

    }



    configureWeaponLabel.addEventListener('mouseover', () => {

        configureWeaponLabel.style.background = '#444';

        showSkillSubmenu();

    });

    configureWeaponLabel.addEventListener('mouseout', (evt) => {

        if (!configureWeaponRow.contains(evt.relatedTarget)) {

            configureWeaponLabel.style.background = '';

        }

    });



    // Create submenu for skill selection

    let skillSubmenu = null;

    const showSkillSubmenu = () => {

        if (skillSubmenu) return;



        skillSubmenu = document.createElement('div');

        skillSubmenu.style.cssText = `

            position: absolute;

            left: 100%;

            top: 0;

            background: #2d2d2d;

            color: #e0e0e0;

            border: 1px solid #555;

            border-radius: 4px;

            box-shadow: 2px 2px 8px rgba(0,0,0,0.4);

            z-index: 2147483650;

            min-width: 180px;

            max-height: 350px;

            overflow-y: auto;

        `;



        // Check availability on the right

        const rect = configureWeaponRow.getBoundingClientRect();

        const spaceRight = window.innerWidth - rect.right;

        const spaceLeft = rect.left;



        if (spaceRight < 190 && spaceLeft > 190) {

            skillSubmenu.style.left = 'auto';

            skillSubmenu.style.right = '100%';

        } else {

            skillSubmenu.style.left = '100%';

            skillSubmenu.style.right = 'auto';

        }



        // Add skill options (static lists per slot type)



        const skillList = isFirearm ? WEAPON_SKILLS_FIREARMS : WEAPON_SKILLS_HTH;
        skillList.forEach(skill => {
            const skillOption = document.createElement('div');
            skillOption.style.cssText = 'padding: 6px 12px; cursor: pointer; display: flex; align-items: center; gap: 6px;';

            const isCurrentSkill = skill === displaySkill;
            if (isCurrentSkill) {
                skillOption.style.background = '#1B5E20';
                skillOption.style.fontWeight = 'bold';
                skillOption.innerHTML = `<span style="width: 16px;">✓</span><span>${skill}</span>`;
            } else {
                skillOption.innerHTML = `<span style="width: 16px;"></span><span>${skill}</span>`;
            }

            skillOption.addEventListener('mouseover', () => {
                if (!isCurrentSkill) skillOption.style.background = '#3d3d3d';
            });
            skillOption.addEventListener('mouseout', () => {
                if (!isCurrentSkill) skillOption.style.background = '';
            });
            skillOption.addEventListener('click', () => {
                applyWeaponSkillSelection(weaponNumber, skill);
                menu.remove();
            });
            skillSubmenu.appendChild(skillOption);
        });



        skillSubmenu.addEventListener('mouseleave', (evt) => {

            if (!configureWeaponRow.contains(evt.relatedTarget)) {

                if (skillSubmenu) {

                    skillSubmenu.remove();

                    skillSubmenu = null;

                }

                configureWeaponLabel.style.background = '';

            }

        });



        configureWeaponRow.appendChild(skillSubmenu);



        // Vertical adjustments

        const subRect = skillSubmenu.getBoundingClientRect();

        if (subRect.bottom > window.innerHeight) {

            skillSubmenu.style.top = 'auto';

            skillSubmenu.style.bottom = '0';

        }

    };



    configureWeaponRow.appendChild(configureWeaponLabel);

    menu.appendChild(configureWeaponRow);



    // Initial positioning check for main menu

    const menuRect = menu.getBoundingClientRect();

    if (menuRect.bottom > window.innerHeight) {

        menu.style.top = (window.innerHeight - menuRect.height - 10) + 'px';

    }

    if (rect.bottom > window.innerHeight) {

        menu.style.top = (window.innerHeight - rect.height - 10) + 'px';

    }

}



// Apply weapon skill selection and sync attack value

async function applyWeaponSkillSelection(weaponNumber, skill) {

    const attackField = document.getElementById(`weapon${weaponNumber}_attack`);

    if (!attackField) {

        if (window.showExperienceNotification) {

            window.showExperienceNotification(`Error: Attack field not found for weapon ${weaponNumber}`, '#f44336', 'white', 3000);

        }

        return;

    }



    // Skip empty weapon lines - don't allow linking skills to weapons without a name

    const weaponName = getWeaponName1990s(weaponNumber);

    if (!weaponName || weaponName.trim() === '') {

        if (window.showExperienceNotification) {

            window.showExperienceNotification('Cannot link skill to empty weapon line. Enter a weapon name first.', '#FF9800', 'white', 3000);

        }

        return;

    }



    // Get current attack value before making changes

    const currentAttack = attackField.value?.trim() || '';



    // Store the selected skill

    attackField.dataset.weaponSkill = skill;



    // Verify the link was stored

    const storedSkill = attackField.dataset.weaponSkill;

    if (storedSkill !== skill) {

        if (window.showExperienceNotification) {

            window.showExperienceNotification(`Error: Failed to store skill link`, '#f44336', 'white', 3000);

        }

        return;

    }



    // Try to get the skill value from the corresponding skill field

    let skillValue = null;

    let skillFieldId = null;



    // Map skill names to field IDs (using simplified 1990s format)

    const skillToFieldMap = {

        'Brawl': 'skill_club',

        'Club': 'skill_club',

        'Blackjack': 'skill_blackjack',

        'Sword': 'skill_sword',

        'Sabre': 'skill_sabre',

        'Knife': 'skill_knife',

        'Axe': 'skill_axe',

        'Martial Arts': 'skill_martialArts',

        'Fist': 'skill_club',

        'Kick': 'skill_club',

        'Headbutt': 'skill_club',

        'Grapple': 'skill_club',

        'Dodge': 'skill_dodge',

        'Spear': null, // No dedicated field

        'Garrote': null,

        'Whip': null,

        'Chainsaw': null,

        'Throw': 'skill_throw',

        'DEX x5': null, // Special case - handled separately

        'Electrical Repair': 'skill_electricalRepair',

        'Handgun': 'skill_handgun',

        'Rifle': 'skill_rifle',

        'Shotgun': 'skill_shotgun',

        'SMG': 'skill_smg',

        'Machine Gun': 'skill_machineGun',

        'Heavy Weapons': null,

        'Bow': null,

        'Demolitions': null

    };



    skillFieldId = skillToFieldMap[skill];



    if (skill === 'DEX x5') {

        // Special handling for DEX x5

        const dexField = document.getElementById('dex');

        const dexValue = parseInt(dexField?.value) || 0;

        skillValue = dexValue * 5;

    } else if (skillFieldId) {

        // Use base chance fallback for empty skill values in 1990s system

        const valueFromSkill = getSkillValueOrBaseChance1990s(skillFieldId, skill);

        if (valueFromSkill) {

            skillValue = parseInt(valueFromSkill) || valueFromSkill;

        }

    }



    // If we found a skill value, check if we need to ask user about overwriting

    let valueUpdated = false;

    if (skillValue !== null && skillValue !== '' && skillValue !== 0) {

        const newSkillValueStr = String(skillValue);

        const currentNum = parseInt(String(currentAttack).replace('%', '')) || 0;

        const newNum = parseInt(newSkillValueStr.replace('%', '')) || 0;



        // If there's an existing attack value that differs from new skill value, ask user

        if (currentAttack && currentNum > 0 && newNum > 0 && currentNum !== newNum) {

            const keepCurrent = await showCustomConfirm(

                `The current attack value is ${currentAttack}.\n\nThe ${skill} skill value is ${skillValue}.\n\nKeep current value (${currentAttack})?`,

                {

                    title: 'Skill Link Change',

                    type: 'info',

                    icon: '⚔️',

                    confirmText: `Keep ${currentAttack}`,

                    cancelText: `Use ${skillValue}`

                }

            );

            if (!keepCurrent) {

                attackField.value = skillValue;

                handleAttackChange(weaponNumber);

                valueUpdated = true;

            }

            // If keepCurrent is true, we don't change the attack field value but still link the skill

        } else {

            // No existing value or values are the same - just set it

            attackField.value = skillValue;

            handleAttackChange(weaponNumber);

            valueUpdated = true;

        }

    }



    // Trigger change event to ensure proper saving

    attackField.dispatchEvent(new Event('change', { bubbles: true }));



    autoSave();



    // Show confirmation notification with more specific feedback

    if (window.showExperienceNotification) {

        if (valueUpdated) {

            window.showExperienceNotification(`Weapon ${weaponNumber} linked to ${skill} (${skillValue})`, '#4CAF50', 'white', 2500);

        } else if (skillFieldId) {

            // Has a corresponding field but no value

            window.showExperienceNotification(`Weapon ${weaponNumber} linked to ${skill} (skill has no value)`, '#FF9800', 'white', 3000);

        } else {

            // No corresponding field (like Spear, Garrote, etc.)

            window.showExperienceNotification(`Weapon ${weaponNumber} linked to ${skill}`, '#4CAF50', 'white', 2000);

        }

    }

}



// Export weapon skill functions to window

window.showWeaponSkillContextMenu = showWeaponSkillContextMenu;

window.applyWeaponSkillSelection = applyWeaponSkillSelection;



// Update weapon checkbox visibility based on 7e skill mapping

// In 7e, weapons that use a skill (like Firearms (Handgun)) should hide their weapon checkbox

// and instead use the skill's XP checkbox

function updateWeaponCheckboxVisibility(weaponNumber) {

    const weaponCheckbox = document.getElementById(`check_weapon${weaponNumber}`);

    if (!weaponCheckbox) return;



    // Check for all 7e variants

    const is7e = document.body.classList.contains('system-coc-7e') ||

        document.body.classList.contains('system-coc-7e-1920') ||

        document.body.classList.contains('system-coc-7e-modern');

    if (!is7e) {

        // In non-7e systems, always show weapon checkbox

        weaponCheckbox.style.display = '';

        return;

    }



    // Get the weapon name to check if it has a skill-based XP

    const nameField = document.getElementById(`weapon${weaponNumber}_name`);

    const weaponName = nameField?.value?.trim();



    // Hide checkbox if no weapon name is set

    if (!weaponName) {

        weaponCheckbox.style.display = 'none';

        return;

    }



    const weaponDb = getWeaponDatabase();

    if (!weaponDb || Object.keys(weaponDb).length === 0) {

        // No weapon database available, show checkbox for custom weapons

        weaponCheckbox.style.display = '';

        return;

    }



    const weaponData = weaponDb[weaponName];

    if (!weaponData || !weaponData.skill) {

        // Not a 7e weapon or no skill defined, show checkbox

        weaponCheckbox.style.display = '';

        return;

    }



    // Check if this weapon's skill has a corresponding skill checkbox

    const skillToCheckboxMap = {

        'Firearms (Handgun)': 'check_handgun',

        'Firearms (Rifle/Shotgun)': 'check_rifle',

        'Firearms (Rifle)': 'check_rifle',

        'Firearms (Shotgun)': 'check_rifle',

        'Fighting (Brawl)': 'check_fighting',

        'Throw': 'check_throw',

        'Electrical Repair': 'check_electricalRepair',

        'Mechanical Repair': 'check_mechanicalRepair',

        'Heavy Weapons': 'check_heavyWeapons',

        'Machine Gun': 'check_machineGun',

        'Artillery': 'check_artillery',

        'Demolitions': 'check_demolitions',

        'Flamethrower': 'check_flamethrower'

    };



    let skillCheckboxId = skillToCheckboxMap[weaponData.skill];



    // Special handling for weapons that use custom skills

    if (weaponData.skill === 'Firearms (Bow)') {

        // Find the custom skill slot for "Bow"

        for (const i of CUSTOM_SKILL_INDICES) {

            const nameField = document.getElementById(`skill_custom${i}_name`);

            if (nameField && nameField.value.trim().toLowerCase() === 'bow') {

                skillCheckboxId = `check_custom${i}`;

                break;

            }

        }

    } else if (weaponData.skill === 'Fighting (Garrote)') {

        // Find the custom skill slot for "Garrote"

        for (const i of CUSTOM_SKILL_INDICES) {

            const nameField = document.getElementById(`skill_custom${i}_name`);

            if (nameField && nameField.value.trim().toLowerCase() === 'garrote') {

                skillCheckboxId = `check_custom${i}`;

                break;

            }

        }

    } else if (weaponData.skill === 'Fighting (Axe)') {

        // Find the custom skill slot for "Axe"

        for (const i of CUSTOM_SKILL_INDICES) {

            const nameField = document.getElementById(`skill_custom${i}_name`);

            if (nameField && nameField.value.trim().toLowerCase() === 'axe') {

                skillCheckboxId = `check_custom${i}`;

                break;

            }

        }

    } else if (weaponData.skill === 'Fighting (Flail)') {

        // Find the custom skill slot for "Flail"

        for (const i of CUSTOM_SKILL_INDICES) {

            const nameField = document.getElementById(`skill_custom${i}_name`);

            if (nameField && nameField.value.trim().toLowerCase() === 'flail') {

                skillCheckboxId = `check_custom${i}`;

                break;

            }

        }

    } else if (weaponData.skill === 'Fighting (Spear)') {

        // Find the custom skill slot for "Spear"

        for (const i of CUSTOM_SKILL_INDICES) {

            const nameField = document.getElementById(`skill_custom${i}_name`);

            if (nameField && nameField.value.trim().toLowerCase() === 'spear') {

                skillCheckboxId = `check_custom${i}`;

                break;

            }

        }

    } else if (weaponData.skill === 'Fighting (Sword)') {

        // Find the custom skill slot for "Sword"

        for (const i of CUSTOM_SKILL_INDICES) {

            const nameField = document.getElementById(`skill_custom${i}_name`);

            if (nameField && nameField.value.trim().toLowerCase() === 'sword') {

                skillCheckboxId = `check_custom${i}`;

                break;

            }

        }

    } else if (weaponData.skill === 'Firearms (SMG)') {

        // Find the custom skill slot for "SMG"

        for (const i of CUSTOM_SKILL_INDICES) {

            const nameField = document.getElementById(`skill_custom${i}_name`);

            if (nameField && nameField.value.trim().toLowerCase() === 'smg') {

                skillCheckboxId = `check_custom${i}`;

                break;

            }

        }

    } else if (weaponData.skill === 'Firearms (MG)') {

        // Find the custom skill slot for "MG"

        for (const i of CUSTOM_SKILL_INDICES) {

            const nameField = document.getElementById(`skill_custom${i}_name`);

            if (nameField && nameField.value.trim().toLowerCase() === 'mg') {

                skillCheckboxId = `check_custom${i}`;

                break;

            }

        }

    } else if (weaponData.skill === 'Firearms (Heavy)') {

        // Find the custom skill slot for "Heavy Wpn."

        for (const i of CUSTOM_SKILL_INDICES) {

            const nameField = document.getElementById(`skill_custom${i}_name`);

            if (nameField && nameField.value.trim().toLowerCase() === 'heavy wpn.') {

                skillCheckboxId = `check_custom${i}`;

                break;

            }

        }

    } else if (weaponData.skill === 'Demolitions') {

        // Find the custom skill slot for "Demolitions"

        for (const i of CUSTOM_SKILL_INDICES) {

            const nameField = document.getElementById(`skill_custom${i}_name`);

            if (nameField && nameField.value.trim().toLowerCase() === 'demolitions') {

                skillCheckboxId = `check_custom${i}`;

                break;

            }

        }

    } else if (weaponData.skill === 'Artillery') {

        // Find the custom skill slot for "Artillery"

        for (const i of CUSTOM_SKILL_INDICES) {

            const nameField = document.getElementById(`skill_custom${i}_name`);

            if (nameField && nameField.value.trim().toLowerCase() === 'artillery') {

                skillCheckboxId = `check_custom${i}`;

                break;

            }

        }

    } else if (weaponData.skill === 'Firearms (Flamethrower)') {

        // Find the custom skill slot for "Flamethrower"

        for (const i of CUSTOM_SKILL_INDICES) {

            const nameField = document.getElementById(`skill_custom${i}_name`);

            if (nameField && nameField.value.trim().toLowerCase() === 'flamethrower') {

                skillCheckboxId = `check_custom${i}`;

                break;

            }

        }

    }



    if (skillCheckboxId && document.getElementById(skillCheckboxId)) {

        // Hide weapon checkbox - XP will go to skill checkbox instead

        weaponCheckbox.style.display = 'none';

    } else {

        // No matching skill checkbox, show weapon checkbox

        weaponCheckbox.style.display = '';

    }

}



// Update all weapon checkbox visibility (call on system change)

function updateAllWeaponCheckboxVisibility() {

    // Update weapons 1-9 and 11-19

    const weaponRanges = [[1, 9], [11, 19]];

    weaponRanges.forEach(([start, end]) => {

        for (let i = start; i <= end; i++) {

            updateWeaponCheckboxVisibility(i);

        }

    });

}



// 7e: Skill field ID to weapon skill name(s) mapping

// Some skills map to multiple weapon skill names in the database

const SKILL_FIELD_TO_WEAPON_SKILL = {

    'skill_handgun': ['Firearms (Handgun)'],

    'skill_rifle': ['Firearms (Rifle/Shotgun)', 'Firearms (Rifle)', 'Firearms (Shotgun)'],

    'skill_fighting': ['Fighting (Brawl)'],

    'skill_fighting_dup': ['Fighting (Brawl)'],  // For 7e-1920 duplicate field

    'skill_throw': ['Throw'],

    'skill_electricalRepair': ['Electrical Repair'],

    'skill_mechanicalRepair': ['Mechanical Repair'],

    'skill_heavyWeapons': ['Heavy Weapons'],

    'skill_machineGun': ['Machine Gun'],

    'skill_artillery': ['Artillery'],

    'skill_demolitions': ['Demolitions'],

    'skill_flamethrower': ['Flamethrower']

};



// Custom skill names that map to weapon skills (for skills not in standard list)

const CUSTOM_SKILL_TO_WEAPON_SKILL = {

    'Bow': 'Firearms (Bow)',

    'Garrote': 'Fighting (Garrote)',

    'Axe': 'Fighting (Axe)',

    'Flail': 'Fighting (Flail)',

    'Spear': 'Fighting (Spear)',

    'Sword': 'Fighting (Sword)',

    'SMG': 'Firearms (SMG)',

    'MG': 'Firearms (MG)',

    'Heavy Wpn.': 'Firearms (Heavy)',

    'Demolitions': 'Demolitions',

    'Artillery': 'Artillery',

    'Flamethrower': 'Firearms (Flamethrower)'

};



// Sync skill value to all weapons that use that skill (7e only)

function syncSkillToWeapons(skillFieldId) {

    if (!is7eSystem()) return;

    const weaponDb = getWeaponDatabase();

    if (!weaponDb || Object.keys(weaponDb).length === 0) return;



    const skillField = document.getElementById(skillFieldId);

    if (!skillField) return;



    const skillValue = skillField.value.trim();

    const weaponSkillNames = SKILL_FIELD_TO_WEAPON_SKILL[skillFieldId];

    if (!weaponSkillNames || !weaponSkillNames.length) return;



    // Get base chance for this skill (used as fallback when skill is empty)

    let baseChance = '';

    if (!skillValue) {

        // Try to get base chance from ruleset

        if (window.getSkillBaseValue && weaponSkillNames[0]) {

            baseChance = window.getSkillBaseValue(weaponSkillNames[0]);

        }

        if (!baseChance && window.ruleset?.getSkillBaseChance) {

            baseChance = window.ruleset.getSkillBaseChance(weaponSkillNames[0]);

        }

        if (baseChance) baseChance = String(baseChance);

    }



    // Find all weapons that use this skill and update their attack values

    for (let i = 1; i <= 7; i++) {

        let weaponNameField = document.getElementById(`weapon${i}_name`);

        if (!weaponNameField) weaponNameField = document.getElementById(`modern_weapon${i}_name`);



        let weaponAttackField = document.getElementById(`weapon${i}_attack`);

        if (!weaponAttackField) weaponAttackField = document.getElementById(`modern_weapon${i}_attack`);



        if (!weaponNameField || !weaponAttackField) continue;



        const weaponName = weaponNameField.value.trim();

        if (!weaponName) continue;



        const weaponData = weaponDb[weaponName];

        // Check if weapon's skill is in the array of matching skill names

        if (weaponData && weaponSkillNames.includes(weaponData.skill)) {

            // This weapon uses this skill - update its attack value

            // Use skill value if set, otherwise fall back to base chance

            weaponAttackField.value = skillValue || baseChance;

            // Recalculate half/fifth values

            handleAttackChange(i);

        }

    }

}



// Sync custom skill value to all weapons that use that skill (7e only)

function syncCustomSkillToWeapons(customSkillName, customSkillValue) {

    if (!is7eSystem()) return;

    const weaponDb = getWeaponDatabase();

    if (!weaponDb || Object.keys(weaponDb).length === 0) return;



    const weaponSkillName = CUSTOM_SKILL_TO_WEAPON_SKILL[customSkillName];

    if (!weaponSkillName) return;



    // Get base chance for this skill (used as fallback when skill is empty)

    let baseChance = '';

    const trimmedValue = (customSkillValue || '').trim();

    if (!trimmedValue) {

        if (window.getSkillBaseValue) {

            baseChance = window.getSkillBaseValue(weaponSkillName);

        }

        if (!baseChance && window.ruleset?.getSkillBaseChance) {

            baseChance = window.ruleset.getSkillBaseChance(weaponSkillName);

        }

        if (baseChance) baseChance = String(baseChance);

    }



    // Find all weapons that use this skill and update their attack values

    for (let i = 1; i <= 7; i++) {

        let weaponNameField = document.getElementById(`weapon${i}_name`);

        if (!weaponNameField) weaponNameField = document.getElementById(`modern_weapon${i}_name`);



        let weaponAttackField = document.getElementById(`weapon${i}_attack`);

        if (!weaponAttackField) weaponAttackField = document.getElementById(`modern_weapon${i}_attack`);



        if (!weaponNameField || !weaponAttackField) continue;



        const weaponName = weaponNameField.value.trim();

        if (!weaponName) continue;



        const weaponData = weaponDb[weaponName];

        if (weaponData && weaponData.skill === weaponSkillName) {

            // This weapon uses this skill - update its attack value

            // Use skill value if set, otherwise fall back to base chance

            weaponAttackField.value = trimmedValue || baseChance;

            // Recalculate half/fifth values

            handleAttackChange(i);

        }

    }

}



// Set up listeners for skill fields to sync to weapons (7e)

function setupSkillToWeaponSync() {

    Object.keys(SKILL_FIELD_TO_WEAPON_SKILL).forEach(skillFieldId => {

        const skillField = document.getElementById(skillFieldId);

        if (skillField) {

            // Remove existing listeners to avoid duplicates

            skillField.removeEventListener('input', skillField._weaponSyncHandler);

            skillField.removeEventListener('change', skillField._weaponSyncHandler);



            // Create and store handler

            skillField._weaponSyncHandler = function () {

                // For coc-7e-1920: sync between skill_fighting and skill_fighting_dup

                if (document.body.classList.contains('system-coc-7e-1920')) {

                    if (skillFieldId === 'skill_fighting') {

                        const dupField = document.getElementById('skill_fighting_dup');

                        if (dupField) dupField.value = skillField.value;

                    } else if (skillFieldId === 'skill_fighting_dup') {

                        const mainField = document.getElementById('skill_fighting');

                        if (mainField) mainField.value = skillField.value;

                    }

                }

                syncSkillToWeapons(skillFieldId);

            };



            // Add listeners for both input (typing) and change (programmatic updates)

            skillField.addEventListener('input', skillField._weaponSyncHandler);

            skillField.addEventListener('change', skillField._weaponSyncHandler);

        }

    });



    // Also set up listeners for custom skills that map to weapon skills

    setupCustomSkillToWeaponSync();

}



// Set up listeners for custom skill fields to sync to weapons (7e)

function setupCustomSkillToWeaponSync() {

    // Check each custom skill slot for names that map to weapon skills

    for (const i of CUSTOM_SKILL_INDICES) {

        const nameField = document.getElementById(`skill_custom${i}_name`);

        const valueField = document.getElementById(`skill_custom${i}`);



        if (!nameField || !valueField) continue;



        // Handler for value changes

        const createValueHandler = (slot) => {

            return function () {

                const customName = document.getElementById(`skill_custom${slot}_name`)?.value?.trim();

                if (customName && CUSTOM_SKILL_TO_WEAPON_SKILL[customName]) {

                    syncCustomSkillToWeapons(customName, this.value);

                }

            };

        };



        // Handler for name changes (in case user renames to/from a weapon skill)

        const createNameHandler = (slot) => {

            return function () {

                const customName = this.value?.trim();

                if (customName && CUSTOM_SKILL_TO_WEAPON_SKILL[customName]) {

                    const valueField = document.getElementById(`skill_custom${slot}`);

                    syncCustomSkillToWeapons(customName, valueField?.value || '');

                }

            };

        };



        // Remove existing listeners to avoid duplicates

        if (valueField._customWeaponSyncHandler) {

            valueField.removeEventListener('input', valueField._customWeaponSyncHandler);

            valueField.removeEventListener('change', valueField._customWeaponSyncHandler);

        }

        if (nameField._customWeaponSyncHandler) {

            nameField.removeEventListener('input', nameField._customWeaponSyncHandler);

            nameField.removeEventListener('change', nameField._customWeaponSyncHandler);

        }



        // Create and store handlers

        valueField._customWeaponSyncHandler = createValueHandler(i);

        nameField._customWeaponSyncHandler = createNameHandler(i);



        // Add listeners

        valueField.addEventListener('input', valueField._customWeaponSyncHandler);

        valueField.addEventListener('change', valueField._customWeaponSyncHandler);

        nameField.addEventListener('input', nameField._customWeaponSyncHandler);

        nameField.addEventListener('change', nameField._customWeaponSyncHandler);

    }

}



// ========================================

// 1990s SKILL-TO-WEAPON SYNCHRONIZATION

// ========================================



// Flag to prevent XP rolls during sync operations

let isSyncing1990sCheckboxes = false;



// Helper: Get skill value or base chance fallback for 1990s

// Takes a skill field ID (e.g., 'skill_handgun') and returns the value or base chance if empty

function getSkillValueOrBaseChance1990s(skillFieldId, skillDisplayName = null) {

    const skillField = document.getElementById(skillFieldId);

    if (!skillField) return null;



    // Get field value

    let skillValue = skillField.value.trim();



    // If we have a value, return it

    if (skillValue && skillValue !== '0') {

        return skillValue;

    }



    // No value - try to get base chance from ruleset

    if (window.CoC1990sRuleset) {

        try {

            const ruleset = new window.CoC1990sRuleset();

            let base;



            // Special case mappings for skills that don't follow standard naming

            const fieldIdToRulesetName = {

                'skill_smg': 'SMG',

                'skill_machineGun': 'Machine Gun',

                'skill_electricalRepair': 'Electrical Repair',

                'skill_firstAid': 'First Aid',

                'skill_naturalHistory': 'Natural History',

                'skill_artCraft': 'Art/Craft',

                'skill_creditRating': 'Credit Rating',

                'skill_libraryUse': 'Library Use',

                'skill_spotHidden': 'Spot Hidden',

                'skill_mechanicalRepair': 'Mechanical Repair',

                'skill_operateHeavyMachine': 'Operate Heavy Machine',

                'skill_languageOwn': 'Language Own',

                'skill_languageOther': 'Language Other',

                'skill_computerUse': 'Computer Use',

                'skill_fastTalk': 'Fast Talk',

                'skill_martialArts': 'Martial Arts',

                'skill_cthulhuMythos': 'Cthulhu Mythos'

            };



            // 1. First check special case mapping

            if (fieldIdToRulesetName[skillFieldId]) {

                base = ruleset.getSkillBaseChance(fieldIdToRulesetName[skillFieldId]);

            }



            // 2. Try the field ID name capitalized (e.g., 'skill_club' -> 'Club')

            if (base === undefined || base === 0) {

                const fieldSkillName = skillFieldId.replace('skill_', '');

                const fieldNameCapitalized = fieldSkillName.charAt(0).toUpperCase() + fieldSkillName.slice(1);

                base = ruleset.getSkillBaseChance(fieldNameCapitalized);

            }



            // 3. Try spaced camelCase of field name (e.g., 'machineGun' -> 'Machine Gun')

            if (base === undefined || base === 0) {

                const fieldSkillName = skillFieldId.replace('skill_', '');

                const spaced = fieldSkillName.replace(/([A-Z])/g, ' $1').trim();

                const spacedCapitalized = spaced.charAt(0).toUpperCase() + spaced.slice(1);

                base = ruleset.getSkillBaseChance(spacedCapitalized);

            }



            // 4. If display name provided and different from field name, try it too

            if ((base === undefined || base === 0) && skillDisplayName) {

                base = ruleset.getSkillBaseChance(skillDisplayName);

                if (base === undefined || base === 0) {

                    const displayCapitalized = skillDisplayName.charAt(0).toUpperCase() + skillDisplayName.slice(1);

                    base = ruleset.getSkillBaseChance(displayCapitalized);

                }

            }



            // Handle dynamic base values (like DEX*2, EDU*5)

            if (typeof base === 'string') {

                if (base === 'DEX*2') {

                    const dexEl = document.getElementById('dex');

                    if (dexEl) base = (parseInt(dexEl.value) || 0) * 2;

                } else if (base === 'EDU*5') {

                    const eduEl = document.getElementById('edu');

                    if (eduEl) base = (parseInt(eduEl.value) || 0) * 5;

                } else if (!isNaN(parseInt(base))) {

                    base = parseInt(base);

                }

            }



            if (base !== undefined && base !== null && base !== 0) {

                return String(base);

            }

        } catch (err) {

            // Silent fail

        }

    }



    // No base chance found, return the original empty value

    return skillValue;

}



// 1990s skill field ID to weapon skill name mapping

// Maps skill field IDs to the weapon skill categories they represent

// For FIREARMS: Uses skill extraction from 'Firearms (X)' format

// For HTH weapons: Uses direct name mapping via WEAPON_NAME_TO_SKILL_FIELD_1990S

const SKILL_FIELD_TO_WEAPON_SKILL_1990S = {

    // Firearms - extracted from 'Firearms (X)' format (skill extraction works well here)

    'skill_handgun': 'Handgun',

    'skill_rifle': 'Rifle',

    'skill_shotgun': 'Shotgun',

    'skill_smg': 'SMG',

    'skill_machineGun': 'MG',

    // HTH weapons - these use direct name mapping, NOT skill extraction

    // (because multiple weapon types share 'Fighting (Brawl)' in the database)

    'skill_throw': null,      // Uses direct mapping

    'skill_knife': null,      // Uses direct mapping

    'skill_axe': null,        // Uses direct mapping

    'skill_sword': null,      // Uses direct mapping

    'skill_sabre': null,      // Uses direct mapping

    'skill_blackjack': null,  // Uses direct mapping

    'skill_club': null,       // Uses direct mapping

    // Combat maneuvers - can be linked to custom weapons

    'skill_fist': null,       // Uses direct mapping (for Fist/Punch)

    'skill_kick': null,       // Uses direct mapping

    'skill_headbutt': null,   // Uses direct mapping

    'skill_grapple': null,    // Uses direct mapping

    // Additional combat skills that weapons can be linked to

    'skill_martialArts': null, // Uses direct mapping

    'skill_dodge': null        // Uses direct mapping

};



// Mapping from weapon names to their specific skill field

// Used for HTH weapons where a specific skill field exists on the sheet

// NOTE: Fixed weapons 1-4 (Fist/Punch, Head Butt, Kick, Grapple) are NOT included

//       because they have no corresponding skill field - each has its own base value

const WEAPON_NAME_TO_SKILL_FIELD_1990S = {

    // Blackjack-type weapons

    'Blackjack': 'skill_blackjack',

    // Club-type weapons

    'Large Club': 'skill_club',

    'Small Club': 'skill_club',

    'Burning Torch': 'skill_club',

    'Taser (contact)': 'skill_club',

    // Knife-type weapons

    'Fighting Knife': 'skill_knife',

    'Butcher Knife': 'skill_knife',

    'Small Knife': 'skill_knife',

    // Axe-type weapons

    'Wood Axe': 'skill_axe',

    'Hatchet / Sickle': 'skill_axe',

    // Sword-type weapons

    'Fencing Foil, sharpened': 'skill_sword',

    'Sword Cane': 'skill_sword',

    'Rapier / Heavy Epee': 'skill_sword',

    // Sabre-type weapons

    'Cavalier Sabre': 'skill_sabre',

    // Throw weapons

    'Throwing Knife': 'skill_throw',

    'Shuriken': 'skill_throw',

    'Hatchet (Thrown)': 'skill_throw'

};



// Helper function to extract skill name from weapon skill format

// e.g., 'Firearms (Handgun)' -> 'Handgun', 'Fighting (Sword)' -> 'Sword', 'Throw' -> 'Throw'

function extractSkillName1990s(weaponSkill) {

    if (!weaponSkill) return null;

    const parenMatch = weaponSkill.match(/\(([^)]+)\)/);

    if (parenMatch) {

        return parenMatch[1].trim();

    }

    return weaponSkill.trim();

}



// Fixed weapon names for 1990s weapons 1-4 (printed on sheet)

const FIXED_WEAPON_NAMES_1990S = {

    1: 'Fist/Punch',

    2: 'Head Butt',

    3: 'Kick',

    4: 'Grapple'

};



// Get weapon name for a weapon slot (handles fixed weapons 1-4)

function getWeaponName1990s(weaponNumber) {

    // Check for fixed weapon names first (same for 1990s and 5e-1920s)

    if (FIXED_WEAPON_NAMES_1990S[weaponNumber]) {

        return FIXED_WEAPON_NAMES_1990S[weaponNumber];

    }

    // Otherwise get from input field
    const weaponNameField = document.getElementById(`weapon${weaponNumber}_name`) || document.getElementById(`modern_weapon${weaponNumber}_name`);
    if (!weaponNameField) return '';

    // For 5e-1920s, use the full weapon name from data attribute (not the short display name)
    if (document.body.classList.contains('system-coc-5e-1920s') && weaponNameField.dataset.fullWeaponName) {
        return weaponNameField.dataset.fullWeaponName;
    }

    return weaponNameField.value.trim();

}



// Check if a weapon matches a skill field (using both mappings)

function weaponMatchesSkill1990s(weaponName, skillFieldId, weaponDb) {

    if (!weaponName) return false;



    // First check direct weapon name to skill field mapping

    const directSkillField = WEAPON_NAME_TO_SKILL_FIELD_1990S[weaponName];

    if (directSkillField === skillFieldId) return true;



    // Fall back to skill category matching

    const weaponSkillName = SKILL_FIELD_TO_WEAPON_SKILL_1990S[skillFieldId];

    if (!weaponSkillName) return false;



    const weaponData = weaponDb[weaponName];

    if (!weaponData) return false;



    const extractedSkill = extractSkillName1990s(weaponData.skill);

    return extractedSkill === weaponSkillName;

}



// Check if a weapon is explicitly linked to a skill via dataset.weaponSkill

function weaponHasExplicitLink1990s(weaponNumber, skillFieldId) {

    const weaponAttackField = document.getElementById(`weapon${weaponNumber}_attack`);

    if (!weaponAttackField || !weaponAttackField.dataset.weaponSkill) return false;



    const linkedSkill = weaponAttackField.dataset.weaponSkill.toLowerCase();

    // Extract skill name from skillFieldId (e.g., 'skill_knife' -> 'knife', 'skill_machineGun' -> 'machinegun')

    const skillName = skillFieldId.replace('skill_', '').toLowerCase();



    // Map of linked skill names to normalized skill field names

    const linkedSkillToFieldName = {

        // Firearms

        'handgun': 'handgun',

        'rifle': 'rifle',

        'shotgun': 'shotgun',

        'smg': 'smg',

        'machinegun': 'machinegun',

        'machine gun': 'machinegun',

        'mg': 'machinegun',

        'heavy weapons': 'heavyweapons',

        'heavyweapons': 'heavyweapons',

        'bow': 'bow',

        'demolitions': 'demolitions',

        // HTH Weapons

        'throw': 'throw',

        'knife': 'knife',

        'axe': 'axe',

        'sword': 'sword',

        'sabre': 'sabre',

        'spear': 'spear',

        'club': 'club',

        'blackjack': 'blackjack',

        'brawl': 'club',

        'garrote': 'garrote',

        'whip': 'whip',

        'chainsaw': 'chainsaw',

        // Combat maneuvers

        'fist': 'fist',

        'kick': 'kick',

        'headbutt': 'headbutt',

        'grapple': 'grapple',

        // Additional combat skills

        'martial arts': 'martialarts',

        'martialarts': 'martialarts',

        'dodge': 'dodge',

        'dex x5': 'dex',

        'electrical repair': 'electricalrepair'

    };



    // Normalize both sides for comparison

    const normalizedLinked = linkedSkillToFieldName[linkedSkill] || linkedSkill;

    const normalizedField = skillName;



    return normalizedLinked === normalizedField;

}



// Check if weapon matches skill (either via database OR explicit link)

function weaponMatchesSkillOrLink1990s(weaponNumber, skillFieldId, weaponDb) {

    const weaponName = getWeaponName1990s(weaponNumber);



    // Skip empty weapon lines - don't sync to weapons without a name

    if (!weaponName || weaponName.trim() === '') {

        return false;

    }



    // Check explicit link first

    if (weaponHasExplicitLink1990s(weaponNumber, skillFieldId)) {

        return true;

    }



    // Fall back to database matching

    if (weaponMatchesSkill1990s(weaponName, skillFieldId, weaponDb)) {

        return true;

    }



    return false;

}



// Sync skill value to all weapons that use that skill (1990s only)

function syncSkillToWeapons1990s(skillFieldId) {

    if (is7eSystem()) return;



    const skillField = document.getElementById(skillFieldId);

    if (!skillField) return;



    // Get skill value with base chance fallback for empty fields

    const skillValue = getSkillValueOrBaseChance1990s(skillFieldId);

    const weaponDb = getWeaponDatabase();



    // Find all weapons that use this skill and update their attack values

    // Check weapons 1-9 (HTH)

    for (let i = 1; i <= 9; i++) {

        const weaponAttackField = document.getElementById(`weapon${i}_attack`);

        if (!weaponAttackField) continue;



        // Check if this weapon uses the skill (via database OR explicit link)

        if (weaponMatchesSkillOrLink1990s(i, skillFieldId, weaponDb)) {

            if (weaponAttackField.value !== skillValue) {

                weaponAttackField.value = skillValue;

                handleAttackChange(i);

            }

        }

    }



    // Check weapon rows 11-19 (Firearms)

    for (let i = 11; i <= 19; i++) {

        const weaponAttackField = document.getElementById(`weapon${i}_attack`);

        if (!weaponAttackField) continue;



        // Check if this weapon uses the skill (via database OR explicit link)

        if (weaponMatchesSkillOrLink1990s(i, skillFieldId, weaponDb)) {

            if (weaponAttackField.value !== skillValue) {

                weaponAttackField.value = skillValue;

                handleAttackChange(i);

            }

        }

    }

}



// Sync skill XP checkbox to weapon XP checkboxes (1990s only)

function syncSkillCheckToWeapons1990s(skillCheckId) {

    if (is7eSystem()) return;



    const skillCheck = document.getElementById(skillCheckId);

    if (!skillCheck) return;



    // Extract skill field ID from check ID

    const skillName = skillCheckId.replace('check_', '');

    const skillFieldId = `skill_${skillName}`;



    const weaponDb = getWeaponDatabase();



    // Set flag to prevent XP rolls from being triggered during sync

    isSyncing1990sCheckboxes = true;



    try {

        // Find all weapons that use this skill and sync their XP checkboxes

        // Check weapons 1-9 (HTH)

        for (let i = 1; i <= 9; i++) {

            const weaponCheck = document.getElementById(`check_weapon${i}`);

            if (!weaponCheck) continue;



            // Check if this weapon uses the skill (via database OR explicit link)

            if (weaponMatchesSkillOrLink1990s(i, skillFieldId, weaponDb)) {

                if (weaponCheck.checked !== skillCheck.checked) {

                    weaponCheck.checked = skillCheck.checked;

                }

            }

        }



        // Check weapon rows 11-19 (Firearms)

        for (let i = 11; i <= 19; i++) {

            const weaponCheck = document.getElementById(`check_weapon${i}`);

            if (!weaponCheck) continue;



            // Check if this weapon uses the skill (via database OR explicit link)

            if (weaponMatchesSkillOrLink1990s(i, skillFieldId, weaponDb)) {

                if (weaponCheck.checked !== skillCheck.checked) {

                    weaponCheck.checked = skillCheck.checked;

                }

            }

        }

    } finally {

        // Always reset flag

        isSyncing1990sCheckboxes = false;

    }

}



// Sync weapon XP checkbox to corresponding skill XP checkbox (1990s only)

function syncWeaponCheckToSkill1990s(weaponNumber) {

    if (is7eSystem()) return;



    const weaponCheck = document.getElementById(`check_weapon${weaponNumber}`);

    if (!weaponCheck) return;



    const weaponAttackField = document.getElementById(`weapon${weaponNumber}_attack`);

    const weaponName = getWeaponName1990s(weaponNumber);



    // Skip empty weapon lines - don't sync from weapons without a name

    if (!weaponName || weaponName.trim() === '') return;



    let checkId = null;



    // First check for explicit link via dataset.weaponSkill

    if (weaponAttackField && weaponAttackField.dataset.weaponSkill) {

        const linkedSkill = weaponAttackField.dataset.weaponSkill.toLowerCase();

        // Map linked skill name to check ID

        const skillToCheckId = {

            // Firearms

            'handgun': 'check_handgun',

            'rifle': 'check_rifle',

            'shotgun': 'check_shotgun',

            'smg': 'check_smg',

            'machinegun': 'check_machineGun',

            'machine gun': 'check_machineGun',

            'mg': 'check_machineGun',

            'heavy weapons': 'check_heavyWeapons',

            'heavyweapons': 'check_heavyWeapons',

            'bow': 'check_bow',

            'demolitions': 'check_demolitions',

            // HTH Weapons

            'throw': 'check_throw',

            'knife': 'check_knife',

            'axe': 'check_axe',

            'sword': 'check_sword',

            'sabre': 'check_sabre',

            'spear': 'check_spear',

            'club': 'check_club',

            'blackjack': 'check_blackjack',

            'brawl': 'check_club',

            'garrote': 'check_garrote',

            'whip': 'check_whip',

            'chainsaw': 'check_chainsaw',

            // Combat maneuvers

            'fist': 'check_fist',

            'kick': 'check_kick',

            'headbutt': 'check_headbutt',

            'grapple': 'check_grapple',

            // Additional combat skills

            'martial arts': 'check_martialArts',

            'martialarts': 'check_martialArts',

            'dodge': 'check_dodge',

            'dex x5': 'check_dex',

            'electrical repair': 'check_electricalRepair'

        };

        checkId = skillToCheckId[linkedSkill];

    }



    // If no explicit link, try database mapping

    if (!checkId && weaponName) {

        // First check if weapon has a direct mapping to skill field

        let skillFieldId = WEAPON_NAME_TO_SKILL_FIELD_1990S[weaponName];



        if (skillFieldId) {

            // Direct mapping found - extract check ID from skill field ID

            checkId = skillFieldId.replace('skill_', 'check_');

        } else {

            // No direct mapping, use the weapon database to find skill

            const weaponDb = getWeaponDatabase();

            const weaponData = weaponDb[weaponName];

            if (weaponData && weaponData.skill) {

                // Extract skill name from parenthetical format (e.g., 'Firearms (Handgun)' -> 'Handgun')

                const extractedSkill = extractSkillName1990s(weaponData.skill);

                if (extractedSkill) {

                    // Map extracted skill names back to check IDs

                    const skillToCheckId = {

                        // Firearms

                        'Handgun': 'check_handgun',

                        'Rifle': 'check_rifle',

                        'Shotgun': 'check_shotgun',

                        'SMG': 'check_smg',

                        'MG': 'check_machineGun',

                        'Heavy': 'check_heavyWeapons',

                        'Bow': 'check_bow',

                        // HTH Weapons

                        'Throw': 'check_throw',

                        'Knife': 'check_knife',

                        'Axe': 'check_axe',

                        'Sword': 'check_sword',

                        'Sabre': 'check_sabre',

                        'Spear': 'check_spear',

                        'Club': 'check_club',

                        'Blackjack': 'check_blackjack',

                        'Brawl': 'check_club',

                        'Garrote': 'check_garrote',

                        'Whip': 'check_whip',

                        'Chainsaw': 'check_chainsaw',

                        // Combat maneuvers

                        'Fist': 'check_fist',

                        'Kick': 'check_kick',

                        'Headbutt': 'check_headbutt',

                        'Grapple': 'check_grapple',

                        // Additional combat skills

                        'Martial Arts': 'check_martialArts',

                        'Dodge': 'check_dodge'

                    };

                    checkId = skillToCheckId[extractedSkill];

                }

            }

        }

    }



    if (!checkId) return;

    const skillCheck = document.getElementById(checkId);



    if (skillCheck) {

        if (skillCheck.checked !== weaponCheck.checked) {

            // Set flag to prevent XP rolls from being triggered during sync

            isSyncing1990sCheckboxes = true;

            try {

                skillCheck.checked = weaponCheck.checked;

                // Cascade to all other weapons using this skill

                syncSkillCheckToWeapons1990s(checkId);

            } finally {

                isSyncing1990sCheckboxes = false;

            }

        }

    }

}



// Sync weapon attack value to corresponding skill value (1990s only)

function syncWeaponAttackToSkill1990s(weaponNumber) {

    if (is7eSystem()) return;



    const weaponAttackField = document.getElementById(`weapon${weaponNumber}_attack`);

    if (!weaponAttackField) return;



    // Skip empty weapon lines - don't sync from weapons without a name

    const weaponName = getWeaponName1990s(weaponNumber);

    if (!weaponName || weaponName.trim() === '') return;



    let skillFieldId = null;



    // First check for explicit link via dataset.weaponSkill (highest priority)

    if (weaponAttackField.dataset.weaponSkill) {

        const linkedSkill = weaponAttackField.dataset.weaponSkill.toLowerCase();

        // Map the linked skill name to skill field ID

        const skillNameToFieldId = {

            // Firearms

            'handgun': 'skill_handgun',

            'rifle': 'skill_rifle',

            'shotgun': 'skill_shotgun',

            'smg': 'skill_smg',

            'machinegun': 'skill_machineGun',

            'machine gun': 'skill_machineGun',

            'mg': 'skill_machineGun',

            'heavy weapons': 'skill_heavyWeapons',

            'heavyweapons': 'skill_heavyWeapons',

            'bow': 'skill_bow',

            'demolitions': 'skill_demolitions',

            // HTH Weapons

            'throw': 'skill_throw',

            'knife': 'skill_knife',

            'axe': 'skill_axe',

            'sword': 'skill_sword',

            'sabre': 'skill_sabre',

            'spear': 'skill_spear',

            'club': 'skill_club',

            'blackjack': 'skill_blackjack',

            'brawl': 'skill_club',

            'garrote': 'skill_garrote',

            'whip': 'skill_whip',

            'chainsaw': 'skill_chainsaw',

            // Combat maneuvers

            'fist': 'skill_fist',

            'kick': 'skill_kick',

            'headbutt': 'skill_headbutt',

            'grapple': 'skill_grapple',

            // Additional combat skills

            'martial arts': 'skill_martialArts',

            'martialarts': 'skill_martialArts',

            'dodge': 'skill_dodge',

            'dex x5': 'skill_dex',

            'electrical repair': 'skill_electricalRepair'

        };

        skillFieldId = skillNameToFieldId[linkedSkill];

    }



    // If no explicit link, try database matching

    if (!skillFieldId) {

        // Check if weapon has a direct mapping to skill field

        skillFieldId = WEAPON_NAME_TO_SKILL_FIELD_1990S[weaponName];



        // If no direct mapping, use the weapon database to find skill

        if (!skillFieldId) {

            const weaponDb = getWeaponDatabase();

            const weaponData = weaponDb[weaponName];

            if (!weaponData || !weaponData.skill) return;



            // Extract skill name from parenthetical format (e.g., 'Firearms (Handgun)' -> 'Handgun')

            const extractedSkill = extractSkillName1990s(weaponData.skill);

            if (!extractedSkill) return;



            // Map extracted skill names back to skill field IDs

            const skillToFieldId = {

                // Firearms

                'Handgun': 'skill_handgun',

                'Rifle': 'skill_rifle',

                'Shotgun': 'skill_shotgun',

                'SMG': 'skill_smg',

                'MG': 'skill_machineGun',

                'Heavy': 'skill_heavyWeapons',

                'Bow': 'skill_bow',

                // HTH Weapons

                'Throw': 'skill_throw',

                'Knife': 'skill_knife',

                'Axe': 'skill_axe',

                'Sword': 'skill_sword',

                'Sabre': 'skill_sabre',

                'Spear': 'skill_spear',

                'Club': 'skill_club',

                'Blackjack': 'skill_blackjack',

                'Brawl': 'skill_club',

                'Garrote': 'skill_garrote',

                'Whip': 'skill_whip',

                'Chainsaw': 'skill_chainsaw',

                // Combat maneuvers

                'Fist': 'skill_fist',

                'Kick': 'skill_kick',

                'Headbutt': 'skill_headbutt',

                'Grapple': 'skill_grapple',

                // Additional combat skills

                'Martial Arts': 'skill_martialArts',

                'Dodge': 'skill_dodge'

            };

            skillFieldId = skillToFieldId[extractedSkill];

        }

    }



    if (!skillFieldId) return;

    const skillField = document.getElementById(skillFieldId);



    if (skillField) {

        const newValue = weaponAttackField.value;

        if (skillField.value !== newValue) {

            skillField.value = newValue;

            // Cascade to all other weapons using this skill

            syncSkillToWeapons1990s(skillFieldId);

        }

    }

}



// Set up listeners for 1990s skill-to-weapon sync

function setupSkillToWeaponSync1990s() {

    // Set up skill value listeners

    Object.keys(SKILL_FIELD_TO_WEAPON_SKILL_1990S).forEach(skillFieldId => {

        const skillField = document.getElementById(skillFieldId);

        if (skillField) {

            // Remove existing listeners to avoid duplicates

            if (skillField._weaponSyncHandler1990s) {

                skillField.removeEventListener('input', skillField._weaponSyncHandler1990s);

                skillField.removeEventListener('change', skillField._weaponSyncHandler1990s);

            }



            // Create and store handler

            skillField._weaponSyncHandler1990s = function () {

                syncSkillToWeapons1990s(skillFieldId);

            };



            skillField.addEventListener('input', skillField._weaponSyncHandler1990s);

            skillField.addEventListener('change', skillField._weaponSyncHandler1990s);

        }



        // Set up skill checkbox listeners

        const checkId = skillFieldId.replace('skill_', 'check_');

        const skillCheck = document.getElementById(checkId);

        if (skillCheck) {

            if (skillCheck._weaponCheckSyncHandler1990s) {

                skillCheck.removeEventListener('change', skillCheck._weaponCheckSyncHandler1990s);

            }



            skillCheck._weaponCheckSyncHandler1990s = function () {

                // Skip if already syncing to prevent recursion

                if (isSyncing1990sCheckboxes) return;

                syncSkillCheckToWeapons1990s(checkId);

            };



            skillCheck.addEventListener('change', skillCheck._weaponCheckSyncHandler1990s);

        }

    });



    // Set up weapon checkbox and attack field listeners for reverse sync

    const weaponRows = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19];

    weaponRows.forEach(i => {

        const weaponCheck = document.getElementById(`check_weapon${i}`);

        const weaponAttack = document.getElementById(`weapon${i}_attack`);



        if (weaponCheck) {

            if (weaponCheck._skillSyncHandler1990s) {

                weaponCheck.removeEventListener('change', weaponCheck._skillSyncHandler1990s);

            }



            weaponCheck._skillSyncHandler1990s = function () {

                // Skip if already syncing to prevent recursion

                if (isSyncing1990sCheckboxes) return;

                syncWeaponCheckToSkill1990s(i);

            };



            weaponCheck.addEventListener('change', weaponCheck._skillSyncHandler1990s);

        }



        if (weaponAttack) {

            if (weaponAttack._skillSyncHandler1990s) {

                weaponAttack.removeEventListener('input', weaponAttack._skillSyncHandler1990s);

                weaponAttack.removeEventListener('change', weaponAttack._skillSyncHandler1990s);

            }



            weaponAttack._skillSyncHandler1990s = function () {

                syncWeaponAttackToSkill1990s(i);

            };



            weaponAttack.addEventListener('input', weaponAttack._skillSyncHandler1990s);

            weaponAttack.addEventListener('change', weaponAttack._skillSyncHandler1990s);

        }

    });

}



// Expose skill-to-weapon sync functions for use by system-selection.js

window.setupSkillToWeaponSync = setupSkillToWeaponSync;

window.setupSkillToWeaponSync1990s = setupSkillToWeaponSync1990s;

window.getSkillValueOrBaseChance1990s = getSkillValueOrBaseChance1990s;



// Helper function to compute weapon damage with damage bonus for 1990s

function computeDamageWithDB1990s(baseDamage) {

    if (baseDamage === 'Special' || !baseDamage) return baseDamage;



    const dbField = document.getElementById('damageBonus');

    const db = dbField ? dbField.value.trim().toLowerCase() : '';



    const hasDbPlaceholder = /db/i.test(baseDamage);

    const hasDbValue = db && db !== 'none' && db !== '0' && db !== 'n/a';



    // If the base damage contains a DB placeholder, replace it with the current DB (or remove it if none)

    if (hasDbPlaceholder) {

        if (!hasDbValue) {

            // Strip the DB placeholder when no DB is present

            return baseDamage.replace(/\s*\+?\s*db/gi, '').trim() || baseDamage;

        }

        const dbWithSign = (db.startsWith('+') || db.startsWith('-')) ? db : `+${db}`;

        return baseDamage.replace(/db/gi, dbWithSign.replace(/^\+/, '')); // keep existing +/- spacing

    }



    // Base damage has no DB placeholder - append the DB if present

    if (hasDbValue) {

        const dbWithSign = (db.startsWith('+') || db.startsWith('-')) ? db : `+${db}`;

        return baseDamage + dbWithSign;

    }



    // No DB to apply

    return baseDamage;

}



// Apply damage bonus placeholder (+DB) to a hand-to-hand weapon line (1990s only)

function applyDamageBonusToHandWeapon(weaponNumber) {

    if (!document.body.classList.contains('system-coc-1990s')) return;

    if (weaponNumber < 1 || weaponNumber > 9) return;



    const damageField = document.getElementById(`weapon${weaponNumber}_damage`);

    if (!damageField) return;



    // Use stored base damage if available; otherwise, treat current value as base

    const currentDamage = damageField.value.trim();

    let baseDamage = damageField.dataset.baseDamage1990s || currentDamage;



    // If base damage hasn't been stored yet, try to strip the currently-applied DB from the visible value

    if (!damageField.dataset.baseDamage1990s) {

        const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

        const stripped = currentDamage

            // remove any literal DB placeholder or previously appended DB dice

            .replace(/\s*\+?\s*db\b/gi, '')

            // remove any explicit dice string if it matches the currently typed DB (e.g., +1d4)

            .replace(/\s*\+?\s*([0-9]+d[0-9]+)\b/gi, (m, dice) => {

                const dbVal = document.getElementById('damageBonus')?.value?.trim()?.toLowerCase();

                return (dbVal && dbVal === dice.toLowerCase()) ? '' : m;

            })

            .trim();

        if (stripped) baseDamage = stripped;

    }



    if (!baseDamage) return;



    // Remember base damage to avoid double-applying DB on future updates

    damageField.dataset.baseDamage1990s = baseDamage;



    // If base is "Special" (e.g., Grapple), leave as-is

    if (/special/i.test(baseDamage)) {

        damageField.value = baseDamage;

        return;

    }



    // Normalize spacing and append literal +DB placeholder

    const baseNoDb = baseDamage.replace(/\s*\+?\s*db\b/gi, '').trim();

    const finalBase = baseNoDb || baseDamage;

    damageField.value = finalBase ? `${finalBase}+db` : 'db';

}



// Initialize fixed weapons for 1990s system (weapon1-4 have fixed names printed on sheet)

function initializeFixedWeapons1990s() {

    if (!document.body.classList.contains('system-coc-1990s')) return;



    // Log when this is called (for debugging timing issues)



    // Fixed weapons for 1990s: weapon1=Fist/Punch, weapon2=Head Butt, weapon3=Kick, weapon4=Grapple

    // All have 1 attack per round

    // baseDamage is without db - we'll compute the full damage dynamically

    const fixedWeapons = {

        1: { name: 'Fist/Punch', baseDamage: 'd3', attack: '50', hp: '-', impale: '-', shots: '1', attacks: '1' },

        2: { name: 'Head Butt', baseDamage: 'd4', attack: '10', hp: '-', impale: '-', shots: '1', attacks: '1' },

        3: { name: 'Kick', baseDamage: 'd6', attack: '25', hp: '-', impale: '-', shots: '1', attacks: '1' },

        4: { name: 'Grapple', baseDamage: 'Special', attack: '25', hp: '-', impale: '-', shots: '', attacks: '1' }

    };





    for (const [weaponNum, data] of Object.entries(fixedWeapons)) {

        const nameField = document.getElementById(`weapon${weaponNum}_name`);

        const attackField = document.getElementById(`weapon${weaponNum}_attack`);

        const damageField = document.getElementById(`weapon${weaponNum}_damage`);

        const hpField = document.getElementById(`weapon${weaponNum}_hp`);

        const impaleField = document.getElementById(`weapon${weaponNum}_impale`);

        const shotsField = document.getElementById(`weapon${weaponNum}_shots`);

        const attacksField = document.getElementById(`weapon${weaponNum}_attacks`);



        // Debug: log field existence

        if (!attackField) {

        }



        // Set the name field (hidden in CSS but needed for data)

        if (nameField && !nameField.value.trim()) {

            nameField.value = data.name;

        }



        // Fill attack field if empty (base chance for fixed melee weapons)

        if (attackField && !attackField.value.trim()) {

            attackField.value = data.attack;

        }

        if (damageField && !damageField.value.trim()) {

            // Store base damage and show placeholder +DB (handled by applyDamageBonusToHandWeapon)

            damageField.dataset.baseDamage1990s = data.baseDamage;

            applyDamageBonusToHandWeapon(parseInt(weaponNum, 10));

        }

        if (hpField && !hpField.value.trim()) {

            hpField.value = data.hp;

        }

        if (impaleField && !impaleField.value.trim()) {

            impaleField.value = data.impale;

        }

        if (shotsField && !shotsField.value.trim()) {

            shotsField.value = data.shots;

        }

        if (attacksField && !attacksField.value.trim()) {

            attacksField.value = data.attacks;

        }

    }

}



// Update fixed weapon damage when damage bonus changes (1990s only)

function updateFixedWeaponsDamage1990s() {

    if (!document.body.classList.contains('system-coc-1990s')) return;



    const fixedWeapons = {

        1: 'd3',

        2: 'd4',

        3: 'd6',

        4: 'Special'

    };



    // Apply DB to fixed weapons (1-4) from their known base damages

    for (const [weaponNum, baseDamage] of Object.entries(fixedWeapons)) {

        const damageField = document.getElementById(`weapon${weaponNum}_damage`);

        if (damageField) {

            damageField.dataset.baseDamage1990s = baseDamage;

            applyDamageBonusToHandWeapon(parseInt(weaponNum, 10));

        }

    }



    // Apply DB to all hand-to-hand rows (1-9) using stored base damage when available

    for (let weaponNum = 1; weaponNum <= 9; weaponNum++) {

        applyDamageBonusToHandWeapon(weaponNum);

    }

}



// Update Taser Dart range when DEX changes (1990s only)

function updateTaserDartRange1990s() {

    if (!document.body.classList.contains('system-coc-1990s')) return;



    const dexField = document.getElementById('dex');

    const dexValue = parseInt(dexField?.value) || 0;

    const taserRange = Math.min(dexValue, 14);



    // Check all weapon slots for Taser Dart

    for (let i = 1; i <= 9; i++) {

        const nameField = document.getElementById(`weapon${i}_name`);

        const rangeField = document.getElementById(`weapon${i}_range`);

        if (nameField && rangeField && nameField.value.trim() === 'Taser Dart') {

            rangeField.value = taserRange > 0 ? `${taserRange} ft` : '0 ft';

        }

    }

}



// Update Mace Spray attack (DEX×5) and range (DEX/2 ft) when DEX changes

function updateMaceSprayStats1990s() {

    if (!document.body.classList.contains('system-coc-1990s')) return;



    const dexField = document.getElementById('dex');

    const dexValue = parseInt(dexField?.value) || 0;

    const maceAttack = dexValue * 5;

    const maceRange = Math.floor(dexValue / 2);



    // Check all weapon slots for Mace Spray

    for (let i = 1; i <= 9; i++) {

        const nameField = document.getElementById(`weapon${i}_name`);

        const attackField = document.getElementById(`weapon${i}_attack`);

        const rangeField = document.getElementById(`weapon${i}_range`);

        if (nameField && nameField.value.trim() === 'Mace Spray') {

            if (attackField) {

                attackField.value = dexValue > 0 ? `${maceAttack}` : '0';

            }

            if (rangeField) {

                rangeField.value = maceRange > 0 ? `${maceRange} ft` : '0 ft';

            }

        }

    }

}



// Export 1990s weapon functions to window for cross-file access

window.initializeFixedWeapons1990s = initializeFixedWeapons1990s;

window.updateFixedWeaponsDamage1990s = updateFixedWeaponsDamage1990s;

window.updateTaserDartRange1990s = updateTaserDartRange1990s;

window.updateMaceSprayStats1990s = updateMaceSprayStats1990s;



// Export weapon selection and visibility functions for system-selection.js

window.handleWeaponSelection = handleWeaponSelection;

window.handleAttackChange = handleAttackChange;

window.clearWeaponLine = clearWeaponLine;

window.updateWeaponCheckboxVisibility = updateWeaponCheckboxVisibility;

window.updateAllWeaponCheckboxVisibility = updateAllWeaponCheckboxVisibility;



// Transfer weapon skill to custom skill slot when deleting a weapon with progress

function transferWeaponToCustomSkill(weaponNumber, weaponName, attackValue, hasXpCheck) {

    // Find an empty custom skill slot

    let emptySlot = -1;

    for (const i of CUSTOM_SKILL_INDICES) {

        const nameField = document.getElementById(`skill_custom${i}_name`);

        if (nameField && !nameField.value.trim()) {

            emptySlot = i;

            break;

        }

    }



    if (emptySlot === -1) {

        // No empty custom skill slots available

        const proceed = confirm(

            `Warning: Weapon "${weaponName}" has skill progress (${attackValue}${hasXpCheck ? ' + XP check' : ''}) but there are no empty custom skill slots available.\n\n` +

            `If you proceed, this skill progress will be lost.\n\n` +

            `Click OK to delete anyway, or Cancel to abort.`

        );

        return proceed; // Return true to proceed, false to cancel

    }



    // Transfer weapon to custom skill

    const customNameField = document.getElementById(`skill_custom${emptySlot}_name`);

    const customValueField = document.getElementById(`skill_custom${emptySlot}`);

    const customDefaultField = document.getElementById(`skill_custom${emptySlot}_default`);



    if (customNameField) {

        customNameField.value = weaponName;

    }

    if (customValueField) {

        customValueField.value = attackValue;

    }

    if (customDefaultField) {

        const baseAttack = WEAPON_DATABASE[weaponName]?.attack || '00';

        customDefaultField.value = `(${baseAttack})`;

    }



    // Transfer XP checkbox if it was checked

    if (hasXpCheck) {

        const customCheckbox = document.getElementById(`check_custom${emptySlot}`);

        if (customCheckbox) {

            customCheckbox.checked = true;

        }

    }

    return true; // Transfer successful

}



// Clear all fields for a weapon line

async function clearWeaponLine(weaponNumber, options = {}) {

    const { skipTransfer = false, confirmMessageOverride = null } = options;



    // Get weapon name for confirmation dialog

    const weaponNameField = document.getElementById(`weapon${weaponNumber}_name`);

    const weaponName = weaponNameField?.value?.trim() || `weapon ${weaponNumber}`;

    const weaponAttackField = document.getElementById(`weapon${weaponNumber}_attack`);

    const weaponCheckbox = document.getElementById(`check_weapon${weaponNumber}`);



    // Check if weapon has skill improvements (over base chance or XP checked)

    const attackValue = weaponAttackField?.value?.trim() || '';

    const hasXpCheck = weaponCheckbox?.checked || false;

    const weaponDB = getWeaponDatabase();

    const baseAttack = weaponDB[weaponName]?.attack || '0';

    const attackNum = parseInt(attackValue) || 0;

    const baseAttackNum = parseInt(baseAttack) || 0;



    const hasSkillProgress = (attackNum > baseAttackNum) || hasXpCheck;



    // If weapon has skill progress, attempt to transfer to custom skill (unless explicitly skipped)

    if (!skipTransfer && hasSkillProgress) {

        const transferResult = transferWeaponToCustomSkill(weaponNumber, weaponName, attackValue, hasXpCheck);



        if (transferResult === false) {

            // User cancelled or transfer failed

            return false;

        }

    }



    // Ask for confirmation using custom dialog

    const confirmMessage = confirmMessageOverride

        ? confirmMessageOverride

        : (weaponName ? `Delete weapon "${weaponName}"?` : `Delete weapon line ${weaponNumber}?`);



    const confirmed = typeof showCustomConfirm === 'function'

        ? await showCustomConfirm(confirmMessage, {

            title: 'Delete Weapon',

            type: 'warning',

            icon: '🗑️',

            confirmText: 'Delete',

            cancelText: 'Cancel',

            confirmDanger: true

        })

        : confirm(confirmMessage);



    if (!confirmed) {

        return false; // User cancelled

    }



    const weaponNum = parseInt(weaponNumber);



    // Determine weapon group and total weapons in that group

    let totalWeapons, groupStart;

    if (weaponNum >= 11 && weaponNum <= 19) {

        // Weapons 11-19 group

        totalWeapons = 19;

        groupStart = 11;

    } else if (weaponNum >= 1 && weaponNum <= 9) {

        // Weapons 1-9 group (1990s uses 1-9; 7e-1920 uses 1-5; 4e and 7e-modern use 1-6)

        const is1990s = document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s');

        const is7e1920 = document.body.classList.contains('system-coc-7e-1920');

        totalWeapons = is1990s ? 9 : (is7e1920 ? 5 : 6);

        groupStart = 1;

    } else {

        // Unknown weapon number

        return false;

    }



    // Shift all weapons below this one up (within the same group)

    for (let i = weaponNum; i < totalWeapons; i++) {

        const currentWeaponNum = i;

        const nextWeaponNum = i + 1;



        // Copy data from next weapon to current weapon

        const fieldNames = ['name', 'shots', 'attack', 'half', 'fifth', 'impale', 'damage', 'range', 'attacks', 'hp', 'ammo', 'malf', 'parry'];



        fieldNames.forEach(fieldName => {

            let currentField = document.getElementById(`weapon${currentWeaponNum}_${fieldName}`);

            if (!currentField) {

                currentField = document.getElementById(`modern_weapon${currentWeaponNum}_${fieldName}`);

            }



            let nextField = document.getElementById(`weapon${nextWeaponNum}_${fieldName}`);

            if (!nextField) {

                nextField = document.getElementById(`modern_weapon${nextWeaponNum}_${fieldName}`);

            }



            if (currentField && nextField) {

                currentField.value = nextField.value;



                // Copy impaling weapon marker if it's the impale field

                if (fieldName === 'impale' && nextField.dataset.isImpaling) {

                    currentField.dataset.isImpaling = nextField.dataset.isImpaling;

                } else if (fieldName === 'impale') {

                    delete currentField.dataset.isImpaling;

                }



                // Copy weapon skill link if it's the attack field

                if (fieldName === 'attack' && nextField.dataset.weaponSkill) {

                    currentField.dataset.weaponSkill = nextField.dataset.weaponSkill;

                } else if (fieldName === 'attack') {

                    delete currentField.dataset.weaponSkill;

                }

            }

        });



        // Copy checkbox state

        let currentCheckbox = document.getElementById(`check_weapon${currentWeaponNum}`);

        if (!currentCheckbox) currentCheckbox = document.getElementById(`modern_check_weapon${currentWeaponNum}`);



        let nextCheckbox = document.getElementById(`check_weapon${nextWeaponNum}`);

        if (!nextCheckbox) nextCheckbox = document.getElementById(`modern_check_weapon${nextWeaponNum}`);



        if (currentCheckbox && nextCheckbox) {

            currentCheckbox.checked = nextCheckbox.checked;

        }

    }



    // Clear the last weapon line in the group

    const lastWeaponNum = totalWeapons;

    const lastFieldNames = ['name', 'shots', 'attack', 'half', 'fifth', 'impale', 'damage', 'range', 'attacks', 'hp', 'ammo', 'malf', 'parry'];



    lastFieldNames.forEach(fieldName => {

        let field = document.getElementById(`weapon${lastWeaponNum}_${fieldName}`);

        if (!field) {

            field = document.getElementById(`modern_weapon${lastWeaponNum}_${fieldName}`);

        }



        if (field) {

            field.value = '';

            if (fieldName === 'impale') {

                delete field.dataset.isImpaling;

            }

            if (fieldName === 'attack') {

                delete field.dataset.weaponSkill;

            }

        }

    });



    // Clear last weapon checkbox

    let lastCheckbox = document.getElementById(`check_weapon${lastWeaponNum}`);

    if (!lastCheckbox) lastCheckbox = document.getElementById(`modern_check_weapon${lastWeaponNum}`);

    if (lastCheckbox) lastCheckbox.checked = false;



    // Recalculate half/fifth values for all weapons in the group after deletion

    for (let i = groupStart; i <= totalWeapons; i++) {

        handleAttackChange(i);

    }



    // Update weapon checkbox visibility for all weapons after deletion

    updateAllWeaponCheckboxVisibility();



    // Trigger auto-save

    autoSave();

    return true;

}



// Hide/show Magic Point checkboxes based on POW value

// Delegates to window.updateMagicPointVisibility from character-wizard.js if available

// This version is a fallback that handles basic visibility

function updateMagicPointVisibility() {

    const powField = document.getElementById('pow');

    if (!powField || !powField.value) return;



    const powValue = parseInt(powField.value);

    if (isNaN(powValue)) return;



    // Check system types

    // is7e1920s: only matches coc-7e (1920s), NOT coc-7e-modern

    const is7e1920s = (document.body.classList.contains('system-coc-7e') || document.body.classList.contains('system-coc-7e-1920')) && !document.body.classList.contains('system-coc-7e-modern');

    const is1990s = document.body.classList.contains('json-sheet');

    const is7eModern = document.body.classList.contains('system-coc-7e-modern');



    // 7e (1920s) and 7e-modern: Max MP = POW / 5

    // All others (4e, Now, 1990s): Max MP = POW

    const is4e = document.body.classList.contains('system-coc-4e');

    const isNow = document.body.classList.contains('system-cthulhu-now');

    const isPowOverFive = is7e1920s || is7eModern;

    const maxMp = isPowOverFive ? Math.floor(powValue / 5) : powValue;

    const maxMpSource = isPowOverFive ? 'POW/5' : 'POW';



    // Mark MP checkboxes as unavailable based on maxMp

    // 1990s and Cthulhu Now have MP boxes up to 37

    const mpMax = 37;
    const mpCheckboxes = [];

    for (let i = 0; i <= mpMax; i++) {

        const checkbox = document.getElementById('mp_' + i);

        if (checkbox) {
            mpCheckboxes.push(checkbox);

            if (i > maxMp) {

                // 1990s and 7e-modern: show red box with X for unavailable

                // Others (7e 1920s, 4e, Now): hide completely

                if (is1990s || is7eModern || is4e || isNow) {

                    checkbox.classList.remove('hidden-by-stat');

                    checkbox.classList.add('unavailable-by-stat');

                    checkbox.dataset.unavailableReason = `Magic Points cannot exceed ${maxMpSource} = ${maxMp}`;

                    checkbox.title = `Unavailable: Max MP is ${maxMp} (${maxMpSource})`;

                } else {

                    checkbox.classList.add('hidden-by-stat');

                    checkbox.classList.remove('unavailable-by-stat');

                    delete checkbox.dataset.unavailableReason;

                }

            } else {

                checkbox.classList.remove('unavailable-by-stat');

                checkbox.classList.remove('hidden-by-stat');

                delete checkbox.dataset.unavailableReason;

                checkbox.title = `MP: ${i}`;

            }

        }

    }

    // Force a repaint so MDVC (and other browsers) reflect MP grid changes
    forcePointGridRepaint(mpCheckboxes);

    // Sweep hover animation to refresh grids after load
    forcePointHoverSweep('mp_', 0, 37);
    const hpSweepMax = (document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s') || document.body.classList.contains('system-coc-7e-1920')) ? 37 : 27;
    forcePointHoverSweep('hp_', 0, hpSweepMax);
    forcePointHoverSweep('sanity_', 0, 99);
    forcePointHoverSweep('san_', 0, 99);
    forcePointHoverSweep('luck_', 0, 99);
    forcePointGridRepaint(mpCheckboxes);

}



// Hide/show Hit Point checkboxes based on max HP

// 7th Edition: (CON+SIZ)/10

// 4th Edition and others: (CON+SIZ)/2

function updateHitPointVisibility() {

    const conField = document.getElementById('con');

    const sizField = document.getElementById('siz');



    if (!conField || !sizField || !conField.value || !sizField.value) return;



    const conValue = parseInt(conField.value);

    const sizValue = parseInt(sizField.value);



    if (isNaN(conValue) || isNaN(sizValue)) return;



    // Check if 7th Edition system (uses different HP formula)

    const is7e = document.body.classList.contains('system-coc-7e') ||

        document.body.classList.contains('system-coc-7e-1920') ||

        document.body.classList.contains('system-coc-7e-modern');



    // 7e: (CON+SIZ)/10, Others: (CON+SIZ)/2

    const maxHP = is7e ? Math.floor((conValue + sizValue) / 10) : Math.round((conValue + sizValue) / 2);

    const formula = is7e ? '(CON+SIZ)/10' : '(CON+SIZ)/2';



    // Mark HP checkboxes as unavailable based on maxHP

    // 1990s-style systems have HP boxes up to 37

    const hpMax = document.body.classList.contains('json-sheet') ? 37 : 27;
    const hpCheckboxes = [];
    for (let i = 0; i <= hpMax; i++) {

        const checkbox = document.getElementById('hp_' + i);

        if (checkbox) {
            hpCheckboxes.push(checkbox);

            if (i > maxHP) {

                checkbox.classList.add('unavailable-by-stat');

                checkbox.classList.remove('hidden-by-stat');

                checkbox.dataset.unavailableReason = `Hit Points cannot exceed ${formula} = ${maxHP}`;

                checkbox.title = `⛔ Unavailable: Max HP is ${maxHP}`;

            } else {

                checkbox.classList.remove('unavailable-by-stat');

                checkbox.classList.remove('hidden-by-stat');

                delete checkbox.dataset.unavailableReason;

                checkbox.title = `Hit Points: ${i}`;

            }

        }

    }
    forcePointGridRepaint(hpCheckboxes);

}



// Hide/show Sanity Point checkboxes based on 99 - Cthulhu Mythos skill

function updateSanityPointVisibility() {

    // Try multiple possible IDs for Cthulhu Mythos skill (varies by system)

    const cthulhuMythosField = document.getElementById('skill_cthulhuMythos') ||

        document.getElementById('skill_cthulhumythos') ||

        document.getElementById('skill_cthulhu_mythos') ||

        document.getElementById('cthulhuMythos');



    // Default to showing all if no Cthulhu Mythos value

    let maxSAN = 99;

    let mythosValue = 0;



    if (cthulhuMythosField && cthulhuMythosField.value) {

        mythosValue = parseInt(cthulhuMythosField.value);

        if (!isNaN(mythosValue)) {

            maxSAN = 99 - mythosValue;

            // Ensure maxSAN is at least 0

            if (maxSAN < 0) maxSAN = 0;

        }

    }



    // Mark SAN checkboxes as unavailable based on maxSAN

    // Handle both san_ prefix (4e, 1990s, Now) and sanity_ prefix (7e)

    const sanCheckboxes = [];
    for (let i = 0; i <= 99; i++) {

        // Try both prefixes

        const checkbox = document.getElementById('san_' + i) || document.getElementById('sanity_' + i);

        if (checkbox) {
            sanCheckboxes.push(checkbox);

            if (i > maxSAN) {

                checkbox.classList.add('unavailable-by-stat');

                checkbox.classList.remove('hidden-by-stat');

                checkbox.dataset.unavailableReason = `Sanity cannot exceed 99 - Cthulhu Mythos (${mythosValue}) = ${maxSAN}`;

                checkbox.title = `⛔ Unavailable: Max SAN is ${maxSAN} (Cthulhu Mythos: ${mythosValue}%)`;

            } else {

                checkbox.classList.remove('unavailable-by-stat');

                checkbox.classList.remove('hidden-by-stat');

                delete checkbox.dataset.unavailableReason;

                checkbox.title = `Sanity: ${i}`;

            }

        }

    }
    forcePointGridRepaint(sanCheckboxes);



    // Update 1990s/1890s max SAN display (99 - Cthulhu Mythos)
    // Only update if those systems are active
    if (document.body.classList.contains('system-coc-1990s') ||
        document.body.classList.contains('system-coc-5e-1890s')) {

        const maxSan1990sField = document.getElementById('maxSan1990s');

        if (maxSan1990sField) {

            maxSan1990sField.value = maxSAN;

        }

    }

}



// Expose visibility functions on window for use by other modules

window.updateMagicPointVisibility = updateMagicPointVisibility;

window.updateHitPointVisibility = updateHitPointVisibility;

window.updateSanityPointVisibility = updateSanityPointVisibility;



/**

 * Show dialog explaining why a point checkbox is unavailable

 * @param {string} reason - The reason the point is unavailable

 * @param {string} checkboxId - The ID of the checkbox clicked

 */

function showUnavailablePointDialog(reason, checkboxId) {

    // Remove any existing dialog

    const existing = document.querySelector('.unavailable-point-dialog-overlay');

    if (existing) existing.remove();



    // Determine type for icon and title

    let icon = '⛔';

    let title = 'Unavailable';

    let typeLabel = 'Point';



    if (checkboxId.includes('mp_')) {

        icon = '✨';

        title = 'Magic Points Limit';

        typeLabel = 'Magic Point';

    } else if (checkboxId.includes('hp_')) {

        icon = '❤️';

        title = 'Hit Points Limit';

        typeLabel = 'Hit Point';

    } else if (checkboxId.includes('san_')) {

        icon = '🧠';

        title = 'Sanity Limit';

        typeLabel = 'Sanity Point';

    }



    // Create overlay

    const overlay = document.createElement('div');

    overlay.className = 'unavailable-point-dialog-overlay';

    overlay.style.cssText = `

        position: fixed;

        top: 0;

        left: 0;

        width: 100%;

        height: 100%;

        background: rgba(0, 0, 0, 0.5);

        display: flex;

        justify-content: center;

        align-items: center;

        z-index: 200001;

        animation: fadeIn 0.2s ease-out;

    `;



    // Create dialog

    const dialog = document.createElement('div');

    dialog.className = 'unavailable-point-dialog';

    dialog.style.cssText = `

        background: linear-gradient(145deg, #2a2a2a, #1a1a1a);

        border: 2px solid #dc3545;

        border-radius: 12px;

        padding: 24px;

        max-width: 400px;

        box-shadow: 0 8px 32px rgba(220, 53, 69, 0.3), 0 0 0 1px rgba(220, 53, 69, 0.2);

        color: #fff;

        text-align: center;

        animation: slideIn 0.3s ease-out;

    `;



    dialog.innerHTML = `

        <div style="font-size: 48px; margin-bottom: 12px;">${icon}</div>

        <h3 style="margin: 0 0 16px 0; color: #dc3545; font-size: 20px;">${title}</h3>

        <p style="margin: 0 0 20px 0; color: #ccc; font-size: 14px; line-height: 1.5;">

            This ${typeLabel} value is <strong style="color: #dc3545;">unavailable</strong>.

        </p>

        <p style="margin: 0 0 24px 0; color: #fff; font-size: 15px; line-height: 1.6; background: rgba(220, 53, 69, 0.15); padding: 12px; border-radius: 8px; border-left: 3px solid #dc3545;">

            ${reason}

        </p>

        <button class="unavailable-dialog-ok" style="

            background: linear-gradient(145deg, #dc3545, #c82333);

            color: white;

            border: none;

            padding: 10px 32px;

            border-radius: 6px;

            cursor: pointer;

            font-size: 14px;

            font-weight: 600;

            transition: all 0.2s;

        ">OK</button>

    `;



    // Add keyframes for animations

    const style = document.createElement('style');

    style.textContent = `

        @keyframes fadeIn {

            from { opacity: 0; }

            to { opacity: 1; }

        }

        @keyframes slideIn {

            from { transform: scale(0.9) translateY(-20px); opacity: 0; }

            to { transform: scale(1) translateY(0); opacity: 1; }

        }

    `;

    document.head.appendChild(style);



    overlay.appendChild(dialog);

    document.body.appendChild(overlay);



    // Handle close

    const closeDialog = () => {

        overlay.style.animation = 'fadeIn 0.2s ease-out reverse';

        dialog.style.animation = 'slideIn 0.2s ease-out reverse';

        setTimeout(() => {

            overlay.remove();

            style.remove();

        }, 200);

    };



    // Button click

    dialog.querySelector('.unavailable-dialog-ok').addEventListener('click', closeDialog);



    // Click outside to close

    overlay.addEventListener('click', (e) => {

        if (e.target === overlay) closeDialog();

    });



    // Escape key to close

    const handleEscape = (e) => {

        if (e.key === 'Escape') {

            closeDialog();

            document.removeEventListener('keydown', handleEscape);

        }

    };

    document.addEventListener('keydown', handleEscape);



    // Focus the OK button

    dialog.querySelector('.unavailable-dialog-ok').focus();

}



/**

 * Show a beautiful XP roll dialog instead of browser confirm()

 * @param {string} skillName - The name of the skill

 * @param {boolean} isWeapon - Whether this is a weapon (attack) or skill

 * @returns {Promise<boolean>} - Resolves to true if user wants to roll, false otherwise

 */

function showXPRollDialog(skillName, isWeapon) {

    return new Promise((resolve) => {

        // Remove any existing dialog

        const existing = document.querySelector('.xp-dialog-overlay');

        if (existing) existing.remove();



        const overlay = document.createElement('div');

        overlay.className = 'xp-dialog-overlay';



        const dialog = document.createElement('div');

        dialog.className = 'xp-dialog';



        const fieldType = isWeapon ? 'attack' : 'skill';



        dialog.innerHTML = `

            <div class="xp-dialog-header">

                <span class="xp-icon">🎲</span>

                <h3>Experience Roll</h3>

            </div>

            <div class="xp-dialog-body">

                <div class="xp-dialog-skill-name">${skillName}</div>

                <div class="xp-dialog-message">

                    You've unchecked this ${fieldType}'s experience box. Would you like to roll for skill improvement?

                </div>

                <div class="xp-dialog-info">

                    <strong>How it works:</strong> Roll 1D100 against your current ${fieldType} value.

                    If you <strong>fail or fumble</strong>, roll 1D6 and add it to your ${fieldType} value!

                </div>

            </div>

            <div class="xp-dialog-footer">

                <button class="xp-dialog-btn xp-dialog-btn-cancel">Cancel</button>

                <button class="xp-dialog-btn xp-dialog-btn-roll">🎲 Roll for XP</button>

            </div>

        `;



        overlay.appendChild(dialog);

        document.body.appendChild(overlay);



        overlay.addEventListener('click', (event) => {
            if (event.detail > 1) {
                event.preventDefault();
                event.stopPropagation();
            }
        }, true);

        // Handle button clicks

        const cancelBtn = dialog.querySelector('.xp-dialog-btn-cancel');

        const rollBtn = dialog.querySelector('.xp-dialog-btn-roll');



        const cleanup = () => {

            overlay.style.animation = 'fadeIn 0.15s ease reverse';

            dialog.style.animation = 'slideIn 0.15s ease reverse';

            setTimeout(() => overlay.remove(), 150);

        };



        cancelBtn.addEventListener('click', () => {

            cleanup();

            resolve(false);

        });



        rollBtn.addEventListener('click', () => {

            cleanup();

            resolve(true);

        });



        // Handle escape key

        const handleKeydown = (e) => {

            if (e.key === 'Escape') {

                cleanup();

                resolve(false);

                document.removeEventListener('keydown', handleKeydown);

            } else if (e.key === 'Enter') {

                cleanup();

                resolve(true);

                document.removeEventListener('keydown', handleKeydown);

            }

        };

        document.addEventListener('keydown', handleKeydown);



        // Handle click outside dialog

        overlay.addEventListener('click', (e) => {

            if (e.target === overlay) {

                cleanup();

                resolve(false);

            }

        });



        // Focus the roll button for keyboard accessibility

        setTimeout(() => rollBtn.focus(), 100);

    });

}

window.showXPRollDialog = showXPRollDialog;



/**

 * Attach XP roll handlers to skill/weapon checkboxes

 * This function can be called after dynamic sheet loading to re-attach event listeners

 * Marks checkboxes with data-xp-attached to avoid duplicate listeners

 */

function attachSkillCheckboxXPHandlers() {

    const checkboxes = document.querySelectorAll('input[type="checkbox"]');

    checkboxes.forEach(checkbox => {

        // Point checkboxes (MP, HP, SAN) are handled via event delegation

        // Skip direct attachment for them

        if (checkbox.id.startsWith('mp_') ||

            checkbox.id.startsWith('hp_') ||

            checkbox.id.startsWith('san_') ||

            checkbox.id.startsWith('sanity_') ||

            checkbox.id.startsWith('luck_')) {

            // Handled via event delegation - no direct listener needed

        } else if (checkbox.id.startsWith('check_')) {

            // Skip if already has listeners attached

            if (checkbox.dataset.xpAttached === 'true') {

                return;

            }



            checkbox.addEventListener('click', (event) => {
                if (event.detail > 1) event.preventDefault();
            });

            // Skill or weapon checkbox - handle experience rolls on uncheck

            checkbox.addEventListener('change', async function (e) {

                // Skip if this is being triggered during 1990s sync operations

                if (typeof isSyncing1990sCheckboxes !== 'undefined' && isSyncing1990sCheckboxes) {

                    autoSave();

                    return;

                }

                // If checkbox was UNCHECKED (changed from checked to unchecked) by user action

                if (!this.checked && e.isTrusted) {

                    // Store checkbox reference

                    const checkboxElement = this;

                    // Get the associated field

                    const fieldId = this.id.replace('check_', '');

                    let field;

                    let isWeapon = false;



                    // Check if it's a weapon checkbox

                    if (fieldId.startsWith('weapon')) {

                        // Weapon checkbox - get attack field

                        field = document.getElementById(fieldId + '_attack');

                        isWeapon = true;

                    } else {

                        // Skill checkbox - get skill value field

                        field = document.getElementById('skill_' + fieldId);

                    }



                    // Get field value or base value

                    let fieldValue = field?.value?.trim();

                    let needsSkillName = false; // Flag to know if we need to get skill name before looking up base value



                    // If field is empty or zero, check for base value from _default field or rules

                    if ((!fieldValue || fieldValue === '0') && !isWeapon) {

                        const baseValueField = document.getElementById('skill_' + fieldId + '_default');

                        if (baseValueField && baseValueField.value.trim()) {

                            // Use value from _default field (custom base value)

                            fieldValue = baseValueField.value.trim().replace(/[()]/g, ''); // Remove parentheses

                        } else {

                            // No custom base value - will use system base value after we get skill name

                            needsSkillName = true;

                        }

                    }



                    // Proceed if we have a field (required for updating value after XP)

                    if (field) {

                        let name;



                        if (isWeapon) {

                            // Get weapon name

                            const weaponNameField = document.getElementById(fieldId + '_name');

                            name = weaponNameField?.value || fieldId;

                        } else {

                            // Get skill name - check for special cases first

                            if (fieldId.match(/custom\d+/)) {

                                // Custom skill - get name from the name field

                                const customNameField = document.getElementById('skill_' + fieldId + '_name');

                                name = customNameField?.value || fieldId;

                            } else if (fieldId.match(/readWrite\d+/)) {

                                // Read/Write skill - get language from type field

                                const typeField = document.getElementById('skill_' + fieldId + '_type');

                                const language = typeField?.value?.trim() || 'language';

                                name = `Read/Write (${language})`;

                            } else if (fieldId.match(/speak\d+/)) {

                                // Speak skill - get language from type field

                                const typeField = document.getElementById('skill_' + fieldId + '_type');

                                const language = typeField?.value?.trim() || 'language';

                                name = `Speak (${language})`;

                            } else if (fieldId === 'drive') {

                                // Drive skill - get type from type field

                                const typeField = document.getElementById('skill_drive_type');

                                const driveType = typeField?.value?.trim() || 'vehicle';

                                name = `Drive (${driveType})`;

                            } else if (fieldId === 'pilot') {

                                // Pilot skill - get type from type field

                                const typeField = document.getElementById('skill_pilot_type');

                                const pilotType = typeField?.value?.trim() || 'aircraft';

                                name = `Pilot (${pilotType})`;

                            } else {

                                // Regular skill - format the ID

                                name = fieldId.replace(/_/g, ' ');

                                name = name.charAt(0).toUpperCase() + name.slice(1);

                            }

                        }



                        // If we still don't have a field value, try to get it from system base values

                        if (needsSkillName && !fieldValue) {

                            const baseValue = getSkillBaseValue(name);

                            if (baseValue > 0) {

                                fieldValue = baseValue.toString();

                            } else {

                                // Base is 0 - still allow XP roll with value 0 (automatic fail)

                                fieldValue = '0';

                            }

                        }



                        // Always proceed with XP roll (even for 0 value - automatic fail per CoC rules)

                        // Use beautiful custom dialog instead of browser confirm()

                        const wantsExperience = await showXPRollDialog(name, isWeapon);



                        if (wantsExperience) {

                            await rollForExperience(field, name, fieldValue, checkboxElement);

                            // Auto-save after XP roll initiated

                            autoSave();

                        } else {

                            // User cancelled - leave checkbox unchecked, just save

                            autoSave();

                        }

                    } else {

                        // Checkbox was checked (normal check action)

                        // Auto-save

                        autoSave();

                    }

                } else {

                    // Not a user action (programmatic change)

                    // Auto-save

                    autoSave();

                }

            });



            // Mark as attached to prevent duplicate listeners

            checkbox.dataset.xpAttached = 'true';

        } else {

            // Regular auto-save for other checkboxes (skip if already attached)

            if (!checkbox.dataset.autoSaveAttached) {

                checkbox.addEventListener('change', autoSave);

                checkbox.dataset.autoSaveAttached = 'true';

            }

        }

    });

}



// Expose for dynamic sheet loading

window.attachSkillCheckboxXPHandlers = attachSkillCheckboxXPHandlers;



// Event Listeners

document.addEventListener('DOMContentLoaded', async () => {

    // Load saved data

    // loadFromLocalStorage();



    // Add change listeners to all text inputs and textareas for auto-save

    const inputs = document.querySelectorAll('input[type="text"], textarea');

    inputs.forEach(input => {

        input.addEventListener('input', autoSave);

        input.addEventListener('change', autoSave);

    });



    // Add change listeners to all checkboxes for auto-save and XP roll handling

    attachSkillCheckboxXPHandlers();



    // Add listeners for auto-calculating derived stats

    const intField = document.getElementById('int');

    const powField = document.getElementById('pow');

    const eduField = document.getElementById('edu');

    const strField = document.getElementById('str');

    const dexField = document.getElementById('dex');

    const sizField = document.getElementById('siz');

    const sanField = document.getElementById('san');

    const conField = document.getElementById('con');

    const ageField = document.getElementById('age');



    if (intField) {

        intField.addEventListener('input', updateDerivedStatsFromRuleset);

        intField.addEventListener('change', updateDerivedStatsFromRuleset);

    }

    if (powField) {

        // Wrap input event to set flag - prevents SAN from updating while typing POW
        powField.addEventListener('input', function() {
            window._powInputEvent = true;
            updateDerivedStatsFromRuleset();
            window._powInputEvent = false;
        });

        powField.addEventListener('change', updateDerivedStatsFromRuleset);

    }

    if (eduField) {

        eduField.addEventListener('input', updateDerivedStatsFromRuleset);

        eduField.addEventListener('change', updateDerivedStatsFromRuleset);

    }

    if (strField) {

        strField.addEventListener('input', updateDerivedStatsFromRuleset);

        strField.addEventListener('change', updateDerivedStatsFromRuleset);

    }

    if (sizField) {

        sizField.addEventListener('input', updateDerivedStatsFromRuleset);

        sizField.addEventListener('change', updateDerivedStatsFromRuleset);

    }

    if (conField) {

        conField.addEventListener('input', updateDerivedStatsFromRuleset);

        conField.addEventListener('change', updateDerivedStatsFromRuleset);

    }

    if (dexField) {

        dexField.addEventListener('input', updateDerivedStatsFromRuleset);

        dexField.addEventListener('change', updateDerivedStatsFromRuleset);

    }

    if (ageField) {

        ageField.addEventListener('input', updateDerivedStatsFromRuleset);

        ageField.addEventListener('change', updateDerivedStatsFromRuleset);

    }



    // Add listeners for Move modifier checkboxes (7e only)

    const movePlusOneCheck = document.getElementById('check_MoveP1');

    const moveMinusOneCheck = document.getElementById('check_MoveM1');

    if (movePlusOneCheck) {

        movePlusOneCheck.addEventListener('change', updateDerivedStatsFromRuleset);

    }

    if (moveMinusOneCheck) {

        moveMinusOneCheck.addEventListener('change', updateDerivedStatsFromRuleset);

    }

    const updatePointGridVisibilityFromStats = () => {
        updateMagicPointVisibility();
        updateHitPointVisibility();
        updateSanityPointVisibility();
        ensurePointGridsSetFromStats();
    };

    const attachPointGridListener = (field) => {
        if (!field || field.dataset.pointGridListenerAttached === 'true') return;
        field.addEventListener('input', updatePointGridVisibilityFromStats);
        field.addEventListener('change', updatePointGridVisibilityFromStats);
        field.dataset.pointGridListenerAttached = 'true';
    };

    // Keep point grids (MP/HP/SAN) in sync with stat changes
    attachPointGridListener(powField);
    attachPointGridListener(conField);
    attachPointGridListener(sizField);
    attachPointGridListener(sanField);



    // Add listener for SAN field to update checkboxes and sanCurrent

    const handleSanFieldEdit = (value) => {
        syncSanEditToGrid(value);
        updateSanCheckboxes(value);
        autoSave();
    };

    if (sanField) {
        sanField.addEventListener('input', () => handleSanFieldEdit(sanField.value));
        sanField.addEventListener('change', () => handleSanFieldEdit(sanField.value));
        sanField.addEventListener('blur', () => handleSanFieldEdit(sanField.value));
        sanField.addEventListener('keyup', () => handleSanFieldEdit(sanField.value));
    }
    // Delegated listener for SAN field (handles dynamic sheet loads)
    if (!document.body.dataset.sanDelegatedListenerAttached) {
        const sanDelegate = (event) => {
            const target = event.target;
            if (target && (target.id === 'san' || target.name === 'san')) {
                handleSanFieldEdit(target.value);
            }
        };
        document.addEventListener('input', sanDelegate, true);
        document.addEventListener('change', sanDelegate, true);
        document.addEventListener('blur', sanDelegate, true);
        document.addEventListener('keyup', sanDelegate, true);
        document.body.dataset.sanDelegatedListenerAttached = 'true';
    }



    // Add listener for Cthulhu Mythos skill to update SAN visibility

    // Try multiple possible IDs (varies by system)

    const mythosFieldIds = ['skill_cthulhuMythos', 'skill_cthulhumythos', 'skill_cthulhu_mythos', 'cthulhuMythos'];

    mythosFieldIds.forEach(fieldId => {

        const field = document.getElementById(fieldId);

        if (field && !field.dataset.sanVisibilityListenerAttached) {

            field.addEventListener('input', updateSanityPointVisibility);

            field.addEventListener('change', updateSanityPointVisibility);

            field.dataset.sanVisibilityListenerAttached = 'true';

        }

    });



    // Add listener for Accounting skill to auto-calculate half/fifth

    const accountingField = document.getElementById('skill_accounting');

    if (accountingField) {

        const updateAccountingDerived = () => {

            const val = parseInt(accountingField.value) || 0;

            const halfField = document.getElementById('skill_accounting_half');

            const fifthField = document.getElementById('skill_accounting_fifth');

            if (halfField) halfField.value = Math.floor(val / 2);

            if (fifthField) fifthField.value = Math.floor(val / 5);

            autoSave(); // Trigger auto-save

        };

        accountingField.addEventListener('input', updateAccountingDerived);

        accountingField.addEventListener('change', updateAccountingDerived);

        // Force initial calculation on load

        updateAccountingDerived();

    }



    // Add listener for Anthropology skill to auto-calculate half/fifth

    const anthropologyField = document.getElementById('skill_anthropology');

    if (anthropologyField) {

        const updateAnthropologyDerived = () => {

            const val = parseInt(anthropologyField.value) || 0;

            const halfField = document.getElementById('skill_anthropology_half');

            const fifthField = document.getElementById('skill_anthropology_fifth');

            if (halfField) halfField.value = Math.floor(val / 2);

            if (fifthField) fifthField.value = Math.floor(val / 5);

            autoSave(); // Trigger auto-save

        };

        anthropologyField.addEventListener('input', updateAnthropologyDerived);

        anthropologyField.addEventListener('change', updateAnthropologyDerived);

        // Force initial calculation on load

        updateAnthropologyDerived();

    }



    // Initialize generic skills with Half/Fifth values

    const genericSkills = ['skill_accounting', 'skill_anthropology', 'skill_appraise', 'skill_artCraft', 'skill_archaeology', 'skill_astronomy', 'skill_bargain', 'skill_botany', 'skill_camouflage', 'skill_chemistry', 'skill_charm', 'skill_climb', 'skill_custom0', 'skill_creditRating', 'skill_cthulhuMythos', 'skill_debate', 'skill_diagnoseDisease', 'skill_custom1', 'skill_custom2', 'skill_disguise', 'skill_dodge', 'skill_driveAuto', 'skill_drive', 'skill_electricalRepair', 'skill_custom3', 'skill_handgun', 'skill_rifle', 'skill_custom10', 'skill_fastTalk', 'skill_fighting', 'skill_firstAid', 'skill_history', 'skill_intimidate', 'skill_jump', 'skill_languageOther', 'skill_custom7', 'skill_custom8', 'skill_languageOwn', 'skill_law', 'skill_libraryUse', 'skill_listen', 'skill_locksmith', 'skill_mechanicalRepair', 'skill_medicine', 'skill_naturalWorld', 'skill_navigate', 'skill_occult', 'skill_operateHeavyMachine', 'skill_persuade', 'skill_pharmacy', 'skill_photography', 'skill_physics', 'skill_pickPocket', 'skill_pilotAircraft', 'skill_pilot', 'skill_psychoanalysis', 'skill_psychology', 'skill_readWriteEng', 'skill_readWrite1', 'skill_ride', 'skill_science', 'skill_sleightOfHand', 'skill_spotHidden', 'skill_stealth', 'skill_survival', 'skill_swim', 'skill_custom11', 'skill_custom12', 'skill_custom13', 'skill_custom14', 'skill_throw', 'skill_track', 'skill_treatDisease', 'skill_treatPoison', 'skill_zoology', 'skill_custom4', 'skill_custom5', 'skill_custom6'];



    const initializeHalfFifth = (skillId) => {

        const field = document.getElementById(skillId);

        if (!field || field.dataset.halfFifthAttached === 'true') return;



        const halfField = document.getElementById(skillId + '_half');

        const fifthField = document.getElementById(skillId + '_fifth');



        const update = () => {

            if (!window.ruleset || !window.ruleset.getCode().startsWith('coc-7e')) return;

            const raw = field.value?.trim() || '';

            const parsed = raw === '' ? NaN : parseInt(raw, 10);

            const halfVal = Number.isFinite(parsed) ? Math.floor(parsed / 2) : '';

            const fifthVal = Number.isFinite(parsed) ? Math.floor(parsed / 5) : '';

            if (halfField) halfField.value = halfVal;

            if (fifthField) fifthField.value = fifthVal;

            autoSave();

        };



        field.addEventListener('input', update);

        field.addEventListener('change', update);

        field.dataset.halfFifthAttached = 'true';

        update();

    };



    window.setup7eSkillHalfFifth = function () {

        genericSkills.forEach(initializeHalfFifth);

    };



    window.setup7eSkillHalfFifth();



    // Special handling for name field - longer debounce to prevent duplicates during editing

    // Remove the default autoSave listeners and add custom debounced listener

    const nameField = document.getElementById('name');

    if (nameField) {

        // Remove default listeners

        nameField.removeEventListener('input', autoSave);

        nameField.removeEventListener('change', autoSave);



        // Add custom debounced listener for local save only (NO sync on timer)

        let nameChangeTimeout;

        const debouncedNameSave = () => {

            clearTimeout(nameChangeTimeout);

            nameChangeTimeout = setTimeout(() => {

                // Save locally only - NO sync to keeper until blur

                saveCurrentCharacter();

                updateCharacterSelect(); // Update dropdown to show new name

                showAutoSaveIndicator();

                // Sync investigator name to back page (1990s)

                const investigatorNameBack = document.getElementById('investigatorNameBack');

                if (investigatorNameBack) {

                    investigatorNameBack.value = nameField.value;

                }

            }, 500); // Short delay for local save only

        };



        nameField.addEventListener('input', debouncedNameSave);

        // On blur (leaving field), sync immediately

        nameField.addEventListener('blur', () => {

            clearTimeout(nameChangeTimeout);

            // Check for duplicate character name — block save/sync if duplicate
            const blurName = nameField.value.trim();
            if (blurName && window.isCharacterNameInUse) {
                const curID = window.getCurrentCharacterID ? window.getCurrentCharacterID() : null;
                if (window.isCharacterNameInUse(blurName, curID)) {
                    // The delegated focusout handler on document shows the warning alert
                    // and re-focuses the field. Don't save or sync.
                    return;
                }
            }

            // Only sync if name is not empty or default

            const currentName = nameField.value.trim();

            if (!currentName || currentName === '' || currentName === 'Investigator') {

                // Don't sync empty or default names - just save locally

                saveCurrentCharacter();

                updateCharacterSelect();

                return;

            }



            saveCurrentCharacter();

            updateCharacterSelect(); // Update dropdown to show new name



            // Ensure polling identity follows the committed name after blur.
            if (!window.isKeeperMode() && window.networkManager && typeof window.networkManager.restartPolling === 'function') {
                window.networkManager.restartPolling();
            }



            const syncSuppressed = typeof window.isSyncSuppressed === 'function'
                ? window.isSyncSuppressed()
                : !!window.suppressSync;
            if (!window.isKeeperMode() && !syncSuppressed) {

                // Immediate sync when leaving name field

                const sheetData = getAllFields();

                sendSheetSync('SL', sheetData);

            }

        });

    }



    // Delegated name-field duplicate check — survives DOM regeneration for dynamic sheets (5e-1920s).
    // Uses focusout (which bubbles, unlike blur) on document to catch any #name field.
    document.addEventListener('focusout', function(e) {
        if (!e.target || e.target.id !== 'name' || e.target.tagName !== 'INPUT') return;
        const blurName = e.target.value.trim();
        if (!blurName || !window.isCharacterNameInUse) return;
        const curID = window.getCurrentCharacterID ? window.getCurrentCharacterID() : null;
        if (window.isCharacterNameInUse(blurName, curID)) {
            if (typeof showCustomAlert === 'function') {
                showCustomAlert(
                    '"' + blurName + '" is already used by another character.\nPlease choose a different name.',
                    { title: 'Duplicate Name', type: 'warning', icon: '⚠️' }
                );
            }
            // Re-focus so the user can fix it
            setTimeout(() => e.target.focus(), 100);
        }
    });

    // Initialize checkbox visibility and SAN values on page load

    if (typeof window.updateDerivedStatsFromRuleset === 'function') {

        window.updateDerivedStatsFromRuleset();

    }



    // Explicitly update breakdowns on load if we are in 7e

    if (window.ruleset && window.ruleset.getCode().startsWith('coc-7e')) {

        if (typeof window.update7eBreakdowns === 'function') window.update7eBreakdowns();

        if (typeof window.update7eSkillBreakdowns === 'function') window.update7eSkillBreakdowns();

    }



    // Only sync SAN checkboxes if NOT in 7e mode (where they're independent)

    // and NOT currently loading a character (loadCharacter handles restoration)

    // This prevents overwriting saved sanity_ checkbox state for 7e

    // Must check localStorage since body class may not be set yet during DOMContentLoaded

    const selectedSystemForSanCheck = appStorage.getItem('coc_selected_system');

    const is7eForSanCheck = selectedSystemForSanCheck && selectedSystemForSanCheck.startsWith('coc-7e');

    if (!is7eForSanCheck && !window.isLoadingCharacter) {

        updateSanCheckboxes();

    }

    updateSanCurrent();



    // Initialize point grid visibility (MP, HP, SAN)

    updateMagicPointVisibility();

    updateHitPointVisibility();

    updateSanityPointVisibility();
    ensurePointGridsSetFromStats();



    // Function to attach weapon event listeners (for both static and dynamically generated sheets)

    window.attachWeaponEventListeners = function () {

        const weaponRanges = [[1, 9], [11, 19]];



        // Initialize weapon impale flags

        weaponRanges.forEach(([start, end]) => {

            for (let i = start; i <= end; i++) {

                const impaleField = document.getElementById(`weapon${i}_impale`);

                if (impaleField && impaleField.value) {

                    const impaleValue = impaleField.value.trim();

                    if (impaleValue && impaleValue !== '-' && impaleValue !== '') {

                        impaleField.dataset.isImpaling = 'true';

                    } else {

                        impaleField.dataset.isImpaling = 'false';

                    }

                }

            }

        });



        // Add event listeners for weapon name fields (auto-fill on change) - weapons 1-9 and 11-19

        weaponRanges.forEach(([start, end]) => {

            for (let i = start; i <= end; i++) {

                let weaponNameField = document.getElementById(`weapon${i}_name`);

                if (!weaponNameField) weaponNameField = document.getElementById(`modern_weapon${i}_name`);

                if (weaponNameField) {

                    const deleteOption = document.getElementById('weaponDeleteOption');

                    const refreshDeleteOption = () => {

                        if (!deleteOption) return;

                        const prefix = weaponNameField.value || '';

                        const base = prefix ? `${prefix} Delete` : 'Delete';

                        deleteOption.value = base;

                        deleteOption.label = base;

                        deleteOption.textContent = base;

                    };



                    weaponNameField.addEventListener('focus', () => {

                        // Store original value on focus (before user starts typing)

                        weaponNameField.dataset.prevWeaponName = weaponNameField.value;

                        refreshDeleteOption();

                    });

                    weaponNameField.addEventListener('input', () => {

                        // Don't update prevWeaponName on input - keep the original focus value

                        refreshDeleteOption();

                        // Update checkbox visibility as user types/clears weapon name

                        updateWeaponCheckboxVisibility(i);

                    });

                    weaponNameField.addEventListener('change', () => {

                        weaponNameField.dataset.suppressBlur = 'true';

                        handleWeaponSelection(i);

                        setTimeout(() => { weaponNameField.dataset.suppressBlur = 'false'; }, 150);

                    });

                }



                // Add event listeners for weapon attack fields (update impale if weapon is impaling)

                let weaponAttackField = document.getElementById(`weapon${i}_attack`);

                if (!weaponAttackField) weaponAttackField = document.getElementById(`modern_weapon${i}_attack`);

                if (weaponAttackField) {

                    weaponAttackField.addEventListener('input', () => handleAttackChange(i));

                    weaponAttackField.addEventListener('change', () => handleAttackChange(i));



                    // Add right-click context menu for weapon skill selection

                    // 1990s: weapons 5-9 and 11-19

                    // 7e-1920: weapons 1-5

                    // 7e-modern: weapons 1-6

                    // Single unified listener to avoid double-attachment for weapons 5-6

                    if ((i >= 1 && i <= 6) || (i >= 5 && i <= 9) || (i >= 11 && i <= 19)) {

                        weaponAttackField.addEventListener('contextmenu', (e) => {

                            e.preventDefault();

                            e.stopPropagation();



                            // Call appropriate menu based on system

                            if (document.body.classList.contains('system-coc-7e-modern') && i >= 1 && i <= 6) {

                                showWeaponSkillContextMenu7eModern(e, i);

                            } else if (document.body.classList.contains('system-coc-7e-1920') && i >= 1 && i <= 5) {

                                showWeaponSkillContextMenu7e1920(e, i);

                            } else if (document.body.classList.contains('system-coc-5e-1920s') && ((i >= 1 && i <= 9) || (i >= 11 && i <= 19))) {

                                showWeaponSkillContextMenu(e, i);

                            } else if ((document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s')) && ((i >= 5 && i <= 9) || (i >= 11 && i <= 19))) {

                                showWeaponSkillContextMenu(e, i);

                            }

                        });

                    }

                }



                // Add event listeners for weapon impale fields (to set isImpaling flag)

                const weaponImpaleField = document.getElementById(`weapon${i}_impale`);

                if (weaponImpaleField) {

                    weaponImpaleField.addEventListener('input', () => {

                        const impaleValue = weaponImpaleField.value.trim();

                        // Set isImpaling flag based on whether field has a numeric value

                        if (impaleValue && impaleValue !== '-' && impaleValue !== '') {

                            weaponImpaleField.dataset.isImpaling = 'true';

                        } else {

                            weaponImpaleField.dataset.isImpaling = 'false';

                        }

                        autoSave();

                    });

                    weaponImpaleField.addEventListener('change', () => {

                        const impaleValue = weaponImpaleField.value.trim();

                        // Set isImpaling flag based on whether field has a numeric value

                        if (impaleValue && impaleValue !== '-' && impaleValue !== '') {

                            weaponImpaleField.dataset.isImpaling = 'true';

                            // Trigger attack change to recalculate impale if needed

                            handleAttackChange(i);

                        } else {

                            weaponImpaleField.dataset.isImpaling = 'false';

                        }

                        autoSave();

                    });

                }

            }

        });

    };  // ===== SPLASH SCREEN LOGIC =====
    document.addEventListener('DOMContentLoaded', () => {
        const splash = document.getElementById('splash-screen');
        if (splash) {
            // Minimum display time of 1.5 seconds for branding
            setTimeout(() => {
                splash.classList.add('fade-out');

                // Remove from DOM after transition completes to free memory
                setTimeout(() => {
                    splash.style.display = 'none';
                }, 500); // Matches CSS transition time
            }, 1500);
        }
    });


    // Call it immediately for static sheets (4e, etc.)

    attachWeaponEventListeners();



    // Add event listeners for weapon clear buttons

    const weaponClearButtons = document.querySelectorAll('.weapon-clear-btn');

    weaponClearButtons.forEach(button => {

        button.addEventListener('click', async function () {

            const weaponNumber = this.dataset.weapon;

            if (weaponNumber) {

                await clearWeaponLine(weaponNumber);

            }

        });

    });



    // Initialize weapon datalist with weapon suggestions and delete option

    updateWeaponDatalist();

    updateCustomSkillDatalist();



    // Menu dropdown handling - toggle dropdowns on click

    const menuButtons = document.querySelectorAll('.menu-button');

    function resetVellumStartMenuSearch(startDropdown) {
        if (!startDropdown) return;
        const searchInput = startDropdown.querySelector('#startMenuSearch');
        if (searchInput) {
            searchInput.value = '';
            if (document.activeElement === searchInput) searchInput.blur();
        }
        const results = startDropdown.querySelector('.start-search-results');
        if (results) {
            results.classList.remove('active');
            results.innerHTML = '';
        }
        startDropdown.querySelectorAll(':scope > .menu-submenu-item, :scope > .menu-separator').forEach(item => {
            item.style.display = '';
        });
    }

    function closeVellumStartMenu() {
        const startMenuItem = document.querySelector('.start-menu-item');
        const startDropdown = startMenuItem
            ? startMenuItem.querySelector(':scope > .start-dropdown')
            : document.querySelector('.start-dropdown');
        if (startDropdown) {
            startDropdown.classList.remove('show', 'open');
            startDropdown.style.display = '';
            closeAllOpenSubmenus(startDropdown);
            resetVellumStartMenuSearch(startDropdown);
        }
        if (startMenuItem) startMenuItem.classList.remove('active', 'open');
        const startButton = startMenuItem && startMenuItem.querySelector(':scope > .start-button');
        if (startButton) startButton.setAttribute('aria-expanded', 'false');
    }

    window.closeVellumStartMenu = closeVellumStartMenu;



    menuButtons.forEach(button => {

        button.addEventListener('click', (e) => {

            e.stopPropagation();

            const menuItem = button.parentElement;

            const dropdown = menuItem.querySelector('.menu-dropdown');



            if (!dropdown) {

                return;

            }



            const isOpen = dropdown.classList.contains('show');



            // Close all other dropdowns

            document.querySelectorAll('.menu-dropdown').forEach(d => {

                d.classList.remove('show');

            });
            // Also close any open submenus
            closeAllOpenSubmenus();



            // Toggle this dropdown

            if (!isOpen) {

                dropdown.classList.add('show');
                if (button.classList.contains('start-button')) button.setAttribute('aria-expanded', 'true');
                repositionMenu(dropdown);

            } else {
                if (button.classList.contains('start-button')) button.setAttribute('aria-expanded', 'false');
            }

        });

    });



    // Close dropdowns when clicking outside

    document.addEventListener('click', (e) => {

        if (!e.target.closest('.menu-item')) {

            document.querySelectorAll('.menu-dropdown').forEach(d => {

                d.classList.remove('show');

            });
            // Also close any open submenus
            closeAllOpenSubmenus();
            closeVellumStartMenu();

        }

    });



    // Close dropdown after clicking a menu option (but not submenu parents)

    document.querySelectorAll('.menu-option').forEach(option => {

        option.addEventListener('click', (e) => {

            // Don't close if this is a submenu parent (has-submenu)
            if (option.classList.contains('has-submenu')) {
                return;
            }

            // Close all dropdowns

            document.querySelectorAll('.menu-dropdown').forEach(d => {

                d.classList.remove('show');

            });
            // Also close any open submenus
            closeAllOpenSubmenus();
            closeVellumStartMenu();

        });

    });

    const startDropdown = document.querySelector('.start-dropdown');
    if (startDropdown && !startDropdown.dataset.delegatedCloseAttached) {
        startDropdown.dataset.delegatedCloseAttached = 'true';
        startDropdown.addEventListener('click', (e) => {
            const searchResult = e.target.closest('.start-search-result');
            const option = e.target.closest('.menu-option');
            if (!searchResult && (!option || !startDropdown.contains(option))) return;
            if (option && option.classList.contains('has-submenu')) return;
            if (option && (option.disabled || option.getAttribute('aria-disabled') === 'true')) return;

            const actionable = searchResult || (option && (
                option.tagName === 'BUTTON' ||
                option.tagName === 'A' ||
                option.id ||
                option.hasAttribute('onclick') ||
                option.hasAttribute('data-action') ||
                option.hasAttribute('data-app-id') ||
                option.hasAttribute('data-storage-shortcut') ||
                option.hasAttribute('data-web-shortcut')
            ));
            if (!actionable) return;

            window.setTimeout(closeVellumStartMenu, 0);
        }, true);
    }

    // Reposition a submenu/dropdown so it stays within the viewport
    function repositionMenu(menu) {
        if (!menu) return;
        // Reset any previous adjustment (use setProperty to override CSS !important)
        menu.style.top = '';
        menu.style.left = '';
        menu.style.right = '';
        menu.style.position = '';
        menu.style.width = '';
        menu.style.removeProperty('max-height');
        menu.style.removeProperty('overflow-y');
        menu.style.removeProperty('overflow-x');
        menu.style.removeProperty('overflow');
        menu.classList.remove('flip-left');
        // Wait a frame for layout
        requestAnimationFrame(() => {
            const rect = menu.getBoundingClientRect();
            const vw = window.innerWidth;
            const vh = window.innerHeight;

            if (menu.classList.contains('start-dropdown') && !document.body.classList.contains('vellum-mobile-mode')) {
                const zoom = getWindowManagerZoomScale();
                const bar = document.querySelector('.app-header').getBoundingClientRect();
                const edge = document.body.dataset.taskbarPosition || 'top';
                const vertical = edge === 'left' || edge === 'right';
                const limit = vh - (vertical ? 0 : bar.height) - 4;
                if (rect.height > limit) {
                    menu.style.setProperty('max-height', limit / zoom + 'px', 'important');
                    menu.style.setProperty('overflow-y', 'auto', 'important');
                }
                return;
            }

            // Submenus: use position:fixed to escape parent overflow clipping
            // (parent .start-dropdown may get overflow-y:auto when viewport is short)
            if (menu.classList.contains('menu-submenu')) {
                const parentItem = menu.closest('.menu-submenu-item');
                if (!parentItem) return;
                const parentRect = parentItem.getBoundingClientRect();

                let left = parentRect.right - 5;
                let top = parentRect.top - 5;

                // Flip left if overflows right edge
                if (left + rect.width > vw) {
                    left = parentRect.left - rect.width + 5;
                    if (left < 0) left = 4;
                }
                // Shift up if overflows bottom
                if (top + rect.height > vh) {
                    top = vh - rect.height - 4;
                    if (top < 0) top = 4;
                }

                menu.style.position = 'fixed';
                const zoom = getWindowManagerZoomScale();
                menu.style.left = left / zoom + 'px';
                menu.style.top = top / zoom + 'px';
                return;
            }

            // Non-submenu dropdowns: horizontal overflow
            if (rect.right > vw) {
                menu.style.left = '4px';
                menu.style.right = 'auto';
                menu.style.position = 'fixed';
                menu.style.width = Math.min(vw - 8, 280) + 'px';
            }

            // Vertical overflow
            const currentRect = menu.getBoundingClientRect();
            if (currentRect.bottom > vh) {
                const overflow = currentRect.bottom - vh;
                const currentTop = parseFloat(getComputedStyle(menu).top) || 0;
                let newTop = currentTop - overflow - 8;
                // Don't let the menu go above the viewport top
                const wouldBeTop = currentRect.top - overflow - 8;
                if (wouldBeTop < 0) {
                    // Menu is taller than viewport — cap position at top and add scrollbar
                    newTop = currentTop - currentRect.top + 4;
                    const availHeight = vh - 8;
                    menu.style.setProperty('max-height', availHeight + 'px', 'important');
                    menu.style.setProperty('overflow-y', 'auto', 'important');
                    menu.style.setProperty('overflow-x', 'hidden', 'important');
                }
                menu.style.top = newTop + 'px';
            }
        });
    }

    function resetSubmenuStyles(submenu) {
        if (!submenu) return;
        submenu.style.top = '';
        submenu.style.left = '';
        submenu.style.right = '';
        submenu.style.position = '';
        submenu.style.width = '';
        submenu.style.removeProperty('max-height');
        submenu.style.removeProperty('overflow-y');
        submenu.style.removeProperty('overflow-x');
        submenu.style.removeProperty('overflow');
        submenu.classList.remove('flip-left');
    }

    function closeSubmenuTree(submenuItem) {
        if (!submenuItem) return;
        submenuItem.classList.remove('submenu-open');

        const submenu = submenuItem.querySelector(':scope > .menu-submenu');
        resetSubmenuStyles(submenu);

        submenuItem.querySelectorAll('.menu-submenu-item.submenu-open').forEach(childItem => {
            childItem.classList.remove('submenu-open');
            const childSubmenu = childItem.querySelector(':scope > .menu-submenu');
            resetSubmenuStyles(childSubmenu);
        });
    }

    function closeAllOpenSubmenus(root = document) {
        root.querySelectorAll('.menu-submenu-item.submenu-open').forEach(closeSubmenuTree);
    }

    // Submenu hover repositioning (for desktop) - delegated
    // Note: Submenu toggle is handled by window-manager.js pointerdown handler
    // Uses relatedTarget to only fire when mouse crosses the submenu-item boundary,
    // not when moving between children within the same submenu-item.
    document.addEventListener('mouseenter', (e) => {
        if (!e.target || !e.target.closest) return;
        const submenuItem = e.target.closest('.menu-submenu-item');
        if (!submenuItem) return;
        // Skip if mouse moved between children inside the same submenu item
        if (e.relatedTarget && submenuItem.contains(e.relatedTarget)) return;
        const submenu = submenuItem.querySelector(':scope > .menu-submenu');
        if (submenu) repositionMenu(submenu);
    }, true);
    document.addEventListener('mouseleave', (e) => {
        if (!e.target || !e.target.closest) return;
        const submenuItem = e.target.closest('.menu-submenu-item');
        if (!submenuItem) return;
        // Skip if mouse is still inside this submenu item (moved between children)
        if (e.relatedTarget && submenuItem.contains(e.relatedTarget)) return;
        const submenu = submenuItem.querySelector(':scope > .menu-submenu');
        if (submenu) { submenu.style.top = ''; submenu.style.bottom = ''; submenu.style.position = ''; submenu.style.left = ''; }
    }, true);



    // Button event listeners

    async function runStartEditCommand(command) {
        // Let window-manager route to active app instances first (Notepad/Paint/etc).
        if (typeof window.runStartMenuEditCommand === 'function') {
            try {
                const handled = await window.runStartMenuEditCommand(command);
                if (handled) return true;
            } catch (err) {
                // Fall through to legacy handlers
            }
        }

        switch (command) {
            case 'undo':
                performUndo();
                return true;
            case 'redo':
                performRedo();
                return true;
            case 'cut':
                document.execCommand('cut');
                return true;
            case 'copy':
                document.execCommand('copy');
                return true;
            case 'paste':
                // Try modern Clipboard API first, fall back to execCommand
                try {
                    const text = await navigator.clipboard.readText();
                    const activeElement = document.activeElement;
                    if (activeElement && (activeElement.tagName === 'INPUT' || activeElement.tagName === 'TEXTAREA')) {
                        const start = activeElement.selectionStart;
                        const end = activeElement.selectionEnd;
                        const value = activeElement.value;
                        activeElement.value = value.substring(0, start) + text + value.substring(end);
                        activeElement.selectionStart = activeElement.selectionEnd = start + text.length;
                        activeElement.dispatchEvent(new Event('input', { bubbles: true }));
                    } else {
                        document.execCommand('paste');
                    }
                } catch (e) {
                    // Fall back to execCommand
                    document.execCommand('paste');
                }
                return true;
            default:
                return false;
        }
    }

    var undoBtn = document.getElementById('undoBtn');
    if (undoBtn) undoBtn.addEventListener('click', () => { runStartEditCommand('undo'); });

    var redoBtn = document.getElementById('redoBtn');
    if (redoBtn) redoBtn.addEventListener('click', () => { runStartEditCommand('redo'); });

    // Cut, Copy, Paste handlers
    var cutBtn = document.getElementById('cutBtn');
    if (cutBtn) cutBtn.addEventListener('click', () => { runStartEditCommand('cut'); });

    var copyBtn = document.getElementById('copyBtn');
    if (copyBtn) copyBtn.addEventListener('click', () => { runStartEditCommand('copy'); });

    var pasteBtn = document.getElementById('pasteBtn');
    if (pasteBtn) pasteBtn.addEventListener('click', () => { runStartEditCommand('paste'); });

    var saveBtn = document.getElementById('saveBtn');
    if (saveBtn) saveBtn.addEventListener('click', saveToFile);
    var saveAsBtn = document.getElementById('saveAsBtn');
    if (saveAsBtn) saveAsBtn.addEventListener('click', saveToFileAs);

    const loadFileInput = document.getElementById('loadFile');
    if (loadFileInput) {
        loadFileInput.addEventListener('change', loadFromFile);
    }

    // Unified Load button — shows source choice dialog
    const loadBtn = document.getElementById('loadBtn');
    if (loadBtn) {
        loadBtn.addEventListener('click', async () => {
            if (typeof window.showLoadSourceDialog !== 'function') {
                // Fallback: just open file picker
                loadFileInput?.click();
                return;
            }
            const result = await window.showLoadSourceDialog();
            if (!result.source) return;
            if (result.source === 'server') {
                if (typeof window.showServerOpenDialog !== 'function') return;
                const serverResult = await window.showServerOpenDialog({ recentApp: 'character' });
                if (serverResult.loaded && serverResult.content && typeof window.processServerLoadedData === 'function') {
                    await window.processServerLoadedData(serverResult.content, serverResult.filename);
                }
            } else if (result.source === 'vfs') {
                if (typeof window.showVfsOpenDialog !== 'function') return;
                const vfsResult = await window.showVfsOpenDialog({ recentApp: 'character' });
                if (vfsResult.loaded && vfsResult.content && typeof window.processServerLoadedData === 'function') {
                    await window.processServerLoadedData(String(vfsResult.content), vfsResult.filename);
                }
            } else {
                loadFileInput?.click();
            }
        });
    }

    // Import from text

    const importTextBtn = document.getElementById('importTextBtn');

    if (importTextBtn) {

        importTextBtn.addEventListener('click', openImportTextModal);

    }



    const closeImportTextModalBtn = document.getElementById('closeImportTextModal');

    if (closeImportTextModalBtn) {

        closeImportTextModalBtn.addEventListener('click', closeImportTextModal);

    }



    const cancelImportBtn = document.getElementById('cancelImportBtn');

    if (cancelImportBtn) {

        cancelImportBtn.addEventListener('click', closeImportTextModal);

    }



    const previewImportBtn = document.getElementById('previewImportBtn');

    if (previewImportBtn) {

        previewImportBtn.addEventListener('click', previewImport);

    }



    const confirmImportBtn = document.getElementById('confirmImportBtn');

    if (confirmImportBtn) {

        confirmImportBtn.addEventListener('click', confirmImport);

    }



    const clearBtn = document.getElementById('clearBtn');
    if (clearBtn) clearBtn.addEventListener('click', clearAll);

    const clearAllDataBtn = document.getElementById('clearAllDataBtn');
    if (clearAllDataBtn) clearAllDataBtn.addEventListener('click', clearAllStoredData);

    const clearLogBtn = document.getElementById('clearLogBtn');
    if (clearLogBtn) clearLogBtn.addEventListener('click', clearServerLog);

    const printBtn = document.getElementById('printBtn');
    if (printBtn) printBtn.addEventListener('click', printSheet);



    // Connection status icon click handler - triggers reconnect attempt

    const connectionWarningIcon = document.getElementById('connectionWarningIcon');

    if (connectionWarningIcon) {

        connectionWarningIcon.addEventListener('click', async () => {

            if (window.networkManager) {

                // Trigger reconnect - the icon state change provides visual feedback

                await window.networkManager.tryReconnect();

            }

        });

    }



    // Dark mode toggle

    function toggleDarkMode() {

        const body = document.body;

        const isDarkMode = body.classList.toggle('dark-mode');



        // Save preference

        appStorage.setItem('coc_dark_mode', isDarkMode ? 'true' : 'false');



        // Update button text

        const darkModeBtn = document.getElementById('toggleDarkMode');

        if (darkModeBtn) {

            darkModeBtn.textContent = isDarkMode ? '☀️ Light Mode' : '🌙 Dark Mode';

        }



        // Force correct text colors after mode change

        setTimeout(() => {

            forceTextColorsOnLoad();

        }, 50);



        // Update color settings for new mode
        if (typeof window.onColorModeChange === 'function') {
            window.onColorModeChange();
        }

    }



    // Load dark mode preference — must wait for IDB so user-namespaced key is available
    function _applyDarkModePref() {
        const dm = appStorage.getItem('coc_dark_mode');
        if (dm === 'true') {
            document.body.classList.add('dark-mode');
            const btn = document.getElementById('toggleDarkMode');
            if (btn) btn.textContent = '☀️ Light Mode';
        } else {
            document.body.classList.remove('dark-mode');
            const btn = document.getElementById('toggleDarkMode');
            if (btn) btn.textContent = '🌙 Dark Mode';
        }
    }
    // Wait for IDB — sync cache may have stale data from localStorage
    if (window.appStorage && window.appStorage.ready) {
        window.appStorage.ready.then(_applyDarkModePref);
    }


    // Dark mode button listener

    const darkModeBtn = document.getElementById('toggleDarkMode');

    if (darkModeBtn) {

        darkModeBtn.addEventListener('click', toggleDarkMode);

    }

    // Windows 95/98 theme toggle



    // Tile windows button listener

    const tileWindowsBtn = document.getElementById('tileWindows');

    if (tileWindowsBtn) {

        tileWindowsBtn.addEventListener('click', () => {

            if (window.tileVisibleWindows) {

                window.tileVisibleWindows();

            }

        });

    }
    // Snap to edge toggle

    function toggleSnapToEdge() {

        const isEnabled = !window.snapToEdgeEnabled;

        window.snapToEdgeEnabled = isEnabled;

        appStorage.setItem('coc_snap_to_edge', isEnabled ? 'true' : 'false');



        // Update button text with checkbox indicator

        const snapBtn = document.getElementById('toggleSnapToEdge');

        if (snapBtn) {

            snapBtn.textContent = (isEnabled ? '☑' : '☐') + ' Snap Windows to Edge';

        }

    }



    // Load snap to edge preference (default to enabled if never set by user)

    const savedSnapToEdge = appStorage.getItem('coc_snap_to_edge');

    window.snapToEdgeEnabled = savedSnapToEdge === null ? true : savedSnapToEdge === 'true';

    // Update button to show current state
    const snapBtn = document.getElementById('toggleSnapToEdge');
    if (snapBtn) {
        snapBtn.textContent = (window.snapToEdgeEnabled ? '☑' : '☐') + ' Snap Windows to Edge';
    }



    // Snap to edge button listener

    const snapToEdgeBtn = document.getElementById('toggleSnapToEdge');

    if (snapToEdgeBtn) {

        snapToEdgeBtn.addEventListener('click', toggleSnapToEdge);

    }

    // Light Drag Mode toggle - shows only frame outline when dragging panels
    function toggleLightDragMode() {
        const isEnabled = !window.lightDragModeEnabled;
        window.lightDragModeEnabled = isEnabled;
        appStorage.setItem('coc_light_drag_mode', isEnabled ? 'true' : 'false');

        // Update button text with checkbox indicator
        const lightDragBtn = document.getElementById('toggleLightDragMode');
        if (lightDragBtn) {
            lightDragBtn.textContent = (isEnabled ? '☑' : '☐') + ' Light Drag Mode';
        }
    }

    // Load light drag mode preference (default to enabled if never set by user)
    const savedLightDragMode = appStorage.getItem('coc_light_drag_mode');
    window.lightDragModeEnabled = savedLightDragMode === null ? true : savedLightDragMode === 'true';

    // Update button to show current state
    const lightDragBtn2 = document.getElementById('toggleLightDragMode');
    if (lightDragBtn2) {
        lightDragBtn2.textContent = (window.lightDragModeEnabled ? '☑' : '☐') + ' Light Drag Mode';
    }

    // Light drag mode button listener
    const lightDragModeBtn = document.getElementById('toggleLightDragMode');
    if (lightDragModeBtn) {
        lightDragModeBtn.addEventListener('click', toggleLightDragMode);
    }

    // Show Clock toggle - allows users to show/hide the analog clock
    function toggleShowClock() {
        const isEnabled = !window.showClockEnabled;
        window.showClockEnabled = isEnabled;
        appStorage.setItem('coc_show_clock', isEnabled ? 'true' : 'false');

        // Update button text with checkbox indicator
        const clockBtn = document.getElementById('toggleShowClock');
        if (clockBtn) {
            clockBtn.textContent = (isEnabled ? '☑' : '☐') + ' Show Clock';
        }

        // Show/hide the clock section
        const keeperClockSection = document.getElementById('keeperClockSection');
        if (keeperClockSection) {
            keeperClockSection.style.display = isEnabled ? 'block' : 'none';
            if (isEnabled && typeof initKeeperClock === 'function') {
                initKeeperClock();
            }
        }
    }

    // Load show clock preference (default to false - not showing)
    const savedShowClock = appStorage.getItem('coc_show_clock');
    window.showClockEnabled = savedShowClock === 'true'; // Default to false if not set

    // Update button to show current state
    const clockBtnInit = document.getElementById('toggleShowClock');
    if (clockBtnInit) {
        clockBtnInit.textContent = (window.showClockEnabled ? '☑' : '☐') + ' Show Clock';
    }

    // Apply clock visibility on init
    const keeperClockSectionInit = document.getElementById('keeperClockSection');
    if (keeperClockSectionInit) {
        keeperClockSectionInit.style.display = window.showClockEnabled ? 'block' : 'none';
        if (window.showClockEnabled && typeof initKeeperClock === 'function') {
            initKeeperClock();
        }
    }

    // Show clock button listener
    const showClockBtn = document.getElementById('toggleShowClock');
    if (showClockBtn) {
        showClockBtn.addEventListener('click', toggleShowClock);
    }

    // Zoom button listeners

    document.getElementById('zoomIn').addEventListener('click', zoomIn);

    document.getElementById('zoomOut').addEventListener('click', zoomOut);

    document.getElementById('zoomReset').addEventListener('click', zoomReset);



    // 7e Dying/Unconscious: labels with for= attribute toggle checkboxes natively (no JS needed)



    // Keyboard shortcuts for zoom

    window.addEventListener('keydown', (e) => {



        // Check if Ctrl (or Cmd on Mac) is pressed

        if (e.ctrlKey || e.metaKey) {

            // Check for zoom keys (various key codes for compatibility)

            const key = e.key;

            const code = e.code;



            // Zoom in: Ctrl + Plus/Equals (handles both = and + keys)

            if (key === '+' || key === '=' || code === 'Equal' || code === 'NumpadAdd') {

                e.preventDefault();

                zoomIn();

            }

            // Zoom out: Ctrl + Minus

            else if (key === '-' || key === '_' || code === 'Minus' || code === 'NumpadSubtract') {

                e.preventDefault();

                zoomOut();

            }

            // Reset zoom: Ctrl + 0

            else if (key === '0' || code === 'Digit0' || code === 'Numpad0') {

                e.preventDefault();

                zoomReset();

            }

        }

    }, true); // Use capture phase to ensure we catch it first



    // Character name dropdown button listener

    const nameDropdownBtn = document.getElementById('nameDropdownBtn');

    const nameDropdownList = document.getElementById('nameDropdownList');



    if (nameDropdownBtn && nameDropdownList) {

        // Toggle dropdown when button is clicked

        nameDropdownBtn.addEventListener('click', (e) => {

            e.preventDefault();

            e.stopPropagation();

            const isVisible = nameDropdownList.style.display === 'block';

            nameDropdownList.style.display = isVisible ? 'none' : 'block';

        });



        // Close dropdown when clicking outside

        document.addEventListener('click', (e) => {

            if (!nameDropdownList.contains(e.target) && e.target !== nameDropdownBtn) {

                nameDropdownList.style.display = 'none';

            }

        });

    }



    // Portrait upload listeners (elements may not exist yet if sheet is dynamically generated)

    const portraitUpload = document.getElementById('portraitUpload');

    if (portraitUpload) {

        portraitUpload.addEventListener('change', handlePortraitUpload);

    }



    // Portrait click handler - remove with confirmation if portrait exists

    const portraitContainer = document.querySelector('.portrait-container');

    const portraitImage = document.getElementById('portraitImage');



    if (portraitContainer) portraitContainer.addEventListener('click', (e) => {

        // Check if portrait is loaded

        if (portraitImage && portraitImage.classList.contains('loaded')) {

            // Portrait exists - ask for confirmation to remove

            const confirmRemove = confirm('Remove character portrait?');

            if (confirmRemove) {

                clearPortrait();

                autoSave();

            }

            // Prevent upload dialog from opening

            e.preventDefault();

            e.stopPropagation();

        }

        // If no portrait, let the normal upload label click through

    });



    // Window Manager code moved to js/ui/window-manager.js

    // === KEEPER/PLAYER MODE INITIALIZATION ===

    const keeperMode = window.isKeeperMode();

    // Hide monster sheet menu item for non-keepers
    const monsterMenuBtn = document.getElementById('toggleMonsterSheet');
    if (monsterMenuBtn) {
        monsterMenuBtn.style.display = keeperMode ? 'inline-block' : 'none';
    }



    // Keeper mode setup (password field removed - now using session-based login)
    if (keeperMode) {
        // Clock visibility is now controlled by user setting (Show Clock toggle)
        // No longer automatically shown for keepers

        // History loading and long-polling now triggered by login system
        // See js/modules/login.js for session-based authentication
    }



    // Initialize player rolls panel for both keeper and player modes

    // Dice roll infrastructure (data polling + history for standalone Player Rolls app)
    {
        // Ensure roll history is loaded from server (fallback if loadCharacter didn't trigger it)
        if (typeof window.loadRollHistory === 'function') {
            // loadRollHistory has its own guard against duplicate calls
            setTimeout(() => window.loadRollHistory(), 100);
        }

        // HTTP polling is only needed as fallback when WebSocket is not connected.
        // The WS handles all real-time message delivery for both players and GM.
        if (!(window.TSimWebSocket && window.TSimWebSocket.isConnected())) {
            if (keeperMode && typeof window.startKeeperRollPolling === 'function') {
                window.startKeeperRollPolling();
            } else if (!keeperMode && !window.isLongPolling) {
                window.startKeeperRollPolling();
            }
        }

        // BROADCAST from='all' to='SL' only makes sense on the actual keeper port (xxx82)
        // where 'SL' is a real user identity. GM on the player port is a normal player —
        // the server already knows their GM status from the lobby login session.
        if (typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082') {
            if (typeof window.sendServerBroadcastCommand === 'function') {
                window.sendServerBroadcastCommand('all', 'SL', true);
            }
        }

    }



    // Show "Send Sheet to Keeper" button in player mode

    if (!keeperMode) {

        const sendSheetToKeeperBtn = document.getElementById('sendSheetToKeeper');

        if (sendSheetToKeeperBtn) {

            sendSheetToKeeperBtn.style.display = 'inline-block';

        }



    }









    // Setup keeper mode buttons
    if (keeperMode) {

        // Show "Send Sheet to Player" button in keeper mode

        const sendSheetBtn = document.getElementById('sendSheetToPlayer');

        if (sendSheetBtn) {

            sendSheetBtn.style.display = 'inline-block';

        }



        // Show "Show/Hide Password" button in keeper mode

        const togglePasswordBtn = document.getElementById('toggleKeeperPassword');

        if (togglePasswordBtn) {

            togglePasswordBtn.style.display = 'inline-block';

        }

        const passwordToggleSeparator = document.getElementById('passwordToggleSeparator');

        if (passwordToggleSeparator) {

            passwordToggleSeparator.style.display = 'block';

        }

    }

    // === DYNAMIC KEEPER MODE UI REFRESH ===
    // This function refreshes keeper UI elements after login state changes
    // Called when user logs in as GM on player port
    function refreshKeeperModeUI() {
        const keeperMode = window.isKeeperMode();

        // Monster sheet menu button
        const monsterMenuBtn = document.getElementById('toggleMonsterSheet');
        if (monsterMenuBtn) {
            monsterMenuBtn.style.display = keeperMode ? 'inline-block' : 'none';
        }

        // Clock section - visibility now controlled by user setting (Show Clock toggle)
        // Not restricted to keeper mode anymore
        const keeperClockSection = document.getElementById('keeperClockSection');
        if (keeperClockSection) {
            // Use saved setting, clock visibility is applied in the toggle initialization code
            const showClock = appStorage.getItem('coc_show_clock') === 'true';
            keeperClockSection.style.display = showClock ? 'block' : 'none';
            if (showClock && typeof initKeeperClock === 'function') {
                initKeeperClock();
            }
        }

        // Keeper-only menu buttons
        const keeperButtons = [
            'sendSheetToPlayer',
            'toggleKeeperPassword',
            'passwordToggleSeparator'
        ];

        keeperButtons.forEach(id => {
            const btn = document.getElementById(id);
            if (btn) {
                btn.style.display = keeperMode ? 'inline-block' : 'none';
            }
        });

        // Player-only menu buttons (hide in keeper mode)
        const playerButtons = [
            'sendSheetToKeeper'
        ];

        playerButtons.forEach(id => {
            const btn = document.getElementById(id);
            if (btn) {
                btn.style.display = keeperMode ? 'none' : 'inline-block';
            }
        });

        // Start keeper roll polling if now in keeper mode (only if WS not connected)
        if (keeperMode) {
            if (!(window.TSimWebSocket && window.TSimWebSocket.isConnected())) {
                if (typeof window.startKeeperRollPolling === 'function') {
                    window.startKeeperRollPolling();
                }
            }
            // BROADCAST to 'SL' only on the actual keeper port — GM on player port
            // is a normal player, server knows GM status from session cookie.
            if (typeof window.isTsimGmPort === 'function'
                ? window.isTsimGmPort(window.location.port)
                : window.location.port === '8082' || window.location.port === '18082') {
                if (typeof window.sendServerBroadcastCommand === 'function') {
                    window.sendServerBroadcastCommand('all', 'SL', true);
                }
            }
        }

        // Update house rules UI if available
        if (typeof window.updateHouseRulesUI === 'function') {
            window.updateHouseRulesUI();
        }
    }

    // Expose function globally
    window.refreshKeeperModeUI = refreshKeeperModeUI;

    // Listen for login state changes to refresh keeper UI
    window.addEventListener('loginStateChanged', (event) => {
        const { loggedIn, isGM } = event.detail;
        if (loggedIn && isGM) {
            // User logged in as GM - refresh UI to show keeper features
            refreshKeeperModeUI();
        } else if (!loggedIn) {
            // User logged out - refresh UI to show player features
            refreshKeeperModeUI();
        }
    });

    // Initial UI refresh - handles case where login completed before this listener was set up
    // (e.g., session restored from localStorage before app.js fully loaded)
    refreshKeeperModeUI();

    // Send Sheet to Keeper button (player mode only)

    const sendSheetToKeeperBtn = document.getElementById('sendSheetToKeeper');

    if (sendSheetToKeeperBtn) {

        sendSheetToKeeperBtn.addEventListener('click', () => {

            manualSendSheetToKeeper();

        });

    }



    // Send Sheet to Player button (keeper mode only)

    const sendSheetBtn = document.getElementById('sendSheetToPlayer');

    if (sendSheetBtn) {

        sendSheetBtn.addEventListener('click', () => {

            sendKeeperSheetToPlayer();

        });

    }



    function closeStartMenu() {
        if (typeof window.closeVellumStartMenu === 'function') {
            window.closeVellumStartMenu();
            return;
        }
        const startMenu = document.getElementById('startMenu');
        if (startMenu) startMenu.classList.remove('open');
        const startMenuItem = document.querySelector('.start-menu-item');
        if (startMenuItem) startMenuItem.classList.remove('active');
    }

    function requestVellumHardReload(reason) {
        closeStartMenu();
        if (window.__vellumReloadControl && typeof window.__vellumReloadControl.requestReload === 'function') {
            window.__vellumReloadControl.requestReload(reason || 'vellumos-reload', { userInitiated: true, force: true, minIntervalMs: 1000 });
        } else {
            location.reload(true);
        }
    }

    function navigateWithReloadControl(url, reason) {
        closeStartMenu();
        if (window.__vellumReloadControl && typeof window.__vellumReloadControl.requestNavigate === 'function') {
            window.__vellumReloadControl.requestNavigate(url, reason || 'vellumos-navigation', { userInitiated: true, force: true, minIntervalMs: 1000 });
        } else {
            window.location.href = url;
        }
    }

    function updateTsimExitLabel() {
        const label = document.getElementById('exitBtnLabel');
        if (!label || !window.__vellumTsimExit || typeof window.__vellumTsimExit.buildExitPlan !== 'function') return;
        const plan = window.__vellumTsimExit.buildExitPlan();
        label.textContent = (plan && plan.label) || (plan && plan.logout ? 'Exit to TSim Login' : 'Return to VTT Lobby');
        const hasServerSession = !!(plan && plan.hasServerSession);
        const isStandalone = !!(plan && plan.origin === 'standalone');
        const switchBtn = document.getElementById('switchTsimUserBtn');
        const signOutBtn = document.getElementById('signOutTsimBtn');
        const connectBtn = document.getElementById('connectTsimBtn');
        if (switchBtn) switchBtn.style.display = hasServerSession ? '' : 'none';
        if (signOutBtn) signOutBtn.style.display = hasServerSession ? '' : 'none';
        if (connectBtn) connectBtn.style.display = isStandalone ? '' : 'none';
    }

    // Reload button - hard reload (like Ctrl+F5)

    const reloadBtn = document.getElementById('reloadBtn');

    if (reloadBtn) {

        reloadBtn.addEventListener('click', () => {

            requestVellumHardReload('toolbar-reload-button');

        });

    }

    const shutdownReloadBtn = document.getElementById('shutdownReloadBtn');
    if (shutdownReloadBtn) {
        shutdownReloadBtn.addEventListener('click', () => {
            requestVellumHardReload('shutdown-menu-reload');
        });
    }

    // Toolbar reload icon button
    const toolbarReloadBtn = document.getElementById('toolbarReloadBtn');
    if (toolbarReloadBtn) {
        toolbarReloadBtn.addEventListener('click', () => {
            requestVellumHardReload('toolbar-reload-icon');
        });
    }



    // Exit button - return to server
    updateTsimExitLabel();
    window.addEventListener('loginStateChanged', updateTsimExitLabel);
    window.addEventListener('playerIdentityContextChanged', updateTsimExitLabel);

    const exitBtn = document.getElementById('exitBtn');

    if (exitBtn) {

        exitBtn.addEventListener('click', async () => {

            const exitPlan = window.__vellumTsimExit && typeof window.__vellumTsimExit.buildExitPlan === 'function'
                ? window.__vellumTsimExit.buildExitPlan()
                : { logout: false, url: getServerBaseURL(), prompt: 'Exit to server page?\n\nUnsaved changes will be kept in browser storage.' };

            const confirmed = await showCustomConfirm(

                exitPlan.prompt,

                {

                    title: 'Exit Application',

                    type: 'info',

                    icon: '🚪',

                    confirmText: 'Exit',

                    cancelText: 'Cancel'

                }

            );

            if (confirmed) {

                if (exitPlan.logout && window.__vellumTsimExit && typeof window.__vellumTsimExit.logoutServerSession === 'function') {
                    await window.__vellumTsimExit.logoutServerSession();
                }

                navigateWithReloadControl(exitPlan.url, 'exit-to-server');

            }

        });

    }

    async function confirmAndRunTsimSignOut(reason, title, confirmText) {
        const plan = window.__vellumTsimExit && typeof window.__vellumTsimExit.buildSignOutPlan === 'function'
            ? window.__vellumTsimExit.buildSignOutPlan(reason)
            : { logout: true, url: '/?loggedout=1', prompt: 'Sign out of TSim?' };
        const confirmed = await showCustomConfirm(
            plan.prompt,
            {
                title: title || 'TSim Session',
                type: 'warning',
                icon: '!',
                confirmText: confirmText || 'Continue',
                cancelText: 'Cancel'
            }
        );
        if (!confirmed) return;
        if (window.__vellumTsimExit && typeof window.__vellumTsimExit.logoutServerSession === 'function') {
            await window.__vellumTsimExit.logoutServerSession();
        }
        navigateWithReloadControl(plan.url, reason || 'tsim-signout');
    }

    const switchTsimUserBtn = document.getElementById('switchTsimUserBtn');
    if (switchTsimUserBtn) {
        switchTsimUserBtn.addEventListener('click', async () => {
            await confirmAndRunTsimSignOut('switch-user', 'Switch TSim User', 'Switch User');
        });
    }

    const signOutTsimBtn = document.getElementById('signOutTsimBtn');
    if (signOutTsimBtn) {
        signOutTsimBtn.addEventListener('click', async () => {
            await confirmAndRunTsimSignOut('sign-out', 'Sign out TSim', 'Sign Out');
        });
    }

    const connectTsimBtn = document.getElementById('connectTsimBtn');
    if (connectTsimBtn) {
        connectTsimBtn.addEventListener('click', async () => {
            const plan = window.__vellumTsimExit && typeof window.__vellumTsimExit.buildConnectPlan === 'function'
                ? window.__vellumTsimExit.buildConnectPlan()
                : { url: '/?loggedout=1&connect=1', prompt: 'Connect to TSim?' };
            const confirmed = await showCustomConfirm(
                plan.prompt,
                {
                    title: 'Connect to TSim',
                    type: 'info',
                    icon: '!',
                    confirmText: 'Connect',
                    cancelText: 'Cancel'
                }
            );
            if (confirmed) navigateWithReloadControl(plan.url, 'connect-tsim');
        });
    }

    const startMenuLockBtn = document.getElementById('startMenuLockBtn');
    if (startMenuLockBtn) {
        startMenuLockBtn.addEventListener('click', () => {
            closeStartMenu();
            if (window.userManager && typeof window.userManager.showLoginScreen === 'function') {
                window.userManager.showLoginScreen();
            }
        });
    }

    // Logout/Login button handler
    // Use delegated binding because the Start menu DOM can be rebuilt from saved layout,
    // which replaces the original #menuLogout node after startup.
    document.addEventListener('click', async (event) => {
        const logoutBtn = event.target && event.target.closest ? event.target.closest('#menuLogout') : null;
        if (!logoutBtn) return;
        event.preventDefault();
        event.stopPropagation();
        if (window.__vellumLoginDebug && Array.isArray(window.__vellumLoginDebug.events)) {
            window.__vellumLoginDebug.events.push({
                ts: Date.now(),
                stage: 'menuLogout:delegated-click',
                details: {}
            });
        }
        if (typeof window.loginManager !== 'undefined' && window.loginManager.handleLogoutClick) {
            await window.loginManager.handleLogoutClick();
        }
    });

    // === CHARACTER MANAGEMENT INITIALIZATION ===

    // Initialize character system (works in both player and keeper mode)

    // AWAIT to ensure dynamic sheets are fully loaded before continuing

    await initializeCharacterSystem();



    // Character select dropdown

    const characterSelect = document.getElementById('characterSelect');

    if (characterSelect) {

        characterSelect.addEventListener('change', handleCharacterSelectChange);

    }



    // New character button

    const newCharacterBtn = document.getElementById('newCharacterBtn');

    if (newCharacterBtn) {

        newCharacterBtn.addEventListener('click', createNewCharacter);

    }



    // Delete character button

    const deleteCharacterBtn = document.getElementById('deleteCharacterBtn');

    if (deleteCharacterBtn) {

        deleteCharacterBtn.addEventListener('click', deleteCurrentCharacter);

    }



    // === RESTORE HISTORY FROM LOCALSTORAGE (backup recovery) ===

    // Restore dice roll and chat history from localStorage on page load

    // This allows recovery even if server has lost the history

    // Replay the raw combined server log first so receive order wins.
    if (typeof window.replayServerLog === 'function') {
        window.replayServerLog();
    }
    // Then restore secondary history stores only as fallback for entries
    // that are not present in the raw server log.
    restoreDiceHistoryFromLocalStorage();
    if (typeof window.restoreRollEntries === 'function') {
        window.restoreRollEntries();
    }
    restoreChatHistoryFromLocalStorage();
    if (typeof window.rebuildRawServerLogFromCurrentHistories === 'function' &&
        window.rebuildRawServerLogFromCurrentHistories() &&
        typeof window.replayServerLog === 'function') {
        window.replayServerLog();
    }



    // Refresh displays with restored data

    refreshDiceLogDisplay();

    refreshChatDisplay();

    // Restore Player Rolls panel from localStorage history
    if (typeof window.restorePlayerRollsFromHistory === 'function') {
        window.restorePlayerRollsFromHistory();
    }



    // === INITIAL SHEET SYNC TO KEEPER ===

    // Send initial sheet sync to keeper when player loads (player mode only)

    window.startNetworkServices = function () {

        if (window.networkServicesStarted) return;



        if (!window.isKeeperMode()) {

            // Starting network services

            window.networkServicesStarted = true;



            // Start message polling for incoming messages from keeper

            if (window.networkManager) {

                window.networkManager.startPolling();

            }



            // Delay initial sync to ensure character is loaded

            setTimeout(() => {

                const sheetData = getAllFields();

                if (sheetData && Object.keys(sheetData).length > 0) {

                    forceInitialSheetSync('SL'); // Send to keeper (SL) - always sync on first load

                }

            }, 2000); // 2 second delay to ensure everything is loaded

        }

    };

});



// Prevent data loss on page unload - save to current character without browser warning

window.addEventListener('beforeunload', () => {
    if (window.__fastRoomReload) {
        return;
    }

    // Force immediate save to current character (bypass debounce)

    if (window._unsavedChanges) {

        clearTimeout(saveTimeout);

        if (typeof saveCurrentCharacter === 'function' && !window.isLoadingCharacter) {

            saveCurrentCharacter();

        }

        window._unsavedChanges = false;

    }

});



// Scale sheet fields to match background image size

function scaleSheetFields() {

    // For JSON-based sheets (all 5e systems), use the dedicated sheet generator's scaling
    if (document.body.classList.contains('json-sheet') && window.SheetGenerator5e1920s) {
        window.SheetGenerator5e1920s.updateAllScaling();
        return;
    }

    const sheets = document.querySelectorAll('.sheet-page');



    sheets.forEach(sheet => {

        // Skip sheets that are not displayed at all

        const computedStyle = window.getComputedStyle(sheet);

        if (computedStyle.display === 'none') {

            return;

        }



        const img = sheet.querySelector('.sheet-background img');

        const fieldsContainer = sheet.querySelector('.sheet-fields');



        if (!img || !fieldsContainer) {

            return;

        }



        // Force a reflow to ensure the browser has updated the image dimensions

        // This is necessary after panel resize

        void img.offsetWidth;



        // Base width that the coordinates were designed for

        // Character sheets: 800px, Monster sheet: 3840px (actual image width)

        const baseWidth = (sheet.id === 'monsterPage') ? 3840 : 800;



        // Get the actual rendered width of the image

        const actualWidth = img.clientWidth;



        // Only scale if we have a valid width (minimum 100px to avoid tiny/zero values during resize)

        if (actualWidth === 0 || actualWidth < 100) {

            return;

        }



        // Calculate scale factor

        const scale = actualWidth / baseWidth;



        // Sanity check - don't apply extreme scales (e.g., > 10 or < 0.01)

        if (scale > 10 || scale < 0.01) {

            return;

        }



        // Determine if this sheet needs a vertical offset

        // 7e Modern needs offset at base scale: front page -17px, back page -18px

        const is7eModern = document.body.classList.contains('system-coc-7e-modern');

        const isFrontPage = sheet.id === 'frontPage';

        const isBackPage = sheet.id === 'backPage';



        // Apply scale transform with optional vertical offset

        // Using scale() translateY() order means: translate first (in original coords), then scale

        // This makes the offset scale proportionally with the content

        if (is7eModern && isFrontPage) {

            fieldsContainer.style.transform = `scale(${scale}) translateY(-17px)`;

        } else if (is7eModern && isBackPage) {

            fieldsContainer.style.transform = `scale(${scale}) translateY(-18px)`;

        } else {

            fieldsContainer.style.transform = `scale(${scale})`;

        }

        fieldsContainer.style.transformOrigin = 'top left';



        // Adjust the height to prevent overlap

        const baseHeight = img.naturalHeight * (baseWidth / img.naturalWidth);

        fieldsContainer.style.height = `${baseHeight}px`;



        // Set the sheet-page container height to match the actual rendered image height

        // This prevents white space when scrolling below the visible area

        const actualHeight = img.clientHeight;

        if (actualHeight > 0) {

            const sheetContainer = sheet.closest('.sheet-container');
            const isMaximized = sheetContainer && sheetContainer.classList.contains('panel-maximized');

            // In maximized mode let the image dictate natural height so scrolling works
            if (isMaximized) {
                sheet.style.height = 'auto';
            } else {
                sheet.style.height = `${actualHeight}px`;
            }



            // Also update the parent sheet-container dimensions so resize handle positions correctly

            // and header width matches the content width

            // Also update the parent sheet-container dimensions so resize handle positions correctly
            // and header width matches the content width
            if (sheetContainer && !isMaximized) {
                const header = sheetContainer.querySelector('.sheet-header');
                const headerHeight = header ? header.offsetHeight : 0;
                const tileLockHeight = sheetContainer.dataset && sheetContainer.dataset.tileLockHeight === '1';
                if (!tileLockHeight) {
                    sheetContainer.style.height = (actualHeight + headerHeight) + 'px';

                    // Update container width to match the actual image width
                    // This ensures the header stretches to match the content
                    if (actualWidth > 0) {
                        sheetContainer.style.width = actualWidth + 'px';
                        sheetContainer.style.maxWidth = 'none';
                    }
                } else {
                    const lockedTop = Number.parseInt(sheetContainer.dataset.tileLockedTop || '', 10);
                    const lockedHeight = Number.parseInt(sheetContainer.dataset.tileLockedHeight || '', 10);
                    if (Number.isFinite(lockedTop)) {
                        sheetContainer.style.top = lockedTop + 'px';
                    }
                    if (Number.isFinite(lockedHeight) && lockedHeight > 0) {
                        sheetContainer.style.height = lockedHeight + 'px';
                    }
                }
            } else if (sheetContainer && isMaximized) {
                // Let CSS flex handle sizing in maximized mode
                sheetContainer.style.height = '';
                sheetContainer.style.width = '';
                sheetContainer.style.maxWidth = '';
            }

        }

    });

}



// Expose scaleSheetFields on window for use by system-selection.js

window.scaleSheetFields = scaleSheetFields;

function refreshDesktopScrollAndWallpaper() {
    // Prefer centralized refresher when window-manager has initialized.
    if (typeof window.queueDesktopLayoutRefresh === 'function') {
        window.queueDesktopLayoutRefresh();
        return;
    }

    // Fallback for early startup before window-manager is ready.
    const refresh = () => {
        if (typeof window.updateScrollableArea === 'function') {
            window.updateScrollableArea();
        }
    };

    refresh();
    [80, 220, 600, 1200].forEach((delay) => {
        setTimeout(refresh, delay);
    });
}

// Apply the default desktop layout (front sheet + player rolls, and keeper sheets for keeper mode)
// Reused by resetWindowPositions to ensure consistent defaults.
window.applyDefaultDesktopLayout = function () {
    const sheetFront = document.getElementById('sheetContainerFront');
    const sheetBack = document.getElementById('sheetContainerBack');
    const keeperRollsPanel = document.getElementById('keeperRollsPanel');
    const isKeeperMode = (typeof window.isKeeperMode === 'function') && window.isKeeperMode();

    if (isKeeperMode) {
        const SHEET_WIDTH_PERCENT = 0.80;
        const ROLLS_WIDTH_PERCENT = 0.20;
        const LEFT_OFFSET = 0;
        const TOP_OFFSET = 35;

        const windowWidth = window.innerWidth;
        const windowHeight = window.innerHeight;

        const sheetAspectRatio = 756 / 1080;
        const sheetWidth = Math.floor(windowWidth * SHEET_WIDTH_PERCENT);
        const sheetHeight = Math.floor(sheetWidth / sheetAspectRatio);
        const rollsWidth = Math.floor(windowWidth * ROLLS_WIDTH_PERCENT);

        if (sheetFront) {
            sheetFront.style.display = 'block';
            sheetFront.classList.add('open');
            if (window.updateTaskbarEntry) {
                window.updateTaskbarEntry('sheetContainerFront', false);
            }

            sheetFront.style.left = LEFT_OFFSET + 'px';
            sheetFront.style.top = TOP_OFFSET + 'px';
            sheetFront.style.width = sheetWidth + 'px';
            sheetFront.style.height = sheetHeight + 'px';
            sheetFront.style.maxWidth = 'none';
            sheetFront.style.transform = 'none';
            sheetFront.style.position = 'absolute';

            const frontPage = document.getElementById('frontPage');
            const contentWrapper = sheetFront.querySelector('.sheet-content-wrapper');

            if (frontPage) {
                frontPage.classList.add('active');
                frontPage.style.width = sheetWidth + 'px';
                frontPage.style.height = sheetHeight + 'px';

                const is5e1920s = document.body.classList.contains('system-coc-5e-1920s');
                if (!is5e1920s) {
                    const img = frontPage.querySelector('.sheet-background img');
                    const background = frontPage.querySelector('.sheet-background');
                    if (img) {
                        img.style.width = sheetWidth + 'px';
                        img.style.maxWidth = 'none';
                        img.style.minWidth = sheetWidth + 'px';
                        img.style.height = 'auto';
                        img.style.display = 'block';
                    }
                    if (background) {
                        background.style.width = sheetWidth + 'px';
                        background.style.height = sheetHeight + 'px';
                    }
                }
            }

            if (contentWrapper) {
                contentWrapper.style.width = sheetWidth + 'px';
                contentWrapper.style.height = sheetHeight + 'px';
            }
        }

        if (keeperRollsPanel) {
            keeperRollsPanel.style.display = 'block';
            keeperRollsPanel.classList.add('open');
            if (window.updateTaskbarEntry) {
                window.updateTaskbarEntry('keeperRollsPanel', false);
            }

            keeperRollsPanel.style.left = (LEFT_OFFSET + sheetWidth) + 'px';
            keeperRollsPanel.style.top = TOP_OFFSET + 'px';
            keeperRollsPanel.style.width = rollsWidth + 'px';
            keeperRollsPanel.style.height = Math.floor((windowHeight - TOP_OFFSET) / 2) + 'px';
            keeperRollsPanel.style.transform = 'none';
            keeperRollsPanel.style.position = 'absolute';

            if (window.bringToFront) {
                window.bringToFront(keeperRollsPanel);
            }
        }

        document.body.style.overflowX = 'hidden';
        document.body.style.overflowY = 'auto';

        setTimeout(() => {
            if (typeof scaleSheetFields === 'function') {
                scaleSheetFields();
            }
            refreshDesktopScrollAndWallpaper();
            window.layoutInitComplete = true;
        }, 100);

        refreshDesktopScrollAndWallpaper();
        window.scrollTo(0, 0);
        return;
    }

    // Player mode
    const SHEET_WIDTH_PERCENT = 0.80;
    const ROLLS_WIDTH_PERCENT = 0.20;
    const LEFT_OFFSET = 0;
    const TOP_OFFSET = 35;

    const windowWidth = window.innerWidth;
    const windowHeight = window.innerHeight;

    const sheetAspectRatio = 756 / 1080;
    const sheetWidth = Math.floor(windowWidth * SHEET_WIDTH_PERCENT);
    const sheetHeight = Math.floor(sheetWidth / sheetAspectRatio);
    const rollsWidth = Math.floor(windowWidth * ROLLS_WIDTH_PERCENT);

    if (sheetFront) {
        sheetFront.style.display = 'block';
        sheetFront.classList.add('open');
        if (window.updateTaskbarEntry) {
            window.updateTaskbarEntry('sheetContainerFront', false);
        }

        sheetFront.style.left = LEFT_OFFSET + 'px';
        sheetFront.style.top = TOP_OFFSET + 'px';
        sheetFront.style.width = sheetWidth + 'px';
        sheetFront.style.height = sheetHeight + 'px';
        sheetFront.style.maxWidth = 'none';
        sheetFront.style.transform = 'none';
        sheetFront.style.position = 'absolute';

        const frontPage = document.getElementById('frontPage');
        const contentWrapper = sheetFront.querySelector('.sheet-content-wrapper');

        if (frontPage) {
            frontPage.classList.add('active');
            frontPage.style.width = sheetWidth + 'px';
            frontPage.style.height = sheetHeight + 'px';

            const is5e1920sPlayer = document.body.classList.contains('system-coc-5e-1920s');
            if (!is5e1920sPlayer) {
                const img = frontPage.querySelector('.sheet-background img');
                const background = frontPage.querySelector('.sheet-background');
                if (img) {
                    img.style.width = sheetWidth + 'px';
                    img.style.maxWidth = 'none';
                    img.style.minWidth = sheetWidth + 'px';
                    img.style.height = 'auto';
                    img.style.display = 'block';
                }
                if (background) {
                    background.style.width = sheetWidth + 'px';
                    background.style.height = sheetHeight + 'px';
                }
            }
        }

        if (contentWrapper) {
            contentWrapper.style.width = sheetWidth + 'px';
            contentWrapper.style.height = sheetHeight + 'px';
        }
    }

    if (sheetBack) {
        sheetBack.style.display = 'none';
        const backPage = document.getElementById('backPage');
        if (backPage) {
            backPage.classList.remove('active');
        }
    }

    if (keeperRollsPanel) {
        keeperRollsPanel.style.display = 'block';
        keeperRollsPanel.classList.add('open');
        if (window.updateTaskbarEntry) {
            window.updateTaskbarEntry('keeperRollsPanel', false);
        }

        keeperRollsPanel.style.left = (LEFT_OFFSET + sheetWidth) + 'px';
        keeperRollsPanel.style.top = TOP_OFFSET + 'px';
        keeperRollsPanel.style.width = rollsWidth + 'px';
        keeperRollsPanel.style.height = (windowHeight - TOP_OFFSET) + 'px';
        keeperRollsPanel.style.transform = 'none';

        if (window.bringToFront) {
            window.bringToFront(keeperRollsPanel);
        }
    }

    document.body.style.minWidth = '';
    document.body.style.minHeight = '';
    document.body.style.overflowX = 'hidden';
    document.body.style.overflowY = 'auto';

    if (sheetFront) {
        void sheetFront.offsetHeight;
    }

    if (typeof scaleSheetFields === 'function') {
        scaleSheetFields();
    }

    const frontPageImg = document.querySelector('#frontPage .sheet-background img');
    if (frontPageImg) {
        const scaleWhenReady = () => {
            if (typeof scaleSheetFields === 'function') {
                scaleSheetFields();
            }
        };
        scaleWhenReady();
        setTimeout(scaleWhenReady, 50);
        setTimeout(scaleWhenReady, 100);
        setTimeout(scaleWhenReady, 200);
        setTimeout(scaleWhenReady, 400);
        setTimeout(scaleWhenReady, 600);
        setTimeout(scaleWhenReady, 1000);

        if (!frontPageImg.complete || frontPageImg.naturalWidth === 0) {
            frontPageImg.addEventListener('load', () => {
                scaleWhenReady();
                setTimeout(scaleWhenReady, 50);
            });
        }
    }

    refreshDesktopScrollAndWallpaper();
    window.scrollTo(0, 0);
    setTimeout(() => {
        window.layoutInitComplete = true;
    }, 1100);
};


// Run scaling on load and window resize

window.addEventListener('load', () => {

    // Function to run layout after system is initialized
    const runLayoutAfterSystemInit = () => {
        // Wait for images to load (skip for 5e-1920s which has no background images)
        if (!document.body.classList.contains('system-coc-5e-1920s')) {
            const images = document.querySelectorAll('.sheet-background img');

            let loadedCount = 0;

            images.forEach(img => {

                if (img.complete) {

                    loadedCount++;

                } else {

                    img.addEventListener('load', () => {

                        loadedCount++;

                        if (loadedCount === images.length) {

                            scaleSheetFields();

                        }

                    });

                }

            });

            if (loadedCount === images.length) {

                scaleSheetFields();

            }
        } else {
            // For 5e-1920s, just call scaleSheetFields directly
            scaleSheetFields();
        }

        // Auto-open panels and tile based on keeper/player mode

        // ONLY if no saved window states exist (user explicitly reset or first use)

        // Wait 200ms to ensure loadWindowStates (100ms) has run first

        setTimeout(() => {

            // Check if we have saved window states - if so, skip default positioning

            if (window.hasSavedWindowStates && window.hasSavedWindowStates()) {

                // Still need to scale sheet fields even when using saved positions

            if (typeof scaleSheetFields === 'function') {

                scaleSheetFields();

                setTimeout(scaleSheetFields, 100);

                setTimeout(scaleSheetFields, 200);

            }

            refreshDesktopScrollAndWallpaper();
            window.layoutInitComplete = true;

            return;

        }

        // Mobile layout is applied in system-selection.js after system initialization
        // Skip default layout if on mobile - mobile layout handles everything
        if (isMobileDevice()) {
            // Mobile layout will be applied by applyMobileLayout() in system-selection.js
            // Don't apply desktop default layout
            window.layoutInitComplete = true;
            return;
        }

        // No saved window states: start from a fully closed baseline before applying default layout
        if (typeof window.closeAllPanelsForDefaultLayout === 'function') {
            window.closeAllPanelsForDefaultLayout();
        }

        // First-load default: keep all windows closed.
        // Desktop access is via default icons (seeded by window-manager).
        refreshDesktopScrollAndWallpaper();
        window.scrollTo(0, 0);
        window.layoutInitComplete = true;
        return;

        const sheetFront = document.getElementById('sheetContainerFront');

        const sheetBack = document.getElementById('sheetContainerBack');

        const keeperRollsPanel = document.getElementById('keeperRollsPanel');

        if (window.isKeeperMode()) {

            // Keeper mode: Same layout as player mode

            const SHEET_WIDTH_PERCENT = 0.80;

            const ROLLS_WIDTH_PERCENT = 0.20;

            const LEFT_OFFSET = 0;

            const TOP_OFFSET = 35;



            const windowWidth = window.innerWidth;

            const windowHeight = window.innerHeight;



            const sheetAspectRatio = 756 / 1080;

            const sheetWidth = Math.floor(windowWidth * SHEET_WIDTH_PERCENT);

            const sheetHeight = Math.floor(sheetWidth / sheetAspectRatio);

            const rollsWidth = Math.floor(windowWidth * ROLLS_WIDTH_PERCENT);



            // Position sheet front (80% width, left side)

            if (sheetFront) {

                sheetFront.style.display = 'block';
                sheetFront.classList.add('open');
                // Register with taskbar
                if (window.updateTaskbarEntry) {
                    window.updateTaskbarEntry('sheetContainerFront', false);
                }

                sheetFront.style.left = LEFT_OFFSET + 'px';

                sheetFront.style.top = TOP_OFFSET + 'px';

                sheetFront.style.width = sheetWidth + 'px';

                sheetFront.style.height = sheetHeight + 'px';

                sheetFront.style.maxWidth = 'none';

                sheetFront.style.transform = 'none';

                sheetFront.style.position = 'absolute';



                const frontPage = document.getElementById('frontPage');

                const contentWrapper = sheetFront.querySelector('.sheet-content-wrapper');



                if (frontPage) {

                    frontPage.classList.add('active');

                    frontPage.style.width = sheetWidth + 'px';

                    frontPage.style.height = sheetHeight + 'px';



                    // Skip background image manipulation for 5e-1920s (no background image)
                    const is5e1920s = document.body.classList.contains('system-coc-5e-1920s');
                    if (!is5e1920s) {
                        const img = frontPage.querySelector('.sheet-background img');

                        const background = frontPage.querySelector('.sheet-background');

                        if (img) {

                            img.style.width = sheetWidth + 'px';

                            img.style.maxWidth = 'none';

                            img.style.minWidth = sheetWidth + 'px';

                            img.style.height = 'auto';

                            img.style.display = 'block';

                        }

                        if (background) {

                            background.style.width = sheetWidth + 'px';

                            background.style.height = sheetHeight + 'px';

                        }
                    }

                }



                if (contentWrapper) {

                    contentWrapper.style.width = sheetWidth + 'px';

                    contentWrapper.style.height = sheetHeight + 'px';

                }

            }



            // Position player rolls (20% width, top right)

            if (keeperRollsPanel) {

                keeperRollsPanel.style.display = 'block';
                keeperRollsPanel.classList.add('open');
                // Register with taskbar
                if (window.updateTaskbarEntry) {
                    window.updateTaskbarEntry('keeperRollsPanel', false);
                }

                keeperRollsPanel.style.left = (LEFT_OFFSET + sheetWidth) + 'px';

                keeperRollsPanel.style.top = TOP_OFFSET + 'px';

                keeperRollsPanel.style.width = rollsWidth + 'px';

                keeperRollsPanel.style.height = Math.floor((windowHeight - TOP_OFFSET) / 2) + 'px'; // Half height

                keeperRollsPanel.style.transform = 'none';

                keeperRollsPanel.style.position = 'absolute';



                if (window.bringToFront) {

                    window.bringToFront(keeperRollsPanel);

                }

            }



            // Allow vertical scrolling only

            document.body.style.overflowX = 'hidden';

            document.body.style.overflowY = 'auto';



            // Rescale sheet fields

            setTimeout(() => {

                if (typeof scaleSheetFields === 'function') {

                    scaleSheetFields();

                }

                refreshDesktopScrollAndWallpaper();

                // Mark layout as complete after scaling

                window.layoutInitComplete = true;

            }, 100);



            // Skip auto-tile - layout is already set

            refreshDesktopScrollAndWallpaper();
            window.scrollTo(0, 0);

            return;

        } else {

            // Player mode: Front sheet (80% left), Player Rolls (20% right)

            // Do NOT show back sheet, do NOT execute auto-tile



            // ============================================

            // ADJUST THESE VARIABLES TO FIT YOUR SCREEN:

            // ============================================

            const SHEET_WIDTH_PERCENT = 0.80;  // Sheet width (0.80 = 80%)

            const ROLLS_WIDTH_PERCENT = 0.20;  // Rolls width (0.20 = 20%)

            const LEFT_OFFSET = 0;             // Gap from left edge (pixels)

            const TOP_OFFSET = 35;             // Gap from top edge (pixels)

            // ============================================



            const windowWidth = window.innerWidth;

            const windowHeight = window.innerHeight;



            // Calculate dimensions - sheet always 80% width, natural height

            const sheetAspectRatio = 756 / 1080; // width:height ratio (0.7)

            const sheetWidth = Math.floor(windowWidth * SHEET_WIDTH_PERCENT);

            const sheetHeight = Math.floor(sheetWidth / sheetAspectRatio);

            const rollsWidth = Math.floor(windowWidth * ROLLS_WIDTH_PERCENT);



            // Allow page to scroll vertically if sheet is taller than viewport



            if (sheetFront) {

                sheetFront.style.display = 'block';
                sheetFront.classList.add('open');
                // Register with taskbar
                if (window.updateTaskbarEntry) {
                    window.updateTaskbarEntry('sheetContainerFront', false);
                }

                sheetFront.style.left = LEFT_OFFSET + 'px';

                sheetFront.style.top = TOP_OFFSET + 'px';

                sheetFront.style.width = sheetWidth + 'px';

                sheetFront.style.height = sheetHeight + 'px';

                sheetFront.style.maxWidth = 'none'; // Remove CSS max-width constraint

                sheetFront.style.transform = 'none'; // Clear centering transform

                sheetFront.style.position = 'absolute'; // Ensure absolute positioning



                // Ensure the frontPage sheet-page has active class for scaleSheetFields

                const frontPage = document.getElementById('frontPage');

                const contentWrapper = sheetFront.querySelector('.sheet-content-wrapper');



                if (frontPage) {

                    frontPage.classList.add('active');



                    // Set the sheet-page dimensions to match container

                    frontPage.style.width = sheetWidth + 'px';

                    frontPage.style.height = sheetHeight + 'px';



                    // Size the image to fit width, maintain aspect ratio
                    // Skip for 5e-1920s which has no background image
                    const is5e1920sPlayer = document.body.classList.contains('system-coc-5e-1920s');
                    if (!is5e1920sPlayer) {
                        const img = frontPage.querySelector('.sheet-background img');

                        const background = frontPage.querySelector('.sheet-background');

                        if (img) {

                            img.style.width = sheetWidth + 'px';

                            img.style.maxWidth = 'none';  // Remove any CSS max-width

                            img.style.minWidth = sheetWidth + 'px';  // Force minimum width

                            img.style.height = 'auto';

                            img.style.display = 'block';

                        }

                        if (background) {

                            background.style.width = sheetWidth + 'px';

                            background.style.height = sheetHeight + 'px';

                        }
                    }

                }



                // Size the content wrapper

                if (contentWrapper) {

                    contentWrapper.style.width = sheetWidth + 'px';

                    contentWrapper.style.height = sheetHeight + 'px';

                }

            }



            // Do NOT show back sheet in player mode on load

            if (sheetBack) {

                sheetBack.style.display = 'none';



                // Ensure back page is not active

                const backPage = document.getElementById('backPage');

                if (backPage) {

                    backPage.classList.remove('active');

                }

            }



            if (keeperRollsPanel) {

                keeperRollsPanel.style.display = 'block';
                keeperRollsPanel.classList.add('open');
                // Register with taskbar
                if (window.updateTaskbarEntry) {
                    window.updateTaskbarEntry('keeperRollsPanel', false);
                }

                keeperRollsPanel.style.left = (LEFT_OFFSET + sheetWidth) + 'px';

                keeperRollsPanel.style.top = TOP_OFFSET + 'px';

                keeperRollsPanel.style.width = rollsWidth + 'px';

                keeperRollsPanel.style.height = (windowHeight - TOP_OFFSET) + 'px'; // Use full height

                keeperRollsPanel.style.transform = 'none'; // Clear any previous transforms



                // Bring to front if function exists

                if (window.bringToFront) {

                    window.bringToFront(keeperRollsPanel);

                }

            }



            // Allow vertical scrolling only (hide horizontal scrollbar)

            document.body.style.minWidth = '';

            document.body.style.minHeight = '';

            document.body.style.overflowX = 'hidden'; // Hide horizontal scrollbar

            document.body.style.overflowY = 'auto'; // Allow vertical scrolling



            // Force reflow to ensure dimensions are applied

            if (sheetFront) {

                void sheetFront.offsetHeight; // Force reflow

            }



            // Immediately call scale once (may not work if image not loaded)

            if (typeof scaleSheetFields === 'function') {

                scaleSheetFields();

            }



            // Wait for image to load, then scale - multiple aggressive attempts

            const frontPageImg = document.querySelector('#frontPage .sheet-background img');

            if (frontPageImg) {

                const scaleWhenReady = () => {

                    if (typeof scaleSheetFields === 'function') {

                        scaleSheetFields();

                    }

                };



                // Try immediately

                scaleWhenReady();



                // Try on intervals until it works

                setTimeout(scaleWhenReady, 50);

                setTimeout(scaleWhenReady, 100);

                setTimeout(scaleWhenReady, 200);

                setTimeout(scaleWhenReady, 400);

                setTimeout(scaleWhenReady, 600);

                setTimeout(scaleWhenReady, 1000);



                // Also attach to load event if not loaded

                if (!frontPageImg.complete || frontPageImg.naturalWidth === 0) {

                    frontPageImg.addEventListener('load', () => {

                        scaleWhenReady();

                        setTimeout(scaleWhenReady, 50);

                    });

                }

            }



            // Scroll to top of page after layout is set

            refreshDesktopScrollAndWallpaper();
            window.scrollTo(0, 0);



            // Mark layout as complete after final scale delay

            setTimeout(() => {

                window.layoutInitComplete = true;

            }, 1100); // After all scaleSheetFields calls (last one at 1000ms + buffer)



            // Skip auto-tile for player mode - layout is already set

            return;

        }



        // Auto-tile windows after panels are visible (keeper mode only)

        // Use longer delay to ensure all scripts are loaded

        setTimeout(() => {

            if (typeof window.tileVisibleWindows === 'function') {

                window.tileVisibleWindows();

            } else {

                // Retry after another delay

                setTimeout(() => {

                    if (typeof window.tileVisibleWindows === 'function') {

                        window.tileVisibleWindows();

                    }

                }, 500);

            }

        }, 1000);

    }, 200);
    }; // End of runLayoutAfterSystemInit function

    // Flag to prevent running layout twice
    let layoutHasRun = false;
    const runOnce = () => {
        if (layoutHasRun) return;
        layoutHasRun = true;
        runLayoutAfterSystemInit();
    };

    // Wait for system initialization before running layout
    // This ensures the correct body class is set (e.g., system-coc-5e-1920s)
    if (window.systemInitializationComplete) {
        // System already initialized, run layout immediately
        runOnce();
    } else {
        // Wait for system initialization to complete
        window.addEventListener('systemInitialized', runOnce, { once: true });

        // Fallback: if system takes too long or no system selection module
        // Use longer timeout to give JSON loading time to complete
        setTimeout(() => {
            if (!layoutHasRun) {
                runOnce();
            }
        }, 2000);
    }
});



// Debounce resize events

let resizeTimeout;

window.addEventListener('resize', () => {

    clearTimeout(resizeTimeout);

    resizeTimeout = setTimeout(() => {

        scaleSheetFields();
        refreshDesktopScrollAndWallpaper();

    }, 100);

});



// System Switching Shortcuts (Alt+K / Alt+J to cycle)

window.addEventListener('keydown', (e) => {

    // User requested "single alt + letter" - Alt+Shift failed.

    // Switching to Alt+K (Next) and Alt+J (Previous).

    // Ensure NO Shift and NO Ctrl.

    if (e.altKey && !e.shiftKey && !e.ctrlKey) {



        const isNext = (e.code === 'KeyK');

        const isPrev = (e.code === 'KeyJ');



        if (isNext || isPrev) {

            e.preventDefault();

            e.stopPropagation();



            alert(`System Cycle: ${isNext ? 'NEXT' : 'PREVIOUS'}`);



            const systems = ['coc4e', 'cthulhu-now', 'coc-7e'];

            let currentSystem = 'coc4e';

            if (typeof getSelectedSystem === 'function') {

                currentSystem = getSelectedSystem() || 'coc4e';

            }



            let index = systems.indexOf(currentSystem);

            if (index === -1) index = 0;



            if (isNext) {

                index = (index + 1) % systems.length;

            } else {

                index = (index - 1 + systems.length) % systems.length;

            }



            const newSystem = systems[index];

            if (typeof selectSystem === 'function') {

                selectSystem(newSystem);

            }

        }

    }

}, true);



// ===== HOVER TOOLTIPS FOR CLICKABLE ELEMENTS =====

// Shows element name on mouseover for stats, skills, and point grids



function initializeHoverTooltips() {

    // Skill name mappings for readable display

    const skillNameMap = {

        'accounting': 'Accounting',

        'anthropology': 'Anthropology',

        'appraise': 'Appraise',

        'archaeology': 'Archaeology',

        'artCraft': 'Art/Craft',

        'astronomy': 'Astronomy',

        'axe': 'Axe',

        'bargain': 'Bargain',

        'blackjack': 'Blackjack',

        'botany': 'Botany',

        'camouflage': 'Camouflage',

        'charm': 'Charm',

        'chemistry': 'Chemistry',

        'climb': 'Climb',

        'club': 'Club',

        'computer': 'Computer Use',

        'computerUse': 'Computer Use',

        'conceal': 'Conceal',

        'creditRating': 'Credit Rating',

        'cthulhuMythos': 'Cthulhu Mythos',

        'debate': 'Debate',

        'demolitions': 'Demolitions',

        'diagnoseDisease': 'Diagnose Disease',

        'disguise': 'Disguise',

        'dodge': 'Dodge',

        'drive': 'Drive',

        'driveAuto': 'Drive Auto',

        'driveCarriage': 'Drive Carriage',

        'electricalRepair': 'Electrical Repair',

        'electronics': 'Electronics',

        'fastTalk': 'Fast Talk',

        'fighting': 'Fighting',

        'firearms': 'Firearms',

        'firstAid': 'First Aid',

        'fist': 'Fist/Punch',

        'flamethrower': 'Flamethrower',

        'geology': 'Geology',

        'grapple': 'Grapple',

        'handgun': 'Handgun',

        'headbutt': 'Head Butt',

        'heavyWeapons': 'Heavy Weapons',

        'hide': 'Hide',

        'history': 'History',

        'intimidate': 'Intimidate',

        'jump': 'Jump',

        'kick': 'Kick',

        'knife': 'Knife',

        'languageOther': 'Other Language',

        'languageOwn': 'Own Language',

        'launchWeapons': 'Launch Weapons',

        'law': 'Law',

        'libraryUse': 'Library Use',

        'linguist': 'Linguist',

        'listen': 'Listen',

        'locksmith': 'Locksmith',

        'machineGun': 'Machine Gun',

        'makeMaps': 'Make Maps',

        'martialArts': 'Martial Arts',

        'mechanicalRepair': 'Mechanical Repair',

        'medicine': 'Medicine',

        'melee': 'Melee',

        'naturalHistory': 'Natural History',

        'naturalWorld': 'Natural World',

        'navigate': 'Navigate',

        'occult': 'Occult',

        'operateHeavyMachine': 'Operate Heavy Machine',

        'oratory': 'Oratory',

        'otherLanguage': 'Other Language',

        'ownLanguage': 'Own Language',

        'persuade': 'Persuade',

        'pharmacy': 'Pharmacy',

        'photography': 'Photography',

        'physics': 'Physics',

        'pickPocket': 'Pick Pocket',

        'pilot': 'Pilot',

        'pilotAircraft': 'Pilot Aircraft',

        'pilotBalloon': 'Pilot Balloon',

        'psychoanalysis': 'Psychoanalysis',

        'psychology': 'Psychology',

        'readWriteEng': 'Read/Write English',

        'ride': 'Ride',

        'rifle': 'Rifle',

        'sabre': 'Sabre',

        'science': 'Science',

        'shotgun': 'Shotgun',

        'sing': 'Sing',

        'smg': 'Submachine Gun',

        'sneak': 'Sneak',

        'spotHidden': 'Spot Hidden',

        'survival': 'Survival',

        'swim': 'Swim',

        'sword': 'Sword',

        'throw': 'Throw',

        'track': 'Track',

        'treatDisease': 'Treat Disease',

        'treatPoison': 'Treat Poison',

        'zoology': 'Zoology',

        'art': 'Art',

        'craft': 'Craft'

    };



    // Stat name mappings

    const statNameMap = {

        'str': 'Strength (STR)',

        'dex': 'Dexterity (DEX)',

        'int': 'Intelligence (INT)',

        'con': 'Constitution (CON)',

        'app': 'Appearance (APP)',

        'pow': 'Power (POW)',

        'siz': 'Size (SIZ)',

        'san': 'Sanity (SAN)',

        'edu': 'Education (EDU)',

        'idea': 'Idea',

        'luck': 'Luck',

        'know': 'Knowledge',

        'damageBonus': 'Damage Bonus',

        'hp': 'Hit Points',

        'mp': 'Magic Points'

    };



    // Add tooltips to point checkboxes (MP, HP, SAN grids) - character sheet

    document.querySelectorAll('.point-checkbox, .point-checkbox-4e').forEach(checkbox => {

        const id = checkbox.id;

        if (!id) return;



        let tooltip = '';

        if (id.startsWith('mp_')) {

            const num = id.replace('mp_', '');

            tooltip = `Magic Points: ${num}`;

        } else if (id.startsWith('hp_')) {

            const num = id.replace('hp_', '');

            tooltip = `Hit Points: ${num}`;

        } else if (id.startsWith('san_')) {

            const num = id.replace('san_', '');

            tooltip = `Sanity: ${num}`;

        } else if (id.startsWith('sanity_')) {

            const num = id.replace('sanity_', '');

            tooltip = `Sanity: ${num}`;

        }



        if (tooltip) {

            checkbox.title = tooltip;

        }

    });



    // Also handle sanity checkboxes by ID pattern (for dynamically generated grids)

    document.querySelectorAll('[id^="sanity_"]').forEach(checkbox => {

        if (checkbox.title) return; // Already has tooltip

        const id = checkbox.id;

        const num = id.replace('sanity_', '');

        checkbox.title = `Sanity: ${num}`;

    });



    // Add tooltips to monster sheet checkboxes (MP, HP grids)

    document.querySelectorAll('#monsterMagicPointsGrid input[type="checkbox"], #monsterHitPointsGrid input[type="checkbox"]').forEach(checkbox => {

        const id = checkbox.id;

        if (!id) return;



        let tooltip = '';

        if (id.startsWith('monster_mp_')) {

            const num = id.replace('monster_mp_', '');

            tooltip = `Monster Magic Points: ${num}`;

        } else if (id.startsWith('monster_hp_')) {

            const num = id.replace('monster_hp_', '');

            tooltip = `Monster Hit Points: ${num}`;

        }



        if (tooltip) {

            checkbox.title = tooltip;

        }

    });



    // Add tooltips to skill checkboxes (XP checkboxes)

    // Status checkboxes that are NOT XP boxes - they have their own tooltips from element-positions.js

    const statusCheckboxes = ['check_MoveP1', 'check_MoveM1', 'check_MajorWound', 'check_Dying', 'check_Unconscious', 'check_TempInsane', 'check_IndefInsane'];

    document.querySelectorAll('.skill-checkbox').forEach(checkbox => {

        const id = checkbox.id;

        // Skip non-skill checkboxes (status boxes have their own tooltips)

        if (!id || !id.startsWith('check_') || statusCheckboxes.includes(id)) return;



        const skillKey = id.replace('check_', '');

        // Check if it's a custom skill

        if (skillKey.startsWith('custom')) {

            const customNum = skillKey.replace('custom', '');

            // Look up the custom skill name from the name field

            const customNameField = document.getElementById(`skill_custom${customNum}_name`);

            const customSkillName = customNameField?.value?.trim() || `Custom Skill ${parseInt(customNum) + 1}`;

            checkbox.title = `${customSkillName} XP`;



            // Add dynamic update listener for custom skill name changes

            if (customNameField && !customNameField.dataset.xpTooltipListenerAttached) {

                customNameField.addEventListener('input', () => {

                    const newName = customNameField.value?.trim() || `Custom Skill ${parseInt(customNum) + 1}`;

                    checkbox.title = `${newName} XP`;

                });

                customNameField.dataset.xpTooltipListenerAttached = 'true';

            }

        } else {

            const skillName = skillNameMap[skillKey] || formatSkillName(skillKey);

            checkbox.title = `${skillName} XP`;

        }

    });



    // Explicitly normalize Pilot Balloon titles (some flows overwrite titles)

    const pilotBalloonCheckbox = document.getElementById('check_pilotBalloon');

    if (pilotBalloonCheckbox) {

        pilotBalloonCheckbox.title = 'Pilot Balloon XP';

    }

    const pilotBalloonField = document.getElementById('skill_pilotBalloon');

    if (pilotBalloonField) {

        pilotBalloonField.title = 'Pilot Balloon - Double-click to roll';

    }



    // Add tooltips to weapon XP checkboxes

    // Fixed weapon names for 1990s melee weapons (weapons 1-4 have no name field in 1990s)

    const fixedWeaponNamesXP = {

        1: 'Fist/Punch',

        2: 'Head Butt',

        3: 'Kick',

        4: 'Grapple'

    };

    document.querySelectorAll('.weapon-checkbox').forEach(checkbox => {

        const id = checkbox.id;

        if (!id || !id.startsWith('check_weapon')) return;



        const weaponNum = parseInt(id.replace('check_weapon', ''));

        if (isNaN(weaponNum)) return;



        const weaponNameField = document.getElementById(`weapon${weaponNum}_name`);

        // Use: name field value > fixed name if no name field exists > fallback

        const weaponName = weaponNameField?.value || (!weaponNameField && fixedWeaponNamesXP[weaponNum]) || `Weapon ${weaponNum}`;

        checkbox.title = `${weaponName} XP`;



        // Update tooltip dynamically when weapon name changes

        if (weaponNameField && !weaponNameField.dataset.xpTooltipListenerAttached) {

            weaponNameField.addEventListener('input', () => {

                const newName = weaponNameField.value || `Weapon ${weaponNum}`;

                checkbox.title = `${newName} XP`;

            });

            weaponNameField.dataset.xpTooltipListenerAttached = 'true';

        }

    });



    // Add tooltips to stat fields (clickable for rolls)

    // Include common stat IDs and .small class fields that are stats

    const statIds = ['str', 'dex', 'int', 'con', 'app', 'pow', 'siz', 'san', 'edu', 'idea', 'luck', 'know', 'damageBonus', 'hp', 'mp'];

    statIds.forEach(statId => {

        const field = document.getElementById(statId);

        if (field && !field.title) {

            const statName = statNameMap[statId] || formatSkillName(statId);

            if (statName) {

                field.title = statName;

            }

        }

    });



    // Also handle stat fields with classes

    document.querySelectorAll('.stat-value, .clickable-stat, [data-roll-stat]').forEach(field => {

        const id = field.id;

        if (!id) return;

        if (field.title) return; // Already has tooltip



        const statName = statNameMap[id] || formatSkillName(id);

        if (statName) {

            field.title = statName;

        }

    });



    // Add tooltips to skill value fields (clickable for rolls)

    // Include .skill-field class used by dynamically generated sheets

    document.querySelectorAll('.skill-value, .clickable-skill, .skill-field, [data-roll-skill], [id^="skill_"]').forEach(field => {

        const id = field.id;

        if (!id) return;



        // Extract skill name from ID (e.g., "skill_dodge" -> "dodge")

        let skillKey = id.replace('skill_', '').replace('_value', '');



        // Check if it's a custom skill value field (skill_custom0, skill_custom1, etc.)

        // Custom skills ALWAYS get processed (even if they already have a title) to ensure

        // the dynamic update listener is attached and the title reflects the custom name

        const customMatch = skillKey.match(/^custom(\d+)$/);

        if (customMatch) {

            const customNum = customMatch[1];

            const customNameField = document.getElementById(`skill_custom${customNum}_name`);

            const customSkillName = customNameField?.value?.trim() || `Custom Skill ${parseInt(customNum) + 1}`;

            field.title = customSkillName;



            // Add dynamic update listener for custom skill name changes

            if (customNameField && !customNameField.dataset.skillTooltipListenerAttached) {

                customNameField.addEventListener('input', () => {

                    const newName = customNameField.value?.trim() || `Custom Skill ${parseInt(customNum) + 1}`;

                    field.title = newName;

                });

                customNameField.dataset.skillTooltipListenerAttached = 'true';

            }

            return; // Done with this field

        }



        // For non-custom skills, skip if already has tooltip

        if (field.title) return;



        const skillName = skillNameMap[skillKey] || formatSkillName(skillKey);

        if (skillName) {

            field.title = skillName;

        }

    });



    // Add tooltips to weapon attack fields (character sheet)

    // Fixed weapon names for 1990s melee weapons (weapons 1-4 have no name field in 1990s)

    const fixedWeaponNames = {

        1: 'Fist/Punch',

        2: 'Head Butt',

        3: 'Kick',

        4: 'Grapple'

    };

    for (let i = 1; i <= 20; i++) {

        let attackField = document.getElementById(`weapon${i}_attack`);

        let damageField = document.getElementById(`weapon${i}_damage`);

        let halfField = document.getElementById(`weapon${i}_half`);

        let fifthField = document.getElementById(`weapon${i}_fifth`);

        let weaponNameField = document.getElementById(`weapon${i}_name`);



        // Fallback for modern weapons

        if (!attackField) attackField = document.getElementById(`modern_weapon${i}_attack`);

        if (!damageField) damageField = document.getElementById(`modern_weapon${i}_damage`);

        if (!halfField) halfField = document.getElementById(`modern_weapon${i}_half`);

        if (!fifthField) fifthField = document.getElementById(`modern_weapon${i}_fifth`);

        if (!weaponNameField) weaponNameField = document.getElementById(`modern_weapon${i}_name`);



        if (attackField) {

            // Use: name field value > fixed name if no name field exists > fallback

            const weaponName = weaponNameField?.value || (!weaponNameField && fixedWeaponNames[i]) || `Weapon ${i}`;

            attackField.title = weaponName;



            // Also set damage tooltip with weapon name

            if (damageField) {

                damageField.title = `${weaponName} - Double-click to roll damage`;

            }



            // Set half and fifth tooltips with weapon name (for coc-7e-1920 weapons 1-5)

            if (halfField) {

                halfField.title = `${weaponName} - Half`;

            }

            if (fifthField) {

                fifthField.title = `${weaponName} - Fifth`;

            }



            // Update tooltip dynamically when weapon name changes

            if (weaponNameField && !weaponNameField.dataset.tooltipListenerAttached) {

                weaponNameField.addEventListener('input', () => {

                    const newName = weaponNameField.value || `Weapon ${i}`;

                    attackField.title = newName;

                    // Also update damage tooltip

                    if (damageField) {

                        damageField.title = `${newName} - Double-click to roll damage`;

                    }

                    // Update half and fifth tooltips

                    if (halfField) {

                        halfField.title = `${newName} - Half`;

                    }

                    if (fifthField) {

                        fifthField.title = `${newName} - Fifth`;

                    }

                });

                weaponNameField.dataset.tooltipListenerAttached = 'true';

            }

        }

    }



    // Add tooltips to monster weapon attack fields

    for (let i = 1; i <= 3; i++) {

        const attackField = document.getElementById(`monster_weapon${i}_attack`);

        const damageField = document.getElementById(`monster_weapon${i}_damage`);

        if (attackField) {

            const weaponNameField = document.getElementById(`monster_weapon${i}_name`);

            const weaponName = weaponNameField?.value || `Monster Weapon ${i}`;

            attackField.title = weaponName;



            // Also set damage tooltip with weapon name

            if (damageField) {

                damageField.title = `${weaponName} - Double-click to roll damage`;

            }



            // Update tooltip dynamically when weapon name changes

            if (weaponNameField && !weaponNameField.dataset.tooltipListenerAttached) {

                weaponNameField.addEventListener('input', () => {

                    const newName = weaponNameField.value || `Monster Weapon ${i}`;

                    attackField.title = newName;

                    // Also update damage tooltip

                    if (damageField) {

                        damageField.title = `${newName} - Double-click to roll damage`;

                    }

                });

                weaponNameField.dataset.tooltipListenerAttached = 'true';

            }

        }

    }



    // Add tooltips to monster stat fields

    const monsterStats = {

        'monster_str': 'Monster Strength (STR)',

        'monster_con': 'Monster Constitution (CON)',

        'monster_siz': 'Monster Size (SIZ)',

        'monster_int': 'Monster Intelligence (INT)',

        'monster_pow': 'Monster Power (POW)',

        'monster_dex': 'Monster Dexterity (DEX)',

        'monster_edu': 'Monster Education (EDU)',

        'monster_hp_stat': 'Monster Hit Points',

        'monster_armor': 'Monster Armor',

        'monster_san_loss': 'SAN Loss on Sight'

    };



    Object.entries(monsterStats).forEach(([id, name]) => {

        const field = document.getElementById(id);

        if (field && !field.title) {

            field.title = name;

        }

    });

}



// Helper function to format skill names from camelCase to readable text

function formatSkillName(name) {

    if (!name) return '';

    // Handle camelCase and add spaces

    return name

        .replace(/([A-Z])/g, ' $1')

        .replace(/^./, str => str.toUpperCase())

        .trim();

}



// Initialize tooltips when DOM is ready and after system changes

document.addEventListener('DOMContentLoaded', () => {

    setTimeout(initializeHoverTooltips, 500);

    // Initialize custom skill tooltips for CoC 4E

    setTimeout(() => {

        if (typeof window.setupCustomSkillTooltips === 'function') {

            window.setupCustomSkillTooltips();

        }

    }, 600);

    // Normalize Pilot Boat tooltip/title for 1890s

    setTimeout(() => {

        if (typeof window.ensurePilotBoatTitle === 'function') {

            window.ensurePilotBoatTitle();

        }

    }, 700);

});



// Re-initialize tooltips when system changes (dynamic sheets)

const originalSelectSystem = window.selectSystem;

if (typeof originalSelectSystem === 'function') {

    window.selectSystem = async function (system) {

        // Wait for the original async function to complete

        const result = await originalSelectSystem.apply(this, arguments);

        // Reinitialize tooltips after system change completes

        // Use a small delay to ensure DOM is fully updated

        setTimeout(initializeHoverTooltips, 100);

        // Initialize custom skill tooltips for CoC 4E

        setTimeout(() => {

            if (typeof window.setupCustomSkillTooltips === 'function') {

                window.setupCustomSkillTooltips();

            }

        }, 200);

        setTimeout(() => {

            if (typeof window.ensurePilotBoatTitle === 'function') {

                window.ensurePilotBoatTitle();

            }

        }, 240);

        return result;

    };

}



// Export for external use

window.initializeHoverTooltips = initializeHoverTooltips;



// CoC 5e 1890s: enforce Pilot Boat tooltip/title

window.ensurePilotBoatTitle = function () {

    if (!document.body.classList.contains('system-coc-5e-1890s')) return;

    const titleText = 'Pilot Boat - Double-click to roll';

    const pilotBoatField = document.getElementById('skill_pilotBoat');

    if (pilotBoatField) {

        pilotBoatField.title = titleText;

        pilotBoatField.setAttribute('data-tooltip', titleText);

    }

    const pilotBoatCheckbox = document.getElementById('check_pilotBoat');

    if (pilotBoatCheckbox) {

        pilotBoatCheckbox.title = titleText;

        pilotBoatCheckbox.setAttribute('data-tooltip', titleText);

    }

};



// ===== DICE ROLLER FUNCTIONALITY =====

// NOTE: This section has been extracted to js/modules/dice-roller.js

// Functions available via window object: getDiceServerURL, getPlayerName, rollDice,

// rollDiceOnServer, toggleDiceRoller, toggleChat, toggleCalculatorPanel, etc.



// ===== TEXT IMPORT FUNCTIONS =====

// NOTE: This section has been extracted to js/modules/text-import.js

// Contains: text import, chat, notifications, character management, click-to-roll



// ===== KEEPER MODE - PLAYER ROLL POLLING =====

// NOTE: This section has been extracted to js/modules/player-rolls.js

// Contains: keeper polling, player roll display, help system, context menus



// ===== CHARACTER CREATION WIZARD =====

// NOTE: This section has been extracted to js/modules/character-wizard.js

// Functions available via window object: wizardState, openCharacterWizard, closeCharacterWizard,

// goToWizardStep, rollCharacteristics, applyWizardToSheet, selectOccupation, etc.



// ===== PRINT HELPER FUNCTIONS =====

// NOTE: Extracted to js/modules/print-helpers.js



// ===== SYSTEM SELECTION =====

// NOTE: Extracted to js/modules/system-selection.js



// ===== MENU HANDLERS =====

// NOTE: Extracted to js/modules/menu-handlers.js

// ===== APP INITIALIZATION & SPLASH SCREEN =====
document.addEventListener('DOMContentLoaded', () => {
    // 1. Splash Screen Fade Out
    // Shows splash for at least 1.5s, then fades out
    // NOTE: We hide instead of remove so splash can be reused for system changes
    setTimeout(() => {
        const splash = document.getElementById('splash-screen');
        if (splash) {
            splash.classList.add('fade-out');
            if (window.systemSounds) window.systemSounds.play('startup');
            setTimeout(() => {
                splash.style.display = 'none';  // Hide instead of remove - reused for system changes
            }, 500); // Match CSS transition duration
        }
    }, 1500);

    // 2. Restore Dice History
    // Wait a brief moment to ensure all modules (dice-roller.js) are loaded and DOM is ready
    setTimeout(() => {
        if (typeof window.restoreDiceHistoryFromLocalStorage === 'function') {
            window.restoreDiceHistoryFromLocalStorage();
        } else if (typeof restoreDiceHistoryFromLocalStorage === 'function') {
            restoreDiceHistoryFromLocalStorage();
        }
    }, 800); // Slight delay to ensure UI is fully rendered
});
