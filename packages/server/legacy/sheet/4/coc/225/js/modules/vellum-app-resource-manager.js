(function (root) {
    'use strict';

    if (!root || (root.VellumAppResourceManager && root.VellumAppResourceManager.version)) return;

    var VERSION = '1.0.0';
    var STORAGE_KEY = 'vellum.appResourcePolicies.v1';
    var MB = 1024 * 1024;
    var VALID_PRIORITIES = { low: true, normal: true, high: true };
    var VALID_ACTIONS = { notify: true, throttle: true, suspend: true, stop: true };
    var VALID_MODES = { normal: true, throttled: true, suspended: true, stopping: true, stopped: true };
    var PRIORITY_DEFAULTS = {
        low: { cpuBudgetPercent: 15, memoryBudgetMb: 384, throttleMultiplier: 8 },
        normal: { cpuBudgetPercent: 30, memoryBudgetMb: 768, throttleMultiplier: 4 },
        high: { cpuBudgetPercent: 50, memoryBudgetMb: 1024, throttleMultiplier: 2 }
    };
    var settings = {
        monitorIntervalMs: 4000,
        recoverySamples: 3,
        notificationCooldownMs: 30000
    };
    var policies = Object.create(null);
    var records = new Map();
    var subscribers = [];
    var monitorTimer = null;
    var monitorPending = false;
    var configured = false;

    var host = {
        resolveInstance: function () { return null; },
        listInstances: function () { return []; },
        sendControl: function () { return false; },
        stopInstance: function () { return false; },
        sample: function () { return null; },
        getGlobalHealth: function () { return null; },
        notify: function () {},
        log: function () {},
        readPolicies: function () {
            try { return root.localStorage ? root.localStorage.getItem(STORAGE_KEY) : null; } catch (_) { return null; }
        },
        writePolicies: function (value) {
            try {
                if (root.localStorage) root.localStorage.setItem(STORAGE_KEY, value);
                return true;
            } catch (_) {
                return false;
            }
        },
        setRepeatingTimer: function (callback, delay) { return root.setInterval(callback, delay); },
        clearRepeatingTimer: function (timer) { root.clearInterval(timer); },
        now: function () { return Date.now(); }
    };

    function finiteNumber(value, fallback) {
        value = Number(value);
        return isFinite(value) ? value : fallback;
    }

    function clamp(value, minimum, maximum, fallback) {
        value = finiteNumber(value, fallback);
        return Math.min(maximum, Math.max(minimum, value));
    }

    function cleanId(value) {
        return String(value == null ? '' : value).trim().substring(0, 180);
    }

    function normalizePriority(value, fallback) {
        value = String(value || '').toLowerCase();
        return VALID_PRIORITIES[value] ? value : (fallback || 'normal');
    }

    function normalizeAction(value, fallback) {
        value = String(value || '').toLowerCase();
        return VALID_ACTIONS[value] ? value : (fallback || 'notify');
    }

    function priorityDefaults(priority) {
        return PRIORITY_DEFAULTS[normalizePriority(priority)] || PRIORITY_DEFAULTS.normal;
    }

    function normalizePolicy(input, fallback) {
        input = input && typeof input === 'object' ? input : {};
        fallback = fallback && typeof fallback === 'object' ? fallback : {};
        var priority = normalizePriority(input.priority, normalizePriority(fallback.priority, 'normal'));
        var defaults = priorityDefaults(priority);
        return {
            priority: priority,
            cpuBudgetPercent: Math.round(clamp(
                input.cpuBudgetPercent,
                0,
                100,
                finiteNumber(fallback.cpuBudgetPercent, defaults.cpuBudgetPercent)
            )),
            memoryBudgetMb: Math.round(clamp(
                input.memoryBudgetMb,
                0,
                8192,
                finiteNumber(fallback.memoryBudgetMb, defaults.memoryBudgetMb)
            )),
            throttleMultiplier: Math.round(clamp(
                input.throttleMultiplier,
                2,
                16,
                finiteNumber(fallback.throttleMultiplier, defaults.throttleMultiplier)
            )),
            action: normalizeAction(input.action, normalizeAction(fallback.action, 'notify'))
        };
    }

    function defaultPolicy(priority) {
        priority = normalizePriority(priority, 'normal');
        var defaults = priorityDefaults(priority);
        return normalizePolicy({
            priority: priority,
            cpuBudgetPercent: defaults.cpuBudgetPercent,
            memoryBudgetMb: defaults.memoryBudgetMb,
            throttleMultiplier: defaults.throttleMultiplier,
            action: 'notify'
        });
    }

    function readPolicies() {
        var raw = null;
        try { raw = host.readPolicies(); } catch (_) { raw = null; }
        if (!raw) return;
        try {
            var parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
            Object.keys(parsed).forEach(function (appId) {
                var safeId = cleanId(appId);
                if (safeId) policies[safeId] = normalizePolicy(parsed[appId]);
            });
        } catch (_) { }
    }

    function persistPolicies() {
        var output = {};
        Object.keys(policies).sort().forEach(function (appId) {
            output[appId] = normalizePolicy(policies[appId]);
        });
        try { host.writePolicies(JSON.stringify(output)); } catch (_) { }
    }

    function policyFor(appId) {
        appId = cleanId(appId);
        return appId && policies[appId]
            ? Object.assign({ configured: true }, normalizePolicy(policies[appId]))
            : Object.assign({ configured: false }, defaultPolicy('normal'));
    }

    function actionSampleThreshold(priority) {
        if (priority === 'low') return 2;
        if (priority === 'high') return 4;
        return 3;
    }

    function now() {
        try { return finiteNumber(host.now(), Date.now()); } catch (_) { return Date.now(); }
    }

    function resolveInstance(instanceId, info) {
        if (info && typeof info === 'object') return info;
        try { return host.resolveInstance(instanceId) || {}; } catch (_) { return {}; }
    }

    function ensureRecord(instanceId, info) {
        instanceId = cleanId(instanceId);
        if (!instanceId) return null;
        var record = records.get(instanceId);
        var instance = resolveInstance(instanceId, info);
        if (!record) {
            record = {
                instanceId: instanceId,
                appId: cleanId(instance.appId || instance.id || instanceId),
                name: String(instance.name || instance.appId || instanceId).substring(0, 180),
                mode: 'normal',
                modeSource: 'host',
                reason: '',
                breachCount: 0,
                recoveryCount: 0,
                overBudget: false,
                sharedPressure: false,
                lastSampleAt: 0,
                lastCpuPercent: 0,
                lastMemoryBytes: 0,
                lastNotifiedAt: 0,
                acknowledgedAt: 0,
                supported: null,
                stoppingPromise: null
            };
            records.set(instanceId, record);
        } else {
            if (instance.appId) record.appId = cleanId(instance.appId);
            if (instance.name) record.name = String(instance.name).substring(0, 180);
        }
        return record;
    }

    function recordSnapshot(record) {
        if (!record) return null;
        return {
            instanceId: record.instanceId,
            appId: record.appId,
            name: record.name,
            mode: record.mode,
            modeSource: record.modeSource,
            reason: record.reason,
            breachCount: record.breachCount,
            recoveryCount: record.recoveryCount,
            overBudget: record.overBudget,
            sharedPressure: record.sharedPressure,
            lastSampleAt: record.lastSampleAt,
            cpuPercent: record.lastCpuPercent,
            memoryBytes: record.lastMemoryBytes,
            acknowledgedAt: record.acknowledgedAt,
            supported: record.supported,
            policy: policyFor(record.appId)
        };
    }

    function emit(type, record, detail) {
        var event = {
            type: String(type || 'change'),
            capturedAt: now(),
            instance: recordSnapshot(record),
            detail: detail && typeof detail === 'object' ? detail : {}
        };
        subscribers.slice().forEach(function (subscriber) {
            try { subscriber(event); } catch (_) { }
        });
        try {
            if (typeof root.CustomEvent === 'function' && typeof root.dispatchEvent === 'function') {
                root.dispatchEvent(new root.CustomEvent('vellum-app-resource-change', { detail: event }));
            }
        } catch (_) { }
        return event;
    }

    function controlPayload(record) {
        var policy = policyFor(record.appId);
        var multiplier = record.mode === 'throttled'
            ? policy.throttleMultiplier
            : record.mode === 'suspended'
            ? Math.max(8, policy.throttleMultiplier)
            : policy.priority === 'low' ? 2 : 1;
        return {
            mode: record.mode === 'stopping' || record.mode === 'stopped' ? 'suspended' : record.mode,
            priority: policy.priority,
            cadenceMultiplier: multiplier,
            reason: record.reason || 'resource-policy',
            source: record.modeSource || 'host',
            cpuBudgetPercent: policy.cpuBudgetPercent,
            memoryBudgetMb: policy.memoryBudgetMb,
            action: policy.action,
            timestamp: now()
        };
    }

    function sendControl(record, reason) {
        if (!record) return false;
        if (reason) record.reason = String(reason).substring(0, 240);
        var sent = false;
        try { sent = host.sendControl(record.instanceId, controlPayload(record)) !== false; } catch (_) { sent = false; }
        emit('control-sent', record, { sent: sent });
        return sent;
    }

    function setInstanceMode(instanceId, mode, options) {
        options = options && typeof options === 'object' ? options : {};
        mode = String(mode || '').toLowerCase();
        if (!VALID_MODES[mode] || mode === 'stopping' || mode === 'stopped') return false;
        var record = ensureRecord(instanceId);
        if (!record) return false;
        record.mode = mode;
        record.modeSource = options.source === 'auto' ? 'auto' : 'manual';
        record.reason = String(options.reason || (mode === 'normal' ? 'resource-control-resumed' : 'resource-control-' + mode)).substring(0, 240);
        if (mode === 'normal') {
            record.breachCount = 0;
            record.recoveryCount = 0;
            record.overBudget = false;
            record.sharedPressure = false;
        }
        sendControl(record);
        try {
            host.log('app-resource-control', record.name + ': ' + mode, {
                instanceId: record.instanceId,
                appId: record.appId,
                mode: mode,
                source: record.modeSource
            });
        } catch (_) { }
        return true;
    }

    function stopInstance(instanceId, options) {
        options = options && typeof options === 'object' ? options : {};
        var record = ensureRecord(instanceId);
        if (!record || record.stoppingPromise || record.mode === 'stopped') return record && record.stoppingPromise || false;
        record.mode = 'stopping';
        record.modeSource = options.source === 'auto' ? 'auto' : 'manual';
        record.reason = String(options.reason || 'resource-budget-stop').substring(0, 240);
        sendControl(record);
        emit('stopping', record);
        var result;
        try { result = host.stopInstance(record.instanceId, { reason: record.reason, source: record.modeSource }); }
        catch (error) { result = Promise.reject(error); }
        record.stoppingPromise = Promise.resolve(result).then(function (stopped) {
            record.stoppingPromise = null;
            record.mode = stopped === false ? 'suspended' : 'stopped';
            if (stopped === false) record.reason = 'The app could not be stopped.';
            emit(stopped === false ? 'stop-failed' : 'stopped', record);
            return stopped !== false;
        }, function (error) {
            record.stoppingPromise = null;
            record.mode = 'suspended';
            record.reason = error && error.message ? error.message : 'The app could not be stopped.';
            emit('stop-failed', record);
            return false;
        });
        return record.stoppingPromise;
    }

    function isSharedPressure(sample) {
        if (String(sample && sample.attribution || '').toLowerCase() === 'app') return false;
        var health = sample && sample.globalHealth;
        if (!health) {
            try { health = host.getGlobalHealth(); } catch (_) { health = null; }
        }
        if (!health || typeof health !== 'object') return false;
        var status = String(health.status || '').toLowerCase();
        var attribution = String(health.attribution || '').toLowerCase();
        if (['constrained', 'degraded', 'offline'].indexOf(status) === -1) return false;
        return attribution !== 'app' && attribution !== 'user';
    }

    function notifyBudget(record, policy) {
        var current = now();
        if (current - record.lastNotifiedAt < settings.notificationCooldownMs) return;
        record.lastNotifiedAt = current;
        var reason = record.reason || 'Resource budget exceeded.';
        try {
            host.notify(record.name + ' exceeded its ' + (record.overCpu && record.overMemory
                ? 'CPU-ish and memory-ish budgets.'
                : record.overCpu ? 'CPU-ish budget.' : 'memory-ish budget.'));
        } catch (_) { }
        try {
            host.log('app-resource-budget', reason, {
                instanceId: record.instanceId,
                appId: record.appId,
                action: policy.action,
                priority: policy.priority,
                cpuPercent: record.lastCpuPercent,
                memoryBytes: record.lastMemoryBytes
            });
        } catch (_) { }
    }

    function enforce(record, policy) {
        if (policy.action === 'notify') return false;
        if (policy.action === 'throttle') {
            if (record.mode !== 'throttled') {
                setInstanceMode(record.instanceId, 'throttled', {
                    source: 'auto',
                    reason: 'Resource budget exceeded; update cadence reduced.'
                });
            }
            return true;
        }
        if (policy.action === 'suspend') {
            if (record.mode !== 'suspended') {
                setInstanceMode(record.instanceId, 'suspended', {
                    source: 'auto',
                    reason: 'Resource budget exceeded; background work suspended.'
                });
            }
            return true;
        }
        if (policy.action === 'stop') {
            if (record.mode !== 'stopping' && record.mode !== 'stopped') {
                stopInstance(record.instanceId, {
                    source: 'auto',
                    reason: 'Resource budget exceeded; app stopped by policy.'
                });
            }
            return true;
        }
        return false;
    }

    function observeSample(instanceId, sample) {
        sample = sample && typeof sample === 'object' ? sample : {};
        var record = ensureRecord(instanceId, sample.instance);
        if (!record) return null;
        var policy = policyFor(record.appId);
        record.lastSampleAt = finiteNumber(sample.sampledAt, now());
        record.lastCpuPercent = Math.max(0, finiteNumber(sample.cpuPercent, record.lastCpuPercent));
        record.lastMemoryBytes = Math.max(0, finiteNumber(sample.memoryBytes, record.lastMemoryBytes));
        record.overCpu = policy.cpuBudgetPercent > 0 && record.lastCpuPercent > policy.cpuBudgetPercent;
        record.overMemory = policy.memoryBudgetMb > 0 && record.lastMemoryBytes > policy.memoryBudgetMb * MB;

        if (!policy.configured) return recordSnapshot(record);
        if (isSharedPressure(sample)) {
            record.sharedPressure = true;
            record.breachCount = 0;
            record.recoveryCount = 0;
            record.reason = 'Shared VellumOS, TSim, or network pressure; app enforcement withheld.';
            emit('shared-pressure', record);
            return recordSnapshot(record);
        }
        record.sharedPressure = false;

        if (!record.overCpu && !record.overMemory) {
            record.overBudget = false;
            record.breachCount = 0;
            record.recoveryCount += 1;
            if (record.mode === 'throttled' && record.modeSource === 'auto' && record.recoveryCount >= settings.recoverySamples) {
                setInstanceMode(record.instanceId, 'normal', {
                    source: 'auto',
                    reason: 'Resource use returned below budget.'
                });
            }
            return recordSnapshot(record);
        }

        record.overBudget = true;
        record.recoveryCount = 0;
        record.breachCount += 1;
        var reasons = [];
        if (record.overCpu) reasons.push('CPU-ish ' + record.lastCpuPercent.toFixed(1) + '% > ' + policy.cpuBudgetPercent + '%');
        if (record.overMemory) reasons.push('memory-ish ' + Math.round(record.lastMemoryBytes / MB) + ' MB > ' + policy.memoryBudgetMb + ' MB');
        record.reason = reasons.join('; ');
        if (record.breachCount === 1) notifyBudget(record, policy);
        if (record.breachCount >= actionSampleThreshold(policy.priority)) enforce(record, policy);
        emit('sample', record);
        return recordSnapshot(record);
    }

    function ingestSampleResult(result) {
        result = result && typeof result === 'object' ? result : {};
        var samples = Array.isArray(result.samples) ? result.samples : (Array.isArray(result) ? result : []);
        var seen = Object.create(null);
        samples.forEach(function (sample) {
            if (!sample || !sample.instanceId) return;
            seen[sample.instanceId] = true;
            if (!sample.globalHealth && result.globalHealth) sample.globalHealth = result.globalHealth;
            observeSample(sample.instanceId, sample);
        });
        records.forEach(function (record, instanceId) {
            if (seen[instanceId]) return;
            var instance = resolveInstance(instanceId);
            if (!instance || (!instance.appId && !instance.name)) records.delete(instanceId);
        });
        return getSnapshot();
    }

    function monitorNow() {
        if (monitorPending || !Object.keys(policies).length) return Promise.resolve(getSnapshot());
        monitorPending = true;
        var result;
        try { result = host.sample(); } catch (error) { result = Promise.reject(error); }
        return Promise.resolve(result).then(ingestSampleResult, function () {
            return getSnapshot();
        }).then(function (snapshot) {
            monitorPending = false;
            return snapshot;
        }, function (error) {
            monitorPending = false;
            throw error;
        });
    }

    function startMonitor() {
        if (monitorTimer || !configured || !Object.keys(policies).length) return false;
        monitorTimer = host.setRepeatingTimer(function () { monitorNow(); }, settings.monitorIntervalMs);
        return true;
    }

    function stopMonitor() {
        if (!monitorTimer) return false;
        try { host.clearRepeatingTimer(monitorTimer); } catch (_) { }
        monitorTimer = null;
        return true;
    }

    function setPolicy(appId, patch, options) {
        appId = cleanId(appId);
        if (!appId) return null;
        patch = patch && typeof patch === 'object' ? Object.assign({}, patch) : {};
        options = options && typeof options === 'object' ? options : {};
        var current = policyFor(appId);
        if (patch.priority && normalizePriority(patch.priority) !== current.priority && options.keepBudgets !== true) {
            var defaults = priorityDefaults(patch.priority);
            if (patch.cpuBudgetPercent === undefined) patch.cpuBudgetPercent = defaults.cpuBudgetPercent;
            if (patch.memoryBudgetMb === undefined) patch.memoryBudgetMb = defaults.memoryBudgetMb;
            if (patch.throttleMultiplier === undefined) patch.throttleMultiplier = defaults.throttleMultiplier;
        }
        policies[appId] = normalizePolicy(patch, current);
        persistPolicies();
        records.forEach(function (record) {
            if (record.appId === appId) sendControl(record, 'Resource policy updated.');
        });
        startMonitor();
        emit('policy-updated', null, { appId: appId, policy: policyFor(appId) });
        monitorNow();
        return policyFor(appId);
    }

    function resetPolicy(appId) {
        appId = cleanId(appId);
        if (!appId || !policies[appId]) return false;
        delete policies[appId];
        persistPolicies();
        records.forEach(function (record) {
            if (record.appId !== appId) return;
            record.mode = 'normal';
            record.modeSource = 'host';
            record.reason = 'Resource policy reset.';
            sendControl(record);
        });
        if (!Object.keys(policies).length) stopMonitor();
        emit('policy-reset', null, { appId: appId });
        return true;
    }

    function sendCurrent(instanceId, reason) {
        var record = ensureRecord(instanceId);
        if (!record) return false;
        return sendControl(record, reason || record.reason || 'Resource control synchronized.');
    }

    function acknowledge(instanceId, value) {
        var record = ensureRecord(instanceId);
        if (!record) return false;
        record.acknowledgedAt = now();
        record.supported = !!(value && typeof value === 'object');
        if (value && VALID_MODES[value.mode]) record.mode = value.mode;
        emit('acknowledged', record);
        return true;
    }

    function unregisterInstance(instanceId) {
        return records.delete(cleanId(instanceId));
    }

    function decorateTaskManagerRow(row) {
        if (!row || row.closeType !== 'apphost') return row;
        var record = ensureRecord(row.id, { appId: row.appId, name: row.name });
        var policy = policyFor(record.appId);
        row.resourcePriority = policy.priority;
        row.resourcePolicyConfigured = policy.configured;
        row.resourceCpuBudgetPercent = policy.cpuBudgetPercent;
        row.resourceMemoryBudgetMb = policy.memoryBudgetMb;
        row.resourceThrottleMultiplier = policy.throttleMultiplier;
        row.resourceLimitAction = policy.action;
        row.resourceControlMode = record.mode;
        row.resourceControlReason = record.reason;
        row.resourceOverBudget = record.overBudget;
        row.resourceSharedPressure = record.sharedPressure;
        row.resourceControlSupported = record.supported;
        row.resourceLastSampleAt = record.lastSampleAt;
        return row;
    }

    function getSnapshot() {
        return {
            version: VERSION,
            capturedAt: now(),
            monitoring: !!monitorTimer,
            policies: Object.keys(policies).sort().map(function (appId) {
                return { appId: appId, policy: policyFor(appId) };
            }),
            instances: Array.from(records.values()).map(recordSnapshot)
        };
    }

    function subscribe(callback) {
        if (typeof callback !== 'function') throw new TypeError('subscriber must be a function');
        subscribers.push(callback);
        return function () {
            subscribers = subscribers.filter(function (entry) { return entry !== callback; });
        };
    }

    function configure(options) {
        options = options && typeof options === 'object' ? options : {};
        if (options.host && typeof options.host === 'object') {
            Object.keys(host).forEach(function (key) {
                if (options.host[key] !== undefined) host[key] = options.host[key];
            });
        }
        if (options.settings && typeof options.settings === 'object') {
            Object.keys(settings).forEach(function (key) {
                if (options.settings[key] !== undefined) settings[key] = options.settings[key];
            });
        }
        policies = Object.create(null);
        readPolicies();
        configured = true;
        if (options.monitor !== false) startMonitor();
        return api;
    }

    function resetForTests() {
        stopMonitor();
        policies = Object.create(null);
        records.clear();
        subscribers = [];
        monitorPending = false;
        configured = false;
    }

    var api = {
        version: VERSION,
        priorities: Object.keys(VALID_PRIORITIES),
        actions: Object.keys(VALID_ACTIONS),
        configure: configure,
        getPolicy: policyFor,
        setPolicy: setPolicy,
        resetPolicy: resetPolicy,
        setInstanceMode: setInstanceMode,
        stopInstance: stopInstance,
        sendCurrent: sendCurrent,
        acknowledge: acknowledge,
        unregisterInstance: unregisterInstance,
        observeSample: observeSample,
        monitorNow: monitorNow,
        decorateTaskManagerRow: decorateTaskManagerRow,
        getSnapshot: getSnapshot,
        subscribe: subscribe,
        resetForTests: resetForTests
    };

    root.VellumAppResourceManager = Object.freeze(api);
})(typeof window !== 'undefined' ? window : self);
