// =============================================================================
// TIER 9: REMOTE DESKTOP (Support Mode)
// =============================================================================

var _remoteDesktopSessions = {}; // sessionId -> session data
var _remoteDesktopActive = false;
var _remoteFrameCapture = null; // interval ID for screen capture
var _remoteChunkBuffer = {}; // frameId -> {chunks, received, total}
var _lastRemoteFrame = null; // canvas element

const REMOTE_FRAME_INTERVAL = 500; // ms between screen captures
const REMOTE_FRAME_MAX_WIDTH = 1280;
const REMOTE_FRAME_MAX_HEIGHT = 720;
const REMOTE_FRAME_QUALITY = 0.6; // JPEG quality
const REMOTE_CAPTURE_TIMEOUT = 5000; // Safety timeout if capture hangs
const REMOTE_FRAME_CHUNK_SIZE = 120000; // chars (like handouts)
const REMOTE_SESSION_TIMEOUT = 1800000; // 30 minutes

/**
 * Send a remote desktop control message via WebSocket relay (fast) with HTTP fallback.
 * @param {string} recipient - Target user session name
 * @param {string} message - Full message string (e.g. "REMOTE_INPUT:{...}")
 * @returns {boolean} Whether message was sent via WebSocket
 */
function sendRemoteSignal(recipient, message) {
    // Try WebSocket relay first (~50-100ms latency)
    if (window.TSimWebSocket && window.TSimWebSocket.isConnected()) {
        return window.TSimWebSocket.relay(recipient, message);
    }
    // Fall back to HTTP (~2-4s latency)
    if (typeof window.sendChatMessageProgrammatic === 'function') {
        window.sendChatMessageProgrammatic(message, recipient, true).catch(function() {});
    }
    return false;
}

function generateSessionId() {
    return 'remote-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);
}

// =============================================================================
// REMOTE DESKTOP SETTINGS
// =============================================================================

const REMOTE_DESKTOP_SETTINGS_KEY = 'coc_remote_desktop_settings';
const DEFAULT_REMOTE_DESKTOP_SETTINGS = {
    enabled: false,
    autoApprove: false,
    password: ''
};

function getRemoteDesktopSettings() {
    try {
        var stored = appStorage.getItem(REMOTE_DESKTOP_SETTINGS_KEY);
        if (stored) {
            var parsed = JSON.parse(stored);
            return {
                enabled: parsed.enabled === true,
                autoApprove: parsed.autoApprove === true,
                password: parsed.password || ''
            };
        }
    } catch (e) {}
    return { ...DEFAULT_REMOTE_DESKTOP_SETTINGS };
}

function saveRemoteDesktopSettings(settings) {
    try {
        appStorage.setItem(REMOTE_DESKTOP_SETTINGS_KEY, JSON.stringify(settings));
    } catch (e) {}
}

function toggleRemoteDesktopSettingsPanel() {
    var panel = document.getElementById('remoteDesktopSettingsPanel');
    if (!panel) return;
    if (panel.style.display === 'none' || !panel.style.display) {
        openRemoteDesktopSettingsPanel();
    } else {
        closeRemoteDesktopSettingsPanel();
    }
}

function openRemoteDesktopSettingsPanel() {
    var panel = document.getElementById('remoteDesktopSettingsPanel');
    if (!panel) return;

    showPanelDisplay(panel);
    if (window.bringToFront) {
        window.bringToFront(panel);
    }

    loadRemoteDesktopSettingsUI();
}

function closeRemoteDesktopSettingsPanel() {
    var panel = document.getElementById('remoteDesktopSettingsPanel');
    if (panel) panel.style.display = 'none';
}

function loadRemoteDesktopSettingsUI() {
    var settings = getRemoteDesktopSettings();

    var enabledCheckbox = document.getElementById('rdEnableRemote');
    var autoApproveCheckbox = document.getElementById('rdAutoApprove');
    var passwordInput = document.getElementById('rdPassword');
    var securitySection = document.getElementById('rdSecuritySection');

    if (enabledCheckbox) enabledCheckbox.checked = settings.enabled;
    if (autoApproveCheckbox) autoApproveCheckbox.checked = settings.autoApprove;
    if (passwordInput) passwordInput.value = settings.password;

    if (securitySection) {
        securitySection.style.display = settings.enabled ? 'block' : 'none';
    }
}

function saveRemoteDesktopSettingsFromUI() {
    var enabledCheckbox = document.getElementById('rdEnableRemote');
    var autoApproveCheckbox = document.getElementById('rdAutoApprove');
    var passwordInput = document.getElementById('rdPassword');

    var settings = {
        enabled: enabledCheckbox ? enabledCheckbox.checked : false,
        autoApprove: autoApproveCheckbox ? autoApproveCheckbox.checked : false,
        password: passwordInput ? passwordInput.value.trim() : ''
    };

    saveRemoteDesktopSettings(settings);
    alert('Remote Desktop settings saved');
}

function resetRemoteDesktopSettingsToDefaults() {
    if (!confirm('Reset Remote Desktop settings to defaults?')) return;

    saveRemoteDesktopSettings(DEFAULT_REMOTE_DESKTOP_SETTINGS);
    loadRemoteDesktopSettingsUI();
    alert('Settings reset to defaults');
}

function initRemoteDesktopSettings() {
    var panel = document.getElementById('remoteDesktopSettingsPanel');
    if (!panel) return;

    // Enable checkbox - show/hide security section
    var enabledCheckbox = document.getElementById('rdEnableRemote');
    if (enabledCheckbox) {
        enabledCheckbox.addEventListener('change', function() {
            var securitySection = document.getElementById('rdSecuritySection');
            if (securitySection) {
                securitySection.style.display = enabledCheckbox.checked ? 'block' : 'none';
            }
        });
    }

    // Save button
    var saveBtn = document.getElementById('rdSettingsSave');
    if (saveBtn) {
        saveBtn.addEventListener('click', saveRemoteDesktopSettingsFromUI);
    }

    // Reset button
    var resetBtn = document.getElementById('rdSettingsReset');
    if (resetBtn) {
        resetBtn.addEventListener('click', resetRemoteDesktopSettingsToDefaults);
    }

    // Close/minimize buttons
    var closeBtn = panel.querySelector('.btn-close');
    if (closeBtn) {
        closeBtn.addEventListener('click', closeRemoteDesktopSettingsPanel);
    }

    var minBtn = panel.querySelector('.btn-minimize');
    if (minBtn) {
        minBtn.addEventListener('click', function() {
            panel.style.display = 'none';
        });
    }
}

function _initRemoteDesktopAfterReady() {
    var readyP = (window.appStorage && window.appStorage.ready)
        ? window.appStorage.ready : Promise.resolve();
    readyP.then(function () { setTimeout(initRemoteDesktopSettings, 50); });
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _initRemoteDesktopAfterReady);
} else {
    _initRemoteDesktopAfterReady();
}

// =============================================================================
// REMOTE DESKTOP VIEWER (Requester Side)
// =============================================================================

function toggleRemoteDesktopViewerPanel() {
    var panel = document.getElementById('remoteDesktopViewerPanel');
    if (!panel) return;
    if (panel.style.display === 'none' || !panel.style.display) {
        openRemoteDesktopViewerPanel();
    } else {
        closeRemoteDesktopViewerPanel();
    }
}

function openRemoteDesktopViewerPanel() {
    var panel = document.getElementById('remoteDesktopViewerPanel');
    if (!panel) return;

    showPanelDisplay(panel);
    if (window.bringToFront) {
        window.bringToFront(panel);
    }

    refreshRemoteViewerPlayerList();
}

function closeRemoteDesktopViewerPanel() {
    var panel = document.getElementById('remoteDesktopViewerPanel');
    if (panel) panel.style.display = 'none';

    // Disconnect any active session
    if (_remoteDesktopActive) {
        disconnectRemoteSession();
    }
}

async function refreshRemoteViewerPlayerList() {
    var list = document.getElementById('remotePlayerList');
    if (!list) {
        console.error('Remote Desktop: remotePlayerList element not found');
        return;
    }

    console.log('Remote Desktop: Refreshing player list...');
    list.innerHTML = '';

    // Get list of connected players
    var players = await getConnectedPlayers();
    console.log('Remote Desktop: Found ' + players.length + ' players:', players);

    if (players.length === 0) {
        var emptyDiv = document.createElement('div');
        emptyDiv.style.padding = '20px';
        emptyDiv.style.textAlign = 'center';
        emptyDiv.style.color = '#888';

        var msg = document.createElement('p');
        msg.style.fontStyle = 'italic';
        msg.style.marginBottom = '12px';
        msg.textContent = 'No players connected in the last 10 minutes';
        emptyDiv.appendChild(msg);

        var manualBtn = document.createElement('button');
        manualBtn.className = 'remote-player-btn';
        manualBtn.textContent = '➕ Connect Manually';
        manualBtn.style.marginTop = '8px';
        manualBtn.onclick = function() {
            var manualName = prompt('Enter player session ID to connect:');
            if (manualName && manualName.trim()) {
                requestRemoteControl(manualName.trim());
            }
        };
        emptyDiv.appendChild(manualBtn);

        list.appendChild(emptyDiv);
        return;
    }

    // Add player buttons
    players.forEach(function(player) {
        var btn = document.createElement('button');
        btn.className = 'remote-player-btn';
        btn.textContent = '🖥️ ' + player.name;
        btn.onclick = function() { requestRemoteControl(player.name); };
        list.appendChild(btn);
    });

    // Add refresh button at bottom
    var refreshBtn = document.createElement('button');
    refreshBtn.className = 'remote-player-btn';
    refreshBtn.style.marginTop = '8px';
    refreshBtn.style.background = 'linear-gradient(to bottom, #555, #444)';
    refreshBtn.textContent = '🔄 Refresh List';
    refreshBtn.onclick = function() { refreshRemoteViewerPlayerList(); };
    list.appendChild(refreshBtn);

    // Add manual connect button
    var manualBtn = document.createElement('button');
    manualBtn.className = 'remote-player-btn';
    manualBtn.style.marginTop = '4px';
    manualBtn.style.background = 'linear-gradient(to bottom, #4a90e2, #357abd)';
    manualBtn.textContent = '➕ Connect Manually';
    manualBtn.onclick = function() {
        var manualName = prompt('Enter player session ID to connect:');
        if (manualName && manualName.trim()) {
            requestRemoteControl(manualName.trim());
        }
    };
    list.appendChild(manualBtn);
}

// Query server WHO list for online users via WebSocket
async function _rdGetOnlineUsers() {
    try {
        // Fetch user list via WebSocket (replaces HTTP kom=U)
        var result = await window.TSimWebSocket.userList(false);
        var text = (result && result.data) ? result.data : '';
        if (!text || text === 'OK') return [];

        var onlineUsers = [];
        var seen = {};
        var startsWithOk = /^OK[a-zA-Z0-9_]/.test(text.trim());

        if (text.indexOf('<BR><BR>') !== -1) {
            // Column-based format: names<BR><BR>???<BR><BR>onlineFlags
            var columns = text.split('<BR><BR>');
            var nameCol = columns[0] ? columns[0].split('<BR>') : [];
            var statusCol = columns[2] ? columns[2].split('<BR>') : [];
            for (var i = 0; i < nameCol.length; i++) {
                var name = (nameCol[i] || '').trim();
                if (!name) continue;
                if (startsWithOk && i === 0 && /^OK[a-zA-Z0-9_]/.test(name)) {
                    name = name.substring(2);
                }
                var online = (statusCol[i] || '').trim();
                if (online === '1' && name && !seen[name.toUpperCase()]) {
                    seen[name.toUpperCase()] = true;
                    onlineUsers.push(name);
                }
            }
        } else {
            // Legacy flat format
            var parts = text.split('<BR>').filter(function(p) { return p.trim(); });
            var numUsers = Math.floor(parts.length / 5);
            for (var j = 0; j < numUsers; j++) {
                var uname = (parts[j] || '').trim();
                if (startsWithOk && j === 0 && /^OK[a-zA-Z0-9_]/.test(uname)) {
                    uname = uname.substring(2);
                }
                var uonline = parts[numUsers * 2 + j] || '0';
                if (uname && uonline === '1' && !seen[uname.toUpperCase()]) {
                    seen[uname.toUpperCase()] = true;
                    onlineUsers.push(uname);
                }
            }
        }
        return onlineUsers;
    } catch (e) {
        return [];
    }
}

async function getConnectedPlayers() {
    var players = [];
    var now = Date.now();
    var ACTIVITY_TIMEOUT = 10 * 60 * 1000; // 10 minutes

    // Check if this is keeper mode
    var isKeeper = (typeof window.isKeeperMode === 'function' && window.isKeeperMode());
    var currentPlayerName = '';
    try {
        currentPlayerName = (typeof window.getPlayerName === 'function') ? (window.getPlayerName() || '') : '';
    } catch (e) {}

    // Primary source for ALL modes: server WHO list (currently-online users)
    var seen = {};
    try {
        var onlineUsers = await _rdGetOnlineUsers();
        if (Array.isArray(onlineUsers)) {
            onlineUsers.forEach(function(name) {
                if (!name) return;
                // Skip self
                if (currentPlayerName && name === currentPlayerName) return;
                // In keeper mode, skip SL/Keeper
                if (isKeeper && (name === 'SL' || name === 'Keeper')) return;
                if (!seen[name]) {
                    seen[name] = true;
                    players.push({ name: name, lastActivity: now });
                }
            });
        }
    } catch (e) {}

    if (isKeeper) {
        // Secondary source: localStorage activity (catches users the server missed)
        try {
            var playerListKey = 'coc_keeper_player_list';
            var stored = appStorage.getItem(playerListKey);

            if (stored) {
                var sessionNames = JSON.parse(stored);

                sessionNames.forEach(function(name) {
                    if (name === 'SL' || name === 'Keeper' || seen[name]) return;

                    var activityKey = 'coc_player_activity_' + name;
                    var lastActivity = appStorage.getItem(activityKey);

                    if (lastActivity) {
                        var activityTime = parseInt(lastActivity, 10);
                        var timeSinceActivity = now - activityTime;

                        if (timeSinceActivity < ACTIVITY_TIMEOUT) {
                            seen[name] = true;
                            players.push({
                                name: name,
                                lastActivity: activityTime
                            });
                        }
                    }
                });
            }
        } catch (e) {}

        // Sort by most recent activity
        players.sort(function(a, b) {
            return b.lastActivity - a.lastActivity;
        });
    } else {
        // PLAYER MODE: Show Keeper + other players for peer support
        // (currentPlayerName and seen already set above from WHO list)

        try {
            // Scan localStorage for player activity entries
            for (var i = 0; i < appStorage.length; i++) {
                var key = appStorage.key(i);
                if (key && key.startsWith('coc_player_activity_')) {
                    var playerName = key.replace('coc_player_activity_', '');

                    // Skip self, SL, and Keeper
                    if (playerName && currentPlayerName && playerName === currentPlayerName) continue;
                    if (playerName === 'SL' || playerName === 'Keeper') continue;

                    var lastActivity = appStorage.getItem(key);
                    if (lastActivity) {
                        var activityTime = parseInt(lastActivity, 10);
                        var timeSinceActivity = now - activityTime;

                        if (timeSinceActivity < ACTIVITY_TIMEOUT && !seen[playerName]) {
                            seen[playerName] = true;
                            players.push({
                                name: playerName,
                                lastActivity: activityTime
                            });
                        }
                    }
                }
            }

            // ALSO scan dice roll history for player names (players see each other's rolls)
            if (window.diceRollHistory && Array.isArray(window.diceRollHistory)) {
                console.log('Remote Desktop: Scanning dice roll history (' + window.diceRollHistory.length + ' entries)');
                var foundInHistory = 0;
                for (var j = window.diceRollHistory.length - 1; j >= 0 && j >= window.diceRollHistory.length - 100; j--) {
                    var roll = window.diceRollHistory[j];
                    if (roll && roll.playerName) {
                        var rollPlayerName = roll.playerName;
                        foundInHistory++;

                        // Skip self, SL, Keeper
                        if (rollPlayerName === currentPlayerName || rollPlayerName === 'SL' || rollPlayerName === 'Keeper') {
                            console.log('Remote Desktop: Skipping filtered player:', rollPlayerName);
                            continue;
                        }

                        if (!seen[rollPlayerName]) {
                            var rollTime = roll.timestamp || now;
                            if (typeof rollTime === 'object' && rollTime.getTime) {
                                rollTime = rollTime.getTime();
                            }
                            var rollAge = now - rollTime;

                            if (rollAge < ACTIVITY_TIMEOUT) {
                                seen[rollPlayerName] = true;
                                console.log('Remote Desktop: Adding player from dice history:', rollPlayerName);
                                players.push({
                                    name: rollPlayerName,
                                    lastActivity: rollTime
                                });
                            } else {
                                console.log('Remote Desktop: Player too old:', rollPlayerName, Math.floor(rollAge / 1000) + 's ago');
                            }
                        }
                    }
                }
                console.log('Remote Desktop: Found ' + foundInHistory + ' rolls with playerName in last 100 entries');
            } else {
                console.log('Remote Desktop: No dice roll history available');
            }

            // ALSO scan chat message history
            if (window.chatMessageHistory && Array.isArray(window.chatMessageHistory)) {
                console.log('Remote Desktop: Scanning chat history (' + window.chatMessageHistory.length + ' entries)');
                for (var k = window.chatMessageHistory.length - 1; k >= 0 && k >= window.chatMessageHistory.length - 100; k--) {
                    var msg = window.chatMessageHistory[k];
                    if (msg && msg.from) {
                        var msgFrom = msg.from;

                        // Skip self, SL, Keeper
                        if (msgFrom === currentPlayerName || msgFrom === 'SL' || msgFrom === 'Keeper') continue;

                        if (!seen[msgFrom]) {
                            var msgTime = msg.timestamp || now;
                            if (typeof msgTime === 'object' && msgTime.getTime) {
                                msgTime = msgTime.getTime();
                            }
                            var msgAge = now - msgTime;

                            if (msgAge < ACTIVITY_TIMEOUT) {
                                seen[msgFrom] = true;
                                console.log('Remote Desktop: Adding player from chat history:', msgFrom);
                                players.push({
                                    name: msgFrom,
                                    lastActivity: msgTime
                                });
                            }
                        }
                    }
                }
            } else {
                console.log('Remote Desktop: No chat history available');
            }
        } catch (e) {
            console.error('Remote Desktop: Error scanning player activity:', e);
        }

        // Always add Keeper (SL) at top if not already in list
        if (!seen['SL']) {
            console.log('Remote Desktop: Adding Keeper (SL) to list');
            players.unshift({
                name: 'SL',
                lastActivity: now
            });
        }

        // Sort by most recent activity (except keeper at top)
        if (players.length > 0) {
            var keeper = players.shift(); // Remove SL from top
            players.sort(function(a, b) {
                return b.lastActivity - a.lastActivity;
            });
            if (keeper) players.unshift(keeper); // Put SL back at top
        }
    }

    return players;
}

function requestRemoteControl(playerName, password) {
    console.log('🔵 requestRemoteControl CALLED:', {
        playerName: playerName,
        password: password ? '***' : '(none)',
        _remoteDesktopActive: _remoteDesktopActive
    });

    if (_remoteDesktopActive) {
        console.log('❌ Already in remote session, aborting');
        alert('Already connected to a remote session. Disconnect first.');
        return;
    }

    var sessionId = generateSessionId();
    var requesterName = 'User'; // Could get from settings
    console.log('🆔 Generated sessionId:', sessionId);

    var session = {
        id: sessionId,
        playerName: playerName,
        keeperName: requesterName,
        state: 'requesting',
        startTime: Date.now()
    };

    _remoteDesktopSessions[sessionId] = session;
    console.log('💾 Stored session:', session);

    // Send request to player
    var payload = {
        sessionId: sessionId,
        keeperName: requesterName,
        password: password || '',
        timestamp: Date.now()
    };
    var message = 'REMOTE_REQUEST:' + JSON.stringify(payload);
    console.log('[RD] Sending REMOTE_REQUEST to:', playerName);

    sendRemoteSignal(playerName, message);
    updateRemoteViewerStatus('Waiting for ' + playerName + ' to approve...');

    // Timeout after 30 seconds
    setTimeout(function() {
        if (session.state === 'requesting') {
            console.log('[RD] Request timed out for session:', sessionId);
            delete _remoteDesktopSessions[sessionId];
            updateRemoteViewerStatus('Request timed out');
        }
    }, 30000);
}

function handleRemoteApprovalResponse(data) {
    console.log('📥 Received REMOTE_APPROVED:', {
        sessionId: data.sessionId,
        approved: data.approved,
        reason: data.reason
    });

    var session = _remoteDesktopSessions[data.sessionId];
    if (!session) {
        console.log('⚠️ Received REMOTE_APPROVED for unknown session:', data.sessionId);
        console.log('⚠️ Available sessions:', Object.keys(_remoteDesktopSessions));
        return;
    }

    console.log('✅ Session found:', session);

    // Only the VIEWER (state 'requesting') should process approvals
    // The HOST receives the echo too but should ignore it to keep 'hosting' state
    if (session.state === 'hosting') {
        console.log('⏭️ Ignoring REMOTE_APPROVED echo on host side');
        return;
    }

    // Check if password is required
    if (!data.approved && data.reason === 'PASSWORD_REQUIRED') {
        var password = prompt('🔐 Password Required\n\n' + session.playerName + ' requires a password for remote access.\n\nEnter password:');

        if (password) {
            // Retry with password
            delete _remoteDesktopSessions[data.sessionId];
            requestRemoteControl(session.playerName, password);
        } else {
            delete _remoteDesktopSessions[data.sessionId];
            updateRemoteViewerStatus('❌ Password required');
        }
        return;
    }

    if (data.approved) {
        console.log('✅ Approval received for session:', data.sessionId);
        session.state = 'connected';
        _remoteDesktopActive = true;
        window._remoteDesktopActive = true; // Expose for WebSocket module
        console.log('✅ _remoteDesktopActive set to:', _remoteDesktopActive);

        // Ensure viewer's WebSocket is connected to receive the stream
        var wsConnected = window.TSimWebSocket && window.TSimWebSocket.isConnected();
        console.log('[RD] Viewer WebSocket connected:', wsConnected);
        if (!wsConnected && window.TSimWebSocket) {
            console.log('[RD] Viewer WebSocket not connected, connecting now...');
            window.TSimWebSocket.connect();
        }

        updateRemoteViewerStatus('✅ Connected to ' + session.playerName);
        console.log('✅ Calling showRemoteViewerScreen...');
        showRemoteViewerScreen();
        console.log('✅ showRemoteViewerScreen completed');

        // Send REMOTE_READY after WebSocket is fully subscribed
        // This tells the remote to start streaming - prevents race condition
        // where remote starts before viewer's WS is registered on server
        var readySessionId = data.sessionId;
        var readyPlayerName = session.playerName;
        var readyAttempts = 0;
        var sendReadyWhenSubscribed = function() {
            readyAttempts++;
            var fullySubscribed = window.TSimWebSocket && window.TSimWebSocket.isFullySubscribed();
            var justConnected = window.TSimWebSocket && window.TSimWebSocket.isConnected();
            console.log('[RD] Ready check #' + readyAttempts + ': fullySubscribed=' + fullySubscribed + ', connected=' + justConnected);

            // Send REMOTE_READY once fully subscribed, or after 3 seconds with basic connection
            if (fullySubscribed || (justConnected && readyAttempts >= 6)) {
                var viewerName = (typeof window.getPlayerName === 'function') ? window.getPlayerName() : 'Player';
                var readyPayload = { sessionId: readySessionId, viewerName: viewerName };
                var readyMessage = 'REMOTE_READY:' + JSON.stringify(readyPayload);
                console.log('[RD] Sending REMOTE_READY to', readyPlayerName, 'viewerName:', viewerName);
                sendRemoteSignal(readyPlayerName, readyMessage);
            } else if (readyAttempts < 20) {
                // Retry every 500ms for up to 10 seconds
                setTimeout(sendReadyWhenSubscribed, 500);
            } else {
                console.warn('[RD] Gave up waiting for WS subscription, sending REMOTE_READY anyway');
                var viewerName = (typeof window.getPlayerName === 'function') ? window.getPlayerName() : 'Player';
                var readyPayload = { sessionId: readySessionId, viewerName: viewerName };
                var readyMessage = 'REMOTE_READY:' + JSON.stringify(readyPayload);
                sendRemoteSignal(readyPlayerName, readyMessage);
            }
        };
        // Start checking after a brief delay to let WS stabilize
        setTimeout(sendReadyWhenSubscribed, 300);

        // Auto-disconnect after timeout
        setTimeout(function() {
            if (_remoteDesktopActive && _remoteDesktopSessions[data.sessionId]) {
                disconnectRemoteSession();
                alert('Remote session timed out after 30 minutes');
            }
        }, REMOTE_SESSION_TIMEOUT);

    } else {
        // DON'T delete session yet - might get approval after rejection (duplicate messages)
        // Only update status if session is still in 'requesting' state
        console.log('❌ Rejection received:', data.reason, '- Session state:', session.state);
        if (session.state === 'requesting') {
            var reason = data.reason || 'denied the request';
            updateRemoteViewerStatus('❌ ' + session.playerName + ': ' + reason);

            // Delete session after 5 seconds (in case approval comes late)
            setTimeout(function() {
                if (_remoteDesktopSessions[data.sessionId] && _remoteDesktopSessions[data.sessionId].state === 'requesting') {
                    delete _remoteDesktopSessions[data.sessionId];
                    console.log('🗑️ Deleted rejected session after delay:', data.sessionId);
                }
            }, 5000);
        }
    }
}

function updateRemoteViewerStatus(text) {
    var status = document.getElementById('remoteViewerStatus');
    if (status) status.textContent = text;
}

function showRemoteViewerScreen() {
    var list = document.getElementById('remotePlayerList');
    var screen = document.getElementById('remoteViewerScreen');
    var controls = document.getElementById('remoteViewerControls');

    if (list) list.style.display = 'none';
    if (screen) screen.style.display = 'block';
    if (controls) controls.style.display = 'flex';
}

function hideRemoteViewerScreen() {
    var list = document.getElementById('remotePlayerList');
    var screen = document.getElementById('remoteViewerScreen');
    var controls = document.getElementById('remoteViewerControls');

    if (list) list.style.display = 'block';
    if (screen) screen.style.display = 'none';
    if (controls) controls.style.display = 'none';
}

function disconnectRemoteSession() {
    if (!_remoteDesktopActive) return;

    // Find active session
    var sessionId = null;
    for (var id in _remoteDesktopSessions) {
        if (_remoteDesktopSessions[id].state === 'connected') {
            sessionId = id;
            break;
        }
    }

    if (sessionId) {
        var session = _remoteDesktopSessions[sessionId];

        // Send disconnect message to player
        var payload = { sessionId: sessionId };
        var message = 'REMOTE_DISCONNECT:' + JSON.stringify(payload);
        sendRemoteSignal(session.playerName, message);

        delete _remoteDesktopSessions[sessionId];
    }

    _remoteDesktopActive = false;
    window._remoteDesktopActive = false;
    _lastRemoteFrame = null;

    var canvas = document.getElementById('remoteViewerCanvas');
    if (canvas) {
        var ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    updateRemoteViewerStatus('Disconnected');
    hideRemoteViewerScreen();
}

function handleRemoteFrame(data) {
    console.log('🎬 handleRemoteFrame called, _remoteDesktopActive =', _remoteDesktopActive);
    if (!_remoteDesktopActive) {
        console.log('⚠️ REMOTE_FRAME ignored - _remoteDesktopActive is false');
        return;
    }

    var frameId = data.frameId;
    var chunk = data.chunk || 0;
    var totalChunks = data.totalChunks || 1;
    var frameData = data.data;

    // If chunked, reassemble
    if (totalChunks > 1) {
        if (!_remoteChunkBuffer[frameId]) {
            _remoteChunkBuffer[frameId] = {
                chunks: new Array(totalChunks),
                received: 0,
                total: totalChunks
            };
        }

        if (!_remoteChunkBuffer[frameId].chunks[chunk]) {
            _remoteChunkBuffer[frameId].chunks[chunk] = frameData;
            _remoteChunkBuffer[frameId].received++;
        }

        // Wait for all chunks
        if (_remoteChunkBuffer[frameId].received < totalChunks) {
            return;
        }

        // All chunks received, reassemble
        frameData = _remoteChunkBuffer[frameId].chunks.join('');
        delete _remoteChunkBuffer[frameId];
    }

    // Display frame
    displayRemoteFrame(frameData);
}

function displayRemoteFrame(base64Data) {
    console.log('🖼️ displayRemoteFrame called, data length:', base64Data ? base64Data.length : 0);
    var canvas = document.getElementById('remoteViewerCanvas');
    if (!canvas) {
        console.error('❌ remoteViewerCanvas not found!');
        return;
    }

    var img = new Image();
    img.onload = function() {
        console.log('✅ Frame image loaded:', img.width + 'x' + img.height);
        canvas.width = img.width;
        canvas.height = img.height;

        var ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);

        _lastRemoteFrame = canvas;
    };
    img.src = 'data:image/jpeg;base64,' + base64Data;
}

function handleRemoteViewerClick(e) {
    // Always stop propagation so clicks don't reach the viewer's own UI
    e.stopPropagation();
    e.preventDefault();

    if (!_remoteDesktopActive) return;

    var canvas = document.getElementById('remoteViewerCanvas');
    if (!canvas) return;

    var rect = canvas.getBoundingClientRect();
    var x = e.clientX - rect.left;
    var y = e.clientY - rect.top;

    // Convert to percentage using display size (rect), not canvas pixel size
    var xPercent = (x / rect.width) * 100;
    var yPercent = (y / rect.height) * 100;

    sendRemoteInput({
        type: 'click',
        x: xPercent,
        y: yPercent,
        button: e.button
    });
}

function sendRemoteInput(inputData) {
    // Find active session
    var sessionId = null;
    for (var id in _remoteDesktopSessions) {
        if (_remoteDesktopSessions[id].state === 'connected') {
            sessionId = id;
            break;
        }
    }

    if (!sessionId) return;

    var session = _remoteDesktopSessions[sessionId];
    var payload = Object.assign({}, inputData, { sessionId: sessionId });
    var message = 'REMOTE_INPUT:' + JSON.stringify(payload);

    sendRemoteSignal(session.playerName, message);
}

// =============================================================================
// REMOTE DESKTOP HOST (Player Side)
// =============================================================================

function handleRemoteControlRequest(data) {
    console.log('🟢 handleRemoteControlRequest CALLED:', {
        data: data,
        sessionId: data.sessionId,
        _remoteDesktopActive: _remoteDesktopActive
    });

    // Prevent duplicate processing of the same request
    if (_remoteDesktopSessions[data.sessionId]) {
        console.log('⚠️ Already processing request for session:', data.sessionId, '- Ignoring duplicate');
        return;
    }

    if (_remoteDesktopActive) {
        console.log('❌ Already in remote session, sending rejection');
        sendRemoteApproval(data.sessionId, false, 'Already in a remote session', data._senderSessionName);
        return;
    }

    var settings = getRemoteDesktopSettings();
    var requesterName = data.keeperName || 'Remote User';
    var providedPassword = data.password || '';
    console.log('🔐 Settings check:', {
        enabled: settings.enabled,
        autoApprove: settings.autoApprove,
        hasPassword: !!settings.password,
        requesterName: requesterName,
        providedPassword: providedPassword ? '***' : '(none)'
    });

    // Check if remote desktop is enabled
    if (!settings.enabled) {
        console.log('❌ Remote Desktop is DISABLED, sending rejection');
        sendRemoteApproval(data.sessionId, false, 'Remote Desktop is disabled', data._senderSessionName);
        return;
    }

    // Create session entry immediately to prevent duplicate processing
    _remoteDesktopSessions[data.sessionId] = {
        id: data.sessionId,
        keeperName: requesterName,
        keeperSessionName: data._senderSessionName || 'SL', // Use actual sender name
        state: 'pending',
        startTime: Date.now()
    };
    console.log('📝 Created session entry for:', data.sessionId);
    console.log('📝 Keeper session name:', data._senderSessionName || 'SL');

    // Check password if set
    if (settings.password && settings.password !== providedPassword) {
        // Password required but not provided or wrong
        if (!providedPassword) {
            // Request password from requester
            console.log('🔑 Password REQUIRED but not provided, requesting password');
            sendRemoteApproval(data.sessionId, false, 'PASSWORD_REQUIRED', data._senderSessionName);
        } else {
            // Wrong password
            console.log('❌ INCORRECT password provided');
            sendRemoteApproval(data.sessionId, false, 'Incorrect password', data._senderSessionName);
        }
        return;
    }

    // Auto-approve if enabled
    if (settings.autoApprove) {
        console.log('✅ Auto-approve ENABLED, approving automatically');
        sendRemoteApproval(data.sessionId, true, '', data._senderSessionName);
        startRemoteHostSession(data.sessionId, requesterName);
        return;
    }

    // Auto-approve: browser's getDisplayMedia dialog serves as user consent
    console.log('✅ Approving - browser screen share dialog will confirm');
    sendRemoteApproval(data.sessionId, true, '', data._senderSessionName);
    startRemoteHostSession(data.sessionId, requesterName);
}

function sendRemoteApproval(sessionId, approved, reason, keeperSessionName) {
    var payload = {
        sessionId: sessionId,
        approved: approved,
        reason: reason || ''
    };

    var message = 'REMOTE_APPROVED:' + JSON.stringify(payload);
    var recipient = keeperSessionName || 'SL'; // Use actual keeper session name if available

    console.log('[RD] Sending REMOTE_APPROVED to:', recipient);
    sendRemoteSignal(recipient, message);
}

var _remoteStreamStartTimeout = null; // Fallback timeout to start streaming if REMOTE_READY never arrives

function startRemoteHostSession(sessionId, keeperName) {
    _remoteDesktopActive = true;
    window._remoteDesktopActive = true;
    // Preserve keeperSessionName from existing session
    var existingSession = _remoteDesktopSessions[sessionId];

    _remoteDesktopSessions[sessionId] = {
        id: sessionId,
        keeperName: keeperName,
        keeperSessionName: existingSession ? existingSession.keeperSessionName : 'SL',
        state: 'hosting',
        streamStarted: false,
        startTime: Date.now()
    };

    // Request screen capture (getDisplayMedia)
    // Browser's own sharing dialog serves as user consent
    requestScreenCapture().then(function(ok) {
        if (ok) {
            console.log('[RD] Screen capture ready - will use fast video-based frames');
        } else {
            console.log('[RD] Screen capture denied or unavailable - stopping session');
            stopRemoteHostSession();
        }
    });

    console.log('[RD] Host session created, waiting for REMOTE_READY from viewer before streaming...');

    // Fallback: if REMOTE_READY doesn't arrive within 8 seconds, start streaming anyway
    // (handles case where viewer is on older version without REMOTE_READY support)
    _remoteStreamStartTimeout = setTimeout(function() {
        var session = _remoteDesktopSessions[sessionId];
        if (session && session.state === 'hosting' && !session.streamStarted) {
            console.log('[RD] REMOTE_READY timeout - starting stream with fallback recipient');
            var streamRecipient = session.keeperSessionName || keeperName;
            startRemoteStreaming(sessionId, streamRecipient);
        }
    }, 8000);

    // Auto-disconnect after timeout
    setTimeout(function() {
        if (_remoteDesktopActive && _remoteDesktopSessions[sessionId]) {
            stopRemoteHostSession();
            alert('Remote session timed out after 30 minutes');
        }
    }, REMOTE_SESSION_TIMEOUT);
}

function handleRemoteReady(data) {
    console.log('[RD] Received REMOTE_READY:', data);

    var session = _remoteDesktopSessions[data.sessionId];
    if (!session) {
        console.log('[RD] REMOTE_READY for unknown session:', data.sessionId);
        return;
    }

    // Only the HOST should process REMOTE_READY
    if (session.state !== 'hosting') {
        console.log('[RD] Ignoring REMOTE_READY on non-hosting side, state:', session.state);
        return;
    }

    // Clear the fallback timeout
    if (_remoteStreamStartTimeout) {
        clearTimeout(_remoteStreamStartTimeout);
        _remoteStreamStartTimeout = null;
    }

    // Use the viewer's actual WebSocket name for targeting the stream
    var viewerWsName = data.viewerName || session.keeperSessionName || session.keeperName;
    console.log('[RD] Viewer is ready, WS name:', viewerWsName, '- starting stream');

    // If stream already started (e.g., fallback fired), restart with correct name
    if (session.streamStarted) {
        console.log('[RD] Stream already started, restarting with correct viewer name');
        if (_remoteFrameCapture) {
            clearInterval(_remoteFrameCapture);
            _remoteFrameCapture = null;
        }
        if (window.TSimWebSocket) {
            window.TSimWebSocket.endStream();
        }
        session.streamStarted = false;
    }

    startRemoteStreaming(data.sessionId, viewerWsName);
}

function startRemoteStreaming(sessionId, streamRecipient) {
    var session = _remoteDesktopSessions[sessionId];
    if (!session || session.streamStarted) return;

    session.streamStarted = true;
    _frameSendCount = 0;
    _captureInProgress = false;

    console.log('[RD] Starting stream to recipient:', streamRecipient);

    var startCapture = function() {
        if (window.TSimWebSocket && window.TSimWebSocket.isConnected()) {
            // Start named stream targeting the recipient by their actual session name
            window.TSimWebSocket.startStream(
                sessionId,
                [streamRecipient],
                'video-frame',
                'image/jpeg',
                { fps: Math.round(1000 / REMOTE_FRAME_INTERVAL), quality: REMOTE_FRAME_QUALITY }
            );

            // Start screen capture loop using setInterval
            // captureAndSendFrame has its own _captureInProgress guard to prevent stacking
            _remoteFrameCapture = setInterval(function() {
                captureAndSendFrame(sessionId);
            }, REMOTE_FRAME_INTERVAL);
        } else {
            // WebSocket not ready yet, ensure it's connecting and retry
            if (window.TSimWebSocket && !window.TSimWebSocket.isConnected()) {
                window.TSimWebSocket.connect();
            }
            setTimeout(startCapture, 500);
        }
    };
    startCapture();
}

function stopRemoteHostSession() {
    if (_remoteFrameCapture) {
        clearInterval(_remoteFrameCapture);
        _remoteFrameCapture = null;
    }

    if (_remoteStreamStartTimeout) {
        clearTimeout(_remoteStreamStartTimeout);
        _remoteStreamStartTimeout = null;
    }

    // End WebSocket stream
    if (window.TSimWebSocket) {
        window.TSimWebSocket.endStream();
    }

    // Stop screen capture
    cleanupScreenCapture();

    _remoteDesktopActive = false;
    window._remoteDesktopActive = false;
    _remoteDesktopSessions = {};

    hideRemoteControlIndicator();
}

function showRemoteControlIndicator(keeperName) {
    var indicator = document.getElementById('remoteControlIndicator');
    if (!indicator) {
        indicator = document.createElement('div');
        indicator.id = 'remoteControlIndicator';
        indicator.className = 'remote-control-indicator';
        indicator.innerHTML =
            '<div class="remote-indicator-content">' +
            '<span class="remote-indicator-icon">🔴</span>' +
            '<span class="remote-indicator-text">Remote Control Active - ' + keeperName + '</span>' +
            '<button class="remote-indicator-disconnect" onclick="window.disconnectRemoteFromPlayer()">Disconnect</button>' +
            '</div>';
        document.body.appendChild(indicator);
    }
    indicator.style.display = 'flex';
}

function hideRemoteControlIndicator() {
    var indicator = document.getElementById('remoteControlIndicator');
    if (indicator) indicator.style.display = 'none';
}

function disconnectRemoteFromPlayer() {
    if (!_remoteDesktopActive) return;

    // Find active session
    var sessionId = null;
    for (var id in _remoteDesktopSessions) {
        sessionId = id;
        break;
    }

    if (sessionId) {
        // Send disconnect to keeper
        var session = _remoteDesktopSessions[sessionId];
        var keeperSessionName = session && session.keeperSessionName ? session.keeperSessionName : 'SL';

        var payload = { sessionId: sessionId };
        var message = 'REMOTE_DISCONNECT:' + JSON.stringify(payload);
        sendRemoteSignal(keeperSessionName, message);
    }

    stopRemoteHostSession();
}

var _frameSendCount = 0;
var _captureInProgress = false;
var _captureScheduled = null;
var _captureStartTime = 0;

// Screen Capture API - captures actual rendered pixels (~1ms per frame)
var _remoteMediaStream = null;
var _remoteVideoElement = null;
var _remoteScreenCaptureCanvas = null;
var _remoteScreenCaptureCtx = null;

/**
 * Request screen capture from the browser (getDisplayMedia).
 * Must be called from a user gesture (e.g. clicking Approve button).
 * Returns a promise that resolves to true if successful.
 */
function requestScreenCapture() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
        console.log('[RD] getDisplayMedia not available');
        return Promise.resolve(false);
    }

    return navigator.mediaDevices.getDisplayMedia({
        video: {
            displaySurface: 'browser',
            cursor: 'always',
            width: { ideal: REMOTE_FRAME_MAX_WIDTH },
            height: { ideal: REMOTE_FRAME_MAX_HEIGHT },
            frameRate: { ideal: Math.round(1000 / REMOTE_FRAME_INTERVAL) }
        },
        audio: false,
        preferCurrentTab: true
    }).then(function(stream) {
        _remoteMediaStream = stream;

        // Create hidden video element to receive the stream
        _remoteVideoElement = document.createElement('video');
        _remoteVideoElement.srcObject = stream;
        _remoteVideoElement.muted = true;
        _remoteVideoElement.playsInline = true;
        _remoteVideoElement.style.position = 'fixed';
        _remoteVideoElement.style.left = '-9999px';
        _remoteVideoElement.style.top = '-9999px';
        _remoteVideoElement.style.width = '1px';
        _remoteVideoElement.style.height = '1px';
        document.body.appendChild(_remoteVideoElement);
        _remoteVideoElement.play();

        // Pre-allocate canvas for frame capture
        _remoteScreenCaptureCanvas = document.createElement('canvas');
        _remoteScreenCaptureCanvas.width = REMOTE_FRAME_MAX_WIDTH;
        _remoteScreenCaptureCanvas.height = REMOTE_FRAME_MAX_HEIGHT;
        _remoteScreenCaptureCtx = _remoteScreenCaptureCanvas.getContext('2d');

        // Handle user stopping the share via browser UI
        stream.getVideoTracks()[0].addEventListener('ended', function() {
            console.log('[RD] User stopped screen sharing');
            cleanupScreenCapture();
        });

        console.log('[RD] Screen capture started via getDisplayMedia');
        return true;
    }).catch(function(err) {
        console.log('[RD] getDisplayMedia failed:', err.message);
        return false;
    });
}

function cleanupScreenCapture() {
    if (_remoteMediaStream) {
        _remoteMediaStream.getTracks().forEach(function(track) { track.stop(); });
        _remoteMediaStream = null;
    }
    if (_remoteVideoElement) {
        _remoteVideoElement.srcObject = null;
        if (_remoteVideoElement.parentNode) _remoteVideoElement.parentNode.removeChild(_remoteVideoElement);
        _remoteVideoElement = null;
    }
    _remoteScreenCaptureCanvas = null;
    _remoteScreenCaptureCtx = null;
}

function captureAndSendFrame(sessionId) {
    if (_captureInProgress) {
        if (Date.now() - _captureStartTime > REMOTE_CAPTURE_TIMEOUT) {
            console.warn('[RD] Capture stuck for', Date.now() - _captureStartTime, 'ms - force resetting');
            _captureInProgress = false;
        } else {
            return;
        }
    }
    _captureInProgress = true;
    _captureStartTime = Date.now();

    // Preferred: Screen Capture API - draws video frame to canvas (~1ms)
    if (_remoteVideoElement && _remoteVideoElement.readyState >= 2 && _remoteScreenCaptureCtx) {
        var vw = _remoteVideoElement.videoWidth || REMOTE_FRAME_MAX_WIDTH;
        var vh = _remoteVideoElement.videoHeight || REMOTE_FRAME_MAX_HEIGHT;

        // Resize canvas to match video if needed
        var ratio = Math.min(REMOTE_FRAME_MAX_WIDTH / vw, REMOTE_FRAME_MAX_HEIGHT / vh, 1);
        var cw = Math.floor(vw * ratio);
        var ch = Math.floor(vh * ratio);
        if (_remoteScreenCaptureCanvas.width !== cw || _remoteScreenCaptureCanvas.height !== ch) {
            _remoteScreenCaptureCanvas.width = cw;
            _remoteScreenCaptureCanvas.height = ch;
        }

        _remoteScreenCaptureCtx.drawImage(_remoteVideoElement, 0, 0, cw, ch);
        _remoteScreenCaptureCanvas.toBlob(function(blob) {
            _captureInProgress = false;
            if (blob && window.TSimWebSocket) {
                var sent = window.TSimWebSocket.sendFrame(blob);
                _frameSendCount++;
                if (_frameSendCount <= 5 || _frameSendCount % 50 === 0) {
                    console.log('[RD] Frame #' + _frameSendCount + ' sent:', blob.size, 'bytes (screen capture)');
                }
            }
        }, 'image/jpeg', REMOTE_FRAME_QUALITY);
        return;
    }

    // Fallback: html2canvas with hard 3-second timeout
    var desktop = document.getElementById('desktop') || document.body;
    var capturePromise;
    if (window.html2canvas) {
        capturePromise = Promise.race([
            window.html2canvas(desktop, {
                scale: 0.5,
                logging: false,
                useCORS: true,
                allowTaint: true,
                backgroundColor: '#1a1a1a',
                width: Math.min(desktop.scrollWidth, REMOTE_FRAME_MAX_WIDTH * 2),
                height: Math.min(desktop.scrollHeight, REMOTE_FRAME_MAX_HEIGHT * 2),
                windowWidth: desktop.scrollWidth,
                windowHeight: desktop.scrollHeight
            }),
            new Promise(function(_, reject) {
                setTimeout(function() { reject(new Error('html2canvas timeout')); }, 3000);
            })
        ]);
    } else {
        capturePromise = captureElementToCanvas(desktop);
    }

    capturePromise.then(function(canvas) {
        var w = canvas.width;
        var h = canvas.height;

        if (w > REMOTE_FRAME_MAX_WIDTH || h > REMOTE_FRAME_MAX_HEIGHT) {
            var ratio = Math.min(REMOTE_FRAME_MAX_WIDTH / w, REMOTE_FRAME_MAX_HEIGHT / h);
            var newW = Math.floor(w * ratio);
            var newH = Math.floor(h * ratio);
            var resized = document.createElement('canvas');
            resized.width = newW;
            resized.height = newH;
            var ctx = resized.getContext('2d');
            ctx.drawImage(canvas, 0, 0, newW, newH);
            canvas = resized;
        }

        canvas.toBlob(function(blob) {
            _captureInProgress = false;
            if (blob && window.TSimWebSocket) {
                var sent = window.TSimWebSocket.sendFrame(blob);
                _frameSendCount++;
                if (_frameSendCount <= 5 || _frameSendCount % 20 === 0) {
                    console.log('[RD] Frame #' + _frameSendCount + ' sent:', blob.size, 'bytes (html2canvas)');
                }
            }
        }, 'image/jpeg', REMOTE_FRAME_QUALITY);
    }).catch(function(err) {
        _captureInProgress = false;
        if (_frameSendCount <= 3) console.warn('[RD] Capture failed:', err.message);
    });
}

function splitIntoChunks(str, size) {
    var chunks = [];
    for (var i = 0; i < str.length; i += size) {
        chunks.push(str.substring(i, i + size));
    }
    return chunks;
}

// Helper: toggle a submenu directly (no dependency on app.js handlers)
function _rdToggleSubmenu(submenuItem) {
    if (!submenuItem) return;
    var submenu = submenuItem.querySelector(':scope > .menu-submenu');
    if (!submenu) return;

    // Close sibling submenus and reset their styles
    var parent = submenuItem.parentElement;
    if (parent) {
        parent.querySelectorAll(':scope > .menu-submenu-item.submenu-open').forEach(function(item) {
            if (item !== submenuItem) {
                item.classList.remove('submenu-open');
                var sub = item.querySelector(':scope > .menu-submenu');
                if (sub) { sub.style.position = ''; sub.style.left = ''; sub.style.top = ''; }
            }
        });
    }

    // Toggle
    submenuItem.classList.toggle('submenu-open');

    // If now open, position with fixed coords to escape parent overflow clipping
    if (submenuItem.classList.contains('submenu-open')) {
        requestAnimationFrame(function() {
            var parentRect = submenuItem.getBoundingClientRect();
            var menuRect = submenu.getBoundingClientRect();
            var vw = window.innerWidth;
            var vh = window.innerHeight;

            var left = parentRect.right - 5;
            var top = parentRect.top - 5;

            // Flip left if overflows right
            if (left + menuRect.width > vw) {
                left = parentRect.left - menuRect.width + 5;
                if (left < 0) left = 4;
            }
            // Shift up if overflows bottom
            if (top + menuRect.height > vh) {
                top = vh - menuRect.height - 4;
                if (top < 0) top = 4;
            }

            submenu.style.position = 'fixed';
            submenu.style.left = left + 'px';
            submenu.style.top = top + 'px';
        });
    } else {
        // Reset when closing
        submenu.style.position = '';
        submenu.style.left = '';
        submenu.style.top = '';
    }
}

// Helper: convert remote percentage coords to viewport pixel coords
// Uses window.innerWidth/innerHeight since elementFromPoint() expects viewport coords
function _rdCoordsToPixels(data) {
    return {
        x: (data.x / 100) * window.innerWidth,
        y: (data.y / 100) * window.innerHeight
    };
}

function handleRemoteInputEvent(data) {
    if (!_remoteDesktopActive) return;

    var session = _remoteDesktopSessions[data.sessionId];
    if (!session) return;

    // Only process input on the HOST side (the one being controlled)
    if (session.state !== 'hosting') return;

    var coords = _rdCoordsToPixels(data);
    var x = coords.x;
    var y = coords.y;

    if (data.type === 'click') {
        var element = document.elementFromPoint(x, y);
        if (element) {
            var interactive = element.closest('button, a, input, select, textarea, [onclick], [data-action], .menu-button, .start-button, .desktop-icon, .app-icon, .taskbar-entry, .menu-dropdown-item, [data-panel-id]');
            var target = interactive || element;
            var desktopIcon = element.closest('.desktop-icon');

            // Check if this is a submenu trigger
            var submenuItem = element.closest('.menu-submenu-item');
            var hasSubmenuEl = submenuItem ? submenuItem.querySelector(':scope > .has-submenu') : null;
            var isSubmenuTrigger = submenuItem && hasSubmenuEl && (element.closest('.has-submenu') || element.classList.contains('submenu-arrow'));

            if (isSubmenuTrigger) {
                // Toggle submenu directly - don't rely on app.js handlers
                _rdToggleSubmenu(submenuItem);
            } else if (desktopIcon) {
                desktopIcon.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window }));
            } else {
                target.click();
            }

            if (target.focus && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA' || target.tagName === 'BUTTON')) {
                target.focus();
            }
        }
    } else if (data.type === 'mousedown') {
        // Dispatch real mousedown for drag support
        var el = document.elementFromPoint(x, y);
        if (el) {
            el.dispatchEvent(new MouseEvent('mousedown', {
                bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, view: window
            }));
        }
    } else if (data.type === 'mousemove') {
        // Dispatch mousemove on document for drag tracking
        document.dispatchEvent(new MouseEvent('mousemove', {
            bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, view: window
        }));
    } else if (data.type === 'mouseup') {
        // Dispatch mouseup on document for drag end
        document.dispatchEvent(new MouseEvent('mouseup', {
            bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, view: window
        }));
    } else if (data.type === 'keypress') {
        var event = new KeyboardEvent('keydown', {
            key: data.key, code: data.code,
            ctrlKey: data.ctrlKey, shiftKey: data.shiftKey, altKey: data.altKey
        });
        document.dispatchEvent(event);
    }

    // Trigger an immediate frame capture after input (except mousemove - too frequent)
    if (data.type !== 'mousemove') {
        setTimeout(function() { captureAndSendFrame(data.sessionId); }, 100);
    }
}

function handleRemoteDisconnect(data) {
    if (!_remoteDesktopActive) return;

    var session = _remoteDesktopSessions[data.sessionId];
    if (!session) return;

    stopRemoteHostSession();
    alert('Remote control session ended by ' + (session.keeperName || 'keeper'));
}

// =============================================================================
// REMOTE DESKTOP MESSAGE ROUTING
// =============================================================================

var handleRemoteDesktopRelay = null;

function initRemoteDesktopMessaging() {
    console.log('🔧 initRemoteDesktopMessaging called');

    // The lightweight startup router owns window.onWebSocketRelay and forwards here.
    handleRemoteDesktopRelay = function(from, payload, fromLogin) {
        // Route REMOTE_ messages received via WebSocket relay
        if (!payload || typeof payload !== 'string') return;
        try {
            if (payload.startsWith('COC_APP_RELAY:')) {
                var relayEnvelope = JSON.parse(payload.substring('COC_APP_RELAY:'.length));
                console.log('[coc-relay][host] received', {
                    appId: relayEnvelope && relayEnvelope.appId ? relayEnvelope.appId : '',
                    manifestUrl: relayEnvelope && relayEnvelope.manifestUrl ? relayEnvelope.manifestUrl : '',
                    from: from || '',
                    channel: relayEnvelope && relayEnvelope.channel ? relayEnvelope.channel : '',
                    payloadType: relayEnvelope && relayEnvelope.payload && relayEnvelope.payload.type ? String(relayEnvelope.payload.type) : ''
                });
                dispatchRelayToAppInstances(
                    relayEnvelope && relayEnvelope.appId ? relayEnvelope.appId : '',
                    relayEnvelope && relayEnvelope.manifestUrl ? relayEnvelope.manifestUrl : '',
                    from || '',
                    relayEnvelope && relayEnvelope.channel ? relayEnvelope.channel : '',
                    relayEnvelope ? relayEnvelope.payload : null,
                    fromLogin || ''
                );
            } else if (payload.startsWith('REMOTE_REQUEST:')) {
                var d = JSON.parse(payload.substring('REMOTE_REQUEST:'.length));
                d._senderSessionName = from;
                handleRemoteControlRequest(d);
            } else if (payload.startsWith('REMOTE_APPROVED:')) {
                var d = JSON.parse(payload.substring('REMOTE_APPROVED:'.length));
                handleRemoteApprovalResponse(d);
            } else if (payload.startsWith('REMOTE_READY:')) {
                var d = JSON.parse(payload.substring('REMOTE_READY:'.length));
                handleRemoteReady(d);
            } else if (payload.startsWith('REMOTE_INPUT:')) {
                var d = JSON.parse(payload.substring('REMOTE_INPUT:'.length));
                handleRemoteInputEvent(d);
            } else if (payload.startsWith('REMOTE_FRAME:')) {
                var d = JSON.parse(payload.substring('REMOTE_FRAME:'.length));
                handleRemoteFrame(d);
            } else if (payload.startsWith('REMOTE_DISCONNECT:')) {
                var d = JSON.parse(payload.substring('REMOTE_DISCONNECT:'.length));
                handleRemoteDisconnect(d);
            }
        } catch (e) {
            console.error('[RD] Error handling relay message:', e);
        }
    };

    console.log('🔍 window.processServerResponse exists?', typeof window.processServerResponse);

    // Hook into existing message processing
    if (typeof window.processServerResponse === 'function') {
        console.log('✅ Installing Remote Desktop message routing wrapper');

        // Check if already wrapped (prevent double-wrapping)
        if (window.processServerResponse._remoteDesktopWrapped) {
            console.log('⚠️ Already wrapped, skipping');
            window._remoteDesktopInitialized = true;
            return;
        }

        var originalProcess = window.processServerResponse;
        window.processServerResponse = function(text, isHistory) {
            // Quick check: if the raw text contains any REMOTE_ prefix, intercept immediately
            // This prevents control messages from appearing in the chat panel
            if (text && typeof text === 'string' && /REMOTE_(REQUEST|APPROVED|READY|INPUT|FRAME|DISCONNECT):/.test(text)) {
                // Still need to parse and route, but guaranteed not to fall through to chat
                var _remoteHandled = false;

                // Extract message content - try envelope format first
                var _mc = text;
                if (text.startsWith('#,')) {
                    var _ep = text.split(',');
                    if (_ep.length >= 7) _mc = _ep.slice(6).join(',');
                }

                // Try to find the actual REMOTE_ message within (handles recipient,sender,MESSAGE format)
                var _rmatch = _mc.match(/REMOTE_(REQUEST|APPROVED|READY|INPUT|FRAME|DISCONNECT):\{/);
                if (_rmatch) {
                    var _rmIdx = _mc.indexOf('REMOTE_' + _rmatch[1] + ':');
                    var _rmsg = _mc.substring(_rmIdx);
                    // Also check lines
                    if (_mc.indexOf('\n') >= 0) {
                        var _lines = _mc.split('\n');
                        for (var _li = 0; _li < _lines.length; _li++) {
                            var _line = _lines[_li];
                            var _lp = _line.split(',');
                            var _lmsg = _lp.length >= 3 ? _lp.slice(2).join(',') : _line;
                            if (/^REMOTE_(REQUEST|APPROVED|READY|INPUT|FRAME|DISCONNECT):/.test(_lmsg)) {
                                _rmsg = _lmsg;
                                break;
                            }
                        }
                    } else {
                        var _sp = _mc.split(',');
                        if (_sp.length >= 3) {
                            var _extracted = _sp.slice(2).join(',');
                            if (/^REMOTE_(REQUEST|APPROVED|READY|INPUT|FRAME|DISCONNECT):/.test(_extracted)) {
                                _rmsg = _extracted;
                            }
                        }
                    }

                    // Route the message
                    try {
                        if (_rmsg.startsWith('REMOTE_REQUEST:')) {
                            var _d = JSON.parse(_rmsg.substring('REMOTE_REQUEST:'.length).replace(/\\c/g, ','));
                            // Extract sender
                            var _sn = null;
                            var _sparts = _mc.split(',');
                            if (_sparts.length >= 2) _sn = _sparts[1];
                            _d._senderSessionName = _sn;
                            handleRemoteControlRequest(_d);
                            _remoteHandled = true;
                        } else if (_rmsg.startsWith('REMOTE_APPROVED:')) {
                            var _d = JSON.parse(_rmsg.substring('REMOTE_APPROVED:'.length).replace(/\\c/g, ','));
                            handleRemoteApprovalResponse(_d);
                            _remoteHandled = true;
                        } else if (_rmsg.startsWith('REMOTE_READY:')) {
                            var _d = JSON.parse(_rmsg.substring('REMOTE_READY:'.length).replace(/\\c/g, ','));
                            handleRemoteReady(_d);
                            _remoteHandled = true;
                        } else if (_rmsg.startsWith('REMOTE_INPUT:')) {
                            var _d = JSON.parse(_rmsg.substring('REMOTE_INPUT:'.length).replace(/\\c/g, ','));
                            handleRemoteInputEvent(_d);
                            _remoteHandled = true;
                        } else if (_rmsg.startsWith('REMOTE_FRAME:')) {
                            var _d = JSON.parse(_rmsg.substring('REMOTE_FRAME:'.length).replace(/\\c/g, ','));
                            handleRemoteFrame(_d);
                            _remoteHandled = true;
                        } else if (_rmsg.startsWith('REMOTE_DISCONNECT:')) {
                            var _d = JSON.parse(_rmsg.substring('REMOTE_DISCONNECT:'.length).replace(/\\c/g, ','));
                            handleRemoteDisconnect(_d);
                            _remoteHandled = true;
                        }
                    } catch (e) {}
                }

                // Always suppress - never let REMOTE_ messages reach chat
                return;
            }

            // Parse server message envelope format: #,sender,field,timestamp,id,type,message
            var messageContent = text;
            var isEnveloped = false;

            if (text && text.startsWith && text.startsWith('#,')) {
                // Extract message content from envelope (after 6th comma)
                var parts = text.split(',');
                if (parts.length >= 7) {
                    // Join everything after the 6th comma (message content may contain commas)
                    messageContent = parts.slice(6).join(',');
                    isEnveloped = true;

                    // DEBUG: Log extracted content to see what we got
                    console.log('🔍 ENVELOPE PARSED:', {
                        sender: parts[1],
                        type: parts[5],
                        messageContent: messageContent,
                        containsREMOTE: messageContent.indexOf('REMOTE_REQUEST:') >= 0
                    });
                }
            }

            // Messages may be newline-separated within the envelope - split and check each
            if (messageContent && messageContent.indexOf && messageContent.indexOf('\n') >= 0) {
                var lines = messageContent.split('\n').filter(function(l) { return l.trim(); });
                console.log('🔍 Split into', lines.length, 'lines');

                for (var i = 0; i < lines.length; i++) {
                    var line = lines[i];

                    // Extract actual message from recipient,sender,message format
                    // Format: all,sender,MESSAGE or John_Doe,sender,MESSAGE
                    var lineParts = line.split(',');
                    var actualMessage = line; // default to full line
                    if (lineParts.length >= 3) {
                        // Join everything after 2nd comma (message may contain commas)
                        actualMessage = lineParts.slice(2).join(',');
                    }

                    console.log('🔍 Line', i, '- actualMessage:', actualMessage.substring(0, 50));

                    // Check if this line is a REMOTE message
                    if (actualMessage.startsWith('REMOTE_REQUEST:')) {
                        console.log('🟢 Found REMOTE_REQUEST in line', i);
                        try {
                            var jsonPart = actualMessage.substring('REMOTE_REQUEST:'.length).replace(/\\c/g, ',');
                            var data = JSON.parse(jsonPart);
                            handleRemoteControlRequest(data);
                        } catch (e) {
                            console.error('❌ Error parsing REMOTE_REQUEST:', e);
                        }
                        return; // Stop processing, we handled it
                    } else if (actualMessage.startsWith('REMOTE_APPROVED:')) {
                        console.log('🟢 Found REMOTE_APPROVED in line', i);
                        try {
                            var jsonPart = actualMessage.substring('REMOTE_APPROVED:'.length).replace(/\\c/g, ',');
                            var data = JSON.parse(jsonPart);
                            handleRemoteApprovalResponse(data);
                        } catch (e) {
                            console.error('❌ Error parsing REMOTE_APPROVED:', e);
                        }
                        return;
                    } else if (actualMessage.startsWith('REMOTE_FRAME:')) {
                        console.log('🟢 Found REMOTE_FRAME in line', i);
                        console.log('📥 REMOTE_FRAME message received');
                        try {
                            var data = JSON.parse(actualMessage.substring('REMOTE_FRAME:'.length).replace(/\\c/g, ','));
                            console.log('📥 REMOTE_FRAME parsed:', {
                                frameId: data.frameId,
                                chunk: data.chunk,
                                totalChunks: data.totalChunks,
                                dataLength: data.data ? data.data.length : 0
                            });
                            handleRemoteFrame(data);
                        } catch (e) {
                            console.error('❌ Failed to parse REMOTE_FRAME:', e);
                        }
                        return;
                    } else if (actualMessage.startsWith('REMOTE_READY:')) {
                        console.log('🟢 Found REMOTE_READY in line', i);
                        try {
                            var data = JSON.parse(actualMessage.substring('REMOTE_READY:'.length).replace(/\\c/g, ','));
                            handleRemoteReady(data);
                        } catch (e) {
                            console.error('❌ Error parsing REMOTE_READY:', e);
                        }
                        return;
                    } else if (actualMessage.startsWith('REMOTE_INPUT:')) {
                        try {
                            var data = JSON.parse(actualMessage.substring('REMOTE_INPUT:'.length).replace(/\\c/g, ','));
                            handleRemoteInputEvent(data);
                        } catch (e) {}
                        return;
                    } else if (actualMessage.startsWith('REMOTE_DISCONNECT:')) {
                        try {
                            var data = JSON.parse(actualMessage.substring('REMOTE_DISCONNECT:'.length).replace(/\\c/g, ','));
                            handleRemoteDisconnect(data);
                        } catch (e) {}
                        return;
                    }
                }
            }

            // Single-line check (fallback for non-newline messages)
            // Also handle recipient,sender,MESSAGE format
            var actualMessage = messageContent;
            if (messageContent && messageContent.indexOf && messageContent.indexOf(',') >= 0) {
                var parts = messageContent.split(',');
                if (parts.length >= 3) {
                    // Join everything after 2nd comma (message may contain commas)
                    actualMessage = parts.slice(2).join(',');
                    console.log('🔍 Extracted single-line message:', actualMessage.substring(0, 50));
                }
            }

            if (actualMessage && actualMessage.startsWith && actualMessage.startsWith('REMOTE_REQUEST:')) {
                console.log('🟢 Routing REMOTE_REQUEST to handleRemoteControlRequest');
                try {
                    var jsonPart = actualMessage.substring('REMOTE_REQUEST:'.length).replace(/\\c/g, ',');
                    console.log('🔍 JSON part:', jsonPart);
                    var data = JSON.parse(jsonPart);
                    console.log('🔍 Parsed data:', data);

                    // Extract sender from envelope format: recipient,sender,MESSAGE
                    var senderName = null;
                    if (messageContent && messageContent.indexOf(',') >= 0) {
                        var parts = messageContent.split(',');
                        if (parts.length >= 2) {
                            senderName = parts[1]; // Second part is sender
                            console.log('🔍 Extracted sender from envelope:', senderName);
                        }
                    }
                    data._senderSessionName = senderName; // Add sender to data

                    handleRemoteControlRequest(data);
                } catch (e) {
                    console.error('❌ Error parsing REMOTE_REQUEST:', e);
                }
                return;
            } else if (actualMessage && actualMessage.startsWith && actualMessage.startsWith('REMOTE_APPROVED:')) {
                console.log('🟢 Routing REMOTE_APPROVED to handleRemoteApprovalResponse');
                console.log('🔍 Raw REMOTE_APPROVED message:', actualMessage.substring(0, 200));
                try {
                    var jsonPart = actualMessage.substring('REMOTE_APPROVED:'.length).replace(/\\c/g, ',');
                    console.log('🔍 JSON to parse:', jsonPart);
                    var data = JSON.parse(jsonPart);
                    console.log('🔍 Parsed REMOTE_APPROVED data:', data);
                    handleRemoteApprovalResponse(data);
                } catch (e) {
                    console.error('❌ Error parsing REMOTE_APPROVED:', e);
                    console.error('❌ Failed message:', actualMessage);
                }
                return;
            } else if (actualMessage && actualMessage.startsWith && actualMessage.startsWith('REMOTE_FRAME:')) {
                console.log('📥 REMOTE_FRAME message received');
                try {
                    var data = JSON.parse(actualMessage.substring('REMOTE_FRAME:'.length).replace(/\\c/g, ','));
                    console.log('📥 REMOTE_FRAME parsed:', {
                        frameId: data.frameId,
                        chunk: data.chunk,
                        totalChunks: data.totalChunks,
                        dataLength: data.data ? data.data.length : 0
                    });
                    handleRemoteFrame(data);
                } catch (e) {
                    console.error('❌ Failed to parse REMOTE_FRAME:', e);
                }
                return;
            } else if (actualMessage && actualMessage.startsWith && actualMessage.startsWith('REMOTE_INPUT:')) {
                try {
                    var data = JSON.parse(actualMessage.substring('REMOTE_INPUT:'.length).replace(/\\c/g, ','));
                    handleRemoteInputEvent(data);
                } catch (e) {}
                return;
            } else if (actualMessage && actualMessage.startsWith && actualMessage.startsWith('REMOTE_READY:')) {
                console.log('🟢 Routing REMOTE_READY to handleRemoteReady');
                try {
                    var data = JSON.parse(actualMessage.substring('REMOTE_READY:'.length).replace(/\\c/g, ','));
                    handleRemoteReady(data);
                } catch (e) {
                    console.error('❌ Error parsing REMOTE_READY:', e);
                }
                return;
            } else if (actualMessage && actualMessage.startsWith && actualMessage.startsWith('REMOTE_DISCONNECT:')) {
                console.log('🟢 Routing REMOTE_DISCONNECT to handleRemoteDisconnect');
                try {
                    var data = JSON.parse(actualMessage.substring('REMOTE_DISCONNECT:'.length).replace(/\\c/g, ','));
                    handleRemoteDisconnect(data);
                } catch (e) {
                    console.error('❌ Error parsing REMOTE_DISCONNECT:', e);
                }
                return;
            }

            // Call original
            return originalProcess.call(this, text, isHistory);
        };

        // Mark as wrapped to prevent double-wrapping
        window.processServerResponse._remoteDesktopWrapped = true;
        window._remoteDesktopInitialized = true;
        console.log('✅ Remote Desktop message routing installed successfully');
    } else {
        console.warn('⚠️ window.processServerResponse not available yet, will retry in 1 second');
        setTimeout(initRemoteDesktopMessaging, 1000);
    }
}

function initRemoteDesktopViewer() {
    var panel = document.getElementById('remoteDesktopViewerPanel');
    if (!panel) return;

    // Minimize button
    var minBtn = panel.querySelector('.btn-minimize');
    if (minBtn) {
        minBtn.addEventListener('click', function() {
            panel.style.display = 'none';
        });
    }

    // Close button
    var closeBtn = panel.querySelector('.btn-close');
    if (closeBtn) {
        closeBtn.addEventListener('click', closeRemoteDesktopViewerPanel);
    }

    // Disconnect button
    var disconnectBtn = document.getElementById('remoteViewerDisconnect');
    if (disconnectBtn) {
        disconnectBtn.addEventListener('click', disconnectRemoteSession);
    }

    // Always populate the player list after window states are restored.
    // loadWindowStates() may run after this init (system init delay), so use a
    // generous delay. If the panel is hidden, this harmlessly populates hidden DOM.
    setTimeout(function() { refreshRemoteViewerPlayerList(); }, 2000);

    // Canvas event handling - send mouse events to remote host
    // Design: Simple clicks only send 'click' (no mousedown interference).
    // Drags send mousedown→mousemove*→mouseup. Mousedown is deferred until
    // movement exceeds threshold, so stationary clicks never trigger drag state.
    var canvas = document.getElementById('remoteViewerCanvas');
    if (canvas) {
        canvas.addEventListener('contextmenu', function(e) { e.stopPropagation(); e.preventDefault(); });

        var DRAG_THRESHOLD_PCT = 1.5; // percentage of canvas size before drag starts
        var _viewerPointerState = null; // { startX, startY, dragging }

        canvas.addEventListener('pointerdown', function(e) {
            e.stopPropagation();
            e.preventDefault();
            if (e.button !== 0 || !_remoteDesktopActive) return;
            var rect = canvas.getBoundingClientRect();
            var xPct = ((e.clientX - rect.left) / rect.width) * 100;
            var yPct = ((e.clientY - rect.top) / rect.height) * 100;
            // Don't send mousedown yet — wait for movement to confirm drag
            _viewerPointerState = { startX: xPct, startY: yPct, dragging: false };
            canvas.setPointerCapture(e.pointerId);
        });

        var _lastMoveTime = 0;
        canvas.addEventListener('pointermove', function(e) {
            if (!_viewerPointerState || !_remoteDesktopActive) return;
            var rect = canvas.getBoundingClientRect();
            var xPct = ((e.clientX - rect.left) / rect.width) * 100;
            var yPct = ((e.clientY - rect.top) / rect.height) * 100;

            if (!_viewerPointerState.dragging) {
                // Check if movement exceeds drag threshold
                var dx = Math.abs(xPct - _viewerPointerState.startX);
                var dy = Math.abs(yPct - _viewerPointerState.startY);
                if (dx < DRAG_THRESHOLD_PCT && dy < DRAG_THRESHOLD_PCT) return;
                // Threshold exceeded — enter drag mode, send deferred mousedown at start pos
                _viewerPointerState.dragging = true;
                sendRemoteInput({ type: 'mousedown', x: _viewerPointerState.startX, y: _viewerPointerState.startY, button: 0 });
            }

            // Throttle drag moves to ~30/sec
            var now = Date.now();
            if (now - _lastMoveTime < 33) return;
            _lastMoveTime = now;
            sendRemoteInput({ type: 'mousemove', x: xPct, y: yPct, button: 0 });
        });

        canvas.addEventListener('pointerup', function(e) {
            if (!_viewerPointerState || !_remoteDesktopActive) return;
            var rect = canvas.getBoundingClientRect();
            var xPct = ((e.clientX - rect.left) / rect.width) * 100;
            var yPct = ((e.clientY - rect.top) / rect.height) * 100;

            if (_viewerPointerState.dragging) {
                // Was a drag — send mouseup to end it
                sendRemoteInput({ type: 'mouseup', x: xPct, y: yPct, button: 0 });
            } else {
                // Was a simple click — send only click (no mousedown/mouseup interference)
                sendRemoteInput({ type: 'click', x: _viewerPointerState.startX, y: _viewerPointerState.startY, button: 0 });
            }
            _viewerPointerState = null;
        });

        // Suppress browser-generated click events on canvas (we handle clicks via pointerup)
        canvas.addEventListener('click', function(e) {
            e.stopPropagation();
            e.preventDefault();
        });
    }

}

initRemoteDesktopMessaging();

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() {
        setTimeout(initRemoteDesktopViewer, 350);
    });
} else {
    setTimeout(initRemoteDesktopViewer, 350);
}

// Global submenu pointerdown handler - runs in window-manager.js to ensure it works
// regardless of app.js state. Uses capture phase on document for earliest interception.
document.addEventListener('pointerdown', function(e) {
    if (e.button !== 0) return;
    var hasSubmenu = e.target.closest('.menu-submenu-item > .has-submenu');
    if (!hasSubmenu) return;
    e.stopPropagation();
    e.preventDefault();
    var submenuItem = hasSubmenu.parentElement;
    _rdToggleSubmenu(submenuItem);
}, true);

window.VellumLazyFeatures.register('remote', {
    toggleRemoteDesktopViewerPanel: toggleRemoteDesktopViewerPanel,
    openRemoteDesktopViewerPanel: openRemoteDesktopViewerPanel,
    toggleRemoteDesktopSettingsPanel: toggleRemoteDesktopSettingsPanel,
    openRemoteDesktopSettingsPanel: openRemoteDesktopSettingsPanel,
    disconnectRemoteFromPlayer: disconnectRemoteFromPlayer,
    handleRemoteDesktopRelay: handleRemoteDesktopRelay
});
