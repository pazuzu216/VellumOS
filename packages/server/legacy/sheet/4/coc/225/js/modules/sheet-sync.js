// Sheet Sync Module - Character sheet synchronization between player and keeper
// Extracted from app.js for better code organization

(function() {
    'use strict';

    // ===== Player portrait storage — per-session key (keeps player sheet JSON slim) =====
    const PLAYER_PORTRAIT_PREFIX = 'coc_player_portrait_';
    const PLAYER_PORTRAIT_MIGRATION_FLAG = 'coc_player_portrait_migration_v1_done';
    const keeperPortraitPreviews = new Map();

    function releaseKeeperPortraitPreview(key) {
        const cached = keeperPortraitPreviews.get(key);
        if (cached && cached.url) URL.revokeObjectURL(cached.url);
        keeperPortraitPreviews.delete(key);
    }

    function getKeeperPortraitPreview(key, portrait) {
        const source = String(portrait || '');
        const cached = keeperPortraitPreviews.get(key);
        if (cached && cached.source === source) return cached.url;
        releaseKeeperPortraitPreview(key);
        if (!source) return null;
        if (!source.startsWith('data:')) return source;
        // Object URLs keep large portraits out of the bounded IPC list. Never persist these URLs.
        if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
        let url = null;
        try {
            const comma = source.indexOf(',');
            const metadata = source.slice(5, comma);
            const mime = metadata.split(';')[0];
            if (comma < 0 || !/^image\//i.test(mime)) throw new Error('INVALID_PORTRAIT_IMAGE');
            const content = source.slice(comma + 1);
            let bytes;
            if (/;base64(?:;|$)/i.test(metadata)) {
                const binary = atob(content);
                bytes = new Uint8Array(binary.length);
                for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            } else {
                bytes = decodeURIComponent(content);
            }
            url = URL.createObjectURL(new Blob([bytes], { type: mime }));
        } catch (error) {
            console.warn('[SheetSync] Portrait preview unavailable:', error.message);
        }
        keeperPortraitPreviews.set(key, { source: source, url: url });
        return url;
    }

    if (typeof window.addEventListener === 'function') {
        window.addEventListener('beforeunload', function () {
            for (const key of keeperPortraitPreviews.keys()) releaseKeeperPortraitPreview(key);
        });
    }

    function getPlayerPortrait(sessionName) {
        if (!sessionName) return '';
        return appStorage.getItem(PLAYER_PORTRAIT_PREFIX + sessionName) || '';
    }
    function setPlayerPortrait(sessionName, data) {
        if (!sessionName) return;
        if (data) appStorage.setItem(PLAYER_PORTRAIT_PREFIX + sessionName, data);
        else appStorage.removeItem(PLAYER_PORTRAIT_PREFIX + sessionName);
    }
    function clearPlayerPortrait(sessionName) {
        if (!sessionName) return;
        appStorage.removeItem(PLAYER_PORTRAIT_PREFIX + sessionName);
    }

    // ===== LZ-STRING COMPRESSION =====
    // Minimal LZ-String implementation for URL-safe compression
    // Based on lz-string by pieroxy (MIT License)
    const LZString = (function() {
        const keyStrUriSafe = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-$";
        const baseReverseDic = {};

        function getBaseValue(alphabet, character) {
            if (!baseReverseDic[alphabet]) {
                baseReverseDic[alphabet] = {};
                for (let i = 0; i < alphabet.length; i++) {
                    baseReverseDic[alphabet][alphabet.charAt(i)] = i;
                }
            }
            return baseReverseDic[alphabet][character];
        }

        function compressToEncodedURIComponent(input) {
            if (input == null) return "";
            return _compress(input, 6, function(a) { return keyStrUriSafe.charAt(a); });
        }

        function decompressFromEncodedURIComponent(input) {
            if (input == null) return "";
            if (input == "") return null;
            input = input.replace(/ /g, "+");
            return _decompress(input.length, 32, function(index) { return getBaseValue(keyStrUriSafe, input.charAt(index)); });
        }

        function _compress(uncompressed, bitsPerChar, getCharFromInt) {
            if (uncompressed == null) return "";
            let i, value,
                context_dictionary = {},
                context_dictionaryToCreate = {},
                context_c = "",
                context_wc = "",
                context_w = "",
                context_enlargeIn = 2,
                context_dictSize = 3,
                context_numBits = 2,
                context_data = [],
                context_data_val = 0,
                context_data_position = 0;

            for (let ii = 0; ii < uncompressed.length; ii++) {
                context_c = uncompressed.charAt(ii);
                if (!Object.prototype.hasOwnProperty.call(context_dictionary, context_c)) {
                    context_dictionary[context_c] = context_dictSize++;
                    context_dictionaryToCreate[context_c] = true;
                }
                context_wc = context_w + context_c;
                if (Object.prototype.hasOwnProperty.call(context_dictionary, context_wc)) {
                    context_w = context_wc;
                } else {
                    if (Object.prototype.hasOwnProperty.call(context_dictionaryToCreate, context_w)) {
                        if (context_w.charCodeAt(0) < 256) {
                            for (i = 0; i < context_numBits; i++) {
                                context_data_val = (context_data_val << 1);
                                if (context_data_position == bitsPerChar - 1) {
                                    context_data_position = 0;
                                    context_data.push(getCharFromInt(context_data_val));
                                    context_data_val = 0;
                                } else {
                                    context_data_position++;
                                }
                            }
                            value = context_w.charCodeAt(0);
                            for (i = 0; i < 8; i++) {
                                context_data_val = (context_data_val << 1) | (value & 1);
                                if (context_data_position == bitsPerChar - 1) {
                                    context_data_position = 0;
                                    context_data.push(getCharFromInt(context_data_val));
                                    context_data_val = 0;
                                } else {
                                    context_data_position++;
                                }
                                value = value >> 1;
                            }
                        } else {
                            value = 1;
                            for (i = 0; i < context_numBits; i++) {
                                context_data_val = (context_data_val << 1) | value;
                                if (context_data_position == bitsPerChar - 1) {
                                    context_data_position = 0;
                                    context_data.push(getCharFromInt(context_data_val));
                                    context_data_val = 0;
                                } else {
                                    context_data_position++;
                                }
                                value = 0;
                            }
                            value = context_w.charCodeAt(0);
                            for (i = 0; i < 16; i++) {
                                context_data_val = (context_data_val << 1) | (value & 1);
                                if (context_data_position == bitsPerChar - 1) {
                                    context_data_position = 0;
                                    context_data.push(getCharFromInt(context_data_val));
                                    context_data_val = 0;
                                } else {
                                    context_data_position++;
                                }
                                value = value >> 1;
                            }
                        }
                        context_enlargeIn--;
                        if (context_enlargeIn == 0) {
                            context_enlargeIn = Math.pow(2, context_numBits);
                            context_numBits++;
                        }
                        delete context_dictionaryToCreate[context_w];
                    } else {
                        value = context_dictionary[context_w];
                        for (i = 0; i < context_numBits; i++) {
                            context_data_val = (context_data_val << 1) | (value & 1);
                            if (context_data_position == bitsPerChar - 1) {
                                context_data_position = 0;
                                context_data.push(getCharFromInt(context_data_val));
                                context_data_val = 0;
                            } else {
                                context_data_position++;
                            }
                            value = value >> 1;
                        }
                    }
                    context_enlargeIn--;
                    if (context_enlargeIn == 0) {
                        context_enlargeIn = Math.pow(2, context_numBits);
                        context_numBits++;
                    }
                    context_dictionary[context_wc] = context_dictSize++;
                    context_w = String(context_c);
                }
            }
            if (context_w !== "") {
                if (Object.prototype.hasOwnProperty.call(context_dictionaryToCreate, context_w)) {
                    if (context_w.charCodeAt(0) < 256) {
                        for (i = 0; i < context_numBits; i++) {
                            context_data_val = (context_data_val << 1);
                            if (context_data_position == bitsPerChar - 1) {
                                context_data_position = 0;
                                context_data.push(getCharFromInt(context_data_val));
                                context_data_val = 0;
                            } else {
                                context_data_position++;
                            }
                        }
                        value = context_w.charCodeAt(0);
                        for (i = 0; i < 8; i++) {
                            context_data_val = (context_data_val << 1) | (value & 1);
                            if (context_data_position == bitsPerChar - 1) {
                                context_data_position = 0;
                                context_data.push(getCharFromInt(context_data_val));
                                context_data_val = 0;
                            } else {
                                context_data_position++;
                            }
                            value = value >> 1;
                        }
                    } else {
                        value = 1;
                        for (i = 0; i < context_numBits; i++) {
                            context_data_val = (context_data_val << 1) | value;
                            if (context_data_position == bitsPerChar - 1) {
                                context_data_position = 0;
                                context_data.push(getCharFromInt(context_data_val));
                                context_data_val = 0;
                            } else {
                                context_data_position++;
                            }
                            value = 0;
                        }
                        value = context_w.charCodeAt(0);
                        for (i = 0; i < 16; i++) {
                            context_data_val = (context_data_val << 1) | (value & 1);
                            if (context_data_position == bitsPerChar - 1) {
                                context_data_position = 0;
                                context_data.push(getCharFromInt(context_data_val));
                                context_data_val = 0;
                            } else {
                                context_data_position++;
                            }
                            value = value >> 1;
                        }
                    }
                    context_enlargeIn--;
                    if (context_enlargeIn == 0) {
                        context_enlargeIn = Math.pow(2, context_numBits);
                        context_numBits++;
                    }
                    delete context_dictionaryToCreate[context_w];
                } else {
                    value = context_dictionary[context_w];
                    for (i = 0; i < context_numBits; i++) {
                        context_data_val = (context_data_val << 1) | (value & 1);
                        if (context_data_position == bitsPerChar - 1) {
                            context_data_position = 0;
                            context_data.push(getCharFromInt(context_data_val));
                            context_data_val = 0;
                        } else {
                            context_data_position++;
                        }
                        value = value >> 1;
                    }
                }
                context_enlargeIn--;
                if (context_enlargeIn == 0) {
                    context_enlargeIn = Math.pow(2, context_numBits);
                    context_numBits++;
                }
            }
            value = 2;
            for (i = 0; i < context_numBits; i++) {
                context_data_val = (context_data_val << 1) | (value & 1);
                if (context_data_position == bitsPerChar - 1) {
                    context_data_position = 0;
                    context_data.push(getCharFromInt(context_data_val));
                    context_data_val = 0;
                } else {
                    context_data_position++;
                }
                value = value >> 1;
            }
            while (true) {
                context_data_val = (context_data_val << 1);
                if (context_data_position == bitsPerChar - 1) {
                    context_data.push(getCharFromInt(context_data_val));
                    break;
                } else {
                    context_data_position++;
                }
            }
            return context_data.join('');
        }

        function _decompress(length, resetValue, getNextValue) {
            let dictionary = [],
                enlargeIn = 4,
                dictSize = 4,
                numBits = 3,
                entry = "",
                result = [],
                i,
                w,
                bits, resb, maxpower, power,
                c,
                data = {val: getNextValue(0), position: resetValue, index: 1};

            for (i = 0; i < 3; i++) {
                dictionary[i] = i;
            }

            bits = 0;
            maxpower = Math.pow(2, 2);
            power = 1;
            while (power != maxpower) {
                resb = data.val & data.position;
                data.position >>= 1;
                if (data.position == 0) {
                    data.position = resetValue;
                    data.val = getNextValue(data.index++);
                }
                bits |= (resb > 0 ? 1 : 0) * power;
                power <<= 1;
            }

            let next = bits;
            switch (next) {
                case 0:
                    bits = 0;
                    maxpower = Math.pow(2, 8);
                    power = 1;
                    while (power != maxpower) {
                        resb = data.val & data.position;
                        data.position >>= 1;
                        if (data.position == 0) {
                            data.position = resetValue;
                            data.val = getNextValue(data.index++);
                        }
                        bits |= (resb > 0 ? 1 : 0) * power;
                        power <<= 1;
                    }
                    c = String.fromCharCode(bits);
                    break;
                case 1:
                    bits = 0;
                    maxpower = Math.pow(2, 16);
                    power = 1;
                    while (power != maxpower) {
                        resb = data.val & data.position;
                        data.position >>= 1;
                        if (data.position == 0) {
                            data.position = resetValue;
                            data.val = getNextValue(data.index++);
                        }
                        bits |= (resb > 0 ? 1 : 0) * power;
                        power <<= 1;
                    }
                    c = String.fromCharCode(bits);
                    break;
                case 2:
                    return "";
            }
            dictionary[3] = c;
            w = c;
            result.push(c);
            while (true) {
                if (data.index > length) {
                    return "";
                }
                bits = 0;
                maxpower = Math.pow(2, numBits);
                power = 1;
                while (power != maxpower) {
                    resb = data.val & data.position;
                    data.position >>= 1;
                    if (data.position == 0) {
                        data.position = resetValue;
                        data.val = getNextValue(data.index++);
                    }
                    bits |= (resb > 0 ? 1 : 0) * power;
                    power <<= 1;
                }

                c = bits;
                switch (c) {
                    case 0:
                        bits = 0;
                        maxpower = Math.pow(2, 8);
                        power = 1;
                        while (power != maxpower) {
                            resb = data.val & data.position;
                            data.position >>= 1;
                            if (data.position == 0) {
                                data.position = resetValue;
                                data.val = getNextValue(data.index++);
                            }
                            bits |= (resb > 0 ? 1 : 0) * power;
                            power <<= 1;
                        }
                        dictionary[dictSize++] = String.fromCharCode(bits);
                        c = dictSize - 1;
                        enlargeIn--;
                        break;
                    case 1:
                        bits = 0;
                        maxpower = Math.pow(2, 16);
                        power = 1;
                        while (power != maxpower) {
                            resb = data.val & data.position;
                            data.position >>= 1;
                            if (data.position == 0) {
                                data.position = resetValue;
                                data.val = getNextValue(data.index++);
                            }
                            bits |= (resb > 0 ? 1 : 0) * power;
                            power <<= 1;
                        }
                        dictionary[dictSize++] = String.fromCharCode(bits);
                        c = dictSize - 1;
                        enlargeIn--;
                        break;
                    case 2:
                        return result.join('');
                }
                if (enlargeIn == 0) {
                    enlargeIn = Math.pow(2, numBits);
                    numBits++;
                }
                if (dictionary[c]) {
                    entry = dictionary[c];
                } else {
                    if (c === dictSize) {
                        entry = w + w.charAt(0);
                    } else {
                        return null;
                    }
                }
                result.push(entry);
                dictionary[dictSize++] = w + entry.charAt(0);
                enlargeIn--;
                if (enlargeIn == 0) {
                    enlargeIn = Math.pow(2, numBits);
                    numBits++;
                }
                w = entry;
            }
        }

        return {
            compressToEncodedURIComponent: compressToEncodedURIComponent,
            decompressFromEncodedURIComponent: decompressFromEncodedURIComponent
        };
    })();

    // ===== CHARACTER SHEET SYNC SYSTEM =====
    // Sync character sheets between player and keeper using write messages

    // ===== CHUNK BUFFER FOR REASSEMBLY =====
    // Stores incoming chunks until all parts are received
    const chunkBuffers = {};
    const CHUNK_TIMEOUT_MS = 60000; // 60 seconds to receive all chunks
    const SHEET_SYNC_SIGNAL_PREFIX = 'SHEET_SYNC_SIGNAL:';
    const SHEET_SYNC_BACKUP_DIR = 'public_html/coc/sheet-sync';
    const SHEET_SYNC_BACKUP_FILENAME = 'most-recent-sheet-sync.json';
    const SHEET_SYNC_BACKUP_BR_FILENAME = 'most-recent-sheet-sync.json.br';
    const SHEET_SYNC_BACKUP_ARCHIVE_DIR = `${SHEET_SYNC_BACKUP_DIR}/archive`;
    const SHEET_SYNC_KEEPER_OUTBOX_DIR = 'public_html/coc/sheet-outgoing';
    const SHEET_SYNC_KEEPER_OUTBOX_TTL_MS = 30 * 60 * 1000;
    const SHEET_SYNC_ACCESS_FILENAME = '.access';
    const SHEET_SYNC_ACCESS_LOOKUP_RETRY_MS = 30000;
    const SHEET_SYNC_DETAILED_WHO_CACHE_MS = 15000;
    const SHEET_SYNC_ARCHIVE_LAST_TS_KEY = 'coc_sheet_sync_archive_last_ts';
    const SHEET_SYNC_ARCHIVE_MIN_INTERVAL_MS = 60000;
    const SHEET_SYNC_PRE_IMPORT_BACKUP_LAST_TS_KEY = 'coc_sheet_sync_pre_import_backup_last_ts';
    const SHEET_SYNC_PRE_IMPORT_BACKUP_MIN_INTERVAL_MS = 15000;
    const SHEET_SYNC_IMPORT_SUPPRESS_MS = 2200;
    const SHEET_SYNC_SUPPRESS_SOURCE = 'sheet-sync-import';
    const SHEET_SYNC_SHARED_REFRESH_DELAY_MS = 2400;
    const SHEET_SYNC_FETCH_DEBOUNCE_MS = 250;
    const SHEET_SYNC_SELF_SIGNAL_SCOPE = 'self-session';
    const SHEET_SYNC_SELF_POLL_INTERVAL_MS = 15000;
    const SHEET_SYNC_SELF_POLL_BASE_INTERVAL_MS = 60000;
    const SHEET_SYNC_SELF_POLL_MAX_BACKOFF_MS = 300000;
    const SHEET_SYNC_SELF_PUBLISH_INTERVAL_MS = 12000;
    const SHEET_SYNC_KEEPER_POLL_INTERVAL_MS = 15000;
    const SHEET_SYNC_PLAYER_MIN_SEND_INTERVAL_MS = 2500;
    const SHEET_SYNC_PLAYER_DUPLICATE_GUARD_MS = 45000;
    const SHEET_SYNC_IMPORTED_HASH_GUARD_MS = 120000;
    const SHEET_SYNC_BACKUP_DUPLICATE_UPLOAD_GUARD_MS = 120000;
    const SHEET_SYNC_SEND_RETRY_COUNT = 2;
    const SHEET_SYNC_SEND_RETRY_DELAY_MS = 180;
    let sheetSyncDirReady = false;
    let sheetSyncDirPromise = null;
    let sheetSyncArchiveDirReady = false;
    let sheetSyncArchiveDirPromise = null;
    let preImportBackupPromise = null;
    let syncSuppressionReleaseTimer = null;
    let pendingSharedRefreshTimer = null;
    let sheetSyncAccessContent = '';

    function isSheetSyncTrafficPaused() {
        try {
            if (window.isDiceRollInProgress) return true;
            if (window.rollInProgress) return true;
            if ((parseInt(window.__embeddedAppDiceRollCount || '0', 10) || 0) > 0) return true;
            if (typeof window.getAppHostConnectionStatus === 'function') {
                const hostStatus = window.getAppHostConnectionStatus();
                if (hostStatus && hostStatus.diceRollsQueued) return true;
            }
        } catch (e) {
            // Ignore guard failures and continue normally.
        }
        return false;
    }
    const sheetSyncLookupPromiseByKey = {};
    const sheetSyncLookupTimeByKey = {};
    const sheetSyncDetailedWhoCacheByRequester = {};
    const sheetSyncDetailedWhoPromiseByRequester = {};
    const sheetSyncDetailedWhoCacheTimeByRequester = {};
    const pendingSignalTimers = {};
    const pendingSignalByPlayer = {};
    const signalFetchInProgress = {};
    let selfSyncPollTimer = null;
    let selfSyncPollInProgress = false;
    let selfSyncNextPollAt = 0;
    let selfSyncPollMissCount = 0;
    let selfSyncPublishTimer = null;
    let selfSyncPublishInProgress = false;
    let lastSelfBackupPublishHash = '';
    let lastPlayerToKeeperSyncHash = '';
    let lastPlayerToKeeperSyncTs = 0;
    let deferredPlayerSync = null;
    let deferredPlayerSyncTimer = null;
    let lastBackupUploadHash = '';
    let lastBackupUploadTs = 0;
    let lastBackupUploadInfo = null;
    let keeperSyncPollTimer = null;
    let keeperSyncPollInProgress = false;
    const importedSheetHashTimes = Object.create(null);
    let playerRemoteApplyInProgress = false;
    let queuedPlayerRemoteSync = null;
    const SHEET_SYNC_INSTANCE_KEY = 'coc_sheet_sync_instance_id';

    function createRuntimeSheetSyncInstanceId() {
        return 'sheetSync_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    }

    function getOrCreateSheetSyncInstanceId() {
        try {
            if (typeof sessionStorage !== 'undefined') {
                let existing = (sessionStorage.getItem(SHEET_SYNC_INSTANCE_KEY) || '').toString().trim();
                if (!existing) {
                    existing = createRuntimeSheetSyncInstanceId();
                    sessionStorage.setItem(SHEET_SYNC_INSTANCE_KEY, existing);
                }
                return existing;
            }
        } catch (e) {
            // Fall through to in-memory id.
        }

        return createRuntimeSheetSyncInstanceId();
    }

    const SHEET_SYNC_INSTANCE_ID = getOrCreateSheetSyncInstanceId();

    function getSheetSyncInstanceId() {
        return SHEET_SYNC_INSTANCE_ID;
    }

    // Generate unique sync ID for chunked transfers
    function generateSyncId() {
        return Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
    }

    // Clean up old incomplete chunk buffers
    function cleanupOldChunks() {
        const now = Date.now();
        for (const key in chunkBuffers) {
            if (now - chunkBuffers[key].timestamp > CHUNK_TIMEOUT_MS) {
                delete chunkBuffers[key];
            }
        }
    }

    // Process incoming chunk and reassemble when complete
    function processIncomingChunk(chunkData, fromPlayer) {
        const { syncId, chunkIndex, totalChunks, data } = chunkData;
        const bufferKey = `${fromPlayer}_${syncId}`;

        // Initialize buffer if needed
        if (!chunkBuffers[bufferKey]) {
            chunkBuffers[bufferKey] = {
                chunks: new Array(totalChunks),
                receivedCount: 0,
                totalChunks: totalChunks,
                timestamp: Date.now()
            };
        }

        const buffer = chunkBuffers[bufferKey];

        // Store this chunk if not already received
        if (!buffer.chunks[chunkIndex]) {
            buffer.chunks[chunkIndex] = data;
            buffer.receivedCount++;
        }

        // Check if all chunks received
        if (buffer.receivedCount === buffer.totalChunks) {
            // Reassemble the full message
            const fullCompressedData = buffer.chunks.join('');

            // Clean up buffer
            delete chunkBuffers[bufferKey];

            // Decompress and parse
            try {
                const decompressed = decompressData(fullCompressedData);
                const syncData = JSON.parse(decompressed);

                // Call the normal handler
                if (typeof window.handleIncomingSheetSync === 'function') {
                    window.handleIncomingSheetSync(syncData, fromPlayer);
                }
            } catch (e) {
                // Failed to reassemble/parse
            }
        }

        // Periodically clean up old incomplete buffers
        cleanupOldChunks();
    }

    // Compress string data using LZ-String for URL-safe transmission
    function compressData(str) {
        try {
            // Use LZ-String compression with URL-safe encoding
            let compressed = LZString.compressToEncodedURIComponent(str);
            // Replace + with . to avoid URL decoding issues (+ becomes space in some contexts)
            // Also replace $ with ! for extra safety
            compressed = compressed.replace(/\+/g, '.').replace(/\$/g, '!');
            return compressed;
        } catch (error) {
            // Fallback to base64 if LZ-String fails
            try {
                let base64 = btoa(unescape(encodeURIComponent(str)));
                base64 = base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '~');
                return 'B64:' + base64;
            } catch (e) {
                return 'UNCOMPRESSED:' + str;
            }
        }
    }

    // Decompress data from LZ-String or fallback formats
    function decompressData(compressed) {
        try {
            // Check for fallback formats
            if (compressed.startsWith('UNCOMPRESSED:')) {
                return compressed.substring(13);
            }
            if (compressed.startsWith('B64:')) {
                // Fallback base64 format
                let base64 = compressed.substring(4);
                base64 = base64.replace(/-/g, '+').replace(/_/g, '/').replace(/~/g, '=');
                return decodeURIComponent(escape(atob(base64)));
            }

            // Restore characters that were replaced for URL safety
            // . back to + and ! back to $
            let restored = compressed.replace(/\./g, '+').replace(/!/g, '$');

            // Try LZ-String decompression
            const decompressed = LZString.decompressFromEncodedURIComponent(restored);
            if (decompressed !== null) {
                return decompressed;
            }

            // If LZ-String returns null, try legacy base64 format (without prefix)
            try {
                let base64 = compressed.replace(/-/g, '+').replace(/_/g, '/').replace(/~/g, '=');
                return decodeURIComponent(escape(atob(base64)));
            } catch (e) {
                return compressed;
            }
        } catch (error) {
            // Last resort fallback
            if (compressed.startsWith('UNCOMPRESSED:')) {
                return compressed.substring(13);
            }
            return compressed;
        }
    }

    function utf8ToBase64(str) {
        try {
            return btoa(unescape(encodeURIComponent(str)));
        } catch (e) {
            return '';
        }
    }

    function base64ToUtf8(base64) {
        try {
            return decodeURIComponent(escape(atob((base64 || '').toString())));
        } catch (e) {
            return '';
        }
    }

    function base64ToUint8Array(base64) {
        try {
            const binary = atob((base64 || '').toString());
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            return bytes;
        } catch (e) {
            return new Uint8Array(0);
        }
    }

    function uint8ArrayToBase64(bytes) {
        try {
            const chunkSize = 8192;
            const parts = [];
            for (let i = 0; i < bytes.length; i += chunkSize) {
                const chunk = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
                parts.push(String.fromCharCode.apply(null, chunk));
            }
            return btoa(parts.join(''));
        } catch (e) {
            return '';
        }
    }

    async function compressTextToBrotliBase64(text) {
        if (!text || typeof TextEncoder === 'undefined') {
            return '';
        }

        const rawBytes = new TextEncoder().encode(text);

        try {
            if (window.brotliTar && typeof window.brotliTar.compress === 'function') {
                const compressed = await window.brotliTar.compress(rawBytes);
                if (window.brotliTar && typeof window.brotliTar.uint8ArrayToBase64 === 'function') {
                    return window.brotliTar.uint8ArrayToBase64(compressed);
                }
                return uint8ArrayToBase64(compressed);
            }

            if (window.brotliReady) {
                const ready = await window.brotliReady;
                if (ready && typeof window.brotliCompress === 'function') {
                    const compressed = window.brotliCompress(rawBytes);
                    return uint8ArrayToBase64(compressed);
                }
            }
        } catch (e) {
            return '';
        }

        return '';
    }

    function sanitizePathSegment(value) {
        const safe = (value || '').toString().trim().replace(/[^a-zA-Z0-9._-]/g, '_');
        return safe || '';
    }

    function getBackupManagerSettings() {
        try {
            if (window.BackupManager && typeof window.BackupManager.getSettings === 'function') {
                const managerSettings = window.BackupManager.getSettings();
                if (managerSettings && typeof managerSettings === 'object') {
                    return managerSettings;
                }
            }
        } catch (e) {
            // Fall through to localStorage.
        }

        try {
            const raw = appStorage.getItem('coc_backup_settings');
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return (parsed && typeof parsed === 'object') ? parsed : null;
        } catch (e) {
            return null;
        }
    }

    function isServerBackupSystemRunning(settings) {
        if (!settings || typeof settings !== 'object') return false;
        const destination = (settings.destination || '').toString().toLowerCase();
        const hasServerDestination = destination === 'server' || destination === 'both';
        const intervalMinutes = parseInt(settings.intervalMinutes, 10) || 0;
        return hasServerDestination && intervalMinutes > 0;
    }

    function getArchiveIntervalMs(settings) {
        const intervalMinutes = parseInt(settings && settings.intervalMinutes, 10) || 10;
        return Math.max(SHEET_SYNC_ARCHIVE_MIN_INTERVAL_MS, intervalMinutes * 60 * 1000);
    }

    function shouldCreateTimestampedArchive(settings) {
        if (!isServerBackupSystemRunning(settings)) {
            return false;
        }

        let lastTs = 0;
        try {
            lastTs = parseInt(appStorage.getItem(SHEET_SYNC_ARCHIVE_LAST_TS_KEY) || '0', 10) || 0;
        } catch (e) {
            lastTs = 0;
        }

        return (Date.now() - lastTs) >= getArchiveIntervalMs(settings);
    }

    function markTimestampedArchiveCreated() {
        try {
            appStorage.setItem(SHEET_SYNC_ARCHIVE_LAST_TS_KEY, Date.now().toString());
        } catch (e) {
            // Best-effort cache only
        }
    }

    function isBackupSystemEnabled(settings) {
        if (!settings || typeof settings !== 'object') return false;
        const destination = (settings.destination || '').toString().toLowerCase();
        const hasDestination = destination === 'server' || destination === 'filesystem' || destination === 'both';
        const intervalMinutes = parseInt(settings.intervalMinutes, 10) || 0;
        return hasDestination && intervalMinutes > 0;
    }

    function shouldTriggerPreImportBackup() {
        let lastTs = 0;
        try {
            lastTs = parseInt(appStorage.getItem(SHEET_SYNC_PRE_IMPORT_BACKUP_LAST_TS_KEY) || '0', 10) || 0;
        } catch (e) {
            lastTs = 0;
        }

        return (Date.now() - lastTs) >= SHEET_SYNC_PRE_IMPORT_BACKUP_MIN_INTERVAL_MS;
    }

    function markPreImportBackupTriggered() {
        try {
            appStorage.setItem(SHEET_SYNC_PRE_IMPORT_BACKUP_LAST_TS_KEY, Date.now().toString());
        } catch (e) {
            // Best-effort cache only
        }
    }

    function triggerPreImportBackupIfEnabled() {
        const settings = getBackupManagerSettings();
        if (!isBackupSystemEnabled(settings)) {
            return false;
        }

        if (!window.BackupManager || typeof window.BackupManager.backupNow !== 'function') {
            return false;
        }

        if (preImportBackupPromise) {
            return false;
        }

        if (!shouldTriggerPreImportBackup()) {
            return false;
        }

        markPreImportBackupTriggered();

        try {
            const backupResult = window.BackupManager.backupNow();
            if (backupResult && typeof backupResult.then === 'function') {
                preImportBackupPromise = backupResult.then(
                    function() { preImportBackupPromise = null; },
                    function() { preImportBackupPromise = null; }
                );
            } else {
                preImportBackupPromise = null;
            }
            return true;
        } catch (e) {
            preImportBackupPromise = null;
            return false;
        }
    }

    function setSyncSuppressedState(isSuppressed, source) {
        try {
            if (typeof window.setSyncSuppressed === 'function') {
                window.setSyncSuppressed(!!isSuppressed, source || SHEET_SYNC_SUPPRESS_SOURCE);
                return;
            }
        } catch (e) {
            // Fall through to legacy window flag.
        }

        try {
            window.suppressSync = !!isSuppressed;
        } catch (e) {
            // Best-effort only.
        }
    }

    function suppressOutgoingSyncFor(durationMs) {
        const holdMs = Math.max(0, parseInt(durationMs, 10) || 0);

        setSyncSuppressedState(true, SHEET_SYNC_SUPPRESS_SOURCE);

        if (syncSuppressionReleaseTimer) {
            clearTimeout(syncSuppressionReleaseTimer);
        }

        syncSuppressionReleaseTimer = setTimeout(() => {
            setSyncSuppressedState(false, SHEET_SYNC_SUPPRESS_SOURCE);
            syncSuppressionReleaseTimer = null;
        }, holdMs);
    }

    function queueSharedSheetRefreshToKeeper(preferredData) {
        if (typeof window.isKeeperMode === 'function' && window.isKeeperMode()) {
            return;
        }

        if (pendingSharedRefreshTimer) {
            clearTimeout(pendingSharedRefreshTimer);
        }

        pendingSharedRefreshTimer = setTimeout(() => {
            pendingSharedRefreshTimer = null;

            try {
                const playerName = (typeof window.getPlayerName === 'function' ? window.getPlayerName() : '').toString().trim();
                if (!playerName || playerName === 'Investigator' || playerName === 'Player') {
                    return;
                }

                const payload = (document.getElementById('name') && typeof window.getAllFields === 'function')
                    ? window.getAllFields()
                    : ((preferredData && typeof preferredData === 'object') ? preferredData : null);
                if (!payload) {
                    return;
                }

                // Keep the shared backup file fresh for same-player multi-browser sync,
                // but do not send another chat signal to keeper from a received update.
                const syncPayload = buildSyncPayload(playerName, payload);
                uploadSharedSheetSyncBackup(syncPayload, playerName)
                    .then((backupInfo) => {
                        if (backupInfo) {
                            lastSelfBackupPublishHash = hashSheetData(syncPayload.data || {});
                        }
                    })
                    .catch(() => {});
            } catch (e) {
                // Best-effort refresh only.
            }
        }, SHEET_SYNC_SHARED_REFRESH_DELAY_MS);
    }

    function sanitizeSyncBackupName(name) {
        return (name || '')
            .toString()
            .trim()
            .replace(/[^a-zA-Z0-9._-]/g, '_')
            .substring(0, 40) || 'character';
    }

    function buildTimestampedSheetSyncBackupFilename(syncPayload) {
        const now = new Date();
        const yy = String(now.getFullYear()).slice(-2);
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const dd = String(now.getDate()).padStart(2, '0');
        const hh = String(now.getHours()).padStart(2, '0');
        const mi = String(now.getMinutes()).padStart(2, '0');
        const ss = String(now.getSeconds()).padStart(2, '0');
        const ms = String(now.getMilliseconds()).padStart(3, '0');
        const baseName = sanitizeSyncBackupName(
            (syncPayload && (syncPayload.characterName || syncPayload.playerName)) || 'character'
        );
        return `${yy}${mm}${dd}_${hh}${mi}${ss}_${ms}_${baseName}.json.br`;
    }

    function getLoginUsername() {
        let login = '';
        try {
            login = (appStorage.getItem('coc_login_username') || '').trim();
        } catch (e) {
            login = '';
        }

        if (!login && window.loginManager && typeof window.loginManager.getUsername === 'function') {
            try {
                login = (window.loginManager.getUsername() || '').toString().trim();
            } catch (e) {
                login = '';
            }
        }

        return login;
    }

    async function resolveCurrentLoginUsername(preferredSessionName) {
        let login = sanitizeAccessUsername(getLoginUsername());
        if (login) {
            return login;
        }

        const sessionName = (preferredSessionName || getSessionNameForLookup() || '').toString().trim();
        if (!sessionName) {
            return '';
        }

        login = getCachedSessionLoginUsername(sessionName);
        if (login) {
            return login;
        }

        login = await resolveSessionLoginUsername(sessionName, sessionName);
        if (login) {
            cacheSessionLoginUsername(sessionName, login);
            try {
                appStorage.setItem('coc_login_username', login);
            } catch (e) {
                // Best-effort cache only.
            }
        }
        return sanitizeAccessUsername(login);
    }

    function getSessionNameForLookup() {
        const current = (typeof window.getPlayerName === 'function' ? window.getPlayerName() : '').toString().trim();
        if (current && current !== 'Investigator' && current !== 'Player') {
            return current;
        }

        const nameField = document.getElementById('name');
        const rawName = (nameField && typeof nameField.value === 'string') ? nameField.value.trim() : '';
        if (!rawName) {
            return '';
        }

        return rawName.replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_æøåÆØÅ]/g, '');
    }

    function normalizeSessionName(value) {
        return (value || '').toString().trim().toUpperCase();
    }

    function normalizeCharacterIdentity(value) {
        return (value || '').toString().trim().toUpperCase().replace(/[\s_]+/g, '');
    }

    function markImportedSheetHash(hashValue) {
        const hash = (hashValue || '').toString().trim();
        if (!hash) return;
        const now = Date.now();
        importedSheetHashTimes[hash] = now;
        const keys = Object.keys(importedSheetHashTimes);
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            const ts = importedSheetHashTimes[key] || 0;
            if ((now - ts) > SHEET_SYNC_IMPORTED_HASH_GUARD_MS) {
                delete importedSheetHashTimes[key];
            }
        }
    }

    function wasRecentlyImportedSheetHash(hashValue) {
        const hash = (hashValue || '').toString().trim();
        if (!hash) return false;
        const ts = importedSheetHashTimes[hash] || 0;
        if (!ts) return false;
        if ((Date.now() - ts) > SHEET_SYNC_IMPORTED_HASH_GUARD_MS) {
            delete importedSheetHashTimes[hash];
            return false;
        }
        return true;
    }

    function beginPlayerRemoteSheetApply() {
        playerRemoteApplyInProgress = true;
        try {
            window.isApplyingRemoteSheetSync = true;
        } catch (e) {
            // Best-effort flag only.
        }
    }

    function endPlayerRemoteSheetApply() {
        playerRemoteApplyInProgress = false;
        try {
            window.isApplyingRemoteSheetSync = false;
        } catch (e) {
            // Best-effort flag only.
        }

        if (queuedPlayerRemoteSync) {
            const queued = queuedPlayerRemoteSync;
            queuedPlayerRemoteSync = null;
            setTimeout(() => {
                handleIncomingSheetSync(queued.syncData, queued.fromPlayer);
            }, 30);
        }
    }

    function sanitizeAccessUsername(value) {
        let raw = (value || '').toString().trim();
        if (!raw) return '';

        raw = raw.replace(/^OK:\s*/i, '').replace(/^OK\s+/i, '');
        if (/^OK[a-z]/.test(raw)) {
            raw = raw.substring(2);
        }

        const roleSuffixMatch = raw.match(/^([A-Za-z0-9._-]+)\s*(?:[:|\/\\]|[\s_-]+)\s*(GM|SL|PLAYER)\s*$/i);
        if (roleSuffixMatch && roleSuffixMatch[1]) {
            raw = roleSuffixMatch[1];
        } else {
            const rolePrefixMatch = raw.match(/^(GM|SL|PLAYER)\s*(?:[:|\/\\]|[\s_-]+)\s*([A-Za-z0-9._-]+)\s*$/i);
            if (rolePrefixMatch && rolePrefixMatch[2]) {
                raw = rolePrefixMatch[2];
            }
        }

        try {
            const storedSelf = (appStorage.getItem('coc_login_username') || '').toString().trim();
            if (storedSelf && /^([A-Za-z0-9._-]+)GM$/i.test(raw)) {
                const base = raw.substring(0, raw.length - 2);
                if (base && base.toLowerCase() === storedSelf.toLowerCase()) {
                    raw = storedSelf;
                }
            }
        } catch (e) {
            // Ignore localStorage issues.
        }

        const compactRoleMatch = raw.match(/^([A-Za-z0-9._-]+)(GM|SL|PLAYER)$/i);
        if (compactRoleMatch && compactRoleMatch[1]) {
            const base = compactRoleMatch[1];
            const role = (compactRoleMatch[2] || '').toUpperCase();
            let stripCompactRole = role === 'PLAYER';
            if (!stripCompactRole &&
                window.loginManager &&
                typeof window.loginManager.isGM === 'function' &&
                window.loginManager.isGM() &&
                (role === 'GM' || role === 'SL')) {
                stripCompactRole = true;
            }
            if (stripCompactRole) {
                raw = base;
            }
        }

        const safe = raw.replace(/[^a-zA-Z0-9._-]/g, '');
        const upper = safe.toUpperCase();
        if (!safe || upper === 'OK' || upper === 'SL' || upper === 'GM' || upper === 'PLAYER') {
            return '';
        }
        return safe;
    }

    function getCachedSessionLoginUsername(sessionName) {
        let login = '';
        const session = (sessionName || '').toString().trim();
        if (!session) return '';

        if (window.chatUsernameMap && typeof window.chatUsernameMap === 'object') {
            login = sanitizeAccessUsername(window.chatUsernameMap[session] || '');
        }

        if (!login) {
            try {
                login = sanitizeAccessUsername(appStorage.getItem('coc_session_to_login_' + session) || '');
            } catch (e) {
                login = '';
            }
        }

        return login;
    }

    function cacheSessionLoginUsername(sessionName, loginUsername) {
        const session = (sessionName || '').toString().trim();
        if (!session) return;
        const safe = sanitizeAccessUsername(loginUsername);
        if (!safe) return;
        try {
            appStorage.setItem('coc_session_to_login_' + session, safe);
        } catch (e) {
            // Best-effort cache only
        }
        if (window.chatUsernameMap && typeof window.chatUsernameMap === 'object') {
            window.chatUsernameMap[session] = safe;
        }
    }

    function parseSessionLoginFromWhoResponse(responseText, targetSessionName) {
        if (!responseText || responseText === 'OK') return '';
        const targetSession = (targetSessionName || '').toString().trim().toUpperCase();
        if (!targetSession) return '';

        // detailed=1 WHO response columns:
        // names, seconds, status, ip, browser, username
        const normalizedWhoText = responseText
            .replace(/<br\s*\/?>/gi, '<BR>')
            .replace(/\r?\n/g, '');
        const responseStartsWithOk = /^\s*OK/i.test(normalizedWhoText);
        const columns = normalizedWhoText.split('<BR><BR>');
        let co = 0;
        while (co < columns.length && !columns[co].trim()) co++;
        if (columns.length - co < 6) return '';

        const names = (columns[co + 0] || '').split('<BR>');
        const usernames = (columns[co + 5] || '').split('<BR>');

        for (let i = 0; i < names.length; i++) {
            let rawSessionName = (names[i] || '').toString().trim();
            if (responseStartsWithOk && i === 0 && /^OK[a-zA-Z0-9_]/.test(rawSessionName)) {
                rawSessionName = rawSessionName.substring(2);
            }
            const sessionName = rawSessionName.toUpperCase();
            if (sessionName !== targetSession) continue;

            let rawLogin = (usernames[i] || '').toString().trim();
            if (responseStartsWithOk && i === 0 && /^OK[a-z]/.test(rawLogin)) {
                rawLogin = rawLogin.substring(2);
            }
            const login = sanitizeAccessUsername(rawLogin);
            if (login && login !== '-') {
                return login;
            }
        }

        return '';
    }

    async function getDetailedWhoResponseForRequester(requesterSessionName) {
        const requesterSession = (requesterSessionName || '').toString().trim();
        if (!requesterSession) return '';

        const now = Date.now();
        const cachedAt = sheetSyncDetailedWhoCacheTimeByRequester[requesterSession] || 0;
        const cachedResponse = sheetSyncDetailedWhoCacheByRequester[requesterSession] || '';
        if (cachedResponse && (now - cachedAt) < SHEET_SYNC_DETAILED_WHO_CACHE_MS) {
            return cachedResponse;
        }

        if (sheetSyncDetailedWhoPromiseByRequester[requesterSession]) {
            return sheetSyncDetailedWhoPromiseByRequester[requesterSession];
        }

        sheetSyncDetailedWhoPromiseByRequester[requesterSession] = (async () => {
            try {
                const result = await window.TSimWebSocket.userList(true, { navn: requesterSession });
                const responseText = result && result.data ? result.data : '';
                if (responseText) {
                    sheetSyncDetailedWhoCacheByRequester[requesterSession] = responseText;
                    sheetSyncDetailedWhoCacheTimeByRequester[requesterSession] = Date.now();
                }
                return responseText || '';
            } catch (e) {
                return '';
            }
        })();

        try {
            return await sheetSyncDetailedWhoPromiseByRequester[requesterSession];
        } finally {
            delete sheetSyncDetailedWhoPromiseByRequester[requesterSession];
        }
    }

    async function resolveSessionLoginUsername(targetSessionName, requesterSessionName) {
        const targetSession = (targetSessionName || '').toString().trim();
        if (!targetSession) return '';

        const cached = getCachedSessionLoginUsername(targetSession);
        if (cached) return cached;

        const requesterSession = (requesterSessionName || '').toString().trim();
        if (!requesterSession) {
            return '';
        }

        const lookupKey = `${targetSession}|${requesterSession}`;
        const now = Date.now();
        if (sheetSyncLookupPromiseByKey[lookupKey]) {
            return sheetSyncLookupPromiseByKey[lookupKey];
        }
        const lastLookupTime = sheetSyncLookupTimeByKey[lookupKey] || 0;
        if (now - lastLookupTime < SHEET_SYNC_ACCESS_LOOKUP_RETRY_MS) {
            return '';
        }
        sheetSyncLookupTimeByKey[lookupKey] = now;

        sheetSyncLookupPromiseByKey[lookupKey] = (async () => {
            try {
                const responseText = await getDetailedWhoResponseForRequester(requesterSession);
                if (!responseText) return '';

                const resolvedLogin = parseSessionLoginFromWhoResponse(responseText, targetSession);
                if (resolvedLogin) {
                    cacheSessionLoginUsername(targetSession, resolvedLogin);
                }
                return resolvedLogin;
            } catch (e) {
                return '';
            }
        })();

        try {
            return await sheetSyncLookupPromiseByKey[lookupKey];
        } finally {
            delete sheetSyncLookupPromiseByKey[lookupKey];
        }
    }

    async function resolveKeeperLoginUsername(sessionName) {
        const state = window.loginManager && typeof window.loginManager.getActiveGameState === 'function'
            ? window.loginManager.getActiveGameState() : null;
        if (state && state.gameName) {
            const login = getLoginUsername();
            if (state.verified !== true || !state.gm || !login
                || String(state.username || '').toLowerCase() !== login.toLowerCase()) {
                throw new Error('GAME_GM_UNRESOLVED');
            }
            return sanitizeAccessUsername(state.gm);
        }
        return resolveSessionLoginUsername('SL', sessionName);
    }

    function buildSheetSyncAccessContent(keeperLoginUsername, playerLoginUsername) {
        const keeperLogin = sanitizeAccessUsername(keeperLoginUsername);
        const playerLogin = sanitizeAccessUsername(playerLoginUsername);

        // Default server behavior is allow: all when no .access exists.
        // Use explicit ACL when keeper login is known.
        if (keeperLogin) {
            const allowedUsers = [keeperLogin];
            if (playerLogin && playerLogin !== keeperLogin) {
                allowedUsers.push(playerLogin);
            }
            const allowLines = allowedUsers.map(function(user) {
                return 'allow: ' + user;
            }).join('\n');
            return `# Auto-managed by CoC sheet sync\n${allowLines}\n`;
        }

        return `# Auto-managed by CoC sheet sync\nallow: all\n`;
    }

    async function ensureSheetSyncAccessFile(sessionName) {
        if (!window.serverFiles || typeof window.serverFiles.uploadFile !== 'function') {
            return;
        }
        if (isSheetSyncTrafficPaused()) {
            return;
        }

        const keeperLoginUsername = await resolveKeeperLoginUsername(sessionName);
        const playerLoginUsername = getLoginUsername();
        const accessContent = buildSheetSyncAccessContent(keeperLoginUsername, playerLoginUsername);
        if (!accessContent || accessContent === sheetSyncAccessContent) {
            return;
        }

        const base64Content = utf8ToBase64(accessContent);
        if (!base64Content) {
            return;
        }

        await window.serverFiles.uploadFile(SHEET_SYNC_ACCESS_FILENAME, base64Content, SHEET_SYNC_BACKUP_DIR, {
            filePriority: 'background',
            fileOrigin: 'sheet-sync:access-write',
            fileDeadlineMs: 120000
        });
        sheetSyncAccessContent = accessContent;
    }

    function getServerOrigin() {
        // Public user files should resolve against the current page origin.
        return window.location.origin;
    }

    function getSheetSyncCommServerURL() {
        try {
            const origin = (window.location && window.location.origin) ? window.location.origin : '';
            if (origin && origin !== 'null') {
                return `${origin}/terning.html`;
            }
        } catch (e) {
            // Fall through to alternate strategy.
        }
        if (typeof window.getDiceServerURL === 'function') {
            return window.getDiceServerURL();
        }
        const protocol = window.location.protocol;
        const host = window.location.host;
        return `${protocol}//${host}/terning.html`;
    }

    function normalizeRelativePath(path) {
        const normalized = (path || '').toString().replace(/\\/g, '/').replace(/^\/+/, '');
        if (!normalized || normalized.includes('..')) {
            return '';
        }
        return normalized;
    }

    function toPublicWebPath(path) {
        const normalized = normalizeRelativePath(path);
        if (!normalized) return '';
        return normalized.startsWith('public_html/') ? normalized.substring(12) : normalized;
    }

    function buildPublicSheetSyncUrl(loginUsername, relativePath, versionToken) {
        const publicPath = toPublicWebPath(relativePath);
        if (!loginUsername || !publicPath) return '';
        const encodedPath = publicPath
            .split('/')
            .filter(Boolean)
            .map(segment => encodeURIComponent(segment))
            .join('/');
        if (!encodedPath) return '';
        const origin = getServerOrigin();
        const token = versionToken || Date.now();
        return `${origin}/~${encodeURIComponent(loginUsername)}/${encodedPath}?v=${encodeURIComponent(token.toString())}`;
    }

    function buildWriteBaseUrl(recipientName, senderName, keeperMode) {
        const serverURL = getSheetSyncCommServerURL();
        const diceSystem = window.getDiceSystem();
        const browserTag = window.getBrowserTag();
        const navn = keeperMode ? 'SL' : senderName;
        return `${serverURL}?kom=W&system=${diceSystem}&TO=${encodeURIComponent(recipientName)}&navn=${encodeURIComponent(navn)}&tid=${Date.now()}&browsertag=${browserTag}`;
    }

    function buildSyncPayload(playerName, sheetData) {
        if (sheetData && sheetData._sheetType === 'character' && !Object.prototype.hasOwnProperty.call(sheetData, 'name')) {
            throw new Error('CHARACTER_SHEET_DATA_REQUIRED');
        }
        let cleanSheetData = {};
        try {
            // Preserve full sheet state (including empty strings and false booleans)
            // so clears/toggles propagate reliably between clients.
            cleanSheetData = JSON.parse(JSON.stringify(sheetData || {}));
        } catch (serializationError) {
            // Fallback for unexpected non-serializable values.
            cleanSheetData = {};
            const source = sheetData || {};
            for (const key in source) {
                if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
                const value = source[key];
                if (typeof value === 'function' || typeof value === 'undefined') continue;
                cleanSheetData[key] = value;
            }
        }
        return {
            type: 'sheet_update',
            playerName: playerName,
            characterName: resolveSheetCharacterName(cleanSheetData, window.getCharacterName()),
            characterId: cleanSheetData._characterId || ((typeof window.getCurrentCharacterID === 'function')
                ? ((window.getCurrentCharacterID() || '').toString())
                : ''),
            data: cleanSheetData,
            timestamp: Date.now(),
            sourceInstanceId: getSheetSyncInstanceId()
        };
    }

    async function ensureSheetSyncDirectory() {
        if (sheetSyncDirReady) return;
        if (sheetSyncDirPromise) {
            await sheetSyncDirPromise;
            return;
        }

        sheetSyncDirPromise = (async () => {
            await ensureDirectoryRecursive(SHEET_SYNC_BACKUP_DIR);
            sheetSyncDirReady = true;
        })();

        try {
            await sheetSyncDirPromise;
        } finally {
            sheetSyncDirPromise = null;
        }
    }

    async function ensureSheetSyncArchiveDirectory() {
        if (sheetSyncArchiveDirReady) return;
        if (sheetSyncArchiveDirPromise) {
            await sheetSyncArchiveDirPromise;
            return;
        }

        sheetSyncArchiveDirPromise = (async () => {
            await ensureDirectoryRecursive(SHEET_SYNC_BACKUP_ARCHIVE_DIR);
            sheetSyncArchiveDirReady = true;
        })();

        try {
            await sheetSyncArchiveDirPromise;
        } finally {
            sheetSyncArchiveDirPromise = null;
        }
    }

    async function ensureDirectoryRecursive(dirPath) {
        const normalized = normalizeRelativePath(dirPath);
        if (!normalized) return;

        const parts = normalized.split('/').filter(Boolean);
        let path = '';
        for (let i = 0; i < parts.length; i++) {
            path = path ? `${path}/${parts[i]}` : parts[i];
            try {
                await window.serverFiles.mkdir(path, {
                    filePriority: 'background',
                    fileOrigin: 'sheet-sync:mkdir',
                    fileDeadlineMs: 120000
                });
            } catch (e) {
                const msg = (e && e.message ? e.message : String(e || '')).toUpperCase();
                if (!msg.includes('ALREADY_EXISTS')) {
                    throw e;
                }
            }
        }
    }

    async function sendRawSyncMessage(recipientName, messageText, senderName, keeperMode) {
        // Send via WebSocket (replaces HTTP kom=W)
        // 'SL' only for port xxx82. GM on player port uses own name — server session is under that name.
        const onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';
        const navn = onKeeperPort ? 'SL' : senderName;
        const sent = window.TSimWebSocket && window.TSimWebSocket.chat(recipientName, messageText, { navn: navn, skipPersist: true });
        if (!sent) {
            throw new Error('WebSocket not connected');
        }
    }

    async function sendSyncRequestWithRetry(url) {
        let lastError = null;
        const attempts = Math.max(1, SHEET_SYNC_SEND_RETRY_COUNT);
        for (let attempt = 1; attempt <= attempts; attempt++) {
            try {
                const response = await fetch(url, {
                    method: 'GET',
                    mode: 'cors',
                    credentials: 'include'
                });
                if (response && response.ok) {
                    return;
                }
                lastError = new Error('Non-OK sync response');
            } catch (error) {
                lastError = error;
            }

            if (attempt < attempts) {
                await new Promise(resolve => setTimeout(resolve, SHEET_SYNC_SEND_RETRY_DELAY_MS * attempt));
            }
        }

        throw (lastError || new Error('Sync request failed'));
    }

    async function sendLegacySheetSync(recipientName, syncPayload, senderName, keeperMode) {
        let syncMessage;
        try {
            const jsonString = JSON.stringify(syncPayload);
            const compressed = compressData(jsonString);
            syncMessage = 'SHEET_SYNC_COMPRESSED:' + compressed;
        } catch (jsonError) {
            return;
        }

        // Send via WebSocket — no URL length limit, no chunking needed
        // 'SL' only for port xxx82. GM on player port uses own name.
        const onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';
        const navn = onKeeperPort ? 'SL' : senderName;
        const sent = window.TSimWebSocket && window.TSimWebSocket.chat(recipientName, syncMessage, { navn: navn, skipPersist: true });
        if (!sent) {
            throw new Error('WebSocket not connected');
        }
    }

    async function uploadSharedSheetSyncBackup(syncPayload, senderName) {
        if (!window.serverFiles || typeof window.serverFiles.uploadFile !== 'function') {
            return null;
        }

        const senderSession = (senderName || syncPayload.playerName || getSessionNameForLookup() || '').toString().trim();
        const loginUsername = await resolveCurrentLoginUsername(senderSession);
        const payloadHash = hashSheetData((syncPayload && syncPayload.data) || {});
        const now = Date.now();

        if (payloadHash &&
            lastBackupUploadHash &&
            payloadHash === lastBackupUploadHash &&
            lastBackupUploadTs > 0 &&
            (now - lastBackupUploadTs) < SHEET_SYNC_BACKUP_DUPLICATE_UPLOAD_GUARD_MS &&
            lastBackupUploadInfo) {
            return {
                loginUsername: loginUsername || lastBackupUploadInfo.loginUsername || '',
                path: lastBackupUploadInfo.path,
                fallbackPath: lastBackupUploadInfo.fallbackPath,
                fileEncoding: lastBackupUploadInfo.fileEncoding
            };
        }

        const relativePathBr = `${SHEET_SYNC_BACKUP_DIR}/${SHEET_SYNC_BACKUP_BR_FILENAME}`;
        const compressedPayload = compressData(JSON.stringify(syncPayload));
        const backupPayload = {
            v: 1,
            type: 'sheet_backup',
            playerName: syncPayload.playerName,
            characterName: syncPayload.characterName,
            timestamp: syncPayload.timestamp,
            encoding: 'coc-lzuri',
            data: compressedPayload
        };

        const backupText = JSON.stringify(backupPayload);
        const brotliBase64 = await compressTextToBrotliBase64(backupText);
        if (!brotliBase64) {
            return null;
        }

        await ensureSheetSyncDirectory();
        try {
            await ensureSheetSyncAccessFile(senderSession || getSessionNameForLookup());
        } catch (e) {
            // Access policy write is best-effort. Continue with sync payload upload.
        }

        // Store only Brotli-compressed backup payload.
        await window.serverFiles.uploadFile(SHEET_SYNC_BACKUP_BR_FILENAME, brotliBase64, SHEET_SYNC_BACKUP_DIR, {
            filePriority: 'normal',
            fileOrigin: 'sheet-sync:latest-backup',
            fileDeadlineMs: 120000
        });
        const signalPath = relativePathBr;
        const signalFallbackPath = '';
        const signalEncoding = 'br-json';

        // If backup manager auto-backup is running, also keep timestamped archive copies.
        try {
            const backupSettings = getBackupManagerSettings();
            if (shouldCreateTimestampedArchive(backupSettings)) {
                await ensureSheetSyncArchiveDirectory();
                const archiveFilename = buildTimestampedSheetSyncBackupFilename(syncPayload);
                await window.serverFiles.uploadFile(archiveFilename, brotliBase64, SHEET_SYNC_BACKUP_ARCHIVE_DIR, {
                    filePriority: 'background',
                    fileOrigin: 'sheet-sync:archive',
                    fileDeadlineMs: 120000
                });
                markTimestampedArchiveCreated();
            }
        } catch (e) {
            // Archive creation is best-effort.
        }

        const uploadInfo = {
            loginUsername: loginUsername,
            path: signalPath,
            fallbackPath: signalFallbackPath,
            fileEncoding: signalEncoding
        };
        lastBackupUploadHash = payloadHash;
        lastBackupUploadTs = Date.now();
        lastBackupUploadInfo = uploadInfo;
        return uploadInfo;
    }

    async function sendSheetSyncViaBackupSignal(recipientName, syncPayload, senderName, keeperMode) {
        const backupInfo = await uploadSharedSheetSyncBackup(syncPayload, senderName);
        if (!backupInfo) {
            return false;
        }

        const signalPayload = {
            v: 1,
            type: 'sheet_file_update',
            playerName: syncPayload.playerName,
            characterName: syncPayload.characterName,
            timestamp: syncPayload.timestamp,
            hash: hashSheetData(syncPayload.data || {}),
            loginUsername: backupInfo.loginUsername,
            path: backupInfo.path,
            fallbackPath: backupInfo.fallbackPath,
            fileEncoding: backupInfo.fileEncoding,
            sourceInstanceId: syncPayload.sourceInstanceId || ''
        };

        await sendRawSyncMessage(
            recipientName,
            SHEET_SYNC_SIGNAL_PREFIX + JSON.stringify(signalPayload),
            senderName,
            keeperMode
        );
        return true;
    }

    function buildKeeperOutboxRecipientDir(recipientSessionName) {
        const safeSession = sanitizePathSegment(recipientSessionName);
        if (!safeSession) return '';
        return `${SHEET_SYNC_KEEPER_OUTBOX_DIR}/${safeSession}`;
    }

    function buildKeeperOutboxFileName(syncPayload) {
        const now = new Date();
        const yyyy = String(now.getFullYear());
        const mm = String(now.getMonth() + 1).padStart(2, '0');
        const dd = String(now.getDate()).padStart(2, '0');
        const hh = String(now.getHours()).padStart(2, '0');
        const mi = String(now.getMinutes()).padStart(2, '0');
        const ss = String(now.getSeconds()).padStart(2, '0');
        const charName = sanitizeSyncBackupName((syncPayload && syncPayload.characterName) || 'character');
        return `${charName}_${yyyy}${mm}${dd}_${hh}${mi}${ss}.json.br`;
    }

    function parseEntryMtimeMs(entry) {
        if (!entry || typeof entry !== 'object') return 0;
        if (typeof entry.mtime === 'number' && isFinite(entry.mtime)) {
            return entry.mtime;
        }
        if (typeof entry.mtime === 'string') {
            const parsed = Date.parse(entry.mtime);
            if (!isNaN(parsed)) return parsed;
            const numeric = parseInt(entry.mtime, 10);
            if (!isNaN(numeric)) return numeric;
        }
        return 0;
    }

    async function cleanupOldKeeperOutboxFiles(recipientDir) {
        if (!window.serverFiles || typeof window.serverFiles.listDir !== 'function' || typeof window.serverFiles.deleteFile !== 'function') {
            return;
        }

        try {
            const entries = await window.serverFiles.listDir(recipientDir, true, {
                filePriority: 'background',
                fileOrigin: 'sheet-sync:outbox-cleanup-list',
                fileDeadlineMs: 120000
            });
            if (!Array.isArray(entries)) return;
            const now = Date.now();

            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i] || {};
                const name = (entry.name || '').toString();
                if (!name || name === SHEET_SYNC_ACCESS_FILENAME) continue;
                if (!name.toLowerCase().endsWith('.json.br')) continue;

                const mtimeMs = parseEntryMtimeMs(entry);
                if (!mtimeMs) continue;

                if ((now - mtimeMs) > SHEET_SYNC_KEEPER_OUTBOX_TTL_MS) {
                    await window.serverFiles.deleteFile(`${recipientDir}/${name}`, {
                        filePriority: 'background',
                        fileOrigin: 'sheet-sync:outbox-cleanup-delete',
                        fileDeadlineMs: 120000
                    });
                }
            }
        } catch (e) {
            // Cleanup is best-effort.
        }
    }

    async function ensureKeeperRecipientAccessFile(recipientDir, recipientLoginUsername) {
        const safeLogin = sanitizeAccessUsername(recipientLoginUsername);
        if (!safeLogin) return false;

        const accessText = `# Auto-managed by CoC keeper sheet send\nallow: ${safeLogin}\n`;
        const base64 = utf8ToBase64(accessText);
        if (!base64) return false;

        await window.serverFiles.uploadFile(SHEET_SYNC_ACCESS_FILENAME, base64, recipientDir, {
            filePriority: 'normal',
            fileOrigin: 'sheet-sync:outbox-access',
            fileDeadlineMs: 120000
        });
        return true;
    }

    async function sendSheetSyncViaKeeperFileSignal(recipientName, syncPayload, senderName, keeperMode) {
        if (!window.serverFiles || typeof window.serverFiles.uploadFile !== 'function') {
            return false;
        }

        const normalizedRecipient = (recipientName || '').toString().trim();
        if (!normalizedRecipient) {
            return false;
        }

        const keeperLoginUsername = sanitizeAccessUsername(getLoginUsername());
        if (!keeperLoginUsername) {
            return false;
        }

        const requesterSession = getLoginUsername() || (senderName || '').toString().trim();
        if (!requesterSession) return false;
        const recipientLoginUsername = await resolveSessionLoginUsername(normalizedRecipient, requesterSession);
        if (!recipientLoginUsername) {
            return false;
        }

        const recipientDir = buildKeeperOutboxRecipientDir(normalizedRecipient);
        if (!recipientDir) {
            return false;
        }

        const compressedPayload = compressData(JSON.stringify(syncPayload));
        const backupPayload = {
            v: 1,
            type: 'sheet_backup',
            playerName: syncPayload.playerName,
            characterName: syncPayload.characterName,
            timestamp: syncPayload.timestamp,
            encoding: 'coc-lzuri',
            data: compressedPayload
        };

        const payloadText = JSON.stringify(backupPayload);
        const payloadBase64 = await compressTextToBrotliBase64(payloadText);
        if (!payloadBase64) {
            return false;
        }

        await ensureDirectoryRecursive(recipientDir);
        await ensureKeeperRecipientAccessFile(recipientDir, recipientLoginUsername);
        await cleanupOldKeeperOutboxFiles(recipientDir);

        const filename = buildKeeperOutboxFileName(syncPayload);
        await window.serverFiles.uploadFile(filename, payloadBase64, recipientDir, {
            filePriority: 'normal',
            fileOrigin: 'sheet-sync:outbox-payload',
            fileDeadlineMs: 120000
        });

        const signalPayload = {
            v: 1,
            type: 'keeper_sheet_file_update',
            playerName: syncPayload.playerName,
            characterName: syncPayload.characterName,
            timestamp: syncPayload.timestamp,
            hash: hashSheetData(syncPayload.data || {}),
            loginUsername: keeperLoginUsername,
            path: `${recipientDir}/${filename}`,
            fileEncoding: 'br-json',
            ttlSec: Math.floor(SHEET_SYNC_KEEPER_OUTBOX_TTL_MS / 1000),
            sourceInstanceId: syncPayload.sourceInstanceId || ''
        };

        await sendRawSyncMessage(
            recipientName,
            SHEET_SYNC_SIGNAL_PREFIX + JSON.stringify(signalPayload),
            senderName,
            keeperMode
        );
        return true;
    }

    async function sendSelfSessionMirrorSignal(syncPayload, senderName) {
        const senderSession = (senderName || syncPayload.playerName || '').toString().trim();
        if (!senderSession) {
            return false;
        }

        const loginUsername = await resolveCurrentLoginUsername(senderSession);
        if (!loginUsername) {
            return false;
        }

        const signalPayload = {
            v: 1,
            type: 'sheet_file_update',
            scope: SHEET_SYNC_SELF_SIGNAL_SCOPE,
            targetSession: senderSession,
            playerName: syncPayload.playerName,
            characterName: syncPayload.characterName,
            timestamp: syncPayload.timestamp,
            hash: hashSheetData(syncPayload.data || {}),
            loginUsername: loginUsername,
            path: `${SHEET_SYNC_BACKUP_DIR}/${SHEET_SYNC_BACKUP_BR_FILENAME}`,
            fallbackPath: '',
            fileEncoding: 'br-json',
            sourceInstanceId: syncPayload.sourceInstanceId || ''
        };

        await sendRawSyncMessage(
            'ALL',
            SHEET_SYNC_SIGNAL_PREFIX + JSON.stringify(signalPayload),
            senderSession,
            false
        );
        return true;
    }

    // Send character sheet data to keeper/player
    function deferPlayerSheetSync(recipientName, sheetData, delayMs) {
        if (!deferredPlayerSync) deferredPlayerSync = { waiters: [] };
        deferredPlayerSync.recipientName = recipientName;
        deferredPlayerSync.sheetData = JSON.parse(JSON.stringify(sheetData));
        if (deferredPlayerSyncTimer) clearTimeout(deferredPlayerSyncTimer);
        deferredPlayerSyncTimer = setTimeout(async function () {
            const pending = deferredPlayerSync;
            deferredPlayerSync = null;
            deferredPlayerSyncTimer = null;
            try {
                const result = await sendSheetSync(pending.recipientName, pending.sheetData, { force: true });
                pending.waiters.forEach(waiter => waiter.resolve(result));
            } catch (error) {
                pending.waiters.forEach(waiter => waiter.reject(error));
            }
        }, delayMs);
        return new Promise((resolve, reject) => deferredPlayerSync.waiters.push({ resolve, reject }));
    }

    async function sendSheetSync(recipientName, sheetData, options) {
        const requestedRecipient = recipientName;
        const playerName = getLoginUsername() || window.getPlayerName();
        const keeperMode = window.isKeeperMode();
        const normalizedRecipient = (recipientName || '').toString().trim().toUpperCase();
        const normalizedSender = (playerName || '').toString().trim().toUpperCase();
        const shouldUseBackupSignal = !keeperMode && normalizedRecipient === 'SL';
        const shouldUseKeeperFileSignal = keeperMode && normalizedRecipient !== 'SL' && normalizedRecipient !== 'KEEPER';
        const shouldMirrorToOwnSession = !keeperMode && normalizedRecipient === 'SL' && !!normalizedSender;
        const forceSync = !!(options && options.force);

        if (normalizedRecipient === 'SL' || normalizedRecipient === 'KEEPER') {
            const state = window.loginManager && typeof window.loginManager.getActiveGameState === 'function'
                ? window.loginManager.getActiveGameState() : null;
            if (state && state.gameName) recipientName = await resolveKeeperLoginUsername(playerName);
        }

        if (!keeperMode) {
            const senderName = (playerName || '').toString().trim();
            if (!senderName || senderName === 'Investigator' || senderName === 'Player') {
                return;
            }
        }

        if (keeperMode) {
            const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : true;
            if (!isLoggedIn) {
                return;
            }
        }

        try {
            const syncPayload = buildSyncPayload(playerName, sheetData || {});
            if (shouldUseKeeperFileSignal && options?.offerImport === true) {
                syncPayload.offerImport = true;
                syncPayload.offerGame = window.loginManager?.getActiveGameState?.()?.gameName || '';
            }
            const syncPayloadHash = hashSheetData(syncPayload.data || {});

            if (!keeperMode && shouldUseBackupSignal && !forceSync) {
                const now = Date.now();

                // Hard rate-limit to prevent rapid loop cascades.
                if (lastPlayerToKeeperSyncTs > 0 && (now - lastPlayerToKeeperSyncTs) < SHEET_SYNC_PLAYER_MIN_SEND_INTERVAL_MS) {
                    return deferPlayerSheetSync(requestedRecipient, sheetData,
                        SHEET_SYNC_PLAYER_MIN_SEND_INTERVAL_MS - (now - lastPlayerToKeeperSyncTs));
                }

                // Drop repeated identical payloads for a wider interval.
                if (lastPlayerToKeeperSyncHash && lastPlayerToKeeperSyncHash === syncPayloadHash &&
                    (now - lastPlayerToKeeperSyncTs) < SHEET_SYNC_PLAYER_DUPLICATE_GUARD_MS) {
                    return;
                }

                // Do not echo hashes that were just imported from keeper/other browser.
                if (wasRecentlyImportedSheetHash(syncPayloadHash)) {
                    return;
                }

            }

            let primarySent = false;
            let sentViaFileSignal = false;

            if (shouldUseBackupSignal) {
                try {
                    // Keep legacy player->keeper send as baseline for maximum server compatibility.
                    await sendLegacySheetSync(recipientName, syncPayload, playerName, keeperMode);
                    primarySent = true;
                } catch (legacyError) {
                    primarySent = false;
                }

                // Keep shared backup fresh for player multi-browser sync.
                try {
                    const backupInfo = await uploadSharedSheetSyncBackup(syncPayload, playerName);
                    sentViaFileSignal = !!backupInfo;
                } catch (backupError) {
                    sentViaFileSignal = false;
                }

                // If legacy delivery failed, attempt file-backed signal fallback to keeper.
                if (!primarySent) {
                    try {
                        const sentWithFileSignal = await sendSheetSyncViaBackupSignal(recipientName, syncPayload, playerName, keeperMode);
                        primarySent = !!sentWithFileSignal;
                        sentViaFileSignal = sentViaFileSignal || !!sentWithFileSignal;
                    } catch (signalError) {
                        // Best-effort fallback only.
                    }
                }
            } else if (shouldUseKeeperFileSignal) {
                try {
                    await sendLegacySheetSync(recipientName, syncPayload, playerName, keeperMode);
                    primarySent = true;
                } catch (deliveryError) {
                    primarySent = false;
                }
                if (primarySent) {
                    // Preserve the existing offline outbox without making an interactive edit wait on disk.
                    sendSheetSyncViaKeeperFileSignal(recipientName, syncPayload, playerName, keeperMode)
                        .catch(function (error) { console.warn('[SheetSync] Keeper outbox backup failed:', error.message); });
                } else {
                    primarySent = !!(await sendSheetSyncViaKeeperFileSignal(recipientName, syncPayload, playerName, keeperMode));
                    sentViaFileSignal = primarySent;
                }
            } else {
                await sendLegacySheetSync(recipientName, syncPayload, playerName, keeperMode);
                primarySent = true;
            }

            if (!keeperMode && shouldUseBackupSignal && sentViaFileSignal) {
                lastSelfBackupPublishHash = syncPayloadHash;
            }

            if (!keeperMode && shouldUseBackupSignal && primarySent) {
                lastPlayerToKeeperSyncHash = syncPayloadHash;
                lastPlayerToKeeperSyncTs = Date.now();
            }

            // Player self-mirror: let other browser sessions for the same player receive updates.
            // Some servers do not route TO=self reliably, so broadcast a self-session scoped
            // signal after the shared backup write. Receivers still require a different
            // source instance id, so the origin tab never re-applies its own update.
            if (shouldMirrorToOwnSession && normalizedRecipient !== normalizedSender) {
                try {
                    let mirrored = false;

                    if (sentViaFileSignal) {
                        mirrored = await sendSelfSessionMirrorSignal(syncPayload, playerName);
                    }

                    if (!mirrored) {
                        const mirroredViaFile = await sendSheetSyncViaBackupSignal(playerName, syncPayload, playerName, false);
                        mirrored = !!mirroredViaFile;
                    }

                    // Always attempt direct legacy self-session delivery as final fallback.
                    // Some servers route TO=<session> between browser instances more reliably
                    // than file-backed mirror signals.
                    try {
                        await sendLegacySheetSync(playerName, syncPayload, playerName, false);
                        mirrored = true;
                    } catch (legacyMirrorError) {
                        // Keep best-effort semantics.
                    }
                } catch (mirrorError) {
                    // Self-mirror is best-effort.
                }
            }
            if (!primarySent) throw new Error('SHEET_SYNC_NOT_SENT');
            return { success: true };
        } catch (error) {
            return { success: false, error: String(error && error.message || 'SHEET_SYNC_FAILED') };
        }
    }

    // Send large sheet data in chunks
    async function sendChunkedSheetSync(recipientName, syncMessage, baseUrl) {
        // Remove the SHEET_SYNC_COMPRESSED: prefix to get just the compressed data
        const compressedData = syncMessage.replace('SHEET_SYNC_COMPRESSED:', '');

        // Calculate max chunk size - leave room for chunk metadata in URL
        // Base URL is ~200-300 chars, chunk envelope adds ~80 chars
        // Safe chunk size: 7500 - baseUrl.length - 100 (for MSG= and encoding overhead)
        const maxChunkSize = Math.max(3000, 7000 - baseUrl.length);

        // Split compressed data into chunks
        const chunks = [];
        for (let i = 0; i < compressedData.length; i += maxChunkSize) {
            chunks.push(compressedData.substring(i, i + maxChunkSize));
        }

        const syncId = generateSyncId();
        const totalChunks = chunks.length;

        // Send each chunk
        for (let i = 0; i < chunks.length; i++) {
            const chunkEnvelope = {
                syncId: syncId,
                chunkIndex: i,
                totalChunks: totalChunks,
                data: chunks[i]
            };

            // Create chunk message
            const chunkMessage = 'SHEET_SYNC_CHUNK:' + JSON.stringify(chunkEnvelope);
            const encodedChunkMsg = encodeURIComponent(chunkMessage);
            const chunkUrl = baseUrl + '&MSG=' + encodedChunkMsg;

            try {
                await sendSyncRequestWithRetry(chunkUrl);

                // Small delay between chunks to avoid overwhelming server
                if (i < chunks.length - 1) {
                    await new Promise(resolve => setTimeout(resolve, 100));
                }
            } catch (error) {
                // Continue with other chunks even if one fails
            }
        }
    }

    // Debounced sheet sync (prevent flooding server with updates)
    let sheetSyncTimeout = null;
    let lastSyncedDataHash = null;
    let initialSyncDone = false;

    // Simple hash function for change detection
    function hashSheetData(data) {
        const str = JSON.stringify(data);
        let hash = 0;
        for (let i = 0; i < str.length; i++) {
            const char = str.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash = hash & hash; // Convert to 32-bit integer
        }
        return hash.toString(36);
    }

    function debouncedSheetSync(recipientName, forceSync = false) {
        if (!document.getElementById('name')) return;
        clearTimeout(sheetSyncTimeout);
        sheetSyncTimeout = setTimeout(() => {
            const sheetData = window.getAllFields();
            const currentHash = hashSheetData(sheetData);

            // Skip if no changes since last sync (unless forcing or initial sync)
            if (!forceSync && initialSyncDone && currentHash === lastSyncedDataHash) {
                return;
            }

            // Update tracking
            lastSyncedDataHash = currentHash;
            initialSyncDone = true;

            sendSheetSync(recipientName, sheetData);
        }, 2000); // 2 second delay after last change
    }

    // Force an immediate initial sync (called when player first loads sheet)
    function forceInitialSheetSync(recipientName) {
        if (!document.getElementById('name')) return;
        // Clear any pending debounced sync
        clearTimeout(sheetSyncTimeout);

        const sheetData = window.getAllFields();
        const currentHash = hashSheetData(sheetData);

        // Update tracking
        lastSyncedDataHash = currentHash;
        initialSyncDone = true;

        // Send immediately
        sendSheetSync(recipientName, sheetData);
    }

    // Reset sync state (e.g., when switching characters)
    function resetSyncState() {
        lastSyncedDataHash = null;
        initialSyncDone = false;
        clearTimeout(sheetSyncTimeout);
    }

    // Manual send sheet to keeper (player mode - triggered by menu button)
    function manualSendSheetToKeeper() {
        if (window.isKeeperMode()) {
            alert('You are in keeper mode. This function is for players only.');
            return;
        }

        if (!document.getElementById('name')) {
            if (typeof window.broadcastToIpcChannel === 'function') {
                window.broadcastToIpcChannel('character-sheet-sync-request', {});
            }
            return;
        }

        const characterName = window.getCharacterName();

        // Get current sheet data
        const sheetData = window.getAllFields();

        // Send immediately (don't wait for debounce)
        sendSheetSync('SL', sheetData, { force: true });

        // Show confirmation
        const notification = document.createElement('div');
        notification.className = 'skill-roll-notification';
        notification.style.cssText = 'position: fixed; top: 20px; right: 20px; background: #4CAF50; color: white; padding: 16px 24px; border-radius: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.3); z-index: 200001; font-size: 14px; font-weight: 500;';
        notification.textContent = `📤 Sheet sent to keeper: ${characterName}`;
        document.body.appendChild(notification);

        setTimeout(() => {
            notification.style.transition = 'opacity 0.3s';
            notification.style.opacity = '0';
            setTimeout(() => {
                if (notification.parentNode) {
                    notification.parentNode.removeChild(notification);
                }
            }, 300);
        }, 3000);
    }

    // Show small toast notification for sheet sync events
    function showSheetSyncNotification(syncData) {
        const characterName = syncData.characterName || syncData.playerName || 'Unknown';

        // Use a small toast at bottom-right instead of large popup
        const notification = document.createElement('div');
        notification.className = 'sheet-sync-toast';
        notification.style.cssText = 'position: fixed; bottom: 60px; right: 20px; background: rgba(33, 150, 243, 0.9); color: white; padding: 8px 14px; border-radius: 4px; font-size: 12px; z-index: 200001; pointer-events: none;';
        notification.textContent = `📋 ${characterName} synced`;

        document.body.appendChild(notification);

        // Auto-remove after 2 seconds
        setTimeout(() => {
            notification.style.transition = 'opacity 0.3s';
            notification.style.opacity = '0';
            setTimeout(() => {
                if (notification.parentNode) {
                    notification.parentNode.removeChild(notification);
                }
            }, 300);
        }, 2000);
    }

    function isCharacterSheetData(data) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
        // Older desktop exports carried _sheetType too; that marker alone is not a character.
        return ['name', 'str', 'con', 'siz', 'dex', 'app', 'int', 'pow', 'edu', 'san']
            .some(key => Object.prototype.hasOwnProperty.call(data, key));
    }

    function reportIgnoredSheetData(via) {
        if (window.__vellumTrace && typeof window.__vellumTrace.push === 'function') {
            window.__vellumTrace.push('sheet-sync', 'ignored-non-character-data', { via: via });
        }
    }

    function resolveSheetCharacterName(sheetData, metadataName, storedName) {
        const names = [sheetData && sheetData.name, metadataName, storedName];
        for (const value of names) {
            if (typeof value === 'string' && value.trim()) return value.trim();
        }
        return 'Unnamed Investigator';
    }

    function rememberSheetCharacterName(sessionName, characterName) {
        for (const session of new Set([sessionName, sessionName.toUpperCase()])) {
            const key = 'coc_session_to_char_' + session;
            if (appStorage.getItem(key) !== characterName) appStorage.setItem(key, characterName);
        }
    }

    function readKeeperSheetJson(key, fallback) {
        try { return JSON.parse(appStorage.getItem(key) || 'null') || fallback; }
        catch (e) { return fallback; }
    }

    function keeperCharacterKey(sessionName, characterId) {
        return 'coc_player_character_' + JSON.stringify([sessionName, characterId]);
    }

    function cacheKeeperCharacter(sessionName, data, characterName, at) {
        if (!isCharacterSheetData(data)) return;
        const id = String(data && data._characterId || '');
        if (!id) return;
        const key = keeperCharacterKey(sessionName, id);
        const previous = readKeeperSheetJson(key, {});
        const copy = Object.assign({}, data);
        const portrait = Object.prototype.hasOwnProperty.call(copy, '_portraitImage')
            ? String(copy._portraitImage || '') : String(previous.portrait || '');
        delete copy._portraitImage;
        appStorage.setItem(key, JSON.stringify({ data: copy, characterName: characterName,
            lastActivity: Number(at) || Number(previous.lastActivity) || 0, portrait: portrait }));
        const idsKey = 'coc_player_character_ids_' + sessionName;
        const storedIds = readKeeperSheetJson(idsKey, []);
        const ids = Array.isArray(storedIds) ? storedIds.filter(id => typeof id === 'string') : [];
        if (!ids.includes(id)) appStorage.setItem(idsKey, JSON.stringify(ids.concat(id)));
    }

    function readKeeperCharacter(sessionName, characterId) {
        const stored = readKeeperSheetJson('coc_player_sheet_' + sessionName, null);
        const latest = isCharacterSheetData(stored) ? stored : null;
        if (!characterId) return latest;
        const record = readKeeperSheetJson(keeperCharacterKey(sessionName, characterId), null);
        if (record && isCharacterSheetData(record.data)) {
            const copy = Object.assign({}, record.data);
            if (record.portrait) copy._portraitImage = record.portrait;
            return copy;
        }
        return latest && String(latest._characterId || '') === String(characterId) ? latest : null;
    }

    function rememberKeeperCharacterUpdate(sessionName, data) {
        const name = resolveSheetCharacterName(data);
        cacheKeeperCharacter(sessionName, data, name, Date.now());
        const latest = readKeeperSheetJson('coc_player_sheet_' + sessionName, null);
        if (latest && String(latest._characterId || '') === String(data._characterId || '')) {
            appStorage.setItem('coc_player_sheet_' + sessionName, JSON.stringify(data));
            rememberSheetCharacterName(sessionName, name);
        }
        refreshKeeperPlayerSheetsList();
    }

    function keeperCharacterRecords(sessionName) {
        const stored = readKeeperSheetJson('coc_player_sheet_' + sessionName, null);
        const latest = isCharacterSheetData(stored) ? stored : null;
        const latestName = resolveSheetCharacterName(latest, '', appStorage.getItem('coc_session_to_char_' + sessionName));
        const lastActivity = Number(appStorage.getItem('coc_player_activity_' + sessionName)) || 0;
        if (latest) {
            rememberSheetCharacterName(sessionName, latestName);
            const latestId = String(latest._characterId || '');
            if (latestId && !appStorage.getItem(keeperCharacterKey(sessionName, latestId))) {
                cacheKeeperCharacter(sessionName, Object.assign({}, latest, {
                    _portraitImage: latest._portraitImage || getPlayerPortrait(sessionName)
                }), latestName, lastActivity);
            }
        }
        const storedIds = readKeeperSheetJson('coc_player_character_ids_' + sessionName, []);
        const ids = Array.isArray(storedIds) ? storedIds.filter(id => typeof id === 'string') : [];
        const records = Array.from(new Set(ids)).map(id => {
            const record = readKeeperSheetJson(keeperCharacterKey(sessionName, id), null);
            return record && isCharacterSheetData(record.data) ? Object.assign({ characterId: id }, record) : null;
        }).filter(Boolean);
        if (latest && !latest._characterId) records.push({ characterId: '', data: latest,
            characterName: latestName, lastActivity: lastActivity, portrait: getPlayerPortrait(sessionName) });
        return records;
    }

    const keeperSheetOffers = new Set();

    function getKeeperSheetImportScope() {
        const game = window.loginManager?.getActiveGameState?.();
        return JSON.stringify([getLoginUsername(), game?.gameName, game?.sessionEpoch, window.rooms?.getActiveId?.()]);
    }

    async function offerKeeperSheetImport(syncData, sender) {
        const scope = getKeeperSheetImportScope();
        const game = window.loginManager?.getActiveGameState?.();
        if (syncData.offerGame && syncData.offerGame !== game?.gameName) return;
        const key = JSON.stringify([scope, sender.toLowerCase(), syncData.sourceInstanceId, syncData.timestamp,
            syncData.characterId, hashSheetData(syncData.data)]);
        if (keeperSheetOffers.has(key)) return;
        keeperSheetOffers.add(key);
        if (keeperSheetOffers.size > 128) keeperSheetOffers.delete(keeperSheetOffers.values().next().value);

        const name = resolveSheetCharacterName(syncData.data, syncData.characterName)
            .slice(0, 160).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        try {
            const accepted = await window.showCustomConfirm('The Keeper sent "' + name + '". Import it as a separate character?', {
                title: 'Import Character from Keeper', type: 'info', confirmText: 'Import', cancelText: 'Decline'
            });
            if (!accepted || getKeeperSheetImportScope() !== scope || !isSheetKeeperSender(sender)) return;

            // The app reads this after startup too, so the import does not depend on an open iframe.
            const store = getAppStorage('character-sheet');
            const queueKey = 'character_sheet_keeper_import_' + getSheetSyncInstanceId() + '_' + Date.now() + '_' + hashSheetData(syncData.data);
            store[queueKey] = { data: syncData.data };
            await setAppStorage('character-sheet', store, { durable: true });
            if (getKeeperSheetImportScope() !== scope) return;
            window.broadcastToIpcChannel?.('player-character-sheet-update', { keeperImportQueued: true });
            await window.launchInstalledApp('character-sheet', { source: 'keeper-sheet-import' });
        } catch (error) {
            console.warn('[SheetSync] Keeper import:', error.message);
            window.showExperienceNotification?.('Could not open the Keeper import. Open Character Sheet or ask the Keeper to send it again.',
                '#c62828', 'white', 6000);
        }
    }

    // Handle incoming sheet sync from keeper or player
    function handleIncomingSheetSync(syncData, fromPlayer) {
        if (!isCharacterSheetData(syncData && syncData.data)) {
            reportIgnoredSheetData('message');
            return false;
        }
        const keeperMode = window.isKeeperMode();

        if (keeperMode) {
            // KEEPER receiving sheet from PLAYER
            // Store player sheet indexed by SESSION NAME (not character name)
            const playerSheetKey = 'coc_player_sheet_' + fromPlayer;
            const incomingId = String(syncData.data && syncData.data._characterId || '');
            const stampKey = 'coc_player_sheet_stamp_' + JSON.stringify([fromPlayer, incomingId]);
            const incomingAt = Number(syncData.timestamp) || 0;
            const incomingInstance = String(syncData.sourceInstanceId || '');
            const previousStamp = readKeeperSheetJson(stampKey, null);
            if (previousStamp && incomingInstance && previousStamp.instance === incomingInstance
                && incomingAt > 0 && incomingAt < previousStamp.at) return;

            // Check if this is a name change (character has old name stored)
            const mappingKey = 'coc_session_to_char_' + fromPlayer;
            const oldCharacterName = appStorage.getItem(mappingKey);
            const characterName = resolveSheetCharacterName(syncData.data, syncData.characterName, oldCharacterName);

            keeperCharacterRecords(fromPlayer);
            cacheKeeperCharacter(fromPlayer, syncData.data, characterName, incomingAt || Date.now());

            // Store player sheet — extract portrait into its own key to keep sheet JSON slim
            const _incomingSheet = Object.assign({}, syncData.data);
            const _incomingPortrait = (_incomingSheet['_portraitImage'] || '').toString();
            if (_incomingPortrait.startsWith('data:')) {
                appStorage.setItem(PLAYER_PORTRAIT_PREFIX + fromPlayer, _incomingPortrait);
            } else if (Object.prototype.hasOwnProperty.call(_incomingSheet, '_portraitImage') && !_incomingPortrait) {
                clearPlayerPortrait(fromPlayer);
            }
            delete _incomingSheet['_portraitImage'];
            appStorage.setItem(playerSheetKey, JSON.stringify(_incomingSheet));
            if (incomingAt > 0) appStorage.setItem(stampKey, JSON.stringify({ at: incomingAt, instance: incomingInstance }));

            // Store mapping: sessionName -> characterName for display purposes
            rememberSheetCharacterName(fromPlayer, characterName);

            // Update last activity timestamp for this player
            const activityKey = 'coc_player_activity_' + fromPlayer;
            appStorage.setItem(activityKey, (incomingAt || Date.now()).toString());

            // If name changed, remove old entry from player list and add new one
            if (oldCharacterName && oldCharacterName !== characterName) {
                refreshKeeperPlayerSheetsList();
            }

            // ALWAYS update keeper's player list first - this should never be skipped
            updateKeeperPlayerList(fromPlayer, characterName);

            // Broadcast updated name mappings to all players (debounced)
            scheduleBroadcastNameMap();

            const viewingSession = normalizeSessionName(currentlyViewingPlayerSheet);
            const incomingSession = normalizeSessionName(fromPlayer);
            const incomingCharacterIdentity = normalizeCharacterIdentity(characterName);

            let shouldApplyToCurrentView = false;

            const matchesCharacter = !currentlyViewingPlayerCharacterId || incomingId === currentlyViewingPlayerCharacterId;
            if (matchesCharacter && viewingSession && incomingSession && viewingSession === incomingSession) {
                shouldApplyToCurrentView = true;
            } else if (matchesCharacter && currentlyViewingPlayerSheet && incomingCharacterIdentity
                && getCachedSessionLoginUsername(currentlyViewingPlayerSheet)
                && getCachedSessionLoginUsername(currentlyViewingPlayerSheet) === getCachedSessionLoginUsername(fromPlayer)) {
                // Session names can drift on reconnect; if keeper is viewing the same
                // character identity, treat this as the same live sheet and retarget.
                let viewingCharacterName = '';
                try {
                    const viewingMappingKey = 'coc_session_to_char_' + currentlyViewingPlayerSheet;
                    viewingCharacterName = appStorage.getItem(viewingMappingKey) || '';
                } catch (e) {
                    viewingCharacterName = '';
                }

                const viewingCharacterIdentity = normalizeCharacterIdentity(viewingCharacterName);
                if (viewingCharacterIdentity && viewingCharacterIdentity === incomingCharacterIdentity) {
                    currentlyViewingPlayerSheet = fromPlayer;
                    showPlayerSheetIndicator(fromPlayer, characterName || fromPlayer);
                    shouldApplyToCurrentView = true;
                }
            }

            // If keeper is currently viewing this player's sheet, refresh it
            if (shouldApplyToCurrentView) {
                // BLOCK if wizard is open to prevent overwriting wizard data
                // But DON'T return early - we already updated the player list above
                if (typeof wizardState !== 'undefined' && wizardState.isOpen) {
                    // Just skip the field refresh, show small toast
                    showSheetSyncNotification({ characterName: characterName + ' (wizard open)' });
                } else {
                    // Suppress outbound sync while keeper applies player changes.
                    suppressOutgoingSyncFor(1200);
                    window.setAllFields(syncData.data, false, true);
                    if (typeof window.broadcastToIpcChannel === 'function') {
                        window.broadcastToIpcChannel('keeper-character-sheet', { sessionName: fromPlayer, data: syncData.data });
                    }

                    // Show small toast for auto-refresh
                    showSheetSyncNotification({ characterName: characterName + ' applied' });
                }
            } else {
                // Show normal small toast notification
                showSheetSyncNotification(syncData);
            }

            // Send house rules directly to the player who just connected/updated
            // Use targeted sync (to specific player) instead of broadcast (to ALL)
            // because players only receive messages addressed directly to them
            if (typeof window.syncHouseRulesToPlayer === 'function') {
                // Small delay to ensure player is ready to receive
                setTimeout(() => {
                    window.syncHouseRulesToPlayer(fromPlayer);
                }, 500);
            }
        } else {
            // PLAYER receiving sheet from KEEPER
            const currentPlayerName = getLoginUsername() || window.getPlayerName();
            const sender = (fromPlayer || '').toString().trim();
            const senderUpper = sender.toUpperCase();
            const currentPlayerUpper = (currentPlayerName || '').toString().trim().toUpperCase();
            const isFromKeeper = isSheetKeeperSender(sender);
            const isFromSelfSession = !!currentPlayerUpper && senderUpper === currentPlayerUpper;
            const sourceInstanceId = (syncData && syncData.sourceInstanceId ? syncData.sourceInstanceId : '').toString().trim();
            const ownInstanceId = getSheetSyncInstanceId();

            // Players process keeper updates and same-session updates from other browser instances.
            if (!isFromKeeper && !isFromSelfSession) {
                return;
            }

            // Same-session updates are only valid when they come from another browser instance.
            if (isFromSelfSession) {
                if (!sourceInstanceId || sourceInstanceId === ownInstanceId) {
                    return;
                }
            }

            if (syncData.offerImport === true) {
                const timestamp = Number(syncData.timestamp) || 0;
                if (isFromKeeper && !isFromSelfSession && timestamp && Date.now() - timestamp <= 5 * 60 * 1000) {
                    return offerKeeperSheetImport(syncData, sender);
                }
                return;
            }

            // Avoid overlapping apply operations; keep only the latest pending update.
            if (playerRemoteApplyInProgress) {
                try {
                    queuedPlayerRemoteSync = {
                        syncData: JSON.parse(JSON.stringify(syncData || {})),
                        fromPlayer: fromPlayer
                    };
                } catch (e) {
                    queuedPlayerRemoteSync = {
                        syncData: syncData,
                        fromPlayer: fromPlayer
                    };
                }
                return;
            }

            // Check if the update is too old (more than 5 minutes)
            if (syncData.timestamp) {
                const messageAge = Date.now() - syncData.timestamp;
                const fiveMinutes = 5 * 60 * 1000;
                if (messageAge > fiveMinutes) {
                    return;
                }
            }

            if (!document.getElementById('name') && typeof window.broadcastToIpcChannel === 'function') {
                window.broadcastToIpcChannel('player-character-sheet-update', {
                    data: syncData.data, characterId: syncData.characterId || '', fromKeeper: isFromKeeper
                });
                return;
            }

            // Get the character name from the received data
            const receivedCharName = syncData.characterName || syncData.data.name || 'Character from Keeper';
            const receivedCharId = (syncData.characterId || '').toString().trim();

            // Get all characters and check if one with this name already exists
            const characters = window.getAllCharacters();
            const existingCharIndex = receivedCharId
                ? characters.findIndex(c => (c && c.id ? c.id.toString() : '') === receivedCharId)
                : characters.findIndex(c => c.name === receivedCharName);

            let targetChar;
            let isUpdate = false;
            const incomingDataHash = hashSheetData(syncData.data || {});

            if (existingCharIndex !== -1) {
                // Character with this name exists - update it
                targetChar = characters[existingCharIndex];
                const currentDataJson = JSON.stringify(targetChar.data || {});
                const incomingDataJson = JSON.stringify(syncData.data || {});
                const currentPortrait = targetChar.portrait || null;
                const incomingPortrait = (syncData.data && syncData.data._portraitImage) ? syncData.data._portraitImage : null;

                // Duplicate/no-op update (common with repeated syncs) - skip load + popup noise
                if (currentDataJson === incomingDataJson && currentPortrait === incomingPortrait) {
                    return;
                }

                // If backup automation is enabled, capture current state before overwrite.
                triggerPreImportBackupIfEnabled();

                targetChar.data = syncData.data;
                targetChar.portrait = incomingPortrait;
                targetChar.lastModified = Date.now();
                isUpdate = true;
                markImportedSheetHash(incomingDataHash);
            } else {
                let targetCharId = receivedCharId;
                if (!targetCharId || characters.some(c => (c && c.id ? c.id.toString() : '') === targetCharId)) {
                    targetCharId = window.generateCharacterID();
                }
                // Create new character object with received data
                targetChar = {
                    id: targetCharId,
                    name: receivedCharName,
                    created: Date.now(),
                    lastModified: Date.now(),
                    data: syncData.data,
                    portrait: syncData.data._portraitImage || null
                };
                characters.push(targetChar);
                markImportedSheetHash(incomingDataHash);
            }

            // Save characters list
            window.saveAllCharacters(characters);

            // Prevent keeper-applied overwrite from triggering immediate player->keeper loop.
            beginPlayerRemoteSheetApply();
            suppressOutgoingSyncFor(SHEET_SYNC_IMPORT_SUPPRESS_MS);
            window.skipNextInitialSheetSync = true;

            // Apply into the currently open character directly when possible.
            // Avoiding a full loadCharacter roundtrip reduces race conditions where
            // an incoming update is acknowledged but not reflected in the UI.
            const currentLoadedId = (typeof window.getCurrentCharacterID === 'function')
                ? window.getCurrentCharacterID()
                : null;
            const canApplyDirectly = !!currentLoadedId && currentLoadedId === targetChar.id;

            const finishRemoteApply = () => {
                setTimeout(() => {
                    endPlayerRemoteSheetApply();
                }, 120);
            };

            if (canApplyDirectly) {
                if (typeof window.setAllFields === 'function') {
                    window.setAllFields(syncData.data, false, true);
                }
                finishRemoteApply();
            } else {
                window.skipNextInitialSheetSync = true;
                window.setCurrentCharacterID(targetChar.id);
                const loadPromise = (typeof window.loadCharacter === 'function')
                    ? window.loadCharacter(targetChar.id)
                    : Promise.resolve();

                Promise.resolve(loadPromise)
                    .then(() => {
                        // Fallback apply to guarantee visible UI update.
                        if (typeof window.setAllFields === 'function') {
                            window.setAllFields(syncData.data, false, true);
                        }
                    })
                    .finally(() => {
                        finishRemoteApply();
                    });
            }
            lastSelfBackupPublishHash = hashSheetData(syncData.data || {});
            if (!isFromSelfSession) {
                queueSharedSheetRefreshToKeeper(syncData.data);
            }

            // Update UI
            window.updateCharacterSelect();

            // Existing character updates are frequent; keep feedback minimal.
            if (isUpdate) {
                showSheetSyncNotification({ characterName: `${receivedCharName} updated from ${isFromKeeper ? 'Keeper' : 'another browser'}` });
                return;
            }

            // New character from keeper: show explicit notification.
            const notification = document.createElement('div');
            notification.className = 'skill-roll-notification';
            notification.style.cssText = 'position: fixed; top: 20px; right: 20px; background: #9C27B0; color: white; padding: 16px 24px; border-radius: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.3); z-index: 200001; font-size: 14px; font-weight: 500;';
            notification.textContent = isFromKeeper
                ? `📥 New character received from Keeper: ${receivedCharName}`
                : `📥 Character synced from another browser: ${receivedCharName}`;
            document.body.appendChild(notification);

            setTimeout(() => {
                notification.style.transition = 'opacity 0.3s';
                notification.style.opacity = '0';
                setTimeout(() => {
                    if (notification.parentNode) {
                        notification.parentNode.removeChild(notification);
                    }
                }, 300);
            }, 5000);
        }
    }

    function parseSheetBackupPayload(rawText) {
        if (!rawText) return null;
        let parsed;
        try {
            parsed = JSON.parse(rawText);
        } catch (e) {
            return null;
        }

        if (!parsed || typeof parsed !== 'object') return null;

        if (parsed.type === 'sheet_update') {
            if (isCharacterSheetData(parsed.data)) return parsed;
            reportIgnoredSheetData('backup');
            return null;
        }

        if (parsed.type === 'sheet_backup' && typeof parsed.data === 'string') {
            try {
                const decompressed = decompressData(parsed.data);
                const syncData = JSON.parse(decompressed);
                if (isCharacterSheetData(syncData && syncData.data)) return syncData;
                reportIgnoredSheetData('backup');
                return null;
            } catch (e) {
                return null;
            }
        }

        return null;
    }

    async function decompressBrotliBytesToText(bytes) {
        try {
            let decompressedBytes = null;

            if (window.brotliTar && typeof window.brotliTar.decompress === 'function') {
                decompressedBytes = await window.brotliTar.decompress(bytes);
            } else if (window.brotliReady) {
                const ready = await window.brotliReady;
                if (ready && typeof window.brotliDecompress === 'function') {
                    decompressedBytes = window.brotliDecompress(bytes);
                }
            }

            if (!decompressedBytes) {
                return '';
            }

            const view = (decompressedBytes instanceof Uint8Array)
                ? decompressedBytes
                : new Uint8Array(decompressedBytes);
            return new TextDecoder('utf-8').decode(view);
        } catch (e) {
            return '';
        }
    }

    async function parseSheetBackupFromResponse(response, requestedPath) {
        const path = (requestedPath || '').toString().toLowerCase();
        const isBrotliPath = path.endsWith('.br');

        try {
            if (isBrotliPath) {
                const arrayBuffer = await response.arrayBuffer();
                const rawText = await decompressBrotliBytesToText(new Uint8Array(arrayBuffer));
                if (!rawText) return null;
                return parseSheetBackupPayload(rawText);
            }

            const rawText = await response.text();
            return parseSheetBackupPayload(rawText);
        } catch (e) {
            return null;
        }
    }

    function buildSignalPathCandidates(signalData) {
        const candidates = [];
        const signalType = (signalData && signalData.type ? signalData.type.toString() : '').toLowerCase();
        const isKeeperToPlayerSignal = signalType === 'keeper_sheet_file_update';
        const encoding = (signalData && signalData.fileEncoding ? signalData.fileEncoding.toString() : '').toLowerCase();
        const explicitFallback = normalizeRelativePath(signalData && signalData.fallbackPath ? signalData.fallbackPath : '');
        const brOnlySignal = encoding === 'br-json' && !explicitFallback;
        const pushCandidate = (value) => {
            const normalized = normalizeRelativePath(value);
            if (!normalized) return;
            if (!candidates.includes(normalized)) {
                candidates.push(normalized);
            }
        };

        pushCandidate(signalData.path || `${SHEET_SYNC_BACKUP_DIR}/${SHEET_SYNC_BACKUP_BR_FILENAME}`);
        pushCandidate(signalData.fallbackPath || '');

        // If only one of .json/.json.br is present, add the opposite as fallback
        // unless the signal is explicitly Brotli-only.
        if (!brOnlySignal && candidates.length > 0) {
            const first = candidates[0];
            if (first.endsWith('.br')) {
                pushCandidate(first.replace(/\.br$/i, ''));
            } else {
                pushCandidate(first + '.br');
            }
        }

        // Only player->keeper signals should fall back to the shared backup path.
        if (!isKeeperToPlayerSignal) {
            pushCandidate(`${SHEET_SYNC_BACKUP_DIR}/${SHEET_SYNC_BACKUP_BR_FILENAME}`);
            if (!brOnlySignal) {
                pushCandidate(`${SHEET_SYNC_BACKUP_DIR}/${SHEET_SYNC_BACKUP_FILENAME}`);
            }
        }

        return candidates;
    }

    function buildSheetSignalToken(signalData) {
        return [
            signalData.timestamp || 0,
            signalData.hash || '',
            signalData.path || '',
            signalData.loginUsername || '',
            signalData.fallbackPath || '',
            signalData.fileEncoding || '',
            signalData.type || '',
            signalData.sourceInstanceId || '',
            signalData.scope || '',
            signalData.targetSession || ''
        ].join('|');
    }

    function resolveSignalLoginUsername(signalData, fromPlayer) {
        let loginUsername = '';
        if (signalData && signalData.loginUsername) {
            loginUsername = signalData.loginUsername.toString().trim();
        }

        if (!loginUsername && window.chatUsernameMap && typeof window.chatUsernameMap === 'object') {
            loginUsername = (window.chatUsernameMap[fromPlayer] || '').toString().trim();
        }

        if (!loginUsername) {
            try {
                loginUsername = (appStorage.getItem('coc_session_to_login_' + fromPlayer) || '').trim();
            } catch (e) {
                loginUsername = '';
            }
        }

        if (loginUsername) {
            try {
                appStorage.setItem('coc_session_to_login_' + fromPlayer, loginUsername);
            } catch (e) {
                // Best-effort cache only
            }
        }

        return loginUsername;
    }

    async function fetchAndApplySheetSyncSignal(playerSessionName) {
        const pending = pendingSignalByPlayer[playerSessionName];
        if (!pending || signalFetchInProgress[playerSessionName]) {
            return;
        }

        signalFetchInProgress[playerSessionName] = true;

        try {
            const signalData = pending.signalData || {};
            const token = pending.token || '';
            let loginUsername = resolveSignalLoginUsername(signalData, playerSessionName);
            if (!loginUsername && typeof resolveSessionLoginUsername === 'function') {
                try {
                    loginUsername = await resolveSessionLoginUsername(playerSessionName, 'SL');
                } catch (e) {
                    loginUsername = '';
                }
            }
            const pathCandidates = buildSignalPathCandidates(signalData);
            if (!pathCandidates.length) {
                return;
            }

            let syncData = null;
            const signalScope = (signalData.scope || '').toString().trim().toLowerCase();
            const currentSessionUpper = (typeof window.getPlayerName === 'function' ? window.getPlayerName() : '').toString().trim().toUpperCase();
            const targetSessionUpper = (playerSessionName || '').toString().trim().toUpperCase();
            const isSelfSessionSignal = signalScope === SHEET_SYNC_SELF_SIGNAL_SCOPE &&
                !!currentSessionUpper &&
                currentSessionUpper === targetSessionUpper;

            // For self-session mirrors, prefer direct file API access first.
            if (isSelfSessionSignal) {
                try {
                    const fetchedOwn = await fetchOwnSheetBackupViaServerFiles(pathCandidates);
                    if (fetchedOwn && fetchedOwn.syncData && fetchedOwn.syncData.data) {
                        syncData = fetchedOwn.syncData;
                    }
                } catch (e) {
                    // Fall through to HTTP path.
                }
            }

            for (let i = 0; i < pathCandidates.length; i++) {
                if (syncData && syncData.data) {
                    break;
                }
                const candidatePath = pathCandidates[i];
                const fileUrl = buildPublicSheetSyncUrl(loginUsername, candidatePath, signalData.timestamp || Date.now());
                if (!fileUrl) {
                    continue;
                }

                let response;
                try {
                    response = await fetch(fileUrl, {
                        method: 'GET',
                        mode: 'cors',
                        credentials: 'include',
                        cache: 'no-store'
                    });
                } catch (e) {
                    response = null;
                }

                if (!response || !response.ok) {
                    continue;
                }

                syncData = await parseSheetBackupFromResponse(response, candidatePath);
                if (syncData && syncData.data) {
                    break;
                }
            }

            if (!syncData || !syncData.data) {
                return;
            }

            if (!syncData.playerName) {
                syncData.playerName = playerSessionName;
            }
            if (!syncData.sourceInstanceId && signalData && signalData.sourceInstanceId) {
                syncData.sourceInstanceId = signalData.sourceInstanceId;
            }

            if (typeof window.handleIncomingSheetSync === 'function') {
                window.handleIncomingSheetSync(syncData, playerSessionName);
            }

            try {
                appStorage.setItem('coc_sheet_signal_last_' + playerSessionName, token);
            } catch (e) {
                // Best-effort cache only
            }
        } catch (error) {
            // Silent fail - regular sync fallback can still arrive
        } finally {
            signalFetchInProgress[playerSessionName] = false;

            const latest = pendingSignalByPlayer[playerSessionName];
            if (latest && latest.token !== pending.token) {
                setTimeout(() => {
                    fetchAndApplySheetSyncSignal(playerSessionName);
                }, 25);
            }
        }
    }

    async function fetchOwnSheetBackupViaServerFiles(pathCandidates) {
        if (!window.serverFiles || typeof window.serverFiles.downloadFile !== 'function') {
            return null;
        }

        for (let i = 0; i < pathCandidates.length; i++) {
            const candidatePath = pathCandidates[i];
            if (!candidatePath) {
                continue;
            }

            let downloaded;
            try {
                downloaded = await window.serverFiles.downloadFile(candidatePath, {
                    filePriority: 'background',
                    fileOrigin: 'sheet-sync:self-poll',
                    fileDeadlineMs: 120000
                });
            } catch (e) {
                downloaded = null;
            }

            const base64Content = (downloaded && downloaded.content ? downloaded.content.toString() : '').trim();
            if (!base64Content) {
                continue;
            }

            let syncData = null;
            try {
                if (candidatePath.toLowerCase().endsWith('.br')) {
                    const compressedBytes = base64ToUint8Array(base64Content);
                    if (!compressedBytes || compressedBytes.length === 0) {
                        continue;
                    }
                    const rawText = await decompressBrotliBytesToText(compressedBytes);
                    if (!rawText) {
                        continue;
                    }
                    syncData = parseSheetBackupPayload(rawText);
                } else {
                    const rawText = base64ToUtf8(base64Content);
                    if (!rawText) {
                        continue;
                    }
                    syncData = parseSheetBackupPayload(rawText);
                }
            } catch (e) {
                syncData = null;
            }

            if (syncData && syncData.data) {
                return {
                    syncData: syncData,
                    path: candidatePath
                };
            }
        }

        return null;
    }

    async function pollOwnSheetBackupForCrossBrowserSync() {
        if (selfSyncPollInProgress) {
            return;
        }
        if (isSheetSyncTrafficPaused()) {
            return;
        }
        if (typeof window.isKeeperMode === 'function' && window.isKeeperMode()) {
            return;
        }
        if (window.networkManager && typeof window.networkManager.isServerConnected === 'function' && !window.networkManager.isServerConnected()) {
            return;
        }

        const playerSessionName = (typeof window.getPlayerName === 'function' ? window.getPlayerName() : '').toString().trim();
        if (!playerSessionName || playerSessionName === 'Investigator' || playerSessionName === 'Player') {
            return;
        }

        const pollNow = Date.now();
        if (pollNow < selfSyncNextPollAt) {
            return;
        }

        selfSyncPollInProgress = true;
        selfSyncNextPollAt = pollNow + SHEET_SYNC_SELF_POLL_BASE_INTERVAL_MS;
        let backupAvailable = false;

        try {
            const signalData = {
                v: 1,
                type: 'sheet_file_update',
                scope: SHEET_SYNC_SELF_SIGNAL_SCOPE,
                targetSession: playerSessionName,
                playerName: playerSessionName,
                loginUsername: '',
                path: `${SHEET_SYNC_BACKUP_DIR}/${SHEET_SYNC_BACKUP_BR_FILENAME}`,
                fallbackPath: '',
                fileEncoding: 'br-json'
            };
            const pathCandidates = buildSignalPathCandidates(signalData);
            if (!pathCandidates.length) {
                return;
            }

            let fetched = await fetchOwnSheetBackupViaServerFiles(pathCandidates);
            let syncData = fetched ? fetched.syncData : null;
            let chosenPath = fetched ? fetched.path : '';
            let loginUsername = '';

            // Fallback for environments where direct file API access fails.
            if (!syncData || !syncData.data) {
                loginUsername = await resolveCurrentLoginUsername(playerSessionName);
                if (!loginUsername) {
                    return;
                }

                for (let i = 0; i < pathCandidates.length; i++) {
                    const candidatePath = pathCandidates[i];
                    const fileUrl = buildPublicSheetSyncUrl(loginUsername, candidatePath, Date.now());
                    if (!fileUrl) {
                        continue;
                    }

                    let response;
                    try {
                        response = await fetch(fileUrl, {
                            method: 'GET',
                            mode: 'cors',
                            credentials: 'include',
                            cache: 'no-store'
                        });
                    } catch (e) {
                        response = null;
                    }

                    if (!response || !response.ok) {
                        continue;
                    }

                    syncData = await parseSheetBackupFromResponse(response, candidatePath);
                    if (syncData && syncData.data) {
                        chosenPath = candidatePath;
                        break;
                    }
                }
            }

            if (!syncData || !syncData.data) {
                return;
            }
            backupAvailable = true;

            const sourceInstanceId = (syncData.sourceInstanceId || '').toString().trim();
            const incomingHash = hashSheetData(syncData.data || {});
            if (sourceInstanceId && sourceInstanceId === getSheetSyncInstanceId()) {
                return;
            }
            if (!sourceInstanceId) {
                const ownData = (typeof window.getAllFields === 'function') ? window.getAllFields() : null;
                const ownHash = ownData ? hashSheetData(ownData) : '';
                if ((ownHash && ownHash === incomingHash) || (lastSelfBackupPublishHash && lastSelfBackupPublishHash === incomingHash)) {
                    return;
                }
            }

            const pseudoSignal = {
                timestamp: syncData.timestamp || 0,
                hash: incomingHash,
                path: chosenPath || signalData.path,
                loginUsername: loginUsername || '',
                fallbackPath: signalData.fallbackPath,
                fileEncoding: (chosenPath || '').toLowerCase().endsWith('.br') ? 'br-json' : 'json',
                type: signalData.type,
                sourceInstanceId: sourceInstanceId || 'no-instance',
                scope: signalData.scope,
                targetSession: signalData.targetSession
            };
            const token = buildSheetSignalToken(pseudoSignal);
            const storageKey = 'coc_sheet_signal_last_' + playerSessionName;

            try {
                const previousToken = appStorage.getItem(storageKey) || '';
                if (previousToken === token) {
                    return;
                }
            } catch (e) {
                // Ignore cache read failures
            }

            if (!syncData.playerName) {
                syncData.playerName = playerSessionName;
            }
            if (!syncData.sourceInstanceId) {
                syncData.sourceInstanceId = 'backup_' + (syncData.timestamp || 0) + '_' + incomingHash;
            }

            if (typeof window.handleIncomingSheetSync === 'function') {
                window.handleIncomingSheetSync(syncData, playerSessionName);
            }

            try {
                appStorage.setItem(storageKey, token);
            } catch (e) {
                // Best-effort cache only
            }
        } catch (e) {
            // Silent fallback polling.
        } finally {
            selfSyncPollInProgress = false;
            if (backupAvailable) {
                selfSyncPollMissCount = 0;
                selfSyncNextPollAt = Date.now() + SHEET_SYNC_SELF_POLL_BASE_INTERVAL_MS;
            } else {
                selfSyncPollMissCount = Math.min(selfSyncPollMissCount + 1, 8);
                const backoffMs = Math.min(
                    SHEET_SYNC_SELF_POLL_MAX_BACKOFF_MS,
                    SHEET_SYNC_SELF_POLL_BASE_INTERVAL_MS * Math.pow(2, Math.min(selfSyncPollMissCount, 3))
                );
                selfSyncNextPollAt = Date.now() + backoffMs;
            }
        }
    }

    function startOwnSheetBackupPolling() {
        if (selfSyncPollTimer) {
            return;
        }

        selfSyncPollTimer = setInterval(() => {
            pollOwnSheetBackupForCrossBrowserSync();
        }, SHEET_SYNC_SELF_POLL_INTERVAL_MS);

        setTimeout(() => {
            pollOwnSheetBackupForCrossBrowserSync();
        }, Math.floor(SHEET_SYNC_SELF_POLL_BASE_INTERVAL_MS / 2));
    }

    async function publishOwnSheetBackupIfChanged() {
        // VellumOS hosts sheets in app iframes; its own fields are desktop settings, not a character.
        if (!document.getElementById('name')) return;
        if (selfSyncPublishInProgress) {
            return;
        }
        if (isSheetSyncTrafficPaused()) {
            return;
        }
        if (typeof window.isKeeperMode === 'function' && window.isKeeperMode()) {
            return;
        }
        if (!window.serverFiles || typeof window.serverFiles.uploadFile !== 'function') {
            return;
        }
        if (window.networkManager && typeof window.networkManager.isServerConnected === 'function' && !window.networkManager.isServerConnected()) {
            return;
        }

        const playerSessionName = (typeof window.getPlayerName === 'function' ? window.getPlayerName() : '').toString().trim();
        if (!playerSessionName || playerSessionName === 'Investigator' || playerSessionName === 'Player') {
            return;
        }

        const isSyncSuppressed = (typeof window.isSyncSuppressed === 'function')
            ? !!window.isSyncSuppressed()
            : !!window.suppressSync;
        if (isSyncSuppressed) {
            return;
        }

        const sheetData = (typeof window.getAllFields === 'function') ? window.getAllFields() : null;
        if (!sheetData || typeof sheetData !== 'object') {
            return;
        }

        const currentHash = hashSheetData(sheetData);
        if (!currentHash || currentHash === lastSelfBackupPublishHash) {
            return;
        }

        selfSyncPublishInProgress = true;

        try {
            const syncPayload = buildSyncPayload(playerSessionName, sheetData);
            const backupInfo = await uploadSharedSheetSyncBackup(syncPayload, playerSessionName);
            if (!backupInfo) {
                return;
            }

            lastSelfBackupPublishHash = currentHash;

            // Nudge other sessions right away; they still reject own-instance echoes.
            try {
                await sendSelfSessionMirrorSignal(syncPayload, playerSessionName);
            } catch (e) {
                // Best-effort only.
            }
        } catch (e) {
            // Silent fallback publisher.
        } finally {
            selfSyncPublishInProgress = false;
        }
    }

    function startOwnSheetBackupPublisher() {
        if (selfSyncPublishTimer) {
            return;
        }

        selfSyncPublishTimer = setInterval(() => {
            publishOwnSheetBackupIfChanged();
        }, SHEET_SYNC_SELF_PUBLISH_INTERVAL_MS);

        setTimeout(() => {
            publishOwnSheetBackupIfChanged();
        }, Math.floor(SHEET_SYNC_SELF_PUBLISH_INTERVAL_MS / 2));
    }

    function getKeeperStoredSessionNames() {
        try {
            const raw = appStorage.getItem('coc_keeper_player_list');
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return [];
            return parsed
                .map(function(v) { return (v || '').toString().trim(); })
                .filter(function(v) { return !!v; });
        } catch (e) {
            return [];
        }
    }

    async function getKeeperPollSessionNames() {
        const state = window.loginManager && typeof window.loginManager.getActiveGameState === 'function'
            ? window.loginManager.getActiveGameState() : null;
        if (state && state.gameName) {
            const login = getLoginUsername();
            if (state.verified !== true || String(state.gm || '').toLowerCase() !== login.toLowerCase()) return [];
            const query = new URLSearchParams({ kom: 'GAMEINFO', navn: login, name: state.gameName });
            const response = await fetch('/terning.html?' + query.toString(), { credentials: 'include', cache: 'no-store' });
            if (!response.ok) throw new Error('GAME_MEMBERS_UNAVAILABLE');
            const fields = {};
            (await response.text()).split('|').forEach(part => {
                const index = part.indexOf('=');
                if (index > 0) fields[part.slice(0, index)] = part.slice(index + 1);
            });
            if (fields.name !== state.gameName || String(fields.gm || '').toLowerCase() !== login.toLowerCase()) return [];
            return String(fields.players || '').split(',').flatMap(member => {
                const index = member.lastIndexOf(':');
                const memberLogin = member.slice(0, index).trim();
                return index > 0 && /^accepted\*?$/i.test(member.slice(index + 1))
                    && memberLogin.toLowerCase() !== login.toLowerCase() ? [memberLogin] : [];
            });
        }
        const sessions = new Set();
        const stored = getKeeperStoredSessionNames();
        for (let i = 0; i < stored.length; i++) {
            const name = stored[i];
            if (name && name.toUpperCase() !== 'SL' && name.toUpperCase() !== 'KEEPER') {
                sessions.add(name);
            }
        }

        if (typeof window.getOnlineUsersList === 'function') {
            try {
                const online = await window.getOnlineUsersList();
                if (Array.isArray(online)) {
                    for (let i = 0; i < online.length; i++) {
                        const name = (online[i] || '').toString().trim();
                        if (name && name.toUpperCase() !== 'SL' && name.toUpperCase() !== 'KEEPER') {
                            sessions.add(name);
                        }
                    }
                }
            } catch (e) {
                // Best-effort source only.
            }
        }

        return Array.from(sessions);
    }

    async function fetchSharedSheetSyncForSession(playerSessionName, loginUsername) {
        const signalData = {
            type: 'sheet_file_update',
            loginUsername: loginUsername,
            path: `${SHEET_SYNC_BACKUP_DIR}/${SHEET_SYNC_BACKUP_BR_FILENAME}`,
            fallbackPath: '',
            fileEncoding: 'br-json'
        };
        const pathCandidates = buildSignalPathCandidates(signalData);
        if (!pathCandidates.length) {
            return null;
        }

        for (let i = 0; i < pathCandidates.length; i++) {
            const candidatePath = pathCandidates[i];
            const fileUrl = buildPublicSheetSyncUrl(loginUsername, candidatePath, Date.now());
            if (!fileUrl) {
                continue;
            }

            let response;
            try {
                response = await fetch(fileUrl, {
                    method: 'GET',
                    mode: 'cors',
                    credentials: 'include',
                    cache: 'no-store'
                });
            } catch (e) {
                response = null;
            }

            if (!response || !response.ok) {
                continue;
            }

            const syncData = await parseSheetBackupFromResponse(response, candidatePath);
            if (syncData && syncData.data) {
                if (!syncData.playerName) {
                    syncData.playerName = playerSessionName;
                }
                return {
                    syncData: syncData,
                    path: candidatePath
                };
            }
        }

        return null;
    }

    async function pollKeeperSharedSheetBackups() {
        if (keeperSyncPollInProgress) {
            return;
        }
        if (isSheetSyncTrafficPaused()) {
            return;
        }
        if (typeof window.isKeeperMode !== 'function' || !window.isKeeperMode()) {
            return;
        }
        if (window.networkManager && typeof window.networkManager.isServerConnected === 'function' && !window.networkManager.isServerConnected()) {
            return;
        }
        const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : true;
        if (!isLoggedIn) {
            return;
        }

        keeperSyncPollInProgress = true;

        try {
            const sessions = await getKeeperPollSessionNames();
            for (let i = 0; i < sessions.length; i++) {
                const sessionName = (sessions[i] || '').toString().trim();
                if (!sessionName) continue;

                const activeGame = window.loginManager && typeof window.loginManager.getActiveGameState === 'function'
                    ? window.loginManager.getActiveGameState() : null;
                const loginUsername = activeGame && activeGame.gameName
                    ? sessionName : await resolveSessionLoginUsername(sessionName, 'SL');
                if (!loginUsername) {
                    continue;
                }
                cacheSessionLoginUsername(sessionName, loginUsername);

                const fetched = await fetchSharedSheetSyncForSession(sessionName, loginUsername);
                if (!fetched || !fetched.syncData || !fetched.syncData.data) {
                    continue;
                }

                const syncData = fetched.syncData;
                const token = [
                    syncData.timestamp || 0,
                    hashSheetData(syncData.data || {}),
                    syncData.sourceInstanceId || '',
                    syncData.characterName || '',
                    loginUsername,
                    fetched.path || ''
                ].join('|');
                const storageKey = 'coc_keeper_sheet_poll_last_' + sessionName;

                let previousToken = '';
                try {
                    previousToken = appStorage.getItem(storageKey) || '';
                } catch (e) {
                    previousToken = '';
                }
                if (previousToken === token) {
                    continue;
                }

                if (typeof window.handleIncomingSheetSync === 'function') {
                    window.handleIncomingSheetSync(syncData, sessionName);
                }

                try {
                    appStorage.setItem(storageKey, token);
                } catch (e) {
                    // Best-effort cache only.
                }
            }
        } catch (e) {
            // Silent keeper fallback polling.
        } finally {
            keeperSyncPollInProgress = false;
        }
    }

    function startKeeperSharedSheetBackupPolling() {
        if (keeperSyncPollTimer) {
            return;
        }

        keeperSyncPollTimer = setInterval(() => {
            pollKeeperSharedSheetBackups();
        }, SHEET_SYNC_KEEPER_POLL_INTERVAL_MS);

        setTimeout(() => {
            pollKeeperSharedSheetBackups();
        }, Math.floor(SHEET_SYNC_KEEPER_POLL_INTERVAL_MS / 2));
    }

    function isSheetKeeperSender(sender) {
        const senderUpper = String(sender || '').trim().toUpperCase();
        const game = window.loginManager && typeof window.loginManager.getActiveGameState === 'function'
            ? window.loginManager.getActiveGameState() : null;
        if (game && game.gameName) {
            return game.verified === true && String(game.gm || '').toUpperCase() === senderUpper;
        }
        return senderUpper === 'SL' || senderUpper === 'KEEPER';
    }

    function handleIncomingSheetSyncSignal(signalData, fromPlayer) {
        const keeperMode = typeof window.isKeeperMode === 'function' ? window.isKeeperMode() : false;

        if (!signalData || typeof signalData !== 'object') {
            return;
        }

        const sender = (fromPlayer || signalData.playerName || '').toString().trim();
        if (!sender) {
            return;
        }

        const senderUpper = sender.toUpperCase();
        const currentPlayerUpper = String(getLoginUsername() || (typeof window.getPlayerName === 'function' ? window.getPlayerName() : '')).trim().toUpperCase();
        const isFromKeeper = isSheetKeeperSender(sender);
        const isFromSelfSession = !!currentPlayerUpper && senderUpper === currentPlayerUpper;
        const signalScope = (signalData.scope || '').toString().trim().toLowerCase();
        const targetSessionRaw = (signalData.targetSession || signalData.playerName || '').toString().trim();
        const targetSessionUpper = targetSessionRaw.toUpperCase();
        const isSelfSessionTarget = !!currentPlayerUpper && targetSessionUpper === currentPlayerUpper;
        const isSelfSessionSignal = isFromSelfSession || (signalScope === SHEET_SYNC_SELF_SIGNAL_SCOPE && isSelfSessionTarget);
        const signalSourceInstanceId = (signalData.sourceInstanceId || '').toString().trim();
        const playerSignalKey = (signalScope === SHEET_SYNC_SELF_SIGNAL_SCOPE && targetSessionRaw)
            ? targetSessionRaw
            : sender;

        // In keeper mode, accept only player-originated signals and ignore self-session mirrors.
        if (keeperMode && (isFromKeeper || signalScope === SHEET_SYNC_SELF_SIGNAL_SCOPE)) {
            return;
        }
        // In player mode, accept keeper-originated signals and same-session signals
        // that came from another browser instance.
        if (!keeperMode && !isFromKeeper && !isSelfSessionSignal) {
            return;
        }
        if (!keeperMode && isSelfSessionSignal) {
            if (!signalSourceInstanceId || signalSourceInstanceId === getSheetSyncInstanceId()) {
                return;
            }
        }

        const token = buildSheetSignalToken(signalData);

        try {
            const previousToken = appStorage.getItem('coc_sheet_signal_last_' + playerSignalKey) || '';
            if (previousToken === token) {
                return;
            }
        } catch (e) {
            // Ignore cache read failures
        }

        pendingSignalByPlayer[playerSignalKey] = {
            signalData: signalData,
            token: token
        };

        clearTimeout(pendingSignalTimers[playerSignalKey]);
        pendingSignalTimers[playerSignalKey] = setTimeout(() => {
            fetchAndApplySheetSyncSignal(playerSignalKey);
        }, SHEET_SYNC_FETCH_DEBOUNCE_MS);
    }

    // Track which players we've already asked about (to avoid spam)
    const askedForPlayerSheets = new Set();

    // Offer to request a player sheet from an unknown player
    function offerToRequestPlayerSheet(playerSessionName) {
        if (askedForPlayerSheets.has(playerSessionName)) {
            return;
        }

        const playerListKey = 'coc_keeper_player_list';
        const stored = appStorage.getItem(playerListKey);
        const sessionNames = stored ? JSON.parse(stored) : [];

        if (sessionNames.includes(playerSessionName)) {
            return;
        }

        askedForPlayerSheets.add(playerSessionName);

        // Create notification with action button
        const notification = document.createElement('div');
        notification.style.cssText = `
            position: fixed;
            bottom: 20px;
            right: 20px;
            background: #FF9800;
            color: white;
            padding: 16px 20px;
            border-radius: 8px;
            box-shadow: 0 4px 16px rgba(0,0,0,0.3);
            z-index: 15000;
            max-width: 350px;
            font-size: 14px;
        `;

        const message = document.createElement('div');
        message.style.cssText = 'margin-bottom: 12px; font-weight: bold;';
        message.textContent = `📋 New player detected: ${playerSessionName}`;
        notification.appendChild(message);

        const description = document.createElement('div');
        description.style.cssText = 'margin-bottom: 12px; font-size: 12px; opacity: 0.9;';
        description.textContent = 'This player is not in your sheets list. Request their character sheet?';
        notification.appendChild(description);

        const buttonContainer = document.createElement('div');
        buttonContainer.style.cssText = 'display: flex; gap: 8px;';

        const requestButton = document.createElement('button');
        requestButton.textContent = 'Request Sheet';
        requestButton.style.cssText = `
            flex: 1;
            padding: 8px 16px;
            background: white;
            color: #FF9800;
            border: none;
            border-radius: 4px;
            font-weight: bold;
            cursor: pointer;
            transition: background 0.2s;
        `;
        requestButton.onmouseover = () => requestButton.style.background = '#f5f5f5';
        requestButton.onmouseout = () => requestButton.style.background = 'white';
        requestButton.onclick = () => {
            requestPlayerSheet(playerSessionName);
            notification.remove();
        };

        const dismissButton = document.createElement('button');
        dismissButton.textContent = 'Dismiss';
        dismissButton.style.cssText = `
            padding: 8px 16px;
            background: rgba(255,255,255,0.2);
            color: white;
            border: none;
            border-radius: 4px;
            font-weight: bold;
            cursor: pointer;
            transition: background 0.2s;
        `;
        dismissButton.onmouseover = () => dismissButton.style.background = 'rgba(255,255,255,0.3)';
        dismissButton.onmouseout = () => dismissButton.style.background = 'rgba(255,255,255,0.2)';
        dismissButton.onclick = () => notification.remove();

        buttonContainer.appendChild(requestButton);
        buttonContainer.appendChild(dismissButton);
        notification.appendChild(buttonContainer);

        document.body.appendChild(notification);

        // Auto-dismiss after 15 seconds
        setTimeout(() => {
            if (document.body.contains(notification)) {
                notification.remove();
            }
        }, 15000);
    }

    // Request a player sheet by sending a chat message
    async function requestPlayerSheet(playerSessionName) {
        try {
            const message = 'SHEET_REQUEST';
            await window.sendChatMessageProgrammatic(message, playerSessionName);

            window.showExperienceNotification(
                `📤 Sheet request sent to ${playerSessionName}\n\nWaiting for response...`,
                '#2196F3'
            );
        } catch (error) {
            alert('Error requesting player sheet: ' + error.message);
        }
    }

    // Automatically request a player sheet from a new player
    async function autoRequestPlayerSheet(playerSessionName) {
        if (askedForPlayerSheets.has(playerSessionName)) {
            return;
        }

        // Check if logged in - silently skip if not
        // This prevents errors when keeper loads before login
        const isLoggedIn = typeof window.isUserLoggedIn === 'function' ? window.isUserLoggedIn() : true;
        if (!isLoggedIn) {
            return; // Not logged in yet - can't send messages
        }

        const playerListKey = 'coc_keeper_player_list';
        const stored = appStorage.getItem(playerListKey);
        const sessionNames = stored ? JSON.parse(stored) : [];

        if (sessionNames.includes(playerSessionName)) {
            return;
        }

        askedForPlayerSheets.add(playerSessionName);

        try {
            const message = 'SHEET_REQUEST';
            await window.sendChatMessageProgrammatic(message, playerSessionName);

            window.showExperienceNotification(
                `📥 Requesting sheet from new player: ${playerSessionName}`,
                '#4CAF50',
                'white',
                3000
            );
        } catch (error) {
            // Silently fail
        }
    }

    // Update keeper's player list with new player
    function updateKeeperPlayerList(sessionName, characterName) {
        const playerListKey = 'coc_keeper_player_list';
        const stored = appStorage.getItem(playerListKey);
        let playerList = stored ? JSON.parse(stored) : [];

        // Filter out invalid entries (empty strings, null, undefined)
        // Be permissive with names - allow any non-empty string
        const cleanedList = playerList.filter(entry => {
            return entry && typeof entry === 'string' && entry.trim().length > 0;
        });

        if (cleanedList.length !== playerList.length) {
            playerList = cleanedList;
            appStorage.setItem(playerListKey, JSON.stringify(playerList));
        }

        // Add player if not already in list
        if (!playerList.includes(sessionName)) {
            playerList.push(sessionName);
            appStorage.setItem(playerListKey, JSON.stringify(playerList));
        }

        refreshKeeperPlayerSheetsList();
    }

    // Format time since last activity
    function formatTimeSinceActivity(timestamp) {
        if (!timestamp) return 'No activity';

        const now = Date.now();
        const diff = now - parseInt(timestamp);

        const seconds = Math.floor(diff / 1000);
        const minutes = Math.floor(seconds / 60);
        const hours = Math.floor(minutes / 60);
        const days = Math.floor(hours / 24);

        if (days > 0) {
            return `${days}d ago`;
        } else if (hours > 0) {
            return `${hours}h ago`;
        } else if (minutes > 0) {
            return `${minutes}m ago`;
        } else if (seconds > 30) {
            return `${seconds}s ago`;
        } else {
            return 'Just now';
        }
    }

    // Generate consistent color for a player based on their session name
    function getPlayerColor(sessionName) {
        let hash = 0;
        for (let i = 0; i < sessionName.length; i++) {
            hash = sessionName.charCodeAt(i) + ((hash << 5) - hash);
        }

        const hue = Math.abs(hash % 360);
        const saturation = 65 + (Math.abs(hash >> 8) % 20);
        const isDarkMode = document.body.classList.contains('dark-mode');

        if (isDarkMode) {
            // Dark mode: use darker tones (lower lightness)
            const darkLightness = 25 + (Math.abs(hash >> 16) % 15); // 25-40% lightness
            return {
                bg: `hsl(${hue}, ${saturation}%, ${darkLightness}%)`,
                border: `hsl(${hue}, ${saturation}%, ${darkLightness + 20}%)`,
                borderHover: `hsl(${hue}, ${saturation}%, ${darkLightness + 30}%)`,
                bgHover: `hsl(${hue}, ${saturation}%, ${darkLightness + 10}%)`,
                text: '#ffffff',
                textStrong: '#ffffff',
                textMuted: '#ffffff'
            };
        }

        // Light mode: use lighter tones (higher lightness) - original behavior
        const lightness = 75 + (Math.abs(hash >> 16) % 15); // 75-90% lightness for pastel look
        return {
            bg: `hsl(${hue}, ${saturation}%, ${lightness}%)`,
            border: `hsl(${hue}, ${saturation}%, ${lightness - 20}%)`,
            borderHover: `hsl(${hue}, ${saturation}%, ${lightness - 30}%)`,
            bgHover: `hsl(${hue}, ${saturation}%, ${lightness - 10}%)`
        };
    }

    // ── Shared avatar helpers (used by handouts, broadcast, initiative, wallpaper, send-sheet) ──

    /**
     * Create a small round avatar icon for a player.
     * Looks up the portrait from stored player sheet data in localStorage.
     * @param {string} sessionName - The player's session name
     * @param {number} size - Diameter in px (default 22)
     * @returns {HTMLElement} - A circular div containing img or fallback emoji
     */
    function createPlayerAvatarIcon(sessionName, size, loginUsername) {
        size = size || 22;
        var portraitData = null;

        // When loginUsername is available (from server who -a), prefer server URL
        // as it reflects CURRENT portrait state. localStorage _portraitImage from
        // keeper's sheet sync cache can be stale (e.g. player added/removed portrait
        // since last sync). Only use localStorage when no server URL is possible.
        if (!loginUsername) {
            // 1. Try keeper's stored player sheet data (no server URL available)
            portraitData = getPlayerPortrait(sessionName) || null;
            if (!portraitData) {
                try {
                    var stored = appStorage.getItem('coc_player_sheet_' + sessionName);
                    if (stored) { var parsed = JSON.parse(stored); portraitData = parsed['_portraitImage'] || null; }
                } catch (e) { /* ignore */ }
            }
        }

        // 2. Own portrait (always check — current player's portrait is always fresh)
        if (!portraitData) {
            try {
                var myName = typeof window.getPlayerName === 'function' ? window.getPlayerName() : null;
                var myLogin = appStorage.getItem('coc_login_username') || null;
                if ((myName && myName === sessionName) || (myLogin && myLogin === sessionName)) {
                    portraitData = appStorage.getItem('coc_character_portrait') || null;
                }
            } catch (e) { /* ignore */ }
        }

        var container = document.createElement('div');
        var bg = portraitData ? 'transparent' : 'rgba(128,128,128,0.15)';
        container.style.cssText = 'width:' + size + 'px;height:' + size + 'px;border-radius:50%;overflow:hidden;flex-shrink:0;background:' + bg + ';display:flex;align-items:center;justify-content:center;';

        if (portraitData) {
            container.dataset.hasPortrait = 'true';
            var img = document.createElement('img');
            img.src = portraitData;
            img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
            container.appendChild(img);
        } else {
            // 3. Try server avatar URLs using login username (from who -a)
            // Tries multiple name variations (mapped char name, session name, login name)
            // and extensions (.png, .jpg, .webp) to maximize match
            var avatarUrls = getServerAvatarUrls(sessionName, loginUsername);
            if (avatarUrls.length > 0) {
                var urlIdx = 0;
                var img = document.createElement('img');
                img.src = avatarUrls[0];
                img.style.cssText = 'width:100%;height:100%;object-fit:cover;display:none;';
                img.onload = function() {
                    img.style.display = '';
                    container.style.background = 'transparent';
                    container.dataset.hasPortrait = 'true';
                    var fb = container.querySelector('span');
                    if (fb) fb.style.display = 'none';
                };
                img.onerror = function() {
                    urlIdx++;
                    if (urlIdx < avatarUrls.length) {
                        img.src = avatarUrls[urlIdx];
                    }
                };
                container.appendChild(img);
            }
        }
        return container;
    }

    /**
     * Build list of server avatar URLs to try for a player's portrait.
     * Portrait-sync uploads to public_html/coc/avatar/<charName>.<ext>
     * Served via the dice server's ~username route: /~<loginUsername>/coc/avatar/<name>.<ext>
     * Tries multiple name variations, paths, and extensions to maximize match.
     */
    function getServerAvatarUrls(sessionName, loginUsername) {
        try {
            if (!loginUsername) return [];

            // Use dice server origin (tilde routes are on the dice server, not PWA)
            var diceUrl = typeof window.getDiceServerURL === 'function' ? window.getDiceServerURL() : '';
            var origin = '';
            if (diceUrl) {
                // Extract origin from e.g. "http://dev-host:18081/terning.html"
                var m = diceUrl.match(/^(https?:\/\/[^\/]+)/);
                origin = m ? m[1] : '';
            }
            if (!origin) {
                // Fallback to current page origin
                origin = window.location.protocol + '//' + window.location.host;
            }

            var userBase = origin + '/~' + encodeURIComponent(loginUsername);
            // Try both paths: /coc/avatar/ (canonical) and /coc/ (legacy)
            var dirs = ['/coc/avatar/', '/coc/'];
            var exts = ['.avif', '.png', '.jpg', '.webp'];
            var urls = [];
            var tried = {};

            function addName(name) {
                if (!name) return;
                // Sanitize same way as portrait-sync.js sanitizeFilename()
                var safe = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, '_').replace(/_+/g, '_').trim();
                if (!safe || tried[safe]) return;
                tried[safe] = true;
                for (var d = 0; d < dirs.length; d++) {
                    for (var e = 0; e < exts.length; e++) {
                        urls.push(userBase + dirs[d] + encodeURIComponent(safe) + exts[e]);
                    }
                }
            }

            // 1. Mapped character name (most likely to match portrait-sync filename)
            var charName = appStorage.getItem('coc_session_to_char_' + sessionName);
            if (charName) addName(charName);

            // 2. Session name directly (getPlayerName() strips more chars than sanitizeFilename)
            addName(sessionName);

            // 3. Login username itself (some users may use login name as character name)
            addName(loginUsername);

            return urls;
        } catch (e) {
            return [];
        }
    }

    /**
     * Create a small round avatar icon for the Keeper (SL) using the PWA icon.
     * @param {number} size - Diameter in px (default 22)
     * @returns {HTMLElement}
     */
    function createKeeperAvatarIcon(size) {
        size = size || 22;
        var container = document.createElement('div');
        container.style.cssText = 'width:' + size + 'px;height:' + size + 'px;border-radius:50%;overflow:hidden;flex-shrink:0;';
        var img = document.createElement('img');
        img.src = 'icon-192.png';
        img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
        container.appendChild(img);
        return container;
    }

    // Expose globally for use by other modules
    window.createPlayerAvatarIcon = createPlayerAvatarIcon;
    window.createKeeperAvatarIcon = createKeeperAvatarIcon;

    // Track which player sheet is currently loaded (null = keeper's own sheet)
    let currentlyViewingPlayerSheet = null;
    let currentlyViewingPlayerCharacterId = '';

    // Refresh the keeper's player sheets — now delegates to IPC broadcast
    async function refreshKeeperPlayerSheetsList() {
        broadcastKeeperPlayerSheetsChannel();
    }

    // Broadcast player sheets data to all subscribed apps via IPC
    async function broadcastKeeperPlayerSheetsChannel() {
        if (typeof window.broadcastToIpcChannel !== 'function') return;
        try {
            const playerListKey = 'coc_keeper_player_list';
            const stored = appStorage.getItem(playerListKey);
            let sessionNames = stored ? JSON.parse(stored) : [];

            // Filter out invalid entries
            sessionNames = sessionNames.filter(entry => {
                return entry && typeof entry === 'string' && entry.trim().length > 0;
            });

            // Get online users from WHO list
            const onlineUsers = (typeof window.getOnlineUsersList === 'function') ? await window.getOnlineUsersList() : [];

            const playerList = sessionNames.filter(sessionName => sessionName !== 'SL')
                .flatMap(sessionName => keeperCharacterRecords(sessionName).map(record => {
                    const sheetData = record.data;
                    const characterName = resolveSheetCharacterName(sheetData, record.characterName);
                    const lastActivity = record.lastActivity;
                    const isOnline = onlineUsers.includes(sessionName);
                    const colors = getPlayerColor(sessionName);
                    return {
                        sessionName: sessionName,
                        characterId: record.characterId,
                        characterName: characterName,
                        playerName: sheetData.playerName || null,
                        portrait: getKeeperPortraitPreview(JSON.stringify([sessionName, record.characterId]), record.portrait || sheetData._portraitImage),
                        isOnline: isOnline,
                        lastActivity: lastActivity,
                        color: colors
                    };
                }));

            // A display name is not a sheet identity; different owners can share it.
            const uniquePlayers = new Map();
            playerList.forEach(player => {
                const identity = JSON.stringify([player.sessionName, player.characterId]);
                const existing = uniquePlayers.get(identity);
                if (!existing || player.lastActivity > existing.lastActivity) {
                    uniquePlayers.set(identity, player);
                }
            });

            const deduped = Array.from(uniquePlayers.values());
            const previewKeys = new Set(deduped.map(player => JSON.stringify([player.sessionName, player.characterId])));
            for (const key of keeperPortraitPreviews.keys()) {
                if (!previewKeys.has(key)) releaseKeeperPortraitPreview(key);
            }
            deduped.sort((a, b) => {
                if (a.isOnline !== b.isOnline) return b.isOnline ? 1 : -1;
                return b.lastActivity - a.lastActivity;
            });

            window.broadcastToIpcChannel('keeper-player-sheets', {
                players: deduped,
                currentlyViewing: currentlyViewingPlayerSheet,
                currentlyViewingCharacterId: currentlyViewingPlayerCharacterId
            });
        } catch (e) { /* silently fail */ }
    }

    // Delete a single player sheet from keeper's list
    function deletePlayerSheet(sessionName, characterName, skipConfirm, characterId) {
        if (!skipConfirm && !confirm(`Remove ${characterName}'s sheet from your list?\n\nThis will delete:\n- Character sheet data\n- Character name mapping\n\nThe player can send their sheet again if needed.`)) {
            return;
        }

        const playerListKey = 'coc_keeper_player_list';
        const stored = appStorage.getItem(playerListKey);
        const playerList = stored ? JSON.parse(stored) : [];

        if (characterId) {
            appStorage.removeItem(keeperCharacterKey(sessionName, characterId));
            const idsKey = 'coc_player_character_ids_' + sessionName;
            const remaining = readKeeperSheetJson(idsKey, []).filter(id => id !== characterId);
            appStorage.setItem(idsKey, JSON.stringify(remaining));
            const latest = readKeeperSheetJson('coc_player_sheet_' + sessionName, null);
            if (latest && latest._characterId === characterId) {
                const replacement = remaining.length ? readKeeperCharacter(sessionName, remaining[remaining.length - 1]) : null;
                if (replacement) appStorage.setItem('coc_player_sheet_' + sessionName, JSON.stringify(replacement));
                else appStorage.removeItem('coc_player_sheet_' + sessionName);
            }
            if (currentlyViewingPlayerSheet === sessionName && currentlyViewingPlayerCharacterId === characterId) returnToKeeperSheet();
            if (remaining.length) { refreshKeeperPlayerSheetsList(); return; }
        }
        const updatedList = playerList.filter(name => name !== sessionName);
        appStorage.setItem(playerListKey, JSON.stringify(updatedList));

        const playerSheetKey = 'coc_player_sheet_' + sessionName;
        appStorage.removeItem(playerSheetKey);
        clearPlayerPortrait(sessionName);

        const mappingKey = 'coc_session_to_char_' + sessionName;
        appStorage.removeItem(mappingKey);

        if (currentlyViewingPlayerSheet === sessionName) {
            returnToKeeperSheet();
        }

        refreshKeeperPlayerSheetsList();

        const notification = document.createElement('div');
        notification.className = 'skill-roll-notification';
        notification.style.cssText = 'position: fixed; top: 20px; right: 20px; background: #F44336; color: white; padding: 16px 24px; border-radius: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.3); z-index: 200001; font-size: 14px; font-weight: 500;';
        notification.textContent = `🗑️ Removed ${characterName}'s sheet`;
        document.body.appendChild(notification);

        setTimeout(() => {
            notification.style.transition = 'opacity 0.3s';
            notification.style.opacity = '0';
            setTimeout(() => {
                if (notification.parentNode) {
                    notification.parentNode.removeChild(notification);
                }
            }, 300);
        }, 3000);
    }

    // Clear all player sheets from keeper's list
    async function clearAllPlayerSheets(skipConfirm) {
        const playerListKey = 'coc_keeper_player_list';
        const stored = appStorage.getItem(playerListKey);
        const sessionNames = stored ? JSON.parse(stored) : [];

        if (sessionNames.length === 0) {
            if (!skipConfirm && typeof window.showCustomAlert === 'function') {
                await window.showCustomAlert('No player sheets to clear.', {
                    title: 'Nothing to Clear',
                    type: 'info',
                    icon: 'ℹ️'
                });
            }
            return;
        }

        if (!skipConfirm) {
            const confirmed = await window.showCustomConfirm(
                `Clear all ${sessionNames.length} player sheet${sessionNames.length === 1 ? '' : 's'}?\n\nThis will delete all player sheets from your keeper list.\n\nPlayers can send their sheets again if needed.`,
                {
                    title: 'Clear Player Sheets',
                    type: 'warning',
                    icon: '🗑️',
                    confirmText: 'Clear All',
                    cancelText: 'Cancel',
                    confirmDanger: true
                }
            );

            if (!confirmed) {
                return;
            }
        }

        sessionNames.forEach(sessionName => {
            readKeeperSheetJson('coc_player_character_ids_' + sessionName, []).forEach(id =>
                appStorage.removeItem(keeperCharacterKey(sessionName, id)));
            appStorage.removeItem('coc_player_character_ids_' + sessionName);
            const playerSheetKey = 'coc_player_sheet_' + sessionName;
            appStorage.removeItem(playerSheetKey);
            clearPlayerPortrait(sessionName);

            const mappingKey = 'coc_session_to_char_' + sessionName;
            appStorage.removeItem(mappingKey);
        });

        appStorage.removeItem(playerListKey);

        if (currentlyViewingPlayerSheet) {
            returnToKeeperSheet();
        }

        refreshKeeperPlayerSheetsList();

        if (!skipConfirm && typeof window.showCustomAlert === 'function') {
            await window.showCustomAlert(`${sessionNames.length} sheet${sessionNames.length === 1 ? '' : 's'} removed.`, {
                title: 'Player Sheets Cleared',
                type: 'success',
                icon: '✅'
            });
        }
    }

    // Clean up duplicate player sheets
    async function cleanupDuplicatePlayerSheets(skipConfirm) {
        if (!skipConfirm) {
            const confirmed = await window.showCustomConfirm(
                'This will remove repeated references to the same player sheet.\n\nDifferent sheets with the same character name are kept.',
                {
                    title: 'Clean Up Duplicates',
                    type: 'info',
                    icon: '🧹',
                    confirmText: 'Clean Up',
                    cancelText: 'Cancel'
                }
            );

            if (!confirmed) {
                return;
            }
        }

        const playerListKey = 'coc_keeper_player_list';
        const stored = appStorage.getItem(playerListKey);
        const sessionNames = stored ? JSON.parse(stored) : [];

        if (sessionNames.length === 0) {
            await window.showCustomAlert('No player sheets to clean up.', {
                title: 'Nothing to Clean',
                type: 'info',
                icon: 'ℹ️'
            });
            return;
        }

        const cleanedSessionNames = Array.from(new Set(sessionNames.filter(session =>
            typeof session === 'string' && session.trim())));
        const removedCount = sessionNames.length - cleanedSessionNames.length;

        appStorage.setItem(playerListKey, JSON.stringify(cleanedSessionNames));

        refreshKeeperPlayerSheetsList();

        if (!skipConfirm && typeof window.showCustomAlert === 'function') {
            if (removedCount > 0) {
                await window.showCustomAlert(`Removed ${removedCount} duplicate player ${removedCount === 1 ? 'entry' : 'entries'}.`, {
                    title: 'Cleanup Complete',
                    type: 'success',
                    icon: '✅'
                });
            } else {
                await window.showCustomAlert('No duplicates found. Your player list is already clean!', {
                    title: 'All Clean',
                    type: 'success',
                    icon: '✨'
                });
            }
        }
    }

    // Load a player's sheet into the actual character sheet interface
    function loadPlayerSheetIntoCharacterSheet(sessionName, characterId) {
        // BLOCK if wizard is open
        if (typeof wizardState !== 'undefined' && wizardState.isOpen) {
            alert('Cannot load player sheet while wizard is open. Please close the wizard first.');
            return;
        }

        const sheetData = readKeeperCharacter(sessionName, characterId);

        if (!sheetData) {
            alert('Sheet data not found for ' + sessionName);
            return;
        }

        // Rehydrate portrait from separate key (backward compat: may be absent after migration)
        if (!sheetData['_portraitImage'] && (!characterId || !appStorage.getItem(keeperCharacterKey(sessionName, characterId)))) {
            const _storedPortrait = getPlayerPortrait(sessionName);
            if (_storedPortrait.startsWith('data:')) sheetData['_portraitImage'] = _storedPortrait;
        }

        const mappingKey = 'coc_session_to_char_' + sessionName;
        const characterName = resolveSheetCharacterName(sheetData, '', appStorage.getItem(mappingKey));
        rememberSheetCharacterName(sessionName, characterName);

        // Save keeper's current sheet before loading player sheet
        if (currentlyViewingPlayerSheet === null) {
            window.saveCurrentCharacter();
        }

        currentlyViewingPlayerSheet = sessionName;
        currentlyViewingPlayerCharacterId = String(sheetData._characterId || '');

        // Suppress sync while keeper loads a player sheet into the UI.
        suppressOutgoingSyncFor(1200);
        window.setAllFields(sheetData);
        if (typeof window.broadcastToIpcChannel === 'function') {
            window.broadcastToIpcChannel('keeper-character-sheet', { sessionName: sessionName, data: sheetData });
        }

        showPlayerSheetIndicator(sessionName, characterName);

        // Broadcast updated viewing state to player-sheets apps
        broadcastKeeperPlayerSheetsChannel();

        const notification = document.createElement('div');
        notification.className = 'skill-roll-notification';
        notification.style.cssText = 'position: fixed; top: 20px; right: 20px; background: #4CAF50; color: white; padding: 16px 24px; border-radius: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.3); z-index: 200001; font-size: 14px; font-weight: 500;';
        notification.textContent = `📋 Viewing ${characterName}'s character sheet`;
        document.body.appendChild(notification);
        setTimeout(() => {
            if (notification.parentNode) notification.parentNode.removeChild(notification);
        }, 3000);
    }

    // Show indicator that keeper is viewing a player's sheet
    function showPlayerSheetIndicator(sessionName, characterName) {
        const oldIndicator = document.getElementById('playerSheetIndicator');
        if (oldIndicator) oldIndicator.remove();

        const indicator = document.createElement('div');
        indicator.id = 'playerSheetIndicator';
        indicator.style.cssText = 'position: fixed; top: 48px; left: 50%; max-width: calc(100% - 24px); transform: translateX(-50%); background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 12px 24px; border-radius: 8px; box-shadow: 0 4px 15px rgba(0,0,0,0.3); z-index: 200001; font-weight: bold; font-size: 14px; display: flex; flex-wrap: wrap; align-items: center; gap: 12px;';

        const text = document.createElement('span');
        text.textContent = `👤 Viewing: ${characterName}`;

        const backButton = document.createElement('button');
        backButton.textContent = '← Back to My Sheet';
        backButton.style.cssText = 'background: rgba(255,255,255,0.2); border: none; color: white; padding: 6px 12px; border-radius: 15px; cursor: pointer; font-weight: bold;';
        backButton.addEventListener('click', returnToKeeperSheet);
        backButton.addEventListener('mouseenter', () => backButton.style.background = 'rgba(255,255,255,0.3)');
        backButton.addEventListener('mouseleave', () => backButton.style.background = 'rgba(255,255,255,0.2)');

        const syncButton = document.createElement('button');
        syncButton.textContent = '💾 Save & Sync to Player';
        syncButton.style.cssText = 'background: #4CAF50; border: none; color: white; padding: 6px 12px; border-radius: 15px; cursor: pointer; font-weight: bold;';
        syncButton.addEventListener('click', () => saveAndSyncPlayerSheet(sessionName));
        syncButton.addEventListener('mouseenter', () => syncButton.style.background = '#45a049');
        syncButton.addEventListener('mouseleave', () => syncButton.style.background = '#4CAF50');

        indicator.appendChild(text);
        indicator.appendChild(backButton);
        indicator.appendChild(syncButton);
        document.body.appendChild(indicator);
    }

    // Return to keeper's own sheet
    function returnToKeeperSheet() {
        if (currentlyViewingPlayerSheet) {
            currentlyViewingPlayerSheet = null;
            currentlyViewingPlayerCharacterId = '';
            if (typeof window.broadcastToIpcChannel === 'function') {
                window.broadcastToIpcChannel('keeper-character-sheet', { sessionName: null });
            }

            const indicator = document.getElementById('playerSheetIndicator');
            if (indicator) indicator.remove();

            const currentID = window.getCurrentCharacterID();
            if (currentID) {
                window.loadCharacter(currentID);
            }

            // Broadcast updated viewing state to player-sheets apps
            broadcastKeeperPlayerSheetsChannel();

            const notification = document.createElement('div');
            notification.className = 'skill-roll-notification';
            notification.style.cssText = 'position: fixed; top: 20px; right: 20px; background: #2196F3; color: white; padding: 16px 24px; border-radius: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.3); z-index: 200001; font-size: 14px; font-weight: 500;';
            notification.textContent = `📋 Viewing your character sheet`;
            document.body.appendChild(notification);
            setTimeout(() => {
                if (notification.parentNode) notification.parentNode.removeChild(notification);
            }, 3000);
        }
    }

    // Save current sheet and sync back to player
    function saveAndSyncPlayerSheet(sessionName) {
        if (!currentlyViewingPlayerSheet || currentlyViewingPlayerSheet !== sessionName) {
            return;
        }

        if (!document.getElementById('name')) {
            if (typeof window.broadcastToIpcChannel === 'function') {
                window.broadcastToIpcChannel('keeper-character-sheet-save', { sessionName: sessionName });
            }
            return;
        }

        const sheetData = window.getAllFields();

        const mappingKey = 'coc_session_to_char_' + sessionName;
        const characterName = resolveSheetCharacterName(sheetData, '', appStorage.getItem(mappingKey));
        rememberSheetCharacterName(sessionName, characterName);

        const playerSheetKey = 'coc_player_sheet_' + sessionName;
        const _saveSheetCopy = Object.assign({}, sheetData);
        const _savePortrait = (_saveSheetCopy['_portraitImage'] || '').toString();
        if (_savePortrait.startsWith('data:')) {
            appStorage.setItem(PLAYER_PORTRAIT_PREFIX + sessionName, _savePortrait);
        }
        delete _saveSheetCopy['_portraitImage'];
        appStorage.setItem(playerSheetKey, JSON.stringify(_saveSheetCopy));
        cacheKeeperCharacter(sessionName, sheetData, characterName, Date.now());

        sendSheetSync(sessionName, sheetData);

        const notification = document.createElement('div');
        notification.className = 'skill-roll-notification';
        notification.style.cssText = 'position: fixed; top: 20px; right: 20px; background: #4CAF50; color: white; padding: 16px 24px; border-radius: 8px; box-shadow: 0 4px 12px rgba(0,0,0,0.3); z-index: 200001; font-size: 14px; font-weight: 500;';
        notification.textContent = `✅ Changes saved and synced to ${characterName}`;
        document.body.appendChild(notification);
        setTimeout(() => {
            if (notification.parentNode) notification.parentNode.removeChild(notification);
        }, 3000);
    }

    // Track manually added recipients for sheet sending
    let sheetSendManualRecipients = [];

    function normalizeSheetRecipientSessionName(value) {
        if (value == null) return '';
        return String(value).trim();
    }

    function isKeeperSheetRecipientIdentity(sessionName) {
        const normalized = normalizeSheetRecipientSessionName(sessionName);
        if (!normalized) return false;
        if (typeof window.isKeeperChatIdentity === 'function') {
            return !!window.isKeeperChatIdentity(normalized);
        }
        const upper = normalized.toUpperCase();
        return upper === 'SL' || upper === 'KEEPER';
    }

    function resolveSheetRecipientTargetSession(sessionName) {
        const normalized = normalizeSheetRecipientSessionName(sessionName);
        if (!normalized) return '';
        if (typeof window.getChatRecipientTargetSession === 'function') {
            return normalizeSheetRecipientSessionName(window.getChatRecipientTargetSession(normalized));
        }
        return isKeeperSheetRecipientIdentity(normalized) ? 'SL' : normalized;
    }

    function resolveSheetRecipientDisplayName(sessionName) {
        const normalized = normalizeSheetRecipientSessionName(sessionName);
        if (!normalized) return 'Unknown';
        if (typeof window.getChatParticipantDisplayName === 'function') {
            const display = window.getChatParticipantDisplayName(normalized);
            if (display && String(display).trim()) return String(display).trim();
        }
        if (isKeeperSheetRecipientIdentity(normalized)) return 'Keeper';
        if (typeof window.getDisplayNameFromSessionId === 'function') {
            const mapped = window.getDisplayNameFromSessionId(normalized);
            if (mapped && String(mapped).trim()) return String(mapped).trim();
        }
        return normalized.replace(/_/g, ' ');
    }

    function shouldHideSheetRecipient(sessionName) {
        const normalized = normalizeSheetRecipientSessionName(sessionName).toLowerCase();
        const compact = normalized
            .replace(/[\s\-]+/g, '_')
            .replace(/[^a-z0-9_]/g, '');
        return compact.startsWith('investigator') ||
            compact.startsWith('protocol_prob') ||
            compact.startsWith('protocol_probe');
    }

    function buildSendSheetSelfTargetSet() {
        const targets = new Set();
        const keeperMode = typeof window.isKeeperMode === 'function' && window.isKeeperMode();
        if (keeperMode) {
            targets.add('SL');
            try {
                const selfLogin = (appStorage.getItem('coc_login_username') || '').trim();
                if (selfLogin) targets.add(selfLogin.toUpperCase());
            } catch (e) {}
        } else {
            const ownSession = normalizeSheetRecipientSessionName(typeof window.getPlayerName === 'function' ? window.getPlayerName() : '');
            const ownTarget = resolveSheetRecipientTargetSession(ownSession);
            if (ownTarget) targets.add(ownTarget.toUpperCase());
        }
        return targets;
    }

    function shouldPreferSheetRecipientEntry(candidate, existing) {
        if (!existing) return true;
        if (!!candidate.isActive !== !!existing.isActive) return !!candidate.isActive;
        if (!!candidate.isOnline !== !!existing.isOnline) return !!candidate.isOnline;
        const candidateActivity = parseInt(candidate.lastActivity || 0, 10) || 0;
        const existingActivity = parseInt(existing.lastActivity || 0, 10) || 0;
        if (candidateActivity !== existingActivity) return candidateActivity > existingActivity;
        const candidateName = (candidate.displayName || '').toString();
        const existingName = (existing.displayName || '').toString();
        return candidateName.localeCompare(existingName) < 0;
    }

    function buildSheetRecipientDisplayKey(candidate) {
        // Use targetSession as the primary key so different players
        // with the same display name are NOT collapsed into one entry.
        const target = normalizeSheetRecipientSessionName(candidate && candidate.targetSession);
        const session = normalizeSheetRecipientSessionName(candidate && candidate.sessionName);
        return (target || session).toLowerCase();
    }

    // Send keeper's current sheet to a player - show modal
    function sendKeeperSheetToPlayer() {
        if (!window.isKeeperMode()) {
            return;
        }

        showSendSheetModal();
    }

    // Show the send sheet modal
    async function showSendSheetModal() {
        // Clear manual recipients when opening modal
        sheetSendManualRecipients = [];

        const modal = document.getElementById('sendSheetModal');
        const charNameSpan = document.getElementById('sendSheetCharName');
        const manualInput = document.getElementById('sendSheetManualRecipient');
        const sendToAll = document.getElementById('sendSheetToAll');

        if (!modal) return;

        // Set character name
        const currentCharName = document.getElementById('name')?.value || 'Current Character';
        if (charNameSpan) charNameSpan.textContent = currentCharName;

        // Reset checkboxes
        if (sendToAll) sendToAll.checked = false;
        if (manualInput) manualInput.value = '';

        // Refresh player list
        await refreshSendSheetPlayerList();

        // Show modal
        modal.style.display = 'flex';
    }

    // Close the send sheet modal
    function closeSendSheetModal() {
        const modal = document.getElementById('sendSheetModal');
        if (modal) modal.style.display = 'none';
        sheetSendManualRecipients = [];
    }

    // Refresh player list for sheet sending
    async function refreshSendSheetPlayerList() {
        const listContainer = document.getElementById('sendSheetPlayerList');
        if (!listContainer) return;

        const playerListKey = 'coc_keeper_player_list';
        const stored = appStorage.getItem(playerListKey);
        let sessionNames = [];
        try {
            sessionNames = stored ? JSON.parse(stored) : [];
            if (!Array.isArray(sessionNames)) sessionNames = [];
        } catch (e) {
            sessionNames = [];
        }

        let onlineUsersRaw = [];
        try {
            onlineUsersRaw = window.getOnlineUsersList ? await window.getOnlineUsersList() : [];
        } catch (e) {
            onlineUsersRaw = [];
        }

        const onlineUsers = Array.isArray(onlineUsersRaw)
            ? onlineUsersRaw.map(normalizeSheetRecipientSessionName).filter(Boolean)
            : [];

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
                // Best-effort cache update only.
            }
        }

        const ONE_HOUR = 60 * 60 * 1000;
        const now = Date.now();
        const onlineSet = new Set(onlineUsers.map((session) => session.toUpperCase()));
        const selfTargets = buildSendSheetSelfTargetSet();
        const recipientMapByTarget = new Map();

        const upsertSheetRecipientCandidate = (sessionName, knownLoginUsername) => {
            const normalizedSession = normalizeSheetRecipientSessionName(sessionName);
            if (!normalizedSession) return;
            if (shouldHideSheetRecipient(normalizedSession)) return;

            const targetSession = resolveSheetRecipientTargetSession(normalizedSession);
            const targetKey = (targetSession || '').toUpperCase();
            if (!targetSession || !targetKey) return;
            if (selfTargets.has(targetKey)) return;
            if (shouldHideSheetRecipient(targetSession)) return;

            const activityKey = 'coc_player_activity_' + normalizedSession;
            const lastActivity = parseInt(appStorage.getItem(activityKey), 10) || 0;
            const idleTime = now - lastActivity;
            const isOnline = onlineSet.has(normalizedSession.toUpperCase()) || onlineSet.has(targetKey);
            const isActive = isOnline && idleTime < ONE_HOUR;
            const displayName = (normalizedSession || '').replace(/_/g, ' ');

            const loginUsername = knownLoginUsername || (window.lookupWhoLoginUsername ? window.lookupWhoLoginUsername(normalizedSession) : '');

            const candidate = {
                sessionName: normalizedSession,
                targetSession: targetSession,
                displayName: displayName,
                loginUsername: loginUsername,
                isOnline: isOnline,
                isActive: isActive,
                lastActivity: lastActivity
            };

            const existing = recipientMapByTarget.get(targetKey);
            if (shouldPreferSheetRecipientEntry(candidate, existing)) {
                recipientMapByTarget.set(targetKey, candidate);
            } else if (candidate.loginUsername && !existing.loginUsername) {
                existing.loginUsername = candidate.loginUsername;
            }
        };

        // Inject WHO users from chat's parser FIRST — username already paired correctly
        if (window.lastWhoUsers) {
            window.lastWhoUsers.forEach(u => {
                if (u.name) upsertSheetRecipientCandidate(u.name, u.username || '');
            });
        }

        sessionNames.forEach(n => upsertSheetRecipientCandidate(n));

        // Remove stale offline entries whose display name matches an online entry.
        const onlineDisplayNames = new Set();
        recipientMapByTarget.forEach(candidate => {
            if (candidate.isOnline) {
                const dn = (candidate.displayName || '').toUpperCase();
                if (dn) onlineDisplayNames.add(dn);
                const rawDn = (candidate.sessionName || '').replace(/_/g, ' ').toUpperCase();
                if (rawDn) onlineDisplayNames.add(rawDn);
            }
        });
        if (onlineDisplayNames.size > 0) {
            recipientMapByTarget.forEach((candidate, key) => {
                if (candidate.isOnline) return;
                const dn = (candidate.displayName || '').toUpperCase();
                const rawDn = (candidate.sessionName || '').replace(/_/g, ' ').toUpperCase();
                if ((dn && onlineDisplayNames.has(dn)) || (rawDn && onlineDisplayNames.has(rawDn))) {
                    recipientMapByTarget.delete(key);
                }
            });
        }

        const allPlayersByTarget = Array.from(recipientMapByTarget.values());
        const recipientMapByDisplay = new Map();
        allPlayersByTarget.forEach((candidate) => {
            const displayKey = buildSheetRecipientDisplayKey(candidate);
            if (!displayKey) return;
            const existing = recipientMapByDisplay.get(displayKey);
            if (shouldPreferSheetRecipientEntry(candidate, existing)) {
                recipientMapByDisplay.set(displayKey, candidate);
            }
        });

        const allPlayers = Array.from(recipientMapByDisplay.values()).sort((a, b) => {
            if (!!a.isActive !== !!b.isActive) return b.isActive ? 1 : -1;
            if (!!a.isOnline !== !!b.isOnline) return b.isOnline ? 1 : -1;
            return (a.displayName || '').localeCompare(b.displayName || '');
        });

        const allPlayerDisplayKeys = new Set(allPlayers.map(buildSheetRecipientDisplayKey).filter(Boolean));
        listContainer.innerHTML = '';

        const seenManualTargets = new Set();
        sheetSendManualRecipients = sheetSendManualRecipients
            .map(resolveSheetRecipientTargetSession)
            .filter((targetSession) => {
                const key = (targetSession || '').toUpperCase();
                if (!key) return false;
                if (selfTargets.has(key)) return false;
                if (shouldHideSheetRecipient(targetSession)) return false;
                if (seenManualTargets.has(key)) return false;
                seenManualTargets.add(key);
                return true;
            });

        // Add manually added recipients first
        sheetSendManualRecipients.forEach((recipientTarget) => {
            const targetKey = (recipientTarget || '').toUpperCase();
            if (!targetKey) return;
            if (recipientMapByTarget.has(targetKey)) return;

            const manualDisplayName = targetKey === 'SL'
                ? 'Keeper'
                : resolveSheetRecipientDisplayName(recipientTarget);
            const manualDisplayKey = normalizeSheetRecipientSessionName(manualDisplayName || recipientTarget).toLowerCase();
            if (manualDisplayKey && allPlayerDisplayKeys.has(manualDisplayKey)) return;
            if (manualDisplayKey) allPlayerDisplayKeys.add(manualDisplayKey);

            const label = document.createElement('label');
            label.style.cssText = 'display: flex; align-items: center; padding: 4px; cursor: pointer; background: #e8f5e9; border-radius: 3px; margin-bottom: 2px;';

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.value = recipientTarget;
            checkbox.className = 'send-sheet-player-checkbox';
            checkbox.style.marginRight = '8px';
            checkbox.checked = true;

            const span = document.createElement('span');
            span.innerHTML = `<strong>${manualDisplayName || recipientTarget}</strong> <span style="color: #666; font-size: 11px;">(manually added)</span>`;
            span.style.cssText = 'color: #000;';

            const removeBtn = document.createElement('button');
            removeBtn.textContent = 'X';
            removeBtn.style.cssText = 'margin-left: auto; padding: 2px 6px; font-size: 10px; cursor: pointer; background: #f44336; color: white; border: none; border-radius: 2px;';
            removeBtn.onclick = (e) => {
                e.preventDefault();
                const removeKey = (recipientTarget || '').toUpperCase();
                sheetSendManualRecipients = sheetSendManualRecipients.filter((sessionName) => {
                    return (resolveSheetRecipientTargetSession(sessionName) || '').toUpperCase() !== removeKey;
                });
                refreshSendSheetPlayerList();
            };

            label.appendChild(checkbox);
            label.appendChild(span);
            label.appendChild(removeBtn);
            listContainer.appendChild(label);
        });

        // Show message if no players registered (but still allow manual entry)
        if (allPlayers.length === 0 && sheetSendManualRecipients.length === 0) {
            listContainer.innerHTML = '<div style="padding: 8px; color: #888; font-style: italic;">No players found. Use manual entry below to add a recipient.</div>';
            return;
        }

        let shownOfflineDivider = false;
        allPlayers.forEach(({ sessionName, targetSession, displayName, loginUsername, isOnline, isActive }) => {
            if (!isOnline && !shownOfflineDivider) {
                shownOfflineDivider = true;
                const divider = document.createElement('div');
                divider.style.cssText = 'padding: 2px 8px; margin: 4px 0 2px; font-size: 10px; color: #999; border-top: 1px solid #ddd;';
                divider.textContent = 'Offline';
                listContainer.appendChild(divider);
            }
            const label = document.createElement('label');
            const bgColor = isActive ? '#e8f5e9' : (isOnline ? '#fff3e0' : '#f5f5f5');
            label.style.cssText = `display: flex; align-items: center; padding: 4px; cursor: pointer; background: ${bgColor}; border-radius: 3px; margin-bottom: 2px; gap: 4px;`;

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.value = targetSession;
            checkbox.className = 'send-sheet-player-checkbox';
            checkbox.style.marginRight = '4px';

            const avatarSession = normalizeSheetRecipientSessionName(sessionName) || normalizeSheetRecipientSessionName(targetSession);
            const avatar = window.createPlayerAvatarIcon ? window.createPlayerAvatarIcon(avatarSession, 22, loginUsername) : null;

            const parenText = loginUsername
                ? loginUsername
                : (isActive ? 'active' : (isOnline ? 'online' : 'offline'));
            const nameHtml = `<strong>${displayName || targetSession}</strong> <span style="color: #888; font-size: 11px;">(${parenText})</span>`;

            const span = document.createElement('span');
            span.innerHTML = nameHtml;
            span.style.cssText = 'color: #000;';

            label.appendChild(checkbox);
            if (avatar) label.appendChild(avatar);
            label.appendChild(span);
            listContainer.appendChild(label);
        });
    }

    // Add manual recipient to the sheet send list
    function addSendSheetManualRecipient() {
        const input = document.getElementById('sendSheetManualRecipient');
        if (!input) return;

        const rawRecipient = normalizeSheetRecipientSessionName(input.value);
        if (!rawRecipient) {
            alert('Please enter a recipient name');
            return;
        }

        if (shouldHideSheetRecipient(rawRecipient)) {
            alert('This recipient cannot receive sheet updates');
            return;
        }

        const recipientTarget = resolveSheetRecipientTargetSession(rawRecipient);
        if (!recipientTarget) {
            alert('Please enter a valid recipient name');
            return;
        }

        const recipientKey = recipientTarget.toUpperCase();
        const selfTargets = buildSendSheetSelfTargetSet();
        if (selfTargets.has(recipientKey)) {
            alert('You cannot send a sheet to yourself');
            return;
        }

        const existingCheckbox = Array.from(document.querySelectorAll('.send-sheet-player-checkbox'))
            .find((cb) => (resolveSheetRecipientTargetSession(cb.value) || '').toUpperCase() === recipientKey);
        if (existingCheckbox) {
            existingCheckbox.checked = true;
            input.value = '';
            if (window.showExperienceNotification) {
                const displayName = recipientKey === 'SL' ? 'Keeper' : resolveSheetRecipientDisplayName(recipientTarget);
                window.showExperienceNotification(`Selected "${displayName || recipientTarget}"`, '#4CAF50', 'white', 2000);
            }
            return;
        }

        const alreadyAdded = sheetSendManualRecipients.some((sessionName) => {
            return (resolveSheetRecipientTargetSession(sessionName) || '').toUpperCase() === recipientKey;
        });
        if (alreadyAdded) {
            alert('This recipient is already in the list');
            return;
        }

        sheetSendManualRecipients.push(recipientTarget);
        input.value = '';
        refreshSendSheetPlayerList();

        if (window.showExperienceNotification) {
            const displayName = recipientKey === 'SL' ? 'Keeper' : resolveSheetRecipientDisplayName(recipientTarget);
            window.showExperienceNotification(`Added "${displayName || recipientTarget}" to recipient list`, '#4CAF50', 'white', 2000);
        }
    }

    // Confirm and send sheet to selected players
    async function confirmSendSheet() {
        const sendToAll = document.getElementById('sendSheetToAll');
        const playerCheckboxes = document.querySelectorAll('.send-sheet-player-checkbox');

        let recipients = [];

        if (sendToAll && sendToAll.checked) {
            recipients = Array.from(playerCheckboxes).map(cb => cb.value);
        } else {
            recipients = Array.from(playerCheckboxes)
                .filter(cb => cb.checked)
                .map(cb => cb.value);
        }

        const selfTargets = buildSendSheetSelfTargetSet();
        recipients = recipients
            .map(resolveSheetRecipientTargetSession)
            .filter((targetSession) => {
                const key = (targetSession || '').toUpperCase();
                if (!key) return false;
                if (selfTargets.has(key)) return false;
                if (shouldHideSheetRecipient(targetSession)) return false;
                return true;
            })
            .filter((targetSession, index, arr) => {
                const key = (targetSession || '').toUpperCase();
                return arr.findIndex(item => ((item || '').toUpperCase() === key)) === index;
            });

        if (recipients.length === 0) {
            alert('Please select at least one player or check "Send to ALL active players"');
            return;
        }

        const currentCharName = document.getElementById('name')?.value || 'this character';
        const firstRecipientLabel = resolveSheetRecipientDisplayName(recipients[0]) || recipients[0];

        // Confirmation for multiple recipients
        const offerImport = !currentlyViewingPlayerSheet;
        const targetLabel = recipients.length === 1 ? firstRecipientLabel : `${recipients.length} players`;
        const actionHint = offerImport ? 'They can choose whether to import it.' : 'This updates the existing player sheet.';
        const confirmMsg = `Send "${currentCharName}" to ${targetLabel}?\n\n${actionHint}`;

        if (!confirm(confirmMsg)) {
            return;
        }

        const sheetData = window.getAllFields();
        let successCount = 0;
        let failedRecipients = [];

        for (const recipient of recipients) {
            try {
                await sendSheetSync(recipient, sheetData, { offerImport });
                successCount++;
            } catch (error) {
                failedRecipients.push(recipient);
            }
        }

        closeSendSheetModal();
        const failedLabels = failedRecipients.map((recipient) => resolveSheetRecipientDisplayName(recipient) || recipient);

        // Show result notification
        if (failedRecipients.length > 0 && successCount === 0) {
            alert(`Failed to send sheet to: ${failedLabels.join(', ')}`);
        } else if (failedRecipients.length > 0) {
            if (window.showExperienceNotification) {
                window.showExperienceNotification(
                    `Sheet sent to ${successCount} player(s), but failed for: ${failedLabels.join(', ')}`,
                    '#FF9800', 'white', 5000
                );
            }
        } else {
            if (window.showExperienceNotification) {
                window.showExperienceNotification(
                    `Sheet "${currentCharName}" sent to ${successCount} player(s)`,
                    '#9C27B0', 'white', 4000
                );
            }
        }
    }

    // Initialize send sheet modal event listeners
    function initSendSheetModalListeners() {
        // Close button
        const closeBtn = document.getElementById('closeSendSheetModal');
        if (closeBtn) {
            closeBtn.addEventListener('click', closeSendSheetModal);
        }

        // Cancel button
        const cancelBtn = document.getElementById('cancelSendSheet');
        if (cancelBtn) {
            cancelBtn.addEventListener('click', closeSendSheetModal);
        }

        // Confirm button
        const confirmBtn = document.getElementById('confirmSendSheet');
        if (confirmBtn) {
            confirmBtn.addEventListener('click', confirmSendSheet);
        }

        // Refresh button
        const refreshBtn = document.getElementById('refreshSendSheetPlayers');
        if (refreshBtn) {
            refreshBtn.addEventListener('click', refreshSendSheetPlayerList);
        }

        // Manual recipient add button
        const addBtn = document.getElementById('addSendSheetManualRecipient');
        if (addBtn) {
            addBtn.addEventListener('click', addSendSheetManualRecipient);
        }

        // Manual recipient input - allow Enter key to add
        const manualInput = document.getElementById('sendSheetManualRecipient');
        if (manualInput) {
            manualInput.addEventListener('keypress', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    addSendSheetManualRecipient();
                }
            });
        }

        // Close modal when clicking overlay background
        const modal = document.getElementById('sendSheetModal');
        if (modal) {
            modal.addEventListener('click', (e) => {
                if (e.target === modal) {
                    closeSendSheetModal();
                }
            });
        }
    }

    // Initialize when DOM is ready
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            initSendSheetModalListeners();
            startOwnSheetBackupPolling();
            startKeeperSharedSheetBackupPolling();
        });
    } else {
        initSendSheetModalListeners();
        startOwnSheetBackupPolling();
        startKeeperSharedSheetBackupPolling();
    }

    // Broadcast name mappings on keeper page load (delayed to allow connections to establish)
    if (typeof window.isKeeperMode === 'function' && window.isKeeperMode()) {
        setTimeout(function() { broadcastNameMapToPlayers(); }, 10000);
    }

    // ========== NAME MAP BROADCAST (Keeper → Players) ==========
    // Broadcasts all known session→character name mappings so players can show display names

    let _nameMapBroadcastTimer = null;

    function getAllSessionToCharMappings() {
        const mappings = {};
        const seen = new Set();
        for (let i = 0; i < appStorage.length; i++) {
            const key = appStorage.key(i);
            if (key && key.startsWith('coc_session_to_char_')) {
                const sessionName = key.substring('coc_session_to_char_'.length);
                if (!sessionName) continue;
                // Skip uppercase-duplicate keys (used for case-insensitive lookup only)
                const upperName = sessionName.toUpperCase();
                if (seen.has(upperName)) continue;
                seen.add(upperName);
                const charName = appStorage.getItem(key);
                if (charName) {
                    mappings[sessionName] = charName;
                }
            }
        }
        return mappings;
    }

    function broadcastNameMapToPlayers() {
        if (typeof window.isKeeperMode !== 'function' || !window.isKeeperMode()) return;
        if (typeof window.sendChatMessageProgrammatic !== 'function') return;

        const mappings = getAllSessionToCharMappings();
        if (Object.keys(mappings).length === 0) return;

        try {
            const payload = JSON.stringify(mappings);
            const message = 'NAME_MAP:' + payload;
            window.sendChatMessageProgrammatic(message, 'ALL').catch(() => {});
        } catch (e) {
            // Silently ignore
        }
    }

    // Debounced broadcast — don't spam on rapid sheet syncs
    function scheduleBroadcastNameMap() {
        if (_nameMapBroadcastTimer) clearTimeout(_nameMapBroadcastTimer);
        _nameMapBroadcastTimer = setTimeout(broadcastNameMapToPlayers, 2000);
    }

    function receiveNameMapFromKeeper(mappings) {
        if (!mappings || typeof mappings !== 'object') return;
        for (const [sessionName, charName] of Object.entries(mappings)) {
            if (!sessionName || !charName) continue;
            const key = 'coc_session_to_char_' + sessionName;
            appStorage.setItem(key, charName);
            // Also store uppercase version for case-insensitive lookups
            const upperKey = 'coc_session_to_char_' + sessionName.toUpperCase();
            if (upperKey !== key) {
                appStorage.setItem(upperKey, charName);
            }
        }
    }

    // Export functions to window namespace for access by other modules
    window.compressData = compressData;
    window.decompressData = decompressData;
    window.sendSheetSync = sendSheetSync;
    window.processIncomingChunk = processIncomingChunk;
    window.debouncedSheetSync = debouncedSheetSync;
    window.forceInitialSheetSync = forceInitialSheetSync;
    window.resetSyncState = resetSyncState;
    window.manualSendSheetToKeeper = manualSendSheetToKeeper;
    window.showSheetSyncNotification = showSheetSyncNotification;
    window.handleIncomingSheetSync = handleIncomingSheetSync;
    window.handleIncomingSheetSyncSignal = handleIncomingSheetSyncSignal;
    window.offerToRequestPlayerSheet = offerToRequestPlayerSheet;
    window.requestPlayerSheet = requestPlayerSheet;
    window.autoRequestPlayerSheet = autoRequestPlayerSheet;
    window.updateKeeperPlayerList = updateKeeperPlayerList;
    window.formatTimeSinceActivity = formatTimeSinceActivity;
    window.getPlayerColor = getPlayerColor;
    window.refreshKeeperPlayerSheetsList = refreshKeeperPlayerSheetsList;
    window.broadcastKeeperPlayerSheetsChannel = broadcastKeeperPlayerSheetsChannel;
    window.broadcastNameMapToPlayers = broadcastNameMapToPlayers;
    window.receiveNameMapFromKeeper = receiveNameMapFromKeeper;
    window.scheduleBroadcastNameMap = scheduleBroadcastNameMap;
    window.deletePlayerSheet = deletePlayerSheet;
    window.clearAllPlayerSheets = clearAllPlayerSheets;
    window.cleanupDuplicatePlayerSheets = cleanupDuplicatePlayerSheets;
    window.loadPlayerSheetIntoCharacterSheet = loadPlayerSheetIntoCharacterSheet;
    window.readKeeperCharacter = readKeeperCharacter;
    window.rememberKeeperCharacterUpdate = rememberKeeperCharacterUpdate;
    window.showPlayerSheetIndicator = showPlayerSheetIndicator;
    window.returnToKeeperSheet = returnToKeeperSheet;
    window.saveAndSyncPlayerSheet = saveAndSyncPlayerSheet;
    window.sendKeeperSheetToPlayer = sendKeeperSheetToPlayer;
    window.showSendSheetModal = showSendSheetModal;
    window.closeSendSheetModal = closeSendSheetModal;
    window.refreshSendSheetPlayerList = refreshSendSheetPlayerList;
    window.addSendSheetManualRecipient = addSendSheetManualRecipient;
    window.confirmSendSheet = confirmSendSheet;
    window.resolveSessionLoginUsername = resolveSessionLoginUsername;

    // Export the viewing state getter/setter
    window.getCurrentlyViewingPlayerSheet = function() { return currentlyViewingPlayerSheet; };
    window.setCurrentlyViewingPlayerSheet = function(val) {
        currentlyViewingPlayerSheet = val;
        if (!val) currentlyViewingPlayerCharacterId = '';
    };

    // ── Startup migration: move _portraitImage out of coc_player_sheet_* JSON blobs ──────────
    // Uses coc_keeper_player_list to discover all known sessions.
    // Runs once (guarded by PLAYER_PORTRAIT_MIGRATION_FLAG). setTimeout so appStorage is ready.
    (function _migratePlayerSheetPortraits() {
        setTimeout(function() {
            if (typeof appStorage === 'undefined') return;
            if (appStorage.getItem(PLAYER_PORTRAIT_MIGRATION_FLAG)) return;
            try {
                var raw = appStorage.getItem('coc_keeper_player_list');
                var sessions = raw ? JSON.parse(raw) : [];
                if (!Array.isArray(sessions)) sessions = [];
                sessions.forEach(function(sessionName) {
                    if (!sessionName) return;
                    var sheetRaw = appStorage.getItem('coc_player_sheet_' + sessionName);
                    if (!sheetRaw) return;
                    var sheetData;
                    try { sheetData = JSON.parse(sheetRaw); } catch (e) { return; }
                    var portrait = (sheetData['_portraitImage'] || '').toString();
                    if (portrait.startsWith('data:')) {
                        if (!appStorage.getItem(PLAYER_PORTRAIT_PREFIX + sessionName)) {
                            appStorage.setItem(PLAYER_PORTRAIT_PREFIX + sessionName, portrait);
                        }
                        delete sheetData['_portraitImage'];
                        appStorage.setItem('coc_player_sheet_' + sessionName, JSON.stringify(sheetData));
                    }
                });
                appStorage.setItem(PLAYER_PORTRAIT_MIGRATION_FLAG, '1');
            } catch (e) { }
        }, 0);
    }());

})();
