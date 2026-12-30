(function (global) {
    'use strict';

    var VERSION = '1.0.0';
    var STORE_VERSION = 1;
    var MAX_HISTORY = 100;
    var APP_ERROR_WINDOW_MS = 30000;
    var CORRELATION_WINDOW_MS = 5000;
    var HOST_CORRELATION_MS = 10000;
    var STABLE_RECOVERY_MS = 60000;
    var TSIM_OFFLINE_GRACE_MS = 5000;
    var HEARTBEAT_TIMEOUT_MS = 10000;
    var MONITOR_INTERVAL_MS = 5000;
    var HEARTBEAT_MONITOR_DELAY_MS = MONITOR_INTERVAL_MS + 2500;
    var incidents = [];
    var activeByFingerprint = new Map();
    var instances = new Map();
    var recentAppErrors = [];
    var listeners = [];
    var nextIncidentId = 1;
    var persistTimer = null;
    var monitorTimer = null;
    var lastHeartbeatMonitorAt = 0;
    var configured = false;
    var adapters = {
        now: function () { return Date.now(); },
        read: function () { return null; },
        write: function () { },
        resolveInstance: function () { return null; },
        listInstances: function () { return []; },
        send: function () { return false; },
        getEnvironment: function () { return null; },
        isTsimExpected: function () { return false; },
        log: function () { },
        setTimer: function (callback, delay) { return global.setTimeout(callback, delay); },
        clearTimer: function (timer) { return global.clearTimeout(timer); },
        setInterval: function (callback, delay) { return global.setInterval(callback, delay); },
        clearInterval: function (timer) { return global.clearInterval(timer); }
    };
    var system = {
        browserOnline: typeof global.navigator === 'object' && typeof global.navigator.onLine === 'boolean'
            ? global.navigator.onLine
            : true,
        browserOfflineSince: 0,
        resource: {
            active: false,
            candidateSamples: 0,
            recoverySamples: 0,
            since: 0,
            lastSeenAt: 0,
            summary: '',
            severity: 'warning',
            metrics: {}
        },
        tsim: {
            status: 'unknown',
            expected: false,
            disconnectedSince: 0,
            outageActive: false,
            lastSeenAt: 0,
            lastError: ''
        },
        hostFaultUntil: 0,
        lastHostError: ''
    };

    function currentTime() {
        var value = Number(adapters.now());
        return Number.isFinite(value) ? value : Date.now();
    }

    function cloneValue(value) {
        try { return JSON.parse(JSON.stringify(value)); } catch (_) { return null; }
    }

    function cleanText(value, maxLength) {
        return String(value == null ? '' : value)
            .replace(/[\u0000-\u001f\u007f]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .substring(0, maxLength);
    }

    function sanitizeMessage(value) {
        return cleanText(value, 600)
            .replace(/[a-zA-Z]:\\[^\s]+/g, '[local path]')
            .replace(/file:\/\/\/[^\s]+/gi, '[local file]')
            .replace(/https?:\/\/[^/\s]+/gi, '[origin]')
            .replace(/([?&](?:token|key|secret|password|session|auth)=)[^&\s]+/gi, '$1[redacted]')
            .substring(0, 300);
    }

    function sanitizeSource(value) {
        var source = cleanText(value, 500).replace(/[?#].*$/, '').replace(/\\/g, '/');
        if (!source) return '';
        var parts = source.split('/').filter(Boolean);
        return parts.slice(-2).join('/').substring(0, 160);
    }

    function sanitizeEvidence(value) {
        var source = value && typeof value === 'object' ? value : {};
        var output = {};
        var numericKeys = [
            'missedHeartbeats', 'localErrorsInWindow', 'affectedApps', 'correlationWindowMs',
            'reconnectAttempts', 'cpu', 'eventLoopLagMs', 'eventLoopLoad', 'longTaskPercent',
            'fps', 'frameOverBudget', 'gpu', 'heapRatio'
        ];
        var booleanKeys = ['systemResourcePressure', 'tsimOffline', 'browserOffline', 'browserOnline'];
        numericKeys.forEach(function (key) {
            var number = Number(source[key]);
            if (Number.isFinite(number)) output[key] = Math.max(0, Math.min(1000000000, number));
        });
        booleanKeys.forEach(function (key) {
            if (typeof source[key] === 'boolean') output[key] = source[key];
        });
        if (Array.isArray(source.pendingBackends)) {
            output.pendingBackends = source.pendingBackends.slice(0, 20).map(function (item) {
                return cleanText(item, 60);
            }).filter(Boolean);
        }
        if (source.subsystem !== undefined) {
            output.subsystem = cleanText(source.subsystem, 60);
        }
        return output;
    }

    function normalizeKind(value, fallback) {
        var kind = cleanText(value || fallback, 80).toLowerCase().replace(/[^a-z0-9._-]+/g, '-');
        return kind || fallback || 'health-event';
    }

    function severityRank(value) {
        return { info: 0, warning: 1, error: 2, critical: 3 }[value] || 0;
    }

    function normalizeSeverity(value) {
        var severity = cleanText(value, 20).toLowerCase();
        return ['info', 'warning', 'error', 'critical'].indexOf(severity) !== -1 ? severity : 'warning';
    }

    function normalizeAttribution(value) {
        var attribution = cleanText(value, 30).toLowerCase();
        return ['app', 'vellumos', 'tsim', 'browser', 'unknown', 'user'].indexOf(attribution) !== -1
            ? attribution
            : 'unknown';
    }

    function normalizeConfidence(value) {
        var confidence = cleanText(value, 20).toLowerCase();
        return ['low', 'medium', 'high'].indexOf(confidence) !== -1 ? confidence : 'low';
    }

    function resolveInstanceInfo(instanceId, input) {
        var source = input && typeof input === 'object' ? input : null;
        if (!source) {
            try { source = adapters.resolveInstance(instanceId) || null; } catch (_) { source = null; }
        }
        return source || {};
    }

    function ensureInstance(instanceId, info) {
        var id = cleanText(instanceId, 180);
        if (!id) return null;
        var source = resolveInstanceInfo(id, info);
        var record = instances.get(id);
        if (!record) {
            record = {
                instanceId: id,
                appId: cleanText(source.appId || source.id, 180),
                name: cleanText(source.name || source.appId || id, 120),
                lifecycleState: cleanText(source.lifecycleState, 40) || 'active',
                safeMode: !!source.safeMode,
                status: 'healthy',
                attribution: 'unknown',
                confidence: 'low',
                severity: 'info',
                summary: 'No health issues detected',
                lastError: '',
                lastErrorAt: 0,
                localErrorTimes: [],
                lastIncidentId: '',
                lastActivityAt: currentTime(),
                activityCpu: 0,
                heartbeatEnabled: false,
                lastHeartbeatAt: 0,
                lastPingAt: 0,
                missedHeartbeats: 0,
                restartCount: 0,
                lastRestartAt: 0,
                disposedAt: 0
            };
            instances.set(id, record);
        } else {
            if (source.appId || source.id) record.appId = cleanText(source.appId || source.id, 180);
            if (source.name) record.name = cleanText(source.name, 120);
            if (source.lifecycleState) record.lifecycleState = cleanText(source.lifecycleState, 40);
            if (source.safeMode != null) record.safeMode = !!source.safeMode;
            record.disposedAt = 0;
        }
        return record;
    }

    function incidentFingerprint(input) {
        var stableKind = /(?:resource-pressure|connection-outage|browser-offline|correlated-app-errors)$/.test(input.kind || '');
        return [
            input.scope || 'system',
            input.instanceId || '',
            input.kind || '',
            input.attribution || '',
            stableKind ? '' : cleanText(input.message || input.summary, 100).toLowerCase()
        ].join('|');
    }

    function trimHistory() {
        if (incidents.length > MAX_HISTORY) incidents = incidents.slice(incidents.length - MAX_HISTORY);
        activeByFingerprint.clear();
        incidents.forEach(function (incident) {
            if (incident.status === 'active') activeByFingerprint.set(incident.fingerprint, incident);
        });
    }

    function serializableIncident(incident) {
        return {
            id: incident.id,
            scope: incident.scope,
            instanceId: incident.instanceId,
            appId: incident.appId,
            appName: incident.appName,
            kind: incident.kind,
            status: incident.status,
            severity: incident.severity,
            attribution: incident.attribution,
            confidence: incident.confidence,
            summary: incident.summary,
            message: incident.message,
            source: incident.source,
            occurrences: incident.occurrences,
            firstSeenAt: incident.firstSeenAt,
            lastSeenAt: incident.lastSeenAt,
            resolvedAt: incident.resolvedAt,
            resolution: incident.resolution,
            evidence: sanitizeEvidence(incident.evidence)
        };
    }

    function persistNow() {
        if (persistTimer) {
            try { adapters.clearTimer(persistTimer); } catch (_) { }
            persistTimer = null;
        }
        try {
            adapters.write({
                version: STORE_VERSION,
                savedAt: currentTime(),
                incidents: incidents.slice(-MAX_HISTORY).map(serializableIncident)
            });
        } catch (_) { }
    }

    function schedulePersist() {
        if (persistTimer) return;
        try {
            persistTimer = adapters.setTimer(function () {
                persistTimer = null;
                persistNow();
            }, 100);
        } catch (_) {
            persistNow();
        }
    }

    function loadHistory() {
        var stored = null;
        try { stored = adapters.read(); } catch (_) { stored = null; }
        var source = stored && Array.isArray(stored.incidents) ? stored.incidents : [];
        var runtimeIncidents = incidents.slice();
        var loadedIncidents = source.slice(-MAX_HISTORY).map(function (input) {
            var seenAt = Number(input.lastSeenAt || input.firstSeenAt) || currentTime();
            var incident = {
                id: cleanText(input.id, 80) || ('health_' + (nextIncidentId++)),
                scope: input.scope === 'app' ? 'app' : 'system',
                instanceId: cleanText(input.instanceId, 180),
                appId: cleanText(input.appId, 180),
                appName: cleanText(input.appName, 120),
                kind: normalizeKind(input.kind, 'historical'),
                status: 'resolved',
                severity: normalizeSeverity(input.severity),
                attribution: normalizeAttribution(input.attribution),
                confidence: normalizeConfidence(input.confidence),
                summary: sanitizeMessage(input.summary),
                message: sanitizeMessage(input.message),
                source: sanitizeSource(input.source),
                occurrences: Math.max(1, Number(input.occurrences) || 1),
                firstSeenAt: Number(input.firstSeenAt) || seenAt,
                lastSeenAt: seenAt,
                resolvedAt: Number(input.resolvedAt) || currentTime(),
                resolution: sanitizeMessage(input.resolution || 'Previous session ended'),
                evidence: sanitizeEvidence(input.evidence)
            };
            incident.fingerprint = incidentFingerprint(incident);
            var numericId = parseInt(String(incident.id).replace(/\D+/g, ''), 10);
            if (Number.isFinite(numericId)) nextIncidentId = Math.max(nextIncidentId, numericId + 1);
            return incident;
        });
        incidents = loadedIncidents.concat(runtimeIncidents).slice(-MAX_HISTORY);
        trimHistory();
    }

    function emitChange(reason, detail) {
        var event = Object.assign({ reason: reason, capturedAt: currentTime() }, detail || {});
        listeners.slice().forEach(function (listener) {
            try { listener(event); } catch (_) { }
        });
        try {
            if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
                global.dispatchEvent(new global.CustomEvent('vellumHealthChanged', { detail: event }));
            }
        } catch (_) { }
    }

    function logIncident(incident, isNew) {
        if (!isNew || incident.severity === 'info') return;
        try {
            adapters.log('health-' + incident.attribution, incident.summary, {
                incidentId: incident.id,
                scope: incident.scope,
                appId: incident.appId,
                kind: incident.kind,
                severity: incident.severity,
                confidence: incident.confidence
            });
        } catch (_) { }
    }

    function recomputeInstance(instanceId) {
        var record = instances.get(instanceId);
        if (!record) return;
        var active = incidents.filter(function (incident) {
            return incident.status === 'active' && incident.instanceId === instanceId;
        }).sort(function (left, right) {
            var severityDiff = severityRank(right.severity) - severityRank(left.severity);
            return severityDiff || right.lastSeenAt - left.lastSeenAt;
        });
        if (!active.length) {
            record.status = record.safeMode ? 'safe-mode' : 'healthy';
            record.attribution = 'unknown';
            record.confidence = 'low';
            record.severity = 'info';
            record.summary = record.safeMode ? 'Running in safe mode' : 'No health issues detected';
            record.lastIncidentId = '';
            return;
        }
        var incident = active[0];
        record.lastIncidentId = incident.id;
        record.attribution = incident.attribution;
        record.confidence = incident.confidence;
        record.severity = incident.severity;
        record.summary = incident.summary;
        record.lastError = incident.message || incident.summary;
        record.lastErrorAt = incident.lastSeenAt;
        if (incident.attribution !== 'app') record.status = 'affected';
        else if (incident.kind === 'app-unresponsive') record.status = 'unresponsive';
        else if (incident.severity === 'critical') record.status = 'crashed';
        else if (incident.occurrences >= 3 || incident.severity === 'error') record.status = 'degraded';
        else record.status = 'warning';
    }

    function createIncident(input) {
        var timestamp = currentTime();
        var source = input || {};
        var record = source.instanceId ? ensureInstance(source.instanceId, source.instance) : null;
        var normalized = {
            scope: source.scope === 'app' ? 'app' : 'system',
            instanceId: record ? record.instanceId : cleanText(source.instanceId, 180),
            appId: record ? record.appId : cleanText(source.appId, 180),
            appName: record ? record.name : cleanText(source.appName, 120),
            kind: normalizeKind(source.kind, 'health-event'),
            severity: normalizeSeverity(source.severity),
            attribution: normalizeAttribution(source.attribution),
            confidence: normalizeConfidence(source.confidence),
            summary: sanitizeMessage(source.summary || source.message || 'Health event'),
            message: sanitizeMessage(source.message || source.summary || ''),
            source: sanitizeSource(source.source),
            evidence: sanitizeEvidence(source.evidence)
        };
        normalized.fingerprint = incidentFingerprint(normalized);
        var incident = activeByFingerprint.get(normalized.fingerprint);
        var isNew = false;
        if (incident) {
            incident.lastSeenAt = timestamp;
            incident.occurrences += 1;
            if (severityRank(normalized.severity) > severityRank(incident.severity)) incident.severity = normalized.severity;
            incident.confidence = normalized.confidence;
            incident.evidence = normalized.evidence;
        } else {
            isNew = true;
            incident = Object.assign({
                id: 'health_' + (nextIncidentId++),
                status: 'active',
                occurrences: 1,
                firstSeenAt: timestamp,
                lastSeenAt: timestamp,
                resolvedAt: 0,
                resolution: ''
            }, normalized);
            incidents.push(incident);
            activeByFingerprint.set(incident.fingerprint, incident);
            trimHistory();
        }
        if (record) recomputeInstance(record.instanceId);
        logIncident(incident, isNew);
        schedulePersist();
        emitChange(isNew ? 'incident-created' : 'incident-updated', { incidentId: incident.id, instanceId: incident.instanceId });
        return incident;
    }

    function resolveIncident(incident, resolution) {
        if (!incident || incident.status !== 'active') return false;
        incident.status = 'resolved';
        incident.resolvedAt = currentTime();
        incident.resolution = sanitizeMessage(resolution || 'Recovered');
        activeByFingerprint.delete(incident.fingerprint);
        if (incident.instanceId) recomputeInstance(incident.instanceId);
        schedulePersist();
        emitChange('incident-resolved', { incidentId: incident.id, instanceId: incident.instanceId });
        return true;
    }

    function resolveWhere(predicate, resolution) {
        var changed = 0;
        incidents.forEach(function (incident) {
            if (incident.status === 'active' && predicate(incident) && resolveIncident(incident, resolution)) changed += 1;
        });
        return changed;
    }

    function isNetworkLike(input) {
        var source = input || {};
        var text = [source.kind, source.message, source.source, source.dependency].join(' ').toLowerCase();
        return source.dependency === 'network' || source.dependency === 'tsim' || source.dependency === 'server' ||
            /websocket|network|offline|connection|server|fetch|relay|room-sync|timeout/.test(text);
    }

    function classifyAppSignal(input) {
        var networkLike = isNetworkLike(input);
        if (!system.browserOnline && networkLike) {
            return { attribution: 'browser', confidence: 'high', summaryPrefix: 'Browser is offline: ' };
        }
        if (system.tsim.outageActive && networkLike) {
            return { attribution: 'tsim', confidence: 'high', summaryPrefix: 'TSim is unavailable: ' };
        }
        if (system.resource.active) {
            return { attribution: 'vellumos', confidence: 'high', summaryPrefix: 'VellumOS is under resource pressure: ' };
        }
        if (system.hostFaultUntil > currentTime()) {
            return { attribution: 'vellumos', confidence: 'medium', summaryPrefix: 'Shared VellumOS failure: ' };
        }
        return { attribution: 'app', confidence: input && input.fatal ? 'high' : 'low', summaryPrefix: '' };
    }

    function reclassifyIncident(incident, attribution, confidence, prefix) {
        if (!incident || incident.status !== 'active' || incident.attribution === attribution) return;
        activeByFingerprint.delete(incident.fingerprint);
        incident.attribution = attribution;
        incident.confidence = confidence;
        incident.summary = sanitizeMessage((prefix || '') + (incident.message || incident.summary));
        incident.fingerprint = incidentFingerprint(incident);
        activeByFingerprint.set(incident.fingerprint, incident);
        if (incident.instanceId) recomputeInstance(incident.instanceId);
    }

    function correlateAppErrors() {
        var timestamp = currentTime();
        recentAppErrors = recentAppErrors.filter(function (entry) {
            return timestamp - entry.time <= CORRELATION_WINDOW_MS;
        });
        var localCandidates = recentAppErrors.filter(function (entry) {
            var incident = incidents.find(function (item) { return item.id === entry.incidentId; });
            return incident && incident.status === 'active' && incident.attribution === 'app';
        });
        var appKeys = new Set();
        localCandidates.forEach(function (entry) { appKeys.add(entry.appId || entry.instanceId); });
        if (appKeys.size < 2) return;
        var attribution = system.tsim.outageActive && localCandidates.some(function (entry) { return entry.networkLike; })
            ? 'tsim'
            : 'vellumos';
        var prefix = attribution === 'tsim' ? 'TSim shared failure: ' : 'Shared VellumOS failure: ';
        localCandidates.forEach(function (entry) {
            var incident = incidents.find(function (item) { return item.id === entry.incidentId; });
            reclassifyIncident(incident, attribution, 'high', prefix);
        });
        if (attribution === 'vellumos') {
            system.lastHostError = 'Several different apps failed at the same time';
            system.hostFaultUntil = Math.max(system.hostFaultUntil, timestamp + HOST_CORRELATION_MS);
        }
        createIncident({
            scope: 'system',
            kind: attribution === 'tsim' ? 'tsim-correlated-app-errors' : 'vellumos-correlated-app-errors',
            severity: 'error',
            attribution: attribution,
            confidence: 'high',
            summary: attribution === 'tsim'
                ? 'Several apps were affected by the same TSim outage'
                : 'Several different apps failed at the same time',
            evidence: { affectedApps: appKeys.size, correlationWindowMs: CORRELATION_WINDOW_MS }
        });
    }

    function reportAppError(instanceId, input) {
        var source = input || {};
        var record = ensureInstance(instanceId, source.instance);
        if (!record) return null;
        var timestamp = currentTime();
        record.localErrorTimes = record.localErrorTimes.filter(function (time) { return timestamp - time <= APP_ERROR_WINDOW_MS; });
        var classification = classifyAppSignal(source);
        if (classification.attribution === 'app') record.localErrorTimes.push(timestamp);
        var occurrenceCount = record.localErrorTimes.length;
        var severity = source.fatal ? 'critical' : (occurrenceCount >= 3 ? 'error' : normalizeSeverity(source.severity || 'warning'));
        var message = sanitizeMessage(source.message || source.reason || 'Unhandled app error');
        var incident = createIncident({
            scope: 'app',
            instanceId: record.instanceId,
            instance: record,
            kind: normalizeKind(source.kind, source.fatal ? 'app-crash' : 'app-runtime-error'),
            severity: severity,
            attribution: classification.attribution,
            confidence: classification.attribution === 'app' && occurrenceCount >= 3 ? 'medium' : classification.confidence,
            summary: classification.summaryPrefix + (message || 'App runtime error'),
            message: message,
            source: source.source,
            evidence: {
                missedHeartbeats: Math.max(0, Number(source.evidence && source.evidence.missedHeartbeats) || 0),
                localErrorsInWindow: occurrenceCount,
                systemResourcePressure: !!system.resource.active,
                tsimOffline: !!system.tsim.outageActive,
                browserOffline: !system.browserOnline
            }
        });
        record.lastError = message;
        record.lastErrorAt = timestamp;
        recentAppErrors.push({
            time: timestamp,
            instanceId: record.instanceId,
            appId: record.appId,
            incidentId: incident.id,
            networkLike: isNetworkLike(source)
        });
        correlateAppErrors();
        recomputeInstance(record.instanceId);
        return incident;
    }

    function reportAppUnresponsive(instanceId, input) {
        var source = Object.assign({}, input || {}, {
            kind: 'app-unresponsive',
            message: (input && input.message) || 'App did not answer health checks',
            severity: 'error',
            fatal: false
        });
        return reportAppError(instanceId, source);
    }

    function reportStartupIssue(instanceId, input) {
        var source = input || {};
        var pending = Array.isArray(source.pendingBackends) ? source.pendingBackends.map(function (item) { return cleanText(item, 60); }) : [];
        var dependency = pending.some(function (item) { return /server|network|room|tsim|websocket/i.test(item); }) ? 'server' : 'host';
        var classification = dependency === 'server'
            ? { attribution: 'tsim', confidence: system.tsim.outageActive ? 'high' : 'medium', summaryPrefix: 'Waiting for TSim: ' }
            : { attribution: 'vellumos', confidence: 'high', summaryPrefix: 'Waiting for VellumOS: ' };
        return createIncident({
            scope: 'app',
            instanceId: instanceId,
            kind: 'app-startup-blocked',
            severity: 'warning',
            attribution: classification.attribution,
            confidence: classification.confidence,
            summary: classification.summaryPrefix + (source.message || ('Startup dependency unavailable: ' + (pending.join(', ') || 'unknown'))),
            message: source.message || ('Pending: ' + pending.join(', ')),
            evidence: { pendingBackends: pending }
        });
    }

    function reportStartupSubsystem(input) {
        var source = input || {};
        var subsystem = normalizeKind(source.subsystem, 'unknown');
        var kind = 'vellumos-startup-' + subsystem;
        var status = cleanText(source.status, 30).toLowerCase();
        if (status === 'ready') {
            return resolveWhere(function (incident) {
                return incident.scope === 'system' && incident.kind === kind;
            }, cleanText(source.title || subsystem, 120) + ' recovered');
        }
        if (status !== 'degraded' && status !== 'unavailable') return null;
        var external = subsystem === 'external';
        var title = cleanText(source.title || subsystem, 120);
        var message = sanitizeMessage(source.message || (title + ' is not fully available'));
        return createIncident({
            scope: 'system',
            kind: kind,
            severity: status === 'unavailable' ? 'error' : 'warning',
            attribution: external ? 'tsim' : 'vellumos',
            confidence: 'high',
            summary: title + ' started in ' + status + ' mode: ' + message,
            message: message,
            evidence: { subsystem: subsystem }
        });
    }

    function reportHostError(input) {
        var source = input || {};
        var message = sanitizeMessage(source.message || source.reason || 'Unhandled VellumOS error');
        var kind = normalizeKind(source.kind, 'vellumos-runtime-error');
        var resourceOnly = kind === 'vellumos-resource-error';
        if (!resourceOnly) {
            system.lastHostError = message;
            system.hostFaultUntil = Math.max(system.hostFaultUntil, currentTime() + HOST_CORRELATION_MS);
        }
        return createIncident({
            scope: 'system',
            kind: kind,
            severity: normalizeSeverity(source.severity || (resourceOnly ? 'warning' : 'error')),
            attribution: 'vellumos',
            confidence: resourceOnly ? 'low' : 'medium',
            summary: (resourceOnly ? 'VellumOS resource failed: ' : 'VellumOS host error: ') + message,
            message: message,
            source: source.source
        });
    }

    function activateBrowserOutage() {
        if (!system.browserOfflineSince) system.browserOfflineSince = currentTime();
        createIncident({
            scope: 'system',
            kind: 'browser-offline',
            severity: 'warning',
            attribution: 'browser',
            confidence: 'high',
            summary: 'Browser network connection is offline'
        });
    }

    function setBrowserOnline(online) {
        var nextOnline = online !== false;
        if (system.browserOnline === nextOnline) return false;
        system.browserOnline = nextOnline;
        if (!nextOnline) activateBrowserOutage();
        else {
            system.browserOfflineSince = 0;
            resolveWhere(function (incident) { return incident.attribution === 'browser'; }, 'Browser network restored');
        }
        emitChange('browser-network', { online: nextOnline });
        return true;
    }

    function updateTsimStatus(input) {
        var source = input || {};
        var timestamp = currentTime();
        var expected = source.expected;
        if (expected == null) {
            try { expected = adapters.isTsimExpected(source); } catch (_) { expected = false; }
        }
        system.tsim.expected = !!expected;
        system.tsim.lastSeenAt = timestamp;
        system.tsim.lastError = sanitizeMessage(source.lastError || source.error || '');
        var connected = source.connected === true || source.fullySubscribed === true;
        var connecting = source.connecting === true || source.reconnectScheduled === true;
        if (connected) {
            system.tsim.status = 'online';
            system.tsim.disconnectedSince = 0;
            if (system.tsim.outageActive) {
                system.tsim.outageActive = false;
                resolveWhere(function (incident) {
                    return incident.attribution === 'tsim';
                }, 'TSim connection restored');
            }
            return system.tsim.status;
        }
        if (!system.tsim.expected) {
            system.tsim.status = 'not-required';
            system.tsim.disconnectedSince = 0;
            return system.tsim.status;
        }
        if (!system.tsim.disconnectedSince) system.tsim.disconnectedSince = timestamp;
        var disconnectedFor = timestamp - system.tsim.disconnectedSince;
        var attempts = Math.max(0, Number(source.reconnectAttempts) || 0);
        if (connecting && disconnectedFor < TSIM_OFFLINE_GRACE_MS && attempts < 2) {
            system.tsim.status = 'connecting';
            return system.tsim.status;
        }
        if (disconnectedFor >= TSIM_OFFLINE_GRACE_MS || attempts >= 2 || !system.browserOnline) {
            system.tsim.status = 'offline';
            if (!system.tsim.outageActive) {
                system.tsim.outageActive = true;
                createIncident({
                    scope: 'system',
                    kind: 'tsim-connection-outage',
                    severity: 'warning',
                    attribution: 'tsim',
                    confidence: system.browserOnline ? 'high' : 'medium',
                    summary: system.browserOnline ? 'TSim connection is unavailable' : 'TSim is unavailable while the browser is offline',
                    message: system.tsim.lastError,
                    evidence: { reconnectAttempts: attempts, browserOnline: system.browserOnline }
                });
            }
        } else {
            system.tsim.status = 'connecting';
        }
        return system.tsim.status;
    }

    function performanceEvidence(snapshot) {
        var perf = snapshot && snapshot.performance || snapshot || {};
        var cpu = perf.cpu || {};
        var gpu = perf.gpu || {};
        var memory = perf.memory || null;
        var usedHeap = Number(memory && memory.usedJSHeapSize) || 0;
        var heapLimit = Number(memory && memory.jsHeapSizeLimit) || 0;
        return {
            cpu: Math.max(0, Number(cpu.estimatedLoadPercent) || 0),
            eventLoopLagMs: Math.max(0, Number(cpu.eventLoopLagMs) || 0),
            eventLoopLoad: Math.max(0, Number(cpu.eventLoopLoadPercent) || 0),
            longTaskPercent: Math.max(0, Number(cpu.longTaskPercent) || 0),
            fps: Math.max(0, Number(perf.fps) || 0),
            frameOverBudget: Math.max(0, Number(perf.frameOverBudgetPercent) || 0),
            gpu: Math.max(0, Number(gpu.estimatedLoadPercent) || 0),
            heapRatio: heapLimit > 0 ? Math.max(0, Math.min(1, usedHeap / heapLimit)) : 0
        };
    }

    function evaluateResourcePressure(metrics) {
        var reasons = [];
        if (metrics.cpu >= 85) reasons.push('CPU-ish ' + Math.round(metrics.cpu) + '%');
        if (metrics.eventLoopLagMs >= 80 || metrics.eventLoopLoad >= 60) reasons.push('event-loop delay ' + Math.round(metrics.eventLoopLagMs) + ' ms');
        if (metrics.longTaskPercent >= 35) reasons.push('long tasks ' + Math.round(metrics.longTaskPercent) + '%');
        if (metrics.fps > 0 && metrics.fps <= 20) reasons.push('FPS ' + Math.round(metrics.fps));
        if (metrics.frameOverBudget >= 80) reasons.push('frame budget ' + Math.round(metrics.frameOverBudget) + '%');
        if (metrics.heapRatio >= 0.9) reasons.push('memory ' + Math.round(metrics.heapRatio * 100) + '%');
        if (metrics.gpu >= 95 && metrics.fps > 0 && metrics.fps <= 25) reasons.push('GPU-ish ' + Math.round(metrics.gpu) + '%');
        var active = metrics.heapRatio >= 0.9 || reasons.length >= 2;
        return { active: active, reasons: reasons };
    }

    function activateResourcePressure(metrics, reasons) {
        var timestamp = currentTime();
        if (!system.resource.active && !system.resource.since) system.resource.since = timestamp;
        system.resource.active = true;
        system.resource.lastSeenAt = timestamp;
        system.resource.metrics = cloneValue(metrics) || {};
        system.resource.summary = reasons.join(', ');
        system.resource.severity = metrics.heapRatio >= 0.96 || metrics.eventLoopLagMs >= 200 ? 'error' : 'warning';
        createIncident({
            scope: 'system',
            kind: 'vellumos-resource-pressure',
            severity: system.resource.severity,
            attribution: 'vellumos',
            confidence: 'high',
            summary: 'VellumOS resource pressure: ' + system.resource.summary,
            evidence: cloneValue(metrics) || {}
        });
    }

    function sampleEnvironment(input) {
        var source = input || {};
        if (source.browserOnline != null) setBrowserOnline(source.browserOnline);
        if (source.webSocketStatus) updateTsimStatus(source.webSocketStatus);
        var metrics = performanceEvidence(source.snapshot || source.performance || {});
        var pressure = evaluateResourcePressure(metrics);
        if (pressure.active) {
            if (!system.resource.active && system.resource.candidateSamples === 0) system.resource.since = currentTime();
            system.resource.candidateSamples += 1;
            system.resource.recoverySamples = 0;
            if (system.resource.active || system.resource.candidateSamples >= 2) {
                activateResourcePressure(metrics, pressure.reasons);
            }
        } else {
            system.resource.candidateSamples = 0;
            if (!system.resource.active) system.resource.since = 0;
            if (system.resource.active) {
                system.resource.recoverySamples += 1;
                if (system.resource.recoverySamples >= 3) {
                    system.resource.active = false;
                    system.resource.recoverySamples = 0;
                    system.resource.since = 0;
                    system.resource.summary = '';
                    resolveWhere(function (incident) {
                        return incident.kind === 'vellumos-resource-pressure' ||
                            (incident.attribution === 'vellumos' && incident.evidence && incident.evidence.systemResourcePressure);
                    }, 'Resource pressure returned to normal');
                }
            }
        }
        var processRows = Array.isArray(source.processes) ? source.processes : [];
        processRows.forEach(function (row) {
            var record = ensureInstance(row.id, row);
            if (!record) return;
            record.activityCpu = Math.max(0, Number(row.cpuLoadPercent) || 0);
            record.lastActivityAt = currentTime();
        });
        recoverStableInstances();
        return getSnapshot();
    }

    function recoverStableInstances() {
        var timestamp = currentTime();
        if (system.hostFaultUntil && timestamp >= system.hostFaultUntil) {
            system.hostFaultUntil = 0;
            resolveWhere(function (incident) {
                return incident.scope === 'system' && incident.attribution === 'vellumos' &&
                    (incident.kind === 'vellumos-runtime-error' || incident.kind === 'vellumos-unhandled-rejection');
            }, 'No further shared VellumOS errors');
        }
        if (!system.resource.active && system.hostFaultUntil === 0) {
            resolveWhere(function (incident) {
                if (incident.scope !== 'system' || incident.attribution !== 'vellumos') return false;
                if (timestamp - incident.lastSeenAt < STABLE_RECOVERY_MS) return false;
                return incident.kind === 'vellumos-resource-error' || incident.kind === 'vellumos-correlated-app-errors';
            }, 'VellumOS remained stable for one minute');
        }
        instances.forEach(function (record) {
            if (!record.lastErrorAt || timestamp - record.lastErrorAt < STABLE_RECOVERY_MS) return;
            resolveWhere(function (incident) {
                if (incident.instanceId !== record.instanceId || incident.severity === 'critical' || incident.kind === 'app-unresponsive') return false;
                if (incident.attribution === 'app') return true;
                return incident.attribution === 'vellumos' && !system.resource.active && system.hostFaultUntil === 0;
            }, 'No further local errors for one minute');
            record.localErrorTimes = [];
            recomputeInstance(record.instanceId);
        });
    }

    function registerInstance(instanceId, info) {
        var record = ensureInstance(instanceId, info);
        if (!record) return null;
        record.lifecycleState = cleanText(info && info.lifecycleState, 40) || record.lifecycleState;
        record.safeMode = !!(info && info.safeMode);
        recomputeInstance(record.instanceId);
        emitChange('instance-registered', { instanceId: record.instanceId });
        return getInstanceHealth(record.instanceId);
    }

    function setInstanceState(instanceId, state) {
        var id = cleanText(instanceId, 180);
        var record = instances.get(id) || ensureInstance(id);
        if (!record) return false;
        var previousState = record.lifecycleState;
        var nextState = cleanText(state, 40) || previousState;
        record.lifecycleState = nextState;
        if (nextState !== previousState) {
            // A lifecycle transition can also replace the postMessage target
            // (for example embedded iframe <-> pop-out). Do not attribute a
            // probe sent to the previous target to the new runtime surface.
            record.lastPingAt = 0;
            record.lastHeartbeatAt = currentTime() - 1;
            record.missedHeartbeats = 0;
            resolveWhere(function (incident) {
                return incident.instanceId === record.instanceId && incident.kind === 'app-unresponsive';
            }, 'App runtime surface changed');
        }
        if (record.lifecycleState === 'disposed') record.disposedAt = currentTime();
        return true;
    }

    function disposeInstance(instanceId) {
        var record = instances.get(String(instanceId || ''));
        if (!record) return false;
        record.lifecycleState = 'disposed';
        record.disposedAt = currentTime();
        record.heartbeatEnabled = false;
        resolveWhere(function (incident) {
            return incident.instanceId === record.instanceId;
        }, 'App instance stopped');
        return true;
    }

    function rebindInstance(previousInstanceId, nextInstanceId, info) {
        var previousId = String(previousInstanceId || '');
        var nextId = String(nextInstanceId || '');
        var record = instances.get(previousId);
        if (!record || !nextId) return false;
        instances.delete(previousId);
        record.instanceId = nextId;
        var source = resolveInstanceInfo(nextId, info);
        if (source.appId) record.appId = cleanText(source.appId, 180);
        if (source.name) record.name = cleanText(source.name, 120);
        instances.set(nextId, record);
        incidents.forEach(function (incident) {
            if (incident.instanceId !== previousId) return;
            activeByFingerprint.delete(incident.fingerprint);
            incident.instanceId = nextId;
            incident.fingerprint = incidentFingerprint(incident);
            if (incident.status === 'active') activeByFingerprint.set(incident.fingerprint, incident);
        });
        recentAppErrors.forEach(function (entry) { if (entry.instanceId === previousId) entry.instanceId = nextId; });
        emitChange('instance-rebound', { previousInstanceId: previousId, instanceId: nextId });
        return true;
    }

    function noteActivity(instanceId) {
        var record = ensureInstance(instanceId);
        if (!record) return false;
        record.lastActivityAt = currentTime();
        if (record.missedHeartbeats || record.lastError === 'App missed 2 health checks') {
            record.lastHeartbeatAt = record.lastActivityAt;
            record.lastPingAt = 0;
            record.missedHeartbeats = 0;
            resolveWhere(function (incident) {
                return incident.instanceId === record.instanceId && incident.kind === 'app-unresponsive';
            }, 'App sent a validated host message');
            recomputeInstance(record.instanceId);
        }
        return true;
    }

    function enableHeartbeat(instanceId, enabled) {
        var record = ensureInstance(instanceId);
        if (!record) return false;
        record.heartbeatEnabled = enabled !== false;
        record.lastHeartbeatAt = currentTime() - 1;
        record.lastPingAt = 0;
        record.missedHeartbeats = 0;
        return true;
    }

    function receiveHeartbeat(instanceId) {
        var record = ensureInstance(instanceId);
        if (!record) return false;
        record.lastHeartbeatAt = currentTime();
        record.missedHeartbeats = 0;
        resolveWhere(function (incident) {
            return incident.instanceId === record.instanceId && incident.kind === 'app-unresponsive';
        }, 'App answered health check');
        recomputeInstance(record.instanceId);
        return true;
    }

    function runHeartbeatChecks() {
        var timestamp = currentTime();
        var monitorDelayed = lastHeartbeatMonitorAt > 0
            && timestamp - lastHeartbeatMonitorAt > HEARTBEAT_MONITOR_DELAY_MS;
        lastHeartbeatMonitorAt = timestamp;
        instances.forEach(function (record) {
            if (!record.heartbeatEnabled || record.lifecycleState === 'disposed' || record.lifecycleState === 'suspended') return;
            var heartbeatPending = record.lastPingAt && record.lastHeartbeatAt < record.lastPingAt;
            if (monitorDelayed && heartbeatPending) {
                // The host timer was late, so it cannot prove that only this app
                // was unresponsive. Abandon the stale probe and send a fresh one.
                record.lastPingAt = 0;
                heartbeatPending = false;
            } else if (heartbeatPending && timestamp - record.lastPingAt >= HEARTBEAT_TIMEOUT_MS) {
                record.missedHeartbeats += 1;
                record.lastPingAt = 0;
                heartbeatPending = false;
                if (record.missedHeartbeats === 2) {
                    reportAppUnresponsive(record.instanceId, {
                        message: 'App missed ' + record.missedHeartbeats + ' health checks',
                        evidence: { missedHeartbeats: record.missedHeartbeats }
                    });
                }
            }
            if (heartbeatPending) return;
            try {
                if (adapters.send(record.instanceId, { type: 'coc-host-health-ping', timestamp: timestamp })) {
                    record.lastPingAt = timestamp;
                }
            } catch (_) { }
        });
    }

    function markHealthy(instanceId, reason) {
        var record = ensureInstance(instanceId);
        if (!record) return false;
        resolveWhere(function (incident) { return incident.instanceId === record.instanceId; }, reason || 'Marked healthy');
        record.localErrorTimes = [];
        record.missedHeartbeats = 0;
        record.lastError = '';
        record.lastErrorAt = 0;
        recomputeInstance(record.instanceId);
        return true;
    }

    function resolveAppKind(instanceId, kind, reason) {
        var record = ensureInstance(instanceId);
        var normalizedKind = normalizeKind(kind, 'app-runtime-error');
        if (!record) return 0;
        var changed = resolveWhere(function (incident) {
            return incident.instanceId === record.instanceId && incident.kind === normalizedKind;
        }, reason || 'App recovered');
        recomputeInstance(record.instanceId);
        return changed;
    }

    function recordRecovery(instanceId, mode) {
        var record = ensureInstance(instanceId);
        if (!record) return null;
        var safeMode = mode === 'safe-mode';
        var automatic = mode === 'automatic-restart';
        var summary = safeMode
            ? 'App restarted in safe mode'
            : automatic
            ? 'App restarted automatically after isolation'
            : 'App restarted by user';
        record.restartCount += 1;
        record.lastRestartAt = currentTime();
        record.safeMode = safeMode;
        markHealthy(record.instanceId, summary);
        var incident = createIncident({
            scope: 'app',
            instanceId: record.instanceId,
            kind: safeMode ? 'app-safe-mode-restart' : automatic ? 'app-automatic-restart' : 'app-manual-restart',
            severity: 'info',
            attribution: automatic ? 'app' : 'user',
            confidence: 'high',
            summary: summary
        });
        resolveIncident(incident, 'Recovery action completed');
        return serializableIncident(incident);
    }

    function getGlobalStatus() {
        if (!system.browserOnline) {
            return { status: 'offline', attribution: 'browser', severity: 'warning', summary: 'Browser network is offline' };
        }
        if (system.resource.active) {
            return { status: 'constrained', attribution: 'vellumos', severity: system.resource.severity, summary: 'VellumOS resource pressure: ' + system.resource.summary };
        }
        if (system.hostFaultUntil > currentTime()) {
            return { status: 'degraded', attribution: 'vellumos', severity: 'error', summary: 'Recent shared VellumOS error: ' + system.lastHostError };
        }
        if (system.tsim.outageActive) {
            return { status: 'external', attribution: 'tsim', severity: 'warning', summary: 'TSim connection is unavailable; VellumOS may still work locally' };
        }
        return { status: 'healthy', attribution: 'unknown', severity: 'info', summary: 'No shared health issues detected' };
    }

    function getInstanceHealth(instanceId) {
        var record = ensureInstance(instanceId);
        if (!record) return null;
        var result = {
            instanceId: record.instanceId,
            appId: record.appId,
            name: record.name,
            lifecycleState: record.lifecycleState,
            safeMode: record.safeMode,
            status: record.status,
            attribution: record.attribution,
            confidence: record.confidence,
            severity: record.severity,
            summary: record.summary,
            lastError: record.lastError,
            lastErrorAt: record.lastErrorAt,
            lastIncidentId: record.lastIncidentId,
            activityCpu: record.activityCpu,
            heartbeatEnabled: record.heartbeatEnabled,
            missedHeartbeats: record.missedHeartbeats,
            restartCount: record.restartCount,
            lastRestartAt: record.lastRestartAt
        };
        var globalStatus = getGlobalStatus();
        if (system.resource.active || system.hostFaultUntil > currentTime()) {
            result.status = 'affected';
            result.attribution = 'vellumos';
            result.confidence = 'high';
            result.severity = globalStatus.severity;
            result.summary = globalStatus.summary;
        } else if (result.status === 'healthy' && record.activityCpu >= 60) {
            result.status = 'busy';
            result.attribution = 'unknown';
            result.confidence = 'low';
            result.severity = 'info';
            result.summary = 'High activity estimate; not confirmed as an app fault';
        }
        return result;
    }

    function getSnapshot() {
        var active = incidents.filter(function (incident) { return incident.status === 'active'; });
        var globalStatus = getGlobalStatus();
        return {
            version: VERSION,
            capturedAt: currentTime(),
            global: Object.assign({}, globalStatus, {
                resource: cloneValue(system.resource),
                tsim: cloneValue(system.tsim),
                browserOnline: system.browserOnline
            }),
            totals: {
                activeIncidents: active.length,
                appIncidents: active.filter(function (incident) { return incident.scope === 'app'; }).length,
                systemIncidents: active.filter(function (incident) { return incident.scope === 'system'; }).length,
                affectedApps: Array.from(instances.values()).filter(function (record) {
                    if (record.lifecycleState === 'disposed') return false;
                    var health = getInstanceHealth(record.instanceId);
                    return health && ['healthy', 'safe-mode', 'busy'].indexOf(health.status) === -1;
                }).length
            },
            instances: Array.from(instances.values()).filter(function (record) { return record.lifecycleState !== 'disposed'; }).map(function (record) {
                return getInstanceHealth(record.instanceId);
            }),
            incidents: incidents.slice().sort(function (left, right) { return right.lastSeenAt - left.lastSeenAt; }).map(serializableIncident)
        };
    }

    function clearResolved() {
        var before = incidents.length;
        incidents = incidents.filter(function (incident) { return incident.status === 'active'; });
        trimHistory();
        schedulePersist();
        emitChange('history-cleared', { removed: before - incidents.length });
        return before - incidents.length;
    }

    function onChange(listener) {
        if (typeof listener !== 'function') return function () { };
        if (listeners.indexOf(listener) === -1) listeners.push(listener);
        return function () {
            var index = listeners.indexOf(listener);
            if (index >= 0) listeners.splice(index, 1);
        };
    }

    function monitorNow() {
        var environment = null;
        try { environment = adapters.getEnvironment(); } catch (_) { environment = null; }
        if (environment) sampleEnvironment(environment);
        runHeartbeatChecks();
        recoverStableInstances();
        return getSnapshot();
    }

    function startMonitor() {
        if (monitorTimer) return;
        try { monitorTimer = adapters.setInterval(monitorNow, MONITOR_INTERVAL_MS); } catch (_) { monitorTimer = null; }
    }

    function stopMonitor() {
        if (!monitorTimer) return;
        try { adapters.clearInterval(monitorTimer); } catch (_) { }
        monitorTimer = null;
    }

    function configure(nextAdapters) {
        var next = nextAdapters || {};
        ['now', 'read', 'write', 'resolveInstance', 'listInstances', 'send', 'getEnvironment', 'isTsimExpected', 'log',
            'setTimer', 'clearTimer', 'setInterval', 'clearInterval'].forEach(function (key) {
            if (typeof next[key] === 'function') adapters[key] = next[key];
        });
        if (next.load !== false) loadHistory();
        var listed = [];
        try { listed = adapters.listInstances() || []; } catch (_) { listed = []; }
        if (Array.isArray(listed)) {
            listed.forEach(function (item) { if (item && item.instanceId) registerInstance(item.instanceId, item); });
        }
        configured = true;
        if (next.monitor !== false) startMonitor();
        return api;
    }

    function resetForTests() {
        stopMonitor();
        if (persistTimer) {
            try { adapters.clearTimer(persistTimer); } catch (_) { }
            persistTimer = null;
        }
        incidents = [];
        activeByFingerprint.clear();
        instances.clear();
        recentAppErrors = [];
        nextIncidentId = 1;
        lastHeartbeatMonitorAt = 0;
        system.browserOnline = true;
        system.browserOfflineSince = 0;
        system.resource = { active: false, candidateSamples: 0, recoverySamples: 0, since: 0, lastSeenAt: 0, summary: '', severity: 'warning', metrics: {} };
        system.tsim = { status: 'unknown', expected: false, disconnectedSince: 0, outageActive: false, lastSeenAt: 0, lastError: '' };
        system.hostFaultUntil = 0;
        system.lastHostError = '';
    }

    var api = {
        version: VERSION,
        configure: configure,
        registerInstance: registerInstance,
        setInstanceState: setInstanceState,
        disposeInstance: disposeInstance,
        rebindInstance: rebindInstance,
        noteActivity: noteActivity,
        enableHeartbeat: enableHeartbeat,
        receiveHeartbeat: receiveHeartbeat,
        reportAppError: reportAppError,
        reportAppUnresponsive: reportAppUnresponsive,
        reportStartupIssue: reportStartupIssue,
        reportStartupSubsystem: reportStartupSubsystem,
        reportHostError: reportHostError,
        setBrowserOnline: setBrowserOnline,
        updateTsimStatus: updateTsimStatus,
        sampleEnvironment: sampleEnvironment,
        monitorNow: monitorNow,
        markHealthy: markHealthy,
        resolveAppKind: resolveAppKind,
        recordRecovery: recordRecovery,
        getInstanceHealth: getInstanceHealth,
        getSnapshot: getSnapshot,
        clearResolved: clearResolved,
        flush: persistNow,
        onChange: onChange,
        resetForTests: resetForTests,
        isConfigured: function () { return configured; }
    };

    global.VellumHealth = Object.freeze(api);

    if (typeof global.addEventListener === 'function') {
        global.addEventListener('online', function () { setBrowserOnline(true); });
        global.addEventListener('offline', function () { setBrowserOnline(false); });
        global.addEventListener('wsConnectionStatusChanged', function (event) {
            updateTsimStatus(event && event.detail || {});
        });
        global.addEventListener('error', function (event) {
            if (event && event.__vellumAppHealthHandled) return;
            var target = event && event.target;
            if (target && target.classList && target.classList.contains('app-host-frame')) return;
            reportHostError({
                kind: event && event.target && event.target !== global ? 'vellumos-resource-error' : 'vellumos-runtime-error',
                message: event && (event.message || (event.target && (event.target.src || event.target.href))) || 'VellumOS resource failed',
                source: event && event.filename || '',
                severity: 'error'
            });
        }, true);
        global.addEventListener('unhandledrejection', function (event) {
            var reason = event && event.reason;
            reportHostError({
                kind: 'vellumos-unhandled-rejection',
                message: reason && reason.message || reason || 'Unhandled VellumOS promise rejection',
                severity: 'error'
            });
        });
    }
})(window);
