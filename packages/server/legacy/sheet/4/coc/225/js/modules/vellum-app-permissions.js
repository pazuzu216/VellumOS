(function (global) {
    'use strict';

    if (global.VellumAppPermissions) return;

    var VERSION = '1.0.0';
    var STORE_VERSION = 1;
    var DECISION_GRANT = 'grant';
    var DECISION_DENY = 'deny';
    var DECISION_ASK = 'ask';
    var definitions = [
        { id: 'notifications', label: 'Notifications', description: 'Show notifications through VellumOS.' },
        { id: 'storage', label: 'App storage', description: 'Read and write private app settings and data.' },
        { id: 'filesystem', label: 'Files', description: 'Read, create, change, and delete files through host file APIs.' },
        { id: 'vfs', label: 'VFS', description: 'Use VellumOS virtual and server-backed storage.' },
        { id: 'dice', label: 'Dice', description: 'Roll dice and read roll history through TSim.' },
        { id: 'character-read', label: 'Character data', description: 'Read character and sheet fields exposed by the host.' },
        { id: 'clipboard', label: 'Clipboard', description: 'Read or write clipboard content through VellumOS.' },
        { id: 'worker', label: 'Background worker', description: 'Run host-managed worker jobs.' },
        { id: 'network', label: 'Network and relay', description: 'Send host-mediated chat, relay, and network messages.' },
        { id: 'sensors', label: 'Motion sensors', description: 'Use device motion as a low-assurance entropy contribution.' },
        { id: 'room-state', label: 'Room state', description: 'Read and update shared state for the active room.' },
        { id: 'room-sync', label: 'Room sync', description: 'Publish and subscribe to room synchronization channels.' },
        { id: 'room-assets', label: 'Room assets', description: 'List, upload, and remove shared room assets.' },
        { id: 'upload', label: 'Upload and sheet sync', description: 'Upload data or synchronize sheets through the host.' },
        { id: 'background', label: 'Background execution', description: 'Start automatically or continue as a background app.' },
        { id: 'overlay', label: 'Overlays', description: 'Publish host-managed visual overlays where supported.' }
    ];
    var aliases = {
        'character': 'character-read',
        'character.read': 'character-read',
        'files': 'filesystem',
        'file-system': 'filesystem',
        'notification': 'notifications',
        'sensor': 'sensors',
        'motion': 'sensors',
        'roomstate': 'room-state',
        'roomsync': 'room-sync',
        'roomassets': 'room-assets',
        'map-overlay': 'overlay'
    };
    var adapters = {
        read: null,
        write: null,
        resolveApp: null,
        isPolicyAllowed: null,
        prompt: null
    };
    var state = createEmptyState();
    var listeners = [];
    var pendingPrompts = Object.create(null);

    function createEmptyState() {
        return {
            version: STORE_VERSION,
            migrated: false,
            apps: {},
            updatedAt: 0
        };
    }

    function cloneValue(value) {
        if (value === undefined) return undefined;
        try { return JSON.parse(JSON.stringify(value)); } catch (e) { return value; }
    }

    function cleanText(value, maxLength) {
        var text = String(value === null || value === undefined ? '' : value).trim();
        return maxLength && text.length > maxLength ? text.substring(0, maxLength) : text;
    }

    function appKey(value) {
        return cleanText(value, 180).toLowerCase();
    }

    function normalizePermission(value) {
        var permission = cleanText(value, 100).toLowerCase().replace(/_/g, '-');
        return aliases[permission] || permission;
    }

    function normalizePermissionList(input) {
        if (!Array.isArray(input)) return [];
        var output = [];
        input.forEach(function (entry) {
            var permission = normalizePermission(entry);
            if (!permission || output.indexOf(permission) !== -1) return;
            output.push(permission);
        });
        return output;
    }

    function normalizeDecision(value) {
        var decision = cleanText(value, 20).toLowerCase();
        if (decision === DECISION_GRANT || decision === 'granted' || decision === 'allow') return DECISION_GRANT;
        if (decision === DECISION_DENY || decision === 'denied' || decision === 'block') return DECISION_DENY;
        return DECISION_ASK;
    }

    function normalizeState(input) {
        var raw = input && typeof input === 'object' ? input : {};
        var next = createEmptyState();
        next.migrated = !!raw.migrated;
        next.updatedAt = Number(raw.updatedAt) || 0;
        var rawApps = raw.apps && typeof raw.apps === 'object' ? raw.apps : {};
        Object.keys(rawApps).forEach(function (key) {
            var rawRecord = rawApps[key] && typeof rawApps[key] === 'object' ? rawApps[key] : {};
            var id = cleanText(rawRecord.appId || key, 180);
            var normalizedKey = appKey(id);
            if (!normalizedKey) return;
            var decisions = {};
            var rawDecisions = rawRecord.decisions && typeof rawRecord.decisions === 'object' ? rawRecord.decisions : {};
            Object.keys(rawDecisions).forEach(function (permissionKey) {
                var permission = normalizePermission(permissionKey);
                var decision = normalizeDecision(rawDecisions[permissionKey]);
                if (permission && decision !== DECISION_ASK) decisions[permission] = decision;
            });
            next.apps[normalizedKey] = {
                appId: id,
                decisions: decisions,
                requested: normalizePermissionList(rawRecord.requested),
                updatedAt: Number(rawRecord.updatedAt) || 0
            };
        });
        return next;
    }

    function load() {
        var raw = null;
        if (typeof adapters.read === 'function') {
            try { raw = adapters.read(); } catch (e) { raw = null; }
        }
        state = normalizeState(raw);
        return getSnapshot();
    }

    function persist(reason) {
        state.version = STORE_VERSION;
        state.updatedAt = Date.now();
        if (typeof adapters.write === 'function') {
            try {
                var result = adapters.write(cloneValue(state), { reason: reason || 'permissions-write' });
                if (result && typeof result.catch === 'function') result.catch(function () {});
            } catch (e) {}
        }
    }

    function emitChange(reason, appId, permission) {
        var detail = {
            reason: cleanText(reason, 100) || 'permissions-change',
            appId: cleanText(appId, 180),
            permission: normalizePermission(permission),
            updatedAt: Date.now()
        };
        listeners.slice().forEach(function (listener) {
            try { listener(cloneValue(detail)); } catch (e) {}
        });
        try {
            if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
                global.dispatchEvent(new global.CustomEvent('vellumAppPermissionsChanged', { detail: detail }));
            }
        } catch (e2) {}
    }

    function resolveApp(input) {
        var source = input && typeof input === 'object' ? input : null;
        var id = source ? cleanText(source.id || source.appId, 180) : cleanText(input, 180);
        if (typeof adapters.resolveApp === 'function' && id) {
            try {
                var resolved = adapters.resolveApp(id);
                if (resolved) return resolved;
            } catch (e) {}
        }
        return source || (id ? { id: id, name: id, permissions: [] } : null);
    }

    function getRequestedPermissions(input) {
        var app = resolveApp(input);
        if (!app) return [];
        var requested = normalizePermissionList(
            Array.isArray(app.declaredPermissions) ? app.declaredPermissions : app.permissions
        );
        if ((app.background || app.autoStart || app.isBackground) && requested.indexOf('background') === -1) {
            requested.push('background');
        }
        return requested;
    }

    function ensureRecord(app) {
        var id = cleanText(app && (app.id || app.appId), 180);
        var key = appKey(id);
        if (!key) return null;
        if (!state.apps[key]) {
            state.apps[key] = { appId: id, decisions: {}, requested: [], updatedAt: 0 };
        }
        return state.apps[key];
    }

    function syncApp(input, options) {
        var app = resolveApp(input);
        if (!app) return false;
        var record = ensureRecord(app);
        if (!record) return false;
        var opts = options || {};
        var requested = getRequestedPermissions(app);
        var requestedSet = {};
        var changed = false;
        requested.forEach(function (permission) { requestedSet[permission] = true; });
        Object.keys(record.decisions).forEach(function (permission) {
            if (requestedSet[permission]) return;
            delete record.decisions[permission];
            changed = true;
        });
        if (opts.grantRequested === true) {
            requested.forEach(function (permission) {
                if (record.decisions[permission] === DECISION_GRANT) return;
                record.decisions[permission] = DECISION_GRANT;
                changed = true;
            });
        }
        if (JSON.stringify(record.requested) !== JSON.stringify(requested)) {
            record.requested = requested;
            changed = true;
        }
        if (changed) {
            record.updatedAt = Date.now();
            if (opts.persist !== false) persist(opts.reason || 'app-permissions-synced');
            if (opts.notify !== false) emitChange(opts.reason || 'app-permissions-synced', record.appId, '');
        }
        return changed;
    }

    function syncAllApps(apps, options) {
        var source = Array.isArray(apps) ? apps : [];
        var opts = options || {};
        var activeKeys = {};
        var changed = false;
        source.forEach(function (app) {
            var key = appKey(app && (app.id || app.appId));
            if (key) activeKeys[key] = true;
            if (syncApp(app, { persist: false, notify: false, grantRequested: opts.grantRequested === true })) changed = true;
        });
        if (opts.prune !== false) {
            Object.keys(state.apps).forEach(function (key) {
                if (activeKeys[key]) return;
                delete state.apps[key];
                changed = true;
            });
        }
        if (changed) {
            persist(opts.reason || 'app-permissions-synced');
            emitChange(opts.reason || 'app-permissions-synced', '', '');
        }
        return changed;
    }

    function migrateLegacyApps(apps) {
        if (state.migrated) return false;
        var source = Array.isArray(apps) ? apps : [];
        source.forEach(function (app) {
            syncApp(app, { persist: false, notify: false, grantRequested: true });
        });
        state.migrated = true;
        persist('legacy-permissions-migrated');
        emitChange('legacy-permissions-migrated', '', '');
        return true;
    }

    function approveInstall(input) {
        var app = resolveApp(input);
        if (!app) return false;
        var changed = syncApp(app, { persist: false, notify: false, grantRequested: true });
        if (changed) {
            persist('install-permissions-approved');
            emitChange('install-permissions-approved', app.id || app.appId, '');
        }
        return changed;
    }

    function isPolicyAllowed(app, permission, context) {
        if (typeof adapters.isPolicyAllowed !== 'function') return { allowed: true, reason: '' };
        try {
            var result = adapters.isPolicyAllowed(app, permission, context || {});
            if (result && typeof result === 'object') {
                return { allowed: result.allowed !== false, reason: cleanText(result.reason, 300) };
            }
            return { allowed: result !== false, reason: result === false ? 'Blocked by room policy.' : '' };
        } catch (e) {
            return { allowed: true, reason: '' };
        }
    }

    function evaluate(input, permissionInput, context) {
        var app = resolveApp(input);
        var permission = normalizePermission(permissionInput);
        var requested = getRequestedPermissions(app);
        var declared = requested.indexOf(permission) !== -1;
        var policy = isPolicyAllowed(app, permission, context);
        var record = app ? state.apps[appKey(app.id || app.appId)] : null;
        var decision = record && record.decisions[permission] ? record.decisions[permission] : DECISION_ASK;
        if (!state.migrated && declared && decision === DECISION_ASK) decision = DECISION_GRANT;
        var granted = declared && policy.allowed && decision === DECISION_GRANT;
        var code = granted ? 'GRANTED' : 'PERMISSION_NOT_GRANTED';
        var reason = '';
        if (!declared) {
            code = 'PERMISSION_NOT_DECLARED';
            reason = 'The app did not declare this permission.';
        } else if (!policy.allowed) {
            code = 'ROOM_POLICY_BLOCKED';
            reason = policy.reason || 'Blocked by room policy.';
        } else if (decision === DECISION_DENY) {
            code = 'USER_DENIED';
            reason = 'Denied in App Manager.';
        } else if (decision === DECISION_ASK) {
            code = 'USER_DECISION_REQUIRED';
            reason = 'User approval is required.';
        }
        return {
            appId: cleanText(app && (app.id || app.appId), 180),
            permission: permission,
            declared: declared,
            decision: decision,
            granted: granted,
            prompt: declared && policy.allowed && decision === DECISION_ASK,
            deniedByPolicy: !policy.allowed,
            decisionCode: code,
            deniedReason: reason,
            persistent: !!(record && record.decisions[permission])
        };
    }

    function setDecision(input, permissionInput, decisionInput, options) {
        var app = resolveApp(input);
        var permission = normalizePermission(permissionInput);
        var decision = normalizeDecision(decisionInput);
        if (!app || !permission) return false;
        var requested = getRequestedPermissions(app);
        if (requested.indexOf(permission) === -1) return false;
        var record = ensureRecord(app);
        var previous = record.decisions[permission] || DECISION_ASK;
        if (decision === DECISION_ASK) delete record.decisions[permission];
        else record.decisions[permission] = decision;
        if (previous === decision) return false;
        record.requested = requested;
        record.updatedAt = Date.now();
        persist(options && options.reason || 'permission-decision');
        emitChange(options && options.reason || 'permission-decision', app.id || app.appId, permission);
        return true;
    }

    function setGrantedPermissions(input, grantedPermissions, options) {
        var app = resolveApp(input);
        if (!app) return false;
        var requested = getRequestedPermissions(app);
        var granted = normalizePermissionList(grantedPermissions);
        var record = ensureRecord(app);
        var next = {};
        requested.forEach(function (permission) {
            next[permission] = granted.indexOf(permission) !== -1 ? DECISION_GRANT : DECISION_DENY;
        });
        if (JSON.stringify(record.decisions) === JSON.stringify(next) && JSON.stringify(record.requested) === JSON.stringify(requested)) {
            return false;
        }
        record.decisions = next;
        record.requested = requested;
        record.updatedAt = Date.now();
        persist(options && options.reason || 'permissions-updated');
        emitChange(options && options.reason || 'permissions-updated', app.id || app.appId, '');
        return true;
    }

    function request(input, permissionInput, context) {
        var app = resolveApp(input);
        var permission = normalizePermission(permissionInput);
        var evaluation = evaluate(app, permission, context);
        if (!evaluation.prompt || typeof adapters.prompt !== 'function') return Promise.resolve(evaluation);
        var key = appKey(evaluation.appId) + ':' + permission;
        if (pendingPrompts[key]) return pendingPrompts[key];
        pendingPrompts[key] = Promise.resolve(adapters.prompt(app, getDefinition(permission), cloneValue(context || {})))
            .then(function (result) {
                var decision = result === true || result === DECISION_GRANT || result === 'allow'
                    ? DECISION_GRANT
                    : DECISION_DENY;
                setDecision(app, permission, decision, { reason: 'permission-prompt' });
                return evaluate(app, permission, context);
            }, function () {
                setDecision(app, permission, DECISION_DENY, { reason: 'permission-prompt-dismissed' });
                return evaluate(app, permission, context);
            })
            .then(function (result) {
                delete pendingPrompts[key];
                return result;
            });
        return pendingPrompts[key];
    }

    function has(input, permission, context) {
        return evaluate(input, permission, context).granted;
    }

    function getEffectivePermissions(input, context) {
        var app = resolveApp(input);
        return getRequestedPermissions(app).filter(function (permission) {
            return evaluate(app, permission, context).granted;
        });
    }

    function getDefinition(permissionInput) {
        var permission = normalizePermission(permissionInput);
        for (var i = 0; i < definitions.length; i += 1) {
            if (definitions[i].id === permission) return cloneValue(definitions[i]);
        }
        return {
            id: permission,
            label: permission.replace(/[-.]+/g, ' ').replace(/\b\w/g, function (letter) { return letter.toUpperCase(); }),
            description: 'Use the host capability declared as "' + permission + '".'
        };
    }

    function getAppPermissions(input, context) {
        var app = resolveApp(input);
        return getRequestedPermissions(app).map(function (permission) {
            return Object.assign({}, getDefinition(permission), evaluate(app, permission, context));
        });
    }

    function getRequiredPermission(messageType) {
        var type = cleanText(messageType, 160).toLowerCase();
        if (!type || type === 'coc-app-requestpermission') return '';
        if (type === 'coc-app-shownotification' || type === 'coc-app-notify') return 'notifications';
        if (type.indexOf('coc-app-storage-') === 0) return 'storage';
        if (type.indexOf('coc-app-room-state-') === 0) return 'room-state';
        if (type.indexOf('coc-app-room-sync-') === 0) return 'room-sync';
        if (type.indexOf('coc-app-room-assets-') === 0) return 'room-assets';
        if (type.indexOf('coc-app-fs-') === 0) return 'filesystem';
        if (type.indexOf('coc-app-vfs-') === 0) return 'vfs';
        if (type.indexOf('coc-app-dice-') === 0 || type === 'coc-app-replay-roll-history') return 'dice';
        if (type.indexOf('coc-app-shake-') === 0) return 'sensors';
        if (type === 'coc-app-character-get' || type === 'coc-app-character-getfield') return 'character-read';
        if (type.indexOf('coc-app-clipboard-') === 0) return 'clipboard';
        if (type === 'coc-app-worker-run') return 'worker';
        if (
            type === 'coc-app-relay-send' ||
            type === 'coc-app-sync-subscribe' ||
            type === 'coc-app-sync-unsubscribe' ||
            type === 'coc-app-sync-publish' ||
            type === 'coc-app-sync-flush' ||
            type === 'coc-app-sync-status' ||
            type === 'coc-app-send-chat' ||
            type === 'coc-app-mdvc-suffix' ||
            type === 'coc-app-network-request' ||
            type === 'coc-app-iptv-xc-request' ||
            type === 'coc-app-get-user-info' ||
            type === 'coc-app-set-active-game' ||
            type === 'coc-app-switch-game-session' ||
            type === 'coc-app-get-player-list' ||
            type === 'coc-app-connection-status'
        ) return 'network';
        if (type.indexOf('coc-app-overlay-') === 0 || type.indexOf('coc-app-map-overlay-') === 0) return 'overlay';
        if (
            type === 'coc-app-sync-sheet' ||
            type === 'coc-app-sheet-sync' ||
            type === 'coc-app-push-sheet-to-player'
        ) return 'upload';
        return '';
    }

    function clearApp(input) {
        var app = resolveApp(input);
        var key = appKey(app && (app.id || app.appId) || input);
        if (!key || !state.apps[key]) return false;
        var id = state.apps[key].appId;
        delete state.apps[key];
        persist('app-permissions-cleared');
        emitChange('app-permissions-cleared', id, '');
        return true;
    }

    function configure(nextAdapters) {
        var next = nextAdapters || {};
        ['read', 'write', 'resolveApp', 'isPolicyAllowed', 'prompt'].forEach(function (key) {
            if (typeof next[key] === 'function') adapters[key] = next[key];
        });
        if (next.load !== false) load();
        return api;
    }

    function subscribe(listener) {
        if (typeof listener !== 'function') return function () {};
        if (listeners.indexOf(listener) === -1) listeners.push(listener);
        return function () {
            var index = listeners.indexOf(listener);
            if (index >= 0) listeners.splice(index, 1);
        };
    }

    function getSnapshot() {
        var snapshot = cloneValue(state);
        snapshot.runtimeVersion = VERSION;
        snapshot.pendingPrompts = Object.keys(pendingPrompts).length;
        return snapshot;
    }

    var api = {
        version: VERSION,
        decisions: { grant: DECISION_GRANT, deny: DECISION_DENY, ask: DECISION_ASK },
        configure: configure,
        load: load,
        migrateLegacyApps: migrateLegacyApps,
        approveInstall: approveInstall,
        syncApp: syncApp,
        syncAllApps: syncAllApps,
        clearApp: clearApp,
        normalizePermission: normalizePermission,
        getRequestedPermissions: getRequestedPermissions,
        getEffectivePermissions: getEffectivePermissions,
        getRequiredPermission: getRequiredPermission,
        getDefinition: getDefinition,
        getAppPermissions: getAppPermissions,
        evaluate: evaluate,
        has: has,
        request: request,
        setDecision: setDecision,
        setGrantedPermissions: setGrantedPermissions,
        subscribe: subscribe,
        getSnapshot: getSnapshot
    };

    Object.freeze(api.decisions);
    global.VellumAppPermissions = Object.freeze(api);
})(window);
