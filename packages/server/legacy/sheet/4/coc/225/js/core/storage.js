/*
 * storage.js
 * Core storage, history, and state management for CoC Sheet PWA
 */

// Storage Keys
const STORAGE_KEY = 'coc_character_sheet';
const PORTRAIT_KEY = 'coc_character_portrait';
const CHARACTERS_KEY = 'coc_characters_list';
const CURRENT_CHARACTER_ID_KEY = 'coc_current_character_id';
// Per-character portrait keys: 'coc_portrait_{charId}'
// Portrait data is stored here instead of embedded in the character object,
// keeping coc_characters_list small (no multi-MB base64 blobs per character).
const PORTRAIT_PER_CHAR_PREFIX = 'coc_portrait_';

// Global State Arrays (exposed to window for compatibility)
window.undoStack = [];
window.redoStack = [];
window.diceRollHistory = [];
window.chatMessageHistory = [];
window.cocMixedLogHistory = [];
window.cocMixedLogSeq = 0;
window.wizardCharacteristicRolls = [];

// Configuration
const MAX_UNDO_HISTORY = 50;
let currentUndoState = null;
let isUndoRedoAction = false;
let suppressSync = false;
const syncSuppressionSources = new Set();

function setSyncSuppressed(value, source) {
    const normalizedSource = (source || 'default').toString();
    if (value) {
        syncSuppressionSources.add(normalizedSource);
    } else {
        syncSuppressionSources.delete(normalizedSource);
    }
    suppressSync = syncSuppressionSources.size > 0;
    window.suppressSync = suppressSync;
    return suppressSync;
}

function isSyncSuppressed() {
    return suppressSync;
}

window.suppressSync = suppressSync;
window.setSyncSuppressed = setSyncSuppressed;
window.isSyncSuppressed = isSyncSuppressed;
window.skipNextInitialSheetSync = false;

function normalizeSystemId(systemId) {
    if (!systemId) return systemId;
    if (systemId === 'coc-7e' || systemId === 'coc7e') return 'coc-7e-1920';
    return systemId;
}

// Track history counts for UI updates
window.lastDiceRollCount = 0;
window.lastChatMessageCount = 0;

// Track previous values
window.previousHP = null;
window.previousSAN = null;
window.hpChangeTimestamp = null;
window.sanChangeTimestamp = null;

// Track pending XP rolls
window.pendingXPRolls = {};

function ensureMixedLogState() {
    if (!Array.isArray(window.cocMixedLogHistory)) {
        window.cocMixedLogHistory = [];
    }
    const seq = parseInt(window.cocMixedLogSeq, 10);
    window.cocMixedLogSeq = Number.isFinite(seq) ? seq : 0;
}

function normalizeMixedMillis(value, fallback) {
    const fallbackValue = Number.isFinite(fallback) ? fallback : Date.now();
    if (value instanceof Date) {
        const millis = value.getTime();
        return Number.isFinite(millis) ? millis : fallbackValue;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : fallbackValue;
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return fallbackValue;
        if (/^\d+$/.test(trimmed)) {
            const numeric = parseInt(trimmed, 10);
            return Number.isFinite(numeric) ? numeric : fallbackValue;
        }
        const parsed = Date.parse(trimmed);
        return Number.isFinite(parsed) ? parsed : fallbackValue;
    }
    return fallbackValue;
}

function nextMixedLogSeq() {
    ensureMixedLogState();
    window.cocMixedLogSeq += 1;
    return window.cocMixedLogSeq;
}

function getMixedEventDedupKey(eventData) {
    const kind = String(eventData && eventData.kind || '').trim();
    const raw = String(eventData && eventData.raw || '').replace(/\r/g, '').trim();
    if (raw) return `${kind}|raw|${raw}`;
    if (kind === 'chat') {
        return [
            kind,
            String(eventData && eventData.from || '').trim(),
            String(eventData && eventData.to || '').trim(),
            String(eventData && eventData.message || '').trim(),
            normalizeMixedMillis(eventData && eventData.timestamp, 0)
        ].join('|');
    }
    return [
        kind,
        String(eventData && (eventData.user || eventData.playerName) || '').trim(),
        String(eventData && (eventData.expression || eventData.skillName) || '').trim(),
        String(eventData && eventData.resultText != null ? eventData.resultText : eventData && eventData.result || '').trim(),
        normalizeMixedMillis(eventData && eventData.timestamp, 0)
    ].join('|');
}

function compareMixedLogEntries(a, b) {
    const aSeq = parseInt(a && a.seq, 10) || 0;
    const bSeq = parseInt(b && b.seq, 10) || 0;
    if (aSeq && bSeq && aSeq !== bSeq) return aSeq - bSeq;
    const aReceived = normalizeMixedMillis(a && a.receivedAt, 0);
    const bReceived = normalizeMixedMillis(b && b.receivedAt, 0);
    if (aReceived !== bReceived) return aReceived - bReceived;
    const aTimestamp = normalizeMixedMillis(a && a.timestamp, 0);
    const bTimestamp = normalizeMixedMillis(b && b.timestamp, 0);
    if (aTimestamp !== bTimestamp) return aTimestamp - bTimestamp;
    return aSeq - bSeq;
}

function sortMixedLogHistory() {
    ensureMixedLogState();
    window.cocMixedLogHistory.sort(compareMixedLogEntries);
}

function buildMixedRollEvent(rollData) {
    if (!rollData) return null;
    const timestamp = normalizeMixedMillis(rollData.timestamp, Date.now());
    const receivedAt = normalizeMixedMillis(rollData.receivedAt, timestamp);
    const parsed = rollData.parsed || {};
    return {
        kind: 'roll',
        seq: parseInt(rollData._mixedSeq, 10) || 0,
        timestamp: timestamp,
        receivedAt: receivedAt,
        raw: String(rollData.raw || '').replace(/\r/g, '').trim(),
        sourceTimestamp: String(rollData.sourceTimestamp || parsed.timestamp || '').trim(),
        user: String(rollData.user || rollData.playerName || '').trim(),
        playerName: String(rollData.playerName || rollData.user || '').trim(),
        displayName: String(rollData.displayName || '').trim(),
        role: String(rollData.role || rollData.skillName || '').trim(),
        expression: String(rollData.expression || parsed.expression || parsed.request || rollData.skillName || '').trim(),
        targetText: String(rollData.targetText || parsed.targetText || '').trim(),
        resultText: String(
            rollData.resultText != null
                ? rollData.resultText
                : (parsed.displayResult != null
                    ? parsed.displayResult
                    : (parsed.result != null ? parsed.result : (rollData.result || '')))
        ).trim(),
        result: rollData.result,
        comments: Array.isArray(rollData.comments)
            ? rollData.comments.slice()
            : (Array.isArray(parsed.comments) ? parsed.comments.slice() : []),
        diceRolls: String(rollData.diceRolls || parsed.diceRolls || '').trim()
    };
}

function buildMixedChatEvent(messageData) {
    if (!messageData) return null;
    const timestamp = normalizeMixedMillis(messageData.timestamp, Date.now());
    const receivedAt = normalizeMixedMillis(messageData.receivedAt, timestamp);
    return {
        kind: 'chat',
        seq: parseInt(messageData._mixedSeq, 10) || 0,
        timestamp: timestamp,
        receivedAt: receivedAt,
        raw: String(messageData.raw || '').replace(/\r/g, '').trim(),
        from: String(messageData.from || '').trim(),
        to: String(messageData.to || '').trim(),
        message: String(messageData.message || '').trim()
    };
}

function pushMixedLogEvent(eventData) {
    if (!eventData || !eventData.kind) return false;
    ensureMixedLogState();
    const normalized = Object.assign({}, eventData);
    normalized.timestamp = normalizeMixedMillis(normalized.timestamp, Date.now());
    normalized.receivedAt = normalizeMixedMillis(normalized.receivedAt, normalized.timestamp);
    const explicitSeq = parseInt(normalized.seq, 10) || 0;
    if (explicitSeq > window.cocMixedLogSeq) {
        window.cocMixedLogSeq = explicitSeq;
    }
    const nextKey = getMixedEventDedupKey(normalized);
    for (let i = window.cocMixedLogHistory.length - 1; i >= 0; i -= 1) {
        const existing = window.cocMixedLogHistory[i];
        if (getMixedEventDedupKey(existing) !== nextKey) continue;
        if (normalized.seq && (!existing.seq || normalized.seq < existing.seq)) existing.seq = normalized.seq;
        if (normalized.receivedAt && normalized.receivedAt < normalizeMixedMillis(existing.receivedAt, normalized.receivedAt)) {
            existing.receivedAt = normalized.receivedAt;
        }
        if (normalized.timestamp && normalized.timestamp < normalizeMixedMillis(existing.timestamp, normalized.timestamp)) {
            existing.timestamp = normalized.timestamp;
        }
        sortMixedLogHistory();
        return false;
    }
    normalized.seq = explicitSeq || nextMixedLogSeq();
    window.cocMixedLogHistory.push(normalized);
    sortMixedLogHistory();
    return true;
}

function resetMixedLogHistory() {
    window.cocMixedLogHistory = [];
    window.cocMixedLogSeq = 0;
    window.cocMixedLogAuthoritativeFromRaw = false;
}

const RAW_MIXED_LOG_LIMIT = 1000;

function formatSrvLogDateForReplay(value) {
    const date = value instanceof Date ? value : new Date(value || Date.now());
    const pad2 = (num) => String(num).padStart(2, '0');
    return pad2(date.getDate()) + '/' +
        pad2(date.getMonth() + 1) + '/' +
        date.getFullYear() + ' ' +
        pad2(date.getHours()) + ':' +
        pad2(date.getMinutes()) + ':' +
        pad2(date.getSeconds());
}

function buildSyntheticChatRawLine(messageData) {
    const when = messageData && messageData.timestamp instanceof Date
        ? messageData.timestamp
        : new Date(messageData && messageData.timestamp || Date.now());
    const millis = String(when.getMilliseconds()).padStart(3, '0');
    return [
        '#',
        String(messageData && messageData.to || 'ALL').trim() || 'ALL',
        '0',
        formatSrvLogDateForReplay(when),
        millis,
        'WRITE',
        String(messageData && messageData.to || 'ALL').trim() || 'ALL',
        String(messageData && messageData.from || 'Player').trim() || 'Player',
        String(messageData && messageData.message || '')
    ].join(',');
}

function compareReplayHistoryEntries(a, b) {
    const aReceived = normalizeMixedMillis(a && a.receivedAt, normalizeMixedMillis(a && a.timestamp, 0));
    const bReceived = normalizeMixedMillis(b && b.receivedAt, normalizeMixedMillis(b && b.timestamp, 0));
    if (aReceived !== bReceived) return aReceived - bReceived;
    const aTimestamp = normalizeMixedMillis(a && a.timestamp, 0);
    const bTimestamp = normalizeMixedMillis(b && b.timestamp, 0);
    if (aTimestamp !== bTimestamp) return aTimestamp - bTimestamp;
    const aRaw = String(a && a.raw || '');
    const bRaw = String(b && b.raw || '');
    return aRaw.localeCompare(bRaw);
}

function rebuildRawServerLogFromCurrentHistories() {
    const historyEntries = [];
    const currentCount = parseInt(appStorage.getItem('coc_srvlog_c') || '0', 10) || 0;
    const currentLines = [];
    const desiredLines = [];
    const seen = new Set();

    for (let i = 1; i <= currentCount; i += 1) {
        const line = String(appStorage.getItem('coc_srvlog_' + i) || '').replace(/\r/g, '').trim();
        if (line && line !== 'OK') currentLines.push(line);
    }

    if (Array.isArray(window.diceRollHistory)) {
        for (let i = 0; i < window.diceRollHistory.length; i += 1) {
            const roll = window.diceRollHistory[i];
            const raw = String(roll && roll.raw || '').replace(/\r/g, '').trim();
            if (!raw) continue;
            historyEntries.push({
                timestamp: roll && roll.timestamp,
                receivedAt: roll && roll.receivedAt,
                raw: raw
            });
        }
    }

    if (Array.isArray(window.chatMessageHistory)) {
        for (let i = 0; i < window.chatMessageHistory.length; i += 1) {
            const message = window.chatMessageHistory[i];
            const raw = String(message && message.raw || '').replace(/\r/g, '').trim() || buildSyntheticChatRawLine(message);
            if (!raw) continue;
            historyEntries.push({
                timestamp: message && message.timestamp,
                receivedAt: message && message.receivedAt,
                raw: raw
            });
        }
    }

    historyEntries.sort(compareReplayHistoryEntries);

    for (let i = 0; i < historyEntries.length; i += 1) {
        const raw = String(historyEntries[i].raw || '').replace(/\r/g, '').trim();
        if (!raw || seen.has(raw)) continue;
        seen.add(raw);
        desiredLines.push(raw);
    }

    if (desiredLines.length > RAW_MIXED_LOG_LIMIT) {
        desiredLines.splice(0, desiredLines.length - RAW_MIXED_LOG_LIMIT);
    }

    if (desiredLines.length === currentLines.length) {
        let identical = true;
        for (let i = 0; i < desiredLines.length; i += 1) {
            if (desiredLines[i] !== currentLines[i]) {
                identical = false;
                break;
            }
        }
        if (identical) return false;
    }

    for (let i = 1; i <= currentCount; i += 1) {
        appStorage.removeItem('coc_srvlog_' + i);
    }
    for (let i = 0; i < desiredLines.length; i += 1) {
        appStorage.setItem('coc_srvlog_' + (i + 1), desiredLines[i]);
    }
    appStorage.setItem('coc_srvlog_c', String(desiredLines.length));
    return true;
}

window.pushCocMixedLogEvent = pushMixedLogEvent;
window.buildCocMixedRollEvent = buildMixedRollEvent;
window.buildCocMixedChatEvent = buildMixedChatEvent;
window.resetCocMixedLogHistory = resetMixedLogHistory;
window.rebuildRawServerLogFromCurrentHistories = rebuildRawServerLogFromCurrentHistories;

// =============================================================================
// UNDO/REDO SYSTEM
// =============================================================================

function saveUndoState() {
    if (isUndoRedoAction || suppressSync) {
        return;
    }

    // Don't capture undo state before system is fully initialized
    // (sheet DOM may not exist yet, getAllFields would return incomplete data)
    if (!window.systemInitializationComplete) return;

    if (typeof getAllFields !== 'function') return;

    const newState = getAllFields();

    // Check if state actually changed from current undo state
    if (currentUndoState !== null &&
        JSON.stringify(currentUndoState) === JSON.stringify(newState)) {
        return;
    }

    // Push current state to undo stack (if exists)
    if (currentUndoState !== null) {
        window.undoStack.push(currentUndoState);

        // Limit stack size
        if (window.undoStack.length > MAX_UNDO_HISTORY) {
            window.undoStack.shift();
        }
    }

    // New state becomes current
    currentUndoState = newState;

    // Clear redo stack when new action is performed
    window.redoStack = [];
}

function performUndo() {
    if (window.undoStack.length === 0) return;

    // Push current state to redo stack
    if (currentUndoState !== null) {
        window.redoStack.push(currentUndoState);
    }

    // Pop previous state from undo stack
    const previousState = window.undoStack.pop();
    currentUndoState = previousState;

    // Apply previous state
    isUndoRedoAction = true;
    setSyncSuppressed(true, 'undo-redo');

    if (typeof setAllFields === 'function') {
        setAllFields(previousState);
    }

    // Save to storage
    saveCurrentCharacter();

    if (typeof showAutoSaveIndicator === 'function') {
        showAutoSaveIndicator('↶ Undone');
    }

    setTimeout(() => {
        isUndoRedoAction = false;
        setSyncSuppressed(false, 'undo-redo');
    }, 500);
}

function performRedo() {
    if (window.redoStack.length === 0) return;

    // Push current state to undo stack
    if (currentUndoState !== null) {
        window.undoStack.push(currentUndoState);
    }

    // Pop next state from redo stack
    const nextState = window.redoStack.pop();
    currentUndoState = nextState;

    // Apply next state
    isUndoRedoAction = true;
    setSyncSuppressed(true, 'undo-redo');

    if (typeof setAllFields === 'function') {
        setAllFields(nextState);
    }

    // Save to storage
    saveCurrentCharacter();

    if (typeof showAutoSaveIndicator === 'function') {
        showAutoSaveIndicator('↷ Redone');
    }

    setTimeout(() => {
        isUndoRedoAction = false;
        setSyncSuppressed(false, 'undo-redo');
    }, 500);
}

// =============================================================================
// GLOBAL EVENT STORAGE (Dice & Chat History)
// =============================================================================

function addDiceRollToHistory(rollData) {
    if (!rollData) return false;

    const normalizedTimestamp = rollData.timestamp instanceof Date
        ? rollData.timestamp
        : new Date(rollData.timestamp || Date.now());

    if (isNaN(normalizedTimestamp.getTime())) {
        return false;
    }

    rollData.timestamp = normalizedTimestamp;

    const normalizedPlayer = String(rollData.playerName || '').trim();
    const normalizedRaw = String(rollData.raw || '').replace(/\r/g, '').trim();
    const normalizedExpression = String(
        rollData.parsed?.expression ||
        rollData.parsed?.request ||
        rollData.skillName ||
        ''
    ).trim();
    const normalizedResult = String(
        rollData.parsed?.result !== undefined ? rollData.parsed.result : (rollData.result || '')
    ).trim();
    const normalizedSourceTimestamp = String(rollData.sourceTimestamp || rollData.parsed?.timestamp || '').trim();

    if (normalizedRaw) {
        rollData.raw = normalizedRaw;
    }

    // Check if this roll already exists
    const exists = window.diceRollHistory.some(r =>
        (() => {
            const ts = r.timestamp instanceof Date ? r.timestamp.getTime() : new Date(r.timestamp).getTime();
            const rPlayer = String(r.playerName || '').trim();
            const rRaw = String(r.raw || '').replace(/\r/g, '').trim();
            const rExpression = String(
                r.parsed?.expression ||
                r.parsed?.request ||
                r.skillName ||
                ''
            ).trim();
            const rResult = String(
                r.parsed?.result !== undefined ? r.parsed.result : (r.result || '')
            ).trim();
            const rSourceTimestamp = String(r.sourceTimestamp || r.parsed?.timestamp || '').trim();

            const rawMatch = rPlayer === normalizedPlayer &&
                rRaw && normalizedRaw &&
                rRaw === normalizedRaw;

            if (rawMatch) return true;

            const sourceMatch = !!rSourceTimestamp && !!normalizedSourceTimestamp &&
                rSourceTimestamp === normalizedSourceTimestamp &&
                rPlayer === normalizedPlayer &&
                rExpression === normalizedExpression &&
                rResult === normalizedResult;

            if (sourceMatch) return true;

            return ts === normalizedTimestamp.getTime() &&
                rPlayer === normalizedPlayer &&
                rExpression === normalizedExpression &&
                rResult === normalizedResult;
        })()
    );

    if (!exists) {
        const now = Date.now();
        const normalizedReceivedAt = rollData.receivedAt instanceof Date
            ? rollData.receivedAt
            : new Date(rollData.receivedAt || now);
        rollData.receivedAt = isNaN(normalizedReceivedAt.getTime()) ? new Date(now) : normalizedReceivedAt;
        window.diceRollHistory.push(rollData);
        pushMixedLogEvent(buildMixedRollEvent(rollData));
        window.diceRollHistory.sort((a, b) => {
            const aReceived = a.receivedAt instanceof Date ? a.receivedAt.getTime() : new Date(a.receivedAt || a.timestamp || 0).getTime();
            const bReceived = b.receivedAt instanceof Date ? b.receivedAt.getTime() : new Date(b.receivedAt || b.timestamp || 0).getTime();
            return aReceived - bReceived;
        });
        try {
            window.dispatchEvent(new CustomEvent('coc-dice-history-updated', {
                detail: { rollData: rollData, source: 'storage-live' }
            }));
        } catch (e) { /* ignore */ }

        // Update player activity (Keeper Mode logic)
        if (typeof window.isKeeperMode === 'function' && window.isKeeperMode() && rollData.playerName &&
            rollData.playerName !== 'SL' &&
            rollData.playerName !== 'Keeper' &&
            !window.currentlyViewingPlayerSheet) {

            const activityKey = 'coc_player_activity_' + rollData.playerName;
            // Use current time, NOT rollData.timestamp which could be old
            appStorage.setItem(activityKey, Date.now().toString());

            const playerListKey = 'coc_keeper_player_list';
            const stored = appStorage.getItem(playerListKey);
            const sessionNames = stored ? JSON.parse(stored) : [];

            if (!sessionNames.includes(rollData.playerName) && typeof autoRequestPlayerSheet === 'function') {
                autoRequestPlayerSheet(rollData.playerName);
            }
        }

        saveDiceHistoryToLocalStorage();
        saveRollEntry(rollData);
        return true;
    }
    pushMixedLogEvent(buildMixedRollEvent(rollData));
    return false;
}

function addChatMessageToHistory(messageData) {
    const now = Date.now();
    const sourceTimestamp = messageData && messageData.timestamp instanceof Date
        ? messageData.timestamp.getTime()
        : new Date((messageData && messageData.timestamp) || now).getTime();
    const receivedTimestamp = messageData && messageData.receivedAt instanceof Date
        ? messageData.receivedAt.getTime()
        : new Date((messageData && messageData.receivedAt) || now).getTime();
    const normalizedMessage = {
        ...messageData,
        timestamp: new Date(isNaN(sourceTimestamp) ? now : sourceTimestamp),
        receivedAt: new Date(isNaN(receivedTimestamp) ? now : receivedTimestamp)
    };

    // Skip sync-related messages - these should never be in chat history
    const text = normalizedMessage.message || '';
    if (text.startsWith('SHEET_SYNC_CHUNK:') ||
        text.startsWith('SHEET_SYNC_SIGNAL:') ||
        text.startsWith('SHEET_SYNC_COMPRESSED:') ||
        text.startsWith('SHEET_SYNC:') ||
        text.startsWith('HANDOUT_CHUNK:') ||
        text.startsWith('HANDOUT:') ||
        text.startsWith('HOUSE_RULES:') ||
        text.startsWith('WALLPAPER_SUGGEST:')) {
        return false;
    }

    // Filter out old status warnings (> 4 hours old) - don't add them at all
    const FOUR_HOURS = 4 * 60 * 60 * 1000;
    const msgTime = normalizedMessage.timestamp.getTime();
    const msgAge = now - msgTime;
    const isStatusWarning = text.includes('is unconscious') ||
                           text.includes('is UNCONSCIOUS') ||
                           text.includes('is DYING') ||
                           text.includes('is dead') ||
                           text.includes('MAJOR WOUND') ||
                           text.includes('INSTANT DEATH') ||
                           text.includes('survival roll') ||
                           text.includes('weekly healing');

    // Skip old status warnings entirely
    if (isStatusWarning && msgAge > FOUR_HOURS) {
        return false; // Don't add old status warnings
    }

    const exists = window.chatMessageHistory.some(m =>
        m.timestamp.getTime() === normalizedMessage.timestamp.getTime() &&
        m.from === normalizedMessage.from &&
        m.message === normalizedMessage.message
    );

    if (exists) {
        pushMixedLogEvent(buildMixedChatEvent(normalizedMessage));
        return false;
    }

    window.chatMessageHistory.push(normalizedMessage);
    pushMixedLogEvent(buildMixedChatEvent(normalizedMessage));
    window.chatMessageHistory.sort((a, b) => {
        const aReceived = a.receivedAt instanceof Date ? a.receivedAt.getTime() : new Date(a.receivedAt || a.timestamp || 0).getTime();
        const bReceived = b.receivedAt instanceof Date ? b.receivedAt.getTime() : new Date(b.receivedAt || b.timestamp || 0).getTime();
        return aReceived - bReceived;
    });
    if (!normalizedMessage.fromRawReplay) saveChatHistoryToLocalStorage();
    return true;
}

function saveDiceHistoryToLocalStorage() {
    try {
        const serializable = window.diceRollHistory.map(roll => ({
            ...roll,
            timestamp: roll.timestamp.getTime(),
            receivedAt: roll.receivedAt instanceof Date ? roll.receivedAt.getTime() : new Date(roll.receivedAt || roll.timestamp || Date.now()).getTime()
        }));
        appStorage.setItem('coc_dice_history', JSON.stringify(serializable));
    } catch (e) { }
}

// === INDIVIDUAL ROLL ENTRY STORAGE (RPmain.js AddLog2 pattern) ===
// Each roll is saved as a separate localStorage entry (coc_roll_entry_N).
// This is more reliable than overwriting the entire JSON array each time:
// - Individual entries can't corrupt each other
// - Small writes are less likely to hit quota limits
// - Append-only: never overwrites previous data

function saveRollEntry(rollData) {
    try {
        let count = parseInt(appStorage.getItem('coc_roll_entries_count') || '0');
        count++;
        const entry = {
            t: rollData.timestamp instanceof Date ? rollData.timestamp.getTime() : rollData.timestamp,
            rt: rollData.receivedAt instanceof Date ? rollData.receivedAt.getTime() : new Date(rollData.receivedAt || rollData.timestamp || Date.now()).getTime(),
            p: rollData.playerName,
            d: rollData.displayName,
            l: rollData.actorLogin || rollData.loginUsername || '',
            s: rollData.skillName,
            r: rollData.result,
            w: rollData.raw,
            x: rollData.parsed,
            st: rollData.sourceTimestamp || rollData.parsed?.timestamp || ''
        };
        appStorage.setItem('coc_roll_entry_' + count, JSON.stringify(entry));
        appStorage.setItem('coc_roll_entries_count', count.toString());
        if (count > 300) trimRollEntries();
    } catch (e) { /* localStorage full - individual entries are small, unlikely */ }
}

function restoreRollEntries() {
    const count = parseInt(appStorage.getItem('coc_roll_entries_count') || '0');
    if (count === 0) return 0;
    let restored = 0;
    const populateMixedFromFallback = !window.cocMixedLogAuthoritativeFromRaw;
    for (let i = 1; i <= count; i++) {
        try {
            const json = appStorage.getItem('coc_roll_entry_' + i);
            if (!json) continue;
            const e = JSON.parse(json);
            const ts = new Date(e.t);
            const rt = new Date(e.rt != null ? e.rt : e.t);
            if (isNaN(ts.getTime())) continue;
            const sourceTs = String(e.st || e.x?.timestamp || '').trim();
            const player = String(e.p || '').trim();
            const expression = String(e.x?.expression || e.x?.request || e.s || '').trim();
            const resultText = String(e.x?.result !== undefined ? e.x.result : (e.r || '')).trim();
            const raw = String(e.w || '').replace(/\r/g, '').trim();

            const exists = window.diceRollHistory.some(r => {
                const rTs = r.timestamp instanceof Date ? r.timestamp.getTime() : new Date(r.timestamp).getTime();
                const rPlayer = String(r.playerName || '').trim();
                const rSourceTs = String(r.sourceTimestamp || r.parsed?.timestamp || '').trim();
                const rExpression = String(r.parsed?.expression || r.parsed?.request || r.skillName || '').trim();
                const rResult = String(r.parsed?.result !== undefined ? r.parsed.result : (r.result || '')).trim();
                const rRaw = String(r.raw || '').replace(/\r/g, '').trim();

                if (raw && rRaw && player === rPlayer && raw === rRaw) return true;
                if (sourceTs && rSourceTs && sourceTs === rSourceTs &&
                    player === rPlayer && expression === rExpression && resultText === rResult) return true;
                return rTs === ts.getTime() &&
                    player === rPlayer &&
                    expression === rExpression &&
                    resultText === rResult;
            });
            if (!exists) {
                const restoredRoll = {
                    timestamp: ts,
                    receivedAt: isNaN(rt.getTime()) ? ts : rt,
                    sourceTimestamp: sourceTs,
                    playerName: e.p,
                    displayName: e.d,
                    actorLogin: e.l || '',
                    loginUsername: e.l || '',
                    skillName: e.s,
                    result: e.r,
                    raw: e.w,
                    parsed: e.x
                };
                window.diceRollHistory.push(restoredRoll);
                if (populateMixedFromFallback) {
                    pushMixedLogEvent(buildMixedRollEvent(restoredRoll));
                }
                restored++;
            }
        } catch (e) { continue; }
    }
    if (restored > 0) {
        window.diceRollHistory.sort((a, b) => {
            const aReceived = a.receivedAt instanceof Date ? a.receivedAt.getTime() : new Date(a.receivedAt || a.timestamp || 0).getTime();
            const bReceived = b.receivedAt instanceof Date ? b.receivedAt.getTime() : new Date(b.receivedAt || b.timestamp || 0).getTime();
            return aReceived - bReceived;
        });
    }
    return restored;
}

function getStoredRollIdentities() {
    const identities = new Map();
    function remember(raw, actorLogin, displayName) {
        const key = String(raw || '').replace(/\r/g, '').trim();
        if (key && actorLogin) identities.set(key, { actorLogin: String(actorLogin).trim(), displayName: displayName || '' });
    }
    try {
        const rolls = JSON.parse(appStorage.getItem('coc_dice_history') || '[]');
        if (Array.isArray(rolls)) rolls.slice(-200).forEach(roll => {
            if (roll) remember(roll.raw, roll.actorLogin || roll.loginUsername, roll.displayName);
        });
    } catch (e) { /* Individual entries remain available if the array is damaged. */ }
    const count = Math.max(0, Math.min(300, parseInt(appStorage.getItem('coc_roll_entries_count') || '0', 10) || 0));
    for (let i = 1; i <= count; i++) {
        try {
            const entry = JSON.parse(appStorage.getItem('coc_roll_entry_' + i) || 'null');
            if (entry) remember(entry.w, entry.l, entry.d);
        } catch (e) { /* A damaged entry must not prevent restoring other identities. */ }
    }
    return identities;
}
window.getStoredRollIdentities = getStoredRollIdentities;

function trimRollEntries() {
    const count = parseInt(appStorage.getItem('coc_roll_entries_count') || '0');
    if (count <= 150) return;
    const keepFrom = count - 150;
    for (let i = 1; i <= 150; i++) {
        const val = appStorage.getItem('coc_roll_entry_' + (keepFrom + i));
        appStorage.setItem('coc_roll_entry_' + i, val || '');
    }
    for (let i = 151; i <= count; i++) {
        appStorage.removeItem('coc_roll_entry_' + i);
    }
    appStorage.setItem('coc_roll_entries_count', '150');
}

function saveChatHistoryToLocalStorage() {
    try {
        const serializable = window.chatMessageHistory.map(msg => ({
            ...msg,
            deliveryStatus: msg.deliveryStatus === 'Sending...' ? 'Delivery unconfirmed' : msg.deliveryStatus,
            timestamp: msg.timestamp.getTime(),
            receivedAt: msg.receivedAt instanceof Date ? msg.receivedAt.getTime() : new Date(msg.receivedAt || msg.timestamp || Date.now()).getTime()
        }));
        appStorage.setItem('coc_chat_history', JSON.stringify(serializable));
    } catch (e) { }
}

function restoreDiceHistoryFromLocalStorage() {
    try {
        const stored = appStorage.getItem('coc_dice_history');
        if (!stored) return;
        const populateMixedFromFallback = !window.cocMixedLogAuthoritativeFromRaw;

        let parsed = [];
        try {
            parsed = JSON.parse(stored);
        } catch (e) {
            console.error("restoreDiceHistory: JSON parse error", e);
            return;
        }

        // 1. Consolidate history
        parsed.forEach(roll => {
            const sourceMillis = new Date(roll.timestamp).getTime();
            const receivedMillis = roll.receivedAt != null
                ? new Date(roll.receivedAt).getTime()
                : (isNaN(sourceMillis) ? Date.now() : Math.min(sourceMillis, Date.now()));
            const rollData = {
                ...roll,
                timestamp: new Date(isNaN(sourceMillis) ? Date.now() : sourceMillis),
                receivedAt: new Date(isNaN(receivedMillis) ? Date.now() : receivedMillis),
                sourceTimestamp: roll.sourceTimestamp || roll.parsed?.timestamp || ''
            };
            // Check global history
            const sourceTs = String(rollData.sourceTimestamp || '').trim();
            const player = String(rollData.playerName || '').trim();
            const expression = String(
                rollData.parsed?.expression ||
                rollData.parsed?.request ||
                rollData.skillName ||
                ''
            ).trim();
            const resultText = String(
                rollData.parsed?.result !== undefined ? rollData.parsed.result : (rollData.result || '')
            ).trim();
            const raw = String(rollData.raw || '').replace(/\r/g, '').trim();

            const exists = window.diceRollHistory.some(r => {
                const rTs = r.timestamp instanceof Date ? r.timestamp.getTime() : new Date(r.timestamp).getTime();
                const rSourceTs = String(r.sourceTimestamp || r.parsed?.timestamp || '').trim();
                const rPlayer = String(r.playerName || '').trim();
                const rExpression = String(
                    r.parsed?.expression ||
                    r.parsed?.request ||
                    r.skillName ||
                    ''
                ).trim();
                const rResult = String(
                    r.parsed?.result !== undefined ? r.parsed.result : (r.result || '')
                ).trim();
                const rRaw = String(r.raw || '').replace(/\r/g, '').trim();

                if (raw && rRaw && player === rPlayer && raw === rRaw) return true;
                if (sourceTs && rSourceTs && sourceTs === rSourceTs &&
                    player === rPlayer && expression === rExpression && resultText === rResult) return true;
                return rTs === rollData.timestamp.getTime() &&
                    player === rPlayer &&
                    expression === rExpression &&
                    resultText === rResult;
            });
            if (!exists) {
                window.diceRollHistory.push(rollData);
                if (populateMixedFromFallback) {
                    pushMixedLogEvent(buildMixedRollEvent(rollData));
                }
            }
        });

        // 2. Sort
        window.diceRollHistory.sort((a, b) => {
            const aReceived = a.receivedAt instanceof Date ? a.receivedAt.getTime() : new Date(a.receivedAt || a.timestamp || 0).getTime();
            const bReceived = b.receivedAt instanceof Date ? b.receivedAt.getTime() : new Date(b.receivedAt || b.timestamp || 0).getTime();
            return aReceived - bReceived;
        });

        // 3. Render LAST 50 items only (Performance Fix)
        const RENDER_LIMIT = 50;
        const historyToRender = window.diceRollHistory.slice(-RENDER_LIMIT);

        if (typeof window.addDiceResult === 'function') {
            const log = document.getElementById('diceResultsLog');
            if (log) {
                // Clear existing log entirely (Fix for "over and over")
                log.innerHTML = '';

                // Use Fragment for batch insertion (Performance Fix)
                const fragment = document.createDocumentFragment();
                const renderedRollKeys = new Set();

                // Iterate in REVERSE order (newest first) for insertBefore, 
                // OR iterate forward and append to fragment, then prepend fragment?
                // addDiceResult does `insertBefore(entry, log.firstChild)`. 
                // So if we simply call addDiceResult, it reverses them?
                // No, addDiceResult adds to the TOP. 
                // So we should process OLDER items first if we want them at bottom?
                // Wait, addDiceResult inserts at TOP.
                // So if we iterate chronological (Old -> New), Newest will be at TOP. Correct.

                // But we can't use window.addDiceResult easily with fragment because it queries global DOM.
                // We will manually construct elements here for speed.

                // Chronological order: oldest at top, newest at bottom
                historyToRender.forEach(roll => {
                    const ts = roll.timestamp.toISOString();
                    const sourceTs = String(roll.sourceTimestamp || roll.parsed?.timestamp || '').trim();
                    const player = String(roll.playerName || '').trim();
                    const expression = String(roll.parsed?.expression || roll.parsed?.request || roll.expression || roll.skillName || '').trim();
                    const resultText = String(roll.parsed?.result !== undefined ? roll.parsed.result : (roll.result || '')).trim();
                    const raw = String(roll.raw || '').replace(/\r/g, '').trim();
                    const renderKey = raw
                        ? `raw|${player}|${raw}`
                        : (sourceTs
                            ? `src|${sourceTs}|${player}|${expression}|${resultText}`
                            : `cmp|${ts}|${player}|${expression}|${resultText}`);

                    if (renderedRollKeys.has(renderKey)) return;
                    renderedRollKeys.add(renderKey);

                    let html = '';
                    if (roll.skillName && roll.resultClass && typeof window.formatSkillResult === 'function') {
                        html = window.formatSkillResult(roll);
                    } else if (typeof window.formatDiceResult === 'function') {
                        // Build proper result object - formatDiceResult expects serverResponse, not raw
                        html = window.formatDiceResult({
                            expression: roll.parsed?.expression || roll.parsed?.request || roll.expression || roll.skillName,
                            serverResponse: roll.raw,
                            isLocal: false,
                            playerName: roll.playerName,
                            displayName: roll.displayName
                        });
                    }

                    if (html) {
                        const entry = document.createElement('div');
                        entry.className = 'dice-result-entry';
                        entry.innerHTML = html;

                        // Insert avatar icon for other players' rolls
                        const rpDiv = entry.querySelector('[data-roll-player]');
                        if (rpDiv) {
                            try {
                                const rp = rpDiv.dataset.rollPlayer;
                                let av = null;
                                if (rp === 'SL' && window.createKeeperAvatarIcon) {
                                    av = window.createKeeperAvatarIcon(16);
                                } else {
                                    // Direct localStorage lookup for portrait
                                    var pSrc = appStorage.getItem('coc_player_portrait_' + rp) || null;
                                    if (!pSrc) {
                                        try {
                                            var ss = appStorage.getItem('coc_player_sheet_' + rp);
                                            if (ss) { var so = JSON.parse(ss); pSrc = so['_portraitImage'] || null; }
                                        } catch (e2) {}
                                    }
                                    if (!pSrc) {
                                        try {
                                            var mn = typeof window.getPlayerName === 'function' ? window.getPlayerName() : null;
                                            if (mn && mn === rp) pSrc = appStorage.getItem('coc_character_portrait') || null;
                                        } catch (e2) {}
                                    }
                                    av = document.createElement('div');
                                    av.style.cssText = 'width:16px;height:16px;border-radius:50%;overflow:hidden;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;vertical-align:middle;margin-right:4px;';
                                    if (pSrc) {
                                        av.style.background = 'transparent';
                                        var ai = document.createElement('img');
                                        ai.src = pSrc;
                                        ai.style.cssText = 'width:100%;height:100%;object-fit:cover;';
                                        av.appendChild(ai);
                                    } else {
                                        var dn = roll.displayName || rp || '?';
                                        var ini = dn.charAt(0).toUpperCase();
                                        var hu = 0;
                                        for (var ci = 0; ci < rp.length; ci++) hu += rp.charCodeAt(ci);
                                        hu = hu % 360;
                                        av.style.background = 'hsl(' + hu + ',50%,40%)';
                                        av.style.color = 'white';
                                        av.style.fontSize = '9px';
                                        av.style.fontWeight = 'bold';
                                        av.textContent = ini;
                                    }
                                }
                                if (av) rpDiv.insertBefore(av, rpDiv.firstChild);
                            } catch (e) { /* avatar creation failed */ }
                        }

                        entry.dataset.timestamp = ts;

                        // Add tooltip
                        const rollDate = roll.timestamp;
                        const playerName = roll.playerName || roll.displayName || (typeof window.getPlayerName === 'function' ? window.getPlayerName() : 'Unknown');
                        entry.title = `Rolled: ${rollDate.toLocaleDateString()} ${rollDate.toLocaleTimeString()} | Character: ${playerName}`;

                        // Append in chronological order (oldest first, newest last)
                        fragment.appendChild(entry);
                    }
                });

                // Add a "History Restored" marker at the end (after historical rolls, before new ones)
                if (historyToRender.length > 0) {
                    const marker = document.createElement('div');
                    marker.style.cssText = "text-align: center; color: #888; font-size: 10px; margin: 10px 0; border-top: 1px dashed #ccc;";
                    marker.textContent = "--- History Restored ---";
                    fragment.appendChild(marker);
                }

                // Append to log (history at top, new rolls will be added below)
                log.appendChild(fragment);
            }
        }
    } catch (e) {
        console.error("restoreDiceHistory: Error restoring history", e);
    }
}

function restoreChatHistoryFromLocalStorage() {
    try {
        const stored = appStorage.getItem('coc_chat_history');
        if (!stored) return;
        const populateMixedFromFallback = !window.cocMixedLogAuthoritativeFromRaw;

        const parsed = JSON.parse(stored);
        const FOUR_HOURS = 4 * 60 * 60 * 1000;
        const now = Date.now();

        // Check if a message is a status warning (HP/MP/SAN alerts)
        const isStatusWarning = (text) => {
            if (!text) return false;
            return text.includes('is unconscious') ||
                   text.includes('is UNCONSCIOUS') ||
                   text.includes('is DYING') ||
                   text.includes('is dead') ||
                   text.includes('MAJOR WOUND') ||
                   text.includes('INSTANT DEATH') ||
                   text.includes('survival roll') ||
                   text.includes('weekly healing');
        };

        let filteredCount = 0;
        parsed.forEach((msg, index) => {
            const sourceTime = new Date(msg.timestamp);
            const sourceMillis = sourceTime.getTime();
            const receivedMillis = msg.receivedAt != null
                ? new Date(msg.receivedAt).getTime()
                : (isNaN(sourceMillis) ? (now + index) : Math.min(sourceMillis, now));
            const messageData = {
                ...msg,
                timestamp: new Date(isNaN(sourceMillis) ? now : sourceMillis),
                receivedAt: new Date(isNaN(receivedMillis) ? now : receivedMillis)
            };

            // Skip old status warnings (> 4 hours old)
            if (isStatusWarning(msg.message)) {
                const msgTime = messageData.timestamp.getTime();
                if (now - msgTime > FOUR_HOURS) {
                    filteredCount++;
                    return; // Skip this old warning
                }
            }

            const exists = window.chatMessageHistory.some(m =>
                m.timestamp.getTime() === messageData.timestamp.getTime() &&
                m.from === messageData.from &&
                m.message === messageData.message
            );
            if (!exists) {
                window.chatMessageHistory.push(messageData);
                if (populateMixedFromFallback) {
                    pushMixedLogEvent(buildMixedChatEvent(messageData));
                }
            }
        });
        window.chatMessageHistory.sort((a, b) => {
            const aReceived = a.receivedAt instanceof Date ? a.receivedAt.getTime() : new Date(a.receivedAt || a.timestamp || 0).getTime();
            const bReceived = b.receivedAt instanceof Date ? b.receivedAt.getTime() : new Date(b.receivedAt || b.timestamp || 0).getTime();
            return aReceived - bReceived;
        });

        // Save back to localStorage without the old warnings
        if (filteredCount > 0) {
            saveChatHistoryToLocalStorage();
        }
    } catch (e) { }
}

// =============================================================================
// CHARACTER STORAGE
// =============================================================================

function getAllCharacters() {
    let stored = appStorage.getItem(CHARACTERS_KEY);

    // Migrate from old key 'coc_characters' to new key 'coc_characters_list'
    if (!stored) {
        const oldKey = 'coc_characters';
        const oldData = appStorage.getItem(oldKey);
        if (oldData) {
            // Migrate to new key
            appStorage.setItem(CHARACTERS_KEY, oldData);
            appStorage.removeItem(oldKey);
            stored = oldData;
        }
    }

    return stored ? JSON.parse(stored) : [];
}

function saveAllCharacters(characters) {
    appStorage.setItem(CHARACTERS_KEY, JSON.stringify(characters));
}

function getCurrentCharacterID() {
    return appStorage.getItem(CURRENT_CHARACTER_ID_KEY) || null;
}

function setCurrentCharacterID(id) {
    if (id) {
        appStorage.setItem(CURRENT_CHARACTER_ID_KEY, id);
    } else {
        appStorage.removeItem(CURRENT_CHARACTER_ID_KEY);
    }
}

// =============================================================================
// PER-CHARACTER PORTRAIT STORAGE
// =============================================================================
// Portraits are stored as separate appStorage entries (coc_portrait_{id}) instead
// of being embedded inside character objects. This keeps coc_characters_list small.

function getCharPortrait(charId) {
    if (!charId) return null;
    return appStorage.getItem(PORTRAIT_PER_CHAR_PREFIX + charId) || null;
}

function setCharPortrait(charId, data) {
    if (!charId) return;
    const key = PORTRAIT_PER_CHAR_PREFIX + charId;
    if (data) {
        appStorage.setItem(key, data);
    } else {
        appStorage.removeItem(key);
    }
}

// Returns the portrait data URL for a character, checking per-char key first,
// then falling back to the (legacy) character.portrait embedded string.
function resolveCharPortrait(character) {
    if (!character) return null;
    const perCharPortrait = character.id ? getCharPortrait(character.id) : null;
    if (perCharPortrait) return perCharPortrait;
    // Legacy fallback: portrait embedded in character object
    return (typeof character.portrait === 'string' && character.portrait) ? character.portrait : null;
}

window.getCharPortrait = getCharPortrait;
window.setCharPortrait = setCharPortrait;
window.resolveCharPortrait = resolveCharPortrait;

function setLastActiveCharacterForSystem(system, charId) {
    const normalized = normalizeSystemId(system);
    if (normalized && charId) {
        appStorage.setItem(`coc_last_active_${normalized}`, charId);
    }
}

function getLastActiveCharacterForSystem(system) {
    const normalized = normalizeSystemId(system);
    if (!normalized) return null;
    let val = appStorage.getItem(`coc_last_active_${normalized}`);
    if (!val && normalized === 'coc-7e-1920') {
        val = appStorage.getItem('coc_last_active_coc-7e');
    }
    return val;
}

function generateCharacterID() {
    return 'char_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
}

function saveCurrentCharacter() {
    // Don't save before system is fully initialized - the sheet DOM may not exist yet,
    // causing getAllFields to capture incomplete data (missing name, skills, etc.)
    // that would overwrite the saved character data
    if (!window.systemInitializationComplete) return;
    if (window.isApplyingRemoteSheetSync) return;
    // Don't save while loadCharacter is in progress — the DOM may be mid-rebuild
    // (sheet HTML replaced, fields empty/default). Saving now would overwrite stored data.
    if (window.isLoadingCharacter) return;

    let currentID = getCurrentCharacterID();
    if (!currentID) {
        // First-time save path: create an initial character, then continue saving
        // the current form data in the same autosave cycle.
        migrateLegacyCharacter();
        currentID = getCurrentCharacterID();
        if (!currentID) return;
    }

    if (typeof getAllFields !== 'function') return;

    const characters = getAllCharacters();
    let charIndex = characters.findIndex(c => c.id === currentID);

    const data = getAllFields();
    const portraitData = appStorage.getItem(PORTRAIT_KEY);

    let characterName;
    if (data._sheetType === 'monster') {
        const monsterTypeField = document.getElementById('monster_type');
        characterName = monsterTypeField && monsterTypeField.value ? monsterTypeField.value : 'Unnamed Monster';
    } else {
        characterName = getCharacterNameFromForm();
    }

    const selectedSystemRaw = typeof getSelectedSystem === 'function' ? getSelectedSystem() : null;
    const selectedSystem = normalizeSystemId(selectedSystemRaw);

    // Store portrait in per-character key (keeps character list JSON small)
    setCharPortrait(currentID, portraitData);

    // If character doesn't exist in list, create it (handles orphaned IDs)
    if (charIndex === -1) {
        const newChar = {
            id: currentID,
            name: characterName || 'New Character',
            created: Date.now(),
            lastModified: Date.now(),
            data: data,
            portrait: null,
            system: selectedSystem
        };
        characters.push(newChar);
        saveAllCharacters(characters);
        return;
    }

    characters[charIndex].data = data;
    // Clear any legacy embedded portrait — it now lives in the per-char key above
    characters[charIndex].portrait = null;
    // Only update name if the form has a real name — avoid overwriting
    // a good saved name with "Unnamed Character" when the form field is empty
    // (e.g., during system switch or sheet DOM rebuild)
    if (characterName && characterName !== 'Unnamed Character' && characterName !== 'Unnamed Monster') {
        characters[charIndex].name = characterName;
    }
    characters[charIndex].lastModified = Date.now();

    if (selectedSystem) {
        characters[charIndex].system = selectedSystem;
    }

    saveAllCharacters(characters);
}

async function loadCharacter(id) {
    if (window.wizardState && window.wizardState.isOpen) return;

    try {
        window.isLoadingCharacter = true;

        // Reset sync state when switching characters so new character gets synced
        if (typeof window.resetSyncState === 'function') {
            window.resetSyncState();
        }

        const characters = getAllCharacters();
        const character = characters.find(c => c.id === id);

        if (!character) {
            return;
        }

        // Determine the system to use - character's saved system, or fall back to currently selected
        const currentSystemRaw = typeof getSelectedSystem === 'function' ? getSelectedSystem() : null;
        const currentSystem = normalizeSystemId(currentSystemRaw);
        let systemToUse = normalizeSystemId(character.system);

        if (!systemToUse) {
            // Character has no saved system - use currently selected
            systemToUse = currentSystem;
            // Save the system to the character for future loads
            if (systemToUse) {
                character.system = systemToUse;

                const characters = getAllCharacters();
                const idx = characters.findIndex(c => c.id === id);
                if (idx !== -1) {
                    characters[idx].system = systemToUse;
                    saveAllCharacters(characters);
                }
            }
        }

        // Only initialize system if it differs from current, or if there's no current system
        // This prevents overwriting the user's selected system when loading characters during initialization
        const needsSystemSwitch = systemToUse && (!currentSystem || systemToUse !== currentSystem);

        // For systems with dynamic sheet loading, ALWAYS call initializeSystem to ensure sheet is loaded
        // Even if the system hasn't changed, the sheet DOM might not exist on page reload
        // ALL systems now use dynamic sheet generation from element-positions.js
        const dynamicSystems = ['coc-1990s', 'coc-5e-1890s', 'coc-5e-1920s', 'coc-7e-1920', 'coc-7e-modern', 'cthulhu-now', 'coc-4e'];
        const isDynamicSystem = systemToUse && dynamicSystems.some(s =>
            systemToUse === s || systemToUse.startsWith(s)
        );
        const needsSheetLoad = needsSystemSwitch || isDynamicSystem;

        if (needsSheetLoad && typeof setSelectedSystem === 'function' && typeof initializeSystem === 'function') {
            setSelectedSystem(systemToUse);
            // AWAIT to ensure dynamic sheets are loaded before populating fields
            await initializeSystem(systemToUse);


            // For all dynamic systems, add a delay to ensure DOM is fully settled
            // after innerHTML replacement
            if (isDynamicSystem) {
                // Wait for multiple animation frames to ensure DOM is fully ready
                await new Promise(resolve => setTimeout(resolve, 600));

                // Safety check: ensure Name field is present (sheet loaded) before setting fields
                // This prevents race condition where setAllFields runs before dynamic sheet is ready
                let attempts = 0;
                while ((!document.getElementById('name') && !document.getElementById('sheet-front')) && attempts < 15) {
                    await new Promise(resolve => setTimeout(resolve, 50));
                    attempts++;
                }
            }
        }

        if (typeof setAllFields === 'function' && character.data) {
            setAllFields(character.data);

            // For 1990s: Initialize fixed weapons (Fist/Punch, Head Butt, Kick, Grapple)
            // Must be called AFTER setAllFields to fill any empty weapon fields with defaults
            if (systemToUse === 'coc-1990s' && typeof window.initializeFixedWeapons1990s === 'function') {
                window.initializeFixedWeapons1990s();
            }
        }

        // Load portrait: prefer per-char key, fall back to legacy embedded portrait
        {
            const portraitData = resolveCharPortrait(character);
            if (portraitData) {
                // Lazy-migrate: if portrait came from legacy embedded field, move it to per-char key
                if (!getCharPortrait(character.id) && typeof character.portrait === 'string' && character.portrait) {
                    setCharPortrait(character.id, character.portrait);
                    // Clear the embedded copy from the saved character object
                    const allChars = getAllCharacters();
                    const idx = allChars.findIndex(c => c.id === character.id);
                    if (idx !== -1) {
                        allChars[idx].portrait = null;
                        saveAllCharacters(allChars);
                    }
                }
                appStorage.setItem(PORTRAIT_KEY, portraitData);
                if (typeof loadPortraitFromData === 'function') loadPortraitFromData(portraitData);
            } else {
                appStorage.removeItem(PORTRAIT_KEY);
                if (typeof clearPortrait === 'function') clearPortrait();
            }
        }

        // RE-SUBSCRIBE WebSocket with correct player name.
        // The WS may have subscribed as 'Investigator' (default) before the sheet loaded.
        // Now that setAllFields() has populated the name field, re-subscribe so the
        // server knows which identity this WS client has (for QUEUE_MESSAGE routing).
        if (window.TSimWebSocket && typeof window.TSimWebSocket.resubscribe === 'function') {
            window.TSimWebSocket.resubscribe();
        }

        // TRIGGER DICE HISTORY RESTORATION
        // Now that the name is definitively set by setAllFields(), we can safely sync with the server.
        // This replaces the unreliable "wait loop" in player-rolls.js
        if (typeof window.loadRollHistory === 'function') {
            // Add a tiny microtask delay to ensure the name input value is propogated to the DOM getter
            setTimeout(() => {
                window.loadRollHistory();
            }, 0);
        }

        if (typeof updateMagicPointVisibility === 'function') updateMagicPointVisibility();
        if (typeof updateHitPointVisibility === 'function') updateHitPointVisibility();
        if (typeof updateSanityPointVisibility === 'function') updateSanityPointVisibility();

        // Recalculate derived stats (Idea, Luck, Know, Damage Bonus, MaxSan) after loading character
        if (typeof updateDerivedStatsFromRuleset === 'function') {
            updateDerivedStatsFromRuleset();
        }
        if (typeof window.ensurePointGridsSetFromStats === 'function') {
            window.ensurePointGridsSetFromStats();
        }

        // Force correct text colors after character load (1990s uses black, not blue typewriter)
        // Must use window. prefix since storage.js is in IIFE scope
        if (typeof window.forceTextColorsOnLoad === 'function') {
            setTimeout(() => window.forceTextColorsOnLoad(), 100);
        }

        // Refresh all skill tooltips after character data is loaded
        if (typeof window.refreshAllSkillTooltips === 'function') {
            setTimeout(() => window.refreshAllSkillTooltips(), 150);
        }

        if (typeof getAllFields === 'function') {
            currentUndoState = getAllFields();
        }

        window.undoStack = [];
        window.redoStack = [];

        setCurrentCharacterID(id);

        const select = document.getElementById('characterSelect');
        if (select) select.value = id;

    } catch (error) {
        // Error loading character - handled silently
    } finally {
        // ALWAYS reset loading flag, even if an error occurred
        window.isLoadingCharacter = false;
    }

    // For players: start polling if character now has a valid name
    if (typeof window.isKeeperMode === 'function' && !window.isKeeperMode()) {
        const nameField = document.getElementById('name');
        const hasName = nameField && nameField.value && nameField.value.trim().length > 0;
        if (hasName && window.networkManager && typeof window.networkManager.startPolling === 'function') {
            // Polling is managed by loadRollHistory sequence now.
            // We do NOT start it here to avoid race conditions.
        }

        // Sync newly loaded character to keeper (with small delay to ensure fields are settled)
        if (hasName && typeof window.forceInitialSheetSync === 'function') {
            if (window.skipNextInitialSheetSync) {
                window.skipNextInitialSheetSync = false;
            } else {
                setTimeout(() => {
                    window.forceInitialSheetSync('SL');
                }, 500);
            }
        }
    }
}

async function deleteCurrentCharacter() {
    const currentID = getCurrentCharacterID();
    const isMonster = isMonsterSheetActive();
    const entityType = isMonster ? 'monster' : 'character';
    const entityTypeCapitalized = entityType.charAt(0).toUpperCase() + entityType.slice(1);

    if (!currentID) {
        await showCustomAlert(`No ${entityType} selected`, {
            title: 'Nothing Selected',
            type: 'info',
            icon: 'ℹ️'
        });
        return;
    }

    const characters = getAllCharacters();
    const character = characters.find(c => c.id === currentID);

    if (!character) {
        await showCustomAlert(`${entityTypeCapitalized} not found`, {
            title: 'Not Found',
            type: 'warning',
            icon: '⚠️'
        });
        return;
    }

    const confirmed = await showCustomConfirm(
        `Delete ${entityType} "${character.name}"?\n\nThis cannot be undone.`,
        {
            title: `Delete ${entityTypeCapitalized}`,
            type: 'danger',
            icon: '🗑️',
            confirmText: 'Delete',
            cancelText: 'Cancel',
            confirmDanger: true
        }
    );

    if (!confirmed) return;

    const filtered = characters.filter(c => c.id !== currentID);
    saveAllCharacters(filtered);

    setCurrentCharacterID(null);
    updateCharacterSelect();

    if (isMonster) {
        // Monster deletion logic
        const remainingMonsters = filtered.filter(c => c.data && c.data._sheetType === 'monster');

        if (remainingMonsters.length > 0) {
            loadCharacter(remainingMonsters[0].id);
        } else {
            // Create new monster if none left
            if (typeof generateUniqueMonsterName === 'function' && typeof switchSheetType === 'function') {
                const uniqueName = generateUniqueMonsterName();
                const newMonster = {
                    id: generateCharacterID(),
                    name: uniqueName,
                    created: Date.now(),
                    lastModified: Date.now(),
                    data: { _sheetType: 'monster', monster_type: uniqueName },
                    portrait: null,
                    sheetType: 'monster'
                };
                filtered.push(newMonster);
                saveAllCharacters(filtered);
                setCurrentCharacterID(newMonster.id);
                switchSheetType('monster');
                if (typeof clearAllFields === 'function') clearAllFields();
                loadCharacter(newMonster.id);
            }
        }
    } else {
        // Character deletion logic
        if (filtered.length > 0) {
            loadCharacter(filtered[0].id);
        }
    }

    await showCustomAlert(`${entityTypeCapitalized} deleted`, {
        title: 'Deleted',
        type: 'success',
        icon: '✅'
    });
}

function updateCharacterNameDatalist(characters) {
    const dropdownList = document.getElementById('nameDropdownList');
    const dropdownBtn = document.getElementById('nameDropdownBtn');
    if (!dropdownList || !dropdownBtn) return;

    dropdownList.innerHTML = '';
    if (characters.length > 1) {
        dropdownBtn.style.display = 'block';
        const sortedCharacters = [...characters].sort((a, b) =>
            a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
        );

        sortedCharacters.forEach(char => {
            const item = document.createElement('div');
            item.className = 'name-dropdown-item';
            item.textContent = char.name;

            // Check if dark mode is active (simple check, or use computed style)
            const isDarkMode = document.body.classList.contains('dark-mode');
            const borderColor = isDarkMode ? '#555' : '#eee';
            const normalBg = isDarkMode ? '#2a2a2a' : 'white';
            const hoverBg = isDarkMode ? '#333333' : '#f0f0f0';
            const textColor = isDarkMode ? '#e0e0e0' : '#000';

            item.style.cssText = `padding: 5px 10px; cursor: pointer; border-bottom: 1px solid ${borderColor}; color: ${textColor};`;

            item.addEventListener('mouseenter', () => { item.style.background = hoverBg; });
            item.addEventListener('mouseleave', () => { item.style.background = normalBg; });

            item.addEventListener('click', () => {
                if (char.id !== getCurrentCharacterID()) {
                    loadCharacter(char.id);
                    updateCharacterSelect();
                }
                dropdownList.style.display = 'none';
            });
            dropdownList.appendChild(item);
        });
    } else {
        dropdownBtn.style.display = 'none';
    }
}

function getCharacterNameFromForm() {
    const nameField = document.getElementById('name');
    return nameField && nameField.value ? nameField.value : 'Unnamed Character';
}

function isMonsterSheetActive() {
    const monsterSheet = document.getElementById('sheetContainerMonster');
    if (!monsterSheet) return false;

    const style = window.getComputedStyle(monsterSheet);
    if (style.display === 'none') return false;

    const allSheets = [
        document.getElementById('sheetContainerFront'),
        document.getElementById('sheetContainerBack'),
        document.getElementById('sheetContainerMonster')
    ].filter(sheet => sheet && window.getComputedStyle(sheet).display !== 'none');

    if (allSheets.length === 0) return false;

    let highestZIndex = -1;
    let topSheet = null;
    allSheets.forEach(sheet => {
        const zIndex = parseInt(window.getComputedStyle(sheet).zIndex) || 0;
        if (zIndex > highestZIndex) {
            highestZIndex = zIndex;
            topSheet = sheet;
        }
    });

    return topSheet === monsterSheet;
}

function filterMonsterData(data) {
    const monsterFields = {};

    const monsterStats = ['monster_str', 'monster_con', 'monster_siz', 'monster_int',
        'monster_pow', 'monster_dex', 'monster_hp_stat', 'monster_edu'];
    monsterStats.forEach(field => {
        if (data[field] !== undefined) monsterFields[field] = data[field];
    });

    const moveFields = ['monster_move', 'monster_move2', 'monster_move3'];
    moveFields.forEach(field => {
        if (data[field] !== undefined) monsterFields[field] = data[field];
    });

    for (let i = 1; i <= 9; i++) {
        const field = `monster_spell${i}`;
        if (data[field] !== undefined) monsterFields[field] = data[field];
    }

    const basicFields = ['monster_type', 'monster_san_loss', 'monster_armor'];
    basicFields.forEach(field => {
        if (data[field] !== undefined) monsterFields[field] = data[field];
    });

    for (let i = 1; i <= 3; i++) {
        const weaponFields = ['name', 'attack', 'parry', 'damage', 'hp'];
        weaponFields.forEach(f => {
            const field = `monster_weapon${i}_${f}`;
            if (data[field] !== undefined) monsterFields[field] = data[field];
        });
    }

    for (let i = 1; i <= 6; i++) {
        const skillFields = ['name', 'val'];
        skillFields.forEach(f => {
            const field = `monster_skill${i}_${f}`;
            if (data[field] !== undefined) monsterFields[field] = data[field];
        });
    }

    // Description
    if (data['monster_description'] !== undefined) monsterFields['monster_description'] = data['monster_description'];

    // Type flag
    monsterFields['_sheetType'] = 'monster';

    return monsterFields;
}

// saveCharacterSet and loadCharacterSet functionality is now integrated into
// saveCharacterToFile and loadCharacterFromFile in text-import.js

function migrateLegacyCharacter() {
    const legacyData = appStorage.getItem(STORAGE_KEY);
    const selectedSystem = normalizeSystemId(
        typeof getSelectedSystem === 'function' ? getSelectedSystem() : null
    );

    if (!legacyData) {
        // Only create initial character if a system is selected
        if (!selectedSystem) {
            return; // Wait for system selection
        }

        // Create initial blank character
        const newCharID = generateCharacterID();
        const newChar = {
            id: newCharID,
            name: 'New Character',
            created: Date.now(),
            lastModified: Date.now(),
            data: {},
            portrait: null,
            system: selectedSystem
        };

        saveAllCharacters([newChar]);
        setCurrentCharacterID(newCharID);
        return;
    }

    // Migrate existing legacy data
    try {
        const data = JSON.parse(legacyData);
        const portrait = appStorage.getItem(PORTRAIT_KEY);

        const newCharID = generateCharacterID();
        const newChar = {
            id: newCharID,
            name: data.name || 'Migrated Character',
            created: Date.now(),
            lastModified: Date.now(),
            data: data,
            portrait: null, // portrait lives in per-char key, not in the object
            system: selectedSystem || 'coc-7e' // For legacy migration, default to 7e if no system
        };
        // Store portrait in per-char key to keep character JSON small
        if (portrait) setCharPortrait(newCharID, portrait);

        saveAllCharacters([newChar]);
        setCurrentCharacterID(newCharID);

        // Remove legacy
        appStorage.removeItem(STORAGE_KEY);

    } catch (e) {
        // Migration failed silently
    }
}

// Track if character system has been initialized (prevent multiple initializations)
let characterSystemInitialized = false;
let characterSystemInitializing = false;

// Clean old status warnings from localStorage (runs on page load)
// This ensures days-old "unconscious", "dying", etc. warnings are removed
function cleanOldStatusWarningsFromStorage() {
    try {
        const stored = appStorage.getItem('coc_chat_history');
        if (!stored) return;

        const parsed = JSON.parse(stored);
        const FOUR_HOURS = 4 * 60 * 60 * 1000;
        const now = Date.now();

        // Check if a message is a status warning (HP/MP/SAN alerts)
        const isStatusWarning = (text) => {
            if (!text) return false;
            return text.includes('is unconscious') ||
                   text.includes('is UNCONSCIOUS') ||
                   text.includes('is DYING') ||
                   text.includes('is dead') ||
                   text.includes('MAJOR WOUND') ||
                   text.includes('INSTANT DEATH') ||
                   text.includes('survival roll') ||
                   text.includes('weekly healing');
        };

        // Filter out old status warnings
        const filtered = parsed.filter(msg => {
            if (isStatusWarning(msg.message)) {
                const msgTime = typeof msg.timestamp === 'number' ? msg.timestamp : new Date(msg.timestamp).getTime();
                if (now - msgTime > FOUR_HOURS) {
                    return false; // Remove old status warning
                }
            }
            return true;
        });

        // Save cleaned history back to localStorage if anything was removed
        if (filtered.length !== parsed.length) {
            appStorage.setItem('coc_chat_history', JSON.stringify(filtered));
        }
    } catch (e) {
        // Silently ignore errors
    }
}

// Run cleanup on module load
cleanOldStatusWarningsFromStorage();

// =============================================================================
// ONE-TIME PORTRAIT MIGRATION
// =============================================================================
// Sweep every character that still has a base64 portrait embedded directly in
// the character object (old format).  Move the data to the per-char key and
// set character.portrait = null so coc_characters_list stays small.
// Runs once per session, deferred so it does not block page load.
(function _migrateEmbeddedPortraits() {
    const DONE_FLAG = 'coc_portrait_migration_v1_done';
    if (appStorage.getItem(DONE_FLAG)) return; // already ran

    setTimeout(function () {
        try {
            const characters = getAllCharacters();
            let changed = false;

            characters.forEach(function (c) {
                if (typeof c.portrait === 'string' && c.portrait.length > 0) {
                    setCharPortrait(c.id, c.portrait);
                    c.portrait = null;
                    changed = true;
                }
            });

            if (changed) {
                saveAllCharacters(characters);
            }

            appStorage.setItem(DONE_FLAG, '1');
        } catch (e) {
            // Silent — will retry next session if flag was not set
        }
    }, 2000); // 2-second delay keeps startup snappy
}());

function _setupUninitializedSheetInterceptor(charId, system) {
    return;
}

async function initializeCharacterSystem() {
    // Prevent multiple simultaneous initializations
    if (characterSystemInitializing) {
        return;
    }

    // Skip if already initialized
    if (characterSystemInitialized) {
        return;
    }

    // Don't initialize characters if no system is selected yet
    // The system selection screen should appear first
    const selectedSystemRaw = typeof getSelectedSystem === 'function' ? getSelectedSystem() : null;
    if (!selectedSystemRaw) {
        // No system selected - wait for user to select one
        // System selection will trigger character initialization
        return;
    }

    // Normalize the selected system for consistent comparison
    // e.g., 'coc-7e' -> 'coc-7e-1920'
    const selectedSystem = normalizeSystemId(selectedSystemRaw);


    // Force specific system if pending switch flag exists
    let forcedSystem = appStorage.getItem('pending_system_switch');
    if (forcedSystem) {
        appStorage.removeItem('pending_system_switch');

        // Ensure this is the selected system
        setSelectedSystem(forcedSystem);

        // Normalize
        forcedSystem = normalizeSystemId(forcedSystem);

    }

    // Use forcedSystem if available, otherwise selectedSystem
    const targetSystem = forcedSystem || selectedSystem;

    // Mark as initializing to prevent concurrent calls
    characterSystemInitializing = true;

    // Ensure one character exists
    const currentID = getCurrentCharacterID();
    let characters = getAllCharacters();

    if (characters.length === 0) {
        migrateLegacyCharacter();
        // Re-fetch characters after migration - the new character was just added
        characters = getAllCharacters();
    }

    // Filter characters by the TARGET system
    const systemCharacters = characters.filter(c => {
        const normalized = normalizeSystemId(c.system);
        return normalized === targetSystem || (!normalized && targetSystem === 'coc-7e-1920'); // defaulting legacy to 1920s
    });

    // Normalize stored system IDs on the characters list (in-place) to prevent future mismatches
    let normalizedAny = false;
    characters.forEach((c, idx) => {
        const normalized = normalizeSystemId(c.system);
        if (normalized && normalized !== c.system) {
            characters[idx].system = normalized;
            normalizedAny = true;
        }
    });
    if (normalizedAny) {
        saveAllCharacters(characters);
    }

    // Check if current character belongs to this system
    const currentCharInSystem = currentID && systemCharacters.find(c => c.id === currentID);

    if (!currentCharInSystem) {
        // Current character is from a different system - select first for this system
        if (systemCharacters.length > 0) {
            setCurrentCharacterID(systemCharacters[0].id);
        } else {
            // Core PWA no longer prompts for investigator names; apps own naming.
            let characterName = typeof window.generateUniqueCharacterName === 'function'
                ? window.generateUniqueCharacterName()
                : 'New Investigator';

            if (typeof window.generateCharacterID === 'function' && typeof window.saveAllCharacters === 'function') {
                const newId = window.generateCharacterID();
                const newChar = {
                    id: newId,
                    name: characterName,
                    created: Date.now(),
                    lastModified: Date.now(),
                    data: { name: characterName, _sheetType: 'character' },
                    portrait: null,
                    sheetType: 'character',
                    system: targetSystem
                };
                characters.push(newChar);
                saveAllCharacters(characters);
                setCurrentCharacterID(newId);
            } else {
                setCurrentCharacterID(null);
            }
        }
    }

    // Load current - AWAIT to ensure dynamic sheets are loaded before continuing
    const activeID = getCurrentCharacterID();
    if (activeID) {
        window.historyLoadedOnce = false; // Flag for loadCharacter
        await loadCharacter(activeID);

        _setupUninitializedSheetInterceptor(activeID, targetSystem);
    }

    // Restore history from local storage (three mechanisms for reliability)
    // 1. Replay the raw combined server log first so receive order survives reload.
    if (typeof window.replayServerLog === 'function') {
        window.replayServerLog();
    }
    // 2. JSON array restore as fallback for entries not present in the raw log.
    if (typeof window.restoreDiceHistoryFromLocalStorage === 'function') {
        window.restoreDiceHistoryFromLocalStorage();
    }
    // 3. Individual entry restore (v6.870 mechanism)
    restoreRollEntries();
    if (typeof window.restoreChatHistoryFromLocalStorage === 'function') {
        window.restoreChatHistoryFromLocalStorage();
    }
    if (rebuildRawServerLogFromCurrentHistories() && typeof window.replayServerLog === 'function') {
        window.replayServerLog();
    }
    // Restore Player Rolls panel from localStorage history
    if (typeof window.restorePlayerRollsFromHistory === 'function') {
        window.restorePlayerRollsFromHistory();
    }

    updateCharacterSelect();

    // Mark as initialized
    characterSystemInitialized = true;
    characterSystemInitializing = false;
}

// Reset initialization state (called when switching systems)
function resetCharacterSystemInit() {
    characterSystemInitialized = false;
    characterSystemInitializing = false;
}

function autoSaveCharacter() {
    saveCurrentCharacter();
}

// Export functions to window
window.saveUndoState = saveUndoState;
window.performUndo = performUndo;
window.performRedo = performRedo;
window.addDiceRollToHistory = addDiceRollToHistory;
window.addChatMessageToHistory = addChatMessageToHistory;
window.saveDiceHistoryToLocalStorage = saveDiceHistoryToLocalStorage;
window.saveChatHistoryToLocalStorage = saveChatHistoryToLocalStorage;
window.restoreDiceHistoryFromLocalStorage = restoreDiceHistoryFromLocalStorage;
window.restoreChatHistoryFromLocalStorage = restoreChatHistoryFromLocalStorage;
window.saveRollEntry = saveRollEntry;
window.restoreRollEntries = restoreRollEntries;
window.getAllCharacters = getAllCharacters;
window.saveAllCharacters = saveAllCharacters;
window.getCurrentCharacterID = getCurrentCharacterID;
window.setCurrentCharacterID = setCurrentCharacterID;
window.saveCurrentCharacter = saveCurrentCharacter;
window.loadCharacter = loadCharacter;
window.setLastActiveCharacterForSystem = setLastActiveCharacterForSystem;
window.getLastActiveCharacterForSystem = getLastActiveCharacterForSystem;
window.deleteCurrentCharacter = deleteCurrentCharacter;
// updateCharacterSelect is defined in text-import.js - don't overwrite here
// saveCharacterSet and loadCharacterSet now integrated into saveCharacterToFile/loadCharacterFromFile
window.migrateLegacyCharacter = migrateLegacyCharacter;
window.initializeCharacterSystem = initializeCharacterSystem;
window.resetCharacterSystemInit = resetCharacterSystemInit;
window.autoSaveCharacter = autoSaveCharacter;
window.filterMonsterData = filterMonsterData;
window.getCharacterNameFromForm = getCharacterNameFromForm;
window.updateCharacterNameDatalist = updateCharacterNameDatalist;

// Check if a character display name is already in use by another character.
// Compares against both c.name (list display) and c.data.name (form field).
// excludeId: optional character ID to exclude from the check (for rename scenarios).
window.isCharacterNameInUse = function(name, excludeId) {
    if (!name || !name.trim()) return false;
    const lc = name.trim().toLowerCase();
    const characters = getAllCharacters();
    return characters.some(c => {
        if (excludeId && c.id === excludeId) return false;
        if (c.name && c.name.toLowerCase() === lc) return true;
        if (c.data && c.data.name && c.data.name.toLowerCase() === lc) return true;
        return false;
    });
};
