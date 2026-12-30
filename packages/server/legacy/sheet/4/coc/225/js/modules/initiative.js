// Initiative System Module
// Extracted from app.js for better code organization

(function() {
    'use strict';

    // Global initiative tracker
    let initiativeList = [];

    function normalizeInitiativeSessionName(value) {
        if (value == null) return '';
        return String(value).trim();
    }

    function isKeeperInitiativeIdentity(sessionName) {
        const normalized = normalizeInitiativeSessionName(sessionName);
        if (!normalized) return false;
        if (typeof window.isKeeperChatIdentity === 'function') {
            return !!window.isKeeperChatIdentity(normalized);
        }
        const upper = normalized.toUpperCase();
        return upper === 'SL' || upper === 'KEEPER';
    }

    function resolveInitiativeRecipientTargetSession(sessionName) {
        const normalized = normalizeInitiativeSessionName(sessionName);
        if (!normalized) return '';
        if (typeof window.getChatRecipientTargetSession === 'function') {
            return normalizeInitiativeSessionName(window.getChatRecipientTargetSession(normalized));
        }
        return isKeeperInitiativeIdentity(normalized) ? 'SL' : normalized;
    }

    function resolveInitiativeParticipantDisplayName(sessionName) {
        const normalized = normalizeInitiativeSessionName(sessionName);
        if (!normalized) return 'Unknown';
        if (typeof window.getChatParticipantDisplayName === 'function') {
            const display = window.getChatParticipantDisplayName(normalized);
            if (display && String(display).trim()) return String(display).trim();
        }
        if (isKeeperInitiativeIdentity(normalized)) return 'Keeper';
        if (typeof window.getDisplayNameFromSessionId === 'function') {
            const mapped = window.getDisplayNameFromSessionId(normalized);
            if (mapped && String(mapped).trim()) return String(mapped).trim();
        }
        return normalized.replace(/_/g, ' ');
    }

    function shouldHideInitiativeRecipient(sessionName) {
        const normalized = normalizeInitiativeSessionName(sessionName).toLowerCase();
        const compact = normalized
            .replace(/[\s\-]+/g, '_')
            .replace(/[^a-z0-9_]/g, '');
        return compact.startsWith('investigator') ||
            compact.startsWith('protocol_prob') ||
            compact.startsWith('protocol_probe');
    }

    function shouldPreferInitiativePlayerCandidate(candidate, existing) {
        if (!existing) return true;
        if (!!candidate.isActive !== !!existing.isActive) return !!candidate.isActive;
        if (!!candidate.isOnline !== !!existing.isOnline) return !!candidate.isOnline;
        const candidateActivity = parseInt(candidate.lastActivity || 0, 10) || 0;
        const existingActivity = parseInt(existing.lastActivity || 0, 10) || 0;
        if (candidateActivity !== existingActivity) return candidateActivity > existingActivity;
        const candidateName = (candidate.characterName || '').toString();
        const existingName = (existing.characterName || '').toString();
        return candidateName.localeCompare(existingName) < 0;
    }

    // Roll initiative for player (DEX only)
    async function rollInitiativeDEX() {
        const dexField = document.getElementById('dex');
        if (!dexField || !dexField.value) {
            window.showCustomAlert('Please enter your DEX value first!', {
                title: 'DEX Required',
                type: 'warning',
                icon: '⚠️'
            });
            return;
        }

        const dex = parseInt(dexField.value);
        const playerName = window.getPlayerName ? window.getPlayerName() : 'Player';

        if (!playerName || playerName === 'Player') {
            window.showCustomAlert('Please set your character name first!', {
                title: 'Name Required',
                type: 'warning',
                icon: '⚠️'
            });
            return;
        }

        const characterName = window.getCharacterNameFromForm ? window.getCharacterNameFromForm() : playerName;
        const safeName = characterName.replace(/"/g, "'");
        const expression = `"${safeName} Initiative"${dex}`;

        if (window.rollDiceOnServer) {
            await window.rollDiceOnServer(expression, false);
        }
    }

    // Helper: determine if we should use d100/2 (7e-1920 or 7e-modern)
    function is7e1920OrModern() {
        const body = document.body;
        if (!body) return false;
        return body.classList.contains('system-coc-7e-1920') ||
               body.classList.contains('system-coc-7e-modern');
    }

    // Helper: label for the bonus portion of initiative
    function getInitiativeBonusLabel(useD100HalfOverride = null) {
        const useD100Half = (typeof useD100HalfOverride === 'boolean')
            ? useD100HalfOverride
            : is7e1920OrModern();
        return useD100Half ? 'DEX+1d100/2' : 'DEX+1d10';
    }

    // Roll initiative for player (DEX + bonus)
    async function rollInitiativeDEXd10(forceUseD100Half) {
        const dexField = document.getElementById('dex');
        if (!dexField || !dexField.value) {
            window.showCustomAlert('Please enter your DEX value first!', {
                title: 'DEX Required',
                type: 'warning',
                icon: '⚠️'
            });
            return;
        }

        const dex = parseInt(dexField.value);
        const playerName = window.getPlayerName ? window.getPlayerName() : 'Player';

        if (!playerName || playerName === 'Player') {
            window.showCustomAlert('Please set your character name first!', {
                title: 'Name Required',
                type: 'warning',
                icon: '⚠️'
            });
            return;
        }

        const characterName = window.getCharacterNameFromForm ? window.getCharacterNameFromForm() : playerName;
        const safeName = characterName.replace(/"/g, "'");
        const useD100Half = (typeof forceUseD100Half === 'boolean') ? forceUseD100Half : is7e1920OrModern();
        const expression = useD100Half
            ? `"${safeName} Initiative"${dex}+1d100/2`
            : `"${safeName} Initiative"${dex}+1d10`;

        if (window.rollDiceOnServer) {
            await window.rollDiceOnServer(expression, false);
        }
    }

    // Parse initiative from roll data
    function parseInitiativeRoll(rollData) {
        // Expression can be in rollData.parsed.expression or rollData.skillName
        const expression = (rollData.parsed && rollData.parsed.expression) || rollData.expression || rollData.skillName;
        if (!expression) return null;

        const expr = expression.toLowerCase();
        if (!expr.includes('initiative')) return null;

        let characterName = 'Unknown';
        const match = expression.match(/"([^"]+)\s+Initiative"/i);
        if (match && match[1]) {
            characterName = match[1];
        } else {
            characterName = rollData.displayName || rollData.playerName || 'Unknown';
        }

        const sessionId = rollData.playerName || 'Unknown';
        const result = parseInt(rollData.result) || 0;
        const isDEXOnly = !expr.includes('d10') && !expr.includes('d100');
        const hasD100 = expr.includes('d100');
        const isHalf = hasD100 && expr.includes('/2');
        const isD10 = !hasD100 && expr.includes('d10');
        const type = isDEXOnly
            ? 'DEX'
            : isHalf
                ? 'DEX+1d100/2'
                : hasD100
                    ? 'DEX+1d100'
                    : isD10
                        ? 'DEX+1d10'
                        : 'DEX+bonus';

        return {
            playerName: sessionId,
            characterName: characterName,
            value: result,
            type: type,
            timestamp: Date.now(),
            expression: expression
        };
    }

    // Add initiative to list
    function addInitiativeToList(initiativeData) {
        const existingIndex = initiativeList.findIndex(i => i.playerName === initiativeData.playerName);

        if (existingIndex !== -1) {
            return; // Player already has initiative
        } else {
            initiativeList.push(initiativeData);
        }

        initiativeList.sort((a, b) => b.value - a.value);
        updateInitiativeDisplay();
    }

    // Broadcast initiative state to the standalone app via IPC
    function broadcastKeeperInitiativeChannel() {
        if (typeof window.broadcastToIpcChannel !== 'function') return;
        const data = {
            entries: initiativeList.map(entry => ({
                playerName: entry.playerName,
                characterName: entry.characterName,
                value: entry.value,
                type: entry.type,
                timestamp: entry.timestamp
            })),
            system: { useD100Half: is7e1920OrModern() }
        };
        window.broadcastToIpcChannel('keeper-initiative', data);
    }

    // Update keeper initiative display (now delegates to broadcast)
    function updateInitiativeDisplay() {
        broadcastKeeperInitiativeChannel();
    }

    // Delete a single initiative entry by playerName
    function deleteInitiativeEntry(playerName) {
        initiativeList = initiativeList.filter(i => i.playerName !== playerName);
        broadcastKeeperInitiativeChannel();
    }

    // Get online users from WHO list
    async function getOnlineUsersList() {
        try {
            const isKeeper = window.isKeeperMode ? window.isKeeperMode() : false;
            if (!isKeeper) return [];

            // Check login status
            const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : true;
            if (!isLoggedIn) return [];

            // Fetch user list via WebSocket (replaces HTTP kom=U)
            const result = await window.TSimWebSocket.userList(true);
            const text = result && result.data ? result.data : '';
            if (!text || text === 'OK') return [];

            const responseStartsWithOk = /^OK[a-zA-Z0-9_]/.test(text.trim());
            const onlineUsers = [];
            const seenOnline = new Set();

            // Prefer column-based format (columns separated by <BR><BR>)
            if (text.indexOf('<BR><BR>') !== -1) {
                const columns = text.split('<BR><BR>');
                const nameCol = columns[0] ? columns[0].split('<BR>') : [];
                const statusCol = columns[2] ? columns[2].split('<BR>') : [];
                const loginCol = columns[5] ? columns[5].split('<BR>') : [];
                for (let i = 0; i < nameCol.length; i++) {
                    // Modern WHO separates mutable display names from the account owning the sheet.
                    let name = (loginCol[i] || nameCol[i] || '').trim();
                    if (!name) continue;
                    if (responseStartsWithOk && i === 0 && /^OK[a-zA-Z0-9_]/.test(name)) {
                        name = name.substring(2);
                    }
                    const online = (statusCol[i] || '').trim();
                    if (online === '1' && name) {
                        const normalized = normalizeInitiativeSessionName(name);
                        const key = normalized.toUpperCase();
                        if (!normalized || seenOnline.has(key)) continue;
                        seenOnline.add(key);
                        onlineUsers.push(normalized);
                    }
                }
            } else {
                // Legacy flat format fallback
                const parts = text.split('<BR>').filter(p => p.trim());
                const numUsers = Math.floor(parts.length / 5);
                for (let i = 0; i < numUsers; i++) {
                    let name = (parts[i] || '').trim();
                    if (responseStartsWithOk && i === 0 && /^OK[a-zA-Z0-9_]/.test(name)) {
                        name = name.substring(2);
                    }
                    const online = parts[numUsers * 2 + i] || '0';
                    if (name && online === '1') {
                        const normalized = normalizeInitiativeSessionName(name);
                        const key = normalized.toUpperCase();
                        if (!normalized || seenOnline.has(key)) continue;
                        seenOnline.add(key);
                        onlineUsers.push(normalized);
                    }
                }
            }

            return onlineUsers;
        } catch (error) {
            return [];
        }
    }

    // Get list of all known players with status info (for selection dialogs)
    async function getAllKnownPlayers() {
        const onlineUsers = await getOnlineUsersList();
        const playerListKey = 'coc_keeper_player_list';
        let sessionNames = [];
        try {
            const storedList = appStorage.getItem(playerListKey);
            sessionNames = storedList ? JSON.parse(storedList) : [];
            if (!Array.isArray(sessionNames)) sessionNames = [];
        } catch (e) {
            sessionNames = [];
        }

        // Additive-only merge: keep ALL stored entries, only ADD new online users
        const existingUpper = new Set(sessionNames.filter(Boolean).map(n => String(n).trim().toUpperCase()));
        let addedNew = false;
        onlineUsers.forEach(name => {
            const key = (name || '').toUpperCase();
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
                // Best-effort persistence only.
            }
        }

        if (sessionNames.length === 0 && onlineUsers.length === 0) return [];

        const ONE_HOUR = 60 * 60 * 1000;
        const FOUR_HOURS = 4 * 60 * 60 * 1000;
        const now = Date.now();
        const onlineSessionSet = new Set(onlineUsers.map(v => normalizeInitiativeSessionName(v).toUpperCase()).filter(Boolean));
        const onlineTargetSet = new Set(
            onlineUsers
                .map(resolveInitiativeRecipientTargetSession)
                .filter(Boolean)
                .map(v => v.toUpperCase())
        );
        const playerMapByTarget = new Map();

        const upsertPlayerCandidate = (sessionNameRaw) => {
            const normalizedSession = normalizeInitiativeSessionName(sessionNameRaw);
            if (!normalizedSession) return;
            if (shouldHideInitiativeRecipient(normalizedSession)) return;

            const targetSession = resolveInitiativeRecipientTargetSession(normalizedSession);
            const targetKey = (targetSession || '').toUpperCase();
            if (!targetKey || targetKey === 'SL') return;
            if (shouldHideInitiativeRecipient(targetSession)) return;

            const activityKey = 'coc_player_activity_' + normalizedSession;
            const lastActivity = parseInt(appStorage.getItem(activityKey)) || 0;
            const idleTime = now - lastActivity;
            const isOnline = onlineSessionSet.has(normalizedSession.toUpperCase()) || onlineTargetSet.has(targetKey);
            const isActive = isOnline && idleTime < ONE_HOUR;
            const isRecent = idleTime < FOUR_HOURS;

            const characterName = resolveInitiativeParticipantDisplayName(normalizedSession);
            const playerSheetKey = 'coc_player_sheet_' + normalizedSession;
            const storedSheet = appStorage.getItem(playerSheetKey);

            let sheetData = null;
            if (storedSheet) {
                try {
                    sheetData = JSON.parse(storedSheet);
                } catch (e) {}
            }

            const candidate = {
                sessionName: normalizedSession,
                targetSession: targetSession,
                targetKey: targetKey,
                characterName: characterName,
                lastActivity: lastActivity,
                idleTime: idleTime,
                isOnline: isOnline,
                isActive: isActive,
                isRecent: isRecent,
                sheetData: sheetData
            };

            const existing = playerMapByTarget.get(targetKey);
            if (!existing || shouldPreferInitiativePlayerCandidate(candidate, existing)) {
                playerMapByTarget.set(targetKey, candidate);
            }
        };

        sessionNames.forEach(upsertPlayerCandidate);
        onlineUsers.forEach(upsertPlayerCandidate);

        const allPlayersByTarget = Array.from(playerMapByTarget.values());
        const allPlayers = allPlayersByTarget;

        // Sort: active first, then online, then recent, then by name
        allPlayers.sort((a, b) => {
            if (a.isActive !== b.isActive) return b.isActive ? 1 : -1;
            if (a.isOnline !== b.isOnline) return b.isOnline ? 1 : -1;
            if (a.isRecent !== b.isRecent) return b.isRecent ? 1 : -1;
            return a.characterName.localeCompare(b.characterName);
        });

        return allPlayers;
    }

    // Legacy function - returns only active players (online within 1 hour)
    async function getActivePlayers() {
        const allPlayers = await getAllKnownPlayers();
        return allPlayers.filter(p => p.isActive);
    }

    // Send chat message programmatically via WebSocket
    // Backward compatible:
    // - legacy: sendChatMessageProgrammatic(msg, to, true)
    // - new:    sendChatMessageProgrammatic(msg, to, { skipConnectionCheck, encrypt, forcePlainText })
    async function sendChatMessageProgrammatic(messageText, recipient = 'ALL', skipConnectionCheck = false, options = null) {
        var resolvedOptions = {};
        var shouldSkipConnectionCheck = false;

        function formatSrvLogDate(dateValue) {
            const date = dateValue instanceof Date ? dateValue : new Date(dateValue || Date.now());
            const pad2 = (value) => String(value).padStart(2, '0');
            return [
                pad2(date.getDate()),
                '/',
                pad2(date.getMonth() + 1),
                '/',
                date.getFullYear(),
                ' ',
                pad2(date.getHours()),
                ':',
                pad2(date.getMinutes()),
                ':',
                pad2(date.getSeconds())
            ].join('');
        }

        function buildLocalChatRawLine(timestamp, toName, fromName, plainText) {
            const when = timestamp instanceof Date ? timestamp : new Date(timestamp || Date.now());
            const millis = String(when.getMilliseconds()).padStart(3, '0');
            return [
                '#',
                String(toName || 'ALL'),
                '0',
                formatSrvLogDate(when),
                millis,
                'WRITE',
                String(toName || 'ALL'),
                String(fromName || 'Player'),
                String(plainText == null ? '' : plainText)
            ].join(',');
        }

        function appendLocalChatReplayLine(rawLine) {
            try {
                const currentCount = parseInt(appStorage.getItem('coc_srvlog_c') || '0', 10) || 0;
                const nextCount = currentCount + 1;
                appStorage.setItem('coc_srvlog_' + nextCount, rawLine);
                appStorage.setItem('coc_srvlog_c', String(nextCount));
            } catch (error) { /* ignore */ }
        }

        if (skipConnectionCheck && typeof skipConnectionCheck === 'object') {
            resolvedOptions = skipConnectionCheck;
            shouldSkipConnectionCheck = !!resolvedOptions.skipConnectionCheck;
        } else {
            shouldSkipConnectionCheck = !!skipConnectionCheck;
            resolvedOptions = (options && typeof options === 'object') ? options : {};
        }

        // Check if WebSocket is connected
        if (!shouldSkipConnectionCheck && window.TSimWebSocket && !window.TSimWebSocket.isConnected()) {
            if (window.networkManager) {
                window.networkManager.checkConnectionBeforeAction('send message');
            }
            throw new Error('Not connected to dice server.');
        }

        const isKeeper = window.isKeeperMode ? window.isKeeperMode() : false;

        // Check login status for keeper mode
        if (isKeeper) {
            const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : true;
            if (!isLoggedIn) {
                throw new Error('Login required');
            }
        }

        // Use committed name for players (matches server session identity).
        // 'SL' is ONLY for the actual keeper port (xxx82). GM on the player port
        // uses their own player name — the server session is under that name, not 'SL'.
        let senderName;
        const onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';
        if (onKeeperPort) {
            senderName = 'SL';
        } else {
            const committedName = window.networkManager && window.networkManager.callbacks && window.networkManager.callbacks.getCommittedPlayerName
                ? window.networkManager.callbacks.getCommittedPlayerName()
                : '';
            const displayName = window.getPlayerName ? window.getPlayerName() : 'Player';
            senderName = committedName || displayName;
        }

        const senderLogin = resolvedOptions.accountChat && window.loginManager?.getUsername?.();
        if (senderLogin) senderName = senderLogin;
        const direct = senderLogin && !onKeeperPort && String(recipient).toUpperCase() !== 'ALL';
        const game = direct && window.loginManager?.getActiveGameState?.();
        const chatId = direct && window.crypto?.randomUUID?.();

        async function encryptForRecipient(text, targetRecipient) {
            if (!window.ChatE2EE || typeof window.ChatE2EE.encryptMessage !== 'function') {
                return text;
            }
            try {
                return await window.ChatE2EE.encryptMessage(text, targetRecipient, chatId);
            } catch (error) {
                var message = (error && error.message) ? error.message : String(error || '');
                var isDirectRecipient = !!targetRecipient && String(targetRecipient).toUpperCase() !== 'ALL';
                if (!isDirectRecipient || !/Missing recipient key|No recipient public keys available yet/i.test(message)) {
                    throw error;
                }
                await new Promise(function (resolve) {
                    setTimeout(resolve, 1400);
                });
                return await window.ChatE2EE.encryptMessage(text, targetRecipient, chatId);
            }
        }

        var outgoingMessage = messageText;
        var useE2ee = !!resolvedOptions.encrypt && !resolvedOptions.forcePlainText;
        if (useE2ee) {
            outgoingMessage = await encryptForRecipient(messageText, recipient);
        }

        const socket = window.TSimWebSocket;
        const track = chatId && game?.gameName && useE2ee && socket?.supportsChatReceipts?.();
        if (track && (!game.verified || game.username !== senderLogin ||
            socket.getConnectionStatus().authenticatedUserId !== senderLogin ||
            window.loginManager.getActiveGameState()?.gameName !== game.gameName)) {
            throw Error('Cannot verify your game session. Reconnect before sending.');
        }
        const receipt = track && socket.sendPrivateChat(recipient, outgoingMessage, game.gameName, chatId);
        const sent = receipt || (socket && socket.chat(recipient, outgoingMessage, {
            navn: senderName,
            skipPersist: !!resolvedOptions.skipPersist
        }));
        if (!sent) {
            if (window.networkManager) {
                window.networkManager.reportDisconnection('send message');
            }
            throw new Error('Connection to dice server failed.');
        }

        if (typeof window.addChatMessageToHistory === 'function') {
            const localTimestamp = new Date();
            const rawLine = buildLocalChatRawLine(localTimestamp, recipient, senderName, messageText);
            window.addChatMessageToHistory({
                timestamp: localTimestamp,
                receivedAt: localTimestamp,
                from: senderName,
                senderLogin: senderLogin || '',
                isLocalChat: !!resolvedOptions.accountChat,
                chatId: chatId || undefined,
                deliveryStatus: direct ? (receipt ? 'Sending...' : 'Delivery unconfirmed') : undefined,
                to: recipient,
                message: String(messageText == null ? '' : messageText),
                raw: rawLine
            });
            appendLocalChatReplayLine(rawLine);
        }
        if (receipt) {
            const update = status => {
                const entry = window.chatMessageHistory?.find(m => m.chatId === chatId && m.isLocalChat);
                if (!entry) return;
                entry.deliveryStatus = status;
                window.saveChatHistoryToLocalStorage?.();
                const label = document.querySelector('.chat-msg-sent[data-chat-id="' + chatId + '"] .chat-delivery-status');
                if (label) label.textContent = status;
            };
            receipt.then(reply => {
                if (reply.chatId !== chatId || !reply.total) return update('Delivery unconfirmed');
                update(reply.delivered === reply.total ? 'Delivered' :
                    reply.delivered ? 'Delivered to ' + reply.delivered + '/' + reply.total : 'Delivery unconfirmed');
            }, error => update(error.code === 'CHAT_RECIPIENT_NOT_READY' ? 'Not sent: recipient unavailable' :
                error.serverMessage ? 'Not sent' : 'Delivery unconfirmed'));
        }
        return 'OK';
    }

    // Auto-read DEX from active player sheets
    async function requestInitiativeDEXAuto() {
        const activePlayers = await getActivePlayers();

        if (activePlayers.length === 0) {
            window.showCustomAlert('No active players found (must have been active within the last hour)', {
                title: 'No Active Players',
                type: 'info',
                icon: 'ℹ️'
            });
            return;
        }

        let addedCount = 0;
        let missingDexCount = 0;

        activePlayers.forEach(player => {
            if (player.sheetData && player.sheetData.dex) {
                const dex = parseInt(player.sheetData.dex);
                if (!isNaN(dex)) {
                    const safeName = player.characterName.replace(/"/g, "'");
                    const initiativeData = {
                        playerName: player.sessionName,
                        characterName: player.characterName,
                        value: dex,
                        type: 'DEX (Auto)',
                        timestamp: Date.now(),
                        expression: `"${safeName} Initiative"${dex}`
                    };
                    addInitiativeToList(initiativeData);
                    addedCount++;
                } else {
                    missingDexCount++;
                }
            } else {
                missingDexCount++;
            }
        });

        updateInitiativeDisplay();

        let message = `Auto-read ${addedCount} player DEX value(s)`;
        if (missingDexCount > 0) {
            message += `\n\n${missingDexCount} player(s) missing DEX value`;
        }
        if (window.showExperienceNotification) {
            window.showExperienceNotification(message, '#2196F3');
        }
    }

    // Helper to send message to all players via broadcast
    // Using single broadcast instead of individual sends to avoid duplicate notifications
    async function sendToPlayersRobust(message, activePlayers) {
        const results = { sent: activePlayers.length, failed: 0 };

        // Broadcast to ALL - single message to avoid duplicates
        try {
            await sendChatMessageProgrammatic(message, 'ALL');
        } catch (error) {
            results.sent = 0;
            results.failed = activePlayers.length;
        }

        return results;
    }

    // Show player selection dialog for initiative/broadcast
    // Returns promise that resolves with array of selected session names, or null if cancelled
    async function showPlayerSelectionDialog(title, message) {
        const allPlayers = await getAllKnownPlayers();

        if (allPlayers.length === 0) {
            window.showCustomAlert('No players found in keeper list. Players will appear here after they send their character sheet.', {
                title: 'No Players',
                type: 'info',
                icon: 'ℹ️'
            });
            return null;
        }

        return new Promise((resolve) => {
            // Create modal overlay
            const overlay = document.createElement('div');
            overlay.style.cssText = 'position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.7); z-index: 200000; display: flex; align-items: center; justify-content: center;';

            const modal = document.createElement('div');
            modal.style.cssText = 'background: #2a2a2a; border-radius: 8px; padding: 20px; max-width: 400px; width: 90%; max-height: 80vh; overflow: hidden; display: flex; flex-direction: column; color: #e0e0e0;';

            // Header
            const header = document.createElement('div');
            header.style.cssText = 'margin-bottom: 15px;';
            header.innerHTML = `<h3 style="margin: 0 0 8px 0; color: #4CAF50;">🎲 ${title}</h3><p style="margin: 0; font-size: 13px; color: #aaa;">${message}</p>`;
            modal.appendChild(header);

            // Select all / none buttons
            const buttonRow = document.createElement('div');
            buttonRow.style.cssText = 'display: flex; gap: 8px; margin-bottom: 10px;';

            const selectAllBtn = document.createElement('button');
            selectAllBtn.textContent = 'Select All';
            selectAllBtn.style.cssText = 'padding: 4px 12px; background: #4CAF50; color: white; border: none; border-radius: 4px; cursor: pointer; font-size: 12px;';
            selectAllBtn.onclick = () => {
                modal.querySelectorAll('.player-checkbox').forEach(cb => cb.checked = true);
            };

            const selectNoneBtn = document.createElement('button');
            selectNoneBtn.textContent = 'Select None';
            selectNoneBtn.style.cssText = 'padding: 4px 12px; background: #666; color: white; border: none; border-radius: 4px; cursor: pointer; font-size: 12px;';
            selectNoneBtn.onclick = () => {
                modal.querySelectorAll('.player-checkbox').forEach(cb => cb.checked = false);
            };

            const selectActiveBtn = document.createElement('button');
            selectActiveBtn.textContent = 'Active Only';
            selectActiveBtn.style.cssText = 'padding: 4px 12px; background: #2196F3; color: white; border: none; border-radius: 4px; cursor: pointer; font-size: 12px;';
            selectActiveBtn.onclick = () => {
                modal.querySelectorAll('.player-checkbox').forEach(cb => {
                    cb.checked = cb.dataset.active === 'true';
                });
            };

            buttonRow.appendChild(selectAllBtn);
            buttonRow.appendChild(selectNoneBtn);
            buttonRow.appendChild(selectActiveBtn);
            modal.appendChild(buttonRow);

            // Player list container
            const listContainer = document.createElement('div');
            listContainer.style.cssText = 'flex: 1; overflow-y: auto; border: 1px solid #444; border-radius: 4px; padding: 8px; background: #1a1a1a; max-height: 300px;';

            let shownOfflineDivider = false;
            allPlayers.forEach(player => {
                if (!player.isOnline && !shownOfflineDivider) {
                    shownOfflineDivider = true;
                    const divider = document.createElement('div');
                    divider.style.cssText = 'padding: 2px 8px; margin: 4px 0 2px; font-size: 10px; color: #888; border-top: 1px solid #444;';
                    divider.textContent = 'Offline';
                    listContainer.appendChild(divider);
                }
                const label = document.createElement('label');
                let bgColor = player.isActive ? '#2e5a2e' : (player.isOnline ? '#5a4a2e' : (player.isRecent ? '#3a3a3a' : '#2a2a2a'));
                label.style.cssText = `display: flex; align-items: center; padding: 6px 8px; cursor: pointer; background: ${bgColor}; border-radius: 4px; margin-bottom: 4px; gap: 4px;`;

                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.value = player.sessionName;
                checkbox.className = 'player-checkbox';
                checkbox.dataset.active = player.isActive;
                checkbox.style.cssText = 'margin-right: 10px; width: 16px; height: 16px;';
                // Pre-select active and online players
                checkbox.checked = player.isActive || player.isOnline;

                const avatar = window.createPlayerAvatarIcon ? window.createPlayerAvatarIcon(player.sessionName, 22) : null;

                const statusText = player.isActive ? 'active' : (player.isOnline ? 'online' : (player.isRecent ? 'recent' : 'inactive'));

                const span = document.createElement('span');
                span.innerHTML = `<strong>${player.characterName}</strong> <span style="color: #888; font-size: 11px;">(${statusText})</span>`;

                label.appendChild(checkbox);
                if (avatar) label.appendChild(avatar);
                label.appendChild(span);
                listContainer.appendChild(label);
            });

            modal.appendChild(listContainer);

            // Legend
            const legend = document.createElement('div');
            legend.style.cssText = 'margin-top: 10px; font-size: 11px; color: #888;';
            legend.innerHTML = '🟢 Active (online &lt;1h) &nbsp; 🟡 Online &nbsp; ⚫ Recent (&lt;4h) &nbsp; ⬜ Inactive';
            modal.appendChild(legend);

            // Action buttons
            const actions = document.createElement('div');
            actions.style.cssText = 'display: flex; justify-content: flex-end; gap: 10px; margin-top: 15px;';

            const cancelBtn = document.createElement('button');
            cancelBtn.textContent = 'Cancel';
            cancelBtn.style.cssText = 'padding: 8px 20px; background: #666; color: white; border: none; border-radius: 4px; cursor: pointer;';
            cancelBtn.onclick = () => {
                document.body.removeChild(overlay);
                resolve(null);
            };

            const sendBtn = document.createElement('button');
            sendBtn.textContent = 'Send Request';
            sendBtn.style.cssText = 'padding: 8px 20px; background: #4CAF50; color: white; border: none; border-radius: 4px; cursor: pointer; font-weight: bold;';
            sendBtn.onclick = () => {
                const selected = Array.from(modal.querySelectorAll('.player-checkbox:checked')).map(cb => cb.value);
                document.body.removeChild(overlay);
                resolve(selected);
            };

            actions.appendChild(cancelBtn);
            actions.appendChild(sendBtn);
            modal.appendChild(actions);

            overlay.appendChild(modal);
            document.body.appendChild(overlay);

            // Close on overlay click
            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) {
                    document.body.removeChild(overlay);
                    resolve(null);
                }
            });
        });
    }

    // Request initiative from players (DEX only)
    async function requestInitiativeDEX() {
        const selectedPlayers = await showPlayerSelectionDialog(
            'Request Initiative (DEX)',
            'Select players to request DEX-only initiative from:'
        );

        if (!selectedPlayers || selectedPlayers.length === 0) {
            if (selectedPlayers !== null) {
                window.showExperienceNotification('No players selected', '#FF9800');
            }
            return;
        }

        try {
            const message = `📢 INITIATIVE REQUEST: Please send DEX for initiative (open dice roller, click "Send DEX")`;

            // Broadcast to ALL
            await sendChatMessageProgrammatic(message, 'ALL');

            if (window.showExperienceNotification) {
                window.showExperienceNotification(`Initiative request sent to ${selectedPlayers.length} player(s)`, '#4CAF50');
            }
        } catch (error) {
            window.showCustomAlert('Error sending initiative request: ' + error.message, {
                title: 'Error',
                type: 'danger',
                icon: '❌'
            });
        }
    }

    // Request initiative from players (DEX+bonus)
    async function requestInitiativeDEXd10() {
        const bonusLabel = getInitiativeBonusLabel();
        const selectedPlayers = await showPlayerSelectionDialog(
            `Request Initiative (${bonusLabel})`,
            `Select players to request ${bonusLabel} initiative from:`
        );

        if (!selectedPlayers || selectedPlayers.length === 0) {
            if (selectedPlayers !== null) {
                window.showExperienceNotification('No players selected', '#FF9800');
            }
            return;
        }

        try {
            const message = `📢 INITIATIVE REQUEST: Please send ${bonusLabel} for initiative (open dice roller, click "Send ${bonusLabel}")`;

            // Broadcast to ALL
            await sendChatMessageProgrammatic(message, 'ALL');

            if (window.showExperienceNotification) {
                window.showExperienceNotification(`Initiative request sent to ${selectedPlayers.length} player(s)`, '#4CAF50');
            }
        } catch (error) {
            window.showCustomAlert('Error sending initiative request: ' + error.message, {
                title: 'Error',
                type: 'danger',
                icon: '❌'
            });
        }
    }

    // Clear initiative list
    async function clearInitiativeList(skipConfirm) {
        if (!skipConfirm) {
            const confirmed = await window.showCustomConfirm('Clear all initiative rolls?\n\nThis will remove all current initiative entries.', {
                title: 'Clear Initiative',
                type: 'warning',
                icon: '🗑️',
                confirmText: 'Clear',
                cancelText: 'Cancel',
                confirmDanger: true
            });
            if (!confirmed) return;
        }

        initiativeList = [];
        broadcastKeeperInitiativeChannel();
        if (window.showExperienceNotification) {
            window.showExperienceNotification('Initiative list cleared', '#FF9800');
        }
    }

    // Getters for state
    function getInitiativeList() {
        return initiativeList;
    }

    // Export to window namespace
    window.rollInitiativeDEX = rollInitiativeDEX;
    window.rollInitiativeDEXd10 = rollInitiativeDEXd10;
    window.parseInitiativeRoll = parseInitiativeRoll;
    window.addInitiativeToList = addInitiativeToList;
    window.updateInitiativeDisplay = updateInitiativeDisplay;
    window.broadcastKeeperInitiativeChannel = broadcastKeeperInitiativeChannel;
    window.deleteInitiativeEntry = deleteInitiativeEntry;
    window.getOnlineUsersList = getOnlineUsersList;
    window.getActivePlayers = getActivePlayers;
    window.getAllKnownPlayers = getAllKnownPlayers;
    window.showPlayerSelectionDialog = showPlayerSelectionDialog;
    window.sendChatMessageProgrammatic = sendChatMessageProgrammatic;
    window.sendToPlayersRobust = sendToPlayersRobust;
    window.requestInitiativeDEXAuto = requestInitiativeDEXAuto;
    window.requestInitiativeDEX = requestInitiativeDEX;
    window.requestInitiativeDEXd10 = requestInitiativeDEXd10;
    window.clearInitiativeList = clearInitiativeList;
    window.getInitiativeList = getInitiativeList;

    window.addEventListener('vellum-resume-complete', () => {
        if (window.isKeeperMode && window.isKeeperMode()) {
            broadcastKeeperInitiativeChannel();
        }
    });

})();
