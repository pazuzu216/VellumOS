(function (root) {
    'use strict';

    if (!root || root.VellumSessionContext) return;

    var STORAGE_KEY = 'vellum.session-context.v1';
    var SCHEMA = 'vellum-session-context.v1';
    var lastEpoch = readLastEpoch();
    var activeController = null;
    var state = {
        schema: SCHEMA,
        sessionEpoch: lastEpoch,
        status: 'idle',
        phase: 'idle',
        activeGameName: '',
        roomId: '',
        targetGameName: '',
        targetRoomId: '',
        operationId: '',
        startedAt: 0,
        updatedAt: Date.now(),
        error: ''
    };

    function clone(value) {
        try {
            return JSON.parse(JSON.stringify(value));
        } catch (e) {
            return null;
        }
    }

    function readLastEpoch() {
        try {
            var parsed = JSON.parse(root.sessionStorage.getItem(STORAGE_KEY) || 'null');
            var stored = Number(parsed && parsed.sessionEpoch || 0);
            return Number.isSafeInteger(stored) && stored > 0 ? stored : 0;
        } catch (e) {
            return 0;
        }
    }

    function nextEpoch() {
        var now = Date.now();
        lastEpoch = Math.max(now, lastEpoch + 1);
        return lastEpoch;
    }

    function normalizeEpoch(value) {
        var epoch = Number(value);
        return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : 0;
    }

    function staleEpochError(expected) {
        var error = new Error('Session switch was superseded by a newer request.');
        error.code = 'STALE_SESSION_EPOCH';
        error.sessionEpoch = normalizeEpoch(expected);
        error.currentSessionEpoch = normalizeEpoch(state.sessionEpoch);
        return error;
    }

    function persist() {
        state.updatedAt = Date.now();
        try {
            root.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        } catch (e) { }
    }

    function postToApps(payload) {
        if (typeof root.broadcastVellumSessionContextToApps === 'function') {
            try {
                root.broadcastVellumSessionContextToApps(payload);
                return;
            } catch (e) { }
        }
        if (!root.document || typeof root.document.querySelectorAll !== 'function') return;
        var frames = root.document.querySelectorAll('iframe');
        for (var i = 0; i < frames.length; i += 1) {
            try {
                if (frames[i].contentWindow) frames[i].contentWindow.postMessage(payload, '*');
            } catch (e) { }
        }
    }

    function publish(eventName) {
        var snapshot = clone(state);
        try {
            root.dispatchEvent(new root.CustomEvent(eventName, { detail: snapshot }));
        } catch (e) { }
        postToApps(Object.assign({ type: 'coc-host-session-context' }, snapshot || {}));
        return snapshot;
    }

    function assertCurrent(sessionEpoch) {
        var expected = normalizeEpoch(sessionEpoch);
        if (!expected || expected !== normalizeEpoch(state.sessionEpoch) || state.status === 'superseded') {
            throw staleEpochError(expected);
        }
        return true;
    }

    function begin(options) {
        var opts = options || {};
        if (activeController) {
            try { activeController.abort(); } catch (e) { }
        }
        activeController = typeof root.AbortController === 'function'
            ? new root.AbortController()
            : null;
        var sessionEpoch = nextEpoch();
        state = {
            schema: SCHEMA,
            sessionEpoch: sessionEpoch,
            status: 'preparing',
            phase: 'begin',
            activeGameName: String(opts.activeGameName || state.activeGameName || '').trim().toLowerCase(),
            roomId: String(opts.roomId || state.roomId || '').trim(),
            targetGameName: String(opts.targetGameName || '').trim().toLowerCase(),
            targetRoomId: String(opts.targetRoomId || '').trim(),
            operationId: String(opts.operationId || '').trim(),
            startedAt: Date.now(),
            updatedAt: Date.now(),
            error: ''
        };
        persist();
        publish('vellumosSessionWillChange');
        return {
            sessionEpoch: sessionEpoch,
            signal: activeController && activeController.signal || null,
            snapshot: clone(state)
        };
    }

    function setPhase(sessionEpoch, phase, details) {
        assertCurrent(sessionEpoch);
        var info = details || {};
        state.phase = String(phase || state.phase || '').trim();
        if (info.operationId !== undefined) state.operationId = String(info.operationId || '').trim();
        if (info.targetRoomId !== undefined) state.targetRoomId = String(info.targetRoomId || '').trim();
        persist();
        return publish('vellumosSessionChangeProgress');
    }

    function beginCommit(sessionEpoch) {
        assertCurrent(sessionEpoch);
        state.status = 'committing';
        state.phase = 'commit';
        persist();
        return publish('vellumosSessionWillCommit');
    }

    function commit(sessionEpoch, details) {
        assertCurrent(sessionEpoch);
        var info = details || {};
        state.status = 'committed';
        state.phase = 'complete';
        state.activeGameName = String(info.activeGameName || state.targetGameName || '').trim().toLowerCase();
        state.roomId = String(info.roomId || state.targetRoomId || state.roomId || '').trim();
        state.targetGameName = state.activeGameName;
        state.targetRoomId = state.roomId;
        state.error = '';
        persist();
        var snapshot = publish('vellumosSessionChanged');
        activeController = null;
        return snapshot;
    }

    function abort(sessionEpoch, error) {
        var expected = normalizeEpoch(sessionEpoch);
        if (!expected || expected !== normalizeEpoch(state.sessionEpoch)) return false;
        state.status = error && error.code === 'STALE_SESSION_EPOCH' ? 'superseded' : 'failed';
        state.phase = state.status;
        state.error = String(error && error.message || error || 'Session switch failed');
        persist();
        publish('vellumosSessionChangeFailed');
        if (activeController) {
            try { activeController.abort(); } catch (e) { }
        }
        activeController = null;
        return true;
    }

    function isCurrent(sessionEpoch) {
        var expected = normalizeEpoch(sessionEpoch);
        return !!expected && expected === normalizeEpoch(state.sessionEpoch) && state.status !== 'superseded';
    }

    function getSnapshot() {
        return clone(state);
    }

    function getSessionEpoch() {
        return normalizeEpoch(state.sessionEpoch);
    }

    function adoptCommittedContext(details) {
        var info = details || {};
        if (state.status === 'preparing' || state.status === 'committing') return getSnapshot();
        state.activeGameName = String(info.activeGameName || state.activeGameName || '').trim().toLowerCase();
        state.roomId = String(info.roomId || state.roomId || '').trim();
        state.targetGameName = state.activeGameName;
        state.targetRoomId = state.roomId;
        persist();
        return getSnapshot();
    }

    function makeError(code, message, details) {
        var error = new Error(String(message || code || 'Session switch failed.'));
        error.code = String(code || 'SESSION_SWITCH_FAILED');
        if (details && typeof details === 'object') {
            Object.keys(details).forEach(function (key) {
                error[key] = details[key];
            });
        }
        return error;
    }

    function parseGameInfo(text) {
        var result = {};
        String(text || '').split('|').forEach(function (part) {
            var separator = part.indexOf('=');
            if (separator <= 0) return;
            result[part.slice(0, separator).trim().toLowerCase()] = part.slice(separator + 1).trim();
        });
        return result;
    }

    function getRoomTarget(sheetUrl) {
        var url = null;
        try {
            url = new URL(String(sheetUrl || ''), root.location.href);
        } catch (e) {
            return null;
        }
        var roomId = String(url.searchParams.get('room') || '').trim();
        var manifestUrl = String(
            url.searchParams.get('room_manifest') ||
            url.searchParams.get('roomManifest') ||
            url.searchParams.get('room-manifest') ||
            ''
        ).trim();
        return roomId || manifestUrl ? { roomId: roomId, manifestUrl: manifestUrl } : null;
    }

    function normalizeRoomManifestIdentity(url) {
        var value = String(url || '').trim();
        if (!value) return '';
        try {
            var parsed = new URL(value, root.location.href);
            parsed.hash = '';
            ['_vellumos_manifest_ts', '_vellumos_cache_bust', '_t', '_', 'cb', 'cacheBust', 'cache_bust']
                .forEach(function (key) { parsed.searchParams.delete(key); });
            parsed.pathname = parsed.pathname.replace(/\/+$/, '');
            return parsed.toString().replace(/\/+$/, '').toLowerCase();
        } catch (e) {
            return value.replace(/^\.\//, '').replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
        }
    }

    function roomMatchesManifest(room, manifestUrl) {
        if (!room || !manifestUrl) return false;
        var integrity = room.integrity && typeof room.integrity === 'object' ? room.integrity : {};
        var target = normalizeRoomManifestIdentity(manifestUrl);
        return [room.sourceManifestUrl, room.manifestUrl, integrity.manifestUrl, integrity.sourceManifestUrl]
            .some(function (candidate) {
                return normalizeRoomManifestIdentity(candidate) === target;
            });
    }

    function getInstalledRoom(target) {
        if (!root.rooms) return null;
        if (target.roomId && typeof root.rooms.get === 'function') {
            var direct = root.rooms.get(target.roomId);
            if (direct) return direct;
        }
        if (!target.manifestUrl || typeof root.rooms.list !== 'function') return null;
        var installed = root.rooms.list() || [];
        for (var index = 0; index < installed.length; index += 1) {
            if (roomMatchesManifest(installed[index], target.manifestUrl)) return installed[index];
        }
        return null;
    }

    function getLoginUsername(options) {
        try {
            if (root.loginManager && typeof root.loginManager.getUsername === 'function') {
                var login = String(root.loginManager.getUsername() || '').trim();
                if (login) return login;
            }
        } catch (e) { }
        return String(options && options.loginUsername || '').trim();
    }

    function combineSignals(signals) {
        var active = (signals || []).filter(function (signal) { return !!signal; });
        if (!active.length || typeof root.AbortController !== 'function') return active[0] || null;
        var controller = new root.AbortController();
        active.forEach(function (signal) {
            if (signal.aborted) {
                controller.abort();
                return;
            }
            if (typeof signal.addEventListener === 'function') {
                signal.addEventListener('abort', function () { controller.abort(); }, { once: true });
            }
        });
        return controller.signal;
    }

    function assertTransaction(context, operationContext) {
        assertCurrent(context.sessionEpoch);
        if (context.signal && context.signal.aborted) throw staleEpochError(context.sessionEpoch);
        if (operationContext && typeof operationContext.throwIfCancelled === 'function') {
            operationContext.throwIfCancelled();
        }
    }

    function updateTransactionPhase(context, operationContext, phase, progress, message) {
        assertTransaction(context, operationContext);
        setPhase(context.sessionEpoch, phase, {
            operationId: operationContext && operationContext.operationId || state.operationId
        });
        if (operationContext && typeof operationContext.setPhase === 'function') {
            operationContext.setPhase(phase, progress, message || '');
        }
    }

    function getJourneyId() {
        try {
            return String(root.loginManager && root.loginManager.getJourneyId && root.loginManager.getJourneyId() || '').trim();
        } catch (e) {
            return '';
        }
    }

    function reportJourney(stage, details) {
        try {
            if (root.loginManager && typeof root.loginManager.reportJourneyEvent === 'function') {
                void root.loginManager.reportJourneyEvent(stage, details || {});
            }
        } catch (e) { }
    }

    async function sendGameCommand(command, gameName, context, options, operationContext, commandOptions) {
        assertTransaction(context, operationContext);
        var username = getLoginUsername(options);
        if (!username) throw makeError('LOGIN_REQUIRED', 'VellumOS login is required.');
        var query = new URLSearchParams();
        query.set('kom', command);
        query.set('navn', username);
        query.set('system', 'generelt');
        query.set('browsertag', String(options.browserTag || 'vellum-session'));
        query.set('sessionEpoch', String(context.sessionEpoch));
        query.set('operationId', String(operationContext && operationContext.operationId || state.operationId || ''));
        query.set('tid', String(Date.now()));
        if (gameName) query.set('name', String(gameName));
        var commandOpts = commandOptions || {};
        if (commandOpts.sessionPhase) query.set('sessionPhase', String(commandOpts.sessionPhase));
        var journeyId = getJourneyId();
        var response = await root.fetch('/terning.html?' + query.toString(), {
            method: 'POST',
            credentials: 'include',
            cache: 'no-store',
            headers: Object.assign({ 'X-TSim-Request': '1' }, journeyId ? { 'X-TSim-Journey-Id': journeyId } : {}),
            signal: combineSignals([
                context.signal,
                operationContext && operationContext.signal
            ])
        });
        var text = await response.text();
        assertTransaction(context, operationContext);
        if (!response.ok) {
            throw makeError(
                response.status === 409 ? 'STALE_SESSION_EPOCH' : 'GAME_COMMAND_FAILED',
                text || ('Game command failed with HTTP ' + response.status),
                { status: response.status, command: command }
            );
        }
        return { response: response, text: text };
    }

    async function sendCleanupGameCommand(command, gameName, context, options, sessionPhase, operationId) {
        var username = getLoginUsername(options);
        if (!username) return false;
        var query = new URLSearchParams();
        query.set('kom', command);
        query.set('navn', username);
        query.set('system', 'generelt');
        query.set('browsertag', String(options.browserTag || 'vellum-session'));
        query.set('sessionEpoch', String(context.sessionEpoch));
        query.set('sessionPhase', String(sessionPhase || 'abort'));
        query.set('operationId', String(operationId || state.operationId || ''));
        query.set('tid', String(Date.now()));
        if (gameName) query.set('name', String(gameName));
        var controller = typeof root.AbortController === 'function' ? new root.AbortController() : null;
        var scheduleTimeout = typeof root.setTimeout === 'function'
            ? root.setTimeout.bind(root)
            : (typeof setTimeout === 'function' ? setTimeout : null);
        var cancelTimeout = typeof root.clearTimeout === 'function'
            ? root.clearTimeout.bind(root)
            : (typeof clearTimeout === 'function' ? clearTimeout : null);
        var timeout = scheduleTimeout && scheduleTimeout(function () {
            try { if (controller) controller.abort(); } catch (e) { }
        }, 5000);
        try {
            var journeyId = getJourneyId();
            var response = await root.fetch('/terning.html?' + query.toString(), {
                method: 'POST',
                credentials: 'include',
                cache: 'no-store',
                headers: Object.assign({ 'X-TSim-Request': '1' }, journeyId ? { 'X-TSim-Journey-Id': journeyId } : {}),
                signal: controller && controller.signal || undefined
            });
            return response.ok || response.status === 409;
        } catch (e) {
            return false;
        } finally {
            if (cancelTimeout && timeout) cancelTimeout(timeout);
        }
    }

    async function verifyServerGame(gameName, context, options, operationContext) {
        var result = await sendGameCommand('GAMEINFO', '', context, options, operationContext);
        var info = parseGameInfo(result.text);
        var actualGameName = String(info.name || '').trim().toLowerCase();
        var serverEpoch = normalizeEpoch(info.sessionepoch);
        var serverSource = String(info.sessionsource || '').trim();
        var expectedSource = String(options && options.browserTag || '').trim();
        if (actualGameName !== String(gameName || '').trim().toLowerCase()) {
            throw makeError('TSIM_ACTIVE_GAME_MISMATCH', 'TSim confirmed a different active game.');
        }
        if (serverEpoch && serverEpoch !== context.sessionEpoch) {
            throw staleEpochError(context.sessionEpoch);
        }
        if (serverSource && expectedSource && serverSource !== expectedSource) {
            throw staleEpochError(context.sessionEpoch);
        }
        return info;
    }

    async function prepareRoom(target, context, operationContext) {
        if (!target) return null;
        if (!root.rooms) throw makeError('ROOMS_API_UNAVAILABLE', 'VellumOS rooms API is unavailable.');
        var room = getInstalledRoom(target);
        if (!room && target.roomId && typeof root.rooms.getAsync === 'function') {
            room = await root.rooms.getAsync(target.roomId);
            assertTransaction(context, operationContext);
        }
        if (!room && typeof root.rooms.resolveInitialRoom === 'function') {
            room = await root.rooms.resolveInitialRoom({
                roomId: target.roomId || '',
                roomManifestUrl: target.manifestUrl || '',
                manifestUrl: target.manifestUrl || '',
                readFromUrl: false,
                tryManifestInstall: true,
                tryCatalogInstall: true,
                promptManifestInstall: false,
                promptCatalogInstall: false,
                autoInstallRequired: true,
                preferInstalledManifest: true,
                silentWarning: false,
                deferApply: true,
                sessionEpoch: context.sessionEpoch,
                operationContext: operationContext || null,
                operationId: operationContext && operationContext.operationId || ''
            });
            assertTransaction(context, operationContext);
        }
        var resolvedId = String(room && room.id || '').trim();
        if (!resolvedId) throw makeError('ROOM_NOT_RESOLVED', 'The requested room could not be resolved.');
        if (target.roomId && resolvedId.toLowerCase() !== target.roomId.toLowerCase()) {
            throw makeError('ROOM_TARGET_MISMATCH', 'A different room was resolved than the one requested.');
        }
        return room;
    }

    function openExternalSheet(sheetUrl) {
        var url = String(sheetUrl || '').trim();
        if (!url) return false;
        try {
            if (typeof root.openWebBrowserUrl === 'function') {
                root.openWebBrowserUrl(url);
                return true;
            }
            root.open(url, '_blank', 'noopener');
            return true;
        } catch (e) {
            return false;
        }
    }

    async function rollbackServer(previousGameName, targetGameName, serverCommitted, context, options, operationId) {
        // sessionPhase: 'abort' always uses the independent cleanup request above.
        await sendCleanupGameCommand('GAMEENTER', targetGameName, context, options, 'abort', operationId);
        await sendCleanupGameCommand(
            previousGameName ? 'GAMEENTER' : 'GAMEEXIT',
            previousGameName || '',
            context,
            options,
            'rollback',
            operationId
        );
    }

    async function rollbackHost(previous, context) {
        if (!isCurrent(context.sessionEpoch)) return;
        try {
            if (previous.roomId && root.rooms && typeof root.rooms.apply === 'function' &&
                String(root.rooms.getActiveId && root.rooms.getActiveId() || '') !== previous.roomId) {
                await root.rooms.apply(previous.roomId, {
                    fullReload: false,
                    persistCurrentBeforeSwitch: false,
                    showProgress: false,
                    forceAppRepair: false,
                    deferPublish: true,
                    sessionEpoch: context.sessionEpoch,
                    source: 'game-session-rollback'
                });
            }
        } catch (e) { }
        if (!isCurrent(context.sessionEpoch)) return;
        try {
            if (root.loginManager && typeof root.loginManager.setActiveGameContext === 'function') {
                root.loginManager.setActiveGameContext(previous.gameName || '', {
                    source: 'game-session-rollback',
                    reason: 'atomic-session-switch-failed',
                    sessionEpoch: context.sessionEpoch
                });
            }
        } catch (e2) { }
        try {
            if (previous.roomId && root.rooms && typeof root.rooms.publishApplied === 'function') {
                root.rooms.publishApplied(previous.roomId, {
                    source: 'game-session-rollback',
                    sessionEpoch: context.sessionEpoch
                });
            }
        } catch (e3) { }
    }

    async function executeGameSessionSwitch(options, context, operationContext) {
        var opts = options || {};
        var gameName = String(opts.gameName || '').trim().toLowerCase();
        if (!gameName) throw makeError('GAME_NAME_REQUIRED', 'Game name is required.');
        var target = opts.openSheet === true ? getRoomTarget(opts.sheetUrl) : null;
        var previous = {
            gameName: String(opts.previousGameName || '').trim().toLowerCase(),
            roomId: String(opts.previousRoomId || '').trim()
        };
        var room = null;
        var serverInfo = null;
        var hostCommitStarted = false;
        var transactionCommitted = false;
        var serverCommitted = false;
        var didApplyRoom = false;
        try {
            updateTransactionPhase(context, operationContext, 'Preparing game', 15, gameName);
            await sendGameCommand('GAMEENTER', gameName, context, opts, operationContext, {
                sessionPhase: 'prepare'
            });

            if (target) {
                updateTransactionPhase(context, operationContext, 'Preparing room', 42, target.roomId || target.manifestUrl);
                room = await prepareRoom(target, context, operationContext);
                reportJourney('room-ready', {
                    outcome: 'ok',
                    operationId: operationContext && operationContext.operationId || '',
                    sessionEpoch: context.sessionEpoch
                });
            }

            beginCommit(context.sessionEpoch);
            hostCommitStarted = true;
            if (
                room &&
                (!root.rooms || typeof root.rooms.getActiveId !== 'function' || String(root.rooms.getActiveId() || '') !== String(room.id || ''))
            ) {
                updateTransactionPhase(context, operationContext, 'Activating room', 70, String(room.name || room.id || ''));
                await root.rooms.apply(room.id, {
                    fullReload: false,
                    persistCurrentBeforeSwitch: true,
                    showProgress: false,
                    autoInstallRequired: true,
                    deferPublish: true,
                    sessionEpoch: context.sessionEpoch,
                    operationContext: operationContext || null,
                    source: 'game-session-transaction'
                });
                assertTransaction(context, operationContext);
                didApplyRoom = true;
            } else if (
                !room &&
                previous.roomId &&
                root.rooms &&
                typeof root.rooms.getActiveId === 'function' &&
                String(root.rooms.getActiveId() || '') !== previous.roomId
            ) {
                updateTransactionPhase(context, operationContext, 'Restoring committed room', 70, previous.roomId);
                await root.rooms.apply(previous.roomId, {
                    fullReload: false,
                    persistCurrentBeforeSwitch: false,
                    showProgress: false,
                    forceAppRepair: false,
                    deferPublish: true,
                    sessionEpoch: context.sessionEpoch,
                    operationContext: operationContext || null,
                    source: 'game-session-transaction-recovery'
                });
                assertTransaction(context, operationContext);
            }

            updateTransactionPhase(context, operationContext, 'Committing game', 86, gameName);
            await sendGameCommand('GAMEENTER', gameName, context, opts, operationContext, {
                sessionPhase: 'commit'
            });
            serverCommitted = true;
            if (!root.loginManager || typeof root.loginManager.setActiveGameContext !== 'function') {
                throw makeError('LOGIN_CONTEXT_API_UNAVAILABLE', 'VellumOS login context API is unavailable.');
            }
            root.loginManager.setActiveGameContext(gameName, {
                source: 'game-session-transaction',
                reason: 'atomic-game-room-switch',
                transport: 'server-read',
                sessionEpoch: context.sessionEpoch,
                deferPublish: true
            });
            assertTransaction(context, operationContext);
            updateTransactionPhase(context, operationContext, 'Verifying game context', 92, gameName);
            serverInfo = await verifyServerGame(gameName, context, opts, operationContext);
            assertTransaction(context, operationContext);

            var roomId = room && String(room.id || '') || previous.roomId;
            if (operationContext && typeof operationContext.setPhase === 'function') {
                operationContext.setPhase('Committing session', 96, gameName);
            }
            commit(context.sessionEpoch, {
                activeGameName: gameName,
                roomId: roomId
            });
            transactionCommitted = true;

            try {
                root.loginManager.publishActiveGameContext(gameName, {
                    source: 'game-session-transaction',
                    reason: 'atomic-game-room-switch',
                    transport: 'server-read',
                    gm: serverInfo.gm || '',
                    system: serverInfo.system || '',
                    sessionEpoch: context.sessionEpoch
                });
            } catch (publishGameError) { }
            if (room && didApplyRoom && root.rooms && typeof root.rooms.publishApplied === 'function') {
                try {
                    root.rooms.publishApplied(room, {
                        source: 'game-session-transaction',
                        sessionEpoch: context.sessionEpoch
                    });
                } catch (publishRoomError) { }
            }
            if (opts.openSheet === true && !target) openExternalSheet(opts.sheetUrl);
            return {
                success: true,
                gameName: gameName,
                roomId: roomId,
                roomApplied: didApplyRoom,
                openedUrl: opts.openSheet === true && !target,
                sessionEpoch: context.sessionEpoch,
                operationId: operationContext && operationContext.operationId || ''
            };
        } catch (error) {
            if (!transactionCommitted && isCurrent(context.sessionEpoch)) {
                await rollbackServer(previous.gameName, gameName, serverCommitted, context, opts, operationContext && operationContext.operationId || '');
                if (hostCommitStarted) await rollbackHost(previous, context);
                abort(context.sessionEpoch, error);
            }
            reportJourney('failed', {
                outcome: error && (error.code === 'OPERATION_TIMEOUT' || error.code === 'OPERATION_DEADLINE_EXCEEDED') ? 'timeout' : 'failed',
                operationId: operationContext && operationContext.operationId || '',
                sessionEpoch: context.sessionEpoch,
                code: error && error.code || 'GAME_SWITCH_FAILED',
                detail: error && error.message || String(error || '')
            });
            throw error;
        }
    }

    function switchGameSession(options) {
        var opts = options || {};
        var committedSnapshot = getSnapshot() || {};
        var activeGameState = root.loginManager && typeof root.loginManager.getActiveGameState === 'function'
            ? root.loginManager.getActiveGameState()
            : null;
        var previousGameName = String(
            opts.previousGameName ||
            committedSnapshot.activeGameName ||
            activeGameState && activeGameState.gameName ||
            ''
        ).trim().toLowerCase();
        var previousRoomId = String(
            opts.previousRoomId ||
            committedSnapshot.roomId ||
            root.rooms && typeof root.rooms.getActiveId === 'function' && root.rooms.getActiveId() ||
            ''
        ).trim();
        var roomTarget = opts.openSheet === true ? getRoomTarget(opts.sheetUrl) : null;
        var context = begin({
            activeGameName: previousGameName,
            roomId: previousRoomId,
            targetGameName: opts.gameName,
            targetRoomId: roomTarget && roomTarget.roomId || ''
        });
        var executionOptions = Object.assign({}, opts, {
            previousGameName: previousGameName,
            previousRoomId: previousRoomId
        });
        if (root.TSimOperations && typeof root.TSimOperations.run === 'function') {
            var handle = root.TSimOperations.run({
                kind: 'game-session-switch',
                label: 'Enter game',
                timeoutMs: 90000,
                maxAttempts: 1,
                metadata: {
                    gameName: String(opts.gameName || '').trim().toLowerCase(),
                    roomId: roomTarget && roomTarget.roomId || '',
                    sessionEpoch: context.sessionEpoch
                }
            }, function (operationContext) {
                setPhase(context.sessionEpoch, 'queued', { operationId: operationContext.operationId });
                return executeGameSessionSwitch(executionOptions, context, operationContext);
            });
            return handle.promise.catch(function (error) {
                if (isCurrent(context.sessionEpoch)) abort(context.sessionEpoch, error);
                void rollbackServer(
                    previousGameName,
                    String(opts.gameName || '').trim().toLowerCase(),
                    false,
                    context,
                    executionOptions,
                    handle.operationId
                );
                reportJourney('failed', {
                    outcome: error && (error.code === 'OPERATION_TIMEOUT' || error.code === 'OPERATION_DEADLINE_EXCEEDED') ? 'timeout' : 'failed',
                    operationId: handle.operationId,
                    sessionEpoch: context.sessionEpoch,
                    code: error && error.code || 'GAME_SWITCH_FAILED',
                    detail: error && error.message || String(error || '')
                });
                throw error;
            });
        }
        var fallbackOperationId = 'game-session-' + context.sessionEpoch;
        setPhase(context.sessionEpoch, 'queued', { operationId: fallbackOperationId });
        var fallbackContext = {
            operationId: fallbackOperationId,
            signal: context.signal,
            setPhase: function () { },
            throwIfCancelled: function () {
                if (context.signal && context.signal.aborted) throw makeError('OPERATION_CANCELLED', 'Enter game was cancelled.');
            }
        };
        var fallbackExecution = executeGameSessionSwitch(executionOptions, context, fallbackContext);
        var scheduleTimeout = typeof root.setTimeout === 'function'
            ? root.setTimeout.bind(root)
            : (typeof setTimeout === 'function' ? setTimeout : null);
        var cancelTimeout = typeof root.clearTimeout === 'function'
            ? root.clearTimeout.bind(root)
            : (typeof clearTimeout === 'function' ? clearTimeout : null);
        if (!scheduleTimeout) return fallbackExecution;
        return new Promise(function (resolve, reject) {
            var settled = false;
            var timeout = scheduleTimeout(function () {
                if (settled) return;
                settled = true;
                var error = makeError('OPERATION_TIMEOUT', 'Enter game timed out after 90 seconds.');
                abort(context.sessionEpoch, error);
                void rollbackServer(previousGameName, String(opts.gameName || '').trim().toLowerCase(), false, context, executionOptions, fallbackOperationId);
                reportJourney('failed', {
                    outcome: 'timeout',
                    operationId: fallbackOperationId,
                    sessionEpoch: context.sessionEpoch,
                    code: error.code,
                    detail: error.message
                });
                reject(error);
            }, 90000);
            fallbackExecution.then(function (result) {
                if (settled) return;
                settled = true;
                if (cancelTimeout) cancelTimeout(timeout);
                resolve(result);
            }, function (error) {
                if (settled) return;
                settled = true;
                if (cancelTimeout) cancelTimeout(timeout);
                reject(error);
            });
        });
    }

    root.VellumSessionContext = Object.freeze({
        schema: SCHEMA,
        begin: begin,
        setPhase: setPhase,
        beginCommit: beginCommit,
        commit: commit,
        abort: abort,
        assertCurrent: assertCurrent,
        isCurrent: isCurrent,
        getSnapshot: getSnapshot,
        getSessionEpoch: getSessionEpoch,
        adoptCommittedContext: adoptCommittedContext,
        switchGameSession: switchGameSession
    });
})(typeof window !== 'undefined' ? window : globalThis);
