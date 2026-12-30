(function (global) {
    'use strict';

    var VERSION = '5';
    var MAX_QUEUE = 2000;
    var MAX_RECIPIENTS = 128;
    var MAX_CONCURRENT_SENDS = 8;
    var MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
    var RETRY_DELAY_MS = 1500;
    var RELIABLE_TTL_MS = 15 * 60 * 1000;
    var TRANSIENT_TTL_MS = 30 * 1000;
    var RELIABLE_MAX_ATTEMPTS = 20;
    var TRANSIENT_MAX_ATTEMPTS = 3;
    var SEEN_TTL_MS = 20 * 60 * 1000;
    var MAX_SEEN = 5000;
    var PERMANENT_ERRORS = Object.freeze({
        APP_MESSAGE_UNKNOWN: true,
        APP_MESSAGE_ROUTE_INVALID: true,
        APP_MESSAGE_VERSION_UNSUPPORTED: true,
        APP_MESSAGE_SCHEMA_INVALID: true,
        APP_MESSAGE_TOO_LARGE: true,
        APP_MESSAGE_RECIPIENT_INVALID: true,
        APP_MESSAGE_TRANSPORT_INVALID: true,
        APP_PROTOCOL_INCOMPATIBLE: true,
        RELIABLE_RELAY_FEATURE_UNAVAILABLE: true,
        RELIABLE_RELAY_INVALID_ID: true,
        RELIABLE_RELAY_UNSUPPORTED: true,
        RELIABLE_RELAY_ID_CONFLICT: true,
        RELAY_TOO_LARGE: true,
        MESSAGE_TOO_LARGE: true,
        RELAY_FORBIDDEN: true,
        RELAY_INVALID_ENVELOPE: true,
        RELAY_LOCAL_ONLY: true,
        SYNC_PAYLOAD_NOT_SERIALIZABLE: true,
        SYNC_PAYLOAD_TOO_LARGE: true
    });

    var dependencies = {
        deliver: null,
        fallbackPublish: null,
        now: function () { return Date.now(); },
        setTimer: function (callback, delay) { return global.setTimeout(callback, delay); },
        clearTimer: function (timer) { global.clearTimeout(timer); },
        isReady: null,
        send: null,
        getRelayLimits: null
    };
    var subscriptions = new Map();
    var queue = [];
    var coalescedEntries = new Map();
    var seenInbound = new Map();
    var flushTimer = null;
    var flushTimerAt = 0;
    var flushInProgress = false;
    var activeSendCount = 0;
    var activeOrderingLanes = new Set();
    var orderingCounter = 0;
    var clientId = '';
    var messageCounter = 0;
    var counters = {
        published: 0,
        sent: 0,
        queued: 0,
        coalesced: 0,
        received: 0,
        duplicates: 0,
        retried: 0,
        superseded: 0,
        failed: 0,
        fallback: 0
    };
    var lastError = '';

    function now() {
        return Math.max(0, Number(dependencies.now()) || Date.now());
    }

    function cleanText(value, maxLength) {
        return String(value == null ? '' : value).trim().substring(0, maxLength || 160);
    }

    function utf8Length(value) {
        var text = String(value || '');
        try {
            if (typeof TextEncoder === 'function') return new TextEncoder().encode(text).length;
            return unescape(encodeURIComponent(text)).length;
        } catch (error) {
            return text.length * 2;
        }
    }

    function normalizeManifestUrl(value) {
        var text = cleanText(value, 1000);
        if (!text) return '';
        try {
            return new URL(text, global.location && global.location.href || 'http://localhost/').pathname
                .replace(/\/+$/, '')
                .toLowerCase();
        } catch (error) {
            return text.split(/[?#]/, 1)[0].replace(/\/+$/, '').toLowerCase();
        }
    }

    function subscriptionKey(appId, channel) {
        return cleanText(appId, 160).toLowerCase() + '::' + cleanText(channel || 'default', 120).toLowerCase();
    }

    function orderingLane(entry) {
        return [
            cleanText(entry && entry.instanceId, 160).toLowerCase(),
            cleanText(entry && entry.appId, 160).toLowerCase(),
            cleanText(entry && entry.channel || 'default', 120).toLowerCase(),
            cleanText(entry && entry.recipient, 160).toLowerCase()
        ].join('::');
    }

    function nextOrderingSequence() {
        orderingCounter += 1;
        return orderingCounter;
    }

    function queuedLaneHeads() {
        var heads = new Map();
        queue.forEach(function (entry) {
            var lane = orderingLane(entry);
            var current = heads.get(lane);
            if (!current || entry.orderingSequence < current.orderingSequence) heads.set(lane, entry);
        });
        return heads;
    }

    function nextQueueAttemptAt() {
        var nextAttemptAt = 0;
        queuedLaneHeads().forEach(function (entry, lane) {
            if (activeOrderingLanes.has(lane)) return;
            var candidate = Number(entry.notBefore || 0);
            if (!nextAttemptAt || candidate < nextAttemptAt) nextAttemptAt = candidate;
        });
        return nextAttemptAt;
    }

    function getClientId() {
        if (clientId) return clientId;
        var key = 'vellumos_sync_client_v1';
        try {
            clientId = cleanText(global.sessionStorage && global.sessionStorage.getItem(key), 48);
            if (!clientId) {
                clientId = 'vs-' + now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
                if (global.sessionStorage) global.sessionStorage.setItem(key, clientId);
            }
        } catch (error) {
            clientId = 'vs-' + now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
        }
        return clientId;
    }

    function createMessageId() {
        messageCounter += 1;
        return (
            getClientId()
            + '-' + now().toString(36)
            + '-' + messageCounter.toString(36)
            + '-' + Math.random().toString(36).slice(2, 8)
        ).substring(0, 150);
    }

    function normalizeMessageId(value) {
        var messageId = cleanText(value, 150);
        if (/^[A-Za-z0-9._:-]{8,150}$/.test(messageId)) return messageId;
        return createMessageId();
    }

    function getErrorCode(error) {
        return cleanText(error && (error.code || error.message) || error || 'SYNC_SEND_FAILED', 200).toUpperCase();
    }

    function isPermanentError(error) {
        return !!PERMANENT_ERRORS[getErrorCode(error)];
    }

    function isTransportReady() {
        if (typeof dependencies.isReady === 'function') {
            try { return dependencies.isReady() === true; } catch (error) { return false; }
        }
        try {
            return !!(
                global.TSimWebSocket
                && typeof global.TSimWebSocket.isFullySubscribed === 'function'
                && global.TSimWebSocket.isFullySubscribed()
            );
        } catch (error) {
            return false;
        }
    }

    function defaultSend(recipient, wirePayload, entry) {
        if (!global.TSimWebSocket) return Promise.reject(new Error('Relay not available'));
        if (entry.reliable && typeof global.TSimWebSocket.relayReliableAsync === 'function') {
            return global.TSimWebSocket.relayReliableAsync(recipient, wirePayload, {
                timeoutMs: 15000,
                messageId: entry.messageId,
                createdAt: entry.createdAt
            });
        }
        if (typeof global.TSimWebSocket.relayAsync === 'function') {
            return global.TSimWebSocket.relayAsync(recipient, wirePayload, { timeoutMs: 15000 })
                .then(function () { return { accepted: true, reliable: false }; });
        }
        return Promise.reject(new Error('Relay not available'));
    }

    function buildWirePayload(entry) {
        var envelope = JSON.stringify({
            messageVersion: entry.messageVersion,
            appId: entry.appId,
            manifestUrl: entry.manifestUrl,
            channel: entry.channel,
            payload: entry.payload,
            reliability: entry.reliable ? {
                version: 1,
                messageId: entry.messageId,
                createdAt: entry.createdAt
            } : null
        });
        var wirePayload = 'COC_APP_RELAY:' + envelope;
        return wirePayload;
    }

    function validateWirePayload(entry, wirePayload) {
        var limits = typeof dependencies.getRelayLimits === 'function' ? dependencies.getRelayLimits() : null;
        if (!limits && global.TSimWebSocket && typeof global.TSimWebSocket.getCompatibilitySnapshot === 'function') {
            limits = global.TSimWebSocket.getCompatibilitySnapshot().relayLimits;
        }
        limits = limits || {};
        var relayMax = Math.max(1, Number(limits.maxRelayPayloadBytes) || 128 * 1024);
        var controlMax = Math.max(1, Number(limits.maxControlJsonBytes) || 512 * 1024);
        var bytes = utf8Length(wirePayload);
        var code = bytes > relayMax ? 'RELAY_TOO_LARGE' : '';
        var maximum = relayMax;
        var controlBytes = utf8Length(JSON.stringify({ type: entry.reliable ? 'RELIABLE_RELAY' : 'RELAY',
            requestId: Number.MAX_SAFE_INTEGER, recipient: entry.recipient, payload: wirePayload,
            messageId: entry.messageId, createdAt: entry.createdAt }));
        if (!code && controlBytes > controlMax) { code = 'MESSAGE_TOO_LARGE'; bytes = controlBytes; maximum = controlMax; }
        if (code) {
            var error = new Error(code);
            error.code = code;
            error.bytes = bytes;
            error.maxBytes = maximum;
            throw error;
        }
    }

    function sendTransport(entry) {
        var wirePayload = buildWirePayload(entry);
        validateWirePayload(entry, wirePayload);
        var sender = typeof dependencies.send === 'function' ? dependencies.send : defaultSend;
        return Promise.resolve(sender(entry.recipient, wirePayload, entry));
    }

    function deliver(instanceId, message) {
        if (!instanceId || typeof dependencies.deliver !== 'function') return false;
        try { return dependencies.deliver(instanceId, message) !== false; } catch (error) { return false; }
    }

    function subscriptionHandlers(options) {
        var handlers = {
            message: typeof options.onMessage === 'function' ? options.onMessage : null,
            status: typeof options.onStatus === 'function' ? options.onStatus : null,
            gap: typeof options.onGap === 'function' ? options.onGap : null
        };
        return handlers.message || handlers.status || handlers.gap ? handlers : null;
    }

    function deliverToSubscription(subscription, instanceId, kind, message) {
        var handlers = subscription && subscription.handlers
            ? subscription.handlers.get(instanceId)
            : null;
        var handler = handlers && handlers[kind];
        if (typeof handler === 'function') {
            try { return handler(message) !== false; } catch (error) { return false; }
        }
        return deliver(instanceId, message);
    }

    function emitStatus(entry, state, details) {
        if (!entry || !entry.instanceId) return;
        var message = Object.assign({
            type: 'coc-host-sync-status',
            state: state,
            appId: entry.appId,
            channel: entry.channel,
            recipient: entry.recipient,
            payloadType: cleanText(entry.payload && entry.payload.type, 96),
            reliable: entry.reliable,
            messageId: entry.messageId,
            attempts: entry.attempts,
            queuedAt: entry.queuedAt || 0
        }, details || {});
        var subscription = subscriptions.get(subscriptionKey(entry.appId, entry.channel));
        if (subscription && subscription.subscribers.has(entry.instanceId)) {
            deliverToSubscription(subscription, entry.instanceId, 'status', message);
            return;
        }
        deliver(entry.instanceId, message);
    }

    function removeCoalesceEntry(entry) {
        if (entry && entry.coalesceKey && coalescedEntries.get(entry.coalesceKey) === entry) {
            coalescedEntries.delete(entry.coalesceKey);
        }
    }

    function failEntry(entry, error, details) {
        removeCoalesceEntry(entry);
        counters.failed += 1;
        lastError = cleanText(error && (error.message || error.code) || error || 'Sync send failed', 500);
        emitStatus(entry, 'failed', Object.assign({ error: lastError }, details || {}));
    }

    function updateDebugState() {
        try {
            var status = getStatus();
            global.__vellumSyncQueueLength = status.queueLength;
            global.__vellumReliableSyncQueueLength = status.reliableQueueLength;
            global.__appHostRelayQueueLength = status.queueLength;
            global.__appHostReliableRelayQueueLength = status.reliableQueueLength;
            global.__vellumSyncFlushInProgress = status.flushInProgress;
            global.__vellumSyncActiveSends = status.activeSends;
            global.__vellumSyncLastError = status.lastError;
        } catch (error) { /* diagnostics must not affect transport */ }
    }

    function trimQueue() {
        while (queue.length >= MAX_QUEUE) {
            var index = queue.findIndex(function (entry) { return !entry.reliable; });
            if (index < 0) index = 0;
            var dropped = queue.splice(index, 1)[0];
            failEntry(dropped, new Error('SYNC_QUEUE_FULL'), { dropped: true });
        }
    }

    function queueEntry(entry) {
        if (entry.coalesceKey) {
            var existing = coalescedEntries.get(entry.coalesceKey);
            if (existing && !existing.sending && existing.attempts === 0) {
                existing.payload = entry.payload;
                existing.messageVersion = entry.messageVersion;
                existing.manifestUrl = entry.manifestUrl;
                existing.notBefore = Math.min(
                    entry.notBefore,
                    existing.firstQueuedAt + Math.max(1500, entry.coalesceMs * 4)
                );
                existing.expiresAt = Math.max(existing.expiresAt, entry.expiresAt);
                counters.coalesced += 1;
                emitStatus(existing, 'queued', { coalesced: true, queueLength: queue.length });
                scheduleFlush(Math.max(0, existing.notBefore - now()));
                return { entry: existing, coalesced: true };
            }
        }
        trimQueue();
        entry.queuedAt = now();
        entry.firstQueuedAt = entry.queuedAt;
        queue.push(entry);
        if (entry.coalesceKey) coalescedEntries.set(entry.coalesceKey, entry);
        counters.queued += 1;
        emitStatus(entry, 'queued', { coalesced: false, queueLength: queue.length });
        scheduleFlush(Math.max(0, entry.notBefore - now()));
        updateDebugState();
        return { entry: entry, coalesced: false };
    }

    function scheduleFlush(delayMs) {
        if (!queue.length || flushInProgress || activeSendCount >= MAX_CONCURRENT_SENDS) return;
        var delay = Math.max(0, Number(delayMs) || 0);
        if (!isTransportReady()) delay = Math.max(delay, RETRY_DELAY_MS);
        var targetAt = now() + delay;
        if (flushTimer && flushTimerAt <= targetAt) return;
        if (flushTimer) dependencies.clearTimer(flushTimer);
        flushTimerAt = targetAt;
        flushTimer = dependencies.setTimer(function () {
            flushTimer = null;
            flushTimerAt = 0;
            flush().catch(function () { });
        }, delay);
    }

    function runFallback(entry, error) {
        if (/^(MESSAGE_TOO_LARGE|RELAY_TOO_LARGE|APP_MESSAGE_TOO_LARGE|SYNC_PAYLOAD_TOO_LARGE)$/.test(getErrorCode(error))) {
            return Promise.resolve(false);
        }
        if (entry.fallback !== 'room' || typeof dependencies.fallbackPublish !== 'function') {
            return Promise.resolve(false);
        }
        return Promise.resolve(dependencies.fallbackPublish({
            appId: entry.appId,
            instanceId: entry.instanceId,
            channel: entry.channel,
            payload: entry.payload,
            error: error
        })).then(function () {
            counters.fallback += 1;
            emitStatus(entry, 'fallback', { transport: 'room-sync' });
            return true;
        }).catch(function () { return false; });
    }

    function finishActiveSend(entry) {
        if (!entry.sending) return;
        entry.sending = false;
        if (entry.activeOrderingLane) {
            activeOrderingLanes.delete(entry.activeOrderingLane);
            entry.activeOrderingLane = '';
        }
        activeSendCount = Math.max(0, activeSendCount - 1);
        updateDebugState();
        if (queue.length) scheduleFlush(0);
    }

    function sendEntry(entry) {
        var lane = orderingLane(entry);
        if (activeOrderingLanes.has(lane)) {
            var busyError = new Error('SYNC_ORDERING_LANE_BUSY');
            busyError.code = 'SYNC_ORDERING_LANE_BUSY';
            return Promise.reject(busyError);
        }
        entry.sending = true;
        entry.activeOrderingLane = lane;
        entry.attempts += 1;
        activeOrderingLanes.add(lane);
        activeSendCount += 1;
        updateDebugState();
        var operation;
        try {
            operation = sendTransport(entry);
        } catch (error) {
            finishActiveSend(entry);
            return Promise.reject(error);
        }
        return Promise.resolve(operation).then(
            function (result) {
                removeCoalesceEntry(entry);
                counters.sent += 1;
                lastError = '';
                emitStatus(entry, 'sent', {
                    sequence: Math.max(0, Number(result && result.sequence) || 0),
                    duplicate: !!(result && result.duplicate),
                    reliable: result && result.reliable === false ? false : entry.reliable,
                    delivered: Math.max(0, Number(result && result.delivered) || 0),
                    downgraded: Math.max(0, Number(result && result.downgraded) || 0),
                    compatibilitySkipped: Math.max(0, Number(result && result.compatibilitySkipped) || 0),
                    reliableDeferred: Math.max(0, Number(result && result.reliableDeferred) || 0)
                });
                finishActiveSend(entry);
                return result || { accepted: true, reliable: entry.reliable };
            },
            function (error) {
                finishActiveSend(entry);
                throw error;
            }
        );
    }

    async function processQueuedEntry(entry, currentTime) {
        if (currentTime >= entry.expiresAt || entry.attempts >= entry.maxAttempts) {
            await runFallback(entry, new Error('SYNC_MESSAGE_EXPIRED'));
            failEntry(entry, new Error('SYNC_MESSAGE_EXPIRED'), { dropped: true });
            return;
        }
        try {
            await sendEntry(entry);
        } catch (error) {
            lastError = cleanText(error && (error.message || error.code) || error || 'Sync send failed', 500);
            if (isPermanentError(error)) {
                await runFallback(entry, error);
                failEntry(entry, error, { dropped: true, permanent: true });
                return;
            }
            var newerCoalescedEntry = entry.coalesceKey && coalescedEntries.get(entry.coalesceKey);
            if (newerCoalescedEntry && newerCoalescedEntry !== entry) {
                counters.superseded += 1;
                emitStatus(entry, 'superseded', { queueLength: queue.length });
                return;
            }
            counters.retried += 1;
            entry.notBefore = now() + Math.min(15000, RETRY_DELAY_MS * Math.max(1, entry.attempts));
            queue.push(entry);
        }
    }

    async function flush() {
        if (flushInProgress) return getStatus();
        if (!queue.length) return getStatus();
        if (!isTransportReady()) {
            scheduleFlush(RETRY_DELAY_MS);
            return getStatus();
        }
        flushInProgress = true;
        updateDebugState();
        try {
            while (queue.length && isTransportReady()) {
                var availableSlots = Math.max(0, MAX_CONCURRENT_SENDS - activeSendCount);
                if (!availableSlots) break;
                var currentTime = now();
                var batch = [];
                var selectedLanes = new Set();
                var laneHeads = queuedLaneHeads();
                while (batch.length < availableSlots) {
                    var readyIndex = queue.findIndex(function (queuedEntry) {
                        var lane = orderingLane(queuedEntry);
                        return (
                            queuedEntry.notBefore <= currentTime
                            && !activeOrderingLanes.has(lane)
                            && !selectedLanes.has(lane)
                            && laneHeads.get(lane) === queuedEntry
                        );
                    });
                    if (readyIndex < 0) break;
                    var selected = queue.splice(readyIndex, 1)[0];
                    selectedLanes.add(orderingLane(selected));
                    batch.push(selected);
                }
                if (!batch.length) break;
                await Promise.all(batch.map(function (entry) {
                    return processQueuedEntry(entry, currentTime);
                }));
            }
        } finally {
            flushInProgress = false;
            updateDebugState();
            if (queue.length) {
                var nextAttemptAt = nextQueueAttemptAt();
                if (nextAttemptAt) scheduleFlush(Math.max(0, nextAttemptAt - now()));
            }
        }
        return getStatus();
    }

    function normalizeRecipients(input) {
        var source = Array.isArray(input.recipients) ? input.recipients : [input.recipient];
        var seen = Object.create(null);
        var recipients = [];
        source.forEach(function (value) {
            var recipient = cleanText(value, 160);
            var key = recipient.toLowerCase();
            if (!recipient || seen[key] || recipients.length >= MAX_RECIPIENTS) return;
            seen[key] = true;
            recipients.push(recipient);
        });
        return recipients;
    }

    async function publish(input) {
        var options = input || {};
        var appId = cleanText(options.appId, 160).toLowerCase();
        var channel = cleanText(options.channel || 'default', 120);
        var recipients = normalizeRecipients(options);
        if (!appId) throw new Error('SYNC_APP_ID_REQUIRED');
        if (!channel) throw new Error('SYNC_CHANNEL_REQUIRED');
        if (!recipients.length) throw new Error('SYNC_RECIPIENT_REQUIRED');
        var reliable = options.reliable === true;
        var messageVersion = Math.max(1, Math.floor(Number(options.messageVersion) || 1));
        var coalesceMs = Math.max(0, Math.min(2000, Math.floor(Number(options.coalesceMs) || 0)));
        var baseMessageId = normalizeMessageId(options.messageId);
        var createdAt = now();
        var results = [];
        var normalizedPayload = typeof options.payload === 'undefined' ? null : options.payload;
        var serializedPayload = '';
        try {
            serializedPayload = JSON.stringify(normalizedPayload);
        } catch (error) {
            var serializationError = new Error('SYNC_PAYLOAD_NOT_SERIALIZABLE');
            serializationError.code = 'SYNC_PAYLOAD_NOT_SERIALIZABLE';
            throw serializationError;
        }
        if (utf8Length(serializedPayload) > MAX_PAYLOAD_BYTES) {
            var sizeError = new Error('SYNC_PAYLOAD_TOO_LARGE');
            sizeError.code = 'SYNC_PAYLOAD_TOO_LARGE';
            throw sizeError;
        }
        counters.published += recipients.length;

        for (var index = 0; index < recipients.length; index += 1) {
            var recipient = recipients[index];
            var messageId = recipients.length === 1
                ? baseMessageId
                : (baseMessageId.substring(0, 145) + '-' + (index + 1).toString(36));
            var coalesceKey = cleanText(options.coalesceKey, 160);
            var defaultTtlMs = reliable ? RELIABLE_TTL_MS : TRANSIENT_TTL_MS;
            var requestedTtlMs = Math.max(0, Number(options.ttlMs) || 0);
            var ttlMs = requestedTtlMs
                ? Math.min(reliable ? 30 * 60 * 1000 : 2 * 60 * 1000, requestedTtlMs)
                : defaultTtlMs;
            var entry = {
                instanceId: cleanText(options.instanceId, 160),
                appId: appId,
                manifestUrl: cleanText(options.manifestUrl, 1000),
                channel: channel,
                recipient: recipient,
                payload: normalizedPayload,
                messageVersion: messageVersion,
                reliable: reliable,
                messageId: messageId,
                createdAt: createdAt,
                attempts: 0,
                maxAttempts: reliable ? RELIABLE_MAX_ATTEMPTS : TRANSIENT_MAX_ATTEMPTS,
                expiresAt: createdAt + Math.max(1000, ttlMs),
                coalesceMs: coalesceMs,
                coalesceKey: coalesceKey
                    ? [cleanText(options.instanceId, 160), appId, channel.toLowerCase(), recipient.toLowerCase(), coalesceKey].join('::')
                    : '',
                notBefore: createdAt + coalesceMs,
                fallback: options.fallback === 'room' ? 'room' : ''
            };
            entry.orderingSequence = nextOrderingSequence();
            try {
                validateWirePayload(entry, buildWirePayload(entry));
            } catch (wireError) {
                failEntry(entry, wireError, { dropped: true, permanent: true, bytes: wireError.bytes, maxBytes: wireError.maxBytes });
                results.push({ success: false, queued: false, recipient: recipient, error: getErrorCode(wireError), messageId: messageId });
                continue;
            }

            if (
                coalesceMs > 0
                || queue.length
                || flushInProgress
                || activeOrderingLanes.has(orderingLane(entry))
                || !isTransportReady()
            ) {
                var queued = queueEntry(entry);
                results.push({
                    success: true,
                    queued: true,
                    coalesced: queued.coalesced,
                    recipient: recipient,
                    reliable: queued.entry.reliable,
                    messageId: queued.entry.messageId
                });
                continue;
            }
            try {
                var sent = await sendEntry(entry);
                results.push({
                    success: true,
                    queued: false,
                    recipient: recipient,
                    reliable: sent && sent.reliable === false ? false : reliable,
                    messageId: messageId,
                    sequence: Math.max(0, Number(sent && sent.sequence) || 0),
                    duplicate: !!(sent && sent.duplicate),
                    delivered: Math.max(0, Number(sent && sent.delivered) || 0),
                    downgraded: Math.max(0, Number(sent && sent.downgraded) || 0),
                    compatibilitySkipped: Math.max(0, Number(sent && sent.compatibilitySkipped) || 0),
                    reliableDeferred: Math.max(0, Number(sent && sent.reliableDeferred) || 0)
                });
            } catch (error) {
                if (isPermanentError(error)) {
                    failEntry(entry, error, { dropped: true, permanent: true });
                    results.push({ success: false, queued: false, recipient: recipient, error: getErrorCode(error), messageId: messageId });
                } else {
                    counters.retried += 1;
                    entry.notBefore = now() + RETRY_DELAY_MS;
                    var retry = queueEntry(entry);
                    results.push({
                        success: true,
                        queued: true,
                        coalesced: retry.coalesced,
                        recipient: recipient,
                        reliable: reliable,
                        messageId: retry.entry.messageId
                    });
                }
            }
        }

        var success = results.every(function (result) { return result.success; });
        return {
            success: success,
            accepted: success,
            queued: results.some(function (result) { return result.queued; }),
            coalesced: results.some(function (result) { return result.coalesced; }),
            reliable: reliable,
            messageId: results.length === 1 ? results[0].messageId : baseMessageId,
            messageIds: results.map(function (result) { return result.messageId; }),
            sequence: results.length === 1 ? Math.max(0, Number(results[0].sequence) || 0) : 0,
            duplicate: results.length === 1 && !!results[0].duplicate,
            queueLength: queue.length,
            results: results,
            error: success ? '' : cleanText(results.find(function (result) { return !result.success; }).error, 200)
        };
    }

    function subscribe(input) {
        var options = input || {};
        var instanceId = cleanText(options.instanceId, 160);
        var appId = cleanText(options.appId, 160).toLowerCase();
        var channel = cleanText(options.channel || 'default', 120);
        if (!instanceId || !appId || !channel) return { success: false, error: 'SYNC_SUBSCRIPTION_INVALID' };
        var key = subscriptionKey(appId, channel);
        var subscription = subscriptions.get(key);
        if (!subscription) {
            subscription = {
                key: key,
                appId: appId,
                manifestUrl: normalizeManifestUrl(options.manifestUrl),
                channel: channel,
                subscribers: new Set(),
                handlers: new Map()
            };
            subscriptions.set(key, subscription);
        }
        subscription.subscribers.add(instanceId);
        var handlers = subscriptionHandlers(options);
        if (handlers) subscription.handlers.set(instanceId, handlers);
        else subscription.handlers.delete(instanceId);
        return { success: true, channel: channel, subscriberCount: subscription.subscribers.size, version: VERSION };
    }

    function unsubscribe(input) {
        var options = input || {};
        var key = subscriptionKey(options.appId, options.channel || 'default');
        var subscription = subscriptions.get(key);
        if (subscription) {
            var instanceId = cleanText(options.instanceId, 160);
            subscription.subscribers.delete(instanceId);
            subscription.handlers.delete(instanceId);
            if (!subscription.subscribers.size) subscriptions.delete(key);
        }
        return { success: true, channel: cleanText(options.channel || 'default', 120), version: VERSION };
    }

    function releaseInstance(instanceId) {
        var target = cleanText(instanceId, 160);
        subscriptions.forEach(function (subscription, key) {
            subscription.subscribers.delete(target);
            subscription.handlers.delete(target);
            if (!subscription.subscribers.size) subscriptions.delete(key);
        });
        queue = queue.filter(function (entry) {
            if (entry.instanceId !== target) return true;
            removeCoalesceEntry(entry);
            if (!entry.reliable) return false;
            entry.instanceId = '';
            entry.coalesceKey = '';
            return true;
        });
        updateDebugState();
    }

    function rebindInstance(previousInstanceId, nextInstanceId) {
        var previous = cleanText(previousInstanceId, 160);
        var next = cleanText(nextInstanceId, 160);
        if (!previous || !next || previous === next) return false;
        var changed = false;
        subscriptions.forEach(function (subscription) {
            if (!subscription.subscribers.has(previous)) return;
            subscription.subscribers.delete(previous);
            subscription.subscribers.add(next);
            if (subscription.handlers.has(previous)) {
                subscription.handlers.set(next, subscription.handlers.get(previous));
                subscription.handlers.delete(previous);
            }
            changed = true;
        });
        queue.forEach(function (entry) {
            if (entry.instanceId !== previous) return;
            removeCoalesceEntry(entry);
            entry.instanceId = next;
            if (entry.coalesceKey) {
                var parts = entry.coalesceKey.split('::');
                parts[0] = next;
                entry.coalesceKey = parts.join('::');
                coalescedEntries.set(entry.coalesceKey, entry);
            }
            changed = true;
        });
        updateDebugState();
        return changed;
    }

    function matchingSubscriptions(appId, manifestUrl, channel) {
        var direct = subscriptions.get(subscriptionKey(appId, channel));
        if (direct) return [direct];
        var normalizedManifest = normalizeManifestUrl(manifestUrl);
        if (!normalizedManifest) return [];
        var matches = [];
        subscriptions.forEach(function (subscription) {
            if (
                subscription.channel.toLowerCase() === cleanText(channel || 'default', 120).toLowerCase()
                && subscription.manifestUrl
                && subscription.manifestUrl === normalizedManifest
            ) matches.push(subscription);
        });
        return matches;
    }

    function pruneSeen() {
        var cutoff = now() - SEEN_TTL_MS;
        seenInbound.forEach(function (seenAt, key) {
            if (seenAt < cutoff || seenInbound.size > MAX_SEEN) seenInbound.delete(key);
        });
    }

    function handleInbound(input) {
        var message = input || {};
        var channel = cleanText(message.channel || 'default', 120);
        var matches = matchingSubscriptions(message.appId, message.manifestUrl, channel);
        if (!matches.length) return { handled: false, duplicate: false, delivered: 0, instanceIds: [] };
        var subscribedInstances = Object.create(null);
        var instanceIds = [];
        matches.forEach(function (subscription) {
            subscription.subscribers.forEach(function (instanceId) {
                if (subscribedInstances[instanceId]) return;
                subscribedInstances[instanceId] = true;
                instanceIds.push(instanceId);
            });
        });
        var reliability = message.reliability && typeof message.reliability === 'object'
            ? Object.assign({}, message.reliability)
            : null;
        var messageId = cleanText(reliability && reliability.messageId, 160);
        var dedupeKey = messageId
            ? [cleanText(message.appId, 160).toLowerCase(), channel.toLowerCase(), messageId].join('::')
            : '';
        pruneSeen();
        if (dedupeKey && seenInbound.has(dedupeKey)) {
            counters.duplicates += 1;
            return { handled: true, duplicate: true, delivered: 0, instanceIds: instanceIds };
        }
        if (dedupeKey) seenInbound.set(dedupeKey, now());
        var delivered = 0;
        instanceIds.forEach(function (instanceId) {
            var subscription = matches.find(function (candidate) {
                return candidate.subscribers.has(instanceId);
            });
            if (deliverToSubscription(subscription, instanceId, 'message', {
                type: 'coc-host-sync-message',
                channel: channel,
                from: cleanText(message.from, 160),
                fromLogin: cleanText(message.fromLogin, 160),
                payload: typeof message.payload === 'undefined' ? null : message.payload,
                reliability: reliability
            })) delivered += 1;
        });
        counters.received += 1;
        return { handled: true, duplicate: false, delivered: delivered, instanceIds: instanceIds };
    }

    function handleGap(detail) {
        var deliveredInstances = Object.create(null);
        var instanceIds = [];
        var delivered = 0;
        subscriptions.forEach(function (subscription) {
            subscription.subscribers.forEach(function (instanceId) {
                if (deliveredInstances[instanceId]) return;
                deliveredInstances[instanceId] = true;
                if (deliverToSubscription(subscription, instanceId, 'gap', {
                    type: 'coc-host-sync-gap',
                    detail: detail || null
                })) {
                    delivered += 1;
                    instanceIds.push(instanceId);
                }
            });
        });
        return { delivered: delivered, instanceIds: instanceIds };
    }

    function getStatus() {
        var subscriberCount = 0;
        subscriptions.forEach(function (subscription) { subscriberCount += subscription.subscribers.size; });
        return {
            version: VERSION,
            ready: isTransportReady(),
            queueLength: queue.length,
            reliableQueueLength: queue.filter(function (entry) { return entry.reliable; }).length,
            flushInProgress: flushInProgress,
            activeSends: activeSendCount,
            activeOrderingLanes: activeOrderingLanes.size,
            maxConcurrentSends: MAX_CONCURRENT_SENDS,
            lastError: lastError,
            subscriptions: subscriptions.size,
            subscribers: subscriberCount,
            counters: Object.assign({}, counters)
        };
    }

    function configure(options) {
        var next = options || {};
        ['deliver', 'fallbackPublish', 'now', 'setTimer', 'clearTimer', 'isReady', 'send', 'getRelayLimits'].forEach(function (key) {
            if (Object.prototype.hasOwnProperty.call(next, key)) dependencies[key] = next[key];
        });
        updateDebugState();
        return getStatus();
    }

    function resetForTests() {
        if (flushTimer) dependencies.clearTimer(flushTimer);
        subscriptions.clear();
        queue = [];
        coalescedEntries.clear();
        seenInbound.clear();
        flushTimer = null;
        flushTimerAt = 0;
        flushInProgress = false;
        activeSendCount = 0;
        activeOrderingLanes.clear();
        orderingCounter = 0;
        lastError = '';
        Object.keys(counters).forEach(function (key) { counters[key] = 0; });
        updateDebugState();
    }

    global.VellumSyncService = Object.freeze({
        version: VERSION,
        configure: configure,
        subscribe: subscribe,
        unsubscribe: unsubscribe,
        releaseInstance: releaseInstance,
        rebindInstance: rebindInstance,
        publish: publish,
        flush: flush,
        handleInbound: handleInbound,
        handleGap: handleGap,
        getStatus: getStatus,
        __test: Object.freeze({ reset: resetForTests })
    });

    if (typeof global.addEventListener === 'function') {
        global.addEventListener('wsFullySubscribed', function () { scheduleFlush(0); });
        global.addEventListener('wsConnectionStatusChanged', function () { scheduleFlush(0); });
        global.addEventListener('online', function () { scheduleFlush(0); });
    }
})(window);
