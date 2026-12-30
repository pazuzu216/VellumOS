(function (global) {
    'use strict';

    if (global.VellumSafeStartup) return;

    var VERSION = '1.1.3';
    var DEFAULT_TIMEOUT_MS = 12000;
    var WATCHDOG_MS = 20000;
    var CORE_FAILURE_GRACE_MS = 18000;
    var FILES_FAILURE_GRACE_MS = 18000;
    var CACHE_READY_TIMEOUT_MS = 8000;
    var EXTERNAL_READY_TIMEOUT_MS = 7000;
    var EXTERNAL_FAILURE_GRACE_MS = 8000;
    var STATUS_RANK = {
        checking: 0,
        ready: 1,
        degraded: 2,
        unavailable: 3
    };
    var DEFINITIONS = [
        {
            id: 'core',
            title: 'VellumOS desktop',
            impact: 'Windows and desktop controls may be incomplete.',
            action: 'Reload VellumOS or open Recovery Center.'
        },
        {
            id: 'files',
            title: 'Files and local storage',
            impact: 'Local files, downloaded apps, or persistent settings may be unavailable.',
            action: 'Check browser storage and free disk space, then retry.'
        },
        {
            id: 'cache',
            title: 'Cache and offline apps',
            impact: 'Offline startup and browser-local app files may be unavailable.',
            action: 'Retry the service worker or reload a verified build.'
        },
        {
            id: 'audio',
            title: 'Audio',
            impact: 'System sounds and audio alerts are unavailable.',
            action: 'Allow audio in the browser, then retry.'
        },
        {
            id: 'external',
            title: 'TSim services',
            impact: 'Shared state, files, and online app functions may be delayed.',
            action: 'Check the connection and retry. Offline functions remain available.'
        }
    ];
    var records = Object.create(null);
    var listeners = [];
    var startPromise = null;
    var probePromises = Object.create(null);
    var renderTimer = 0;
    var watchdogTimer = 0;
    var coreReadinessTimer = 0;
    var filesReadinessTimer = 0;
    var externalFailureTimer = 0;
    var dismissedRevision = -1;
    var state = {
        phase: 'starting',
        mode: 'starting',
        startedAt: Date.now(),
        completedAt: 0,
        revision: 0
    };
    var adapters = {
        now: function () { return Date.now(); },
        setTimer: function (callback, delay) { return global.setTimeout(callback, delay); },
        clearTimer: function (timer) { return global.clearTimeout(timer); },
        render: null,
        releaseDesktop: null,
        log: null,
        probeCore: null,
        probeFiles: null,
        probeCache: null,
        probeAudio: null,
        probeExternal: null
    };

    DEFINITIONS.forEach(function (definition) {
        records[definition.id] = {
            id: definition.id,
            title: definition.title,
            status: 'checking',
            probeStatus: 'checking',
            message: 'Checking...',
            probeMessage: 'Checking...',
            impact: definition.impact,
            action: definition.action,
            details: null,
            failures: [],
            updatedAt: state.startedAt
        };
    });

    function cloneValue(value) {
        if (value === undefined) return undefined;
        try { return JSON.parse(JSON.stringify(value)); } catch (_) {
            if (Array.isArray(value)) return value.slice();
            if (value && typeof value === 'object') return Object.assign({}, value);
            return value;
        }
    }

    function cleanText(value, maxLength) {
        var text = String(value === null || value === undefined ? '' : value)
            .replace(/[\u0000-\u001f\u007f]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        return text.substring(0, maxLength || 600);
    }

    function normalizeStatus(value, fallback) {
        var status = cleanText(value, 30).toLowerCase();
        return Object.prototype.hasOwnProperty.call(STATUS_RANK, status)
            ? status
            : (fallback || 'degraded');
    }

    function statusRank(value) {
        return STATUS_RANK[normalizeStatus(value, 'checking')] || 0;
    }

    function sanitizeResourceUrl(value) {
        var raw = cleanText(value, 2000).replace(/[?#].*$/, '').replace(/\\/g, '/');
        if (!raw) return '';
        var parts = raw.split('/').filter(Boolean);
        return parts.slice(-3).join('/').substring(0, 240);
    }

    function getRecord(id) {
        return records[cleanText(id, 50).toLowerCase()] || null;
    }

    function recomputeRecord(record) {
        var selected = {
            status: record.probeStatus,
            message: record.probeMessage,
            impact: record.probeImpact || record.impact,
            action: record.probeAction || record.action,
            details: record.probeDetails || null
        };
        record.failures.forEach(function (failure) {
            if (statusRank(failure.status) >= statusRank(selected.status)) selected = failure;
        });
        record.status = normalizeStatus(selected.status, 'degraded');
        record.message = cleanText(selected.message || record.probeMessage || record.title, 700);
        record.impact = cleanText(selected.impact || record.impact, 700);
        record.action = cleanText(selected.action || record.action, 700);
        record.details = cloneValue(selected.details || null);
        record.updatedAt = Number(adapters.now()) || Date.now();
    }

    function recomputeMode() {
        var issues = DEFINITIONS.map(function (definition) { return records[definition.id]; })
            .filter(function (record) {
                return record.status === 'degraded' || record.status === 'unavailable';
            });
        state.mode = state.phase === 'starting' ? 'starting' : (issues.length ? 'reduced' : 'normal');
    }

    function issueSummary(issues) {
        if (!issues.length) return 'All startup subsystems are available.';
        return issues.map(function (issue) {
            return issue.title + ': ' + issue.message;
        }).join(' ');
    }

    function getSnapshot() {
        var subsystems = DEFINITIONS.map(function (definition) {
            var record = records[definition.id];
            return {
                id: record.id,
                title: record.title,
                status: record.status,
                message: record.message,
                impact: record.impact,
                action: record.action,
                details: cloneValue(record.details),
                failures: cloneValue(record.failures),
                updatedAt: record.updatedAt
            };
        });
        var issues = subsystems.filter(function (record) {
            return record.status === 'degraded' || record.status === 'unavailable';
        });
        return {
            version: VERSION,
            phase: state.phase,
            mode: state.mode,
            usable: records.core.status !== 'unavailable',
            startedAt: state.startedAt,
            completedAt: state.completedAt,
            revision: state.revision,
            summary: state.mode === 'reduced'
                ? ('VellumOS is running in reduced mode. ' + issueSummary(issues))
                : (state.mode === 'normal' ? 'VellumOS started normally.' : 'VellumOS startup checks are running.'),
            subsystems: subsystems,
            issues: issues,
            totals: {
                ready: subsystems.filter(function (record) { return record.status === 'ready'; }).length,
                checking: subsystems.filter(function (record) { return record.status === 'checking'; }).length,
                degraded: subsystems.filter(function (record) { return record.status === 'degraded'; }).length,
                unavailable: subsystems.filter(function (record) { return record.status === 'unavailable'; }).length
            }
        };
    }

    function reportHealth(record) {
        try {
            if (global.VellumHealth && typeof global.VellumHealth.reportStartupSubsystem === 'function') {
                global.VellumHealth.reportStartupSubsystem({
                    subsystem: record.id,
                    title: record.title,
                    status: record.status,
                    message: record.message,
                    impact: record.impact
                });
            }
        } catch (_) {}
    }

    function logChange(record) {
        if (record.status === 'ready' || record.status === 'checking') return;
        try {
            if (typeof adapters.log === 'function') {
                adapters.log('safe-startup-' + record.status, record.title + ': ' + record.message, {
                    subsystem: record.id,
                    status: record.status
                });
            } else if (global.activityLog && typeof global.activityLog.log === 'function') {
                global.activityLog.log('safe-startup-' + record.status, record.title + ': ' + record.message, {
                    subsystem: record.id,
                    status: record.status
                });
            }
        } catch (_) {}
    }

    function scheduleRender() {
        if (renderTimer) return;
        try {
            renderTimer = adapters.setTimer(function () {
                renderTimer = 0;
                if (typeof adapters.render === 'function') adapters.render(getSnapshot());
                else renderDefaultNotice();
            }, 0);
        } catch (_) {
            renderTimer = 0;
        }
    }

    function emit(reason, record) {
        state.revision += 1;
        recomputeMode();
        var detail = {
            reason: reason || 'changed',
            subsystem: record ? record.id : '',
            snapshot: getSnapshot()
        };
        reportHealth(record || records.core);
        listeners.slice().forEach(function (listener) {
            try { listener(detail); } catch (_) {}
        });
        try {
            if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
                global.dispatchEvent(new global.CustomEvent('vellumSafeStartupChanged', { detail: detail }));
            }
        } catch (_) {}
        scheduleRender();
    }

    function report(id, status, input) {
        var record = getRecord(id);
        if (!record) return null;
        var source = input && typeof input === 'object' ? input : {};
        var previous = JSON.stringify({
            status: record.status,
            message: record.message,
            impact: record.impact,
            action: record.action
        });
        record.probeStatus = normalizeStatus(status, 'degraded');
        record.probeMessage = cleanText(source.message || (
            record.probeStatus === 'ready' ? 'Available.' : record.title + ' is not fully available.'
        ), 700);
        record.probeImpact = cleanText(source.impact || '', 700);
        record.probeAction = cleanText(source.action || '', 700);
        record.probeDetails = cloneValue(source.details || null);
        recomputeRecord(record);
        var current = JSON.stringify({
            status: record.status,
            message: record.message,
            impact: record.impact,
            action: record.action
        });
        if (previous !== current || source.force === true) {
            logChange(record);
            emit('subsystem-' + record.status, record);
        }
        return cloneValue(record);
    }

    function classifyResource(value) {
        var source = String(value || '').toLowerCase().replace(/\\/g, '/');
        if (/idb-storage|virtual-fs|storage-health|server-files|file-manager|vellum-asset-store/.test(source)) return 'files';
        if (/sw\.js|service-worker|vellum-sw-upgrade|vellum-build|cache/.test(source)) return 'cache';
        if (/system-sounds|audio|sound/.test(source)) return 'audio';
        if (/websocket-remote|core\/network|login\.js|vellum-resume-coordinator/.test(source)) return 'external';
        return 'core';
    }

    function isLocalStartupResource(value) {
        var resource = String(value || '').trim();
        if (!resource) return false;
        if (!/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(resource)) return true;
        try {
            if (!global.location || !global.location.href || typeof global.URL !== 'function') return false;
            return new global.URL(resource, global.location.href).origin === global.location.origin;
        } catch (_) {
            return false;
        }
    }

    function reportResourceFailure(value, options) {
        var opts = options || {};
        var id = opts.subsystem || classifyResource(value);
        var record = getRecord(id);
        if (!record) return null;
        var resource = sanitizeResourceUrl(value) || 'unknown resource';
        if (record.failures.some(function (failure) { return failure.resource === resource; })) return cloneValue(record);
        var status = opts.status || (id === 'core' ? 'degraded' : 'unavailable');
        record.failures.push({
            status: normalizeStatus(status, 'unavailable'),
            message: cleanText(opts.message || ('Required resource did not load: ' + resource), 700),
            impact: cleanText(opts.impact || record.impact, 700),
            action: cleanText(opts.action || 'Reload VellumOS after the resource becomes available.', 700),
            details: { resource: resource },
            resource: resource
        });
        recomputeRecord(record);
        logChange(record);
        emit('resource-failed', record);
        return cloneValue(record);
    }

    function result(status, message, impact, action, details) {
        return {
            status: status,
            message: message,
            impact: impact || '',
            action: action || '',
            details: details || null
        };
    }

    function defaultProbeCore() {
        if (!global.document || !global.document.body) {
            return result('unavailable', 'The document body was not created.');
        }
        if (!global.document.getElementById('desktopBackground') || !global.document.getElementById('taskbar')) {
            return result('unavailable', 'Core desktop elements are missing.');
        }
        if (global.__vellumWindowManagerReady) {
            return result('ready', 'Desktop and window manager are ready.');
        }
        if (!global.VellumWindowManagerReady || typeof global.VellumWindowManagerReady.then !== 'function') {
            return result('degraded', 'The window manager did not load.', 'Windows may not open or restore correctly.');
        }
        return Promise.resolve(global.VellumWindowManagerReady).then(function () {
            return global.__vellumWindowManagerReady
                ? result('ready', 'Desktop and window manager are ready.')
                : result('degraded', 'The window manager loaded without reporting ready.');
        });
    }

    function defaultProbeFiles() {
        if (!global.appStorage) {
            return result('unavailable', 'Persistent settings storage did not load.');
        }
        var ready = global.appStorage.ready && typeof global.appStorage.ready.then === 'function'
            ? global.appStorage.ready
            : Promise.resolve();
        return Promise.resolve(ready).then(function () {
            var diagnostics = typeof global.appStorage.getDiagnostics === 'function'
                ? global.appStorage.getDiagnostics()
                : {};
            if (!global.virtualFS || typeof global.virtualFS._openDB !== 'function') {
                return result('unavailable', 'VirtualFS did not load.', '', '', { appStorage: diagnostics });
            }
            return Promise.resolve(global.virtualFS._openDB()).then(function () {
                var healthPromise = global.storageHealth && typeof global.storageHealth.checkNow === 'function'
                    ? global.storageHealth.checkNow('safe-startup')
                    : Promise.resolve(null);
                return Promise.resolve(healthPromise).catch(function () { return null; }).then(function (health) {
                    var status = health || (global.storageHealth && typeof global.storageHealth.getStatus === 'function'
                        ? global.storageHealth.getStatus()
                        : null);
                    if (status && (status.readOnly || status.state === 'critical')) {
                        return result(
                            'degraded',
                            status.readOnly ? 'Storage is available in read-only mode.' : 'Browser storage is critically low.',
                            'New local changes may not be saved.',
                            'Free disk space or use server storage, then retry.',
                            { appStorage: diagnostics, storageHealth: status }
                        );
                    }
                    if (diagnostics.volatile || diagnostics.idbAvailable === false) {
                        return result(
                            'degraded',
                            'Settings are using volatile fallback storage.',
                            'Changes may be lost when this tab closes.',
                            'Enable browser storage or free disk space, then retry.',
                            { appStorage: diagnostics, storageHealth: status }
                        );
                    }
                    return result('ready', 'VirtualFS and persistent settings are available.', '', '', {
                        appStorage: diagnostics,
                        storageHealth: status
                    });
                });
            });
        });
    }

    function defaultProbeCache() {
        if (global.__vellumBootLoopRecovery && global.__vellumBootLoopRecovery.active) {
            return result(
                'degraded',
                'VellumOS is using boot-loop recovery and skipped service-worker registration.',
                'The previous verified build remains in use.',
                'Complete Recovery Center rollback or reload after recovery.'
            );
        }
        if (!global.navigator || !global.navigator.serviceWorker) {
            return result('degraded', 'This browser does not provide a service worker.');
        }
        if (!global.caches || typeof global.caches.keys !== 'function') {
            return result('degraded', 'CacheStorage is unavailable.');
        }
        if (global.navigator.serviceWorker.controller) {
            return result('ready', 'The verified cache and service worker are active.');
        }
        if (typeof global.ensureVellumServiceWorkerReady !== 'function') {
            return result('degraded', 'The service worker has no active controller.');
        }
        return Promise.resolve(global.ensureVellumServiceWorkerReady({ timeoutMs: CACHE_READY_TIMEOUT_MS })).then(function (ready) {
            if (ready || global.navigator.serviceWorker.controller) {
                return result('ready', 'The verified cache and service worker are active.');
            }
            if (
                global.navigator.onLine !== false &&
                typeof global.navigator.serviceWorker.getRegistration === 'function'
            ) {
                return Promise.resolve(global.navigator.serviceWorker.getRegistration()).catch(function () {
                    return null;
                }).then(function (registration) {
                    var worker = registration && (registration.installing || registration.waiting || registration.active);
                    if (worker && String(worker.state || '').toLowerCase() !== 'redundant') {
                        return result(
                            'ready',
                            'The verified offline cache is still installing in the background.',
                            '',
                            '',
                            {
                                warming: true,
                                workerState: String(worker.state || 'pending')
                            }
                        );
                    }
                    return result(
                        'ready',
                        'Service-worker registration is still starting in the background.',
                        '',
                        '',
                        {
                            warming: true,
                            workerState: worker ? String(worker.state || 'pending') : 'registration-pending'
                        }
                    );
                });
            }
            return result('degraded', 'The service worker did not become ready in time.');
        });
    }

    function defaultProbeAudio() {
        if (!global.systemSounds) {
            return result('unavailable', 'The system sound module did not load.');
        }
        var diagnostics = typeof global.systemSounds.getDiagnostics === 'function'
            ? global.systemSounds.getDiagnostics()
            : {
                supported: !!(global.AudioContext || global.webkitAudioContext),
                enabled: !!(global.systemSounds.getSettings && global.systemSounds.getSettings().enabled)
            };
        if (!diagnostics.supported) {
            return result('degraded', 'Web Audio is not supported by this browser.', '', '', diagnostics);
        }
        if (diagnostics.contextState === 'closed') {
            return result('degraded', 'The browser audio context was closed and must be started again.', '', '', diagnostics);
        }
        if (diagnostics.lastError) {
            return result('degraded', 'Audio initialization failed: ' + diagnostics.lastError, '', '', diagnostics);
        }
        return result(
            'ready',
            diagnostics.enabled ? 'Audio is available.' : 'Audio is available and disabled by user choice.',
            '',
            '',
            diagnostics
        );
    }

    function getExternalStatus() {
        try {
            if (global.TSimWebSocket && typeof global.TSimWebSocket.getConnectionStatus === 'function') {
                return global.TSimWebSocket.getConnectionStatus() || {};
            }
        } catch (_) {}
        return {};
    }

    function externalExpected(status) {
        try {
            if (global.loginManager && typeof global.loginManager.isOffline === 'function' && global.loginManager.isOffline()) return false;
            if (typeof global.isOfflineMode === 'function' && global.isOfflineMode()) return false;
        } catch (_) {}
        if (status && (status.authenticatedUserId || status.lastConnectAt || status.reconnectAttempts > 0)) return true;
        try {
            if (global.loginManager && typeof global.loginManager.isLoggedIn === 'function' && global.loginManager.isLoggedIn()) return true;
        } catch (_) {}
        try {
            var context = global.playerSession && typeof global.playerSession.getIdentityContext === 'function'
                ? global.playerSession.getIdentityContext()
                : null;
            if (context && (context.mode === 'tsim' || context.source === 'tsim' || context.origin === 'tsim_entry')) return true;
        } catch (_) {}
        return false;
    }

    function waitForExternalConnection(timeoutMs) {
        return new Promise(function (resolve) {
            var settled = false;
            var timer = 0;
            function cleanup() {
                if (timer) adapters.clearTimer(timer);
                if (typeof global.removeEventListener === 'function') {
                    global.removeEventListener('wsConnectionStatusChanged', onStatus);
                    global.removeEventListener('wsFullySubscribed', onReady);
                }
            }
            function finish(value) {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(value);
            }
            function onStatus(event) {
                var status = event && event.detail || getExternalStatus();
                if (status.fullySubscribed || status.connected) finish(status);
            }
            function onReady() { finish(getExternalStatus()); }
            if (typeof global.addEventListener === 'function') {
                global.addEventListener('wsConnectionStatusChanged', onStatus);
                global.addEventListener('wsFullySubscribed', onReady);
            }
            timer = adapters.setTimer(function () { finish(getExternalStatus()); }, timeoutMs);
        });
    }

    function externalResult(status) {
        if (status.fullySubscribed || status.connected) {
            return result(
                'ready',
                status.fullySubscribed === false ? 'TSim is connected; subscription is completing.' : 'TSim is connected.',
                '',
                '',
                status
            );
        }
        if (!externalExpected(status)) {
            return result('ready', 'TSim is not required until an online session is active.', '', '', status);
        }
        if (global.navigator && global.navigator.onLine === false) {
            return result(
                'degraded',
                'The browser is offline.',
                'Online room state and server files are unavailable.',
                'Restore the network connection; VellumOS will retry automatically.',
                status
            );
        }
        return result(
            'degraded',
            status.connecting || status.reconnectScheduled
                ? 'TSim is still reconnecting.'
                : ('TSim is offline' + (status.lastError ? ': ' + cleanText(status.lastError, 240) : '.')),
            '',
            '',
            status
        );
    }

    function defaultProbeExternal() {
        if (!global.TSimWebSocket || typeof global.TSimWebSocket.getConnectionStatus !== 'function') {
            return result('unavailable', 'The TSim connection module did not load.');
        }
        var status = getExternalStatus();
        if (status.fullySubscribed || status.connected || !externalExpected(status)) {
            return externalResult(status);
        }
        try {
            if (typeof global.TSimWebSocket.connect === 'function') global.TSimWebSocket.connect();
        } catch (_) {}
        return waitForExternalConnection(EXTERNAL_READY_TIMEOUT_MS).then(externalResult);
    }

    function clearCoreReadinessTimer() {
        if (!coreReadinessTimer) return;
        adapters.clearTimer(coreReadinessTimer);
        coreReadinessTimer = 0;
    }

    function coreIsLoadedAndPending() {
        return !!(
            global.document &&
            global.document.getElementById('desktopBackground') &&
            global.document.getElementById('taskbar') &&
            !global.__vellumWindowManagerReady &&
            global.VellumWindowManagerReady &&
            typeof global.VellumWindowManagerReady.then === 'function'
        );
    }

    function scheduleCoreReadinessFailure(startupTimeoutMs) {
        if (coreReadinessTimer || !coreIsLoadedAndPending()) return;
        coreReadinessTimer = adapters.setTimer(function () {
            coreReadinessTimer = 0;
            if (global.__vellumWindowManagerReady) return;
            var record = getRecord('core');
            if (!record || !record.probeDetails || record.probeDetails.warming !== true) return;
            report('core', 'degraded', {
                message: 'The desktop window manager is still not ready after ' +
                    Math.round((startupTimeoutMs + CORE_FAILURE_GRACE_MS) / 100) / 10 + ' seconds.',
                impact: 'Windows may not open or restore correctly.',
                action: 'Open Recovery Center or reload VellumOS.',
                details: {
                    timeoutMs: startupTimeoutMs,
                    graceMs: CORE_FAILURE_GRACE_MS,
                    warming: false
                }
            });
        }, CORE_FAILURE_GRACE_MS);
    }

    function reportCoreReady(source) {
        if (!global.__vellumWindowManagerReady) return;
        clearCoreReadinessTimer();
        report('core', 'ready', {
            message: 'Desktop and window manager are ready.',
            details: {
                recoveredAfterStartup: state.phase === 'complete',
                source: cleanText(source || 'window-manager-ready', 80)
            }
        });
    }

    function clearFilesReadinessTimer() {
        if (!filesReadinessTimer) return;
        adapters.clearTimer(filesReadinessTimer);
        filesReadinessTimer = 0;
    }

    function filesAreLoadedAndPending() {
        return !!(
            global.appStorage &&
            global.appStorage.ready &&
            typeof global.appStorage.ready.then === 'function' &&
            global.virtualFS &&
            typeof global.virtualFS._openDB === 'function'
        );
    }

    function scheduleFilesReadinessFailure(startupTimeoutMs) {
        if (filesReadinessTimer || !filesAreLoadedAndPending()) return;
        filesReadinessTimer = adapters.setTimer(function () {
            filesReadinessTimer = 0;
            var record = getRecord('files');
            if (!record || !record.probeDetails || record.probeDetails.warming !== true) return;
            report('files', 'degraded', {
                message: 'Local storage checks are still not ready after ' +
                    Math.round((startupTimeoutMs + FILES_FAILURE_GRACE_MS) / 100) / 10 + ' seconds.',
                impact: 'Local files and settings may not persist correctly.',
                action: 'Open Recovery Center and inspect browser storage.',
                details: {
                    timeoutMs: startupTimeoutMs,
                    graceMs: FILES_FAILURE_GRACE_MS,
                    warming: false
                }
            });
        }, FILES_FAILURE_GRACE_MS);
    }

    function acceptLateProbeResult(id, probeResult) {
        var record = getRecord(id);
        if (!record || !record.probeDetails || record.probeDetails.warming !== true) return;
        if (id === 'core') clearCoreReadinessTimer();
        if (id === 'files') clearFilesReadinessTimer();
        var lateResult = probeResult || result('degraded', 'The startup probe returned no result.');
        var lateDetails = Object.assign({}, lateResult.details || {}, {
            warming: false,
            lateRecovery: true
        });
        report(id, lateResult.status, {
            message: lateResult.message,
            impact: lateResult.impact,
            action: lateResult.action,
            details: lateDetails
        });
    }

    var DEFAULT_PROBES = {
        core: defaultProbeCore,
        files: defaultProbeFiles,
        cache: defaultProbeCache,
        audio: defaultProbeAudio,
        external: defaultProbeExternal
    };

    function timeoutResult(id, timeoutMs) {
        var record = getRecord(id);
        if (id === 'core' && coreIsLoadedAndPending()) {
            scheduleCoreReadinessFailure(timeoutMs);
            return result(
                'ready',
                'Desktop controls are still finishing startup in the background.',
                '',
                '',
                {
                    timeoutMs: timeoutMs,
                    graceMs: CORE_FAILURE_GRACE_MS,
                    warming: true
                }
            );
        }
        if (id === 'files' && filesAreLoadedAndPending()) {
            scheduleFilesReadinessFailure(timeoutMs);
            return result(
                'ready',
                'File and local-storage checks are still finishing in the background.',
                '',
                '',
                {
                    timeoutMs: timeoutMs,
                    graceMs: FILES_FAILURE_GRACE_MS,
                    warming: true
                }
            );
        }
        return result(
            id === 'core' ? 'unavailable' : 'degraded',
            (record ? record.title : id) + ' did not answer within ' + Math.round(timeoutMs / 100) / 10 + ' seconds.',
            record && record.impact,
            record && record.action,
            { timeoutMs: timeoutMs }
        );
    }

    function runProbe(id, options) {
        var opts = options || {};
        var record = getRecord(id);
        if (!record) return Promise.resolve(null);
        if (probePromises[id]) return probePromises[id];
        var timeoutMs = Math.max(50, Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS);
        var adapterName = 'probe' + id.charAt(0).toUpperCase() + id.slice(1);
        var probe = typeof adapters[adapterName] === 'function' ? adapters[adapterName] : DEFAULT_PROBES[id];
        report(id, 'checking', { message: 'Checking...', force: true });
        var probePromise = new Promise(function (resolve) {
            var settled = false;
            var timedOut = false;
            var timer = adapters.setTimer(function () {
                if (settled) return;
                settled = true;
                timedOut = true;
                resolve(timeoutResult(id, timeoutMs));
            }, timeoutMs);
            Promise.resolve().then(function () {
                return probe ? probe() : result('degraded', 'No startup probe is available.');
            }).then(function (probeResult) {
                if (settled) {
                    if (timedOut) acceptLateProbeResult(id, probeResult);
                    return;
                }
                settled = true;
                adapters.clearTimer(timer);
                resolve(probeResult || result('degraded', 'The startup probe returned no result.'));
            }).catch(function (error) {
                var failedResult = result(
                    id === 'core' ? 'unavailable' : 'degraded',
                    cleanText(error && error.message || error || 'Startup probe failed.', 700),
                    record.impact,
                    record.action
                );
                if (settled) {
                    if (timedOut) acceptLateProbeResult(id, failedResult);
                    return;
                }
                settled = true;
                adapters.clearTimer(timer);
                resolve(failedResult);
            });
        }).then(function (probeResult) {
            return report(id, probeResult.status, probeResult);
        }).finally(function () {
            if (probePromises[id] === probePromise) delete probePromises[id];
        });
        probePromises[id] = probePromise;
        return probePromise;
    }

    function releaseDesktop(reason) {
        try {
            if (typeof adapters.releaseDesktop === 'function') {
                adapters.releaseDesktop(reason || 'safe-startup');
                return;
            }
            if (!global.document) return;
            var splash = global.document.getElementById('splash-screen');
            if (!splash || splash.style.display === 'none') return;
            splash.classList.add('fade-out');
            adapters.setTimer(function () { splash.style.display = 'none'; }, 500);
        } catch (_) {}
    }

    function finish(reason) {
        if (state.phase === 'complete') return getSnapshot();
        if (watchdogTimer) {
            adapters.clearTimer(watchdogTimer);
            watchdogTimer = 0;
        }
        DEFINITIONS.forEach(function (definition) {
            var record = records[definition.id];
            if (record.probeStatus !== 'checking') return;
            report(definition.id, definition.id === 'core' ? 'unavailable' : 'degraded', {
                message: definition.title + ' did not finish its startup check.'
            });
        });
        state.phase = 'complete';
        state.completedAt = Number(adapters.now()) || Date.now();
        recomputeMode();
        releaseDesktop(reason || 'startup-complete');
        emit(reason || 'startup-complete', records.core);
        return getSnapshot();
    }

    function start(options) {
        var opts = options || {};
        if (startPromise) return startPromise;
        if (state.phase === 'complete' && opts.force !== true) return Promise.resolve(getSnapshot());
        state.phase = 'starting';
        state.mode = 'starting';
        state.startedAt = Number(adapters.now()) || Date.now();
        state.completedAt = 0;
        if (watchdogTimer) adapters.clearTimer(watchdogTimer);
        watchdogTimer = adapters.setTimer(function () {
            watchdogTimer = 0;
            if (state.phase !== 'complete') {
                releaseDesktop('startup-watchdog');
                finish('startup-watchdog');
            }
        }, WATCHDOG_MS);
        var timeoutMs = Math.max(50, Number(opts.timeoutMs) || DEFAULT_TIMEOUT_MS);
        startPromise = Promise.all(DEFINITIONS.map(function (definition) {
            return runProbe(definition.id, { timeoutMs: timeoutMs });
        })).then(function () {
            return finish('startup-complete');
        }).catch(function () {
            return finish('startup-failed-open');
        }).finally(function () {
            startPromise = null;
        });
        return startPromise;
    }

    function retry(id, options) {
        var record = getRecord(id);
        if (!record) return Promise.reject(new Error('Unknown startup subsystem: ' + id));
        var beforeProbe = Promise.resolve();
        if (id === 'external') {
            try {
                if (global.TSimWebSocket && typeof global.TSimWebSocket.connect === 'function') global.TSimWebSocket.connect();
            } catch (_) {}
        }
        if (id === 'audio') {
            try {
                if (global.systemSounds && typeof global.systemSounds.retry === 'function') {
                    beforeProbe = Promise.resolve(global.systemSounds.retry());
                }
            } catch (_) {}
        }
        return beforeProbe.catch(function () { return null; }).then(function () {
            return runProbe(id, options || {});
        }).then(function () {
            state.phase = 'complete';
            state.completedAt = Number(adapters.now()) || Date.now();
            recomputeMode();
            emit('subsystem-retried', record);
            return getSnapshot();
        });
    }

    function retryAll(options) {
        return Promise.all(DEFINITIONS.map(function (definition) {
            return retry(definition.id, options || {});
        })).then(function () { return getSnapshot(); });
    }

    function showNotice() {
        dismissedRevision = -1;
        scheduleRender();
        return getSnapshot();
    }

    function openRecoveryCenter() {
        try {
            if (typeof global.toggleRecoveryCenterPanel === 'function') {
                global.toggleRecoveryCenterPanel(true);
                if (typeof global.scanRecoveryCenter === 'function') global.scanRecoveryCenter(false);
                return true;
            }
        } catch (_) {}
        showNotice();
        return false;
    }

    function removeElement(id) {
        if (!global.document) return;
        var element = global.document.getElementById(id);
        if (element && element.parentNode) element.parentNode.removeChild(element);
    }

    function renderDefaultNotice() {
        if (!global.document || !global.document.body) return;
        var snapshot = getSnapshot();
        global.document.body.dataset.vellumStartupMode = snapshot.mode;
        global.document.body.classList.toggle('vellum-reduced-mode', snapshot.mode === 'reduced');
        if (snapshot.mode !== 'reduced' || snapshot.phase !== 'complete') {
            removeElement('vellumReducedModeNotice');
            removeElement('vellumReducedModeTray');
            return;
        }

        var tray = global.document.getElementById('vellumReducedModeTray');
        var trayHost = global.document.getElementById('systemTray');
        if (!tray && trayHost) {
            tray = global.document.createElement('button');
            tray.id = 'vellumReducedModeTray';
            tray.type = 'button';
            tray.className = 'system-tray-icon vellum-reduced-mode-tray';
            tray.setAttribute('aria-label', 'Open reduced mode details');
            var trayIcon = global.document.createElement('img');
            trayIcon.src = 'icons/menu/status-warning.svg';
            trayIcon.alt = '';
            tray.appendChild(trayIcon);
            tray.addEventListener('click', openRecoveryCenter);
            trayHost.appendChild(tray);
        }
        if (tray) {
            tray.title = snapshot.issues.map(function (issue) {
                return issue.title + ': ' + issue.message;
            }).join('\n');
        }

        if (dismissedRevision === snapshot.revision) {
            removeElement('vellumReducedModeNotice');
            return;
        }
        var notice = global.document.getElementById('vellumReducedModeNotice');
        if (!notice) {
            notice = global.document.createElement('section');
            notice.id = 'vellumReducedModeNotice';
            notice.className = 'vellum-reduced-mode-notice';
            notice.setAttribute('role', 'status');
            notice.setAttribute('aria-live', 'polite');
            notice.innerHTML =
                '<img class="vellum-reduced-mode-icon" src="icons/menu/status-warning.svg" alt="">' +
                '<div class="vellum-reduced-mode-copy"><strong>VellumOS is running in reduced mode</strong>' +
                '<span class="vellum-reduced-mode-summary"></span></div>' +
                '<button class="vellum-reduced-mode-recovery" type="button">Recovery Center</button>' +
                '<button class="vellum-reduced-mode-dismiss" type="button" title="Dismiss" aria-label="Dismiss">&times;</button>';
            var recoveryButton = notice.querySelector('.vellum-reduced-mode-recovery');
            var dismissButton = notice.querySelector('.vellum-reduced-mode-dismiss');
            if (recoveryButton) recoveryButton.addEventListener('click', openRecoveryCenter);
            if (dismissButton) dismissButton.addEventListener('click', function () {
                dismissedRevision = getSnapshot().revision;
                removeElement('vellumReducedModeNotice');
            });
            global.document.body.appendChild(notice);
        }
        var summary = notice.querySelector('.vellum-reduced-mode-summary');
        if (summary) {
            summary.textContent = snapshot.issues.map(function (issue) {
                return issue.title + ': ' + issue.message;
            }).join(' ');
        }
    }

    function subscribe(listener) {
        if (typeof listener !== 'function') return function () {};
        if (listeners.indexOf(listener) === -1) listeners.push(listener);
        return function () {
            var index = listeners.indexOf(listener);
            if (index >= 0) listeners.splice(index, 1);
        };
    }

    function configure(nextAdapters) {
        var next = nextAdapters || {};
        Object.keys(adapters).forEach(function (key) {
            if (typeof next[key] === 'function') adapters[key] = next[key];
        });
        return api;
    }

    function resetForTests() {
        if (renderTimer) adapters.clearTimer(renderTimer);
        if (watchdogTimer) adapters.clearTimer(watchdogTimer);
        if (coreReadinessTimer) adapters.clearTimer(coreReadinessTimer);
        if (filesReadinessTimer) adapters.clearTimer(filesReadinessTimer);
        if (externalFailureTimer) adapters.clearTimer(externalFailureTimer);
        renderTimer = 0;
        watchdogTimer = 0;
        coreReadinessTimer = 0;
        filesReadinessTimer = 0;
        externalFailureTimer = 0;
        startPromise = null;
        probePromises = Object.create(null);
        dismissedRevision = -1;
        state.phase = 'starting';
        state.mode = 'starting';
        state.startedAt = Number(adapters.now()) || Date.now();
        state.completedAt = 0;
        state.revision = 0;
        DEFINITIONS.forEach(function (definition) {
            var record = records[definition.id];
            record.status = 'checking';
            record.probeStatus = 'checking';
            record.message = 'Checking...';
            record.probeMessage = 'Checking...';
            record.probeImpact = '';
            record.probeAction = '';
            record.probeDetails = null;
            record.impact = definition.impact;
            record.action = definition.action;
            record.details = null;
            record.failures = [];
            record.updatedAt = state.startedAt;
        });
    }

    var api = Object.freeze({
        version: VERSION,
        configure: configure,
        start: start,
        finish: finish,
        report: report,
        reportResourceFailure: reportResourceFailure,
        retry: retry,
        retryAll: retryAll,
        getSnapshot: getSnapshot,
        subscribe: subscribe,
        showNotice: showNotice,
        openRecoveryCenter: openRecoveryCenter,
        resetForTests: resetForTests,
        __test: Object.freeze({
            classifyResource: classifyResource,
            isLocalStartupResource: isLocalStartupResource,
            externalExpected: externalExpected,
            externalResult: externalResult
        })
    });

    global.VellumSafeStartup = api;

    if (typeof global.addEventListener === 'function') {
        global.addEventListener('error', function (event) {
            var target = event && event.target;
            if (!target || target === global) return;
            var tag = String(target.tagName || '').toUpperCase();
            if (tag !== 'SCRIPT' && tag !== 'LINK' && tag !== 'AUDIO') return;
            var resource = target.src || target.href || target.currentSrc || '';
            if (resource && isLocalStartupResource(resource)) reportResourceFailure(resource);
        }, true);
        global.addEventListener('vellumWindowManagerReady', function () {
            reportCoreReady('vellumWindowManagerReady');
        });
        global.addEventListener('appStorageWriteFailed', function (event) {
            var detail = event && event.detail || {};
            report('files', 'degraded', {
                message: 'Persistent settings could not be written: ' + cleanText(detail.message || 'storage write failed', 300),
                impact: 'Recent settings remain in memory but may be lost when this tab closes.',
                details: detail
            });
        });
        global.addEventListener('appStorageWriteRecovered', function () {
            retry('files').catch(function () {});
        });
        global.addEventListener('vfsWriteFailed', function (event) {
            var detail = event && event.detail || {};
            report('files', 'degraded', {
                message: 'A VirtualFS write failed: ' + cleanText(detail.message || 'file write failed', 300),
                impact: 'The failed file change was not persisted.',
                details: detail
            });
        });
        global.addEventListener('vfsWriteRecovered', function () {
            retry('files').catch(function () {});
        });
        global.addEventListener('storageHealthChanged', function (event) {
            var detail = event && event.detail || {};
            if (detail.readOnly || detail.state === 'critical') {
                report('files', 'degraded', {
                    message: detail.readOnly ? 'Storage entered read-only mode.' : 'Browser storage is critically low.',
                    impact: 'New local changes may not be saved.',
                    details: detail
                });
                return;
            }
            var filesRecord = getRecord('files');
            var storageRecovered = detail.state === 'healthy' || detail.mode === 'normal';
            if (
                storageRecovered &&
                filesRecord &&
                filesRecord.failures.length === 0 &&
                (filesRecord.status === 'degraded' || filesRecord.status === 'unavailable')
            ) {
                retry('files').catch(function () {});
            }
        });
        global.addEventListener('wsConnectionStatusChanged', function (event) {
            var detail = event && event.detail || {};
            if (detail.connected || detail.fullySubscribed) {
                if (externalFailureTimer) adapters.clearTimer(externalFailureTimer);
                externalFailureTimer = 0;
                report('external', 'ready', externalResult(detail));
                return;
            }
            if (state.phase !== 'complete' || !externalExpected(detail)) return;
            if (externalFailureTimer) adapters.clearTimer(externalFailureTimer);
            externalFailureTimer = adapters.setTimer(function () {
                externalFailureTimer = 0;
                var current = getExternalStatus();
                if (!current.connected && !current.fullySubscribed && externalExpected(current)) {
                    var next = externalResult(current);
                    report('external', next.status, next);
                }
            }, EXTERNAL_FAILURE_GRACE_MS);
        });
        global.addEventListener('loginStateChanged', function (event) {
            var detail = event && event.detail || {};
            if (detail.offline) {
                report('external', 'ready', {
                    message: 'TSim is disabled by offline mode.'
                });
            } else if (detail.loggedIn) {
                retry('external').catch(function () {});
            }
        });
        global.addEventListener('serverLoginStateChanged', function (event) {
            if (event && event.detail && event.detail.loggedIn) retry('external').catch(function () {});
        });
        global.addEventListener('online', function () {
            retry('external').catch(function () {});
            retry('cache').catch(function () {});
        });
        global.addEventListener('offline', function () {
            var status = getExternalStatus();
            if (externalExpected(status)) {
                var next = externalResult(status);
                report('external', next.status, next);
            }
        });
    }

    try {
        if (global.navigator && global.navigator.serviceWorker &&
            typeof global.navigator.serviceWorker.addEventListener === 'function') {
            global.navigator.serviceWorker.addEventListener('controllerchange', function () {
                retry('cache').catch(function () {});
            });
        }
    } catch (_) {}

    function scheduleAutomaticStart() {
        adapters.setTimer(function () {
            start({ force: state.phase === 'complete' }).catch(function () { finish('startup-failed-open'); });
        }, 0);
    }

    if (global.document && global.document.readyState === 'loading') {
        global.document.addEventListener('DOMContentLoaded', scheduleAutomaticStart, { once: true });
    } else {
        scheduleAutomaticStart();
    }
})(window);
