// ===== KEEPER MODE - PLAYER ROLL POLLING MODULE =====
// Extracted from app.js for better code organization
// Contains: keeper polling, player roll display, help system, context menus

(function () {
    'use strict';

    // Module-level variables
    let keeperPollingInterval = null;
    let lastSeenRolls = new Set();
    let historyLoadedOnce = false; // Track if history has been loaded (prevents duplicate history loads)
    let historyLoadInProgress = false;
    let isLongPolling = false; // Flag to prevent multiple concurrent long-polls
    let wantKeeperPolling = false; // Do we WANT keeper polling running? (separate from isLongPolling flag)
    let lastOkResponseTime = 0; // Track timing of OK responses to detect rapid loops
    let lastPollStartTime = 0; // Track when last poll started to enforce minimum delay
    let lastKeeperResponseTime = 0; // Track when last response (success or error) was received
    let longPollController = null; // AbortController for current long-poll request
    let keeperWatchdogTimer = null; // Watchdog timer for keeper polling
    let lastKeeperWatchdogTick = 0; // Track watchdog loop liveness
    let lastKeeperPollSuccess = Date.now(); // Track last successful poll for watchdog
    let keeperWatchdogCount = 0; // Counter for stuck detection
    let keeperWatchdogRestartCount = 0; // Counter to reduce restart log spam

    // Adaptive delay for fast-returning requests (server rejection detection)
    let keeperFastResponseCount = 0;
    let keeperAdaptiveDelay = 500;
    const KEEPER_BASE_DELAY = 500;
    const KEEPER_MAX_DELAY = 10000;

    // Consecutive error tracking - only show warning after multiple failures
    let keeperConsecutiveErrors = 0;
    const KEEPER_ERROR_THRESHOLD = 3; // Show warning after this many consecutive errors
    // Note: window.komRResetScopeKey tracks which identity has already run kom=R in this runtime
    let rollHistoryRetryTimer = null;
    let rollHistoryRetryCount = 0;
    const rollFeedDiagnostics = { attempts: 0, published: 0, lastReceivedAt: 0, lastError: '', lastErrorAt: 0 };

    function getPlayerRollsFeedStatus() {
        const socket = window.TSimWebSocket;
        const recentNames = (window.diceRollHistory || []).slice(-8).map(function (roll) {
            const supplied = String(roll.playerName || '').replace(/_/g, ' ').trim();
            const mapped = String(roll.displayName || '').trim();
            const generic = value => /^(?:investigator|player|gm|keeper|sl|unknown)?$/i.test(value);
            return {
                hasActor: !!(roll.actorLogin || roll.loginUsername),
                suppliedGeneric: generic(supplied), mappedGeneric: generic(mapped),
                differentMapping: !!mapped && supplied.toLowerCase() !== mapped.toLowerCase()
            };
        });
        return {
            moduleVersion: 'roll-feed-identity-v2',
            hostBuild: window.VELLUM_BUILD && window.VELLUM_BUILD.id || '',
            broadcast: typeof window.getBroadcastDiagnostics === 'function' ? window.getBroadcastDiagnostics() : { moduleVersion: 'unavailable' },
            recentNameResolution: recentNames,
            historyCount: (window.diceRollHistory || []).length,
            connected: !!(socket && socket.isConnected && socket.isConnected()),
            fullySubscribed: !!(socket && socket.isFullySubscribed && socket.isFullySubscribed()),
            ...rollFeedDiagnostics
        };
    }

    function scheduleRollHistoryRetry() {
        if (rollHistoryRetryTimer) return;

        const delay = Math.min(2000, 500 + rollHistoryRetryCount * 250);
        rollHistoryRetryCount++;

        const connectionIcon = document.getElementById('connectionWarningIcon');
        if (connectionIcon) {
            connectionIcon.classList.remove('hidden', 'disconnected', 'reconnecting');
            connectionIcon.classList.add('connecting');
            connectionIcon.title = 'Waiting for character name to reconnect...';
        }

        rollHistoryRetryTimer = setTimeout(() => {
            rollHistoryRetryTimer = null;
            loadRollHistory();
        }, delay);
    }

    function clearRollHistoryRetry() {
        if (rollHistoryRetryTimer) {
            clearTimeout(rollHistoryRetryTimer);
            rollHistoryRetryTimer = null;
        }
        rollHistoryRetryCount = 0;
    }

    function startKeeperRollPolling() {
        // Guard: If we already want polling (even if not currently in a request), don't reset
        // This prevents repeated calls from resetting error counters and hiding warnings
        if (wantKeeperPolling || isLongPolling) {
            return;
        }

        // Mark that we WANT polling to run
        wantKeeperPolling = true;

        // Reset adaptive delay and error counters on fresh start ONLY
        keeperAdaptiveDelay = KEEPER_BASE_DELAY;
        keeperFastResponseCount = 0;
        keeperConsecutiveErrors = 0;

        // Initialize timestamps for watchdog (so it doesn't think we're stuck on first start)
        const now = Date.now();
        lastKeeperPollSuccess = now;
        lastKeeperResponseTime = now;
        lastPollStartTime = now;
        keeperWatchdogCount = 0;

        // Don't show "connecting" indicator - it's unnecessary noise
        // We only show the warning icon when there's an actual problem (errors)
        // Hide the icon ONLY on fresh start (not if already polling)
        const connectionIcon = document.getElementById('connectionWarningIcon');
        if (connectionIcon) {
            connectionIcon.classList.remove('connecting', 'disconnected', 'reconnecting');
            connectionIcon.classList.add('hidden');
        }

        // Start watchdog for keeper polling
        startKeeperWatchdog();

        // Use true long-polling - server holds connection until data available
        fetchPlayerRollsLongPoll();
    }

    function stopKeeperRollPolling(intentional = true) {
        isLongPolling = false;

        // Only clear wantKeeperPolling if this is an intentional stop (not a watchdog reset)
        if (intentional) {
            wantKeeperPolling = false;
        }

        // Stop watchdog only on intentional stop
        if (intentional && keeperWatchdogTimer) {
            clearTimeout(keeperWatchdogTimer);
            keeperWatchdogTimer = null;
        }

        // Abort any active request
        if (longPollController) {
            try {
                longPollController.abort();
            } catch (e) { /* ignore */ }
            longPollController = null;
        }
    }

    // Keeper watchdog - detects stuck connections and forces reconnect
    function startKeeperWatchdog() {
        if (keeperWatchdogTimer) return; // Already running

        keeperWatchdogLoop();
    }

    function ensureKeeperWatchdog() {
        if (!wantKeeperPolling) return;

        const now = Date.now();
        const stale = lastKeeperWatchdogTick && (now - lastKeeperWatchdogTick > 3000);

        if (!keeperWatchdogTimer || stale) {
            if (keeperWatchdogTimer) {
                clearTimeout(keeperWatchdogTimer);
            }
            keeperWatchdogTimer = null;
            keeperWatchdogLoop();
        }
    }

    function keeperWatchdogLoop() {
        lastKeeperWatchdogTick = Date.now();

        const now = Date.now();
        const timeSinceSuccess = now - lastKeeperPollSuccess;
        const timeSinceResponse = now - lastKeeperResponseTime;
        const timeSincePollStart = now - lastPollStartTime;

        // SCENARIO 1: We WANT polling but isLongPolling is false (polling stopped unexpectedly)
        // Skip if WebSocket handles messaging
        var wsUp = window.TSimWebSocket && window.TSimWebSocket.isConnected();
        if (wantKeeperPolling && !isLongPolling && !wsUp) {
            keeperWatchdogCount++;
            // After 3 consecutive ticks (3 seconds) with polling stopped but wanted, restart
            if (keeperWatchdogCount > 3) {
                keeperWatchdogRestartCount++;
                keeperWatchdogCount = 0;
                lastKeeperPollSuccess = now; // Reset timer
                // Restart after brief delay
                setTimeout(() => {
                    if (wantKeeperPolling && !isLongPolling) {
                        fetchPlayerRollsLongPoll();
                    }
                }, 500);
                keeperWatchdogTimer = setTimeout(keeperWatchdogLoop, 1000);
                return;
            }
        } else {
            keeperWatchdogCount = 0;
            keeperWatchdogRestartCount = 0; // Reset when polling is working normally
        }

        // SCENARIO 2: REMOVED
        // Long-polling can wait indefinitely for data - this is normal behavior
        // The server will close the connection if there's an issue (timeout, error, etc.)
        // which causes a network error that we handle in the fetch catch block
        // We should NOT forcibly timeout active long-poll requests

        // SCENARIO 3: Long time since any successful response BUT no active request
        // This catches cases where polling stopped without the flag being set
        // NOTE: Don't trigger while isLongPolling=true - that means server is holding connection (normal for long-poll)
        // Skip if WebSocket handles messaging
        if (!isLongPolling && wantKeeperPolling && !wsUp && timeSinceSuccess > 60000 && timeSinceResponse > 60000) {
            lastKeeperPollSuccess = now; // Reset timer to avoid repeated resets

            // Restart polling
            setTimeout(() => {
                if (wantKeeperPolling && !isLongPolling) {
                    fetchPlayerRollsLongPoll();
                }
            }, 500);
        }

        // Schedule next check (1 second for more responsive detection)
        keeperWatchdogTimer = setTimeout(keeperWatchdogLoop, 1000);
    }

    // Long-polling function - server holds connection until roll happens
    async function fetchPlayerRollsLongPoll() {
        // WebSocket handles all message delivery — no HTTP polling needed
        if (window.TSimWebSocket && window.TSimWebSocket.isConnected()) {
            isLongPolling = false;
            return;
        }

        ensureKeeperWatchdog();

        // Prevent polling while history loading (R -> T) is in progress
        if (window.isHistoryLoading === true) {
            // Check again in 500ms
            setTimeout(fetchPlayerRollsLongPoll, 500);
            return;
        }

        // Prevent concurrent long-polls FIRST (before any other checks)
        if (isLongPolling) {
            return;
        }

        // Enforce minimum delay between requests to prevent flooding (uses adaptive delay)
        const now = Date.now();
        const timeSinceLastPoll = now - lastPollStartTime;
        if (timeSinceLastPoll < keeperAdaptiveDelay) {
            const waitTime = keeperAdaptiveDelay - timeSinceLastPoll;
            setTimeout(fetchPlayerRollsLongPoll, waitTime);
            return;
        }
        lastPollStartTime = now;

        // Check keeper mode (via port OR logged in as GM)
        const isKeeper = typeof window.isKeeperMode === 'function' ? window.isKeeperMode() : false;

        if (!isKeeper) {
            // Players use different polling mechanism
            isLongPolling = false;
            return;
        }

        // Check if logged in (session-based auth)
        const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : true;
        if (!isLoggedIn) {
            // Not logged in yet - retry in 5 seconds
            isLongPolling = true;
            setTimeout(() => {
                isLongPolling = false;
                fetchPlayerRollsLongPoll();
            }, 5000);
            return;
        }

        isLongPolling = true;
        const startTime = Date.now();

        // Create new AbortController for this request (only used for stopKeeperRollPolling cleanup)
        longPollController = new AbortController();

        // STABILITY CHECK: If request is STILL PENDING after 5+ seconds, connection is GOOD
        // (Server is holding the connection for long-polling, which is proper behavior)
        // This detects when we transition from "fast failing responses" to "proper long-poll"
        const stabilityTimer = setTimeout(() => {
            // Check if this request is still pending (hasn't returned yet)
            if (isLongPolling && longPollController && !longPollController.signal.aborted) {
                // Request has been pending for 5+ seconds = server is holding it = connected!
                keeperFastResponseCount = 0;
                keeperConsecutiveErrors = 0;
                keeperAdaptiveDelay = KEEPER_BASE_DELAY;

                const connectionIcon = document.getElementById('connectionWarningIcon');
                if (connectionIcon) {
                    connectionIcon.classList.remove('connecting', 'disconnected', 'reconnecting');
                    connectionIcon.classList.add('hidden');
                    connectionIcon.title = 'Connected to dice server';
                }
            }
        }, 5000); // 5 seconds - same as EMPTY_RESPONSE_THRESHOLD

        try {
            // Build server URL - use function if available, otherwise build directly
            // Use current page's host for server URL
            const protocol = window.location.protocol;
            const host = window.location.hostname;
            const portNum = window.location.port;
            const serverURL = (typeof window.getDiceServerURL === 'function')
                ? window.getDiceServerURL()
                : `${protocol}//${host}:${portNum}/terning.html`;
            const diceSystem = (typeof window.getDiceSystem === 'function') ? window.getDiceSystem() : 'general';
            const browserTag = (typeof window.getBrowserTag === 'function') ? window.getBrowserTag() : '';

            // kom=T with NO timeout - server will hold connection until roll happens
            // Use session-based auth (credentials: include) - no password parameter needed
            // Keeper uses navn=SL, authentication is via session cookie
            const url = `${serverURL}?kom=T&system=${diceSystem}&navn=SL&targetdefault=6&tid=${Date.now()}&browsertag=${browserTag}`;

            // No timeout! Server will respond when there's data
            const response = await fetch(url, {
                method: 'GET',
                mode: 'cors',
                credentials: 'include',  // Session-based auth via cookie
                signal: longPollController.signal
            });

            const elapsed = Date.now() - startTime;

            // Clear stability timer - response arrived, don't need to check anymore
            clearTimeout(stabilityTimer);

            // Track response time for watchdog
            lastKeeperResponseTime = Date.now();

            if (response.ok) {
                const text = await response.text();
                const hasActualData = text && text.trim() && text.trim() !== 'OK';

                // Update watchdog timestamp - connection is working
                lastKeeperPollSuccess = Date.now();

                // Adaptive delay logic based on whether we got actual data:
                // - WITH data: Any response time is fine (server had data to send immediately)
                // - WITHOUT data: Server should hold connection for long-polling (5+ seconds)
                //   If it returns empty in <5 seconds, server isn't doing proper long-polling
                //   (User reported disconnections return in 2-3 seconds)
                const EMPTY_RESPONSE_THRESHOLD = 5000; // 5 seconds

                if (hasActualData) {
                    // Got actual data - this is a legitimate response regardless of timing
                    // Reset all counters and hide warning
                    keeperFastResponseCount = 0;
                    keeperConsecutiveErrors = 0;
                    keeperAdaptiveDelay = KEEPER_BASE_DELAY;

                    const connectionIcon = document.getElementById('connectionWarningIcon');
                    if (connectionIcon) {
                        connectionIcon.classList.remove('connecting', 'disconnected', 'reconnecting');
                        connectionIcon.classList.add('hidden');
                        connectionIcon.title = 'Connected to dice server';
                    }
                } else if (elapsed < EMPTY_RESPONSE_THRESHOLD) {
                    // Empty response came back too fast - server isn't doing proper long-polling
                    // This indicates we're effectively disconnected
                    keeperFastResponseCount++;
                    // Increase delay progressively: 500 -> 1000 -> 2000 -> 4000 -> 8000 -> 10000 (max)
                    keeperAdaptiveDelay = Math.min(keeperAdaptiveDelay * 2, KEEPER_MAX_DELAY);

                    // After multiple fast responses, show disconnected warning
                    if (keeperFastResponseCount >= KEEPER_ERROR_THRESHOLD) {
                        const connectionIcon = document.getElementById('connectionWarningIcon');
                        if (connectionIcon) {
                            connectionIcon.classList.remove('hidden', 'connecting', 'reconnecting');
                            connectionIcon.classList.add('disconnected');
                            connectionIcon.title = 'Server not responding properly (fast responses)';
                        }
                    }
                } else {
                    // Empty response but server held connection for 5+ seconds
                    // This is normal long-polling behavior - connection is working
                    keeperFastResponseCount = 0;
                    keeperConsecutiveErrors = 0;
                    keeperAdaptiveDelay = KEEPER_BASE_DELAY;

                    const connectionIcon = document.getElementById('connectionWarningIcon');
                    if (connectionIcon) {
                        connectionIcon.classList.remove('connecting', 'disconnected', 'reconnecting');
                        connectionIcon.classList.add('hidden');
                        connectionIcon.title = 'Connected to dice server';
                    }
                }

                // Schedule reconnect FIRST (before message processing)
                // This ensures kom=T reconnects immediately even if processing is slow
                isLongPolling = false;
                setTimeout(fetchPlayerRollsLongPoll, keeperAdaptiveDelay);

                // Then process message (can take time without delaying reconnect)
                if (hasActualData) {
                    // Process server response - handles BOTH dice rolls AND chat messages
                    // Also displays in keeper panel and shows popups
                    window.processServerResponse(text, false); // false = not history, show popups

                    // NOTE: parseAndDisplayPlayerRolls removed - it was causing duplicate popups
                    // because both it and processServerResponse add to history and trigger checkAndShowNewItems.
                    // processServerResponse creates rollData with {parsed: parsed} structure,
                    // while parseAndDisplayPlayerRolls spreads parsed props at top level, causing
                    // the second popup to show "?" instead of the dice expression.
                }

            } else {
                // Reset flag FIRST before any UI operations
                isLongPolling = false;

                // DON'T retry on authentication errors (401, 403) - stop immediately
                if (response.status === 401 || response.status === 403) {
                    // Intentionally stop polling - wrong password
                    wantKeeperPolling = false;

                    // Show error in keeper panel
                    const rollsList = document.getElementById('keeperRollsList');
                    if (rollsList) {
                        // Clear previous error messages
                        const oldErrors = rollsList.querySelectorAll('.long-poll-error');
                        oldErrors.forEach(el => el.remove());

                        // Show new error
                        const errorDiv = document.createElement('div');
                        errorDiv.className = 'long-poll-error';
                        errorDiv.style.cssText = 'color: #ff6b6b; padding: 10px; background: rgba(255,107,107,0.1); border-radius: 4px; margin: 5px; font-weight: bold;';
                        errorDiv.textContent = `❌ Wrong keeper password (${response.status})! Please correct password and reload.`;
                        rollsList.appendChild(errorDiv);
                    }

                    return; // STOP - don't retry
                }

                // For other errors (not auth), increment error counter and retry
                keeperConsecutiveErrors++;

                // Only show warning after multiple consecutive errors
                if (keeperConsecutiveErrors >= KEEPER_ERROR_THRESHOLD) {
                    const rollsList = document.getElementById('keeperRollsList');
                    if (rollsList) {
                        const oldErrors = rollsList.querySelectorAll('.long-poll-error');
                        oldErrors.forEach(el => el.remove());

                        const errorDiv = document.createElement('div');
                        errorDiv.className = 'long-poll-error';
                        errorDiv.style.cssText = 'color: #ff9800; padding: 10px; background: rgba(255,152,0,0.1); border-radius: 4px; margin: 5px;';
                        errorDiv.textContent = `⚠️ Connection error (${response.status}). Retrying...`;
                        rollsList.appendChild(errorDiv);
                    }

                    // Show connection warning icon as reconnecting (orange)
                    const connectionIcon = document.getElementById('connectionWarningIcon');
                    if (connectionIcon) {
                        connectionIcon.classList.remove('hidden', 'connecting', 'disconnected');
                        connectionIcon.classList.add('reconnecting');
                        connectionIcon.title = `Connection error (${response.status}). Retrying...`;
                    }
                }

                setTimeout(fetchPlayerRollsLongPoll, 10000);
            }

        } catch (error) {
            // Clear stability timer - request completed (with error)
            clearTimeout(stabilityTimer);

            // Reset flag before retry
            isLongPolling = false;

            // Track response time for watchdog (error is also a "response")
            lastKeeperResponseTime = Date.now();

            // Ignore abort errors (we triggered them intentionally when restarting)
            if (error.name === 'AbortError') {
                // Request was aborted - don't schedule retry, caller will handle it
                return;
            }

            // Check how quickly the error occurred
            const errorElapsed = Date.now() - startTime;

            // Increment consecutive error counter for any error
            keeperConsecutiveErrors++;

            // NetworkError is common when server closes connection during long-poll OR page reload
            // This is NORMAL behavior - don't show warning icon for normal reconnect cycles
            if (error.name === 'TypeError' && error.message.includes('NetworkError')) {
                // Fast error also suggests rejection - apply adaptive delay
                if (errorElapsed < 50) {
                    keeperFastResponseCount++;
                    keeperAdaptiveDelay = Math.min(keeperAdaptiveDelay * 2, KEEPER_MAX_DELAY);
                }
                // Critical fix: Add delay even for "immediate" reconnects to prevent browser freeze
                setTimeout(fetchPlayerRollsLongPoll, Math.max(1000, keeperAdaptiveDelay));
            } else {
                // Non-network error - wait before retry
                setTimeout(fetchPlayerRollsLongPoll, Math.max(5000, keeperAdaptiveDelay));
            }

            // Only show warning after multiple consecutive errors (any type)
            if (keeperConsecutiveErrors >= KEEPER_ERROR_THRESHOLD) {
                const connectionIcon = document.getElementById('connectionWarningIcon');
                if (connectionIcon) {
                    connectionIcon.classList.remove('hidden', 'connecting', 'disconnected');
                    connectionIcon.classList.add('reconnecting');
                    connectionIcon.title = 'Connection issues. Retrying...';
                }
            }
        }
    }

    // Fetch player rolls from server
    async function fetchPlayerRolls() {
        // Check if logged in (session-based auth)
        const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : true;
        if (!isLoggedIn) {
            return;
        }

        try {
            const serverURL = window.getDiceServerURL();
            const diceSystem = window.getDiceSystem();
            const browserTag = window.getBrowserTag();

            // Use kom=T to fetch rolls - authentication via session cookie
            const url = serverURL + '?kom=T&system=' + diceSystem + '&navn=SL&targetdefault=6&tid=' + Date.now() + '&browsertag=' + browserTag;

            const response = await fetch(url, {
                method: 'GET',
                mode: 'cors',
                credentials: 'include',
                signal: AbortSignal.timeout(4000) // 4 second timeout (less than 5 second poll interval)
            });

            if (response.ok) {
                const text = await response.text();
                if (text && text !== 'OK') {
                    const lines = text.split('\n').filter(l => l.trim());
                    parseAndDisplayPlayerRolls(text);
                } else {
                }
            } else {
            }
        } catch (error) {
            if (error.name !== 'TimeoutError' && error.name !== 'AbortError') {
            }
            // Timeouts are normal, don't log them
        }
    }

    // Parse server response and display player rolls
    function parseAndDisplayPlayerRolls(serverResponse) {
        const lines = serverResponse.split('\n').filter(line => line.trim());

        lines.forEach((line, index) => {
            // Roll format: 3#21/10/2025 23:40:03,824 -  "Idea"85=-13+85 = 72 #100:13|1t100:13 # Investigator
            // So it starts with a number (system), not '#'
            if (line.includes('#')) {
                // Use timestamp + player name + expression as unique ID
                const parsed = parseServerResponse(line);

                if (parsed && parsed.timestamp) {
                    // Player name might be empty for keeper's own rolls
                    const playerName = parsed.playerName || 'Keeper';
                    const rollId = parsed.timestamp + '_' + playerName + '_' + parsed.expression;


                    if (!lastSeenRolls.has(rollId)) {
                        lastSeenRolls.add(rollId);

                        // Convert timestamp string to Date object for displayPlayerRoll
                        // Format: "21/10/2025 23:40:03,824" or similar
                        let timestampDate = new Date();
                        try {
                            const timestampStr = parsed.timestamp;
                            // Parse format: DD/MM/YYYY HH:MM:SS,mmm
                            const dateParts = timestampStr.match(/(\d+)\/(\d+)\/(\d+)\s+(\d+):(\d+):(\d+),?(\d+)?/);
                            if (dateParts) {
                                const day = parseInt(dateParts[1]);
                                const month = parseInt(dateParts[2]) - 1; // JS months are 0-indexed
                                const year = parseInt(dateParts[3]);
                                const hours = parseInt(dateParts[4]);
                                const minutes = parseInt(dateParts[5]);
                                const seconds = parseInt(dateParts[6]);
                                const milliseconds = dateParts[7] ? parseInt(dateParts[7]) : 0;
                                timestampDate = new Date(year, month, day, hours, minutes, seconds, milliseconds);
                            } else {
                            }
                        } catch (e) {
                        }

                        // NOTE: All processing moved to processServerResponse() to prevent duplicates
                        // This function (parseAndDisplayPlayerRolls) is now legacy and should not add to history
                        // processServerResponse handles: history, panel display, popups, initiative

                        // DO NOT add to history here - causes duplicates with malformed rollData
                        // (rollDataWithName spreads parsed props instead of nesting under .parsed)
                        // const rollDataWithName = { ...parsed, playerName, timestamp, raw };
                        // window.addDiceRollToHistory(rollDataWithName); // REMOVED - causes duplicates

                        // NOTE: Don't add to dice log here - processServerResponse() already handles it
                        // This prevents duplicate entries in the dice log
                        // The old code below is commented out:
                        /*
                        const rollResult = {
                            expression: parsed.expression || parsed.request,
                            serverResponse: line,
                            isLocal: false
                        };
                        const rollHtml = formatDiceResult(rollResult);
                        addDiceResult(rollHtml, parsed.timestamp);
                        */
                    } else {
                    }
                } else {
                }
            }
        });

        if (lastSeenRolls.size > 100) {
            const array = Array.from(lastSeenRolls);
            lastSeenRolls = new Set(array.slice(-50));
        }
    }

    function getRollExpressionText(rollData) {
        if (!rollData) return 'Unknown';
        const parsedExpression = rollData.parsed?.expression || rollData.parsed?.request || '';
        return parsedExpression || rollData.expression || rollData.request || rollData.skillName || 'Unknown';
    }

    function buildRollDedupKey(rollData) {
        if (!rollData) return '';
        const sourceTs = String(rollData.sourceTimestamp || rollData.parsed?.timestamp || '').trim();
        const tsMs = (rollData.timestamp instanceof Date)
            ? rollData.timestamp.getTime()
            : new Date(rollData.timestamp || 0).getTime();
        const player = String(rollData.playerName || '').trim();
        const expr = String(getRollExpressionText(rollData) || '').trim();
        const result = String(rollData.parsed?.result !== undefined ? rollData.parsed.result : (rollData.result || '')).trim();
        const raw = String(rollData.raw || '').replace(/\r/g, '').trim();

        if (raw) return `raw|${player}|${raw}`;
        if (sourceTs) return `src|${sourceTs}|${player}|${expr}|${result}`;
        return `cmp|${tsMs}|${player}|${expr}|${result}`;
    }

    function resolvePlayerRollIdentity(rollData) {
        const normalize = value => String(value || '').trim().toLowerCase();
        const login = window.loginManager && window.loginManager.getUsername ? normalize(window.loginManager.getUsername()) : '';
        const actor = normalize(rollData.actorLogin || rollData.loginUsername);
        const rollName = normalize(rollData.playerName);
        const currentName = window.getPlayerName ? normalize(window.getPlayerName()) : '';
        const game = window.loginManager && window.loginManager.getActiveGameState ? window.loginManager.getActiveGameState() : null;
        const gm = game && game.verified === true && game.gameName && normalize(game.username) === login ? normalize(game.gm) : '';
        const onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port) : ['8082', '18082'].includes(window.location.port);
        const legacyKeeper = ['sl', 'keeper'].includes(rollName);
        const legacyOwn = !!rollName && (onKeeperPort ? legacyKeeper : gm === login && !!gm ? rollName === login : rollName === currentName);
        return {
            isOwnRoll: actor ? !!login && actor === login : legacyOwn,
            isGameGMRoll: !!actor && !!gm && actor === gm,
            isKeeperRoll: actor ? actor === 'sl' : legacyKeeper
        };
    }

    // Display a player roll in the keeper panel
    function displayPlayerRoll(rollData, isNew = false) {
        rollFeedDiagnostics.attempts++;
        rollFeedDiagnostics.lastReceivedAt = Date.now();
        try {
            const published = renderPlayerRoll(rollData, isNew);
            if (published) rollFeedDiagnostics.published++;
            return published;
        } catch (error) {
            rollFeedDiagnostics.lastError = String(error && error.message || error || 'ROLL_FORMAT_FAILED').slice(0, 200);
            rollFeedDiagnostics.lastErrorAt = Date.now();
            throw error;
        }
    }

    function renderPlayerRoll(rollData, isNew = false) {
        const formatted = formatPlayerRollData(rollData, isNew);
        if (!formatted) return;
        appStorage.setItem('coc_player_activity_' + formatted.playerName, Date.now().toString());
        if (typeof window.broadcastToIpcChannel !== 'function') throw new Error('ROLL_FEED_HOST_UNAVAILABLE');
        const delivery = window.broadcastToIpcChannel('player-rolls', formatted);
        if (delivery && delivery.success === false) throw new Error(delivery.code || 'ROLL_FEED_DELIVERY_FAILED');
        return true;
    }

    function formatPlayerRollData(rollData, isNew = false) {
        if (!rollData) return;

        // Filter out ONLINE pings from non-keeper players
        const expressionText = getRollExpressionText(rollData);
        const isOnlinePing = rollData.skillName === 'ONLINE' || expressionText.includes('ONLINE');
        const amKeeper = typeof window.isKeeperMode === 'function' ? window.isKeeperMode() : false;
        if (isOnlinePing && !amKeeper) return;

        // Verify timestamp is a Date object
        if (!(rollData.timestamp instanceof Date)) {
            return;
        }

        // Get mode and player info for display logic
        const rollPlayerName = rollData.playerName || 'Keeper';
        const rawDisplayName = rollData.displayName || getDisplayNameFromSessionId(rollPlayerName);
        const displayName = (typeof window.getRollDisplayName === 'function')
            ? window.getRollDisplayName(rollPlayerName, rawDisplayName)
            : rawDisplayName;

        const identity = resolvePlayerRollIdentity(rollData);
        const isOwnRoll = identity.isOwnRoll;

        // Players see all rolls - own rolls + broadcast rolls from others (like SL)
        // Broadcast rolls will be displayed with the roller's name prefix

        // No age filter - server provides full history, cleanup handles trimming

        // Determine color based on result (same as dice log and popups)
        let resultText = rollData.result;
        let resultNumber = parseFloat(resultText);
        let isNegativeResult = !isNaN(resultNumber) && resultNumber < 0;
        let displayResult = resultText;

        // Check for D20 stat rolls and apply custom crit/fumble logic
        // Only if enabled in house rules - read from localStorage for reliable remote updates
        const houseRulesForCrit = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};
        const enableCritFumble = houseRulesForCrit.enableCritFumble === true;
        let isD20StatRoll = false;
        let d20CritSuccess = false;
        let d20Fumble = false;
        let rollValue = '?';
        let skillValue = 0;  // For 7e success level detection

        // Extract rollValue regardless of enableCritFumble (needed for 7e detection)
        if (rollData.parsed && rollData.parsed.diceRolls) {
            const rollParts = rollData.parsed.diceRolls.split('|');
            const firstPart = rollParts[0];
            const match = firstPart.match(/(\d+):(\d+)/);
            if (match) {
                const dieSize = parseInt(match[1]);
                let dieResult = match[2];
                // Handle 00 as 100 for d100 rolls (percentile dice notation)
                if (dieSize === 100 && (dieResult === '00' || dieResult === '0')) {
                    dieResult = '100';
                }
                rollValue = dieResult;
            }
        }

        // BONUS/PENALTY DICE DETECTION (7e): Look for [+NB@skill] or [-NP@skill] in expression
        let isBonusPenaltyRoll = false;
        let bonusPenaltyFinalRoll = null;
        let bonusPenaltyDisplayValue = null;
        let bonusPenaltyResult = null;

        if (rollData.parsed && rollData.parsed.expression && rollData.parsed.diceRolls) {
            const expression = rollData.parsed.expression;
            // Match pattern: [+2B@50] or [-1P@35] where 50/35 is the skill value
            const bonusMatch = expression.match(/\[([+-])(\d+)([BP])@(\d+)\]/);

            if (bonusMatch) {
                const sign = bonusMatch[1];
                const count = parseInt(bonusMatch[2]);
                const type = bonusMatch[3];
                const bpSkillValue = parseInt(bonusMatch[4]); // Skill value from expression
                const isBonus = (sign === '+' && type === 'B');
                const netDice = isBonus ? count : -count;

                // Parse individual dice values
                const diceRolls = rollData.parsed.diceRolls;
                const firstPart = diceRolls.split('|')[0];
                const diceValues = [];

                if (firstPart.includes('.')) {
                    const individualRolls = firstPart.split('.');
                    for (const dieRoll of individualRolls) {
                        const dieMatch = dieRoll.match(/\d+:(\d+)/);
                        if (dieMatch) {
                            diceValues.push(parseInt(dieMatch[1]));
                        }
                    }
                } else {
                    const dieMatch = firstPart.match(/\d+:(\d+)/);
                    if (dieMatch) {
                        diceValues.push(parseInt(dieMatch[1]));
                    }
                }

                // Need at least 2 dice (1 for tens, 1 for units)
                if (diceValues.length >= 2) {
                    isBonusPenaltyRoll = true;
                    const tensCount = diceValues.length - 1;

                    // Adjust d10 values (10 becomes 0 for percentile)
                    const adjustDie = (val) => val === 10 ? 0 : val;

                    // User Requirement: First die is Units, subsequent dice are Tens candidates
                    const unitsDie = adjustDie(diceValues[0]);
                    const tensDice = diceValues.slice(1).map(adjustDie);

                    // Select appropriate tens die by calculating FULL potential value for each candidate
                    // This handles the edge case where 00 + 0 = 100 (which is high, not low)
                    const potentialResults = tensDice.map(t => {
                        let val = t * 10 + unitsDie;
                        if (val === 0) val = 100;
                        return { ten: t, value: val };
                    });

                    let selectedObj;
                    if (netDice > 0) {
                        // Bonus: Lowest value
                        selectedObj = potentialResults.reduce((min, curr) => curr.value < min.value ? curr : min, potentialResults[0]);
                    } else {
                        // Penalty: Highest value
                        selectedObj = potentialResults.reduce((max, curr) => curr.value > max.value ? curr : max, potentialResults[0]);
                    }

                    const selectedTens = selectedObj.ten;
                    bonusPenaltyFinalRoll = selectedObj.value;

                    // Calculate result (skill - roll)
                    bonusPenaltyResult = bpSkillValue - bonusPenaltyFinalRoll;

                    // Build display string
                    const tensDisplay = tensDice.map((d, i) => {
                        const tensValue = d * 10;
                        const displayVal = tensValue === 0 ? '00' : tensValue.toString();
                        if (d === selectedTens && tensDice.indexOf(selectedTens) === i) {
                            return `[${displayVal}]`;
                        }
                        return displayVal;
                    }).join(' ');

                    // For display: dice breakdown (no total or result - those go in displayResult)
                    bonusPenaltyDisplayValue = `${tensDisplay} + ${unitsDie}`;
                    rollValue = bonusPenaltyFinalRoll.toString(); // For success calculation
                    skillValue = bpSkillValue; // Set skill value for success calculation

                    // Override standard result (which is just sum of dice) with our calculated margin
                    // Result = Skill - Roll (Positive = Success, Negative = Failure)
                    // This ensures the green/red coloring works correctly
                    resultText = bonusPenaltyResult.toString();
                    resultNumber = bonusPenaltyResult;
                    displayResult = resultText;
                }
            }
        }

        if (rollData.parsed && rollData.parsed.expression && enableCritFumble) {
            const expression = rollData.parsed.expression;

            // Check if this is a D20 stat roll: "StatName"<stat>-1D20
            const statRollMatch = expression.match(/"([^"]+)"\s*(\d+)-1D20/i);
            if (statRollMatch) {
                isD20StatRoll = true;
                const statValue = parseInt(statRollMatch[2]);

                if (rollValue !== '?') {
                    const actualRoll = parseInt(rollValue);

                    // Crit threshold: max(1, round(STAT/10))
                    const critThreshold = Math.max(1, Math.round(statValue / 10));

                    // Fumble threshold: STAT ≤ 8 → fumble on 19-20, STAT ≥ 9 → fumble on 20
                    const fumbleThreshold = (statValue <= 8) ? 19 : 20;

                    if (actualRoll <= critThreshold && resultNumber >= 0) {
                        d20CritSuccess = true;
                    } else if (actualRoll >= fumbleThreshold) {
                        d20Fumble = true;
                    }
                }
            }
        }

        // Raw expression string (prefer parsed, fallback to raw/request/skillName)
        const expression = (rollData.parsed && rollData.parsed.expression)
            ? rollData.parsed.expression
            : (rollData.expression || rollData.request || rollData.skillName || '');

        // Extract a difficulty label from free text when no bracket tag is present.
        // Supports labels like:
        // - "Dodge Hard"
        // - "Brawling (Extreme)"
        // - "Shotgun [Hard]"
        const extractDifficultyFromLabel = (text) => {
            if (!text) return '';
            const lower = String(text).toLowerCase();
            if (lower.includes('super hard')) return 'super hard';
            if (lower.includes('super easy')) return 'super easy';
            if (lower.includes('extremely hard')) return 'extremely hard';
            if (lower.includes('extremely easy')) return 'extremely easy';
            if (/\bextreme\b/.test(lower)) return 'extreme';
            if (/\bhard\b/.test(lower)) return 'hard';
            if (/\beasy\b/.test(lower)) return 'easy';
            return '';
        };

        const extractResultMargin = (text) => {
            const raw = String(text || '').trim();
            if (!raw) return null;
            // Prefer the trailing margin after "=" (e.g. "-61+5 = -56" -> -56)
            const eqMatch = raw.match(/=\s*(-?\d+)\s*$/);
            if (eqMatch) {
                const v = parseInt(eqMatch[1], 10);
                return Number.isFinite(v) ? v : null;
            }
            // Fallback for simple numeric payloads.
            const firstNum = parseFloat(raw);
            return Number.isFinite(firstNum) ? firstNum : null;
        };

        const normalizeLookupName = (text) => {
            if (!text) return '';
            let cleaned = String(text);
            // Remove bracketed difficulty tags.
            cleaned = cleaned.replace(/\[[^\]]+\]/g, '');
            // Remove parenthesized difficulty tags while preserving real specializations.
            cleaned = cleaned.replace(/\(([^)]*)\)/g, (m, inner) => {
                return /(hard|easy|extreme|super)/i.test(inner) ? '' : m;
            });
            // Remove trailing plain-text difficulty words.
            cleaned = cleaned.replace(/\b(super\s+easy|super\s+hard|extremely\s+easy|extremely\s+hard|extreme|hard|easy)\b/ig, '');
            return cleaned.trim();
        };

        const inferDifficultyFromTarget = (label, targetValue) => {
            if (!Number.isFinite(targetValue) || targetValue <= 0) return '';

            const originalLabel = String(label || '');
            const lookupLabel = normalizeLookupName(originalLabel);
            const hasTimesFive = /(?:×|x)\s*5/i.test(originalLabel);

            const getFieldNumber = (fieldId) => {
                const el = fieldId ? document.getElementById(fieldId) : null;
                if (!el) return null;
                // Accept plain numeric values and wrapped formats like "(10)".
                const raw = String(el.value || '').trim();
                if (!raw) return null;
                const direct = parseInt(raw, 10);
                if (Number.isFinite(direct)) return direct;
                const match = raw.match(/-?\d+/);
                if (!match) return null;
                const extracted = parseInt(match[0], 10);
                return Number.isFinite(extracted) ? extracted : null;
            };

            const normalized = (s) => String(s || '')
                .toLowerCase()
                .replace(/\s+/g, '')
                .replace(/[()]/g, '')
                .replace(/[^a-z0-9æøå]/g, '');

            let baseValue = null;

            // 1) Try known stat/derived fields first.
            const statMap = {
                str: 'str',
                dex: 'dex',
                int: 'int',
                con: 'con',
                app: 'app',
                pow: 'pow',
                siz: 'siz',
                edu: 'edu',
                san: 'san',
                idea: 'idea',
                luck: 'luck',
                know: 'know'
            };
            const normalizedLookup = normalized(lookupLabel).replace(/(?:x|×)5$/i, '');
            if (statMap[normalizedLookup]) {
                const statVal = getFieldNumber(statMap[normalizedLookup]);
                if (statVal !== null) {
                    baseValue = hasTimesFive ? statVal * 5 : statVal;
                }
            }

            // 2) Try skill checkbox mapping from app.js helper.
            if (baseValue === null && typeof window.findSkillCheckbox === 'function') {
                const cb = window.findSkillCheckbox(lookupLabel);
                if (cb && cb.id) {
                    const candidateFieldIds = [];
                    if (cb.id.startsWith('check_')) {
                        candidateFieldIds.push(cb.id.replace(/^check_/, 'skill_'));
                    }
                    if (cb.id === 'check_idea') candidateFieldIds.push('idea');
                    if (cb.id === 'check_luck') candidateFieldIds.push('luck');
                    if (cb.id === 'check_know') candidateFieldIds.push('know');
                    if (cb.id === 'check_dodge') candidateFieldIds.push('skill_dodge');

                    for (const candidateId of candidateFieldIds) {
                        const v = getFieldNumber(candidateId);
                        if (v !== null) {
                            baseValue = v;
                            break;
                        }
                    }

                    // If the field has no explicit value, fall back to ruleset/base chance lookup.
                    if (baseValue === null && cb.id.startsWith('check_') && typeof window.getSkillBaseValue === 'function') {
                        const skillKey = cb.id.replace(/^check_/, '');
                        const baseFromRuleset = parseInt(window.getSkillBaseValue(skillKey), 10);
                        if (Number.isFinite(baseFromRuleset) && baseFromRuleset > 0) {
                            baseValue = baseFromRuleset;
                        }
                    }
                }
            }

            // 3) Try weapon attack fields by matching weapon name text.
            if (baseValue === null) {
                const wanted = normalized(lookupLabel);
                if (wanted) {
                    const weaponNameFields = document.querySelectorAll('input[id$="_name"]');
                    for (const nameField of weaponNameFields) {
                        if (!nameField || !nameField.id) continue;
                        if (!/^(weapon|modern_weapon)\d+_name$/.test(nameField.id)) continue;
                        if (normalized(nameField.value) !== wanted) continue;
                        const attackId = nameField.id.replace(/_name$/, '_attack');
                        const attackVal = getFieldNumber(attackId);
                        if (attackVal !== null) {
                            baseValue = attackVal;
                            break;
                        }
                    }
                }
            }

            if (!Number.isFinite(baseValue) || baseValue <= 0) return '';

            const clampTarget = (v) => Math.max(1, Math.min(99, Math.floor(v)));
            const candidates = [];
            if (targetValue === clampTarget(baseValue * 0.2)) candidates.push('extremely hard');
            if (targetValue === clampTarget(baseValue * 0.5)) candidates.push('hard');
            if (targetValue === clampTarget(baseValue * 1.5)) candidates.push('easy');
            if (targetValue === clampTarget(baseValue * 1.8)) candidates.push('extremely easy');

            const unique = Array.from(new Set(candidates));
            return unique.length === 1 ? unique[0] : '';
        };

        // Check for weapon roll and malfunction
        let isWeaponRoll = false;
        let isMalfunction = false;
        let weaponName = '';
        let isDamageRoll = false;  // Flag to detect damage rolls - should NOT show crit/fumble
        let difficultyTag1990s = ''; // Captured difficulty label from expression (e.g., [Hard])
        let is1990sDifficultyRoll = false;

        if (expression) {

            // Check if this is a damage roll (label contains "Damage")
            // Damage rolls format: "WeaponName Damage"1D8+... - should skip skill/crit logic
            const damageRollMatch = expression.match(/"([^"]+)\s+Damage"/i);
            if (damageRollMatch) {
                isDamageRoll = true;
                weaponName = damageRollMatch[1].trim();
                // Don't set skillValue for damage rolls - it's not a skill check
            }

            // skillMatch regex: Match "SkillName" VALUE
            // Updated to be more permissive for extracting the numeric target, especially for Difficulty rolls
            // Example: "Shotgun" 50  OR  "Shotgun [Hard]" 25
            const skillMatch = expression.match(/"([^"]+)"\s*(?:\[[^\]]+\]\s*)?(\d+)(?!\s*[dD])/);

            if (skillMatch && !isDamageRoll) {
                weaponName = skillMatch[1].trim();
                // Capture difficulty tag (1990s difficulty menu adds labels inside the quoted skill name)
                const diffMatch = weaponName.match(/\[([^\]]+)\]/);
                if (diffMatch) {
                    difficultyTag1990s = diffMatch[1].trim();
                    is1990sDifficultyRoll = true;
                } else {
                    // Fallback: check the full expression for a tagged name even if the captured part was sanitized
                    const diffMatchExpr = expression.match(/"[^"]*?\[([^\]]+)\][^"]*?"/);
                    if (diffMatchExpr) {
                        difficultyTag1990s = diffMatchExpr[1].trim();
                        is1990sDifficultyRoll = true;
                    } else {
                        // Fallback: parse plain-text difficulty words in the label
                        const inferredDifficulty = extractDifficultyFromLabel(weaponName);
                        if (inferredDifficulty) {
                            difficultyTag1990s = inferredDifficulty;
                            is1990sDifficultyRoll = true;
                        }
                    }
                }
                // Only set skillValue from this match if not already set by bonus/penalty detection
                if (!isBonusPenaltyRoll) {
                    skillValue = parseInt(skillMatch[2]) || 0;
                }

                // Check if this is a weapon roll (4e, 7e, or 1990s)
                // Check for all 7e variants
                const is7e = document.body.classList.contains('system-coc-7e') ||
                    document.body.classList.contains('system-coc-7e-1920') ||
                    document.body.classList.contains('system-coc-7e-modern');
                const weaponDB = getWeaponDatabase();
                if (weaponDB[weaponName]) {
                    isWeaponRoll = true;
                    const weaponData = weaponDB[weaponName];

                    // Check for malfunction - prioritize form field value over database
                    let malfValue = getMalfFromFormFields(weaponName);
                    if (malfValue === null) {
                        // Fall back to database value
                        malfValue = parseInt(weaponData.malfunction || weaponData.malf);
                        // Handle '00' as 100 for malfunction check
                        if ((weaponData.malfunction === '00' || weaponData.malf === '00') && malfValue === 0) {
                            malfValue = 100;
                        }
                    }
                    if (!isNaN(malfValue) && malfValue > 0 && rollValue !== '?') {
                        const actualRoll = parseInt(rollValue);
                        if (actualRoll >= malfValue) {
                            isMalfunction = true;
                        }
                    }
                }

                // Check for malfunction on weapons NOT in database (custom weapons with malf set)
                if (!isWeaponRoll && rollValue !== '?') {
                    const formMalf = getMalfFromFormFields(weaponName);
                    if (formMalf !== null && formMalf > 0) {
                        isWeaponRoll = true;  // Treat as weapon roll for display purposes
                        const actualRoll = parseInt(rollValue);
                        if (actualRoll >= formMalf) {
                            isMalfunction = true;
                        }
                    }
                }
            }
        }

        // Last-resort fallback: infer difficulty from full expression text.
        if (!difficultyTag1990s && expression) {
            const quotedLabel = expression.match(/"([^"]+)"/);
            const inferredDifficulty = extractDifficultyFromLabel(quotedLabel ? quotedLabel[1] : expression);
            if (inferredDifficulty) {
                difficultyTag1990s = inferredDifficulty;
                is1990sDifficultyRoll = true;
            }
        }

        // Final fallback: infer difficulty from effective rolled target vs current base value.
        if (!difficultyTag1990s && skillValue > 0) {
            const inferredByTarget = inferDifficultyFromTarget(weaponName || expression, skillValue);
            if (inferredByTarget) {
                difficultyTag1990s = inferredByTarget;
                is1990sDifficultyRoll = true;
            }
        }

        const normalizedResultText = String(resultText || '')
            .replace(/Impail!/gi, '')
            .replace(/Fummel!/gi, '')
            .trim();
        const normalizedResultLower = (normalizedResultText || '').toLowerCase();
        const hasServerCriticalText = /Impail!/i.test(resultText || '');
        const hasServerFumbleText = /Fummel!/i.test(resultText || '');
        if (normalizedResultText) {
            resultText = normalizedResultText;
            resultNumber = parseFloat(resultText);
            isNegativeResult = !isNaN(resultNumber) && resultNumber < 0;
            displayResult = resultText;
        }

        const rawActualRollForSpecial = isBonusPenaltyRoll ? bonusPenaltyFinalRoll : parseInt(rollValue, 10);
        const actualRollForSpecial = Number.isFinite(rawActualRollForSpecial)
            ? (rawActualRollForSpecial === 0 ? 100 : rawActualRollForSpecial)
            : NaN;
        const skillForSpecial = Number(skillValue);
        const firstDiceChunk = (rollData.parsed && rollData.parsed.diceRolls) ? String(rollData.parsed.diceRolls).split('|')[0] : '';
        const isPercentileSkillRoll = isBonusPenaltyRoll || (/^100:\d+$/.test(firstDiceChunk) &&
            /^\s*"[^"]+"\s*\d+(?:\s*[+-]\s*\d+)*\s*$/.test(expression));
        const localCritical = enableCritFumble &&
            isPercentileSkillRoll &&
            Number.isFinite(actualRollForSpecial) &&
            Number.isFinite(skillForSpecial) &&
            skillForSpecial > 0 &&
            actualRollForSpecial <= (skillForSpecial / 10) &&
            !isNegativeResult;
        const localFumble = enableCritFumble &&
            isPercentileSkillRoll &&
            Number.isFinite(actualRollForSpecial) &&
            Number.isFinite(skillForSpecial) &&
            skillForSpecial > 0 &&
            (actualRollForSpecial === 100 ||
                (actualRollForSpecial === 96 && skillForSpecial <= 15) ||
                (actualRollForSpecial === 97 && skillForSpecial <= 35) ||
                (actualRollForSpecial === 98 && skillForSpecial <= 55) ||
                (actualRollForSpecial === 99 && skillForSpecial <= 75));
        const localAlwaysFail = enableCritFumble &&
            isPercentileSkillRoll &&
            Number.isFinite(actualRollForSpecial) &&
            Number.isFinite(skillForSpecial) &&
            skillForSpecial > 75 &&
            actualRollForSpecial === 99;
        const hasCriticalResult = enableCritFumble && (hasServerCriticalText || localCritical);
        const hasFumbleResult = enableCritFumble && (hasServerFumbleText || localFumble);

        // Check if dark mode is active
        const isDarkMode = document.body.classList.contains('dark-mode');

        // Use darker, more muted colors in dark mode
        let bgColor, textColor, emoji;

        // Check for technical errors
        const isTechnicalError = isRollTechnicalError(resultText);

        // Apply technical error styling first, then fall back to roll logic
        if (isTechnicalError) {
            bgColor = isDarkMode ? '#b26a00' : '#ff9800';
            textColor = isDarkMode ? '#1a1a1a' : 'black';
            emoji = '\u26A0\uFE0F';
        } else if (isMalfunction && isWeaponRoll) {
            // MALFUNCTION: Weapon malfunction (roll >= malfunction value)
            bgColor = isDarkMode ? '#5C0000' : '#8B0000';  // Dark red
            textColor = 'white';
            emoji = '\uD83D\uDCA5\uD83D\uDD27';
        } else if (isD20StatRoll && d20CritSuccess) {
            // D20 Critical Success (checkbox already checked in D20 detection)
            bgColor = isDarkMode ? '#B8860B' : '#FFD700';  // Dark goldenrod vs bright gold
            textColor = isDarkMode ? '#FFF8DC' : 'black';  // Cornsilk vs black
            emoji = '\uD83C\uDFAF\uD83D\uDCA5';
        } else if (isD20StatRoll && d20Fumble) {
            // D20 Fumble (checkbox already checked in D20 detection)
            bgColor = isDarkMode ? '#1a1a1a' : '#000000';  // Slightly lighter in dark mode
            textColor = '#ff6b6b';  // Light red text for fumbles (visible in both modes)
            emoji = '\uD83D\uDC80\uD83D\uDD25';
        } else if (hasCriticalResult) {
            // Gold - critical success (D100) - only if checkbox enabled
            bgColor = isDarkMode ? '#B8860B' : '#FFD700';  // Dark goldenrod vs bright gold
            textColor = isDarkMode ? '#FFF8DC' : 'black';  // Cornsilk vs black
            emoji = '\uD83C\uDFAF\uD83D\uDCA5';
        } else if (hasFumbleResult) {
            // Black/dark - fumble (D100) - only if checkbox enabled
            bgColor = isDarkMode ? '#1a1a1a' : '#000000';  // Slightly lighter in dark mode
            textColor = '#ff6b6b';  // Light red text for fumbles (visible in both modes)
            emoji = '\uD83D\uDC80\uD83D\uDD25';
        } else if (localAlwaysFail || isNegativeResult || normalizedResultLower.includes('fail') || normalizedResultLower.includes('miss')) {
            // Red - failure
            bgColor = isDarkMode ? '#8B0000' : '#f44336';  // Dark red vs bright red
            textColor = isDarkMode ? '#ffcdd2' : 'white';  // Light pink vs white
            emoji = '\u274C';
        } else {
            // Green - success
            bgColor = isDarkMode ? '#2E7D32' : '#4CAF50';  // Dark green vs bright green
            textColor = isDarkMode ? '#C8E6C9' : 'white';  // Light green vs white
            emoji = '\u2705';
        }

        const isKeeperRoll = identity.isKeeperRoll;
        const playerName = rollPlayerName || 'Unknown';

        // Keep display text normalized; CRIT/FUMBLE labels are generated locally.
        displayResult = resultText;
        if (hasCriticalResult) {
            displayResult = `${displayResult} CRIT`.trim();
        } else if (hasFumbleResult) {
            displayResult = `${displayResult} FUMBLE`.trim();
        } else if (localAlwaysFail && !/fail|miss|uansett/i.test(displayResult)) {
            displayResult = `${displayResult} FAILED ANYWAY`.trim();
        }

        // Override with D20 stat roll labels if applicable (checkbox already checked in D20 detection)
        if (isD20StatRoll && d20CritSuccess) {
            displayResult = resultText + ' CRIT';
        } else if (isD20StatRoll && d20Fumble) {
            displayResult = resultText + ' FUMBLE';
        }

        // Override with MALFUNCTION if weapon malfunctioned
        if (isMalfunction && isWeaponRoll) {
            displayResult = 'MALFUNCTION';
        }

        // Override with bonus/penalty dice display if applicable
        if (isBonusPenaltyRoll && bonusPenaltyDisplayValue) {
            // Show dice breakdown → result (skill - roll)
            displayResult = `${bonusPenaltyDisplayValue} → ${bonusPenaltyResult}`;
            if (hasCriticalResult) {
                displayResult = `${displayResult} CRIT`;
            } else if (hasFumbleResult) {
                displayResult = `${displayResult} FUMBLE`;
            }
        }

        // 7e Success Levels: Hard, Extreme, Critical, Fumble
        // Only applies in 7e mode for skill/weapon rolls (not D20 stat rolls, not damage rolls)
        // Also applies to 1990s if difficulty modifiers are enabled
        const is7eMode = document.body.classList.contains('system-coc-7e') ||
            document.body.classList.contains('system-coc-7e-1920') ||
            document.body.classList.contains('system-coc-7e-modern');

        const is1990sMode = document.body.classList.contains('json-sheet');
        const houseRules = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};
        // Check for 1990s/1890s difficulty: Enabled in house rules OR it's a derived stat (SAN, Idea, Luck, Know) which always uses it
        // Derived stats are typically identified by weaponName/skillName from earlier parsing
        const isDerivedStat1990s = is1990sMode && ['san', 'idea', 'luck', 'know'].includes(weaponName.toLowerCase());
        // Embedded sheets need not use the host page's sheet edition.
        const use1990sDifficulty = houseRules.difficultyModifiers1990s === true || isDerivedStat1990s;
        const rules5e = window.Coc5eRules;
        const check5e = !isTechnicalError && !isDamageRoll && !isWeaponRoll &&
            rules5e?.readCheck(expression, rollData.parsed?.diceRolls);
        // A tagged check came from the 5E difficulty menu, regardless of this desktop's settings.
        const tagged5e = check5e && check5e.difficulty;
        const outcome5e = check5e && (tagged5e || (!is7eMode && (use1990sDifficulty ||
            /\bsystem-coc-(?:5e-|1990s)/.test(document.body.className)))) &&
            (typeof getWeaponDatabase !== 'function' || !getWeaponDatabase()[check5e.label]) &&
            (typeof getMalfFromFormFields !== 'function' || !(getMalfFromFormFields(check5e.label) > 0)) &&
            rules5e.classify(check5e.roll, check5e.target, check5e.die,
                tagged5e ? { ...houseRules, difficultyModifiers1990s: true } : houseRules, check5e.difficulty);

        // Fallback: derive skill value if still zero by scanning expression text
        if (skillValue === 0 && expression) {
            const fallbackSkillMatch = expression.match(/"[^"]*"\s*(\d+)(?!\s*[dD])/);
            if (fallbackSkillMatch) {
                skillValue = parseInt(fallbackSkillMatch[1]) || skillValue;
            }
        }
        if (skillValue === 0 && typeof rollData.skillName === 'string') {
            const fallbackSkillMatch2 = rollData.skillName.match(/(\d+)/);
            if (fallbackSkillMatch2) {
                skillValue = parseInt(fallbackSkillMatch2[1]) || skillValue;
            }
        }

        // Fallback: if we couldn't parse the roll value from dice data, try to grab the first number from the result text
        if (rollValue === '?' && typeof resultText === 'string') {
            const numMatch = resultText.match(/-?\d+/);
            if (numMatch) {
                rollValue = numMatch[0];
            }
        }

        if (!outcome5e && (is7eMode || use1990sDifficulty) && isPercentileSkillRoll && !isTechnicalError && !isD20StatRoll && !isDamageRoll && skillValue > 0 && rollValue !== '?' && !isMalfunction) {
            // For bonus/penalty rolls, use the calculated final roll
            let actualRoll = isBonusPenaltyRoll ? bonusPenaltyFinalRoll : parseInt(rollValue);
            const halfSkill = Math.floor(skillValue / 2);
            const fifthSkill = Math.floor(skillValue / 5);

            // Additional fallback: derive actual roll from result margin if needed
            if ((isNaN(actualRoll) || actualRoll === 0) && !isNaN(resultNumber)) {
                // resultNumber is usually (skill - roll); negative = fail margin
                actualRoll = skillValue - resultNumber;
            }

            // Determine if this was a success
            let isSuccessRoll;
            if (isBonusPenaltyRoll) {
                isSuccessRoll = actualRoll <= skillValue;
            } else if (!isNaN(resultNumber)) {
                // Prefer the margin if available
                isSuccessRoll = resultNumber >= 0 || actualRoll <= skillValue;
            } else {
                const isExplicitSuccess = !isNegativeResult && !resultText.toLowerCase().includes('fail') && !resultText.toLowerCase().includes('miss');
                isSuccessRoll = isExplicitSuccess || (actualRoll <= skillValue);
            }

            // 7e Crit/Fumble (only when house rules checkbox is disabled)
            if (!enableCritFumble) {
                if (actualRoll === 1) {
                    // 7e Critical: roll of 1
                    bgColor = isDarkMode ? '#B8860B' : '#FFD700';
                    textColor = isDarkMode ? '#FFF8DC' : 'black';
                    emoji = '\uD83C\uDFAF\uD83D\uDCA5';
                    displayResult = isBonusPenaltyRoll ? `${bonusPenaltyDisplayValue} → ${bonusPenaltyResult} CRITICAL` : actualRoll + ' CRITICAL';
                } else if (actualRoll >= 96) {
                    // 7e Fumble: roll of 96-100
                    bgColor = isDarkMode ? '#1a1a1a' : '#000000';
                    textColor = '#ff6b6b';
                    emoji = '\uD83D\uDC80\uD83D\uDD25';
                    displayResult = isBonusPenaltyRoll ? `${bonusPenaltyDisplayValue} → ${bonusPenaltyResult} FUMBLE` : actualRoll + ' FUMBLE';
                }
            }

            // Success Levels (always shown when successful, except for crit/fumble/malfunction)
            // Check for existing crit labels like 'CRITICAL' or 'CRIT' or 'Impail'
            // NOTE: 'Impail!' might be in resultText from server for 1990s
            const alreadyCrit = displayResult.includes('CRITICAL') || displayResult.includes('CRIT') || displayResult.includes('Impail');

            if (isSuccessRoll && actualRoll !== 1 && !alreadyCrit) {
                // Determine if we need to add labels (logic replaced below)
            }

            // Crit/Fumble Logic (Local 1990s Override/Supplement)
            const isImpale = displayResult.includes('Impail') || displayResult.includes('CRIT');
            const isFumbleText = displayResult.includes('Fummel') || displayResult.includes('FUMBLE');

            let addedLabel = '';
            const hasServerStyleCritical = actualRoll <= (skillValue / 10);
            const hasServerStyleFumble = actualRoll === 100 ||
                (actualRoll === 96 && skillValue <= 15) ||
                (actualRoll === 97 && skillValue <= 35) ||
                (actualRoll === 98 && skillValue <= 55) ||
                (actualRoll === 99 && skillValue <= 75);
            const hasServerStyleAlwaysFail = actualRoll === 99 && skillValue > 75;
            if (hasServerStyleAlwaysFail) {
                isSuccessRoll = false;
            }

            // Check Critical using server-style thresholds (roll <= skill/10).
            if (hasServerStyleCritical && !isImpale) {
                addedLabel = ' CRITICAL';
                bgColor = isDarkMode ? '#B8860B' : '#FFD700';
                textColor = isDarkMode ? '#FFF8DC' : 'black';
                emoji = '\uD83C\uDFAF\uD83D\uDCA5';
            }
            // Check Fumble
            else if (!isFumbleText) {
                if (hasServerStyleFumble) {
                    addedLabel = ' FUMBLE';
                    bgColor = isDarkMode ? '#1a1a1a' : '#000000';
                    textColor = '#ff6b6b';
                    emoji = '\uD83D\uDC80\uD83D\uDD25';
                } else if (hasServerStyleAlwaysFail) {
                    addedLabel = ' FAILURE';
                    bgColor = isDarkMode ? '#8B0000' : '#f44336';
                    textColor = isDarkMode ? '#ffcdd2' : 'white';
                    emoji = '\u274C';
                }
            }

            // Success Levels (Hard/Extreme)
            // Only apply if NOT a Crit/Fumble
            if (!isImpale && !isFumbleText && !addedLabel) {
                // If this was a 1990s difficulty roll, tag based on the difficulty chosen:
                // ±50% (Easy/Hard) -> HARD, ±80% (Extremely Easy/Extremely Hard) -> EXTREME
                const tagLower = (difficultyTag1990s || '').toLowerCase();
                const hasTag = !!tagLower;
                const isSuperDifficulty = tagLower.includes('super');
                const isExtremeDifficultyTag = tagLower.includes('extreme');
                const isHardDifficultyTag = tagLower.includes('hard') || tagLower.includes('easy');
                const allow1990sDifficultyTag = use1990sDifficulty && hasTag && !isSuperDifficulty;

                if (allow1990sDifficultyTag) {
                    if (isExtremeDifficultyTag) {
                        addedLabel = ' EXTREME';
                        emoji = isSuccessRoll ? '\uD83E\uDD29' : '\uD83D\uDE31';
                        if (isSuccessRoll) {
                            bgColor = isDarkMode ? '#6A1B9A' : '#9C27B0';
                            textColor = 'white';
                        }
                    } else if (isHardDifficultyTag) {
                        addedLabel = ' HARD';
                        emoji = isSuccessRoll ? '\uD83D\uDE0E' : '\uD83D\uDE13';
                        if (isSuccessRoll) {
                            bgColor = isDarkMode ? '#1565C0' : '#2196F3';
                            textColor = 'white';
                        }
                    }
                }

                // Fallback to classic thresholds for other systems / cases (successes AND failures)
                if (!addedLabel) {
                    if (actualRoll <= fifthSkill) {
                        addedLabel = ' EXTREME';
                        emoji = isSuccessRoll ? '\uD83E\uDD29' : '\uD83D\uDE31';
                        // Only change colors for successes
                        if (isSuccessRoll) {
                            bgColor = isDarkMode ? '#6A1B9A' : '#9C27B0';
                            textColor = 'white';
                        }
                    } else if (actualRoll <= halfSkill) {
                        addedLabel = ' HARD';
                        emoji = isSuccessRoll ? '\uD83D\uDE0E' : '\uD83D\uDE13';
                        // Only change colors for successes
                        if (isSuccessRoll) {
                            bgColor = isDarkMode ? '#1565C0' : '#2196F3';
                            textColor = 'white';
                        }
                    }
                }

                // Failure severity fallback (fraction-based):
                // Mirror success-style fractions using miss margin vs rolled target value.
                // HARD miss: miss by at least 1/5 of target.
                // EXTREME miss: miss by at least 1/2 of target.
                if (!addedLabel && !isSuccessRoll && use1990sDifficulty) {
                    const missMargin = extractResultMargin(resultText);
                    if (Number.isFinite(missMargin)) {
                        const missBy = Math.abs(missMargin);
                        const hardMissThreshold = Math.max(1, Math.floor(skillValue / 5));
                        const extremeMissThreshold = Math.max(1, Math.floor(skillValue / 2));

                        if (missBy >= extremeMissThreshold) {
                            addedLabel = ' EXTREME';
                            emoji = '\uD83D\uDE31';
                        } else if (missBy >= hardMissThreshold) {
                            addedLabel = ' HARD';
                            emoji = '\uD83D\uDE13';
                        }
                    }
                }
            }

            displayResult = displayResult + addedLabel;
            if (use1990sDifficulty && !/CRIT|FUMBLE|IMPALE|MALFUNCTION|SUCCESS|FAILURE|FAILED|FAIL|MISS/i.test(displayResult)) {
                displayResult += isSuccessRoll ? ' SUCCESS' : ' FAILURE';
            }
        }

        if (outcome5e && (check5e.die === 100 || /^(CRIT|FUMBLE)$/.test(outcome5e.label))) {
            const critical = outcome5e.label === 'CRIT';
            const fumble = outcome5e.label === 'FUMBLE';
            const margin = normalizedResultText.replace(/misslyket uansett\.?/ig, '').trim();
            displayResult = (margin + ' ' + outcome5e.label).trim();
            bgColor = critical ? (isDarkMode ? '#B8860B' : '#FFD700') :
                fumble ? (isDarkMode ? '#1a1a1a' : '#000000') :
                outcome5e.success ? (isDarkMode ? '#2E7D32' : '#4CAF50') : (isDarkMode ? '#8B0000' : '#f44336');
            textColor = critical ? (isDarkMode ? '#FFF8DC' : 'black') : fumble ? '#ff6b6b' : 'white';
            emoji = critical ? '\uD83C\uDFAF\uD83D\uDCA5' : fumble ? '\uD83D\uDC80\uD83D\uDD25' :
                outcome5e.success ? '\u2705' : '\u274C';
        }

        return {
            type: 'roll',
            rollId: buildRollDedupKey(rollData),
            playerName: playerName,
            displayName: displayName,
            expression: expressionText,
            displayResult: displayResult,
            rawResult: resultText,
            bgColor: bgColor,
            textColor: textColor,
            emoji: emoji,
            isOwnRoll: isOwnRoll,
            isKeeperRoll: isKeeperRoll,
            isGameGMRoll: identity.isGameGMRoll,
            isNew: isNew,
            timestamp: rollData.timestamp.getTime()
        };
    }

    // Replay dice roll history via IPC for standalone Player Rolls app.
    // Calls displayPlayerRoll() for each entry so the IPC broadcast fires.
    function restorePlayerRollsFromHistory() {
        const history = window.diceRollHistory || [];
        let replayedCount = 0;
        let replayError = '';

        // Take last 50 entries and replay oldest-first
        const toRestore = history.slice(-50);
        toRestore.forEach(roll => {
            // Ensure timestamp is a Date object (may be number from localStorage restore)
            try {
                if (!(roll.timestamp instanceof Date)) {
                    roll.timestamp = new Date(roll.timestamp);
                }
                if (displayPlayerRoll(roll, false)) replayedCount++;
            } catch (error) {
                replayError = String(error && error.message || error || 'ROLL_REPLAY_FAILED').slice(0, 200);
            }
        });
        return { ...getPlayerRollsFeedStatus(), replayedCount: replayedCount, lastError: replayError };
    }

    // Show popup notification for player roll
    function showPlayerRollNotification(rollData) {
        const formatted = formatPlayerRollData(rollData);
        if (!formatted) return;
        const bgColor = formatted.bgColor;
        const textColor = formatted.textColor;
        const message = formatted.emoji + ' ' + formatted.displayName + ': ' + formatted.expression + ' = ' + formatted.displayResult;

        let topPosition = NOTIFICATION_START_TOP;
        notificationStack.forEach(notif => {
            if (notif && document.body.contains(notif)) {
                topPosition += notif.offsetHeight + NOTIFICATION_SPACING;
            }
        });

        const notification = document.createElement('div');
        notification.className = 'skill-roll-notification';
        notification.style.cssText = 'position: fixed; top: ' + topPosition + 'px; right: 20px; background: ' + bgColor + '; color: ' + textColor + '; padding: 16px 24px; border-radius: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.3); z-index: 200001; font-size: 14px; font-weight: 500; max-width: 400px; animation: slideIn 0.3s ease; transition: top 0.3s ease;';
        notification.textContent = message;

        document.body.appendChild(notification);
        notificationStack.push(notification);

        function repositionNotifications() {
            let currentTop = NOTIFICATION_START_TOP;
            notificationStack = notificationStack.filter(notif => document.body.contains(notif));
            notificationStack.forEach(notif => {
                notif.style.top = currentTop + 'px';
                currentTop += notif.offsetHeight + NOTIFICATION_SPACING;
            });
        }

        setTimeout(() => {
            notification.style.animation = 'slideOut 0.3s ease';
            setTimeout(() => {
                if (document.body.contains(notification)) {
                    document.body.removeChild(notification);
                    notificationStack = notificationStack.filter(n => n !== notification);
                    repositionNotifications();
                }
            }, 300);
        }, 8000);
    }

    // Stop polling when leaving page
    window.addEventListener('beforeunload', () => {
        if (keeperPollingInterval) {
            clearInterval(keeperPollingInterval);
        }
    });

    // ============================================================================
    // HELP SYSTEM
    // ============================================================================

    const helpModal = document.getElementById('helpModal');
    const helpModalBody = document.getElementById('helpModalBody');
    const helpClose = document.querySelector('.help-close');

    // Help content definitions
    const helpContent = {
        quickStart: `
        <h2>Quick Start Guide</h2>

        <h3>Getting Started</h3>
        <p>Vellum OS for PWA and Web is a browser-hosted desktop shell with windows, apps, shared file dialogs, and persistent user settings.</p>
        <p>The shell restores your last-used layout, open panels, and user preferences when available.</p>

        <h3>Core Navigation</h3>
        <ul>
            <li><strong>Start Menu:</strong> Open apps, utilities, settings, and help from the Start menu.</li>
            <li><strong>Taskbar:</strong> Use taskbar entries to switch between open panels, restore minimized windows, and move across workspaces.</li>
            <li><strong>Desktop:</strong> Right-click the desktop for shortcuts, widgets, wallpapers, and layout actions.</li>
            <li><strong>Spotlight:</strong> Press Ctrl+Space to launch apps, settings, and tools quickly.</li>
        </ul>

        <h3>Windows and Workspaces</h3>
        <ul>
            <li><strong>Move and Resize:</strong> Drag title bars to move windows and drag edges or corners to resize.</li>
            <li><strong>Window Controls:</strong> Each panel has minimize, maximize, and close controls in the title bar.</li>
            <li><strong>Show Desktop:</strong> Press Ctrl+D to minimize or restore all open panels.</li>
            <li><strong>Workspaces:</strong> Use Ctrl+Alt+1-4 to switch between virtual desktops.</li>
            <li><strong>Tile Windows:</strong> Use View -> Tile Windows to arrange open panels automatically.</li>
        </ul>

        <h3>Built-in Applications</h3>
        <ul>
            <li><strong>Web Browser:</strong> Browse internal and external pages, manage bookmarks and history, and add shortcuts to the desktop or Start menu.</li>
            <li><strong>Notepad:</strong> Edit text files with multi-instance support and shared open/save dialogs.</li>
            <li><strong>Paint:</strong> Create and edit drawings with standard image export workflows.</li>
            <li><strong>PDF Reader and Media Player:</strong> Open content from File, Local FS, or Server through the standard picker flow.</li>
            <li><strong>File Manager:</strong> Work with server files, Local FS integrations, and desktop shortcuts from one place.</li>
            <li><strong>Calculator and Screenshot Tool:</strong> Use the shell utilities for quick calculations and captures.</li>
        </ul>

        <h3>Files and Persistence</h3>
        <ul>
            <li><strong>Shared Dialogs:</strong> Built-in tools use the same open/save chooser for File, Local FS, and Server destinations.</li>
            <li><strong>User Settings:</strong> Shell preferences, browser data, and panel state are persisted for the current user.</li>
            <li><strong>VFS Workflows:</strong> Supported features can save through the VFS-backed server sync and backup path.</li>
            <li><strong>Offline Support:</strong> After the initial load, core shell assets remain available through service-worker caching.</li>
        </ul>

        <h3>Customization</h3>
        <ul>
            <li><strong>Appearance:</strong> Change wallpapers, colors, fonts, icons, and branding from Settings.</li>
            <li><strong>Dark Mode:</strong> Toggle the shell theme with Shift+F8 or through Settings.</li>
            <li><strong>Rooms and Layouts:</strong> Use room settings to switch between shared environments and visual setups.</li>
            <li><strong>Desktop Shortcuts:</strong> Add app or web links to the desktop and Start menu for faster access.</li>
        </ul>

        <h3>Help and Discovery</h3>
        <ul>
            <li><strong>Keyboard Shortcuts:</strong> Open Help -> Keyboard Shortcuts to see the shell-level shortcuts.</li>
            <li><strong>Context Help:</strong> Use Ctrl+F1 or right-click where supported to open context-sensitive help.</li>
            <li><strong>Activity Log:</strong> Review system events and shell actions through the built-in Activity Log.</li>
        </ul>

        <h3>Tips</h3>
        <ul>
            <li>Use Ctrl+Space for the fastest way to launch tools and settings.</li>
            <li>Keep frequently used pages and apps on the desktop or Start menu.</li>
            <li>Use bookmarks and history from the built-in browser home screen and manager panel.</li>
            <li>Use the shared open/save dialogs consistently instead of app-specific file paths when available.</li>
        </ul>
    `, 

        keyboardShortcuts: `
        <h2>Keyboard Shortcuts</h2>
        <p style="margin: 10px 0; font-size: 13px; color: #888;">These are the shell-level shortcuts that stay consistent across Vellum OS for PWA and Web.</p>

        <h3>Desktop</h3>
        <div class="shortcut-grid">
            <div class="shortcut-item">
                <span>Spotlight Search</span>
                <span class="shortcut-key">Ctrl+Space</span>
            </div>
            <div class="shortcut-item">
                <span>Lock Screen</span>
                <span class="shortcut-key">Ctrl+L</span>
            </div>
            <div class="shortcut-item">
                <span>Show Desktop</span>
                <span class="shortcut-key">Ctrl+D</span>
            </div>
            <div class="shortcut-item">
                <span>Switch Workspace 1-4</span>
                <span class="shortcut-key">Ctrl+Alt+1-4</span>
            </div>
        </div>

        <h3>Window Management</h3>
        <div class="shortcut-grid">
            <div class="shortcut-item">
                <span>Tile Windows</span>
                <span class="shortcut-key">Ctrl+Shift+A</span>
            </div>
            <div class="shortcut-item">
                <span>Cycle Open Windows</span>
                <span class="shortcut-key">Ctrl+Shift+.</span>
            </div>
            <div class="shortcut-item">
                <span>Minimize All Windows</span>
                <span class="shortcut-key">Ctrl+Shift+,</span>
            </div>
            <div class="shortcut-item">
                <span>Cycle Open Windows (Alt)</span>
                <span class="shortcut-key">Ctrl+Alt+F6</span>
            </div>
            <div class="shortcut-item">
                <span>Minimize All Windows (Alt)</span>
                <span class="shortcut-key">Ctrl+Alt+F7</span>
            </div>
        </div>

        <h3>Built-in Apps</h3>
        <div class="shortcut-grid">
            <div class="shortcut-item">
                <span>Calculator</span>
                <span class="shortcut-key">Ctrl+Shift+C</span>
            </div>
            <div class="shortcut-item">
                <span>Notepad</span>
                <span class="shortcut-key">Ctrl+Shift+N</span>
            </div>
            <div class="shortcut-item">
                <span>Paint</span>
                <span class="shortcut-key">Ctrl+Shift+P</span>
            </div>
            <div class="shortcut-item">
                <span>Raw Command Mode</span>
                <span class="shortcut-key">Ctrl+F9</span>
            </div>
        </div>

        <h3>Appearance and System</h3>
        <div class="shortcut-grid">
            <div class="shortcut-item">
                <span>Dark Mode</span>
                <span class="shortcut-key">Shift+F8</span>
            </div>
            <div class="shortcut-item">
                <span>Quick Start Guide</span>
                <span class="shortcut-key">Shift+F1</span>
            </div>
            <div class="shortcut-item">
                <span>Context Help</span>
                <span class="shortcut-key">Ctrl+F1</span>
            </div>
        </div>

        <h3>Browser Defaults</h3>
        <p style="margin: 10px 0; font-size: 13px; color: #888;">These keep standard browser behavior unless a specific panel overrides them.</p>
        <div class="shortcut-grid">
            <div class="shortcut-item">
                <span>Print</span>
                <span class="shortcut-key">Ctrl+P</span>
            </div>
            <div class="shortcut-item">
                <span>Zoom In/Out/Reset</span>
                <span class="shortcut-key">Ctrl++/-/0</span>
            </div>
        </div>

        <h3>App-Specific Notes</h3>
        <p style="margin: 10px 0; font-size: 14px; color: #666;">Some installed apps and game-specific tools expose extra shortcuts. Those can depend on the active app, selected system, or focused panel.</p>
        <div class="shortcut-grid">
            <div class="shortcut-item">
                <span>Field Context Menu</span>
                <span class="shortcut-key">Right-Click</span>
            </div>
            <div class="shortcut-item">
                <span>Panel-Specific Commands</span>
                <span class="shortcut-key">Varies by app</span>
            </div>
            <div class="shortcut-item">
                <span>File Open/Save Actions</span>
                <span class="shortcut-key">Use panel menus</span>
            </div>
        </div>

        <p><em>Note: On Mac, use Cmd instead of Ctrl where supported.</em></p>
    `,

        about: `

        <h2>About</h2>
        <h3>Vellum OS for PWA and Web</h3>
        <p><strong>Version:</strong> ${window.APP_VERSION || '2.25.4'}</p>
        <p><strong>Author:</strong> Gisle Kirkhaug</p>
        <p><strong>License:</strong> GPL 3.0</p>
        <h3>Description</h3>
        <p>A desktop-style operating environment for PWA and web delivery, with integrated app hosting, file workflows, window management, and browser-based persistence.</p>
        <h3>Core Features</h3>
        <ul>
            <li><strong>Windowed Desktop Shell:</strong> Drag, resize, minimize, maximize, tile, and manage panels like a desktop OS</li>
            <li><strong>Built-in Applications:</strong> Notepad, Paint, Web Browser, PDF Reader, Media Player, File Manager, Screenshot Tool, and more</li>
            <li><strong>App Hosting:</strong> Install and run third-party apps inside the Vellum OS shell</li>
            <li><strong>Browser Persistence:</strong> Save state locally with optional VFS-backed workflows and sync-aware storage</li>
            <li><strong>Offline Support:</strong> Continue using the shell after the initial load through service-worker caching</li>
            <li><strong>Integrated Workflows:</strong> File, server, and Local FS dialogs shared across the built-in tools</li>
        </ul>
        <h3>Desktop Environment</h3>
        <ul>
            <li><strong>Workspaces:</strong> 4 virtual desktops (Ctrl+Alt+1-4)</li>
            <li><strong>Spotlight Search:</strong> Quick-launch apps and panels (Ctrl+Space)</li>
            <li><strong>Lock Screen:</strong> PIN-protected screen lock (Ctrl+L)</li>
            <li><strong>Desktop Widgets:</strong> Clock, System Monitor, Quick Notes on the desktop</li>
            <li><strong>Activity Log:</strong> Track system events and actions</li>
            <li><strong>Task Manager:</strong> Monitor running apps and resources</li>
            <li><strong>System Sounds:</strong> Configurable audio feedback for events</li>
            <li><strong>Theme Controls:</strong> Wallpaper, font, color, icon, and branding customization</li>
        </ul>
        <h3>Connected Features</h3>
        <ul>
            <li><strong>Server File Access:</strong> Open and save through the shared server browser dialogs</li>
            <li><strong>Shared Rooms and Themes:</strong> Synchronize room state, branding, icons, and shell settings</li>
            <li><strong>Integrated Utilities:</strong> Keyboard shortcuts, system information, screenshot workflows, and browser tools</li>
            <li><strong>Extensible App Store:</strong> Discover, install, and launch additional apps inside the shell</li>
        </ul>
        <h3>Technology</h3>
        <p>Built with vanilla HTML5, CSS3, and JavaScript ES6+. Uses browser storage, service workers, VFS integrations, and a desktop-style UI layer for PWA and web deployment.</p>
        <h3>Data Storage & Privacy</h3>
        <p>User data is stored locally in the browser unless you explicitly save or sync it elsewhere. Data only leaves the client when you choose a server-backed or exported save path.</p>
        <ul>
            <li>Download or export to a file</li>
            <li>Save into Local FS or server storage</li>
            <li>Use shell features that explicitly synchronize or publish state</li>
        </ul>
        <h3>Open Source</h3>
        <p>This software is released under the GPL 3.0 license. You are free to use, modify, and distribute it according to the license terms.</p>
        <h3>Credits</h3>
        <p>Vellum OS is developed as a browser-first desktop environment with integrated tools, app hosting, and workflow support for PWA and web deployment.</p>
    `,
        ...(window.vellumSheetHelp || {})
    };

    function hasHelpContent(helpKey) {
        // Prefer ruleset-provided content
        if (window.ruleset && typeof window.ruleset.getSkillDescription === 'function') {
            const content = window.ruleset.getSkillDescription(helpKey);
            if (content) return true;
        }
        // Fallback to static help map
        return !!helpContent[helpKey];
    }

    // Show help modal with specific content
    function showHelp(contentType) {
        let content;

        // Check current ruleset first for dynamic/specific content
        if (window.ruleset && typeof window.ruleset.getSkillDescription === 'function') {
            content = window.ruleset.getSkillDescription(contentType);
        }

        // If not found in ruleset, fall back to static help
        if (!content) {
            content = helpContent[contentType];
        }

        if (content) {
            helpModalBody.innerHTML = content;
            helpModal.style.display = 'block';
            // Ensure modal is on top of all other windows (above maximized sheets at 100001)
            helpModal.style.zIndex = '200000';
        }
    }

    // Close help modal
    function closeHelp() {
        helpModal.style.display = 'none';
    }

    // Event listeners for help buttons
    const showQuickStartBtn = document.getElementById('showQuickStartBtn');
    const showKeyboardShortcutsBtn = document.getElementById('showKeyboardShortcutsBtn');
    const showAboutBtn = document.getElementById('showAboutBtn');

    if (showQuickStartBtn) {
        showQuickStartBtn.addEventListener('click', () => {
            showHelp('quickStart');
        });
    }

    if (showKeyboardShortcutsBtn) {
        showKeyboardShortcutsBtn.addEventListener('click', () => {
            showHelp('keyboardShortcuts');
        });
    }

    if (showAboutBtn) {
        showAboutBtn.addEventListener('click', () => {
            showHelp('about');
        });
    }

    // Close button
    if (helpClose) {
        helpClose.addEventListener('click', closeHelp);
    }

    // Click on modal content brings it to front
    const helpModalContent = document.querySelector('.help-modal-content');
    if (helpModalContent) {
        helpModalContent.addEventListener('mousedown', () => {
            // Bring modal to front when clicked (above maximized sheets at 100001)
            helpModal.style.zIndex = '200000';
        });
    }

    // Click outside modal to close
    window.addEventListener('click', (event) => {
        if (event.target === helpModal) {
            closeHelp();
        }
    });

    // Simple context menu for damage rolls (all systems) - shows Roll Damage option
    function showDamageContextMenu(e, weaponName, damageExpression) {
        e.preventDefault();
        e.stopPropagation();

        // Remove any existing context menu
        const existingMenu = document.getElementById('skill-stat-context-menu');
        if (existingMenu) existingMenu.remove();

        // Create context menu
        const menu = document.createElement('div');
        menu.id = 'skill-stat-context-menu';
        menu.style.cssText = `
        position: fixed;
        left: ${e.clientX}px;
        top: ${e.clientY}px;
        background: #2d2d2d;
        color: #e0e0e0;
        border: 1px solid #555;
        border-radius: 4px;
        box-shadow: 2px 2px 8px rgba(0,0,0,0.4);
        z-index: 200001;
        min-width: 150px;
        font-size: 14px;
    `;

        // Roll Damage option - include the weapon name
        const rollOption = document.createElement('div');
        rollOption.textContent = `🎲 Roll ${weaponName} Damage (${damageExpression})`;
        rollOption.style.cssText = 'padding: 8px 12px; cursor: pointer; color: #e0e0e0;';
        rollOption.onmouseover = () => rollOption.style.background = '#444';
        rollOption.onmouseout = () => rollOption.style.background = '';
        rollOption.onclick = async () => {
            menu.remove();

            // Substitute DB with actual damage bonus before rolling
            let processedDamage = damageExpression;
            if (typeof window.substituteDamageBonus === 'function') {
                processedDamage = window.substituteDamageBonus(damageExpression);
            }

            // Extract text modifiers
            let textModifier = '';
            const textModMatch = processedDamage.match(/[\s+](burn|fire|stun|shock|poison|bleeding|acid|cold|freeze|electric)$/i);
            if (textModMatch) {
                textModifier = textModMatch[1];
                processedDamage = processedDamage.replace(/[\s+](burn|fire|stun|shock|poison|bleeding|acid|cold|freeze|electric)$/i, '').trim();
            }

            // Normalize dice notation
            let normalizedDamage = processedDamage.replace(/(^|[+\-*/\(\)\s])D(\d+)/gi, '$11D$2');

            // Roll damage on server
            const quotedDamageExpression = `"${weaponName} Damage"${normalizedDamage}`;
            if (typeof window.rollDiceOnServer === 'function') {
                const result = await window.rollDiceOnServer(quotedDamageExpression);

                // Parse and show notification
                if (typeof parseServerResponse === 'function' && typeof showDamageNotification === 'function') {
                    const parsed = parseServerResponse(result.serverResponse);
                    let damageTotal = '?';
                    if (parsed && parsed.result) {
                        damageTotal = parsed.result;
                    } else if (result.total !== undefined) {
                        damageTotal = result.total;
                    }
                    if (textModifier) {
                        damageTotal = `${damageTotal} ${textModifier}`;
                    }
                    if (damageTotal !== '?' && damageTotal !== '? ' + textModifier) {
                        showDamageNotification(weaponName, damageExpression, damageTotal);
                    }
                }
            }
        };
        menu.appendChild(rollOption);

        // Help entry for Damage Bonus - show for all systems
        if (true) {
            const helpOption = document.createElement('div');
            helpOption.textContent = '❔ Help (Damage Bonus)';
            helpOption.style.cssText = 'padding: 8px 12px; cursor: pointer; color: #e0e0e0; border-top: 1px solid #444;';
            helpOption.onmouseover = () => helpOption.style.background = '#444';
            helpOption.onmouseout = () => helpOption.style.background = '';
            helpOption.onclick = () => {
                menu.remove();
                if (typeof showHelp === 'function') {
                    showHelp('stat_DAMAGEBONUS');
                }
            };
            menu.appendChild(helpOption);
        }

        document.body.appendChild(menu);

        // Adjust position if menu goes off screen
        const rect = menu.getBoundingClientRect();
        if (rect.right > window.innerWidth) {
            menu.style.left = (window.innerWidth - rect.width - 10) + 'px';
        }
        if (rect.bottom > window.innerHeight) {
            menu.style.top = (window.innerHeight - rect.height - 10) + 'px';
        }

        // Close menu when clicking elsewhere
        const closeMenu = function (evt) {
            if (!menu.contains(evt.target)) {
                menu.remove();
                document.removeEventListener('click', closeMenu);
            }
        };
        setTimeout(() => document.addEventListener('click', closeMenu), 10);
    }

    // Simple context menu for stat rolls (4e and Cthulhu Now) - respects house rules for D100 vs D20
    function showSimpleStatContextMenu(e, statId, value, helpKey) {
        e.preventDefault();
        e.stopPropagation();

        // In 7e routes, always use the weapon-style menu so skills/stats share the same layout
        if (isSevenE()) {
            return showSkillStatContextMenu(e, statId, value, helpKey, false);
        }

        // Remove any existing context menu
        const existingMenu = document.getElementById('skill-stat-context-menu');
        if (existingMenu) existingMenu.remove();

        // Create context menu
        const menu = document.createElement('div');
        menu.id = 'skill-stat-context-menu';
        menu.style.cssText = `
        position: fixed;
        left: ${e.clientX}px;
        top: ${e.clientY}px;
        background: #2d2d2d;
        color: #e0e0e0;
        border: 1px solid #555;
        border-radius: 4px;
        box-shadow: 2px 2px 8px rgba(0,0,0,0.4);
        z-index: 200001;
        min-width: 180px;
        font-size: 14px;
    `;

        const statValue = parseInt(value) || 0;
        const statName = statId.toUpperCase();

        // Override: always roll the value as entered (no multipliers/house rules)
        const rollOptionSimple = document.createElement('div');
        rollOptionSimple.textContent = `Roll ${statName} (${statValue})`;
        rollOptionSimple.style.cssText = 'padding: 8px 12px; cursor: pointer; border-bottom: 1px solid #444; color: #e0e0e0;';
        rollOptionSimple.onmouseover = () => rollOptionSimple.style.background = '#444';
        rollOptionSimple.onmouseout = () => rollOptionSimple.style.background = '';
        rollOptionSimple.onclick = () => {
            menu.remove();
            if (typeof window.rollDiceOnServer === 'function') {
                window.rollDiceOnServer(`"${statName}"${statValue}`);
            }
        };
        menu.appendChild(rollOptionSimple);

        // === Modify Roll option ===
        const modifyOptionStat = document.createElement('div');
        modifyOptionStat.innerHTML = '\u270F\uFE0F Modify Roll...';
        modifyOptionStat.style.cssText = 'padding: 8px 12px; cursor: pointer; border-bottom: 1px solid #444; color: #e0e0e0;';
        modifyOptionStat.onmouseover = () => modifyOptionStat.style.background = '#444';
        modifyOptionStat.onmouseout = () => modifyOptionStat.style.background = '';
        modifyOptionStat.onclick = () => {
            menu.remove();
            showModifyRollPanel(statName, statValue, 0);
        };
        menu.appendChild(modifyOptionStat);

        // Help option
        const helpAvailableSimple = hasHelpContent(helpKey);
        if (helpAvailableSimple) {
            const helpOption = document.createElement('div');
            helpOption.textContent = "? Help";
            helpOption.style.cssText = "padding: 8px 12px; cursor: pointer; color: #e0e0e0; border-top: 1px solid #444;";
            helpOption.onmouseover = () => helpOption.style.background = "#444";
            helpOption.onmouseout = () => helpOption.style.background = "";
            helpOption.onclick = function () {
                menu.remove();
                if (typeof showHelp === "function") {
                    showHelp(helpKey);
                }
            };
            menu.appendChild(helpOption);
        }

        document.body.appendChild(menu);

        // Adjust position if menu goes off screen
        const rectSimple = menu.getBoundingClientRect();
        if (rectSimple.right > window.innerWidth) {
            menu.style.left = (window.innerWidth - rectSimple.width - 10) + 'px';
        }
        if (rectSimple.bottom > window.innerHeight) {
            menu.style.top = (window.innerHeight - rectSimple.height - 10) + 'px';
        }

        // Close menu when clicking elsewhere
        const closeMenuSimple = function (evt) {
            if (!menu.contains(evt.target)) {
                menu.remove();
                document.removeEventListener('click', closeMenuSimple);
            }
        };
        setTimeout(() => document.addEventListener('click', closeMenuSimple), 10);
        return;

        // Check house rule for stat check method - read from localStorage for reliable remote updates
        const houseRules = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};
        const useD100 = houseRules.statsD100 === true;

        // Roll option - format depends on house rule
        const rollOption = document.createElement('div');
        if (useD100) {
            // D100 mode: Roll vs STAT×5
            const targetValue = statValue * 5;
            rollOption.textContent = `🎲 Roll (${statValue}×5 = ${targetValue})`;
        } else {
            // D20 mode: Roll STAT-1D20
            rollOption.textContent = `🎲 Roll (${statValue}-1D20)`;
        }
        rollOption.style.cssText = 'padding: 8px 12px; cursor: pointer; border-bottom: 1px solid #444; color: #e0e0e0;';
        rollOption.onmouseover = () => rollOption.style.background = '#444';
        rollOption.onmouseout = () => rollOption.style.background = '';
        rollOption.onclick = () => {
            menu.remove();
            if (typeof window.rollDiceOnServer === 'function') {
                let quotedExpression;
                if (useD100) {
                    // D100 mode: Roll 1D100 vs STAT×5
                    const targetValue = statValue * 5;
                    quotedExpression = `"${statName}×5"${targetValue}`;
                } else {
                    // D20 mode: Roll STAT-1D20
                    quotedExpression = `"${statName}"${statValue}-1D20`;
                }
                window.rollDiceOnServer(quotedExpression);
            }
        };
        menu.appendChild(rollOption);

        // Help option
        const helpAvailable = hasHelpContent(helpKey);
        if (helpAvailable) {
            const helpOption = document.createElement('div');
            helpOption.textContent = "❔ Help";
            helpOption.style.cssText = "padding: 8px 12px; cursor: pointer; color: #e0e0e0; border-top: 1px solid #444;";
            helpOption.onmouseover = () => helpOption.style.background = "#444";
            helpOption.onmouseout = () => helpOption.style.background = "";
            helpOption.onclick = function () {
                menu.remove();
                if (typeof showHelp === "function") {
                    showHelp(helpKey);
                }
            };
            menu.appendChild(helpOption);
        }
        document.body.appendChild(menu);
        // Adjust position if menu goes off screen
        const rect = menu.getBoundingClientRect();
        if (rect.right > window.innerWidth) {
            menu.style.left = (window.innerWidth - rect.width - 10) + 'px';
        }
        if (rect.bottom > window.innerHeight) {
            menu.style.top = (window.innerHeight - rect.height - 10) + 'px';
        }

        // Close menu when clicking elsewhere
        const closeMenu = function (evt) {
            if (!menu.contains(evt.target)) {
                menu.remove();
                document.removeEventListener('click', closeMenu);
            }
        };
        setTimeout(() => document.addEventListener('click', closeMenu), 10);
    }

    // Simple context menu for skills (4e and Cthulhu Now) - shows Roll and Help only
    function showSimpleSkillContextMenu(e, name, value, helpKey, isSkill = true) {
        e.preventDefault();
        e.stopPropagation();

        // 7e should use the unified weapon-style bonus/penalty menu everywhere
        if (isSevenE()) {
            return showSkillStatContextMenu(e, name, value, helpKey, isSkill);
        }

        // Remove any existing context menu
        const existingMenu = document.getElementById('skill-stat-context-menu');
        if (existingMenu) existingMenu.remove();

        // Create context menu
        const menu = document.createElement('div');
        menu.id = 'skill-stat-context-menu';
        menu.style.cssText = `
        position: fixed;
        left: ${e.clientX}px;
        top: ${e.clientY}px;
        background: #2d2d2d;
        color: #e0e0e0;
        border: 1px solid #555;
        border-radius: 4px;
        box-shadow: 2px 2px 8px rgba(0,0,0,0.4);
        z-index: 10000;
        min-width: 150px;
        font-size: 14px;
    `;

        // Parse the value - handle both string and number inputs
        let skillValue = typeof value === 'number' ? value : parseInt(value);

        // If parsing failed and we have no value, try to get base chance
        if (isNaN(skillValue) || skillValue === 0) {
            // Try to get base chance from ruleset if we have a skill name
            if (isSkill && window.ruleset && typeof window.ruleset.getSkillBaseChance === 'function') {
                const skillNameVariants = [
                    name,
                    name.charAt(0).toUpperCase() + name.slice(1),
                    name.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
                ];

                for (const variant of skillNameVariants) {
                    const baseChance = window.ruleset.getSkillBaseChance(variant);
                    if (baseChance !== undefined && baseChance !== null && baseChance !== 0) {
                        skillValue = typeof baseChance === 'number' ? baseChance : parseInt(baseChance) || 0;
                        break;
                    }
                }
            }
        }

        // Final fallback to 0 if still no value
        if (isNaN(skillValue)) {
            skillValue = 0;
        }

        // Format display name for the label
        const displayName = isSkill ?
            name.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) :
            name.toUpperCase();

        // Roll option - include the weapon/skill name
        const rollOption = document.createElement('div');
        rollOption.textContent = `🎲 Roll ${displayName} (${skillValue})`;
        rollOption.style.cssText = 'padding: 8px 12px; cursor: pointer; border-bottom: 1px solid #444; color: #e0e0e0;';
        rollOption.onmouseover = () => rollOption.style.background = '#444';
        rollOption.onmouseout = () => rollOption.style.background = '';
        rollOption.onclick = () => {
            menu.remove();
            if (typeof window.rollDiceOnServer === 'function') {
                window.rollDiceOnServer(`"${displayName}"${skillValue}`);
            }
        };
        menu.appendChild(rollOption);

        // === Modify Roll option ===
        const modifyOption = document.createElement('div');
        modifyOption.innerHTML = '\u270F\uFE0F Modify Roll...';
        modifyOption.style.cssText = 'padding: 8px 12px; cursor: pointer; border-bottom: 1px solid #444; color: #e0e0e0;';
        modifyOption.onmouseover = () => modifyOption.style.background = '#444';
        modifyOption.onmouseout = () => modifyOption.style.background = '';
        modifyOption.onclick = () => {
            menu.remove();
            showModifyRollPanel(displayName, skillValue, 0);
        };
        menu.appendChild(modifyOption);

        // Help option - hide if not available (e.g., missing 1990s text) or for 1990s/1890s weapon context menus (skill_combat)
        // Also hide for custom skills (custom0-custom6) in CoC 4E only, since they have no predefined help
        const is1990sWeapon = (document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s')) && helpKey === 'skill_combat';
        const is4e = document.body.classList.contains('system-coc-4e');
        const isCustomSkill = is4e && helpKey && /skill_custom[0-6]/.test(helpKey);
        const helpAvailable = hasHelpContent(helpKey);
        if (!is1990sWeapon && !isCustomSkill && helpAvailable) {
            const helpOption = document.createElement('div');
            helpOption.textContent = '? Help';
            helpOption.style.cssText = 'padding: 8px 12px; cursor: pointer; color: #e0e0e0;';
            helpOption.onmouseover = () => helpOption.style.background = '#444';
            helpOption.onmouseout = () => helpOption.style.background = '';
            helpOption.onclick = function () {
                menu.remove();
                if (typeof showHelp === 'function') {
                    showHelp(helpKey);
                }
            };
            menu.appendChild(helpOption);
        }
        document.body.appendChild(menu);

        // Adjust position if menu goes off screen
        const rect = menu.getBoundingClientRect();
        if (rect.right > window.innerWidth) {
            menu.style.left = (window.innerWidth - rect.width - 10) + 'px';
        }
        if (rect.bottom > window.innerHeight) {
            menu.style.top = (window.innerHeight - rect.height - 10) + 'px';
        }

        // Close menu when clicking elsewhere
        const closeMenu = function (evt) {
            if (!menu.contains(evt.target)) {
                menu.remove();
                document.removeEventListener('click', closeMenu);
            }
        };
        setTimeout(() => document.addEventListener('click', closeMenu), 10);
    }

    // Context menu for skills and stats (7e only) - shows Help, Roll Regular, Roll Hard, Roll Extreme
    // With bonus/penalty dice support
    function showSkillStatContextMenu(e, name, value, helpKey, isSkill = true) {
        e.preventDefault();
        e.stopPropagation();

        // Remove any existing context menu
        const existingMenu = document.getElementById('skill-stat-context-menu');
        if (existingMenu) existingMenu.remove();

        // 7e SAN/LUCK TEXT FIELD: show help only (no roll options)
        // But allow full roll menu from checkbox grids and roll boxes
        const isSevenE = document.body.classList.contains('system-coc-7e') ||
            document.body.classList.contains('system-coc-7e-1920') ||
            document.body.classList.contains('system-coc-7e-modern');
        const isSevenEModern = document.body.classList.contains('system-coc-7e-modern');

        // SAN text field check
        const isSanContext = (name && String(name).toLowerCase() === 'san') || helpKey === 'stat_SAN';
        const isFromSanityGrid = e.target && (
            e.target.id?.startsWith('sanity_') ||
            e.target.closest?.('#coc7e-modern-sanity-grid') ||
            e.target.closest?.('#coc7e-sanity-roll-box')
        );
        const isSevenESanTextField = isSevenE && isSanContext && !isFromSanityGrid;

        // Luck text field check
        const isLuckContext = (name && String(name).toLowerCase() === 'luck') || helpKey === 'stat_Luck';
        const isFromLuckGrid = e.target && (
            e.target.id?.startsWith('luck_') ||
            e.target.closest?.('#coc7e-luck-grid') ||
            e.target.closest?.('#coc7e-luck-roll-box')
        );
        const isSevenEModernLuckTextField = isSevenEModern && isLuckContext && !isFromLuckGrid;

        // For SAN text field in any 7e sheet, show help immediately (no menu)
        if (isSevenESanTextField) {
            e.preventDefault();
            e.stopPropagation();
            if (typeof showHelp === 'function') {
                showHelp('stat_SAN');
            }
            return;
        }

        // For Max SAN (maxSan) in any 7e sheet, show help only (no roll menu)
        if (isSevenE && helpKey === 'stat_MAXSAN') {
            e.preventDefault();
            e.stopPropagation();
            if (typeof showHelp === 'function') {
                showHelp('stat_MAXSAN');
            }
            return;
        }

        // For Luck text field in 7e-modern, show a simple help-only menu
        if (isSevenEModernLuckTextField) {
            const fieldHelpKey = helpKey || 'stat_Luck';
            const menu = document.createElement('div');
            menu.id = 'skill-stat-context-menu';
            menu.style.cssText = `
        position: fixed;
        left: ${e.clientX}px;
        top: ${e.clientY}px;
        background: #2d2d2d;
        color: #e0e0e0;
        border: 1px solid #555;
        border-radius: 4px;
        box-shadow: 2px 2px 8px rgba(0,0,0,0.4);
        z-index: 200001;
        min-width: 160px;
        font-size: 14px;
    `;

            const helpAvailable = hasHelpContent(fieldHelpKey);
            if (helpAvailable) {
                const helpOption = document.createElement('div');
                helpOption.textContent = '? Help';
                helpOption.style.cssText = 'padding: 8px 12px; cursor: pointer; color: #e0e0e0;';
                helpOption.onmouseover = () => helpOption.style.background = '#444';
                helpOption.onmouseout = () => helpOption.style.background = '';
                helpOption.onclick = function () {
                    menu.remove();
                    if (typeof showHelp === 'function') {
                        showHelp(fieldHelpKey);
                    }
                };
                menu.appendChild(helpOption);
            } else {
                const noHelp = document.createElement('div');
                noHelp.textContent = 'Help unavailable';
                noHelp.style.cssText = 'padding: 8px 12px; color: #aaa;';
                menu.appendChild(noHelp);
            }

            document.body.appendChild(menu);

            // Adjust position if menu goes off screen
            const rect = menu.getBoundingClientRect();
            if (rect.right > window.innerWidth) {
                menu.style.left = (window.innerWidth - rect.width - 10) + 'px';
            }
            if (rect.bottom > window.innerHeight) {
                menu.style.top = (window.innerHeight - rect.height - 10) + 'px';
            }

            // Close menu when clicking elsewhere
            const closeMenu = function (evt) {
                if (!menu.contains(evt.target)) {
                    menu.remove();
                    document.removeEventListener('click', closeMenu);
                }
            };
            setTimeout(() => document.addEventListener('click', closeMenu), 10);
            return;
        }

        // Track bonus/penalty dice (net value: positive = bonus, negative = penalty)
        let netDice = 0;

        // Create context menu
        const menu = document.createElement('div');
        menu.id = 'skill-stat-context-menu';
        menu.style.cssText = `
        position: fixed;
        left: ${e.clientX}px;
        top: ${e.clientY}px;
        background: #2d2d2d;
        color: #e0e0e0;
        border: 1px solid #555;
        border-radius: 4px;
        box-shadow: 2px 2px 8px rgba(0,0,0,0.4);
        z-index: 200001;
        min-width: 200px;
        font-size: 14px;
    `;

        // Calculate Hard and Extreme values
        const regularValue = parseInt(value) || 0;
        const hardValue = Math.floor(regularValue / 2);
        const extremeValue = Math.floor(regularValue / 5);

        // Format display name for the label
        const displayName = isSkill ?
            name.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) :
            name.toUpperCase();

        // === Menu Header - shows skill/stat name ===
        const menuHeader = document.createElement('div');
        menuHeader.style.cssText = `
            padding: 10px 12px;
            font-weight: bold;
            font-size: 15px;
            color: #fff;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            border-bottom: 1px solid #555;
            text-align: center;
            letter-spacing: 0.5px;
        `;
        menuHeader.textContent = displayName;
        menu.appendChild(menuHeader);

        // === Bonus/Penalty Dice Selector ===
        const diceSelector = document.createElement('div');
        diceSelector.style.cssText = `
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 12px;
        border-bottom: 1px solid #444;
        background: #383838;
    `;

        const minusBtn = document.createElement('button');
        minusBtn.textContent = '−';
        minusBtn.style.cssText = `
        width: 28px;
        height: 28px;
        font-size: 18px;
        font-weight: bold;
        background: #f44336;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
    `;
        minusBtn.title = 'Add Penalty Die';

        const diceDisplay = document.createElement('span');
        diceDisplay.style.cssText = 'font-size: 14px; font-weight: bold; min-width: 100px; text-align: center;';
        diceDisplay.textContent = 'Normal';

        const plusBtn = document.createElement('button');
        plusBtn.textContent = '+';
        plusBtn.style.cssText = `
        width: 28px;
        height: 28px;
        font-size: 18px;
        font-weight: bold;
        background: #4CAF50;
        color: white;
        border: none;
        border-radius: 4px;
        cursor: pointer;
    `;
        plusBtn.title = 'Add Bonus Die';

        const updateDiceDisplay = () => {
            if (netDice === 0) {
                diceDisplay.textContent = 'Normal';
                diceDisplay.style.color = '#e0e0e0';
            } else if (netDice > 0) {
                diceDisplay.textContent = `${netDice} Bonus`;
                diceDisplay.style.color = '#4CAF50';
            } else {
                diceDisplay.textContent = `${Math.abs(netDice)} Penalty`;
                diceDisplay.style.color = '#f44336';
            }
        };

        minusBtn.onclick = (evt) => {
            evt.stopPropagation();
            netDice--;
            updateDiceDisplay();
        };

        plusBtn.onclick = (evt) => {
            evt.stopPropagation();
            netDice++;
            updateDiceDisplay();
        };

        diceSelector.appendChild(minusBtn);
        diceSelector.appendChild(diceDisplay);
        diceSelector.appendChild(plusBtn);
        menu.appendChild(diceSelector);

        // === Roll function that handles bonus/penalty dice ===
        const performRoll = (targetValue, difficultyLevel) => {
            menu.remove();

            // Build the label
            let label = displayName;
            if (difficultyLevel === 'hard') label += ' (Hard)';
            else if (difficultyLevel === 'extreme') label += ' (Extreme)';

            if (netDice !== 0) {
                // Add bonus/penalty marker AND skill value to label for display detection
                // Format: "Label [+2B@50]" where 50 is the skill value
                if (netDice > 0) {
                    label += ` [+${netDice}B@${targetValue}]`;
                } else {
                    label += ` [-${Math.abs(netDice)}P@${targetValue}]`;
                }
                // Roll multiple d10s: |netDice| bonus/penalty dice + 1 standard tens + 1 units
                const totalDice = Math.abs(netDice) + 2;
                if (typeof window.rollDiceOnServer === 'function') {
                    window.rollDiceOnServer(`"${label}"${totalDice}d10`);
                }
            } else {
                // Normal roll on server - d100 vs target
                if (typeof window.rollDiceOnServer === 'function') {
                    window.rollDiceOnServer(`"${label}"${targetValue}`);
                }
            }
        };

        // Roll rows with dice icon (matches weapon menu)
        const makeRollRow = (label, value, difficulty, hasDivider = true) => {
            const row = document.createElement('div');
            row.style.cssText = `
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 8px 12px;
                cursor: pointer;
                ${hasDivider ? 'border-bottom: 1px solid #444;' : ''}
                color: #e0e0e0;
            `;
            const icon = document.createElement('span');
            icon.textContent = '🎲';
            icon.style.cssText = 'font-size: 15px;';
            const text = document.createElement('span');
            text.textContent = `${label} (${value})`;
            row.appendChild(icon);
            row.appendChild(text);
            row.onmouseover = () => row.style.background = '#444';
            row.onmouseout = () => row.style.background = '';
            row.onclick = () => performRoll(value, difficulty);
            return row;
        };

        menu.appendChild(makeRollRow(`Roll ${displayName}`, regularValue, 'regular'));
        menu.appendChild(makeRollRow(`${displayName} Hard`, hardValue, 'hard'));
        const extremeRow = makeRollRow(`${displayName} Extreme`, extremeValue, 'extreme', true);
        menu.appendChild(extremeRow);

        // === Modify Roll option ===
        const modifyRow = document.createElement('div');
        modifyRow.style.cssText = 'display: flex; align-items: center; gap: 8px; padding: 8px 12px; cursor: pointer; color: #e0e0e0;';
        const modIcon = document.createElement('span');
        modIcon.textContent = '\u270F\uFE0F';
        modIcon.style.cssText = 'font-size: 15px;';
        const modText = document.createElement('span');
        modText.textContent = 'Modify Roll...';
        modifyRow.appendChild(modIcon);
        modifyRow.appendChild(modText);
        modifyRow.onmouseover = () => modifyRow.style.background = '#444';
        modifyRow.onmouseout = () => modifyRow.style.background = '';
        modifyRow.onclick = (evt) => {
            evt.stopPropagation();
            menu.remove();
            showModifyRollPanel(displayName, regularValue, netDice);
        };
        menu.appendChild(modifyRow);

        // Add luck spend options for 7e systems (allows spending luck to improve previous roll)
        if (typeof window.addLuckSpendOptionsToMenu === 'function') {
            window.addLuckSpendOptionsToMenu(menu, modifyRow, () => menu.remove());
        }

        // Help option
        const helpAvailable = hasHelpContent(helpKey);
        if (helpAvailable) {
            const helpOption = document.createElement('div');
            helpOption.textContent = "? Help";
            helpOption.style.cssText = "padding: 8px 12px; cursor: pointer; color: #e0e0e0;";
            helpOption.onmouseover = () => helpOption.style.background = "#444";
            helpOption.onmouseout = () => helpOption.style.background = "";
            helpOption.onclick = function () {
                menu.remove();
                if (typeof showHelp === "function") {
                    showHelp(helpKey);
                }
            };
            menu.appendChild(helpOption);
        }

        // Add menu to document body (was missing - bug fix)
        document.body.appendChild(menu);

        // Adjust position if menu goes off screen
        const rect = menu.getBoundingClientRect();
        if (rect.right > window.innerWidth) {
            menu.style.left = (window.innerWidth - rect.width - 10) + 'px';
        }
        if (rect.bottom > window.innerHeight) {
            menu.style.top = (window.innerHeight - rect.height - 10) + 'px';
        }

        // Close menu when clicking elsewhere
        const closeMenu = function (evt) {
            if (!menu.contains(evt.target)) {
                menu.remove();
                document.removeEventListener('click', closeMenu);
            }
        };
        setTimeout(() => document.addEventListener('click', closeMenu), 10);
        return menu;
    }

    // === Modify Roll Panel ===
    function evalMathExpr(expr) {
        // Safely evaluate simple arithmetic: digits, +, -, *, /, (, ), spaces
        var clean = expr.replace(/\s/g, '');
        if (!/^[\d+\-*/().]+$/.test(clean) || clean === '') return NaN;
        try { return Function('"use strict"; return (' + clean + ')')(); } catch (e) { return NaN; }
    }

    function showModifyRollPanel(skillName, baseValue, bonusPenalty) {
        var existing = document.getElementById('modify-roll-panel');
        if (existing) existing.remove();

        var overlay = document.createElement('div');
        overlay.id = 'modify-roll-panel';
        overlay.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.5);z-index:200002;display:flex;justify-content:center;align-items:center;';

        var panel = document.createElement('div');
        panel.style.cssText = 'background:#2d2d2d;color:#e0e0e0;border:1px solid #555;border-radius:8px;box-shadow:0 8px 32px rgba(0,0,0,0.6);padding:14px 16px;min-width:280px;';

        var label = document.createElement('div');
        label.style.cssText = 'font-size:13px;color:#aaa;margin-bottom:6px;';
        label.textContent = skillName + ' — edit and press Enter to roll:';
        panel.appendChild(label);

        var row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:8px;align-items:center;';

        var input = document.createElement('input');
        input.type = 'text';
        input.value = String(baseValue);
        input.style.cssText = 'flex:1;padding:8px 10px;border:2px solid #555;border-radius:6px;font-size:18px;font-weight:bold;background:#1a1a1a;color:#fff;text-align:center;outline:none;font-family:monospace;';
        input.addEventListener('focus', function() { input.style.borderColor = '#667eea'; });
        input.addEventListener('blur', function() { input.style.borderColor = '#555'; });

        var resultSpan = document.createElement('span');
        resultSpan.style.cssText = 'font-size:18px;font-weight:bold;min-width:40px;text-align:center;';
        resultSpan.textContent = '= ' + baseValue;

        function updatePreview() {
            var val = evalMathExpr(input.value);
            if (isNaN(val)) {
                resultSpan.textContent = '= ?';
                resultSpan.style.color = '#888';
            } else {
                var r = Math.max(0, Math.round(val));
                resultSpan.textContent = '= ' + r;
                resultSpan.style.color = r > baseValue ? '#4CAF50' : r < baseValue ? '#f44336' : '#e0e0e0';
            }
        }
        input.addEventListener('input', updatePreview);

        row.appendChild(input);
        row.appendChild(resultSpan);
        panel.appendChild(row);

        function doRoll() {
            var val = evalMathExpr(input.value);
            if (isNaN(val)) return;
            var finalValue = Math.max(0, Math.round(val));
            var expr = input.value.trim();
            overlay.remove();
            document.removeEventListener('keydown', handleKey);

            var rollLabel = skillName;
            if (expr !== String(baseValue)) {
                rollLabel += ' [' + expr + '=' + finalValue + ']';
            }

            if (bonusPenalty !== 0) {
                if (bonusPenalty > 0) {
                    rollLabel += ' [+' + bonusPenalty + 'B@' + finalValue + ']';
                } else {
                    rollLabel += ' [-' + Math.abs(bonusPenalty) + 'P@' + finalValue + ']';
                }
                var totalDice = Math.abs(bonusPenalty) + 2;
                if (typeof window.rollDiceOnServer === 'function') {
                    window.rollDiceOnServer('"' + rollLabel + '"' + totalDice + 'd10');
                }
            } else {
                if (typeof window.rollDiceOnServer === 'function') {
                    window.rollDiceOnServer('"' + rollLabel + '"' + finalValue);
                }
            }
        }

        var rollBtn = document.createElement('button');
        rollBtn.textContent = '\uD83C\uDFB2 Roll';
        rollBtn.style.cssText = 'padding:8px 16px;border:none;border-radius:6px;font-size:14px;font-weight:bold;cursor:pointer;background:linear-gradient(135deg,#667eea 0%,#764ba2 100%);color:#fff;margin-left:6px;';
        rollBtn.onclick = doRoll;
        row.appendChild(rollBtn);

        overlay.appendChild(panel);
        document.body.appendChild(overlay);

        setTimeout(function() { input.focus(); input.select(); }, 50);

        overlay.addEventListener('click', function(e) {
            if (e.target === overlay) { overlay.remove(); document.removeEventListener('keydown', handleKey); }
        });

        var handleKey = function(e) {
            if (e.key === 'Escape') {
                e.preventDefault(); e.stopPropagation();
                document.removeEventListener('keydown', handleKey);
                overlay.remove();
            } else if (e.key === 'Enter') {
                e.preventDefault(); e.stopPropagation();
                doRoll();
            }
        };
        document.addEventListener('keydown', handleKey);
    }

    // Helper to identify current active system based on body classes
    function getActiveSystemId() {
        const body = document.body;
        if (!body) return 'unknown';
        if (body.classList.contains('system-coc-7e-modern')) return 'coc-7e-modern';
        if (body.classList.contains('system-coc-7e-1920')) return 'coc-7e-1920';
        if (body.classList.contains('system-coc-7e')) return 'coc-7e';
        if (body.classList.contains('system-coc-1990s')) return 'coc-1990s';
        if (body.classList.contains('system-cthulhu-now')) return 'cthulhu-now';
        if (body.classList.contains('system-coc-4e') || body.classList.contains('system-coc4e')) return 'coc-4e';
        return 'unknown';
    }

    // Treat 7e Modern as 7e for context menu logic
    function isSevenE() {
        const body = document.body;
        if (!body) return false;
        return body.classList.contains('system-coc-7e') ||
            body.classList.contains('system-coc-7e-modern') ||
            body.classList.contains('system-coc-7e-1920');
    }

    /**
     * Get current sanity value from the sanity checkboxes (7E)
     * In 7E, current sanity is tracked by checkboxes (sanity_0 to sanity_99)
     * The value is the highest checked checkbox
     * @returns {number} Current sanity value from checkboxes, or 0 if none checked
     */
    function getSanityFromCheckboxes() {
        // Find the highest checked sanity checkbox
        for (let i = 99; i >= 0; i--) {
            const checkbox = document.getElementById(`sanity_${i}`);
            if (checkbox && checkbox.checked) {
                return i;
            }
        }
        return 0;
    }

    // Stat help system - right click or Ctrl+F1 on stat fields
    function setupStatHelp() {
        const statFields = ['str', 'con', 'siz', 'int', 'dex', 'app', 'pow', 'edu', 'san', 'idea', 'luck', 'know', 'damageBonus', 'occupation', 'nationality', 'residence'];

        // Stats that can be rolled
        const rollableStats = ['str', 'con', 'siz', 'int', 'dex', 'app', 'pow', 'edu'];
        // Derived stats that can be rolled directly (not multiplied)
        const derivedRollableStats = ['idea', 'luck', 'know', 'san'];

        statFields.forEach(statId => {
            const field = document.getElementById(statId);
            if (field) {
                // Remove old handlers to guarantee a single, current-system handler
                if (field.__statContextHandler) {
                    field.removeEventListener('contextmenu', field.__statContextHandler);
                }
                if (field.__statHelpKeydown) {
                    field.removeEventListener('keydown', field.__statHelpKeydown);
                }

                // Right click - show context menu with roll options
                field.__statContextHandler = (e) => {
                    const is7e = isSevenE();
                    const is4e = document.body.classList.contains('system-coc-4e');
                    const isNow = document.body.classList.contains('system-cthulhu-now');
                    const is1990s = document.body.classList.contains('system-coc-1990s');
                    const is1890s = document.body.classList.contains('system-coc-5e-1890s');
                    const is1920s = document.body.classList.contains('system-coc-5e-1920s');
                    const isRollable = rollableStats.includes(statId);
                    const isDerivedRollable = derivedRollableStats.includes(statId);

                    if (statId === 'damageBonus') {
                        // Special handling for Damage Bonus - show damage roll menu
                        const dbValue = field.value?.trim();
                        if (dbValue && dbValue.toLowerCase() !== 'none' && dbValue !== '') {
                            showDamageContextMenu(e, 'Damage Bonus', dbValue);
                        } else {
                            e.preventDefault();
                            showHelp('stat_DAMAGEBONUS');
                        }
                    } else if (is7e && statId === 'san') {
                        // 7E SAN: No roll from text field - use sanity checkboxes instead
                        // Show help only - rolling is done from the checkbox grid
                        e.preventDefault();
                        e.stopPropagation();
                        e.stopImmediatePropagation();
                        showHelp('stat_SAN');
                        return;
                    } else if (is7e && isRollable) {
                        // Show full context menu with Regular/Hard/Extreme for 7e characteristic stats
                        const statValue = parseInt(field.value) || 0;
                        showSkillStatContextMenu(e, statId, statValue, 'stat_' + statId.toUpperCase(), false);
                    } else if ((is4e || isNow || is1990s || is1890s || is1920s) && isRollable) {
                        // Show stat roll menu for 4e, Cthulhu Now, 1990s, 1890s, and 1920s characteristic stats
                        // This respects house rules (D100 vs D20 mode)
                        const statValue = parseInt(field.value) || 0;
                        showSimpleStatContextMenu(e, statId, statValue, 'stat_' + statId.toUpperCase());
                    } else if ((is4e || isNow || is1990s || is1890s || is1920s) && isDerivedRollable) {
                        // Show simple roll menu for derived stats (Idea, Luck, Know, SAN)
                        const statValue = parseInt(field.value) || 0;
                        showSimpleSkillContextMenu(e, statId, statValue, 'stat_' + statId.toUpperCase(), false);
                    } else {
                        // Show help only for non-rollable stats
                        e.preventDefault();
                        showHelp('stat_' + statId.toUpperCase());
                    }
                };
                field.addEventListener('contextmenu', field.__statContextHandler);

                // Ctrl+F1 to show help when field is focused
                field.__statHelpKeydown = (e) => {
                    if (e.ctrlKey && e.key === 'F1') {
                        e.preventDefault();
                        showHelp('stat_' + statId.toUpperCase());
                    }
                };
                field.addEventListener('keydown', field.__statHelpKeydown);
            }
        });

        // Fallback delegated listener (capture) to guarantee 7e stat context menu shows even if field listeners are missing
        document.addEventListener('contextmenu', (e) => {
            if (!isSevenE()) return;
            const input = e.target.closest && e.target.closest('input');
            if (!input || !input.id) return;
            const statIdLower = input.id.toLowerCase();
            if (!['str', 'con', 'siz', 'int', 'dex', 'app', 'pow', 'edu', 'san', 'idea', 'luck', 'know'].includes(statIdLower)) return;

            e.preventDefault();
            e.stopImmediatePropagation();

            // For SAN in 7E, show help only - no roll from text field
            // Rolling is done from the sanity checkbox grid instead
            if (statIdLower === 'san') {
                showHelp('stat_SAN');
                return;
            }

            // Other stats show roll menu
            const statValue = parseInt(input.value) || 0;
            const displayName = statIdLower.toUpperCase();
            showSkillStatContextMenu(e, displayName, statValue, 'stat_' + statIdLower.toUpperCase(), false);
        }, true);

        // Fallback delegated listener (capture) for 7e skills to force weapon-style menu
        document.addEventListener('contextmenu', (e) => {
            if (!isSevenE()) return;
            const input = e.target.closest && e.target.closest('input.skill-field');
            if (!input || !input.id || !input.id.startsWith('skill_')) return;

            e.preventDefault();
            e.stopPropagation();

            const skillId = input.id.replace('skill_', '');
            const helpKey = 'skill_' + skillId.toLowerCase();
            const skillValue = parseInt(input.value) || getSkillBaseValue(skillId) || 0;

            // Custom skill name handling
            let displayName = skillId.toLowerCase();
            const customMatch = input.id.match(/skill_custom(\d+)$/);
            if (customMatch) {
                const num = customMatch[1];
                const nameField = document.getElementById(`skill_custom${num}_name`);
                if (nameField && nameField.value && nameField.value.trim()) {
                    displayName = nameField.value.trim();
                }
            }

            // Art/Craft type handling
            if (input.id === 'skill_artCraft' && (document.body.classList.contains('system-coc-1990s') || document.body.classList.contains('system-coc-5e-1890s'))) {
                const typeField = document.getElementById('skill_artCraft_type');
                const artType = typeField && typeField.value ? typeField.value.trim() : '';
                displayName = artType ? 'Art ' + artType : 'Art';
            }

            showSkillStatContextMenu(e, displayName, skillValue, helpKey, true);
        }, true);

        // Add help to MP checkbox grid
        const allMpCheckboxes = document.querySelectorAll('input[type="checkbox"][id^="mp_"]');
        allMpCheckboxes.forEach(cb => {
            cb.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                showHelp('stat_magicPoints');
            });
        });

        // Add help to HP checkbox grid
        const allHpCheckboxes = document.querySelectorAll('input[type="checkbox"][id^="hp_"]');
        allHpCheckboxes.forEach(cb => {
            cb.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                showHelp('stat_hitPoints');
            });
        });

        // Add help to SAN checkbox grid
        const allSanCheckboxes = document.querySelectorAll('input[type="checkbox"][id^="san_"]');
        allSanCheckboxes.forEach(cb => {
            cb.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                showHelp('stat_SAN');
            });
        });
        // Add help to 1990s sanity checkbox grid (sanity_0-99)
        const allSanityCheckboxes = document.querySelectorAll('input[type="checkbox"][id^="sanity_"]');
        allSanityCheckboxes.forEach(cb => {
            cb.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                showHelp('stat_SAN');
            });
        });


        // Delegated handler for MP checkboxes (works for dynamically loaded 1990s HTML)
        document.addEventListener('contextmenu', (e) => {
            if (e.target.type === 'checkbox' && e.target.id && e.target.id.startsWith('mp_')) {
                e.preventDefault();
                showHelp('stat_magicPoints');
            }
        });
        // Fallback delegation for 1990s stat fields (STR, DEX, etc.) to ensure context menu appears
        // Some 1990s layouts replace inputs dynamically; this keeps right-click working
        const statFieldSet = new Set(statFields);
        document.addEventListener('contextmenu', (e) => {
            // Skip for 7E systems - they have their own handler with checkbox support
            if (isSevenE()) return;

            // Fallback handler active
            // Some 1990s overlays wrap the inputs; search up to the nearest input with a matching id
            const input = e.target.closest && e.target.closest('input');
            if (!input || !input.id) return;
            const statIdLower = input.id.toLowerCase();
            if (!statFieldSet.has(statIdLower)) return;

            const isRollable = rollableStats.includes(statIdLower);
            const isDerivedRollable = derivedRollableStats.includes(statIdLower);

            if (isRollable) {
                e.preventDefault();
                const statValue = parseInt(input.value) || 0;
                showSimpleStatContextMenu(e, statIdLower, statValue, 'stat_' + statIdLower.toUpperCase());
            } else if (isDerivedRollable) {
                e.preventDefault();
                const statValue = parseInt(input.value) || 0;
                showSimpleSkillContextMenu(e, statIdLower, statValue, 'stat_' + statIdLower.toUpperCase(), false);
            }
        }, true);

        // Add help/roll menu to all skill fields (skill_*), resetting handlers each time
        // Include both .skill-field (legacy) and .sheet-field (5e-1920s generated)
        const allSkillFields = document.querySelectorAll('input[id^="skill_"].skill-field, input[id^="skill_"].sheet-field');
        allSkillFields.forEach(field => {
            // Remove old handlers to avoid stale system logic
            if (field.__skillContextHandler) {
                field.removeEventListener('contextmenu', field.__skillContextHandler);
            }
            if (field.__skillHelpKeydown) {
                field.removeEventListener('keydown', field.__skillHelpKeydown);
            }

            const helpKey = 'skill_' + field.id.replace('skill_', '').toLowerCase();

            field.__skillContextHandler = (e) => {
                const is7e = isSevenE();
                const is4e = document.body.classList.contains('system-coc-4e');
                const isNow = document.body.classList.contains('system-cthulhu-now');
                const is1990s = document.body.classList.contains('system-coc-1990s');
                const is1890s = document.body.classList.contains('system-coc-5e-1890s');
                const is1920s = document.body.classList.contains('system-coc-5e-1920s');
                const isReadOnly = field.readOnly || field.disabled;

                // Use entered value, or fall back to base chance if empty (preserve 0 as valid)
                const skillIdForLookup = field.id.replace('skill_', '');
                const enteredVal = parseInt(field.value);
                let baseVal = getSkillBaseValue(skillIdForLookup);

                // If getSkillBaseValue returned 0 and the field is empty, try getting base chance from ruleset directly
                // This is a fallback in case getSkillBaseValue didn't work properly
                if ((baseVal === 0 || baseVal === null || baseVal === undefined) && (!field.value || field.value.trim() === '')) {
                    // Ensure ruleset is initialized (lazy initialization)
                    const is1920s = document.body.classList.contains('system-coc-5e-1920s');
                    if (!window.ruleset && is1920s && window.CoC5e1920sRuleset) {
                        window.ruleset = new window.CoC5e1920sRuleset();
                    } else if (!window.ruleset && is1890s && window.CoC5e1890sRuleset) {
                        window.ruleset = new window.CoC5e1890sRuleset();
                    } else if (!window.ruleset && is4e && window.CoC4eRuleset) {
                        window.ruleset = new window.CoC4eRuleset();
                    }

                    if (window.ruleset && typeof window.ruleset.getSkillBaseChance === 'function') {
                        // Try various name formats to match the skill
                        const skillNameVariants = [
                            skillIdForLookup, // e.g., 'accounting'
                            skillIdForLookup.charAt(0).toUpperCase() + skillIdForLookup.slice(1), // e.g., 'Accounting'
                            skillIdForLookup.replace(/([A-Z])/g, ' $1').trim().split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' '), // e.g., 'electricalRepair' -> 'Electrical Repair'
                        ];

                        for (const variant of skillNameVariants) {
                            const chanceFromRuleset = window.ruleset.getSkillBaseChance(variant);
                            // Accept any valid value including 0 (some skills legitimately have 0% base)
                            if (chanceFromRuleset !== undefined && chanceFromRuleset !== null) {
                                if (typeof chanceFromRuleset === 'number') {
                                    baseVal = chanceFromRuleset;
                                } else if (typeof chanceFromRuleset === 'string') {
                                    // Handle special cases like 'DEX*2' or 'EDU*5'
                                    if (chanceFromRuleset.includes('*')) {
                                        const parts = chanceFromRuleset.split('*');
                                        const charId = parts[0].trim().toLowerCase();
                                        const multiplier = parseInt(parts[1]);
                                        const charField = document.getElementById(charId);
                                        if (charField && charField.value) {
                                            baseVal = parseInt(charField.value) * multiplier || 0;
                                        }
                                    } else {
                                        baseVal = parseInt(chanceFromRuleset) || 0;
                                    }
                                }
                                break;
                            }
                        }
                    }
                }

                const skillValue = Number.isNaN(enteredVal) ? (Number.isNaN(baseVal) ? 0 : baseVal) : enteredVal;

                // Special handling for Art/Craft in 1990s - include the type
                let displayName = field.id.replace('skill_', '').toLowerCase();
                if (is1990s && field.id === 'skill_artCraft') {
                    const typeField = document.getElementById('skill_artCraft_type');
                    const artType = typeField && typeField.value ? typeField.value.trim() : '';
                    displayName = artType ? 'Art ' + artType : 'Art';
                }

                // Special handling for custom skills - use the entered name
                const customMatch = field.id.match(/skill_custom(\d+)$/);
                if (customMatch) {
                    const num = customMatch[1];
                    const nameField = document.getElementById('skill_custom' + num + '_name');
                    if (nameField && nameField.value && nameField.value.trim()) {
                        displayName = nameField.value.trim();
                    }
                }

                // Special handling for Pilot - include the specialization
                if (is4e && field.id === 'skill_pilot') {
                    const typeField = document.getElementById('skill_pilot_type');
                    const pilotType = typeField && typeField.value ? typeField.value.trim() : '';
                    displayName = pilotType ? 'Pilot (' + pilotType + ')' : 'Pilot';
                }

                // Special handling for Drive - include the specialization
                if (is4e && field.id === 'skill_drive') {
                    const typeField = document.getElementById('skill_drive_type');
                    const driveType = typeField && typeField.value ? typeField.value.trim() : '';
                    displayName = driveType ? 'Drive (' + driveType + ')' : 'Drive';
                }

                // Special handling for Read/Write 1-3 - include the language
                if (is4e && /skill_readWrite[123]/.test(field.id)) {
                    const match = field.id.match(/skill_readWrite(\d+)/);
                    if (match) {
                        const num = match[1];
                        const typeField = document.getElementById('skill_readWrite' + num + '_type');
                        const language = typeField && typeField.value ? typeField.value.trim() : '';
                        displayName = language ? 'Read/Write (' + language + ')' : 'Read/Write';
                    }
                }

                // Special handling for Speak 1-2 - include the language
                if (is4e && /skill_speak[12]/.test(field.id)) {
                    const match = field.id.match(/skill_speak(\d+)/);
                    if (match) {
                        const num = match[1];
                        const typeField = document.getElementById('skill_speak' + num + '_type');
                        const language = typeField && typeField.value ? typeField.value.trim() : '';
                        displayName = language ? 'Speak (' + language + ')' : 'Speak';
                    }
                }

                if (is7e && !isReadOnly) {
                    showSkillStatContextMenu(e, displayName, skillValue, helpKey, true);
                } else if ((is4e || isNow || is1990s || is1890s || is1920s) && !isReadOnly) {
                    // Check if difficulty modifiers are enabled for 1990s/1890s/1920s
                    const houseRules = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};
                    const use1990sDifficulty = (is1990s || is1890s || is1920s) && houseRules.difficultyModifiers1990s === true;

                    if (use1990sDifficulty && typeof window.showStatContextMenu === 'function') {
                        // Use the full context menu with difficulty options
                        window.showStatContextMenu(e, field.id, skillValue, helpKey, displayName);
                    } else {
                        showSimpleSkillContextMenu(e, displayName, skillValue, helpKey, true);
                    }
                } else {
                    e.preventDefault();
                    showHelp(helpKey);
                }
            };
            // Use capture to ensure we see the event even if bubbling is stopped elsewhere
            field.addEventListener('contextmenu', field.__skillContextHandler, { capture: true });

            // Ctrl+F1 to show help when field is focused
            field.__skillHelpKeydown = (e) => {
                if (e.ctrlKey && e.key === 'F1') {
                    e.preventDefault();
                    showHelp(helpKey);
                }
            };
            field.addEventListener('keydown', field.__skillHelpKeydown);
        });

        // Fallback delegated listener (capture) to ensure right-click works even if other handlers block it (7e/7e-modern)
        document.addEventListener('contextmenu', (e) => {
            const is7e = isSevenE();
            if (!is7e) return;

            const input = e.target.closest && e.target.closest('input.skill-field');
            if (!input || !input.id || !input.id.startsWith('skill_')) return;

            // Prevent default browser menu and stop further handling
            e.preventDefault();
            e.stopPropagation();

            const helpKey = 'skill_' + input.id.replace('skill_', '').toLowerCase();
            const skillIdForLookup = input.id.replace('skill_', '');
            const skillValue = parseInt(input.value) || getSkillBaseValue(skillIdForLookup) || 0;

            let displayName = input.id.replace('skill_', '').toLowerCase();
            const customMatch = input.id.match(/skill_custom(\d+)$/);
            if (customMatch) {
                const num = customMatch[1];
                const nameField = document.getElementById('skill_custom' + num + '_name');
                if (nameField && nameField.value && nameField.value.trim()) {
                    displayName = nameField.value.trim();
                }
            }

            showSkillStatContextMenu(e, displayName, skillValue, helpKey, true);
        }, true);

        // Fallback delegated listener for 5e-1920s/1890s/1990s skills with sheet-field class (dynamically generated)
        document.addEventListener('contextmenu', (e) => {
            const is1990s = document.body.classList.contains('system-coc-1990s');
            const is1890s = document.body.classList.contains('system-coc-5e-1890s');
            const is1920s = document.body.classList.contains('system-coc-5e-1920s');
            const is4e = document.body.classList.contains('system-coc-4e');
            const isNow = document.body.classList.contains('system-cthulhu-now');

            if (!is1990s && !is1890s && !is1920s && !is4e && !isNow) return;

            const input = e.target.closest && e.target.closest('input.sheet-field[id^="skill_"]');
            if (!input || !input.id || !input.id.startsWith('skill_')) return;

            // Prevent default browser menu and stop further handling
            e.preventDefault();
            e.stopPropagation();

            const helpKey = 'skill_' + input.id.replace('skill_', '').toLowerCase();
            const skillIdForLookup = input.id.replace('skill_', '');
            const skillValue = parseInt(input.value) || getSkillBaseValue(skillIdForLookup) || 0;

            let displayName = input.id.replace('skill_', '').toLowerCase();
            // Capitalize first letter
            displayName = displayName.charAt(0).toUpperCase() + displayName.slice(1);

            const customMatch = input.id.match(/skill_custom(\d+)$/);
            if (customMatch) {
                const num = customMatch[1];
                const nameField = document.getElementById('skill_custom' + num + '_name');
                if (nameField && nameField.value && nameField.value.trim()) {
                    displayName = nameField.value.trim();
                }
            }

            // Check if difficulty modifiers are enabled
            const houseRules = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};
            const use1990sDifficulty = (is1990s || is1890s || is1920s) && houseRules.difficultyModifiers1990s === true;

            if (use1990sDifficulty && typeof window.showStatContextMenu === 'function') {
                // Use the full context menu with difficulty options
                window.showStatContextMenu(e, input.id, skillValue, helpKey, displayName);
            } else {
                showSimpleSkillContextMenu(e, displayName, skillValue, helpKey, true);
            }
        }, true);

        // Add right-click context menu to skill half/fifth fields (7e)
        const skillHalfFifthFields = document.querySelectorAll('input[id$="_half"], input[id$="_fifth"]');
        skillHalfFifthFields.forEach(field => {
            // Skip weapon fields (handled separately)
            if (field.id.startsWith('weapon') || field.id.startsWith('modern_weapon')) return;

            field.addEventListener('contextmenu', (e) => {
                // Check for all 7e variants
                const is7e = document.body.classList.contains('system-coc-7e') ||
                    document.body.classList.contains('system-coc-7e-1920') ||
                    document.body.classList.contains('system-coc-7e-modern');
                if (!is7e) return;

                e.preventDefault();
                e.stopPropagation();

                // Extract base ID and determine divisor
                const isHalf = field.id.endsWith('_half');
                const baseId = field.id.replace(/_(half|fifth)$/, '');
                const baseField = document.getElementById(baseId);
                const divisor = isHalf ? 2 : 5;

                // Determine if this is a skill or stat field
                const isSkill = baseId.startsWith('skill_');
                const statIds = ['str', 'dex', 'con', 'int', 'pow', 'siz', 'app', 'edu'];
                const isStat = statIds.includes(baseId.toLowerCase());

                // Get display name
                let displayName;
                if (isSkill) {
                    displayName = baseId.replace('skill_', '').replace(/_/g, ' ');
                    displayName = displayName.charAt(0).toUpperCase() + displayName.slice(1);
                    // Fighting should display as Brawling
                    if (baseId === 'skill_fighting' || baseId === 'skill_fighting_dup') {
                        displayName = 'Brawling';
                    }
                } else {
                    displayName = baseId.toUpperCase();
                }

                // Get value: use field value, or calculate from base value / base chance
                let value = parseInt(field.value) || 0;
                if (value <= 0) {
                    let baseVal = parseInt(baseField?.value) || 0;
                    // For skills, also try base chance if field is empty
                    // Pass skill ID without prefix - getSkillBaseValue handles camelCase
                    if (baseVal <= 0 && isSkill) {
                        const skillIdForLookup = baseId.replace('skill_', '');
                        baseVal = getSkillBaseValue(skillIdForLookup) || 0;
                    }
                    value = Math.floor(baseVal / divisor);
                }

                const suffix = isHalf ? ' (Hard)' : ' (Extreme)';
                const fullName = displayName + suffix;
                const helpKey = isSkill ? 'skill_' + baseId.replace('skill_', '') : 'stat_' + baseId.toUpperCase();

                showSkillStatContextMenu(e, fullName, value, helpKey, isSkill);
            });
        });

        // Add XP help to all skill checkboxes (check_*) except status checkboxes
        // Status checkboxes: MoveP1, MoveM1, MajorWound, Dying, Unconscious, TempInsane, IndefInsane
        // Include both .skill-checkbox (legacy) and .sheet-checkbox (5e-1920s generated)
        const statusCheckboxIds = ['check_MoveP1', 'check_MoveM1', 'check_MajorWound', 'check_Dying', 'check_Unconscious', 'check_TempInsane', 'check_IndefInsane'];
        const allSkillCheckboxes = document.querySelectorAll('input[type="checkbox"][id^="check_"].skill-checkbox, input[type="checkbox"][id^="check_"].sheet-checkbox');
        allSkillCheckboxes.forEach(checkbox => {
            // Skip status checkboxes - they have their own help
            if (statusCheckboxIds.includes(checkbox.id)) return;
            checkbox.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                showHelp('stat_XP');
            });
        });

        // Add right-click help for status checkboxes (only those that should keep a menu)
        // Move +/- and Major/Temp/Indef Insanity get no context menu
        const statusHelpMap = {
            'check_Dying': 'stat_Dying',
            'check_Unconscious': 'stat_Unconscious'
        };

        Object.entries(statusHelpMap).forEach(([checkboxId, helpTopic]) => {
            const checkbox = document.getElementById(checkboxId);
            if (checkbox) {
                checkbox.addEventListener('contextmenu', (e) => {
                    e.preventDefault();
                    showHelp(helpTopic);
                });
            }
        });

        // Explicitly disable custom context menu on status boxes that should have none
        ['check_MoveP1', 'check_MoveM1', 'check_MajorWound', 'check_TempInsane', 'check_IndefInsane'].forEach(id => {
            const checkbox = document.getElementById(id);
            if (checkbox) {
                checkbox.addEventListener('contextmenu', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                });
            }
        });

        // Add explicit help for Max SAN fields
        const maxSanField = document.getElementById('maxSan');
        if (maxSanField) {
            maxSanField.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                showHelp('stat_MAXSAN');
            });
        }

        // Ensure SAN field shows help on right-click (mirror 7e-1920 behavior)
        const sanField = document.getElementById('san');
        if (sanField) {
            sanField.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                showHelp('stat_SAN');
            }, { capture: true });
        }
    }

    // Flag to indicate history loading state - Default to TRUE to block polling until history loads
    window.isHistoryLoading = true;

    // Load roll history from server on page load (Protocol: Reset -> Fetch -> Poll)
    // This ensures we re-sync server history on reload before long-polling for new rolls.
    window.loadRollHistory = async function () {
        if (historyLoadInProgress) {
            return Promise.resolve();
        }
        historyLoadInProgress = true;

        // Block other polling
        window.isHistoryLoading = true;

        // Only run if we have the necessary globals
        if (typeof window.getPlayerName !== 'function' || typeof window.getDiceServerURL !== 'function') {
            window.isHistoryLoading = false;
            historyLoadInProgress = false;
            return Promise.resolve();
        }

        const serverURL = window.getDiceServerURL();
        const diceSystem = window.getDiceSystem();
        const browserTag = window.getBrowserTag();
        // Use global isKeeperMode() which checks both port AND GM login status
        const keeperMode = typeof window.isKeeperMode === 'function' ? window.isKeeperMode() : false;

        let playerName = '';

        const onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';

        if (keeperMode) {
            // Check if logged in (session-based auth)
            const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : true;
            if (!isLoggedIn) {
                window.isHistoryLoading = false;
                historyLoadInProgress = false;
                // Still start polling even when not logged in (only if WS not handling messaging)
                if (!(window.TSimWebSocket && window.TSimWebSocket.isConnected())) {
                    if (typeof window.startKeeperRollPolling === 'function') {
                        window.startKeeperRollPolling();
                    }
                }
                return Promise.resolve(); // Resolve gracefully, don't throw
            }
            // 'SL' is ONLY the identity on port xxx82.
            // GM on the player port uses their own player name — the server knows
            // them by their session cookie, not by the name 'SL'.
            playerName = onKeeperPort ? 'SL' : (window.getPlayerName ? window.getPlayerName() : '');
        } else {
            // Name should already be set by loadCharacter() in storage.js
            playerName = window.getPlayerName();

            // If still default, we can't load history for a specific character yet
            if (!playerName || playerName === 'Investigator' || playerName === 'Player') {
                // Keep blocking until a valid name is loaded, but retry until it appears.
                scheduleRollHistoryRetry();
                historyLoadInProgress = false;
                return Promise.resolve();
            }
        }

        try {
            clearRollHistoryRetry();

            // Step 1: Reset roll counter via WebSocket (replaces HTTP kom=R)
            // Guard this per identity (name/system/browserTag) so reload + name/system changes
            // always get a fresh reset/fetch cycle, while duplicate startup calls are suppressed.
            // 'SL' only for port xxx82. GM on player port uses own player name.
            const onKeeperPort = typeof window.isTsimGmPort === 'function'
                ? window.isTsimGmPort(window.location.port)
                : window.location.port === '8082' || window.location.port === '18082';
            const resetScopeKey = `${onKeeperPort ? 'SL' : playerName}|${diceSystem}|${browserTag}`;
            if (window.komRResetScopeKey !== resetScopeKey) {
                try {
                    if (window.TSimWebSocket) {
                        window.TSimWebSocket.reset();
                    }
                    window.komRCalledThisSession = true; // legacy flag (kept for compatibility)
                    window.komRResetScopeKey = resetScopeKey;
                } catch (ignore) { }
            } else {
                // reset already called for this identity in this runtime
            }


            // Step 2: Fetch roll history via WebSocket (replaces kom=T)
            // After reset, server returns all stored rolls
            try {
                if (window.TSimWebSocket && window.TSimWebSocket.isConnected()) {
                    // 'SL' and pid:9999 only for port xxx82. GM on player port uses own player identity.
                    const resultText = await window.TSimWebSocket.history({
                        navn: onKeeperPort ? 'SL' : playerName,
                        pid: onKeeperPort ? 9999 : undefined
                    });
                    if (resultText && resultText !== 'OK' && resultText.trim() !== '') {
                        // RPmain.js AddLog2 pattern: save raw dice lines to localStorage
                        // Clear old srvlog first to prevent duplicates on each reload
                        try {
                            var oc = parseInt(appStorage.getItem('coc_srvlog_c') || '0');
                            for (var ri = 1; ri <= oc; ri++) appStorage.removeItem('coc_srvlog_' + ri);
                            var rawLines = resultText.split('\n');
                            var nc = 0;
                            for (var si = 0; si < rawLines.length; si++) {
                                var rl = rawLines[si];
                                if (!rl || rl.trim() === '' || rl === 'OK') continue;
                                var t = rl.trim();
                                // Skip non-dice message types (bulky sync data)
                                if (t.startsWith('HANDOUT') || t.startsWith('SHEET_SYNC') ||
                                    t.startsWith('HOUSE_RULES:') || t.startsWith('WALLPAPER_SUGGEST:')) continue;
                                nc++;
                                appStorage.setItem('coc_srvlog_' + nc, rl);
                            }
                            appStorage.setItem('coc_srvlog_c', nc.toString());
                        } catch(e) {}
                        // Process history - true = history mode (suppresses popups)
                        if (typeof window.processServerResponse === 'function') {
                            window.processServerResponse(resultText, true);
                        }
                    }
                }
            } catch (e) {
                // Ignore errors during history load
            }

            // After server history processing, force-refresh both history UIs
            restorePlayerRollsFromHistory();
            if (typeof window.refreshDiceLogDisplay === 'function') {
                window.refreshDiceLogDisplay();
            }

            // Mark history as loaded (prevents loginStateChanged from re-triggering)
            historyLoadedOnce = true;

            // Step 3: Unblock history loading flag, start HTTP polling only if WS is not connected
            window.isHistoryLoading = false;

            // WebSocket handles all message delivery — HTTP polling only needed as WS fallback
            if (!(window.TSimWebSocket && window.TSimWebSocket.isConnected())) {
                if (keeperMode && typeof window.startKeeperRollPolling === 'function') {
                    window.startKeeperRollPolling();
                }
                if (!keeperMode && window.networkManager && typeof window.networkManager.restartPolling === 'function') {
                    window.networkManager.restartPolling();
                }
            }

            // Step 4 removed: core PWA no longer sends ONLINE rolls by default.
            // Polling/session state is handled above; hosted apps may announce themselves separately.

        } catch (error) {
            window.isHistoryLoading = false; // Ensure unblock on error
            // Start HTTP polling only if WebSocket is not connected
            if (!(window.TSimWebSocket && window.TSimWebSocket.isConnected())) {
                if (keeperMode && typeof window.startKeeperRollPolling === 'function') {
                    window.startKeeperRollPolling();
                }
                if (!keeperMode && window.networkManager && typeof window.networkManager.restartPolling === 'function') {
                    window.networkManager.restartPolling();
                }
            }
            // Don't throw - just resolve gracefully to avoid uncaught promise rejection
        } finally {
            historyLoadInProgress = false;
        }
        // Finally block removed - explicit handling above
    };

    // Initialize stat help after DOM is loaded
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', setupStatHelp);
    } else {
        setupStatHelp();
    }



    // Expose functions to window for global access
    window.startKeeperRollPolling = startKeeperRollPolling;
    window.stopKeeperRollPolling = stopKeeperRollPolling;
    window.fetchPlayerRollsLongPoll = fetchPlayerRollsLongPoll;
    window.parseAndDisplayPlayerRolls = parseAndDisplayPlayerRolls;
    window.displayPlayerRoll = displayPlayerRoll;
    window.restorePlayerRollsFromHistory = restorePlayerRollsFromHistory;
    window.getPlayerRollsFeedStatus = getPlayerRollsFeedStatus;
    window.showPlayerRollNotification = showPlayerRollNotification;
    window.showHelp = showHelp;
    window.closeHelp = closeHelp;
    window.showDamageContextMenu = showDamageContextMenu;
    window.showSimpleStatContextMenu = showSimpleStatContextMenu;
    window.showSimpleSkillContextMenu = showSimpleSkillContextMenu;
    window.showSkillStatContextMenu = showSkillStatContextMenu;
    window.showModifyRollPanel = showModifyRollPanel;
    window.setupStatHelp = setupStatHelp;
    // window.loadRollHistory is set directly at line 5265 (async function assignment)

    // Listen for login state changes to trigger history loading after auth completes
    // This fixes keeper mode where loadRollHistory could run before login finishes
    window.addEventListener('loginStateChanged', (event) => {
        const { loggedIn } = event.detail;
        if (loggedIn && !historyLoadedOnce) {
            // Login just completed and history hasn't been loaded yet
            // Reset the guard so loadRollHistory can run
            historyLoadInProgress = false;
            window.isHistoryLoading = true;
            // Small delay to let other login callbacks settle
            setTimeout(() => {
                if (typeof window.loadRollHistory === 'function') {
                    window.loadRollHistory();
                }
            }, 200);
        }
    });

    // Expose state variables
    Object.defineProperty(window, 'keeperPollingInterval', {
        get: () => keeperPollingInterval,
        set: (val) => { keeperPollingInterval = val; }
    });
    Object.defineProperty(window, 'isLongPolling', {
        get: () => isLongPolling,
        set: (val) => { isLongPolling = val; }
    });
    Object.defineProperty(window, 'historyLoadedOnce', {
        get: () => historyLoadedOnce,
        set: (val) => { historyLoadedOnce = val; }
    });

})();








