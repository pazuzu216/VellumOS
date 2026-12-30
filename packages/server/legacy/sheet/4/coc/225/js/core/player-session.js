// player-session.js — Centralized Player Session facade
// Aggregates identity from userManager, loginManager, and dice-roller
// Provides a single API for any app window to access player identity,
// dice rolls, character backup, and sheet sync.

(function () {
    'use strict';

    var _ready = false;
    var _eventHandlers = {};

    // ========== Identity Getters ==========

    /**
     * Get the user's alias (OS-level display name).
     * Used in non-RPG contexts: start menu, settings, file manager, etc.
     */
    function getAlias() {
        if (window.userManager && typeof window.userManager.getAlias === 'function') {
            return window.userManager.getAlias();
        }
        if (!window.userManager) return '';
        var username = window.userManager.getCurrentUser();
        if (!username) return '';
        var user = window.userManager.getUser(username);
        return (user && user.displayName) || username;
    }

    /**
     * Set the user's alias (OS-level display name).
     * Saves to the OS user profile and dispatches playerAliasChanged event.
     * @returns {boolean} true if successful
     */
    function setAlias(name) {
        if (!window.userManager) return false;
        var username = window.userManager.getCurrentUser();
        if (!username || !name || !name.trim()) return false;
        var trimmed = name.trim();

        if (typeof window.userManager.setAlias === 'function') {
            window.userManager.setAlias(trimmed);
        } else {
            window.userManager.modifyUser(username, { displayName: trimmed });
        }

        window.dispatchEvent(new CustomEvent('playerAliasChanged', {
            detail: { alias: trimmed, username: username }
        }));
        _dispatch('aliasChanged', { alias: trimmed, username: username });
        return true;
    }

    /**
     * Get the name that goes to the dice server as `navn`.
     * - Keeper port (xxx82): 'SL'
     * - GM on player port: loginManager.getUsername()
     * - Regular player: getPlayerName() (character sheet name)
     */
    function getServerIdentity() {
        var onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';
        if (onKeeperPort) return 'SL';

        if (window.loginManager && typeof window.loginManager.isGM === 'function' && window.loginManager.isGM()) {
            var loginUsername = window.loginManager.getUsername ? window.loginManager.getUsername() : null;
            if (loginUsername) return loginUsername;
        }

        if (typeof window.getPlayerName === 'function') {
            return window.getPlayerName() || '';
        }
        return '';
    }

    /**
     * Get the character name from the sheet (raw, for display).
     */
    function getCharacterName() {
        if (typeof window.getCharacterName === 'function') {
            return window.getCharacterName();
        }
        var nameField = document.getElementById('name');
        return (nameField && nameField.value && nameField.value.trim()) || 'Investigator';
    }

    function getEffectiveIdentity() {
        if (window.userManager && typeof window.userManager.getEffectiveIdentity === 'function') {
            return window.userManager.getEffectiveIdentity();
        }
        return {
            localUsername: window.userManager && typeof window.userManager.getCurrentUser === 'function'
                ? (window.userManager.getCurrentUser() || '')
                : '',
            localDisplayName: getAlias(),
            localGroups: [],
            serverSession: window.loginManager && typeof window.loginManager.getSessionState === 'function'
                ? window.loginManager.getSessionState()
                : null,
            linkState: 'unlinked',
            isLocalAdmin: false,
            isServerAdmin: false,
            isEffectiveAdmin: false,
            effectiveRoles: []
        };
    }

    function getLoginSessionState() {
        try {
            if (window.loginManager && typeof window.loginManager.getSessionState === 'function') {
                return window.loginManager.getSessionState() || null;
            }
        } catch (e) { /* ignore */ }
        return null;
    }

    function getEntryOrigin() {
        try {
            if (window.__vellumTsimExit && typeof window.__vellumTsimExit.getEntryOrigin === 'function') {
                return window.__vellumTsimExit.getEntryOrigin() || '';
            }
        } catch (e) { /* ignore */ }
        try {
            var params = new URLSearchParams(window.location.search || '');
            var entry = String(params.get('tsim_entry') || params.get('tsimEntry') || '').trim().toLowerCase();
            if (entry === 'lobby' || entry === 'vtt') return 'lobby';
            if (entry === 'login' || entry === 'tsim-login' || entry === 'direct') return 'login';
        } catch (e2) { /* ignore */ }
        return 'standalone';
    }

    function getRoomIdentity() {
        var room = null;
        var roomId = '';
        try {
            if (window.rooms && typeof window.rooms.getActiveRoom === 'function') {
                room = window.rooms.getActiveRoom() || null;
            }
        } catch (e) { room = null; }
        try {
            if (window.rooms && typeof window.rooms.getActiveRoomId === 'function') {
                roomId = String(window.rooms.getActiveRoomId() || '').trim();
            }
        } catch (e2) { roomId = ''; }
        if (!roomId && room && room.id) roomId = String(room.id || '').trim();
        return {
            id: roomId,
            name: room ? String(room.name || room.id || '').trim() : '',
            room: room || null
        };
    }

    function getIdentityContext() {
        var effective = getEffectiveIdentity() || {};
        var serverSession = effective.serverSession || getLoginSessionState() || null;
        var localUsername = String(effective.localUsername || '').trim().toLowerCase();
        var localDisplayName = String(effective.localDisplayName || getAlias() || localUsername || '').trim();
        var serverLoggedIn = !!(serverSession && serverSession.loggedIn && !serverSession.offline);
        var serverOffline = !!(serverSession && serverSession.offline);
        var tsimUsername = serverLoggedIn ? String(serverSession.loginUsername || serverSession.username || '').trim().toLowerCase() : '';
        var tsimDisplayName = serverLoggedIn ? String(serverSession.displayName || serverSession.username || serverSession.loginUsername || '').trim() : '';
        var mode = serverLoggedIn ? 'tsim' : (serverOffline ? 'offline' : (localUsername ? 'local' : 'offline'));
        var entryOrigin = getEntryOrigin();
        if (!serverLoggedIn && entryOrigin !== 'lobby' && entryOrigin !== 'login') {
            entryOrigin = 'standalone';
        }
        var room = getRoomIdentity();
        var localName = localDisplayName || localUsername || 'Local';
        var shortStatus = mode === 'tsim'
            ? ('TSim: ' + (tsimUsername || tsimDisplayName || 'connected'))
            : (mode === 'offline' ? ('Offline: ' + localName) : ('Local: ' + localName));
        return {
            mode: mode,
            shortStatus: shortStatus,
            entryOrigin: entryOrigin,
            storageOwner: mode === 'tsim' ? (tsimUsername || 'local') : (localUsername || 'local'),
            tsim: {
                username: tsimUsername,
                displayName: tsimDisplayName,
                role: serverLoggedIn ? String(serverSession.role || '').trim().toUpperCase() : '',
                accountGM: serverLoggedIn ? String(serverSession.accountGM || '').trim() : '',
                isGM: !!(serverLoggedIn && serverSession.isGM),
                isGameGM: !!(serverLoggedIn && serverSession.isGameGM)
            },
            local: {
                username: localUsername,
                displayName: localDisplayName,
                alias: localDisplayName
            },
            room: room,
            effectiveIdentity: effective
        };
    }

    function dispatchIdentityContext(reason) {
        var detail = getIdentityContext();
        detail.reason = String(reason || '').trim();
        window.dispatchEvent(new CustomEvent('playerIdentityContextChanged', { detail: detail }));
        _dispatch('identityContextChanged', detail);
    }

    // ========== Convenience Delegates ==========

    /**
     * Roll dice on the server.
     * @param {string} expression - Dice expression (e.g., '3D6', '"STR"15-1D20')
     * @param {Object} [options] - Roll options passed to rollDiceOnServer
     * @returns {Promise} Result of the roll
     */
    function rollDice(expression, options) {
        if (typeof window.rollDiceOnServer === 'function') {
            return window.rollDiceOnServer(expression, true, options || {});
        }
        return Promise.resolve({ success: false, error: 'Dice roller not loaded' });
    }

    /**
     * Backup character sheet to a local JSON file.
     * @returns {boolean} true if backup function was available
     */
    function backupCharacter() {
        if (typeof window.saveToFile === 'function') {
            window.saveToFile();
            return true;
        }
        return false;
    }

    /**
     * Send current character sheet to the GM/keeper.
     * @returns {boolean} true if sync function was available
     */
    function sendSheetToGM() {
        if (typeof window.manualSendSheetToKeeper === 'function') {
            window.manualSendSheetToKeeper();
            return true;
        }
        return false;
    }

    // ========== State Queries ==========

    /**
     * Check if connected to the dice server.
     */
    function isConnected() {
        if (window.networkManager && typeof window.networkManager.isServerConnected === 'function') {
            return window.networkManager.isServerConnected();
        }
        if (window.loginManager && typeof window.loginManager.isLoggedIn === 'function') {
            return window.loginManager.isLoggedIn();
        }
        return false;
    }

    /**
     * Check if the current user has GM privileges.
     */
    function isGM() {
        return !!(window.loginManager && typeof window.loginManager.isGM === 'function' && window.loginManager.isGM());
    }

    /**
     * Check if running on the keeper port (xxx82).
     */
    function isKeeper() {
        return !!(window.loginManager && typeof window.loginManager.isKeeper === 'function' && window.loginManager.isKeeper());
    }

    // ========== Alias Change Dialog ==========

    /**
     * Show a dialog to change the user's alias.
     * Uses the existing showCustomPrompt from custom-dialogs.js.
     * @returns {Promise<string|null>} The new alias, or null if cancelled
     */
    function showAliasDialog() {
        var currentAlias = getAlias();

        if (typeof window.showCustomPrompt === 'function') {
            return window.showCustomPrompt('Alias is only your VellumOS display name. It does not change TSim login, dice/game routing, or character name.\n\nEnter alias:', {
                title: 'Change Alias',
                type: 'info',
                icon: '\uD83D\uDC64',
                defaultValue: currentAlias,
                placeholder: 'Your alias',
                confirmText: 'Save',
                cancelText: 'Cancel'
            }).then(function (result) {
                if (result !== null && result.trim()) {
                    setAlias(result);
                    return result.trim();
                }
                return null;
            });
        }

        // Fallback to browser prompt
        var result = prompt('Enter your alias:', currentAlias);
        if (result !== null && result.trim()) {
            setAlias(result);
            return Promise.resolve(result.trim());
        }
        return Promise.resolve(null);
    }

    // ========== Simple Event System ==========

    function on(event, handler) {
        if (!_eventHandlers[event]) _eventHandlers[event] = [];
        _eventHandlers[event].push(handler);
    }

    function off(event, handler) {
        if (!_eventHandlers[event]) return;
        var idx = _eventHandlers[event].indexOf(handler);
        if (idx !== -1) _eventHandlers[event].splice(idx, 1);
    }

    function _dispatch(event, detail) {
        var handlers = _eventHandlers[event];
        if (!handlers) return;
        for (var i = 0; i < handlers.length; i++) {
            try { handlers[i](detail); } catch (e) { /* ignore */ }
        }
    }

    // ========== Initialization ==========

    function _init() {
        if (_ready) return;
        _ready = true;

        // Forward login state changes
        window.addEventListener('loginStateChanged', function (e) {
            _dispatch('connectionChanged', e.detail);
            dispatchIdentityContext('login-state');
        });

        // Forward OS user login
        window.addEventListener('localUserLogin', function (e) {
            _dispatch('aliasChanged', { alias: getAlias(), username: e.detail && e.detail.username });
            dispatchIdentityContext('local-user-login');
        });

        window.addEventListener('localUserLogout', function () {
            dispatchIdentityContext('local-user-logout');
        });

        window.addEventListener('roomApplied', function () {
            dispatchIdentityContext('room-applied');
        });

        window.addEventListener('identityContextChanged', function () {
            dispatchIdentityContext('effective-identity');
        });

        window.dispatchEvent(new CustomEvent('playerSessionReady'));
        dispatchIdentityContext('ready');
    }

    // ========== Public API ==========

    window.playerSession = {
        // Identity
        getAlias: getAlias,
        setAlias: setAlias,
        getEffectiveIdentity: getEffectiveIdentity,
        getIdentityContext: getIdentityContext,
        getServerIdentity: getServerIdentity,
        getCharacterName: getCharacterName,

        // Convenience delegates
        rollDice: rollDice,
        backupCharacter: backupCharacter,
        sendSheetToGM: sendSheetToGM,

        // State
        isConnected: isConnected,
        isGM: isGM,
        isKeeper: isKeeper,

        // Alias dialog
        showAliasDialog: showAliasDialog,

        // Events
        on: on,
        off: off
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
            setTimeout(_init, 0);
        });
    } else {
        setTimeout(_init, 0);
    }
})();
