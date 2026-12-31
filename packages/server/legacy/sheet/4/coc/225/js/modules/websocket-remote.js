// ===== TSIM WEBSOCKET CLIENT =====
// Real-time communication via WebSocket (matches TSim server v7.04 Nestor API)
// Handles: streaming (remote desktop), queue messages (dice/chat), command relay,
// and all client-server communication (replaces HTTP long-polling and kom= requests)

(function() {
    'use strict';

    const networkLifecycleScope = window.VellumLifecycle
        ? window.VellumLifecycle.createScope('vellumos-network', {
            type: 'system-service',
            label: 'VellumOS WebSocket',
            initialState: 'background',
            defaultPolicy: 'keep'
        })
        : null;

    let ws = null;
    let wsLifecycleHandle = null;
    let reconnectTimer = null;
    let reconnectAttempts = 0;
    let subscribed = false;
    let intentionalDisconnect = false;
    const RECONNECT_BASE_DELAY = 3000;
    const MAX_RECONNECT_DELAY = 30000; // Cap backoff at 30 seconds
    const CLIENT_PROTOCOL_MINIMUM_VERSION = 1;
    const CLIENT_PROTOCOL_MAXIMUM_VERSION = 2;
    const CLIENT_CAPABILITIES = Object.freeze([
        'roll-result-v1',
        'roll-result-recovery-v1',
        'roll-result-journal-v2',
        'roll-result-ack-v1',
        'queue-message-ack-v1',
        'diagnostic-echo-v1',
        'diagnostic-asymmetric-load-v1',
        'diagnostic-directional-probe-v1',
        'diagnostic-multiuser-load-v1',
        'diagnostic-roll-witness-v1',
        'diagnostic-report-br-v1',
        'diagnostic-watchdog-v1',
        'diagnostic-report-persistence-v1',
        'production-diagnostic-timeline-v1',
        'reproducible-event-log-v1',
        'relay-authorization-v1',
        'reliable-relay-v1',
        'state-consistency-repair-v1',
        'resource-isolation-v1',
        'app-message-registry-v1',
        'client-backpressure-v1',
        'mixed-client-negotiation-v1',
        'controlled-shutdown-v1',
        'monotonic-time-v1',
        'shake-entropy-v1'
    ]);
    const KNOWN_APP_MESSAGE_PROTOCOLS = Object.freeze([
        'ttrpg-map',
        'hyborisk-t12-sheet',
        'mutant-zero-sheet',
        'd6-starwars',
        'house-rules',
        'vellum-video-sync'
    ]);

    let currentStreamId = null;
    let activeIncomingStream = null;
    let frameCount = 0;
    let serverConfirmed = false;
    let serverCapabilities = new Set();
    let relayLimits = { maxControlJsonBytes: 512 * 1024, maxRelayPayloadBytes: 128 * 1024 };
    let supportsChatDeviceKeys = false;
    let supportsChatReceipts = false;
    const pendingChatRows = new Map();
    let negotiatedCapabilities = new Set();
    let protocolCompatibility = null;
    let lastCompatibilitySignature = '';
    let subscribedNavn = '';  // Track the name we subscribed with
    let authenticatedUserId = '';
    let lastConnectAt = 0;
    let lastDisconnectAt = 0;
    let lastFullySubscribedAt = 0;
    let lastError = '';
    let connectPendingForSessionRefresh = false;
    let connectSessionRefreshPromise = null;
    let lastSessionRefreshAttemptAt = 0;
    let lastSessionRefreshAt = 0;
    let lastSessionRefreshError = '';
    let currentServerConnectionId = '';
    let lastConnectAttemptAt = 0;
    let resumeRecoveryPromise = null;
    let resumeReconnectSocket = null;
    let resumeReconnectReason = '';
    let lastResumeRecoveryAt = 0;
    let lastResumeRecoveryStatus = '';
    let lastResumeRecoveryError = '';
    let productionTimelineFlushTimer = null;
    let productionTimelineAckTimer = null;
    let productionTimelineInFlight = null;
    const LAST_GAME_STORAGE_KEY = 'tsim_ws_last_game_name';
    const PRODUCTION_TIMELINE_STORAGE_KEY = 'tsim_production_timeline_pending_v1';
    const PRODUCTION_TIMELINE_CLIENT_KEY = 'tsim_production_timeline_client_v1';
    const PRODUCTION_TIMELINE_LIMIT = 80;
    const PRODUCTION_TIMELINE_BATCH = 40;
    const SESSION_REFRESH_RETRY_DELAY = 2500;
    const SESSION_REFRESH_TIMEOUT_MS = 6000;

    // Request-response infrastructure (for commands that need a server reply)
    let requestIdCounter = 0;
    let rollRecoveryCounter = 0;
    const pendingRequests = new Map(); // requestId -> { resolve, reject, timer }
    const pendingBinaryResponses = new Map(); // requestId -> { resolve, reject, timer }
    const ROLL_TRANSPORT_DEBUG_LIMIT = 160;
    const rollTransportDebugLog = [];
    const ROLL_JOURNAL_STORAGE_KEY = 'tsim_pending_rolls_v2';
    const ROLL_JOURNAL_TTL_MS = 10 * 60 * 1000;
    const ROLL_JOURNAL_MAX = 64;
    const RELIABLE_RELAY_CURSOR_STORAGE_KEY = 'tsim_reliable_relay_cursor_v1';
    const SHUTDOWN_RECONNECT_TOKEN_STORAGE_KEY = 'tsim_shutdown_reconnect_token_v1';
    const RELIABLE_RELAY_MAX_BUFFER = 25000;
    const RELIABLE_RELAY_MAX_RESUME_PAGES = 50;
    const RELIABLE_RELAY_MAX_SEEN_MESSAGES = 4096;
    const RELIABLE_RELAY_CURSOR_PERSIST_DELAY_MS = 50;
    let pendingRollRecoveryPromise = null;
    let reliableRelayEpoch = '';
    let reliableRelayLatestSequence = 0;
    let reliableRelayResumeInProgress = true;
    let reliableRelayResumePromise = null;
    let reliableRelayBuffer = [];
    const reliableRelayBufferKeys = new Set();
    const reliableRelaySeenMessageKeys = new Set();
    let reliableRelaySeenMessageOrder = [];
    let reliableRelayCursorPersistTimer = null;
    let reliableRelayProcessedSequence = 0;
    let reliableRelayGeneration = 0;
    let reliableRelayBaselineSequence = 0;
    let reliableRelayBaselineGeneration = -1;
    let serverDraining = false;
    let serverShutdownState = null;
    let reconnectNotBefore = 0;
    let productionTimelineSequence = 0;
    const REQUEST_TIMEOUT = 15000; // 15 second default
    const FILE_DOWNLOAD_CHUNK_SIZE = 1024 * 1024;
    const FILE_DOWNLOAD_RECONNECT_TIMEOUT = 120000;
    const FILE_UPLOAD_CHUNK_SIZE = 1024 * 1024;
    const FILE_UPLOAD_RECONNECT_TIMEOUT = 120000;
    const FILE_BINARY_MAGIC = 'TSWSFILE';
    const TRANSFER_LIMITS_STORAGE_KEY = 'coc_transfer_limit_settings';
    const TRANSFER_LIMITS_SCOPE = 'file+mirror';
    let filePressureState = {
        active: false,
        reason: '',
        queued: 0,
        retryAfterMs: 0,
        changedAt: 0
    };

    function getProductionTimelineClientId() {
        try {
            var stored = window.sessionStorage && window.sessionStorage.getItem(PRODUCTION_TIMELINE_CLIENT_KEY);
            if (stored) return String(stored).slice(0, 80);
            var generated = 'pt-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
            if (window.sessionStorage) window.sessionStorage.setItem(PRODUCTION_TIMELINE_CLIENT_KEY, generated);
            return generated;
        } catch (_error) {
            return 'pt-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
        }
    }

    const productionTimelineClientId = getProductionTimelineClientId();

    function readProductionTimelineQueue() {
        try {
            var parsed = JSON.parse(window.sessionStorage && window.sessionStorage.getItem(PRODUCTION_TIMELINE_STORAGE_KEY) || '[]');
            return (Array.isArray(parsed) ? parsed : []).filter(function (entry) {
                return entry && entry.id && entry.event && Date.now() - Number(entry.ts || 0) < 24 * 60 * 60 * 1000;
            }).slice(-PRODUCTION_TIMELINE_LIMIT);
        } catch (_error) {
            return [];
        }
    }

    function writeProductionTimelineQueue(entries) {
        try {
            if (!window.sessionStorage) return;
            window.sessionStorage.setItem(PRODUCTION_TIMELINE_STORAGE_KEY, JSON.stringify((entries || []).slice(-PRODUCTION_TIMELINE_LIMIT)));
        } catch (_error) {}
    }

    function sanitizeProductionTimelineDetails(details) {
        var source = details && typeof details === 'object' ? details : {};
        var result = {};
        [
            'attempt', 'delayMs', 'code', 'reason', 'pendingRequests', 'pendingBinaryResponses',
            'connectedMs', 'error', 'requestId', 'rollId', 'recoveryToken', 'expression',
            'accepted', 'connected', 'fullySubscribed', 'messageType', 'payloadBytes',
            'durationMs', 'status', 'connectionId', 'attemptId', 'intentional',
            'epoch', 'processedSequence', 'latestSequence', 'requestedAfterSequence',
            'earliestSequence', 'throughSequence', 'replayed', 'hasMore', 'gap', 'pages'
        ].forEach(function (key) {
            if (source[key] === undefined || source[key] === null) return;
            if (typeof source[key] === 'number' || typeof source[key] === 'boolean') result[key] = source[key];
            else result[key] = String(source[key]).replace(/\s+/g, ' ').trim().slice(0, 240);
        });
        if (!result.connectionId && currentServerConnectionId) result.connectionId = currentServerConnectionId;
        return result;
    }

    function queueProductionTimelineEvent(event, details) {
        var normalizedEvent = String(event || '').toLowerCase().replace(/[^a-z0-9:_-]/g, '').slice(0, 120);
        if (!/^client:(websocket|roll):/.test(normalizedEvent)) return;
        productionTimelineSequence += 1;
        var entries = readProductionTimelineQueue();
        entries.push({
            id: productionTimelineClientId + '-' + Date.now().toString(36) + '-' +
                productionTimelineSequence.toString(36) + '-' + Math.random().toString(36).slice(2, 6),
            ts: Date.now(),
            event: normalizedEvent,
            details: sanitizeProductionTimelineDetails(details)
        });
        writeProductionTimelineQueue(entries);
        scheduleProductionTimelineFlush(0);
    }

    function clearProductionTimelineInFlight() {
        if (productionTimelineAckTimer) clearTimeout(productionTimelineAckTimer);
        productionTimelineAckTimer = null;
        productionTimelineInFlight = null;
    }

    function scheduleProductionTimelineFlush(delayMs) {
        if (productionTimelineFlushTimer || productionTimelineInFlight) return;
        productionTimelineFlushTimer = setTimeout(function () {
            productionTimelineFlushTimer = null;
            flushProductionTimelineEvents();
        }, Math.max(0, Number(delayMs) || 0));
    }

    function flushProductionTimelineEvents() {
        if (productionTimelineInFlight || !ws || ws.readyState !== WebSocket.OPEN || !serverConfirmed) return;
        if (!supportsCapability('production-diagnostic-timeline-v1')) return;
        var entries = readProductionTimelineQueue().slice(0, PRODUCTION_TIMELINE_BATCH);
        if (!entries.length) return;
        var batchId = productionTimelineClientId + '-batch-' + Date.now().toString(36);
        productionTimelineInFlight = { batchId: batchId, ids: entries.map(function (entry) { return entry.id; }) };
        try {
            ws.send(JSON.stringify({ type: 'DIAGNOSTIC_TIMELINE_EVENTS', batchId: batchId, events: entries }));
        } catch (_error) {
            clearProductionTimelineInFlight();
            return;
        }
        productionTimelineAckTimer = setTimeout(function () {
            clearProductionTimelineInFlight();
            scheduleProductionTimelineFlush(2500);
        }, 8000);
    }

    function handleProductionTimelineAck(msg) {
        if (!productionTimelineInFlight || String(msg && msg.batchId || '') !== productionTimelineInFlight.batchId) return;
        var sentIds = new Set(productionTimelineInFlight.ids || []);
        writeProductionTimelineQueue(readProductionTimelineQueue().filter(function (entry) { return !sentIds.has(entry.id); }));
        clearProductionTimelineInFlight();
        scheduleProductionTimelineFlush(0);
    }

    function recordRollTransportDebug(stage, details) {
        const source = details && typeof details === 'object' ? details : {};
        if (typeof source.payload === 'string' && source.payload.includes(',WRITE,')) return;
        const entry = {
            at: Date.now(),
            stage: String(stage || 'unknown').slice(0, 80)
        };
        [
            'requestId', 'messageType', 'userId', 'sourceLogin', 'expression', 'payload', 'payloadBytes',
            'error', 'rollId', 'recoveryToken', 'accepted', 'historyBefore', 'historyAfter',
            'connected', 'fullySubscribed'
        ].forEach(function (key) {
            if (source[key] === undefined || source[key] === null) return;
            entry[key] = typeof source[key] === 'string'
                ? source[key].replace(/\s+/g, ' ').trim().slice(0, 360)
                : source[key];
        });
        rollTransportDebugLog.push(entry);
        if (rollTransportDebugLog.length > ROLL_TRANSPORT_DEBUG_LIMIT) {
            rollTransportDebugLog.splice(0, rollTransportDebugLog.length - ROLL_TRANSPORT_DEBUG_LIMIT);
        }
        if (/^(roll-request-|direct-result-received|message-handler-error)/.test(entry.stage)) {
            queueProductionTimelineEvent('client:roll:' + entry.stage, {
                requestId: entry.requestId,
                rollId: entry.rollId || entry.recoveryToken || '',
                recoveryToken: entry.recoveryToken || entry.rollId || '',
                expression: entry.expression || '',
                error: entry.error || '',
                connected: entry.connected,
                fullySubscribed: entry.fullySubscribed,
                messageType: entry.messageType || '',
                payloadBytes: entry.payloadBytes || (entry.payload ? String(entry.payload).length : 0),
                accepted: entry.accepted
            });
        }
    }

    function getRollTransportDebugLog(limit) {
        const count = Math.max(1, Math.min(ROLL_TRANSPORT_DEBUG_LIMIT, Number(limit) || 40));
        return rollTransportDebugLog.slice(-count).map(function (entry) {
            return Object.assign({}, entry);
        });
    }

    function readPendingRollJournal() {
        try {
            if (!window.sessionStorage) return [];
            var parsed = JSON.parse(window.sessionStorage.getItem(ROLL_JOURNAL_STORAGE_KEY) || '[]');
            var now = Date.now();
            return (Array.isArray(parsed) ? parsed : []).filter(function (entry) {
                return entry && entry.rollId && now - Number(entry.createdAt || 0) < ROLL_JOURNAL_TTL_MS;
            }).slice(-ROLL_JOURNAL_MAX);
        } catch (_error) {
            return [];
        }
    }

    function writePendingRollJournal(entries) {
        try {
            if (!window.sessionStorage) return;
            window.sessionStorage.setItem(ROLL_JOURNAL_STORAGE_KEY, JSON.stringify((entries || []).slice(-ROLL_JOURNAL_MAX)));
        } catch (_error) {}
    }

    function rememberPendingRoll(rollId, expression, message) {
        if (!rollId) return;
        var entries = readPendingRollJournal().filter(function (entry) { return entry.rollId !== rollId; });
        var source = message && typeof message === 'object' ? message : {};
        entries.push({
            rollId: rollId,
            expression: String(expression || ''),
            createdAt: Date.now(),
            acceptedAt: 0,
            retryAfterRestart: false,
            message: {
                expression: String(source.expression || expression || ''),
                system: String(source.system || ''),
                navn: String(source.navn || ''),
                browsertag: String(source.browsertag || ''),
                targetdefault: Number(source.targetdefault || 6),
                pid: source.pid,
                statestik: source.statestik
            }
        });
        writePendingRollJournal(entries);
    }

    function markPendingRollAccepted(rollId, acceptedAt) {
        if (!rollId) return;
        var entries = readPendingRollJournal();
        entries.forEach(function (entry) {
            if (entry.rollId === rollId) entry.acceptedAt = Number(acceptedAt || Date.now());
        });
        writePendingRollJournal(entries);
    }

    function forgetPendingRoll(rollId) {
        if (!rollId) return;
        writePendingRollJournal(readPendingRollJournal().filter(function (entry) { return entry.rollId !== rollId; }));
    }

    function markPendingRollForRestart(rollId, includeAccepted) {
        var entries = readPendingRollJournal();
        entries.forEach(function (entry) {
            if (!rollId || entry.rollId === rollId) {
                entry.retryAfterRestart = includeAccepted === true || !entry.acceptedAt;
            }
        });
        writePendingRollJournal(entries);
    }

    function readShutdownReconnectToken() {
        try {
            if (!window.sessionStorage) return '';
            var parsed = JSON.parse(window.sessionStorage.getItem(SHUTDOWN_RECONNECT_TOKEN_STORAGE_KEY) || '{}');
            if (!parsed || !parsed.token || Number(parsed.expiresAt || 0) <= Date.now()) return '';
            return String(parsed.token || '');
        } catch (_error) {
            return '';
        }
    }

    function writeShutdownReconnectToken(token, expiresAt) {
        try {
            if (!window.sessionStorage) return;
            if (!token) {
                window.sessionStorage.removeItem(SHUTDOWN_RECONNECT_TOKEN_STORAGE_KEY);
                return;
            }
            window.sessionStorage.setItem(SHUTDOWN_RECONNECT_TOKEN_STORAGE_KEY, JSON.stringify({
                token: String(token),
                expiresAt: Math.max(0, Number(expiresAt) || 0),
                storedAt: Date.now()
            }));
        } catch (_error) {}
    }

    // Heartbeat (detect dead connections)
    let heartbeatTimer = null;
    let pongTimer = null;
    const HEARTBEAT_INTERVAL = 30000; // Send PING every 30 seconds
    const PONG_TIMEOUT = 10000; // Expect PONG within 10 seconds

    function clearManagedInterval(handle, reason) {
        if (!handle) return null;
        if (typeof handle.dispose === 'function') handle.dispose(reason || 'timer-cleared');
        else clearInterval(handle);
        return null;
    }

    function trackWebSocket(socket) {
        if (wsLifecycleHandle) wsLifecycleHandle.dispose('socket-replaced');
        wsLifecycleHandle = null;
        if (!socket || !networkLifecycleScope) return;
        wsLifecycleHandle = networkLifecycleScope.custom({
            start: function () {},
            stop: function () {},
            dispose: function () {}
        }, {
            kind: 'socket',
            label: 'TSim WebSocket connection',
            policy: 'keep'
        });
    }

    function clearTrackedWebSocket(reason) {
        if (!wsLifecycleHandle) return;
        wsLifecycleHandle.dispose(reason || 'socket-closed');
        wsLifecycleHandle = null;
    }

    // Callbacks for different message types
    const messageHandlers = {
        'CONNECTED': null,
        'QUEUE_MESSAGE': null,
        'STREAM_START': null,
        'STREAM_END': null,
        'RELAY': null,
        'PONG': null,
        'ERROR': null,
        'FILE_PRESSURE': null,
        'TRANSFER_LIMITS_CHANGED': null,
        'ROLL_WAITING_FOR_SHAKE': null,
        'SHAKE_STATUS': null,
        'SHAKE_ENTROPY_REQUEST': null,
        'SHAKE_ENTROPY_REVEAL_REQUEST': null,
        'SHAKE_ENTROPY_ACCEPTED': null,
        'SHAKE_ENTROPY_FAILED': null
    };

    function getTransferSettingsStore() {
        return window.appStorage || window.localStorage || null;
    }

    function normalizeBytesPerSecond(value) {
        var numeric = Number(value || 0);
        if (!isFinite(numeric) || numeric <= 0) return 0;
        return Math.max(0, Math.round(numeric));
    }

    function computeEffectiveBytesPerSecond(serverBytesPerSecond, localBytesPerSecond) {
        var server = normalizeBytesPerSecond(serverBytesPerSecond);
        var local = normalizeBytesPerSecond(localBytesPerSecond);
        if (server > 0 && local > 0) return Math.min(server, local);
        if (server > 0) return server;
        if (local > 0) return local;
        return 0;
    }

    function computeTransferLimitSource(serverBytesPerSecond, localBytesPerSecond) {
        var server = normalizeBytesPerSecond(serverBytesPerSecond);
        var local = normalizeBytesPerSecond(localBytesPerSecond);
        if (server <= 0 && local <= 0) return 'unlimited';
        if (server > 0 && local > 0 && server === local) return 'both';
        if (server > 0 && (local <= 0 || server < local)) return 'server';
        if (local > 0 && (server <= 0 || local < server)) return 'client';
        return 'both';
    }

    function computeTransferChunkSize(requestedChunkSize, effectiveBytesPerSecond) {
        var requested = Math.max(1024, Math.min(Number(requestedChunkSize) || FILE_DOWNLOAD_CHUNK_SIZE, 4 * 1024 * 1024));
        var effective = normalizeBytesPerSecond(effectiveBytesPerSecond);
        if (effective <= 0) return requested;
        return Math.max(1024, Math.min(requested, effective));
    }

    function formatTransferRate(bytesPerSecond) {
        var value = normalizeBytesPerSecond(bytesPerSecond);
        if (value <= 0) return 'Unlimited';
        var units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
        var numeric = value;
        var index = 0;
        while (numeric >= 1024 && index < units.length - 1) {
            numeric /= 1024;
            index += 1;
        }
        return (numeric >= 10 || index === 0 ? Math.round(numeric) : numeric.toFixed(1)) + ' ' + units[index];
    }

    function loadLocalTransferBytesPerSecond() {
        try {
            var store = getTransferSettingsStore();
            if (!store || typeof store.getItem !== 'function') return 0;
            var raw = store.getItem(TRANSFER_LIMITS_STORAGE_KEY);
            if (!raw) return 0;
            var parsed = JSON.parse(String(raw));
            return normalizeBytesPerSecond(parsed && parsed.localBytesPerSecond);
        } catch (e) {
            return 0;
        }
    }

    function saveLocalTransferBytesPerSecond(bytesPerSecond) {
        try {
            var store = getTransferSettingsStore();
            if (!store || typeof store.setItem !== 'function') return false;
            store.setItem(TRANSFER_LIMITS_STORAGE_KEY, JSON.stringify({
                scope: TRANSFER_LIMITS_SCOPE,
                localBytesPerSecond: normalizeBytesPerSecond(bytesPerSecond),
                updatedAt: Date.now()
            }));
            return true;
        } catch (e) {
            return false;
        }
    }

    function dispatchTransferLimitsChanged(detail) {
        try {
            window.dispatchEvent(new CustomEvent('transferLimitsChanged', {
                detail: detail
            }));
        } catch (e) {
            // ignore
        }
    }

    var transferLimitState = {
        scope: TRANSFER_LIMITS_SCOPE,
        serverBytesPerSecond: 0,
        localBytesPerSecond: loadLocalTransferBytesPerSecond(),
        effectiveBytesPerSecond: 0,
        source: 'unlimited',
        canSetServerCap: false,
        modeLabel: 'Global Shared',
        updatedAt: 0,
        lastFetchedAt: 0,
        bytesSent: 0,
        bytesReceived: 0,
        waitCount: 0,
        totalWaitMs: 0,
        lastWaitMs: 0,
        lastWaitDirection: '',
        lastWaitSource: 'unlimited',
        lastActivityAt: 0,
        serverSupported: true
    };
    transferLimitState.effectiveBytesPerSecond = computeEffectiveBytesPerSecond(transferLimitState.serverBytesPerSecond, transferLimitState.localBytesPerSecond);
    transferLimitState.source = computeTransferLimitSource(transferLimitState.serverBytesPerSecond, transferLimitState.localBytesPerSecond);
    var transferLimitFetchPromise = null;
    var transferThrottleTokens = transferLimitState.effectiveBytesPerSecond > 0 ? transferLimitState.effectiveBytesPerSecond : 0;
    var transferThrottleLastRefillAt = Date.now();
    var transferThrottleQueue = Promise.resolve();
    var pendingTransferLimitRequests = new Set();

    // ===== HELPER: Get common parameters for commands =====
    function getLoginUsername() {
        try {
            if (window.loginManager && typeof window.loginManager.getUsername === 'function') {
                var username = String(window.loginManager.getUsername() || '').trim();
                if (username) return username;
            }
        } catch (e) {
            // Fall through to legacy name handling.
        }
        return authenticatedUserId || '';
    }

    function getCommonParams() {
        // Authenticated WebSocket commands must use the stable login username for
        // routing. Sheet/character names are display data and may collide.
        var onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';
        var loginUsername = getLoginUsername();
        var playerName = loginUsername;
        if (onKeeperPort) {
            playerName = loginUsername || 'SL';
        } else if (!playerName) {
            // Legacy/unauthenticated fallback.
            playerName = window.getPlayerName ? window.getPlayerName() : '';
            if (!playerName || playerName === 'Investigator' || playerName === 'Player') {
                playerName = subscribedNavn || playerName || 'Player';
            }
        }
        return {
            system: window.getDiceSystem ? window.getDiceSystem() : 'general',
            navn: playerName,
            browsertag: getReliableBrowserTag()
        };
    }

    function clampProtocolVersion(value, fallback) {
        var number = Math.floor(Number(value));
        return Number.isFinite(number) && number >= 1 && number <= 1000 ? number : fallback;
    }

    function getClientAppProtocols() {
        var protocols = new Map();
        KNOWN_APP_MESSAGE_PROTOCOLS.forEach(function (appId) {
            protocols.set(appId, {
                appId: appId,
                appVersion: '',
                minimumMessageVersion: 1,
                maximumMessageVersion: 1
            });
        });
        var installed = [];
        try {
            if (window.VellumAppRegistry && typeof window.VellumAppRegistry.list === 'function') {
                installed = window.VellumAppRegistry.list();
            } else if (typeof window.getInstalledApps === 'function') {
                installed = window.getInstalledApps();
            }
        } catch (_) {
            installed = [];
        }
        (Array.isArray(installed) ? installed : []).slice(0, 96).forEach(function (app) {
            var appId = String(app && app.id || '').trim().toLowerCase();
            if (!/^[a-z0-9][a-z0-9._-]*$/.test(appId)) return;
            var declaration = app && (app.appMessageProtocol || app.messageProtocol);
            var minimum = 1;
            var maximum = 1;
            if (typeof declaration === 'number' || typeof declaration === 'string') {
                minimum = clampProtocolVersion(declaration, 1);
                maximum = minimum;
            } else if (declaration && typeof declaration === 'object') {
                minimum = clampProtocolVersion(
                    declaration.minimumMessageVersion || declaration.minMessageVersion || declaration.min,
                    1
                );
                maximum = clampProtocolVersion(
                    declaration.maximumMessageVersion || declaration.maxMessageVersion || declaration.max,
                    minimum
                );
                if (maximum < minimum) {
                    var swap = minimum;
                    minimum = maximum;
                    maximum = swap;
                }
            }
            protocols.set(appId, {
                appId: appId,
                appVersion: String(app && app.version || '').trim().slice(0, 64),
                minimumMessageVersion: minimum,
                maximumMessageVersion: maximum
            });
        });
        return Array.from(protocols.values()).sort(function (left, right) {
            return left.appId.localeCompare(right.appId);
        });
    }

    function getClientCompatibilityHello() {
        var build = window.VELLUM_BUILD || {};
        return {
            protocol: {
                minimumVersion: CLIENT_PROTOCOL_MINIMUM_VERSION,
                maximumVersion: CLIENT_PROTOCOL_MAXIMUM_VERSION
            },
            capabilities: CLIENT_CAPABILITIES.slice(),
            vellumVersion: String(build.version || window.APP_VERSION || '').trim().slice(0, 64),
            buildId: String(build.id || window.APP_BUILD_ID || '').trim().slice(0, 96),
            appProtocols: getClientAppProtocols()
        };
    }

    function getCompatibilitySnapshot() {
        return {
            serverCapabilities: Array.from(serverCapabilities),
            relayLimits: Object.assign({}, relayLimits),
            negotiatedCapabilities: Array.from(negotiatedCapabilities),
            protocolCompatibility: protocolCompatibility
                ? JSON.parse(JSON.stringify(protocolCompatibility))
                : null,
            client: getClientCompatibilityHello()
        };
    }

    function applyCompatibilityMessage(msg) {
        if (msg && msg.relayLimits) {
            ['maxControlJsonBytes', 'maxRelayPayloadBytes'].forEach(function (key) {
                var value = Number(msg.relayLimits[key]);
                if (Number.isFinite(value) && value > 0) relayLimits[key] = Math.floor(value);
            });
        }
        var rawCapabilities = Array.isArray(msg && msg.serverCapabilities)
            ? msg.serverCapabilities
            : (Array.isArray(msg && msg.capabilities) ? msg.capabilities : []);
        serverCapabilities = new Set(rawCapabilities.map(function (value) {
            return String(value || '').trim();
        }).filter(Boolean));
        var negotiated = msg && msg.protocolCompatibility && Array.isArray(msg.protocolCompatibility.capabilities)
            ? msg.protocolCompatibility.capabilities
            : (Array.isArray(msg && msg.capabilities) ? msg.capabilities : []);
        negotiatedCapabilities = new Set(negotiated.map(function (value) {
            return String(value || '').trim();
        }).filter(Boolean));
        protocolCompatibility = msg && msg.protocolCompatibility
            ? JSON.parse(JSON.stringify(msg.protocolCompatibility))
            : {
                declared: false,
                mode: 'legacy-server',
                compatible: true,
                reason: 'server-does-not-negotiate',
                reloadRequired: false,
                capabilities: Array.from(negotiatedCapabilities)
            };
        var signature = JSON.stringify({
            capabilities: Array.from(negotiatedCapabilities).sort(),
            compatibility: protocolCompatibility
        });
        if (signature === lastCompatibilitySignature) return;
        lastCompatibilitySignature = signature;
        try {
            window.dispatchEvent(new CustomEvent('wsCompatibilityChanged', {
                detail: getCompatibilitySnapshot()
            }));
        } catch (_) {}
    }

    function updateClientCompatibility() {
        if (!ws || ws.readyState !== WebSocket.OPEN || !serverConfirmed) return false;
        if (!serverCapabilities.has('mixed-client-negotiation-v1')) return false;
        sendMessage('COMPATIBILITY_UPDATE', getClientCompatibilityHello());
        return true;
    }

    function resetCompatibilityState() {
        supportsChatReceipts = false;
        supportsChatDeviceKeys = false;
        pendingChatRows.forEach(timer => clearTimeout(timer));
        pendingChatRows.clear();
        serverCapabilities = new Set();
        relayLimits = { maxControlJsonBytes: 512 * 1024, maxRelayPayloadBytes: 128 * 1024 };
        negotiatedCapabilities = new Set();
        protocolCompatibility = null;
        lastCompatibilitySignature = '';
    }

    function getConnectionStatus() {
        var coordinatorSnapshot = null;
        try {
            if (window.VellumInstanceCoordinator && typeof window.VellumInstanceCoordinator.getSnapshot === 'function') {
                coordinatorSnapshot = window.VellumInstanceCoordinator.getSnapshot();
            }
        } catch (_) { coordinatorSnapshot = null; }
        return {
            connected: !!(ws && ws.readyState === WebSocket.OPEN),
            connecting: !!(ws && ws.readyState === WebSocket.CONNECTING),
            subscribed: !!subscribed,
            serverConfirmed: !!serverConfirmed,
            serverDraining: serverDraining,
            serverShutdown: serverShutdownState ? Object.assign({}, serverShutdownState) : null,
            serverCapabilities: Array.from(serverCapabilities),
            negotiatedCapabilities: Array.from(negotiatedCapabilities),
            protocolCompatibility: protocolCompatibility
                ? JSON.parse(JSON.stringify(protocolCompatibility))
                : null,
            fullySubscribed: isFullySubscribed(),
            reconnectAttempts: reconnectAttempts,
            reconnectScheduled: !!reconnectTimer,
            pendingRequests: pendingRequests.size,
            pendingBinaryResponses: pendingBinaryResponses.size,
            currentStreamId: currentStreamId || '',
            connectionId: currentServerConnectionId || '',
            subscribedNavn: subscribedNavn || '',
            authenticatedUserId: authenticatedUserId || '',
            lastConnectAt: lastConnectAt,
            lastDisconnectAt: lastDisconnectAt,
            lastFullySubscribedAt: lastFullySubscribedAt,
            lastError: lastError || '',
            sessionRefreshPending: !!(connectPendingForSessionRefresh || connectSessionRefreshPromise),
            lastSessionRefreshAttemptAt: lastSessionRefreshAttemptAt,
            lastSessionRefreshAt: lastSessionRefreshAt,
            lastSessionRefreshError: lastSessionRefreshError || '',
            resumeRecoveryPending: !!resumeRecoveryPromise,
            lastResumeRecoveryAt: lastResumeRecoveryAt,
            lastResumeRecoveryStatus: lastResumeRecoveryStatus || '',
            lastResumeRecoveryError: lastResumeRecoveryError || '',
            lastGameName: getLastGameSessionName(),
            hostInstanceId: coordinatorSnapshot && coordinatorSnapshot.local && coordinatorSnapshot.local.instanceId || '',
            reconnectOwnerInstanceId: coordinatorSnapshot && coordinatorSnapshot.owners && coordinatorSnapshot.owners.reconnect || '',
            reconnectOwned: true,
            coordinatedMainInstances: coordinatorSnapshot && coordinatorSnapshot.peers && coordinatorSnapshot.peers.length || 1,
            popoutsUseHostConnection: true,
            reliableRelay: {
                supported: supportsCapability('reliable-relay-v1'),
                consistencyRepairSupported: supportsCapability('state-consistency-repair-v1'),
                epoch: reliableRelayEpoch,
                processedSequence: reliableRelayProcessedSequence,
                latestSequence: reliableRelayLatestSequence,
                resumeInProgress: reliableRelayResumeInProgress,
                buffered: reliableRelayBuffer.length
            }
        };
    }

    function supportsCapability(name) {
        return negotiatedCapabilities.has(String(name || '').trim());
    }

    function reliableRelayCursorStorageKey() {
        var identity = String(authenticatedUserId || subscribedNavn || 'unknown')
            .trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 100) || 'unknown';
        return RELIABLE_RELAY_CURSOR_STORAGE_KEY + ':' + identity;
    }

    function readReliableRelayCursor() {
        try {
            var parsed = JSON.parse(window.sessionStorage && window.sessionStorage.getItem(reliableRelayCursorStorageKey()) || '{}');
            if (!parsed || String(parsed.epoch || '') !== reliableRelayEpoch) {
                return { epoch: reliableRelayEpoch, sequence: 0, exists: false, seenMessageKeys: [] };
            }
            return {
                epoch: reliableRelayEpoch,
                sequence: Math.max(0, Math.floor(Number(parsed.sequence) || 0)),
                exists: true,
                seenMessageKeys: (Array.isArray(parsed.seenMessageKeys) ? parsed.seenMessageKeys : [])
                    .map(function (key) { return String(key || '').slice(0, 400); })
                    .filter(Boolean)
                    .slice(-RELIABLE_RELAY_MAX_SEEN_MESSAGES)
            };
        } catch (_error) {
            return { epoch: reliableRelayEpoch, sequence: 0, exists: false, seenMessageKeys: [] };
        }
    }

    function reliableRelayMessageKey(msg) {
        var messageId = String(msg && msg.messageId || '').trim();
        if (!messageId) return '';
        var sender = String(msg && (msg.fromLogin || msg.from) || '').trim().toLowerCase();
        return sender + '\u0000' + messageId;
    }

    function clearReliableRelaySeenMessages() {
        reliableRelaySeenMessageKeys.clear();
        reliableRelaySeenMessageOrder = [];
        if (reliableRelayCursorPersistTimer) {
            window.clearTimeout(reliableRelayCursorPersistTimer);
            reliableRelayCursorPersistTimer = null;
        }
    }

    function restoreReliableRelaySeenMessages(keys) {
        (Array.isArray(keys) ? keys : []).forEach(function (key) {
            var normalized = String(key || '').slice(0, 400);
            if (!normalized || reliableRelaySeenMessageKeys.has(normalized)) return;
            reliableRelaySeenMessageKeys.add(normalized);
            reliableRelaySeenMessageOrder.push(normalized);
        });
        if (reliableRelaySeenMessageOrder.length <= RELIABLE_RELAY_MAX_SEEN_MESSAGES) return;
        var removed = reliableRelaySeenMessageOrder.splice(
            0,
            reliableRelaySeenMessageOrder.length - RELIABLE_RELAY_MAX_SEEN_MESSAGES
        );
        removed.forEach(function (key) { reliableRelaySeenMessageKeys.delete(key); });
    }

    function rememberReliableRelayMessage(key) {
        if (!key || reliableRelaySeenMessageKeys.has(key)) return;
        reliableRelaySeenMessageKeys.add(key);
        reliableRelaySeenMessageOrder.push(key);
        while (reliableRelaySeenMessageOrder.length > RELIABLE_RELAY_MAX_SEEN_MESSAGES) {
            reliableRelaySeenMessageKeys.delete(reliableRelaySeenMessageOrder.shift());
        }
    }

    function persistReliableRelayCursor() {
        if (reliableRelayCursorPersistTimer) {
            window.clearTimeout(reliableRelayCursorPersistTimer);
            reliableRelayCursorPersistTimer = null;
        }
        try {
            if (!window.sessionStorage || !reliableRelayEpoch) return;
            window.sessionStorage.setItem(reliableRelayCursorStorageKey(), JSON.stringify({
                epoch: reliableRelayEpoch,
                sequence: reliableRelayProcessedSequence,
                seenMessageKeys: reliableRelaySeenMessageOrder,
                updatedAt: Date.now()
            }));
        } catch (_error) {}
    }

    function writeReliableRelayCursor(sequence) {
        reliableRelayProcessedSequence = Math.max(
            reliableRelayProcessedSequence,
            Math.max(0, Math.floor(Number(sequence) || 0))
        );
        if (reliableRelayCursorPersistTimer) return;
        reliableRelayCursorPersistTimer = window.setTimeout(
            persistReliableRelayCursor,
            RELIABLE_RELAY_CURSOR_PERSIST_DELAY_MS
        );
    }

    function dispatchReliableRelayGap(details) {
        var detail = Object.assign({
            epoch: reliableRelayEpoch,
            processedSequence: reliableRelayProcessedSequence,
            latestSequence: reliableRelayLatestSequence
        }, details || {});
        queueProductionTimelineEvent('client:websocket:reliable-relay-gap', detail);
        try {
            window.dispatchEvent(new CustomEvent('tsimReliableRelayGap', { detail: detail }));
        } catch (_error) {}
    }

    function acknowledgeReliableRelay(msg) {
        if (!msg || !msg.messageId || !msg.sequence || !msg.epoch) return false;
        return sendMessage('RELIABLE_RELAY_ACK', {
            messageId: String(msg.messageId),
            sequence: Math.max(0, Math.floor(Number(msg.sequence) || 0)),
            epoch: String(msg.epoch)
        });
    }

    function sharedMonotonicNow() {
        if (window.VellumMonotonicTime && typeof window.VellumMonotonicTime.monotonicNow === 'function') {
            return window.VellumMonotonicTime.monotonicNow();
        }
        return window.performance && typeof window.performance.now === 'function'
            ? window.performance.now()
            : Date.now();
    }

    function observeSharedServerTime(message) {
        if (!window.VellumMonotonicTime || typeof window.VellumMonotonicTime.observeServerMessage !== 'function') {
            return false;
        }
        return window.VellumMonotonicTime.observeServerMessage(message, sharedMonotonicNow());
    }

    function buildTimePingPayload() {
        return {
            timeSyncId: 'sync-' + Math.random().toString(36).slice(2, 10),
            clientMonoMs: sharedMonotonicNow(),
            clientTimeMs: window.VellumMonotonicTime && typeof window.VellumMonotonicTime.localNow === 'function'
                ? window.VellumMonotonicTime.localNow()
                : Date.now()
        };
    }

    function dispatchReliableRelayMessage(msg) {
        observeSharedServerTime(msg);
        var sequence = Math.max(0, Math.floor(Number(msg && msg.sequence) || 0));
        var epoch = String(msg && msg.epoch || '');
        if (!sequence || !epoch || epoch !== reliableRelayEpoch) return false;
        var messageKey = reliableRelayMessageKey(msg);
        if (messageKey && reliableRelaySeenMessageKeys.has(messageKey)) {
            acknowledgeReliableRelay(msg);
            return false;
        }
        if (window.onWebSocketRelay) {
            window.onWebSocketRelay(msg.from, msg.payload, msg.fromLogin || '', {
                reliable: true,
                messageId: String(msg.messageId || ''),
                sequence: sequence,
                epoch: epoch,
                replayed: !!msg.replayed,
                serverClock: msg.serverClock || null
            });
        }
        rememberReliableRelayMessage(messageKey);
        writeReliableRelayCursor(sequence);
        acknowledgeReliableRelay(msg);
        return true;
    }

    function clearReliableRelayBuffer() {
        reliableRelayBuffer = [];
        reliableRelayBufferKeys.clear();
    }

    function bufferReliableRelayMessage(msg) {
        var sequence = Math.max(0, Math.floor(Number(msg && msg.sequence) || 0));
        var messageId = String(msg && msg.messageId || '');
        var epoch = String(msg && msg.epoch || '');
        if (!sequence || !messageId || !epoch) return false;
        var key = epoch + '\u0000' + sequence + '\u0000' + messageId;
        if (reliableRelayBufferKeys.has(key)) return false;
        reliableRelayBufferKeys.add(key);
        reliableRelayBuffer.push(msg);
        if (reliableRelayBuffer.length > RELIABLE_RELAY_MAX_BUFFER) {
            var removed = reliableRelayBuffer.splice(0, reliableRelayBuffer.length - RELIABLE_RELAY_MAX_BUFFER);
            removed.forEach(function (entry) {
                reliableRelayBufferKeys.delete(
                    String(entry && entry.epoch || '') + '\u0000' +
                    Math.max(0, Math.floor(Number(entry && entry.sequence) || 0)) + '\u0000' +
                    String(entry && entry.messageId || '')
                );
            });
            dispatchReliableRelayGap({ reason: 'client-buffer-overflow' });
        }
        return true;
    }

    function flushReliableRelayBuffer(throughSequence) {
        var buffered = reliableRelayBuffer.slice().sort(function (left, right) {
            return (Number(left && left.sequence) || 0) - (Number(right && right.sequence) || 0);
        });
        clearReliableRelayBuffer();
        reliableRelayResumeInProgress = false;
        buffered.forEach(function (msg) {
            dispatchReliableRelayMessage(msg);
        });
        writeReliableRelayCursor(Math.max(0, Math.floor(Number(throughSequence) || 0)));
        dispatchConnectionStatus('reliable-relay-resumed');
    }

    function handleReliableRelay(msg) {
        var epoch = String(msg && msg.epoch || '');
        if (!epoch || !msg || !msg.messageId || !msg.sequence) return;
        if (reliableRelayEpoch && epoch !== reliableRelayEpoch) {
            reliableRelayEpoch = epoch;
            reliableRelayProcessedSequence = 0;
            clearReliableRelaySeenMessages();
            clearReliableRelayBuffer();
            reliableRelayResumeInProgress = true;
        }
        reliableRelayLatestSequence = Math.max(reliableRelayLatestSequence, Math.floor(Number(msg.sequence) || 0));
        if (reliableRelayResumeInProgress) {
            bufferReliableRelayMessage(msg);
            return;
        }
        dispatchReliableRelayMessage(msg);
    }

    function beginReliableRelayResume() {
        if (reliableRelayResumePromise) return reliableRelayResumePromise;
        if (!supportsCapability('reliable-relay-v1')) {
            flushReliableRelayBuffer(reliableRelayProcessedSequence);
            return Promise.resolve({ supported: false });
        }
        var generation = reliableRelayGeneration;
        var cursor = readReliableRelayCursor();
        restoreReliableRelaySeenMessages(cursor.seenMessageKeys);
        reliableRelayProcessedSequence = cursor.exists
            ? Math.max(0, Number(cursor.sequence) || 0)
            : Math.max(0, reliableRelayBaselineSequence);
        reliableRelayResumeInProgress = true;
        var operation = (async function () {
            var afterSequence = reliableRelayProcessedSequence;
            var throughSequence = afterSequence;
            var page = 0;
            var gapSeen = false;
            while (page < RELIABLE_RELAY_MAX_RESUME_PAGES) {
                page += 1;
                var response = await sendRequest('RELIABLE_RELAY_RESUME', {
                    epoch: reliableRelayEpoch,
                    afterSequence: afterSequence
                }, 15000);
                if (generation !== reliableRelayGeneration) return { stale: true };
                var responseEpoch = String(response && response.epoch || reliableRelayEpoch || '');
                if (responseEpoch && responseEpoch !== reliableRelayEpoch) {
                    reliableRelayEpoch = responseEpoch;
                    reliableRelayProcessedSequence = 0;
                    clearReliableRelaySeenMessages();
                    afterSequence = 0;
                    throughSequence = 0;
                }
                reliableRelayLatestSequence = Math.max(
                    reliableRelayLatestSequence,
                    Math.max(0, Math.floor(Number(response && response.latestSequence) || 0))
                );
                var replayEntries = Array.isArray(response && response.replayEntries)
                    ? response.replayEntries.slice().sort(function (left, right) {
                        return (Number(left && left.sequence) || 0) - (Number(right && right.sequence) || 0);
                    })
                    : [];
                replayEntries.forEach(function (entry) {
                    if (!entry || String(entry.type || '') !== 'RELIABLE_RELAY') return;
                    bufferReliableRelayMessage(entry);
                });
                throughSequence = Math.max(
                    throughSequence,
                    Math.max(0, Math.floor(Number(response && response.throughSequence) || 0))
                );
                if (response && response.gap) {
                    gapSeen = true;
                    dispatchReliableRelayGap({
                        reason: 'server-journal-gap',
                        requestedAfterSequence: response.requestedAfterSequence,
                        earliestSequence: response.earliestSequence,
                        latestSequence: response.latestSequence
                    });
                }
                if (!(response && response.hasMore)) break;
                afterSequence = throughSequence;
                var retryAfterMs = Math.max(0, Math.min(2000, Number(response && response.retryAfterMs) || 0));
                if (retryAfterMs) {
                    await new Promise(function (resolve) { window.setTimeout(resolve, retryAfterMs); });
                }
            }
            if (page >= RELIABLE_RELAY_MAX_RESUME_PAGES && throughSequence < reliableRelayLatestSequence) {
                gapSeen = true;
                dispatchReliableRelayGap({ reason: 'resume-page-limit', throughSequence: throughSequence });
            }
            if (generation === reliableRelayGeneration) flushReliableRelayBuffer(throughSequence);
            return { supported: true, throughSequence: throughSequence, gap: gapSeen, pages: page };
        })().catch(function (error) {
            if (generation === reliableRelayGeneration && ws && ws.readyState === WebSocket.OPEN) {
                lastError = error && error.message ? String(error.message) : 'Reliable relay resume failed';
                window.setTimeout(function () {
                    if (generation !== reliableRelayGeneration) return;
                    reliableRelayResumePromise = null;
                    beginReliableRelayResume();
                }, 1500);
            }
            throw error;
        });
        reliableRelayResumePromise = operation;
        operation.then(function () {
            if (reliableRelayResumePromise === operation) reliableRelayResumePromise = null;
        }).catch(function () {
            if (reliableRelayResumePromise === operation) reliableRelayResumePromise = null;
        });
        return operation;
    }

    function dispatchConnectionStatus(reason) {
        var status = getConnectionStatus();
        try {
            if (window.VellumInstanceCoordinator && typeof window.VellumInstanceCoordinator.reportConnectionStatus === 'function') {
                window.VellumInstanceCoordinator.reportConnectionStatus(status);
            }
        } catch (_) { }
        try {
            window.dispatchEvent(new CustomEvent('wsConnectionStatusChanged', {
                detail: Object.assign({ reason: reason || '' }, status)
            }));
        } catch (e) {
            // ignore
        }
    }

    function getLoginManager() {
        return window.loginManager || null;
    }

    function getLoginStateSnapshot() {
        var loginManager = getLoginManager();
        var state = {};
        var loggedIn = false;
        var rememberedDevice = null;

        try {
            if (loginManager && typeof loginManager.getSessionState === 'function') {
                state = loginManager.getSessionState() || {};
                loggedIn = !!state.loggedIn;
            }
        } catch (e) {
            state = {};
        }

        try {
            if (!loggedIn && loginManager && typeof loginManager.isLoggedIn === 'function') {
                loggedIn = !!loginManager.isLoggedIn();
            }
        } catch (e) {
            // ignore
        }

        try {
            if (loginManager && typeof loginManager.getRememberedDeviceState === 'function') {
                rememberedDevice = loginManager.getRememberedDeviceState();
            }
        } catch (e) {
            rememberedDevice = null;
        }

        return {
            loginManager: loginManager,
            loggedIn: loggedIn,
            rememberedDevice: rememberedDevice
        };
    }

    function hasRememberedDevice(rememberedDevice) {
        if (!rememberedDevice) return false;
        if (typeof rememberedDevice === 'object') {
            return !!(rememberedDevice.serverUsername || rememberedDevice.localUsername || rememberedDevice.rememberedAt);
        }
        return true;
    }

    function shouldRefreshSessionBeforeConnect() {
        var snapshot = getLoginStateSnapshot();
        if (!snapshot.loginManager || typeof snapshot.loginManager.refreshSession !== 'function') return false;
        if (hasRememberedDevice(snapshot.rememberedDevice)) return true;
        return !!snapshot.loggedIn && (reconnectAttempts > 0 || lastDisconnectAt > 0);
    }

    function sessionRefreshResultText(result) {
        if (!result) return 'Session refresh failed';
        if (result.timeout) return 'Session refresh timed out';
        if (result.error) return String(result.error);
        if (result.invalid) return 'Session refresh invalid';
        return 'Session refresh failed';
    }

    function withSessionRefreshTimeout(promise, timeoutMs) {
        return new Promise(function(resolve, reject) {
            var settled = false;
            var timer = setTimeout(function() {
                if (settled) return;
                settled = true;
                resolve({ success: false, attempted: true, timeout: true, error: 'Session refresh timed out' });
            }, timeoutMs);

            Promise.resolve(promise).then(function(result) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(result);
            }).catch(function(error) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                reject(error);
            });
        });
    }

    function refreshSessionBeforeConnect(reason) {
        if (!shouldRefreshSessionBeforeConnect()) {
            return Promise.resolve({ success: true, attempted: false });
        }
        if (connectSessionRefreshPromise) {
            return connectSessionRefreshPromise;
        }

        var now = Date.now();
        if ((now - lastSessionRefreshAttemptAt) < SESSION_REFRESH_RETRY_DELAY) {
            return Promise.resolve({ success: true, attempted: false, skipped: true });
        }

        var loginManager = getLoginManager();
        if (!loginManager || typeof loginManager.refreshSession !== 'function') {
            return Promise.resolve({ success: true, attempted: false });
        }
        var ensureSession = typeof loginManager.ensureSessionForReconnect === 'function'
            ? loginManager.ensureSessionForReconnect.bind(loginManager)
            : loginManager.refreshSession.bind(loginManager);

        lastSessionRefreshAttemptAt = now;
        lastSessionRefreshError = '';
        dispatchConnectionStatus(reason || 'session-refresh-started');

        connectSessionRefreshPromise = withSessionRefreshTimeout(
            ensureSession({ applyState: true }),
            SESSION_REFRESH_TIMEOUT_MS
        ).then(function(result) {
            if (result && result.success) {
                lastSessionRefreshAt = Date.now();
                lastSessionRefreshError = '';
                dispatchConnectionStatus('session-refresh-success');
            } else {
                lastSessionRefreshError = sessionRefreshResultText(result);
                dispatchConnectionStatus('session-refresh-failed');
            }
            return result || { success: false, attempted: true };
        }).catch(function(error) {
            lastSessionRefreshError = error && error.message ? String(error.message) : 'Session refresh failed';
            dispatchConnectionStatus('session-refresh-error');
            return { success: false, attempted: true, error: lastSessionRefreshError };
        }).finally(function() {
            connectSessionRefreshPromise = null;
        });

        return connectSessionRefreshPromise;
    }

    function getConnectionStore() {
        return window.appStorage || window.localStorage || null;
    }

    function getLastGameSessionName() {
        try {
            var store = getConnectionStore();
            if (!store || typeof store.getItem !== 'function') return '';
            return String(store.getItem(LAST_GAME_STORAGE_KEY) || '').trim();
        } catch (e) {
            return '';
        }
    }

    function setLastGameSessionName(name) {
        var normalized = String(name || '').trim();
        try {
            var store = getConnectionStore();
            if (!store || typeof store.setItem !== 'function') return;
            if (normalized) {
                store.setItem(LAST_GAME_STORAGE_KEY, normalized);
            } else if (typeof store.removeItem === 'function') {
                store.removeItem(LAST_GAME_STORAGE_KEY);
            }
        } catch (e) {
            // ignore
        }
    }

    function getFileCommandNavn() {
        if (window.loginManager && typeof window.loginManager.getUsername === 'function') {
            var loginUsername = String(window.loginManager.getUsername() || '').trim();
            if (loginUsername) return loginUsername;
        }
        return getCommonParams().navn;
    }

    function updateTransferLimitDerivedState(meta) {
        transferLimitState.serverBytesPerSecond = normalizeBytesPerSecond(transferLimitState.serverBytesPerSecond);
        transferLimitState.localBytesPerSecond = normalizeBytesPerSecond(transferLimitState.localBytesPerSecond);
        transferLimitState.effectiveBytesPerSecond = computeEffectiveBytesPerSecond(
            transferLimitState.serverBytesPerSecond,
            transferLimitState.localBytesPerSecond
        );
        transferLimitState.source = computeTransferLimitSource(
            transferLimitState.serverBytesPerSecond,
            transferLimitState.localBytesPerSecond
        );
        var bucketSize = getTransferBucketSize(transferLimitState.effectiveBytesPerSecond, 0);
        if (transferLimitState.effectiveBytesPerSecond <= 0) {
            transferThrottleTokens = 0;
        } else {
            transferThrottleTokens = Math.max(0, Math.min(bucketSize, transferThrottleTokens || bucketSize));
        }
        transferThrottleLastRefillAt = Date.now();
        if (meta && meta.dispatch !== false) {
            dispatchTransferLimitsChanged(getTransferLimitStatus());
        }
    }

    function applyTransferLimitSnapshot(snapshot, meta) {
        var details = snapshot && typeof snapshot === 'object' ? snapshot : {};
        transferLimitState.scope = String(details.scope || TRANSFER_LIMITS_SCOPE);
        transferLimitState.serverBytesPerSecond = normalizeBytesPerSecond(details.serverBytesPerSecond);
        transferLimitState.canSetServerCap = !!(details.canSetServerCap || details.canSetServerCap === 1 || details.canSetServerCap === '1');
        transferLimitState.modeLabel = String(details.modeLabel || transferLimitState.modeLabel || 'Global Shared');
        transferLimitState.updatedAt = Number(details.updatedAt || transferLimitState.updatedAt || Date.now()) || Date.now();
        transferLimitState.lastFetchedAt = Date.now();
        transferLimitState.serverSupported = details.serverSupported !== false;
        updateTransferLimitDerivedState(meta);
        return getTransferLimitStatus();
    }

    function clearTransferLimitPendingRequest(requestId) {
        pendingTransferLimitRequests.delete(requestId);
    }

    function rejectTransferLimitPendingRequests(message) {
        var ids = Array.from(pendingTransferLimitRequests);
        pendingTransferLimitRequests.clear();
        ids.forEach(function (requestId) {
            if (!pendingRequests.has(requestId)) return;
            var pending = pendingRequests.get(requestId);
            pendingRequests.delete(requestId);
            clearTimeout(pending.timer);
            pending.reject(Object.assign(new Error(message || 'TRANSFER_LIMITS_UNSUPPORTED'), {
                requestId: requestId,
                unsupported: true
            }));
        });
    }

    function markTransferLimitUnsupported(reason) {
        transferLimitFetchPromise = null;
        transferLimitState.serverBytesPerSecond = 0;
        transferLimitState.canSetServerCap = false;
        transferLimitState.serverSupported = false;
        transferLimitState.lastFetchedAt = Date.now();
        transferLimitState.updatedAt = Date.now();
        updateTransferLimitDerivedState({ dispatch: true });
        rejectTransferLimitPendingRequests(reason || 'TRANSFER_LIMITS_UNSUPPORTED');
        return getTransferLimitStatus();
    }

    function isTransferLimitUnsupportedError(msg) {
        var code = String(msg && msg.code || '').trim().toUpperCase();
        var message = String(msg && msg.message || '').trim().toUpperCase();
        return code === 'UNKNOWN_TYPE' && message.indexOf('TRANSFER_LIMITS_') !== -1;
    }

    function sendTransferLimitRequest(type, data, timeoutMs) {
        return new Promise(function (resolve, reject) {
            if (transferLimitState.serverSupported === false) {
                reject(new Error('TRANSFER_LIMITS_UNSUPPORTED'));
                return;
            }
            if (!ws || ws.readyState !== WebSocket.OPEN) {
                reject(new Error('WebSocket not connected'));
                return;
            }
            var requestId = ++requestIdCounter;
            var timer = setTimeout(function () {
                pendingRequests.delete(requestId);
                clearTransferLimitPendingRequest(requestId);
                reject(new Error('Request timed out: ' + type));
            }, timeoutMs || REQUEST_TIMEOUT);
            pendingTransferLimitRequests.add(requestId);
            pendingRequests.set(requestId, {
                resolve: function (msg) {
                    clearTransferLimitPendingRequest(requestId);
                    resolve(msg);
                },
                reject: function (error) {
                    clearTransferLimitPendingRequest(requestId);
                    reject(error);
                },
                timer: timer
            });
            try {
                ws.send(JSON.stringify({ type: type, requestId: requestId, scope: TRANSFER_LIMITS_SCOPE, ...(data || {}) }));
            } catch (error) {
                pendingRequests.delete(requestId);
                clearTimeout(timer);
                clearTransferLimitPendingRequest(requestId);
                reject(error);
            }
        });
    }

    function setLocalTransferBytesPerSecond(bytesPerSecond, options) {
        transferLimitState.localBytesPerSecond = normalizeBytesPerSecond(bytesPerSecond);
        saveLocalTransferBytesPerSecond(transferLimitState.localBytesPerSecond);
        updateTransferLimitDerivedState(options || {});
        return getTransferLimitStatus();
    }

    function getTransferBucketSize(effectiveBytesPerSecond, minBytes) {
        return Math.max(
            1024,
            normalizeBytesPerSecond(effectiveBytesPerSecond),
            Math.max(0, Math.round(Number(minBytes || 0) || 0))
        );
    }

    function refillTransferThrottle(now, minBytes) {
        var effective = normalizeBytesPerSecond(transferLimitState.effectiveBytesPerSecond);
        if (effective <= 0) {
            transferThrottleLastRefillAt = now;
            return;
        }
        var bucketSize = getTransferBucketSize(effective, minBytes);
        if (!transferThrottleTokens) {
            transferThrottleTokens = bucketSize;
            transferThrottleLastRefillAt = now;
            return;
        }
        var elapsedMs = Math.max(0, now - transferThrottleLastRefillAt);
        if (elapsedMs > 0) {
            transferThrottleTokens = Math.min(bucketSize, transferThrottleTokens + ((elapsedMs / 1000) * effective));
        }
        transferThrottleLastRefillAt = now;
    }

    function waitForTransferBudget(bytes, direction) {
        var normalizedBytes = Math.max(0, Math.round(Number(bytes) || 0));
        var work = transferThrottleQueue.then(async function () {
            while (true) {
                var effective = normalizeBytesPerSecond(transferLimitState.effectiveBytesPerSecond);
                if (normalizedBytes <= 0 || effective <= 0) {
                    transferLimitState.lastActivityAt = Date.now();
                    return;
                }
                var now = Date.now();
                refillTransferThrottle(now, normalizedBytes);
                if (transferThrottleTokens >= normalizedBytes) {
                    transferThrottleTokens -= normalizedBytes;
                    transferLimitState.lastActivityAt = now;
                    return;
                }
                var waitMs = Math.max(1, Math.ceil(((normalizedBytes - transferThrottleTokens) / effective) * 1000));
                transferLimitState.waitCount += 1;
                transferLimitState.totalWaitMs += waitMs;
                transferLimitState.lastWaitMs = waitMs;
                transferLimitState.lastWaitDirection = String(direction || '');
                transferLimitState.lastWaitSource = transferLimitState.source;
                await new Promise(function(resolve) { setTimeout(resolve, waitMs); });
            }
        });
        transferThrottleQueue = work.catch(function () { return false; });
        return work;
    }

    function recordTransferBytes(direction, bytes) {
        var normalizedBytes = Math.max(0, Math.round(Number(bytes) || 0));
        if (normalizedBytes <= 0) return;
        if (direction === 'upload') {
            transferLimitState.bytesSent += normalizedBytes;
        } else if (direction === 'download') {
            transferLimitState.bytesReceived += normalizedBytes;
        }
        transferLimitState.lastActivityAt = Date.now();
    }

    function getTransferLimitStatus() {
        return {
            scope: transferLimitState.scope,
            serverBytesPerSecond: normalizeBytesPerSecond(transferLimitState.serverBytesPerSecond),
            localBytesPerSecond: normalizeBytesPerSecond(transferLimitState.localBytesPerSecond),
            effectiveBytesPerSecond: normalizeBytesPerSecond(transferLimitState.effectiveBytesPerSecond),
            source: String(transferLimitState.source || 'unlimited'),
            sourceLabel: transferLimitState.source === 'server' ? 'Server Limited'
                : transferLimitState.source === 'client' ? 'Client Limited'
                : transferLimitState.source === 'both' ? 'Server + Client Limited'
                : 'Unlimited',
            serverLabel: formatTransferRate(transferLimitState.serverBytesPerSecond),
            localLabel: formatTransferRate(transferLimitState.localBytesPerSecond),
            effectiveLabel: formatTransferRate(transferLimitState.effectiveBytesPerSecond),
            canSetServerCap: !!transferLimitState.canSetServerCap,
            modeLabel: String(transferLimitState.modeLabel || 'Global Shared'),
            serverSupported: transferLimitState.serverSupported !== false,
            updatedAt: Number(transferLimitState.updatedAt || 0) || 0,
            lastFetchedAt: Number(transferLimitState.lastFetchedAt || 0) || 0,
            bytesSent: Number(transferLimitState.bytesSent || 0) || 0,
            bytesReceived: Number(transferLimitState.bytesReceived || 0) || 0,
            waitCount: Number(transferLimitState.waitCount || 0) || 0,
            totalWaitMs: Number(transferLimitState.totalWaitMs || 0) || 0,
            lastWaitMs: Number(transferLimitState.lastWaitMs || 0) || 0,
            lastWaitDirection: String(transferLimitState.lastWaitDirection || ''),
            lastWaitSource: String(transferLimitState.lastWaitSource || transferLimitState.source || 'unlimited'),
            lastActivityAt: Number(transferLimitState.lastActivityAt || 0) || 0
        };
    }

    function refreshTransferLimits(options) {
        var opts = options || {};
        if (transferLimitFetchPromise && !opts.force) {
            return transferLimitFetchPromise;
        }
        if (transferLimitState.serverSupported === false) {
            return Promise.resolve(getTransferLimitStatus());
        }
        if (!ws || ws.readyState !== WebSocket.OPEN) {
            return Promise.resolve(getTransferLimitStatus());
        }
        transferLimitFetchPromise = sendTransferLimitRequest('TRANSFER_LIMITS_GET', {
            scope: TRANSFER_LIMITS_SCOPE
        }, 10000).then(function (msg) {
            return applyTransferLimitSnapshot(msg, { dispatch: opts.dispatch !== false });
        }).catch(function () {
            return getTransferLimitStatus();
        }).finally(function () {
            transferLimitFetchPromise = null;
        });
        return transferLimitFetchPromise;
    }

    function ensureTransferLimitsReady() {
        if ((Number(transferLimitState.lastFetchedAt || 0) || 0) > 0) {
            return Promise.resolve(getTransferLimitStatus());
        }
        return refreshTransferLimits({ dispatch: false });
    }

    function setServerTransferBytesPerSecond(bytesPerSecond) {
        if (transferLimitState.serverSupported === false) {
            return Promise.reject(new Error('TRANSFER_LIMITS_UNSUPPORTED'));
        }
        return sendTransferLimitRequest('TRANSFER_LIMITS_SET', {
            scope: TRANSFER_LIMITS_SCOPE,
            serverBytesPerSecond: normalizeBytesPerSecond(bytesPerSecond)
        }, 10000).then(function (msg) {
            return applyTransferLimitSnapshot(msg, { dispatch: true });
        });
    }

    // ===== CONNECTION =====

    /**
     * Initialize WebSocket connection
     */
    function connect() {
        if (ws && (ws.readyState === WebSocket.CONNECTING ||
            ws.readyState === WebSocket.OPEN ||
            ws.readyState === WebSocket.CLOSING)) {
            return;
        }
        if (connectPendingForSessionRefresh) {
            return;
        }
        connectPendingForSessionRefresh = true;
        refreshSessionBeforeConnect('session-refresh-before-connect').then(async function(result) {
            var login = getLoginStateSnapshot();
            if (result && result.invalid === true && login.loggedIn &&
                typeof login.loginManager?.showLoginModal === 'function') {
                lastError = 'Sign in to reconnect';
                dispatchConnectionStatus('session-login-required');
                // Keep other reconnect triggers blocked while sign-in is open.
                var signedIn = await login.loginManager.showLoginModal();
                connectPendingForSessionRefresh = false;
                if (signedIn && signedIn.success && !signedIn.offline) connect();
                return;
            }
            connectPendingForSessionRefresh = false;
            openWebSocket();
        }).catch(function(error) {
            connectPendingForSessionRefresh = false;
            lastSessionRefreshError = error && error.message ? String(error.message) : 'Session refresh failed';
            dispatchConnectionStatus('session-refresh-error');
            openWebSocket();
        });
    }

    function openWebSocket() {
        if (ws && (ws.readyState === WebSocket.CONNECTING ||
            ws.readyState === WebSocket.OPEN ||
            ws.readyState === WebSocket.CLOSING)) {
            return;
        }

        // Build WS URL from the actual page location — NOT from getDiceServerURL()
        // which redirects GM players to keeper port 8082. The WS must connect to the
        // port the page is on; the server identifies GM status via session, not port.
        var wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        var host = window.location.hostname;
        var port = window.location.port;
        var provisionalBrowserTag = getReliableBrowserTag();
        var wsBaseURL = port ? (wsProtocol + '//' + host + ':' + port + '/') : (wsProtocol + '//' + host + '/');
        var wsURL = wsBaseURL + '?browsertag=' + encodeURIComponent(provisionalBrowserTag);

        if (!host) {
            return;
        }

        lastConnectAttemptAt = Date.now();
        var connectAttempt = reconnectAttempts;
        var attemptId = productionTimelineClientId + '-connect-' + lastConnectAttemptAt.toString(36);
        queueProductionTimelineEvent('client:websocket:connect-attempt', {
            attempt: connectAttempt,
            attemptId: attemptId
        });
        try {
            var nextWs = new WebSocket(wsURL);
            ws = nextWs;
            trackWebSocket(nextWs);
            nextWs.binaryType = 'arraybuffer';

            nextWs.onopen = function() { handleOpen(nextWs); };
            nextWs.onclose = function(event) { handleClose(event, nextWs); };
            nextWs.onerror = function(error) { handleError(error, nextWs); };
            nextWs.onmessage = function(event) { handleMessage(event, nextWs); };

        } catch (error) {
            queueProductionTimelineEvent('client:websocket:connect-constructor-error', {
                attempt: connectAttempt,
                attemptId: attemptId,
                error: error && error.message ? error.message : String(error || 'WebSocket constructor failed')
            });
            scheduleReconnect();
        }
    }

    function handleOpen(socket) {
        if (socket && socket !== ws) return;
        reliableRelayGeneration += 1;
        reliableRelayResumeInProgress = true;
        reliableRelayResumePromise = null;
        clearReliableRelayBuffer();
        var completedAttempt = reconnectAttempts;
        reconnectAttempts = 0;
        subscribed = false;
        serverConfirmed = false;
        resetCompatibilityState();
        intentionalDisconnect = false;
        lastConnectAt = Date.now();
        lastError = '';
        lastSessionRefreshError = '';
        transferLimitState.serverSupported = true;
        transferLimitState.canSetServerCap = false;
        transferLimitState.lastFetchedAt = 0;
        transferLimitFetchPromise = null;
        startHeartbeat();
        queueProductionTimelineEvent('client:websocket:open', {
            attempt: completedAttempt,
            durationMs: lastConnectAttemptAt ? Math.max(0, Date.now() - lastConnectAttemptAt) : 0
        });
        dispatchConnectionStatus('open');

        // Subscription does not depend on the server greeting. Sending it from
        // onopen prevents a busy hosted app from delaying CONNECTED handling
        // until the server's pre-subscribe deadline expires.
        sendInitialSubscription();

        // Retry only if the synchronous send failed while the socket was still
        // settling. A successful send is confirmed by CONNECTED+browsertag.
        setTimeout(function () {
            if (ws !== socket || socket.readyState !== WebSocket.OPEN || subscribed) return;
            sendInitialSubscription();
        }, 1500);

    }

    function handleClose(event, socket) {
        if (socket && socket !== ws) {
            return;
        }

        var immediateResumeReason = resumeReconnectSocket === socket
            ? resumeReconnectReason
            : '';
        if (resumeReconnectSocket === socket) {
            resumeReconnectSocket = null;
            resumeReconnectReason = '';
        }
        var closedConnectionId = currentServerConnectionId;
        var closedAt = Date.now();
        clearProductionTimelineInFlight();
        queueProductionTimelineEvent('client:websocket:close', {
            connectionId: closedConnectionId,
            code: event && event.code || 0,
            reason: event && event.reason || '',
            intentional: intentionalDisconnect,
            connectedMs: lastConnectAt ? Math.max(0, closedAt - lastConnectAt) : 0,
            pendingRequests: pendingRequests.size,
            pendingBinaryResponses: pendingBinaryResponses.size
        });
        ws = null;
        reliableRelayGeneration += 1;
        reliableRelayResumeInProgress = true;
        reliableRelayResumePromise = null;
        clearReliableRelayBuffer();
        currentServerConnectionId = '';
        clearTrackedWebSocket('socket-closed');
        currentStreamId = null;
        subscribed = false;
        serverConfirmed = false;
        resetCompatibilityState();
        lastDisconnectAt = Date.now();
        lastError = event && event.reason ? String(event.reason) : ('WebSocket closed: ' + (event && event.code ? event.code : 'unknown'));
        transferLimitFetchPromise = null;

        stopHeartbeat();

        // Reject all pending request-response Promises
        for (const [id, pending] of pendingRequests) {
            clearTimeout(pending.timer);
            pending.reject(Object.assign(new Error('WebSocket disconnected'), {
                requestId: id,
                requestSent: pending.requestSent !== false,
                accepted: !!pending.accepted,
                rollId: pending.rollId || ''
            }));
        }
        pendingRequests.clear();
        clearProductionTimelineInFlight();
        for (const [id, pending] of pendingBinaryResponses) {
            clearTimeout(pending.timer);
            pending.reject(Object.assign(new Error('WebSocket disconnected'), { requestId: id }));
        }
        pendingBinaryResponses.clear();

        // Notify any listeners
        if (window.onRemoteWebSocketDisconnected) {
            window.onRemoteWebSocketDisconnected();
        }

        // Always reconnect unless intentionally disconnected
        if (!intentionalDisconnect) {
            if (immediateResumeReason) {
                reconnectAttempts = 0;
                queueProductionTimelineEvent('client:websocket:resume-reconnect', {
                    reason: immediateResumeReason,
                    connectionId: closedConnectionId
                });
                connect();
            } else {
                scheduleReconnect();
            }
        }
        dispatchConnectionStatus('close');
    }

    function handleError(error, socket) {
        if (socket && socket !== ws) return;
        lastError = (error && error.message) ? String(error.message) : 'WebSocket error';
        queueProductionTimelineEvent('client:websocket:error', {
            connectionId: currentServerConnectionId,
            error: lastError,
            pendingRequests: pendingRequests.size
        });
        dispatchConnectionStatus('error');
    }

    // ===== MESSAGE HANDLING =====

    function handleMessage(event, socket) {
        if (socket && socket !== ws) return;
        // Binary data = stream frame (could arrive as Blob or ArrayBuffer)
        if (event.data instanceof ArrayBuffer) {
            handleBinaryFrame(event.data);
            return;
        }
        if (event.data instanceof Blob) {
            event.data.arrayBuffer().then(handleBinaryFrame).catch(function () {
                // Ignore malformed binary frames.
            });
            return;
        }

        // JSON control message
        let parsedMessage = null;
        try {
            const msg = JSON.parse(event.data);
            parsedMessage = msg;

            if (msg.type === 'QUEUE_MESSAGE') {
                recordRollTransportDebug('queue-received', {
                    messageType: msg.type,
                    userId: msg.userId || '',
                    sourceLogin: msg.sourceLogin || '',
                    payload: String(msg.payload || '')
                });
            } else if (msg.type === 'ROLL_RESULT') {
                recordRollTransportDebug('direct-result-received', {
                    messageType: msg.type,
                    requestId: msg.requestId,
                    rollId: msg.rollId || msg.recoveryToken || '',
                    recoveryToken: msg.recoveryToken || msg.rollId || '',
                    userId: msg.userId || '',
                    payload: String(msg.payload || ''),
                    payloadBytes: String(msg.payload || '').length,
                    error: msg.error || ''
                });
            }

            // Handle specific message types
            switch (msg.type) {
                case 'CONNECTED':
                    supportsChatDeviceKeys = msg.chatDeviceKeys === true;
                    supportsChatReceipts = msg.chatReceipts === true;
                    handleConnected(msg);
                    break;

                case 'COMPATIBILITY_UPDATED':
                    applyCompatibilityMessage(msg);
                    dispatchConnectionStatus('compatibility-updated');
                    break;

                case 'SERVER_SHUTDOWN':
                    handleServerShutdown(msg);
                    break;

                case 'QUEUE_MESSAGE':
                    handleQueueMessage(msg);
                    break;

                case 'STREAM_START':
                    handleStreamStart(msg);
                    break;

                case 'STREAM_END':
                    handleStreamEnd(msg);
                    break;

                case 'RELAY':
                    handleRelay(msg);
                    break;

                case 'RELIABLE_RELAY':
                    handleReliableRelay(msg);
                    break;

                case 'PONG':
                    handlePong(msg);
                    break;

                case 'ERROR':
                    if (isTransferLimitUnsupportedError(msg)) {
                        markTransferLimitUnsupported('TRANSFER_LIMITS_UNSUPPORTED');
                    } else {
                    }
                    break;

                case 'HANDOUT_NAMES_CHANGED':
                    window.syncHandoutNames?.(msg.game);
                    break;
                case 'MIRROR_ROOT_CHANGED':
                    handleMirrorRootChanged(msg);
                    break;

                case 'TRANSFER_LIMITS_CHANGED':
                    applyTransferLimitSnapshot(msg, { dispatch: true });
                    break;

                case 'FILE_PRESSURE':
                    handleFilePressure(msg);
                    break;

                case 'DIAGNOSTIC_TIMELINE_ACK':
                    handleProductionTimelineAck(msg);
                    break;

                default:
                    break;
            }

            // Resolve any pending request-response Promise (ACKs/RESULTs)
            if (msg.requestId && pendingRequests.has(msg.requestId)) {
                const pending = pendingRequests.get(msg.requestId);
                if (pending.type === 'ROLL' && msg.type === 'ROLL_ACCEPTED') {
                    pending.accepted = true;
                    pending.acceptedAt = Number(msg.acceptedAt || Date.now());
                    pending.rollId = String(msg.rollId || msg.recoveryToken || pending.rollId || '');
                    markPendingRollAccepted(pending.rollId, pending.acceptedAt);
                    recordRollTransportDebug('roll-request-accepted', {
                        requestId: msg.requestId,
                        messageType: msg.type,
                        expression: pending.expression || '',
                        rollId: pending.rollId || '',
                        recoveryToken: pending.rollId || '',
                        accepted: true
                    });
                } else {
                    pendingRequests.delete(msg.requestId);
                    clearTransferLimitPendingRequest(msg.requestId);
                    clearTimeout(pending.timer);
                    if (pending.type === 'ROLL') {
                        recordRollTransportDebug(msg.error ? 'roll-request-error' : 'roll-request-resolved', {
                            requestId: msg.requestId,
                            messageType: msg.type,
                            expression: pending.expression || '',
                            rollId: msg.rollId || msg.recoveryToken || pending.rollId || '',
                            recoveryToken: msg.recoveryToken || msg.rollId || pending.rollId || '',
                            payload: String(msg.payload || ''),
                            payloadBytes: String(msg.payload || '').length,
                            error: msg.error || ''
                        });
                    }
                    if (msg.error) {
                        pending.reject(Object.assign(new Error(msg.error), {
                            code: String(msg.error || 'FILE_OPERATION_ERROR'),
                            retryAfterMs: Math.max(0, Number(msg.retryAfterMs) || 0),
                            requestId: msg.requestId,
                            serverMessage: msg,
                            accepted: !!pending.accepted,
                            rollId: pending.rollId || ''
                        }));
                    } else {
                        pending.resolve(msg);
                    }
                }
            }

            // Also call custom handlers
            const handler = messageHandlers[msg.type];
            if (handler) {
                handler(msg);
            }
            if (msg.type === 'ROLL_WAITING_FOR_SHAKE' || String(msg.type || '').indexOf('SHAKE_') === 0) {
                try {
                    window.dispatchEvent(new CustomEvent('tsimShakeEntropyMessage', {
                        detail: msg
                    }));
                } catch (_shakeEventError) {}
            }

        } catch (error) {
            recordRollTransportDebug('message-handler-error', {
                messageType: parsedMessage && parsedMessage.type || '',
                requestId: parsedMessage && parsedMessage.requestId,
                userId: parsedMessage && parsedMessage.userId || '',
                payload: parsedMessage && String(parsedMessage.payload || '') || '',
                error: error && error.message ? error.message : String(error || 'Message handling failed')
            });
        }
    }

    /**
     * Server lifecycle:
     * 1. Connect and immediately send SUBSCRIBE (browsertag + navn)
     * 2. Server greeting may arrive with an empty browsertag
     * 3. Server confirms SUBSCRIBE with CONNECTED+browsertag
     */
    function getReliableBrowserTag() {
        try {
            if (window.getBrowserTag) {
                var provided = String(window.getBrowserTag() || '').trim();
                if (provided) return provided;
            }
        } catch (e) {
            // Fall through to per-tab fallback.
        }
        var key = 'tsim_ws_browser_tag';
        try {
            var existing = window.sessionStorage ? String(window.sessionStorage.getItem(key) || '').trim() : '';
            if (existing) return existing;
            var generated = 'tab-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
            if (window.sessionStorage) window.sessionStorage.setItem(key, generated);
            return generated;
        } catch (e2) {
            return 'tab-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
        }
    }

    function sendInitialSubscription() {
        if (!ws || ws.readyState !== WebSocket.OPEN || subscribed) return false;

        var onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';
        var loginUsername = getLoginUsername();
        var playerName;
        if (onKeeperPort) {
            playerName = loginUsername || 'SL';
        } else if (loginUsername) {
            playerName = loginUsername;
        } else {
            playerName = window.getPlayerName ? window.getPlayerName() : 'Player';
        }
        var browserTag = getReliableBrowserTag();
        subscribedNavn = playerName;
        var sent = sendMessage('SUBSCRIBE', Object.assign({
            browsertag: browserTag,
            navn: playerName,
            reconnectToken: readShutdownReconnectToken() || undefined
        }, getClientCompatibilityHello()));
        subscribed = sent;
        return sent;
    }

    function handleConnected(msg) {
        observeSharedServerTime(msg);
        applyCompatibilityMessage(msg || {});
        authenticatedUserId = String(msg && msg.userId || authenticatedUserId || '').trim();
        var nextReliableRelayEpoch = String(msg && msg.reliableRelayEpoch || reliableRelayEpoch || '').trim();
        if (nextReliableRelayEpoch && nextReliableRelayEpoch !== reliableRelayEpoch) {
            reliableRelayEpoch = nextReliableRelayEpoch;
            reliableRelayProcessedSequence = 0;
            clearReliableRelaySeenMessages();
            clearReliableRelayBuffer();
            reliableRelayResumeInProgress = true;
        }
        var connectedReliableLatestSequence = Math.max(
            0,
            Math.floor(Number(msg && msg.reliableRelayLatestSequence) || 0)
        );
        if (reliableRelayBaselineGeneration !== reliableRelayGeneration) {
            reliableRelayBaselineGeneration = reliableRelayGeneration;
            reliableRelayBaselineSequence = connectedReliableLatestSequence;
        }
        reliableRelayLatestSequence = Math.max(reliableRelayLatestSequence, connectedReliableLatestSequence);
        currentServerConnectionId = String(msg && msg.connectionId || currentServerConnectionId || '').trim().slice(0, 120);
        var confirmedBrowserTag = String(msg && msg.browsertag || '').trim();
        if (!subscribed) {
            sendInitialSubscription();
        }
        if (subscribed && confirmedBrowserTag) {
            // Server confirmed our subscription with the negotiated browser tag.
            serverConfirmed = true;
            serverDraining = false;
            reconnectNotBefore = 0;
            if (msg && msg.reconnect && msg.reconnect.accepted) {
                writeShutdownReconnectToken('', 0);
                serverShutdownState = Object.assign({}, serverShutdownState || {}, {
                    resumed: true,
                    resumedShutdownId: String(msg.reconnect.shutdownId || ''),
                    resumedAt: Date.now()
                });
            } else if (msg && msg.reconnect && msg.reconnect.reason && msg.reconnect.reason !== 'not-supplied') {
                writeShutdownReconnectToken('', 0);
            }
            lastFullySubscribedAt = Date.now();
            lastError = '';
            queueProductionTimelineEvent('client:websocket:subscribed', {
                connectionId: currentServerConnectionId,
                durationMs: lastConnectAt ? Math.max(0, lastFullySubscribedAt - lastConnectAt) : 0
            });
            scheduleProductionTimelineFlush(0);
            // Notify modules that WS is fully ready for commands
            window.dispatchEvent(new Event('wsFullySubscribed'));
            try {
                if (window.loginManager && typeof window.loginManager.reportJourneyEvent === 'function') {
                    void window.loginManager.reportJourneyEvent('websocket-ready', {
                        outcome: 'ok',
                        elapsedMs: lastConnectAt ? Math.max(0, lastFullySubscribedAt - lastConnectAt) : 0
                    });
                }
            } catch (e) { }
            refreshTransferLimits({ force: true, dispatch: true }).catch(function () { return false; });
            setTimeout(function () {
                recoverRememberedRolls().catch(function () { return []; });
            }, 0);
            setTimeout(function () {
                beginReliableRelayResume().catch(function () { return null; });
            }, 0);
            setTimeout(ping, 0);
        }

        // Notify application
        if (window.onRemoteWebSocketConnected) {
            window.onRemoteWebSocketConnected();
        }
        dispatchConnectionStatus(serverConfirmed ? 'connected-confirmed' : 'connected');
    }

    function handleServerShutdown(msg) {
        var phase = String(msg && msg.phase || 'prepare');
        var shutdownId = String(msg && msg.shutdownId || '');
        if (phase === 'aborted') {
            serverDraining = false;
            reconnectNotBefore = 0;
            writeShutdownReconnectToken('', 0);
        } else {
            serverDraining = true;
            reconnectNotBefore = Math.max(
                reconnectNotBefore,
                Math.max(0, Number(msg && msg.reconnectNotBefore) || 0)
            );
            if (msg && msg.reconnectToken) {
                writeShutdownReconnectToken(msg.reconnectToken, msg.reconnectTokenExpiresAt);
            }
            markPendingRollForRestart('', phase === 'ready' && msg && msg.drained === false);
            sendMessage('SERVER_SHUTDOWN_ACK', {
                shutdownId: shutdownId,
                receivedAt: Date.now(),
                pendingRequests: pendingRequests.size,
                pendingRelays: Number(window.__appHostReliableRelayQueueLength || 0)
            });
        }
        serverShutdownState = {
            phase: phase,
            shutdownId: shutdownId,
            reason: String(msg && msg.reason || ''),
            deadline: Math.max(0, Number(msg && msg.deadline) || 0),
            reconnectNotBefore: reconnectNotBefore,
            receivedAt: Date.now()
        };
        queueProductionTimelineEvent('client:websocket:server-shutdown-' + phase, {
            shutdownId: shutdownId,
            reconnectNotBefore: reconnectNotBefore,
            pendingRequests: pendingRequests.size,
            pendingRelays: Number(window.__appHostReliableRelayQueueLength || 0)
        });
        try {
            window.dispatchEvent(new CustomEvent('tsimServerShutdown', {
                detail: Object.assign({}, serverShutdownState)
            }));
        } catch (_error) {}
        dispatchConnectionStatus('server-shutdown-' + phase);
    }

    function acknowledgeChatRow(chatId, state) {
        if (!pendingChatRows.has(chatId) || (state !== 'ok' && state !== 'error')) return;
        clearTimeout(pendingChatRows.get(chatId));
        pendingChatRows.delete(chatId);
        sendMessage('CHAT_RECEIPT', { chatId, status: state === 'ok' ? 'rendered' : 'failed' });
    }

    function handleQueueMessage(msg) {
        // This replaces kom=T polling - forward to existing message handler
        observeSharedServerTime(msg);
        const historyBeforeItems = new Set(window.diceRollHistory || []);
        const historyBefore = historyBeforeItems.size;
        if (!window.processServerResponse) {
            recordRollTransportDebug('queue-handler-missing', {
                userId: msg && msg.userId || '',
                payload: String(msg && msg.payload || ''),
                historyBefore: historyBefore,
                historyAfter: historyBefore
            });
            return;
        }
        try {
            if (msg.chatId) {
                pendingChatRows.set(msg.chatId, setTimeout(() => pendingChatRows.delete(msg.chatId), 8000));
            }
            window.processServerResponse(msg.payload, false, {
                sourceLogin: String(msg && msg.sourceLogin || '').trim(), chatId: msg.chatId
            });
            const sourceLogin = String(msg && msg.sourceLogin || '').trim();
            if (sourceLogin) {
                const payloadLines = new Set(String(msg && msg.payload || '')
                    .split('\n')
                    .map(function (line) { return String(line || '').trim(); })
                    .filter(Boolean));
                (window.diceRollHistory || []).forEach(function (entry) {
                    if (!entry) return;
                    const isNewEntry = !historyBeforeItems.has(entry);
                    const matchesExistingPayload = payloadLines.has(String(entry.raw || '').trim());
                    if (!isNewEntry && !matchesExistingPayload) return;
                    entry.loginUsername = sourceLogin;
                    entry.actorLogin = sourceLogin;
                });
            }
            if (msg && msg.serverClock) {
                (window.diceRollHistory || []).forEach(function (entry) {
                    if (!entry || historyBeforeItems.has(entry)) return;
                    entry.serverClock = Object.assign({}, msg.serverClock);
                    entry.serverTimeMs = Number(msg.serverClock.timeMs) || 0;
                    if (entry.serverTimeMs) entry.receivedAt = entry.serverTimeMs;
                });
            }
            recordRollTransportDebug('queue-processed', {
                messageId: String(msg && msg.messageId || ''),
                userId: msg && msg.userId || '',
                sourceLogin: sourceLogin,
                payload: String(msg && msg.payload || ''),
                historyBefore: historyBefore,
                historyAfter: (window.diceRollHistory || []).length
            });
            if (msg && msg.messageId) {
                sendMessage('QUEUE_MESSAGE_ACK', {
                    messageId: String(msg.messageId)
                });
            }
        } catch (error) {
            recordRollTransportDebug('queue-process-error', {
                userId: msg && msg.userId || '',
                payload: String(msg && msg.payload || ''),
                error: error && error.message ? error.message : String(error || 'Queue processing failed'),
                historyBefore: historyBefore,
                historyAfter: (window.diceRollHistory || []).length
            });
            throw error;
        }
    }

    function handleRelay(msg) {
        observeSharedServerTime(msg);
        // Direct client-to-client message via WebSocket (low latency)
        // msg.from = sender display/userId, msg.fromLogin = stable login when available.
        if (window.onWebSocketRelay) {
            window.onWebSocketRelay(msg.from, msg.payload, msg.fromLogin || '', {
                reliable: false,
                serverClock: msg.serverClock || null
            });
        }
    }

    function handlePong(msg) {
        observeSharedServerTime(msg);
        // Clear the pong timeout — connection is alive
        if (pongTimer) {
            clearTimeout(pongTimer);
            pongTimer = null;
        }
    }

    function handleMirrorRootChanged(msg) {
        try {
            window.dispatchEvent(new CustomEvent('mirrorRootChanged', {
                detail: {
                    rootPath: msg.rootPath || '',
                    revision: msg.revision || 0,
                    changedAt: msg.changedAt || Date.now()
                }
            }));
        } catch (e) {
            // ignore
        }
    }

    function handleFilePressure(msg) {
        filePressureState = {
            active: !!Number(msg && msg.active),
            reason: String(msg && msg.reason || ''),
            queued: Math.max(0, Number(msg && msg.queued) || 0),
            retryAfterMs: Math.max(0, Number(msg && msg.retryAfterMs) || 0),
            changedAt: Date.now()
        };
        try {
            window.dispatchEvent(new CustomEvent('tsimFilePressure', {
                detail: Object.assign({}, filePressureState)
            }));
        } catch (e) {
            // Ignore event dispatch failures in older browser shells.
        }
    }

    /**
     * Send a message to another client via WebSocket relay (low latency)
     * @param {string} recipient - Target user's userId/session name
     * @param {string} payload - Message content (e.g. "REMOTE_INPUT:{...}")
     * @returns {boolean} - Whether the message was sent
     */
    function relay(recipient, payload) {
        return sendMessage('RELAY', { recipient: recipient, payload: payload });
    }

    function relayAsync(recipient, payload, options) {
        var opts = options || {};
        return sendMessageWhenReady('RELAY', {
            recipient: recipient,
            payload: payload
        }, opts.timeoutMs || 15000);
    }

    function reliableRelayMessageIdFromPayload(payload) {
        var text = String(payload || '');
        if (text.indexOf('COC_APP_RELAY:') !== 0) return '';
        try {
            var envelope = JSON.parse(text.substring('COC_APP_RELAY:'.length));
            return String(envelope && envelope.reliability && envelope.reliability.messageId || '').trim();
        } catch (_error) {
            return '';
        }
    }

    async function relayReliableAsync(recipient, payload, options) {
        var opts = options || {};
        if (!isFullySubscribed()) await waitForFullySubscribed(opts.timeoutMs || 15000);
        if (!supportsCapability('reliable-relay-v1')) {
            await relayAsync(recipient, payload, opts);
            return { accepted: true, reliable: false, fallback: true };
        }
        var messageId = String(opts.messageId || reliableRelayMessageIdFromPayload(payload) || '').trim();
        if (!messageId) throw new Error('Reliable relay messageId is missing');
        var relayBytes = new TextEncoder().encode(String(payload || '')).length;
        if (relayBytes > relayLimits.maxRelayPayloadBytes) {
            var sizeError = new Error('RELAY_TOO_LARGE');
            sizeError.code = 'RELAY_TOO_LARGE';
            sizeError.bytes = relayBytes;
            sizeError.maxBytes = relayLimits.maxRelayPayloadBytes;
            throw sizeError;
        }
        var response = await sendRequest('RELIABLE_RELAY', {
            recipient: recipient,
            payload: payload,
            messageId: messageId,
            createdAt: Math.max(0, Math.floor(Number(opts.createdAt) || Date.now()))
        }, opts.timeoutMs || 15000);
        var responseEpoch = String(response && response.epoch || '').trim();
        if (responseEpoch && responseEpoch !== reliableRelayEpoch) {
            reliableRelayEpoch = responseEpoch;
            reliableRelayProcessedSequence = 0;
            clearReliableRelaySeenMessages();
            clearReliableRelayBuffer();
        }
        reliableRelayLatestSequence = Math.max(
            reliableRelayLatestSequence,
            Math.max(0, Math.floor(Number(response && response.sequence) || 0))
        );
        return Object.assign({ accepted: true, reliable: true }, response || {});
    }

    async function reportStateHash(options) {
        var opts = options || {};
        if (!isFullySubscribed()) await waitForFullySubscribed(opts.timeoutMs || 15000);
        if (!supportsCapability('state-consistency-repair-v1')) {
            return { supported: false, status: 'unsupported', repairEvents: [], hasMore: false };
        }
        function sendStateHashReportRequest() {
            return sendRequest('STATE_HASH_REPORT', {
                appId: String(opts.appId || '').trim(),
                channel: String(opts.channel || 'default').trim() || 'default',
                scopeId: String(opts.scopeId || '').trim(),
                hash: String(opts.hash || '').trim(),
                epoch: reliableRelayEpoch,
                sequence: opts.sequence == null
                    ? Math.max(reliableRelayProcessedSequence, reliableRelayLatestSequence)
                    : Math.max(0, Math.floor(Number(opts.sequence) || 0)),
                authoritative: opts.authoritative === true,
                repairAfterSequence: Math.max(0, Math.floor(Number(opts.repairAfterSequence) || 0)),
                checkpoints: Array.isArray(opts.checkpoints) ? opts.checkpoints.slice(-16) : []
            }, opts.timeoutMs || 15000);
        }
        var response;
        try {
            response = await sendStateHashReportRequest();
        } catch (error) {
            if (String(error && error.code || '') !== 'STATE_HASH_SCOPE_MISMATCH') throw error;
            var activeGameName = getLastGameSessionName();
            if (!activeGameName) throw error;
            await sendRequest('GAME_ENTER', { name: activeGameName }, opts.timeoutMs || 15000);
            response = await sendStateHashReportRequest();
        }
        var responseEpoch = String(response && response.epoch || '').trim();
        if (responseEpoch && responseEpoch !== reliableRelayEpoch) {
            reliableRelayEpoch = responseEpoch;
            reliableRelayProcessedSequence = 0;
            reliableRelayLatestSequence = 0;
            clearReliableRelaySeenMessages();
            clearReliableRelayBuffer();
        }
        reliableRelayLatestSequence = Math.max(
            reliableRelayLatestSequence,
            Math.max(0, Math.floor(Number(response && response.observedSequence) || 0)),
            Math.max(0, Math.floor(Number(response && response.latestSequence) || 0))
        );
        return Object.assign({ supported: true }, response || {});
    }

    // ===== STREAMING =====

    function handleStreamStart(msg) {
        activeIncomingStream = msg;
        frameCount = 0;

        // Notify application
        if (window.onRemoteStreamStart) {
            window.onRemoteStreamStart(msg);
        }
    }

    function handleStreamEnd(msg) {

        if (activeIncomingStream && activeIncomingStream.streamId === msg.streamId) {
            activeIncomingStream = null;
        }

        // Notify application
        if (window.onRemoteStreamEnd) {
            window.onRemoteStreamEnd(msg);
        }
    }

    function handleBinaryFrame(binaryData) {
        var envelope = tryExtractBinaryEnvelope(binaryData);
        if (envelope) {
            resolveBinaryResponse(envelope.requestId, envelope.payload);
            return;
        }

        var blob = (binaryData instanceof Blob) ? binaryData : new Blob([binaryData]);

        // If no STREAM_START received but remote desktop is active, treat as video frame
        // (handles race condition where viewer misses STREAM_START)
        if (!activeIncomingStream) {
            if (window._remoteDesktopActive) {
                frameCount++;
                if (frameCount <= 3 || frameCount % 10 === 0) {
                }
                displayVideoFrame(blob);
                return;
            }
            return;
        }

        frameCount++;
        if (frameCount <= 3 || frameCount % 10 === 0) {
        }

        // Display frame based on stream type
        if (activeIncomingStream.streamType === 'video-frame') {
            displayVideoFrame(blob);
        }

        // Notify application
        if (window.onRemoteStreamData) {
            window.onRemoteStreamData(blob, activeIncomingStream);
        }
    }

    // ===== RECONNECTION (unlimited, exponential backoff capped at 30s) =====

    function scheduleReconnect() {
        if (reconnectTimer) return;

        reconnectAttempts++;
        const delay = Math.max(
            Math.min(RECONNECT_BASE_DELAY * reconnectAttempts, MAX_RECONNECT_DELAY),
            Math.max(0, reconnectNotBefore - Date.now())
        );
        queueProductionTimelineEvent('client:websocket:reconnect-scheduled', {
            attempt: reconnectAttempts,
            delayMs: delay,
            error: lastError || ''
        });

        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect();
        }, delay);
        dispatchConnectionStatus('reconnect-scheduled');
    }

    // ===== HEARTBEAT =====

    function startHeartbeat() {
        stopHeartbeat();
        var heartbeat = () => {
            if (ws && ws.readyState === WebSocket.OPEN) {
                ping();
                // PONG timeout disabled: server may not implement PONG yet.
                // If the connection is truly dead, the browser's own WebSocket
                // TCP keepalive and the server's idle timeout will detect it.
                // Re-enable once the server sends { "type": "PONG" } responses.
            }
        };
        heartbeatTimer = networkLifecycleScope
            ? networkLifecycleScope.interval(heartbeat, HEARTBEAT_INTERVAL, { label: 'WebSocket heartbeat', policy: 'keep' })
            : setInterval(heartbeat, HEARTBEAT_INTERVAL);
    }

    function stopHeartbeat() {
        heartbeatTimer = clearManagedInterval(heartbeatTimer, 'heartbeat-stopped');
        if (pongTimer) {
            clearTimeout(pongTimer);
            pongTimer = null;
        }
    }

    // ===== LOW-LEVEL SEND =====

    /**
     * Send control message (JSON) - fire-and-forget
     */
    function sendMessage(type, data) {
        if (!ws || ws.readyState !== WebSocket.OPEN) {
            lastError = 'WebSocket not connected';
            dispatchConnectionStatus('send-not-connected');
            return false;
        }

        try {
            const msg = { type, ...data };
            ws.send(JSON.stringify(msg));
            return true;
        } catch (error) {
            lastError = (error && error.message) ? String(error.message) : 'WebSocket send failed';
            dispatchConnectionStatus('send-error');
            return false;
        }
    }

    /**
     * Send a request that expects a response from the server.
     * Returns a Promise that resolves with the server's response message.
     * The server must echo back the requestId in its response.
     */
    function sendRequest(type, data, timeoutMs) {
        return new Promise((resolve, reject) => {
            if (!ws || ws.readyState !== WebSocket.OPEN) {
                if (type === 'ROLL') {
                    recordRollTransportDebug('roll-request-not-connected', {
                        expression: data && data.expression || '',
                        rollId: data && (data.rollId || data.recoveryToken) || '',
                        recoveryToken: data && (data.recoveryToken || data.rollId) || '',
                        connected: false,
                        fullySubscribed: serverConfirmed
                    });
                }
                reject(Object.assign(new Error('WebSocket not connected'), { requestSent: false }));
                return;
            }

            const requestId = ++requestIdCounter;
            const timer = setTimeout(() => {
                pendingRequests.delete(requestId);
                if (type === 'ROLL') {
                    recordRollTransportDebug('roll-request-timeout', {
                        requestId: requestId,
                        expression: data && data.expression || '',
                        rollId: pendingRequest.rollId || '',
                        recoveryToken: pendingRequest.rollId || '',
                        accepted: !!pendingRequest.accepted,
                        connected: isConnected(),
                        fullySubscribed: serverConfirmed
                    });
                }
                reject(Object.assign(new Error('Request timed out: ' + type), {
                    requestId: requestId,
                    requestSent: true,
                    accepted: !!pendingRequest.accepted,
                    rollId: pendingRequest.rollId || ''
                }));
            }, timeoutMs || REQUEST_TIMEOUT);

            const pendingRequest = {
                resolve,
                reject,
                timer,
                type: type,
                expression: data && data.expression || '',
                rollId: data && (data.rollId || data.recoveryToken) || '',
                accepted: false,
                acceptedAt: 0,
                requestSent: false
            };
            pendingRequests.set(requestId, pendingRequest);

            try {
                const msg = { type, requestId, ...data };
                const serialized = JSON.stringify(msg);
                if ((type === 'RELIABLE_RELAY' || type === 'RELAY') &&
                    new TextEncoder().encode(serialized).length > relayLimits.maxControlJsonBytes) {
                    throw Object.assign(new Error('MESSAGE_TOO_LARGE'), { code: 'MESSAGE_TOO_LARGE',
                        bytes: new TextEncoder().encode(serialized).length, maxBytes: relayLimits.maxControlJsonBytes });
                }
                ws.send(serialized);
                pendingRequest.requestSent = true;
                if (type === 'ROLL') {
                    recordRollTransportDebug('roll-request-sent', {
                        requestId: requestId,
                        expression: data && data.expression || '',
                        rollId: data && (data.rollId || data.recoveryToken) || '',
                        recoveryToken: data && (data.recoveryToken || data.rollId) || '',
                        connected: true,
                        fullySubscribed: serverConfirmed
                    });
                }
            } catch (error) {
                pendingRequests.delete(requestId);
                clearTimeout(timer);
                if (type === 'ROLL') {
                    recordRollTransportDebug('roll-request-send-error', {
                        requestId: requestId,
                        expression: data && data.expression || '',
                        rollId: data && (data.rollId || data.recoveryToken) || '',
                        recoveryToken: data && (data.recoveryToken || data.rollId) || '',
                        error: error && error.message ? error.message : String(error || 'Send failed')
                    });
                }
                if (error && typeof error === 'object') {
                    error.requestId = requestId;
                    error.requestSent = false;
                }
                reject(error);
            }
        });
    }

    function sendBinaryRequest(type, data, binaryData, timeoutMs) {
        return new Promise((resolve, reject) => {
            if (!ws || ws.readyState !== WebSocket.OPEN) {
                reject(new Error('WebSocket not connected'));
                return;
            }

            const requestId = ++requestIdCounter;
            const timer = setTimeout(() => {
                pendingRequests.delete(requestId);
                reject(new Error('Request timed out: ' + type));
            }, timeoutMs || REQUEST_TIMEOUT);

            pendingRequests.set(requestId, { resolve, reject, timer });

            try {
                const msg = { type, requestId, ...data, binaryFollows: true };
                ws.send(JSON.stringify(msg));
                ws.send(binaryData);
            } catch (error) {
                pendingRequests.delete(requestId);
                clearTimeout(timer);
                reject(error);
            }
        });
    }

    function sendRequestExpectBinary(type, data, timeoutMs, binaryTimeoutMs) {
        return new Promise((resolve, reject) => {
            if (!ws || ws.readyState !== WebSocket.OPEN) {
                reject(new Error('WebSocket not connected'));
                return;
            }

            const requestId = ++requestIdCounter;
            const timer = setTimeout(() => {
                pendingRequests.delete(requestId);
                reject(new Error('Request timed out: ' + type));
            }, timeoutMs || REQUEST_TIMEOUT);

            pendingRequests.set(requestId, {
                timer: timer,
                reject: reject,
                resolve: function (msg) {
                    if (!msg || !msg.binaryFollows) {
                        resolve({ message: msg, data: null });
                        return;
                    }
                    reserveBinaryResponse(requestId, binaryTimeoutMs || timeoutMs || REQUEST_TIMEOUT).then(function(binaryBuffer) {
                        resolve({ message: msg, data: binaryBuffer });
                    }).catch(reject);
                }
            });

            try {
                const msg = { type, requestId, ...data };
                ws.send(JSON.stringify(msg));
            } catch (error) {
                pendingRequests.delete(requestId);
                clearTimeout(timer);
                reject(error);
            }
        });
    }

    function isReconnectableUploadError(error) {
        const message = String((error && error.message) || '').trim().toLowerCase();
        if (!message) return false;
        return message.indexOf('websocket disconnected') !== -1 ||
            message.indexOf('websocket not connected') !== -1 ||
            message.indexOf('request timed out: file_upload_chunk') !== -1 ||
            message.indexOf('request timed out: file_upload_start') !== -1 ||
            message.indexOf('request timed out: file_upload_finish') !== -1 ||
            message.indexOf('request timed out: mirror_file_put_chunk') !== -1 ||
            message.indexOf('request timed out: mirror_file_put_start') !== -1 ||
            message.indexOf('request timed out: mirror_file_put_finish') !== -1;
    }

    function isReconnectableDownloadError(error) {
        const message = String((error && error.message) || '').trim().toLowerCase();
        if (!message) return false;
        return message.indexOf('websocket disconnected') !== -1 ||
            message.indexOf('websocket not connected') !== -1 ||
            message.indexOf('binary response timed out') !== -1 ||
            message.indexOf('request timed out: file_download_start') !== -1 ||
            message.indexOf('request timed out: file_download_chunk') !== -1 ||
            message.indexOf('request timed out: mirror_file_get_start') !== -1 ||
            message.indexOf('request timed out: mirror_file_get_chunk') !== -1;
    }

    function waitForFullySubscribed(timeoutMs) {
        if (isFullySubscribed()) {
            return Promise.resolve();
        }
        if (!ws || ws.readyState === WebSocket.CLOSED) {
            connect();
        }
        return new Promise((resolve, reject) => {
            let settled = false;
            const maxWait = Math.max(1000, timeoutMs || FILE_UPLOAD_RECONNECT_TIMEOUT);
            const timer = setTimeout(() => {
                cleanup();
                reject(new Error('WebSocket reconnect timed out'));
            }, maxWait);

            function cleanup() {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                window.removeEventListener('wsFullySubscribed', onReady);
            }

            function onReady() {
                cleanup();
                resolve();
            }

            window.addEventListener('wsFullySubscribed', onReady);

            if (!ws || ws.readyState === WebSocket.CLOSED) {
                connect();
            } else if (isFullySubscribed()) {
                onReady();
            }
        });
    }

    async function sendMessageWhenReady(type, data, timeoutMs) {
        if (!isFullySubscribed()) {
            await waitForFullySubscribed(timeoutMs || 15000);
        }
        if (sendMessage(type, data || {})) {
            return true;
        }
        throw new Error(lastError || 'WebSocket send failed');
    }

    function getBinarySize(binaryData) {
        if (typeof Blob !== 'undefined' && binaryData instanceof Blob) {
            return binaryData.size;
        }
        if (binaryData instanceof ArrayBuffer) {
            return binaryData.byteLength;
        }
        if (binaryData instanceof Uint8Array) {
            return binaryData.byteLength;
        }
        throw new Error('Unsupported binary upload payload');
    }

    function arrayBufferToBase64(buffer) {
        var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || new ArrayBuffer(0));
        var binary = '';
        for (var i = 0; i < bytes.length; i += 1) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
    }

    function base64ToArrayBuffer(contentBase64) {
        var text = String(contentBase64 || '');
        if (!text) return new ArrayBuffer(0);
        var binary = atob(text);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i += 1) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes.buffer;
    }

    function sliceBinaryData(binaryData, start, end) {
        if (typeof Blob !== 'undefined' && binaryData instanceof Blob) {
            return binaryData.slice(start, end);
        }
        if (binaryData instanceof ArrayBuffer) {
            return binaryData.slice(start, end);
        }
        if (binaryData instanceof Uint8Array) {
            return binaryData.subarray(start, end);
        }
        throw new Error('Unsupported binary upload payload');
    }

    function createUploadId() {
        return 'upl_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    }

    function createDownloadId() {
        return 'dnl_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    }

    function reserveBinaryResponse(requestId, timeoutMs) {
        return new Promise(function(resolve, reject) {
            const timer = setTimeout(function() {
                pendingBinaryResponses.delete(requestId);
                reject(new Error('Binary response timed out for request ' + requestId));
            }, Math.max(1000, timeoutMs || REQUEST_TIMEOUT));
            pendingBinaryResponses.set(requestId, { resolve: resolve, reject: reject, timer: timer });
        });
    }

    function resolveBinaryResponse(requestId, payloadBuffer) {
        if (!pendingBinaryResponses.has(requestId)) {
            return false;
        }
        const pending = pendingBinaryResponses.get(requestId);
        pendingBinaryResponses.delete(requestId);
        clearTimeout(pending.timer);
        pending.resolve(payloadBuffer);
        return true;
    }

    function tryExtractBinaryEnvelope(arrayBuffer) {
        if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength < 12) {
            return null;
        }
        const bytes = new Uint8Array(arrayBuffer, 0, FILE_BINARY_MAGIC.length);
        for (var i = 0; i < FILE_BINARY_MAGIC.length; i += 1) {
            if (bytes[i] !== FILE_BINARY_MAGIC.charCodeAt(i)) {
                return null;
            }
        }
        const view = new DataView(arrayBuffer);
        const requestId = view.getUint32(8, false);
        return {
            requestId: requestId,
            payload: arrayBuffer.slice(12)
        };
    }

    // ===== STREAMING API =====

    /**
     * Start a stream (before sending binary frames)
     */
    function startStream(streamId, recipients, streamType, contentType, metadata) {
        if (currentStreamId) {
            return false;
        }

        const success = sendMessage('STREAM_START', {
            streamId: streamId,
            streamType: streamType || 'video-frame',
            contentType: contentType || 'image/jpeg',
            recipients: recipients,
            metadata: metadata || {},
            timestamp: Date.now()
        });

        if (success) {
            currentStreamId = streamId;
        } else {
        }

        return success;
    }

    /**
     * Send binary frame (must call startStream first)
     */
    function sendFrame(frameBlob) {
        if (!currentStreamId || !ws || ws.readyState !== WebSocket.OPEN) {
            return false;
        }

        try {
            ws.send(frameBlob);
            return true;
        } catch (error) {
            return false;
        }
    }

    /**
     * End the current stream
     */
    function endStream() {
        if (!currentStreamId) {
            return false;
        }

        const streamId = currentStreamId;
        currentStreamId = null; // Clear immediately to prevent double-end

        return sendMessage('STREAM_END', {
            streamId: streamId
        });
    }

    /**
     * Send ping
     */
    function ping() {
        return sendMessage('PING', buildTimePingPayload());
    }

    function diagnosticPing(timeoutMs) {
        var startedAt = sharedMonotonicNow();
        return sendRequest('PING', buildTimePingPayload(), timeoutMs || 5000).then(function (msg) {
            observeSharedServerTime(msg);
            return {
                success: true,
                roundTripMs: Math.max(0, sharedMonotonicNow() - startedAt),
                serverMessage: msg || null
            };
        });
    }

    function resumeReconnectOwned() {
        try {
            if (window.VellumInstanceCoordinator &&
                typeof window.VellumInstanceCoordinator.owns === 'function') {
                return window.VellumInstanceCoordinator.owns('reconnect');
            }
        } catch (_) {}
        return true;
    }

    function resumeConnectionExpected() {
        try {
            if (window.loginManager &&
                typeof window.loginManager.isOffline === 'function' &&
                window.loginManager.isOffline()) {
                return false;
            }
            if (typeof window.isOfflineMode === 'function' && window.isOfflineMode()) {
                return false;
            }
        } catch (_) {}
        return !(window.navigator && window.navigator.onLine === false);
    }

    function scheduleResumeCloseFallback(staleSocket) {
        setTimeout(function () {
            if (ws !== staleSocket || resumeReconnectSocket !== staleSocket) return;
            ws = null;
            resumeReconnectSocket = null;
            resumeReconnectReason = '';
            subscribed = false;
            serverConfirmed = false;
            resetCompatibilityState();
            currentServerConnectionId = '';
            clearTrackedWebSocket('resume-close-timeout');
            connect();
        }, 1500);
    }

    function requestResumeReconnect(reason) {
        var normalizedReason = String(reason || 'resume-health-check').slice(0, 100);
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        if (!ws || ws.readyState === WebSocket.CLOSED) {
            connect();
            return true;
        }
        if (ws.readyState === WebSocket.CLOSING) {
            resumeReconnectSocket = ws;
            resumeReconnectReason = normalizedReason;
            scheduleResumeCloseFallback(ws);
            return true;
        }

        var staleSocket = ws;
        resumeReconnectSocket = staleSocket;
        resumeReconnectReason = normalizedReason;
        stopHeartbeat();
        queueProductionTimelineEvent('client:websocket:resume-stale', {
            reason: normalizedReason,
            connectionId: currentServerConnectionId,
            pendingRequests: pendingRequests.size
        });
        try {
            staleSocket.close(4001, 'resume health check');
        } catch (_) {
            if (ws === staleSocket) {
                ws = null;
                resumeReconnectSocket = null;
                resumeReconnectReason = '';
                subscribed = false;
                serverConfirmed = false;
                currentServerConnectionId = '';
                clearTrackedWebSocket('resume-close-error');
                connect();
            }
            return true;
        }

        // A broken browser network stack can leave a WebSocket in CLOSING.
        // Replace only after the old socket has had a chance to close normally.
        scheduleResumeCloseFallback(staleSocket);
        return true;
    }

    function resumeAfterSuspension(details) {
        if (resumeRecoveryPromise) return resumeRecoveryPromise;
        var startedAt = Date.now();
        var reasons = details && Array.isArray(details.reasons)
            ? details.reasons.join(', ')
            : String(details && details.reason || 'resume');

        if (!resumeReconnectOwned()) {
            return Promise.resolve({
                status: 'skipped',
                message: 'Another VellumOS surface owns reconnect.',
                details: getConnectionStatus()
            });
        }
        if (!resumeConnectionExpected()) {
            lastResumeRecoveryAt = startedAt;
            lastResumeRecoveryStatus = 'offline';
            lastResumeRecoveryError = '';
            return Promise.resolve({
                status: 'offline',
                message: 'Connection recovery waits until online.',
                details: getConnectionStatus()
            });
        }

        queueProductionTimelineEvent('client:websocket:resume-check', {
            reason: reasons,
            connectionId: currentServerConnectionId,
            connected: !!(ws && ws.readyState === WebSocket.OPEN),
            fullySubscribed: isFullySubscribed()
        });

        resumeRecoveryPromise = Promise.resolve().then(function () {
            if (ws && ws.readyState === WebSocket.OPEN) {
                return diagnosticPing(2500).catch(function (error) {
                    lastResumeRecoveryError = String(error && error.message || error || 'Resume ping failed');
                    requestResumeReconnect('resume-ping-failed');
                    return waitForFullySubscribed(15000);
                });
            }
            if (ws && ws.readyState === WebSocket.CLOSING) {
                requestResumeReconnect('resume-socket-closing');
            } else {
                connect();
            }
            return waitForFullySubscribed(15000);
        }).then(function () {
            if (!isFullySubscribed()) return waitForFullySubscribed(15000);
            resubscribe();
            return Promise.resolve(recoverRememberedRolls()).catch(function () { return []; });
        }).then(function () {
            lastResumeRecoveryAt = Date.now();
            lastResumeRecoveryStatus = 'ready';
            lastResumeRecoveryError = '';
            queueProductionTimelineEvent('client:websocket:resume-ready', {
                reason: reasons,
                connectionId: currentServerConnectionId,
                connected: true,
                fullySubscribed: true,
                durationMs: Math.max(0, lastResumeRecoveryAt - startedAt)
            });
            dispatchConnectionStatus('resume-ready');
            return {
                status: 'ok',
                message: 'WebSocket is connected and fully subscribed.',
                details: getConnectionStatus()
            };
        }).catch(function (error) {
            lastResumeRecoveryAt = Date.now();
            lastResumeRecoveryStatus = 'degraded';
            lastResumeRecoveryError = String(error && error.message || error || 'Resume recovery failed');
            queueProductionTimelineEvent('client:websocket:resume-failed', {
                reason: reasons,
                connectionId: currentServerConnectionId,
                error: lastResumeRecoveryError,
                durationMs: Math.max(0, lastResumeRecoveryAt - startedAt)
            });
            dispatchConnectionStatus('resume-failed');
            return {
                status: 'degraded',
                message: lastResumeRecoveryError,
                details: getConnectionStatus()
            };
        }).finally(function () {
            resumeRecoveryPromise = null;
        });
        return resumeRecoveryPromise;
    }

    function getDiagnosticStatus(timeoutMs) {
        return sendRequest('DIAGNOSTIC_STATUS', {}, timeoutMs || 7000);
    }

    function getDiagnosticClientMatrix(timeoutMs) {
        return sendRequest('DIAGNOSTIC_CLIENT_MATRIX', {}, timeoutMs || 7000);
    }

    function submitDiagnosticReport(report, timeoutMs) {
        return sendRequest('DIAGNOSTIC_REPORT', {
            report: report && typeof report === 'object' ? report : {}
        }, timeoutMs || 10000);
    }

    function listDiagnosticReports(timeoutMs) {
        return sendRequest('DIAGNOSTIC_REPORT_LIST', {}, timeoutMs || 10000);
    }

    function getDiagnosticReport(reportId, timeoutMs) {
        return sendRequest('DIAGNOSTIC_REPORT_GET', {
            reportId: String(reportId || '').trim()
        }, timeoutMs || 10000);
    }

    function shakeRegisterDevice(options, timeoutMs) {
        var input = options && typeof options === 'object' ? options : {};
        return sendRequest('SHAKE_DEVICE_REGISTER', {
            deviceId: String(input.deviceId || '').substring(0, 120),
            label: String(input.label || '').substring(0, 100),
            ready: input.ready === true,
            sensorAvailable: input.sensorAvailable !== false
        }, timeoutMs || 10000);
    }

    function shakeUpdateDevice(options, timeoutMs) {
        var input = options && typeof options === 'object' ? options : {};
        return sendRequest('SHAKE_DEVICE_UPDATE', {
            ready: input.ready === true,
            sensorAvailable: input.sensorAvailable !== false
        }, timeoutMs || 10000);
    }

    function shakeSetPreference(enabled, timeoutMs) {
        return sendRequest('SHAKE_PREFERENCE_SET', {
            enabled: enabled === true
        }, timeoutMs || 10000);
    }

    function shakeGetStatus(timeoutMs) {
        return sendRequest('SHAKE_STATUS_GET', {}, timeoutMs || 10000);
    }

    function shakeSubmitCommit(input, timeoutMs) {
        var value = input && typeof input === 'object' ? input : {};
        return sendRequest('SHAKE_ENTROPY_COMMIT', {
            challengeId: String(value.challengeId || '').substring(0, 160),
            commitment: String(value.commitment || '').substring(0, 64),
            motionDigest: String(value.motionDigest || '').substring(0, 64),
            sampleCount: Math.max(0, Math.floor(Number(value.sampleCount) || 0)),
            durationMs: Math.max(0, Math.floor(Number(value.durationMs) || 0)),
            peak: Math.max(0, Number(value.peak) || 0),
            energy: Math.max(0, Number(value.energy) || 0)
        }, timeoutMs || 10000);
    }

    function shakeSubmitReveal(input, timeoutMs) {
        var value = input && typeof input === 'object' ? input : {};
        return sendRequest('SHAKE_ENTROPY_REVEAL', {
            challengeId: String(value.challengeId || '').substring(0, 160),
            seedBase64: String(value.seedBase64 || '').substring(0, 256),
            nonceBase64: String(value.nonceBase64 || '').substring(0, 256),
            motionDigest: String(value.motionDigest || '').substring(0, 64)
        }, timeoutMs || 10000);
    }

    /**
     * Register handler for message type
     */
    function on(messageType, handler) {
        if (messageHandlers.hasOwnProperty(messageType)) {
            messageHandlers[messageType] = handler;
        }
    }

    // ===== COMMAND API: Replace HTTP kom= requests =====

    /**
     * Send a dice roll via WebSocket (replaces HTTP kom=RND)
     * Fire-and-forget: result comes back as QUEUE_MESSAGE broadcast.
     * @param {string} expression - Dice expression (e.g. '"STR"15-1D20', '3D6', '"ONLINE"0')
     * @param {object} [options] - { navn, passord, pid, statestik }
     * @returns {boolean} true if message was sent to server
     */
    function buildRollMessage(expression, options) {
        var params = getCommonParams();
        return {
            expression: expression,
            system: (options && options.system !== undefined) ? options.system : params.system,
            navn: (options && options.navn) || params.navn,
            browsertag: params.browsertag,
            targetdefault: 6,
            pid: (options && options.pid) || undefined,
            statestik: (options && options.statestik) || undefined,
            passord: (options && options.passord) || undefined
        };
    }

    function roll(expression, options) {
        return sendMessage('ROLL', buildRollMessage(expression, options));
    }

    function createRollRecoveryToken() {
        rollRecoveryCounter = (rollRecoveryCounter + 1) % 0x7fffffff;
        var randomPart = '';
        try {
            if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
                var randomValues = new Uint32Array(2);
                window.crypto.getRandomValues(randomValues);
                randomPart = randomValues[0].toString(36) + randomValues[1].toString(36);
            }
        } catch (_error) {}
        if (!randomPart) randomPart = Math.random().toString(36).slice(2, 14);
        return ['roll', Date.now().toString(36), rollRecoveryCounter.toString(36), randomPart].join('-');
    }

    /**
     * Send a roll and wait for the result correlated to this exact request.
     * The ordinary QUEUE_MESSAGE is still delivered for shared roll history.
     */
    function rollForResult(expression, options, timeoutMs) {
        var recoveryToken = createRollRecoveryToken();
        var message = buildRollMessage(expression, options);
        message.rollId = recoveryToken;
        message.recoveryToken = recoveryToken;
        rememberPendingRoll(recoveryToken, expression, message);
        var maxAttempts = supportsCapability('roll-result-journal-v2') ? 2 : 1;
        var sendCorrelatedRoll = function (attempt) {
            return sendRequest('ROLL', message, timeoutMs || 85000).catch(function (error) {
                var canRetry = !!(
                    attempt < maxAttempts &&
                    error &&
                    error.requestSent !== false &&
                    !error.accepted &&
                    !error.serverMessage &&
                    isFullySubscribed()
                );
                if (!canRetry) throw error;
                recordRollTransportDebug('correlated-roll-retry', {
                    rollId: recoveryToken,
                    expression: expression,
                    attempt: attempt + 1
                });
                return new Promise(function (resolve) { setTimeout(resolve, 250); }).then(function () {
                    return sendCorrelatedRoll(attempt + 1);
                });
            });
        };
        return sendCorrelatedRoll(1).then(function (response) {
            if (response && response.payload) {
                forgetPendingRoll(recoveryToken);
                ackRollResult(recoveryToken).catch(function () { return false; });
            }
            return response;
        }).catch(function (error) {
            var deferredForRestart = !!(
                error
                && (
                    String(error.code || '') === 'SERVER_DRAINING'
                    || String(error.message || '') === 'SERVER_DRAINING'
                )
            );
            if (deferredForRestart) {
                markPendingRollForRestart(recoveryToken);
            }
            if (
                !deferredForRestart
                && (
                    (error && error.requestSent === false)
                    || (error && error.serverMessage && error.serverMessage.error)
                )
            ) {
                forgetPendingRoll(recoveryToken);
            }
            if (error && typeof error === 'object') {
                error.recoveryToken = recoveryToken;
                error.rollId = recoveryToken;
                error.rollExpression = expression;
                error.recoverySupported = true;
            }
            throw error;
        });
    }

    function recoverRollResult(recoveryToken, expression, timeoutMs) {
        var token = String(recoveryToken || '').trim();
        if (!token) return Promise.reject(new Error('ROLL_RESULT_RECOVERY_TOKEN_MISSING'));
        return sendRequest('ROLL_RESULT_RECOVER', {
            recoveryToken: token,
            expression: String(expression || '')
        }, timeoutMs || 5000).then(function (response) {
            if (response && response.payload) {
                forgetPendingRoll(token);
                ackRollResult(token).catch(function () { return false; });
            }
            return response;
        });
    }

    function getRollResultStatus(recoveryToken, expression, timeoutMs) {
        var token = String(recoveryToken || '').trim();
        if (!token) return Promise.reject(new Error('ROLL_RESULT_RECOVERY_TOKEN_MISSING'));
        if (!supportsCapability('roll-result-journal-v2')) {
            return recoverRollResult(token, expression, timeoutMs);
        }
        return sendRequest('ROLL_RESULT_STATUS', {
            rollId: token,
            recoveryToken: token,
            expression: String(expression || '')
        }, timeoutMs || 5000).then(function (response) {
            if (response && response.payload) {
                forgetPendingRoll(token);
                ackRollResult(token).catch(function () { return false; });
            }
            return response;
        });
    }

    function ackRollResult(recoveryToken) {
        var token = String(recoveryToken || '').trim();
        if (!token || !supportsCapability('roll-result-ack-v1')) return Promise.resolve(false);
        return sendRequest('ROLL_RESULT_ACK', {
            rollId: token,
            recoveryToken: token
        }, 5000).then(function (response) {
            return !!(response && response.acknowledged);
        });
    }

    async function waitForRollResult(recoveryToken, expression, timeoutMs) {
        var token = String(recoveryToken || '').trim();
        if (!token) throw new Error('ROLL_RESULT_RECOVERY_TOKEN_MISSING');
        var startedAt = Date.now();
        var deadline = startedAt + Math.max(1000, Number(timeoutMs) || 120000);
        var attempt = 0;
        var lastError = null;
        while (Date.now() < deadline) {
            attempt += 1;
            try {
                if (!isFullySubscribed()) {
                    await waitForFullySubscribed(Math.min(5000, Math.max(500, deadline - Date.now())));
                }
                var remaining = Math.max(500, deadline - Date.now());
                var response = await getRollResultStatus(token, expression, Math.min(5000, remaining));
                if (response && response.payload) return response;
                if (response && response.status === 'completed' && !response.payload) {
                    lastError = new Error('ROLL_RESULT_MISSING_PAYLOAD');
                }
            } catch (error) {
                lastError = error;
            }
            if (Date.now() >= deadline) break;
            await new Promise(function (resolve) {
                setTimeout(resolve, Math.min(2000, 250 + attempt * 150, Math.max(0, deadline - Date.now())));
            });
        }
        var timeoutError = lastError instanceof Error
            ? lastError
            : new Error(lastError ? String(lastError) : 'ROLL_RESULT_STILL_PENDING');
        timeoutError.recoveryToken = token;
        timeoutError.rollId = token;
        timeoutError.rollExpression = expression;
        timeoutError.recoverySupported = true;
        throw timeoutError;
    }

    function recoverRememberedRolls() {
        if (pendingRollRecoveryPromise) return pendingRollRecoveryPromise;
        var entries = readPendingRollJournal();
        if (!entries.length || !isFullySubscribed()) return Promise.resolve([]);
        pendingRollRecoveryPromise = entries.reduce(function (chain, entry) {
            return chain.then(function (recovered) {
                return getRollResultStatus(entry.rollId, entry.expression, 4000).then(function (response) {
                    if (
                        (!response || response.status === 'not-found')
                        && entry.retryAfterRestart
                        && entry.message
                    ) {
                        var retryMessage = Object.assign({}, entry.message, {
                            expression: entry.expression,
                            rollId: entry.rollId,
                            recoveryToken: entry.rollId,
                            browsertag: getReliableBrowserTag()
                        });
                        entry.retryAfterRestart = false;
                        writePendingRollJournal(readPendingRollJournal().map(function (stored) {
                            return stored.rollId === entry.rollId ? entry : stored;
                        }));
                        return sendRequest('ROLL', retryMessage, 85000).catch(function (error) {
                            entry.retryAfterRestart = true;
                            writePendingRollJournal(readPendingRollJournal().map(function (stored) {
                                return stored.rollId === entry.rollId ? entry : stored;
                            }));
                            throw error;
                        });
                    }
                    return response;
                }).then(function (response) {
                    if (!response || !response.payload) return recovered;
                    var history = window.diceRollHistory || [];
                    var alreadyPresent = history.some(function (item) {
                        return String(item && item.raw || '') === String(response.payload || '');
                    });
                    if (!alreadyPresent) {
                        handleQueueMessage({ type: 'QUEUE_MESSAGE', payload: response.payload, userId: response.userId || '',
                            sourceLogin: window.loginManager && window.loginManager.getUsername ? window.loginManager.getUsername() : '' });
                    }
                    try {
                        window.dispatchEvent(new CustomEvent('tsimRollResultRecovered', { detail: response }));
                    } catch (_error) {}
                    recovered.push(response);
                    return recovered;
                }).catch(function () { return recovered; });
            });
        }, Promise.resolve([])).finally(function () {
            pendingRollRecoveryPromise = null;
        });
        return pendingRollRecoveryPromise;
    }

    /**
     * Send a chat message via WebSocket (replaces HTTP kom=W)
     * Fire-and-forget: message delivered to recipient(s) via QUEUE_MESSAGE.
     * @param {string} recipient - Target user ('ALL' or specific session name)
     * @param {string} message - Message text
     * @param {object} [options] - { navn } to override sender name
     * @returns {boolean} true if message was sent
     */
    function chat(recipient, message, options) {
        var params = getCommonParams();
        return sendMessage('CHAT', {
            to: recipient,
            msg: message,
            system: params.system,
            navn: (options && options.navn) || params.navn,
            browsertag: params.browsertag,
            skipPersist: !!(options && options.skipPersist)
        });
    }

    /**
     * Get online user list via WebSocket (replaces HTTP kom=U)
     * Request-response: returns Promise with server data.
     * @param {boolean} [detailed=false] - Include detailed info (usernames, IPs, etc.)
     * @param {object} [options] - { navn } to override requester name
     * @returns {Promise<{data: string}>} Server response (data in <BR><BR> column format)
     */
    function userList(detailed, options) {
        var params = getCommonParams();
        return sendRequest('USER_LIST', {
            system: params.system,
            navn: (options && options.navn) || params.navn,
            browsertag: params.browsertag,
            detailed: detailed ? 1 : 0
        });
    }

    /**
     * Verify connection status via WebSocket (replaces HTTP kom=V)
     * Request-response: returns Promise with status data.
     * @param {string} [playerName] - Player name to check (defaults to current)
     * @returns {Promise<{data: string}>} Server response (data = "status#seconds")
     */
    function verify(playerName) {
        var params = getCommonParams();
        return sendRequest('VERIFY', {
            navn: playerName || params.navn
        }).then(function (msg) {
            // Server may return parsed fields OR text "status#seconds" — handle both
            if (typeof msg.status !== 'undefined') {
                return { status: parseInt(msg.status) || 0, lastSeenSeconds: parseInt(msg.lastSeenSeconds) || 0 };
            }
            var text = msg.text || msg.data || '';
            var parts = text.toString().split('#');
            return { status: parseInt(parts[0]) || 0, lastSeenSeconds: parseInt(parts[1]) || 0 };
        });
    }

    /**
     * Set broadcast target via WebSocket (replaces HTTP kom=B)
     * Fire-and-forget.
     * @param {string} from - Source filter ('off', 'sl', 'all', 'user1+user2')
     * @param {string} to - Target filter ('all', 'user1+user2')
     * @returns {boolean} true if message was sent
     */
    function broadcast(from, to) {
        var params = getCommonParams();
        return sendMessage('BROADCAST', {
            from: from,
            to: to,
            browsertag: params.browsertag
        });
    }

    /**
     * Set game-level broadcast via WebSocket (kom=FP&fpCommand=GAMEBROADCAST).
     * Only works for game GMs. Scoped to the GM's active game set.
     * @param {string} from - Source filter ('on', 'off', 'all', 'gm', username)
     * @param {string} to - Target filter ('all', 'gm', username)
     * @param {boolean} [on=true] - Enable or disable the route
     * @returns {boolean} true if message was sent
     */
    function gameBroadcast(from, to, on, gameName) {
        return sendMessage('GAME_BROADCAST', {
            from: from,
            to: to || '',
            on: on !== false,
            name: gameName || ''
        });
    }

    /**
     * Declare which game this client is currently playing in.
     * Updates activeGames on the server so GAMEBROADCAST targets the right game.
     * @param {string} name - Game name (e.g. "xmas_cthulhu")
     * @returns {boolean} true if message was sent
     */
    function gameEnter(name) {
        setLastGameSessionName(name || '');
        return sendMessage('GAME_ENTER', { name: name || '' });
    }

    /**
     * Reset roll counter for history re-fetch via WebSocket (replaces HTTP kom=R)
     * Fire-and-forget.
     * @returns {boolean} true if message was sent
     */
    function reset() {
        var params = getCommonParams();
        return sendMessage('RESET', {
            system: params.system,
            navn: params.navn,
            browsertag: params.browsertag,
            targetdefault: 6
        });
    }

    /**
     * Clear server dice log via WebSocket (replaces HTTP kom=RND with 'log clear')
     * Fire-and-forget.
     * @returns {boolean} true if message was sent
     */
    function logClear() {
        var params = getCommonParams();
        return sendMessage('LOG_CLEAR', {
            system: params.system,
            navn: params.navn,
            browsertag: params.browsertag
        });
    }

    /**
     * Fetch roll history via WebSocket (replaces HTTP kom=T).
     * Request-response: returns Promise with history text.
     * @param {Object} [options] - Optional overrides (pid, navn)
     * @returns {Promise<string>} Raw history text (newline-separated roll lines)
     */
    function history(options) {
        var params = getCommonParams();
        var opts = options || {};
        return sendRequest('HISTORY', {
            system: params.system,
            navn: opts.navn || params.navn,
            browsertag: params.browsertag,
            targetdefault: 6,
            pid: opts.pid
        }, 30000).then(function (msg) {
            return msg.text || '';
        });
    }

    // ===== SESSION COMMANDS =====

    /**
     * Logout via WebSocket (replaces HTTP kom=LOGOUT).
     * Fire-and-forget. Server will invalidate the session.
     * @param {Object} [options] - Optional { keeperPort: true } to also logout keeper port
     * @returns {boolean} true if message was sent
     */
    function logout(options) {
        var opts = options || {};
        return sendMessage('LOGOUT', {
            alsoKeeper: opts.keeperPort || false
        });
    }

    /**
     * Check session via WebSocket (replaces HTTP kom=CHECKSESSION).
     * Request-response: returns session state.
     * @returns {Promise<{valid: boolean, isGM: boolean, username: string|null, role: string, accountGM: string}>}
     */
    function checkSession() {
        return sendRequest('CHECK_SESSION', {}, 10000).then(function (msg) {
            // Server may return parsed fields or text — handle both
            if (typeof msg.valid !== 'undefined') {
                return {
                    valid: !!msg.valid,
                    isGM: !!msg.isGM,
                    username: msg.username || null,
                    displayName: msg.displayName || '',
                    loginUsername: msg.loginUsername || '',
                    role: msg.role || '',
                    accountGM: msg.accountGM || ''
                };
            }
            // Fallback: parse HTTP-style text response (e.g., "OK", "SL", "OK|name|ROLE|gmFlag")
            var text = (msg.text || msg.data || '').toString().trim();
            if (!text || text === 'FAIL' || text === 'NO') {
                return { valid: false, isGM: false, username: null, role: '', accountGM: '' };
            }
            var parts = text.split('|');
            var isSL = text === 'SL' || (parts[2] && parts[2].toUpperCase() === 'SL');
            var isGM = isSL || (parts[2] && parts[2].toUpperCase() === 'GM');
            return {
                valid: true,
                isGM: isGM,
                username: parts[4] || parts[1] || null,
                displayName: parts[1] || '',
                loginUsername: parts[4] || '',
                role: parts[2] || '',
                accountGM: parts[3] || ''
            };
        });
    }

    // ===== FILE COMMANDS =====

    function getFileRequestHints(options, defaultPriority, defaultOrigin, defaultDeadlineMs) {
        var opts = options || {};
        var priority = String(opts.filePriority || defaultPriority || 'normal').toLowerCase();
        if (priority !== 'critical' && priority !== 'background') priority = 'normal';
        var origin = String(opts.fileOrigin || defaultOrigin || 'websocket:file')
            .replace(/[^a-zA-Z0-9:._/-]/g, '-')
            .slice(0, 80) || 'websocket:file';
        var requestedDeadline = Number(opts.fileDeadlineMs || defaultDeadlineMs || 60000);
        return {
            filePriority: priority,
            fileOrigin: origin,
            fileDeadlineMs: Math.max(5000, Math.min(120000, isFinite(requestedDeadline) ? requestedDeadline : 60000))
        };
    }

    /**
     * List directory via WebSocket (replaces HTTP kom=FLS).
     * @param {string} dirPath - Directory path
     * @param {boolean} showAll - Show hidden files
     * @returns {Promise<Array>} Directory entries
     */
    function fileList(dirPath, showAll, options) {
        return sendRequest('FILE_LIST', Object.assign({
            path: dirPath || '',
            showall: showAll ? 1 : 0,
            navn: getFileCommandNavn()
        }, getFileRequestHints(options, 'normal', 'websocket:file-list', 60000)), 15000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return msg.entries || [];
        });
    }

    /**
     * Create directory via WebSocket (replaces HTTP kom=FMKDIR).
     * @param {string} dirPath - Directory path to create
     * @returns {Promise<string>} Confirmation text
     */
    function fileMkdir(dirPath, options) {
        return sendRequest('FILE_MKDIR', Object.assign({
            path: dirPath,
            navn: getFileCommandNavn()
        }, getFileRequestHints(options, 'critical', 'websocket:file-mkdir', 30000)), 10000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return msg.text || 'OK';
        });
    }

    /**
     * Delete file via WebSocket (replaces HTTP kom=FRM).
     * @param {string} filePath - File path to delete
     * @returns {Promise<string>} Confirmation text
     */
    function fileDelete(filePath, options) {
        return sendRequest('FILE_DELETE', Object.assign({
            path: filePath,
            navn: getFileCommandNavn()
        }, getFileRequestHints(options, 'critical', 'websocket:file-delete', 30000)), 10000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return msg.text || 'OK';
        });
    }

    /**
     * Download file via WebSocket (replaces HTTP kom=FDOWNLOAD).
     * @param {string} filePath - File path to download
     * @returns {Promise<{filename: string, content: string, size: number}>} File data with base64 content
     */
    function fileDownload(filePath, options) {
        return fileDownloadRaw(filePath, Object.assign({}, options || {}, {
            responseType: 'arrayBuffer'
        })).then(function (result) {
            var data = result && result.data instanceof ArrayBuffer ? result.data : new ArrayBuffer(0);
            return {
                filename: result && result.filename || '',
                content: arrayBufferToBase64(data),
                size: Number(result && result.size || data.byteLength || 0) || 0
            };
        });
    }

    /**
     * Download file via WebSocket using chunked binary transfer.
     * @param {string} filePath - File path to download
     * @param {Object} [options] - { responseType: 'blob'|'arrayBuffer', chunkSize: number, onProgress: function }
     * @returns {Promise<{filename: string, blob?: Blob, data?: ArrayBuffer, size: number}>}
     */
    async function fileDownloadRaw(filePath, options) {
        var storageNavn = getFileCommandNavn();
        var opts = options || {};
        if (opts.decompress) {
            throw new Error('DOWNLOAD_DECOMPRESS_UNSUPPORTED');
        }
        var downloadId = String(opts.downloadId || createDownloadId());
        var chunkSize = computeTransferChunkSize(Number(opts.chunkSize) || FILE_DOWNLOAD_CHUNK_SIZE, transferLimitState.effectiveBytesPerSecond);
        var nextOffset = 0;
        var totalSize = 0;
        var filename = String(filePath || '').split(/[\\/]/).pop() || '';
        var reconnectAttempts = 0;
        var parts = [];
        var onProgress = (typeof opts.onProgress === 'function') ? opts.onProgress : null;

        function reportProgress(loaded, total, state) {
            if (!onProgress) return;
            try {
                onProgress({
                    loaded: Math.max(0, Number(loaded) || 0),
                    total: Math.max(0, Number(total) || 0),
                    filename: filename,
                    downloadId: downloadId,
                    state: state || 'downloading'
                });
            } catch (e) {
                // Ignore progress callback errors.
            }
        }

        while (true) {
            try {
                await waitForFullySubscribed(opts.reconnectTimeout || FILE_DOWNLOAD_RECONNECT_TIMEOUT);
                await ensureTransferLimitsReady();

                var startMsg = await sendRequest('FILE_DOWNLOAD_START', {
                    downloadId: downloadId,
                    path: filePath,
                    navn: storageNavn,
                    chunkSize: chunkSize,
                    ...getFileRequestHints(opts, 'normal', 'websocket:file-download', 120000)
                }, Math.max(20000, opts.startTimeout || 20000));

                totalSize = Math.max(0, parseInt(startMsg.totalSize, 10) || 0);
                filename = startMsg.filename || filename;
                chunkSize = computeTransferChunkSize(startMsg.recommendedChunkSize || chunkSize, transferLimitState.effectiveBytesPerSecond);
                reportProgress(nextOffset, totalSize, nextOffset > 0 ? 'resumed' : 'starting');

                while (nextOffset < totalSize) {
                    var requestedSize = Math.min(chunkSize, totalSize - nextOffset);
                    await waitForTransferBudget(requestedSize, 'download');
                    var response = await sendRequestExpectBinary('FILE_DOWNLOAD_CHUNK', {
                        downloadId: downloadId,
                        path: filePath,
                        navn: storageNavn,
                        offset: nextOffset,
                        chunkSize: requestedSize,
                        ...getFileRequestHints(opts, 'normal', 'websocket:file-download', 120000)
                    }, Math.max(30000, opts.chunkTimeout || 30000), Math.max(30000, opts.binaryTimeout || 30000));

                    var ack = response && response.message ? response.message : {};
                    var payload = response ? response.data : null;
                    if (!(payload instanceof ArrayBuffer)) {
                        throw new Error('Missing binary download chunk');
                    }
                    var payloadSize = payload.byteLength || 0;
                    var ackOffset = Math.max(0, parseInt(ack.nextOffset, 10) || (nextOffset + payloadSize));
                    if (ackOffset <= nextOffset && payloadSize > 0) {
                        throw new Error('Download stalled while waiting for chunk acknowledgement');
                    }
                    parts.push(payload);
                    nextOffset = ackOffset;
                    recordTransferBytes('download', payloadSize);
                    reportProgress(nextOffset, totalSize, 'downloading');
                }

                var blob = new Blob(parts, { type: opts.mimeType || 'application/octet-stream' });
                reportProgress(totalSize, totalSize, 'done');
                if (opts.responseType === 'arrayBuffer' || opts.responseType === 'bytes') {
                    var data = await blob.arrayBuffer();
                    return {
                        filename: filename,
                        data: data,
                        size: data.byteLength
                    };
                }
                return {
                    filename: filename,
                    blob: blob,
                    size: blob.size
                };
            } catch (error) {
                if (!isReconnectableDownloadError(error)) {
                    throw error;
                }
                reconnectAttempts += 1;
                if (reconnectAttempts > 20) {
                    throw new Error('WebSocket download failed after repeated reconnect attempts');
                }
                reportProgress(nextOffset, totalSize, 'reconnecting');
            }
        }
    }

    /**
     * Move/rename file via WebSocket (replaces HTTP kom=FMV).
     * @param {string} srcPath - Source path
     * @param {string} dstPath - Destination path
     * @returns {Promise<string>} Confirmation text
     */
    function fileMove(srcPath, dstPath, options) {
        return sendRequest('FILE_MOVE', Object.assign({
            src: srcPath,
            dst: dstPath,
            navn: getFileCommandNavn()
        }, getFileRequestHints(options, 'critical', 'websocket:file-move', 30000)), 10000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return msg.text || 'OK';
        });
    }

    function fileChmod(filePath, mode, options) {
        return sendRequest('FILE_CHMOD', Object.assign({
            path: filePath,
            mode: mode,
            navn: getFileCommandNavn()
        }, getFileRequestHints(options, 'critical', 'websocket:file-chmod', 30000)), 10000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return msg.text || 'OK';
        });
    }

    function fileChown(filePath, ownerSpec, options) {
        return sendRequest('FILE_CHOWN', Object.assign({
            path: filePath,
            owner: ownerSpec,
            navn: getFileCommandNavn()
        }, getFileRequestHints(options, 'critical', 'websocket:file-chown', 30000)), 10000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return msg.text || 'OK';
        });
    }

    function fileChgrp(filePath, group, options) {
        return sendRequest('FILE_CHGRP', Object.assign({
            path: filePath,
            group: group,
            navn: getFileCommandNavn()
        }, getFileRequestHints(options, 'critical', 'websocket:file-chgrp', 30000)), 10000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return msg.text || 'OK';
        });
    }

    /**
     * Remove directory via WebSocket (replaces HTTP kom=FRMDIR).
     * @param {string} dirPath - Directory path to remove
     * @returns {Promise<string>} Confirmation text
     */
    function fileDirDelete(dirPath, options) {
        return sendRequest('FILE_RMDIR', Object.assign({
            path: dirPath,
            navn: getFileCommandNavn()
        }, getFileRequestHints(options, 'critical', 'websocket:file-rmdir', 30000)), 10000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return msg.text || 'OK';
        });
    }

    /**
     * Upload file via WebSocket using resumable chunked transfer.
     * Large files stay on the WebSocket path, but are split into chunks
     * with server-tracked offsets so reconnects can resume safely.
     * @param {string} filename - Filename
     * @param {ArrayBuffer|Uint8Array|Blob} binaryData - Raw file content
     * @param {string} dirPath - Target directory
     * @param {Object} [options] - { compressed: boolean, chunkSize: number, uploadId: string, onProgress: function }
     * @returns {Promise<string>} Confirmation text
     */
    async function fileUpload(filename, binaryData, dirPath, options) {
        var storageNavn = getFileCommandNavn();
        var opts = options || {};
        var uploadId = String(opts.uploadId || createUploadId());
        var totalSize = getBinarySize(binaryData);
        var chunkSize = computeTransferChunkSize(Number(opts.chunkSize) || FILE_UPLOAD_CHUNK_SIZE, transferLimitState.effectiveBytesPerSecond);
        var nextOffset = 0;
        var reconnectAttempts = 0;
        var onProgress = (typeof opts.onProgress === 'function') ? opts.onProgress : null;
        var requestHints = getFileRequestHints(opts, 'normal', 'websocket:file-upload', 120000);
        var uploadDeadlineAt = Date.now() + requestHints.fileDeadlineMs;

        function createUploadDeadlineError(stage) {
            var error = new Error('FILE_UPLOAD_DEADLINE_EXCEEDED:' + String(stage || 'upload'));
            error.code = 'FILE_UPLOAD_DEADLINE_EXCEEDED';
            error.stage = String(stage || 'upload');
            return error;
        }

        function runUploadStepWithinDeadline(stage, operation) {
            var remainingMs = Math.max(0, uploadDeadlineAt - Date.now());
            if (!remainingMs) return Promise.reject(createUploadDeadlineError(stage));
            return new Promise(function (resolve, reject) {
                var settled = false;
                var timer = setTimeout(function () {
                    if (settled) return;
                    settled = true;
                    reject(createUploadDeadlineError(stage));
                }, remainingMs);
                Promise.resolve().then(function () {
                    return operation(remainingMs);
                }).then(function (result) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    resolve(result);
                }, function (error) {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    reject(error);
                });
            });
        }

        function reportProgress(loaded, total, state) {
            if (!onProgress) return;
            try {
                onProgress({
                    loaded: Math.max(0, Number(loaded) || 0),
                    total: Math.max(0, Number(total) || 0),
                    filename: filename,
                    uploadId: uploadId,
                    state: state || 'uploading'
                });
            } catch (e) {
                // Ignore progress callback errors.
            }
        }

        while (true) {
            try {
                await runUploadStepWithinDeadline('subscribe', function (remainingMs) {
                    return waitForFullySubscribed(Math.min(opts.reconnectTimeout || FILE_UPLOAD_RECONNECT_TIMEOUT, remainingMs));
                });
                await runUploadStepWithinDeadline('transfer-limits', function () {
                    return ensureTransferLimitsReady();
                });

                var startMsg = await runUploadStepWithinDeadline('start', function (remainingMs) {
                    return sendRequest('FILE_UPLOAD_START', {
                        uploadId: uploadId,
                        filename: filename,
                        path: dirPath || '',
                        compressed: opts.compressed ? 1 : 0,
                        navn: storageNavn,
                        totalSize: totalSize,
                        chunkSize: chunkSize,
                        ...requestHints
                    }, Math.min(Math.max(20000, opts.startTimeout || 20000), remainingMs));
                });

                nextOffset = Math.max(0, parseInt(startMsg.nextOffset, 10) || 0);
                chunkSize = computeTransferChunkSize(startMsg.recommendedChunkSize || chunkSize, transferLimitState.effectiveBytesPerSecond);
                if (nextOffset > totalSize) {
                    throw new Error('Invalid upload resume offset');
                }
                reportProgress(nextOffset, totalSize, nextOffset > 0 ? 'resumed' : 'starting');

                while (nextOffset < totalSize) {
                    var chunkEnd = Math.min(nextOffset + chunkSize, totalSize);
                    var sentBytes = chunkEnd - nextOffset;
                    var chunk = sliceBinaryData(binaryData, nextOffset, chunkEnd);
                    await runUploadStepWithinDeadline('transfer-budget', function () {
                        return waitForTransferBudget(chunkEnd - nextOffset, 'upload');
                    });
                    var ack = await runUploadStepWithinDeadline('chunk', function (remainingMs) {
                        return sendBinaryRequest('FILE_UPLOAD_CHUNK', {
                            uploadId: uploadId,
                            offset: nextOffset,
                            chunkSize: chunkEnd - nextOffset
                        }, chunk, Math.min(Math.max(30000, opts.chunkTimeout || 30000), remainingMs));
                    });

                    var ackOffset = Math.max(0, parseInt(ack.nextOffset, 10) || 0);
                    if (ackOffset <= nextOffset && chunkEnd > nextOffset) {
                        throw new Error('Upload stalled while waiting for chunk acknowledgement');
                    }
                    nextOffset = ackOffset;
                    recordTransferBytes('upload', sentBytes);
                    reportProgress(nextOffset, totalSize, 'uploading');
                }

                var finishMsg = await runUploadStepWithinDeadline('finish', function (remainingMs) {
                    return sendRequest('FILE_UPLOAD_FINISH', {
                        uploadId: uploadId
                    }, Math.min(Math.max(60000, opts.finishTimeout || 60000), remainingMs));
                });

                reportProgress(totalSize, totalSize, 'done');
                return finishMsg.text || 'OK';
            } catch (error) {
                var serverMessage = error && error.serverMessage ? error.serverMessage : null;
                if (serverMessage && ['STORAGE_LOW_SPACE', 'QUOTA_EXCEEDED', 'UPLOAD_STORAGE_UNAVAILABLE'].includes(serverMessage.error)) {
                    void sendRequest('FILE_UPLOAD_CANCEL', { uploadId: uploadId }, 2000).catch(function () {});
                    throw error;
                }
                var hasResumeOffset = !!(serverMessage && typeof serverMessage.nextOffset !== 'undefined');
                if (serverMessage && typeof serverMessage.nextOffset !== 'undefined') {
                    nextOffset = Math.max(0, parseInt(serverMessage.nextOffset, 10) || 0);
                }
                if (hasResumeOffset && nextOffset < totalSize) {
                    reportProgress(nextOffset, totalSize, 'resync');
                    continue;
                }
                if (!isReconnectableUploadError(error)) {
                    throw error;
                }
                reconnectAttempts += 1;
                if (reconnectAttempts > 20) {
                    throw new Error('WebSocket upload failed after repeated reconnect attempts');
                }
                reportProgress(nextOffset, totalSize, 'reconnecting');
            }
        }
    }

    /**
     * Check disk quota via WebSocket (replaces HTTP kom=QUOTA).
     * @returns {Promise<{usage: number, quota: number, available: number}>}
     */
    function checkQuota(options) {
        var storageNavn = getFileCommandNavn();
        return sendRequest('QUOTA', Object.assign({
            target: storageNavn,
            navn: storageNavn
        }, getFileRequestHints(options, 'critical', 'websocket:quota', 30000)), 10000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            // Server may return parsed fields OR CSV text — handle both
            if (typeof msg.usage !== 'undefined') {
                return {
                    usage: parseInt(msg.usage) || 0,
                    quota: parseInt(msg.quota) || 0,
                    available: parseInt(msg.available) || 0
                };
            }
            // Fallback: parse CSV text (e.g., "1024,5242880,5241856")
            var text = msg.text || msg.data || '';
            var parts = text.toString().split(',');
            return {
                usage: parseInt(parts[0]) || 0,
                quota: parseInt(parts[1]) || 0,
                available: parseInt(parts[2]) || 0
            };
        });
    }

    function mirrorManifestGet(rootPath) {
        return sendRequest('MIRROR_MANIFEST_GET', {
            rootPath: rootPath || ''
        }, 30000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return {
                rootPath: msg.rootPath || rootPath || '',
                revision: msg.revision || 0,
                entries: Array.isArray(msg.entries) ? msg.entries : [],
                rootStatus: msg.rootStatus || null
            };
        });
    }

    function mirrorFileGet(rootPath, relPath) {
        return mirrorFileGetRaw(rootPath, relPath, {
            responseType: 'arrayBuffer'
        }).then(function (result) {
            if (result && result.isDir) {
                return {
                    rootPath: result.rootPath || rootPath || '',
                    relPath: result.relPath || relPath || '',
                    isDir: true,
                    mimeType: '',
                    modified: result.modified || 0,
                    size: 0,
                    contentBase64: ''
                };
            }
            var data = result && result.data instanceof ArrayBuffer ? result.data : new ArrayBuffer(0);
            return {
                rootPath: result && result.rootPath || rootPath || '',
                relPath: result && result.relPath || relPath || '',
                isDir: false,
                mimeType: result && result.mimeType || '',
                modified: result && result.modified || 0,
                size: Number(result && result.size || data.byteLength || 0) || 0,
                contentBase64: arrayBufferToBase64(data)
            };
        });
    }

    async function mirrorFileGetRaw(rootPath, relPath, options) {
        var opts = options || {};
        var downloadId = String(opts.downloadId || createDownloadId());
        var chunkSize = computeTransferChunkSize(Number(opts.chunkSize) || FILE_DOWNLOAD_CHUNK_SIZE, transferLimitState.effectiveBytesPerSecond);
        var normalizedRoot = rootPath || '';
        var normalizedRel = relPath || '';
        var nextOffset = 0;
        var totalSize = 0;
        var reconnectAttempts = 0;
        var mimeType = '';
        var modified = 0;
        var parts = [];
        var onProgress = (typeof opts.onProgress === 'function') ? opts.onProgress : null;

        function reportProgress(loaded, total, state) {
            if (!onProgress) return;
            try {
                onProgress({
                    loaded: Math.max(0, Number(loaded) || 0),
                    total: Math.max(0, Number(total) || 0),
                    rootPath: normalizedRoot,
                    relPath: normalizedRel,
                    downloadId: downloadId,
                    state: state || 'downloading'
                });
            } catch (e) {
                // Ignore progress callback errors.
            }
        }

        while (true) {
            try {
                await waitForFullySubscribed(opts.reconnectTimeout || FILE_DOWNLOAD_RECONNECT_TIMEOUT);
                await ensureTransferLimitsReady();

                var startMsg = await sendRequest('MIRROR_FILE_GET_START', {
                    downloadId: downloadId,
                    rootPath: normalizedRoot,
                    relPath: normalizedRel,
                    chunkSize: chunkSize
                }, Math.max(20000, opts.startTimeout || 20000));

                if (startMsg.error) throw new Error(startMsg.error);
                if (startMsg.isDir) {
                    return {
                        rootPath: normalizedRoot,
                        relPath: normalizedRel,
                        isDir: true,
                        mimeType: '',
                        modified: Number(startMsg.modified || Date.now()) || Date.now(),
                        size: 0,
                        data: null
                    };
                }

                totalSize = Math.max(0, parseInt(startMsg.totalSize, 10) || 0);
                mimeType = startMsg.mimeType || opts.mimeType || 'application/octet-stream';
                modified = Number(startMsg.modified || 0) || 0;
                chunkSize = computeTransferChunkSize(startMsg.recommendedChunkSize || chunkSize, transferLimitState.effectiveBytesPerSecond);
                reportProgress(nextOffset, totalSize, nextOffset > 0 ? 'resumed' : 'starting');

                while (nextOffset < totalSize) {
                    var requestedSize = Math.min(chunkSize, totalSize - nextOffset);
                    await waitForTransferBudget(requestedSize, 'download');
                    var response = await sendRequestExpectBinary('MIRROR_FILE_GET_CHUNK', {
                        downloadId: downloadId,
                        rootPath: normalizedRoot,
                        relPath: normalizedRel,
                        offset: nextOffset,
                        chunkSize: requestedSize
                    }, Math.max(30000, opts.chunkTimeout || 30000), Math.max(30000, opts.binaryTimeout || 30000));

                    var ack = response && response.message ? response.message : {};
                    var payload = response ? response.data : null;
                    if (!(payload instanceof ArrayBuffer)) {
                        throw new Error('Missing binary mirror download chunk');
                    }
                    var payloadSize = payload.byteLength || 0;
                    var ackOffset = Math.max(0, parseInt(ack.nextOffset, 10) || (nextOffset + payloadSize));
                    if (ackOffset <= nextOffset && payloadSize > 0) {
                        throw new Error('Mirror download stalled while waiting for chunk acknowledgement');
                    }
                    parts.push(payload);
                    nextOffset = ackOffset;
                    recordTransferBytes('download', payloadSize);
                    reportProgress(nextOffset, totalSize, 'downloading');
                }

                var blob = new Blob(parts, { type: mimeType || 'application/octet-stream' });
                reportProgress(totalSize, totalSize, 'done');
                var data = await blob.arrayBuffer();
                return {
                    rootPath: normalizedRoot,
                    relPath: normalizedRel,
                    isDir: false,
                    mimeType: mimeType,
                    modified: modified,
                    size: data.byteLength,
                    data: data
                };
            } catch (error) {
                if (!isReconnectableDownloadError(error)) {
                    throw error;
                }
                reconnectAttempts += 1;
                if (reconnectAttempts > 20) {
                    throw new Error('WebSocket mirror download failed after repeated reconnect attempts');
                }
                reportProgress(nextOffset, totalSize, 'reconnecting');
            }
        }
    }

    function mirrorFilePut(rootPath, relPath, payload) {
        var body = payload && typeof payload === 'object' ? payload : {};
        if (body.isDir) {
            return sendRequest('MIRROR_FILE_PUT', {
                rootPath: rootPath || '',
                relPath: relPath || '',
                isDir: 1,
                mimeType: body.mimeType || '',
                modified: body.modified || 0,
                contentBase64: ''
            }, 60000).then(function (msg) {
                if (msg.error) throw new Error(msg.error);
                return {
                    rootPath: msg.rootPath || rootPath || '',
                    relPath: msg.relPath || relPath || '',
                    revision: msg.revision || 0,
                    ok: true
                };
            });
        }
        return mirrorFilePutRaw(rootPath, relPath, base64ToArrayBuffer(body.contentBase64 || ''), {
            mimeType: body.mimeType || '',
            modified: body.modified || 0
        });
    }

    async function mirrorFilePutRaw(rootPath, relPath, binaryData, payload, options) {
        var body = payload && typeof payload === 'object' ? payload : {};
        var opts = options || {};
        var uploadId = String(opts.uploadId || createUploadId());
        var totalSize = getBinarySize(binaryData);
        var chunkSize = computeTransferChunkSize(Number(opts.chunkSize) || FILE_UPLOAD_CHUNK_SIZE, transferLimitState.effectiveBytesPerSecond);
        var nextOffset = 0;
        var reconnectAttempts = 0;
        var normalizedRoot = rootPath || '';
        var normalizedRel = relPath || '';
        var onProgress = (typeof opts.onProgress === 'function') ? opts.onProgress : null;

        function reportProgress(loaded, total, state) {
            if (!onProgress) return;
            try {
                onProgress({
                    loaded: Math.max(0, Number(loaded) || 0),
                    total: Math.max(0, Number(total) || 0),
                    rootPath: normalizedRoot,
                    relPath: normalizedRel,
                    uploadId: uploadId,
                    state: state || 'uploading'
                });
            } catch (e) {
                // Ignore progress callback errors.
            }
        }

        while (true) {
            try {
                await waitForFullySubscribed(opts.reconnectTimeout || FILE_UPLOAD_RECONNECT_TIMEOUT);
                await ensureTransferLimitsReady();

                var startMsg = await sendRequest('MIRROR_FILE_PUT_START', {
                    uploadId: uploadId,
                    rootPath: normalizedRoot,
                    relPath: normalizedRel,
                    mimeType: body.mimeType || '',
                    modified: body.modified || 0,
                    totalSize: totalSize,
                    chunkSize: chunkSize
                }, Math.max(20000, opts.startTimeout || 20000));

                nextOffset = Math.max(0, parseInt(startMsg.nextOffset, 10) || 0);
                chunkSize = computeTransferChunkSize(startMsg.recommendedChunkSize || chunkSize, transferLimitState.effectiveBytesPerSecond);
                if (nextOffset > totalSize) {
                    throw new Error('Invalid mirror upload resume offset');
                }
                reportProgress(nextOffset, totalSize, nextOffset > 0 ? 'resumed' : 'starting');

                while (nextOffset < totalSize) {
                    var chunkEnd = Math.min(nextOffset + chunkSize, totalSize);
                    var sentBytes = chunkEnd - nextOffset;
                    var chunk = sliceBinaryData(binaryData, nextOffset, chunkEnd);
                    await waitForTransferBudget(chunkEnd - nextOffset, 'upload');
                    var ack = await sendBinaryRequest('MIRROR_FILE_PUT_CHUNK', {
                        uploadId: uploadId,
                        offset: nextOffset,
                        chunkSize: chunkEnd - nextOffset
                    }, chunk, Math.max(30000, opts.chunkTimeout || 30000));

                    var ackOffset = Math.max(0, parseInt(ack.nextOffset, 10) || 0);
                    if (ackOffset <= nextOffset && chunkEnd > nextOffset) {
                        throw new Error('Mirror upload stalled while waiting for chunk acknowledgement');
                    }
                    nextOffset = ackOffset;
                    recordTransferBytes('upload', sentBytes);
                    reportProgress(nextOffset, totalSize, 'uploading');
                }

                var finishMsg = await sendRequest('MIRROR_FILE_PUT_FINISH', {
                    uploadId: uploadId
                }, Math.max(60000, opts.finishTimeout || 60000));

                reportProgress(totalSize, totalSize, 'done');
                return {
                    rootPath: finishMsg.rootPath || normalizedRoot,
                    relPath: finishMsg.relPath || normalizedRel,
                    absolutePath: finishMsg.absolutePath || '',
                    revision: finishMsg.revision || 0,
                    ok: true
                };
            } catch (error) {
                var serverMessage = error && error.serverMessage ? error.serverMessage : null;
                if (serverMessage && ['STORAGE_LOW_SPACE', 'QUOTA_EXCEEDED', 'UPLOAD_STORAGE_UNAVAILABLE'].includes(serverMessage.error)) {
                    void sendRequest('FILE_UPLOAD_CANCEL', { uploadId: uploadId }, 2000).catch(function () {});
                    throw error;
                }
                var hasResumeOffset = !!(serverMessage && typeof serverMessage.nextOffset !== 'undefined');
                if (serverMessage && typeof serverMessage.nextOffset !== 'undefined') {
                    nextOffset = Math.max(0, parseInt(serverMessage.nextOffset, 10) || 0);
                }
                if (hasResumeOffset && nextOffset < totalSize) {
                    reportProgress(nextOffset, totalSize, 'resync');
                    continue;
                }
                if (!isReconnectableUploadError(error)) {
                    throw error;
                }
                reconnectAttempts += 1;
                if (reconnectAttempts > 20) {
                    throw new Error('WebSocket mirror upload failed after repeated reconnect attempts');
                }
                reportProgress(nextOffset, totalSize, 'reconnecting');
            }
        }
    }

    function mirrorFileDelete(rootPath, relPath, payload) {
        var body = payload && typeof payload === 'object' ? payload : {};
        return sendRequest('MIRROR_FILE_DELETE', {
            rootPath: rootPath || '',
            relPath: relPath || '',
            recursive: body.recursive ? 1 : 0
        }, 30000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return {
                rootPath: msg.rootPath || rootPath || '',
                relPath: msg.relPath || relPath || '',
                revision: msg.revision || 0,
                ok: true
            };
        });
    }

    function mirrorFlush(rootPath) {
        return sendRequest('MIRROR_FLUSH', {
            rootPath: rootPath || ''
        }, 30000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return msg.rootStatus || { rootPath: rootPath || '', ok: true };
        });
    }

    function mirrorSubscribe(rootPath) {
        return sendRequest('MIRROR_SUBSCRIBE', {
            rootPath: rootPath || ''
        }, 15000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return true;
        });
    }

    function mirrorExcludeSet(rootPath, excludes) {
        return sendRequest('MIRROR_EXCLUDE_SET', {
            rootPath: rootPath || '',
            excludes: Array.isArray(excludes) ? excludes : []
        }, 15000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return true;
        });
    }

    function mirrorRootStatus(rootPath) {
        return sendRequest('MIRROR_ROOT_STATUS', {
            rootPath: rootPath || ''
        }, 15000).then(function (msg) {
            if (msg.error) throw new Error(msg.error);
            return msg.rootStatus || null;
        });
    }

    // ===== DISCONNECT =====

    /**
     * Disconnect WebSocket (intentional - no auto-reconnect)
     */
    function disconnect() {
        intentionalDisconnect = true;
        queueProductionTimelineEvent('client:websocket:intentional-disconnect', {
            connectionId: currentServerConnectionId,
            reason: 'client-disconnect',
            intentional: true,
            pendingRequests: pendingRequests.size
        });

        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }

        stopHeartbeat();

        // End any active stream
        if (currentStreamId) {
            endStream();
        }

        // Reject pending requests
        for (const [id, pending] of pendingRequests) {
            clearTimeout(pending.timer);
            pending.reject(new Error('Disconnected'));
        }
        pendingRequests.clear();

        if (ws) {
            clearTrackedWebSocket('intentional-disconnect');
            ws.close();
            ws = null;
        }

        subscribed = false;
        serverConfirmed = false;
        resetCompatibilityState();
        currentServerConnectionId = '';
        dispatchConnectionStatus('disconnect');
    }

    // ===== STATUS =====

    /**
     * Check if connected and subscribed
     */
    function isConnected() {
        return !!(ws && ws.readyState === WebSocket.OPEN && subscribed);
    }

    /**
     * Check if fully connected (server has confirmed subscription)
     */
    function isFullySubscribed() {
        return !!(ws && ws.readyState === WebSocket.OPEN && subscribed && serverConfirmed && !serverDraining);
    }

    // ===== RE-SUBSCRIBE =====

    /**
     * Re-subscribe with a new player name if it has changed.
     * Called when the character sheet loads and the real name becomes known
     * (replacing the 'Investigator' default that was used at initial connect time).
     *
     * In the old HTTP system every request carried 'navn' fresh, so stale names
     * were never a problem.  With WebSocket, SUBSCRIBE sets the identity once —
     * so we must update it when the name changes.
     */
    function resubscribe() {
        if (!ws || ws.readyState !== WebSocket.OPEN || !serverConfirmed) return;

        var onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';
        var loginUsername = getLoginUsername();
        var newName;
        if (onKeeperPort) {
            newName = loginUsername || 'SL';
        } else if (loginUsername) {
            newName = loginUsername;
        } else {
            // Legacy/unauthenticated fallback.
            newName = window.getPlayerName ? window.getPlayerName() : '';
        }

        // Keep the WS identity aligned with the current session name, even if the
        // host still uses a default-style label such as "Investigator".
        if (!newName) return;
        if (newName === subscribedNavn) return;

        var browserTag = getReliableBrowserTag();
        subscribedNavn = newName;

        sendMessage('SUBSCRIBE', Object.assign({
            browsertag: browserTag,
            navn: newName
        }, getClientCompatibilityHello()));
    }

    // Periodic name-change detector (regular players only).
    // Programmatic .value assignments don't fire DOM events (blur/change/input),
    // so we poll getPlayerName() every 2 seconds to catch any name change.
    // GM identity is tied to login username, not sheet name — no polling needed.
    var identityPoll = function() {
        if (!ws || ws.readyState !== WebSocket.OPEN || !serverConfirmed) return;
        var onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';
        if (onKeeperPort) return; // SL identity never changes
        // Authenticated identity is login username and does not change with sheet.
        if (getLoginUsername()) return;
        var currentName = window.getPlayerName ? window.getPlayerName() : '';
        if (currentName && currentName !== subscribedNavn) {
            resubscribe();
        }
    };
    if (networkLifecycleScope) {
        networkLifecycleScope.interval(identityPoll, 2000, { label: 'WebSocket identity poll', policy: 'keep' });
    } else {
        setInterval(identityPoll, 2000);
    }

    // ===== DISPLAY =====

    /**
     * Display video frame on canvas (used by receiver/keeper)
     */
    function displayVideoFrame(blob) {
        const canvas = document.getElementById('remoteViewerCanvas');
        if (!canvas) {
            return;
        }

        const url = URL.createObjectURL(blob);
        const img = new Image();

        img.onload = () => {
            canvas.width = img.width;
            canvas.height = img.height;

            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);

            URL.revokeObjectURL(url);
        };

        img.onerror = () => {
            URL.revokeObjectURL(url);
        };

        img.src = url;
    }

    // ===== EXPORT API =====

    window.TSimWebSocket = {
        // Core connection
        connect: connect,
        disconnect: disconnect,
        isConnected: isConnected,
        isFullySubscribed: isFullySubscribed,
        supportsCapability: supportsCapability,
        getConnectionStatus: getConnectionStatus,
        getCompatibilitySnapshot: getCompatibilitySnapshot,
        updateClientCompatibility: updateClientCompatibility,
        waitForFullySubscribed: waitForFullySubscribed,
        resumeAfterSuspension: resumeAfterSuspension,
        on: on,
        ping: ping,
        diagnosticPing: diagnosticPing,
        getDiagnosticStatus: getDiagnosticStatus,
        getDiagnosticClientMatrix: getDiagnosticClientMatrix,
        submitDiagnosticReport: submitDiagnosticReport,
        listDiagnosticReports: listDiagnosticReports,
        getDiagnosticReport: getDiagnosticReport,
        shakeRegisterDevice: shakeRegisterDevice,
        shakeUpdateDevice: shakeUpdateDevice,
        shakeSetPreference: shakeSetPreference,
        shakeGetStatus: shakeGetStatus,
        shakeSubmitCommit: shakeSubmitCommit,
        shakeSubmitReveal: shakeSubmitReveal,
        getRollTransportDebugLog: getRollTransportDebugLog,
        getPendingProductionTimeline: readProductionTimelineQueue,

        // Streaming (remote desktop)
        startStream: startStream,
        sendFrame: sendFrame,
        endStream: endStream,

        // Signaling (low-latency client-to-client messaging)
        relay: relay,
        relayAsync: relayAsync,
        relayReliableAsync: relayReliableAsync,
        reportStateHash: reportStateHash,
        sendMessageWhenReady: sendMessageWhenReady,

        // Commands (replace HTTP kom= requests)
        roll: roll,           // replaces kom=RND
        rollForResult: rollForResult,
        recoverRollResult: recoverRollResult,
        getRollResultStatus: getRollResultStatus,
        waitForRollResult: waitForRollResult,
        recoverPendingRollResults: recoverRememberedRolls,
        getPendingRollJournal: readPendingRollJournal,
        chat: chat,           // replaces kom=W
        acknowledgeChatRow,
        supportsChatReceipts: () => supportsChatReceipts && serverConfirmed,
        sendPrivateChat: (to, msg, game, chatId) => sendRequest('CHAT_DIRECT', {to, msg, game, chatId}, 11000),
        chatDeviceKeys: async function (logins, chatId) {
            if (!supportsChatDeviceKeys) return [];
            let reply = await sendRequest('CHAT_DEVICE_KEYS', {logins, chatId}, 5000);
            // Never silently use a stale or partial key set for a direct message.
            if (chatId && supportsChatReceipts) {
                for (let attempt = 0; reply.pending?.length && attempt < 5; attempt++) {
                    await new Promise(resolve => setTimeout(resolve, 300));
                    reply = await sendRequest('CHAT_DEVICE_KEYS', {logins, chatId}, 5000);
                }
                if (reply.pending?.length) throw Error('Recipient chat keys are not ready. Please retry.');
            }
            return reply.devices;
        },
        sheetRoster: game => sendRequest('SHEET_ROSTER', { game }, 4000),
        userList: userList,   // replaces kom=U (returns Promise)
        verify: verify,       // replaces kom=V (returns Promise)
        broadcast: broadcast, // replaces kom=B
        gameBroadcast: gameBroadcast, // replaces kom=FP GAMEBROADCAST
        gameEnter: gameEnter,         // declares active game context for broadcast routing
        reset: reset,         // replaces kom=R
        logClear: logClear,   // replaces kom=RND 'log clear'
        history: history,     // replaces kom=T (returns Promise)

        // Identity
        resubscribe: resubscribe,   // re-subscribe when player name changes

        // Session commands
        logout: logout,             // replaces kom=LOGOUT
        checkSession: checkSession, // replaces kom=CHECKSESSION (returns Promise)

        // File commands (replace kom=F* and /api/fupload)
        fileList: fileList,         // replaces kom=FLS (returns Promise)
        fileMkdir: fileMkdir,       // replaces kom=FMKDIR (returns Promise)
        fileDelete: fileDelete,     // replaces kom=FRM (returns Promise)
        fileDownload: fileDownload, // replaces kom=FDOWNLOAD (returns Promise)
        fileDownloadRaw: fileDownloadRaw, // chunked WS binary download
        fileMove: fileMove,         // replaces kom=FMV (returns Promise)
        fileDirDelete: fileDirDelete, // replaces kom=FRMDIR (returns Promise)
        fileChmod: fileChmod,       // replaces kom=FCHMOD (returns Promise)
        fileChown: fileChown,       // replaces kom=FCHOWN (returns Promise)
        fileChgrp: fileChgrp,       // replaces kom=FCHGRP (returns Promise)
        fileUpload: fileUpload,     // replaces /api/fupload (returns Promise)
        checkQuota: checkQuota,     // replaces kom=QUOTA (returns Promise)

        // Mirror mounts
        mirrorManifestGet: mirrorManifestGet,
        mirrorFileGet: mirrorFileGet,
        mirrorFileGetRaw: mirrorFileGetRaw,
        mirrorFilePut: mirrorFilePut,
        mirrorFilePutRaw: mirrorFilePutRaw,
        mirrorFileDelete: mirrorFileDelete,
        mirrorFlush: mirrorFlush,
        mirrorSubscribe: mirrorSubscribe,
        mirrorExcludeSet: mirrorExcludeSet,
        mirrorRootStatus: mirrorRootStatus,

        // Transfer limits
        getTransferLimitStatus: getTransferLimitStatus,
        refreshTransferLimits: refreshTransferLimits,
        setLocalTransferLimit: setLocalTransferBytesPerSecond,
        setServerTransferLimit: setServerTransferBytesPerSecond,

        // Display helper
        displayFrame: displayVideoFrame,

        // Focused test helpers
        __test: {
            computeEffectiveBytesPerSecond: computeEffectiveBytesPerSecond,
            computeTransferLimitSource: computeTransferLimitSource,
            computeTransferChunkSize: computeTransferChunkSize,
            applyTransferLimitSnapshot: applyTransferLimitSnapshot,
            waitForTransferBudget: waitForTransferBudget,
            getTransferLimitStatus: getTransferLimitStatus,
            setLocalTransferLimit: setLocalTransferBytesPerSecond,
            reliableRelayMessageIdFromPayload: reliableRelayMessageIdFromPayload,
            readReliableRelayCursor: readReliableRelayCursor
        }
    };

    // Auto-connect on load
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', connect);
    } else {
        connect();
    }

    // After login, reconnect WS so the server gets the updated session cookie
    // (which now has GM status). The WS was initially opened before login, so
    // the server's handshake had the old session without GM privileges.
    window.addEventListener('loginStateChanged', function(event) {
        var detail = event.detail || {};
        if (!detail.loggedIn) return; // Don't reconnect on logout

        if (ws && ws.readyState === WebSocket.OPEN) {
            // Already connected — reconnect to pick up the new session cookie.
            // Keep intentionalDisconnect true until we start the new connection
            // so handleClose doesn't trigger a competing scheduleReconnect.
            intentionalDisconnect = true;
            queueProductionTimelineEvent('client:websocket:login-reconnect', {
                connectionId: currentServerConnectionId,
                reason: 'login-state-changed',
                intentional: true
            });
            clearProductionTimelineInFlight();
            subscribed = false;
            serverConfirmed = false;
            resetCompatibilityState();
            // Clear reconnect timer in case one is pending
            if (reconnectTimer) {
                clearTimeout(reconnectTimer);
                reconnectTimer = null;
            }
            clearTrackedWebSocket('login-reconnect');
            ws.close();
            ws = null;
            currentServerConnectionId = '';
            setTimeout(function() {
                intentionalDisconnect = false;
                connect();
            }, 300);
        } else {
            // Not connected — connect now (with post-login session)
            connect();
        }
    });

    // Re-subscribe when the player display name changes.
    // The name field ('name') is set by loadCharacter/setAllFields, and can also
    // be edited by the user.  On blur (user finishes editing) or on programmatic
    // change (character switch), re-subscribe so the server routes QUEUE_MESSAGE
    // to the correct identity.
    function setupNameChangeListener() {
        var nameField = document.getElementById('name');
        if (!nameField) return;

        // When user finishes editing the name field.
        // Delay slightly: at blur time the committed-name cache and even the
        // field's own .value may still reflect the OLD name in some browsers.
        nameField.addEventListener('blur', function() {
            setTimeout(resubscribe, 200);
        });

        // When name changes programmatically (loadCharacter → setAllFields)
        nameField.addEventListener('change', function() {
            setTimeout(resubscribe, 200);
        });

        // 'input' fires on every keystroke — use it with a longer delay
        // to catch programmatic .value assignments that don't fire 'change'.
        var _resubTimer = null;
        nameField.addEventListener('input', function() {
            clearTimeout(_resubTimer);
            _resubTimer = setTimeout(resubscribe, 1000);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', setupNameChangeListener);
    } else {
        setupNameChangeListener();
    }

    window.addEventListener('pagehide', persistReliableRelayCursor);

})();
