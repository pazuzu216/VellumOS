(function (root) {
    'use strict';

    if (!root || (root.VellumPiWindowPolicy && root.VellumPiWindowPolicy.version)) return;

    var VERSION = '1.2.0';
    var HEAVY_KINDS = [
        { kind: 'maps', pattern: /(^|[^a-z])(ttrpg[- _]?)?maps?([^a-z]|$)/ },
        { kind: 'video', pattern: /(^|[^a-z])(video|iptv)([^a-z]|$)/ },
        { kind: 'editor', pattern: /(^|[^a-z])(editor|sheet[- _]?designer)([^a-z]|$)/ },
        { kind: 'canvas', pattern: /(^|[^a-z])(canvas|paint|drawing)([^a-z]|$)/ }
    ];

    function finiteNumber(value, fallback) {
        value = Number(value);
        return isFinite(value) ? value : fallback;
    }

    function getProfile(profileInput) {
        if (profileInput && typeof profileInput === 'object') return profileInput;
        try {
            if (root.VellumClientProfile && typeof root.VellumClientProfile.getSnapshot === 'function') {
                return root.VellumClientProfile.getSnapshot();
            }
        } catch (_) {}
        return { mode: 'standard', constrained: false, budgets: {} };
    }

    function getPolicy(profileInput) {
        var profile = getProfile(profileInput);
        var budgets = profile && profile.budgets && typeof profile.budgets === 'object'
            ? profile.budgets
            : {};
        var constrained = profile && (profile.constrained === true || profile.mode === 'constrained');
        var suspendHiddenHeavyApps = constrained && budgets.suspendHiddenHeavyApps !== false;
        var hibernateHiddenHeavyApps = suspendHiddenHeavyApps && budgets.hibernateHiddenHeavyApps !== false;
        return {
            profileMode: String(profile && profile.mode || (constrained ? 'constrained' : 'standard')),
            restoreAsShells: constrained && budgets.restoreAppWindowsAsShells !== false,
            restoredForegroundAppLimit: constrained
                ? Math.max(1, Math.floor(finiteNumber(budgets.restoredForegroundAppLimit, 1)))
                : 0,
            suspendHiddenHeavyApps: suspendHiddenHeavyApps,
            hibernateHiddenHeavyApps: hibernateHiddenHeavyApps,
            hiddenHeavyAppHibernateDelayMs: hibernateHiddenHeavyApps
                ? Math.max(1000, Math.min(30000, Math.floor(finiteNumber(budgets.hiddenHeavyAppHibernateDelayMs, 3500))))
                : 0,
            loadedHeavyAppLimit: constrained
                ? Math.max(1, Math.floor(finiteNumber(budgets.loadedHeavyAppLimit, 1)))
                : 0
        };
    }

    function getGraphicsPolicy(profileInput, lifecycleState) {
        var profile = getProfile(profileInput);
        var budgets = profile && profile.budgets && typeof profile.budgets === 'object'
            ? profile.budgets
            : {};
        var constrained = profile && (profile.constrained === true || profile.mode === 'constrained');
        var state = String(lifecycleState || 'active').toLowerCase();
        var activeTargetFps = Math.max(1, Math.min(60,
            finiteNumber(budgets.graphicsActiveTargetFps, 60)));
        var backgroundTargetFps = constrained
            ? Math.max(0, Math.min(activeTargetFps, finiteNumber(budgets.graphicsBackgroundTargetFps, 5)))
            : activeTargetFps;
        var suspendedTargetFps = constrained
            ? Math.max(0, Math.min(activeTargetFps, finiteNumber(budgets.graphicsSuspendedTargetFps, 0)))
            : activeTargetFps;
        var targetFps = activeTargetFps;
        if (state === 'background') targetFps = backgroundTargetFps;
        else if (state === 'suspended' || state === 'disposed') targetFps = suspendedTargetFps;
        var hidden = state === 'background' || state === 'suspended' || state === 'disposed';
        return {
            profileMode: String(profile && profile.mode || (constrained ? 'constrained' : 'standard')),
            constrained: !!constrained,
            maxDevicePixelRatio: constrained
                ? Math.max(1, Math.min(2, finiteNumber(budgets.graphicsMaxDevicePixelRatio, 1.5)))
                : 0,
            activeTargetFps: activeTargetFps,
            backgroundTargetFps: backgroundTargetFps,
            suspendedTargetFps: suspendedTargetFps,
            targetFps: targetFps,
            pauseAnimations: !!(constrained && hidden && budgets.pauseHiddenCssAnimations !== false)
        };
    }

    function clampDevicePixelRatio(requested, profileInput) {
        var fallback = Math.max(1, finiteNumber(root.devicePixelRatio, 1));
        var ratio = finiteNumber(requested, fallback);
        if (ratio <= 0) ratio = fallback;
        ratio = Math.max(1, ratio);
        var cap = getGraphicsPolicy(profileInput, 'active').maxDevicePixelRatio;
        return cap > 0 ? Math.min(ratio, cap) : ratio;
    }

    function appSearchText(app) {
        app = app && typeof app === 'object' ? app : {};
        return [
            app.id,
            app.appId,
            app.name,
            app.url,
            app.manifestUrl,
            app.resourceProfile,
            app.workload,
            Array.isArray(app.categories) ? app.categories.join(' ') : '',
            Array.isArray(app.capabilities) ? app.capabilities.join(' ') : ''
        ].map(function (value) {
            return String(value == null ? '' : value).toLowerCase();
        }).join(' ');
    }

    function classifyApp(app) {
        var text = appSearchText(app);
        var kinds = [];
        var explicitHeavy = /(^|[^a-z])heavy([^a-z]|$)/.test(text);
        HEAVY_KINDS.forEach(function (definition) {
            if (definition.pattern.test(text)) kinds.push(definition.kind);
        });
        return {
            heavy: explicitHeavy || kinds.length > 0,
            kinds: kinds,
            suspendMedia: kinds.indexOf('video') !== -1
        };
    }

    function appRuntimePolicy(app, profileInput) {
        var profilePolicy = getPolicy(profileInput);
        var workload = classifyApp(app);
        return {
            profileMode: profilePolicy.profileMode,
            heavy: workload.heavy,
            kinds: workload.kinds.slice(),
            suspendWhenHidden: profilePolicy.suspendHiddenHeavyApps && workload.heavy,
            suspendMedia: profilePolicy.suspendHiddenHeavyApps && workload.suspendMedia,
            hibernateWhenHidden: profilePolicy.hibernateHiddenHeavyApps && workload.heavy,
            hibernateDelayMs: profilePolicy.hiddenHeavyAppHibernateDelayMs
        };
    }

    function isVisibleRestoreEntry(entry, currentWorkspace) {
        if (!entry || entry.isBackground || entry.minimized) return false;
        var workspace = Math.floor(finiteNumber(entry.workspace, 0));
        return !workspace || !currentWorkspace || workspace === currentWorkspace;
    }

    function selectActiveRestoreIndex(entriesInput, currentWorkspace) {
        var entries = Array.isArray(entriesInput) ? entriesInput : [];
        var candidates = [];
        entries.forEach(function (entry, index) {
            if (!isVisibleRestoreEntry(entry, currentWorkspace)) return;
            candidates.push({
                index: index,
                active: entry.active === true ? 1 : 0,
                zIndex: finiteNumber(entry.zIndex, 0),
                order: index
            });
        });
        candidates.sort(function (left, right) {
            if (left.active !== right.active) return right.active - left.active;
            if (left.zIndex !== right.zIndex) return right.zIndex - left.zIndex;
            return right.order - left.order;
        });
        return candidates.length ? candidates[0].index : -1;
    }

    root.VellumPiWindowPolicy = Object.freeze({
        version: VERSION,
        getPolicy: getPolicy,
        getGraphicsPolicy: getGraphicsPolicy,
        clampDevicePixelRatio: clampDevicePixelRatio,
        classifyApp: classifyApp,
        getAppRuntimePolicy: appRuntimePolicy,
        selectActiveRestoreIndex: selectActiveRestoreIndex,
        _test: Object.freeze({
            appSearchText: appSearchText,
            isVisibleRestoreEntry: isVisibleRestoreEntry
        })
    });
})(typeof self !== 'undefined' ? self : globalThis);
