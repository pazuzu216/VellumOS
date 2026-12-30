(function (global) {
    'use strict';

    if (global.VellumAppRegistry) return;

    var VERSION = '1.0.0';
    var CACHE_QUERY_KEYS = {
        '_vellumos_manifest_ts': true,
        '_vellumos_cache_bust': true,
        '_t': true,
        '_': true,
        'cb': true,
        'cachebust': true,
        'cache_bust': true,
        'v': true,
        'version': true
    };
    var adapters = {
        read: null,
        write: null,
        isVisible: null,
        launch: null
    };
    var records = [];
    var diagnostics = [];
    var byId = Object.create(null);
    var byManifest = Object.create(null);
    var byManifestPath = Object.create(null);
    var byName = Object.create(null);
    var listeners = [];
    var revision = 0;
    var signature = '';
    var lastLaunchRequest = null;

    function cloneValue(value) {
        if (value === undefined) return undefined;
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (e) {
            if (Array.isArray(value)) return value.slice();
            if (value && typeof value === 'object') return Object.assign({}, value);
            return value;
        }
    }

    function cleanText(value, maxLength) {
        var text = String(value === null || value === undefined ? '' : value).trim();
        if (maxLength > 0 && text.length > maxLength) text = text.substring(0, maxLength);
        return text;
    }

    function normalizeStringList(input, options) {
        var opts = options || {};
        if (!Array.isArray(input)) return [];
        var output = [];
        var seen = Object.create(null);
        input.forEach(function (entry) {
            var value = cleanText(entry, opts.maxLength || 120);
            if (!value) return;
            if (opts.lowercase) value = value.toLowerCase();
            var key = value.toLowerCase();
            if (seen[key]) return;
            seen[key] = true;
            output.push(value);
        });
        return output;
    }

    function normalizeSlashes(value) {
        var text = cleanText(value, 2000).replace(/\\/g, '/');
        if (/^[a-z]:\//i.test(text)) {
            var publicIndex = text.toLowerCase().indexOf('/public_html/');
            if (publicIndex >= 0) text = text.substring(publicIndex + '/public_html'.length);
        }
        if (text.indexOf('public_html/') === 0) text = '/' + text.substring('public_html'.length);
        return text;
    }

    function normalizeManifestUrl(value) {
        var raw = normalizeSlashes(value);
        if (!raw) return '';
        try {
            var base = global.location && global.location.href ? global.location.href : 'http://vellum.invalid/';
            var parsed = new URL(raw, base);
            parsed.hash = '';
            var entries = [];
            parsed.searchParams.forEach(function (paramValue, key) {
                if (!CACHE_QUERY_KEYS[String(key || '').toLowerCase()]) {
                    entries.push([key, paramValue]);
                }
            });
            entries.sort(function (left, right) {
                return left[0] === right[0]
                    ? String(left[1]).localeCompare(String(right[1]))
                    : String(left[0]).localeCompare(String(right[0]));
            });
            parsed.search = '';
            entries.forEach(function (entry) {
                parsed.searchParams.append(entry[0], entry[1]);
            });
            parsed.pathname = String(parsed.pathname || '').replace(/\/{2,}/g, '/').replace(/\/$/, '');
            return parsed.toString().replace(/\/$/, '').toLowerCase();
        } catch (e) {
            return raw
                .replace(/^\.\//, '')
                .replace(/#.*$/, '')
                .replace(/[?&](?:_vellumos_manifest_ts|_vellumos_cache_bust|_t|_|cb|cacheBust|cache_bust|v|version)=[^&]*/gi, '')
                .replace(/[?&]+$/, '')
                .replace(/\/{2,}/g, '/')
                .replace(/\/$/, '')
                .toLowerCase();
        }
    }

    function getManifestPathKey(value) {
        var normalized = normalizeManifestUrl(value);
        if (!normalized) return '';
        try {
            return String(new URL(normalized).pathname || '').replace(/\/{2,}/g, '/').replace(/\/$/, '').toLowerCase();
        } catch (e) {
            return normalized.split('?')[0].replace(/\/$/, '').toLowerCase();
        }
    }

    function getIdKey(value) {
        return cleanText(value, 180).toLowerCase();
    }

    function slugify(value) {
        return cleanText(value, 180)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .substring(0, 80);
    }

    function deriveId(input, options) {
        var source = input && typeof input === 'object' ? input : {};
        var opts = options || {};
        var explicit = cleanText(opts.id || source._preGeneratedId || source.id, 180);
        if (explicit) return explicit;

        var existingByManifest = getByManifestUrl(source.manifestUrl, { clone: false });
        if (existingByManifest && existingByManifest.id) return existingByManifest.id;

        var slug = '';
        var manifestPath = getManifestPathKey(source.manifestUrl);
        var manifestMatch = manifestPath.match(/\/([^/]+)\/manifest\.json$/i);
        if (manifestMatch && manifestMatch[1]) slug = slugify(manifestMatch[1]);
        if (!slug) {
            try {
                var appUrl = new URL(normalizeSlashes(source.url), global.location && global.location.href ? global.location.href : 'http://vellum.invalid/');
                var parts = String(appUrl.pathname || '').split('/').filter(function (part) { return !!part; });
                if (parts.length > 1) slug = slugify(parts[parts.length - 2]);
                else if (parts.length) slug = slugify(parts[0].replace(/\.[^.]+$/, ''));
            } catch (e) {}
        }
        if (!slug) slug = slugify(source.name) || 'app';

        var candidate = slug;
        var suffix = 2;
        while (byId[getIdKey(candidate)]) {
            candidate = slug + '-' + suffix;
            suffix += 1;
        }
        return candidate;
    }

    function normalizeCapabilities(input, existingConfig) {
        var names = [];
        var config = {};
        if (Array.isArray(input)) {
            names = normalizeStringList(input, { lowercase: true, maxLength: 100 });
        } else if (input && typeof input === 'object') {
            Object.keys(input).forEach(function (key) {
                var name = cleanText(key, 100).toLowerCase();
                if (!name || input[key] === false || input[key] === null) return;
                if (names.indexOf(name) === -1) names.push(name);
                config[name] = cloneValue(input[key]);
            });
        }
        if (existingConfig && typeof existingConfig === 'object' && !Array.isArray(existingConfig)) {
            Object.keys(existingConfig).forEach(function (key) {
                var name = cleanText(key, 100).toLowerCase();
                if (!name || names.indexOf(name) === -1 || config[name] !== undefined) return;
                config[name] = cloneValue(existingConfig[key]);
            });
        }
        return { names: names, config: config };
    }

    function normalizeDimension(value, fallback) {
        var number = parseInt(value, 10);
        if (!Number.isFinite(number) || number <= 0) return fallback;
        return Math.max(120, Math.min(8192, number));
    }

    function normalizeApp(input, options) {
        var source = input && typeof input === 'object' ? cloneValue(input) : {};
        var opts = options || {};
        var app = Object.assign({}, source);
        var capabilities = normalizeCapabilities(source.capabilities, source.capabilityConfig);
        var windowPrefs = source.windowPrefs && typeof source.windowPrefs === 'object' ? source.windowPrefs : {};
        var minSize = source.minSize && typeof source.minSize === 'object' ? source.minSize : null;

        app.id = cleanText(source.id || opts.id, 180);
        if (!app.id && opts.generateId) app.id = deriveId(source, opts);
        app.name = cleanText(source.name || app.id || 'Unnamed App', 100);
        app.url = cleanText(source.url, 2000);
        app.manifestUrl = cleanText(source.manifestUrl, 2000) || null;
        app.icon = source.icon === null ? null : (cleanText(source.icon, 2000) || null);
        app.iconName = source.iconName === null ? null : (cleanText(source.iconName, 200) || null);
        app.permissions = normalizeStringList(source.permissions, { lowercase: true, maxLength: 100 });
        app.capabilities = capabilities.names;
        if (Object.keys(capabilities.config).length) app.capabilityConfig = capabilities.config;
        else if (app.capabilityConfig !== undefined) delete app.capabilityConfig;
        app.version = cleanText(source.version, 50) || null;
        app.description = cleanText(source.description, 500) || null;
        app.windowPrefs = {
            width: normalizeDimension(windowPrefs.width, 800),
            height: normalizeDimension(windowPrefs.height, 600)
        };
        app.minSize = minSize ? {
            width: normalizeDimension(minSize.width, 0),
            height: normalizeDimension(minSize.height, 0)
        } : null;
        app.categories = normalizeStringList(source.categories, { lowercase: true, maxLength: 50 });
        app.deploymentProfiles = normalizeStringList(source.deploymentProfiles, { lowercase: true, maxLength: 20 });
        app.fileTypes = normalizeStringList(source.fileTypes, { lowercase: true, maxLength: 50 });
        app.background = !!source.background;
        app.autoStart = !!source.autoStart;
        app.suppressDicePopups = !!source.suppressDicePopups;
        app.desktopShortcut = !!source.desktopShortcut;
        app.downloadedFiles = !!source.downloadedFiles;
        app.titleBarButtons = Array.isArray(source.titleBarButtons) ? source.titleBarButtons.map(function (button) {
            return {
                id: cleanText(button && button.id, 50),
                text: cleanText(button && button.text, 10),
                title: cleanText(button && button.title, 100)
            };
        }).filter(function (button) { return !!button.id; }) : [];
        app.source = cleanText(source.source, 100) || 'url';
        app.installedAt = Number(source.installedAt) || Number(opts.installedAt) || Date.now();
        if (global.VellumContentSecurity && app.url) {
            try {
                app = global.VellumContentSecurity.applyAppTrust(app);
                delete app.contentSecurityError;
            } catch (securityError) {
                app.contentTrust = 'isolated';
                app.isolatedContent = true;
                app.contentSecurityError = String(
                    securityError && (securityError.code || securityError.message) || 'CONTENT_SECURITY_ERROR'
                );
            }
        }
        delete app._preGeneratedId;
        return app;
    }

    function validateApp(input, options) {
        var app = options && options.normalized ? input : normalizeApp(input, options);
        var issues = [];
        if (!app.id) issues.push({ level: 'error', code: 'APP_ID_REQUIRED', message: 'App id is required.' });
        if (!app.name) issues.push({ level: 'warning', code: 'APP_NAME_REQUIRED', message: 'App name is missing.' });
        if (!app.url && !app.manifestUrl) {
            issues.push({ level: 'error', code: 'APP_ENTRYPOINT_REQUIRED', message: 'App URL or manifest URL is required.' });
        }
        if (app.manifestUrl && !normalizeManifestUrl(app.manifestUrl)) {
            issues.push({ level: 'error', code: 'APP_MANIFEST_INVALID', message: 'Manifest URL is invalid.' });
        }
        if (global.VellumContentSecurity && app.manifestUrl) {
            try {
                global.VellumContentSecurity.resolveHttpUrl(
                    app.manifestUrl,
                    global.location && global.location.href
                );
            } catch (manifestSecurityError) {
                issues.push({
                    level: 'error',
                    code: String(manifestSecurityError && manifestSecurityError.code || 'CONTENT_URL_INVALID'),
                    message: 'App manifest URL was rejected by the content security policy.'
                });
            }
        }
        if (app.contentSecurityError) {
            issues.push({
                level: 'error',
                code: app.contentSecurityError,
                message: 'App launch metadata was rejected by the content security policy.'
            });
        }
        return issues;
    }

    function pushDiagnostic(issue, app, index) {
        diagnostics.push(Object.assign({
            appId: app && app.id ? app.id : '',
            manifestUrl: app && app.manifestUrl ? app.manifestUrl : '',
            index: index
        }, issue || {}));
    }

    function rebuildIndexes(input) {
        var nextRecords = Array.isArray(input) ? input.map(function (app) {
            return normalizeApp(app, { generateId: false });
        }) : [];
        var nextById = Object.create(null);
        var nextByManifest = Object.create(null);
        var nextByManifestPath = Object.create(null);
        var nextByName = Object.create(null);
        var nextDiagnostics = [];
        diagnostics = nextDiagnostics;

        nextRecords.forEach(function (app, index) {
            validateApp(app, { normalized: true }).forEach(function (issue) {
                pushDiagnostic(issue, app, index);
            });
            var idKey = getIdKey(app.id);
            if (idKey) {
                if (nextById[idKey]) {
                    pushDiagnostic({ level: 'error', code: 'APP_ID_DUPLICATE', message: 'Duplicate app id: ' + app.id }, app, index);
                } else {
                    nextById[idKey] = app;
                }
            }
            var manifestKey = normalizeManifestUrl(app.manifestUrl);
            var manifestPathKey = getManifestPathKey(app.manifestUrl);
            if (manifestKey) {
                if (nextByManifest[manifestKey]) {
                    pushDiagnostic({ level: 'warning', code: 'APP_MANIFEST_DUPLICATE', message: 'Manifest is registered more than once.' }, app, index);
                }
                // Newest installation wins manifest-based recovery, matching legacy startup behavior.
                nextByManifest[manifestKey] = app;
            }
            if (manifestPathKey) nextByManifestPath[manifestPathKey] = app;
            var nameKey = cleanText(app.name, 100).toLowerCase();
            if (nameKey) {
                if (!nextByName[nameKey]) nextByName[nameKey] = [];
                nextByName[nameKey].push(app);
            }
        });

        var nextSignature = JSON.stringify(nextRecords);
        var changed = nextSignature !== signature;
        records = nextRecords;
        byId = nextById;
        byManifest = nextByManifest;
        byManifestPath = nextByManifestPath;
        byName = nextByName;
        signature = nextSignature;
        if (changed) revision += 1;
        return changed;
    }

    function emitChange(reason) {
        var detail = {
            reason: cleanText(reason, 120) || 'registry-change',
            revision: revision,
            count: records.length,
            diagnostics: diagnostics.length
        };
        listeners.slice().forEach(function (listener) {
            try { listener(detail); } catch (e) {}
        });
        try {
            if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
                global.dispatchEvent(new global.CustomEvent('vellumAppRegistryChanged', { detail: detail }));
            }
        } catch (e2) {}
    }

    function refresh(options) {
        var opts = options || {};
        if (typeof adapters.read !== 'function') return list({ refresh: false });
        var source;
        try { source = adapters.read(); } catch (e) { source = []; }
        var changed = rebuildIndexes(Array.isArray(source) ? source : []);
        if (changed && opts.notify !== false) emitChange(opts.reason || 'refresh');
        return list({ refresh: false });
    }

    function isVisible(app) {
        if (!app) return false;
        if (typeof adapters.isVisible !== 'function') return true;
        try { return adapters.isVisible(cloneValue(app)) !== false; } catch (e) { return true; }
    }

    function filterVisible(input) {
        var source = Array.isArray(input) ? input : records;
        return source.filter(function (app) { return isVisible(app); }).map(cloneValue);
    }

    function list(options) {
        var opts = options || {};
        if (opts.refresh === true) refresh({ notify: opts.notify !== false, reason: opts.reason || 'list-refresh' });
        var source = opts.visibleOnly ? records.filter(isVisible) : records;
        return source.map(cloneValue);
    }

    function getById(id, options) {
        var app = byId[getIdKey(id)] || null;
        if (app && options && options.visibleOnly && !isVisible(app)) return null;
        return app && options && options.clone === false ? app : cloneValue(app);
    }

    function getByManifestUrl(manifestUrl, options) {
        var key = normalizeManifestUrl(manifestUrl);
        var pathKey = getManifestPathKey(manifestUrl);
        var app = (key && byManifest[key]) || (pathKey && byManifestPath[pathKey]) || null;
        if (app && options && options.visibleOnly && !isVisible(app)) return null;
        return app && options && options.clone === false ? app : cloneValue(app);
    }

    function resolve(target, options) {
        var opts = options || {};
        if (opts.refresh === true) refresh({ notify: opts.notify !== false, reason: opts.reason || 'resolve-refresh' });
        var app = null;
        if (target && typeof target === 'object') {
            if (target.manifestUrl) app = getByManifestUrl(target.manifestUrl, { clone: false });
            if (!app && target.id) app = getById(target.id, { clone: false });
            if (!app && target.name) {
                var objectNameMatches = byName[cleanText(target.name, 100).toLowerCase()] || [];
                if (objectNameMatches.length === 1) app = objectNameMatches[0];
            }
        } else {
            var value = cleanText(target, 2000);
            if (value.indexOf('appmanifest:') === 0) {
                app = getByManifestUrl(value.substring(12), { clone: false });
            } else if (value.indexOf('app:') === 0) {
                app = getById(value.substring(4), { clone: false });
            } else {
                app = getById(value, { clone: false });
                if (!app && (/manifest\.json/i.test(value) || value.indexOf('/') !== -1)) {
                    app = getByManifestUrl(value, { clone: false });
                }
                if (!app) {
                    var nameMatches = byName[value.toLowerCase()] || [];
                    if (nameMatches.length === 1) app = nameMatches[0];
                }
            }
        }
        if (app && opts.visibleOnly && !isVisible(app)) return null;
        return app && opts.clone === false ? app : cloneValue(app);
    }

    function persist(reason) {
        if (typeof adapters.write !== 'function') return;
        try {
            var result = adapters.write(records.map(cloneValue), { reason: reason || 'registry-write', revision: revision });
            if (result && typeof result.catch === 'function') result.catch(function () {});
        } catch (e) {}
    }

    function replaceAll(apps, options) {
        var opts = options || {};
        var changed = rebuildIndexes(Array.isArray(apps) ? apps : []);
        if (opts.persist !== false) persist(opts.reason || 'replace-all');
        if (changed || opts.notifyAlways) emitChange(opts.reason || 'replace-all');
        return list();
    }

    function upsert(input, options) {
        var opts = options || {};
        var normalized = normalizeApp(input, { generateId: true, id: opts.id });
        var issues = validateApp(normalized, { normalized: true });
        var fatal = issues.some(function (issue) { return issue.level === 'error'; });
        if (fatal) return { app: null, created: false, issues: issues };

        var existing = getById(normalized.id, { clone: false });
        if (!existing && opts.matchManifest !== false && normalized.manifestUrl) {
            existing = getByManifestUrl(normalized.manifestUrl, { clone: false });
        }
        var next = records.map(cloneValue);
        var created = !existing;
        if (existing) {
            normalized.id = existing.id;
            if (!(input && input.installedAt)) normalized.installedAt = existing.installedAt;
            var replaceIndex = -1;
            for (var i = 0; i < next.length; i += 1) {
                if (getIdKey(next[i] && next[i].id) === getIdKey(existing.id)) {
                    replaceIndex = i;
                    break;
                }
            }
            if (replaceIndex >= 0) next[replaceIndex] = normalized;
            else next.push(normalized);
        } else {
            next.push(normalized);
        }
        replaceAll(next, { persist: opts.persist !== false, reason: opts.reason || (created ? 'app-added' : 'app-updated') });
        return { app: getById(normalized.id), created: created, issues: issues };
    }

    function remove(target, options) {
        var app = resolve(target, { clone: false });
        if (!app) return false;
        var targetKey = getIdKey(app.id);
        var next = records.filter(function (candidate) { return getIdKey(candidate.id) !== targetKey; });
        replaceAll(next, { persist: !(options && options.persist === false), reason: options && options.reason || 'app-removed' });
        return true;
    }

    function toStartupKey(target) {
        var app = resolve(target);
        if (!app) return '';
        return app.manifestUrl ? ('appmanifest:' + app.manifestUrl) : ('app:' + app.id);
    }

    function launch(target, options) {
        var opts = options || {};
        refresh({ notify: false, reason: 'launch-refresh' });
        var app = resolve(target, { clone: true });
        lastLaunchRequest = {
            at: Date.now(),
            source: cleanText(opts.source, 120) || 'registry',
            target: typeof target === 'string' ? target : cloneValue(target),
            appId: app && app.id || '',
            manifestUrl: app && app.manifestUrl || '',
            resolved: !!app
        };
        if (!app || typeof adapters.launch !== 'function') return Promise.resolve(false);
        try {
            return Promise.resolve(adapters.launch(app, cloneValue(opts))).then(function (result) {
                return result;
            }, function () {
                return false;
            });
        } catch (e) {
            return Promise.resolve(false);
        }
    }

    function configure(nextAdapters) {
        var next = nextAdapters || {};
        ['read', 'write', 'isVisible', 'launch'].forEach(function (key) {
            if (typeof next[key] === 'function') adapters[key] = next[key];
        });
        if (next.refresh !== false) refresh({ notify: false, reason: 'configure' });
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
        return {
            version: VERSION,
            revision: revision,
            count: records.length,
            apps: list(),
            diagnostics: cloneValue(diagnostics),
            lastLaunchRequest: cloneValue(lastLaunchRequest)
        };
    }

    var api = Object.freeze({
        version: VERSION,
        configure: configure,
        refresh: refresh,
        replaceAll: replaceAll,
        upsert: upsert,
        remove: remove,
        list: list,
        filterVisible: filterVisible,
        isVisible: isVisible,
        getById: getById,
        getByManifestUrl: getByManifestUrl,
        resolve: resolve,
        normalize: normalizeApp,
        validate: validateApp,
        deriveId: deriveId,
        normalizeManifestUrl: normalizeManifestUrl,
        getManifestPathKey: getManifestPathKey,
        toStartupKey: toStartupKey,
        launch: launch,
        subscribe: subscribe,
        getSnapshot: getSnapshot
    });

    global.VellumAppRegistry = api;
})(window);
