(function (root) {
    'use strict';

    if (!root || (root.VellumAppLifecycle && root.VellumAppLifecycle.version)) return;

    var VERSION = '1.4.0';
    var state = 'active';
    var stateReason = 'startup';
    var instanceId = '';
    var resourceControl = {
        mode: 'normal',
        priority: 'normal',
        cadenceMultiplier: 1,
        reason: 'startup',
        source: 'host',
        updatedAt: 0
    };
    var graphicsPolicy = {
        profileMode: 'standard',
        constrained: false,
        maxDevicePixelRatio: 0,
        activeTargetFps: 60,
        backgroundTargetFps: 60,
        suspendedTargetFps: 60,
        targetFps: 60,
        pauseAnimations: false,
        updatedAt: 0
    };
    var scopes = new Map();
    var subscribers = [];
    var resumeSubscribers = [];
    var reportTimer = null;
    var resumeState = {
        count: 0,
        lastResumeId: '',
        lastResumeAt: 0,
        lastReasons: []
    };
    var ownership = {
        known: false,
        hostInstanceId: '',
        surfaceId: '',
        surfaceMode: '',
        contextKey: '',
        owners: { audio: '', background: '', reconnect: '', localOverlay: '' },
        owns: { audio: true, background: true, reconnect: true, localOverlay: true },
        transport: { policy: 'standalone', physicalConnectionOwner: '', popoutsUseHostConnection: false }
    };
    var VALID_STATES = { active: true, suspended: true, background: true, detached: true, disposed: true };
    var VALID_POLICIES = { pause: true, throttle: true, keep: true, 'close-only': true };
    var VALID_RESOURCE_MODES = { normal: true, throttled: true, suspended: true };
    var VALID_PRIORITIES = { low: true, normal: true, high: true };
    var nativeRequestAnimationFrame = typeof root.requestAnimationFrame === 'function'
        ? root.requestAnimationFrame.bind(root)
        : function (callback) { return root.setTimeout(function () { callback(timeNow()); }, 16); };
    var nativeCancelAnimationFrame = typeof root.cancelAnimationFrame === 'function'
        ? root.cancelAnimationFrame.bind(root)
        : root.clearTimeout.bind(root);
    var managedFrameSequence = 0;
    var managedFrames = new Map();

    try {
        if (new URLSearchParams(root.location && root.location.search || '').get('popout') === '1') {
            state = 'detached';
            stateReason = 'popout-startup';
        }
    } catch (_) { }

    function timeNow() {
        try {
            if (root.performance && typeof root.performance.now === 'function') return root.performance.now();
        } catch (_) { }
        return Date.now();
    }

    function normalizeState(value, fallback) {
        value = String(value || '').toLowerCase();
        return VALID_STATES[value] ? value : (fallback || 'active');
    }

    function normalizePolicy(value, fallback) {
        value = String(value || '').toLowerCase();
        return VALID_POLICIES[value] ? value : (fallback || 'pause');
    }

    function normalizeResourceControl(value) {
        value = value && typeof value === 'object' ? value : {};
        var mode = String(value.mode || '').toLowerCase();
        var priority = String(value.priority || '').toLowerCase();
        return {
            mode: VALID_RESOURCE_MODES[mode] ? mode : 'normal',
            priority: VALID_PRIORITIES[priority] ? priority : 'normal',
            cadenceMultiplier: numberAtLeast(value.cadenceMultiplier, 1, 1),
            reason: String(value.reason || 'host-resource-control').slice(0, 240),
            source: String(value.source || 'host').slice(0, 40),
            updatedAt: Number(value.timestamp || Date.now()) || Date.now()
        };
    }

    function numberAtLeast(value, minimum, fallback) {
        value = Number(value);
        return isFinite(value) && value >= minimum ? value : fallback;
    }

    function normalizeGraphicsPolicy(value) {
        value = value && typeof value === 'object' ? value : {};
        var targetFps = Math.max(0, Math.min(60, Number(value.targetFps)));
        if (!isFinite(targetFps)) targetFps = 60;
        var maxDpr = Math.max(0, Math.min(4, Number(value.maxDevicePixelRatio) || 0));
        return {
            profileMode: String(value.profileMode || 'standard').slice(0, 30),
            constrained: value.constrained === true,
            maxDevicePixelRatio: maxDpr,
            activeTargetFps: Math.max(1, Math.min(60, Number(value.activeTargetFps) || 60)),
            backgroundTargetFps: Math.max(0, Math.min(60, Number(value.backgroundTargetFps) || 0)),
            suspendedTargetFps: Math.max(0, Math.min(60, Number(value.suspendedTargetFps) || 0)),
            targetFps: targetFps,
            pauseAnimations: value.pauseAnimations === true,
            updatedAt: Number(value.updatedAt || value.timestamp || Date.now()) || Date.now()
        };
    }

    function snapshotGraphicsPolicy() {
        return {
            profileMode: graphicsPolicy.profileMode,
            constrained: graphicsPolicy.constrained,
            maxDevicePixelRatio: graphicsPolicy.maxDevicePixelRatio,
            activeTargetFps: graphicsPolicy.activeTargetFps,
            backgroundTargetFps: graphicsPolicy.backgroundTargetFps,
            suspendedTargetFps: graphicsPolicy.suspendedTargetFps,
            targetFps: graphicsPolicy.targetFps,
            pauseAnimations: graphicsPolicy.pauseAnimations,
            updatedAt: graphicsPolicy.updatedAt
        };
    }

    function managedFrameDelayMs() {
        var fps = Math.max(0, Number(graphicsPolicy.targetFps) || 0);
        if (fps <= 0) return -1;
        return fps >= 55 ? 0 : Math.max(1, Math.round(1000 / fps));
    }

    function clearManagedFrameSchedule(record) {
        if (!record) return;
        if (record.frame !== null) nativeCancelAnimationFrame(record.frame);
        if (record.timer !== null) root.clearTimeout(record.timer);
        record.frame = null;
        record.timer = null;
    }

    function scheduleManagedFrame(record) {
        if (!record || !managedFrames.has(record.id)) return;
        var delay = managedFrameDelayMs();
        if (delay < 0) return;
        var queueNativeFrame = function () {
            record.timer = null;
            if (!managedFrames.has(record.id)) return;
            record.frame = nativeRequestAnimationFrame(function (timestamp) {
                record.frame = null;
                if (!managedFrames.delete(record.id)) return;
                invoke(record.callback, root, [timestamp]);
            });
        };
        if (delay > 0) record.timer = root.setTimeout(queueNativeFrame, delay);
        else queueNativeFrame();
    }

    function requestManagedAnimationFrame(callback) {
        if (typeof callback !== 'function') throw new TypeError('requestAnimationFrame callback must be a function');
        var id = ++managedFrameSequence;
        var record = { id: id, callback: callback, frame: null, timer: null };
        managedFrames.set(id, record);
        scheduleManagedFrame(record);
        return id;
    }

    function cancelManagedAnimationFrame(id) {
        var record = managedFrames.get(id);
        if (!record) return;
        clearManagedFrameSchedule(record);
        managedFrames.delete(id);
    }

    function reconcileManagedAnimationFrames() {
        managedFrames.forEach(function (record) {
            clearManagedFrameSchedule(record);
            scheduleManagedFrame(record);
        });
    }

    function applyGraphicsDomPolicy() {
        try {
            if (!root.document || !root.document.documentElement) return;
            var documentElement = root.document.documentElement;
            var styleId = 'vellum-app-graphics-idle-policy';
            var style = typeof root.document.getElementById === 'function'
                ? root.document.getElementById(styleId)
                : null;
            if (!style && typeof root.document.createElement === 'function') {
                style = root.document.createElement('style');
                style.id = styleId;
                style.textContent =
                    'html[data-vellum-graphics-idle="true"] *, ' +
                    'html[data-vellum-graphics-idle="true"] *::before, ' +
                    'html[data-vellum-graphics-idle="true"] *::after {' +
                    'animation-play-state: paused !important;}';
                (root.document.head || documentElement).appendChild(style);
            }
            documentElement.setAttribute('data-vellum-graphics-idle', graphicsPolicy.pauseAnimations ? 'true' : 'false');
            documentElement.setAttribute(
                'data-vellum-display-dpr-cap',
                graphicsPolicy.maxDevicePixelRatio > 0 ? String(graphicsPolicy.maxDevicePixelRatio) : 'none'
            );
        } catch (_) { }
    }

    function setGraphicsPolicy(value, reason) {
        if (state === 'disposed') return false;
        var next = normalizeGraphicsPolicy(value);
        var pixelRatioChanged = next.maxDevicePixelRatio !== graphicsPolicy.maxDevicePixelRatio;
        var changed = next.profileMode !== graphicsPolicy.profileMode ||
            next.constrained !== graphicsPolicy.constrained ||
            pixelRatioChanged ||
            next.activeTargetFps !== graphicsPolicy.activeTargetFps ||
            next.backgroundTargetFps !== graphicsPolicy.backgroundTargetFps ||
            next.suspendedTargetFps !== graphicsPolicy.suspendedTargetFps ||
            next.targetFps !== graphicsPolicy.targetFps ||
            next.pauseAnimations !== graphicsPolicy.pauseAnimations;
        graphicsPolicy = next;
        applyGraphicsDomPolicy();
        if (!changed) return false;
        reconcileManagedAnimationFrames();
        scopes.forEach(function (scope) { scope.reconcileAll(reason || 'host-graphics-policy'); });
        try {
            if (typeof root.CustomEvent === 'function' && typeof root.dispatchEvent === 'function') {
                root.dispatchEvent(new root.CustomEvent('vellum-app-graphics-policy', {
                    detail: snapshotGraphicsPolicy()
                }));
            }
        } catch (_) { }
        if (pixelRatioChanged && typeof root.dispatchEvent === 'function') {
            try {
                var ResizeEvent = typeof root.Event === 'function' ? root.Event : root.CustomEvent;
                if (typeof ResizeEvent === 'function') root.dispatchEvent(new ResizeEvent('resize'));
            } catch (_) { }
        }
        scheduleReport(false);
        return true;
    }

    function resolveDevicePixelRatio(requested) {
        var fallback = Math.max(1, Number(root.devicePixelRatio) || 1);
        var ratio = Number(requested);
        if (!isFinite(ratio) || ratio <= 0) ratio = fallback;
        ratio = Math.max(1, ratio);
        return graphicsPolicy.maxDevicePixelRatio > 0
            ? Math.min(ratio, graphicsPolicy.maxDevicePixelRatio)
            : ratio;
    }

    try {
        root.requestAnimationFrame = requestManagedAnimationFrame;
        root.cancelAnimationFrame = cancelManagedAnimationFrame;
    } catch (_) { }

    function surfaceError(error) {
        root.setTimeout(function () { throw error; }, 0);
    }

    function invoke(callback, context, args) {
        try {
            return callback.apply(context || null, args || []);
        } catch (error) {
            surfaceError(error);
            return undefined;
        }
    }

    function getHostWindow() {
        try {
            if (root.parent && root.parent !== root) return root.parent;
        } catch (_) { }
        try {
            var query = new URLSearchParams(root.location && root.location.search || '');
            if (query.get('popout') === '1' && root.opener && !root.opener.closed && root.opener.location.origin === root.location.origin) {
                return root.opener;
            }
        } catch (_) { }
        return null;
    }

    function shouldRun(resource) {
        if (!resource || resource.disposed || state === 'disposed') return false;
        if (resource.ownerDomain && !ownsDomain(resource.ownerDomain)) return false;
        if ((resource.kind === 'animationFrame' || resource.kind === 'rafLoop') &&
            graphicsPolicy.targetFps <= 0) return false;
        if (resourceControl.mode === 'suspended' &&
            resource.policy !== 'keep' &&
            resource.policy !== 'close-only' &&
            resource.policy !== 'throttle') return false;
        if (resource.policy === 'keep' || resource.policy === 'close-only' || resource.policy === 'throttle') return true;
        return state === 'active' || state === 'detached';
    }

    function cadenceFor(resource) {
        var baseMs = numberAtLeast(resource.intervalMs, 1, 16);
        var cadence = baseMs;
        if (resource.policy === 'throttle' && state === 'suspended') {
            cadence = numberAtLeast(resource.suspendedIntervalMs, 1, Math.max(1000, baseMs * 4));
        } else if (resource.policy === 'throttle' && state === 'background') {
            cadence = numberAtLeast(resource.backgroundIntervalMs, 1,
                numberAtLeast(resource.suspendedIntervalMs, 1, Math.max(1000, baseMs * 4)));
        }
        if (resource.policy === 'keep' || resource.policy === 'close-only') return cadence;
        var multiplier = resourceControl.mode === 'throttled' || resourceControl.mode === 'suspended'
            ? resourceControl.cadenceMultiplier
            : resourceControl.priority === 'low' ? 2 : 1;
        if (resourceControl.mode === 'suspended' && resource.policy === 'throttle') {
            multiplier = Math.max(8, multiplier);
        }
        return Math.max(1, Math.round(cadence * multiplier));
    }

    function aggregateCounts() {
        var counts = {
            total: 0,
            active: 0,
            paused: 0,
            intervals: 0,
            timeouts: 0,
            animationFrames: 0,
            rafLoops: 0,
            listeners: 0,
            observers: 0,
            channels: 0,
            sockets: 0,
            cleanups: 0,
            custom: 0
        };
        scopes.forEach(function (scope) {
            scope.resources.forEach(function (resource) {
                if (resource.disposed) return;
                counts.total += 1;
                if (resource.active) counts.active += 1;
                else counts.paused += 1;
                if (resource.kind === 'interval') counts.intervals += 1;
                else if (resource.kind === 'timeout') counts.timeouts += 1;
                else if (resource.kind === 'animationFrame') counts.animationFrames += 1;
                else if (resource.kind === 'rafLoop') counts.rafLoops += 1;
                else if (resource.kind === 'listener') counts.listeners += 1;
                else if (resource.kind === 'observer') counts.observers += 1;
                else if (resource.kind === 'channel') counts.channels += 1;
                else if (resource.kind === 'socket') counts.sockets += 1;
                else if (resource.kind === 'cleanup') counts.cleanups += 1;
                else counts.custom += 1;
            });
        });
        return counts;
    }

    function ownershipKey(domain) {
        var value = String(domain || '').trim().toLowerCase();
        if (value === 'local-overlay' || value === 'localoverlay') return 'localOverlay';
        if (value === 'connection') return 'reconnect';
        return value;
    }

    function ownsDomain(domain) {
        var key = ownershipKey(domain);
        if (!key) return true;
        if (!ownership.known) return true;
        return ownership.owns[key] === true;
    }

    function normalizeOwnership(value) {
        value = value && typeof value === 'object' ? value : {};
        var rawOwners = value.owners && typeof value.owners === 'object' ? value.owners : {};
        var rawOwns = value.owns && typeof value.owns === 'object' ? value.owns : {};
        var transport = value.transport && typeof value.transport === 'object' ? value.transport : {};
        return {
            known: true,
            hostInstanceId: String(value.hostInstanceId || '').slice(0, 100),
            surfaceId: String(value.surfaceId || '').slice(0, 140),
            surfaceMode: String(value.surfaceMode || '').slice(0, 40),
            contextKey: String(value.contextKey || '').slice(0, 280),
            owners: {
                audio: String(rawOwners.audio || '').slice(0, 140),
                background: String(rawOwners.background || '').slice(0, 140),
                reconnect: String(rawOwners.reconnect || '').slice(0, 140),
                localOverlay: String(rawOwners.localOverlay || '').slice(0, 140)
            },
            owns: {
                audio: rawOwns.audio === true,
                background: rawOwns.background === true,
                reconnect: rawOwns.reconnect !== false,
                localOverlay: rawOwns.localOverlay === true
            },
            transport: {
                policy: String(transport.policy || '').slice(0, 80),
                physicalConnectionOwner: String(transport.physicalConnectionOwner || '').slice(0, 140),
                popoutsUseHostConnection: transport.popoutsUseHostConnection === true,
                sharedAcrossMainInstances: transport.sharedAcrossMainInstances === true
            }
        };
    }

    function pauseOwnedMedia() {
        try {
            if (!root.document || typeof root.document.querySelectorAll !== 'function') return;
            Array.prototype.forEach.call(root.document.querySelectorAll('audio[data-vellum-audio-owner], video[data-vellum-audio-owner]'), function (media) {
                if (!media || media.paused || typeof media.pause !== 'function') return;
                try { media.pause(); } catch (_) { }
            });
        } catch (_) { }
    }

    function setOwnership(value, reason) {
        var previouslyOwnedAudio = ownsDomain('audio');
        ownership = normalizeOwnership(value);
        if (previouslyOwnedAudio && !ownsDomain('audio')) pauseOwnedMedia();
        scopes.forEach(function (scope) { scope.reconcileAll(reason || 'ownership-change'); });
        var detail = { reason: String(reason || 'host-ownership'), ownership: snapshotOwnership() };
        try {
            if (typeof root.CustomEvent === 'function') {
                root.dispatchEvent(new root.CustomEvent('vellum-app-ownership', { detail: detail }));
            }
        } catch (_) { }
        scheduleReport(false);
        return detail.ownership;
    }

    function snapshotOwnership() {
        return JSON.parse(JSON.stringify(ownership));
    }

    function sendReport() {
        reportTimer = null;
        var host = getHostWindow();
        if (!host) return;
        try {
            host.postMessage({
                type: 'coc-app-lifecycle-stats',
                version: VERSION,
                instanceId: instanceId,
                state: state,
                reason: stateReason,
                resume: snapshotResume(),
                ownership: snapshotOwnership(),
                resourceControl: snapshotResourceControl(),
                graphicsPolicy: snapshotGraphicsPolicy(),
                counts: aggregateCounts()
            }, '*');
        } catch (_) { }
    }

    function scheduleReport(immediate) {
        if (reportTimer !== null) root.clearTimeout(reportTimer);
        reportTimer = root.setTimeout(sendReport, immediate ? 0 : 80);
    }

    function notify(reason) {
        stateReason = String(reason || stateReason || 'state-change');
        var event = {
            state: state,
            reason: stateReason,
            instanceId: instanceId,
            resourceControl: snapshotResourceControl(),
            graphicsPolicy: snapshotGraphicsPolicy(),
            counts: aggregateCounts()
        };
        subscribers.slice().forEach(function (subscriber) { invoke(subscriber, null, [event]); });
        try {
            if (typeof root.CustomEvent === 'function' && typeof root.dispatchEvent === 'function') {
                root.dispatchEvent(new root.CustomEvent('vellum-app-lifecycle', { detail: event }));
            }
        } catch (_) { }
        scheduleReport(false);
    }

    function snapshotResume() {
        return {
            count: resumeState.count,
            lastResumeId: resumeState.lastResumeId,
            lastResumeAt: resumeState.lastResumeAt,
            lastReasons: resumeState.lastReasons.slice()
        };
    }

    function snapshotResourceControl() {
        return {
            mode: resourceControl.mode,
            priority: resourceControl.priority,
            cadenceMultiplier: resourceControl.cadenceMultiplier,
            reason: resourceControl.reason,
            source: resourceControl.source,
            updatedAt: resourceControl.updatedAt
        };
    }

    function setResourceControl(value) {
        if (state === 'disposed') return false;
        var next = normalizeResourceControl(value);
        var changed = next.mode !== resourceControl.mode ||
            next.priority !== resourceControl.priority ||
            next.cadenceMultiplier !== resourceControl.cadenceMultiplier;
        resourceControl = next;
        scopes.forEach(function (scope) { scope.reconcileAll('host-resource-control'); });
        var detail = snapshotResourceControl();
        try {
            if (typeof root.CustomEvent === 'function' && typeof root.dispatchEvent === 'function') {
                root.dispatchEvent(new root.CustomEvent('vellum-app-resource-control', { detail: detail }));
            }
        } catch (_) { }
        scheduleReport(false);
        return changed;
    }

    function handleHostResume(data) {
        data = data && typeof data === 'object' ? data : {};
        if (state === 'disposed') return false;
        var resumeId = String(data.resumeId || '').trim().slice(0, 160);
        if (!resumeId || resumeId === resumeState.lastResumeId) return false;
        resumeState.count += 1;
        resumeState.lastResumeId = resumeId;
        resumeState.lastResumeAt = Number(data.completedAt || data.startedAt || Date.now()) || Date.now();
        resumeState.lastReasons = Array.isArray(data.reasons)
            ? data.reasons.map(function (reason) { return String(reason || '').slice(0, 100); }).filter(Boolean)
            : [];
        scopes.forEach(function (scope) { scope.reconcileAll('host-resume'); });
        var detail = {
            resumeId: resumeId,
            sequence: Math.max(0, Number(data.sequence) || 0),
            reasons: resumeState.lastReasons.slice(),
            evidence: Array.isArray(data.evidence) ? data.evidence.slice() : [],
            startedAt: Number(data.startedAt || 0) || 0,
            completedAt: Number(data.completedAt || 0) || 0,
            instanceId: String(data.instanceId || instanceId || '').slice(0, 140)
        };
        resumeSubscribers.slice().forEach(function (subscriber) {
            invoke(subscriber, null, [detail]);
        });
        try {
            if (typeof root.CustomEvent === 'function' && typeof root.dispatchEvent === 'function') {
                root.dispatchEvent(new root.CustomEvent('vellum-app-resume', { detail: detail }));
            }
        } catch (_) { }
        scheduleReport(false);
        return true;
    }

    function makeHandle(scope, resource) {
        return {
            id: resource.id,
            kind: resource.kind,
            get active() { return !!resource.active; },
            get disposed() { return !!resource.disposed; },
            dispose: function () { scope.disposeResource(resource, 'handle-dispose'); }
        };
    }

    function AppScope(id, options) {
        options = options || {};
        this.id = String(id || 'app');
        this.defaultPolicy = normalizePolicy(options.defaultPolicy, 'pause');
        this.resources = new Map();
        this.sequence = 0;
    }

    AppScope.prototype.add = function (kind, options, controller, metadata) {
        options = options || {};
        var resource = {
            id: this.id + ':resource:' + (++this.sequence),
            kind: String(kind || 'custom'),
            label: String(options.label || kind || 'resource'),
            policy: normalizePolicy(options.policy, this.defaultPolicy),
            ownerDomain: String(options.ownerDomain || options.owner || '').trim().toLowerCase(),
            active: false,
            disposed: false,
            controller: controller || {},
            intervalMs: 0,
            currentIntervalMs: null,
            suspendedIntervalMs: null,
            backgroundIntervalMs: null
        };
        if (metadata) Object.keys(metadata).forEach(function (key) { resource[key] = metadata[key]; });
        this.resources.set(resource.id, resource);
        this.reconcile(resource, 'register');
        scheduleReport(false);
        return makeHandle(this, resource);
    };

    AppScope.prototype.reconcile = function (resource, reason) {
        if (!resource || resource.disposed) return;
        var run = shouldRun(resource);
        var supportsCadence = resource.kind === 'interval' || resource.kind === 'rafLoop';
        var cadence = supportsCadence ? cadenceFor(resource) : null;
        var cadenceChanged = resource.active && supportsCadence && cadence !== resource.currentIntervalMs;
        if ((!run || cadenceChanged) && resource.active) {
            if (typeof resource.controller.stop === 'function') resource.controller.stop(reason || 'state-change');
            resource.active = false;
        }
        if (run && !resource.active) {
            if (typeof resource.controller.start === 'function') resource.controller.start(state, cadence);
            resource.active = true;
            if (supportsCadence) resource.currentIntervalMs = cadence;
        }
    };

    AppScope.prototype.reconcileAll = function (reason) {
        this.resources.forEach(function (resource) { this.reconcile(resource, reason); }, this);
    };

    AppScope.prototype.disposeResource = function (resource, reason) {
        if (!resource || resource.disposed) return;
        if (resource.active && typeof resource.controller.stop === 'function') resource.controller.stop(reason || 'dispose');
        resource.active = false;
        resource.disposed = true;
        if (typeof resource.controller.dispose === 'function') resource.controller.dispose(reason || 'dispose');
        this.resources.delete(resource.id);
        scheduleReport(false);
    };

    AppScope.prototype.interval = function (callback, intervalMs, options) {
        if (typeof callback !== 'function') throw new TypeError('interval callback must be a function');
        options = options || {};
        var timer = null;
        var args = Array.isArray(options.args) ? options.args.slice() : [];
        return this.add('interval', options, {
            start: function (_state, cadence) {
                timer = root.setInterval(function () { invoke(callback, options.context || root, args); }, cadence);
            },
            stop: function () {
                if (timer !== null) root.clearInterval(timer);
                timer = null;
            }
        }, {
            intervalMs: numberAtLeast(intervalMs, 1, 1),
            suspendedIntervalMs: options.suspendedIntervalMs,
            backgroundIntervalMs: options.backgroundIntervalMs
        });
    };

    AppScope.prototype.timeout = function (callback, delayMs, options) {
        if (typeof callback !== 'function') throw new TypeError('timeout callback must be a function');
        options = options || {};
        var scope = this;
        var timer = null;
        var remaining = numberAtLeast(delayMs, 0, 0);
        var resumeDelay = numberAtLeast(options.resumeDelayMs, 0, 0);
        var dueAt = 0;
        var hasStarted = false;
        var resource = null;
        var handle = this.add('timeout', options, {
            start: function () {
                var delay = hasStarted ? Math.max(remaining, resumeDelay) : remaining;
                hasStarted = true;
                dueAt = timeNow() + delay;
                timer = root.setTimeout(function () {
                    timer = null;
                    if (!resource || resource.disposed) return;
                    resource.active = false;
                    resource.disposed = true;
                    scope.resources.delete(resource.id);
                    scheduleReport(false);
                    invoke(callback, options.context || root, []);
                }, delay);
            },
            stop: function () {
                if (timer !== null) {
                    root.clearTimeout(timer);
                    remaining = Math.max(0, dueAt - timeNow());
                }
                timer = null;
            }
        });
        resource = this.resources.get(handle.id);
        return handle;
    };

    AppScope.prototype.animationFrame = function (callback, options) {
        if (typeof callback !== 'function') throw new TypeError('animationFrame callback must be a function');
        options = options || {};
        var scope = this;
        var frame = null;
        var resource = null;
        var requestFrame = typeof root.requestAnimationFrame === 'function'
            ? root.requestAnimationFrame.bind(root)
            : function (fn) { return root.setTimeout(function () { fn(timeNow()); }, 16); };
        var cancelFrame = typeof root.cancelAnimationFrame === 'function'
            ? root.cancelAnimationFrame.bind(root)
            : root.clearTimeout.bind(root);
        var handle = this.add('animationFrame', options, {
            start: function () {
                frame = requestFrame(function (timestamp) {
                    frame = null;
                    if (!resource || resource.disposed) return;
                    resource.active = false;
                    resource.disposed = true;
                    scope.resources.delete(resource.id);
                    scheduleReport(false);
                    invoke(callback, options.context || root, [timestamp]);
                });
            },
            stop: function () {
                if (frame !== null) cancelFrame(frame);
                frame = null;
            }
        });
        resource = this.resources.get(handle.id);
        return handle;
    };

    AppScope.prototype.rafLoop = function (callback, options) {
        if (typeof callback !== 'function') throw new TypeError('rafLoop callback must be a function');
        options = options || {};
        var frame = null;
        var delayTimer = null;
        var running = false;
        var cadenceMs = 16;
        var requestFrame = typeof root.requestAnimationFrame === 'function'
            ? root.requestAnimationFrame.bind(root)
            : function (fn) { return root.setTimeout(function () { fn(timeNow()); }, 16); };
        var cancelFrame = typeof root.cancelAnimationFrame === 'function'
            ? root.cancelAnimationFrame.bind(root)
            : root.clearTimeout.bind(root);
        function tick(timestamp) {
            if (!running) return;
            invoke(callback, options.context || root, [timestamp]);
            if (running) queueNext();
        }
        function queueNext() {
            if (!running) return;
            if (cadenceMs <= 20) {
                frame = requestFrame(tick);
                return;
            }
            delayTimer = root.setTimeout(function () {
                delayTimer = null;
                if (running) frame = requestFrame(tick);
            }, cadenceMs);
        }
        return this.add('rafLoop', options, {
            start: function (_state, cadence) {
                if (running) return;
                cadenceMs = numberAtLeast(cadence, 1, 16);
                running = true;
                queueNext();
            },
            stop: function () {
                running = false;
                if (frame !== null) cancelFrame(frame);
                if (delayTimer !== null) root.clearTimeout(delayTimer);
                frame = null;
                delayTimer = null;
            }
        }, {
            intervalMs: numberAtLeast(options.intervalMs, 1, 16)
        });
    };

    AppScope.prototype.listen = function (target, type, listener, options) {
        if (!target || typeof target.addEventListener !== 'function' || typeof target.removeEventListener !== 'function') {
            throw new TypeError('listen target must support events');
        }
        if (typeof listener !== 'function') throw new TypeError('listener must be a function');
        options = options || {};
        var eventOptions = options.listenerOptions !== undefined ? options.listenerOptions : (options.capture || false);
        var attached = false;
        return this.add('listener', options, {
            start: function () {
                if (attached) return;
                target.addEventListener(type, listener, eventOptions);
                attached = true;
            },
            stop: function () {
                if (!attached) return;
                target.removeEventListener(type, listener, eventOptions);
                attached = false;
            }
        });
    };

    AppScope.prototype.observe = function (observer, target, observeOptions, options) {
        if (!observer || typeof observer.observe !== 'function' || typeof observer.disconnect !== 'function') {
            throw new TypeError('observer must support observe/disconnect');
        }
        return this.add('observer', options || {}, {
            start: function () { observer.observe(target, observeOptions); },
            stop: function () { observer.disconnect(); },
            dispose: function () { observer.disconnect(); }
        });
    };

    AppScope.prototype.closable = function (value, kind, options) {
        if (!value) throw new TypeError('closable value is required');
        options = options || {};
        options.policy = 'close-only';
        var method = String(options.closeMethod || 'close');
        return this.add(kind || 'custom', options, {
            start: function () { },
            stop: function () { },
            dispose: function () { if (typeof value[method] === 'function') value[method](); }
        });
    };

    AppScope.prototype.cleanup = function (callback, options) {
        if (typeof callback !== 'function') throw new TypeError('cleanup callback must be a function');
        options = options || {};
        options.policy = 'close-only';
        return this.add('cleanup', options, {
            start: function () { },
            stop: function () { },
            dispose: function (reason) { invoke(callback, null, [reason]); }
        });
    };

    AppScope.prototype.custom = function (controller, options) {
        return this.add(options && options.kind || 'custom', options || {}, controller || {});
    };

    AppScope.prototype.dispose = function (reason) {
        Array.from(this.resources.values()).forEach(function (resource) {
            this.disposeResource(resource, reason || 'scope-disposed');
        }, this);
        this.resources.clear();
    };

    function createScope(id, options) {
        id = String(id || 'app');
        var scope = scopes.get(id);
        if (scope) return scope;
        scope = new AppScope(id, options || {});
        scopes.set(id, scope);
        scheduleReport(false);
        return scope;
    }

    function setState(nextState, reason, nextInstanceId) {
        nextState = normalizeState(nextState, state);
        if (nextInstanceId) instanceId = String(nextInstanceId);
        if (state === 'disposed') return;
        state = nextState;
        stateReason = String(reason || 'host-state');
        if (state === 'disposed') {
            scopes.forEach(function (scope) { scope.dispose(stateReason); });
        } else {
            scopes.forEach(function (scope) { scope.reconcileAll(stateReason); });
        }
        notify(stateReason);
    }

    function subscribe(callback) {
        if (typeof callback !== 'function') throw new TypeError('subscriber must be a function');
        subscribers.push(callback);
        return function () { subscribers = subscribers.filter(function (item) { return item !== callback; }); };
    }

    function onResume(callback) {
        if (typeof callback !== 'function') throw new TypeError('resume subscriber must be a function');
        resumeSubscribers.push(callback);
        return function () {
            resumeSubscribers = resumeSubscribers.filter(function (item) { return item !== callback; });
        };
    }

    function snapshot() {
        return {
            version: VERSION,
            state: state,
            reason: stateReason,
            instanceId: instanceId,
            resume: snapshotResume(),
            ownership: snapshotOwnership(),
            resourceControl: snapshotResourceControl(),
            graphicsPolicy: snapshotGraphicsPolicy(),
            counts: aggregateCounts(),
            scopes: Array.from(scopes.keys())
        };
    }

    root.addEventListener('message', function (event) {
        var data = event && event.data;
        if (!data) return;
        var host = getHostWindow();
        if (host && event.source !== host) return;
        if (data.type === 'coc-host-instance-ownership') {
            setOwnership(data.ownership || data, data.reason || 'host-ownership');
            return;
        }
        if (data.type === 'coc-host-resume') {
            handleHostResume(data);
            return;
        }
        if (data.type === 'coc-host-resource-control') {
            setResourceControl(data.control || data);
            return;
        }
        if (data.type !== 'coc-host-lifecycle') return;
        if (data.graphicsPolicy && typeof data.graphicsPolicy === 'object') {
            setGraphicsPolicy(data.graphicsPolicy, 'host-lifecycle-graphics');
        }
        setState(data.state, data.reason, data.instanceId);
    });

    function claim(domain, reason) {
        var key = ownershipKey(domain);
        if (!key) return false;
        if (ownership.known && Object.prototype.hasOwnProperty.call(ownership.owns, key)) {
            ownership.owns[key] = true;
        }
        var host = getHostWindow();
        if (host) {
            try {
                host.postMessage({
                    type: 'coc-app-resource-claim',
                    domain: key === 'localOverlay' ? 'local-overlay' : key,
                    reason: String(reason || 'app-resource-claim').slice(0, 120),
                    instanceId: instanceId,
                    surfaceId: ownership.surfaceId
                }, '*');
            } catch (_) { }
        }
        return true;
    }

    function handleMediaPlay(event) {
        var media = event && event.target;
        if (!media || !media.tagName || !/^(AUDIO|VIDEO)$/i.test(media.tagName)) return;
        try { media.setAttribute('data-vellum-audio-owner', ownership.surfaceId || instanceId || 'app'); } catch (_) { }
        claim('audio', 'app-media-play');
    }

    function requestOwnership() {
        var host = getHostWindow();
        if (!host) return false;
        try {
            host.postMessage({
                type: 'coc-app-instance-ownership-get',
                requestId: 'ownership-' + Date.now().toString(36),
                instanceId: instanceId
            }, '*');
            return true;
        } catch (_) {
            return false;
        }
    }

    if (root.document && typeof root.document.addEventListener === 'function') {
        root.document.addEventListener('play', handleMediaPlay, true);
    }

    root.addEventListener('beforeunload', function () {
        if (state !== 'disposed') setState('disposed', 'document-unload', instanceId);
    });

    root.VellumAppLifecycle = {
        version: VERSION,
        createScope: createScope,
        getScope: function (id) { return scopes.get(String(id || 'app')) || null; },
        getState: function () { return state; },
        setState: setState,
        subscribe: subscribe,
        onResume: onResume,
        getOwnership: snapshotOwnership,
        getResourceControl: snapshotResourceControl,
        setResourceControl: setResourceControl,
        getGraphicsPolicy: snapshotGraphicsPolicy,
        setGraphicsPolicy: setGraphicsPolicy,
        resolveDevicePixelRatio: resolveDevicePixelRatio,
        owns: ownsDomain,
        claim: claim,
        requestOwnership: requestOwnership,
        getSnapshot: snapshot,
        report: function () { scheduleReport(true); }
    };

    requestOwnership();
    scheduleReport(true);
})(typeof window !== 'undefined' ? window : this);
