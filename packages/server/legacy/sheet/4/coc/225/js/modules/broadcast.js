// ===== BROADCAST MODULE =====
// Handles broadcast mode settings and server communication for keeper roll visibility
// Extracted from initiative.js for better code organization

(function() {
    'use strict';

    // ========================================
    // STATE VARIABLES
    // ========================================

    let broadcastMode = 'off';           // 'off' | 'keeper_all' | 'all_all' | 'select' | 'manual'
    let broadcastFromUsers = new Set();  // Selected FROM users (for select mode)
    let broadcastToUsers = new Set();    // Selected TO users (for select mode)
    let broadcastManualFrom = '';        // Manual FROM value
    let broadcastManualTo = '';          // Manual TO value
    let broadcastGameName = '';          // Active game name for GAME_ENTER routing
    let autoRenewBeforeRoll = false;     // Checkbox state
    let autoRenewOnNewUser = false;      // Checkbox state
    let knownOnlineUsers = [];           // For new user detection
    let userPollingInterval = null;      // 15-second polling interval
    let broadcastQueue = Promise.resolve();
    let confirmedRoutes = null;
    let broadcastDraftMode = '';
    let broadcastDraftGeneration = 0;
    let pendingCommands = 0;
    const broadcastDiagnostics = { moduleVersion: 'broadcast-policy-v2', lastAction: '', lastError: '', requests: [] };

    function getBroadcastDiagnostics() {
        return {
            ...broadcastDiagnostics, gameName: broadcastGameName, selectedMode: broadcastMode,
            confirmedRoutes: confirmedRoutes, pendingCommands: pendingCommands,
            requests: broadcastDiagnostics.requests.map(function (request) { return { ...request }; })
        };
    }

    function onKeeperBroadcastPort() {
        return typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';
    }

    function queueBroadcastOperation(operation) {
        const next = broadcastQueue.then(operation);
        broadcastQueue = next.catch(function () {});
        return next;
    }

    async function broadcastRequest(params) {
        const diagnostic = { at: Date.now(), command: params.kom, from: params.FROM || '', to: params.TO || '', phase: 'started', status: 0 };
        broadcastDiagnostics.requests.push(diagnostic);
        if (broadcastDiagnostics.requests.length > 20) broadcastDiagnostics.requests.shift();
        const controller = new AbortController();
        const timer = setTimeout(function () { controller.abort(); }, 10000);
        try {
            const query = new URLSearchParams(params);
            const writes = params.kom === 'B' || params.kom === 'GAMEBROADCAST';
            const response = await fetch('/terning.html?' + query.toString(), {
                method: writes ? 'POST' : 'GET',
                headers: writes ? { 'X-TSim-Request': '1' } : undefined,
                credentials: 'include', cache: 'no-store', signal: controller.signal
            });
            const text = await response.text();
            diagnostic.status = response.status;
            diagnostic.phase = response.ok ? 'completed' : 'failed';
            if (!response.ok) throw new Error('Broadcast request failed: HTTP ' + response.status);
            return text;
        } catch (error) {
            diagnostic.phase = 'failed';
            broadcastDiagnostics.lastError = String(error.message || 'Broadcast request failed').slice(0, 160);
            throw error;
        } finally {
            clearTimeout(timer);
        }
    }

    async function readServerBroadcast(gameName) {
        const login = window.loginManager && window.loginManager.getUsername() || '';
        if (!login) throw new Error('Login required');
        const text = await broadcastRequest({ kom: 'GAMEINFO', navn: login });
        const field = function (key) {
            const match = text.match(new RegExp('(?:^|\\|)' + key + '=([^|]*)'));
            return match ? match[1].trim() : null;
        };
        const name = field('name');
        const gm = field('gm');
        const routes = field('broadcast');
        if (!name || gameName && name !== gameName) throw new Error('Active game changed; refresh broadcast settings');
        if (!gm || gm.toLowerCase() !== login.toLowerCase() || routes === null) {
            throw new Error('Only the active game GM can manage broadcast');
        }
        return { name: name, login: login, routes: routes };
    }

    function adoptServerBroadcast(info) {
        const unchanged = broadcastGameName === info.name && confirmedRoutes === info.routes;
        broadcastGameName = info.name;
        confirmedRoutes = info.routes;
        if (broadcastDraftMode || (unchanged && broadcastMode === 'manual')) return;
        const routes = info.routes.split(';').filter(Boolean);
        if (!routes.length) broadcastMode = 'off';
        else if (routes.length === 1 && routes[0] === 'all>all') broadcastMode = 'all_all';
        else if (routes.length === 1 && routes[0] === 'gm>all') broadcastMode = 'keeper_all';
        else {
            broadcastMode = 'select';
            broadcastFromUsers = new Set(routes.map(function (route) { return route.split('>')[0]; }));
            broadcastToUsers = new Set(routes.flatMap(function (route) { return (route.split('>')[1] || '').split(','); }));
        }
    }

    function refreshServerBroadcast() {
        if (onKeeperBroadcastPort()) {
            broadcastKeeperBroadcastChannel();
            return Promise.resolve();
        }
        const gameName = broadcastGameName;
        return queueBroadcastOperation(async function () {
            try {
                const info = await readServerBroadcast(gameName);
                if (broadcastGameName !== gameName) return;
                adoptServerBroadcast(info);
                broadcastKeeperBroadcastChannel();
            } catch (error) {
                if (broadcastGameName !== gameName) return;
                confirmedRoutes = null;
                broadcastKeeperBroadcastChannel(error.message, 'error');
            }
        });
    }

    // ========================================
    // CORE BROADCAST FUNCTIONS
    // ========================================

    function getBroadcastStorage() {
        return window.appStorage || localStorage;
    }

    function setBroadcastGameName(gameName, options) {
        var opts = options || {};
        const previousGame = broadcastGameName;
        broadcastGameName = String(gameName || '').trim().toLowerCase();
        if (previousGame !== broadcastGameName) {
            confirmedRoutes = null;
            broadcastDraftMode = '';
            broadcastDraftGeneration++;
        }
        try {
            if (broadcastGameName) {
                getBroadcastStorage().setItem('coc_broadcast_game', broadcastGameName);
            } else {
                getBroadcastStorage().removeItem('coc_broadcast_game');
            }
        } catch (e) { }
        if (broadcastGameName && opts.sendEnter !== false && window.TSimWebSocket && window.TSimWebSocket.gameEnter) {
            window.TSimWebSocket.gameEnter(broadcastGameName);
        }
        broadcastKeeperBroadcastChannel();
        if (broadcastGameName && opts.source !== 'gameinfo') refreshServerBroadcast();
        return broadcastGameName;
    }

    function getBroadcastGameName() {
        return broadcastGameName || '';
    }

    /**
     * Send broadcast command to server with specific FROM/TO values
     * @param {string} fromValue - The FROM value (e.g., 'sl', 'all', 'user1+user2', 'off')
     * @param {string} toValue - The TO value (e.g., 'all', 'user1+user2', '')
     * @param {boolean} silent - If true, suppress UI notifications
     * @returns {Promise<boolean>} - Success status
     */
    function sendServerBroadcastCommand(fromValue, toValue, silent = false) {
        const gameName = broadcastGameName;
        pendingCommands++;
        broadcastKeeperBroadcastChannel();
        return queueBroadcastOperation(async function () {
            try {
                return await performServerBroadcastCommand(fromValue, toValue, silent, gameName);
            } finally {
                pendingCommands--;
                broadcastKeeperBroadcastChannel();
            }
        });
    }

    async function performServerBroadcastCommand(fromValue, toValue, silent, gameName) {
        var onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';
        var isKeeper = window.isKeeperMode ? window.isKeeperMode() : false;
        // SL on keeper port always allowed; on player port, allow anyone
        // (server validates game GM permission for GAMEBROADCAST)
        if (onKeeperPort && !isKeeper) return false;

        // Check login status
        const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : true;
        if (!isLoggedIn) {
            if (!silent && window.showCustomAlert) {
                window.showCustomAlert('Login required for broadcast mode', {
                    title: 'Login Required',
                    type: 'warning',
                    icon: '🔐'
                });
            }
            return false;
        }

        try {
            if (onKeeperPort) {
                const sent = window.TSimWebSocket && window.TSimWebSocket.broadcast(fromValue, toValue);
                return !!sent;
            }

            const info = await readServerBroadcast(gameName);
            if (gameName && broadcastGameName !== gameName) throw new Error('Active game changed');
            adoptServerBroadcast(info);
            const komFrom = !fromValue || fromValue === 'off' ? 'off' : fromValue === 'sl' ? 'gm' : fromValue;
            const params = { kom: 'GAMEBROADCAST', navn: info.login, name: info.name };

            // This panel chooses a complete policy; GAMEBROADCAST itself is additive.
            // Clear old routes first so a restrictive choice cannot retain all->all.
            await broadcastRequest(Object.assign({}, params, { FROM: 'off', TO: '', ON: 'FALSE' }));
            if (komFrom !== 'off' && toValue) {
                if (broadcastGameName !== info.name) throw new Error('Active game changed');
                await broadcastRequest(Object.assign({}, params, { FROM: komFrom, TO: toValue, ON: 'TRUE' }));
            }
            const confirmed = await readServerBroadcast(info.name);
            if (broadcastGameName !== info.name) throw new Error('Active game changed');
            adoptServerBroadcast(confirmed);
            if (komFrom === 'off' && confirmed.routes) throw new Error('Broadcast Off was not confirmed');
            if (komFrom !== 'off' && toValue && !confirmed.routes) throw new Error('Broadcast setting was not confirmed');
            return true;
        } catch (error) {
            confirmedRoutes = null;
            broadcastKeeperBroadcastChannel(error.message || 'Broadcast update failed; status unknown', 'error');
            if (!silent && window.showCustomAlert) {
                window.showCustomAlert(error.message || 'Broadcast update failed', { title: 'Broadcast update failed', type: 'error' });
            }
            return false;
        }
    }
    /**
     * Get current FROM/TO values based on broadcast mode
     * @returns {{from: string, to: string}} - FROM and TO values
     */
    function getBroadcastValues() {
        switch (broadcastMode) {
            case 'off':
                return { from: 'off', to: '' };

            case 'keeper_all':
                return { from: 'sl', to: 'all' };

            case 'all_all':
                return { from: 'all', to: 'all' };

            case 'select':
                const fromArr = Array.from(broadcastFromUsers);
                const toArr = Array.from(broadcastToUsers);
                return {
                    from: fromArr.length > 0 ? fromArr.join('+') : 'off',
                    to: toArr.length > 0 ? toArr.join('+') : ''
                };

            case 'manual':
                return {
                    from: broadcastManualFrom || 'off',
                    to: broadcastManualTo || ''
                };

            default:
                return { from: 'off', to: '' };
        }
    }

    /**
     * Apply current broadcast settings to server
     * @param {boolean} silent - If true, suppress UI notifications
     * @returns {Promise<boolean>} - Success status
     */
    async function applyBroadcastSettings(silent = false) {
        // Game routes are dynamic. Automatic renewal must not resurrect a policy
        // another GM browser has disabled in the meantime.
        if (silent && !onKeeperBroadcastPort()) {
            await refreshServerBroadcast();
            return confirmedRoutes !== null;
        }
        const requestedMode = broadcastMode;
        const draftGeneration = broadcastDraftGeneration;
        const { from, to } = getBroadcastValues();
        const success = await sendServerBroadcastCommand(from, to, silent);

        if (success) {
            if (draftGeneration === broadcastDraftGeneration) broadcastDraftMode = '';
            broadcastKeeperBroadcastChannel();
            if (!silent) {
                if (window.showExperienceNotification) {
                    const msg = requestedMode === 'off'
                        ? '📡 Broadcast: Players → GM only'
                        : `📡 Broadcast: FROM="${from}" TO="${to}"`;
                    window.showExperienceNotification(msg, '#4CAF50', 'white', 3000);
                }
            }
        }

        return success;
    }

    /**
     * Gather all broadcast state and broadcast to IPC channel for the standalone app.
     * @param {string} [statusMessage] - Optional transient status message
     * @param {string} [statusType] - Optional 'success' | 'error' | 'info'
     */
    function broadcastKeeperBroadcastChannel(statusMessage, statusType) {
        if (typeof window.broadcastToIpcChannel !== 'function') return;

        const { from, to } = getBroadcastValues();

        const keeperPort = onKeeperBroadcastPort();
        const confirmed = keeperPort || confirmedRoutes !== null;
        window.broadcastToIpcChannel('keeper-broadcast', {
            mode: broadcastMode,
            gameName: broadcastGameName,
            status: {
                from: from, to: to,
                active: confirmed ? (keeperPort ? broadcastMode !== 'off' : !!confirmedRoutes) : null,
                confirmed: confirmed, pending: pendingCommands > 0,
                summary: keeperPort ? '' : confirmedRoutes
            },
            userList: _lastUserListData || [],
            selections: {
                fromUsers: Array.from(broadcastFromUsers),
                toUsers: Array.from(broadcastToUsers)
            },
            manualValues: {
                from: broadcastManualFrom,
                to: broadcastManualTo
            },
            autoRenew: {
                beforeRoll: autoRenewBeforeRoll,
                onNewUser: autoRenewOnNewUser
            },
            isKeeperPort: typeof window.isTsimGmPort === 'function'
                ? window.isTsimGmPort(window.location.port)
                : window.location.port === '8082' || window.location.port === '18082',
            statusMessage: statusMessage || null,
            statusType: statusType || null
        });
    }

    /** Cached user list data for IPC broadcast (built by refreshBroadcastUserLists) */
    let _lastUserListData = [];

    // ========================================
    // UI EVENT HANDLERS
    // ========================================

    function normalizeBroadcastSessionName(value) {
        if (value == null) return '';
        return String(value).trim();
    }

    function isKeeperBroadcastIdentity(sessionName) {
        const normalized = normalizeBroadcastSessionName(sessionName);
        if (!normalized) return false;
        if (typeof window.isKeeperChatIdentity === 'function') {
            return !!window.isKeeperChatIdentity(normalized);
        }
        const upper = normalized.toUpperCase();
        return upper === 'SL' || upper === 'KEEPER';
    }

    function resolveBroadcastTargetSession(sessionName) {
        const normalized = normalizeBroadcastSessionName(sessionName);
        if (!normalized) return '';
        const lower = normalized.toLowerCase();
        if (lower === 'all' || lower === 'sl') return lower;
        if (typeof window.getChatRecipientTargetSession === 'function') {
            return normalizeBroadcastSessionName(window.getChatRecipientTargetSession(normalized));
        }
        return isKeeperBroadcastIdentity(normalized) ? 'sl' : normalized;
    }

    function resolveBroadcastDisplayName(sessionName) {
        const normalized = normalizeBroadcastSessionName(sessionName);
        if (!normalized) return 'Unknown';
        if (typeof window.getChatParticipantDisplayName === 'function') {
            const display = window.getChatParticipantDisplayName(normalized);
            if (display && String(display).trim()) return String(display).trim();
        }
        if (isKeeperBroadcastIdentity(normalized)) return 'Keeper';
        if (typeof window.getDisplayNameFromSessionId === 'function') {
            const mapped = window.getDisplayNameFromSessionId(normalized);
            if (mapped && String(mapped).trim()) return String(mapped).trim();
        }
        return normalized.replace(/_/g, ' ');
    }

    function shouldHideBroadcastRecipient(sessionName) {
        const normalized = normalizeBroadcastSessionName(sessionName).toLowerCase();
        const compact = normalized
            .replace(/[\s\-]+/g, '_')
            .replace(/[^a-z0-9_]/g, '');
        return compact.startsWith('investigator') ||
            compact.startsWith('protocol_prob') ||
            compact.startsWith('protocol_probe');
    }

    function shouldPreferBroadcastRecipient(candidate, existing) {
        if (!existing) return true;
        if (!!candidate.isOnline !== !!existing.isOnline) return !!candidate.isOnline;
        if (!!candidate.isActive !== !!existing.isActive) return !!candidate.isActive;
        if (!!candidate.isRecent !== !!existing.isRecent) return !!candidate.isRecent;
        const candidateActivity = parseInt(candidate.lastActivity || 0, 10) || 0;
        const existingActivity = parseInt(existing.lastActivity || 0, 10) || 0;
        if (candidateActivity !== existingActivity) return candidateActivity > existingActivity;
        const candidateName = (candidate.characterName || '').toString();
        const existingName = (existing.characterName || '').toString();
        return candidateName.localeCompare(existingName) < 0;
    }

    function buildBroadcastRecipientDisplayKey(candidate) {
        // Use targetSession as the primary key so different players
        // with the same display name are NOT collapsed into one entry.
        const target = normalizeBroadcastSessionName(candidate && candidate.targetSession);
        const session = normalizeBroadcastSessionName(candidate && candidate.sessionName);
        return (target || session).toLowerCase();
    }

    /**
     * Handle broadcast mode dropdown change
     * @param {Event} event - Change event from dropdown
     */
    /**
     * Change broadcast mode and apply settings.
     * Called internally by action handler — no DOM manipulation.
     * @param {string} newMode - The new broadcast mode
     */
    async function changeBroadcastMode(newMode) {
        broadcastMode = newMode;
        broadcastDraftMode = newMode === 'select' || newMode === 'manual' ? newMode : '';
        broadcastDraftGeneration++;

        // If switching to select mode, refresh user lists
        if (newMode === 'select') {
            await refreshBroadcastUserLists();
        }

        // If turning off or changing mode, apply settings
        if (newMode === 'off') {
            await applyBroadcastSettings(false);
            stopUserPolling();
        } else {
            // Apply settings immediately for simple modes
            if (newMode === 'keeper_all' || newMode === 'all_all') {
                await applyBroadcastSettings(false);
            }

            // Start polling if auto-renew on new user is enabled
            if (autoRenewOnNewUser) {
                startUserPolling();
            }
        }

        broadcastKeeperBroadcastChannel();
    }

    /**
     * Refresh the FROM and TO user lists with online users
     */
    async function refreshBroadcastUserLists() {

        // Get online users
        let onlineUsers = [];
        if (typeof window.getOnlineUsersList === 'function') {
            onlineUsers = await window.getOnlineUsersList();
        }
        onlineUsers = Array.isArray(onlineUsers)
            ? onlineUsers.map(normalizeBroadcastSessionName).filter(Boolean)
            : [];

        // Update known users for new user detection
        const previousUsers = [...knownOnlineUsers];
        knownOnlineUsers = [...onlineUsers];

        const playerListKey = 'coc_keeper_player_list';
        const storedList = appStorage.getItem(playerListKey);
        let sessionNames = [];
        try {
            sessionNames = storedList ? JSON.parse(storedList) : [];
            if (!Array.isArray(sessionNames)) sessionNames = [];
        } catch (e) {
            sessionNames = [];
        }

        // Additive-only merge: keep ALL stored entries, only ADD new online users
        const existingUpper = new Set(sessionNames.filter(Boolean).map(n => String(n).trim().toUpperCase()));
        let addedNew = false;
        onlineUsers.forEach(name => {
            const key = name.toUpperCase();
            if (key && !existingUpper.has(key)) {
                existingUpper.add(key);
                sessionNames.push(name);
                addedNew = true;
            }
        });
        if (addedNew) {
            try {
                appStorage.setItem(playerListKey, JSON.stringify(sessionNames));
            } catch (e) {
                // Best effort only.
            }
        }

        const ONE_HOUR = 60 * 60 * 1000;
        const FOUR_HOURS = 4 * 60 * 60 * 1000;
        const now = Date.now();
        const onlineSet = new Set(onlineUsers.map((name) => name.toUpperCase()));
        const recipientMapByTarget = new Map();

        const upsertBroadcastCandidate = (sessionName, knownLoginUsername) => {
            const normalizedSession = normalizeBroadcastSessionName(sessionName);
            if (!normalizedSession) return;
            if (isKeeperBroadcastIdentity(normalizedSession)) return;
            if (shouldHideBroadcastRecipient(normalizedSession)) return;

            const targetSession = resolveBroadcastTargetSession(normalizedSession);
            const targetLower = (targetSession || '').toLowerCase();
            const targetKey = (targetSession || '').toUpperCase();
            if (!targetSession || !targetKey) return;
            if (targetLower === 'sl' || targetLower === 'all') return;
            if (shouldHideBroadcastRecipient(targetSession)) return;

            const activityKey = 'coc_player_activity_' + normalizedSession;
            let lastActivity = parseInt(appStorage.getItem(activityKey), 10) || 0;
            const isOnline = onlineSet.has(normalizedSession.toUpperCase()) || onlineSet.has(targetKey);
            if (!lastActivity && isOnline) {
                lastActivity = now;
            }
            const idleTime = now - lastActivity;
            const isActive = isOnline || idleTime < ONE_HOUR;
            const isRecent = isOnline || idleTime < FOUR_HOURS;
            const characterName = (normalizedSession || '').replace(/_/g, ' ');

            const loginUsername = knownLoginUsername || (window.lookupWhoLoginUsername ? window.lookupWhoLoginUsername(normalizedSession) : '');

            const candidate = {
                sessionName: normalizedSession,
                targetSession: targetSession,
                characterName: characterName,
                loginUsername: loginUsername,
                isOnline: isOnline,
                isActive: isActive,
                isRecent: isRecent,
                lastActivity: lastActivity
            };

            const existing = recipientMapByTarget.get(targetKey);
            if (shouldPreferBroadcastRecipient(candidate, existing)) {
                recipientMapByTarget.set(targetKey, candidate);
            } else if (candidate.loginUsername && !existing.loginUsername) {
                existing.loginUsername = candidate.loginUsername;
            }
        };

        // Inject WHO users from chat's parser FIRST — username already paired correctly
        if (window.lastWhoUsers) {
            window.lastWhoUsers.forEach(u => {
                if (u.name) upsertBroadcastCandidate(u.name, u.username || '');
            });
        }

        sessionNames.forEach(n => upsertBroadcastCandidate(n));

        // Remove stale offline entries whose display name matches an online entry.
        const onlineDisplayNames = new Set();
        recipientMapByTarget.forEach(candidate => {
            if (candidate.isOnline) {
                const dn = (candidate.characterName || '').toUpperCase();
                if (dn) onlineDisplayNames.add(dn);
                const rawDn = (candidate.sessionName || '').replace(/_/g, ' ').toUpperCase();
                if (rawDn) onlineDisplayNames.add(rawDn);
            }
        });
        if (onlineDisplayNames.size > 0) {
            recipientMapByTarget.forEach((candidate, key) => {
                if (candidate.isOnline) return;
                const dn = (candidate.characterName || '').toUpperCase();
                const rawDn = (candidate.sessionName || '').replace(/_/g, ' ').toUpperCase();
                if ((dn && onlineDisplayNames.has(dn)) || (rawDn && onlineDisplayNames.has(rawDn))) {
                    recipientMapByTarget.delete(key);
                }
            });
        }

        const allKnownPlayersByTarget = Array.from(recipientMapByTarget.values());
        const recipientMapByDisplay = new Map();
        allKnownPlayersByTarget.forEach((candidate) => {
            const displayKey = buildBroadcastRecipientDisplayKey(candidate);
            if (!displayKey) return;
            const existing = recipientMapByDisplay.get(displayKey);
            if (shouldPreferBroadcastRecipient(candidate, existing)) {
                recipientMapByDisplay.set(displayKey, candidate);
            }
        });

        const allKnownPlayers = Array.from(recipientMapByDisplay.values());

        // Sort: online first, then active, then recent, then by name
        allKnownPlayers.sort((a, b) => {
            if (a.isOnline !== b.isOnline) return b.isOnline ? 1 : -1;
            if (a.isActive !== b.isActive) return b.isActive ? 1 : -1;
            if (a.isRecent !== b.isRecent) return b.isRecent ? 1 : -1;
            return (a.characterName || '').localeCompare(b.characterName || '');
        });

        // Include both session names and login usernames so normalizeSelectionSet
        // keeps whichever form is stored in the selection sets.
        const allTargetSessions = new Set([
            ...allKnownPlayers.map((player) => normalizeBroadcastSessionName(player.targetSession)).filter(Boolean),
            ...allKnownPlayers.map((player) => player.loginUsername ? normalizeBroadcastSessionName(player.loginUsername) : '').filter(Boolean)
        ]);
        const normalizeSelectionSet = (selectedSet, type) => {
            const cleaned = new Set();
            selectedSet.forEach((value) => {
                const normalizedValue = normalizeBroadcastSessionName(value);
                const lower = normalizedValue.toLowerCase();
                if (lower === 'all') {
                    cleaned.add('all');
                    return;
                }
                if (lower === 'sl') {
                    if (type === 'from') {
                        cleaned.add('sl');
                    }
                    return;
                }
                const target = resolveBroadcastTargetSession(normalizedValue);
                if (target && allTargetSessions.has(target)) {
                    cleaned.add(target);
                }
            });
            selectedSet.clear();
            cleaned.forEach((value) => selectedSet.add(value));
        };
        normalizeSelectionSet(broadcastFromUsers, 'from');
        normalizeSelectionSet(broadcastToUsers, 'to');

        // Cache user list data for IPC broadcast (app renders the UI)
        _lastUserListData = allKnownPlayers.map(function (player) {
            return {
                sessionName: player.sessionName,
                targetSession: player.targetSession,
                characterName: player.characterName,
                loginUsername: player.loginUsername || '',
                isOnline: !!player.isOnline,
                isActive: !!player.isActive,
                isRecent: !!player.isRecent,
                lastActivity: player.lastActivity || 0
            };
        });

        // Check for new users and auto-renew if enabled
        if (previousUsers.length > 0) {
            const previousKeySet = new Set(previousUsers.map((name) => normalizeBroadcastSessionName(name).toUpperCase()));
            const newUsers = onlineUsers.filter((name) => !previousKeySet.has(normalizeBroadcastSessionName(name).toUpperCase()));
            if (newUsers.length > 0) {
                // Notify house rules module about new users
                if (typeof window.onNewUserDetected === 'function') {
                    window.onNewUserDetected();
                }

                // Renew broadcast settings if auto-renew on new user is enabled
                if (autoRenewOnNewUser) {
                    await applyBroadcastSettings(true);
                    if (window.showExperienceNotification) {
                        window.showExperienceNotification(
                            `New user(s) detected: ${newUsers.join(', ')}\nBroadcast settings renewed.`,
                            '#2196F3', 'white', 4000
                        );
                    }
                }
            }
        }

        // Broadcast updated state to app
        broadcastKeeperBroadcastChannel();
    }

    // ========================================
    // POLLING FOR NEW USERS
    // ========================================

    /**
     * Start 15-second polling for new users
     */
    function startUserPolling() {
        if (userPollingInterval) return; // Already polling

        userPollingInterval = setInterval(async () => {
            if (broadcastMode !== 'off' && autoRenewOnNewUser) {
                await refreshBroadcastUserLists();
            }
        }, 15000); // 15 seconds
    }

    /**
     * Stop user polling
     */
    function stopUserPolling() {
        if (userPollingInterval) {
            clearInterval(userPollingInterval);
            userPollingInterval = null;
        }
    }

    // ========================================
    // PUBLIC API FUNCTIONS
    // ========================================

    /**
     * Manually renew broadcast settings now
     */
    async function renewBroadcastNow() {
        if (onKeeperBroadcastPort()) await applyBroadcastSettings(false);
        else await refreshServerBroadcast();
    }

    /**
     * Check if auto-renew before roll is enabled
     * @returns {boolean}
     */
    function shouldAutoRenewBeforeRoll() {
        return autoRenewBeforeRoll && broadcastMode !== 'off' && !pendingCommands && (onKeeperBroadcastPort() || confirmedRoutes !== null);
    }

    /**
     * Check if broadcast mode is enabled (for backward compatibility)
     * @returns {boolean}
     */
    function isBroadcastModeEnabled() {
        return broadcastMode !== 'off';
    }

    // ========================================
    // APP ACTION HANDLER
    // ========================================

    /**
     * Handle actions from the standalone Broadcast Mode app.
     * @param {string} action - The action name
     * @param {object} data - Extra data from the app
     */
    async function handleBroadcastAppAction(action, data) {
        broadcastDiagnostics.lastAction = String(action || '').slice(0, 60);
        switch (action) {
            case 'refresh':
                await refreshServerBroadcast();
                break;

            case 'change-mode':
                await changeBroadcastMode((data && data.mode) || 'off');
                break;

            case 'apply-selection':
                broadcastFromUsers = new Set((data && data.fromUsers) || []);
                broadcastToUsers = new Set((data && data.toUsers) || []);
                await applyBroadcastSettings(false);
                break;

            case 'apply-manual':
                broadcastManualFrom = (data && data.from) || '';
                broadcastManualTo = (data && data.to) || '';
                await applyBroadcastSettings(false);
                break;

            case 'renew-now':
                await renewBroadcastNow();
                break;

            case 'refresh-users':
                await refreshBroadcastUserLists();
                broadcastKeeperBroadcastChannel('User lists refreshed', 'success');
                break;

            case 'set-game-name':
                setBroadcastGameName((data && data.gameName) || '', {
                    source: 'broadcast-app',
                    sendEnter: true
                });
                break;

            case 'toggle-auto-renew-roll':
                autoRenewBeforeRoll = !!(data && data.checked);
                broadcastKeeperBroadcastChannel();
                break;

            case 'toggle-auto-renew-user':
                autoRenewOnNewUser = !!(data && data.checked);
                if (autoRenewOnNewUser && broadcastMode !== 'off') {
                    startUserPolling();
                } else {
                    stopUserPolling();
                }
                broadcastKeeperBroadcastChannel();
                break;
        }
    }

    // ========================================
    // INITIALIZATION
    // ========================================

    /**
     * Load the persisted game name as a local hint.
     *
     * Do not send GAME_ENTER here. The saved value can belong to the previous
     * session, while login.js restores the authoritative active game from TSim.
     */
    function initBroadcastGameName() {
        const saved = getBroadcastStorage().getItem('coc_broadcast_game') || '';
        broadcastGameName = saved;
    }

    /**
     * Send "broadcast off" on page load/reload.
     * ONLY for the actual keeper port (xxx82) — NOT for GM on the player port.
     * Game broadcast is restored from server state instead. The game GM always
     * receives player rolls, even when optional broadcast routes are empty.
     */
    function initBroadcastOff() {
        var onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';
        if (onKeeperPort) {
            // Port 8082 SL — send broadcast off silently on load
            setTimeout(() => {
                sendServerBroadcastCommand('off', '', true);
            }, 1000);
        }
    }

    /**
     * Placeholder for GM login broadcast listener.
     * GM on the player port is a normal player — no auto-broadcast needed.
     * Server handles GM privileges from the lobby login.
     */
    function setupGMLoginBroadcastListener() {
        // No-op: GM on player port receives rolls like any other player.
    }

    /**
     * Follow active-game changes only after login.js has restored them from
     * TSim. A WebSocket reconnect must not promote a cached game name.
     *
     * GM on the player port does NOT get auto-broadcast — they are a normal
     * player and receive their own rolls via the standard QUEUE_MESSAGE path.
     * The server already knows about GM privileges from the lobby login.
     * Optional sharing policy is read from the server without changing it.
     */
    function setupActiveGameRestoreListeners() {
        window.addEventListener('vellumosActiveGameRestored', function(event) {
            var detail = event && event.detail || {};
            if (!detail.gameName) return;
            setBroadcastGameName(detail.gameName, {
                source: 'active-game-restore-event',
                sendEnter: false
            });
        });
        window.addEventListener('vellumosActiveGameCleared', function() {
            setBroadcastGameName('', {
                source: 'active-game-clear-event',
                sendEnter: false
            });
        });
    }

    // Initialize on DOM ready
    function init() {
        initBroadcastOff();
        initBroadcastGameName();
        broadcastKeeperBroadcastChannel();
        setupGMLoginBroadcastListener();
        setupActiveGameRestoreListeners();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // ========================================
    // EXPORT TO WINDOW NAMESPACE
    // ========================================

    window.sendServerBroadcastCommand = sendServerBroadcastCommand;
    window.getBroadcastDiagnostics = getBroadcastDiagnostics;
    window.getBroadcastValues = getBroadcastValues;
    window.getBroadcastGameName = getBroadcastGameName;
    window.setBroadcastGameName = setBroadcastGameName;
    window.applyBroadcastSettings = applyBroadcastSettings;
    window.broadcastKeeperBroadcastChannel = broadcastKeeperBroadcastChannel;
    window.handleBroadcastAppAction = handleBroadcastAppAction;
    window.refreshBroadcastUserLists = refreshBroadcastUserLists;
    window.renewBroadcastNow = renewBroadcastNow;
    window.shouldAutoRenewBeforeRoll = shouldAutoRenewBeforeRoll;
    window.isBroadcastModeEnabled = isBroadcastModeEnabled;
    window.startUserPolling = startUserPolling;
    window.stopUserPolling = stopUserPolling;

})();

