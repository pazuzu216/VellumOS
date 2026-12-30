(function (global) {
    'use strict';

    if (!global || (global.VellumResumeCoordinator && global.VellumResumeCoordinator.version)) return;

    var VERSION = '1.0.0';
    var DEFAULT_HEARTBEAT_MS = 5000;
    var DEFAULT_GAP_THRESHOLD_MS = 12000;
    var DEFAULT_CLOCK_JUMP_MS = 2000;
    var DEFAULT_COALESCE_MS = 80;
    var DEFAULT_COOLDOWN_MS = 500;
    var DEFAULT_HOOK_TIMEOUT_MS = 12000;
    var HISTORY_LIMIT = 40;

    var hooks = new Map();
    var subscribers = [];
    var history = [];
    var sequence = 0;
    var heartbeatTimer = 0;
    var coalesceTimer = 0;
    var activePromise = null;
    var activeDetail = null;
    var pendingReasons = [];
    var pendingEvidence = [];
    var pendingWaiters = [];
    var lastResult = null;
    var installed = false;
    var connectionTarget = null;
    var listeners = [];

    var adapters = {
        wallNow: function () { return Date.now(); },
        monotonicNow: function () {
            try {
                if (global.performance && typeof global.performance.now === 'function') {
                    return global.performance.now();
                }
            } catch (_) {}
            return Date.now();
        },
        setTimer: function (callback, delay) { return global.setTimeout(callback, delay); },
        clearTimer: function (id) { global.clearTimeout(id); },
        setRepeatingTimer: function (callback, delay) { return global.setInterval(callback, delay); },
        clearRepeatingTimer: function (id) { global.clearInterval(id); }
    };

    var settings = {
        heartbeatMs: DEFAULT_HEARTBEAT_MS,
        gapThresholdMs: DEFAULT_GAP_THRESHOLD_MS,
        clockJumpMs: DEFAULT_CLOCK_JUMP_MS,
        coalesceMs: DEFAULT_COALESCE_MS,
        cooldownMs: DEFAULT_COOLDOWN_MS,
        hookTimeoutMs: DEFAULT_HOOK_TIMEOUT_MS
    };

    var state = {
        phase: 'monitoring',
        lastWallAt: 0,
        lastMonotonicAt: 0,
        hiddenAt: 0,
        frozenAt: 0,
        offlineAt: 0,
        lastResumeAt: 0,
        lastResumeMonotonicAt: 0,
        lastResumeId: '',
        lastResumeReason: '',
        lastGapMs: 0,
        lastClockJumpMs: 0,
        resumeCount: 0,
        suppressedCount: 0,
        appNotifications: 0
    };

    function finiteNumber(value, fallback) {
        value = Number(value);
        return isFinite(value) ? value : fallback;
    }

    function positiveNumber(value, fallback, minimum) {
        value = finiteNumber(value, fallback);
        minimum = finiteNumber(minimum, 0);
        return value >= minimum ? value : fallback;
    }

    function cleanText(value, maxLength) {
        return String(value == null ? '' : value)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, maxLength || 240);
    }

    function clone(value) {
        try { return JSON.parse(JSON.stringify(value)); }
        catch (_) { return null; }
    }

    function addHistory(type, details) {
        history.push({
            at: adapters.wallNow(),
            type: cleanText(type || 'event', 80),
            details: clone(details) || {}
        });
        if (history.length > HISTORY_LIMIT) {
            history.splice(0, history.length - HISTORY_LIMIT);
        }
    }

    function addReason(reason, evidence) {
        var normalized = cleanText(reason || 'resume', 100) || 'resume';
        var normalizedEvidence = evidence && typeof evidence === 'object' ? clone(evidence) : null;
        if (activeDetail) {
            if (activeDetail.reasons.indexOf(normalized) === -1) activeDetail.reasons.push(normalized);
            if (normalizedEvidence) {
                activeDetail.evidence.push({ reason: normalized, details: normalizedEvidence });
            }
            return;
        }
        if (pendingReasons.indexOf(normalized) === -1) pendingReasons.push(normalized);
        if (normalizedEvidence) {
            pendingEvidence.push({ reason: normalized, details: normalizedEvidence });
        }
    }

    function dispatch(type, detail) {
        try {
            if (typeof global.CustomEvent === 'function' && typeof global.dispatchEvent === 'function') {
                global.dispatchEvent(new global.CustomEvent(type, { detail: detail }));
            }
        } catch (_) {}
    }

    function notifySubscribers(detail) {
        subscribers.slice().forEach(function (subscriber) {
            try { subscriber(detail); } catch (_) {}
        });
    }

    function withTimeout(value, timeoutMs, label) {
        return new Promise(function (resolve) {
            var settled = false;
            var timer = adapters.setTimer(function () {
                if (settled) return;
                settled = true;
                resolve({
                    status: 'timeout',
                    message: cleanText(label || 'Resume hook', 100) + ' timed out.'
                });
            }, timeoutMs);
            Promise.resolve(value).then(function (result) {
                if (settled) return;
                settled = true;
                adapters.clearTimer(timer);
                resolve(result === undefined ? { status: 'ok' } : result);
            }).catch(function (error) {
                if (settled) return;
                settled = true;
                adapters.clearTimer(timer);
                resolve({
                    status: 'error',
                    message: cleanText(error && error.message || error || 'Resume hook failed.', 400)
                });
            });
        });
    }

    function registerHook(name, callback, options) {
        name = cleanText(name, 80);
        if (!name) throw new TypeError('Resume hook name is required');
        if (typeof callback !== 'function') throw new TypeError('Resume hook callback is required');
        options = options || {};
        hooks.set(name, {
            name: name,
            callback: callback,
            priority: finiteNumber(options.priority, 100),
            timeoutMs: positiveNumber(options.timeoutMs, settings.hookTimeoutMs, 50)
        });
        return function () { hooks.delete(name); };
    }

    function runHooks(detail) {
        var ordered = Array.from(hooks.values()).sort(function (a, b) {
            return a.priority - b.priority || a.name.localeCompare(b.name);
        });
        var results = [];
        return ordered.reduce(function (chain, hook) {
            return chain.then(function () {
                var startedAt = adapters.wallNow();
                var value;
                try {
                    value = hook.callback(detail);
                } catch (error) {
                    value = Promise.reject(error);
                }
                return withTimeout(value, hook.timeoutMs, hook.name).then(function (result) {
                    results.push({
                        name: hook.name,
                        status: cleanText(result && result.status || 'ok', 40) || 'ok',
                        message: cleanText(result && result.message || '', 400),
                        durationMs: Math.max(0, adapters.wallNow() - startedAt),
                        details: result && result.details && typeof result.details === 'object'
                            ? clone(result.details)
                            : null
                    });
                });
            });
        }, Promise.resolve()).then(function () { return results; });
    }

    function appInstanceId(frame) {
        var node = frame;
        while (node && node !== global.document) {
            if (node.getAttribute) {
                var value = node.getAttribute('data-instance-id');
                if (value) return cleanText(value, 140);
            }
            node = node.parentNode;
        }
        return '';
    }

    function notifyAppSurfaces(detail) {
        if (!global.document || typeof global.document.querySelectorAll !== 'function') return 0;
        var targets = new Set();
        var count = 0;
        Array.prototype.forEach.call(global.document.querySelectorAll('.app-host-frame'), function (frame) {
            if (!frame) return;
            var target = frame._popoutWindow && !frame._popoutWindow.closed
                ? frame._popoutWindow
                : frame.contentWindow;
            if (!target || targets.has(target)) return;
            targets.add(target);
            try {
                target.postMessage({
                    type: 'coc-host-resume',
                    version: VERSION,
                    resumeId: detail.id,
                    sequence: detail.sequence,
                    reasons: detail.reasons.slice(),
                    evidence: detail.evidence.slice(),
                    startedAt: detail.startedAt,
                    completedAt: detail.completedAt,
                    instanceId: appInstanceId(frame)
                }, '*');
                count += 1;
            } catch (_) {}
        });
        state.appNotifications += count;
        return count;
    }

    function makeResumeId() {
        var instanceId = '';
        try {
            if (global.VellumInstanceCoordinator &&
                typeof global.VellumInstanceCoordinator.getInstanceId === 'function') {
                instanceId = cleanText(global.VellumInstanceCoordinator.getInstanceId(), 80);
            }
        } catch (_) {}
        return (instanceId || 'vellum') + '-resume-' + sequence.toString(36);
    }

    function resolveWaiters(result) {
        var waiters = pendingWaiters.slice();
        pendingWaiters = [];
        waiters.forEach(function (waiter) {
            try { waiter.resolve(result); } catch (_) {}
        });
    }

    function beginResume() {
        coalesceTimer = 0;
        if (activePromise) return activePromise;
        if (!pendingReasons.length) return Promise.resolve(lastResult);

        var now = adapters.wallNow();
        var monotonicNow = adapters.monotonicNow();
        var force = pendingEvidence.some(function (item) {
            return item && item.details && item.details.force === true;
        });
        var sinceLastResume = monotonicNow - state.lastResumeMonotonicAt;
        if (!force && state.lastResumeMonotonicAt && sinceLastResume >= 0 &&
            sinceLastResume < settings.cooldownMs) {
            state.suppressedCount += 1;
            var suppressed = Object.assign({}, lastResult || {}, {
                suppressed: true,
                suppressedReasons: pendingReasons.slice()
            });
            pendingReasons = [];
            pendingEvidence = [];
            resolveWaiters(suppressed);
            return Promise.resolve(suppressed);
        }

        sequence += 1;
        activeDetail = {
            id: makeResumeId(),
            sequence: sequence,
            reasons: pendingReasons.slice(),
            evidence: pendingEvidence.slice(),
            startedAt: now,
            completedAt: 0,
            hookResults: [],
            appNotifications: 0
        };
        pendingReasons = [];
        pendingEvidence = [];
        state.phase = 'resuming';
        state.lastResumeId = activeDetail.id;
        state.lastResumeReason = activeDetail.reasons.join(', ');
        addHistory('resume-start', activeDetail);
        dispatch('vellum-resume-start', activeDetail);
        notifySubscribers({ phase: 'start', resume: clone(activeDetail), snapshot: getSnapshot() });

        activePromise = runHooks(activeDetail).then(function (hookResults) {
            activeDetail.hookResults = hookResults;
            activeDetail.completedAt = adapters.wallNow();
            activeDetail.appNotifications = notifyAppSurfaces(activeDetail);
            state.phase = 'monitoring';
            state.lastResumeAt = activeDetail.completedAt;
            state.lastResumeMonotonicAt = adapters.monotonicNow();
            state.resumeCount += 1;
            lastResult = clone(activeDetail);
            addHistory('resume-complete', lastResult);
            dispatch('vellum-resume-complete', lastResult);
            notifySubscribers({ phase: 'complete', resume: clone(lastResult), snapshot: getSnapshot() });
            return lastResult;
        }).catch(function (error) {
            activeDetail.completedAt = adapters.wallNow();
            activeDetail.hookResults.push({
                name: 'coordinator',
                status: 'error',
                message: cleanText(error && error.message || error || 'Resume failed.', 400),
                durationMs: Math.max(0, activeDetail.completedAt - activeDetail.startedAt)
            });
            activeDetail.appNotifications = notifyAppSurfaces(activeDetail);
            state.phase = 'monitoring';
            state.lastResumeAt = activeDetail.completedAt;
            state.lastResumeMonotonicAt = adapters.monotonicNow();
            state.resumeCount += 1;
            lastResult = clone(activeDetail);
            addHistory('resume-failed-open', lastResult);
            dispatch('vellum-resume-complete', lastResult);
            notifySubscribers({ phase: 'complete', resume: clone(lastResult), snapshot: getSnapshot() });
            return lastResult;
        }).then(function (result) {
            resolveWaiters(result);
            activePromise = null;
            activeDetail = null;
            return result;
        });
        return activePromise;
    }

    function requestResume(reason, evidence, options) {
        options = options || {};
        var details = evidence && typeof evidence === 'object' ? Object.assign({}, evidence) : {};
        if (options.force === true) details.force = true;
        addReason(reason, details);
        var promise = new Promise(function (resolve) {
            pendingWaiters.push({ resolve: resolve });
        });
        if (activePromise) return promise;
        if (coalesceTimer) adapters.clearTimer(coalesceTimer);
        if (options.immediate === true) {
            beginResume();
        } else {
            coalesceTimer = adapters.setTimer(beginResume, settings.coalesceMs);
        }
        return promise;
    }

    function checkSample(reason, sample) {
        sample = sample || {};
        var wallAt = finiteNumber(sample.wallAt, adapters.wallNow());
        var monotonicAt = finiteNumber(sample.monotonicAt, adapters.monotonicNow());
        if (!state.lastWallAt || !state.lastMonotonicAt) {
            state.lastWallAt = wallAt;
            state.lastMonotonicAt = monotonicAt;
            return null;
        }

        var wallDelta = wallAt - state.lastWallAt;
        var monotonicDelta = monotonicAt - state.lastMonotonicAt;
        var gapMs = Math.max(wallDelta, monotonicDelta);
        var clockJumpMs = wallDelta - monotonicDelta;
        state.lastWallAt = wallAt;
        state.lastMonotonicAt = monotonicAt;
        state.lastGapMs = Math.max(0, gapMs);
        state.lastClockJumpMs = clockJumpMs;

        var documentHidden = !!(global.document && global.document.hidden);
        if (documentHidden) return null;
        if (Math.abs(clockJumpMs) >= settings.clockJumpMs) {
            return requestResume('clock-jump', {
                source: cleanText(reason || 'sample', 80),
                wallDeltaMs: wallDelta,
                monotonicDeltaMs: monotonicDelta,
                clockJumpMs: clockJumpMs
            }, { force: true });
        }
        if (gapMs >= settings.gapThresholdMs) {
            return requestResume('timer-gap', {
                source: cleanText(reason || 'sample', 80),
                wallDeltaMs: wallDelta,
                monotonicDeltaMs: monotonicDelta,
                gapMs: gapMs
            });
        }
        return null;
    }

    function addListener(target, type, callback, options) {
        if (!target || typeof target.addEventListener !== 'function') return;
        target.addEventListener(type, callback, options);
        listeners.push({ target: target, type: type, callback: callback, options: options });
    }

    function installConnectionListener() {
        try {
            connectionTarget = global.navigator && global.navigator.connection;
            if (connectionTarget && typeof connectionTarget.addEventListener === 'function') {
                addListener(connectionTarget, 'change', function () {
                    requestResume('network-change', {
                        effectiveType: cleanText(connectionTarget.effectiveType || '', 40),
                        downlink: finiteNumber(connectionTarget.downlink, 0),
                        rtt: finiteNumber(connectionTarget.rtt, 0)
                    });
                });
            }
        } catch (_) {}
    }

    function install() {
        if (installed) return;
        installed = true;
        state.lastWallAt = adapters.wallNow();
        state.lastMonotonicAt = adapters.monotonicNow();

        addListener(global.document, 'visibilitychange', function () {
            var now = adapters.wallNow();
            if (global.document.hidden) {
                state.hiddenAt = now;
                addHistory('document-hidden', {});
                return;
            }
            checkSample('document-visible');
            var hiddenMs = state.hiddenAt ? Math.max(0, now - state.hiddenAt) : 0;
            if (hiddenMs >= settings.gapThresholdMs) {
                requestResume('background-thaw', { hiddenMs: hiddenMs });
            }
            requestResume('document-visible', {
                hiddenMs: hiddenMs
            });
            state.hiddenAt = 0;
        });
        var handleFreeze = function () {
            state.frozenAt = adapters.wallNow();
            addHistory('document-freeze', {});
        };
        var handleResume = function () {
            checkSample('document-resume');
            requestResume('document-resume', {
                frozenMs: state.frozenAt ? Math.max(0, adapters.wallNow() - state.frozenAt) : 0
            });
            state.frozenAt = 0;
        };
        addListener(global.document, 'freeze', handleFreeze);
        addListener(global.document, 'resume', handleResume);
        // Older Chromium builds exposed these events on Window.
        addListener(global, 'freeze', handleFreeze);
        addListener(global, 'resume', handleResume);
        addListener(global, 'pageshow', function (event) {
            checkSample('pageshow');
            if (event && event.persisted) requestResume('bfcache-restore', { persisted: true });
        });
        addListener(global, 'focus', function () { checkSample('window-focus'); });
        addListener(global, 'offline', function () {
            state.offlineAt = adapters.wallNow();
            addHistory('network-offline', {});
        });
        addListener(global, 'online', function () {
            checkSample('network-online');
            requestResume('network-online', {
                offlineMs: state.offlineAt ? Math.max(0, adapters.wallNow() - state.offlineAt) : 0
            }, { force: true });
            state.offlineAt = 0;
        });
        installConnectionListener();
        heartbeatTimer = adapters.setRepeatingTimer(function () {
            checkSample('heartbeat');
        }, settings.heartbeatMs);
    }

    function getSnapshot() {
        return {
            version: VERSION,
            phase: state.phase,
            capturedAt: adapters.wallNow(),
            state: clone(state),
            activeResume: clone(activeDetail),
            lastResume: clone(lastResult),
            pendingReasons: pendingReasons.slice(),
            hooks: Array.from(hooks.values()).map(function (hook) {
                return {
                    name: hook.name,
                    priority: hook.priority,
                    timeoutMs: hook.timeoutMs
                };
            }).sort(function (a, b) {
                return a.priority - b.priority || a.name.localeCompare(b.name);
            }),
            history: history.slice()
        };
    }

    function subscribe(callback) {
        if (typeof callback !== 'function') throw new TypeError('Resume subscriber must be a function');
        subscribers.push(callback);
        return function () {
            subscribers = subscribers.filter(function (entry) { return entry !== callback; });
        };
    }

    function configure(options) {
        options = options || {};
        ['wallNow', 'monotonicNow', 'setTimer', 'clearTimer', 'setRepeatingTimer', 'clearRepeatingTimer'].forEach(function (key) {
            if (typeof options[key] === 'function') adapters[key] = options[key];
        });
        settings.heartbeatMs = positiveNumber(options.heartbeatMs, settings.heartbeatMs, 50);
        settings.gapThresholdMs = positiveNumber(options.gapThresholdMs, settings.gapThresholdMs, 100);
        settings.clockJumpMs = positiveNumber(options.clockJumpMs, settings.clockJumpMs, 100);
        settings.coalesceMs = positiveNumber(options.coalesceMs, settings.coalesceMs, 0);
        settings.cooldownMs = positiveNumber(options.cooldownMs, settings.cooldownMs, 0);
        settings.hookTimeoutMs = positiveNumber(options.hookTimeoutMs, settings.hookTimeoutMs, 50);
        return getSnapshot();
    }

    function dispose() {
        if (heartbeatTimer) adapters.clearRepeatingTimer(heartbeatTimer);
        heartbeatTimer = 0;
        if (coalesceTimer) adapters.clearTimer(coalesceTimer);
        coalesceTimer = 0;
        listeners.forEach(function (entry) {
            try { entry.target.removeEventListener(entry.type, entry.callback, entry.options); } catch (_) {}
        });
        listeners = [];
        installed = false;
    }

    function resetForTests(sample) {
        sample = sample || {};
        pendingReasons = [];
        pendingEvidence = [];
        pendingWaiters = [];
        activePromise = null;
        activeDetail = null;
        lastResult = null;
        history = [];
        sequence = 0;
        Object.keys(state).forEach(function (key) {
            if (typeof state[key] === 'number') state[key] = 0;
            else state[key] = '';
        });
        state.phase = 'monitoring';
        state.lastWallAt = finiteNumber(sample.wallAt, adapters.wallNow());
        state.lastMonotonicAt = finiteNumber(sample.monotonicAt, adapters.monotonicNow());
        return getSnapshot();
    }

    global.VellumResumeCoordinator = Object.freeze({
        version: VERSION,
        registerHook: registerHook,
        requestResume: requestResume,
        checkNow: function () { return checkSample('manual-check'); },
        getSnapshot: getSnapshot,
        subscribe: subscribe,
        configure: configure,
        dispose: dispose,
        __test: Object.freeze({
            checkSample: checkSample,
            beginResume: beginResume,
            notifyAppSurfaces: notifyAppSurfaces,
            reset: resetForTests
        })
    });

    registerHook('websocket', function (detail) {
        var api = global.TSimWebSocket;
        if (!api || typeof api.resumeAfterSuspension !== 'function') {
            return { status: 'skipped', message: 'WebSocket resume API is unavailable.' };
        }
        return api.resumeAfterSuspension(detail);
    }, { priority: 10, timeoutMs: 18000 });

    registerHook('audio', function () {
        var sounds = global.systemSounds;
        if (!sounds || typeof sounds.resumeAfterSuspension !== 'function') {
            return { status: 'skipped', message: 'Audio resume API is unavailable.' };
        }
        return sounds.resumeAfterSuspension();
    }, { priority: 20, timeoutMs: 4000 });

    install();
})(typeof window !== 'undefined' ? window : this);
