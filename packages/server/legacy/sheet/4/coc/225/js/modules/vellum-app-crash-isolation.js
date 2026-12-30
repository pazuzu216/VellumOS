(function (global) {
    'use strict';

    if (!global || (global.VellumAppCrashIsolation && global.VellumAppCrashIsolation.version)) return;

    var VERSION = '1.0.0';
    var MB = 1024 * 1024;
    var records = new Map();
    var histories = new Map();
    var health = null;
    var healthUnsubscribe = null;
    var monitorTimer = null;
    var longTaskObserver = null;
    var configured = false;

    var settings = {
        faultWindowMs: 120000,
        maxFaults: 3,
        restartDelaysMs: [1000, 5000],
        healthEvaluationDelayMs: 5500,
        monitorIntervalMs: 15000,
        memorySamplesBeforeStop: 3,
        defaultMemoryLimitBytes: 768 * MB,
        defaultCanvasLimitBytes: 512 * MB,
        defaultDomNodeLimit: 120000,
        runtimeErrorThreshold: 5,
        longTaskCriticalMs: 8000,
        longTaskCriticalCount: 2,
        longTaskBurstMs: 1500,
        longTaskBurstCount: 3,
        longTaskWindowMs: 30000,
        longTaskStartupGraceMs: 10000
    };

    var host = {
        instances: null,
        resolveInstance: function (instanceId) {
            return host.instances && typeof host.instances.get === 'function' ? host.instances.get(instanceId) || null : null;
        },
        listInstances: function () {
            var list = [];
            if (host.instances && typeof host.instances.forEach === 'function') {
                host.instances.forEach(function (state, instanceId) {
                    list.push(Object.assign({ instanceId: instanceId }, state || {}));
                });
            }
            return list;
        },
        getInstalledApp: function (appId) {
            var apps = typeof global.getInstalledApps === 'function' ? global.getInstalledApps() : [];
            return apps.find(function (app) { return app && app.id === appId; }) || null;
        },
        buildLaunchUrl: function (url) { return String(url || ''); },
        setupMessageBridge: function () {},
        setupDropZone: function () {},
        startStartupGate: function () {},
        clearStartupState: function () {},
        clearStartupShell: function () {},
        pushStartupStatus: function () {},
        refreshStartupState: function () {},
        syncPanelLifecycle: function () {},
        sendOwnership: function () {},
        claimSurface: function () {},
        registerIntents: function () {},
        cleanupRuntimeServices: function () {},
        closeWindow: function (instanceId) {
            var root = getAppRoot(instanceId);
            var button = root && root.querySelector('[data-original-id="closeAppHost"], .btn-close');
            if (button) button.click();
            return !!button;
        },
        onStateChange: function () {},
        log: function (type, detail, meta) {
            if (global.activityLog && typeof global.activityLog.log === 'function') global.activityLog.log(type, detail, meta);
        },
        notify: function (message) {
            if (global.showExperienceNotification) global.showExperienceNotification(message, '#b43c35', 'white', 5000);
        },
        isForeground: function () {
            return !global.document || global.document.visibilityState !== 'hidden';
        },
        now: function () { return Date.now(); },
        setTimer: function (callback, delay) { return global.setTimeout(callback, delay); },
        clearTimer: function (timer) { global.clearTimeout(timer); },
        setRepeatingTimer: function (callback, delay) { return global.setInterval(callback, delay); },
        clearRepeatingTimer: function (timer) { global.clearInterval(timer); },
        stopRuntime: null,
        restartRuntime: null
    };

    function finiteNumber(value, fallback) {
        value = Number(value);
        return isFinite(value) ? value : fallback;
    }

    function positiveNumber(value, fallback, minimum) {
        value = finiteNumber(value, fallback);
        return value >= (minimum || 0) ? value : fallback;
    }

    function cleanText(value, maximum) {
        return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().substring(0, maximum || 240);
    }

    function currentTime() {
        try { return finiteNumber(host.now(), Date.now()); } catch (_) { return Date.now(); }
    }

    function normalizeState(value) {
        value = cleanText(value, 40).toLowerCase();
        return value || 'running';
    }

    function resolveHostState(instanceId) {
        try { return host.resolveInstance(String(instanceId || '')) || null; } catch (_) { return null; }
    }

    function historyFor(appId) {
        var key = cleanText(appId || 'unknown-app', 180) || 'unknown-app';
        var history = histories.get(key);
        if (!history) {
            history = { appId: key, faultTimes: [], quarantined: false, lastFaultAt: 0, reason: '' };
            histories.set(key, history);
        }
        pruneHistory(history);
        return history;
    }

    function pruneHistory(history) {
        var now = currentTime();
        history.faultTimes = (history.faultTimes || []).filter(function (time) {
            return now - time <= settings.faultWindowMs;
        });
        if (!history.faultTimes.length && !history.quarantined) history.reason = '';
        return history;
    }

    function createRecord(instanceId, info) {
        var source = info || resolveHostState(instanceId) || {};
        var record = {
            instanceId: String(instanceId || ''),
            appId: cleanText(source.appId || instanceId, 180),
            name: cleanText(source.name || source.appId || instanceId, 120),
            state: 'running',
            reason: '',
            detail: '',
            safeMode: !!source.safeMode,
            isBackground: !!source.isBackground,
            stoppedAt: 0,
            restartAt: 0,
            restartTimer: null,
            healthTimer: null,
            operation: null,
            handledIncidents: new Set(),
            longTasks: [],
            pressureSamples: 0,
            resource: {
                estimatedMemoryBytes: 0,
                canvasBytes: 0,
                domNodes: 0,
                sampledAt: 0
            },
            runtimeLoadedAt: currentTime(),
            resourceLimits: source.resourceLimits && typeof source.resourceLimits === 'object'
                ? Object.assign({}, source.resourceLimits)
                : {}
        };
        records.set(record.instanceId, record);
        return record;
    }

    function ensureRecord(instanceId, info) {
        var id = String(instanceId || '');
        if (!id) return null;
        var record = records.get(id);
        if (!record) record = createRecord(id, info);
        var source = info || resolveHostState(id);
        if (source) {
            if (source.appId) record.appId = cleanText(source.appId, 180);
            if (source.name) record.name = cleanText(source.name, 120);
            record.isBackground = !!source.isBackground;
            if (source.resourceLimits && typeof source.resourceLimits === 'object') {
                record.resourceLimits = Object.assign({}, source.resourceLimits);
            }
        }
        return record;
    }

    function getFaultCount(record) {
        return historyFor(record && record.appId).faultTimes.length;
    }

    function syncHostState(record) {
        if (!record) return;
        var state = resolveHostState(record.instanceId);
        if (!state) return;
        state.crashIsolationState = record.state;
        state.crashIsolationReason = record.reason;
        state.crashIsolationDetail = record.detail;
        state.crashIsolationFaultCount = getFaultCount(record);
        state.crashIsolationRestartAt = record.restartAt;
        state.crashIsolationMemoryBytes = Math.max(0, finiteNumber(record.resource.estimatedMemoryBytes, 0));
        state.crashIsolationCanvasBytes = Math.max(0, finiteNumber(record.resource.canvasBytes, 0));
        state.crashIsolationDomNodes = Math.max(0, finiteNumber(record.resource.domNodes, 0));
    }

    function recordSnapshot(record) {
        if (!record) return null;
        var history = historyFor(record.appId);
        return {
            instanceId: record.instanceId,
            appId: record.appId,
            name: record.name,
            state: record.state,
            reason: record.reason,
            detail: record.detail,
            safeMode: record.safeMode,
            isBackground: record.isBackground,
            faultCount: history.faultTimes.length,
            quarantined: record.state === 'quarantined' || history.quarantined,
            stoppedAt: record.stoppedAt,
            restartAt: record.restartAt,
            runtimeLoadedAt: record.runtimeLoadedAt,
            resource: Object.assign({}, record.resource)
        };
    }

    function emitState(record, reason) {
        syncHostState(record);
        renderIsolationShell(record);
        var snapshot = recordSnapshot(record);
        try { host.onStateChange(snapshot, reason || 'state-change'); } catch (_) {}
        try {
            if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
                global.dispatchEvent(new global.CustomEvent('vellumAppIsolationChanged', {
                    detail: { reason: reason || 'state-change', instance: snapshot }
                }));
            }
        } catch (_) {}
    }

    function getAppRoot(instanceId) {
        if (!global.document) return null;
        var number = String(instanceId || '').replace('apphost_', '');
        return global.document.getElementById('appHostPanel_' + number)
            || global.document.getElementById('appHostBg_' + number)
            || null;
    }

    function getAppFrame(instanceId) {
        var root = getAppRoot(instanceId);
        return root && root.querySelector ? root.querySelector('.app-host-frame') : null;
    }

    function getFrameWrap(instanceId) {
        var root = getAppRoot(instanceId);
        return root && root.querySelector ? root.querySelector('.app-host-frame-wrap') : null;
    }

    function ensureIsolationShell(record) {
        var wrap = getFrameWrap(record.instanceId);
        if (!wrap || !global.document) return null;
        var shell = wrap.querySelector('.app-host-isolation-shell');
        if (!shell) {
            shell = global.document.createElement('div');
            shell.className = 'app-host-isolation-shell';
            wrap.appendChild(shell);
        }
        return shell;
    }

    function addShellButton(container, label, className, handler) {
        var button = global.document.createElement('button');
        button.type = 'button';
        button.className = 'am-toolbar-btn ' + (className || '');
        button.textContent = label;
        button.addEventListener('click', function (event) {
            event.preventDefault();
            event.stopPropagation();
            handler();
        });
        container.appendChild(button);
    }

    function renderIsolationShell(record) {
        if (!record || record.isBackground) return;
        var shell = ensureIsolationShell(record);
        if (!shell) return;
        if (record.state === 'running') {
            shell.style.display = 'none';
            shell.replaceChildren();
            return;
        }

        shell.replaceChildren();
        shell.style.display = 'flex';
        var body = global.document.createElement('div');
        body.className = 'app-host-isolation-shell-body';
        var title = global.document.createElement('strong');
        title.className = 'app-host-isolation-shell-title';
        title.textContent = record.state === 'quarantined'
            ? 'App stopped after repeated crashes'
            : record.state === 'restarting'
            ? 'Restarting app'
            : record.state === 'restart-pending'
            ? 'App isolated; restart pending'
            : record.state === 'stopping'
            ? 'Stopping app'
            : 'App stopped';
        body.appendChild(title);

        var detail = global.document.createElement('p');
        detail.textContent = record.detail || record.reason || 'Only this app was stopped. VellumOS and other apps can continue running.';
        body.appendChild(detail);

        var isolationNote = global.document.createElement('p');
        isolationNote.className = 'app-host-isolation-shell-note';
        isolationNote.textContent = record.state === 'quarantined'
            ? 'Automatic restart is disabled until you restart it manually.'
            : 'The app runtime has been removed from this window.';
        body.appendChild(isolationNote);

        if (record.state !== 'stopping' && record.state !== 'restarting' && record.state !== 'restart-pending') {
            var actions = global.document.createElement('div');
            actions.className = 'app-host-isolation-actions';
            addShellButton(actions, 'Restart', '', function () {
                restart(record.instanceId, { automatic: false, safeMode: false });
            });
            addShellButton(actions, 'Safe restart', '', function () {
                restart(record.instanceId, { automatic: false, safeMode: true });
            });
            addShellButton(actions, 'Close window', 'app-host-isolation-close', function () {
                try { host.closeWindow(record.instanceId); } catch (_) {}
            });
            body.appendChild(actions);
        }
        shell.appendChild(body);
    }

    function cancelRecordTimers(record) {
        if (!record) return;
        if (record.restartTimer) {
            try { host.clearTimer(record.restartTimer); } catch (_) {}
            record.restartTimer = null;
        }
        if (record.healthTimer) {
            try { host.clearTimer(record.healthTimer); } catch (_) {}
            record.healthTimer = null;
        }
    }

    function cleanupMessageBridge(root) {
        if (!root || !root._appHostMessageHandler) return;
        try { global.removeEventListener('message', root._appHostMessageHandler); } catch (_) {}
        root._appHostMessageHandler = null;
    }

    function closePopout(frame) {
        if (!frame || !frame._popoutWindow) return;
        try {
            detachWindowTarget(frame._popoutWindow);
            if (!frame._popoutWindow.closed) frame._popoutWindow.close();
        } catch (_) {}
        try { delete frame._popoutWindow; } catch (_) {}
    }

    async function stopRuntimeBuiltIn(record, detail) {
        var root = getAppRoot(record.instanceId);
        var frame = getAppFrame(record.instanceId);
        if (frame && frame.contentWindow) {
            try {
                frame.contentWindow.postMessage({
                    type: 'coc-host-lifecycle',
                    instanceId: record.instanceId,
                    state: 'disposed',
                    reason: detail && detail.reason || 'app-isolated',
                    timestamp: currentTime()
                }, '*');
            } catch (_) {}
        }

        closePopout(frame);
        cleanupMessageBridge(root);
        if (root && typeof root._appHostDropCleanup === 'function') {
            try { root._appHostDropCleanup(); } catch (_) {}
        }
        if (frame) {
            if (frame._appHostLifecycleLoadHandler) {
                frame.removeEventListener('load', frame._appHostLifecycleLoadHandler);
                frame._appHostLifecycleLoadHandler = null;
            }
            if (frame._vellumSurfaceFocusHandler) {
                frame.removeEventListener('focus', frame._vellumSurfaceFocusHandler);
                frame._vellumSurfaceFocusHandler = null;
            }
            detachFrameHooks(frame);
            try { frame.src = 'about:blank'; } catch (_) {}
            try { frame.remove(); } catch (_) {}
        }

        var state = resolveHostState(record.instanceId);
        if (state) {
            try { host.clearStartupState(state); } catch (_) {}
            state.startupLoaded = false;
            state.startupPhase = 'isolated';
            state.lifecycleState = 'suspended';
            state.lifecycleReason = detail && detail.reason || 'app-isolated';
        }
        try { host.cleanupRuntimeServices(record.instanceId, state); } catch (_) {}
        if (health) {
            try { health.enableHeartbeat(record.instanceId, false); } catch (_) {}
            try { health.setInstanceState(record.instanceId, 'suspended'); } catch (_) {}
        }
        return true;
    }

    function installedAppFor(record, state, safeMode) {
        var installed = null;
        try { installed = host.getInstalledApp(record.appId); } catch (_) { installed = null; }
        var app = Object.assign({}, installed || {}, {
            id: record.appId,
            name: record.name,
            url: installed && installed.url || state && state.url || '',
            icon: installed && installed.icon || state && state.icon || '',
            version: installed && installed.version || state && state.version || null,
            startupReadiness: installed && installed.startupReadiness || state && state.startupReadiness || null,
            resourceLimits: installed && installed.resourceLimits || state && state.resourceLimits || null,
            _vellumSafeMode: !!safeMode
        });
        return app;
    }

    function createRuntimeFrame(record, state) {
        var root = getAppRoot(record.instanceId);
        if (!root || !global.document) return null;
        var frame = global.document.createElement('iframe');
        frame.className = 'app-host-frame';
        frame.id = 'appHostFrame_' + String(record.instanceId).replace('apphost_', '');
        frame.name = 'vellum_app_' + record.instanceId;
        frame.title = state && state.isBackground ? ('Background: ' + record.name) : record.name;
        frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-modals allow-same-origin allow-downloads');
        frame.setAttribute('allow', 'fullscreen *');
        frame.setAttribute('allowfullscreen', '');
        frame.setAttribute('webkitallowfullscreen', '');
        frame.allowFullscreen = true;
        if (state && state.isBackground) {
            root.appendChild(frame);
        } else {
            var wrap = getFrameWrap(record.instanceId);
            if (!wrap) return null;
            var shell = wrap.querySelector('.app-host-isolation-shell');
            wrap.insertBefore(frame, shell || wrap.firstChild);
        }
        return frame;
    }

    async function restartRuntimeBuiltIn(record, options) {
        var state = resolveHostState(record.instanceId);
        if (!state) return false;
        await stopRuntimeBuiltIn(record, { reason: 'app-runtime-restart' });
        state = resolveHostState(record.instanceId);
        if (!state) return false;

        var safeMode = !!(options && options.safeMode);
        var app = installedAppFor(record, state, safeMode);
        if (!app.url) return false;
        state.safeMode = safeMode;
        state.url = host.buildLaunchUrl(app.url, safeMode);
        state.resourceLimits = app.resourceLimits && typeof app.resourceLimits === 'object'
            ? Object.assign({}, app.resourceLimits)
            : state.resourceLimits || null;
        state.startupReadiness = app.startupReadiness || null;
        state.startupStatus = null;
        state.startupLoaded = false;
        state.startupDegraded = false;
        state.startupPhase = 'restarting';
        state.lifecycleState = state.isBackground ? 'background' : 'active';
        state.lifecycleReason = options && options.automatic ? 'automatic-restart' : 'manual-restart';
        state.launchTime = currentTime();

        var root = getAppRoot(record.instanceId);
        var frame = createRuntimeFrame(record, state);
        if (!root || !frame) return false;

        host.setupMessageBridge(frame, record.instanceId, root);
        installFrameHooks(frame, record.instanceId);
        if (!state.isBackground) host.setupDropZone(root, frame, record.instanceId);
        frame._appHostLifecycleLoadHandler = function () {
            var currentState = resolveHostState(record.instanceId);
            if (!currentState || currentState.startupLoaded !== true || frame.src === 'about:blank') return;
            try { host.clearStartupShell(record.instanceId); } catch (_) {}
            try { host.pushStartupStatus(record.instanceId); } catch (_) {}
            try { host.refreshStartupState(record.instanceId); } catch (_) {}
            try {
                host.syncPanelLifecycle(root, 'iframe-load', currentState.isBackground ? 'background' : undefined);
            } catch (_) {}
            try {
                host.sendOwnership(record.instanceId, currentState.isBackground ? 'background-iframe-load' : 'iframe-load');
            } catch (_) {}
            markRuntimeLoaded(record.instanceId);
        };
        frame.addEventListener('load', frame._appHostLifecycleLoadHandler);
        if (!state.isBackground) {
            frame._vellumSurfaceFocusHandler = function () {
                try { host.claimSurface(record.instanceId, 'local-overlay', 'app-iframe-focus'); } catch (_) {}
            };
            frame.addEventListener('focus', frame._vellumSurfaceFocusHandler);
        }

        try { host.registerIntents(record.instanceId, app); } catch (_) {}
        if (health) {
            try { health.setInstanceState(record.instanceId, state.lifecycleState); } catch (_) {}
            try { health.enableHeartbeat(record.instanceId, false); } catch (_) {}
        }
        host.startStartupGate(record.instanceId, app);
        return { started: true, awaitLoad: true };
    }

    async function performStop(record, detail) {
        if (typeof host.stopRuntime === 'function') {
            return (await Promise.resolve(host.stopRuntime(record.instanceId, detail, record))) !== false;
        }
        return stopRuntimeBuiltIn(record, detail);
    }

    async function performRestart(record, options) {
        if (typeof host.restartRuntime === 'function') {
            return Promise.resolve(host.restartRuntime(record.instanceId, options || {}, record));
        }
        return restartRuntimeBuiltIn(record, options || {});
    }

    function restartDelayFor(faultCount) {
        var delays = Array.isArray(settings.restartDelaysMs) && settings.restartDelaysMs.length
            ? settings.restartDelaysMs : [1000];
        return positiveNumber(delays[Math.min(Math.max(0, faultCount - 1), delays.length - 1)], 1000, 0);
    }

    async function isolate(record, signal) {
        if (!record || ['stopping', 'stopped', 'restart-pending', 'quarantined'].indexOf(record.state) !== -1) return false;
        var now = currentTime();
        var history = historyFor(record.appId);
        history.faultTimes.push(now);
        pruneHistory(history);
        history.lastFaultAt = now;
        history.reason = cleanText(signal && (signal.detail || signal.message || signal.kind), 240);
        var quarantine = history.faultTimes.length >= settings.maxFaults;
        if (quarantine) history.quarantined = true;

        cancelRecordTimers(record);
        record.state = 'stopping';
        record.reason = cleanText(signal && signal.kind || 'app-fault', 80);
        record.detail = cleanText(signal && (signal.detail || signal.message) || 'The app stopped responding.', 320);
        record.stoppedAt = now;
        record.restartAt = 0;
        emitState(record, 'isolation-started');

        var stopped = false;
        try {
            stopped = await performStop(record, {
                reason: record.reason,
                detail: record.detail,
                signal: signal || {}
            });
        } catch (error) {
            record.detail = cleanText(error && error.message || error || 'Could not stop app runtime', 320);
        }
        if (!stopped) {
            record.state = 'running';
            emitState(record, 'isolation-failed');
            return false;
        }

        try {
            host.log('app-isolated', record.name + ' was isolated', {
                appId: record.appId,
                instanceId: record.instanceId,
                reason: record.reason,
                faultCount: history.faultTimes.length,
                quarantined: quarantine
            });
        } catch (_) {}

        if (quarantine) {
            record.state = 'quarantined';
            record.detail = record.detail || 'Automatic restart was stopped after repeated failures.';
            emitState(record, 'app-quarantined');
            try { host.notify(record.name + ' was stopped after repeated crashes.'); } catch (_) {}
            return true;
        }
        if (signal && signal.autoRestart === false) {
            record.state = 'stopped';
            emitState(record, 'app-stopped');
            return true;
        }

        var delay = restartDelayFor(history.faultTimes.length);
        record.state = 'restart-pending';
        record.restartAt = now + delay;
        emitState(record, 'automatic-restart-scheduled');
        record.restartTimer = host.setTimer(function () {
            record.restartTimer = null;
            restart(record.instanceId, { automatic: true, safeMode: false, preserveFaults: true });
        }, delay);
        return true;
    }

    function reportSignal(instanceId, signal) {
        var record = ensureRecord(instanceId);
        if (!record) return Promise.resolve(false);
        var source = Object.assign({
            kind: 'app-fault',
            detail: 'The app failed a health check.',
            autoRestart: true
        }, signal || {});
        return isolate(record, source);
    }

    async function stop(instanceId, options) {
        var record = ensureRecord(instanceId);
        if (!record) return false;
        cancelRecordTimers(record);
        record.state = 'stopping';
        record.reason = cleanText(options && options.reason || 'stopped-by-user', 80);
        record.detail = cleanText(options && options.detail || 'The app was stopped by the user.', 320);
        record.stoppedAt = currentTime();
        record.restartAt = 0;
        emitState(record, 'manual-stop-started');
        var stopped = false;
        try { stopped = await performStop(record, { reason: record.reason, manual: true }); } catch (_) { stopped = false; }
        record.state = stopped ? 'stopped' : 'running';
        emitState(record, stopped ? 'manual-stop-complete' : 'manual-stop-failed');
        return stopped;
    }

    async function restart(instanceId, options) {
        var record = ensureRecord(instanceId);
        if (!record) return false;
        var source = options || {};
        var automatic = source.automatic === true;
        if (!automatic) {
            var history = historyFor(record.appId);
            history.faultTimes = [];
            history.quarantined = false;
            history.reason = '';
        }
        cancelRecordTimers(record);
        record.state = 'restarting';
        record.reason = automatic ? 'automatic-restart' : 'manual-restart';
        record.detail = automatic ? 'Restarting the isolated app runtime.' : 'Restarting the app runtime.';
        record.restartAt = 0;
        record.safeMode = !!source.safeMode;
        emitState(record, 'restart-started');

        if (health) {
            try {
                health.recordRecovery(
                    record.instanceId,
                    source.safeMode ? 'safe-mode' : (automatic ? 'automatic-restart' : 'restart')
                );
            } catch (_) {}
        }

        var result = false;
        try { result = await performRestart(record, source); } catch (error) {
            record.detail = cleanText(error && error.message || error || 'App restart failed', 320);
            result = false;
        }
        if (!result) {
            var failedHistory = historyFor(record.appId);
            failedHistory.faultTimes.push(currentTime());
            pruneHistory(failedHistory);
            failedHistory.quarantined = failedHistory.faultTimes.length >= settings.maxFaults;
            record.state = failedHistory.quarantined ? 'quarantined' : 'stopped';
            record.reason = 'restart-failed';
            record.detail = record.detail || 'The app runtime could not be restarted.';
            emitState(record, 'restart-failed');
            return false;
        }
        if (!(result && typeof result === 'object' && result.awaitLoad === true)) {
            markRuntimeLoaded(record.instanceId);
        }
        return true;
    }

    function markRuntimeLoaded(instanceId) {
        var record = ensureRecord(instanceId);
        if (!record) return false;
        record.state = 'running';
        record.reason = '';
        record.detail = '';
        record.stoppedAt = 0;
        record.restartAt = 0;
        record.runtimeLoadedAt = currentTime();
        record.pressureSamples = 0;
        record.longTasks = [];
        if (health) {
            try { health.noteActivity(record.instanceId); } catch (_) {}
        }
        emitState(record, 'runtime-loaded');
        return true;
    }

    function resourceLimitsFor(record) {
        var limits = record.resourceLimits || {};
        return {
            memoryBytes: positiveNumber(
                limits.memoryBytes,
                positiveNumber(limits.memoryMb, settings.defaultMemoryLimitBytes / MB, 1) * MB,
                1
            ),
            canvasBytes: positiveNumber(
                limits.canvasBytes,
                positiveNumber(limits.canvasMb, settings.defaultCanvasLimitBytes / MB, 1) * MB,
                1
            ),
            domNodes: positiveNumber(limits.domNodes, settings.defaultDomNodeLimit, 1)
        };
    }

    function sampleFrameResources(record) {
        var frame = getAppFrame(record.instanceId);
        if (!frame) return null;
        try {
            var document = frame.contentDocument;
            if (!document || !document.documentElement) return null;
            var elements = document.getElementsByTagName('*');
            var domNodes = elements.length + 1;
            var canvasBytes = 0;
            var imageCount = 0;
            for (var index = 0; index < elements.length; index += 1) {
                var element = elements[index];
                var tag = element && element.tagName ? element.tagName.toLowerCase() : '';
                if (tag === 'canvas') canvasBytes += (Number(element.width) || 0) * (Number(element.height) || 0) * 4;
                else if (tag === 'img') imageCount += 1;
            }
            return {
                estimatedMemoryBytes: domNodes * 1536 + canvasBytes + imageCount * 12288,
                canvasBytes: canvasBytes,
                domNodes: domNodes
            };
        } catch (_) {
            return null;
        }
    }

    function applyResourceSample(record, sample, source) {
        if (!record || !sample) return false;
        var limits = resourceLimitsFor(record);
        record.resource.estimatedMemoryBytes = Math.max(0, finiteNumber(
            sample.estimatedMemoryBytes != null ? sample.estimatedMemoryBytes : sample.memoryBytes,
            record.resource.estimatedMemoryBytes
        ));
        record.resource.canvasBytes = Math.max(0, finiteNumber(sample.canvasBytes, record.resource.canvasBytes));
        record.resource.domNodes = Math.max(0, finiteNumber(sample.domNodes, record.resource.domNodes));
        record.resource.sampledAt = currentTime();
        syncHostState(record);

        var reasons = [];
        if (record.resource.estimatedMemoryBytes > limits.memoryBytes) reasons.push('managed memory');
        if (record.resource.canvasBytes > limits.canvasBytes) reasons.push('canvas allocation');
        if (record.resource.domNodes > limits.domNodes) reasons.push('DOM size');
        if (!reasons.length) {
            record.pressureSamples = 0;
            return false;
        }
        record.pressureSamples += 1;
        if (record.pressureSamples < settings.memorySamplesBeforeStop) return false;
        record.pressureSamples = 0;
        var detail = 'App-specific resource limit exceeded: ' + reasons.join(', ') + '.';
        if (health) {
            try {
                health.reportAppError(record.instanceId, {
                    kind: 'app-memory-pressure',
                    message: detail,
                    severity: 'error',
                    fatal: false,
                    evidence: { source: source || 'host-sample' }
                });
            } catch (_) {}
        }
        reportSignal(record.instanceId, { kind: 'app-memory-pressure', detail: detail });
        return true;
    }

    function reportResource(instanceId, sample) {
        var record = ensureRecord(instanceId);
        if (!record) return false;
        return applyResourceSample(record, sample || {}, 'app-report');
    }

    function reportLongTask(instanceId, duration, input) {
        var record = ensureRecord(instanceId);
        if (!record || record.state !== 'running') return false;
        var hostState = resolveHostState(record.instanceId);
        var lifecycleState = normalizeState(hostState && hostState.lifecycleState || 'active');
        if (lifecycleState === 'suspended' || lifecycleState === 'disposed') return false;
        duration = Math.max(0, finiteNumber(duration, 0));
        if (!duration) return false;
        var now = currentTime();
        // Observer delivery can be delayed or buffered across a runtime reload.
        // Attribute the work to when it ran, not when the callback was delivered.
        var startedAt = finiteNumber(input && input.startedAt, now);
        var endedAt = Math.min(now, startedAt + duration);
        if (startedAt < record.runtimeLoadedAt + settings.longTaskStartupGraceMs
            || startedAt > now || now - endedAt > settings.longTaskWindowMs) return false;
        record.longTasks = record.longTasks.filter(function (entry) {
            return now - entry.time <= settings.longTaskWindowMs;
        });
        record.longTasks.push({ time: endedAt, duration: duration });
        var burst = record.longTasks.filter(function (entry) { return entry.duration >= settings.longTaskBurstMs; });
        var criticalBurst = record.longTasks.filter(function (entry) { return entry.duration >= settings.longTaskCriticalMs; });
        if (duration >= settings.longTaskCriticalMs) {
            if (criticalBurst.length < settings.longTaskCriticalCount) return false;
        } else if (burst.length < settings.longTaskBurstCount) {
            return false;
        }
        var detail = duration >= settings.longTaskCriticalMs
            ? 'The app blocked the browser main thread for ' + Math.round(duration) + ' ms.'
            : 'The app repeatedly blocked the browser main thread.';
        if (health) {
            try {
                health.reportAppError(record.instanceId, {
                    kind: 'app-main-thread-stall',
                    message: detail,
                    severity: 'critical',
                    fatal: true,
                    evidence: { longTaskMs: Math.round(duration), startedAt: startedAt, endedAt: endedAt }
                });
            } catch (_) {}
        }
        reportSignal(record.instanceId, {
            kind: 'app-main-thread-stall',
            detail: detail,
            source: input && input.source || 'longtask'
        });
        return true;
    }

    function resolveLongTaskInstance(entry) {
        var attribution = entry && Array.isArray(entry.attribution) ? entry.attribution : [];
        var candidates = [];
        attribution.forEach(function (item) {
            candidates.push({
                id: cleanText(item && item.containerId, 180),
                name: cleanText(item && item.containerName, 180),
                src: cleanText(item && item.containerSrc, 500)
            });
        });
        if (!candidates.length) return '';
        var resolved = '';
        records.forEach(function (record) {
            if (resolved) return;
            var frame = getAppFrame(record.instanceId);
            if (!frame) return;
            var frameId = String(frame.id || '');
            var frameName = String(frame.name || '');
            var frameSrc = String(frame.src || '');
            if (candidates.some(function (candidate) {
                return (candidate.id && candidate.id === frameId)
                    || (candidate.name && candidate.name === frameName)
                    || (candidate.src && frameSrc && candidate.src === frameSrc);
            })) {
                resolved = record.instanceId;
            }
        });
        return resolved;
    }

    function startLongTaskObserver() {
        if (longTaskObserver || typeof global.PerformanceObserver !== 'function') return;
        try {
            longTaskObserver = new global.PerformanceObserver(function (list) {
                if (!host.isForeground()) return;
                list.getEntries().forEach(function (entry) {
                    var instanceId = resolveLongTaskInstance(entry);
                    var timeOrigin = global.performance && Number(global.performance.timeOrigin);
                    if (instanceId) reportLongTask(instanceId, entry.duration, {
                        source: 'performance-observer',
                        startedAt: timeOrigin > 0 && isFinite(Number(entry.startTime))
                            ? timeOrigin + Number(entry.startTime) : currentTime() - Number(entry.duration || 0)
                    });
                });
            });
            longTaskObserver.observe({ type: 'longtask', buffered: true });
        } catch (_) {
            longTaskObserver = null;
        }
    }

    function stopLongTaskObserver() {
        if (!longTaskObserver) return;
        try { longTaskObserver.disconnect(); } catch (_) {}
        longTaskObserver = null;
    }

    function evaluateHealth(instanceId) {
        var record = ensureRecord(instanceId);
        if (!record || !health || !host.isForeground()) return false;
        var snapshot;
        try { snapshot = health.getSnapshot(); } catch (_) { return false; }
        var globalHealth = snapshot && snapshot.global || {};
        if (globalHealth.attribution === 'vellumos' && ['constrained', 'degraded'].indexOf(globalHealth.status) !== -1) {
            return false;
        }
        var incidents = snapshot && Array.isArray(snapshot.incidents) ? snapshot.incidents : [];
        var candidates = incidents.filter(function (incident) {
            return incident && incident.status === 'active'
                && incident.instanceId === record.instanceId
                && incident.attribution === 'app';
        }).sort(function (left, right) {
            return (Number(right.lastSeenAt) || 0) - (Number(left.lastSeenAt) || 0);
        });
        var candidate = candidates.find(function (incident) {
            // Heartbeats run on the app/browser thread. A late response can be
            // caused by a frozen tab or a delayed host timer and is not enough
            // evidence to destroy a live runtime.
            if (incident.kind === 'app-unresponsive') return false;
            if (incident.severity === 'critical') return true;
            var localErrors = Number(incident.evidence && incident.evidence.localErrorsInWindow) || 0;
            return localErrors >= settings.runtimeErrorThreshold
                && ['app-runtime-error', 'app-unhandled-rejection'].indexOf(incident.kind) !== -1;
        });
        if (!candidate) return false;
        var handledKey = String(candidate.id || candidate.kind) + ':' + String(candidate.occurrences || 1);
        if (record.handledIncidents.has(handledKey)) return false;
        record.handledIncidents.add(handledKey);
        if (record.handledIncidents.size > 40) {
            record.handledIncidents = new Set(Array.from(record.handledIncidents).slice(-20));
        }
        reportSignal(record.instanceId, {
            kind: candidate.kind || 'app-health-fault',
            detail: candidate.summary || candidate.message || 'The app failed a health check.',
            incidentId: candidate.id || ''
        });
        return true;
    }

    function scheduleHealthEvaluation(instanceId) {
        var record = ensureRecord(instanceId);
        if (!record || record.healthTimer) return;
        record.healthTimer = host.setTimer(function () {
            record.healthTimer = null;
            evaluateHealth(record.instanceId);
        }, settings.healthEvaluationDelayMs);
    }

    function onHealthChanged(event) {
        if (!event || !event.instanceId) return;
        if (event.reason !== 'incident-created' && event.reason !== 'incident-updated') return;
        scheduleHealthEvaluation(event.instanceId);
    }

    function monitorNow() {
        records.forEach(function (record) {
            pruneHistory(historyFor(record.appId));
            if (record.state !== 'running') return;
            var sample = sampleFrameResources(record);
            if (sample) applyResourceSample(record, sample, 'host-sample');
        });
        return getSnapshot();
    }

    function startMonitor() {
        if (monitorTimer || settings.monitorIntervalMs <= 0) return;
        monitorTimer = host.setRepeatingTimer(monitorNow, settings.monitorIntervalMs);
    }

    function stopMonitor() {
        if (!monitorTimer) return;
        try { host.clearRepeatingTimer(monitorTimer); } catch (_) {}
        monitorTimer = null;
    }

    function reportFrameHealthSignal(instanceId, input) {
        var source = input || {};
        if (health) {
            try { health.reportAppError(instanceId, source); } catch (_) {}
        } else if (source.fatal === true) {
            reportSignal(instanceId, {
                kind: source.kind || 'app-crash',
                detail: source.message || 'The app crashed.'
            });
        }
    }

    function attachWindowTarget(targetWindow, instanceId) {
        if (!targetWindow || !instanceId) return false;
        try {
            var hook = targetWindow.__vellumAppHealthHook;
            if (hook && typeof hook === 'object') {
                hook.instanceId = instanceId;
                if (health) health.enableHeartbeat(instanceId, true);
                return true;
            }
            hook = { instanceId: instanceId };
            targetWindow.__vellumAppHealthHook = hook;
            hook.errorHandler = function (event) {
                try { event.__vellumAppHealthHandled = true; } catch (_) {}
                var resourceTarget = event && event.target && event.target !== targetWindow ? event.target : null;
                var resourceUrl = resourceTarget && (resourceTarget.currentSrc || resourceTarget.src || resourceTarget.href) || '';
                reportFrameHealthSignal(hook.instanceId, {
                    kind: resourceTarget ? 'app-resource-error' : 'app-runtime-error',
                    message: event && event.message || resourceUrl || 'App resource failed to load',
                    source: event && event.filename || resourceUrl,
                    severity: 'warning',
                    fatal: false
                });
            };
            hook.rejectionHandler = function (event) {
                try { event.__vellumAppHealthHandled = true; } catch (_) {}
                var reason = event && event.reason;
                reportFrameHealthSignal(hook.instanceId, {
                    kind: 'app-unhandled-rejection',
                    message: reason && reason.message || String(reason || 'Unhandled app promise rejection'),
                    source: 'promise',
                    severity: 'warning'
                });
            };
            hook.messageHandler = function (event) {
                var data = event && event.data;
                if (!data || data.type !== 'coc-host-health-ping' || !event.source) return;
                try {
                    event.source.postMessage({
                        type: 'coc-app-health-pong',
                        timestamp: data.timestamp || currentTime()
                    }, '*');
                } catch (_) {}
            };
            targetWindow.addEventListener('error', hook.errorHandler, true);
            targetWindow.addEventListener('unhandledrejection', hook.rejectionHandler);
            targetWindow.addEventListener('message', hook.messageHandler);
            if (health) health.enableHeartbeat(instanceId, true);
            return true;
        } catch (_) {
            if (health) {
                try { health.enableHeartbeat(instanceId, false); } catch (_) {}
            }
            return false;
        }
    }

    function detachWindowTarget(targetWindow) {
        if (!targetWindow) return false;
        try {
            var hook = targetWindow.__vellumAppHealthHook;
            if (!hook || typeof hook !== 'object') return false;
            if (hook.errorHandler) targetWindow.removeEventListener('error', hook.errorHandler, true);
            if (hook.rejectionHandler) targetWindow.removeEventListener('unhandledrejection', hook.rejectionHandler);
            if (hook.messageHandler) targetWindow.removeEventListener('message', hook.messageHandler);
            delete targetWindow.__vellumAppHealthHook;
            return true;
        } catch (_) {
            return false;
        }
    }

    function installFrameHooks(frame, instanceId) {
        if (!frame || !instanceId) return;
        frame._vellumHealthInstanceId = instanceId;
        if (!frame._vellumHealthHooksInstalled) {
            frame._vellumHealthHooksInstalled = true;
            frame._vellumHealthErrorHandler = function () {
                reportFrameHealthSignal(frame._vellumHealthInstanceId, {
                    kind: 'app-frame-error',
                    message: 'App frame failed to load',
                    severity: 'error',
                    fatal: true
                });
            };
            frame._vellumHealthLoadHandler = function () {
                if (health) health.noteActivity(frame._vellumHealthInstanceId);
                var attached = attachWindowTarget(frame.contentWindow, frame._vellumHealthInstanceId);
                if (health && !attached) health.enableHeartbeat(frame._vellumHealthInstanceId, false);
            };
            frame.addEventListener('error', frame._vellumHealthErrorHandler);
            frame.addEventListener('load', frame._vellumHealthLoadHandler);
        }
        attachWindowTarget(frame.contentWindow, instanceId);
    }

    function detachFrameHooks(frame) {
        if (!frame) return;
        detachWindowTarget(frame.contentWindow);
        if (frame._vellumHealthErrorHandler) {
            frame.removeEventListener('error', frame._vellumHealthErrorHandler);
            frame._vellumHealthErrorHandler = null;
        }
        if (frame._vellumHealthLoadHandler) {
            frame.removeEventListener('load', frame._vellumHealthLoadHandler);
            frame._vellumHealthLoadHandler = null;
        }
        frame._vellumHealthHooksInstalled = false;
        frame._vellumHealthInstanceId = '';
    }

    function registerInstance(instanceId, info) {
        var record = ensureRecord(instanceId, info);
        if (!record) return null;
        record.state = normalizeState(info && info.crashIsolationState || 'running');
        record.runtimeLoadedAt = currentTime();
        emitState(record, 'instance-registered');
        return recordSnapshot(record);
    }

    function unregisterInstance(instanceId) {
        var id = String(instanceId || '');
        var record = records.get(id);
        if (!record) return false;
        cancelRecordTimers(record);
        records.delete(id);
        return true;
    }

    function getInstanceState(instanceId) {
        return recordSnapshot(records.get(String(instanceId || '')));
    }

    function getSnapshot() {
        return {
            version: VERSION,
            capturedAt: currentTime(),
            instances: Array.from(records.values()).map(recordSnapshot),
            totals: {
                running: Array.from(records.values()).filter(function (record) { return record.state === 'running'; }).length,
                stopped: Array.from(records.values()).filter(function (record) {
                    return ['stopped', 'restart-pending', 'restarting'].indexOf(record.state) !== -1;
                }).length,
                quarantined: Array.from(records.values()).filter(function (record) { return record.state === 'quarantined'; }).length
            }
        };
    }

    function decorateTaskManagerHealth(row, snapshot) {
        if (!row || !row.isolationState || row.isolationState === 'running') return row;
        var status = row.isolationState === 'quarantined'
            ? 'crashed'
            : row.isolationState === 'restart-pending'
            ? 'restart-pending'
            : row.isolationState === 'restarting' || row.isolationState === 'stopping'
            ? 'restarting'
            : 'stopped';
        row.healthStatus = status;
        row.healthAttribution = row.isolationState === 'quarantined' ? 'app' : 'user';
        row.healthConfidence = 'high';
        row.healthSummary = row.isolationReason || status;
        row.healthDetail = row.healthSummary + ' Faults in restart window: ' + row.isolationFaultCount + '.';
        var instances = snapshot && snapshot.health && Array.isArray(snapshot.health.instances)
            ? snapshot.health.instances : [];
        var healthInstance = instances.find(function (item) { return item.instanceId === row.id; });
        if (healthInstance) {
            healthInstance.status = status;
            healthInstance.attribution = row.healthAttribution;
            healthInstance.confidence = 'high';
            healthInstance.summary = row.healthSummary;
            healthInstance.isolationState = row.isolationState;
            healthInstance.isolationFaultCount = row.isolationFaultCount;
        }
        return row;
    }

    function configure(options) {
        var source = options || {};
        if (source.host && typeof source.host === 'object') {
            if (source.host.instances && typeof source.host.instances.get === 'function') host.instances = source.host.instances;
            Object.keys(host).forEach(function (key) {
                if (typeof source.host[key] === 'function' || (key === 'stopRuntime' || key === 'restartRuntime')) {
                    if (source.host[key] !== undefined) host[key] = source.host[key];
                }
            });
        }
        if (source.settings && typeof source.settings === 'object') {
            Object.keys(settings).forEach(function (key) {
                if (source.settings[key] !== undefined) settings[key] = source.settings[key];
            });
        }
        health = source.health || health || global.VellumHealth || null;
        if (healthUnsubscribe) {
            try { healthUnsubscribe(); } catch (_) {}
            healthUnsubscribe = null;
        }
        if (health && typeof health.onChange === 'function') healthUnsubscribe = health.onChange(onHealthChanged);
        var listed = [];
        try { listed = host.listInstances() || []; } catch (_) { listed = []; }
        if (Array.isArray(listed)) {
            listed.forEach(function (item) {
                if (item && item.instanceId) registerInstance(item.instanceId, item);
            });
        }
        configured = true;
        if (source.monitor !== false) startMonitor();
        if (source.observeLongTasks !== false) startLongTaskObserver();
        return api;
    }

    function resetForTests() {
        stopMonitor();
        stopLongTaskObserver();
        if (healthUnsubscribe) {
            try { healthUnsubscribe(); } catch (_) {}
            healthUnsubscribe = null;
        }
        records.forEach(cancelRecordTimers);
        records.clear();
        histories.clear();
        health = null;
        configured = false;
    }

    var api = {
        version: VERSION,
        configure: configure,
        registerInstance: registerInstance,
        unregisterInstance: unregisterInstance,
        reportSignal: reportSignal,
        reportResource: reportResource,
        reportLongTask: reportLongTask,
        stop: stop,
        restart: restart,
        markRuntimeLoaded: markRuntimeLoaded,
        evaluateHealth: evaluateHealth,
        monitorNow: monitorNow,
        getInstanceState: getInstanceState,
        getSnapshot: getSnapshot,
        decorateTaskManagerHealth: decorateTaskManagerHealth,
        reportFrameHealthSignal: reportFrameHealthSignal,
        attachWindowTarget: attachWindowTarget,
        detachWindowTarget: detachWindowTarget,
        installFrameHooks: installFrameHooks,
        detachFrameHooks: detachFrameHooks,
        resetForTests: resetForTests,
        isConfigured: function () { return configured; }
    };

    global.VellumAppCrashIsolation = Object.freeze(api);
})(typeof window !== 'undefined' ? window : self);
