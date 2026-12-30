(function (global) {
    'use strict';

    if (global.VellumRecoveryCenter) return;

    var VERSION = '1.2.0';
    var MAX_RESOURCE_DETAILS = 12;
    var listeners = [];
    var adapters = {
        listApps: null,
        listInstances: null,
        fetchManifest: null,
        inspectFiles: null,
        inspectCache: null,
        getSocketStatus: null,
        getPermissions: null,
        getHealth: null,
        getRegistryDiagnostics: null,
        getCacheBuildStatus: null,
        getStartupStatus: null,
        stopApp: null,
        evictAppCache: null,
        resetDeniedPermissions: null,
        refreshApp: null,
        launchApp: null,
        log: null,
        now: function () { return Date.now(); }
    };
    var state = {
        scanning: false,
        repairingAppId: '',
        lastScanAt: 0,
        apps: [],
        global: {
            socket: null,
            cacheBuild: null,
            registryDiagnostics: [],
            startup: null
        },
        lastRepair: null
    };
    var scanPromise = null;

    function cloneValue(value) {
        if (value === undefined) return undefined;
        try { return JSON.parse(JSON.stringify(value)); } catch (_) {
            if (Array.isArray(value)) return value.slice();
            if (value && typeof value === 'object') return Object.assign({}, value);
            return value;
        }
    }

    function cleanText(value, maxLength) {
        var text = String(value === null || value === undefined ? '' : value).trim();
        if (maxLength && text.length > maxLength) text = text.substring(0, maxLength);
        return text;
    }

    function appKey(value) {
        return cleanText(value, 180).toLowerCase();
    }

    function adapterFailureFallback(name, fallback, error) {
        var recovered = cloneValue(fallback);
        var errorText = cleanText(error && error.message || error || (name + ' failed.'), 500);
        if (!recovered || typeof recovered !== 'object' || Array.isArray(recovered)) return recovered;

        recovered.adapterError = errorText;
        if (Object.prototype.hasOwnProperty.call(recovered, 'status') && recovered.status !== 'error') {
            recovered.status = 'warning';
        }
        if (Object.prototype.hasOwnProperty.call(recovered, 'message')) {
            recovered.message = cleanText((recovered.message || (name + ' is unavailable.')) + ' ' + errorText, 1000);
        }
        if (Object.prototype.hasOwnProperty.call(recovered, 'error')) {
            recovered.error = errorText;
        }
        return recovered;
    }

    function safeCall(name, args, fallback) {
        var fn = adapters[name];
        if (typeof fn !== 'function') return Promise.resolve(fallback);
        try {
            return Promise.resolve(fn.apply(null, args || [])).catch(function (error) {
                return adapterFailureFallback(name, fallback, error);
            });
        } catch (error) {
            return Promise.resolve(adapterFailureFallback(name, fallback, error));
        }
    }

    function emit(reason) {
        var detail = { reason: reason || 'changed', snapshot: getSnapshot() };
        listeners.slice().forEach(function (listener) {
            try { listener(detail); } catch (_) {}
        });
        try {
            if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
                global.dispatchEvent(new global.CustomEvent('vellumRecoveryCenterChanged', { detail: detail }));
            }
        } catch (_) {}
    }

    function resolveUrl(value, baseUrl) {
        var raw = cleanText(value, 3000);
        if (!raw) return '';
        try {
            var fallback = global.location && global.location.href ? global.location.href : 'http://vellum.invalid/';
            return String(new URL(raw, baseUrl || fallback).href || raw);
        } catch (_) {
            return raw;
        }
    }

    function normalizeComparableUrl(value) {
        var resolved = resolveUrl(value);
        if (!resolved) return '';
        try {
            var parsed = new URL(resolved);
            parsed.hash = '';
            return parsed.href;
        } catch (_) {
            return resolved.split('#')[0];
        }
    }

    function directoryUrl(value) {
        var resolved = resolveUrl(value);
        if (!resolved) return '';
        try {
            var parsed = new URL(resolved);
            parsed.hash = '';
            parsed.search = '';
            parsed.pathname = String(parsed.pathname || '').replace(/[^/]*$/, '');
            return parsed.href;
        } catch (_) {
            return '';
        }
    }

    function isAppSpecificPrefix(value, app) {
        if (!value) return false;
        try {
            var parsed = new URL(value);
            var path = String(parsed.pathname || '').replace(/\/{2,}/g, '/');
            if (/\/_vfsu?\/[^/]+\//i.test(path)) return true;
            if (/\/apps\/[^/]+\//i.test(path)) return true;
            if (/\/test-apps\/[^/]+\//i.test(path)) return true;
            var id = appKey(app && app.id).replace(/[^a-z0-9]+/g, '-');
            if (id && path.toLowerCase().indexOf('/' + id + '/') !== -1) return true;
        } catch (_) {}
        return false;
    }

    function collectResourceUrls(app, manifest) {
        var manifestUrl = resolveUrl(app && app.manifestUrl);
        var urls = [];
        var seen = Object.create(null);
        function add(value, base) {
            var resolved = normalizeComparableUrl(resolveUrl(value, base || manifestUrl));
            if (!resolved || seen[resolved]) return;
            seen[resolved] = true;
            urls.push(resolved);
        }

        add(manifestUrl);
        add(app && app.url, manifestUrl);
        add(app && app.icon, manifestUrl);
        if (manifest && manifest.url) add(manifest.url, manifestUrl);
        if (manifest && manifest.icon) add(manifest.icon, manifestUrl);

        var packageInfo = manifest && manifest.package && typeof manifest.package === 'object'
            ? manifest.package
            : null;
        if (packageInfo && packageInfo.baseUrl && Array.isArray(packageInfo.files)) {
            var packageBase = resolveUrl(packageInfo.baseUrl, manifestUrl);
            if (packageBase && !/\/$/.test(packageBase)) packageBase += '/';
            packageInfo.files.forEach(function (fileName) {
                var relative = cleanText(fileName, 1200).replace(/\\/g, '/').replace(/^\/+/, '');
                if (!relative || relative.indexOf('..') !== -1) return;
                add(relative, packageBase);
            });
        }
        if (manifest && Array.isArray(manifest.files)) {
            manifest.files.forEach(function (fileName) { add(fileName, manifestUrl); });
        }
        return urls;
    }

    function buildResourceScope(app, manifest, resourceUrls) {
        var candidates = [];
        var candidateSeen = Object.create(null);
        (resourceUrls || collectResourceUrls(app, manifest)).forEach(function (url) {
            var normalized = normalizeComparableUrl(url);
            if (!normalized || candidateSeen[normalized]) return;
            candidateSeen[normalized] = true;
            candidates.push(normalized);
        });
        var prefixes = [];
        var prefixSeen = Object.create(null);
        function addPrefix(value) {
            var prefix = directoryUrl(value);
            if (!prefix || !isAppSpecificPrefix(prefix, app) || prefixSeen[prefix]) return;
            prefixSeen[prefix] = true;
            prefixes.push(prefix);
        }
        addPrefix(app && app.url);
        if (manifest && manifest.url) addPrefix(resolveUrl(manifest.url, app && app.manifestUrl));
        if (manifest && manifest.package && manifest.package.baseUrl) {
            var packageBase = resolveUrl(manifest.package.baseUrl, app && app.manifestUrl);
            if (packageBase && !/\/$/.test(packageBase)) packageBase += '/';
            if (isAppSpecificPrefix(packageBase, app) && !prefixSeen[packageBase]) {
                prefixSeen[packageBase] = true;
                prefixes.push(packageBase);
            }
        }
        var launchUrl = resolveUrl(app && app.url);
        try {
            var launchPath = new URL(launchUrl).pathname;
            var vfsMatch = launchPath.match(/^(.*\/_vfsu?\/[^/]+\/)/i);
            if (vfsMatch) {
                var vfsPrefix = new URL(vfsMatch[1], launchUrl).href;
                if (!prefixSeen[vfsPrefix]) prefixes.push(vfsPrefix);
            }
        } catch (_) {}
        var primaryUrls = [
            normalizeComparableUrl(app && app.manifestUrl),
            normalizeComparableUrl(app && app.url),
            normalizeComparableUrl(manifest && manifest.url ? resolveUrl(manifest.url, app && app.manifestUrl) : '')
        ].filter(function (value) { return !!value; });
        var exact = candidates.filter(function (candidate) {
            if (primaryUrls.indexOf(candidate) !== -1) return true;
            return prefixes.some(function (prefix) { return candidate.indexOf(prefix) === 0; });
        });
        return { exact: exact, prefixes: prefixes };
    }

    function matchesAppResource(requestUrl, scope) {
        var candidate = normalizeComparableUrl(requestUrl);
        if (!candidate || !scope) return false;
        if ((scope.exact || []).indexOf(candidate) !== -1) return true;
        var noSearch = candidate;
        try {
            var parsed = new URL(candidate);
            parsed.search = '';
            noSearch = parsed.href;
        } catch (_) {}
        for (var i = 0; i < (scope.exact || []).length; i += 1) {
            try {
                var exactUrl = new URL(scope.exact[i]);
                exactUrl.search = '';
                if (exactUrl.href === noSearch) return true;
            } catch (_) {}
        }
        for (var p = 0; p < (scope.prefixes || []).length; p += 1) {
            if (candidate.indexOf(scope.prefixes[p]) === 0) return true;
        }
        return false;
    }

    function check(id, label, status, message, details, repairable) {
        return {
            id: id,
            label: label,
            status: status,
            message: cleanText(message, 1000),
            details: cloneValue(details || null),
            repairable: repairable !== false
        };
    }

    function normalizeAdapterCheck(id, label, value, fallbackMessage) {
        var source = value && typeof value === 'object' ? value : {};
        var status = cleanText(source.status, 30).toLowerCase();
        if (['ok', 'warning', 'error', 'info', 'not-applicable'].indexOf(status) === -1) status = 'info';
        return check(
            id,
            label,
            status,
            source.message || fallbackMessage || '',
            source.details || source,
            source.repairable !== false
        );
    }

    function summarizeDiagnosis(app, checks, manifest, resourceUrls, scope, extra) {
        var errorCount = checks.filter(function (entry) { return entry.status === 'error'; }).length;
        var warningCount = checks.filter(function (entry) { return entry.status === 'warning'; }).length;
        return Object.assign({
            appId: cleanText(app && app.id, 180),
            name: cleanText(app && (app.name || app.id), 120) || 'Unnamed app',
            version: cleanText(app && app.version, 50),
            icon: cleanText(app && (app.icon || app.iconName), 2000),
            status: errorCount ? 'error' : (warningCount ? 'warning' : 'healthy'),
            errorCount: errorCount,
            warningCount: warningCount,
            problemCount: errorCount + warningCount,
            checks: checks,
            manifest: cloneValue(manifest || null),
            resourceUrls: (resourceUrls || []).slice(),
            resourceScope: cloneValue(scope || { exact: [], prefixes: [] }),
            scannedAt: adapters.now()
        }, extra || {});
    }

    function appNeedsSocket(app, manifest) {
        var permissions = [];
        if (Array.isArray(app && app.permissions)) permissions = permissions.concat(app.permissions);
        if (Array.isArray(manifest && manifest.permissions)) permissions = permissions.concat(manifest.permissions);
        var needsNetwork = permissions.some(function (permission) {
            return ['network', 'room-sync', 'room-state'].indexOf(cleanText(permission, 100).toLowerCase()) !== -1;
        });
        var readiness = manifest && manifest.startupReadiness || app && app.startupReadiness;
        var online = readiness && Array.isArray(readiness.online) ? readiness.online : [];
        return {
            relevant: needsNetwork || online.length > 0,
            required: online.some(function (backend) { return ['server', 'tsim', 'websocket'].indexOf(cleanText(backend, 50).toLowerCase()) !== -1; })
        };
    }

    async function diagnoseApp(appInput, shared) {
        var app = appInput && typeof appInput === 'object' ? cloneValue(appInput) : null;
        if (!app || !app.id) return null;
        var context = shared || {};
        var checks = [];
        var manifest = null;
        var manifestResult = null;

        if (app.manifestUrl) {
            manifestResult = await safeCall('fetchManifest', [app], { ok: false, error: 'Manifest fetch is unavailable.' });
            if (manifestResult && manifestResult.ok && manifestResult.manifest) {
                manifest = manifestResult.manifest;
                var installedVersion = cleanText(app.version, 50);
                var manifestVersion = cleanText(manifest.version, 50);
                if (installedVersion && manifestVersion && installedVersion !== manifestVersion) {
                    checks.push(check('manifest', 'Manifest', 'warning', 'Installed metadata is v' + installedVersion + '; the manifest is v' + manifestVersion + '.', {
                        installedVersion: installedVersion,
                        manifestVersion: manifestVersion
                    }));
                } else {
                    checks.push(check('manifest', 'Manifest', 'ok', 'Manifest loaded' + (manifestVersion ? ' (v' + manifestVersion + ')' : '') + '.', {
                        url: manifestResult.url || app.manifestUrl,
                        version: manifestVersion
                    }));
                }
            } else {
                checks.push(check('manifest', 'Manifest', 'error', (manifestResult && manifestResult.error) || 'Manifest could not be loaded.', {
                    url: app.manifestUrl,
                    status: manifestResult && manifestResult.status || 0
                }, false));
            }
        } else {
            checks.push(check('manifest', 'Manifest', 'warning', 'No manifest URL is stored. Automatic repair is limited.', null, false));
        }

        var resourceUrls = collectResourceUrls(app, manifest);
        var scope = buildResourceScope(app, manifest, resourceUrls);
        var fileResult = await safeCall('inspectFiles', [app, manifest, resourceUrls], {
            status: app.url ? 'info' : 'error',
            message: app.url ? 'File inspection is unavailable.' : 'The installed app has no entry point.'
        });
        checks.push(normalizeAdapterCheck('files', 'App files', fileResult, 'File inspection completed.'));

        var cacheResult = await safeCall('inspectCache', [app, manifest, scope, resourceUrls, context.cacheBuild], {
            status: 'info', message: 'CacheStorage is unavailable.', repairable: false
        });
        checks.push(normalizeAdapterCheck('cache', 'Cache version', cacheResult, 'No app cache problem detected.'));

        var socketNeed = appNeedsSocket(app, manifest);
        var socket = context.socket || await safeCall('getSocketStatus', [], null);
        if (!socketNeed.relevant) {
            checks.push(check('websocket', 'WebSocket', 'not-applicable', 'This app does not declare a shared network dependency.', null, false));
        } else if (socket && socket.connected && (socket.fullySubscribed !== false || !socketNeed.required)) {
            checks.push(check('websocket', 'WebSocket', 'ok', socket.fullySubscribed === false ? 'Connected; subscription is still completing.' : 'Connected and subscribed.', socket, false));
        } else if (socket && socket.connecting) {
            checks.push(check('websocket', 'WebSocket', 'warning', 'The shared TSim connection is reconnecting.', socket, false));
        } else {
            checks.push(check('websocket', 'WebSocket', socketNeed.required ? 'error' : 'warning', 'The shared TSim connection is offline.', socket, false));
        }

        var permissionResult = await safeCall('getPermissions', [app], { permissions: [] });
        var permissions = Array.isArray(permissionResult) ? permissionResult : (permissionResult && permissionResult.permissions || []);
        var denied = permissions.filter(function (permission) {
            return permission && (permission.decision === 'deny' || permission.deniedByPolicy || permission.granted === false && permission.persistent);
        });
        var policyDenied = denied.filter(function (permission) { return !!permission.deniedByPolicy; });
        if (policyDenied.length) {
            checks.push(check('permissions', 'Permissions', 'error', policyDenied.length + ' permission' + (policyDenied.length === 1 ? ' is' : 's are') + ' blocked by room policy.', {
                denied: denied.slice(0, MAX_RESOURCE_DETAILS)
            }, false));
        } else if (denied.length) {
            checks.push(check('permissions', 'Permissions', 'warning', denied.length + ' permission' + (denied.length === 1 ? ' was' : 's were') + ' denied.', {
                denied: denied.slice(0, MAX_RESOURCE_DETAILS)
            }));
        } else {
            checks.push(check('permissions', 'Permissions', 'ok', permissions.length ? 'No declared permission is denied.' : 'No app permissions are declared.', {
                permissions: permissions.slice(0, MAX_RESOURCE_DETAILS)
            }));
        }

        var instances = (context.instances || []).filter(function (instance) {
            return instance && appKey(instance.appId) === appKey(app.id);
        });
        var startupProblems = instances.filter(function (instance) {
            var phase = cleanText(instance.startupPhase, 50).toLowerCase();
            return ['waiting', 'degraded', 'failed', 'error'].indexOf(phase) !== -1 || instance.startupStatus && instance.startupStatus.ready === false;
        });
        if (!instances.length) {
            checks.push(check('startup', 'Startup', 'info', 'The app is not running.', null));
        } else if (startupProblems.length) {
            var hardFailure = startupProblems.some(function (instance) {
                return ['failed', 'error'].indexOf(cleanText(instance.startupPhase, 50).toLowerCase()) !== -1;
            });
            checks.push(check('startup', 'Startup', hardFailure ? 'error' : 'warning', 'Startup is incomplete for ' + startupProblems.length + ' instance' + (startupProblems.length === 1 ? '' : 's') + '.', {
                instances: startupProblems.slice(0, MAX_RESOURCE_DETAILS)
            }));
        } else {
            checks.push(check('startup', 'Startup', 'ok', instances.length + ' running instance' + (instances.length === 1 ? '' : 's') + ' reported ready.', {
                instances: instances.slice(0, MAX_RESOURCE_DETAILS)
            }));
        }

        var healthResult = await safeCall('getHealth', [app, instances], { status: 'healthy', message: 'No app health issue detected.' });
        checks.push(normalizeAdapterCheck('health', 'App health', healthResult, 'No app health issue detected.'));

        var registryDiagnostics = (context.registryDiagnostics || []).filter(function (entry) {
            return entry && appKey(entry.appId) === appKey(app.id);
        });
        var registryErrors = registryDiagnostics.filter(function (entry) { return entry.level === 'error'; });
        if (registryErrors.length) {
            checks.push(check('registry', 'Installation record', 'error', registryErrors[0].message || 'The installed app record is invalid.', {
                diagnostics: registryDiagnostics.slice(0, MAX_RESOURCE_DETAILS)
            }));
        } else if (registryDiagnostics.length) {
            checks.push(check('registry', 'Installation record', 'warning', registryDiagnostics[0].message || 'The installed app record has a warning.', {
                diagnostics: registryDiagnostics.slice(0, MAX_RESOURCE_DETAILS)
            }));
        } else {
            checks.push(check('registry', 'Installation record', 'ok', 'The installed app record is valid.'));
        }

        return summarizeDiagnosis(app, checks, manifest, resourceUrls, scope, {
            manifestResult: cloneValue(manifestResult),
            runningCount: instances.length
        });
    }

    async function mapWithConcurrency(items, limit, worker) {
        var output = new Array(items.length);
        var cursor = 0;
        async function run() {
            while (cursor < items.length) {
                var index = cursor;
                cursor += 1;
                output[index] = await worker(items[index], index);
            }
        }
        var runners = [];
        for (var i = 0; i < Math.min(limit, items.length); i += 1) runners.push(run());
        await Promise.all(runners);
        return output;
    }

    async function scan(options) {
        var opts = options || {};
        if (scanPromise) return scanPromise;
        state.scanning = true;
        emit('scan-started');
        scanPromise = (async function () {
            var apps = await safeCall('listApps', [], []);
            if (!Array.isArray(apps)) apps = [];
            var instances = await safeCall('listInstances', [], []);
            if (!Array.isArray(instances)) instances = [];
            var sharedValues = await Promise.all([
                safeCall('getSocketStatus', [], null),
                safeCall('getCacheBuildStatus', [], null),
                safeCall('getRegistryDiagnostics', [], []),
                safeCall('getStartupStatus', [], null)
            ]);
            var shared = {
                instances: instances,
                socket: sharedValues[0],
                cacheBuild: sharedValues[1],
                registryDiagnostics: Array.isArray(sharedValues[2]) ? sharedValues[2] : [],
                startup: sharedValues[3] || null
            };
            var diagnoses = await mapWithConcurrency(apps, 3, function (app) {
                return diagnoseApp(app, shared);
            });
            diagnoses = diagnoses.filter(function (entry) { return !!entry; });
            diagnoses.sort(function (left, right) {
                if (right.problemCount !== left.problemCount) return right.problemCount - left.problemCount;
                return left.name.localeCompare(right.name);
            });
            state.apps = diagnoses;
            state.global = {
                socket: cloneValue(shared.socket),
                cacheBuild: cloneValue(shared.cacheBuild),
                registryDiagnostics: cloneValue(shared.registryDiagnostics),
                startup: cloneValue(shared.startup)
            };
            state.lastScanAt = adapters.now();
            return getSnapshot();
        })().finally(function () {
            state.scanning = false;
            scanPromise = null;
            emit('scan-completed');
        });
        return scanPromise;
    }

    async function diagnose(appId) {
        var apps = await safeCall('listApps', [], []);
        var app = (apps || []).find(function (candidate) { return appKey(candidate && candidate.id) === appKey(appId); });
        if (!app) return null;
        var values = await Promise.all([
            safeCall('listInstances', [], []),
            safeCall('getSocketStatus', [], null),
            safeCall('getCacheBuildStatus', [], null),
            safeCall('getRegistryDiagnostics', [], [])
        ]);
        var result = await diagnoseApp(app, {
            instances: values[0] || [],
            socket: values[1],
            cacheBuild: values[2],
            registryDiagnostics: values[3] || []
        });
        var replaced = false;
        state.apps = state.apps.map(function (entry) {
            if (appKey(entry.appId) !== appKey(appId)) return entry;
            replaced = true;
            return result;
        });
        if (!replaced) state.apps.push(result);
        emit('app-diagnosed');
        return cloneValue(result);
    }

    function addRepairStep(steps, id, label, ok, details) {
        steps.push({ id: id, label: label, ok: ok !== false, details: cloneValue(details || null) });
    }

    async function repair(appId, options) {
        var opts = options || {};
        var id = cleanText(appId, 180);
        if (!id) throw new Error('App id is required.');
        if (state.repairingAppId) throw new Error('Another app repair is already running.');
        var apps = await safeCall('listApps', [], []);
        var app = (apps || []).find(function (candidate) { return appKey(candidate && candidate.id) === appKey(id); });
        if (!app) throw new Error('The installed app was not found.');

        state.repairingAppId = id;
        state.lastRepair = { appId: id, startedAt: adapters.now(), finishedAt: 0, ok: false, steps: [], error: '' };
        emit('repair-started');
        var steps = state.lastRepair.steps;
        var stopResult = null;
        var launchCompleted = false;
        try {
            var before = await diagnose(id);
            if (app.manifestUrl && (!before || !before.manifest)) {
                throw new Error('The manifest is unavailable. The running app was left untouched.');
            }
            stopResult = await safeCall('stopApp', [app], { launches: [] });
            addRepairStep(steps, 'stop', 'Stopped this app', true, stopResult);

            var evicted = await safeCall('evictAppCache', [app, before && before.manifest, before && before.resourceScope], { deleted: 0 });
            addRepairStep(steps, 'cache', 'Removed this app from cache', true, evicted);

            var reset = await safeCall('resetDeniedPermissions', [app], { reset: 0 });
            addRepairStep(steps, 'permissions', 'Reset denied app permissions', true, reset);

            var refreshed = await safeCall('refreshApp', [app, before && before.manifest], null);
            if (!refreshed) throw new Error('The app package or installation record could not be repaired.');
            addRepairStep(steps, 'install', 'Verified app files and installation record', true, { appId: refreshed.id || id });

            var launchPlan = stopResult && Array.isArray(stopResult.launches) ? stopResult.launches : [];
            var launchResult = await safeCall('launchApp', [refreshed, launchPlan, opts], false);
            if (launchResult === false) throw new Error('The app was repaired, but it did not relaunch.');
            launchCompleted = true;
            addRepairStep(steps, 'launch', 'Relaunched this app', true, launchResult);

            state.lastRepair.ok = true;
            state.lastRepair.finishedAt = adapters.now();
            try {
                if (typeof adapters.log === 'function') adapters.log('app-repair', 'Repaired ' + (app.name || app.id), { appId: id, steps: cloneValue(steps) });
            } catch (_) {}
            await scan({ force: true });
            return cloneValue(state.lastRepair);
        } catch (error) {
            state.lastRepair.error = cleanText(error && error.message || error || 'App repair failed.', 1000);
            state.lastRepair.finishedAt = adapters.now();
            if (stopResult && !launchCompleted) {
                try {
                    var restored = await safeCall('launchApp', [app, stopResult.launches || [], { recoveryFallback: true }], false);
                    addRepairStep(steps, 'restore', 'Restored the previous app launch', restored !== false, restored);
                } catch (_) {
                    addRepairStep(steps, 'restore', 'Restored the previous app launch', false, null);
                }
            }
            try {
                if (typeof adapters.log === 'function') adapters.log('app-repair-failed', 'Repair failed for ' + (app.name || app.id), { appId: id, error: state.lastRepair.error });
            } catch (_) {}
            throw error;
        } finally {
            state.repairingAppId = '';
            emit('repair-completed');
        }
    }

    function configure(nextAdapters) {
        var next = nextAdapters || {};
        Object.keys(adapters).forEach(function (key) {
            if (typeof next[key] === 'function') adapters[key] = next[key];
        });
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
        if (typeof adapters.getStartupStatus === 'function') {
            try {
                var startup = adapters.getStartupStatus();
                if (startup && typeof startup.then !== 'function') state.global.startup = cloneValue(startup);
            } catch (_) {}
        }
        return {
            version: VERSION,
            scanning: state.scanning,
            repairingAppId: state.repairingAppId,
            lastScanAt: state.lastScanAt,
            apps: cloneValue(state.apps),
            global: cloneValue(state.global),
            lastRepair: cloneValue(state.lastRepair),
            totals: {
                apps: state.apps.length,
                errors: state.apps.filter(function (app) { return app.status === 'error'; }).length,
                warnings: state.apps.filter(function (app) { return app.status === 'warning'; }).length,
                healthy: state.apps.filter(function (app) { return app.status === 'healthy'; }).length
            }
        };
    }

    var api = Object.freeze({
        version: VERSION,
        configure: configure,
        scan: scan,
        diagnose: diagnose,
        repair: repair,
        getSnapshot: getSnapshot,
        subscribe: subscribe,
        collectResourceUrls: collectResourceUrls,
        buildResourceScope: buildResourceScope,
        matchesAppResource: matchesAppResource,
        __test: Object.freeze({
            collectResourceUrls: collectResourceUrls,
            buildResourceScope: buildResourceScope,
            matchesAppResource: matchesAppResource,
            diagnoseApp: diagnoseApp
        })
    });

    global.VellumRecoveryCenter = api;
})(window);
