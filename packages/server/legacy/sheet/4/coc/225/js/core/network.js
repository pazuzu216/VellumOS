
// Network and Synchronization Module
// Handles server communication, polling, and data sync

if (typeof window.isTsimGmPort !== 'function') {
    window.isTsimGmPort = function (port) {
        const target = String(port == null || port === '' ? window.location.port : port);
        return target === '8082' || target === '18082';
    };
}

class NetworkManager {
    constructor() {
        this.isPolling = false;
        this.connectionFailures = 0;
        this.isOfflineMode = false;
        this.currentPollingPlayerName = null;

        // Server protocol detection - null means not yet detected
        // The server may only support HTTP or only support HTTPS
        this.detectedProtocol = null;       // Will be 'http:' or 'https:' once detected
        this.protocolDetectionInProgress = false;
        this.protocolDetectionPromise = null;

        // Active request tracking - prevents duplicate kom=T requests
        this.currentPollController = null;  // AbortController for current request
        this.isPollRequestActive = false;   // Flag to track if fetch is in flight

        // Adaptive delay for fast-returning requests (server rejection detection)
        this.fastResponseCount = 0;         // Count of consecutive fast (<50ms) responses
        this.adaptiveDelay = 500;           // Current delay between polls (starts at 500ms)
        this.baseDelay = 500;               // Minimum delay
        this.maxAdaptiveDelay = 10000;      // Maximum delay (10 seconds)

        // Connection status tracking
        this.isConnected = false;
        this.connectionLostTime = null;
        this.reconnectAttempts = 0;
        this.reconnectTimer = null;
        this.lastSuccessfulPoll = null;
        this.lastPollAttempt = null;

        // Watchdog tracking - robust connection monitoring
        this.lastPollResponseTime = null;     // When we last got ANY response from kom=T
        this.lastPollStartTime = null;        // When we last started a kom=T request
        this.wantPolling = false;             // Do we WANT to be polling? (separate from isPolling flag)
        this.isPaused = false;                // Is polling deliberately paused? (tab hidden)
        this.nameWaitTimer = null;
        this.nameWaitAttempts = 0;

        // Connection state: 'disconnected', 'connecting', 'connected', 'reconnecting'
        this.connectionState = 'disconnected';

        // Robustness settings
        this.maxConsecutiveFailures = 3;
        this.pollTimeout = 60000; // 60 second timeout for long-polls (server may hold connection)
        this.reconnectTimeout = 10000; // 10 second timeout for reconnect attempts

        // Progressive retry schedule (in milliseconds)
        // Phase 1: Every 10 seconds, 6 times (1 minute)
        // Phase 2: Every 30 seconds for 10 minutes (20 attempts)
        // Phase 3: Every 1 minute for 1 hour (60 attempts)
        // Phase 4: Every 1 hour thereafter
        this.retrySchedule = {
            phase1: { interval: 10000, maxAttempts: 6 },      // 10 sec, 6 times
            phase2: { interval: 30000, maxAttempts: 20 },     // 30 sec, 20 times
            phase3: { interval: 60000, maxAttempts: 60 },     // 1 min, 60 times
            phase4: { interval: 3600000, maxAttempts: Infinity } // 1 hour, forever
        };

        // Callbacks
        this.callbacks = {
            getPlayerName: () => 'Investigator',
            getCommittedPlayerName: () => '',
            getDiceSystem: () => 'general',
            getBrowserTag: () => 'unknown',
            onMessage: () => { },
            onOfflineMode: () => { },
            onConnectionStatusChange: () => { }
        };

        // Globally expose for backward compatibility
        window.isKeeperMode = this.isKeeperMode.bind(this);
        window.getDiceServerURL = this.getDiceServerURL.bind(this);
        window.getServerBaseURL = this.getServerBaseURL.bind(this);
        window.getServerProtocol = this.getServerProtocol.bind(this);
        window.detectServerProtocol = this.detectServerProtocol.bind(this);
        window.isServerConnected = this.isServerConnected.bind(this);
        window.tryReconnect = this.tryReconnect.bind(this);

        // Setup page visibility handler
        this._setupVisibilityHandler();

        // Register WebSocket connection callbacks so networkManager knows when WS is up/down
        const self = this;
        window.onRemoteWebSocketConnected = function() {
            // WS connected — update connection state to 'connected'
            if (self.connectionState !== 'connected') {
                self._setConnected();
            }
        };
        window.onRemoteWebSocketDisconnected = function() {
            // WS disconnected — only mark disconnected if HTTP polling isn't also connected
            if (!self.isConnected || self.isOfflineMode) {
                self._setDisconnected();
            }
        };
    }

    /**
     * Setup page visibility change handler
     * Pauses polling when tab is hidden, resumes when visible
     * @private
     */
    _setupVisibilityHandler() {
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                // Tab is hidden - stop polling to save resources
                this._pausePolling();
            } else {
                // Tab is visible again - resume if we were connected
                this._resumePolling();
            }
        });

        // Also handle online/offline browser events
        window.addEventListener('online', () => {
            if (this.connectionState === 'disconnected') {
                this.tryReconnect();
            }
        });

        window.addEventListener('offline', () => {
            this._setDisconnected();
        });
    }

    /**
     * Pause polling (when tab hidden)
     * Does NOT abort current request - just prevents new ones from starting
     * Watchdog will respect isPaused flag and not try to restart
     * @private
     */
    _pausePolling() {
        if (this.isPolling || this.wantPolling) {
            this._wasPollingSuspended = true;
            this.isPaused = true;  // Mark as deliberately paused - watchdog will respect this
            this.isPolling = false;  // Stop new polls from starting
            // Keep wantPolling true - we DO want polling when resumed
            // Do NOT abort current request - let it complete naturally
        }
    }

    /**
     * Resume polling (when tab visible)
     * @private
     */
    _resumePolling() {
        if (this._wasPollingSuspended || this.isPaused) {
            this._wasPollingSuspended = false;
            this.isPaused = false;  // No longer paused

            // Check if still connected or needs reconnect
            if (this.isConnected && !this.isOfflineMode) {
                // If not currently polling but we want to, restart
                if (!this.isPolling && this.wantPolling) {
                    this.startPolling();
                }
            } else if (this.connectionState === 'disconnected') {
                // Try to reconnect
                this.tryReconnect();
            }
        }
    }

    /**
     * Initialize the network manager with callbacks
     * @param {Object} config - Configuration object with callbacks
     */
    init(config) {
        if (config) {
            this.callbacks = { ...this.callbacks, ...config };
        }

        // Show connecting state initially
        this._setConnectionState('connecting');
    }

    /**
     * Raw Command Mode on player port can force player-mode semantics even for GM logins.
     * This keeps navn/session identity on the player side instead of collapsing to SL.
     * @returns {boolean}
     */
    hasRawPlayerModeOverride() {
        try {
            if (this.isOnKeeperPort()) return false;
            const params = new URLSearchParams(window.location.search || '');
            const raw = String(params.get('rawplayer') || '').toLowerCase();
            return raw === '1' || raw === 'true' || raw === 'yes';
        } catch (e) {
            return false;
        }
    }

    /**
     * Check if running in keeper mode
     * Returns true if:
     * - Running on the server-declared keeper port, OR
     * - User is logged in as GM (allows keeper mode on player port)
     * @returns {boolean}
     */
    isKeeperMode() {
        // Check the server-declared port role first.
        if (this.isOnKeeperPort()) {
            return true;
        }
        // Raw Command Mode on the player port can explicitly force player semantics.
        if (this.hasRawPlayerModeOverride()) {
            return false;
        }
        // Check if user is logged in as GM (keeper mode on player port)
        if (typeof window.loginManager !== 'undefined' &&
            typeof window.loginManager.isGM === 'function' &&
            window.loginManager.isGM()) {
            return true;
        }
        return false;
    }

    /**
     * Check if running on keeper port (port check only, ignores login status)
     * Use this when you need to check the actual port, not the effective mode
     * @returns {boolean}
     */
    isOnKeeperPort() {
        return window.isTsimGmPort(window.location.port);
    }

    /**
     * Get the keeper port from the current port
     * Converts player port (ending in 81) to keeper port (ending in 82)
     * @returns {string|null} The keeper port, or null if already on keeper port or no port
     */
    getKeeperPort() {
        const port = window.location.port;
        if (!port) return null;

        const runtimeConfig = window.TSIM_RUNTIME_CONFIG || {};
        const configuredKeeperPort = String(runtimeConfig.gmPort || '');
        if (this.isOnKeeperPort()) return null;
        if (configuredKeeperPort && configuredKeeperPort !== '0') return configuredKeeperPort;

        if (port.endsWith('81')) {
            return port.slice(0, -2) + '82';
        } else if (window.isTsimGmPort(port)) {
            // Already on keeper port
            return null;
        } else {
            // Unknown port pattern
            return null;
        }
    }

    /**
     * Check if we should use the keeper port for API calls
     * Returns true when user is logged in as GM but page is on player port
     * @returns {boolean}
     */
    shouldUseKeeperPort() {
        // If already on keeper port, no need to switch
        if (this.isOnKeeperPort()) return false;
        if (this.hasRawPlayerModeOverride()) return false;

        // Check if user is logged in as GM
        if (typeof window.loginManager !== 'undefined' &&
            typeof window.loginManager.isGM === 'function' &&
            window.loginManager.isGM()) {
            return true;
        }

        return false;
    }

    /**
     * Get the server protocol (http: or https:)
     * Uses detected protocol if available, otherwise matches page protocol
     * @returns {string}
     */
    getServerProtocol() {
        // If we've already detected which protocol works, use that
        if (this.detectedProtocol) {
            return this.detectedProtocol;
        }
        // Default to page protocol until detection completes
        return window.location.protocol;
    }

    /**
     * Detect which protocol the dice server supports
     * Tests the page's protocol first, then falls back to the other
     * @returns {Promise<string>} The working protocol ('http:' or 'https:')
     */
    async detectServerProtocol() {
        // If already detected, return immediately
        if (this.detectedProtocol) {
            return this.detectedProtocol;
        }

        // If detection is already in progress, wait for it
        if (this.protocolDetectionInProgress && this.protocolDetectionPromise) {
            return this.protocolDetectionPromise;
        }

        this.protocolDetectionInProgress = true;
        this.protocolDetectionPromise = this._doProtocolDetection();

        try {
            const result = await this.protocolDetectionPromise;
            return result;
        } finally {
            this.protocolDetectionInProgress = false;
        }
    }

    /**
     * Internal method to perform protocol detection
     * Uses current page host - works in development and production
     * @private
     */
    async _doProtocolDetection() {
        const host = window.location.hostname;
        const port = window.location.port;
        const pageProtocol = window.location.protocol;
        const otherProtocol = pageProtocol === 'https:' ? 'http:' : 'https:';

        // Build URL using current host
        const hostPort = port ? `${host}:${port}` : host;

        // Try page protocol first.
        // Use kom=V instead of kom=P because some servers return 501 for kom=P.
        const testUrl1 = `${pageProtocol}//${hostPort}/terning.html?kom=V&navn=protocol_probe&tid=${Date.now()}`;

        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);

            const response = await fetch(testUrl1, {
                method: 'GET',
                mode: 'cors',
                credentials: 'include',
                signal: controller.signal
            });

            clearTimeout(timeoutId);

            // Any HTTP response means this protocol is reachable.
            if (response && response.status > 0) {
                this.detectedProtocol = pageProtocol;
                return pageProtocol;
            }
        } catch (e) {
            // Page protocol failed, try the other one
        }

        // On loopback/dev hosts, avoid probing the opposite protocol to prevent
        // noisy SSL errors in console when HTTPS isn't configured.
        if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
            this.detectedProtocol = pageProtocol;
            return pageProtocol;
        }

        // Try the other protocol
        const testUrl2 = `${otherProtocol}//${hostPort}/terning.html?kom=V&navn=protocol_probe&tid=${Date.now()}`;

        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 5000);

            const response = await fetch(testUrl2, {
                method: 'GET',
                mode: 'cors',
                credentials: 'include',
                signal: controller.signal
            });

            clearTimeout(timeoutId);

            if (response && response.status > 0) {
                this.detectedProtocol = otherProtocol;
                return otherProtocol;
            }
        } catch (e) {
            // Other protocol also failed
        }

        // Both failed - default to page protocol and let normal error handling deal with it
        this.detectedProtocol = pageProtocol;
        return pageProtocol;
    }

    /**
     * Get the base URL for the server
     * Uses current page host - works in development and production
     * When logged in as GM on player port, uses keeper port for API calls
     * @returns {string}
     */
    getServerBaseURL() {
        const protocol = window.location.protocol;
        const host = window.location.hostname;
        let port = window.location.port;

        // If logged in as GM on player port, use keeper port for API calls
        if (this.shouldUseKeeperPort()) {
            const keeperPort = this.getKeeperPort();
            if (keeperPort) {
                port = keeperPort;
            }
        }

        if (port) {
            // Use keeper mode check based on the actual port we're using
            const usingKeeperPort = window.isTsimGmPort(port);
            if (usingKeeperPort) {
                return `${protocol}//${host}:${port}/?kom=SL`;
            } else {
                return `${protocol}//${host}:${port}/`;
            }
        }
        return `${protocol}//${host}/`;
    }

    /**
     * Get the dice server URL (handles relative/absolute paths)
     * Uses current page host - works in development and production
     * When logged in as GM on player port, uses keeper port for API calls
     * @returns {string}
     */
    getDiceServerURL() {
        const protocol = window.location.protocol;
        const host = window.location.hostname;
        let port = window.location.port;

        // If logged in as GM on player port, use keeper port for API calls
        if (this.shouldUseKeeperPort()) {
            const keeperPort = this.getKeeperPort();
            if (keeperPort) {
                port = keeperPort;
            }
        }

        if (port) {
            return `${protocol}//${host}:${port}/terning.html`;
        }
        return `${protocol}//${host}/terning.html`;
    }

    /**
     * Check if player has a real character name (not empty)
     * @returns {boolean}
     */
    hasValidPlayerName() {
        // Prefer committed session name if provided by dice-roller.js
        if (typeof this.callbacks.getCommittedPlayerName === 'function') {
            const committed = this.callbacks.getCommittedPlayerName();
            if (committed && committed.length > 0 && committed !== 'Investigator' && committed !== 'Player') {
                return true;
            }
        }

        const nameField = document.getElementById('name');

        // While the user is typing in the name field, don't treat it as committed yet.
        if (nameField && document.activeElement === nameField) {
            return false;
        }

        const realName = nameField && nameField.value && nameField.value.trim();
        return realName && realName.length > 0;
    }

    _clearNameWait() {
        if (this.nameWaitTimer) {
            clearTimeout(this.nameWaitTimer);
            this.nameWaitTimer = null;
        }
        this.nameWaitAttempts = 0;
    }

    _scheduleStartWhenNameReady() {
        if (this.nameWaitTimer || this.isKeeperMode() || this.isOfflineMode) return;

        this._setConnectionState('connecting');

        const retry = () => {
            if (this.hasValidPlayerName()) {
                this._clearNameWait();
                if (window.isHistoryLoading === true && typeof window.loadRollHistory === 'function') {
                    window.loadRollHistory();
                    return;
                }
                this.startPolling();
                return;
            }

            this.nameWaitAttempts++;
            this.nameWaitTimer = setTimeout(retry, 500);
        };

        this.nameWaitTimer = setTimeout(retry, 500);
    }

    /**
     * Start polling for messages (if not already polling)
     */
    async startPolling() {
        if (this.isKeeperMode() || this.isOfflineMode) return;

        // Block polling if player has no character name
        if (!this.hasValidPlayerName()) {
            this._scheduleStartWhenNameReady();
            return;
        }

        this._clearNameWait();

        if (window.isHistoryLoading === true && typeof window.loadRollHistory === 'function') {
            window.loadRollHistory();
            return;
        }

        const committedName = (typeof this.callbacks.getCommittedPlayerName === 'function')
            ? this.callbacks.getCommittedPlayerName()
            : '';
        const playerName = committedName || this.callbacks.getPlayerName();

        // If already polling for this player, do nothing
        if (this.isPolling && this.currentPollingPlayerName === playerName) {
            return;
        }

        this.currentPollingPlayerName = playerName;
        this.isPolling = true;
        this.wantPolling = true;  // We WANT to be polling
        this.isPaused = false;    // Clear any paused state

        // Reset adaptive delay on fresh start
        this.adaptiveDelay = this.baseDelay;
        this.fastResponseCount = 0;

        // Initialize timestamps for watchdog (so it doesn't think we're stuck on first start)
        const now = Date.now();
        this.lastPollResponseTime = now;
        this.lastPollStartTime = now;
        this.lastPollAttempt = now;
        this.watchdogCount = 0;

        this.startWatchdog();
        this._pollLoop();
    }

    /**
     * Stop polling
     * @param {boolean} intentional - If true, we intentionally don't want polling (e.g., offline mode)
     */
    stopPolling(intentional = false) {
        // Log for debugging abort issues
        if (this.isPollRequestActive) {
            // Aborting active request
        }

        this.isPolling = false;
        this.currentPollingPlayerName = null;

        // Only clear wantPolling if this is an intentional stop (not a watchdog reset)
        if (intentional) {
            this.wantPolling = false;
        }

        // Abort any active request
        if (this.currentPollController) {
            try {
                this.currentPollController.abort();
            } catch (e) { /* ignore */ }
            this.currentPollController = null;
        }
        this.isPollRequestActive = false;
    }

    /**
     * Stop the watchdog system
     * Cleans up all watchdog timers
     */
    stopWatchdog() {
        this.isWatchdogRunning = false;

        if (this.watchdogTimer) {
            clearTimeout(this.watchdogTimer);
            this.watchdogTimer = null;
        }

        if (this.superWatchdogTimer) {
            clearTimeout(this.superWatchdogTimer);
            this.superWatchdogTimer = null;
        }

        if (this.checkAjaxTimer) {
            clearTimeout(this.checkAjaxTimer);
            this.checkAjaxTimer = null;
        }
    }

    /**
     * Restart polling with new player name
     * Call this when the character name changes (e.g., in wizard step 1)
     */
    restartPolling() {
        const committedName = (typeof this.callbacks.getCommittedPlayerName === 'function')
            ? this.callbacks.getCommittedPlayerName()
            : '';
        const newPlayerName = committedName || this.callbacks.getPlayerName();

        // If the name hasn't changed, don't restart
        if (this.currentPollingPlayerName === newPlayerName) {
            return;
        }

        // Stop current polling but keep wantPolling (not intentional stop)
        this.stopPolling(false);

        // Small delay to ensure clean restart
        setTimeout(() => {
            this.startPolling();
        }, 100);
    }

    /**
     * Internal polling loop with timeout protection
     * @private
     */
    async _pollLoop() {
        // WebSocket handles all message delivery — no HTTP polling needed
        if (window.TSimWebSocket && window.TSimWebSocket.isConnected()) {
            this.isPollRequestActive = false;
            // Mark as connected since WS is up
            if (!this.isConnected || this.connectionState !== 'connected') {
                this._setConnected();
            }
            return;
        }

        // Block polling while history loading (R -> T) is in progress
        if (window.isHistoryLoading === true) {
            // Check again in 500ms
            setTimeout(() => this._pollLoop(), 500);
            return;
        }

        // Ensure watchdog timers are alive while polling is active
        if (this.wantPolling && !this.isOfflineMode) {
            this.startWatchdog();
        }

        if (!this.isPolling || this.isOfflineMode) return;

        // Stop polling if player has no valid character name
        if (!this.hasValidPlayerName()) {
            this.stopPolling(true);  // Intentional - no point polling without a name
            return;
        }

        // CRITICAL: Check if a request is already active
        // If so, don't start another one - just wait for the existing one
        // NOTE: Don't reset watchdog here - let it accumulate so it can detect stuck requests
        if (this.isPollRequestActive) {
            // Already have an active request, skip this call
            return;
        }

        // Reset watchdog counter - we're about to start a real request
        if (this.watchdogCount > 0) this.watchdogCount = 0;

        // Enforce minimum delay between requests to prevent flooding
        // Use a low minimum (100ms) for normal operation, adaptive delay only kicks in for fast responses
        const now = Date.now();
        const timeSinceLastPoll = now - (this.lastPollAttempt || 0);
        const minDelay = Math.min(100, this.adaptiveDelay);
        if (timeSinceLastPoll < minDelay) {
            const waitTime = minDelay - timeSinceLastPoll;
            setTimeout(() => this._pollLoop(), waitTime);
            return;
        }

        const playerName = this.currentPollingPlayerName || this.callbacks.getPlayerName();
        this.lastPollAttempt = now;

        // Create new AbortController for this request (only used for stopPolling cleanup)
        this.currentPollController = new AbortController();
        this.isPollRequestActive = true;

        // Track request start time for adaptive delay and watchdog
        const requestStartTime = Date.now();
        this.lastPollStartTime = requestStartTime;

        try {
            const serverURL = this.getDiceServerURL();
            const diceSystem = this.callbacks.getDiceSystem();
            const browserTag = this.callbacks.getBrowserTag();

            const url = `${serverURL}?kom=T&system=${diceSystem}&navn=${encodeURIComponent(playerName)}&targetdefault=6&tid=${Date.now()}&browsertag=${browserTag}`;

            // NO timeout - server will hold connection until data is available (like keeper)
            const response = await fetch(url, {
                method: 'GET',
                mode: 'cors',
                credentials: 'include',
                signal: this.currentPollController.signal
            });

            // Request completed - clear active flag and track response time
            this.isPollRequestActive = false;
            this.lastPollResponseTime = Date.now();

            // Check how quickly the request returned
            const requestDuration = Date.now() - requestStartTime;

            if (response.ok) {
                const text = await response.text();
                this._handleSuccess();

                // Determine reconnect delay based on response timing
                let reconnectDelay;

                // Adaptive delay logic: if request returned too fast (<50ms), server may be rejecting
                if (requestDuration < 50) {
                    this.fastResponseCount++;
                    // Increase delay progressively: 500 -> 1000 -> 2000 -> 4000 -> 8000 -> 10000 (max)
                    this.adaptiveDelay = Math.min(this.adaptiveDelay * 2, this.maxAdaptiveDelay);
                    reconnectDelay = this.adaptiveDelay;
                } else {
                    // Normal response (server held connection properly) - use minimal delay
                    // Reset adaptive delay and fast response count
                    this.fastResponseCount = 0;
                    this.adaptiveDelay = this.baseDelay;
                    // Use very short delay for successful long-poll responses (kom=T)
                    reconnectDelay = 100;
                }

                // Schedule reconnect FIRST (before message processing)
                // This ensures kom=T reconnects immediately even if onMessage is slow
                if (this.isPolling && !this.isOfflineMode) {
                    setTimeout(() => this._pollLoop(), reconnectDelay);
                }

                // Then process message (can take time without delaying reconnect)
                if (text && text !== 'OK') {
                    this.callbacks.onMessage(text);
                }
            } else {
                // Check for session invalidation (401/403 = logged out by another session)
                if (response.status === 401 || response.status === 403) {
                    // Session invalidated - user was logged out (possibly by another app/session)
                    if (typeof window.loginManager !== 'undefined' && window.loginManager.isLoggedIn && window.loginManager.isLoggedIn()) {
                        // We thought we were logged in but server says no
                        // Silently update state - don't show intrusive popups
                        if (typeof window.loginManager.logout === 'function') {
                            window.loginManager.logout();
                        }
                        // Show a subtle notification
                        if (typeof window.showCustomAlert === 'function') {
                            window.showCustomAlert('Your session has expired or was ended by another login.', {
                                title: 'Session Ended',
                                type: 'warning',
                                icon: '🔒'
                            });
                        }
                    }
                }

                this._handleFailure('HTTP error: ' + response.status);
                // Error - wait before retry
                if (this.isPolling && !this.isOfflineMode) {
                    setTimeout(() => this._pollLoop(), 10000);
                }
            }
        } catch (error) {
            // Request completed (with error) - clear active flag and track response time
            this.isPollRequestActive = false;
            this.lastPollResponseTime = Date.now();

            // Ignore abort errors (we triggered them intentionally)
            if (error.name === 'AbortError') {
                // Request was aborted - don't schedule retry, caller will handle it
                return;
            }

            // Check how quickly the error occurred
            const requestDuration = Date.now() - requestStartTime;

            // NetworkError is common when server closes connection - immediate reconnect
            if (error.name === 'TypeError' && error.message && error.message.includes('NetworkError')) {
                // Fast error also suggests rejection - apply adaptive delay
                if (requestDuration < 50) {
                    this.fastResponseCount++;
                    this.adaptiveDelay = Math.min(this.adaptiveDelay * 2, this.maxAdaptiveDelay);
                }
                if (this.isPolling && !this.isOfflineMode) {
                    setTimeout(() => this._pollLoop(), Math.max(1000, this.adaptiveDelay));
                }
            } else {
                this._handleFailure(error.message || 'Network error');
                // Error - wait before retry
                if (this.isPolling && !this.isOfflineMode) {
                    setTimeout(() => this._pollLoop(), Math.max(1000, this.adaptiveDelay));
                }
            }
        }
    }

    /**
     * Handle successful connection
     * @private
     */
    _handleSuccess() {
        this.connectionFailures = 0;
        this.lastSuccessfulPoll = Date.now();

        if (!this.isConnected || this.connectionState !== 'connected') {
            this._setConnected();
        }
    }

    /**
     * Handle connection failure
     * @private
     * @param {string} reason - Failure reason for logging
     */
    _handleFailure(reason) {
        this.connectionFailures++;

        if (this.connectionFailures >= this.maxConsecutiveFailures) {
            this._setDisconnected();
        }
    }

    /**
     * Report a connection failure from external code (e.g., failed roll or message)
     * This counts toward the consecutive failure threshold
     * @param {string} reason - Optional reason for the failure
     */
    reportFailure(reason = 'External failure') {
        this._handleFailure(reason);
    }

    /**
     * Report an immediate disconnection from external code
     * Use this when an explicit user action (roll, message) fails - bypasses the 3-failure threshold
     * @param {string} action - Description of what the user was trying to do
     */
    reportDisconnection(action = 'perform action') {
        // Immediately trigger disconnection
        this._setDisconnected();

        // Show the modal to inform the user
        this._showDisconnectionModal(action);
    }

    /**
     * Check if server is connected
     * @returns {boolean}
     */
    isServerConnected() {
        // WebSocket connected = server connected (primary transport)
        if (window.TSimWebSocket && window.TSimWebSocket.isConnected()) {
            return true;
        }
        // Keeper mode uses separate polling mechanism in player-rolls.js
        // Always consider keeper connected (their polling handles its own state)
        if (this.isKeeperMode()) {
            return true;
        }
        return this.isConnected && !this.isOfflineMode;
    }

    /**
     * Set connection state and update UI
     * @private
     * @param {string} state - 'connecting', 'connected', 'disconnected', 'reconnecting'
     */
    _setConnectionState(state) {
        this.connectionState = state;
        this._updateConnectionUI(state);
    }

    /**
     * Set connection status to connected
     * @private
     */
    _setConnected() {
        const wasDisconnected = !this.isConnected || this.isOfflineMode;
        this.isConnected = true;
        this.isOfflineMode = false;
        this.connectionFailures = 0;
        this.reconnectAttempts = 0;
        this.lastSuccessfulPoll = Date.now();
        this.connectionLostTime = null;

        // Clear any pending reconnect timer
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }

        this._setConnectionState('connected');

        // Hide disconnection modal if showing
        this._hideDisconnectionModal();

        // Notify status change. Core PWA no longer sends ONLINE rolls on reconnect.
        if (wasDisconnected) {
            this.callbacks.onConnectionStatusChange(true);
        }
    }

    /**
     * Hide the disconnection modal
     * @private
     */
    _hideDisconnectionModal() {
        const modal = document.getElementById('disconnectionModal');
        if (modal) {
            modal.style.display = 'none';
        }
    }

    /**
     * Set connection status to disconnected
     * @private
     */
    _setDisconnected() {
        const wasConnected = this.isConnected && !this.isOfflineMode;
        this.isConnected = false;
        this.isOfflineMode = true;

        if (!this.connectionLostTime) {
            this.connectionLostTime = Date.now();
        }

        this.stopPolling(true);  // Intentional stop - we're going offline
        this._setConnectionState('disconnected');

        // Notify status change
        if (wasConnected) {
            this.callbacks.onConnectionStatusChange(false);
            this.callbacks.onOfflineMode();
        }

        // Start progressive reconnection attempts
        this._scheduleReconnect();
    }

    /**
     * Update the connection status UI
     * @private
     * @param {string} state - 'connecting', 'connected', 'disconnected', 'reconnecting'
     */
    _updateConnectionUI(state) {
        const icon = document.getElementById('connectionWarningIcon');
        if (!icon) return;

        // Remove all state classes
        icon.classList.remove('connecting', 'disconnected', 'reconnecting', 'hidden');

        switch (state) {
            case 'connected':
                icon.classList.add('hidden');
                icon.title = 'Connected to dice server';
                break;
            case 'connecting':
                icon.classList.add('connecting');
                icon.title = 'Connecting to dice server...';
                break;
            case 'disconnected':
                icon.classList.add('disconnected');
                icon.title = 'Disconnected from dice server - Click to reconnect';
                break;
            case 'reconnecting':
                icon.classList.add('reconnecting');
                icon.title = 'Attempting to reconnect...';
                break;
        }
    }

    /**
     * Get current reconnect interval based on attempts
     * @private
     * @returns {number} Interval in milliseconds
     */
    _getReconnectInterval() {
        const attempts = this.reconnectAttempts;
        const schedule = this.retrySchedule;

        // Phase 1: First 6 attempts - every 10 seconds
        if (attempts < schedule.phase1.maxAttempts) {
            return schedule.phase1.interval;
        }

        // Phase 2: Next 20 attempts - every 30 seconds
        const phase2Start = schedule.phase1.maxAttempts;
        if (attempts < phase2Start + schedule.phase2.maxAttempts) {
            return schedule.phase2.interval;
        }

        // Phase 3: Next 60 attempts - every 1 minute
        const phase3Start = phase2Start + schedule.phase2.maxAttempts;
        if (attempts < phase3Start + schedule.phase3.maxAttempts) {
            return schedule.phase3.interval;
        }

        // Phase 4: Every 1 hour
        return schedule.phase4.interval;
    }

    /**
     * Schedule a reconnection attempt
     * @private
     */
    _scheduleReconnect() {
        // Clear existing timer
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
        }

        const interval = this._getReconnectInterval();

        this.reconnectTimer = setTimeout(() => {
            this._attemptReconnect();
        }, interval);
    }

    /**
     * Attempt to reconnect to the server
     * @private
     * @returns {Promise<boolean>} Whether reconnection succeeded
     */
    async _attemptReconnect() {
        if (this.isConnected && !this.isOfflineMode) {
            return true; // Already connected
        }

        // If WebSocket is connected, mark as connected without HTTP probe
        if (window.TSimWebSocket && window.TSimWebSocket.isConnected()) {
            this._setConnected();
            return true;
        }

        this.reconnectAttempts++;
        this._setConnectionState('reconnecting');

        try {
            const serverURL = this.getDiceServerURL();
            const diceSystem = this.callbacks.getDiceSystem();
            const browserTag = this.callbacks.getBrowserTag();
            const committedName = (typeof this.callbacks.getCommittedPlayerName === 'function')
                ? this.callbacks.getCommittedPlayerName()
                : '';
            const playerName = this.currentPollingPlayerName || committedName || this.callbacks.getPlayerName();

            const url = `${serverURL}?kom=T&system=${diceSystem}&navn=${encodeURIComponent(playerName)}&targetdefault=6&tid=${Date.now()}&browsertag=${browserTag}`;

            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), this.reconnectTimeout);

            const response = await fetch(url, {
                method: 'GET',
                mode: 'cors',
                credentials: 'include',
                signal: controller.signal
            });

            clearTimeout(timeoutId);

            if (response.ok) {
                // Connection restored!
                this._setConnected();

                // Restart normal polling
                this.startPolling();

                // Process any message received
                const text = await response.text();
                if (text && text !== 'OK') {
                    this.callbacks.onMessage(text);
                }

                return true;
            } else {
                // Check for session invalidation (401/403 = logged out)
                if (response.status === 401 || response.status === 403) {
                    // Session invalidated - update login state
                    if (typeof window.loginManager !== 'undefined' &&
                        typeof window.loginManager.isLoggedIn === 'function' &&
                        window.loginManager.isLoggedIn()) {
                        // We thought we were logged in but server says no
                        if (typeof window.loginManager.logout === 'function') {
                            await window.loginManager.logout();
                        }
                        // Show notification
                        if (typeof window.showCustomAlert === 'function') {
                            window.showCustomAlert('Your session has expired. Please log in again.', {
                                title: 'Session Expired',
                                type: 'warning',
                                icon: '🔒'
                            });
                        }
                    }
                }

                // Still failing - schedule next attempt
                this._setConnectionState('disconnected');
                this._scheduleReconnect();
                return false;
            }
        } catch (error) {
            // Connection failed - schedule next attempt
            this._setConnectionState('disconnected');
            this._scheduleReconnect();
            return false;
        }
    }

    /**
     * Manually trigger a reconnection attempt
     * Resets the retry counter to start fresh
     * @returns {Promise<boolean>} Whether reconnection succeeded
     */
    async tryReconnect() {
        // Reset attempt counter to get faster retries
        this.reconnectAttempts = 0;
        this.connectionFailures = 0;

        // Clear existing timer
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }

        // Attempt reconnection
        return await this._attemptReconnect();
    }

    /**
     * Check connection and warn user if disconnected
     * Used before rolls or messages
     * @param {string} action - Description of the action being attempted
     * @returns {boolean} Whether the action should proceed
     */
    checkConnectionBeforeAction(action = 'perform this action') {
        if (this.isServerConnected()) {
            return true;
        }

        // Show disconnection modal
        this._showDisconnectionModal(action);
        return false;
    }

    /**
     * Show the disconnection warning modal
     * @private
     * @param {string} action - Description of what the user was trying to do
     */
    _showDisconnectionModal(action) {
        const modal = document.getElementById('disconnectionModal');
        if (!modal) return;

        // Update modal content
        const messageEl = modal.querySelector('.disconnection-message');
        const statusEl = document.getElementById('disconnectionStatus');
        const attemptsEl = document.getElementById('disconnectionAttempts');

        if (messageEl) {
            messageEl.textContent = `Cannot ${action} - not connected to dice server.`;
        }

        // Update attempts info
        this._updateDisconnectionModalStatus();

        // Show modal
        modal.style.display = 'flex';

        // Setup button handlers if not already done
        if (!modal._handlersAttached) {
            const closeBtn = document.getElementById('closeDisconnectionModal');
            const dismissBtn = document.getElementById('dismissDisconnectionBtn');
            const retryBtn = document.getElementById('retryConnectionBtn');

            const hideModal = () => {
                modal.style.display = 'none';
            };

            if (closeBtn) closeBtn.addEventListener('click', hideModal);
            if (dismissBtn) dismissBtn.addEventListener('click', hideModal);
            if (retryBtn) {
                retryBtn.addEventListener('click', async () => {
                    retryBtn.disabled = true;
                    retryBtn.innerHTML = '<span class="reconnect-spinner"></span> Connecting...';

                    const success = await this.tryReconnect();

                    retryBtn.disabled = false;
                    retryBtn.innerHTML = '<span class="reconnect-icon">↻</span> Retry Now';

                    if (success) {
                        hideModal();
                    } else {
                        this._updateDisconnectionModalStatus();
                    }
                });
            }

            // Close on overlay click
            modal.addEventListener('click', (e) => {
                if (e.target === modal) hideModal();
            });

            modal._handlersAttached = true;
        }

        // Start auto-reconnect if not already running
        if (!this.reconnectTimer && this.connectionState === 'disconnected') {
            this._scheduleReconnect();
        }
    }

    /**
     * Update the disconnection modal status display
     * @private
     */
    _updateDisconnectionModalStatus() {
        const statusEl = document.getElementById('disconnectionStatus');
        const attemptsEl = document.getElementById('disconnectionAttempts');

        if (statusEl) {
            if (this.connectionState === 'reconnecting') {
                statusEl.innerHTML = '<span class="reconnect-spinner"></span> Attempting to reconnect...';
            } else {
                statusEl.innerHTML = '<span class="reconnect-spinner"></span> Reconnection scheduled...';
            }
        }

        if (attemptsEl && this.reconnectAttempts > 0) {
            const interval = this._getReconnectInterval();
            const seconds = Math.round(interval / 1000);
            attemptsEl.textContent = `Attempts: ${this.reconnectAttempts} | Next retry in ${seconds}s`;
        } else if (attemptsEl) {
            attemptsEl.textContent = '';
        }
    }

    /**
     * Get connection status info for display
     * @returns {Object} Status information
     */
    getConnectionStatus() {
        return {
            state: this.connectionState,
            connected: this.isServerConnected(),
            disconnectedSince: this.connectionLostTime,
            reconnectAttempts: this.reconnectAttempts,
            lastSuccessfulPoll: this.lastSuccessfulPoll,
            lastPollAttempt: this.lastPollAttempt,
            nextRetryIn: this.reconnectTimer ? this._getReconnectInterval() : null
        };
    }

    // =========================================================================
    // WATCHDOG IMPLEMENTATION
    // Logic adapted from RPmain.js/SLmain.js to ensure robust connections
    // =========================================================================

    /**
     * Start the connection watchdog
     * Moniters for stuck requests and periodly verifies server status
     */
    startWatchdog() {
        if (this.isKeeperMode()) return;

        if (this.isWatchdogRunning) {
            const now = Date.now();
            const stale = this.lastWatchdogTime && (now - this.lastWatchdogTime > 3000);

            if (!this.watchdogTimer || stale) {
                this.watchdogCount = 0;
                this._watchdogLoop();
            }

            if (!this.superWatchdogTimer) {
                this._superWatchdogLoop();
            }

            if (!this.checkAjaxTimer) {
                this._checkAjaxLoop();
            }

            return;
        }

        this.isWatchdogRunning = true;
        this.watchdogCount = 0;
        this.lastWatchdogTime = Date.now();
        this.lastResetTime = new Date(0); // Epoch

        // Start the main watchdog loop (stuck connection detector)
        this._watchdogLoop();

        // Start the SuperWatchdog (ensures main watchdog keeps running)
        // Reference: SuperWatchdog() in RPmain.js
        this._superWatchdogLoop();

        // Start the periodic health check (keepalive/verify)
        this._checkAjaxLoop();
    }

    /**
     * Main watchdog loop
     * Detects multiple stuck states:
     * 1. Request started but never completed (isPollRequestActive stuck true)
     * 2. Polling should be running but no request active and no recent response
     * 3. We want polling but isPolling is false (polling stopped unexpectedly)
     * Reference: watchdog() in RPmain.js
     * @private
     */
    _watchdogLoop() {
        if (!this.isWatchdogRunning) return;

        // Update timestamp so SuperWatchdog knows we're running
        this.lastWatchdogTime = Date.now();

        const now = Date.now();
        const timeSinceLastReset = now - (this.lastResetTime ? this.lastResetTime.getTime() : 0);
        const timeSinceLastResponse = now - (this.lastPollResponseTime || 0);
        const timeSinceLastStart = now - (this.lastPollStartTime || 0);

        // Skip checks if we're offline, paused, or just recently reset
        if (this.isOfflineMode || this.isPaused) {
            this.watchdogCount = 0;
            this.watchdogTimer = setTimeout(() => this._watchdogLoop(), 1000);
            return;
        }

        // SCENARIO 1: We WANT polling but isPolling is false (polling stopped unexpectedly)
        // This catches cases where stopPolling was called but we still want to be connected
        // Skip if deliberately paused (tab hidden) or if WebSocket handles messaging
        const wsConnected = window.TSimWebSocket && window.TSimWebSocket.isConnected();
        if (this.wantPolling && !this.isPolling && !this.isOfflineMode && !this.isPaused && !wsConnected && this.hasValidPlayerName()) {
            if (timeSinceLastReset > 7500) {
                this._resetConnection();
                this.watchdogTimer = setTimeout(() => this._watchdogLoop(), 1000);
                return;
            }
        }

        // SCENARIO 2: REMOVED
        // Long-polling can wait indefinitely for data - this is normal behavior.
        // The server will close the connection if there's an issue (timeout, error, etc.)
        // which causes a network error that we handle in the fetch catch block.
        // We should NOT forcibly timeout active long-poll requests - the server controls
        // how long to hold the connection open while waiting for dice roll data.

        // SCENARIO 3: Polling is "running" but no request active and no recent response
        // This catches the case where setTimeout to restart poll somehow failed
        // Skip if WebSocket handles messaging
        if (this.isPolling && !this.isPollRequestActive && !wsConnected && timeSinceLastResponse > 15000) {
            this.watchdogCount++;

            // 5 consecutive ticks (5 seconds) with no activity = stuck
            if (this.watchdogCount > 5) {
                if (timeSinceLastReset > 7500) {
                    this.watchdogCount = 0;
                    this._resetConnection();
                    this.watchdogTimer = setTimeout(() => this._watchdogLoop(), 1000);
                    return;
                } else {
                    this.watchdogCount = 0;
                }
            }
        } else {
            // Everything looks ok, reset counter
            this.watchdogCount = 0;
        }

        // Schedule next check (1 second interval)
        this.watchdogTimer = setTimeout(() => this._watchdogLoop(), 1000);
    }

    /**
     * SuperWatchdog loop
     * Ensures the main watchdog keeps running - restarts it if stale
     * Reference: SuperWatchdog() in RPmain.js
     * @private
     */
    _superWatchdogLoop() {
        if (!this.isWatchdogRunning) return;

        const now = Date.now();
        const timeSinceLastWatchdog = now - (this.lastWatchdogTime || 0);

        // If main watchdog hasn't run in 2.5 seconds, it's stuck - restart it
        // Reference: LastWatchdog > 2.5s check in RPmain.js SuperWatchdog()
        if (timeSinceLastWatchdog > 2500) {

            // Clear old watchdog timer if it exists
            if (this.watchdogTimer) {
                clearTimeout(this.watchdogTimer);
                this.watchdogTimer = null;
            }

            // Reset watchdog state
            this.watchdogCount = 0;
            this.lastWatchdogTime = now;

            // Restart the main watchdog
            this._watchdogLoop();
        }

        // Schedule next SuperWatchdog check (1 second interval)
        this.superWatchdogTimer = setTimeout(() => this._superWatchdogLoop(), 1000);
    }

    /**
     * Periodic health check (CheckAjax equivalent)
     * Periodically sends kom=V to verify server sees us as online
     * Reference: CheckAjax() in RPmain.js
     * @private
     */
    _checkAjaxLoop() {
        if (!this.isWatchdogRunning || this.isOfflineMode) {
            // Check again in 10s if offline
            this.checkAjaxTimer = setTimeout(() => this._checkAjaxLoop(), 10000);
            return;
        }

        this._verifyConnection();

        // Schedule next check (60 seconds)
        // Reference: setTimeout("CheckAjax()",60000) in RPmain.js
        this.checkAjaxTimer = setTimeout(() => this._checkAjaxLoop(), 60000);
    }

    /**
     * Verify connection status with server
     * Sends kom=V
     * @private
     */
    async _verifyConnection() {
        if (!this.hasValidPlayerName()) return;

        // Block verification if history loading
        if (window.isHistoryLoading === true) return;

        try {
            const committedName = (typeof this.callbacks.getCommittedPlayerName === 'function')
                ? this.callbacks.getCommittedPlayerName()
                : '';
            const playerName = this.currentPollingPlayerName || committedName || this.callbacks.getPlayerName();

            // With WebSocket, SUBSCRIBE + PING/PONG handle presence registration.
            // The VERIFY command checks HTTP-side presence which may report "offline"
            // even though WS is alive. Skip ONLINE ping to avoid spam — WS keepalive
            // is sufficient. Only send VERIFY for diagnostics, don't act on the result.
            if (window.TSimWebSocket && window.TSimWebSocket.isConnected()) {
                // Connection verified by WS heartbeat — no action needed.
                return;
            }
        } catch (e) {
            // Ignore errors - WebSocket heartbeat handles connection health
        }
    }

    /**
     * Reset the server connection
     * Just restarts polling - does NOT send kom=R (which resets the roll counter)
     * Called by watchdog when connection appears stuck
     * @private
     */
    async _resetConnection() {
        this.lastResetTime = new Date();

        if (!this.hasValidPlayerName()) {
            return;
        }

        // Force clear stuck state
        this.isPollRequestActive = false;
        if (this.currentPollController) {
            try {
                this.currentPollController.abort();
            } catch (e) { /* ignore */ }
            this.currentPollController = null;
        }

        // Stop polling BUT keep wantPolling=true (this is NOT an intentional stop)
        // Pass false so wantPolling is preserved - watchdog will detect if restart fails
        this.stopPolling(false);

        // Reset adaptive delay to give clean start
        this.adaptiveDelay = this.baseDelay;
        this.fastResponseCount = 0;

        // Restart polling after delay (only if WebSocket isn't handling messaging)
        setTimeout(() => {
            if (this.wantPolling && !this.isOfflineMode) {
                if (!(window.TSimWebSocket && window.TSimWebSocket.isConnected())) {
                    this.startPolling();
                }
            }
        }, 1000);
    }
}

// Create and export global instance
window.networkManager = new NetworkManager();

// Trigger protocol detection on startup (non-blocking)
// This ensures the correct protocol is known before any server requests
window.networkManager.detectServerProtocol().then(protocol => {
    // Protocol detected
}).catch(err => {
    // Protocol detection error - will use default
});

// Also expose the check function globally for easy access
window.checkServerConnection = function (action) {
    return window.networkManager.checkConnectionBeforeAction(action);
};
