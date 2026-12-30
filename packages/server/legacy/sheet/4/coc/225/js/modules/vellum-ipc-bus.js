(function (global) {
    'use strict';

    var VERSION = '1.0.0';
    var DEFAULT_LIMITS = {
        maxChannelLength: 200,
        maxActionLength: 160,
        maxPayloadBytes: 65536,
        maxMessagesPerWindow: 120,
        rateWindowMs: 1000,
        coalesceDelayMs: 16,
        dedupeTtlMs: 30000,
        maxRecentMessageIds: 256,
        maxSuspendedQueue: 32,
        maxChannels: 256
    };
    var limits = Object.assign({}, DEFAULT_LIMITS);
    var channels = new Map();
    var intents = new Map();
    var instanceStates = new Map();
    var pendingDeliveries = new Map();
    var listeners = [];
    var nextSequence = 0;
    var adapters = {
        now: function () { return Date.now(); },
        setTimer: function (callback, delay) { return global.setTimeout(callback, delay); },
        clearTimer: function (timer) { return global.clearTimeout(timer); },
        resolveInstance: function () { return null; },
        deliver: function () { return false; },
        authorize: function () { return { allowed: true }; }
    };
    var totals = {
        publishedMessages: 0,
        deliveredMessages: 0,
        publishedBytes: 0,
        deliveredBytes: 0,
        rejectedMessages: 0,
        duplicateMessages: 0,
        coalescedMessages: 0,
        droppedMessages: 0
    };

    function now() {
        var value = Number(adapters.now());
        return Number.isFinite(value) ? value : Date.now();
    }

    function cleanText(value, maxLength) {
        return String(value == null ? '' : value).trim().substring(0, maxLength);
    }

    function validateName(value, maxLength, label) {
        var raw = String(value == null ? '' : value).trim();
        if (!raw) return failure('IPC_' + label.toUpperCase() + '_REQUIRED', label + ' is required.');
        if (raw.length > maxLength) return failure('IPC_' + label.toUpperCase() + '_TOO_LONG', label + ' exceeds ' + maxLength + ' characters.');
        if (/\s|[\u0000-\u001f\u007f]/.test(raw)) {
            return failure('IPC_' + label.toUpperCase() + '_INVALID', label + ' cannot contain whitespace or control characters.');
        }
        return { success: true, value: raw };
    }

    function normalizeVersion(value) {
        var normalized = value == null || value === '' ? '1' : cleanText(value, 40);
        if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/.test(normalized)) return '';
        return normalized;
    }

    function normalizeSchema(value) {
        var normalized = cleanText(value, 100);
        if (!normalized) return '';
        return /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,99}$/.test(normalized) ? normalized : '';
    }

    function normalizePermission(value) {
        var permission = cleanText(value, 60).toLowerCase();
        return ['network', 'room-sync', 'overlay'].indexOf(permission) !== -1 ? permission : '';
    }

    function derivePermission(channel, options) {
        var explicit = normalizePermission(options && options.permission);
        if (explicit) return explicit;
        var name = String(channel || '').toLowerCase();
        if (name === 'ttrpg-map.overlay-v1') return 'overlay';
        if (/^(?:overlay|vellum\.overlay|map-overlay)[.:/_-]/.test(name)) return 'overlay';
        if (/^(?:room-sync|vellum\.room)[.:/_-]/.test(name)) return 'room-sync';
        if (/^(?:network|vellum\.network|relay)[.:/_-]/.test(name)) return 'network';
        return '';
    }

    function failure(code, message, extra) {
        return Object.assign({ success: false, code: code, error: message }, extra || {});
    }

    function utf8ByteLength(value) {
        var text = String(value || '');
        var bytes = 0;
        for (var index = 0; index < text.length; index += 1) {
            var code = text.charCodeAt(index);
            if (code < 0x80) bytes += 1;
            else if (code < 0x800) bytes += 2;
            else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) {
                bytes += 4;
                index += 1;
            } else bytes += 3;
        }
        return bytes;
    }

    function serializePayload(payload, maxBytes) {
        var normalized = typeof payload === 'undefined' ? null : payload;
        var serialized;
        try {
            serialized = JSON.stringify(normalized);
        } catch (error) {
            return failure('IPC_PAYLOAD_NOT_SERIALIZABLE', 'Payload must be JSON serializable.');
        }
        if (typeof serialized !== 'string') {
            normalized = null;
            serialized = 'null';
        }
        var bytes = utf8ByteLength(serialized);
        var limit = Math.max(1, Number(maxBytes) || limits.maxPayloadBytes);
        if (bytes > limit) {
            return failure('IPC_PAYLOAD_TOO_LARGE', 'Payload too large (max ' + limit + ' bytes).', {
                bytes: bytes,
                maxBytes: limit
            });
        }
        return { success: true, payload: normalized, serialized: serialized, bytes: bytes };
    }

    function resolveInstance(instanceId) {
        if (instanceId === 'host') return { appId: 'vellumos', name: 'VellumOS', lifecycleState: 'active' };
        try { return adapters.resolveInstance(instanceId) || null; } catch (_) { return null; }
    }

    function instanceOwner(instanceId) {
        var instance = resolveInstance(instanceId);
        return cleanText(instance && (instance.name || instance.appId) || instanceId, 100);
    }

    function emit(reason, detail) {
        var event = Object.assign({ reason: reason, capturedAt: now() }, detail || {});
        listeners.slice().forEach(function (listener) {
            try { listener(event); } catch (_) { }
        });
        try {
            if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
                global.dispatchEvent(new global.CustomEvent('vellumIpcChanged', { detail: event }));
            }
        } catch (_) { }
    }

    function isSuspended(instanceId) {
        var state = instanceStates.get(instanceId);
        if (!state) {
            var instance = resolveInstance(instanceId);
            state = instance && instance.lifecycleState;
        }
        return state === 'suspended';
    }

    function authorize(instanceId, permission, operation, channel) {
        if (!permission || instanceId === 'host') return { allowed: true };
        var context = {
            instanceId: instanceId,
            instance: resolveInstance(instanceId),
            permission: permission,
            operation: operation,
            channel: channel
        };
        var result;
        try { result = adapters.authorize(context); } catch (error) {
            return { allowed: false, code: 'IPC_AUTHORIZATION_ERROR', reason: error && error.message || 'Authorization failed.' };
        }
        if (result === false) return { allowed: false, code: 'IPC_PERMISSION_DENIED', reason: 'Permission is not granted.' };
        if (result && result.allowed === false) return result;
        return { allowed: true };
    }

    function createChannel(name, options) {
        var timestamp = now();
        var record = {
            name: name,
            version: normalizeVersion(options && (options.version || options.channelVersion)) || '1',
            schema: normalizeSchema(options && options.schema),
            requiredPermission: derivePermission(name, options),
            allowedTypes: null,
            messageTypes: new Set(),
            subscribers: new Map(),
            publishers: new Map(),
            recentMessageIds: new Map(),
            senderRates: new Map(),
            createdAt: timestamp,
            lastActivityAt: timestamp,
            lastMessageAt: 0,
            publishedMessages: 0,
            deliveredMessages: 0,
            publishedBytes: 0,
            deliveredBytes: 0,
            rejectedMessages: 0,
            duplicateMessages: 0,
            coalescedMessages: 0,
            droppedMessages: 0
        };
        channels.set(name, record);
        return record;
    }

    function pruneChannels() {
        if (channels.size < limits.maxChannels) return;
        var removable = Array.from(channels.values()).filter(function (record) {
            return record.subscribers.size === 0 && !hasPendingForChannel(record.name);
        }).sort(function (left, right) { return left.lastActivityAt - right.lastActivityAt; });
        while (channels.size >= limits.maxChannels && removable.length) {
            channels.delete(removable.shift().name);
        }
    }

    function ensureChannel(name, options) {
        var validation = validateName(name, limits.maxChannelLength, 'channel');
        if (!validation.success) return validation;
        var version = normalizeVersion(options && (options.version || options.channelVersion));
        if ((options && (options.version != null || options.channelVersion != null)) && !version) {
            return failure('IPC_VERSION_INVALID', 'Channel version is invalid.');
        }
        var schema = normalizeSchema(options && options.schema);
        if (options && options.schema && !schema) return failure('IPC_SCHEMA_INVALID', 'Channel schema identifier is invalid.');
        var record = channels.get(validation.value);
        if (!record) {
            pruneChannels();
            if (channels.size >= limits.maxChannels) return failure('IPC_CHANNEL_LIMIT', 'The IPC channel limit has been reached.');
            record = createChannel(validation.value, options || {});
        }
        if (version && record.version !== version) {
            return failure('IPC_VERSION_MISMATCH', 'Channel version mismatch.', {
                channel: record.name,
                expectedVersion: record.version,
                receivedVersion: version
            });
        }
        if (schema && record.schema && record.schema !== schema) {
            return failure('IPC_SCHEMA_MISMATCH', 'Channel schema mismatch.', {
                channel: record.name,
                expectedSchema: record.schema,
                receivedSchema: schema
            });
        }
        if (schema && !record.schema) record.schema = schema;
        var derivedPermission = derivePermission(record.name, options);
        if (derivedPermission && !record.requiredPermission) record.requiredPermission = derivedPermission;
        return { success: true, channel: record };
    }

    function registerChannel(name, options) {
        var ensured = ensureChannel(name, options || {});
        if (!ensured.success) return ensured;
        var record = ensured.channel;
        var allowedTypes = options && options.allowedTypes;
        if (Array.isArray(allowedTypes)) {
            record.allowedTypes = new Set(allowedTypes.map(function (item) { return cleanText(item, 100); }).filter(Boolean));
        }
        emit('channel-registered', { channel: record.name });
        return channelResult(record);
    }

    function channelResult(record, extra) {
        return Object.assign({
            success: true,
            channel: record.name,
            version: record.version,
            schema: record.schema,
            requiredPermission: record.requiredPermission
        }, extra || {});
    }

    function subscribe(instanceId, channelName, options) {
        var id = cleanText(instanceId, 180);
        if (!id || !resolveInstance(id)) return failure('IPC_INSTANCE_NOT_FOUND', 'App instance was not found.');
        var ensured = ensureChannel(channelName, options || {});
        if (!ensured.success) return ensured;
        var record = ensured.channel;
        var authorization = authorize(id, record.requiredPermission, 'subscribe', record.name);
        if (!authorization.allowed) {
            record.rejectedMessages += 1;
            totals.rejectedMessages += 1;
            return failure(authorization.code || 'IPC_PERMISSION_DENIED', authorization.reason || 'IPC subscription denied.', {
                permission: record.requiredPermission,
                channel: record.name
            });
        }
        if (!record.subscribers.has(id)) {
            record.subscribers.set(id, {
                instanceId: id,
                owner: instanceOwner(id),
                subscribedAt: now(),
                deliveredMessages: 0,
                deliveredBytes: 0,
                pendingQueue: []
            });
        }
        record.lastActivityAt = now();
        emit('subscribed', { channel: record.name, instanceId: id });
        return channelResult(record, { subscriberCount: record.subscribers.size });
    }

    function unsubscribe(instanceId, channelName) {
        var validation = validateName(channelName, limits.maxChannelLength, 'channel');
        if (!validation.success) return validation;
        var record = channels.get(validation.value);
        if (!record) return { success: true, channel: validation.value, subscriberCount: 0 };
        var removed = record.subscribers.delete(String(instanceId || ''));
        cancelPendingForInstance(String(instanceId || ''), record.name);
        record.lastActivityAt = now();
        if (removed) emit('unsubscribed', { channel: record.name, instanceId: String(instanceId || '') });
        return channelResult(record, { subscriberCount: record.subscribers.size });
    }

    function pruneRecentIds(record, timestamp) {
        record.recentMessageIds.forEach(function (seenAt, messageId) {
            if (timestamp - seenAt > limits.dedupeTtlMs) record.recentMessageIds.delete(messageId);
        });
        while (record.recentMessageIds.size > limits.maxRecentMessageIds) {
            record.recentMessageIds.delete(record.recentMessageIds.keys().next().value);
        }
    }

    function checkRate(record, senderId, timestamp) {
        var current = record.senderRates.get(senderId);
        if (!current || timestamp - current.windowStartedAt >= limits.rateWindowMs) {
            current = { windowStartedAt: timestamp, count: 0 };
            record.senderRates.set(senderId, current);
        }
        current.count += 1;
        return current.count <= limits.maxMessagesPerWindow;
    }

    function deliverEnvelope(record, targetId, envelope, bytes) {
        var subscription = record.subscribers.get(targetId);
        if (!subscription) return false;
        if (isSuspended(targetId)) {
            if (subscription.pendingQueue.length >= limits.maxSuspendedQueue) {
                subscription.pendingQueue.shift();
                record.droppedMessages += 1;
                totals.droppedMessages += 1;
            }
            subscription.pendingQueue.push({ envelope: envelope, bytes: bytes });
            return true;
        }
        var delivered = false;
        try { delivered = adapters.deliver(targetId, envelope) !== false; } catch (_) { delivered = false; }
        if (delivered) {
            record.deliveredMessages += 1;
            record.deliveredBytes += bytes;
            subscription.deliveredMessages += 1;
            subscription.deliveredBytes += bytes;
            totals.deliveredMessages += 1;
            totals.deliveredBytes += bytes;
        } else {
            record.droppedMessages += 1;
            totals.droppedMessages += 1;
        }
        return delivered;
    }

    function deliveryKey(record, targetId, senderId, coalesceKey) {
        return [record.name, targetId, senderId, coalesceKey || 'latest'].join('\u001f');
    }

    function queueDelivery(record, targetId, senderId, envelope, bytes, coalesceKey, delayMs) {
        var key = deliveryKey(record, targetId, senderId, coalesceKey);
        var pending = pendingDeliveries.get(key);
        if (pending) {
            pending.envelope = envelope;
            pending.bytes = bytes;
            record.coalescedMessages += 1;
            totals.coalescedMessages += 1;
            return;
        }
        pending = {
            key: key,
            channelName: record.name,
            targetId: targetId,
            senderId: senderId,
            envelope: envelope,
            bytes: bytes,
            timer: null
        };
        pending.timer = adapters.setTimer(function () {
            pendingDeliveries.delete(key);
            var currentRecord = channels.get(pending.channelName);
            if (!currentRecord || !currentRecord.subscribers.has(pending.targetId)) return;
            deliverEnvelope(currentRecord, pending.targetId, pending.envelope, pending.bytes);
            currentRecord.lastActivityAt = now();
            emit('delivery-flushed', { channel: currentRecord.name, instanceId: pending.targetId });
        }, Math.min(1000, Math.max(0, Number(delayMs) || limits.coalesceDelayMs)));
        pendingDeliveries.set(key, pending);
    }

    function publish(senderId, channelName, payload, options) {
        var opts = options || {};
        var sender = cleanText(senderId, 180) || 'host';
        if (sender !== 'host' && !resolveInstance(sender)) return failure('IPC_INSTANCE_NOT_FOUND', 'App instance was not found.');
        var ensured = ensureChannel(channelName, opts);
        if (!ensured.success) return ensured;
        var record = ensured.channel;
        var authorization = authorize(sender, record.requiredPermission, 'publish', record.name);
        if (!authorization.allowed) {
            record.rejectedMessages += 1;
            totals.rejectedMessages += 1;
            return failure(authorization.code || 'IPC_PERMISSION_DENIED', authorization.reason || 'IPC publish denied.', {
                permission: record.requiredPermission,
                channel: record.name
            });
        }
        var requestedMaxBytes = Number(opts.maxPayloadBytes) || limits.maxPayloadBytes;
        var serialized = serializePayload(payload, Math.min(limits.maxPayloadBytes, requestedMaxBytes));
        if (!serialized.success) {
            record.rejectedMessages += 1;
            totals.rejectedMessages += 1;
            return serialized;
        }
        var messageType = cleanText(opts.messageType || (serialized.payload && serialized.payload.type), 100);
        if (record.allowedTypes && (!messageType || !record.allowedTypes.has(messageType))) {
            record.rejectedMessages += 1;
            totals.rejectedMessages += 1;
            return failure('IPC_MESSAGE_TYPE_NOT_ALLOWED', 'Message type is not allowed on this channel.', {
                channel: record.name,
                messageType: messageType
            });
        }
        if (messageType) record.messageTypes.add(messageType);
        var timestamp = now();
        var suppliedMessageId = cleanText(opts.messageId, 180);
        if (suppliedMessageId) {
            pruneRecentIds(record, timestamp);
            if (record.recentMessageIds.has(suppliedMessageId)) {
                record.duplicateMessages += 1;
                totals.duplicateMessages += 1;
                return channelResult(record, { duplicate: true, delivered: 0, queued: 0, messageId: suppliedMessageId });
            }
            record.recentMessageIds.set(suppliedMessageId, timestamp);
        }
        var latestDelivery = opts.delivery === 'latest' || !!opts.coalesceKey;
        if (sender !== 'host' && !checkRate(record, sender, timestamp) && !latestDelivery) {
            record.rejectedMessages += 1;
            totals.rejectedMessages += 1;
            return failure('IPC_RATE_LIMITED', 'IPC publish rate exceeded for this channel.', {
                channel: record.name,
                retryAfterMs: limits.rateWindowMs
            });
        }
        nextSequence += 1;
        var messageId = suppliedMessageId || ('ipc_' + timestamp.toString(36) + '_' + nextSequence.toString(36));
        var envelope = {
            type: opts.envelopeType || 'coc-host-ipc-channel-message',
            channel: record.name,
            data: serialized.payload,
            senderId: sender,
            messageId: messageId,
            sequence: nextSequence,
            version: record.version,
            schema: record.schema || undefined,
            messageType: messageType || undefined,
            timestamp: timestamp
        };
        record.publishers.set(sender, { instanceId: sender, owner: instanceOwner(sender), lastPublishedAt: timestamp });
        record.publishedMessages += 1;
        record.publishedBytes += serialized.bytes;
        record.lastActivityAt = timestamp;
        record.lastMessageAt = timestamp;
        totals.publishedMessages += 1;
        totals.publishedBytes += serialized.bytes;
        var delivered = 0;
        var queued = 0;
        record.subscribers.forEach(function (_subscription, targetId) {
            if (!opts.includeSelf && targetId === sender) return;
            if (latestDelivery) {
                queueDelivery(record, targetId, sender, envelope, serialized.bytes, cleanText(opts.coalesceKey || messageType || 'latest', 120), opts.coalesceDelayMs);
                queued += 1;
            } else if (isSuspended(targetId)) {
                deliverEnvelope(record, targetId, envelope, serialized.bytes);
                queued += 1;
            } else if (deliverEnvelope(record, targetId, envelope, serialized.bytes)) {
                delivered += 1;
            }
        });
        emit('published', { channel: record.name, senderId: sender, delivered: delivered, queued: queued });
        return channelResult(record, {
            delivered: delivered,
            queued: queued,
            duplicate: false,
            messageId: messageId,
            sequence: nextSequence,
            bytes: serialized.bytes
        });
    }

    function broadcast(channelName, payload, options) {
        return publish('host', channelName, payload, Object.assign({}, options || {}, { includeSelf: true }));
    }

    function registerIntent(instanceId, action, options) {
        var id = cleanText(instanceId, 180);
        if (!id || !resolveInstance(id)) return failure('IPC_INSTANCE_NOT_FOUND', 'App instance was not found.');
        var validation = validateName(action, limits.maxActionLength, 'intent');
        if (!validation.success) return validation;
        var intent = intents.get(validation.value);
        if (!intent) {
            intent = { action: validation.value, subscribers: new Map(), sentMessages: 0, deliveredMessages: 0, lastActivityAt: now() };
            intents.set(validation.value, intent);
        }
        intent.subscribers.set(id, { instanceId: id, owner: instanceOwner(id), registeredAt: now() });
        intent.lastActivityAt = now();
        emit('intent-registered', { action: intent.action, instanceId: id });
        return { success: true, action: intent.action, subscriberCount: intent.subscribers.size, options: options || {} };
    }

    function registerIntents(instanceId, actions) {
        var results = [];
        if (!Array.isArray(actions)) return results;
        actions.forEach(function (action) { results.push(registerIntent(instanceId, action)); });
        return results;
    }

    function sendIntent(senderId, action, payload, options) {
        var sender = cleanText(senderId, 180);
        if (!sender || !resolveInstance(sender)) return failure('IPC_INSTANCE_NOT_FOUND', 'App instance was not found.');
        var validation = validateName(action, limits.maxActionLength, 'intent');
        if (!validation.success) return validation;
        var serialized = serializePayload(payload, limits.maxPayloadBytes);
        if (!serialized.success) return serialized;
        var intent = intents.get(validation.value);
        var delivered = 0;
        if (intent) {
            intent.sentMessages += 1;
            intent.lastActivityAt = now();
            intent.subscribers.forEach(function (_subscriber, targetId) {
                if (targetId === sender) return;
                if (isSuspended(targetId)) return;
                try {
                    if (adapters.deliver(targetId, {
                        type: 'coc-host-intent',
                        action: validation.value,
                        data: serialized.payload,
                        senderId: sender,
                        timestamp: now()
                    }) !== false) delivered += 1;
                } catch (_) { }
            });
            intent.deliveredMessages += delivered;
        }
        emit('intent-sent', { action: validation.value, senderId: sender, delivered: delivered });
        return { success: true, action: validation.value, delivered: delivered, options: options || {} };
    }

    function hasPendingForChannel(channelName) {
        var found = false;
        pendingDeliveries.forEach(function (pending) {
            if (pending.channelName === channelName) found = true;
        });
        return found;
    }

    function cancelPendingForInstance(instanceId, channelName) {
        pendingDeliveries.forEach(function (pending, key) {
            if ((pending.targetId !== instanceId && pending.senderId !== instanceId) || (channelName && pending.channelName !== channelName)) return;
            try { adapters.clearTimer(pending.timer); } catch (_) { }
            pendingDeliveries.delete(key);
        });
    }

    function cleanupInstance(instanceId) {
        var id = String(instanceId || '');
        if (!id) return false;
        cancelPendingForInstance(id);
        channels.forEach(function (record) {
            record.subscribers.delete(id);
            record.publishers.delete(id);
            record.senderRates.delete(id);
            record.lastActivityAt = now();
        });
        intents.forEach(function (intent) { intent.subscribers.delete(id); });
        instanceStates.delete(id);
        emit('instance-cleaned', { instanceId: id });
        return true;
    }

    function rebindInstance(previousInstanceId, nextInstanceId) {
        var previousId = String(previousInstanceId || '');
        var nextId = String(nextInstanceId || '');
        if (!previousId || !nextId || previousId === nextId || !resolveInstance(nextId)) return false;
        cancelPendingForInstance(previousId);
        channels.forEach(function (record) {
            var subscription = record.subscribers.get(previousId);
            if (subscription) {
                record.subscribers.delete(previousId);
                subscription.instanceId = nextId;
                subscription.owner = instanceOwner(nextId);
                subscription.pendingQueue = [];
                record.subscribers.set(nextId, subscription);
            }
            var publisher = record.publishers.get(previousId);
            if (publisher) {
                record.publishers.delete(previousId);
                publisher.instanceId = nextId;
                publisher.owner = instanceOwner(nextId);
                record.publishers.set(nextId, publisher);
            }
            record.senderRates.delete(previousId);
        });
        intents.forEach(function (intent) {
            var subscriber = intent.subscribers.get(previousId);
            if (!subscriber) return;
            intent.subscribers.delete(previousId);
            subscriber.instanceId = nextId;
            subscriber.owner = instanceOwner(nextId);
            intent.subscribers.set(nextId, subscriber);
        });
        if (instanceStates.has(previousId)) {
            instanceStates.set(nextId, instanceStates.get(previousId));
            instanceStates.delete(previousId);
        }
        emit('instance-rebound', { previousInstanceId: previousId, instanceId: nextId });
        return true;
    }

    function setInstanceState(instanceId, state) {
        var id = String(instanceId || '');
        var nextState = cleanText(state, 40) || 'active';
        if (!id) return false;
        if (nextState === 'disposed') return cleanupInstance(id);
        instanceStates.set(id, nextState);
        if (nextState !== 'suspended') {
            channels.forEach(function (record) {
                var subscription = record.subscribers.get(id);
                if (!subscription || !subscription.pendingQueue.length) return;
                var queue = subscription.pendingQueue.slice();
                subscription.pendingQueue.length = 0;
                queue.forEach(function (pending) {
                    deliverEnvelope(record, id, pending.envelope, pending.bytes);
                });
            });
        }
        emit('instance-state', { instanceId: id, state: nextState });
        return true;
    }

    function countPendingForChannel(channelName) {
        var count = 0;
        pendingDeliveries.forEach(function (pending) {
            if (pending.channelName === channelName) count += 1;
        });
        var record = channels.get(channelName);
        if (record) record.subscribers.forEach(function (subscriber) { count += subscriber.pendingQueue.length; });
        return count;
    }

    function getSnapshot() {
        var capturedAt = now();
        var channelRows = Array.from(channels.values()).map(function (record) {
            var owners = new Set();
            record.subscribers.forEach(function (subscriber) { owners.add(subscriber.owner); });
            record.publishers.forEach(function (publisher) { owners.add(publisher.owner); });
            return {
                id: 'ipc:' + record.name,
                transport: 'Vellum IPC',
                name: record.name,
                state: record.subscribers.size ? 'active' : 'idle',
                version: record.version,
                schema: record.schema,
                requiredPermission: record.requiredPermission,
                subscriberCount: record.subscribers.size,
                publisherCount: record.publishers.size,
                owners: Array.from(owners),
                owner: Array.from(owners).join(', '),
                messageTypes: Array.from(record.messageTypes),
                sentMessages: record.publishedMessages,
                receivedMessages: record.deliveredMessages,
                sentBytes: record.publishedBytes,
                receivedBytes: record.deliveredBytes,
                queuedMessages: countPendingForChannel(record.name),
                duplicateMessages: record.duplicateMessages,
                coalescedMessages: record.coalescedMessages,
                droppedMessages: record.droppedMessages,
                rejectedMessages: record.rejectedMessages,
                createdAt: record.createdAt,
                lastMessageAt: record.lastMessageAt,
                lastActivityAt: record.lastActivityAt
            };
        });
        return {
            version: VERSION,
            capturedAt: capturedAt,
            channels: channelRows,
            intents: Array.from(intents.values()).map(function (intent) {
                return {
                    action: intent.action,
                    subscriberCount: intent.subscribers.size,
                    sentMessages: intent.sentMessages,
                    deliveredMessages: intent.deliveredMessages,
                    lastActivityAt: intent.lastActivityAt
                };
            }),
            pendingDeliveries: pendingDeliveries.size,
            totals: Object.assign({}, totals)
        };
    }

    function configure(nextAdapters) {
        var next = nextAdapters || {};
        ['now', 'setTimer', 'clearTimer', 'resolveInstance', 'deliver', 'authorize'].forEach(function (key) {
            if (typeof next[key] === 'function') adapters[key] = next[key];
        });
        if (next.limits && typeof next.limits === 'object') {
            Object.keys(DEFAULT_LIMITS).forEach(function (key) {
                var value = Number(next.limits[key]);
                if (Number.isFinite(value) && value > 0) limits[key] = value;
            });
        }
        return api;
    }

    function subscribeToChanges(listener) {
        if (typeof listener !== 'function') return function () { };
        if (listeners.indexOf(listener) === -1) listeners.push(listener);
        return function () {
            var index = listeners.indexOf(listener);
            if (index >= 0) listeners.splice(index, 1);
        };
    }

    function resetForTests() {
        pendingDeliveries.forEach(function (pending) {
            try { adapters.clearTimer(pending.timer); } catch (_) { }
        });
        channels.clear();
        intents.clear();
        instanceStates.clear();
        pendingDeliveries.clear();
        Object.keys(totals).forEach(function (key) { totals[key] = 0; });
        nextSequence = 0;
    }

    var api = {
        version: VERSION,
        configure: configure,
        registerChannel: registerChannel,
        getRequiredPermission: derivePermission,
        subscribe: subscribe,
        unsubscribe: unsubscribe,
        publish: publish,
        broadcast: broadcast,
        registerIntent: registerIntent,
        registerIntents: registerIntents,
        sendIntent: sendIntent,
        setInstanceState: setInstanceState,
        rebindInstance: rebindInstance,
        cleanupInstance: cleanupInstance,
        getSnapshot: getSnapshot,
        onChange: subscribeToChanges,
        resetForTests: resetForTests
    };

    global.VellumIPC = Object.freeze(api);
})(window);
