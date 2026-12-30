(function (root) {
    'use strict';

    if (!root || (root.VellumInstanceCoordinator && root.VellumInstanceCoordinator.version)) return;

    var VERSION = '1.0.0';
    var PROTOCOL = 'vellumos-instance-coordinator.v1';
    var CHANNEL_NAME = 'vellumos-instance-coordinator-v1';
    var STORAGE_MESSAGE_KEY = 'vellum.instance-coordinator.message.v1';
    var DEVICE_ID_KEY = 'vellum.instance-coordinator.device.v1';
    var HEARTBEAT_MS = 2500;
    var PEER_TTL_MS = 8500;
    var instanceId = createId('vellum');
    var deviceId = getOrCreateDeviceId();
    var startedAt = Date.now();
    var disposed = false;
    var channel = null;
    var heartbeatHandle = null;
    var fallbackTimer = null;
    var subscribers = [];
    var peers = new Map();
    var surfaces = new Map();
    var audioClaimAt = 0;
    var audioSurfaceId = '';
    var lastInteractionAt = Date.now();
    var context = {
        username: '',
        gameName: '',
        contextKey: buildContextKey('', '')
    };
    var connectionStatus = emptyConnectionStatus();
    var owners = { audio: instanceId, background: instanceId };
    var lastSnapshotSignature = '';
    var lastOwnedAudio = true;
    var lifecycleScope = root.VellumLifecycle && typeof root.VellumLifecycle.createScope === 'function'
        ? root.VellumLifecycle.createScope('vellumos-instance-coordinator', {
            type: 'system-service',
            label: 'VellumOS instance coordinator',
            initialState: 'background',
            defaultPolicy: 'keep'
        })
        : null;

    function safeText(value, limit) {
        return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, limit || 160);
    }

    function normalizeIdentity(value) {
        return safeText(value, 100).toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9._-]+/g, '-');
    }

    function createId(prefix) {
        var random = '';
        try {
            if (root.crypto && typeof root.crypto.getRandomValues === 'function') {
                var bytes = new Uint32Array(2);
                root.crypto.getRandomValues(bytes);
                random = bytes[0].toString(36) + bytes[1].toString(36);
            }
        } catch (_) { }
        if (!random) random = Math.random().toString(36).slice(2, 12);
        return safeText(prefix || 'instance', 24) + '-' + Date.now().toString(36) + '-' + random.slice(0, 18);
    }

    function getStorage() {
        try {
            return root.localStorage && typeof root.localStorage.getItem === 'function' ? root.localStorage : null;
        } catch (_) {
            return null;
        }
    }

    function getOrCreateDeviceId() {
        var store = getStorage();
        if (!store) return createId('device');
        try {
            var existing = safeText(store.getItem(DEVICE_ID_KEY), 100);
            if (existing) return existing;
            var generated = createId('device');
            store.setItem(DEVICE_ID_KEY, generated);
            return generated;
        } catch (_) {
            return createId('device');
        }
    }

    function buildContextKey(username, gameName) {
        var port = '';
        try { port = safeText(root.location && root.location.port, 12); } catch (_) { }
        return [port || 'default', normalizeIdentity(username) || 'anonymous', normalizeIdentity(gameName) || 'lobby'].join('|');
    }

    function emptyConnectionStatus() {
        return {
            connected: false,
            connecting: false,
            subscribed: false,
            fullySubscribed: false,
            reconnectScheduled: false,
            reconnectAttempts: 0,
            connectionId: '',
            updatedAt: 0
        };
    }

    function sanitizeConnectionStatus(value) {
        value = value && typeof value === 'object' ? value : {};
        return {
            connected: value.connected === true,
            connecting: value.connecting === true,
            subscribed: value.subscribed === true,
            fullySubscribed: value.fullySubscribed === true,
            reconnectScheduled: value.reconnectScheduled === true,
            reconnectAttempts: Math.max(0, Math.min(100000, Math.floor(Number(value.reconnectAttempts) || 0))),
            connectionId: safeText(value.connectionId, 120),
            updatedAt: Date.now()
        };
    }

    function currentVisibility() {
        try { return root.document && root.document.visibilityState === 'hidden' ? 'hidden' : 'visible'; }
        catch (_) { return 'visible'; }
    }

    function currentFocus() {
        try { return !!(root.document && typeof root.document.hasFocus === 'function' && root.document.hasFocus()); }
        catch (_) { return false; }
    }

    function surfaceSnapshot(surface) {
        return {
            surfaceId: safeText(surface && surface.surfaceId, 140),
            appId: safeText(surface && surface.appId, 100),
            label: safeText(surface && surface.label, 160),
            mode: surface && surface.mode === 'popout' ? 'popout' : (surface && surface.mode === 'background' ? 'background' : 'embedded'),
            state: safeText(surface && surface.state || 'active', 40),
            scopeKey: safeText(surface && surface.scopeKey, 280),
            localOverlayClaimAt: Math.max(0, Number(surface && surface.localOverlayClaimAt) || 0),
            startedAt: Math.max(0, Number(surface && surface.startedAt) || 0),
            updatedAt: Math.max(0, Number(surface && surface.updatedAt) || 0)
        };
    }

    function localPeerSnapshot(at) {
        var timestamp = Math.max(0, Number(at) || Date.now());
        return {
            instanceId: instanceId,
            deviceId: deviceId,
            startedAt: startedAt,
            lastSeenAt: timestamp,
            visibility: currentVisibility(),
            focused: currentFocus(),
            lastInteractionAt: lastInteractionAt,
            audioClaimAt: audioClaimAt,
            audioSurfaceId: audioSurfaceId,
            username: context.username,
            gameName: context.gameName,
            contextKey: context.contextKey,
            connection: sanitizeConnectionStatus(connectionStatus),
            surfaces: Array.from(surfaces.values()).map(surfaceSnapshot)
        };
    }

    function sanitizePeer(value) {
        if (!value || typeof value !== 'object') return null;
        var id = safeText(value.instanceId, 100);
        if (!id) return null;
        var peerSurfaces = Array.isArray(value.surfaces) ? value.surfaces.slice(0, 80).map(surfaceSnapshot).filter(function (item) {
            return !!item.surfaceId;
        }) : [];
        return {
            instanceId: id,
            deviceId: safeText(value.deviceId, 100),
            startedAt: Math.max(0, Number(value.startedAt) || 0),
            lastSeenAt: Math.max(0, Number(value.lastSeenAt) || Date.now()),
            visibility: value.visibility === 'hidden' ? 'hidden' : 'visible',
            focused: value.focused === true,
            lastInteractionAt: Math.max(0, Number(value.lastInteractionAt) || 0),
            audioClaimAt: Math.max(0, Number(value.audioClaimAt) || 0),
            audioSurfaceId: safeText(value.audioSurfaceId, 140),
            username: safeText(value.username, 100),
            gameName: safeText(value.gameName, 120),
            contextKey: safeText(value.contextKey, 280) || buildContextKey(value.username, value.gameName),
            connection: sanitizeConnectionStatus(value.connection),
            surfaces: peerSurfaces
        };
    }

    function compareStable(left, right) {
        var leftStarted = Math.max(0, Number(left && left.startedAt) || 0);
        var rightStarted = Math.max(0, Number(right && right.startedAt) || 0);
        if (leftStarted !== rightStarted) return leftStarted - rightStarted;
        return safeText(left && left.instanceId, 100).localeCompare(safeText(right && right.instanceId, 100));
    }

    function livePeers(records, at) {
        var timestamp = Math.max(0, Number(at) || Date.now());
        return (Array.isArray(records) ? records : []).filter(function (peer) {
            return peer && peer.instanceId && timestamp - Math.max(0, Number(peer.lastSeenAt) || 0) <= PEER_TTL_MS;
        });
    }

    function electBackgroundOwner(records, contextKey, at) {
        var candidates = livePeers(records, at).filter(function (peer) {
            return safeText(peer.contextKey, 280) === safeText(contextKey, 280);
        }).sort(compareStable);
        return candidates.length ? candidates[0].instanceId : '';
    }

    function electAudioOwner(records, at) {
        var candidates = livePeers(records, at);
        if (!candidates.length) return '';
        var claimed = candidates.filter(function (peer) { return Math.max(0, Number(peer.audioClaimAt) || 0) > 0; });
        if (claimed.length) {
            claimed.sort(function (left, right) {
                var claimDelta = (Number(right.audioClaimAt) || 0) - (Number(left.audioClaimAt) || 0);
                if (claimDelta) return claimDelta;
                var interactionDelta = (Number(right.lastInteractionAt) || 0) - (Number(left.lastInteractionAt) || 0);
                return interactionDelta || compareStable(left, right);
            });
            return claimed[0].instanceId;
        }
        candidates.sort(function (left, right) {
            if (!!left.focused !== !!right.focused) return left.focused ? -1 : 1;
            if (left.visibility !== right.visibility) return left.visibility === 'visible' ? -1 : 1;
            var interactionDelta = (Number(right.lastInteractionAt) || 0) - (Number(left.lastInteractionAt) || 0);
            return interactionDelta || compareStable(left, right);
        });
        return candidates[0].instanceId;
    }

    function flattenSurfaces(records, at) {
        var result = [];
        livePeers(records, at).forEach(function (peer) {
            (peer.surfaces || []).forEach(function (surface) {
                if (!surface || !surface.surfaceId || surface.state === 'disposed') return;
                result.push(Object.assign({ hostInstanceId: peer.instanceId }, surface));
            });
        });
        return result;
    }

    function electSurfaceOwner(records, scopeKey, at) {
        var candidates = flattenSurfaces(records, at).filter(function (surface) {
            return safeText(surface.scopeKey, 280) === safeText(scopeKey, 280);
        });
        if (!candidates.length) return '';
        candidates.sort(function (left, right) {
            var claimDelta = (Number(right.localOverlayClaimAt) || 0) - (Number(left.localOverlayClaimAt) || 0);
            if (claimDelta) return claimDelta;
            if (left.mode !== right.mode) return left.mode === 'popout' ? -1 : 1;
            var startDelta = (Number(left.startedAt) || 0) - (Number(right.startedAt) || 0);
            if (startDelta) return startDelta;
            return safeText(left.surfaceId, 140).localeCompare(safeText(right.surfaceId, 140));
        });
        return candidates[0].surfaceId;
    }

    function allPeerRecords(at) {
        var timestamp = Math.max(0, Number(at) || Date.now());
        peers.set(instanceId, localPeerSnapshot(timestamp));
        return livePeers(Array.from(peers.values()), timestamp);
    }

    function surfaceScopeKey(appId, explicitScope) {
        return safeText(explicitScope, 280) || [context.contextKey, normalizeIdentity(appId) || 'app'].join('|');
    }

    function getSurface(surfaceId) {
        return surfaces.get(safeText(surfaceId, 140)) || null;
    }

    function getSurfaceOwner(surfaceId) {
        var surface = getSurface(surfaceId);
        if (!surface) return '';
        return electSurfaceOwner(allPeerRecords(Date.now()), surface.scopeKey, Date.now());
    }

    function computeOwners(at) {
        var records = allPeerRecords(at);
        owners = {
            audio: electAudioOwner(records, at) || instanceId,
            background: electBackgroundOwner(records, context.contextKey, at) || instanceId
        };
        return owners;
    }

    function owns(domain, surfaceId) {
        var name = safeText(domain, 40).toLowerCase();
        computeOwners(Date.now());
        if (name === 'audio') return owners.audio === instanceId;
        if (name === 'background') return owners.background === instanceId;
        if (name === 'reconnect' || name === 'connection') return true;
        if (name === 'local-overlay') {
            var normalizedSurfaceId = safeText(surfaceId, 140);
            return !!normalizedSurfaceId && getSurfaceOwner(normalizedSurfaceId) === normalizedSurfaceId;
        }
        return false;
    }

    function getOwner(domain, surfaceId) {
        var name = safeText(domain, 40).toLowerCase();
        computeOwners(Date.now());
        if (name === 'audio') return owners.audio;
        if (name === 'background') return owners.background;
        if (name === 'reconnect' || name === 'connection') return instanceId;
        if (name === 'local-overlay') return getSurfaceOwner(surfaceId);
        return '';
    }

    function pauseTopLevelMedia() {
        try {
            if (!root.document || typeof root.document.querySelectorAll !== 'function') return;
            Array.prototype.forEach.call(root.document.querySelectorAll('audio[data-vellum-audio-owner], video[data-vellum-audio-owner]'), function (media) {
                if (!media || media.paused || typeof media.pause !== 'function') return;
                try { media.pause(); } catch (_) { }
            });
        } catch (_) { }
    }

    function snapshotSignature(snapshot) {
        return JSON.stringify({
            contextKey: snapshot.local.contextKey,
            owners: snapshot.owners,
            peers: snapshot.peers.map(function (peer) {
                return [peer.instanceId, peer.contextKey, peer.visibility, peer.focused, peer.connection.connected, peer.connection.reconnectScheduled];
            }),
            surfaces: snapshot.surfaces.map(function (surface) {
                return [surface.surfaceId, surface.mode, surface.state, surface.ownerSurfaceId];
            })
        });
    }

    function notify(reason, force) {
        if (disposed) return;
        var snapshot = getSnapshot();
        var signature = snapshotSignature(snapshot);
        if (!force && signature === lastSnapshotSignature) return;
        lastSnapshotSignature = signature;
        var ownedAudio = snapshot.owns.audio;
        if (lastOwnedAudio && !ownedAudio) pauseTopLevelMedia();
        lastOwnedAudio = ownedAudio;
        var detail = { reason: safeText(reason, 120), snapshot: snapshot };
        subscribers.slice().forEach(function (callback) {
            try { callback(detail); } catch (error) { root.setTimeout(function () { throw error; }, 0); }
        });
        try {
            root.dispatchEvent(new root.CustomEvent('vellum-instance-coordinator-change', { detail: detail }));
            root.dispatchEvent(new root.CustomEvent('vellum-instance-ownership-change', { detail: snapshot }));
        } catch (_) { }
    }

    function sendTransportMessage(kind) {
        if (disposed) return;
        var message = {
            protocol: PROTOCOL,
            version: 1,
            kind: safeText(kind || 'peer', 20),
            senderInstanceId: instanceId,
            sentAt: Date.now(),
            nonce: createId('msg'),
            peer: kind === 'bye' ? null : localPeerSnapshot(Date.now())
        };
        if (channel) {
            try { channel.postMessage(message); } catch (_) { }
            return;
        }
        var store = getStorage();
        if (!store) return;
        try {
            store.setItem(STORAGE_MESSAGE_KEY, JSON.stringify(message));
            store.removeItem(STORAGE_MESSAGE_KEY);
        } catch (_) { }
    }

    function handleTransportMessage(message) {
        if (disposed || !message || message.protocol !== PROTOCOL || Number(message.version) !== 1) return;
        var senderId = safeText(message.senderInstanceId, 100);
        if (!senderId || senderId === instanceId) return;
        if (message.kind === 'bye') {
            peers.delete(senderId);
            notify('peer-left', false);
            return;
        }
        var peer = sanitizePeer(message.peer);
        if (!peer || peer.instanceId !== senderId) return;
        var known = peers.has(senderId);
        peers.set(senderId, peer);
        notify(known ? 'peer-updated' : 'peer-joined', false);
        if (!known || message.kind === 'hello') sendTransportMessage('peer');
    }

    function onStorage(event) {
        if (!event || event.key !== STORAGE_MESSAGE_KEY || !event.newValue) return;
        try { handleTransportMessage(JSON.parse(event.newValue)); } catch (_) { }
    }

    function cleanupStalePeers(at) {
        var timestamp = Math.max(0, Number(at) || Date.now());
        var removed = false;
        peers.forEach(function (peer, peerId) {
            if (peerId === instanceId) return;
            if (timestamp - Math.max(0, Number(peer.lastSeenAt) || 0) <= PEER_TTL_MS) return;
            peers.delete(peerId);
            removed = true;
        });
        if (removed) notify('peer-timeout', false);
        return removed;
    }

    function heartbeat() {
        if (disposed) return;
        refreshContextFromHost(false);
        peers.set(instanceId, localPeerSnapshot(Date.now()));
        cleanupStalePeers(Date.now());
        sendTransportMessage('peer');
        notify('heartbeat', false);
    }

    function setContext(value, reason) {
        value = value && typeof value === 'object' ? value : {};
        var nextUsername = safeText(value.username !== undefined ? value.username : context.username, 100);
        var nextGameName = safeText(value.gameName !== undefined ? value.gameName : context.gameName, 120).toLowerCase();
        var nextKey = buildContextKey(nextUsername, nextGameName);
        if (nextUsername === context.username && nextGameName === context.gameName && nextKey === context.contextKey) return false;
        context = { username: nextUsername, gameName: nextGameName, contextKey: nextKey };
        surfaces.forEach(function (surface) {
            if (!surface.explicitScope) surface.scopeKey = surfaceScopeKey(surface.appId, '');
            surface.updatedAt = Date.now();
        });
        peers.set(instanceId, localPeerSnapshot(Date.now()));
        sendTransportMessage('peer');
        notify(reason || 'context-changed', true);
        return true;
    }

    function refreshContextFromHost(notifyChange) {
        var username = context.username;
        var gameName = context.gameName;
        try {
            if (root.loginManager && typeof root.loginManager.getUsername === 'function') {
                username = safeText(root.loginManager.getUsername(), 100) || username;
            }
            if (root.loginManager && typeof root.loginManager.getActiveGameContext === 'function') {
                var active = root.loginManager.getActiveGameContext() || {};
                if (active.verified === true && active.gameName) gameName = safeText(active.gameName, 120).toLowerCase();
            }
        } catch (_) { }
        var changed = setContext({ username: username, gameName: gameName }, 'host-context-refresh');
        if (changed && notifyChange === false) lastSnapshotSignature = snapshotSignature(getSnapshot());
        return changed;
    }

    function registerSurface(surfaceId, details) {
        var id = safeText(surfaceId, 140);
        if (!id) throw new TypeError('surfaceId is required');
        details = details && typeof details === 'object' ? details : {};
        var current = surfaces.get(id) || {};
        var appId = safeText(details.appId !== undefined ? details.appId : current.appId, 100) || 'app';
        var explicitScope = safeText(details.scopeKey !== undefined ? details.scopeKey : current.explicitScope, 280);
        var surface = {
            surfaceId: id,
            appId: appId,
            label: safeText(details.label !== undefined ? details.label : current.label || appId, 160),
            mode: details.mode === 'popout' ? 'popout' : (details.mode === 'background' ? 'background' : (current.mode || 'embedded')),
            state: safeText(details.state !== undefined ? details.state : current.state || 'active', 40),
            explicitScope: explicitScope,
            scopeKey: surfaceScopeKey(appId, explicitScope),
            localOverlayClaimAt: Math.max(0, Number(details.localOverlayClaimAt !== undefined ? details.localOverlayClaimAt : current.localOverlayClaimAt) || 0),
            startedAt: Math.max(0, Number(current.startedAt) || Date.now()),
            updatedAt: Date.now()
        };
        surfaces.set(id, surface);
        peers.set(instanceId, localPeerSnapshot(Date.now()));
        sendTransportMessage('peer');
        notify('surface-registered', true);
        return surfaceSnapshot(surface);
    }

    function updateSurface(surfaceId, details) {
        if (!surfaces.has(safeText(surfaceId, 140))) return registerSurface(surfaceId, details);
        return registerSurface(surfaceId, details);
    }

    function unregisterSurface(surfaceId, reason) {
        var id = safeText(surfaceId, 140);
        if (!surfaces.has(id)) return false;
        surfaces.delete(id);
        if (audioSurfaceId === id) audioSurfaceId = '';
        peers.set(instanceId, localPeerSnapshot(Date.now()));
        sendTransportMessage('peer');
        notify(reason || 'surface-unregistered', true);
        return true;
    }

    function claimSurface(surfaceId, domain, reason) {
        var id = safeText(surfaceId, 140);
        var surface = surfaces.get(id);
        if (!surface) return false;
        var resource = safeText(domain || 'local-overlay', 40).toLowerCase();
        var timestamp = Date.now();
        if (resource === 'local-overlay') surface.localOverlayClaimAt = timestamp;
        surface.state = 'active';
        surface.updatedAt = timestamp;
        surfaces.set(id, surface);
        if (resource === 'audio') {
            audioClaimAt = timestamp;
            audioSurfaceId = id;
        }
        lastInteractionAt = timestamp;
        peers.set(instanceId, localPeerSnapshot(timestamp));
        sendTransportMessage('peer');
        notify(reason || ('surface-claim-' + resource), true);
        return true;
    }

    function claim(domain, reason, surfaceId) {
        var resource = safeText(domain, 40).toLowerCase();
        if (resource === 'local-overlay') return claimSurface(surfaceId, resource, reason);
        if (resource !== 'audio') return resource === 'background' ? owns('background') : resource === 'reconnect';
        var timestamp = Date.now();
        audioClaimAt = timestamp;
        audioSurfaceId = safeText(surfaceId, 140);
        lastInteractionAt = timestamp;
        peers.set(instanceId, localPeerSnapshot(timestamp));
        sendTransportMessage('peer');
        notify(reason || 'audio-claimed', true);
        return true;
    }

    function reportConnectionStatus(value) {
        connectionStatus = sanitizeConnectionStatus(value);
        peers.set(instanceId, localPeerSnapshot(Date.now()));
        sendTransportMessage('peer');
        notify('connection-status', false);
        return Object.assign({}, connectionStatus);
    }

    function getConnectionTag(baseTag) {
        var base = safeText(baseTag, 70).replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'vellum';
        return (base + ':' + instanceId).slice(0, 140);
    }

    function getOwnership(surfaceId) {
        var id = safeText(surfaceId, 140);
        var surface = id ? getSurface(id) : null;
        return {
            version: VERSION,
            hostInstanceId: instanceId,
            deviceId: deviceId,
            contextKey: context.contextKey,
            surfaceId: id,
            surfaceMode: surface ? surface.mode : '',
            owners: {
                audio: getOwner('audio'),
                background: getOwner('background'),
                reconnect: instanceId,
                localOverlay: id ? getOwner('local-overlay', id) : ''
            },
            owns: {
                audio: owns('audio'),
                background: owns('background'),
                reconnect: true,
                localOverlay: id ? owns('local-overlay', id) : false
            },
            transport: {
                policy: 'per-main-instance',
                physicalConnectionOwner: instanceId,
                popoutsUseHostConnection: true,
                sharedAcrossMainInstances: false
            }
        };
    }

    function getSnapshot() {
        var at = Date.now();
        computeOwners(at);
        var records = allPeerRecords(at).sort(compareStable);
        var allSurfaces = flattenSurfaces(records, at).map(function (surface) {
            return Object.assign({}, surface, {
                ownerSurfaceId: electSurfaceOwner(records, surface.scopeKey, at)
            });
        }).sort(function (left, right) {
            return safeText(left.surfaceId, 140).localeCompare(safeText(right.surfaceId, 140));
        });
        return {
            version: VERSION,
            protocol: PROTOCOL,
            capturedAt: at,
            channel: channel ? CHANNEL_NAME : 'localStorage-fallback',
            local: localPeerSnapshot(at),
            owners: {
                audio: owners.audio,
                background: owners.background,
                reconnect: instanceId
            },
            owns: {
                audio: owners.audio === instanceId,
                background: owners.background === instanceId,
                reconnect: true
            },
            peers: records,
            surfaces: allSurfaces,
            connections: records.map(function (peer) {
                return {
                    ownerInstanceId: peer.instanceId,
                    contextKey: peer.contextKey,
                    status: peer.connection
                };
            }),
            transport: {
                policy: 'per-main-instance',
                mainInstanceConnections: records.length,
                popoutsUseHostConnection: true,
                sharedAcrossMainInstances: false
            }
        };
    }

    function subscribe(callback) {
        if (typeof callback !== 'function') throw new TypeError('subscriber must be a function');
        subscribers.push(callback);
        return function () {
            subscribers = subscribers.filter(function (item) { return item !== callback; });
        };
    }

    function noteInteraction() {
        lastInteractionAt = Date.now();
        peers.set(instanceId, localPeerSnapshot(lastInteractionAt));
        sendTransportMessage('peer');
        notify('interaction', false);
    }

    function handleTopLevelMediaPlay(event) {
        var media = event && event.target;
        if (!media || !media.tagName || !/^(AUDIO|VIDEO)$/i.test(media.tagName)) return;
        try { media.setAttribute('data-vellum-audio-owner', instanceId); } catch (_) { }
        claim('audio', 'top-level-media-play', 'host-media');
    }

    function handleActiveGameRestored(event) {
        var detail = event && event.detail || {};
        setContext({ username: detail.username, gameName: detail.gameName }, 'active-game-restored');
    }

    function handleActiveGameCleared(event) {
        var detail = event && event.detail || {};
        setContext({ username: detail.username !== undefined ? detail.username : context.username, gameName: '' }, 'active-game-cleared');
    }

    function handleLoginStateChanged(event) {
        var detail = event && event.detail || {};
        var username = detail.username || detail.userId || detail.login || '';
        if (username) setContext({ username: username, gameName: context.gameName }, 'login-state-changed');
        else refreshContextFromHost(true);
    }

    function handlePageHide(event) {
        // A persisted page is frozen in the back/forward cache. Peers will let
        // its lease expire, and pageshow restores it without destroying state.
        if (event && event.persisted) return;
        dispose('pagehide');
    }

    function handlePageShow(event) {
        if (!disposed && event && event.persisted) heartbeat();
    }

    function handleBeforeUnload() {
        dispose('beforeunload');
    }

    function dispose(reason) {
        if (disposed) return;
        sendTransportMessage('bye');
        disposed = true;
        if (heartbeatHandle && typeof heartbeatHandle.dispose === 'function') heartbeatHandle.dispose(reason || 'coordinator-disposed');
        heartbeatHandle = null;
        if (fallbackTimer !== null) root.clearInterval(fallbackTimer);
        fallbackTimer = null;
        if (channel) {
            try { channel.close(); } catch (_) { }
        }
        channel = null;
        root.removeEventListener('storage', onStorage);
        root.removeEventListener('focus', noteInteraction);
        root.removeEventListener('pointerdown', noteInteraction, true);
        root.removeEventListener('keydown', noteInteraction, true);
        root.removeEventListener('vellumosActiveGameRestored', handleActiveGameRestored);
        root.removeEventListener('vellumosActiveGameCleared', handleActiveGameCleared);
        root.removeEventListener('loginStateChanged', handleLoginStateChanged);
        root.removeEventListener('pagehide', handlePageHide);
        root.removeEventListener('pageshow', handlePageShow);
        root.removeEventListener('beforeunload', handleBeforeUnload);
        if (root.document) {
            root.document.removeEventListener('visibilitychange', heartbeat);
            root.document.removeEventListener('play', handleTopLevelMediaPlay, true);
        }
        if (lifecycleScope && typeof lifecycleScope.dispose === 'function') lifecycleScope.dispose(reason || 'coordinator-disposed');
        subscribers = [];
    }

    try {
        if (typeof root.BroadcastChannel === 'function') {
            channel = new root.BroadcastChannel(CHANNEL_NAME);
            channel.onmessage = function (event) { handleTransportMessage(event && event.data); };
            if (lifecycleScope && typeof lifecycleScope.closable === 'function') {
                lifecycleScope.closable(channel, 'channel', { label: 'VellumOS instance coordinator channel' });
            }
        }
    } catch (_) {
        channel = null;
    }

    root.addEventListener('storage', onStorage);
    root.addEventListener('focus', noteInteraction);
    root.addEventListener('pointerdown', noteInteraction, true);
    root.addEventListener('keydown', noteInteraction, true);
    root.addEventListener('vellumosActiveGameRestored', handleActiveGameRestored);
    root.addEventListener('vellumosActiveGameCleared', handleActiveGameCleared);
    root.addEventListener('loginStateChanged', handleLoginStateChanged);
    root.addEventListener('pagehide', handlePageHide);
    root.addEventListener('pageshow', handlePageShow);
    root.addEventListener('beforeunload', handleBeforeUnload);
    if (root.document) {
        root.document.addEventListener('visibilitychange', heartbeat);
        root.document.addEventListener('play', handleTopLevelMediaPlay, true);
    }

    peers.set(instanceId, localPeerSnapshot(Date.now()));
    computeOwners(Date.now());

    root.VellumInstanceCoordinator = {
        version: VERSION,
        protocol: PROTOCOL,
        getInstanceId: function () { return instanceId; },
        getDeviceId: function () { return deviceId; },
        getContext: function () { return Object.assign({}, context); },
        setContext: setContext,
        getConnectionTag: getConnectionTag,
        reportConnectionStatus: reportConnectionStatus,
        registerSurface: registerSurface,
        updateSurface: updateSurface,
        unregisterSurface: unregisterSurface,
        claimSurface: claimSurface,
        claim: claim,
        owns: owns,
        getOwner: getOwner,
        getOwnership: getOwnership,
        getSnapshot: getSnapshot,
        subscribe: subscribe,
        dispose: dispose,
        __test: {
            buildContextKey: buildContextKey,
            sanitizePeer: sanitizePeer,
            electAudioOwner: electAudioOwner,
            electBackgroundOwner: electBackgroundOwner,
            electSurfaceOwner: electSurfaceOwner,
            peerTtlMs: PEER_TTL_MS,
            heartbeat: heartbeat,
            handleTransportMessage: handleTransportMessage
        }
    };

    if (lifecycleScope && typeof lifecycleScope.interval === 'function') {
        heartbeatHandle = lifecycleScope.interval(heartbeat, HEARTBEAT_MS, {
            label: 'Instance coordinator heartbeat',
            policy: 'keep'
        });
    } else {
        fallbackTimer = root.setInterval(heartbeat, HEARTBEAT_MS);
    }
    refreshContextFromHost(false);
    sendTransportMessage('hello');
    notify('startup', true);
})(typeof window !== 'undefined' ? window : this);
